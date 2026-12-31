// Mixpanel can carry its payload as base64 JSON, in a body or in a query
// string. The parser reads it and redaction has to mask inside it, so both
// share this one decoder.

/** Base64 of a JSON object or array starts with one of these. */
const JSON_START = /^\s*(ey|W3|W1|e3)[A-Za-z\d+/ ]+={0,2}\s*$/;

export const looksLikeBase64Json = (s) => s.length >= 8 && JSON_START.test(s);

/** Parsed JSON, or undefined when the string is not base64 JSON. */
export function decodeBase64Json(s) {
  if (!looksLikeBase64Json(s)) return undefined;
  try {
    // A form decoder turns an unencoded plus into a space.
    const bytes = Uint8Array.from(atob(s.trim().replace(/ /g, '+')), (c) => c.charCodeAt(0));
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return value !== null && typeof value === 'object' ? value : undefined;
  } catch { return undefined; }
}

export function encodeBase64Json(value) {
  let binary = '';
  for (const byte of new TextEncoder().encode(JSON.stringify(value))) binary += String.fromCharCode(byte);
  return btoa(binary);
}
