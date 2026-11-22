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

/**
 * `text` cut to at most `maxLength` UTF-16 code units (never inside a surrogate pair), with a note
 * saying how many characters were left out.
 */
export function cutShort(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const kept = text.slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, '');
  return `${kept}… (${Array.from(text.slice(kept.length)).length} more characters not shown)`;
}

/**
 * For untrusted text that ends up inside one line of output, such as a server's error response
 * body (TODO-035 (5)): {@link displaySafe}, plus `\n` escaped too — so a hostile server or issuer
 * can't make further lines look like the CLI's own output — cut to `maxLength` first.
 */
export function displaySafeLine(text: string, maxLength: number): string {
  return displaySafe(cutShort(text, maxLength)).replace(/\n/g, '\\n');
}

/**
 * An untrusted value (from the server, or a card's data) for quoting inside an error message: JSON
 * (so a string shows in quotes, with newlines escaped) on one escaped line, at most 200 characters.
 * Use it wherever such a value enters a message, since the CLI's own messages keep their newlines.
 */
export function quoted(value: unknown): string {
  return displaySafeLine(JSON.stringify(value) ?? String(value), 200);
}
