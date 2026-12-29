// Session comparison: a saved session.jsonl (schema 1) against the current
// session. Both sides go through parseSession, so both are JSON-normalised and
// redacted by the same rules before anything is compared, shown or exported.
// Matching rule and per-run keys: docs/compare.md.

import { redactEvent, redactUrl } from './redact.js';
import { SCHEMA, TOOL_VERSION, code, fileBase, hostOf, oneLine, plain, streamId, table } from './export.js';

const TOOLS = new Set(['pulsecheck', 'signal-tap']);
const SOURCES = new Set(['network', 'datalayer', 'consent']);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const count = (v) => (Number.isFinite(v) && v > 0 ? v : 0);

/**
 * Read a session.jsonl. Throws an Error whose message is written for the
 * person who picked the file. A damaged file is rejected whole: a partial
 * baseline would report every lost line as an added event.
 */
export function parseSession(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
  const first = lines.findIndex((l) => l.trim());
  if (first < 0) throw new Error('The file is empty');
  const read = (i) => {
    try { return JSON.parse(lines[i]); } catch { throw new Error(`Line ${i + 1} is not valid JSON. The file may be cut off or edited; save it again`); }
  };
  if (!/^\s*\{/.test(lines[first])) throw new Error('This is not a Pulsecheck .jsonl export. Choose a file made with Save .jsonl');
  const h = read(first);
  if (h.type !== 'session' || !TOOLS.has(h.tool)) throw new Error('This is not a Pulsecheck .jsonl export: the first line is not a session header');
  if (h.schema !== SCHEMA) {
    throw new Error(h.schema === undefined ? 'The session header has no schema version'
      : `Schema version ${String(JSON.stringify(h.schema)).slice(0, 20)} is not supported. This Pulsecheck reads schema ${SCHEMA}`);
  }
  if (typeof h.startedAt !== 'number' || Number.isNaN(new Date(h.startedAt).getTime())) throw new Error('The session header has no valid start time');

  const events = [];
  for (let i = first + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const e = read(i);
    // Pages can send array params and non-string event names; both are valid rows.
    if (!isObject(e) || e.type !== 'event' || !SOURCES.has(e.source) || typeof e.vendor !== 'string' || e.event === undefined || e.event === null ||
        e.params === null || typeof e.params !== 'object' || !Number.isInteger(e.seq) || !Number.isFinite(e.ts) ||
        ['url', 'page'].some((k) => e[k] !== undefined && typeof e[k] !== 'string')) {
      throw new Error(`Line ${i + 1} is not a schema ${SCHEMA} event`);
    }
    // Older versions masked fewer fields, so a saved file is redacted again.
    if (typeof e.event !== 'string') e.event = JSON.stringify(e.event);
    try { events.push(redactEvent(e).event); } catch { throw new Error(`Line ${i + 1} could not be read as an event`); }
  }
  const capture = isObject(h.capture) ? h.capture : {};
  return {
    header: {
      startedAt: h.startedAt,
      version: String(h.version ?? 'unknown'),
      page: redactUrl(String(h.page ?? ''), [], 'page'),
      notes: String(h.notes ?? ''),
      capture: { dropped: count(capture.dropped), truncated: count(capture.truncated) },
    },
    events,
  };
}

// --- what counts as a difference ---------------------------------------
// New on every run by design. Losing one is a finding (a dropped event_id
// breaks deduplication), a new value is not: only set / not set is compared.
const PER_RUN = new Set(['event_id', 'eid', 'insert_id', 'message_id', 'transaction_id', 'order_id', 'orderid', 'invoice_id',
  'client_id', 'app_instance_id', 'session_id', 'device_id', 'timestamp', 'event_time', 'timestamp_micros', 'gtm.start', 'gtm.uniqueeventid']);
// Short wire names mean this only as a top-level key of a network hit.
const PER_RUN_WIRE = new Set(['cid', 'sid', 'sct', 'seg', '_p', 'gtm', 'oid', 'ord', 'ts', 'random', 'rqm', 'r', 'num', 'time', 'fbp', 'fbc', 'it', 'auid']);
// Counters, timings and browser properties: present or absent for reasons
// that have nothing to do with the site's tracking.
const IGNORED = {
  ga4: new Set(['_s', '_et', '_ss', '_fv', '_nsi', '_eu', 'tfd', 'tag_exp', 'sr', 'ul', 'uaa', 'uab', 'uafvl', 'uamb', 'uam', 'uap', 'uapv', 'uaw']),
  gads: new Set(['fst', 'cv', 'u_w', 'u_h', 'u_tz', 'tag_exp', 'uaa', 'uab', 'uafvl', 'uamb', 'uam', 'uap', 'uapv', 'uaw']),
  meta: new Set(['sw', 'sh', 'v', 'o', 'ec']),
  metrica: new Set(['browser_info']),
};

const isSet = (v) => v !== undefined && v !== null && !/^(|undefined|null|nan)$/i.test(String(v).trim());

function leaves(value, path, out) {
  const entries = Array.isArray(value) ? [...value.entries()] : isObject(value) ? Object.entries(value) : [];
  if (!entries.length) out.push([path, value]);
  for (const [k, v] of entries) leaves(v, [...path, k], out);
  return out;
}

const label = (path) => path.map((k, i) => (typeof k === 'number' ? `[${k}]` : (i ? '.' : '') + k)).join('');

const cache = new WeakMap();
/** Everything the comparison looks at in one event, computed once. */
function facts(e) {
  if (cache.has(e)) return cache.get(e);
  const network = e.source === 'network';
  const fields = new Map();
  for (const [path, value] of Object.keys(e.params).length ? leaves(e.params, [], []) : []) {
    if (path.length === 1 && IGNORED[e.vendor]?.has(path[0])) continue;
    const name = String(path.findLast((k) => typeof k === 'string')).toLowerCase();
    const perRun = PER_RUN.has(name) || (network && path.length === 1 && PER_RUN_WIRE.has(name)) || e.event === 'gtag_js';
    fields.set(JSON.stringify(path), { path: label(path), value, same: perRun ? isSet(value) : JSON.stringify(value) });
  }
  // A move to a first-party endpoint changes no parameter, only the host.
  if (network && e.vendor !== 'generic' && hostOf(e.url)) fields.set('host', { path: 'request host', value: hostOf(e.url), same: hostOf(e.url) });
  let page = '';
  try { page = new URL(e.page).pathname; } catch { /* unknown page */ }
  const p = e.params;
  const stream = !network ? '' : e.vendor === 'generic' ? p._host : e.vendor === 'gads' ? [p.id, p.label] : streamId(p);
  const f = {
    fields,
    page,
    name: JSON.stringify([e.source, e.vendor, e.event]),
    sender: JSON.stringify([e.source, e.vendor]),
    stream: JSON.stringify(stream ?? ''),
    print: JSON.stringify([...fields].map(([k, v]) => [k, v.same]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  };
  cache.set(e, f);
  return f;
}

function changesBetween(base, cur) {
  const a = facts(base).fields;
  const b = facts(cur).fields;
  const out = [];
  for (const [k, { path, value, same }] of a) {
    if (!b.has(k)) out.push({ kind: 'missing', path, from: value });
    else if (b.get(k).same !== same) out.push({ kind: 'changed', path, from: value, to: b.get(k).value });
  }
  for (const [k, { path, value }] of b) if (!a.has(k)) out.push({ kind: 'added', path, to: value });
  return out;
}

// --- matching ----------------------------------------------------------
// API context rows depend on a toggle and Metrica recording chunks on how long
// the page was open; neither is a measurement event.
const comparable = (e) => e.vendor !== 'request' && !(e.vendor === 'metrica' && (e.event === 'webvisor' || e.event === 'clickmap'));

/**
 * Pair every baseline event with at most one current event. Pairs share the
 * source, vendor, event name and stream. Among repeats, the nth identical
 * occurrences pair first, then the nth on the same page path, then the nth
 * left over. Events whose stream does not exist in the other session at all
 * get the last two passes once more without the stream, so a swapped
 * measurement ID is a changed parameter, not a whole missing inventory.
 */
function match(base, cur) {
  const pairs = new Map();
  let left = base;
  let right = cur;
  const pass = (key, a = left, b = right) => {
    const queues = new Map();
    for (const e of b) {
      const k = key(facts(e));
      if (!queues.has(k)) queues.set(k, { events: [], next: 0 });
      queues.get(k).events.push(e);
    }
    const used = new Set();
    for (const e of a) {
      const queue = queues.get(key(facts(e)));
      const next = queue?.events[queue.next];
      if (!next) continue;
      queue.next++;
      pairs.set(e, next);
      used.add(next);
    }
    left = left.filter((e) => !pairs.has(e));
    right = right.filter((e) => !used.has(e));
  };
  pass((f) => f.name + f.stream + f.print);
  pass((f) => f.name + f.stream + f.page);
  pass((f) => f.name + f.stream);
  const streams = (events) => new Set(events.map((e) => facts(e).sender + facts(e).stream));
  const inBase = streams(base);
  const inCur = streams(cur);
  const orphan = (events, other) => events.filter((e) => !other.has(facts(e).sender + facts(e).stream));
  pass((f) => f.name + f.page, orphan(left, inCur), orphan(right, inBase));
  pass((f) => f.name, orphan(left, inCur), orphan(right, inBase));
  return { pairs, added: right };
}

/** Both arguments come from parseSession. */
export function compareSessions(baseline, current) {
  const base = baseline.events.filter(comparable);
  const cur = current.events.filter(comparable);
  const { pairs, added } = match(base, cur);
  const rows = [];
  // Rows follow the current session. A missing event sits after the match of
  // the baseline event that preceded it.
  let anchor = 0;
  base.forEach((b, i) => {
    const c = pairs.get(b);
    if (c) anchor = c.seq;
    const changes = c ? changesBetween(b, c) : [];
    rows.push({ status: !c ? 'missing' : changes.length ? 'changed' : 'same', base: b, cur: c, changes, order: [anchor, c ? -1 : i] });
  });
  for (const c of added) rows.push({ status: 'added', cur: c, changes: [], order: [c.seq, -1] });
  rows.sort((x, y) => x.order[0] - y.order[0] || x.order[1] - y.order[1]);
  const counts = { missing: 0, added: 0, changed: 0, same: 0 };
  for (const r of rows) counts[r.status]++;

  const notes = [];
  for (const [who, { header }] of [['baseline', baseline], ['current session', current]]) {
    const { dropped, truncated } = header.capture;
    if (dropped) notes.push(`The ${who} lost ${dropped} dataLayer ${dropped === 1 ? 'push' : 'pushes'} during capture, so some events may only look missing or added.`);
    if (truncated) notes.push(`The ${who} has ${truncated} clipped ${truncated === 1 ? 'payload' : 'payloads'}, so some parameters may only look missing or added.`);
  }
  if (baseline.header.version !== current.header.version) {
    notes.push(`The baseline was saved by Pulsecheck ${baseline.header.version} and this is ${current.header.version}; a few differences can come from decoding changes.`);
  }
  return { baseline: baseline.header, current: current.header, totals: { base: base.length, cur: cur.length }, rows, counts, notes };
}

// --- text --------------------------------------------------------------
export const showValue = (v) => (v === undefined ? 'not set' : JSON.stringify(v));

export function summarise(changes) {
  if (changes.length === 1) return `${changes[0].path} ${changes[0].kind}`;
  const n = { changed: 0, missing: 0, added: 0 };
  for (const c of changes) n[c.kind]++;
  return 'Parameters: ' + Object.entries(n).filter(([, k]) => k).map(([kind, k]) => `${k} ${kind}`).join(', ');
}

const clip = (s) => (s.length > 600 ? s.slice(0, 600) + '…[clipped]' : s);
const at = (e, header) => (e.historical ? 'before recording' : `+${(Math.max(0, e.ts - header.startedAt) / 1000).toFixed(1)}s`);

export function compareToMarkdown(result, fileName = '') {
  const { baseline: b, current: c, rows, counts, totals, notes } = result;
  const L = ['# Pulsecheck - session comparison', ''];
  L.push(table(['Field', 'Baseline', 'Current'], [
    ['File', fileName || '-', 'this recording'],
    ['Page', b.page, c.page],
    ['Scenario', b.notes || '(not stated)', c.notes || '(not stated)'],
    ['Started', new Date(b.startedAt).toISOString(), new Date(c.startedAt).toISOString()],
    ['Events compared', totals.base, totals.cur],
    ['Pulsecheck', b.version, TOOL_VERSION],
  ]));
  L.push('', `Missing: **${counts.missing}**, added: **${counts.added}**, changed: **${counts.changed}**, unchanged: **${counts.same}**`, '');
  for (const n of notes) L.push(`- ${plain(n)}`);
  if (notes.length) L.push('');
  L.push('Detection is incomplete; review before sharing. Scenario notes and the file name are not redacted.', '');

  const name = (e) => `${e.source === e.vendor ? e.source : `${e.source} · **${plain(e.vendor)}**`} · ${code(e.event)}`;
  const params = (e) => (Object.keys(e.params).length ? ' ' + code(oneLine(e.params)) : '');
  const section = (title, status, line) => {
    const hit = rows.filter((r) => r.status === status);
    L.push(`## ${title}`, '', ...(hit.length ? hit.flatMap(line) : ['_None._']), '');
  };
  section('Missing events', 'missing', (r) => [`- baseline seq ${r.base.seq} (${at(r.base, b)}) · ${name(r.base)}${params(r.base)}`]);
  section('Added events', 'added', (r) => [`- current seq ${r.cur.seq} (${at(r.cur, c)}) · ${name(r.cur)}${params(r.cur)}`]);
  section('Changed events', 'changed', (r) => [
    `- baseline seq ${r.base.seq} (${at(r.base, b)}), current seq ${r.cur.seq} (${at(r.cur, c)}) · ${name(r.cur)}`,
    ...r.changes.map((x) => `  - ${x.kind} ${code(x.path)}: ` + (x.kind === 'changed' ? `${code(clip(showValue(x.from)))} to ${code(clip(showValue(x.to)))}`
      : code(clip(showValue(x.kind === 'missing' ? x.from : x.to))))),
  ]);

  L.push('## How events were matched', '');
  L.push('Two events can pair when source, vendor, event name and stream (measurement, pixel or counter ID; Google Ads ID plus label) are the same. Repeated events pair in order of occurrence: identical ones first, then those on the same page path, then the rest. If a stream ID exists in only one of the sessions, its events are paired without it and the ID shows as a changed parameter. What stays unpaired is missing or added.', '');
  L.push('IDs, order numbers and timestamps that are new on every run are only checked for being set. Counters, timings and browser properties are ignored. API context rows, Metrica recording chunks, raw bodies, event order and timing are not compared. Both sessions are compared after redaction, so two different values with the same mask count as equal.', '');
  return L.join('\n');
}

export const compareFileBase = (result) => fileBase({ header: result.current }).replace(/^pulsecheck-/, 'pulsecheck-compare-');
