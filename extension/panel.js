// Panel: owns the session. Capture -> parse -> in-memory timeline -> export.
// Nothing is persisted, nothing leaves the machine. Closing DevTools ends the
// session on purpose: this is a recorder you run, not always-on surveillance.

import { parsePlan, checkPlan, planToMarkdown, findingText, findingReason, STATUS_TEXT } from './plan.js';
import { parse, toRequest, parseDataLayer } from './parsers.js';
import { buildSession, liveChecks, toMarkdown, toJsonl, fileBase } from './export.js';
import { redactEvent } from './redact.js';
import { parseSession, compareSessions, compareToMarkdown, compareFileBase, showValue, summarise } from './compare.js';

const state = {
  recording: true,
  allRequests: false,
  seq: 0,
  events: [],
  shown: 0,
  dropped: 0,
  startedAt: Date.now(),
  clearedAt: null,
  documentId: null,
  // Documents whose consent record has a gap: `clearedDocs` from Clear, `gapDocs`
  // from a pause or dropped pushes. A hit there is never called early.
  clearedDocs: new Set(),
  gapDocs: new Set(),
  undo: null,
  page: '',
  userAgent: '',
  filter: '',
  hidden: new Set(),
  focus: null,
  flags: new Map(),
  rows: new Map(), // event -> row element, for every event; filtered rows are hidden
  heads: new Map(), // first event of a page run -> page header element
  list: [], // every event, in row order
  head: null, // last page header
  chunk: null, // last chunk of rows
  lastPage: null, // page of the last visible row
  pageNo: new Map(),
  selected: null,
  asExported: false,
  baseline: null,
};

const $ = (id) => document.getElementById(id);
const list = $('list');
const emptyState = $('empty').cloneNode(true);
const errors = new Map();

if (chrome.devtools.panels && chrome.devtools.panels.themeName === 'dark') document.documentElement.classList.add('dark');

// --- capture: network --------------------------------------------------
// Request payloads are what we need, so postData is enough - no getContent()
// round trip for response bodies we never read.
const TRANSPORT = { xhr: 'xhr', fetch: 'fetch', image: 'pixel', ping: 'beacon', beacon: 'beacon' };

// "API context" records metadata for calls that carry no recognised event.
// Request bodies and query strings are deliberately excluded. Filtering uses
// URL and MIME rather than undocumented `_resourceType` values.
const STATIC_URL = /\.(js|mjs|css|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|eot|mp4|webm|mp3|wasm|map)(\?|#|$)/i;
const STATIC_MIME = /^(image|font|video|audio)\/|javascript|text\/css|text\/html/i;

const isStatic = (req, entry) =>
  STATIC_URL.test(req.path) ||
  STATIC_MIME.test((entry.response && entry.response.content && entry.response.content.mimeType) || '');

// Metrica answers /watch/<id> with a redirect to /watch/<id>/1 on the same
// host. DevTools reports both steps; the first one is the hit.
const metricaRedirects = new Set();
function isMetricaRedirect(entry) {
  const { url } = entry.request;
  if (metricaRedirects.delete(url)) return true;
  const location = entry.response?.redirectURL;
  if (!location) return false;
  const from = new URL(url);
  const to = new URL(location, url);
  if (/^mc\.(yandex|webvisor)\./.test(from.host) && to.host === from.host && /^\/watch\/\d+\/1$/.test(to.pathname)) metricaRedirects.add(to.href);
  return false;
}

chrome.devtools.network.onRequestFinished.addListener((entry) => {
  if (state.recording) capture(entry);
});

function capture(entry, replayed) {
  try {
    // Undo replays an entry that already went through the redirect check.
    if (!replayed && isMetricaRedirect(entry)) return;
    const start = typeof entry.startedDateTime === 'string' ? Date.parse(entry.startedDateTime) : NaN;
    if (state.clearedAt !== null && !(start > state.clearedAt)) {
      state.undo?.late.push(() => capture(entry, true));
      return;
    }
    const ts = Number.isFinite(start) ? start : Date.now();
    const req = toRequest({
      url: entry.request.url,
      method: entry.request.method,
      body: entry.request.postData ? entry.request.postData.text : '',
      transport: TRANSPORT[entry._resourceType] || 'other',
    });
    const events = parse(req);
    if (events.length) {
      const rows = events.map(ev => add({ ...ev, source: 'network', ts }));
      if (Number.isFinite(start)) matchDocument(rows, start, entry.request.url);
    } else if (state.allRequests && !isStatic(req, entry)) {
      add({
        source: 'network',
        vendor: 'request',
        event: req.method + ' ' + req.path,
        params: { host: req.host, status: entry.response && entry.response.status, mime: entry.response && entry.response.content && entry.response.content.mimeType },
        url: new URL(req.url).origin + req.path,
        transport: req.transport,
        ts,
      });
    }
  } catch (err) {
    fail('capture', 'Request capture failed: ' + err.message);
  }
}

// HAR has a start time but no documented initiator document ID. Correlate
// with a unique main-frame Resource Timing entry, never the current page URL.
// The answer only touches the rows it was asked for, so one that returns after
// Clear cannot reach the new session but is kept if Clear is undone.
// Keep the hit even when evaluation fails or the timing buffer has rolled off.
function matchDocument(rows, start, url) {
  chrome.devtools.inspectedWindow.eval(
    'window.__pulsecheck?.resources?.(' + start + ')',
    (result, err) => {
      if (err || !Array.isArray(result?.names)) return;
      if (result.names.filter(name => name === url).length !== 1) return;
      for (const row of rows) row.documentId = result.documentId;
      scheduleChecks();
    },
  );
}

chrome.devtools.network.onNavigated.addListener((url) => {
  state.page = url;
  armedAt = 0; // Re-arm promptly. A surviving tap keeps its identity.
  arm();
});

// --- capture: dataLayer ------------------------------------------------
let armedAt = 0;

async function arm() {
  if (!state.recording) return;
  if (Date.now() - armedAt < 1000) return; // pages we cannot eval into must not spin
  armedAt = Date.now();
  const src = await (await fetch('tap.js')).text();
  if (!state.recording) return;
  chrome.devtools.inspectedWindow.eval(src, (_res, err) => {
    fail('tap', err ? 'Could not attach the dataLayer tap: ' + (err.description || err.code || '') : '');
  });
}

function stopTap() {
  chrome.devtools.inspectedWindow.eval('window.__pulsecheck && window.__pulsecheck.stop()');
}

function drain() {
  if (!state.recording) return;
  chrome.devtools.inspectedWindow.eval(
    'window.__pulsecheck ? JSON.stringify(window.__pulsecheck.drain()) : ""',
    (res, err) => {
      if (!state.recording) return;
      if (err || res === undefined) return;
      if (!res) { arm(); return; } // tap gone (navigation, or first run) - re-arm
      let payload;
      try { payload = JSON.parse(res); } catch { return; }
      if (payload.page) state.page = payload.page;
      state.documentId = payload.documentId;
      // Clear may have removed the earlier commands of a document it cut in two.
      if (state.clearedAt !== null && !(payload.startedAt > state.clearedAt)) state.clearedDocs.add(payload.documentId);
      if (payload.dropped) state.gapDocs.add(payload.documentId);
      state.dropped += payload.dropped || 0;
      if (state.dropped > 0) fail('buffer', state.dropped + ' dataLayer pushes dropped: the tap buffer was full');
      for (const item of payload.items) addPush(item, payload);
    },
  );
}

function addPush(item, payload) {
  // Historical snapshots have an observation time, not a known push time.
  // They are after Clear only when the whole document started after it.
  const since = item.historical ? payload.startedAt : item.ts;
  if (state.clearedAt !== null && !(since > state.clearedAt)) {
    state.undo?.late.push(() => addPush(item, payload));
    return;
  }
  const d = parseDataLayer(item.msg);
  add({
    source: d.source || 'datalayer',
    vendor: d.source === 'consent' ? 'consent' : 'datalayer',
    event: d.event,
    params: item.layer === 'dataLayer' ? d.params : { ...d.params, _layer: item.layer },
    ts: item.ts,
    documentId: payload.documentId,
    page: item.page,
    historical: item.historical,
    truncated: item.truncated,
  });
}

// --- session -----------------------------------------------------------
function add(ev) {
  const e = {
    type: 'event',
    seq: ++state.seq,
    ts: ev.ts ?? Date.now(),
    source: ev.source,
    vendor: ev.vendor,
    event: ev.event,
    params: ev.params || {},
    documentId: ev.documentId,
    page: ev.page || state.page,
  };
  if (ev.transport) e.transport = ev.transport;
  if (ev.url) e.url = ev.url;
  if (ev.raw) e.raw = ev.raw;
  if (ev.historical) e.historical = true;
  if (ev.truncated) e.truncated = true;
  state.events.push(e);
  if (!state.pageNo.has(e.page)) state.pageNo.set(e.page, state.pageNo.size + 1);
  // Consent stamping and final numbering happen in buildSession, over a
  // time-sorted timeline - `seq` here is only capture order for the UI.
  append(e);
  renderEmpty();
  paint();
  scheduleChecks();
  drawStrip();
  return e;
}

// Built on the first filter that reaches the event, then reused per keystroke.
const haystacks = new WeakMap();
function haystack(e) {
  let text = haystacks.get(e);
  if (text === undefined) {
    text = (e.event + ' ' + e.vendor + ' ' + (e.url || '') + ' ' + JSON.stringify(e.params)).toLowerCase();
    haystacks.set(e, text);
  }
  return text;
}

const matches = (e) => !state.filter || haystack(e).includes(state.filter);

const visible = (e) =>
  !state.hidden.has(e.vendor) && matches(e) &&
  (!state.focus || (state.flags.get(e) || []).some((f) => f.check === state.focus && (f.sev !== 'note' || f.ref)));

const offset = (e) => (e.historical ? 'before' : '+' + (Math.max(0, e.ts - state.startedAt) / 1000).toFixed(1) + 's');

// The row preview leads with what an implementer checks (order, value,
// currency), keeps the stream id last and drops other transport keys; the
// expanded row keeps the full payload.
const TRANSPORT_KEYS = {
  ga4: ['v', 'gtm', 'cid', 'en', 'dl', 'dr', 'dt', 'gcs', 'gcd', 'sid', 'sct', 'seg', '_p', '_s', '_et', '_eu', 'tfd', 'npa', 'dma', 'are', 'frm', 'pscdl', 'ul', 'sr', 'uaa', 'uab', 'uafvl', 'uamb', 'uam', 'uap', 'uapv', 'uaw'],
  meta: ['ev', 'dl', 'rl', 'if', 'ts', 'sw', 'sh', 'v', 'r', 'ec', 'o', 'fbp', 'cdl', 'it', 'coo', 'rqm'],
};
const LEAD_KEYS = ['transaction_id', 'value', 'currency', 'cu', 'items', 'promotion_id', 'label', 'oid'];
const TAIL_KEYS = ['tid', 'id'];

function preview(e) {
  const drop = new Set(TRANSPORT_KEYS[e.vendor] || []);
  const entries = Object.entries(e.params || {}).filter(([k]) => !drop.has(k));
  if (!entries.length) return null;
  const rank = (k) => (LEAD_KEYS.includes(k) ? LEAD_KEYS.indexOf(k) : TAIL_KEYS.includes(k) ? LEAD_KEYS.length + 1 : LEAD_KEYS.length);
  return JSON.stringify(Object.fromEntries(entries.sort(([a], [b]) => rank(a) - rank(b))));
}

function pageLabel(url) {
  try {
    const u = new URL(url);
    return u.host + (u.pathname === '/' ? '' : u.pathname);
  } catch {
    return url || 'unknown page';
  }
}

// Rows stay in send order. dataLayer pushes arrive in 500 ms drain batches,
// so a late push is slotted in before newer rows of the same page; one that
// lands on a page boundary rebuilds the list instead.
function append(e) {
  const all = state.list;
  let i = all.length;
  while (i > 0 && all[i - 1].ts > e.ts) i--;
  if (i < all.length) {
    const prev = all[i - 1];
    const next = all[i];
    if (next.page !== e.page || (prev && prev.page !== e.page)) {
      queueRepaint();
      return;
    }
    const before = state.rows.get(next);
    const el = rowFor(e);
    before.parentNode.insertBefore(el, before);
    if (state.heads.has(next)) {
      state.heads.set(e, state.heads.get(next));
      state.heads.delete(next);
    }
    all.splice(i, 0, e);
    el.hidden = !visible(e);
    if (el.hidden) return;
    // Page headers can only change when this is the first visible row of its run.
    if (before.hidden && (!prev || state.rows.get(prev).hidden)) return applyFilter();
    state.shown++;
    sizeChunk(el.parentNode, el.parentNode.shown + 1);
    return;
  }
  const el = place(list, e, all[i - 1]);
  all.push(e);
  el.hidden = !visible(e);
  if (el.hidden) return;
  state.shown++;
  sizeChunk(state.chunk, state.chunk.shown + 1);
  if (e.page === state.lastPage) return;
  state.lastPage = e.page;
  state.head.hidden = false;
}

// Rows sit in chunks that `content-visibility` in panel.html keeps out of
// style, layout and paint while off screen, so showing thousands of rows at
// once costs a screenful. The rows stay in the DOM for Tab and find in page.
const CHUNK_ROWS = 50;
const ROW_HEIGHT = 24; // a closed one-line row; only sizes chunks that are off screen

// Chrome keeps about 3,000px around the viewport rendered. When a filter widens,
// the chunks in that band can regain hundreds of rows in a single frame, so the
// growing ones beyond the next screen sit out that frame.
const sittingOut = new Set();
function sitOut(chunk, shown, top, view) {
  if (shown <= chunk.shown) return;
  if (top < view.bottom && top + shown * ROW_HEIGHT > view.top) return;
  if (chunk.contains(document.activeElement)) return;
  if (!sittingOut.size) requestAnimationFrame(() => setTimeout(() => {
    for (const c of sittingOut) c.classList.remove('wait');
    sittingOut.clear();
  }));
  sittingOut.add(chunk);
  chunk.classList.add('wait');
}

function sizeChunk(chunk, shown) {
  if (chunk.shown === shown) return;
  chunk.shown = shown;
  chunk.hidden = !shown;
  chunk.style.containIntrinsicBlockSize = shown * ROW_HEIGHT + 'px';
}

function place(parent, e, prev) {
  if (!prev || prev.page !== e.page) {
    const head = pageHead(e);
    state.heads.set(e, head);
    state.head = head;
    parent.append(head);
    state.chunk = null;
  }
  if (!state.chunk || state.chunk.childElementCount >= CHUNK_ROWS) {
    state.chunk = document.createElement('div');
    state.chunk.className = 'chunk';
    sizeChunk(state.chunk, 0);
    parent.append(state.chunk);
  }
  const el = rowFor(e);
  state.chunk.append(el);
  return el;
}

function pageHead(e) {
  const head = document.createElement('div');
  head.className = 'page';
  head.hidden = true;
  const n = document.createElement('span');
  n.textContent = 'Page ' + state.pageNo.get(e.page);
  const path = document.createElement('span');
  path.className = 'path';
  path.textContent = pageLabel(e.page);
  path.title = pageLabel(e.page) + ' · Network rows show the last inspected page observed by completion. The initiator may differ.';
  head.append(n, path);
  return head;
}

// Filtering only flips `hidden` on rows that change, so open rows, focus and
// scroll position survive it. A page header shows when the first visible row
// of its run is on another page than the visible row before it.
function applyFilter() {
  let head = null;
  let chunk = null;
  let inChunk = 0;
  let top = 0; // estimated, from closed one-line rows
  const view = { top: list.scrollTop - list.clientHeight, bottom: list.scrollTop + 2 * list.clientHeight };
  const close = () => {
    if (!chunk) return;
    sitOut(chunk, inChunk, top, view);
    sizeChunk(chunk, inChunk);
    top += inChunk * ROW_HEIGHT;
  };
  state.shown = 0;
  state.lastPage = null;
  for (const e of state.list) {
    const next = state.heads.get(e);
    if (next) {
      if (head) head.hidden = true;
      head = next;
    }
    const el = state.rows.get(e);
    if (el.parentNode !== chunk) {
      close();
      chunk = el.parentNode;
      inChunk = 0;
    }
    const on = visible(e);
    if (el.hidden === on) el.hidden = !on;
    if (!on) continue;
    state.shown++;
    inChunk++;
    if (head) head.hidden = e.page === state.lastPage;
    head = null;
    state.lastPage = e.page;
  }
  if (head) head.hidden = true;
  close();
}

function refilter() {
  applyFilter();
  renderEmpty();
  paint();
  drawStrip();
}

let repaintQueued = false;
function queueRepaint() {
  if (repaintQueued) return;
  repaintQueued = true;
  requestAnimationFrame(() => {
    repaintQueued = false;
    rebuildList();
  });
}

// One DOM row per event, created once.
function rowFor(e) {
  let el = state.rows.get(e);
  if (!el) state.rows.set(e, (el = row(e)));
  return el;
}

function row(e) {
  const el = document.createElement('div');
  el.className = 'row grid';
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.setAttribute('aria-expanded', 'false');
  const t = span('t', offset(e));
  if (e.historical) t.title = 'dataLayer entry from before the panel opened; its time is the snapshot time';
  const v = span('v', e.vendor);
  v.dataset.vendor = e.vendor;
  const sw = document.createElement('i');
  sw.style.setProperty('--ink', `var(--v-${e.vendor}, var(--v-generic))`);
  v.prepend(sw);
  const text = preview(e);
  const p = span('p', text ?? (e.params.dl ? 'page ' + pageLabel(e.params.dl) : 'transport keys only'));
  if (text === null) p.classList.add('muted');
  if (e.truncated) p.title = 'Payload clipped at 200 keys / depth 6';
  el.append(t, v, span('e', e.event), p, span('c', ''));
  paintFlags(e, el);
  el.addEventListener('click', () => toggle(e, el));
  el.addEventListener('keydown', (ev) => {
    if (ev.target !== el || (ev.key !== 'Enter' && ev.key !== ' ')) return;
    ev.preventDefault();
    toggle(e, el);
  });
  return el;
}

function span(cls, text) {
  const s = document.createElement('span');
  s.className = cls;
  s.textContent = text;
  return s;
}

function paintFlags(e, el) {
  const flags = state.flags.get(e) || [];
  const top = flags.find((f) => f.sev === 'bad') || flags.find((f) => f.sev === 'warn') || flags[0];
  const c = el.querySelector('.c');
  c.textContent = top ? top.text + (flags.length > 1 ? ` +${flags.length - 1}` : '') : '';
  c.title = flags.map((f) => f.text).join('\n');
  if (top) c.dataset.sev = top.sev;
  else delete c.dataset.sev;
  const hit = !!top && top.sev !== 'note';
  el.classList.toggle('hit', hit);
  if (hit) el.style.setProperty('--flag-tint', top.sev === 'bad' ? 'var(--bad-tint)' : 'var(--warn-tint)');
  const why = el.querySelector('.why');
  if (!why) return;
  why.textContent = flags.map((f) => f.why || f.text).join(' ');
  const links = flags.filter((f) => f.ref);
  const refs = el.querySelector('.refs');
  const key = links.map((f) => f.check + f.ref.seq).join();
  if (refs.dataset.key === key) return;
  refs.dataset.key = key;
  refs.replaceChildren(...links.map((f) => {
    const go = document.createElement('button');
    go.type = 'button';
    go.className = 'ghost';
    go.textContent = f.check !== 'consent' ? 'Go to ' + offset(f.ref) : f.ref.historical ? 'Go to consent set before recording' : 'Go to consent at ' + offset(f.ref);
    go.addEventListener('click', () => reveal(f.ref));
    return go;
  }));
}

function toggle(e, el, force) {
  const open = force ?? !el.classList.contains('open');
  el.classList.toggle('open', open);
  el.setAttribute('aria-expanded', String(open));
  const existing = el.querySelector('.detail');
  if (existing) existing.remove();
  if (open) {
    const box = document.createElement('div');
    box.className = 'detail';
    box.addEventListener('click', (ev) => ev.stopPropagation());
    const pre = document.createElement('pre');
    const view = (x) => JSON.stringify({ source: x.source, transport: x.transport, event: x.event, url: x.url, [x.source === 'network' ? 'lastObservedPageAtCompletion' : 'page']: x.page, params: x.params, raw: x.raw }, null, 2);
    const payload = document.createElement('div');
    payload.className = 'payload';
    if (maskedHits(e).length) {
      const captured = view(e);
      const exported = view(redactEvent(e).event);
      const show = (text, other) => {
        const a = text.split('\n');
        const b = other.split('\n');
        pre.replaceChildren(...a.map((line, i) => span(a.length === b.length && line !== b[i] ? 'diff' : '', line)));
      };
      const views = document.createElement('div');
      views.className = 'views';
      views.setAttribute('role', 'group');
      views.setAttribute('aria-label', 'Payload view');
      const pick = (asExported) => {
        state.asExported = asExported;
        views.children[0].setAttribute('aria-pressed', String(!asExported));
        views.children[1].setAttribute('aria-pressed', String(asExported));
        asExported ? show(exported, captured) : show(captured, exported);
      };
      for (const label of ['Captured', 'As exported']) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.addEventListener('click', () => pick(label !== 'Captured'));
        views.append(b);
      }
      pick(state.asExported);
      payload.append(views);
    } else pre.textContent = view(e);
    payload.append(pre);
    const side = document.createElement('div');
    side.className = 'side';
    const why = document.createElement('p');
    why.className = 'why';
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'ghost';
    copy.textContent = 'Copy redacted JSON';
    copy.title = 'Copies this event with the same redaction as the export';
    copy.addEventListener('click', async () => {
      copy.textContent = (await copyText(view(redactEvent(e).event))) ? 'Copied' : 'Copy failed';
      setTimeout(() => (copy.textContent = 'Copy redacted JSON'), 1500);
    });
    side.append(why, span('refs', ''), copy);
    box.append(payload, side);
    el.appendChild(box);
    paintFlags(e, el);
    state.selected = e;
  } else if (state.selected === e) state.selected = null;
  drawStrip();
}

function renderEmpty() {
  $('empty')?.remove();
  if (state.shown) return;
  const hint = emptyState.cloneNode(true);
  if (state.events.length) hint.replaceChildren(Object.assign(document.createElement('b'), { textContent: 'Nothing matches the current filters' }));
  list.prepend(hint);
}

// Needed only when row order changes: a late push on a page boundary, or another
// session taking over `state.events`. Rows show times relative to the session
// start, so a new session gets new rows, with the selected one open.
let rowsOf = state.events;
function rebuildList() {
  if (rowsOf !== state.events) state.rows.clear();
  rowsOf = state.events;
  const top = list.scrollTop;
  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  state.list = [...state.events].sort((a, b) => a.ts - b.ts || a.seq - b.seq);
  state.heads.clear();
  state.chunk = null;
  const rows = document.createDocumentFragment();
  state.list.forEach((e, i) => place(rows, e, state.list[i - 1]));
  list.replaceChildren(rows);
  const selected = state.rows.get(state.selected);
  if (selected && !selected.classList.contains('open')) toggle(state.selected, selected, true);
  refilter();
  list.scrollTop = top;
  if (focused?.isConnected) focused.focus({ preventScroll: true });
}

function setVendorVisible(vendor, chip, on) {
  on ? state.hidden.delete(vendor) : state.hidden.add(vendor);
  chip.setAttribute('aria-pressed', String(on));
}

function paint() {
  const total = state.events.length;
  $('count').replaceChildren((state.shown === total ? '' : state.shown + ' of ') + total, span('unit', total === 1 ? ' event' : ' events'));
  const counts = new Map();
  for (const e of state.events) counts.set(e.vendor, (counts.get(e.vendor) || 0) + 1);
  const vendors = [...counts.keys()];
  const chips = $('chips');
  if (chips.dataset.keys !== vendors.join()) {
    chips.dataset.keys = vendors.join();
    chips.textContent = '';
    for (const v of vendors) {
      const c = document.createElement('button');
      c.type = 'button';
      c.className = 'chip';
      c.dataset.vendor = v;
      c.style.setProperty('--ink', `var(--v-${v}, var(--v-generic))`);
      c.append(document.createElement('i'), v, span('n', ''));
      setVendorVisible(v, c, !state.hidden.has(v));
      c.addEventListener('click', () => {
        setVendorVisible(v, c, state.hidden.has(v));
        refilter();
        paintDiff();
      });
      chips.appendChild(c);
    }
  }
  for (const c of chips.children) c.querySelector('.n').textContent = counts.get(c.dataset.vendor);
}

function fail(source, msg) {
  if (msg) errors.set(source, msg);
  else errors.delete(source);
  $('err').textContent = [...errors.values()].join('. ');
}

// --- live checks -------------------------------------------------------
// The export's duplicate and consent rules, rerun on the whole session a
// moment after it changes. liveChecks numbers events in time order, so its
// seq values index a copy sorted the same way. Redaction runs once per event
// and is cached, not once per pass.
const CONSENT_TEXT = {
  mismatch: 'Claims consent that was denied',
  unsigned: 'Sent while consent denied',
  ungated: 'Sent while denied, not gated',
};
const UNGATED = { meta: 'Meta Pixel', tiktok: 'TikTok Pixel' };
const KIND = { email: 'email', phone: 'phone', ip: 'IP address', secret: 'secret', national_id: 'national ID', name: 'name', identifier: 'identifier', unparsed: 'an undecodable body' };
const masked = new WeakMap();

function maskedHits(e) {
  if (!masked.has(e)) masked.set(e, redactEvent(e).hits);
  return masked.get(e);
}

const partialDocuments = () => new Set([...state.clearedDocs, ...state.gapDocs]);

let checkTimer = 0;
let focusKey = '';
function scheduleChecks() {
  scheduleDiff();
  if (!checkTimer) checkTimer = setTimeout(runChecks, 400);
}

function runChecks() {
  checkTimer = 0;
  const ordered = [...state.events].sort((a, b) => a.ts - b.ts || a.seq - b.seq);
  const c = liveChecks(state.events, partialDocuments());
  const flags = new Map();
  const put = (e, check, sev, text, why, ref) => {
    if (!e) return;
    if (!flags.has(e)) flags.set(e, []);
    flags.get(e).push({ check, sev, text, why, ref });
  };
  const SAME = { order_id: 'the same order ID', dedup_key: 'the same deduplication key', payload: 'the same payload' };
  for (const d of c.dupes) {
    const first = ordered[d.a - 1];
    const repeat = ordered[d.b - 1];
    const at = first ? offset(first) : 'an earlier hit';
    put(repeat, 'dupe', 'warn', `Duplicate of ${at}`,
      `Sent with ${SAME[d.kind] || 'the same key'} as the hit at ${at}, ${d.gap} ms apart. The vendor may count both.`, first);
    if (repeat) put(first, 'dupe', 'note', `Repeated at ${offset(repeat)}`,
      `The hit at ${offset(repeat)} repeats this one with ${SAME[d.kind] || 'the same key'}.`, repeat);
  }
  for (const o of c.regionDependent) {
    put(ordered[o.seq - 1], 'consent', 'note', 'Region-dependent consent',
      `The effective region is unknown, so the captured defaults do not establish ${o.key} for this hit.`);
  }
  let consent = 0;
  for (const o of c.early) {
    const command = ordered[o.defaultSeq - 1];
    if (!o.regionDependent) consent++;
    put(ordered[o.seq - 1], 'consent', o.regionDependent ? 'note' : 'bad', 'Sent before consent default',
      `Sent ${o.gap} ms before the page set its consent default, which denies ${o.key}${o.regionDependent ? ' in some regions; the effective region is unknown' : ''}. ` +
      (UNGATED[o.vendor] ? `${UNGATED[o.vendor]} does not read Google Consent Mode.` : 'The default did not apply to this hit' + (o.gcs ? `, and its gcs is ${o.gcs}.` : '.')), command);
  }
  for (const o of c.consent) {
    const e = ordered[o.seq - 1];
    if (o.kind === 'cookieless') {
      put(e, 'consent', 'note', 'Cookieless ping, expected', `Sent while ${o.key} was denied with gcs ${o.gcs}: a cookieless ping that Consent Mode allows.`);
      continue;
    }
    consent++;
    const why = {
      mismatch: `Sent while ${o.key} was denied, but its gcs ${o.gcs} claims consent was granted.`,
      ungated: `${UNGATED[o.vendor] || o.vendor} does not read Google Consent Mode, so this hit went out while ${o.key} was denied.`,
    }[o.kind] || `Sent while ${o.key} was denied, ${o.gcs ? 'with an unrecognised gcs ' + o.gcs : 'without a consent signal'}.`;
    // An update outranks any default that follows it, and a global default a regional one.
    const set = ordered.slice(0, o.seq - 1).filter((x) => x.documentId === e.documentId && x.source === 'consent' && x.params?.[o.key] === 'denied');
    const cause = set.findLast((x) => x.event !== 'consent_default') ?? set.findLast((x) => !x.params.region?.length) ?? set.at(-1);
    put(e, 'consent', 'bad', CONSENT_TEXT[o.kind] || CONSENT_TEXT.unsigned, why, cause);
  }
  const paths = new Set();
  for (const e of state.events) {
    const byPath = new Map();
    for (const h of maskedHits(e)) {
      paths.add(h.path);
      if (!byPath.has(h.path)) byPath.set(h.path, new Set());
      byPath.get(h.path).add(KIND[h.kind] || h.kind);
    }
    if (!byPath.size) continue;
    const first = byPath.keys().next().value;
    const named = [...byPath].map(([p, kinds]) => `${p} (${[...kinds].join(', ')})`).join(', ');
    put(e, 'pii', 'warn', 'Masked in export: ' + first + (byPath.size > 1 ? ` and ${byPath.size - 1} more` : ''),
      `The export masks ${named}. Check whether the site should send it at all.`);
  }
  runPlan(ordered, put);
  state.flags = flags;
  setCheck('dupe', c.dupes.length, 'warn');
  setCheck('consent', consent, 'bad');
  setCheck('pii', paths.size, 'warn');
  const key = state.focus ? state.events.filter(visible).map((e) => e.seq).join() : '';
  if (state.focus && key !== focusKey) refilter();
  for (const [e, el] of state.rows) paintFlags(e, el);
  focusKey = key;
  drawStrip();
}

function setCheck(name, n, sev) {
  const btn = document.querySelector(`.check[data-check="${name}"]`);
  btn.dataset.state = !state.events.length ? '' : n ? sev : 'ok';
  rollCount(btn, n);
}

function rollCount(btn, n) {
  const num = btn.querySelector('.num');
  if (num.dataset.n === String(n)) return;
  const first = num.dataset.n === undefined;
  num.dataset.n = String(n);
  num.replaceChildren(span('', String(n)));
  num.classList.remove('roll');
  if (!first) {
    void num.offsetWidth;
    num.classList.add('roll');
  }
}

for (const btn of document.querySelectorAll('#checks .check')) {
  btn.addEventListener('click', () => {
    state.focus = state.focus === btn.dataset.check ? null : btn.dataset.check;
    for (const b of document.querySelectorAll('#checks .check')) b.setAttribute('aria-pressed', String(b.dataset.check === state.focus));
    showDiff(false);
    refilter();
  });
}

// --- tracking plan -----------------------------------------------------
// The plan stays loaded across Clear, so the usual loop is: load it once, then
// record one scenario after another.
const plan = { file: '', rules: null, result: null, load: 0, painted: '' };
const MAX_PLAN = 5 * 1024 * 1024;
const planCheck = document.querySelector('.check[data-check="plan"]');

function runPlan(ordered, put) {
  if (!plan.rules) return;
  plan.result = checkPlan(plan.rules, ordered);
  const { findings } = plan.result;
  for (const f of findings) put(ordered[f.seq - 1], 'plan', 'warn', findingText(f), findingReason(f, ordered[f.seq - 1]));
  setCheck('plan', findings.length, 'warn');
  // A green zero would claim a check that has not run on any hit yet.
  if (!plan.result.held.length) planCheck.dataset.state = '';
  paintPlan(ordered);
}

function paintPlan(ordered) {
  const { coverage, seen, held, notes } = plan.result;
  $('planSeen').textContent = `${seen} of ${coverage.length} planned events seen`;
  if ($('planList').hidden) return;
  const painted = JSON.stringify([state.startedAt, coverage, held, notes]);
  if (painted === plan.painted) return;
  plan.painted = painted;
  const top = $('planList').scrollTop;
  const focused = document.activeElement?.closest?.('#planList li')?.dataset.name;
  const about = document.createElement('p');
  about.textContent = [held.length ? `Checked: ${held.join(', ')}.` : 'No sender has sent a planned event yet, so nothing is checked.', ...notes].join(' ');
  const ul = document.createElement('ul');
  const rank = { unseen: 0, pushed: 1, seen: 2 };
  for (const c of [...coverage].sort((a, b) => rank[a.status] - rank[b.status])) {
    const li = document.createElement('li');
    li.dataset.name = c.name;
    const status = span('', STATUS_TEXT[c.status] + (c.problems ? `, ${c.problems} with problems` : ''));
    if (c.first) {
      const e = ordered[c.first - 1];
      const go = document.createElement('button');
      go.type = 'button';
      go.className = 'ghost';
      go.textContent = 'Go to ' + (e.historical ? 'snapshot' : offset(e));
      go.setAttribute('aria-label', `${go.textContent}, ${c.name}`);
      go.addEventListener('click', () => reveal(e));
      status.append(' ', go);
    }
    li.append(span('', c.name), status);
    ul.append(li);
  }
  $('planList').replaceChildren(about, ul);
  $('planList').scrollTop = top;
  if (focused) [...ul.children].find((li) => li.dataset.name === focused)?.querySelector('button')?.focus({ preventScroll: true });
}

function showPlan(on) {
  $('plan').hidden = !on;
  planCheck.hidden = !on;
  $('planLoad').hidden = on;
}

$('planLoad').addEventListener('click', () => $('planFile').click());
$('planFile').addEventListener('change', async (ev) => {
  const file = ev.target.files[0];
  if (!file) return;
  const load = ++plan.load;
  let rules;
  let problem = '';
  try {
    if (file.size > MAX_PLAN) throw new Error('The file is over 5 MB');
    rules = parsePlan(await file.text().catch(() => { throw new Error('The file could not be read'); }));
  } catch (err) {
    problem = err.message;
  }
  ev.target.value = ''; // picking the same file again must fire change
  if (load !== plan.load) return;
  fail('plan', problem && `Could not load ${file.name}: ${problem}`);
  if (problem) return;
  Object.assign(plan, { file: file.name, rules, painted: '' });
  $('planName').textContent = file.name;
  $('planName').title = file.name;
  showPlan(true);
  runChecks();
  $('planToggle').focus();
});
$('planToggle').addEventListener('click', () => {
  const open = $('planList').hidden;
  $('planList').hidden = !open;
  $('planToggle').setAttribute('aria-expanded', String(open));
  if (open) runChecks();
});
$('planSave').addEventListener('click', () => save((s) => {
  const ordered = [...state.events].sort((a, b) => a.ts - b.ts || a.seq - b.seq);
  return planToMarkdown(s, checkPlan(plan.rules, ordered), plan.file);
}, '-plan.md', 'text/markdown'));
$('planClose').addEventListener('click', () => {
  if (state.focus === 'plan') planCheck.click();
  Object.assign(plan, { file: '', rules: null, result: null, painted: '' });
  $('planList').replaceChildren();
  $('planList').hidden = true;
  $('planToggle').setAttribute('aria-expanded', 'false');
  showPlan(false);
  runChecks();
  $('planLoad').focus();
});

// --- pulse strip -------------------------------------------------------
const canvas = $('pulse');
const ctx = canvas.getContext('2d');
const tip = $('tip');
const SOURCE_HEIGHT = { network: 1, consent: 0.72, datalayer: 0.52 };
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 1800, 3600];
let marks = [];
let queued = false;

function drawStrip() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    draw();
  });
}

function draw() {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const css = getComputedStyle(document.documentElement);
  const colors = new Map();
  const col = (name) => {
    if (!colors.has(name)) colors.set(name, css.getPropertyValue(name).trim());
    return colors.get(name);
  };
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const top = 24;
  const base = h - 26;
  const height = base - top;
  const t0 = state.startedAt;
  const last = state.events.reduce((m, e) => Math.max(m, e.ts), t0);
  const range = Math.max(10000, (last - t0) * 1.04);
  const x = (ts) => Math.max(0, Math.min(w - 2, ((ts - t0) / range) * (w - 2)));

  ctx.font = `11px ${col('--mono')}`;
  ctx.textBaseline = 'alphabetic';
  const step = STEPS.find((s) => (range / 1000 / s) <= Math.max(3, w / 90)) || 3600;
  for (let s = 0; s * 1000 <= range; s += step) {
    const px = x(t0 + s * 1000);
    ctx.fillStyle = col('--line-strong');
    ctx.fillRect(Math.round(px), base, 1, 4);
    ctx.fillStyle = col('--text-3');
    const label = s < 60 ? s + 's' : Math.floor(s / 60) + 'm' + (s % 60 ? ' ' + (s % 60) + 's' : '');
    const tw = ctx.measureText(label).width;
    ctx.fillText(label, Math.min(Math.max(0, px - tw / 2), w - tw), h - 6);
  }
  ctx.fillStyle = col('--line-strong');
  ctx.fillRect(0, base, w, 1);

  const ordered = [...state.events].sort((a, b) => a.ts - b.ts || a.seq - b.seq);
  const pages = [];
  for (const e of ordered) if (!pages.length || pages[pages.length - 1].page !== e.page) pages.push({ page: e.page, ts: e.ts });
  ctx.font = `500 11px ${col('--sans')}`;
  pages.forEach((p, i) => {
    const px = i === 0 ? 0 : Math.round(x(p.ts));
    const next = i + 1 < pages.length ? x(pages[i + 1].ts) : w;
    if (i > 0) {
      ctx.fillStyle = col('--text-3');
      for (let y = 4; y < base; y += 5) ctx.fillRect(px, y, 1, 3);
    }
    let label = pageLabel(p.page);
    const room = next - px - 14;
    if (room < 30) return;
    while (label.length > 4 && ctx.measureText(label).width > room) label = label.slice(0, -2);
    if (label !== pageLabel(p.page)) label = label.slice(0, -1) + '…';
    ctx.fillStyle = col('--text-2');
    ctx.fillText(label, px + (i === 0 ? 0 : 6), 14);
  });

  if (!ordered.length) {
    ctx.fillStyle = col('--text-3');
    ctx.font = `12px ${col('--sans')}`;
    ctx.fillText('Waiting for the first event', 0, base - 10);
    canvas.setAttribute('aria-label', 'Session timeline: no events yet');
    marks = [];
    return;
  }

  const slots = new Map();
  for (const e of ordered) {
    const k = Math.round(x(e.ts) / 4);
    if (!slots.has(k)) slots.set(k, []);
    slots.get(k).push(e);
  }
  marks = [];
  const sel = state.selected;
  for (const [k, evs] of slots) {
    const px = Math.min(k * 4, w - 3);
    const gap = evs.length * 4 > height ? 0 : 2;
    const want = evs.map((e) => height * (e.vendor === 'request' ? 0.3 : SOURCE_HEIGHT[e.source] || 1));
    const total = want.reduce((a, b) => a + b, 0) + (evs.length - 1) * gap;
    const scale = total > height ? (height - (evs.length - 1) * gap) / (total - (evs.length - 1) * gap) : 1;
    let y = base;
    const hasSel = sel && evs.includes(sel);
    if (hasSel) {
      ctx.fillStyle = col('--blue-tint');
      ctx.fillRect(px - 3, top - 4, 9, height + 4);
    }
    evs.forEach((e, i) => {
      const bh = gap ? Math.max(2, want[i] * scale) : want[i] * scale;
      const shown = visible(e);
      ctx.globalAlpha = shown ? 1 : 0.22;
      ctx.fillStyle = e === sel ? col('--text') : col(`--v-${e.vendor}`) || col('--v-generic');
      ctx.fillRect(px, y - bh, 3, bh);
      marks.push({ x: px + 1.5, top: y - bh, bottom: y, e });
      y -= bh + gap;
    });
    ctx.globalAlpha = 1;
    const worst = evs.flatMap((e) => state.flags.get(e) || []).filter((f) => f.sev !== 'note');
    if (worst.length) {
      ctx.fillStyle = worst.some((f) => f.sev === 'bad') ? col('--bad-mark') : col('--warn-mark');
      ctx.fillRect(px - 0.5, base + 5, 4, 4);
    }
  }
  const secs = Math.round((last - t0) / 1000);
  canvas.setAttribute('aria-label', `Session timeline: ${ordered.length} events over ${secs} seconds on ${pages.length} ${pages.length === 1 ? 'page' : 'pages'}`);
}

function nearest(ev) {
  const r = canvas.getBoundingClientRect();
  const mx = ev.clientX - r.left;
  const my = ev.clientY - r.top;
  let best = null;
  for (const m of marks) {
    const dx = Math.abs(m.x - mx);
    if (dx > 6) continue;
    const d = dx + Math.max(0, m.top - my, my - m.bottom);
    if (!best || d < best.d) best = { d, m };
  }
  return best && best.m;
}

canvas.addEventListener('mousemove', (ev) => {
  const m = nearest(ev);
  if (!m) { tip.hidden = true; return; }
  const e = m.e;
  const flags = (state.flags.get(e) || []).map((f) => f.text);
  tip.replaceChildren(span('tt', offset(e)), Object.assign(document.createElement('b'), { textContent: e.vendor + ' ' }), e.event, ...(flags.length ? [' - ' + flags[0]] : []));
  tip.hidden = false;
  const box = $('strip').getBoundingClientRect();
  const left = Math.min(Math.max(8, ev.clientX - box.left + 12), box.width - tip.offsetWidth - 8);
  tip.style.left = left + 'px';
  tip.style.top = '28px';
});
canvas.addEventListener('mouseleave', () => (tip.hidden = true));
function reveal(e) {
  showDiff(false);
  const el = state.rows.get(e);
  if (!el) return; // waiting for a queued rebuild
  if (el.hidden) {
    state.filter = '';
    $('filter').value = '';
    state.focus = null;
    for (const b of document.querySelectorAll('#checks .check')) b.setAttribute('aria-pressed', 'false');
    state.hidden.delete(e.vendor);
    $('chips').dataset.keys = '';
    refilter();
    paintDiff();
  }
  toggle(e, el, true);
  // Centring a row taller than the list would hide its first line.
  el.scrollIntoView({ block: el.offsetHeight > list.clientHeight - 60 ? 'start' : 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  el.focus({ preventScroll: true });
}

canvas.addEventListener('click', (ev) => {
  const m = nearest(ev);
  if (m) reveal(m.e);
});
new ResizeObserver(drawStrip).observe(canvas);

// --- export ------------------------------------------------------------
function session() {
  return buildSession({
    startedAt: state.startedAt,
    page: state.page,
    notes: $('notes').value.trim(),
    userAgent: state.userAgent,
    events: state.events,
    capture: { allRequests: state.allRequests, dropped: state.dropped },
    partialDocuments: partialDocuments(),
  });
}

// One session build per click: buildSession runs the redaction pass over the
// whole timeline, so calling it for the body and again for the filename would
// redact everything twice.
function save(serialize, ext, mime) {
  const s = session();
  download(serialize(s), fileBase(s) + ext, mime);
}

function download(text, name, mime) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      ta.remove();
    }
  }
}

$('md').addEventListener('click', () => save(toMarkdown, '.md', 'text/markdown'));
$('jsonl').addEventListener('click', () => save(toJsonl, '.jsonl', 'application/x-ndjson'));

$('copy').addEventListener('click', async () => {
  const copied = await copyText(toMarkdown(session()));
  $('copy').textContent = copied ? 'Copied' : 'Copy failed';
  setTimeout(() => ($('copy').textContent = 'Copy .md'), 1500);
});

$('rec').addEventListener('click', () => {
  state.recording = !state.recording;
  if (state.recording) drain();
  else {
    if (state.documentId) state.gapDocs.add(state.documentId);
    stopTap();
  }
  $('rec').className = state.recording ? 'on' : 'off';
  $('rec').setAttribute('aria-pressed', String(state.recording));
  $('recLabel').textContent = state.recording ? 'Recording' : 'Paused';
  $('rec').title = state.recording ? 'Recording, click to pause' : 'Paused, click to resume';
});

const pop = $('apiConfirm');
function closePop(focusBack) {
  if (pop.hidden) return;
  pop.hidden = true;
  if (focusBack) $('all').focus();
}
function setApi(on) {
  state.allRequests = on;
  $('all').setAttribute('aria-pressed', String(on));
}
$('all').addEventListener('click', (ev) => {
  ev.stopPropagation();
  if (state.allRequests) { setApi(false); return; }
  pop.hidden = !pop.hidden;
  if (!pop.hidden) $('apiOk').focus();
});
$('apiOk').addEventListener('click', () => { setApi(true); closePop(true); });
$('apiCancel').addEventListener('click', () => closePop(true));
pop.addEventListener('click', (ev) => ev.stopPropagation());
document.addEventListener('click', () => closePop(false));
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closePop(true); });

// Clear keeps the session it removed for UNDO_MS, in memory only. Undo puts it
// back under whatever was captured since, as if Clear had not been clicked:
// `late` holds captures that Clear left out because they started before it.
const UNDO_MS = 60000;

function dropUndo() {
  clearTimeout(state.undo?.timer);
  state.undo = null;
  if ($('undoBar').contains(document.activeElement)) $('clear').focus();
  $('undoText').textContent = '';
  $('undoBar').hidden = true;
}

function resetView() {
  state.flags = new Map();
  fail('buffer', state.dropped > 0 ? state.dropped + ' dataLayer pushes dropped: the tap buffer was full' : '');
  elapsed();
  $('chips').dataset.keys = '';
  $('chips').textContent = '';
  runChecks();
  rebuildList();
  refreshDiff();
}

$('clear').addEventListener('click', (ev) => {
  if (ev.detail > 1) return; // the second half of a double-click must not replace the undo copy
  if (state.events.length) {
    dropUndo();
    const { events, seq, dropped, pageNo, selected, startedAt, clearedAt, clearedDocs } = state;
    state.undo = { events, seq, dropped, pageNo, selected, startedAt, clearedAt, clearedDocs, late: [], timer: setTimeout(dropUndo, UNDO_MS) };
    $('undoBar').hidden = false;
    $('undoText').textContent = `Cleared ${events.length} ${events.length === 1 ? 'event' : 'events'}`;
  }
  state.events = [];
  state.seq = 0;
  state.dropped = 0;
  state.pageNo = new Map();
  state.selected = null;
  state.startedAt = Date.now();
  state.clearedAt = state.startedAt;
  state.clearedDocs = new Set(state.clearedDocs);
  if (state.documentId) state.clearedDocs.add(state.documentId);
  resetView();
});

$('undo').addEventListener('click', () => {
  const { late, timer, ...before } = state.undo;
  const since = state.events;
  const { dropped, selected } = state;
  dropUndo();
  Object.assign(state, before);
  state.dropped += dropped;
  state.selected = selected || before.selected;
  for (const e of since) {
    e.seq = ++state.seq;
    state.events.push(e);
    if (!state.pageNo.has(e.page)) state.pageNo.set(e.page, state.pageNo.size + 1);
  }
  for (const replay of late) replay();
  resetView();
});

$('chips').addEventListener('wheel', (ev) => {
  const chips = ev.currentTarget;
  if (ev.ctrlKey || ev.deltaX || chips.scrollWidth <= chips.clientWidth) return;
  chips.scrollLeft += ev.deltaY;
  ev.preventDefault();
}, { passive: false });

$('filter').addEventListener('input', (ev) => {
  state.filter = ev.target.value.trim().toLowerCase();
  refilter();
  paintDiff();
});

// --- comparison --------------------------------------------------------
// A baseline stays loaded across Clear, so the usual loop is: load, Clear,
// repeat the flow, watch Missing count down.
const diff = { file: '', result: null, live: [], focus: null, open: new Set(), timer: 0, cost: 0, painted: '', load: 0 };
const MAX_BASELINE = 64 * 1024 * 1024;
const DIFF_SEV = { missing: 'bad', changed: 'warn' };

$('compare').addEventListener('click', () => $('baseline').click());
$('baseline').addEventListener('change', async (ev) => {
  const file = ev.target.files[0];
  if (!file) return;
  const load = ++diff.load;
  let baseline;
  let problem = '';
  try {
    if (file.size > MAX_BASELINE) throw new Error('The file is over 64 MB');
    const text = await file.text().catch(() => { throw new Error('The file could not be read'); });
    baseline = parseSession(text);
  } catch (err) {
    problem = err.message;
  }
  ev.target.value = ''; // picking the same file again must fire change
  if (load !== diff.load) return;
  fail('baseline', problem && `Could not load ${file.name}: ${problem}. ${state.baseline ? 'The previous baseline is still loaded' : 'Nothing was compared'}`);
  if (problem) return;
  state.baseline = baseline;
  diff.file = file.name;
  diff.focus = null;
  for (const b of $('diffCounts').children) b.setAttribute('aria-pressed', 'false');
  diff.open.clear();
  $('diff').hidden = false;
  const { header, events } = baseline;
  $('diffName').replaceChildren('Baseline ', Object.assign(document.createElement('b'), { textContent: file.name }));
  $('diffName').title = [file.name, header.notes, pageLabel(header.page), new Date(header.startedAt).toLocaleString(), events.length + ' events'].filter(Boolean).join('\n');
  refreshDiff();
  showDiff(true);
});

// The current side is the export itself, read back the way the baseline was.
function buildDiff() {
  const live = [...state.events].sort((a, b) => a.ts - b.ts || a.seq - b.seq);
  return { live, result: compareSessions(state.baseline, parseSession(toJsonl(session()))) };
}

// Redacting a long session takes time, so the pause between passes grows with it.
function scheduleDiff() {
  if (state.baseline && !diff.timer) diff.timer = setTimeout(refreshDiff, Math.max(400, diff.cost * 10));
}

function refreshDiff() {
  clearTimeout(diff.timer);
  diff.timer = 0;
  if (!state.baseline) return;
  const t = performance.now();
  Object.assign(diff, buildDiff());
  diff.cost = performance.now() - t;
  const { counts, notes } = diff.result;
  for (const btn of $('diffCounts').children) {
    const n = counts[btn.dataset.diff];
    btn.dataset.state = state.events.length && n ? DIFF_SEV[btn.dataset.diff] || '' : '';
    rollCount(btn, n);
  }
  $('diffNotes').replaceChildren(...notes.map((n) => Object.assign(document.createElement('p'), { textContent: n })));
  paintDiff();
}

function showDiff(on) {
  on = on && !!state.baseline;
  $('viewEvents').setAttribute('aria-pressed', String(!on));
  $('viewDiff').setAttribute('aria-pressed', String(on));
  $('list').hidden = on;
  $('diffList').hidden = !on;
  $('diffNotes').hidden = !on || !diff.result.notes.length;
  $('headCheck').textContent = on ? 'Difference' : 'Check';
  if (on) paintDiff();
}

const captured = (r) => r.cur && diff.live[r.cur.seq - 1];
const diffKey = (r) => (r.base ? 'b' + r.base.seq : 'c' + captured(r)?.seq);
const diffVisible = (r) => (diff.focus ? r.status === diff.focus : r.status !== 'same') &&
  !state.hidden.has((r.cur || r.base).vendor) && [r.base, r.cur].some((e) => e && matches(e));

function paintDiff() {
  const box = $('diffList');
  if (box.hidden || !diff.result) return;
  $('diffNotes').hidden = !diff.result.notes.length;
  const rows = state.events.length ? diff.result.rows.filter(diffVisible) : [];
  // Rebuilding would drop a text selection, so skip a pass that changes nothing.
  const painted = JSON.stringify([state.events.length > 0, diff.focus, state.startedAt, state.baseline.header, rows]);
  if (painted === diff.painted) return;
  diff.painted = painted;
  const top = box.scrollTop;
  const focused = document.activeElement?.closest?.('#diffList .row')?.dataset.key;
  if (rows.length) box.replaceChildren(...rows.map(diffRow));
  else {
    const hint = document.createElement('div');
    hint.className = 'hint';
    const { counts } = diff.result;
    const none = !counts.missing && !counts.added && !counts.changed;
    const [title, text] = !state.events.length ? ['Repeat the flow on the page', `The baseline has ${diff.result.totals.base} events to compare. Differences appear here as this session is recorded.`]
      : none && !diff.focus ? ['No differences', `All ${counts.same} events match the baseline.`]
        : ['Nothing matches the current filters', ''];
    hint.append(Object.assign(document.createElement('b'), { textContent: title }), Object.assign(document.createElement('p'), { textContent: text }));
    box.replaceChildren(hint);
  }
  box.scrollTop = top;
  if (focused) [...box.children].find((el) => el.dataset.key === focused)?.focus({ preventScroll: true });
}

const diffOffset = (e, header) => (e.historical ? 'before' : '+' + (Math.max(0, e.ts - header.startedAt) / 1000).toFixed(1) + 's');

function diffRow(r) {
  const e = r.cur || r.base;
  const el = document.createElement('div');
  el.className = 'row grid';
  el.dataset.key = diffKey(r);
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  // A missing event has no time in this session; its baseline time is in the detail.
  const t = span('t', r.cur ? diffOffset(r.cur, diff.result.current) : '-');
  const v = span('v', e.vendor);
  v.dataset.vendor = e.vendor;
  const sw = document.createElement('i');
  sw.style.setProperty('--ink', `var(--v-${e.vendor}, var(--v-generic))`);
  v.prepend(sw);
  const text = r.changes.length
    ? r.changes.map((c) => `${c.path}: ${showValue(c.from)} → ${showValue(c.to)}`).join(', ')
    : preview(e) ?? '';
  const c = span('c', { missing: 'Missing', added: 'Added', same: 'Unchanged', changed: '' }[r.status] || summarise(r.changes));
  c.title = c.textContent;
  c.dataset.sev = DIFF_SEV[r.status] || 'note';
  if (DIFF_SEV[r.status]) {
    el.classList.add('hit');
    el.style.setProperty('--flag-tint', r.status === 'missing' ? 'var(--bad-tint)' : 'var(--warn-tint)');
  }
  el.append(t, v, span('e', e.event), span('p', text), c);
  const key = diffKey(r);
  const set = (open) => {
    el.classList.toggle('open', open);
    el.setAttribute('aria-expanded', String(open));
    el.querySelector('.detail')?.remove();
    if (open) el.append(diffDetail(r));
    open ? diff.open.add(key) : diff.open.delete(key);
  };
  set(diff.open.has(key));
  el.addEventListener('click', () => set(!el.classList.contains('open')));
  el.addEventListener('keydown', (ev) => {
    if (ev.target !== el || (ev.key !== 'Enter' && ev.key !== ' ')) return;
    ev.preventDefault();
    set(!el.classList.contains('open'));
  });
  return el;
}

function diffDetail(r) {
  const { baseline, current } = diff.result;
  const box = document.createElement('div');
  box.className = 'detail';
  box.addEventListener('click', (ev) => ev.stopPropagation());
  const payload = document.createElement('div');
  payload.className = 'payload';
  if (r.changes.length) {
    const wrap = document.createElement('div');
    wrap.className = 'changes';
    const t = document.createElement('table');
    const head = t.createTHead().insertRow();
    for (const h of ['Parameter', 'Baseline', 'This session']) head.append(Object.assign(document.createElement('th'), { textContent: h, scope: 'col' }));
    const body = t.createTBody();
    for (const c of r.changes) {
      const tr = body.insertRow();
      tr.insertCell().textContent = c.path;
      for (const [value, absent] of [[c.from, c.kind === 'added'], [c.to, c.kind === 'missing']]) {
        const td = tr.insertCell();
        td.textContent = absent ? 'not set' : showValue(value);
        if (absent) td.className = 'none';
      }
    }
    wrap.append(t);
    payload.append(wrap);
  } else {
    const e = r.cur || r.base;
    payload.append(Object.assign(document.createElement('pre'), { textContent: JSON.stringify({ source: e.source, event: e.event, url: e.url, page: e.page, params: e.params }, null, 2) }));
  }
  const side = document.createElement('div');
  side.className = 'side';
  const was = r.base && `event ${r.base.seq} (${diffOffset(r.base, baseline)})`;
  const now = r.cur && `event ${r.cur.seq} (${diffOffset(r.cur, current)})`;
  const why = document.createElement('p');
  why.className = 'why';
  why.textContent = r.status === 'missing' ? `Baseline ${was} has no counterpart in this session.`
    : r.status === 'added' ? `This session's ${now} has no counterpart in the baseline.`
      : `Baseline ${was} is paired with this session's ${now}.`;
  why.textContent += ' Values are shown as exported, with masking.';
  side.append(why);
  if (captured(r)) {
    const go = document.createElement('button');
    go.type = 'button';
    go.className = 'ghost';
    go.textContent = 'Show in Events';
    go.addEventListener('click', () => reveal(captured(r)));
    side.append(go);
  }
  box.append(payload, side);
  return box;
}

for (const btn of $('diffCounts').children) {
  btn.addEventListener('click', () => {
    diff.focus = diff.focus === btn.dataset.diff ? null : btn.dataset.diff;
    for (const b of $('diffCounts').children) b.setAttribute('aria-pressed', String(b.dataset.diff === diff.focus));
    showDiff(true);
  });
}
$('viewEvents').addEventListener('click', () => showDiff(false));
$('viewDiff').addEventListener('click', () => showDiff(true));
$('diffSave').addEventListener('click', () => {
  refreshDiff();
  download(compareToMarkdown(diff.result, diff.file), compareFileBase(diff.result) + '.md', 'text/markdown');
});
$('diffClose').addEventListener('click', () => {
  clearTimeout(diff.timer);
  Object.assign(diff, { file: '', result: null, live: [], focus: null, open: new Set(), timer: 0, cost: 0, painted: '' });
  state.baseline = null;
  $('diff').hidden = true;
  $('diffList').replaceChildren();
  fail('baseline', '');
  showDiff(false);
  $('compare').focus();
});

// --- boot --------------------------------------------------------------
chrome.devtools.inspectedWindow.eval('JSON.stringify({href: location.href, ua: navigator.userAgent})', (res) => {
  if (!res) return;
  const { href, ua } = JSON.parse(res);
  state.page = href;
  state.userAgent = ua;
});
arm();
drawStrip();
const elapsed = () => {
  const s = Math.floor((Date.now() - state.startedAt) / 1000);
  $('recTime').textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
};
elapsed();
const clockTimer = setInterval(() => state.recording && elapsed(), 1000);
const drainTimer = setInterval(drain, 500);
window.addEventListener('pagehide', () => {
  state.recording = false;
  clearInterval(drainTimer);
  clearInterval(clockTimer);
  stopTap();
});
