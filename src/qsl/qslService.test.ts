import { describe, expect, it } from 'vitest';
import { encodeQslMessage } from './message.js';
import { extractQslData } from './qslService.js';
import type { QslCardData } from './types.js';

const SAMPLE_QSL_DATA: QslCardData = {
  fromCallsign: 'JA1ZZZ',
  toCallsign: 'JA2YYY',
  qsoDateTimeUtc: '2026-09-12T10:00:00Z',
  band: '7MHz',
  mode: 'CW',
  rstSent: '599',
  rstReceived: '599',
};

/**
 * Builds a fixture matching the real Symbol REST Gateway's confirmed-transaction JSON shape for an
 * aggregate with two embedded transfers: a message-bearing one (the QSL data, from the sender) and
 * a message-less one (the recipient's zero-value acknowledgement) — see
 * `client/transactionBuilder.ts`'s `buildQslAggregateBonded` for why there are two.
 */
function confirmedAggregateFixture(qslData: QslCardData): Record<string, unknown> {
  const messageHex = Buffer.from(encodeQslMessage(qslData)).toString('hex');
  return {
    transaction: {
      transactions: [
        { transaction: { message: messageHex } },
        { transaction: {} }, // the acknowledgement transfer: no `message` field at all, like the real REST gateway
      ],
    },
  };
}

describe('extractQslData', () => {
  it('finds the message-bearing embedded transfer among the two and decodes it', () => {
    const fixture = confirmedAggregateFixture(SAMPLE_QSL_DATA);
    expect(extractQslData(fixture)).toEqual(SAMPLE_QSL_DATA);
  });

  it('works regardless of which position the message-bearing transfer is in', () => {
    const messageHex = Buffer.from(encodeQslMessage(SAMPLE_QSL_DATA)).toString('hex');
    const fixture = {
      transaction: {
        transactions: [{ transaction: {} }, { transaction: { message: messageHex } }],
      },
    };
    expect(extractQslData(fixture)).toEqual(SAMPLE_QSL_DATA);
  });

  it('throws a clear error when no embedded transaction has a message', () => {
    const fixture = {
      transaction: { transactions: [{ transaction: {} }, { transaction: {} }] },
    };
    expect(() => extractQslData(fixture)).toThrow('0 embedded transfers with a message');
  });

  it('throws a clear error when more than one embedded transaction has a message', () => {
    const messageHex = Buffer.from(encodeQslMessage(SAMPLE_QSL_DATA)).toString('hex');
    const fixture = {
      transaction: {
        transactions: [{ transaction: { message: messageHex } }, { transaction: { message: messageHex } }],
      },
    };
    expect(() => extractQslData(fixture)).toThrow('2 embedded transfers with a message');
  });

  it('throws when there are no embedded transactions at all', () => {
    const fixture = { transaction: { transactions: [] } };
    expect(() => extractQslData(fixture)).toThrow('0 embedded transfers with a message');
  });
});
