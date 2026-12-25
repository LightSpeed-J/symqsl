/**
 * A QSL aggregate always needs exactly one cosignature: the contacted station's approval. Shared by
 * the client's fee calculation and the server's fee check so the two cannot drift apart (TODO-033).
 */
export const QSL_REQUIRED_COSIGNATURES = 1;

/** The QSL card data exchanged between two amateur radio stations after a contact (QSO). */
export interface QslCardData {
  /** Callsign of the station issuing the card (e.g. "QA1ZZZ"). */
  fromCallsign: string;
  /** Callsign of the contacted station (e.g. "QA2YYY"). */
  toCallsign: string;
  /** UTC date/time of the QSO, ISO 8601 (e.g. "2026-09-12T10:00:00Z"). */
  qsoDateTimeUtc: string;
  /** Band, e.g. "7MHz", "144MHz". */
  band: string;
  /** Mode, e.g. "CW", "SSB", "FT8". */
  mode: string;
  /** Report sent to the other station, e.g. "599". */
  rstSent: string;
  /** Report received from the other station, e.g. "599". */
  rstReceived: string;
  /** Maidenhead grid locator of the sending station, if known. */
  gridLocator?: string;
  /** Free-form remarks. */
  comment?: string;
  /** Exact operating frequency in MHz (e.g. "14.195"), if known — more precise than `band` alone.
   * Mirrors ADIF's `FREQ` value as-is; no unit conversion or validation is performed. */
  frequencyMhz?: string;
  /** DXCC entity of the sending station, if known. Mirrors ADIF's `MY_DXCC` value as-is (the
   * *own*-station field, not the unprefixed `DXCC`, which describes the contacted station) —
   * typically the numeric ADIF DXCC entity code from a logging program's export. Not derived from
   * the callsign, since that's ambiguous for special-event/deleted/disputed entities. */
  dxccEntity?: string;
  /** CQ zone of the sending station, if known. Mirrors ADIF's `MY_CQ_ZONE` value as-is (not the
   * unprefixed `CQZ`, which describes the contacted station). */
  cqZone?: string;
  /** ITU zone of the sending station, if known. Mirrors ADIF's `MY_ITU_ZONE` value as-is (not the
   * unprefixed `ITUZ`, which describes the contacted station). */
  ituZone?: string;
}

export type QslCardState = 'awaiting_approval' | 'approved' | 'rejected_or_expired';

export interface QslCardView {
  aggregateTransactionHash: string;
  state: QslCardState;
  /** Block height at which the card was confirmed on-chain, present only once approved. */
  confirmedAtHeight?: string;
  /** Network timestamp (ms since the network's epoch) of the confirming block, present only once approved. */
  confirmedAtTimestamp?: string;
  /** The Symbol network the card was confirmed on (the server's node's), present only once approved
   * (TODO-064 (6)). A card is evidence only on the network the reader accepts. */
  network?: 'mainnet' | 'testnet';
  data?: QslCardData;
  /** The QSL data transfer's raw message bytes (uppercase hex, `00` marker first), present only once
   * approved. `data` is decoded leniently; a verifier applies the strict rules to these bytes
   * (TODO-064 (1)). */
  messageHex?: string;
  /** Public key (uppercase hex) of the account that signed the card, present only once approved.
   * This — not `data.fromCallsign`, which is self-declared — is what the chain attests. */
  issuerPublicKey?: string;
  /** Public key (uppercase hex) of the account that cosigned (approved) the card, present only once
   * approved. `data.toCallsign` is likewise self-declared by the issuer. */
  approverPublicKey?: string;
  /**
   * What a reader needs, with the fields above, to rebuild the aggregate and check both signatures
   * itself instead of trusting this report (TODO-072): the issuer's signature and the approver's
   * cosignature (uppercase hex), and the signed fee limit and deadline (decimal). Present only once
   * approved, and each only when the node's answer has it in that form.
   */
  issuerSignature?: string;
  approverSignature?: string;
  maxFee?: string;
  deadline?: string;
}

/**
 * Acknowledges that an approval cosignature was submitted — distinct from `QslCardState`, which
 * describes the card's on-chain status rather than the outcome of this one submission call.
 */
export interface ApproveQslCardResult {
  aggregateTransactionHash: string;
  state: 'cosignature_submitted';
}

/**
 * The parts of a pending (not yet approved) QSL aggregate that the contacted station's CLI needs to
 * check what it is about to cosign (risk R9 / TODO-032). Deliberately not the full transaction: the
 * CLI rebuilds the aggregate in the one shape a QSL card may have from these fields and its own
 * public key, and only cosigns if that rebuild hashes to the requested hash — so anything else
 * embedded in the real aggregate (e.g. a transfer out of the approver's account) makes the hashes
 * differ, whatever this response claims. Hex fields are uppercase; amounts/timestamps are decimal.
 */
export interface PendingQslCardView {
  aggregateTransactionHash: string;
  signerPublicKey: string;
  signature: string;
  maxFee: string;
  deadline: string;
  /** The QSL data transfer's raw message bytes (hex), exactly as on-chain. */
  message: string;
}
