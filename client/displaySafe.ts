/**
 * The QSO text shown before approval is issuer-controlled. `JSON.stringify` already escapes C0
 * controls; this also escapes C1 controls and Unicode bidi/format characters (e.g. U+202E), which
 * could otherwise make the displayed QSO read differently from what is actually being approved.
 */
export function displaySafe(text: string): string {
  return text.replace(
    /[\u0080-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}
