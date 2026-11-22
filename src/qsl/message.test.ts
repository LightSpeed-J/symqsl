import { describe, expect, it } from 'vitest';
import {
  assertApprovableQslCardData,
  assertQslMessageFits,
  decodeQslMessage,
  decodeQslMessageStrict,
  encodeQslMessage,
  isQslCardData,
} from './message.js';
import type { QslCardData } from './types.js';

describe('QSL message encoding', () => {
  it('round-trips QSL card data through the plain-message wire format', () => {
    const data: QslCardData = {
      fromCallsign: 'JA1ZZZ',
      toCallsign: 'JA2YYY',
      qsoDateTimeUtc: '2026-09-12T10:00:00Z',
      band: '7MHz',
      mode: 'CW',
      rstSent: '599',
      rstReceived: '599',
      gridLocator: 'PM95',
      comment: 'TNX QSO 73',
    };

    const encoded = encodeQslMessage(data);
    const messageHex = Buffer.from(encoded).toString('hex');

    expect(decodeQslMessage(messageHex)).toEqual(data);
  });

  it('round-trips the optional DXpedition-relevant fields (frequencyMhz, dxccEntity, cqZone, ituZone)', () => {
    const data: QslCardData = {
      fromCallsign: '3Y0J',
      toCallsign: 'JA2YYY',
      qsoDateTimeUtc: '2026-09-12T10:00:00Z',
      band: '40m',
      mode: 'CW',
      rstSent: '599',
      rstReceived: '599',
      frequencyMhz: '7.025',
      dxccEntity: '508',
      cqZone: '38',
      ituZone: '67',
    };

    const encoded = encodeQslMessage(data);
    const messageHex = Buffer.from(encoded).toString('hex');

    expect(decodeQslMessage(messageHex)).toEqual(data);
  });

  it('rejects messages that are not marked as plain text', () => {
    const encryptedMarkerMessage = Buffer.from([1, 0xff]).toString('hex');
    expect(() => decodeQslMessage(encryptedMarkerMessage)).toThrow();
  });

  it('rejects an empty message with a clear error rather than "0xundefined"', () => {
    expect(() => decodeQslMessage('')).toThrow('QSL message is empty');
  });
});

describe('isQslCardData', () => {
  const valid = {
    fromCallsign: 'JA1ZZZ',
    toCallsign: 'JA2YYY',
    qsoDateTimeUtc: '2026-09-12T10:00:00Z',
    band: '7MHz',
    mode: 'CW',
    rstSent: '599',
    rstReceived: '599',
  };

  it('accepts a card with the required fields, with or without optional ones', () => {
    expect(isQslCardData(valid)).toBe(true);
    expect(isQslCardData({ ...valid, comment: 'tnx', cqZone: '25' })).toBe(true);
  });

  it('rejects non-objects, missing required fields, and non-string fields', () => {
    for (const bad of [
      null,
      [],
      'x',
      {},
      { ...valid, toCallsign: undefined },
      { ...valid, band: 7 },
      { ...valid, comment: 1 },
    ]) {
      expect(isQslCardData(bad)).toBe(false);
    }
  });
});

describe('decodeQslMessageStrict', () => {
  const valid: QslCardData = {
    fromCallsign: 'JA1ZZZ',
    toCallsign: 'JA2YYY',
    qsoDateTimeUtc: '2026-09-12T10:00:00Z',
    band: '7MHz',
    mode: 'CW',
    rstSent: '599',
    rstReceived: '599',
    comment: 'ありがとう 73',
  };
  const raw = (json: string) => new Uint8Array([0, ...new TextEncoder().encode(json)]);

  it('round-trips what encodeQslMessage produces, including non-ASCII comments', () => {
    expect(decodeQslMessageStrict(encodeQslMessage(valid))).toEqual(valid);
  });

  it('rejects a required field that is empty or blank (TODO-035 (7))', () => {
    expect(() => decodeQslMessageStrict(encodeQslMessage({ ...valid, fromCallsign: '' }))).toThrow(
      'field "fromCallsign" must not be empty',
    );
    expect(() => decodeQslMessageStrict(encodeQslMessage({ ...valid, mode: '  ' }))).toThrow(
      '"mode" must not be empty',
    );
    expect(() => assertApprovableQslCardData({ ...valid, rstSent: '' })).toThrow('must not be empty');
    // Optional fields may still be empty.
    expect(decodeQslMessageStrict(encodeQslMessage({ ...valid, comment: '' }))).toEqual({ ...valid, comment: '' });
  });

  it('rejects duplicate keys and non-canonical formatting', () => {
    const json = JSON.stringify(valid);
    expect(() => decodeQslMessageStrict(raw(json.replace('"band":"7MHz"', '"band":"20m","band":"7MHz"')))).toThrow(
      'canonical',
    );
    expect(() => decodeQslMessageStrict(raw(JSON.stringify(valid, null, 2)))).toThrow('canonical');
  });

  it('rejects invalid UTF-8 and a BOM', () => {
    expect(() => decodeQslMessageStrict(new Uint8Array([0, 0x7b, 0xff, 0x7d]))).toThrow();
    expect(() => decodeQslMessageStrict(raw(`\ufeff${JSON.stringify(valid)}`))).toThrow();
  });

  it('rejects look-alike or invisible characters in identifying fields, and unknown fields', () => {
    expect(() => decodeQslMessageStrict(encodeQslMessage({ ...valid, toCallsign: 'JA2\u200bYYY' }))).toThrow(
      'printable ASCII',
    );
    expect(() => decodeQslMessageStrict(encodeQslMessage({ ...valid, fromCallsign: 'JА1ZZZ' }))).toThrow(
      'printable ASCII',
    ); // Cyrillic А
    expect(() => decodeQslMessageStrict(raw(JSON.stringify({ ...valid, extra: 'x' })))).toThrow('unknown field');
  });

  it('rejects a non-card JSON value', () => {
    expect(() => decodeQslMessageStrict(raw('null'))).toThrow('required QSL card fields');
  });
});

describe('assertApprovableQslCardData (issuer-side counterpart of the strict decode)', () => {
  const valid = {
    fromCallsign: 'JA1ZZZ',
    toCallsign: 'JA2YYY',
    qsoDateTimeUtc: '2026-09-12T10:00:00Z',
    band: '7MHz',
    mode: 'CW',
    rstSent: '599',
    rstReceived: '599',
  };

  it('accepts what an approver accepts, including a non-ASCII comment', () => {
    expect(() => assertApprovableQslCardData({ ...valid, comment: 'ありがとう' })).not.toThrow();
  });

  it('refuses realistic hand-written mistakes an approver would reject', () => {
    expect(() => assertApprovableQslCardData({ ...valid, name: 'Taro' })).toThrow('unknown field');
    expect(() => assertApprovableQslCardData({ ...valid, frequencyMhz: 14.195 })).toThrow('non-string');
    expect(() => assertApprovableQslCardData({ ...valid, mode: 'ＣＷ' })).toThrow('printable ASCII');
  });
});

describe('assertQslMessageFits (TODO-037)', () => {
  const data = {
    fromCallsign: 'JA1ZZZ',
    toCallsign: 'JA2YYY',
    qsoDateTimeUtc: '2026-09-12T10:00:00Z',
    band: '7MHz',
    mode: 'CW',
    rstSent: '599',
    rstReceived: '599',
  };

  it('accepts a message within the limit and refuses one over it, counting bytes not characters', () => {
    expect(() => assertQslMessageFits(data, 1024)).not.toThrow();
    // ~300 Japanese characters are ~900 UTF-8 bytes, which with the other fields exceeds 1024.
    expect(() => assertQslMessageFits({ ...data, comment: 'あ'.repeat(320) }, 1024)).toThrow(
      /bytes, over the network limit of 1024/,
    );
    expect(() => assertQslMessageFits({ ...data, comment: 'a'.repeat(320) }, 1024)).not.toThrow();
  });
});
