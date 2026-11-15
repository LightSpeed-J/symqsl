// Pure display helpers for the read-only browser UI (TODO-031), split out of app.js so
// client/webDisplay.test.ts can check them against the CLI's client/displaySafe.ts.

/**
 * Escapes Unicode control, format and line/paragraph-separator characters (categories Cc, Cf, Zl,
 * Zp) so issuer-written text can't use bidi overrides or invisible characters to read differently
 * from its bytes. The same rule as the CLI's client/displaySafe.ts, except that newlines are
 * escaped too: the page has no layout newlines of its own, and a raw one would let a comment fake
 * extra lines under `white-space: pre-wrap`.
 */
export function displaySafe(text) {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (char) => {
    // One \uXXXX per UTF-16 code unit (a surrogate pair for code points above U+FFFF, such as
    // the tag characters in flag emoji): valid both in JSON and as JavaScript string escapes, so
    // escaped JSON output still parses.
    let escaped = '';
    for (let i = 0; i < char.length; i++) escaped += `\\u${char.charCodeAt(i).toString(16).padStart(4, '0')}`;
    return escaped;
  });
}

/**
 * Decodes a QSL transfer message (hex; a leading 0x00 byte marks plain UTF-8 JSON) for display
 * only. Returns the parsed object, or `undefined` when the message isn't a readable JSON object
 * (no 0x00 prefix, invalid UTF-8, bad JSON, or JSON that isn't an object).
 */
export function decodeMessage(hex) {
  if (typeof hex !== 'string' || !/^(?:[0-9a-fA-F]{2})+$/.test(hex)) return undefined;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  if (bytes[0] !== 0) return undefined;
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(1)));
  } catch {
    return undefined;
  }
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : undefined;
}
