// Run the shipped panel in headless Chrome, supplying synthetic DevTools inputs.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

function setup() {
  window.fixture = { now: 12000 };
  Date.now = () => fixture.now;
  window.setInterval = (fn, ms) => { if (ms === 500) fixture.poll = fn; };
  window.chrome ??= {};
  chrome.devtools = {
    network: {
      onRequestFinished: { addListener(fn) { fixture.finish = fn; } },
      onNavigated: { addListener() {} },
    },
    inspectedWindow: {
      eval(code, callback) {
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
    request: { method: 'GET', url: 'https://www.google-analytics.com/g/collect?v=2&tid=G-TEST&en=purchase&ep.transaction_id=ORDER' },
  });
  const item = (ts, msg, historical = false) => ({ ts, msg, historical, layer: 'dataLayer' });
  const reply = items => fixture.reply(JSON.stringify({ items, page: 'https://example.test/' }));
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

}

const dir = mkdtempSync(join(tmpdir(), 'pulsecheck-panel-'));
try {
  const ext = join(dir, 'extension');
  cpSync(new URL('../extension/', import.meta.url), ext, { recursive: true });
  const panel = join(ext, 'panel.html');
  const script = '<script type="module" src="panel.js"></script>';
  const html = readFileSync(panel, 'utf8');
  assert.ok(html.includes(script));
  writeFileSync(panel, html.replace(script, () => `<script>(${setup})()</script>
    ${script}
    <script type="module">
      try { await (${scenario})(); document.body.dataset.result = 'passed'; }
      catch (err) { document.body.dataset.result = err.message; }
    </script>`));
  const args = ['--headless', '--disable-gpu', '--disable-background-networking', '--allow-file-access-from-files',
    '--user-data-dir=' + join(dir, 'profile'), '--virtual-time-budget=4000', '--dump-dom', pathToFileURL(panel).href];
  if (process.getuid?.() === 0) args.unshift('--no-sandbox');
  const { stdout, stderr, status, error } = spawnSync(process.env.CHROME_BIN || 'google-chrome', args, { encoding: 'utf8', timeout: 30000 });
  if (error) throw error;
  assert.equal(status, 0, stderr);
  assert.equal(stdout.match(/<body[^>]* data-result="([^"]*)"/)?.[1], 'passed');
  console.log('Clear panel regression passed');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
