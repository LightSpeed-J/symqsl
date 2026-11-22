import { describe, expect, it } from 'vitest';
import { checkRemindersIcs } from './calendar.js';

const ID = 'ab'.repeat(32);

describe('checkRemindersIcs (TODO-060 (4))', () => {
  const ics = checkRemindersIcs({
    cardId: ID,
    approvalDeadline: new Date('2026-11-24T01:57:00Z'),
    checkTimes: [new Date('2026-11-23T01:57:00Z'), new Date('2026-11-23T22:57:00Z')],
    getCommand: `npm run client -- get ${ID.toUpperCase()}`,
    now: new Date('2026-11-22T02:57:00Z'),
  });
  const unfolded = ics.replace(/\r\n /g, '');

  it('has one event per check time, in UTC', () => {
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(unfolded.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(unfolded).toContain('DTSTART:20261123T015700Z');
    expect(unfolded).toContain('DTSTART:20261123T225700Z');
    expect(unfolded).toContain('DTSTAMP:20261122T025700Z');
  });

  it('says when the card expires and how to check it, escaped as TEXT', () => {
    expect(unfolded).toContain('expires at 2026-11-24T01:57:00Z (UTC)');
    expect(unfolded).toContain(`\\nCheck with: npm run client -- get ${ID.toUpperCase()}`);
    expect(unfolded).toContain('approves it\\, and the bond');
  });

  it('keeps every physical line within 75 octets', () => {
    for (const line of ics.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
  });

  it('refuses anything but a card ID and an ASCII command', () => {
    const base = { approvalDeadline: new Date(), checkTimes: [new Date()], now: new Date() };
    expect(() => checkRemindersIcs({ ...base, cardId: 'x', getCommand: 'get' })).toThrow('not a card ID');
    expect(() => checkRemindersIcs({ ...base, cardId: ID, getCommand: 'get‮' })).toThrow('printable ASCII');
  });
});

describe('checkRemindersIcs without check times', () => {
  it('refuses to make a calendar with no events', () => {
    expect(() =>
      checkRemindersIcs({
        cardId: ID,
        approvalDeadline: new Date(),
        checkTimes: [],
        getCommand: 'get',
        now: new Date(),
      }),
    ).toThrow('no check times');
  });
});
