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

async function run(name, test, extra = [], hash = '') {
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
await run('Narrow panel', layout, ['--window-size=411,700'], '#narrow');
await run('Wide panel', layout, ['--window-size=1100,700']);
