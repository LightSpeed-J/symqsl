import type { SymbolNetwork } from './facade.js';

/**
 * What the issuer is told once a card is sent (TODO-060, the operating rule in the user guide §6):
 * a request ready to forward to the contacted station, when to check on the card, and not to
 * re-create it before the deadline. Pure, so the wording is testable without a server.
 */
export interface ApprovalNoticeInput {
  readonly aggregateTransactionHash: string;
  /** The aggregate's deadline, ISO 8601 UTC. */
  readonly approvalDeadlineUtc: string;
  /** The symqsl server the card was sent through; the contacted station needs one on the same network. */
  readonly serverUrl: string;
  /** The CLI's default server: a `get` hint only names `--server` when another one was used. */
  readonly defaultServerUrl: string;
  readonly network: SymbolNetwork;
  /** When the card was sent (now, in the CLI). */
  readonly sentAt: Date;
  /** The command prefix for the issuer's own follow-up commands (e.g. `npm run client --`). */
  readonly cli: string;
  /**
   * The standalone package the issuer runs, as an exact spec (`symqsl@0.1.0`); absent when the issuer
   * runs a repository checkout. With a server the contacted station can use, the request then has them
   * run that same version from npm (TODO-097); otherwise it keeps the checkout route.
   */
  readonly approverPackage?: string;
  /** The QSO, so the contacted station recognises it; absent where unknown (resubmit). */
  readonly qso?: QsoSummary;
}

/** The fields of the card that identify the QSO to the contacted station. */
export interface QsoSummary {
  readonly fromCallsign: string;
  readonly toCallsign: string;
  readonly qsoDateTimeUtc: string;
  readonly band: string;
  readonly mode: string;
}

/** How long before the deadline the last check is suggested. */
const LAST_CHECK_BEFORE_DEADLINE_MS = 3 * 60 * 60 * 1000;

/**
 * When the issuer should check on the card: about halfway to the deadline, and a few hours before
 * it. The second is dropped when the window is too short for it to come after the first.
 */
export function suggestedCheckTimes(sentAt: Date, deadline: Date): readonly Date[] {
  const halfway = new Date(sentAt.getTime() + (deadline.getTime() - sentAt.getTime()) / 2);
  const last = new Date(deadline.getTime() - LAST_CHECK_BEFORE_DEADLINE_MS);
  return last.getTime() > halfway.getTime() ? [halfway, last] : [halfway];
}

/** Letters, digits, dots and hyphens (a DNS name or IPv4), or a bracketed IPv6 literal; optional port and plain path. */
const PLAIN_SERVER_URL = /^https?:\/\/([A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(:\d{1,5})?(\/[A-Za-z0-9._~/-]*)?$/;

/** Name suffixes used only inside a home or office network. */
const LOCAL_NAME_SUFFIXES = ['.localhost', '.local', '.lan', '.internal', '.home.arpa'];

/**
 * Hosts on the issuer's own machine or local network, which the contacted station cannot reach.
 * Best-effort: it only decides whether the address is offered to the contacted station; the
 * character allow-list, not this, is what keeps the request safe to paste.
 */
function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || LOCAL_NAME_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  // A single-label name (no dot, not an IP literal) only resolves on the local network.
  if (!host.includes('.') && !host.startsWith('[')) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    return (
      a === 0 ||
      a === 10 ||
      a >= 224 || // multicast, reserved and broadcast
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  if (host.startsWith('[')) {
    const ipv6 = host.slice(1, -1);
    // Loopback, unspecified, IPv4-mapped or -compatible (could hide any of the above), link-local,
    // site-local, unique local.
    return (
      ipv6.startsWith('::') ||
      ipv6.startsWith('64:ff9b:') ||
      ipv6.startsWith('ff') ||
      /^fe[89a-f]/.test(ipv6) ||
      /^f[cd]/.test(ipv6)
    );
  }
  return false;
}

/**
 * A server URL reduced to a plain http(s) origin and path made only of characters a shell does not
 * interpret — no credentials, query, fragment or line breaks — or undefined if it is anything else.
 */
function plainServerUrl(serverUrl: string): URL | undefined {
  let url: URL;
  try {
    url = new URL(serverUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  if (url.username || url.password || url.search || url.hash) return undefined;
  // Checked on the original text too: URL parsing silently drops tabs and line breaks.
  if (!PLAIN_SERVER_URL.test(serverUrl.replace(/\/$/, ''))) return undefined;
  return url;
}

/**
 * The URL as one shell word. The allowed characters need no quoting, except the brackets of an
 * IPv6 literal, which zsh would treat as a glob; single quotes are safe as the URL never holds one.
 */
function shownUrl(url: URL): string {
  const shown = `${url.origin}${url.pathname}`.replace(/\/$/, '');
  return shown.includes('[') ? `'${shown}'` : shown;
}

/**
 * The server URL as it may appear in the request the issuer forwards, or undefined when it must not.
 * The request is meant to be pasted into the contacted station's shell, so only a plain URL (see
 * {@link plainServerUrl}) is allowed, and never an address on the issuer's own machine or network,
 * which the contacted station cannot reach.
 */
export function shareableServerUrl(serverUrl: string): string | undefined {
  const url = plainServerUrl(serverUrl);
  return url && !isLocalHost(url.hostname) ? shownUrl(url) : undefined;
}

const AGGREGATE_HASH = /^[0-9A-Fa-f]{64}$/;

/**
 * Where the contacted station learns to set up and approve: the README section written for them. It
 * covers both routes the request can give: the standalone package at the issuer's exact version
 * (`npx symqsl@<version>`, checked first as SECURITY.md says), when the issuer's server can be named,
 * or a repository checkout with its own local server. Never a bare `npx symqsl`, which runs whatever
 * is newest on the registry under the name.
 */
const APPROVE_GUIDE = 'the README at https://github.com/LightSpeed-J/symqsl, section "Asked to approve a card?"';
const CHECKOUT_APPROVE_COMMAND = 'npm run client -- approve';

/** An exact standalone package spec: only such a value may enter text meant for someone else's shell. */
const PACKAGE_SPEC = /^symqsl@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** One word of a QSO field: shown only if made of characters that read unambiguously in an email. */
const QSO_WORD = /^[A-Za-z0-9/:.+_-]{1,40}$/;

/** "QA1ABC de QA1ZZZ 2026-11-15T03:00:00Z 40m FT8", or undefined if any field is odd. */
function qsoLine(qso: QsoSummary): string | undefined {
  const words = [qso.toCallsign, 'de', qso.fromCallsign, qso.qsoDateTimeUtc, qso.band, qso.mode];
  return words.every((word) => QSO_WORD.test(word)) ? words.join(' ') : undefined;
}

/** ISO 8601 UTC to the minute, the way operators write UTC times ("2026-11-17 01:57 UTC"). */
function utcMinute(date: Date): string {
  // Cut at the minute rather than at a fixed width: years beyond 9999 have more digits.
  return `${date.toISOString().replace(/T(\d\d:\d\d).*$/, ' $1')} UTC`;
}

/** The lines the CLI prints to stderr after a card was sent. */
export function approvalNoticeLines(input: ApprovalNoticeInput): string[] {
  if (!AGGREGATE_HASH.test(input.aggregateTransactionHash)) {
    // Not reachable from create (the hash is computed locally) and refused by resubmit's file check;
    // a backstop so nothing but a hash ever lands in text meant for someone else's shell.
    return ['The card ID is not a 64-digit hex hash, so no request is shown; check the card with get.'];
  }
  const hash = input.aggregateTransactionHash;
  const deadline = new Date(input.approvalDeadlineUtc);
  const deadlineValid = !Number.isNaN(deadline.getTime());
  // Only a parsed date is shown: the raw string may come from a hand-edited submission file.
  const deadlineText = deadlineValid ? utcMinute(deadline) : 'the deadline shown when the card was created';
  const networkName = input.network === 'mainnet' ? 'SYMBOL mainnet' : 'SYMBOL testnet';
  const networkFlag = input.network === 'mainnet' ? ' --network mainnet' : '';
  const serverForThem = shareableServerUrl(input.serverUrl);

  const qso = input.qso && qsoLine(input.qso);
  const serverFlag = serverForThem === undefined ? '' : ` --server ${serverForThem}`;
  // The standalone route needs a server the contacted station can reach: without one they must run
  // their own, which needs a checkout.
  const approverPackage =
    serverForThem !== undefined && input.approverPackage !== undefined && PACKAGE_SPEC.test(input.approverPackage)
      ? input.approverPackage
      : undefined;
  const howToRun =
    approverPackage === undefined
      ? [
          'Then, in the symqsl folder, run:',
          `  ${CHECKOUT_APPROVE_COMMAND} ${hash}${serverFlag}${networkFlag}`,
          ...(serverForThem === undefined
            ? []
            : ['This uses my symqsl server, so you can skip starting your own (the "npm run dev" step).']),
        ]
      : [
          `Check the npm package ${approverPackage} first as that README says (its Provenance must name that`,
          'repository), then, in a new empty folder that is not inside another project (e.g. made with mktemp -d),',
          'run exactly this command, with this exact version (never a bare "npx symqsl"):',
          `  npx ${approverPackage} approve ${hash}${serverFlag}${networkFlag}`,
          'This uses my symqsl server, so you need no server of your own.',
        ];

  const lines = [
    `The card expires unless the contacted station approves it before ${deadlineText}; the hash lock bond is then ` +
      'forfeited. Send them the request below (the pending list may miss cards, so do not rely on it).',
    '',
    '----- request to send to the contacted station -----',
    `Please approve my QSL card on symqsl (${networkName}) before ${deadlineText}.`,
    ...(qso ? [`QSO: ${qso}`] : []),
    `Card ID: ${hash}`,
    `How to set up and approve: see ${APPROVE_GUIDE}.`,
    'Check that address yourself: a lookalike copy could steal your key.',
    ...howToRun,
    'It first asks for the private key of the SYMBOL account whose public key you gave me (or that claimed your',
    'callsign); the key stays on your computer and is never sent. It then shows the QSO and asks before signing.',
    'Approving costs you nothing and needs no XYM: if that account holds funds, consider moving them out first.',
    'If I send you a new card ID for this QSO, approve only the new one. If you will not approve this one, please',
    'tell me.',
    '----- end of request -----',
    '',
  ];
  if (serverForThem === undefined) {
    lines.push(
      `Your server (${JSON.stringify(input.serverUrl)}) is not in the request: the contacted station cannot use it ` +
        '(it is on your own machine or network, or its address is not a plain http(s) URL). The guide linked in the ' +
        'request has them run their own server, which reaches the same chain.',
    );
  }
  if (deadlineValid) {
    lines.push(
      `Check on it at ${suggestedCheckTimes(input.sentAt, deadline).map(utcMinute).join(' and ')} with: ` +
        `${input.cli} get ${hash}${ownServerFlags(input)}`,
    );
  }
  lines.push(
    'Do not create another card for this QSO before the deadline (if both are approved you get a duplicate and lock ' +
      'two bonds), unless the contacted station tells you it will not approve this one.',
  );
  return lines;
}

/** The issuer's own command to check the card (as the notice prints it; also used for `.ics` reminders). */
export function issuerGetCommand(
  input: Pick<ApprovalNoticeInput, 'aggregateTransactionHash' | 'serverUrl' | 'defaultServerUrl' | 'network' | 'cli'>,
): string {
  return `${input.cli} get ${input.aggregateTransactionHash.toUpperCase()}${ownServerFlags(input)}`;
}

/** The flags the issuer's own `get` needs to reach the same server on the same network. */
function ownServerFlags(input: Pick<ApprovalNoticeInput, 'serverUrl' | 'defaultServerUrl' | 'network'>): string {
  let flags = '';
  if (input.serverUrl !== input.defaultServerUrl) {
    const url = plainServerUrl(input.serverUrl);
    flags += url ? ` --server ${shownUrl(url)}` : ' --server <the server you used>';
  }
  if (input.network === 'mainnet') flags += ' --network mainnet';
  return flags;
}

/**
 * Reads a pending card's approval deadline from the server's answers, for `get` (display only).
 * The network's epoch converts the timestamp, so a server on another network than the one chosen
 * gives no value rather than a wrong time.
 */
export function pendingDeadlineUtc(
  serverNetwork: string | undefined,
  network: SymbolNetwork,
  deadline: string,
  toIso: (timestamp: bigint) => string,
): { readonly utc: string } | { readonly reason: string } {
  const actual = serverNetwork ?? 'testnet';
  if (actual !== network) {
    return actual === 'testnet' || actual === 'mainnet'
      ? { reason: `the server is on ${actual}; add --network ${actual} if you meant it` }
      : { reason: 'the server reports an unknown network' };
  }
  if (!/^\d{1,20}$/.test(deadline)) return { reason: 'the server returned a malformed value' };
  try {
    return { utc: toIso(BigInt(deadline)) };
  } catch {
    return { reason: 'the server returned an out-of-range value' };
  }
}
