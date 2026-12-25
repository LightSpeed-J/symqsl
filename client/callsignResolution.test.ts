import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Address } from 'symbol-sdk/symbol';
import { describe, expect, it } from 'vitest';
import { encodeCallsignClaim } from '../src/directory/callsign.js';
import {
  checkedClaims,
  decideRecipient,
  recipientFlagsError,
  resolveFromClaims,
  toCallsignMismatch,
} from './callsignResolution.js';
import { getFacade } from './facade.js';
import { knownCallsignsPath, loadKnownCallsigns, rememberCallsign } from './knownCallsigns.js';
import { accountFromPrivateKey } from './transactionBuilder.js';

const facade = getFacade('testnet');
const accountA = accountFromPrivateKey(facade, '1'.repeat(64));
const accountB = accountFromPrivateKey(facade, '2'.repeat(64));

function entry(account: typeof accountA, callsign = 'QA1ABC', network: 'testnet' | 'mainnet' = 'testnet') {
  const address = facade.network.publicKeyToAddress(account.keyPair.publicKey) as Address;
  return {
    address: Buffer.from(address.bytes).toString('hex').toUpperCase(),
    publicKey: account.keyPair.publicKey.toString(),
    value: Buffer.from(encodeCallsignClaim({ network, callsign })).toString('hex'),
  };
}

const lookup = (claims: ReturnType<typeof entry>[], truncated = false) => ({
  callsign: 'QA1ABC',
  scopedMetadataKey: '8B4AA49E2E10D834',
  claims,
  truncated,
});

describe('checkedClaims', () => {
  it('keeps entries that hold up locally, in base32 address form, without duplicates', () => {
    const result = checkedClaims(facade, 'testnet', 'qa1abc', lookup([entry(accountA), entry(accountA)]));
    expect(result).toEqual({
      claims: [
        {
          address: (facade.network.publicKeyToAddress(accountA.keyPair.publicKey) as Address).toString(),
          publicKey: accountA.keyPair.publicKey.toString(),
        },
      ],
      rejected: 0,
    });
  });

  it('rejects a key that does not derive the address, and claims of another callsign or network', () => {
    const swapped = { ...entry(accountA), publicKey: accountB.keyPair.publicKey.toString() };
    const result = checkedClaims(
      facade,
      'testnet',
      'QA1ABC',
      lookup([
        swapped,
        entry(accountB, 'Q1AW'),
        entry(accountB, 'QA1ABC', 'mainnet'),
        { ...entry(accountB), value: 'zz' },
      ]),
    );
    expect(result).toEqual({ claims: [], rejected: 4 });
  });
});

describe('resolveFromClaims', () => {
  const [a, b] = [entry(accountA), entry(accountB)].map((e) => ({ address: e.address, publicKey: e.publicKey }));

  it('resolves exactly one claim as unverified, and never picks among several or from a truncated list', () => {
    expect(resolveFromClaims([], false)).toEqual({ kind: 'none' });
    expect(resolveFromClaims([a], false)).toEqual({ kind: 'unverified', claim: a });
    expect(resolveFromClaims([a, b], false)).toEqual({ kind: 'ambiguous', claims: [a, b] });
    expect(resolveFromClaims([a], true)).toEqual({ kind: 'ambiguous', claims: [a] });
  });
});

describe('known callsigns (trust on first use)', () => {
  it('keeps one file per network, honouring SYMQSL_KNOWN_CALLSIGNS_FILE and XDG_CONFIG_HOME', () => {
    const saved = { file: process.env.SYMQSL_KNOWN_CALLSIGNS_FILE, xdg: process.env.XDG_CONFIG_HOME };
    try {
      process.env.SYMQSL_KNOWN_CALLSIGNS_FILE = '/x/known';
      expect(knownCallsignsPath('testnet')).toBe('/x/known.testnet');
      expect(knownCallsignsPath('mainnet')).toBe('/x/known.mainnet');
      delete process.env.SYMQSL_KNOWN_CALLSIGNS_FILE;
      process.env.XDG_CONFIG_HOME = '/cfg';
      expect(knownCallsignsPath('mainnet')).toBe(join('/cfg', 'symqsl', 'known-callsigns-mainnet.json'));
      process.env.XDG_CONFIG_HOME = '';
      expect(knownCallsignsPath('testnet')).toBe(join(homedir(), '.config', 'symqsl', 'known-callsigns-testnet.json'));
    } finally {
      for (const [name, value] of [
        ['SYMQSL_KNOWN_CALLSIGNS_FILE', saved.file],
        ['XDG_CONFIG_HOME', saved.xdg],
      ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it('starts empty, remembers keys owner-only, and refuses a corrupt file', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'symqsl-known-')), 'nested', 'known.json');
    expect(loadKnownCallsigns(path).size).toBe(0);
    rememberCallsign(path, 'QA1ABC', 'ab'.repeat(32));
    rememberCallsign(path, 'Q1AW', 'cd'.repeat(32));
    expect(loadKnownCallsigns(path)).toEqual(
      new Map([
        ['QA1ABC', 'AB'.repeat(32)],
        ['Q1AW', 'CD'.repeat(32)],
      ]),
    );
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ format: 'symqsl-known-callsigns-v1' });
    writeFileSync(path, '{"format":"other"}');
    expect(() => loadKnownCallsigns(path)).toThrow('move it aside');
  });

  it.skipIf(process.platform === 'win32')(
    'refuses a symlink, a group/world-writable file, or a file in such a folder',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'symqsl-known-'));
      const real = join(dir, 'real.json');
      rememberCallsign(real, 'QA1ABC', 'ab'.repeat(32));
      const link = join(dir, 'link.json');
      symlinkSync(real, link);
      expect(() => loadKnownCallsigns(link)).toThrow('symbolic link');
      chmodSync(real, 0o620);
      expect(() => loadKnownCallsigns(real)).toThrow('writable by others');
      const looseDir = join(dir, 'loose');
      mkdirSync(looseDir);
      const inLoose = join(looseDir, 'known.json');
      rememberCallsign(inLoose, 'QA1ABC', 'ab'.repeat(32));
      chmodSync(looseDir, 0o777);
      expect(() => loadKnownCallsigns(inLoose)).toThrow('writable by others');
      // Also before the first write, so it can't work once and then fail.
      expect(() => loadKnownCallsigns(join(looseDir, 'missing.json'))).toThrow('writable by others');
    },
  );
});

describe('recipientFlagsError', () => {
  it('needs a key or a callsign, and --accept-unverified only with --to-callsign', () => {
    expect(recipientFlagsError({ acceptUnverified: false })).toMatch(/requires --recipient-public-key/);
    expect(recipientFlagsError({ recipientPublicKey: 'AB', acceptUnverified: true })).toMatch(
      /only applies with --to-callsign/,
    );
    expect(recipientFlagsError({ recipientPublicKey: 'AB', acceptUnverified: false })).toBeUndefined();
    expect(recipientFlagsError({ toCallsign: 'QA1ABC', acceptUnverified: true })).toBeUndefined();
  });
});

describe('decideRecipient', () => {
  const claimA = { address: 'A', publicKey: accountA.keyPair.publicKey.toString() };
  const claimB = { address: 'B', publicKey: accountB.keyPair.publicKey.toString() };
  const base = {
    toCallsign: 'QA1ABC',
    cardToCallsign: 'QA1ABC',
    claims: [claimA],
    truncated: false,
    network: 'testnet' as const,
    acceptUnverified: false,
    interactive: true,
    cli: 'symqsl',
  };
  const refusal = (input: Parameters<typeof decideRecipient>[0]) => {
    const decision = decideRecipient(input);
    if (decision.kind !== 'refuse') throw new Error(`expected a refusal, got ${decision.kind}`);
    return decision.message;
  };

  it('uses exactly one attested claim without asking, even among unattested ones (TODO-023)', () => {
    expect(
      decideRecipient({ ...base, claims: [claimA, claimB], attested: [claimB.publicKey], interactive: false }),
    ).toEqual({ kind: 'attested', claim: claimB, unattestedOthers: 1, consent: 'none' });
  });

  it('asks before the first use of an attested key on mainnet (TODO-067)', () => {
    const mainnet = { ...base, network: 'mainnet' as const, attested: [claimA.publicKey] };
    expect(decideRecipient(mainnet)).toMatchObject({ kind: 'attested', consent: 'ask' });
    // --accept-unverified is not a way round it.
    for (const acceptUnverified of [false, true]) {
      expect(refusal({ ...mainnet, interactive: false, acceptUnverified })).toMatch(/first use of an attested key/);
    }
    expect(decideRecipient({ ...mainnet, interactive: false, previousPublicKey: claimA.publicKey })).toMatchObject({
      kind: 'attested',
      consent: 'none',
    });
  });

  it('asks before an explicit key replaces a different accepted one (TODO-067)', () => {
    const changed = { ...base, previousPublicKey: claimB.publicKey, explicitPublicKey: claimA.publicKey };
    expect(decideRecipient(changed)).toMatchObject({ remember: true, replaces: claimB.publicKey });
    for (const acceptUnverified of [false, true]) {
      expect(refusal({ ...changed, interactive: false, acceptUnverified })).toMatch(/would replace it/);
    }
    // Nothing is replaced when no claim backs the key, or when it is the accepted one.
    const unbacked = decideRecipient({ ...changed, claims: [], interactive: false });
    expect(unbacked).toMatchObject({ kind: 'explicit', remember: false });
    expect(unbacked).not.toHaveProperty('replaces');
    expect(unbacked.kind === 'explicit' && unbacked.warnings[1]).toMatch(/differs from the key you accepted/);
    expect(decideRecipient({ ...changed, previousPublicKey: claimA.publicKey })).not.toHaveProperty('replaces');
  });

  it('refuses several attested claims, or one when the list or its checks were incomplete', () => {
    const both = [claimA.publicKey, claimB.publicKey];
    expect(refusal({ ...base, claims: [claimA, claimB], attested: both })).toContain('more than one account');
    expect(refusal({ ...base, truncated: true, attested: [claimA.publicKey] })).toContain('incomplete');
    expect(refusal({ ...base, attested: [claimA.publicKey], attestationsIncomplete: true })).toContain('incomplete');
  });

  it('never lets an attestation replace a key accepted before (TOFU)', () => {
    expect(refusal({ ...base, attested: [claimA.publicKey], previousPublicKey: claimB.publicKey })).toContain(
      'attested for a DIFFERENT key',
    );
  });

  it('on mainnet, records a first explicit key only after a person confirmed it (TODO-067)', () => {
    const first = { ...base, network: 'mainnet' as const, explicitPublicKey: claimA.publicKey };
    expect(decideRecipient(first)).toMatchObject({ kind: 'explicit', remember: true, firstOnMainnet: true });
    const unattended = decideRecipient({ ...first, interactive: false });
    expect(unattended).toMatchObject({ kind: 'explicit', remember: false });
    expect(unattended.kind === 'explicit' && unattended.warnings[0]).toMatch(/not recorded as accepted/);
    // Nothing to ask when nothing would be recorded, or the key is the accepted one.
    for (const input of [{ claims: [] }, { previousPublicKey: claimA.publicKey }]) {
      expect(decideRecipient({ ...first, ...input })).not.toHaveProperty('firstOnMainnet');
    }
  });

  it('accepts a single claim as unverified, asking unless --accept-unverified was given', () => {
    expect(decideRecipient(base)).toEqual({ kind: 'unverified', claim: claimA, seenBefore: false, consent: 'ask' });
    expect(decideRecipient({ ...base, acceptUnverified: true, interactive: false })).toEqual({
      kind: 'unverified',
      claim: claimA,
      seenBefore: false,
      consent: 'flag',
    });
    expect(decideRecipient({ ...base, previousPublicKey: claimA.publicKey })).toMatchObject({ seenBefore: true });
  });

  it('matches the card by its base callsign (decision D3)', () => {
    expect(decideRecipient({ ...base, cardToCallsign: 'QA1ABC/P' }).kind).toBe('unverified');
    expect(decideRecipient({ ...base, cardToCallsign: 'QA1ABC/Q1AWX' }).kind).toBe('unverified');
    expect(refusal({ ...base, cardToCallsign: 'Q1AW' })).toMatch(/is not the base callsign \(Q1AW\)/);
    expect(refusal({ ...base, cardToCallsign: 'QA1ABC/VK2ABCD' })).toMatch(/is not the base callsign/);
    expect(refusal({ ...base, cardToCallsign: 'QA1ABC/VK2ABC' })).toMatch(/cannot be determined/);
  });

  it('refuses when nobody, or more than one account, claims the callsign, or the list is incomplete', () => {
    expect(refusal({ ...base, claims: [] })).toMatch(/No account claims QA1ABC\. Ask the station to run "symqsl claim/);
    expect(refusal({ ...base, claims: [], truncated: true })).toMatch(/the list was incomplete/);
    expect(refusal({ ...base, claims: [claimA, claimB] })).toMatch(/more than one account/);
    expect(refusal({ ...base, truncated: true })).toMatch(/or the list was incomplete/);
  });

  it('refuses a key that changed since it was accepted, even with --accept-unverified', () => {
    for (const flags of [{}, { acceptUnverified: true }]) {
      expect(refusal({ ...base, ...flags, previousPublicKey: claimB.publicKey })).toMatch(/DIFFERENT key/);
    }
    // The way back: the station's new key, passed explicitly, is recorded once the card is sent.
    expect(
      decideRecipient({ ...base, previousPublicKey: claimB.publicKey, explicitPublicKey: claimA.publicKey }),
    ).toMatchObject({ kind: 'explicit', remember: true });
  });

  it('on mainnet, lets --accept-unverified only re-use a key accepted before', () => {
    const mainnet = { ...base, network: 'mainnet' as const, acceptUnverified: true };
    expect(refusal({ ...mainnet, interactive: false })).toMatch(/only re-uses a key you accepted before/);
    // With a terminal, a first use is asked even though the flag was given.
    expect(decideRecipient(mainnet)).toMatchObject({ kind: 'unverified', consent: 'ask', seenBefore: false });
    expect(decideRecipient({ ...mainnet, interactive: false, previousPublicKey: claimA.publicKey })).toMatchObject({
      kind: 'unverified',
      consent: 'flag',
      seenBefore: true,
    });
  });

  it('refuses without a terminal unless --accept-unverified was given', () => {
    expect(refusal({ ...base, interactive: false })).toMatch(/needs an interactive confirmation/);
  });

  it('uses an explicit --recipient-public-key as given, warning when no claim has it', () => {
    expect(decideRecipient({ ...base, explicitPublicKey: claimA.publicKey.toLowerCase() })).toEqual({
      kind: 'explicit',
      publicKey: claimA.publicKey.toLowerCase(),
      warnings: [],
      remember: true,
    });
    const decision = decideRecipient({ ...base, claims: [], truncated: true, explicitPublicKey: claimB.publicKey });
    expect(decision).toMatchObject({ kind: 'explicit', publicKey: claimB.publicKey, remember: false });
    expect(decision.kind === 'explicit' && decision.warnings[0]).toMatch(/not among the keys claiming QA1ABC/);
    // The card must still match, so the key can't silently go to another station's card.
    expect(refusal({ ...base, cardToCallsign: 'Q1AW', explicitPublicKey: claimA.publicKey })).toMatch(
      /not the base callsign/,
    );
  });
});

describe('toCallsignMismatch (TODO-058 (4))', () => {
  it('accepts a card whose toCallsign reduces to the flag', () => {
    expect(toCallsignMismatch('QA1ABC', 'QA1ABC/P')).toBeUndefined();
  });

  it('names the mismatch, or an undeterminable base, before any key is read', () => {
    expect(toCallsignMismatch('QA1ABC', 'QA2XYZ')).toContain('is not the base callsign (QA2XYZ)');
    expect(toCallsignMismatch('QA1ABC', 'QA1ABC/QA2XYZ')).toContain('cannot be determined');
  });
});
