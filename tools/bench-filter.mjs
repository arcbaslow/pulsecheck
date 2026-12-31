// Time filter keystrokes in the shipped panel, in headless Chrome, on synthetic
// GA4 sessions. No dependencies: node tools/bench-filter.mjs [sizes...]
//
//   node tools/bench-filter.mjs                 500, 2000 and 5000 events
//   node tools/bench-filter.mjs 5000 --budget=50   exit 1 if a keystroke is slower
//
// Each time runs from the input event until the frame showing the result has
// been produced, including the wait for the next frame (up to 17 ms at 60 Hz).
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';

const args = process.argv.slice(2);
const budget = Number(args.find((a) => a.startsWith('--budget='))?.slice(9)) || 0;
const sizes = args.map(Number).filter((n) => n > 0);
if (!sizes.length) sizes.push(500, 2000, 5000);
const ROUNDS = 3; // measured passes over the 18 keystrokes, after one warm-up pass

function setup() {
  window.bench = {};
  window.chrome ??= {};
  chrome.devtools = {
    panels: { themeName: 'default' },
    network: {
      onRequestFinished: { addListener(fn) { bench.finish = fn; } },
      onNavigated: { addListener(fn) { bench.navigate = fn; } },
    },
    inspectedWindow: { eval() {} },
  };
}

async function measure(rounds) {
  const size = Number(location.hash.slice(1));
  const names = ['page_view', 'view_item', 'add_to_cart', 'begin_checkout', 'purchase', 'scroll', 'user_engagement', 'select_item'];
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const t0 = Date.now();
  for (let i = 0; i < size; i++) {
    const page = 'https://shop.example/p/' + Math.floor(i / 50);
    if (i % 50 === 0) bench.navigate(page);
    const q = new URLSearchParams({ v: 2, tid: 'G-BENCH', cid: '1.2', _s: i, sid: 1700000000, dl: page, dt: 'Product page', gcs: 'G111',
      en: names[i % names.length], 'ep.transaction_id': 'T' + i, 'epn.value': i, 'ep.currency': 'KZT', 'ep.item_list_name': 'Catalogue', 'ep.content_group': 'shop' });
    bench.finish({
      startedDateTime: new Date(t0 + i * 200).toISOString(),
      request: { method: 'GET', url: 'https://www.google-analytics.com/g/collect?' + q },
      _resourceType: 'ping',
    });
  }
  await wait(600); // the live checks run once, 400 ms after the last hit

  const input = document.getElementById('filter');
  const key = (value) => new Promise((resolve) => {
    const start = performance.now();
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    // Last callback of the frame. The message is delivered once style, layout
    // and paint are done.
    requestAnimationFrame(() => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        resolve(performance.now() - start);
      };
      port2.postMessage(0);
    });
  });

  const word = 'purchase';
  const typed = [...word].map((_, i) => word.slice(0, i + 1));
  const steps = [...typed, ...typed.slice(0, -1).reverse(), '', 'zzz', ''];
  const samples = [];
  for (let r = 0; r <= rounds; r++) {
    for (const [i, value] of steps.entries()) {
      const time = await key(value);
      if (r) samples.push({ time, step: i }); // round 0 is warm-up
      await wait(30);
    }
  }
  await fetch('/result', { method: 'POST', body: JSON.stringify({
    samples,
    steps: steps.map((v) => v || '(cleared)'),
    captured: document.getElementById('count').textContent,
  }) });
}

const ext = new URL('../extension/', import.meta.url);
const script = '<script type="module" src="panel.js"></script>';
let report;
const server = createServer((req, res) => {
  if (req.url === '/result' && req.method === 'POST') {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => { res.writeHead(204).end(); report(JSON.parse(body)); });
    return;
  }
  if (!/^\/(panel\.html|[a-z]+\.js)$/.test(req.url)) return res.writeHead(404).end();
  let file = readFileSync(new URL(req.url.slice(1), ext), 'utf8');
  if (req.url === '/panel.html') {
    file = file.replace(script, () => `<script>(${setup})()</script>${script}<script type="module">(${measure})(${ROUNDS})</script>`);
  }
  res.writeHead(200, { 'Content-Type': req.url.endsWith('.js') ? 'text/javascript' : 'text/html' }).end(file);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

async function run(size) {
  const profile = mkdtempSync(join(tmpdir(), 'pulsecheck-bench-'));
  const flags = ['--headless', '--disable-gpu', '--disable-background-networking', '--no-first-run',
    '--window-size=1280,800', '--user-data-dir=' + profile, 'http://127.0.0.1:' + server.address().port + '/panel.html#' + size];
  if (process.getuid?.() === 0) flags.unshift('--no-sandbox');
  const result = new Promise((resolve) => { report = resolve; });
  const chrome = spawn(process.env.CHROME_BIN || 'google-chrome', flags, { stdio: 'ignore', detached: true });
  const exited = new Promise((resolve) => chrome.once('exit', resolve));
  let timer;
  try {
    return await Promise.race([
      result,
      new Promise((_, reject) => chrome.once('error', reject)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(size + ' events: no result after 180 s')), 180000); }),
    ]);
  } finally {
    clearTimeout(timer);
    if (chrome.pid) {
      try { process.kill(-chrome.pid, 'SIGKILL'); } catch { /* already gone */ } // the whole group: helpers keep writing the profile
      await exited;
    }
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

const at = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
const sort = (list) => list.sort((a, b) => a - b);
const ms = (n) => n.toFixed(1);
let slow = false;
console.log('| Events | Keystroke to paint, median | p95 | Slowest step, median |');
console.log('|---:|---:|---:|---|');
for (const size of sizes) {
  const { samples, steps, captured } = await run(size);
  if (captured !== size + ' events') throw new Error('expected ' + size + ' events, the panel shows ' + captured);
  const times = sort(samples.map((s) => s.time));
  const worst = steps
    .map((value, i) => ({ from: steps.at(i - 1), value, t: at(sort(samples.filter((s) => s.step === i).map((s) => s.time)), 0.5) }))
    .reduce((a, b) => (b.t > a.t ? b : a));
  console.log(`| ${size} | ${ms(at(times, 0.5))} ms | ${ms(at(times, 0.95))} ms | ${worst.from} to ${worst.value}: ${ms(worst.t)} ms |`);
  if (budget && worst.t > budget) slow = true;
}
server.close();
if (slow) {
  console.error('Over the budget of ' + budget + ' ms per keystroke');
  process.exitCode = 1;
}
