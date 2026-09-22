import { describe, expect, it } from 'vitest';
import { decodeQslMessage, encodeQslMessage } from './message.js';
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
