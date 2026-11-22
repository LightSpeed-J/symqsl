// An iCalendar (RFC 5545) file with reminders to check on a sent card (TODO-060 (4)): one event at
// each of the times `create` already prints (`suggestedCheckTimes`), so the deadline rule doesn't
// depend on the user remembering. Pure; the CLI writes the result to the file the user names.

/** RFC 5545 UTC date-time, e.g. `20261117T015700Z`. */
function icsDateTime(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
}

/** Escapes TEXT per RFC 5545 §3.3.11 (backslash, semicolon, comma, newline). */
function icsText(text: string): string {
  return text.replace(/[\\;,]/g, (char) => `\\${char}`).replace(/\r?\n/g, '\\n');
}

/** Folds a content line to at most 75 octets per physical line (RFC 5545 §3.1). ASCII input only. */
function fold(line: string): string {
  const parts: string[] = [];
  for (let start = 0; start < line.length; start += start === 0 ? 75 : 74) {
    parts.push(line.slice(start, start + (start === 0 ? 75 : 74)));
  }
  return parts.join('\r\n ');
}

export interface CheckReminderInput {
  /** The card ID (64 hex digits). */
  cardId: string;
  approvalDeadline: Date;
  checkTimes: readonly Date[];
  /** The command that checks the card, e.g. `npm run client -- get <ID>`. */
  getCommand: string;
  /** When the file is made (DTSTAMP). */
  now: Date;
}

/**
 * The calendar file's text: one 15-minute event per check time, each saying when the card expires
 * and how to check it. Only ASCII goes in (the card ID, UTC times and the command, which the caller
 * builds from checked parts), so folding by characters is folding by octets.
 */
export function checkRemindersIcs(input: CheckReminderInput): string {
  if (!/^[0-9A-Fa-f]{64}$/.test(input.cardId)) throw new Error('not a card ID');
  // RFC 5545 §3.4: a calendar has at least one component.
  if (input.checkTimes.length === 0) throw new Error('no check times');
  if (!/^[\x20-\x7e]*$/.test(input.getCommand)) throw new Error('the check command must be printable ASCII');
  const id = input.cardId.toUpperCase();
  const deadline = input.approvalDeadline.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//symqsl//check reminders//EN', 'CALSCALE:GREGORIAN'];
  input.checkTimes.forEach((time, index) => {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${id.toLowerCase()}-check-${index + 1}@symqsl`,
      `DTSTAMP:${icsDateTime(input.now)}`,
      `DTSTART:${icsDateTime(time)}`,
      `DTEND:${icsDateTime(new Date(time.getTime() + 15 * 60_000))}`,
      `SUMMARY:${icsText(`Check symqsl QSL card ${id.slice(0, 8)}... (expires ${deadline})`)}`,
      `DESCRIPTION:${icsText(
        `Is the QSL card approved yet? It expires at ${deadline} (UTC) unless the contacted station ` +
          `approves it, and the bond is then forfeited.\nCheck with: ${input.getCommand}\nCard ID: ${id}`,
      )}`,
      'END:VEVENT',
    );
  });
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}
