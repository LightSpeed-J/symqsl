import { addressHexToBase32, normalizeAddressHex } from './address.js';
import { getCurrencyMosaicId } from './networkInfo.js';
import {
  getAccountInfo,
  getTransactionStatus,
  NODE_STATUS_CODE_PATTERN,
  SymbolRestError,
  type TransactionGroup,
} from './restClient.js';

// Small read-only views of chain state the CLI needs to explain what happened to something it sent
// (TODO-058): the status of any transaction by hash, and an account's balance in the network
// currency. Both are untrusted by the CLI — a server can lie about them — and are only used to show
// reasons and to stop early (never to sign anything differently).

export interface TransactionStatusView {
  hash: string;
  group: TransactionGroup;
  /** The node's status code, e.g. `Success` or `Failure_Core_Insufficient_Balance`. */
  code?: string;
  height?: string;
}

const HASH_PATTERN = /^[0-9A-F]{64}$/;
const GROUPS: readonly TransactionGroup[] = ['confirmed', 'unconfirmed', 'partial', 'failed'];

/**
 * The node's `/transactionStatus/:hash`, reduced to fields of a known shape (anything else from the
 * node is dropped rather than relayed). A node 404 (unknown hash) surfaces as a `SymbolRestError` 404.
 */
export async function getTransactionStatusView(hash: string): Promise<TransactionStatusView> {
  const upper = hash.toUpperCase();
  if (!HASH_PATTERN.test(upper)) throw new Error('not a 64-digit hex hash');
  const status = await getTransactionStatus(upper);
  if (!GROUPS.includes(status.group)) {
    throw new SymbolRestError(502, 'the node answered an unknown transaction status group');
  }
  const view: TransactionStatusView = { hash: upper, group: status.group };
  if (typeof status.code === 'string' && NODE_STATUS_CODE_PATTERN.test(status.code)) view.code = status.code;
  if (typeof status.height === 'string' && /^\d{1,20}$/.test(status.height)) view.height = status.height;
  return view;
}

export interface CurrencyBalanceView {
  /** The account's raw 24-byte address (uppercase hex). */
  address: string;
  /** The network currency mosaic ID (16 uppercase hex digits). */
  currencyMosaicId: string;
  /** The balance in the currency's atomic units (micro-XYM), as a decimal string. */
  amount: string;
}

interface MosaicJson {
  id?: unknown;
  amount?: unknown;
}

/**
 * An account's balance in the network currency, from the node's `/accounts/{address}`. An account
 * the node has never seen (404) has a balance of 0. `address` may be raw hex or base32.
 */
export async function getCurrencyBalance(address: string): Promise<CurrencyBalanceView> {
  const addressHex = normalizeAddressHex(address);
  if (addressHex === undefined) throw new Error('not an address');
  const currency = await getCurrencyMosaicId();
  const currencyMosaicId = currency.toString(16).toUpperCase().padStart(16, '0');
  let mosaics: unknown;
  try {
    const info = (await getAccountInfo(addressHexToBase32(addressHex))) as { account?: { mosaics?: unknown } };
    mosaics = info.account?.mosaics;
  } catch (error) {
    if (error instanceof SymbolRestError && error.status === 404) {
      return { address: addressHex, currencyMosaicId, amount: '0' };
    }
    throw error;
  }
  if (!Array.isArray(mosaics)) throw new SymbolRestError(502, 'the node answered an account without mosaics');
  let amount = 0n;
  for (const mosaic of mosaics as MosaicJson[]) {
    if (typeof mosaic !== 'object' || mosaic === null) continue;
    if (typeof mosaic.id !== 'string' || typeof mosaic.amount !== 'string' || !/^\d{1,20}$/.test(mosaic.amount)) {
      continue;
    }
    if (mosaic.id.toUpperCase().padStart(16, '0') === currencyMosaicId) amount += BigInt(mosaic.amount);
  }
  return { address: addressHex, currencyMosaicId, amount: amount.toString() };
}
