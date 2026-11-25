// `lookup` and `attest check`: the accounts that claim a callsign, and whether the attestors the user
// trusts attest them (TODO-049, TODO-023), without printing (TODO-066).
import { lookupCallsign } from '../apiClient.js';
import { checkAttestations, type AttestationCheck } from '../attestationCheck.js';
import { checkedClaims, type CheckedClaim } from '../callsignResolution.js';
import { getFacade } from '../facade.js';
import type { TrustedAttestor } from '../attestationJudgment.js';
import { assertFreshCheck, type CheckedServer } from './common.js';

export interface ClaimList {
  /** The server's entries that hold up locally (each still an unverified self-claim). */
  claims: CheckedClaim[];
  /** How many of the server's entries did not hold up and were ignored. */
  rejected: number;
  /** The server says the list may be incomplete. */
  truncated: boolean;
}

/** The self-claims of `callsign` (a base callsign) that hold up; the list is the server's choice. */
export async function listClaims(server: CheckedServer, callsign: string): Promise<ClaimList> {
  assertFreshCheck(server);
  const result = await lookupCallsign(server.serverUrl, callsign);
  const { claims, rejected } = checkedClaims(getFacade(server.network), server.network, callsign, result);
  return { claims, rejected, truncated: result.truncated };
}

export interface JudgedClaims extends ClaimList {
  judged: { claim: CheckedClaim; check: AttestationCheck }[];
}

/** The self-claims of `callsign`, each judged now against the `trusted` attestors. */
export async function judgeClaims(
  server: CheckedServer,
  callsign: string,
  trusted: readonly TrustedAttestor[],
): Promise<JudgedClaims> {
  assertFreshCheck(server);
  const list = await listClaims(server, callsign);
  const judged: JudgedClaims['judged'] = [];
  for (const claim of list.claims) {
    const check = await checkAttestations({
      serverUrl: server.serverUrl,
      facade: getFacade(server.network),
      network: server.network,
      stationPublicKey: claim.publicKey,
      callsign,
      at: { timeMs: Date.now() },
      trusted,
    });
    judged.push({ claim, check });
  }
  return { ...list, judged };
}
