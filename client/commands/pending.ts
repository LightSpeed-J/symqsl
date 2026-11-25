// `pending`: the cards waiting for this account's approval, each checked exactly as `approve`
// checks it (TODO-040, risk R9), without printing (TODO-066).
import { PublicKey } from 'symbol-sdk';
import type { Address } from 'symbol-sdk/symbol';
import { decodeQslMessageStrict } from '../../src/qsl/message.js';
import type { QslCardData } from '../../src/qsl/types.js';
import { listPendingQslCards } from '../apiClient.js';
import { getFacade } from '../facade.js';
import { verifyPendingQslCard } from '../qslCard.js';
import { assertFreshCheck, networkTimestampToIso, type CheckedServer } from './common.js';

/** A pending card that passed the rebuild-and-hash check, the issuer's signature and strict decoding. */
export interface ApprovableCard {
  aggregateTransactionHash: string;
  issuerAddress: string;
  approveBeforeUtc: string;
  qslData: QslCardData;
}

/** What happened to a server-listed entry that is not approvable, in the server's order. */
export type PendingEntryProblem =
  { kind: 'noCardId' } | { kind: 'notApprovable'; aggregateTransactionHash: string; reason: string };

export interface PendingList {
  approvable: ApprovableCard[];
  problems: PendingEntryProblem[];
  /** The server examined only part of what involves the account: the list may be incomplete. */
  truncated: boolean;
}

/**
 * Lists the cards pending approval by the account of `publicKeyHex` (a 64-hex PUBLIC key). Every
 * entry comes from issuers or the server, so each is rebuilt and checked; the account's own cards
 * are left out without a word (they are not for it to approve).
 */
export async function listApprovableCards(server: CheckedServer, publicKeyHex: string): Promise<PendingList> {
  assertFreshCheck(server);
  const facade = getFacade(server.network);
  const publicKey = new PublicKey(publicKeyHex);
  const address = (facade.network.publicKeyToAddress(publicKey) as Address).toString();
  const { cards, truncated } = await listPendingQslCards(server.serverUrl, address);
  const approvable: ApprovableCard[] = [];
  const problems: PendingEntryProblem[] = [];
  for (const card of cards) {
    if (typeof card.aggregateTransactionHash !== 'string' || !/^[0-9A-Fa-f]{64}$/.test(card.aggregateTransactionHash)) {
      problems.push({ kind: 'noCardId' });
      continue;
    }
    if (typeof card.signerPublicKey === 'string' && card.signerPublicKey.toUpperCase() === publicKeyHex.toUpperCase())
      continue; // issued by this account
    const verification = verifyPendingQslCard({
      facade,
      aggregateTransactionHash: card.aggregateTransactionHash,
      cosignerPublicKey: publicKey,
      fields: card,
    });
    if (!verification.ok) {
      problems.push({
        kind: 'notApprovable',
        aggregateTransactionHash: card.aggregateTransactionHash,
        reason: verification.reason,
      });
      continue;
    }
    try {
      const qslData = decodeQslMessageStrict(verification.message);
      approvable.push({
        aggregateTransactionHash: card.aggregateTransactionHash,
        issuerAddress: (facade.network.publicKeyToAddress(new PublicKey(card.signerPublicKey)) as Address).toString(),
        approveBeforeUtc: networkTimestampToIso(facade, BigInt(card.deadline)),
        qslData,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'undecodable';
      problems.push({
        kind: 'notApprovable',
        aggregateTransactionHash: card.aggregateTransactionHash,
        reason: `its QSL card data is invalid: ${reason}`,
      });
    }
  }
  return { approvable, problems, truncated };
}
