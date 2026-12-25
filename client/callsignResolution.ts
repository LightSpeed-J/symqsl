import { PublicKey } from 'symbol-sdk';
import type { Address, SymbolFacade } from 'symbol-sdk/symbol';
import {
  baseCallsign,
  canonicalCallsign,
  decodeCallsignClaimStrict,
  type DirectoryNetwork,
} from '../src/directory/callsign.js';
import type { CallsignLookupResult } from './apiClient.js';

// Turning a `GET /callsigns/:callsign` answer into a recipient (TODO-049, design study
// docs/architecture/design-study-log-matching-and-directory.md §3.6). The server's answer is
// untrusted: every entry is re-checked here, and a self-claim — anyone can claim any callsign — is
// never more than "unverified", so using one needs the user's explicit consent (`--accept-unverified`
// or an interactive yes). An attestation by an attestor the user trusts makes a mapping attested
// (TODO-023); `attestationCheck.ts` decides that, and the result is passed in here.

export interface CheckedClaim {
  /** The claiming account's address, in its usual base32 form. */
  address: string;
  /** Uppercase hex. */
  publicKey: string;
}

/**
 * Keeps the entries that hold up locally: a well-formed public key that derives the stated address
 * on `network`, and a value that strictly decodes as a claim of exactly `callsign` on `network`.
 * Returns how many entries were dropped, so the caller can say the list was doctored or garbled.
 */
export function checkedClaims(
  facade: SymbolFacade,
  network: DirectoryNetwork,
  callsign: string,
  result: CallsignLookupResult,
): { claims: CheckedClaim[]; rejected: number } {
  const canonical = canonicalCallsign(callsign);
  const claims: CheckedClaim[] = [];
  let rejected = 0;
  const seen = new Set<string>();
  for (const entry of Array.isArray(result.claims) ? result.claims : []) {
    try {
      if (!/^[0-9a-fA-F]{64}$/.test(entry.publicKey) || !/^[0-9a-fA-F]{48}$/.test(entry.address)) {
        throw new Error('malformed');
      }
      if (!/^(?:[0-9a-fA-F]{2})+$/.test(entry.value)) throw new Error('malformed');
      // See transactionBuilder.ts for why the SDK's `any`-typed return is asserted.
      const address = facade.network.publicKeyToAddress(new PublicKey(entry.publicKey)) as Address;
      if (Buffer.from(address.bytes).toString('hex').toUpperCase() !== entry.address.toUpperCase()) {
        throw new Error('address mismatch');
      }
      const claim = decodeCallsignClaimStrict(Buffer.from(entry.value, 'hex'));
      if (claim.callsign !== canonical || claim.network !== network) throw new Error('wrong claim');
      const publicKey = entry.publicKey.toUpperCase();
      if (seen.has(publicKey)) continue;
      seen.add(publicKey);
      claims.push({ address: address.toString(), publicKey });
    } catch {
      rejected++;
    }
  }
  return { claims, rejected };
}

export type Resolution =
  { kind: 'unverified'; claim: CheckedClaim } | { kind: 'none' } | { kind: 'ambiguous'; claims: CheckedClaim[] };

/**
 * Design study §3.6 without attestations (all candidates are unverified self-claims): exactly one
 * claim -> usable only with explicit consent; several -> never chosen automatically; none -> nothing
 * to use. A truncated list can't prove there is only one claim, so it counts as ambiguous.
 */
export function resolveFromClaims(claims: CheckedClaim[], truncated: boolean): Resolution {
  if (claims.length === 0) return { kind: 'none' };
  if (claims.length === 1 && !truncated) return { kind: 'unverified', claim: claims[0] };
  return { kind: 'ambiguous', claims };
}

export type RecipientDecision =
  /**
   * `remember`: the explicit key is among the claims, so it becomes the accepted key once sent.
   * `replaces`: the different key accepted before, which that would overwrite; ask first (TODO-067).
   * `firstOnMainnet`: it would become the first accepted key on mainnet; ask first too.
   */
  | {
      kind: 'explicit';
      publicKey: string;
      warnings: string[];
      remember: boolean;
      replaces?: string;
      firstOnMainnet?: true;
    }
  | { kind: 'unverified'; claim: CheckedClaim; seenBefore: boolean; consent: 'flag' | 'ask' }
  /** Attested by an attestor the user trusts (TODO-023): used without asking, except a first use on mainnet. */
  | { kind: 'attested'; claim: CheckedClaim; unattestedOthers: number; consent: 'none' | 'ask' }
  | { kind: 'refuse'; message: string };

function describeClaims(claims: CheckedClaim[]): string {
  return claims.map((claim) => `  ${claim.address} (public key ${claim.publicKey})`).join('\n');
}

/**
 * The flag combinations `create` accepts for choosing the recipient, checked before anything is
 * fetched: a recipient is required, and `--accept-unverified` means nothing without `--to-callsign`.
 */
export function recipientFlagsError(flags: {
  recipientPublicKey?: string;
  toCallsign?: string;
  acceptUnverified: boolean;
}): string | undefined {
  if (!flags.recipientPublicKey && !flags.toCallsign) {
    return 'create requires --recipient-public-key <hex> or --to-callsign <callsign>';
  }
  if (flags.acceptUnverified && !flags.toCallsign) return '--accept-unverified only applies with --to-callsign';
  return undefined;
}

/**
 * Why `--to-callsign` can't address this card, or `undefined` when it can: the card's `toCallsign`
 * must reduce to it (decision D3). Pure and network-free, so `create` checks it before asking for
 * the key (TODO-058 (4)); {@link decideRecipient} checks it again.
 */
export function toCallsignMismatch(toCallsign: string, cardToCallsign: string): string | undefined {
  const base = baseCallsign(cardToCallsign);
  if (base === undefined) {
    return (
      `The base callsign of the card's toCallsign "${cardToCallsign}" cannot be determined (two equally ` +
      'long candidates, or not a callsign); pass --recipient-public-key instead.'
    );
  }
  if (base !== toCallsign) {
    return `--to-callsign ${toCallsign} is not the base callsign (${base}) of the card's toCallsign "${cardToCallsign}"`;
  }
  return undefined;
}

/**
 * The decision part of `create --to-callsign` (design study §3.6 without attestations), kept pure so
 * every consent gate is testable. `cardToCallsign` must reduce to `toCallsign` (decision D3). An
 * explicit `--recipient-public-key` always wins (with a warning if no claim matches it), but is asked
 * about before it is recorded over a different key, or as the first one on mainnet. Otherwise a
 * key is usable only as `unverified`, needing `--accept-unverified` or an interactive yes — and
 * never when it differs from the key accepted before for this callsign (trust on first use): a
 * changed key is exactly what a hostile server would show, so it needs the new key passed
 * explicitly with `--recipient-public-key` after checking with the station.
 */
export function decideRecipient(input: {
  toCallsign: string;
  cardToCallsign: string;
  explicitPublicKey?: string;
  claims: CheckedClaim[];
  truncated: boolean;
  previousPublicKey?: string;
  /** On mainnet, `--accept-unverified` may only re-use a key accepted before (never a first use). */
  network: DirectoryNetwork;
  acceptUnverified: boolean;
  interactive: boolean;
  /** The command prefix to suggest in messages (`npm run client --` or `npx symqsl@<version>`). */
  cli: string;
  /** Public keys (uppercase hex) among `claims` that a trusted attestor attests now (TODO-023). */
  attested?: readonly string[];
  /** True when some claim's attestations could not be fully checked (a lookup failed or was cut short). */
  attestationsIncomplete?: boolean;
}): RecipientDecision {
  const callsign = input.toCallsign;
  const mismatch = toCallsignMismatch(callsign, input.cardToCallsign);
  if (mismatch !== undefined) return { kind: 'refuse', message: mismatch };
  if (input.explicitPublicKey) {
    const explicit = input.explicitPublicKey.toUpperCase();
    // A key the user passed explicitly AND a claim backs is how a changed key is accepted again
    // (after checking with the station), so it replaces the recorded one once the card is sent.
    const backed = input.claims.some((claim) => claim.publicKey === explicit);
    const warnings = backed
      ? []
      : [`WARNING: --recipient-public-key is not among the keys claiming ${callsign}; using it as given.`];
    const previous = input.previousPublicKey;
    const differs = previous !== undefined && previous !== explicit;
    if (differs && !backed) {
      warnings.push(`WARNING: it also differs from the key you accepted for ${callsign} before (${previous}).`);
    }
    if (differs && backed) {
      // A claim proves nothing (anyone can make one), so a command line somebody else wrote could
      // otherwise replace the key the user checked, for this card and every later one (TODO-067).
      if (!input.interactive) {
        return {
          kind: 'refuse',
          message:
            `--recipient-public-key differs from the key you accepted for ${callsign} before (${previous}) and would ` +
            'replace it. Check the new key with the station itself, then confirm it in an interactive terminal.',
        };
      }
      return { kind: 'explicit', publicKey: input.explicitPublicKey, warnings, remember: true, replaces: previous };
    }
    if (backed && previous === undefined && input.network === 'mainnet') {
      // Recorded unasked, a key chosen by somebody else would pass as "the key you accepted" from
      // then on, and the station's real one would be refused as different (TODO-067).
      if (input.interactive) {
        return {
          kind: 'explicit',
          publicKey: input.explicitPublicKey,
          warnings,
          remember: true,
          firstOnMainnet: true,
        };
      }
      warnings.push(
        `NOTE: the key is used for this card but not recorded as accepted for ${callsign}: on mainnet that needs a ` +
          'confirmation in an interactive terminal.',
      );
      return { kind: 'explicit', publicKey: input.explicitPublicKey, warnings, remember: false };
    }
    return { kind: 'explicit', publicKey: input.explicitPublicKey, warnings, remember: backed };
  }
  // Design study §3.6: exactly one attested claim is used (without asking, but see below); several are never
  // chosen automatically; an incomplete list can't prove there is only one.
  const attested = input.claims.filter((claim) => input.attested?.includes(claim.publicKey) === true);
  if (attested.length > 1) {
    return {
      kind: 'refuse',
      message:
        `${callsign} is attested for more than one account; pick one with --recipient-public-key after checking ` +
        `with the station:\n${describeClaims(attested)}`,
    };
  }
  if (attested.length === 1 && (input.truncated || input.attestationsIncomplete === true)) {
    return {
      kind: 'refuse',
      message:
        `${callsign} is attested for ${attested[0].address}, but the list of claims or the attestation checks were ` +
        'incomplete, so another account may be attested too. Try again later, or pass --recipient-public-key ' +
        'after checking with the station.',
    };
  }
  if (attested.length === 1) {
    const [claim] = attested;
    // An attestation never overrides the key the user accepted before (trust on first use, design
    // study §3.6): a leaked attestor key, or a station's old key whose revocation a server hides,
    // would otherwise redirect cards silently (security-critic, TODO-023).
    if (input.previousPublicKey !== undefined && input.previousPublicKey !== claim.publicKey) {
      return {
        kind: 'refuse',
        message:
          `${callsign} is attested for a DIFFERENT key (${claim.publicKey}) than the one you accepted before ` +
          `(${input.previousPublicKey}). Check the key with the station, then pass it with --recipient-public-key ` +
          'together with --to-callsign; it is recorded as the new key once the card is sent.',
      };
    }
    // On mainnet a wrong key forfeits real XYM, and on a first use nothing backs the attestation up:
    // a leaked attestor key or a hidden revocation would go unnoticed (TODO-067).
    const firstOnMainnet = input.network === 'mainnet' && input.previousPublicKey === undefined;
    if (firstOnMainnet && !input.interactive) {
      return {
        kind: 'refuse',
        message:
          `On mainnet, the first use of an attested key needs an interactive confirmation (${callsign}, ` +
          `${claim.address}). Confirm it at a terminal, or check the key with the station and pass it with ` +
          '--recipient-public-key.',
      };
    }
    return {
      kind: 'attested',
      claim,
      unattestedOthers: input.claims.length - 1,
      consent: firstOnMainnet ? 'ask' : 'none',
    };
  }
  const resolution = resolveFromClaims(input.claims, input.truncated);
  if (resolution.kind === 'none') {
    return {
      kind: 'refuse',
      message:
        `No account claims ${callsign}${input.truncated ? ' (the list was incomplete)' : ''}. Ask the station to run ` +
        `"${input.cli} claim ${callsign}", or pass --recipient-public-key.`,
    };
  }
  if (resolution.kind === 'ambiguous') {
    return {
      kind: 'refuse',
      message:
        `${callsign} is claimed by more than one account${input.truncated ? ' (or the list was incomplete)' : ''}; ` +
        `pick one with --recipient-public-key after checking with the station:\n${describeClaims(resolution.claims)}`,
    };
  }
  const { claim } = resolution;
  if (input.previousPublicKey !== undefined && input.previousPublicKey !== claim.publicKey) {
    return {
      kind: 'refuse',
      message:
        `${callsign} now resolves to a DIFFERENT key (${claim.publicKey}) than the one you accepted before ` +
        `(${input.previousPublicKey}). The server may be showing a forged or replaced claim. Check the key with the ` +
        'station, then pass it with --recipient-public-key together with --to-callsign; it is recorded as the new ' +
        'key once the card is sent.',
    };
  }
  const seenBefore = input.previousPublicKey === claim.publicKey;
  // On mainnet a wrong key forfeits real XYM per card, and first use is the one moment nothing
  // else protects the user (a squatter or hostile server answers with exactly one claim). So the
  // first acceptance there always needs a person at the keyboard.
  if (input.network === 'mainnet' && input.acceptUnverified && !seenBefore && !input.interactive) {
    return {
      kind: 'refuse',
      message:
        `On mainnet, --accept-unverified only re-uses a key you accepted before; ${callsign} has none recorded. ` +
        'Confirm it interactively, or check the key with the station and pass it with --recipient-public-key.',
    };
  }
  if (!input.acceptUnverified && !input.interactive) {
    return {
      kind: 'refuse',
      message: 'Using an unverified callsign claim needs an interactive confirmation or --accept-unverified',
    };
  }
  return {
    kind: 'unverified',
    claim,
    seenBefore,
    // A first use on mainnet is always asked, even with the flag (when a terminal is there).
    consent: input.acceptUnverified && (seenBefore || input.network !== 'mainnet') ? 'flag' : 'ask',
  };
}
