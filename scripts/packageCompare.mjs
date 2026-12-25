// Compares two npm package tarballs in memory, for `npm run release:compare`
// (compare-cli-package.mjs, TODO-102). Nothing is extracted to disk: a tarball staged on npm is
// untrusted until it has been compared.
import { createHash } from 'node:crypto';
import { crc32, inflateRawSync } from 'node:zlib';

const BLOCK = 512;
/** Far above the package's 21 MB, so a decompression bomb fails instead of filling the memory. */
const MAX_UNPACKED_BYTES = 200 * 1024 * 1024;

/** A NUL-terminated header field. */
function field(header, start, length) {
  const raw = header.subarray(start, start + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? length : end).toString('utf8');
}

function octal(header, start, length) {
  const text = field(header, start, length).trim();
  if (!/^[0-7]+$/.test(text)) throw new Error('malformed tar header: not an octal number');
  return parseInt(text, 8);
}

/** The records (`<length> <key>=<value>\n`) of a pax extended header. */
function paxRecords(body) {
  const records = new Map();
  let at = 0;
  while (at < body.length) {
    const space = body.indexOf(0x20, at);
    const digits = space === -1 ? '' : body.subarray(at, space).toString('latin1');
    const length = /^[1-9]\d{0,8}$/.test(digits) ? Number(digits) : 0;
    const record = body.subarray(space + 1, at + length).toString('utf8');
    const equals = record.indexOf('=');
    if (length === 0 || at + length > body.length || equals < 1 || !record.endsWith('\n')) {
      throw new Error('malformed pax header');
    }
    records.set(record.slice(0, equals), record.slice(equals + 1, -1));
    at += length;
  }
  return records;
}

/**
 * The files of an uncompressed npm tarball: path (without the leading `package/`) → content and
 * mode. Refuses what `npm pack` never writes and different tools could read differently: links,
 * devices, a path given twice, a path outside `package/`, data after the end.
 */
export function tarFiles(tar) {
  const files = new Map();
  let pax = new Map();
  let at = 0;
  for (;;) {
    if (at + BLOCK > tar.length) throw new Error('truncated tarball');
    const header = tar.subarray(at, at + BLOCK);
    if (header.every((byte) => byte === 0)) break;
    // The checksum counts its own field as spaces.
    const sum = header.reduce((total, byte, i) => total + (i >= 148 && i < 156 ? 0x20 : byte), 0);
    if (sum !== octal(header, 148, 8)) throw new Error('malformed tar header: wrong checksum');
    const type = String.fromCharCode(header[156]);
    const isPax = type === 'x';
    if (!isPax && type !== '0') throw new Error(`unexpected tar entry type ${JSON.stringify(type)}`);
    const size = octal(header, 124, 12);
    if (!isPax && pax.has('size') && pax.get('size') !== String(size)) throw new Error('conflicting tar entry sizes');
    const start = at + BLOCK;
    if (start + size > tar.length) throw new Error('truncated tarball');
    const body = tar.subarray(start, start + size);
    at = start + Math.ceil(size / BLOCK) * BLOCK;
    if (isPax) {
      if (pax.size > 0) throw new Error('two pax headers in a row');
      pax = paxRecords(body);
      // Another key (mode, linkpath, …) would change what is installed without showing in the comparison.
      const unknown = [...pax.keys()].find((key) => key !== 'path' && key !== 'size');
      if (unknown !== undefined) throw new Error(`unexpected pax key ${JSON.stringify(unknown)}`);
      continue;
    }
    const prefix = field(header, 345, 155);
    const name = field(header, 0, 100);
    const path = pax.get('path') ?? (prefix === '' ? name : `${prefix}/${name}`);
    pax = new Map();
    const parts = path.split('/');
    if (parts[0] !== 'package' || parts.length < 2 || parts.some((p) => p === '' || p === '.' || p === '..')) {
      throw new Error(`unexpected path in the tarball: ${JSON.stringify(path)}`);
    }
    const inside = parts.slice(1).join('/');
    if (files.has(inside)) throw new Error(`the tarball holds ${JSON.stringify(inside)} twice`);
    files.set(inside, { content: body, mode: octal(header, 100, 8) });
  }
  if (!tar.subarray(at).every((byte) => byte === 0)) throw new Error('data after the end of the tarball');
  return files;
}

/**
 * The contents of a gzip file that is one plain member and nothing else, as `npm pack` writes it.
 * gunzipSync would also take several members, or ignore data after the last one, which another tool
 * could read differently.
 */
function gunzipOnly(tgz) {
  const [header, trailer] = [10, 8];
  if (tgz.length < header + trailer || tgz.readUIntBE(0, 4) !== 0x1f8b0800) throw new Error('not a plain gzip file');
  const { buffer, engine } = inflateRawSync(tgz.subarray(header), { maxOutputLength: MAX_UNPACKED_BYTES, info: true });
  const end = header + engine.bytesWritten;
  if (end + trailer !== tgz.length) throw new Error('data after the end of the gzip file');
  if (tgz.readUInt32LE(end) !== crc32(buffer) || tgz.readUInt32LE(end + 4) !== buffer.length) {
    throw new Error('damaged gzip file');
  }
  return buffer;
}

/** A `.tgz`'s uncompressed SHA-256 (the compression itself differs between machines) and files. */
export function readPackage(tgz) {
  const tar = gunzipOnly(tgz);
  return { sha256: createHash('sha256').update(tar).digest('hex'), files: tarFiles(tar) };
}

/** The bundled package a path belongs to (`node_modules/a/node_modules/@b/c`), or undefined. */
export function bundledPackageOf(path) {
  return /^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/.exec(path)?.[0];
}

const manifestOf = (files, dir = '') => {
  const file = files.get(`${dir}package.json`);
  return file === undefined ? undefined : JSON.parse(file.content.toString('utf8'));
};

/** Whether a file that names the package's own version (they differ in every release) differs in nothing else. */
function onlyVersionChanged(path, a, b, from, to) {
  const [was, is] = [a, b].map(({ content }) => content.toString('utf8'));
  if (path === 'THIRD_PARTY_NOTICES.md') {
    return was.replace(`The symqsl CLI ${from} bundles`, `The symqsl CLI ${to} bundles`) === is;
  }
  if (path !== 'package.json' && path !== 'npm-shrinkwrap.json') return false;
  const raised = JSON.parse(was);
  raised.version = to;
  if (path === 'npm-shrinkwrap.json' && raised.packages?.[''] !== undefined) raised.packages[''].version = to;
  return JSON.stringify(raised) === JSON.stringify(JSON.parse(is));
}

/**
 * What changed from `before` to `after` (the `files` of {@link readPackage}):
 * - `own`: symqsl's files, as `{ path, change }`; `version only` when a file that names the
 *   package's version differs in nothing else;
 * - `bundled`: each dependency with any difference, with its versions and changed files.
 */
export function comparePackages(before, after) {
  const versions = [before, after].map((files) => manifestOf(files)?.version);
  const own = [];
  const bundled = new Map();
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const [a, b] = [before.get(path), after.get(path)];
    let change;
    if (a === undefined) change = 'added';
    else if (b === undefined) change = 'removed';
    else if (!a.content.equals(b.content)) change = 'changed';
    else if (a.mode !== b.mode) change = 'mode changed';
    else continue;
    const dependency = bundledPackageOf(path);
    if (dependency !== undefined) {
      if (!bundled.has(dependency)) {
        const [from, to] = [before, after].map((files) => manifestOf(files, `${dependency}/`)?.version);
        bundled.set(dependency, { path: dependency, from, to, files: [] });
      }
      bundled.get(dependency).files.push({ path: path.slice(dependency.length + 1), change });
      continue;
    }
    if (change === 'changed' && a.mode === b.mode && onlyVersionChanged(path, a, b, versions[0], versions[1])) {
      change = 'version only';
    }
    own.push({ path, change });
  }
  return { from: versions[0], to: versions[1], own, bundled: [...bundled.values()] };
}
