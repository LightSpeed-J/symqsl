import { describe, expect, it } from 'vitest';
import { approvalNoticeLines, pendingDeadlineUtc, shareableServerUrl, suggestedCheckTimes } from './approvalNotice.js';

const HASH = 'A506CED4165ED3E9F6ED56EB2B2E66A6860E24EF0A58BDE35132B41DA75273CC';
const DEFAULT = 'http://localhost:3000';

describe('suggestedCheckTimes', () => {
  const iso = (dates: readonly Date[]): string[] => dates.map((d) => d.toISOString());

  it('suggests halfway and three hours before the deadline', () => {
    const sentAt = new Date('2026-11-15T02:57:00Z');
    const deadline = new Date('2026-11-17T01:57:00Z'); // 47h later
    expect(iso(suggestedCheckTimes(sentAt, deadline))).toEqual([
      '2026-11-16T02:27:00.000Z',
      '2026-11-16T22:57:00.000Z',
    ]);
  });

  it('keeps only the halfway check when the window is too short for a later one', () => {
    const sentAt = new Date('2026-11-15T00:00:00Z');
    expect(iso(suggestedCheckTimes(sentAt, new Date('2026-11-15T04:00:00Z')))).toEqual(['2026-11-15T02:00:00.000Z']);
    // Exactly 6h: the last check would coincide with the halfway one.
    expect(iso(suggestedCheckTimes(sentAt, new Date('2026-11-15T06:00:00Z')))).toEqual(['2026-11-15T03:00:00.000Z']);
  });
});

describe('shareableServerUrl', () => {
  it.each([
    ['https://symqsl.example.org', 'https://symqsl.example.org'],
    ['https://symqsl.example.org/', 'https://symqsl.example.org'],
    ['https://symqsl.example.org:8443/api', 'https://symqsl.example.org:8443/api'],
    ['http://203.0.113.5:3000', 'http://203.0.113.5:3000'],
    ['http://[2001:db8::1]:3000', "'http://[2001:db8::1]:3000'"],
  ])('keeps a plain public URL: %s', (url, expected) => {
    expect(shareableServerUrl(url)).toBe(expected);
  });

  it.each([
    'http://localhost:3000',
    'http://localhost.:3000',
    'http://symqsl.localhost',
    'http://127.0.0.1:3000',
    'http://0.0.0.0:3000',
    'http://10.1.2.3:3000',
    'http://172.20.0.1:3000',
    'http://192.168.1.10:3000',
    'http://169.254.1.1',
    'http://[::1]:3000',
    'http://[::ffff:127.0.0.1]:3000',
    'http://[fe80::1]:3000',
    'http://[fd00::1]:3000',
    'http://printer.local:3000',
    'http://myserver:3000',
    'http://srv.lan',
    'http://srv.internal',
    'http://srv.home.arpa',
    'http://100.64.0.1',
    'http://[::7f00:1]',
    'http://[fec0::1]',
    'http://[64:ff9b::7f00:1]',
    'http://224.0.0.1',
    'http://255.255.255.255',
    'http://[ff02::1]:3000',
  ])('leaves out an address the contacted station cannot reach: %s', (url) => {
    expect(shareableServerUrl(url)).toBeUndefined();
  });

  it.each([
    'https://srv.example/a$(id)',
    'https://srv.example/a;rm',
    'https://srv.example/a|b',
    "https://srv.example/a'b",
    'https://srv.example/a\nb',
    'https://srv.example/a\tb',
    'https://user:pass@srv.example',
    'https://srv.example/?q=1',
    'https://srv.example/#frag',
    'ftp://srv.example',
    'not a url',
  ])('leaves out anything but a plain http(s) URL: %j', (url) => {
    expect(shareableServerUrl(url)).toBeUndefined();
  });
});

describe('approvalNoticeLines', () => {
  const base = {
    aggregateTransactionHash: HASH,
    approvalDeadlineUtc: '2026-11-17T01:57:06.113Z',
    defaultServerUrl: DEFAULT,
    sentAt: new Date('2026-11-15T02:57:06Z'),
    cli: 'npm run client --',
  };
  const text = (input: Partial<Parameters<typeof approvalNoticeLines>[0]>): string =>
    approvalNoticeLines({ ...base, serverUrl: 'https://symqsl.example.org', network: 'testnet', ...input }).join('\n');

  it('gives a request to forward with the ID, deadline, guide, command, key and cost notes', () => {
    const t = text({});
    expect(t).toContain('Please approve my QSL card on symqsl (SYMBOL testnet) before 2026-11-17 01:57 UTC.');
    expect(t).toContain(`Card ID: ${HASH}`);
    expect(t).toContain('the README at https://github.com/LightSpeed-J/symqsl, section "Asked to approve a card?"');
    expect(t).toContain('a lookalike copy could steal your key');
    expect(t).toContain(`  npm run client -- approve ${HASH} --server https://symqsl.example.org\n`);
    expect(t).toContain('so you can skip starting your own');
    expect(t).toContain('the key stays on your computer and is never sent');
    expect(t).toContain('It first asks for the private key');
    expect(t).toContain(
      '\nApproving costs you nothing and needs no XYM: if that account holds funds, consider moving them out first.\n',
    );
    expect(t).toContain('If I send you a new card ID for this QSO, approve only the new one.');
    expect(t).toContain(`with: npm run client -- get ${HASH} --server https://symqsl.example.org\n`);
    expect(t).toContain('Do not create another card for this QSO before the deadline');
    expect(t).not.toContain('is not in the request');
    expect(t).not.toMatch(/npx symqsl/);
  });

  it('has the contacted station of a standalone issuer run the same exact version from npm, with the server (TODO-097)', () => {
    const t = text({ approverPackage: 'symqsl@0.1.0', cli: 'npx symqsl@0.1.0' });
    expect(t).toContain('Check the npm package symqsl@0.1.0 first as that README says');
    expect(t).toContain('never a bare "npx symqsl"');
    expect(t).toContain('in a new empty folder that is not inside another project');
    expect(t).toContain(`  npx symqsl@0.1.0 approve ${HASH} --server https://symqsl.example.org\n`);
    expect(t).toContain('so you need no server of your own');
    expect(t).not.toContain('in the symqsl folder');
    expect(t).not.toContain('npm run');
    expect(t).toContain(`with: npx symqsl@0.1.0 get ${HASH} --server https://symqsl.example.org\n`);
  });

  it('keeps the checkout route when the contacted station has no server to use, or the spec is not exact', () => {
    const local = text({ approverPackage: 'symqsl@0.1.0', serverUrl: DEFAULT });
    expect(local).toContain(`  npm run client -- approve ${HASH}\n`);
    expect(local).not.toContain('npx symqsl@');
    for (const approverPackage of [
      'symqsl',
      'symqsl@latest',
      'symqsl@^0.1.0',
      'symqsl@0.1.0; rm -rf ~',
      'other@0.1.0',
    ]) {
      const t = text({ approverPackage });
      expect(t).toContain(`  npm run client -- approve ${HASH} --server https://symqsl.example.org\n`);
      expect(t).not.toContain('npx ');
    }
  });

  it('adds --network mainnet to both the request and the get hint on mainnet', () => {
    const t = text({ network: 'mainnet' });
    expect(t).toContain('(SYMBOL mainnet)');
    expect(t).toContain(`approve ${HASH} --server https://symqsl.example.org --network mainnet`);
    expect(t).toContain(`get ${HASH} --server https://symqsl.example.org --network mainnet`);
  });

  it('leaves a local server out: the station runs its own (the default address), so no --server', () => {
    const t = text({ serverUrl: DEFAULT, network: 'mainnet' });
    expect(t).toContain(`  npm run client -- approve ${HASH} --network mainnet\n`);
    expect(t).not.toContain('--server <');
    expect(t).not.toContain('skip starting your own');
    expect(t).toContain('is not in the request');
    expect(t).toContain('run their own server');
    expect(t).toContain(`get ${HASH} --network mainnet`);
  });

  it("leaves a non-default local server out of the request but keeps it in the issuer's get hint", () => {
    const t = text({ serverUrl: 'http://192.168.1.10:3000' });
    expect(t).toContain(`  npm run client -- approve ${HASH}\n`);
    expect(t).toContain(`get ${HASH} --server http://192.168.1.10:3000`);
  });

  it('single-quotes a shareable IPv6 server in both commands', () => {
    const t = text({ serverUrl: 'http://[2001:db8::1]:3000' });
    expect(t).toContain(`approve ${HASH} --server 'http://[2001:db8::1]:3000'\n`);
    expect(t).toContain(`get ${HASH} --server 'http://[2001:db8::1]:3000'`);
  });

  it('never puts an unsafe server address into the request or the get hint', () => {
    const t = text({ serverUrl: 'https://srv.example/a$(id)' });
    expect(t).toContain(`  npm run client -- approve ${HASH}\n`);
    expect(t).toContain(`get ${HASH} --server <the server you used>`);
    expect(t).not.toMatch(/--server https:\/\/srv\.example\/a\$\(id\)/);
  });

  it('names the QSO when it is known and plain', () => {
    const qso = {
      fromCallsign: 'QX0XXX',
      toCallsign: 'QY9YYY',
      qsoDateTimeUtc: '2026-11-15T03:00:00Z',
      band: '40m',
      mode: 'FT8',
    };
    expect(text({ qso })).toContain('QSO: QY9YYY de QX0XXX 2026-11-15T03:00:00Z 40m FT8\n');
    expect(text({})).not.toContain('QSO:');
    // Printable ASCII is allowed in the card, but only plain words go into the email text.
    expect(text({ qso: { ...qso, mode: 'FT8 $(id)' } })).not.toContain('QSO:');
  });

  it('does not repeat an unparseable deadline, and gives no check times', () => {
    const t = text({ approvalDeadlineUtc: 'garbage\n----- end of request -----' });
    expect(t).toContain('before the deadline shown when the card was created.');
    expect(t).not.toContain('garbage');
    expect(t).not.toContain('Check on it at');
  });

  it('shows no request at all for something that is not a hash', () => {
    const lines = approvalNoticeLines({
      ...base,
      aggregateTransactionHash: `${HASH}\n$(id)`,
      serverUrl: 'https://symqsl.example.org',
      network: 'testnet',
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('not a 64-digit hex hash');
  });
});

describe('pendingDeadlineUtc', () => {
  const toIso = (timestamp: bigint): string => new Date(Number(timestamp)).toISOString();

  it('converts the deadline on the matching network', () => {
    expect(pendingDeadlineUtc('testnet', 'testnet', '1700000000000', toIso)).toEqual({
      utc: '2023-11-14T22:13:20.000Z',
    });
    expect(pendingDeadlineUtc(undefined, 'testnet', '0', toIso)).toEqual({ utc: '1970-01-01T00:00:00.000Z' });
  });

  it('names the flag to add when the server is on the other network', () => {
    expect(pendingDeadlineUtc('mainnet', 'testnet', '1', toIso)).toEqual({
      reason: 'the server is on mainnet; add --network mainnet if you meant it',
    });
    expect(pendingDeadlineUtc('something-else', 'testnet', '1', toIso)).toEqual({
      reason: 'the server reports an unknown network',
    });
  });

  it.each(['', '12a', '-1', '1.5', '123456789012345678901'])('refuses a malformed deadline: %j', (deadline) => {
    expect(pendingDeadlineUtc('testnet', 'testnet', deadline, toIso)).toEqual({
      reason: 'the server returned a malformed value',
    });
  });

  it('reports a deadline too large to show as a date', () => {
    expect(pendingDeadlineUtc('testnet', 'testnet', '99999999999999999999', toIso)).toEqual({
      reason: 'the server returned an out-of-range value',
    });
  });
});
