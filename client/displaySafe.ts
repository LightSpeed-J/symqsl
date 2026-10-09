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
    const codePoint = char.codePointAt(0) ?? 0;
    return codePoint > 0xffff ? `\\u{${codePoint.toString(16)}}` : `\\u${codePoint.toString(16).padStart(4, '0')}`;
  });
}
