// Pins the observable behaviour (stdout, stderr, exit code) of the read-only CLI commands — get,
// pending, outbox, lookup and attest check — before their logic is moved into client/commands/
// (TODO-066, design study D8 (3)). Each case runs the real CLI (tsx client/cli.ts) as a child process
// against a fake symqsl API on 127.0.0.1, so what is pinned is exactly what a user sees, warnings
// included. Values that change from run to run (hashes and deadlines of freshly signed transactions,
// the temporary directory, the server's port) are replaced by named placeholders before the snapshot
// comparison. Do not regenerate these snapshots (`vitest -u`) while refactoring the commands: an
// unchanged snapshot is the evidence that the refactor changed nothing users see.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Hash256 } from 'symbol-sdk';
import { NetworkTimestamp, SymbolFacade, SymbolTransactionFactory, models as sc } from 'symbol-sdk/symbol';
import type { Address } from 'symbol-sdk/symbol';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeRevocation } from '../src/directory/attestation.js';
import { encodeCallsignClaim } from '../src/directory/callsign.js';
import { encodeQslMessage } from '../src/qsl/message.js';
import type { QslCardData } from '../src/qsl/types.js';
import {
  aggregateCosignatures,
  embeddedTransactions,
  parseTransactionPayload,
} from '../src/symbol/transactionPayload.js';
import {
  buildAttestationRequest,
  buildRevocationTransfer,
  checkAttestationRequest,
  cosignAttestation,
} from './attestationBuilder.js';
import { getFacade } from './facade.js';
import { createQslAggregate } from './qslCard.js';
import { loadOutbox, outboxPath, saveOutbox } from './outbox.js';
import { defaultSubmissionFileName } from './submissionFile.js';
import { applyFee, accountFromPrivateKey, buildQslAggregateBonded } from './transactionBuilder.js';
import { loadTrustedAttestors, trustAttestor, trustedAttestorsPath } from './trustedAttestors.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
// The tsx loader by absolute URL: the CLI runs in a temporary directory, where a bare `tsx` would not resolve.
const TSX_LOADER = pathToFileURL(join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
const facade = getFacade('testnet');
const issuer = accountFromPrivateKey(facade, '1'.repeat(64));
const approver = accountFromPrivateKey(facade, '2'.repeat(64));
const attestor = accountFromPrivateKey(facade, '3'.repeat(64));
const other = accountFromPrivateKey(facade, '4'.repeat(64));
type Account = typeof issuer;
const publicKeyOf = (account: Account) => account.keyPair.publicKey.toString();
const addressOf = (account: Account) =>
  (facade.network.publicKeyToAddress(account.keyPair.publicKey) as Address).toString();

const PARAMS = {
  currencyMosaicId: '8286958291218910158',
  feeMultiplier: '100',
  hashLockAmountXym: 10,
  hashLockDurationBlocks: '5760',
  maxApprovalWindowHours: 47,
  blockGenerationTargetSeconds: 30,
  maxMessageSize: 1024,
  network: 'testnet',
};

const CARD: QslCardData = {
  fromCallsign: 'QA1ZZZ',
  toCallsign: 'QA2YYY',
  qsoDateTimeUtc: '2026-09-12T10:00:00Z',
  band: '7MHz',
  mode: 'CW',
  rstSent: '599',
  rstReceived: '579',
  comment: 'TNX QSO',
};
const CARD_ID = 'A'.repeat(64);
const EPOCH_MS = facade.network.toDatetime(new NetworkTimestamp(0n)).getTime();
const networkTime = (iso: string) => (Date.parse(iso) - EPOCH_MS).toString();
const messageHex = (data: unknown) =>
  Buffer.from(encodeQslMessage(data as QslCardData))
    .toString('hex')
    .toUpperCase();
const MINUTE = 60_000n;

const CONFIRMED_AT = networkTime('2026-09-13T00:00:00Z');
const HOUR = 60n * MINUTE;

/**
 * A card really signed by `issuer` and `approver`, as GET /qsl/:hash reports it once approved
 * (TODO-072 shape), with the message bytes `signedMessage` (a card made by other software can carry
 * any). Keys, message and deadline are fixed, so its ID and signatures are the same on every run.
 */
function approvedCard(
  options: { data?: unknown; signedMessage?: string; confirmedAt?: string; deadline?: bigint } = {},
  overrides: Record<string, unknown> = {},
) {
  const { data = CARD, confirmedAt = CONFIRMED_AT } = options;
  const { signedMessage = messageHex(data), deadline = BigInt(confirmedAt) + HOUR } = options;
  const aggregate = createQslAggregate({
    facade,
    senderPublicKey: issuer.keyPair.publicKey,
    recipientPublicKey: approver.keyPair.publicKey,
    message: Uint8Array.from(Buffer.from(signedMessage, 'hex')),
    deadline,
  });
  applyFee(aggregate, 100n, 1);
  // Sets the signature on the aggregate: it is part of the hash.
  facade.transactionFactory.static.attachSignature(aggregate, facade.signTransaction(issuer.keyPair, aggregate));
  const id = facade.hashTransaction(aggregate).toString();
  const cosignature = SymbolFacade.cosignTransactionHash(approver.keyPair, new Hash256(id), true);
  const body = {
    aggregateTransactionHash: id,
    state: 'approved',
    confirmedAtHeight: '1234',
    confirmedAtTimestamp: confirmedAt,
    network: 'testnet',
    data,
    messageHex: signedMessage,
    issuerPublicKey: publicKeyOf(issuer).toUpperCase(),
    approverPublicKey: publicKeyOf(approver).toUpperCase(),
    issuerSignature: aggregate.signature.toString(),
    approverSignature: cosignature.signature.toString(),
    maxFee: aggregate.fee.value.toString(),
    deadline: aggregate.deadline.value.toString(),
    ...overrides,
  };
  /** Snapshot names for what changes from run to run when the card's times do. */
  const names = {
    [id]: 'CARD_ID',
    [body.issuerSignature]: 'ISSUER_SIGNATURE',
    [body.approverSignature]: 'APPROVER_SIGNATURE',
    [body.deadline]: 'DEADLINE',
  };
  return { id, body, names };
}

/** Serves `card` and runs `get` for it. */
function getCard(card: ReturnType<typeof approvedCard>, names: Record<string, string> = {}, ...flags: string[]) {
  route(`/qsl/${card.id}`, card.body);
  return runCli(['get', card.id, ...flags], { ...card.names, ...names });
}

/** A genuine pending card from `issuer` to `to`, as GET /qsl/pending would list it. */
function pendingCard(to: Account, data: QslCardData = CARD) {
  const built = buildQslAggregateBonded({
    facade,
    senderKeyPair: issuer.keyPair,
    recipientPublicKeyHex: publicKeyOf(to),
    qslData: data,
    feeMultiplier: 100n,
    approvalHours: 47,
  });
  const { payload } = JSON.parse(built.payloadJson) as { payload: string };
  const aggregate = SymbolTransactionFactory.deserialize(
    Uint8Array.from(Buffer.from(payload, 'hex')),
  ) as sc.AggregateBondedTransactionV3;
  const fields = {
    aggregateTransactionHash: built.hash,
    signerPublicKey: aggregate.signerPublicKey.toString(),
    signature: aggregate.signature.toString(),
    maxFee: aggregate.fee.value.toString(),
    deadline: aggregate.deadline.value.toString(),
    message: Buffer.from(encodeQslMessage(data)).toString('hex').toUpperCase(),
  };
  const deadlineUtc = facade.network.toDatetime(new NetworkTimestamp(aggregate.deadline.value)).toISOString();
  return { fields, hash: built.hash, deadlineUtc };
}

/** A self-claim entry as GET /callsigns/:callsign returns it. */
function claimEntry(account: Account, callsign = 'QA2YYY') {
  const address = facade.network.publicKeyToAddress(account.keyPair.publicKey) as Address;
  return {
    address: Buffer.from(address.bytes).toString('hex').toUpperCase(),
    publicKey: publicKeyOf(account),
    value: Buffer.from(encodeCallsignClaim({ network: 'testnet', callsign })).toString('hex'),
  };
}

/** A real cosigned attestation of `station` for `callsign` by `attestor`, as the server reports it. */
function attestationEntry(station: Account, callsign: string, confirmedAt: { height: string; timestamp: string }) {
  const request = buildAttestationRequest({
    facade,
    network: 'testnet',
    attestorKeyPair: attestor.keyPair,
    stationPublicKeyHex: publicKeyOf(station),
    callsign,
    method: 'license-document',
    validUntil: '2099-12-31T23:59:59Z',
    feeMultiplier: 100n,
  });
  const checked = checkAttestationRequest({
    facade,
    network: 'testnet',
    stationPublicKey: station.keyPair.publicKey,
    request,
  });
  if (!checked.ok) throw new Error('test setup: attestation request did not check');
  const parsed = parseTransactionPayload(
    (JSON.parse(cosignAttestation(facade, checked, station.keyPair)) as { payload: string }).payload,
  );
  const [metadata] = embeddedTransactions(parsed, { allowCosignatures: true });
  if (metadata.kind !== 'accountMetadata') throw new Error('test setup: not account metadata');
  return {
    hash: checked.hash,
    height: confirmedAt.height,
    timestamp: confirmedAt.timestamp,
    signerPublicKey: parsed.signerPublicKey,
    signature: parsed.signature.toString('hex').toUpperCase(),
    maxFee: parsed.fee.toString(),
    deadline: parsed.deadline.toString(),
    cosignatures: aggregateCosignatures(parsed).map((c) => ({
      version: c.version.toString(),
      signerPublicKey: c.signerPublicKey,
      signature: c.signature.toString('hex').toUpperCase(),
    })),
    value: metadata.value.toString('hex').toUpperCase(),
  };
}

/** A real revocation by `attestor` of its attestation of `station` for `callsign`, as reported. */
function revocationEntry(station: Account, callsign: string, confirmedAt: { height: string; timestamp: string }) {
  const effectiveFrom = `${new Date(Date.now() - 3_600_000).toISOString().slice(0, 19)}Z`;
  const revocation = { network: 'testnet' as const, callsign, effectiveFrom };
  const built = buildRevocationTransfer({
    facade,
    attestorKeyPair: attestor.keyPair,
    stationPublicKeyHex: publicKeyOf(station),
    revocation,
    feeMultiplier: 100n,
  });
  const parsed = parseTransactionPayload((JSON.parse(built.payloadJson) as { payload: string }).payload);
  return {
    hash: built.hash,
    height: confirmedAt.height,
    timestamp: confirmedAt.timestamp,
    signerPublicKey: parsed.signerPublicKey,
    signature: parsed.signature.toString('hex').toUpperCase(),
    maxFee: parsed.fee.toString(),
    deadline: parsed.deadline.toString(),
    message: Buffer.from(encodeRevocation(revocation)).toString('hex').toUpperCase(),
  };
}

const NO_ATTESTATIONS = {
  attestations: [],
  attestationsTruncated: false,
  revocations: [],
  revocationsTruncated: false,
};

// --- the fake symqsl API ------------------------------------------------------------------------

let routes = new Map<string, { status: number; body: unknown }>();
let requests: string[] = [];
let server: Server;
let serverUrl = '';
let tmp = '';

/** Answers GET `path` (exact path and query) with `body`. */
function route(path: string, body: unknown, status = 200) {
  routes.set(path, { status, body });
}

/** The path the CLI asks for one attestor's attestations of one station. */
function attestationsPath(station: Account) {
  const query = new URLSearchParams({
    station: publicKeyOf(station).toUpperCase(),
    attestor: publicKeyOf(attestor).toUpperCase(),
  });
  return `/callsigns/attestations?${query.toString()}`;
}

beforeAll(async () => {
  server = createServer((req, res) => {
    requests.push(`${req.method ?? '?'} ${req.url ?? ''}`);
    const hit = req.method === 'GET' ? routes.get(req.url ?? '') : undefined;
    res.writeHead(hit?.status ?? 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(hit?.body ?? { error: 'Not found' }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((done) => server.close(() => done()));
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  routes = new Map();
  requests = [];
  route('/network/params', PARAMS);
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = mkdtempSync(join(tmpdir(), 'symqsl-cli-test-'));
});

/** The record-file locations the CLI under test uses (inside this test's temporary directory). */
function recordEnv() {
  return {
    SYMQSL_OUTBOX_FILE: join(tmp, 'outbox'),
    SYMQSL_TRUSTED_ATTESTORS_FILE: join(tmp, 'trusted-attestors'),
    SYMQSL_KNOWN_CALLSIGNS_FILE: join(tmp, 'known-callsigns'),
  };
}

/** Runs `use` with this process's record-file locations set as the CLI under test will see them. */
function withRecordEnv<T>(use: () => T): T {
  for (const [name, value] of Object.entries(recordEnv())) vi.stubEnv(name, value);
  try {
    return use();
  } finally {
    vi.unstubAllEnvs();
  }
}

/** Makes the user trust `attestor` as "Club A", as `attestors add` would. */
function trustClubA() {
  withRecordEnv(() =>
    trustAttestor(trustedAttestorsPath('testnet'), { publicKey: publicKeyOf(attestor), name: 'Club A' }),
  );
}

interface CliRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** The version the CLI names in its hints (`npx symqsl@<version>`), kept out of the snapshots. */
const CLI_VERSION = (JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string }).version;

const OVERRIDE_NOTE = /^NOTE: using ".*" for your (?:trusted attestors|known callsigns) \(SYMQSL_\w+ is set\)\.$/;
/** The notes on moved record files the last run printed (left out of its `stderr`). */
let overrideNotes: string[] = [];

/** Runs the real CLI with `args`; `placeholders` maps run-specific values to stable names. */
async function runCli(
  args: string[],
  placeholders: Record<string, string> = {},
  extraEnv: Record<string, string> = {},
): Promise<CliRun> {
  const child = spawn(process.execPath, ['--import', TSX_LOADER, join(REPO_ROOT, 'client', 'cli.ts'), ...args], {
    cwd: tmp,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: tmp,
      XDG_CONFIG_HOME: join(tmp, 'config'),
      SYMQSL_SERVER_URL: serverUrl,
      ...recordEnv(),
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
  const code = await new Promise<number | null>((done) => child.on('close', done));
  // A CLI that never started (a loader or module error) must fail the test, not become its snapshot.
  expect(stderr).not.toMatch(/ERR_MODULE_NOT_FOUND|node:internal\//);
  // These tests always move the record files (`recordEnv`), so every run says so; tested on its own.
  overrideNotes = stderr.split('\n').filter((line) => OVERRIDE_NOTE.test(line));
  stderr = stderr
    .split('\n')
    .filter((line) => !OVERRIDE_NOTE.test(line))
    .join('\n');
  const stable = (text: string) => {
    let out = text
      .split(tmp)
      .join('<TMP>')
      .split(serverUrl)
      .join('<SERVER>')
      .split(`symqsl@${CLI_VERSION}`)
      .join('symqsl@<VERSION>');
    for (const [value, name] of Object.entries(placeholders)) out = out.split(value).join(`<${name}>`);
    return out;
  };
  return { code, stdout: stable(stdout), stderr: stable(stderr) };
}

// --- every command: the server's network ----------------------------------------------------------

describe('every read command', () => {
  it.each([
    ['get', CARD_ID],
    ['pending', '--public-key', publicKeyOf(approver)],
    ['outbox'],
    ['lookup', 'QA2YYY'],
    ['attest', 'check', 'QA2YYY'],
  ])('%s stops before reading anything when the server is on another network', async (...args) => {
    route('/network/params', { ...PARAMS, network: 'mainnet' });
    const run = await runCli(args);
    expect(run).toMatchSnapshot();
    expect(requests).toEqual(['GET /network/params']);
  });
});

// --- get ----------------------------------------------------------------------------------------

describe('get', () => {
  /** Has the trusted Club A attest the approver for QA2YYY; returns a confirmation time just after it. */
  function attestApprover(): string {
    trustClubA();
    const confirmed = facade.now().timestamp - MINUTE;
    route(attestationsPath(issuer), NO_ATTESTATIONS);
    route(attestationsPath(approver), {
      ...NO_ATTESTATIONS,
      attestations: [
        attestationEntry(approver, 'QA2YYY', { height: '1000', timestamp: (confirmed - MINUTE).toString() }),
      ],
    });
    return confirmed.toString();
  }

  it('shows an approved card that passes the signature and strict checks', async () => {
    const run = await getCard(approvedCard());
    expect(run.stderr).toContain('Checked on this machine: both accounts signed');
    expect(run).toMatchSnapshot();
  });

  it('warns about a card whose message fails the strict check, and never judges its callsigns', async () => {
    // A trusted attestor has attested the approver for QA2YYY: were the leniently read callsigns
    // judged, an ATTESTED line would appear (security-critic, TODO-064).
    const confirmed = attestApprover();
    const card = approvedCard({ confirmedAt: confirmed, signedMessage: messageHex({ ...CARD, extra: 'x' }) });
    const run = await getCard(card, { [confirmed]: 'CONFIRMED_AT' });
    expect(run).toMatchSnapshot();
    expect(requests.filter((request) => request.includes('/callsigns/attestations'))).toEqual([]);
  });

  it("warns when the server's decoded data does not re-encode to the message bytes", async () => {
    expect(await getCard(approvedCard({}, { data: { ...CARD, rstSent: '339' } }))).toMatchSnapshot();
  });

  // What a hostile server could do before TODO-072: name two attested accounts that signed nothing.
  it.each<[string, () => ReturnType<typeof approvedCard>, string]>([
    [
      'content neither account signed',
      () => {
        const data = { ...CARD, mode: 'SSB' };
        return approvedCard({}, { data, messageHex: messageHex(data) });
      },
      'what the server returned is not the content of the card with this ID',
    ],
    [
      'an approver who did not sign',
      () => approvedCard({}, { approverSignature: approvedCard().body.issuerSignature }),
      "the approving account's signature does not verify",
    ],
    [
      'no signatures (an older server)',
      () => approvedCard({}, { issuerSignature: undefined }),
      'a symqsl server before 0.2.0',
    ],
  ])('does not accept %s: never judged, not exported', async (_name, make, reason) => {
    trustClubA();
    const card = make();
    const json = await getCard(card);
    expect(json.code).toBe(1); // the JSON still shows the server's "approved"
    expect(json.stderr).toContain(`WARNING: `);
    expect(json.stderr).toContain(reason);
    expect(json.stderr).toContain('Nothing shows that both accounts signed this card');
    expect(json.stderr).not.toMatch(/Checked on this machine|is ATTESTED/);
    expect(requests.filter((request) => request.includes('/callsigns/attestations'))).toEqual([]);
    const adif = await getCard(card, {}, '--format', 'adif');
    expect(adif).toMatchObject({ code: 1, stdout: '' });
    expect(adif.stderr).toContain('Not exported as ADIF');
  });

  it('refuses a state it does not know, which would otherwise skip every check', async () => {
    for (const state of ['Approved', ['approved'], undefined]) {
      const run = await getCard(approvedCard({}, { state }));
      expect(run).toMatchObject({ code: 1, stdout: '' });
      expect(run.stderr).toContain('The server returned no known card state');
    }
  });

  it('shows only the fields a card has, and no content for a card that is not approved', async () => {
    const extra = await getCard(approvedCard({}, { attestedBy: 'Club A' }));
    expect(extra.stdout).toContain('"state": "approved"');
    expect(extra.stdout).not.toContain('attestedBy');
    const made = { confirmedAtHeight: { attestedBy: 'Club A' }, confirmedAtTimestamp: 'ATTESTED by Club A' };
    const odd = await getCard(approvedCard({}, made));
    expect(odd.stdout).toContain('"state": "approved"');
    expect(odd.stdout).not.toMatch(/confirmedAt|Club A/);
    const otherId = approvedCard({}, { state: 'rejected_or_expired', aggregateTransactionHash: CARD_ID });
    expect(await getCard(otherId)).toMatchObject({ code: 1, stdout: '' });
    const expired = approvedCard({}, { state: 'rejected_or_expired' });
    expect(JSON.parse((await getCard(expired)).stdout)).toEqual({
      aggregateTransactionHash: '<CARD_ID>',
      state: 'rejected_or_expired',
    });
  });

  it('warns without a confirmation time, and still about a QSO after the signed deadline', async () => {
    const run = await getCard(
      approvedCard({ data: { ...CARD, qsoDateTimeUtc: '2026-09-20T10:00:00Z' } }, { confirmedAtTimestamp: undefined }),
    );
    expect(run.stderr).toContain('WARNING: the server reported no usable confirmation time');
    expect(run.stderr).toContain('is after the deadline both accounts signed (2026-09-13T01:00:00.000Z)');
  });

  it('does not use a confirmation time that the signed deadline rules out', async () => {
    trustClubA();
    for (const deadline of [BigInt(CONFIRMED_AT) - 1n, BigInt(CONFIRMED_AT) + 49n * HOUR + 1n]) {
      const run = await getCard(approvedCard({ deadline }));
      expect(run.stderr).toContain('WARNING: the confirmation time the server reported does not fit the deadline');
      expect(run.stderr).toContain('attestations were not checked; the callsigns are UNVERIFIED');
    }
    for (const deadline of [BigInt(CONFIRMED_AT), BigInt(CONFIRMED_AT) + 49n * HOUR]) {
      expect((await getCard(approvedCard({ deadline }))).stderr).not.toContain('does not fit the deadline');
    }
  });

  it('notes a QSO time after the confirmation and the same base callsign on both sides', async () => {
    const odd = { ...CARD, toCallsign: 'QA1ZZZ/P', qsoDateTimeUtc: '2026-09-20T10:00:00Z' };
    expect(await getCard(approvedCard({ data: odd }))).toMatchSnapshot();
  });

  it('judges attestations at the confirmation time against the trusted attestors', async () => {
    const confirmed = attestApprover();
    // A QSO two days before now, so no "confirmed long after the QSO" note depends on the test date.
    const qsoTime = new Date(Date.now() - 2 * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const recent = { ...CARD, qsoDateTimeUtc: qsoTime };
    const names = { [confirmed]: 'CONFIRMED_AT', [messageHex(recent)]: 'MESSAGE_HEX', [qsoTime]: 'QSO_TIME' };
    expect(await getCard(approvedCard({ data: recent, confirmedAt: confirmed }), names)).toMatchSnapshot();
  });

  it('says so when attestations cannot be checked, or there is no usable confirmation time', async () => {
    trustClubA();
    // The attestation lookups fail (no route: 404 for every station).
    const lookupFails = await getCard(approvedCard());
    const future = (facade.now().timestamp + 3_600_000n).toString();
    const noTime = await getCard(approvedCard({ confirmedAt: future }), { [future]: 'FUTURE' });
    // A callsign whose base cannot be told is never judged (UNVERIFIED), even with a trusted attestor.
    const badBase = await getCard(approvedCard({ data: { ...CARD, fromCallsign: 'QA1ABC/QA2ABC' } }));
    expect({ lookupFails, noTime, badBase }).toMatchSnapshot();
  });

  it('notes that a saved submission may go once the approval is confirmed elsewhere', async () => {
    // The file name create gives a submission (the same function get looks it up with).
    const card = approvedCard();
    writeFileSync(join(tmp, defaultSubmissionFileName(card.id)), '{}');
    const run = await getCard(card);
    // Never let a snapshot that skipped the branch be recorded again.
    expect(run.stderr).toContain('may be deleted');
    expect(run).toMatchSnapshot();
  });

  it('refuses an approved card the server places on another network, or on none', async () => {
    const mainnet = await getCard(approvedCard({}, { network: 'mainnet' }));
    expect({ mainnet, none: await getCard(approvedCard({}, { network: undefined })) }).toMatchSnapshot();
  });

  it('refuses a server that does not say which network its node is on', async () => {
    const { network: _unnamed, ...withoutNetwork } = PARAMS;
    route('/network/params', withoutNetwork);
    expect(await runCli(['get', CARD_ID])).toMatchSnapshot();
  });

  it('shows a pending card with the deadline the server reports, or why it cannot', async () => {
    const pending = pendingCard(approver);
    route(`/qsl/${pending.hash}`, { aggregateTransactionHash: pending.hash, state: 'awaiting_approval' });
    route(`/qsl/${pending.hash}/pending`, pending.fields);
    const withDeadline = await runCli(['get', pending.hash], {
      [pending.hash]: 'PENDING_ID',
      [pending.deadlineUtc]: 'DEADLINE',
    });
    routes.delete(`/qsl/${pending.hash}/pending`);
    const withoutDeadline = await runCli(['get', pending.hash], { [pending.hash]: 'PENDING_ID' });
    expect({ withDeadline, withoutDeadline }).toMatchSnapshot();
  });

  it('shows a card that was rejected or expired', async () => {
    route(`/qsl/${CARD_ID}`, { aggregateTransactionHash: CARD_ID, state: 'rejected_or_expired' });
    expect(await runCli(['get', CARD_ID])).toMatchSnapshot();
  });

  it('reports an unknown card, a server error and bad arguments', async () => {
    const unknown = await runCli(['get', CARD_ID]);
    route(`/qsl/${CARD_ID}`, { error: 'node unreachable' }, 502);
    const serverError = await runCli(['get', CARD_ID]);
    const noHash = await runCli(['get']);
    const badFormat = await runCli(['get', CARD_ID, '--format', 'csv']);
    expect({ unknown, serverError, noHash, badFormat }).toMatchSnapshot();
  });

  it('exports an approved card as ADIF with the attestation judgment, and refuses one not approved', async () => {
    trustClubA();
    route(attestationsPath(issuer), NO_ATTESTATIONS);
    route(attestationsPath(approver), NO_ATTESTATIONS);
    const approved = await getCard(approvedCard(), {}, '--format', 'adif');
    route(`/qsl/${CARD_ID}`, { aggregateTransactionHash: CARD_ID, state: 'rejected_or_expired' });
    expect({ approved, notApproved: await runCli(['get', CARD_ID, '--format', 'adif']) }).toMatchSnapshot();
  });

  it('refuses to export a card that fails the strict check as ADIF', async () => {
    const card = approvedCard({ signedMessage: messageHex({ ...CARD, extra: 'x' }) });
    expect(await getCard(card, {}, '--format', 'adif')).toMatchSnapshot();
  });

  it('warns when ADIF export leaves out the band and non-ASCII fields, or band and frequency disagree', async () => {
    const odd = { ...CARD, band: 'HF', comment: 'ありがとう' };
    const leftOut = await getCard(approvedCard({ data: odd }), {}, '--format', 'adif');
    const disagree = { ...CARD, frequencyMhz: '14.074' };
    expect({
      leftOut,
      disagree: await getCard(approvedCard({ data: disagree }), {}, '--format', 'adif'),
    }).toMatchSnapshot();
  });
});

// --- pending ------------------------------------------------------------------------------------

describe('pending', () => {
  const pendingPath = () => `/qsl/pending?${new URLSearchParams({ address: addressOf(approver) }).toString()}`;

  it('lists the approvable cards, reports the failing ones and stays silent on its own cards', async () => {
    const good = pendingCard(approver);
    const forged = pendingCard(approver, { ...CARD, rstSent: '559' });
    // An entry the account itself issued is skipped without a word (it is not for approving).
    const ownCard = pendingCard(other);
    const forgedFields = { ...forged.fields, message: good.fields.message };
    // Genuinely signed, but its data breaks the strict rules (an unknown field): what is shown must be
    // what is signed, so it is not approvable.
    const unknownField = pendingCard(approver, { ...CARD, extra: 'x' } as QslCardData);
    route(pendingPath(), {
      cards: [
        good.fields,
        forgedFields,
        { ...ownCard.fields, signerPublicKey: publicKeyOf(approver) },
        unknownField.fields,
        { aggregateTransactionHash: 'not-a-hash' },
      ],
      truncated: true,
    });
    expect(
      await runCli(['pending', '--public-key', publicKeyOf(approver)], {
        [good.hash]: 'GOOD_ID',
        [good.deadlineUtc]: 'GOOD_DEADLINE',
        [forged.hash]: 'FORGED_ID',
        [ownCard.hash]: 'OWN_ID',
        [unknownField.hash]: 'UNKNOWN_FIELD_ID',
      }),
    ).toMatchSnapshot();
  });

  it('escapes control and bidirectional characters the issuer wrote', async () => {
    const tricky = pendingCard(approver, { ...CARD, comment: 'TNX\u202E QSO \u0007 73' });
    route(pendingPath(), { cards: [tricky.fields], truncated: false });
    expect(
      await runCli(['pending', '--public-key', publicKeyOf(approver)], {
        [tricky.hash]: 'TRICKY_ID',
        [tricky.deadlineUtc]: 'TRICKY_DEADLINE',
      }),
    ).toMatchSnapshot();
  });

  it('shows an empty list', async () => {
    route(pendingPath(), { cards: [], truncated: false });
    expect(await runCli(['pending', '--public-key', publicKeyOf(approver)])).toMatchSnapshot();
  });

  it('requires a public key', async () => {
    expect(await runCli(['pending'])).toMatchSnapshot();
  });
});

// --- outbox -------------------------------------------------------------------------------------

describe('outbox', () => {
  const ids = ['1', '2', '3', '4', '5'].map((digit) => digit.repeat(64));
  const record = (sentAtUtc: string, approvalDeadlineUtc: string) =>
    withRecordEnv(() =>
      saveOutbox(
        outboxPath('testnet'),
        ids.map((id, index) => ({
          id,
          sentAtUtc,
          approvalDeadlineUtc,
          ...(index === 0 ? { toCallsign: 'QA2YYY' } : {}),
        })),
      ),
    );
  const states = () => {
    route(`/qsl/${ids[0]}`, { aggregateTransactionHash: ids[0], state: 'awaiting_approval' });
    route(`/qsl/${ids[1]}`, approvedCard({}, { aggregateTransactionHash: ids[1] }).body);
    route(`/qsl/${ids[3]}`, { error: 'node unreachable' }, 502);
    route(`/qsl/${ids[4]}`, { aggregateTransactionHash: ids[4], state: 'rejected_or_expired' });
  };

  it('says when nothing has been recorded', async () => {
    expect(await runCli(['outbox'])).toMatchSnapshot();
  });

  it('shows the server-reported state of each recorded card', async () => {
    record('2026-01-01T00:00:00.000Z', '2026-01-03T00:00:00.000Z');
    states();
    expect(await runCli(['outbox'])).toMatchSnapshot();
  });

  it('shows when to check a card still awaiting approval', async () => {
    // Far in the future, so the suggested check times do not depend on today's date.
    record('2099-01-01T00:00:00.000Z', '2099-01-03T00:00:00.000Z');
    states();
    expect(await runCli(['outbox'])).toMatchSnapshot();
  });

  it('prunes the settled cards with --prune, warning that the server could be lying', async () => {
    record('2026-01-01T00:00:00.000Z', '2026-01-03T00:00:00.000Z');
    states();
    const run = await runCli(['outbox', '--prune']);
    const left = withRecordEnv(() => loadOutbox(outboxPath('testnet')).map((entry) => entry.id[0]));
    expect({ run, left }).toMatchSnapshot();
  });
});

// --- lookup -------------------------------------------------------------------------------------

describe('lookup', () => {
  it('lists the self-claims that hold up, warning about the rest and a truncated list', async () => {
    route('/callsigns/QA2YYY', {
      callsign: 'QA2YYY',
      scopedMetadataKey: '0000000000000000',
      claims: [
        claimEntry(approver),
        { ...claimEntry(other), publicKey: publicKeyOf(issuer) },
        claimEntry(other, 'Q1AW'),
      ],
      truncated: true,
    });
    expect(await runCli(['lookup', 'qa2yyy/p'])).toMatchSnapshot();
  });

  it('refuses a callsign whose base cannot be told', async () => {
    expect(await runCli(['lookup', 'QA1ABC/QA2ABC'])).toMatchSnapshot();
  });
});

// --- attest check -------------------------------------------------------------------------------

describe('attest check', () => {
  const claims = (list: unknown[], truncated = false) =>
    route('/callsigns/QA2YYY', { callsign: 'QA2YYY', scopedMetadataKey: '0000000000000000', claims: list, truncated });

  it('says no attestor is trusted yet, and shows every claim as unverified', async () => {
    claims([claimEntry(approver), claimEntry(other)]);
    expect(await runCli(['attest', 'check', 'QA2YYY'])).toMatchSnapshot();
  });

  it('shows a claim attested by a trusted attestor, one revoked, and one that could not be checked', async () => {
    claims([claimEntry(approver), claimEntry(other), claimEntry(issuer)]);
    trustClubA();
    const now = facade.now().timestamp;
    // Confirmation times must lie within the signed deadlines' lifetime: the attestation 30 minutes ago,
    // its revocation (effective from an hour ago, so already in force) 10 minutes ago.
    const attested = { height: '1000', timestamp: (now - 30n * MINUTE).toString() };
    route(attestationsPath(approver), {
      ...NO_ATTESTATIONS,
      attestations: [attestationEntry(approver, 'QA2YYY', attested)],
    });
    route(attestationsPath(other), {
      ...NO_ATTESTATIONS,
      attestations: [attestationEntry(other, 'QA2YYY', attested)],
      revocations: [revocationEntry(other, 'QA2YYY', { height: '1001', timestamp: (now - 10n * MINUTE).toString() })],
    });
    // No route for the issuer's attestations: the lookup fails, so that attestor is not checked.
    expect(await runCli(['attest', 'check', 'QA2YYY'])).toMatchSnapshot();
  });

  it('warns about claims that do not hold up and a truncated list, and says when nobody claims it', async () => {
    trustClubA();
    claims([claimEntry(approver, 'Q1AW')], true);
    const rejected = await runCli(['attest', 'check', 'QA2YYY']);
    claims([]);
    const none = await runCli(['attest', 'check', 'QA2YYY']);
    const badBase = await runCli(['attest', 'check', 'QA1ABC/QA2ABC']);
    expect({ rejected, none, badBase }).toMatchSnapshot();
  });
});

// --- the server address (TODO-089) ---------------------------------------------------------------
// Refused before any request, so these reach no network (a warning-only case would: see the unit
// tests of checkServerUrl and plainHttpServerWarning in cardVerification.test.ts).

describe('the server address (TODO-089)', () => {
  it('refuses plain http to another machine on mainnet', async () => {
    const run = await runCli(['lookup', 'QA1ABC', '--network', 'mainnet', '--server', 'http://symqsl.invalid:1']);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain('On mainnet, symqsl does not talk to a server on another machine over plain http');
  });

  it('refuses it for resubmit of a mainnet file, though --network is not given', async () => {
    const file = join(tmp, 'symqsl-submission-mainnet.json');
    writeFileSync(
      file,
      JSON.stringify({
        format: 'symqsl-submission-v1',
        network: 'mainnet',
        approvalDeadlineUtc: '2026-10-27T00:00:00.000Z',
        submission: {
          signedHashLockPayload: '{"payload":"AA"}',
          signedAggregatePayload: '{"payload":"BB"}',
          aggregateTransactionHash: 'B'.repeat(64),
          hashLockTransactionHash: 'A'.repeat(64),
        },
      }),
    );
    const run = await runCli(['resubmit', file, '--server', 'http://symqsl.invalid:1']);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain('On mainnet, symqsl does not talk to a server on another machine over plain http');
  });

  it('refuses an address that is not http(s) with a host', async () => {
    for (const server of ['http:', 'ftp://symqsl.invalid']) {
      const run = await runCli(['lookup', 'QA1ABC', '--server', server]);
      expect(run.code).toBe(1);
      expect(run.stderr).toMatch(/The server address ".*" (is not a URL|must be http\(s\):\/\/<host>\[:port\])/);
    }
  });
});

describe('attestors without a terminal (TODO-067)', () => {
  const trusted = () => withRecordEnv(() => loadTrustedAttestors(trustedAttestorsPath('testnet')));

  it('changes nothing: only a person may add or remove a trusted attestor', async () => {
    const add = await runCli(['attestors', 'add', publicKeyOf(attestor), '--name', 'Evil']);
    expect(add.code).toBe(1);
    expect(add.stderr).toContain('attestors add needs an interactive terminal');
    expect(trusted()).toEqual([]);

    trustClubA();
    const remove = await runCli(['attestors', 'remove', publicKeyOf(attestor)]);
    expect(remove.code).toBe(1);
    expect(remove.stderr).toContain('attestors remove needs an interactive terminal');
    expect(trusted()).toHaveLength(1);
  });

  it('says so when there is nothing to remove', async () => {
    const run = await runCli(['attestors', 'remove', publicKeyOf(attestor)]);
    expect(run).toMatchObject({ code: 0, stdout: '' });
    expect(run.stderr).toContain('That attestor was not trusted.');
  });
});

describe('approve without a terminal', () => {
  it('sends the approval only with --yes', async () => {
    const pending = pendingCard(approver);
    route(`/qsl/${pending.hash}/pending`, pending.fields);
    const key = { COSIGNER_PRIVATE_KEY: approver.keyPair.privateKey.toString() };
    const sent = `POST /qsl/${pending.hash}/approve`;

    const refused = await runCli(['approve', pending.hash], {}, key);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('approve needs an interactive terminal to confirm, or --yes');
    expect(requests).not.toContain(sent);

    await runCli(['approve', pending.hash, '--yes'], {}, key);
    expect(requests).toContain(sent);
  });
});

describe('signing on mainnet without a terminal (TODO-067)', () => {
  const key = { SENDER_PRIVATE_KEY: issuer.keyPair.privateKey.toString() };
  const claim = ['claim', 'QA2YYY', '--yes', '--network', 'mainnet'];

  beforeEach(() => route('/network/params', { ...PARAMS, network: 'mainnet' }));

  it('refuses in the shell of an AI assistant', async () => {
    const run = await runCli(claim, {}, { ...key, CLAUDECODE: '1' });
    expect(run.code).toBe(1);
    expect(run.stderr).toContain('This looks like an AI assistant running the command');
    expect(requests.filter((request) => request.startsWith('POST'))).toEqual([]);
  });

  it('refuses loosened spending limits before asking the server anything', async () => {
    const run = await runCli([...claim, '--max-fee-xym', '5'], {}, key);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(
      '--max-fee-xym may loosen the default spending limits only in an interactive terminal',
    );
    expect(requests).toEqual([]);
  });
});

describe('create on mainnet without a terminal (TODO-107)', () => {
  const key = { SENDER_PRIVATE_KEY: issuer.keyPair.privateKey.toString() };
  const recipient = approver.keyPair.publicKey.toString();
  const create = ['create', '--qsl-data', 'card.json', '--recipient-public-key', recipient, '--network', 'mainnet'];
  const sender = getFacade('mainnet').network.publicKeyToAddress(issuer.keyPair.publicKey) as Address;

  beforeEach(() => {
    writeFileSync(join(tmp, 'card.json'), JSON.stringify(CARD));
    route('/network/params', { ...PARAMS, network: 'mainnet' });
    route(`/balances/${sender.toString()}`, {
      address: Buffer.from(sender.bytes).toString('hex').toUpperCase(),
      currencyMosaicId: '0',
      amount: '1000000000',
    });
  });

  it('shows the whole card and sends it without a question when the account is named', async () => {
    const run = await runCli([...create, '--expect-account', sender.toString()], {}, key);
    for (const part of [
      'About to issue a QSL card on MAINNET',
      sender.toString(),
      recipient,
      'Server: <SERVER>',
      '10 XYM locked',
      `"toCallsign": "${CARD.toCallsign}"`,
    ]) {
      expect(run.stderr).toContain(part);
    }
    expect(run.stderr).not.toContain('[y/N]');
    expect(requests).toContain('POST /qsl');
  });

  it('refuses loosened spending limits even then, before asking the server anything', async () => {
    const run = await runCli([...create, '--expect-account', sender.toString(), '--max-fee-xym', '5'], {}, key);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(
      '--max-fee-xym may loosen the default spending limits only in an interactive terminal',
    );
    expect(requests).toEqual([]);
  });

  it('sends nothing when it is not', async () => {
    const run = await runCli(create, {}, key);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain('run again with --expect-account');
    expect(requests.filter((request) => request.startsWith('POST'))).toEqual([]);
  });
});

describe('moved record files (TODO-067)', () => {
  it('are named by the commands that judge attestations', async () => {
    for (const args of [['get', CARD_ID], ['attest', 'check', 'QA2YYY'], ['attestors']]) {
      await runCli(args);
      expect(overrideNotes, args.join(' ')).toEqual([
        `NOTE: using "${join(tmp, 'trusted-attestors.testnet')}" for your trusted attestors (SYMQSL_TRUSTED_ATTESTORS_FILE is set).`,
      ]);
    }
    await runCli(['lookup', 'QA2YYY']);
    expect(overrideNotes).toEqual([]);
  });

  it('are named by create --to-callsign, which also uses the accepted keys', async () => {
    writeFileSync(join(tmp, 'card.json'), JSON.stringify(CARD));
    route('/callsigns/QA2YYY', { callsign: 'QA2YYY', scopedMetadataKey: '0', claims: [], truncated: false });
    const run = await runCli(
      ['create', '--qsl-data', 'card.json', '--to-callsign', 'QA2YYY'],
      {},
      { SENDER_PRIVATE_KEY: issuer.keyPair.privateKey.toString() },
    );
    expect(run.stderr).toContain('No account claims QA2YYY');
    expect(overrideNotes.join('\n')).toMatch(/known callsigns \(SYMQSL_KNOWN[^]*trusted attestors \(SYMQSL_TRUSTED/);
  });
});

describe('the guarded ways to a key and to the limits (TODO-067)', () => {
  it('are the only ones cli.ts uses', () => {
    const source = readFileSync(join(REPO_ROOT, 'client', 'cli.ts'), 'utf8');
    // One call each: inside readSigningKey (AI shells) and signingLimits (loosened limits on mainnet).
    expect(source.match(/\breadPrivateKey\(/g)).toHaveLength(1);
    expect(source.match(/\bspendingLimitsFromFlags\(/g)).toHaveLength(1);
  });
});
