// Tracking plan check: a plan file (JSON or CSV) against the recorded session.
// parsePlan reads the file, checkPlan applies it to the captured events,
// planToMarkdown writes the result. Rules and formats: docs/tracking-plan.md.

import { code, plain, table } from './export.js';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const squash = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// --- reading a plan ----------------------------------------------------
const TYPES = {
  string: 'string', str: 'string', text: 'string', enum: 'string', date: 'string', datetime: 'string', timestamp: 'string',
  number: 'number', float: 'number', double: 'number', decimal: 'number', numeric: 'number',
  integer: 'integer', int: 'integer', boolean: 'boolean', bool: 'boolean',
  array: 'array', list: 'array', object: 'object', map: 'object', null: 'null', any: 'any',
};
// Valid JSON Schema that this check does not evaluate. Named in the notes, so
// a clean result is not read as "every constraint holds".
const UNCHECKED = ['pattern', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength',
  'minItems', 'maxItems', 'uniqueItems', 'format', 'items', 'properties', '$ref', 'anyOf', 'oneOf', 'allOf', 'not'];

/**
 * Read a plan. Throws an Error whose message is written for the person who
 * picked the file. A file that is only partly readable is rejected whole: lost
 * lines would come back as "not in the plan".
 */
export function parsePlan(text) {
  const src = String(text).replace(/^\uFEFF/, '');
  if (!src.trim()) throw new Error('The file is empty');
  if (src.startsWith('PK\u0003\u0004')) throw new Error('This is an Excel workbook. Save the sheet as CSV and load that');
  const plan = { events: new Map(), marksRequired: false, notes: [], unknownTypes: new Set(), unchecked: new Set(), repeated: new Set() };
  /^\s*[[{]/.test(src) ? readJson(src, plan) : readCsv(src, plan);
  if (!plan.events.size) throw new Error('The plan has no events');
  const { unknownTypes, unchecked, repeated, ...out } = plan;
  if (!out.marksRequired) out.notes.push('The plan does not mark any property as required, so every listed property is expected on every hit.');
  if (unknownTypes.size) out.notes.push(`Types not recognised and not checked: ${[...unknownTypes].join(', ')}.`);
  if (unchecked.size) out.notes.push(`Plan rules not checked: ${[...unchecked].join(', ')}.`);
  if (repeated.size) out.notes.push(`Defined more than once, first definition used: ${[...repeated].join(', ')}.`);
  return out;
}

function eventOf(plan, name) {
  if (!plan.events.has(name)) plan.events.set(name, new Map());
  return plan.events.get(name);
}

function addProperty(plan, event, name, { types, required, values }) {
  const props = eventOf(plan, event);
  if (props.has(name)) { plan.repeated.add(`${event}.${name}`); return; }
  const known = [];
  for (const type of types) {
    const t = Object.hasOwn(TYPES, type.toLowerCase()) ? TYPES[type.toLowerCase()] : null;
    if (t) known.push(t);
    else plan.unknownTypes.add(type);
  }
  // One unknown type in a union makes the whole union unknown.
  props.set(name, { types: known.length === types.length && !known.includes('any') ? known : [], required: !!required, values });
}

function readJson(src, plan) {
  let root;
  try { root = JSON.parse(src); } catch (err) { throw new Error(`The file is not valid JSON (${err.message})`); }
  const list = Array.isArray(root) ? root : root.events;
  if (!Array.isArray(list) && !isObject(list)) throw new Error('No "events" were found. Expected an object or a list of events');
  const entries = Array.isArray(list) ? list.map((e, i) => [e?.name ?? e?.event_name ?? e?.event, e, `Event ${i + 1}`]) : Object.entries(list).map(([k, v]) => [k, v, `Event "${k}"`]);
  for (const [name, body, where] of entries) {
    if (typeof name !== 'string' || !name.trim()) throw new Error(`${where} has no name`);
    if (!isObject(body)) throw new Error(`${where} is not an object`);
    if (plan.events.has(name)) { plan.repeated.add(name); continue; }
    eventOf(plan, name);
    const raw = body.properties ?? {};
    if (!Array.isArray(raw) && !isObject(raw)) throw new Error(`${where}: properties must be an object or a list`);
    const props = Array.isArray(raw) ? raw.map((p) => [p?.name, p]) : Object.entries(raw);
    const required = new Set(Array.isArray(body.required) ? body.required : []);
    if (Array.isArray(body.required)) plan.marksRequired = true;
    for (const [prop, schema] of props) {
      if (typeof prop !== 'string' || !prop) throw new Error(`${where} has a property without a name`);
      if (!isObject(schema)) throw new Error(`${where}, property "${prop}" is not an object`);
      const types = schema.type === undefined ? [] : [schema.type].flat();
      if (types.some((t) => typeof t !== 'string')) throw new Error(`${where}, property "${prop}": type must be text or a list of text`);
      const values = 'const' in schema ? [schema.const] : schema.enum ?? schema.enum_values ?? undefined;
      if (values !== undefined && (!Array.isArray(values) || !values.length)) throw new Error(`${where}, property "${prop}": enum must be a list with at least one value`);
      if (typeof schema.required === 'boolean') plan.marksRequired = true;
      for (const k of UNCHECKED) if (k in schema) plan.unchecked.add(k);
      addProperty(plan, name, prop, { types, required: schema.required === true || required.has(prop), values });
    }
    for (const prop of required) if (typeof prop === 'string' && !plan.events.get(name).has(prop)) addProperty(plan, name, prop, { types: [], required: true });
  }
}

function csvRows(src) {
  const head = src.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, '');
  const sep = [',', ';', '\t'].map((c) => [c, head.split(c).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (quoted) throw new Error('The CSV has an unclosed quote. The file may be cut off');
  if (cell || row.length) rows.push([...row, cell.replace(/\r$/, '')]);
  return rows;
}

const COLUMNS = {
  event: ['objectname', 'eventtype', 'eventname', 'event'],
  property: ['eventpropertyname', 'propertyname', 'property', 'parametername', 'parameter'],
  type: ['propertyvaluetype', 'propertytype', 'parametertype', 'datatype', 'type'],
  required: ['propertyrequired', 'required'],
  values: ['enumvalues', 'allowedvalues', 'enum'],
  isArray: ['propertyisarray'],
  isInteger: ['numberisinteger'],
  object: ['objecttype'],
};

function flag(value, where) {
  if (/^(true|yes|y|1|required)$/i.test(value)) return true;
  if (/^(|false|no|n|0|optional)$/i.test(value)) return false;
  throw new Error(`${where}: "${value.slice(0, 40)}" is not a yes or no value`);
}

function readCsv(src, plan) {
  const [header, ...rows] = csvRows(src);
  const names = header.map(squash);
  const at = Object.fromEntries(Object.entries(COLUMNS).map(([k, aliases]) => [k, aliases.map((a) => names.indexOf(a)).find((i) => i >= 0) ?? -1]));
  if (at.event < 0) throw new Error('No event column was found. Name one "Event name", or load a JSON plan');
  // Amplitude also has a "Property type" column that says whose property it is.
  const owner = names[at.type] === 'propertyvaluetype' ? names.indexOf('propertytype') : -1;
  let event = '';
  let object = 'event';
  rows.forEach((row, i) => {
    const get = (k) => (row[typeof k === 'number' ? k : at[k]] ?? '').trim();
    if (!row.some((c) => c.trim())) return;
    const where = `Row ${i + 2}`;
    object = squash(get('object')) || object;
    // Sheets often name the event once and leave the rows below it blank.
    event = get('event') || event;
    if (object !== 'event') return;
    if (!event) throw new Error(`${where} has no event name`);
    eventOf(plan, event);
    const prop = get('property');
    if (get('required')) plan.marksRequired = true;
    if (!prop || (owner >= 0 && squash(get(owner)) === 'userproperty')) return;
    const required = flag(get('required'), where);
    const type = flag(get('isArray'), where) ? 'array' : flag(get('isInteger'), where) ? 'integer' : get('type');
    const values = type === 'array' ? [] : get('values').split(/[,|]/).map((v) => v.trim()).filter(Boolean);
    addProperty(plan, event, prop, { types: type ? [type] : [], required, values: values.length ? values : undefined });
  });
}

// --- reading a hit -----------------------------------------------------
// GA4 sends some parameters under short wire names, always as text.
const GA4_WIRE = { currency: 'cu', page_location: 'dl', page_referrer: 'dr', page_title: 'dt', user_id: 'uid', session_id: 'sid', session_number: 'sct', language: 'ul', screen_resolution: 'sr', engagement_time_msec: '_et' };
// Query-string vendors have no types on the wire, so "129" can be a number.
const UNTYPED = new Set(['meta', 'gads', 'floodlight', 'metrica', 'generic']);
// Sent beside event_properties by the Amplitude SDKs and not kept by the parser.
const AMPLITUDE_ENVELOPE = new Set(['platform', 'app_version', 'version_name', 'os_name', 'os_version', 'device_model', 'language', 'country', 'city', 'library']);

const has = (o, k) => o !== null && typeof o === 'object' && Object.hasOwn(o, k);

/** Find a planned property in one event: `{ value, untyped, opaque }` or null. */
export function lookup(e, name) {
  const p = e.params || {};
  const untyped = UNTYPED.has(e.vendor);
  if (has(p, name)) return { value: p[name], untyped };
  if (e.vendor === 'ga4') {
    if (has(GA4_WIRE, name) && has(p, GA4_WIRE[name])) return { value: p[GA4_WIRE[name]], untyped: true };
    if (name === 'items' && Object.keys(p).some((k) => /^pr\d+$/.test(k))) return { value: 'items', opaque: true };
  }
  if (e.source === 'datalayer' && has(p.ecommerce, name)) return { value: p.ecommerce[name] };
  let value = p;
  for (const k of name.split('.')) {
    if (!has(value, k)) return null;
    value = value[k];
  }
  return { value, untyped };
}

const BROKEN = /^(undefined|null|nan|\[object object\])$/i;
const numeric = (v) => typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v));

function fits(type, v, { untyped }, vendor) {
  if (type === 'number') return Number.isFinite(v) || (untyped && numeric(v));
  if (type === 'integer') return Number.isInteger(v) || (untyped && numeric(v) && Number.isInteger(Number(v)));
  // GA4 has no boolean on the wire: true is sent as the text "true".
  if (type === 'boolean') return typeof v === 'boolean' || ((untyped || vendor === 'ga4') && /^(true|false)$/i.test(v));
  if (type === 'string') return typeof v === 'string';
  if (type === 'array') return Array.isArray(v) || !!untyped;
  if (type === 'object') return isObject(v) || !!untyped;
  return v === null;
}

const sentAs = (v) => (Array.isArray(v) ? 'a list' : v === null ? 'null' : { string: 'text', object: 'an object' }[typeof v] || `a ${typeof v}`);
const TYPE_TEXT = { string: 'text', array: 'a list', object: 'an object', null: 'null' };
const typeText = (types) => types.map((t) => TYPE_TEXT[t] || (t === 'integer' ? 'an integer' : `a ${t}`)).join(' or ');

function problemsOf(e, props, expectAll) {
  const out = [];
  for (const [prop, rule] of props) {
    if (e.vendor === 'amplitude' && AMPLITUDE_ENVELOPE.has(prop) && !has(e.params, prop)) continue;
    const required = expectAll || rule.required;
    const found = lookup(e, prop);
    if (!found || found.value === undefined) {
      // A clipped payload may have lost the property here, not on the site.
      if (required && !e.truncated) out.push({ prop, kind: 'missing' });
      continue;
    }
    const v = found.value;
    if (found.opaque || (v === null && rule.types.includes('null')) || rule.values?.some((x) => String(x) === String(v))) continue;
    if (v === null || v === '' || Number.isNaN(v)) {
      if (required) out.push({ prop, kind: 'empty' });
    } else if (typeof v === 'string' && BROKEN.test(v.trim())) out.push({ prop, kind: 'broken' });
    else if (rule.types.length && !rule.types.some((t) => fits(t, v, found, e.vendor))) out.push({ prop, kind: 'type', want: typeText(rule.types), got: sentAs(v) });
    else if (rule.values && typeof v !== 'object') out.push({ prop, kind: 'enum', want: rule.values.map(String) });
  }
  return out;
}

// --- checking a session ------------------------------------------------
// Names the vendor or tag manager chose, so no plan has to list them.
// GA4: https://support.google.com/analytics/answer/9234069
const AUTOMATIC = {
  ga4: /^(first_visit|session_start|user_engagement|page_view|scroll|click|view_search_results|video_(start|progress|complete)|file_download|form_(start|submit)|\(.*\))$/,
  amplitude: /^(\[Amplitude\].*|session_start|session_end|\$identify|\$groupidentify|\(.*\))$/,
  datalayer: /^(gtm\..*|gtag_.*|\(.*\))$/,
  tiktok: /^(Pageview|\(.*\))$/,
  meta: /^(PageView|SubscribedButtonClick|Microdata|\(.*\))$/,
  metrica: /^(hit(_.*)?|nohit|webvisor|clickmap)$/,
};
// These name events their own way, so "Purchase" is not a misspelt "purchase".
const OWN_NAMES = new Set(['meta', 'tiktok', 'gads', 'floodlight', 'metrica']);

const senderOf = (e) => (e.vendor === 'generic' ? `generic (${e.params?._host || 'unknown host'})` : e.vendor === 'datalayer' ? 'dataLayer' : e.vendor);

/**
 * `events` must be in session order, because `seq` is the position in it.
 * A plan does not say who should receive an event, so only senders that sent at
 * least one planned event are held to it. The dataLayer is held to it only when
 * no network sender is: a push is an instruction, the hit is the measurement.
 */
export function checkPlan(plan, events) {
  const near = new Map([...plan.events.keys()].reverse().map((name) => [squash(name), name]));
  const hint = (e) => (OWN_NAMES.has(e.vendor) ? undefined : near.get(squash(String(e.event))));
  const rows = events.map((e, i) => ({ e, seq: i + 1, sender: senderOf(e) }))
    .filter(({ e }) => (e.source === 'network' || e.source === 'datalayer') && e.vendor !== 'request' && e.vendor !== 'unparsed');
  const planned = (e) => plan.events.has(e.event);
  let held = new Set(rows.filter(({ e }) => e.source === 'network' && (planned(e) || hint(e))).map((r) => r.sender));
  const byHits = held.size > 0;
  if (!byHits) held = new Set(rows.filter(({ e }) => planned(e) || hint(e)).map((r) => r.sender));

  const coverage = new Map([...plan.events.keys()].map((name) => [name, { name, hits: 0, pushes: 0, senders: new Set(), problems: 0, first: 0 }]));
  const findings = [];
  const envelope = new Set();
  for (const { e, seq, sender } of rows) {
    const props = plan.events.get(e.event);
    if (props) {
      const c = coverage.get(e.event);
      e.source === 'network' ? c.hits++ : c.pushes++;
      c.senders.add(sender);
      if (!c.first || (e.source === 'network' && c.hits === 1)) c.first = seq;
      if (!held.has(sender)) continue;
      if (e.vendor === 'amplitude') for (const p of props.keys()) if (AMPLITUDE_ENVELOPE.has(p) && !has(e.params, p)) envelope.add(p);
      const problems = problemsOf(e, props, !plan.marksRequired);
      if (!problems.length) continue;
      c.problems++;
      findings.push({ kind: 'properties', seq, sender, problems });
    } else if (held.has(sender) && (hint(e) || !AUTOMATIC[e.vendor]?.test(e.event))) {
      findings.push({ kind: 'unplanned', seq, sender, hint: hint(e) });
    }
  }
  const list = [...coverage.values()].map((c) => ({ ...c, senders: [...c.senders], status: c.hits || (!byHits && c.pushes) ? 'seen' : c.pushes ? 'pushed' : 'unseen' }));
  const notes = [...plan.notes];
  if (envelope.size) notes.push(`Amplitude sends ${[...envelope].join(', ')} outside the event properties, so ${envelope.size === 1 ? 'it is' : 'they are'} not checked there.`);
  return { held: [...held], coverage: list, seen: list.filter((c) => c.status === 'seen').length, findings, notes };
}

// --- text --------------------------------------------------------------
const clip = (s) => (s.length > 200 ? s.slice(0, 200) + '…' : s);
const show = (v) => clip(JSON.stringify(v) ?? 'undefined');

export function problemText(p) {
  if (p.kind === 'missing') return `${p.prop} is missing`;
  if (p.kind === 'empty') return `${p.prop} is empty`;
  if (p.kind === 'broken') return `${p.prop} has no real value`;
  if (p.kind === 'type') return `${p.prop} is ${p.got}, not ${p.want}`;
  return `${p.prop} is not an allowed value`;
}

export function findingText(f) {
  if (f.kind === 'unplanned') return f.hint ? `Plan name is ${f.hint}` : 'Not in the plan';
  return problemText(f.problems[0]) + (f.problems.length > 1 ? ` and ${f.problems.length - 1} more` : '');
}

/** The full reason, with values taken from `e`: captured in the panel, redacted in the export. */
export function findingReason(f, e) {
  if (f.kind === 'unplanned') return f.hint ? `The plan has "${f.hint}", but this event was sent as "${e.event}".` : 'The plan does not list this event name.';
  return f.problems.map((p) => {
    const sent = ['broken', 'type', 'enum'].includes(p.kind) ? `; sent ${show(lookup(e, p.prop)?.value)}` : '';
    const allowed = p.kind === 'enum' ? `; the plan allows ${clip(p.want.join(', '))}` : '';
    return problemText(p) + sent + allowed + '.';
  }).join(' ');
}

export const STATUS_TEXT = { seen: 'Seen', pushed: 'dataLayer only, no hit', unseen: 'Not seen' };

/** `session` is the redacted export of the same events, so `seq` lines up. */
export function planToMarkdown(session, check, fileName = '') {
  const { header, events } = session;
  const at = (e) => (e.historical ? 'before recording' : `+${(Math.max(0, e.ts - header.startedAt) / 1000).toFixed(1)}s`);
  const problems = check.findings.filter((f) => f.kind === 'properties');
  const unplanned = check.findings.filter((f) => f.kind === 'unplanned');
  const L = ['# Pulsecheck - tracking plan check', ''];
  L.push(table(['Field', 'Value'], [
    ['Plan', fileName || '-'],
    ['Page', header.page],
    ['Scenario', header.notes || '(not stated)'],
    ['Started', new Date(header.startedAt).toISOString()],
    ['Events recorded', events.length],
    ['Checked senders', check.held.join(', ') || 'none: no sender sent a planned event'],
    ['Pulsecheck', header.version],
  ]));
  L.push('', `Planned events seen: **${check.seen} of ${check.coverage.length}**, hits with property problems: **${problems.length}**, events not in the plan: **${unplanned.length}**`, '');
  L.push('An event that was not seen was not triggered in this scenario or not captured. It is not proof that it is not implemented.', '');
  for (const n of check.notes) L.push(`- ${plain(n)}`);
  if (header.capture.dropped) L.push(`- ${header.capture.dropped} dataLayer pushes were lost during capture.`);
  if (header.capture.truncated) L.push(`- ${header.capture.truncated} payloads were clipped; missing properties are not reported for them.`);
  L.push('- Detection is incomplete; review before sharing. Scenario notes and the plan are not redacted.', '');

  L.push('## Coverage', '');
  L.push(table(['Planned event', 'Status', 'Hits', 'dataLayer', 'Senders', 'With problems'],
    check.coverage.map((c) => [c.name, STATUS_TEXT[c.status], c.hits, c.pushes, c.senders.join(', ') || '-', c.problems])), '');

  const line = (f) => {
    const e = events[f.seq - 1];
    return `- seq ${f.seq} (${at(e)}) · **${plain(f.sender)}** · ${code(e.event)}: ${plain(findingReason(f, e))}`;
  };
  L.push('## Property problems', '', ...(problems.length ? problems.map(line) : ['_None._']), '');
  L.push('## Events not in the plan', '', ...(unplanned.length ? unplanned.map(line) : ['_None._']), '');
  L.push('## How the plan was applied', '');
  L.push('A plan does not say which vendor should receive an event, so only senders that sent at least one planned event were checked. The dataLayer was checked only if no network sender was. Event names must match exactly; a name that differs only in case or separators is reported with the planned spelling. Events that a vendor sends on its own are not reported as unplanned. Properties that the plan does not list are not reported.', '');
  return L.join('\n');
}
