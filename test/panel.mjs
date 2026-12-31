// Run the shipped panel in headless Chrome, supplying synthetic DevTools inputs.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

function setup(realClock) {
  window.fixture = { now: 12000, documentId: 'same',
    url: 'https://www.google-analytics.com/g/collect?v=2&tid=G-TEST&en=purchase&gcs=G111&ep.transaction_id=ORDER' };
  fixture.stage = stage => {
    document.body.dataset.stage = stage;
    navigator.sendBeacon('/stage/' + stage + '/' + document.readyState);
  };
  fixture.stage('setup');
  window.addEventListener('error', () => fixture.stage('script-error'));
  // The real tap timestamps pushes in its own frame. A synthetic 1970
  // panel start makes the timeline draw half a million hourly ticks per frame.
  if (!realClock) Date.now = () => fixture.now;
  const setTimer = window.setTimeout;
  window.setTimeout = (fn, ms, ...rest) => (ms === 60000 ? (fixture.expire = fn, 0) : setTimer(fn, ms, ...rest));
  window.setInterval = (fn, ms) => { if (ms === 500) fixture.poll = fn; };
  window.chrome ??= {};
  chrome.devtools = {
    network: {
      onRequestFinished: { addListener(fn) { fixture.finish = fn; } },
      onNavigated: { addListener() {} },
    },
    inspectedWindow: {
      eval(code, callback) {
        if (code.includes('.resources?.(')) {
          if (fixture.frame) return callback(fixture.frame.contentWindow.eval(code));
          callback({ documentId: fixture.documentId, names: fixture.names || [fixture.url] });
        }
        if (code.includes('__pulsecheck.drain()')) fixture.reply = callback;
      },
    },
  };
  URL.createObjectURL = blob => { fixture.blob = blob; return 'about:blank'; };
  HTMLAnchorElement.prototype.click = () => {};
}

async function scenario() {
  const click = id => document.getElementById(id).click();
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const hit = start => fixture.finish({
    startedDateTime: typeof start === 'number' ? new Date(start).toISOString() : start,
    request: { method: 'GET', url: fixture.url },
  });
  const item = (ts, msg, historical = false) => ({ ts, msg, historical, layer: 'dataLayer' });
  const reply = items => fixture.reply(JSON.stringify({ items, documentId: fixture.documentId, page: 'https://example.test/' }));
  const json = async () => {
    click('jsonl');
    return (await fixture.blob.text()).trim().split('\n').map(line => JSON.parse(line));
  };
  fixture.poll();
  reply([item(11000, { event: 'startup' }, true)]);
  hit(undefined);
  const startup = await json();
  check(startup.length === 3 && startup[1].historical && startup[2].ts === 12000, 'startup history and fallback');

  fixture.poll(); // callback is outstanding when the user clicks Clear
  fixture.now = 14000;
  click('clear');
  fixture.now = 16000;
  hit(13000);
  hit(14000);
  hit(undefined);
  hit('invalid');
  hit(15000);
  const denied = ['consent', 'default', { analytics_storage: 'denied' }];
  reply([item(13500, denied), item(14000, denied), item(null, denied),
    item(14200, denied, true), item(14500, { event: 'begin_checkout' })]);

  const [header, ...events] = await json();
  check(header.startedAt === 14000 && events.length === 2, 'only two rows in new audit');
  check(events[0].event === 'begin_checkout' && events[0].ts === 14500 && events[0].seq === 1, 'mixed drain');
  check(events[1].event === 'purchase' && events[1].ts === 15000 && events[1].seq === 2 && !events[1].consent, 'clean purchase');
  check(document.querySelectorAll('#list .row').length === 2, 'visible timeline');
  click('md');
  const md = await fixture.blob.text();
  check(md.includes('begin_checkout') && md.includes('purchase') && md.includes('Duplicate suspects: **0**') &&
    /Consent observations[^\n]+\*\*0\*\*/.test(md) && !md.includes('consent_default'), 'Markdown findings');

  fixture.poll();
  click('clear'); // 16000 supersedes 14000
  hit(15500);
  reply([item(15500, denied), item(16001, { event: 'next' })]);
  const again = await json();
  check(again.length === 2 && again[1].event === 'next' && again[1].seq === 1, 'latest Clear');
  fixture.poll();
  reply([item(16002, ['consent', 'default', { analytics_storage: 'granted' }]),
    item(16003, ['consent', 'default', { analytics_storage: 'denied', region: ['US-AK'] }])]);
  hit(16004);
  await new Promise(resolve => setTimeout(resolve, 500));
  check(document.querySelector('#list').textContent.includes('Region-dependent consent'), 'live regional note');
  const last = (await json()).at(-1);
  check(last.regionDependentConsent?.[0] === 'analytics_storage' && !last.consent?.analytics_storage, 'regional JSONL');
  click('md');
  check((await fixture.blob.text()).includes('Region-dependent consent (effective region unknown): **1**'), 'regional Markdown');

  fixture.now = 16500;
  click('clear');
  const watch = (start, path, redirectURL = '') => fixture.finish({
    startedDateTime: new Date(start).toISOString(),
    request: { method: 'GET', url: 'https://mc.yandex.ru/watch/' + path },
    response: { status: redirectURL ? 302 : 200, redirectURL },
  });
  const rows = async () => (await json()).slice(1).filter(e => e.vendor === 'metrica').map(e => e.url.split('/watch/')[1]);
  watch(16400, '9?a=0', '/watch/9/1?a=0&redirnss=1');
  watch(16501, '9/1?a=0&redirnss=1');
  check((await rows()).length === 0, 'redirect of a hit sent before Clear');
  watch(16510, '9?a=1', '/watch/9/1?a=1&redirnss=1');
  watch(16511, '9/1?a=1&redirnss=1');
  watch(16520, '9/1?a=2&redirnss=1');
  check((await rows()).join() === '9?a=1,9/1?a=2&redirnss=1', 'Metrica redirect counts once');

  fixture.now = 17000;
  click('clear');
  const snapshot = async (startedAt) => {
    fixture.poll();
    fixture.reply(JSON.stringify({ items: [item(17500, denied, true)], documentId: fixture.documentId, startedAt, page: 'https://example.test/' }));
    return (await json()).length - 1;
  };
  check(await snapshot(16900) === 0, 'snapshot of a page loaded before Clear');
  check(await snapshot(17000) === 0, 'snapshot of a page loaded in the Clear millisecond');
  check(await snapshot(17100) === 1, 'snapshot of a page loaded after Clear');

}

async function undoClear() {
  const $ = id => document.getElementById(id);
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const hit = (start, name) => fixture.finish({
    startedDateTime: new Date(start).toISOString(),
    request: { method: 'GET', url: fixture.url.replace('purchase', name).replace('ORDER', name) },
  });
  let startedAt = 12400;
  const push = (ts, msg, historical = false) => {
    fixture.poll();
    fixture.reply(JSON.stringify({ items: [{ ts, msg, historical, layer: 'dataLayer' }], startedAt, documentId: fixture.documentId, page: 'https://example.test/' }));
  };
  const denied = ['consent', 'default', { analytics_storage: 'denied' }];
  const num = () => document.querySelector('.check[data-check="consent"] .num').textContent;
  const settle = () => new Promise(resolve => setTimeout(resolve, 500));
  const read = async () => {
    $('jsonl').click();
    return (await fixture.blob.text()).trim().split('\n').map(line => JSON.parse(line));
  };
  const names = rows => rows.slice(1).map(e => e.event).join();

  $('clear').click();
  check($('undoBar').hidden, 'nothing to undo in an empty session');
  fixture.now = 13000;
  fixture.documentId = 'fresh';
  fixture.names = ['page_view', 'early'].map(n => fixture.url.replace('purchase', n).replace('ORDER', n));
  hit(12500, 'page_view');
  push(12549, denied);
  await settle();
  check(num() === '1', 'early hit counted: ' + num());
  const row = document.querySelector('#list .row.hit');
  check(row.querySelector('.c').textContent === 'Sent before consent default', 'early flag');
  row.click();
  check(row.querySelector('.why').textContent.includes('49 ms before'), 'early reason');
  check(row.querySelector('.refs button').textContent.startsWith('Go to consent at'), 'early link');
  const before = await read();
  check(before[1].beforeConsentDefault.gap === 49, 'early JSONL');

  fixture.now = 14000;
  $('clear').click();
  check(!$('undoBar').hidden && $('undoText').textContent === 'Cleared 2 events', 'undo offered');
  check(!document.querySelector('#list .row') && num() === '0', 'cleared');
  $('clear').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
  $('clear').click();
  check(!$('undoBar').hidden, 'clearing an empty session keeps the undo');
  hit(13900, 'late'); // started before Clear, finished after it
  fixture.now = 15000;
  hit(14600, 'after');
  push(14700, denied); // the site repeats its default; the first one was cleared
  await settle();
  check(names(await read()) === 'after,consent_default', 'new session only');
  check(num() === '0', 'a cleared default is not a missing one');
  $('undo').focus();
  $('undo').click();
  check($('undoBar').hidden && document.activeElement === $('clear'), 'undo bar closes and focus stays');
  const rows = await read();
  check(names(rows) === 'page_view,consent_default,late,after,consent_default', 'merged: ' + names(rows));
  check(rows[0].startedAt === before[0].startedAt, 'clock restored');
  check(rows.slice(1).every((e, i) => e.seq === i + 1), 'renumbered');
  await settle();
  check(document.querySelectorAll('#list .row').length === 5 && $('count').textContent === '5 events', 'rows restored');
  check(document.querySelector('#list .row.open .e').textContent === 'page_view', 'open row restored');

  // Clear, then reload: the new page's snapshot is kept, the old page's is not,
  // and Undo brings both back together with a redirected Metrica hit.
  const watch = (start, path, redirectURL = '') => fixture.finish({
    startedDateTime: new Date(start).toISOString(),
    request: { method: 'GET', url: 'https://mc.yandex.ru/watch/' + path }, response: { status: 200, redirectURL },
  });
  fixture.now = 16000;
  $('clear').click();
  push(16010, { event: 'old_page' }, true);
  watch(15990, '9?a=1', '/watch/9/1?a=1');
  watch(16005, '9/1?a=1');
  startedAt = 16100;
  fixture.documentId = 'reloaded';
  push(16200, { event: 'new_page' }, true);
  hit(16250, 'early');
  push(16300, denied);
  check(names(await read()) === 'new_page,early,consent_default', 'after reload: ' + names(await read()));
  await settle();
  check(num() === '1', 'early hit on a page loaded after Clear: ' + num());
  $('undo').click();
  watch(16400, '9/1?a=1');
  const all = await read();
  check(all.length === 12 && all.some(e => e.event === 'old_page') && all.some(e => e.event === 'new_page'), 'undo after reload: ' + names(all));
  check(all.filter(e => e.vendor === 'metrica').length === 2, 'replay leaves no stale redirect');

  $('clear').click();
  fixture.expire();
  check($('undoBar').hidden && names(await read()) === '', 'undo expires');
}

async function documents() {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const frame = document.createElement('iframe');
  const load = () => new Promise(resolve => { frame.onload = resolve; });
  const ready = load();
  frame.src = 'fixture.html';
  document.body.append(frame);
  await ready;
  fixture.stage('loaded');
  const tap = () => frame.contentWindow.__pulsecheck;
  const drain = () => {
    fixture.poll();
    const batch = tap().drain();
    fixture.reply(JSON.stringify(batch));
    return batch.documentId;
  };
  const push = (action, value) => frame.contentWindow.dataLayer.push(['consent', action, { analytics_storage: value }]);
  const hit = (ts, names = [fixture.url]) => {
    fixture.names = names;
    fixture.finish({ startedDateTime: new Date(ts).toISOString(), request: { method: 'GET', url: fixture.url } });
  };
  const read = async () => {
    document.getElementById('jsonl').click();
    const [header, ...rows] = (await fixture.blob.text()).trim().split('\n').map(line => JSON.parse(line));
    check(header.startedAt <= rows[0].ts && rows[0].ts - header.startedAt < 30000, 'panel and tap share a clock');
    return rows;
  };
  const perf = frame.contentWindow.performance;
  const resource = perf.getEntriesByType('resource').find(r => r.name.endsWith('/tap.js'));
  check(resource && tap().resources(Math.ceil(perf.timeOrigin + resource.startTime)).names.includes(resource.name), 'local timing');
  push('update', 'granted');
  const a = drain();
  fixture.stage('drained');
  const oldStart = frame.contentWindow.Date.now() + 1;
  await new Promise(resolve => setTimeout(resolve, 20));
  const reload = load();
  frame.contentWindow.location.reload();
  fixture.stage('reloading');
  await reload;
  fixture.stage('reloaded');
  push('default', 'denied');
  const b = drain();
  fixture.stage('second-drain');
  check(a && b && a !== b, 'reload creates a new tap');
  check(!tap().resources(oldStart), 'reject pre-document start');
  fixture.frame = frame;
  hit(oldStart); // A completed in B, with B's current page label
  fixture.stage('late-hit');
  check(!(await read()).find(e => e.source === 'network').consent, 'late completion remains unknown');
  fixture.frame = null;
  fixture.stage('late-export');
  fixture.documentId = b;
  const ts = frame.contentWindow.Date.now() + 100;
  hit(ts);
  hit(ts + 1, []);
  hit(ts + 2, [fixture.url, fixture.url]);
  fixture.stage('hits');
  fixture.stage('export');
  const rows = (await read()).filter(e => e.ts !== oldStart || e.source !== 'network');
  check(rows[2].consent?.analytics_storage === 'denied' && !rows[3].consent && !rows[4].consent, 'reload and unknown');
  await new Promise(resolve => setTimeout(resolve, 500));
  check(document.getElementById('list').textContent.includes('Claims consent that was denied'), 'live mismatch');
  document.getElementById('md').click();
  check((await fixture.blob.text()).includes('claims consent the page did not grant'), 'Markdown mismatch');
  push('update', 'granted');
  fixture.stage('spa');
  frame.contentWindow.history.pushState({}, '', '#checkout');
  check(drain() === b, 'route keeps tap');
  hit(frame.contentWindow.Date.now() + 200);
  check((await read()).at(-1).consent?.analytics_storage === 'granted', 'SPA update');
}

async function planFlow() {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const $ = id => document.getElementById(id);
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const issues = document.querySelector('.check[data-check="plan"]');
  const count = () => issues.querySelector('.num').textContent;
  const load = async (name, text) => {
    const files = new DataTransfer();
    files.items.add(new File([text], name));
    $('planFile').files = files.files;
    $('planFile').dispatchEvent(new Event('change'));
    await wait(50);
  };
  const hit = (start, query) => fixture.finish({
    startedDateTime: new Date(start).toISOString(),
    request: { method: 'GET', url: 'https://www.google-analytics.com/g/collect?v=2&tid=G-TEST&' + query },
  });
  check(issues.hidden && $('plan').hidden && !$('planLoad').hidden, 'nothing shown before a plan is loaded');
  await load('bad.json', '{"events":');
  check($('err').textContent.includes('Could not load bad.json') && $('plan').hidden, 'bad file is refused');

  await load('plan.json', JSON.stringify({ events: {
    add_to_cart: { properties: { value: { type: 'number' } } }, purchase: { properties: { value: { type: 'number' } } }, refund: {},
  } }));
  check(!$('err').textContent && !$('plan').hidden && !issues.hidden && $('planLoad').hidden, 'plan loaded');
  check(!issues.dataset.state, 'no green zero before a planned event');
  hit(12100, 'en=page_view');
  hit(12200, 'en=add_to_cart&epn.value=5');
  hit(12300, 'en=purchase&ep.value=jane%40example.com');
  hit(12400, 'en=Refund');
  await wait(500);
  check(count() === '2' && issues.dataset.state === 'warn', 'live count ' + count());
  check($('planSeen').textContent === '2 of 3 planned events seen', $('planSeen').textContent);
  check([...document.querySelectorAll('#list .row .c')].some(c => c.title.split('\n').includes('value is text, not a number')), 'row finding');
  issues.click();
  check(document.querySelectorAll('#list .row:not([hidden])').length === 2, 'focus shows findings only');
  $('planToggle').click();
  const items = [...document.querySelectorAll('#planList li')].map(li => li.dataset.name);
  check(items.join() === 'refund,add_to_cart,purchase', 'unseen first: ' + items);
  document.querySelector('#planList li[data-name="add_to_cart"] button').click();
  check(document.querySelector('#list .row.open .e').textContent === 'add_to_cart', 'go to a hidden row');
  check($('planList').scrollWidth <= $('planList').clientWidth && document.body.scrollWidth <= innerWidth, 'no sideways scroll');
  $('planSave').click();
  const md = await fixture.blob.text();
  check(md.includes('Planned events seen: **2 of 3**') && md.includes('Plan name') === false && md.includes('"refund"'), 'export');
  check(!md.includes('jane@example.com'), 'export is redacted');

  fixture.now = 13000;
  $('clear').click();
  check($('planSeen').textContent === '0 of 3 planned events seen' && count() === '0', 'Clear keeps the plan');
  hit(13100, 'en=add_to_cart');
  await wait(500);
  issues.click();
  $('planClose').click();
  check($('plan').hidden && issues.hidden && !document.querySelector('#list .row.hit'), 'Remove drops the findings');
  check(document.querySelectorAll('#list .row:not([hidden])').length === 1, 'Remove drops the focus');
}

async function layout() {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const narrow = location.hash === '#narrow';
  // Headless Chromium widens a 411px window to its minimum (504px); the narrow layout still applies.
  check((innerWidth <= 860) === narrow, 'viewport ' + innerWidth);
  const path = 'customer.profile.contact_details.primary_email_address_for_receipts';
  const nested = path.split('.').reduceRight((value, key) => ({ [key]: value }), 'jane@example.com');
  fixture.poll();
  fixture.reply(JSON.stringify({ page: 'https://example.test/', items: [
    { ts: 12100, msg: ['consent', 'default', { analytics_storage: 'denied' }], layer: 'dataLayer' },
    { ts: 12150, msg: { event: 'receipt', ...nested }, layer: 'dataLayer' },
  ] }));
  fixture.finish({
    startedDateTime: new Date(12200).toISOString(),
    request: { method: 'GET', url: 'https://www.google-analytics.com/g/collect?v=2&tid=G-TEST&gcs=G100&en=sign_up&ep.email=jane%40example.com' },
  });
  await new Promise(resolve => setTimeout(resolve, 500));
  const list = document.getElementById('list');
  const fits = (when) => check(list.scrollWidth <= list.clientWidth, when + ': list overflow ' + list.scrollWidth + ' > ' + list.clientWidth);
  const rows = [...document.querySelectorAll('#list .row.hit')];
  const row = rows.find(r => r.querySelector('.c').textContent.includes('ep.email'));
  check(row, 'masked finding row');
  check(row.querySelector('.c').getBoundingClientRect().width > 100, 'Check cell width ' + row.querySelector('.c').getBoundingClientRect().width);
  check((getComputedStyle(document.querySelector('#head span:nth-child(5)')).display === 'none') === narrow, 'header columns');
  fits('closed');
  row.click();
  check([...row.querySelectorAll('.views button')].some(b => b.textContent === 'As exported'), 'As exported view');
  const long = rows.find(r => r.querySelector('.c').textContent.includes('customer.profile'));
  check(long, 'long-path finding row');
  long.click();
  check(long.querySelector('.why').textContent.includes(path), 'reason names the path');
  fits('long path open');
}

async function comparison() {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const $ = id => document.getElementById(id);
  const settle = () => new Promise(resolve => setTimeout(resolve, 600));
  const hit = (ts, en, extra = '') => fixture.finish({
    startedDateTime: new Date(ts).toISOString(),
    request: { method: 'GET', url: 'https://www.google-analytics.com/g/collect?v=2&tid=G-TEST&en=' + en + extra },
  });
  const load = async (text, name) => {
    const files = new DataTransfer();
    files.items.add(new File([text], name));
    $('baseline').files = files.files;
    $('baseline').dispatchEvent(new Event('change'));
    await settle();
  };
  const rows = () => [...document.querySelectorAll('#diffList .row')].map(r => r.querySelector('.e').textContent + ': ' + r.querySelector('.c').textContent).join('; ');
  const n = kind => document.querySelector('[data-diff="' + kind + '"] .num').textContent;

  hit(12100, 'page_view');
  hit(12200, 'add_to_cart');
  hit(12300, 'purchase', '&epn.value=129&ep.email=jane%40example.com');
  $('jsonl').click();
  const saved = await fixture.blob.text();
  fixture.now = 20000;
  $('clear').click();

  await load(saved.replace('"schema":1', '"schema":9'), 'future.jsonl');
  check($('err').textContent.includes('Schema version 9 is not supported') && $('diff').hidden, 'unsupported schema: ' + $('err').textContent);
  await load(saved, 'before.jsonl');
  check(!$('err').textContent && !$('diff').hidden && $('list').hidden, 'baseline loads and clears the error');
  check($('diffList').textContent.includes('Repeat the flow'), 'empty session hint');

  hit(20100, 'page_view');
  hit(20200, 'purchase', '&epn.value=99&ep.email=jane%40example.com');
  hit(20300, 'refund');
  await settle();
  check(rows() === 'add_to_cart: Missing; purchase: value changed; refund: Added', 'live rows: ' + rows());
  check(['missing', 'added', 'changed', 'same'].map(n).join() === '1,1,1,1', 'counts');
  await load('{"type":"session"', 'broken.jsonl');
  check($('err').textContent.includes('Line 1 is not valid JSON') && rows().startsWith('add_to_cart'), 'a bad file keeps the previous baseline');

  const changed = [...document.querySelectorAll('#diffList .row')][1];
  changed.click();
  check(changed.querySelector('td:nth-child(2)').textContent === '129' && changed.querySelector('td:nth-child(3)').textContent === '99', 'parameter table');
  hit(20400, 'refund');
  await settle();
  check(document.querySelectorAll('#diffList .row.open').length === 1, 'an open row survives a live update');
  check($('diffList').scrollWidth <= $('diffList').clientWidth, 'no sideways scroll');
  document.querySelector('[data-diff="same"]').click();
  check(rows() === 'page_view: Unchanged', 'unchanged filter');
  document.querySelector('[data-diff="same"]').click();

  $('diffSave').click();
  const md = await fixture.blob.text();
  check(md.includes('changed `value`: `129` to `99`') && md.includes('before.jsonl') && !md.includes('jane'), 'comparison export');
  [...document.querySelectorAll('#diffList .ghost')].find(b => b.textContent === 'Show in Events').click();
  check($('diffList').hidden && document.querySelector('#list .row.open .e').textContent === 'purchase', 'link to the captured event');
  $('diffClose').click();
  check($('diff').hidden && document.querySelectorAll('#list .row').length === 4, 'removing the baseline keeps the recording');
}

async function filtering() {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const frame = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve)));
  const list = document.getElementById('list');
  const push = (...items) => {
    fixture.poll();
    fixture.reply(JSON.stringify({ items: items.map(([ts, event, page]) =>
      ({ ts, msg: { event }, layer: 'dataLayer', page: 'https://example.test/' + page })) }));
  };
  const type = value => {
    const input = document.getElementById('filter');
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };
  const shown = selector => [...list.querySelectorAll(selector)].filter(el => el.checkVisibility());
  const events = () => shown('.row').map(r => r.querySelector('.e').textContent).join();
  const pages = () => shown('.page').map(p => p.textContent).join();
  const count = () => document.getElementById('count').textContent;

  push([12100, 'alpha_1', 'a'], [12200, 'beta_1', 'b'], [12300, 'alpha_2', 'a']);
  check(pages() === 'Page 1example.test/a,Page 2example.test/b,Page 1example.test/a', 'page runs ' + pages());
  const [first, , third] = shown('.row');
  first.click();
  third.click();
  type('alpha');
  check(events() === 'alpha_1,alpha_2' && count() === '2 of 3 events', 'filtered rows ' + events());
  check(pages() === 'Page 1example.test/a', 'runs of one page join when the page between is filtered out: ' + pages());
  check(shown('.row')[0] === first && shown('.row.open .detail').length === 2, 'filtering keeps rows and their open state');

  push([12400, 'beta_2', 'b'], [12500, 'alpha_3', 'b']);
  check(events() === 'alpha_1,alpha_2,alpha_3' && count() === '3 of 5 events', 'live capture under a filter ' + events());
  check(pages() === 'Page 1example.test/a,Page 2example.test/b', 'live page header ' + pages());
  push([12450, 'alpha_late', 'b']);
  check(events() === 'alpha_1,alpha_2,alpha_late,alpha_3', 'late push ' + events());
  push([12150, 'alpha_edge', 'b']); // on a page boundary: rebuilds the list on the next frame
  third.focus();
  await frame();
  await frame();
  check(events() === 'alpha_1,alpha_edge,alpha_2,alpha_late,alpha_3', 'boundary push ' + events());
  check(document.activeElement === third && third.classList.contains('open'), 'rebuild keeps focus and the open row');

  type('beta_0'); // the first row of the session arrives late, then a new page run starts
  push([12050, 'beta_0', 'a'], [12550, 'beta_0', 'c']);
  check(events() === 'beta_0,beta_0' && pages() === 'Page 1example.test/a,Page 3example.test/c', 'late first row ' + events() + pages());

  type('nothing');
  check(!shown('.row').length && !shown('.page').length && list.textContent.includes('Nothing matches'), 'empty result');
  push([12600, 'beta_3', 'c']);
  check(list.querySelectorAll('#empty').length === 1, 'one empty hint');
  type('');
  check(events() === 'beta_0,alpha_1,alpha_edge,beta_1,alpha_2,beta_2,alpha_late,alpha_3,beta_0,beta_3' && count() === '10 events', 'cleared ' + events());
  check(!list.querySelector('#empty'), 'hint removed');

  push(...Array.from({ length: 400 }, (_, i) => [13000 + i, i % 8 ? 'gamma' : 'delta', 'c']));
  const target = [...list.querySelectorAll('.row')].at(-150);
  target.focus();
  target.scrollIntoView({ block: 'center' });
  await frame();
  await frame();
  const before = list.scrollTop;
  for (const value of ['gamma', '']) {
    type(value);
    await frame();
    await frame();
    check(before > 1000 && Math.abs(list.scrollTop - before) < 2, 'scroll position ' + before + ' to ' + list.scrollTop);
  }
  check(document.activeElement === target, 'focus survives');
  type('delta');
  type('');
  check(list.querySelector('.chunk.wait'), 'growing chunks off screen sit out a frame');
  await frame();
  await frame();
  check(!list.querySelector('.chunk.wait'), 'and come back');

  document.getElementById('clear').click();
  check(!list.querySelector('.row, .page, .chunk') && list.querySelector('#empty'), 'Clear empties the list');
}

// Compare, the plan check, filters and Undo share the row map, the live checks
// and the list, so this walks through them in one session.
async function together() {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const $ = id => document.getElementById(id);
  const settle = () => new Promise(resolve => setTimeout(resolve, 600));
  const hit = (ts, en, extra = '') => fixture.finish({
    startedDateTime: new Date(ts).toISOString(),
    request: { method: 'GET', url: 'https://www.google-analytics.com/g/collect?v=2&tid=G-TEST&en=' + en + extra },
  });
  const load = async (input, name, text) => {
    const files = new DataTransfer();
    files.items.add(new File([text], name));
    $(input).files = files.files;
    $(input).dispatchEvent(new Event('change'));
    await settle();
  };
  const type = value => { $('filter').value = value; $('filter').dispatchEvent(new Event('input')); };
  const issues = document.querySelector('.check[data-check="plan"]');
  const n = kind => document.querySelector('[data-diff="' + kind + '"] .num').textContent;
  const shown = box => [...$(box).querySelectorAll('.row')].filter(r => r.checkVisibility()).map(r => r.querySelector('.e').textContent).join();

  hit(12100, 'page_view');
  hit(12200, 'add_to_cart', '&epn.value=5');
  hit(12300, 'purchase', '&epn.value=9');
  $('jsonl').click();
  await load('baseline', 'before.jsonl', await fixture.blob.text());
  await load('planFile', 'plan.json', JSON.stringify({ events: { add_to_cart: { properties: { value: { type: 'number' } } }, purchase: { properties: { value: { type: 'number' } } } } }));
  check(n('same') === '3' && issues.querySelector('.num').textContent === '0' && $('planSeen').textContent.startsWith('2 of 2'), 'both files loaded');
  check(!$('diffList').hidden, 'loading a plan leaves the comparison open');
  $('viewEvents').click();
  [...$('list').querySelectorAll('.row')].at(-1).click();
  $('viewDiff').click();

  fixture.now = 20000;
  $('clear').click();
  check(n('missing') === '3' && $('planSeen').textContent.startsWith('0 of 2'), 'Clear keeps the baseline and the plan');
  hit(20100, 'purchase', '&ep.value=nine');
  await settle();
  check(n('missing') === '2' && n('changed') === '1' && issues.querySelector('.num').textContent === '1', 'both checks follow the new session');
  type('purchase');
  check(shown('diffList') === 'purchase', 'filter applies to the comparison: ' + shown('diffList'));
  issues.click();
  check($('diffList').hidden && shown('list') === 'purchase', 'a live check returns to the events: ' + shown('list'));
  issues.click();
  type('');

  $('undo').click();
  await settle();
  check(shown('list') === 'page_view,add_to_cart,purchase,purchase', 'Undo order: ' + shown('list'));
  check(document.querySelector('#list .row.open .e')?.textContent === 'purchase', 'Undo reopens the selected row');
  check(n('missing') === '0' && n('added') === '1' && n('same') === '3', 'Undo refreshes the comparison');
  check(issues.querySelector('.num').textContent === '1' && $('planSeen').textContent.startsWith('2 of 2'), 'Undo refreshes the plan check');

  type('page_view');
  $('viewDiff').click();
  $('planToggle').click();
  document.querySelector('#planList li[data-name="add_to_cart"] button').click();
  check($('diffList').hidden && document.activeElement.querySelector('.e').textContent === 'add_to_cart' && !$('filter').value, 'Go to from the plan leaves the comparison and the filter');
  await settle();
  const line = document.activeElement.querySelector('.e').getBoundingClientRect();
  const box = $('list').getBoundingClientRect();
  check(line.top >= box.top && line.bottom <= box.bottom, 'the event name is in view');
  check($('list').clientHeight >= 100, 'room for the list with every band open: ' + $('list').clientHeight);
  check(document.body.scrollWidth <= innerWidth, 'no sideways scroll');
  // In a narrow dock the bands alone can be taller than the panel; the page scrolls then.
  if (innerWidth > 860) check(document.documentElement.scrollHeight <= innerHeight, 'the page does not scroll');
}

// `node test/panel.mjs plan` runs only the scenarios with that word in the name.
const only = (process.argv[2] || '').toLowerCase();
async function run(name, test, extra = [], hash = '') {
  if (!name.toLowerCase().includes(only)) return;
  const dir = mkdtempSync(join(tmpdir(), 'pulsecheck-panel-'));
  const ext = join(dir, 'extension');
  // file: pages can lack Resource Timing entries. Serve only the test files.
  // Keep the load event (and --dump-dom) pending until the async scenario
  // finishes. Real timers let Chrome load and reload the child frame without
  // coupling its network requests to a virtual-time budget.
  let finish;
  const done = new Promise(resolve => { finish = resolve; });
  const trace = [];
  const mark = label => trace.push((Date.now() - started) + 'ms ' + label);
  const server = createServer((req, res) => {
    if (/^\/stage\/[a-z-]+\/[a-z]+$/.test(req.url)) {
      mark(req.url);
      return res.writeHead(204).end();
    }
    if (/^\/[a-z.]+$/.test(req.url)) mark(req.url);
    if (req.url === '/pending') return done.then(() => res.writeHead(204).end());
    if (req.url === '/done' && req.method === 'POST') {
      finish();
      return res.writeHead(204).end();
    }
    if (!/^\/(fixture\.html|panel\.html|[a-z]+\.js)$/.test(req.url)) return res.writeHead(404).end();
    try {
      const file = readFileSync(join(ext, req.url.slice(1)));
      res.writeHead(200, { 'Content-Type': req.url.endsWith('.js') ? 'text/javascript' : 'text/html' }).end(file);
    } catch { res.writeHead(404).end(); }
  });
  let failure, child, output;
  const started = Date.now();
  try {
    cpSync(new URL('../extension/', import.meta.url), ext, { recursive: true });
    writeFileSync(join(ext, 'fixture.html'), '<script>window.dataLayer=[]</script><script src="tap.js"></script>');
    const panel = join(ext, 'panel.html');
    const script = '<script type="module" src="panel.js"></script>';
    const html = readFileSync(panel, 'utf8');
    assert.ok(html.includes(script));
    writeFileSync(panel, html.replace(script, () => `<img hidden src="/pending"><script>(${setup})(${test === documents})</script>
      ${script}
      <script type="module">
        fixture.stage('starting');
        try { await (${test})(); document.body.dataset.result = 'passed'; }
        catch (err) { document.body.dataset.result = err.message; }
        finally { fixture.stage('ending'); await fetch('/done', { method: 'POST' }); }
      </script>`));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + server.address().port + '/panel.html';
    const args = ['--headless', '--disable-gpu', '--disable-background-networking',
      '--user-data-dir=' + join(dir, 'profile'), ...extra, '--dump-dom', url + hash];
    if (process.getuid?.() === 0) args.unshift('--no-sandbox');
    const browser = promisify(execFile)(process.env.CHROME_BIN || 'google-chrome', args, { encoding: 'utf8', timeout: 30000 });

    child = browser.child;
    child.once('spawn', () => mark('spawn'));
    output = await browser;
    mark('exit');
    assert.equal(output.stdout.match(/<body[^>]* data-result="([^"]*)"/)?.[1], 'passed', name);
    console.log(name + ' passed', trace.join(' '));
  } catch (err) {
    const { stdout = '', stderr = '' } = output || err;
    console.error(name, {
      elapsed: Date.now() - started, trace, exit: child?.exitCode, signal: child?.signalCode, killed: child?.killed,
      bytes: stdout.length, body: stdout.match(/<body[^>]*>/)?.[0]?.slice(0, 180),
      errors: stderr.split('\n').filter(line => /ERROR|FATAL|WARNING/.test(line))
        .map(line => line.replace(/(?:https?|file):\/\/\S+/g, '[url]').slice(0, 210)).slice(-10),
    });
    failure = err;
    throw err;
  } finally {
    finish();
    server.close();
    // Chrome helpers can finish writing the profile after the parent exits.
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (cleanup) {
      if (failure) throw new AggregateError([failure, cleanup], name + ' and profile cleanup failed');
      throw cleanup;
    }
  }
}

await run('Document replay', documents);
await run('Tracking plan', planFlow, ['--window-size=1100,700']);
await run('Tracking plan, narrow', planFlow, ['--window-size=411,700']);
await run('Clear panel regression', scenario);
await run('Undo Clear and early hits', undoClear);
await run('Filtering', filtering);
await run('Narrow panel', layout, ['--window-size=411,700'], '#narrow');
await run('Wide panel', layout, ['--window-size=1100,700']);
await run('Session comparison', comparison);
await run('Session comparison, narrow', comparison, ['--window-size=411,700'], '#narrow');
await run('Compare, plan and Undo together', together, ['--window-size=1100,700']);
await run('Compare, plan and Undo together, narrow', together, ['--window-size=411,700']);
