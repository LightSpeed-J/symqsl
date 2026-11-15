/**
 * The QSO text shown before approval is issuer-controlled. `JSON.stringify` escapes C0 controls
 * inside strings, but not DEL, C1 controls, or Unicode format/separator characters (bidi overrides
 * such as U+202E, zero-width characters, soft hyphen, U+2028/U+2029, tag characters…), which could
 * make the displayed QSO read differently from what is actually being approved. This escapes every
 * code point in general categories Cc, Cf, Zl and Zp — except the newlines `JSON.stringify(…, 2)`
 * itself emits for layout (inside strings it has already escaped them as `\\n`).
 */
export function displaySafe(text: string): string {
  return text.replace(/(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (char) => {
    // One \uXXXX per UTF-16 code unit (a surrogate pair for code points above U+FFFF, such as
    // the tag characters in flag emoji): valid both in JSON and as JavaScript string escapes, so
    // escaped JSON output still parses.
    let escaped = '';
    for (let i = 0; i < char.length; i++) escaped += `\\u${char.charCodeAt(i).toString(16).padStart(4, '0')}`;
    return escaped;
  });
}
