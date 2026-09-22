/** The QSL card data exchanged between two amateur radio stations after a contact (QSO). */
export interface QslCardData {
  /** Callsign of the station issuing the card (e.g. "JA1ZZZ"). */
  fromCallsign: string;
  /** Callsign of the contacted station (e.g. "JA2YYY"). */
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
  data?: QslCardData;
}

/**
 * Acknowledges that an approval cosignature was submitted — distinct from `QslCardState`, which
 * describes the card's on-chain status rather than the outcome of this one submission call.
 */
export interface ApproveQslCardResult {
  aggregateTransactionHash: string;
  state: 'cosignature_submitted';
}
