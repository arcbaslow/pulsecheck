// PII redaction. Runs once, before export - never after, and never on the
// live panel view (the auditor sees their own session; the file does not).
// The mask preserves enough shape to prove the leak without carrying it.

import { decodeBase64Json, encodeBase64Json, looksLikeBase64Json } from './payload.js';

const EMAIL = /(?<![\w.!#$%&'*+/=?^`{|}~-])[\w.!#$%&'*+/=?^`{|}~-]+@[\w-]+(?:\.[\w-]+)+/g;
const HAS_EMAIL = new RegExp(EMAIL.source); // /g regexes are stateful in .test()

// Keys whose value is PII regardless of shape.
const PII_KEY = /^(user[._]?id|uid|device[._]?id|em|ph|fn|ln|e[-_]?mail|email|e[-_]?mail[._]?address|phone|phone[._]?number|tel|telephone|msisdn|customer[._]?id|external[._]?id|(anon[._]?)?distinct[._]?ids?|identified[._]?id)$/i;
const HASH_KEY = /^(sha256[._-]?(email[._-]?address|phone[._-]?number|first[._-]?name|last[._-]?name|street)|hashed[._-]?(email|phone([._-]?number)?)|(email|phone)[._-]?(hash|sha256))$/i;
const PERSONAL_KEY = /^(street([._-]?address)?|address[._-]?(line[._-]?)?[12]|postal[._-]?code|post[._-]?code|zip([._-]?code)?|dob|date[._-]?of[._-]?birth|birth[._-]?(day|date))$/i;
const PRODUCT_NAME_PATH = /(?:^|[.[])(?:products|items|impressions|promotions|contents|line_items)\]?\[\d+\]\.name$/i;

function bareKey(key, vendor) {
  if (VENDOR_KEY[vendor]?.test(key)) return 'user_id';
  if (vendor === 'ga4' && /^user\./i.test(key)) return key.slice(5);
  return /^cd\[(.+)\]$/i.exec(key)?.[1] ?? key.replace(/^(?:epn?|upn?)\./i, '').replace(/^\$/, ''); // Mixpanel reserves `$email`, `$phone`, ...
}

// Meta advanced matching values are hashes, so only the key gives them away. GA4 `up.*` also parses to `user.*`, hence the vendor gate.
const META_FIELDS = 'em|ph|fn|ln|db|ge|ct|st|zp|country|external_id';
const META_WIRE_KEY = new RegExp(`^(?:ud|udff)\\[(?:${META_FIELDS})\\]$`, 'i');
const META_PARSED_KEY = new RegExp(`^user\\.(?:${META_FIELDS})$`, 'i');

// Fields that are personal only under one vendor's meaning of the key: `pid` is
// the site's own user id for the VK Ads pixel, but a partner id for LinkedIn.
const VENDOR_KEY = { topmailru: /^pid$/i, mixpanel: /^(alias|mp_name_tag)$/i, clarity: /^userHint$/i };

// Credentials and payment secrets must never survive an export. Unlike PII,
// preserving their shape has no audit value, so replace the entire value.
const SENSITIVE_KEY = /^(password|passwd|passcode|pin|secret|api[._-]?secret|client[._-]?secret|token|access[._-]?token|refresh[._-]?token|auth[._-]?token|authorization|bearer|cookie|set[._-]?cookie|jwt|card[._-]?number|pan|cvv|cvc|iban|account[._-]?(?:number|no))$/i;

// National id numbers, matched on token boundaries so `iin_bin` and `bin_iin`
// are caught but `binary` and `join` are not. A KZ ИИН identifies a person
// outright; for an ИП the BIN is the same number.
const NATIONAL_ID_KEY = /(^|[._])(iin|bin|inn|snils|passport|iin[._]?bin|tax[._]?id)([._]|$)/i;

// Person-name keys only. `event_name`, `item_name`, `product_name` and
// `page_name` are the audit's subject matter and must survive - which is why
// this is a list and not a `*_name` wildcard. `organization_name` is here
// because a KZ sole trader's org name is their surname.
const NAME_KEY = /^(first[._]?name|last[._]?name|full[._]?name|user[._]?name|display[._]?name|organization[._]?name|company[._]?name|client[._]?name|customer[._]?name|contact[._]?name|holder[._]?name|name|surname|patronymic|fio|имя|фамилия|отчество)$/i;

// Identifiers the audit needs intact: stream/dedup checks are built on them
// and masking them would break the analysis without protecting anyone.
const KEEP = /^(cid|sid|tid|_p|_s|seq|ts|gcs|gtm|insert_id|event_?id|eid|message_id|pixel_code|api_key|en|ev|value|price|counter|_host|_path)$/i;

const maskEmail = (s) => s.replace(EMAIL, (m) => `${m[0]}***@***.${m.split('.').pop()}`);

const maskPhone = (s) => {
  const d = s.replace(/\D/g, '');
  const head = s.trim().startsWith('+') ? '+' + d[0] : d[0];
  return `${head}${'*'.repeat(Math.max(1, d.length - 3))}${d.slice(-2)}`;
};

/** Phone-shaped, not id-shaped. Deliberately conservative - see KEEP. */
export function looksLikePhone(v) {
  const s = String(v).trim();
  if (!/^\+?[\d\s().-]{9,20}$/.test(s)) return false;
  const d = s.replace(/\D/g, '');
  if (d.length < 10 || d.length > 15) return false;
  if (s.startsWith('+')) return true;
  if (/\d[\s().-]\d/.test(s)) return true;
  return d.length === 11 && /^[78]/.test(d); // bare KZ/RU mobile
}

const maskName = (s) => (s.length > 1 ? s[0] + '*'.repeat(s.length - 1) : '*');

// Captured request bodies are JSON blobs, so PII hides inside a longer string
// rather than being the whole value. Scanning inside one needs a stricter
// phone rule than looksLikePhone: a loose one eats timestamps and ids that
// merely sit next to separators. Require a literal `+`, or a bare 11-digit
// KZ/RU mobile with no digit either side.
const INLINE_PHONE = /(?<!\d)(?:\+\d[\d\s().-]{7,17}\d|[78]\d{10})(?!\d)/g;
const KEEP_PHONE = /(?<!\d)\+\d[\d\s().-]{7,17}\d(?!\d)/g;
const IPV4 = /(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?![\w]|\.\d)/g;
const IPV6 = /(?<![\w:])[a-f\d]*:[a-f\d:.]+(?![\w:])/gi;
const IP_KEY = /^(ip|ip_address|client_ip|remote_addr|x-forwarded-for|uip|_uip)$/i;
const VERSION_KEY = /^(uafvl|uapv)$|(?<!con)version/i;
const ORDER_KEY = /^(transaction_id|order_?id|oid|ord|invoice_id)$/i;
const limitedPhone = (key) => VERSION_KEY.test(key) || ORDER_KEY.test(key);
// A leading space is what a query parser leaves of an unencoded plus.
const plusLed = (s) => /^\s*\+|^\s/.test(s);

function redactIps(s, path, hits, key = '') {
  if (VERSION_KEY.test(key)) return s;
  if (!IP_KEY.test(key)) {
    const value = s.trim().replace(/^\[|\]$/g, '');
    const ipv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value) && value.split('.').every((part) => Number(part) <= 255);
    let ipv6 = false;
    if (/^[a-f\d:.]+$/i.test(value) && value.includes(':')) {
      try { new URL(`http://[${value}]/`); ipv6 = true; } catch { /* not IPv6 */ }
    }
    if (!ipv4 && !ipv6) return s;
  }
  const out = s.replace(IPV6, (m) => {
    const address = m.replace(/\.+$/, '');
    try { new URL(`http://[${address}]/`); } catch { return m; }
    hits.push({ path, kind: 'ip' });
    return '[redacted]' + m.slice(address.length);
  });
  return out.replace(IPV4, (m) => {
    if (m.split('.').some((part) => Number(part) > 255)) return m;
    hits.push({ path, kind: 'ip' });
    return '[redacted]';
  });
}

function redactInline(s, path, hits, key = '') {
  let out = s.replace(EMAIL, (m) => {
    hits.push({ path, kind: 'email' });
    return `${m[0]}***@***.${m.split('.').pop()}`;
  });
  const keep = KEEP.test(key);
  if (!keep) out = redactIps(out, path, hits, key);
  if (limitedPhone(key) && !plusLed(s)) return out;
  return out.replace(keep ? KEEP_PHONE : INLINE_PHONE, (m) => {
    if (!looksLikePhone(m)) return m;
    hits.push({ path, kind: 'phone' });
    return maskPhone(m);
  });
}

// Request bodies and parser fallbacks often arrive as strings. Decode the two
// structured formats browsers commonly send so key-based rules (including IIN)
// still apply. Preserve the original byte-for-byte when nothing is redacted.
function redactMultipart(s, boundary, path, hits, urlDepth, context) {
  let named = false;
  const out = s.split(boundary).map((part) => {
    const gap = /\r?\n\r?\n/.exec(part);
    const name = gap && /name="([^"]+)"/.exec(part.slice(0, gap.index))?.[1];
    if (!name) return redactInline(part, path, hits);
    named = true;
    const body = part.slice(gap.index + gap[0].length);
    const tail = /\r?\n$/.exec(body)?.[0] ?? '';
    const value = body.slice(0, body.length - tail.length);
    return redactInline(part.slice(0, gap.index), path, hits) + gap[0] +
      redactValue(name, value, path ? `${path}.${name}` : name, hits, urlDepth, context) + tail;
  }).join(boundary);
  return named ? out : null;
}

function redactEmbedded(s, path, hits, key = '', urlDepth = 0, context = {}) {
  const trimmed = s.trim();

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const before = hits.length;
      const value = walk(JSON.parse(s), path, hits, urlDepth, context, key);
      if (hits.length > before) return JSON.stringify(value);
      return s;
    } catch {
      // Broken JSON has lost the keys needed to mask its values.
      if (!key && path === 'raw' && /"\s*:/.test(s)) {
        hits.push({ path, kind: 'unparsed' });
        return '[redacted]';
      }
    }
  }

  if (looksLikeBase64Json(s)) {
    const decoded = decodeBase64Json(s);
    if (decoded !== undefined) {
      const before = hits.length;
      const value = walk(decoded, path, hits, urlDepth, context, key);
      return hits.length > before ? encodeBase64Json(value) : s;
    }
    // Clipped or damaged base64 in an unparsed body cannot be checked.
    if (path.startsWith('raw') && s.length > 40) {
      hits.push({ path, kind: 'unparsed' });
      return '[redacted]';
    }
  }

  const boundary = /^-{4,}[^\r\n]+/.exec(trimmed);
  if (boundary) {
    const before = hits.length;
    const masked = redactMultipart(s, boundary[0], path, hits, urlDepth, context);
    if (masked !== null) return masked;
    hits.length = before;
  }

  if (trimmed.includes('=')) {
    try {
      const before = hits.length;
      const maskedForm = new URLSearchParams();
      const keys = new Map();
      let formHits = 0;
      for (const pair of s.split('&')) {
        const [k, v] = formPair(pair);
        if (k === undefined) continue;
        const eq = pair.indexOf('=');
        const rawKey = eq < 0 ? pair : pair.slice(0, eq);
        const rawValue = eq < 0 ? '' : pair.slice(eq + 1);
        // A form-encoded plus is a space, but trackers also send +7701... unencoded,
        // so a part left unmasked is checked again with its plus kept.
        const literal = (raw) => formPair(raw.replace(/\+/g, '%2B') + '=')[0];
        let mark = hits.length;
        let maskedKey = redactKey(k, path, hits, keys);
        formHits += hits.length - mark;
        if (maskedKey === k && rawKey.includes('+')) {
          const maskedLiteral = redactKey(literal(rawKey), path, hits, keys);
          if (maskedLiteral !== literal(rawKey)) maskedKey = maskedLiteral;
        }
        const fieldPath = path ? `${path}.${maskedKey}` : maskedKey;
        mark = hits.length;
        let masked = redactValue(k, v, fieldPath, hits, urlDepth, context);
        formHits += hits.length - mark;
        if (masked === v && rawValue.includes('+')) {
          const maskedLiteral = redactValue(k, literal(rawValue), fieldPath, hits, urlDepth, context);
          if (maskedLiteral !== literal(rawValue)) masked = maskedLiteral;
        }
        maskedForm.append(maskedKey, masked);
      }
      if (formHits) return maskedForm.toString();
      // No form rule fired, so this may be prose with an `=` in it: keep its bytes.
      hits.length = before;
      const out = s.replace(KEEP_PHONE, (m) => {
        if (!looksLikePhone(m)) return m;
        hits.push({ path, kind: 'phone' });
        return maskPhone(m);
      });
      return IP_KEY.test(key) ? redactIps(out, path, hits, key) : out;
    } catch {
      // Fall through to inline masking.
    }
  }

  return redactInline(s, path, hits, key);
}

const identifierKey = (key) => PII_KEY.test(key) || HASH_KEY.test(key) || PERSONAL_KEY.test(key);

function redactValue(rawKey, value, path, hits, urlDepth = 0, context = {}) {
  if (value === null || value === undefined) return value;
  const key = bareKey(rawKey, context.vendor);
  if (typeof value === 'object') return walk(value, path, hits, urlDepth, context, rawKey);
  const s = String(value);
  if (KEEP.test(key)) return typeof value === 'string' ? redactEmbedded(value, path, hits, key, urlDepth, context) : value;
  if (SENSITIVE_KEY.test(key)) {
    if (!s) return value;
    hits.push({ path, kind: 'secret' });
    return '[redacted]';
  }
  const name = NAME_KEY.test(key) && !PRODUCT_NAME_PATH.test(path);
  if (identifierKey(key) || PII_KEY.test(rawKey.replace(/^upn?\./i, 'user.')) || META_WIRE_KEY.test(key) || (context.vendor === 'meta' && META_PARSED_KEY.test(key)) || name || NATIONAL_ID_KEY.test(key)) {
    if (!s) return value;
    hits.push({ path, kind: NATIONAL_ID_KEY.test(key) ? 'national_id' : name ? 'name' : 'identifier' });
    return HAS_EMAIL.test(s) ? maskEmail(s) : looksLikePhone(s) ? maskPhone(s) : maskName(s);
  }
  if (typeof value !== 'string') return value;
  try {
    const u = new URL(s);
    if (u.protocol === 'http:' || u.protocol === 'https:') return redactUrl(s, hits, path, urlDepth);
  } catch { /* not an absolute HTTP(S) URL */ }
  if ((!limitedPhone(key) || plusLed(s)) && looksLikePhone(s)) {
    const ip = redactIps(s, path, hits, key);
    if (ip !== s) return ip;
    hits.push({ path, kind: 'phone' });
    return maskPhone(s);
  }
  return redactEmbedded(s, path, hits, key, urlDepth, context);
}

function redactKey(key, path, hits, keys) {
  const before = hits.length;
  const masked = redactInline(key, path, hits);
  let unique = masked;
  for (let n = 2; keys.has(unique) && keys.get(unique) !== key; n++) unique = `${masked}#${n}`;
  keys.set(unique, key);
  for (let i = before; i < hits.length; i++) hits[i].path = path ? `${path}.${unique}` : unique;
  return unique;
}

function walk(obj, path, hits, urlDepth = 0, context = {}, parentKey = '') {
  if (Array.isArray(obj)) return obj.map((v, i) => redactValue(parentKey, v, `${path}[${i}]`, hits, urlDepth, context));
  const out = {};
  const keys = new Map();
  for (const [k, v] of Object.entries(obj)) {
    const key = redactKey(k, path, hits, keys);
    out[key] = redactValue(k, v, path ? `${path}.${key}` : key, hits, urlDepth, context);
  }
  return out;
}

const decodePart = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
const formPair = (pair) => [...new URLSearchParams(pair)][0] || [];

// Floodlight packs `key=value` pairs into one path segment with `;`, so such a
// segment gets the query-string key rules instead of the segment-as-value rule.
// The delimiter is a literal `;` (an encoded one belongs to a value), so each
// pair is decoded on its own and only changed values are re-encoded.
function redactPairs(encodedSeg, field, hits, urlDepth) {
  const keys = new Map();
  return encodedSeg.split(';').map((encodedPair) => {
    const pair = decodePart(encodedPair);
    const eq = pair.indexOf('=');
    if (eq < 0) return encodedPair;
    const k = pair.slice(0, eq);
    const v = pair.slice(eq + 1);
    const key = redactKey(k, field, hits, keys);
    const masked = redactValue(k, v, `${field}.${key}`, hits, urlDepth);
    return key === k && masked === v ? encodedPair : encodeURIComponent(key) + '=' + encodeURIComponent(String(masked));
  }).join(';');
}

// Top.Mail.Ru separates query parameters with `;`, which URLSearchParams reads
// as one long value of the first key.
const TOPMAILRU_HOST = 'top-fwz1.mail.ru';
function redactMixedQuery(search, field, hits, urlDepth) {
  const keys = new Map();
  return search.split(/([;&])/).map((pair) => {
    const eq = pair.indexOf('=');
    if (eq < 0) return pair;
    const k = decodePart(pair.slice(0, eq));
    const once = decodePart(pair.slice(eq + 1));
    const twice = /^https?%3a/i.test(once);
    const v = twice ? decodePart(once) : once;
    const key = redactKey(k, field, hits, keys);
    const masked = redactValue(k, v, `${field}.${key}`, hits, urlDepth, { vendor: 'topmailru' });
    if (key === k && masked === v) return pair;
    const encoded = encodeURIComponent(masked);
    return encodeURIComponent(key) + '=' + (twice ? encodeURIComponent(encoded) : encoded);
  }).join('');
}

const keyedSegment = (key) => SENSITIVE_KEY.test(key) || PII_KEY.test(key) || HASH_KEY.test(key) || NAME_KEY.test(key) || NATIONAL_ID_KEY.test(key);

function redactSegments(s, field, hits, urlDepth = 0) {
  const encoded = s.split('/');
  const parts = encoded.map(decodePart);
  return parts.map((part, i) => {
    const key = parts[i - 1] || '';
    // A segment under a sensitive or personal key is one value whatever it contains.
    if (!keyedSegment(key) && encoded[i].includes(';') && encoded[i].includes('=')) return redactPairs(encoded[i], `${field}.${i}`, hits, urlDepth);
    const masked = redactValue(KEEP.test(key) || PERSONAL_KEY.test(key) ? '' : key, part, `${field}.${i}`, hits, urlDepth);
    return masked === part ? encoded[i] : encodeURIComponent(masked);
  }).join('/');
}

export function redactUrl(url, hits, path = 'url', urlDepth = 0, context = {}) {
  if (!url) return url;
  const before = hits.length;
  const structured = urlDepth < 3 ? redactStructuredUrl(url, hits, path, urlDepth + 1, context) : url;
  // The authority is already handled. Scan individual tail components so URL
  // delimiters cannot become part of an email's local part.
  const masked = structured.replace(/^([a-z][a-z\d+.-]*:\/\/[^/?#]*)([\s\S]*)$/i, (_url, prefix, tail) =>
    prefix + tail.split(/([/?#&=;])/).map((part, i, parts) =>
      redactEncodedInline(part, path, hits, parts[i - 1] === '=' ? parts[i - 2] : '')).join(''));
  for (let i = before; i < hits.length; i++) hits[i].inUrl = true;
  return masked;
}

function redactEncodedInline(s, path, hits, key = '') {
  // Keep offsets into the original so decoding nested markers never changes
  // the encoding of text outside a masked match.
  const offsets = [];
  const decoded = s.replace(/%(?:25){0,2}(?:2b|40|5b|5d|3a|2f|3f|23|26|3d)|[\s\S]/gi, (m, offset) => {
    offsets.push(offset);
    return m.length === 1 ? m : String.fromCharCode(parseInt(m.slice(-2), 16));
  });
  offsets.push(s.length);
  const prefix = decoded.match(/^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i)?.[0].length || 0;
  let out = '', end = 0;
  const tail = decoded.slice(prefix);
  for (const component of tail.matchAll(/[^/?#&=;]+/g)) {
    // A value decoded out of a nested URL answers to its own `key=`, not to
    // the outer parameter's - otherwise `next=https%3A...%3Fcid%3D7701...`
    // masks a cid that would survive at the top level.
    const own = component.index && tail[component.index - 1] === '=' ? tail.slice(0, component.index - 1).match(/[^/?#&=;]*$/)[0] : key;
    const field = bareKey(decodePart(own));
    for (const match of component[0].matchAll(new RegExp(`${EMAIL.source}|${INLINE_PHONE.source}`, 'g'))) {
      if (limitedPhone(field) && !component[0].startsWith('+') && !HAS_EMAIL.test(match[0])) continue;
      const masked = redactInline(match[0], path, hits, field);
      if (masked === match[0]) continue;
      const start = prefix + component.index + match.index;
      out += s.slice(offsets[end], offsets[start]) + encodeURIComponent(masked);
      end = start + match[0].length;
    }
  }
  return out + s.slice(offsets[end]);
}

function redactStructuredUrl(url, hits, path, urlDepth, context) {
  let u;
  try { u = new URL(url); } catch { return redactEmbedded(String(url), path, hits, '', urlDepth); }
  const before = hits.length;
  const hostname = u.hostname.replace(/^\[|\]$/g, '');
  if (redactValue('', hostname, `${path}.host`, hits) !== hostname) u.hostname = 'redacted.invalid';
  if (u.username || u.password) {
    hits.push({ path: `${path}.authority`, kind: 'secret' });
    u.username = '';
    u.password = '';
  }
  u.pathname = redactSegments(u.pathname, `${path}.path`, hits, urlDepth);
  const mixed = u.hostname === TOPMAILRU_HOST;
  if (mixed) u.search = redactMixedQuery(u.search.slice(1), path, hits, urlDepth);
  const search = new URLSearchParams();
  let searchChanged = false;
  for (const [k, v] of mixed ? [] : u.searchParams) {
    const key = redactInline(k, `${path}.query`, hits);
    const masked = redactValue(k, v, `${path}.${key}`, hits, urlDepth, context);
    search.append(key, masked);
    if (key !== k || masked !== v) searchChanged = true;
  }
  if (searchChanged) u.search = search.toString();
  const hash = u.hash.slice(1);
  const query = hash.indexOf('?');
  if (query >= 0) {
    u.hash = redactSegments(hash.slice(0, query), `${path}.fragment`, hits, urlDepth) + '?' +
      redactEmbedded(hash.slice(query + 1), `${path}.fragment`, hits, '', urlDepth);
  } else if (hash.includes('=')) {
    u.hash = redactEmbedded(hash, `${path}.fragment`, hits, '', urlDepth);
  } else {
    u.hash = redactSegments(hash, `${path}.fragment`, hits, urlDepth);
  }
  return hits.length > before ? u.toString() : url;
}

/**
 * @returns {{event: object, hits: Array<{path:string,kind:string,inUrl?:boolean}>}}
 * `hits` is the audit finding - PII in a URL is high severity always.
 */
export function redactEvent(event) {
  const hits = [];
  const out = { ...event };
  if (out.url) out.url = redactUrl(out.url, hits, 'url', 0, { vendor: out.vendor });
  if (out.params) {
    const context = { vendor: out.vendor };
    if (out.vendor === 'generic' && out.params._path && out.url) {
      const { _path, ...params } = out.params;
      const path = new URL(out.url).pathname;
      const last = (p) => p.split('/').filter(Boolean).pop();
      if (out.event === last(_path) && last(path) !== last(_path)) out.event = decodePart(last(path));
      out.params = { ...walk(params, '', hits, 0, context), _path: path };
    } else {
      out.params = walk(out.params, '', hits, 0, context);
      const nameKey = out.vendor === 'ga4' ? 'en' : out.vendor === 'meta' ? 'ev' : null;
      if (nameKey && out.event === event.params[nameKey]) out.event = out.params[nameKey];
    }
  }
  if (typeof out.event === 'string') {
    out.event = out.event.replace(/^([A-Z]+ )(\/.*)$/, (_name, method, path) => {
      const before = hits.length;
      const masked = redactSegments(path, 'event.path', hits);
      for (let i = before; i < hits.length; i++) hits[i].inUrl = true;
      return method + masked;
    });
    out.event = redactInline(out.event, 'event', hits);
  }
  if (out.consent) out.consent = walk(out.consent, 'consent', hits);
  if (out.page) out.page = redactUrl(out.page, hits, 'page');
  if (out.raw) out.raw = redactEmbedded(String(out.raw), 'raw', hits).slice(0, 4096);
  out.redacted = hits.length > 0;
  return { event: out, hits };
}
