// node test/run.mjs
// Table-driven checks against captured wire formats. No live network, no
// framework. When a vendor changes its format, add a case - never edit one.

import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { parse, toRequest, parseDataLayer } from '../extension/parsers.js';
import { redactEvent, looksLikePhone } from '../extension/redact.js';
import { buildSession, toJsonl, toMarkdown, fileBase, liveChecks } from '../extension/export.js';

let failed = 0;
const t = (name, fn) => {
  try { fn(); console.log('  ok  ' + name); } catch (e) { failed++; console.log('FAIL  ' + name + '\n      ' + e.message); }
};

const run = (url, method = 'GET', body = '') => parse(toRequest({ url, method, body }));

console.log('parsers');

t('ga4 Measurement Protocol JSON expands events and never exports api_secret', () => {
  const events = run('https://www.google-analytics.com/mp/collect?measurement_id=G-X&api_secret=S3CR3T', 'POST', JSON.stringify({
    client_id: '123.456', user_id: 'person', timestamp_micros: '1754812800000000', consent: { ad_user_data: 'DENIED' },
    events: [{ name: 'purchase', params: { value: 10, items: [{ item_id: 'A' }] } }, { name: 'page_view', params: { page_title: 'Home' } }],
  }));
  assert.deepEqual(events.map((e) => [e.vendor, e.event, e.params.tid]), [['ga4', 'purchase', 'G-X'], ['ga4', 'page_view', 'G-X']]);
  assert.deepEqual(events[0].params.items, [{ item_id: 'A' }]);
  assert.equal(events[1].params.page_title, 'Home');
  assert.equal(events[0].params.client_id, '123.456');
  assert.equal(events[0].params.timestamp_micros, '1754812800000000');
  assert.deepEqual(events[0].params.consent, { ad_user_data: 'DENIED' });
  assert.ok(!('api_secret' in events[0].params));
  const session = buildSession({ startedAt: 1, page: 'https://example.kz/', events: events.map((e, i) => ({ ...e, ts: 1, seq: i + 1, source: 'network' })) });
  for (const output of [toJsonl(session), toMarkdown(session)]) assert.ok(!output.includes('S3CR3T'));
});

t('ga4 debug Measurement Protocol JSON supports app ids and missing names', () => {
  const [e] = run('https://www.google-analytics.com/debug/mp/collect?firebase_app_id=app-X', 'POST', JSON.stringify({ app_instance_id: 'app-1', events: [{ params: { value: 1 } }] }));
  assert.equal(e.vendor, 'ga4');
  assert.equal(e.event, '(no event name)');
  assert.equal(e.params.debug_mode, true);
  assert.equal(e.params.tid, 'app-X');
  assert.equal(e.params.app_instance_id, 'app-1');
});

for (const [host, path, event, query] of [
  ['googleads.g.doubleclick.net', 'viewthroughconversion', 'viewthroughconversion', 'label=DEMO&value=1&currency_code=KZT&gcs=G111'],
  ['www.googleadservices.com', 'conversion', 'conversion', 'label=X&oid=A1'],
  ['www.google.com', '1p-conversion', '1p_conversion', 'label=X'],
  ['www.google.kz', '1p-conversion', '1p_conversion', 'label=X'],
]) {
  t(`gads ${host}/${path} (synthetic)`, () => {
    const [e] = run(`https://${host}/pagead/${path}/123456789/?${query}`);
    assert.equal(e.vendor, 'gads');
    assert.equal(e.event, event);
    assert.deepEqual(e.params, { ...Object.fromEntries(new URLSearchParams(query)), id: '123456789' });
  });
}

t('floodlight activityi decodes sales params and query overrides path', () => {
  const url = 'https://12345.fls.doubleclick.net/activityi;src=12345;type=sales;cat=purch;ord=ORD1;qty=2;cost=250000;u1=credit;gcs=G101?';
  const [e] = run(url);
  assert.equal(e.vendor, 'floodlight');
  assert.equal(e.event, 'sales/purch');
  assert.equal(e.params.src, '12345');
  assert.equal(e.params.ord, 'ORD1');
  assert.equal(e.params.qty, '2');
  assert.equal(e.params.gcs, 'G101');
  assert.equal(run(url + 'u1=home%20loan')[0].params.u1, 'home loan');
  const s = buildSession({ startedAt: 1, page: '', events: [{ ...e, seq: 1, ts: 1 }] });
  assert.deepEqual(s.checks.vendors[0].ids, ['12345']);
});

t('floodlight ddm activity decodes counter params', () => {
  const [e] = run('https://ad.doubleclick.net/ddm/activity/src=12345;type=count;cat=view;ord=8367491827?');
  assert.equal(e.vendor, 'floodlight');
  assert.equal(e.event, 'count/view');
  assert.equal(e.params.src, '12345');
  assert.equal(e.params.ord, '8367491827');
});

t('floodlight on td.doubleclick.net under /td/fls/rul/ (synthetic, host unverified)', () => {
  const [e] = run('https://td.doubleclick.net/td/fls/rul/activityi;fledge=1;src=12345;type=sales;cat=purch;ord=ORD1;qty=1;cost=100?');
  assert.equal(e.vendor, 'floodlight');
  assert.equal(e.event, 'sales/purch');
  assert.equal(e.params.src, '12345');
  assert.equal(e.params.fledge, '1');
  assert.equal(run('https://googleads.g.doubleclick.net/pagead/viewthroughconversion/1/?label=x')[0].vendor, 'gads');
});

t('ga4 GET single hit', () => {
  const [e] = run('https://www.google-analytics.com/g/collect?v=2&tid=G-ABC123&cid=1234567890.1234567890&en=page_view&ep.page_type=home&epn.value=10');
  assert.equal(e.vendor, 'ga4');
  assert.equal(e.event, 'page_view');
  assert.equal(e.params.page_type, 'home');
  assert.equal(e.params.value, 10);
  assert.equal(e.params.tid, 'G-ABC123');
});

t('ga4 sGTM custom domain, POST batch = N events', () => {
  const ev = run(
    'https://sgtm.example.kz/g/collect?v=2&tid=G-ABC123&cid=111.222',
    'POST',
    'en=view_item&epn.value=125000&ep.currency=KZT\nen=add_to_cart&epn.value=125000',
  );
  assert.equal(ev.length, 2);
  assert.deepEqual(ev.map((e) => e.event), ['view_item', 'add_to_cart']);
  assert.equal(ev[0].params.currency, 'KZT');
  assert.equal(ev[1].params.tid, 'G-ABC123', 'query params carry into every batch line');
});

t('ga4 debug traffic is flagged', () => {
  const [e] = run('https://sgtm.example.kz/g/collect?v=2&tid=G-ABC123&en=purchase&_dbg=1');
  assert.equal(e.params.debug_mode, true);
});

t('meta pixel GET with dedup key', () => {
  const [e] = run('https://www.facebook.com/tr/?id=1234567890123456&ev=Purchase&cd[value]=100&cd[currency]=KZT&eid=abc123');
  assert.equal(e.vendor, 'meta');
  assert.equal(e.event, 'Purchase');
  assert.equal(e.params.value, '100');
  assert.equal(e.params.eid, 'abc123');
  assert.equal(e.params.id, '1234567890123456');
});

t('meta CAPI gateway on a custom domain matches by signature', () => {
  const [e] = run('https://events.example.kz/x?id=1234567890123456&ev=Lead');
  assert.equal(e.vendor, 'meta');
  assert.equal(e.event, 'Lead');
});

t('metrica goal', () => {
  const [e] = run('https://mc.yandex.ru/watch/12345678?page-url=goal%3A%2F%2Fexample.kz%2Fform_submit&page-ref=https%3A%2F%2Fexample.kz%2F');
  assert.equal(e.vendor, 'metrica');
  assert.equal(e.event, 'form_submit');
  assert.equal(e.params.counter, '12345678');
});

t('metrica hit with site-info', () => {
  const [e] = run('https://mc.yandex.ru/watch/12345678?page-url=https%3A%2F%2Fexample.kz%2F&site-info=%7B%22plan%22%3A%22pro%22%7D');
  assert.equal(e.event, 'hit');
  assert.deepEqual(e.params.site_info, { plan: 'pro' });
});

t('metrica webvisor chunks are counted, not decoded', () => {
  const [e] = run('https://mc.yandex.ru/watch/12345678/webvisor?wv-type=1', 'POST', 'blob');
  assert.equal(e.event, 'webvisor');
});

t('metrica recording chunks are never duplicate suspects', () => {
  const chunks = [1, 101, 201].map((ts, i) => ({ seq: i + 1, ts, source: 'network', ...run('https://mc.yandex.ru/webvisor/12345678?wv-part=' + i, 'POST', 'blob' + i)[0] }));
  assert.equal(chunks[0].event, 'webvisor');
  assert.equal(buildSession({ startedAt: 1, page: '', events: chunks }).checks.dupes.length, 0);
});

t('amplitude batch = N events, dedup key kept', () => {
  const body = JSON.stringify({
    api_key: 'k1',
    events: [
      { event_type: 'checkout_start', event_properties: { value: 1 }, insert_id: 'i1' },
      { event_type: 'purchase', event_properties: { value: 2 }, insert_id: 'i2' },
    ],
  });
  const ev = run('https://api2.amplitude.com/2/httpapi', 'POST', body);
  assert.equal(ev.length, 2);
  assert.equal(ev[0].vendor, 'amplitude');
  assert.equal(ev[1].event, 'purchase');
  assert.equal(ev[1].params.insert_id, 'i2');
});

t('amplitude behind a proxy matches by body signature', () => {
  const ev = run('https://collect.example.kz/ampl', 'POST', JSON.stringify({ api_key: 'k', events: [{ event_type: 'x' }] }));
  assert.equal(ev[0].vendor, 'amplitude');
});

t('tiktok pixel script is not an event', () => {
  assert.equal(run('https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=C1&lib=ttq').length, 0);
  assert.equal(run('https://analytics.tiktok.com/api/v2/pixel/events/', 'POST', '{"event":"ViewContent"}')[0].event, 'ViewContent');
});

t('a CORS preflight is not a hit', () => {
  for (const url of ['https://api2.amplitude.com/2/httpapi', 'https://site.example/g/collect?v=2&tid=G-X&en=purchase']) {
    assert.equal(run(url, 'OPTIONS').length, 0, url);
  }
});

t('tiktok pixel', () => {
  const body = JSON.stringify({ event: 'CompletePayment', pixel_code: 'C123', properties: { value: 1, currency: 'KZT' }, event_id: 'e1' });
  const [e] = run('https://analytics.tiktok.com/api/v2/pixel/track/', 'POST', body);
  assert.equal(e.vendor, 'tiktok');
  assert.equal(e.event, 'CompletePayment');
  assert.equal(e.params.event_id, 'e1');
  assert.equal(e.params.pixel_code, 'C123');
});

t('generic catches an unknown sender', () => {
  const [e] = run('https://unknown.example.com/collect', 'POST', JSON.stringify({ event: 'custom_thing', foo: 1 }));
  assert.equal(e.vendor, 'generic');
  assert.equal(e.event, 'custom_thing');
  assert.equal(e.params._host, 'unknown.example.com');
});

t('non-event traffic produces nothing', () => {
  assert.equal(run('https://cdn.example.com/app.js?t=1699999999').length, 0);
  assert.equal(run('https://example.kz/api/user?id=7').length, 0);
});

// Sanitized live captures (GA4 + GTM + two Metrica counters + a first-party
// collector). Domains and identifiers are examples; the wire formats are kept
// intact because several cases below were misparsed before entering this table.
console.log('mixpanel, linkedin, microsoft ads, top.mail.ru, clarity');

const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64');
const exported = (events) => {
  const s = buildSession({ startedAt: 1, page: 'https://example.kz/', events: events.map((e, i) => ({ ts: i + 1, seq: i + 1, source: 'network', page: 'https://example.kz/', ...e })) });
  return { ...s, text: toJsonl(s) + toMarkdown(s) };
};
const mpTrack = (event, props = {}) => ({ event, properties: { $os: 'Windows', $insert_id: 'ins-' + event, time: 1754812800.1, distinct_id: '$device:abc', token: 'proj1', ...props } });
const postData = (v) => 'data=' + encodeURIComponent(v);

// Shapes from mixpanel-browser 2.88.0: _send_request, api-actions, session-recording.
t('mixpanel batch = N events, own properties first, token kept as project_token', () => {
  const ev = run('https://api-js.mixpanel.com/track/?verbose=1&ip=1&_=1', 'POST', postData(JSON.stringify([mpTrack('Sign up', { plan: 'pro' }), mpTrack('Open')])));
  assert.deepEqual(ev.map((e) => [e.vendor, e.event, e.params.project_token]), [['mixpanel', 'Sign up', 'proj1'], ['mixpanel', 'Open', 'proj1']]);
  assert.equal(Object.keys(ev[0].params)[0], 'time');
  assert.equal(ev[0].params.plan, 'pro');
  assert.ok(!('token' in ev[0].params));
  assert.ok(exported(ev).text.includes('proj1'));
});

t('mixpanel through a first-party proxy is recognised in base64, by POST and GET', () => {
  const data = b64(mpTrack('Покупка'));
  for (const ev of [run('https://metrics.example.kz/mp/track/?ip=1', 'POST', postData(data)), run('https://metrics.example.kz/mp/track/?data=' + encodeURIComponent(data))]) {
    assert.deepEqual(ev.map((e) => [e.vendor, e.event]), [['mixpanel', 'Покупка']]);
  }
});

t('mixpanel does not claim unrelated data= bodies or token fields', () => {
  assert.equal(run('https://example.kz/api/x', 'POST', 'data=' + b64({ a: 1 })).length, 0);
  assert.equal(run('https://example.kz/api/login', 'POST', '{"event":"login","token":"t"}')[0].vendor, 'generic');
  assert.equal(run('https://api-js.mixpanel.com/flags/?token=x').length, 0);
});

t('mixpanel profile, group and recording requests are named apart from events', () => {
  assert.equal(run('https://api-eu.mixpanel.com/engage/', 'POST', postData(JSON.stringify([{ $set: { plan: 'pro' }, $token: 'proj1', $distinct_id: 'u1' }])))[0].event, '(profile $set)');
  assert.equal(run('https://api-js.mixpanel.com/groups/', 'POST', postData(JSON.stringify({ $set: { a: 1 }, $token: 'proj1', $group_key: 'company', $group_id: 'x' })))[0].event, '(group $set)');
  const [rec] = run('https://api-js.mixpanel.com/record/?%24device_id=dev-secret&replay_id=r1&seq=2', 'POST', 'binary');
  assert.deepEqual([rec.event, rec.params], ['(session_recording)', { replay_id: 'r1', seq: 2 }]);
  assert.ok(!exported([rec]).text.includes('dev-secret'));
});

t('mixpanel contact and identity fields are masked in params and in a base64 URL', () => {
  const people = [{ $set: { $email: 'aigerim@example.kz', $phone: '87011234567', $name: 'Aigerim', $first_name: 'Aigerim' }, $token: 'proj1', $distinct_id: 'crm-778899' }];
  const identify = mpTrack('$identify', { distinct_id: 'crm-778899', $user_id: 'crm-778899', $identified_id: 'crm-778899', $anon_distinct_id: 'anon-5544', $device_id: 'dev-5544', mp_name_tag: 'Aigerim' });
  const alias = mpTrack('$create_alias', { alias: 'crm-778899', distinct_id: 'crm-778899' });
  const events = [
    ...run('https://api-js.mixpanel.com/engage/', 'POST', postData(JSON.stringify(people))),
    ...run('https://m.example.kz/track/?data=' + encodeURIComponent(b64(identify))),
    ...run('https://m.example.kz/track/?data=' + encodeURIComponent(b64(alias))),
  ];
  const { text, events: out, checks } = exported(events);
  for (const leak of ['aigerim@', '87011234567', 'Aigerim', 'crm-778899', 'anon-5544', 'dev-5544']) assert.ok(!text.includes(leak), leak);
  for (const e of out.slice(1)) {
    const inner = Buffer.from(new URL(e.url).searchParams.get('data'), 'base64').toString();
    assert.ok(inner.includes('$insert_id') && !/crm-778899|Aigerim|5544/.test(inner), inner);
  }
  assert.ok(checks.pii.some((p) => p.inUrl));
  assert.equal(out[1].params.$insert_id, 'ins-$identify');
});

t('damaged mixpanel base64 is unparsed and its body does not reach the export', () => {
  const body = 'data=' + b64(mpTrack('Open', { $email: 'aigerim@example.kz' })).slice(0, -9);
  const ev = run('https://api-js.mixpanel.com/track/', 'POST', body);
  assert.equal(ev[0].vendor, 'unparsed');
  const { events: [e] } = exported(ev);
  assert.ok(!e.raw.includes('eyJ'), e.raw);
});

// Documented image pixel, and the JS tag's request as published in debugging write-ups.
t('linkedin page visit and conversion; cookie-test redirects are not hits', () => {
  const [visit] = run('https://px.ads.linkedin.com/collect?v=2&fmt=js&pid=12345&time=1754812800000&url=https%3A%2F%2Fexample.kz%2F');
  assert.deepEqual([visit.vendor, visit.event, visit.params.pid], ['linkedin', 'page_visit', '12345']);
  const [conv] = run('https://px.ads.linkedin.com/collect/?pid=12345&conversionId=678&fmt=gif&eventId=e1&oid=A1');
  assert.deepEqual([conv.event, conv.params.eventId, conv.params.oid], ['conversion', 'e1', 'A1']);
  for (const q of ['&cookiesTest=true', '&cookiesTest=true&liSync=true']) assert.equal(run('https://px.ads.linkedin.com/collect?v=2&fmt=js&pid=12345' + q).length, 0);
});

// learn.microsoft.com: hlp_ba_conc_uet_parameters_table
t('microsoft ads page load and custom event', () => {
  const base = 'https://bat.bing.com/action/0?ti=4001&ver=2.3&mid=m1&rn=123456&msclkid=N';
  assert.equal(run(base + '&evt=pageLoad&p=https%3A%2F%2Fexample.kz%2F')[0].event, 'pageLoad');
  const [e] = run(base.replace('.com', '.net') + '&evt=custom&ea=purchase&ec=shop&gv=100&gc=KZT&transaction_id=T1&uid=crm-778899&pid=' + encodeURIComponent('em=' + 'a'.repeat(64)));
  assert.deepEqual([e.vendor, e.event, e.params.gv], ['msads', 'purchase', '100']);
  assert.equal(run(base + '&evt=custom')[0].event, '(custom)');
  assert.equal(run('https://bat.bing.com/p/action/4001.js').length, 0);
  const { text } = exported([e]);
  assert.ok(!text.includes('crm-778899') && !text.includes('a'.repeat(64)));
});

// ads.vk.ru offline_events (tracker, e=RG:<value>/<goal>); /counter from the vendor's own pages.
t('top.mail.ru goal with and without a value, page view, and the counter2 redirect', () => {
  const [goal] = run('https://top-fwz1.mail.ru/tracker?id=3000000;e=RG%3A150/purchase;rb_clickid=c1');
  assert.deepEqual([goal.vendor, goal.event, goal.params.id, goal.params.value, goal.params.rb_clickid], ['topmailru', 'purchase', '3000000', 150, 'c1']);
  const [bare] = run('https://top-fwz1.mail.ru/tracker?js=13;id=3000000;e=RG%3A/addToCart');
  assert.deepEqual([bare.event, 'value' in bare.params], ['addToCart', false]);
  const [pv] = run('https://top-fwz1.mail.ru/counter?id=3000000&fixver=1;js=13;u=https%253A//example.kz/way/');
  assert.deepEqual([pv.event, pv.params.js, pv.params.u], ['page_view', '13', 'https://example.kz/way/']);
  assert.equal(run('https://top-fwz1.mail.ru/tracker?id=3000000;e=XX%2F1')[0].event, 'XX/1');
  assert.equal(run('https://top-fwz1.mail.ru/counter2?id=3000000;js=13').length, 0);
});

t('top.mail.ru user ids and page-address PII are masked in params and in the ;-separated URL', () => {
  const ev = run('https://top-fwz1.mail.ru/tracker?id=3000000;e=RG%3A/lead;userid=crm-778899;pid=site-4455;u=https%253A//example.kz/%253Fphone%253D87011234567%2526ok%253D1');
  const { text, events: [e] } = exported(ev);
  for (const leak of ['crm-778899', 'site-4455', '87011234567']) assert.ok(!text.includes(leak), leak);
  assert.ok(e.url.startsWith('https://top-fwz1.mail.ru/tracker?id=3000000;e=RG%3A/lead;userid='), e.url);
  const [li] = exported(run('https://px.ads.linkedin.com/collect/?pid=12345&fmt=gif')).events;
  assert.equal(li.params.pid, '12345');
});

// Envelope and token order from clarity-js 0.8.78: envelope.ts, encode.ts, variable.ts.
t('clarity reads custom events and tags from a plain upload and hides the identify hint', () => {
  const body = JSON.stringify({ e: ['0.8.78', 3, 0, 900, 'projx', 'anon-user', 'sess', 1, 1, 1, 0, 'https://example.kz/'], a: [[10, 9, 5, 5], [11, 24, 'Lead sent'], [12, 24, 'step', 'two'], [13, 34, 'userHint', ['Aigerim'], 'plan', ['pro']]], p: [[1, 5, 'secret text']] });
  const ev = run('https://q.clarity.ms/collect', 'POST', body);
  assert.deepEqual(ev.map((e) => e.event), ['(session_recording)', 'Lead sent', 'step', '(set)']);
  assert.deepEqual(ev[0].params, { project_id: 'projx', sequence: 3, page_url: 'https://example.kz/' });
  assert.equal(ev[2].params.value, 'two');
  const { text, checks } = exported(ev);
  assert.ok(!/Aigerim|secret text|anon-user/.test(text));
  assert.deepEqual(checks.vendors[0].ids, ['projx']);
  assert.equal(run('https://q.clarity.ms/collect', 'POST', '\u001f\u008b..')[0].params.decoded, false);
});

// Requests made by the live code.js, bat.js and insight.min.js on 2026-12-31, ids replaced.
t('live vendor scripts: params, consent command, hashed user data and repeated hits', () => {
  const mail = (n, st) => `https://top-fwz1.mail.ru/tracker?_=0.${n};id=3000000;u=https%3A%2F%2Fshop.example%2Fcart;pid=crm-778899;title=Cart;s=1280*720;sid=a7e9;ver=60.6.0;st=1798742007153;ct=39/51/51/${n}/32;ni=10//4g/0/0/;params=%7B%22product_id%22%3A%22p1%22%2C%22email%22%3A%22a.person%40example.kz%22%7D;lvid=1798742007181%3A${st}%3A${n}%3A4ec4;visible=true;js=13;e=RG%3A150%2Fpurchase`;
  const uet = (n) => `https://bat.bing.net/action/0?ti=4001000&Ver=2&mid=e6f9&bo=${n}&gv=100&gc=KZT&ea=purchase&pid=em%3D${'2f9a'.repeat(16)}%26ph%3D${'c87e'.repeat(16)}&evt=custom&asc=D&cdb=AQAA&rn=42388${n}`;
  const events = [mail(3, 1798742008715), mail(4, 1798742008716), uet(4), uet(5)].flatMap((u) => run(u));
  assert.deepEqual(events[0].params.params, { product_id: 'p1', email: 'a.person@example.kz' });
  const { text, checks } = exported(events);
  for (const leak of ['a.person@', 'crm-778899', '2f9a2f9a', 'c87ec87e']) assert.ok(!text.includes(leak), leak);
  assert.deepEqual(checks.dupes.map((d) => [d.kind, d.a, d.b]), [['payload', 1, 2], ['payload', 3, 4]]);
  const [consent] = run('https://bat.bing.net/actionp/0?ti=4001000&Ver=2&mid=e6f9&bo=1&evt=consent&src=update&cdb=AQAA&asc=D', 'POST');
  assert.deepEqual([consent.vendor, consent.event, consent.params.asc], ['msads', 'consent', 'D']);
});

for (const [name, a, b, kind] of [
  ['microsoft ads event_id', { vendor: 'msads', params: { ti: '1', event_id: 'E', gv: '1' } }, { params: { ti: '1', event_id: 'E', gv: '2' } }, 'dedup_key'],
  ['mixpanel $insert_id', { vendor: 'mixpanel', params: { project_token: 'p', $insert_id: '1', x: 1 } }, { params: { project_token: 'p', $insert_id: '1', x: 2 } }, 'dedup_key'],
  ['mixpanel same payload, new $insert_id', { vendor: 'mixpanel', params: { project_token: 'p', $insert_id: '1' } }, { params: { project_token: 'p', $insert_id: '2' } }, 'payload'],
  ['mixpanel other project', { vendor: 'mixpanel', params: { project_token: 'p', $insert_id: '1' } }, { params: { project_token: 'q', $insert_id: '1' } }, undefined],
  ['linkedin order id', { vendor: 'linkedin', params: { pid: '1', conversionId: '2', oid: 'A' } }, { params: { pid: '1', conversionId: '2', oid: 'A', time: 5 } }, 'order_id'],
  ['linkedin same order, other conversion', { vendor: 'linkedin', params: { pid: '1', conversionId: '2', oid: 'A' } }, { params: { pid: '1', conversionId: '3', oid: 'A' } }, undefined],
  ['microsoft ads new rn', { vendor: 'msads', params: { ti: '1', mid: 'm', rn: '1' } }, { params: { ti: '1', mid: 'm', rn: '2' } }, 'payload'],
  ['microsoft ads order id', { vendor: 'msads', params: { ti: '1', mid: 'm', transaction_id: 'T' } }, { params: { ti: '1', mid: 'n', transaction_id: 'T' } }, 'order_id'],
  ['top.mail.ru new rand', { vendor: 'topmailru', params: { id: '1', goal: 'x', rand: '1' } }, { params: { id: '1', goal: 'x', rand: '2' } }, 'payload'],
  ['recordings', { vendor: 'clarity', event: '(session_recording)', params: { decoded: false } }, { params: { decoded: false } }, undefined],
]) {
  t(`duplicate check: ${name} is ${kind || 'not a suspect'}`, () => {
    const first = { event: 'test', ...a };
    assert.equal(exported([first, { ...first, ...b }]).checks.dupes[0]?.kind, kind);
  });
}

console.log('live captures');

t('metrica: real hit, counter from path, page-url decoded', () => {
  const [e] = run('https://mc.yandex.ru/watch/1838272/1?page-url=https%3A%2F%2Fsite.example.kz%2F&charset=utf-8&hidv2=4584945988870864978&browser-info=pa%3A1%3Aar%3A1&t=gdpr(14)mc(h-1)clc');
  assert.equal(e.vendor, 'metrica');
  assert.equal(e.params.counter, '1838272');
  assert.equal(e.params.page_url, 'https://site.example.kz/');
});

t('metrica ad-sync pixel is not an event', () => {
  assert.equal(run('https://mc.yandex.ru/metrika/advert.gif?t=gdpr(14)ti(4)').length, 0);
});

t('ga4: real page_view on analytics.google.com', () => {
  const [e] = run('https://analytics.google.com/g/collect?v=2&tid=G-EKJ8741MGP&_p=1786357377731&gcd=13l3l3l3l1l1&npa=0&cid=1111111111.2222222222&sid=1786357381&dl=https%3A%2F%2Fsite.example.kz%2F&en=page_view&_ss=1');
  assert.equal(e.vendor, 'ga4');
  assert.equal(e.event, 'page_view');
  assert.equal(e.params.tid, 'G-EKJ8741MGP');
});

t('ga4: the doubleclick sync ping is named, not "(unnamed)"', () => {
  // Fires with no `en` when Google Signals is on - the fact that it fires at
  // all is the audit signal, so it must be legible in the timeline.
  const [e] = run('https://stats.g.doubleclick.net/g/collect?v=2&tid=G-EKJ8741MGP&cid=1111111111.2222222222&aip=1&gcd=13l3l3l3l1l1&npa=0');
  assert.equal(e.vendor, 'ga4');
  assert.equal(e.event, '(google_ads_sync)');
});

t('generic: first-party collector with a JSON query payload', () => {
  // GET beacon to /api/collect/open?data={...}. Was silently dropped: no
  // `event` key anywhere, name only in the path.
  const [e] = run('https://telemetry.example.kz/api/collect/open?data=%7B%22host%22%3A%22https%3A%2F%2Fsite.example.kz%22%2C%22page_type%22%3A%22main%22%2C%22user_id%22%3A%2200000000-0000-0000-0000-000000000000%22%7D');
  assert.equal(e.vendor, 'generic');
  assert.equal(e.event, 'open', 'event name falls back to the last path segment');
  assert.equal(e.params.page_type, 'main');
  assert.equal(e.params._host, 'telemetry.example.kz');
});

t('meta: multipart/form-data POST (sanitized live capture)', () => {
  // The pixel POSTs multipart, not urlencoded. This landed as "(unnamed)" with
  // the raw boundary text as params until multipart parsing existed.
  const b = '------WebKitFormBoundaryr57edFq4asaV3Jgr';
  const body = [
    b, 'Content-Disposition: form-data; name="id"', '', '3695308604059935',
    b, 'Content-Disposition: form-data; name="ev"', '', 'Lead',
    b, 'Content-Disposition: form-data; name="eid"', '', '184d73fb-4cb4-468e-88b0-1dafaa5601d7',
    b, 'Content-Disposition: form-data; name="cd[value]"', '', '0',
    b + '--', '',
  ].join('\r\n');
  const [e] = run('https://www.facebook.com/tr/', 'POST', body);
  assert.equal(e.vendor, 'meta');
  assert.equal(e.event, 'Lead');
  assert.equal(e.params.id, '3695308604059935');
  assert.equal(e.params.eid, '184d73fb-4cb4-468e-88b0-1dafaa5601d7', 'dedup key for the CAPI pair');
  assert.equal(e.params.value, '0');
});

t('urlencoded bodies still parse after the multipart change', () => {
  const ev = run('https://sgtm.example.kz/g/collect?v=2&tid=G-A', 'POST', 'en=view_item&epn.value=1\nen=add_to_cart&epn.value=2');
  assert.deepEqual(ev.map((x) => x.event), ['view_item', 'add_to_cart']);
});

t('generic collector matcher does not fire on ordinary API traffic', () => {
  assert.equal(run('https://site.example.kz/api/events?page=2').length, 0, 'no payload, no event');
  assert.equal(run('https://site.example.kz/ajax/check-bot/?user_id=9c679272&timestamp=1786357377649').length, 0);
});

t('the first-party user_id in that payload is redacted', () => {
  const [e] = run('https://telemetry.example.kz/api/collect/open?data=%7B%22user_id%22%3A%2200000000-0000-0000-0000-000000000000%22%7D');
  const { event, hits } = redactEvent(e);
  assert.equal(event.redacted, true);
  assert.equal(hits[0].kind, 'identifier');
  assert.ok(!event.params.user_id.includes('0000-0000'));
});

t('amplitude host boundary rejects lookalike hosts without a body signature', () => {
  assert.equal(run('https://amplitude.com.evil.kz/2/httpapi', 'POST', '{}').length, 0);
  for (const host of ['api2.amplitude.com', 'api.eu.amplitude.com', 'api.lab.amplitude.com']) {
    assert.equal(run(`https://${host}/2/httpapi`, 'POST', '{"events":[{"event_type":"open"}]}')[0].vendor, 'amplitude');
  }
});

for (const [path, event] of [['webvisor', 'webvisor'], ['clmap', 'clickmap']]) {
  t(`metrica /${path}/ counts recordings without decoding bodies`, () => {
    const [e] = run(`https://mc.yandex.ru/${path}/12345?extra=ignored`, 'POST', 'not a decoded body');
    assert.equal(e.vendor, 'metrica');
    assert.equal(e.event, event);
    assert.deepEqual(e.params, { counter: '12345' });
    assert.ok(!('raw' in e));
  });
}

t('empty specific extraction keeps raw intact until the export clip', () => {
  const body = JSON.stringify({ events: [], padding: 'x'.repeat(5000) });
  const [e] = run('https://www.google-analytics.com/mp/collect', 'POST', body);
  assert.equal(e.vendor, 'unparsed');
  assert.equal(e.event, '(ga4 matched, nothing decoded)');
  assert.equal(e.raw, body);
  assert.equal(redactEvent(e).event.raw, body.slice(0, 4096));
});

console.log('dataLayer');

t('object push', () => {
  const d = parseDataLayer({ event: 'add_to_cart', ecommerce: { value: 1 } });
  assert.equal(d.event, 'add_to_cart');
  assert.deepEqual(d.params, { ecommerce: { value: 1 } });
});

t('gtag consent arguments object', () => {
  const d = parseDataLayer({ 0: 'consent', 1: 'default', 2: { ad_storage: 'denied', analytics_storage: 'granted' } });
  assert.equal(d.source, 'consent');
  assert.equal(d.event, 'consent_default');
  assert.equal(d.params.ad_storage, 'denied');
});

t('gtag event arguments object', () => {
  const d = parseDataLayer({ 0: 'event', 1: 'purchase', 2: { value: 10 } });
  assert.equal(d.event, 'purchase');
  assert.equal(d.params.value, 10);
});

t('message without an event key still lands', () => {
  assert.equal(parseDataLayer({ 'gtm.start': 1 }).event, '(message)');
});

console.log('tap (MAIN world, run in a vm sandbox)');

const TAP = readFileSync(new URL('../extension/tap.js', import.meta.url), 'utf8');

/** Fake page: `window` is the sandbox global, so Object.keys(window) sees our layers. */
function page(globals = {}) {
  const ctx = { location: { href: 'https://example.kz/' }, setInterval: () => 0, clearInterval: () => {}, JSON, Object, Array, Date, ...globals };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(TAP, ctx);
  return ctx;
}
// Values crossing the vm boundary carry the sandbox's prototypes, so pull them
// into this realm before comparing.
const drain = (ctx) => JSON.parse(JSON.stringify(ctx.window.__pulsecheck.drain())).items;

function leasedPage() {
  let now = 1000;
  let nextTimer = 0;
  const timers = new Map();
  const ctx = page({
    dataLayer: [],
    Date: class extends Date { static now() { return now; } },
    setInterval: (fn) => { timers.set(++nextTimer, fn); return nextTimer; },
    clearInterval: (id) => timers.delete(id),
  });
  return { ctx, timers, advance: (ms) => { now += ms; } };
}

for (const expireBy of ['timer', 'push', 'drain']) {
  t(`expired lease clears the buffer and stops recording (${expireBy})`, () => {
    const { ctx, timers, advance } = leasedPage();
    ctx.dataLayer.push({ event: 'before_expiry' });
    advance(60000);
    if (expireBy === 'timer') for (const fn of timers.values()) fn();
    if (expireBy !== 'drain') {
      ctx.dataLayer.push({ event: 'after_expiry' });
      assert.equal(timers.size, 0, 'scanning stops');
    }
    assert.deepEqual(drain(ctx), [], 'expired items never reach the panel');
    assert.equal(ctx.dataLayer.length, expireBy === 'drain' ? 1 : 2, 'page pushes still work');
  });
}

t('recording retains buffered and new events through a delay under 60 seconds', () => {
  const { ctx, advance } = leasedPage();
  ctx.dataLayer.push({ event: 'before_delay' });
  advance(59999);
  ctx.dataLayer.push({ event: 'after_delay' });
  assert.deepEqual(drain(ctx).map((item) => item.msg.event), ['before_delay', 'after_delay']);
});

t('each drain renews the recording lease', () => {
  const { ctx, advance } = leasedPage();
  for (let i = 0; i < 4; i++) {
    advance(45000);
    ctx.dataLayer.push({ event: 'still_recording' });
    assert.deepEqual(drain(ctx).map((item) => item.msg.event), ['still_recording']);
  }
});

t('explicit stop clears the buffer and resumes without replaying paused entries', () => {
  const { ctx, timers } = leasedPage();
  ctx.dataLayer.push({ event: 'discard' });
  ctx.__pulsecheck.stop();
  ctx.dataLayer.push({ event: 'paused' });
  ctx.digitalData = [{ event: 'created_while_paused' }];
  ctx.__pulsecheck.scan();
  assert.equal(timers.size, 0);
  assert.deepEqual(drain(ctx), []);
  ctx.digitalData.push({ event: 'resumed' });
  assert.deepEqual(drain(ctx).map((item) => item.msg.event), ['resumed']);
});

t('snapshots pushes that happened before injection', () => {
  const ctx = page({ dataLayer: [{ 'gtm.start': 1, event: 'gtm.js' }, { event: 'form_start' }] });
  const items = drain(ctx);
  assert.deepEqual(items.map((i) => i.msg.event), ['gtm.js', 'form_start']);
  assert.equal(items[0].page, 'https://example.kz/');
  assert.ok(items.every((i) => i.historical === true));
});

t('captures pushes after injection, and the page still gets them', () => {
  const ctx = page({ dataLayer: [] });
  drain(ctx);
  const len = ctx.dataLayer.push({ event: 'purchase', value: 1 });
  assert.equal(len, 1, 'push must return the real length - never break the page');
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.dataLayer)), [{ event: 'purchase', value: 1 }]);
  const items = drain(ctx);
  assert.equal(items.length, 1);
  assert.equal(items[0].msg.event, 'purchase');
  assert.ok(items[0].ts > 0);
  assert.ok(!('historical' in items[0]));
});

t('tap reports dropped pushes once per drain when its 5000-item buffer fills', () => {
  const ctx = page({ dataLayer: [] });
  for (let i = 0; i < 5001; i++) ctx.dataLayer.push({ event: 'test', i });
  const batch = ctx.__pulsecheck.drain();
  assert.equal(batch.items.length, 5000);
  assert.equal(batch.dropped, 1);
  assert.equal(ctx.__pulsecheck.drain().dropped, 0);
  assert.equal(ctx.dataLayer.length, 5001);
});

for (const [kind, payload] of [
  ['keys', Object.fromEntries(Array.from({ length: 300 }, (_, i) => ['key' + i, i]))],
  ['items', { list: Array.from({ length: 300 }, (_, i) => i) }],
  ['depth', { a: { b: { c: { d: { e: { f: { g: { h: 1 } } } } } } } }],
]) {
  t(`tap flags clipping of ${kind} and resets the flag per record`, () => {
    const ctx = page({ dataLayer: [] });
    ctx.dataLayer.push(payload, { event: 'small' });
    const items = drain(ctx);
    assert.equal(items[0].truncated, true);
    assert.ok(!('truncated' in items[1]));
    if (kind === 'keys') assert.equal(Object.keys(items[0].msg).length, 200);
    if (kind === 'items') assert.equal(items[0].msg.list.length, 200);
  });
}

t('the tap is invisible to page code', () => {
  const ctx = page({ dataLayer: [{ event: 'a' }] });
  // Native push is non-enumerable; ours must be too, or every for-in and
  // Object.keys over the dataLayer on the page starts seeing it.
  assert.deepEqual([...ctx.Object.keys(ctx.dataLayer)], ['0']);
  assert.equal(ctx.dataLayer.length, 1);
});

t('nested wrappers record once, not twice', () => {
  // Seen live: every dataLayer event was captured twice. gtm.js grabs
  // the push that exists when it loads - ours - and installs its own that
  // calls it. Our re-arm then wraps GTM's. Two wrappers, one push.
  const ctx = page({ dataLayer: [] });
  drain(ctx);
  const inner = ctx.dataLayer.push;
  ctx.dataLayer.push = function (...a) { return inner.apply(ctx.dataLayer, a); };
  ctx.window.__pulsecheck.scan();
  ctx.dataLayer.push({ event: 'once' });
  const items = drain(ctx);
  assert.equal(items.length, 1, 'exactly one record per push');
  assert.equal(ctx.dataLayer.length, 1, 'and the page still got it exactly once');
});

t('re-arms after GTM replaces dataLayer.push', () => {
  const ctx = page({ dataLayer: [] });
  drain(ctx);
  const native = [].push;
  ctx.dataLayer.push = function (...a) { return native.apply(this, a); }; // what gtm.js does
  ctx.window.__pulsecheck.scan();
  ctx.dataLayer.push({ event: 'after_gtm' });
  assert.deepEqual(drain(ctx).map((i) => i.msg.event), ['after_gtm']);
});

t('re-arm does not re-snapshot already-seen entries', () => {
  const ctx = page({ dataLayer: [{ event: 'early' }] });
  ctx.window.__pulsecheck.scan();
  ctx.window.__pulsecheck.scan();
  assert.equal(drain(ctx).length, 1);
});

t('finds custom-named layers, ignores unrelated arrays', () => {
  const ctx = page({ dataLayerKZ: [{ event: 'x' }], someOtherArray: [{ event: 'noise' }] });
  assert.deepEqual(drain(ctx).map((i) => i.layer), ['dataLayerKZ']);
});

t('unserialisable payloads never throw', () => {
  const ctx = page({ dataLayer: [] });
  drain(ctx);
  const cyclic = { event: 'weird', fn() {} };
  cyclic.self = cyclic;
  ctx.dataLayer.push(cyclic);
  const items = drain(ctx); // drain must survive the JSON hop to the panel
  assert.equal(items[0].msg.self, '[circular]');
  assert.match(items[0].msg.fn, /^\[function/);
});

console.log('redaction');

t('meta advanced matching fields are masked in params, URL and POST body', () => {
  const h = 'f1d2'.repeat(16);
  const url = `https://www.facebook.com/tr/?id=1234567890123456&ev=Purchase&ud[em]=${h}&ud[ph]=${h}&ud[fn]=${h}&ud[external_id]=u-4242&ud[zp]=050000&cd[value]=100`;
  const [e] = run(url);
  const { event } = redactEvent({ ...e, url });
  for (const k of ['user.em', 'user.ph', 'user.fn', 'user.external_id', 'user.zp']) assert.notEqual(event.params[k], e.params[k], k);
  assert.equal(event.params.value, '100');
  assert.ok(!event.url.includes(h) && !event.url.includes('u-4242') && !event.url.includes('050000'));
  const [post] = run('https://www.facebook.com/tr/', 'POST', `id=1234567890123456&ev=Lead&ud%5Bem%5D=${h}&udff%5Bph%5D=${h}`);
  assert.ok(!JSON.stringify(redactEvent(post).event).includes(h));
});

t('ga4 user properties named like meta fields are kept', () => {
  const url = 'https://region1.google-analytics.com/g/collect?v=2&tid=G-X&cid=1.2&en=page_view&up.country=KZ&up.ct=almaty';
  const [e] = run(url);
  const { event, hits } = redactEvent({ ...e, url });
  assert.equal(event.params['user.country'], 'KZ');
  assert.equal(event.params['user.ct'], 'almaty');
  assert.equal(hits.length, 0);
});

t('phone_number, email_address and external_id keys are masked', () => {
  const { event } = redactEvent({ params: { context: { user: { phone_number: 'a'.repeat(64), email_address: 'b'.repeat(64), external_id: 'crm-881' } } } });
  const u = event.params.context.user;
  assert.ok(!u.phone_number.includes('aaaa') && !u.email_address.includes('bbbb') && u.external_id !== 'crm-881');
});

t('nested URL two levels deep masks its phone', () => {
  const page_location = 'https://a.kz/?next=https%3A%2F%2Fb.kz%2F%3Fback%3Dhttps%253A%252F%252Fc.kz%252F%253Fphone%253D%252B77011234567';
  const { event, hits } = redactEvent({ params: { page_location } });
  let decoded = event.params.page_location;
  for (let i = 0; i < 3; i++) decoded = decodeURIComponent(decoded);
  assert.ok(!decoded.includes('77011234567'));
  assert.ok(hits.some((h) => (h.kind === 'phone' || h.kind === 'identifier') && h.inUrl));
});

t('encoded URL userinfo is removed structurally and flagged', () => {
  const { event, hits } = redactEvent({ params: { page_location: 'https://user%40mail.com:pw@host.kz/' } });
  const url = new URL(event.params.page_location);
  assert.equal(url.username, '');
  assert.equal(url.password, '');
  assert.ok(hits.some((h) => h.path.endsWith('.authority') && h.inUrl));
});

t('relative URL values mask email', () => {
  const { event, hits } = redactEvent({ params: { page_location: '/checkout?email=a@b.kz' } });
  assert.ok(!decodeURIComponent(event.params.page_location).includes('a@b.kz'));
  assert.ok(hits.some((h) => h.kind === 'email' || h.kind === 'identifier'));
});

t('nested URL structural decoding stops after three levels', () => {
  for (const levels of [3, 4]) {
    let dl = 'https://last.kz/?token=depth-marker';
    for (let i = 1; i < levels; i++) dl = 'https://outer.kz/?next=' + encodeURIComponent(dl);
    const { event, hits } = redactEvent({ params: { dl } });
    if (levels === 3) {
      assert.ok(!event.params.dl.includes('depth-marker'));
      assert.ok(hits.some((h) => h.kind === 'secret'));
    } else {
      assert.equal(event.params.dl, dl);
      assert.equal(hits.length, 0);
    }
  }
});

t('keep-listed strings mask emails and plus phones while retaining numeric audit identifiers', () => {
  const params = { event_id: 'user@mail.com', eid: 'order +77011234567', cid: '1234567890.1234567890', value: '77011234567', sid: '1754812800', _p: '77011234567' };
  const { event, hits } = redactEvent({ params });
  assert.ok(!event.params.event_id.includes('user@mail.com'));
  assert.ok(!event.params.eid.includes('77011234567'));
  assert.ok(hits.some((h) => h.path === 'event_id' && h.kind === 'email'));
  assert.ok(hits.some((h) => h.path === 'eid' && h.kind === 'phone'));
  for (const key of ['cid', 'value', 'sid', '_p']) assert.equal(event.params[key], params[key]);
  const url = 'https://a.kz/?' + new URLSearchParams(Object.fromEntries(['cid', 'value', 'sid', '_p'].map((k) => [k, params[k]])));
  assert.equal(redactEvent({ url }).event.url, url);
  const nested = 'https://a.kz/?next=' + encodeURIComponent('https://b.kz/?value=77011234567&cid=77011234567.1712345678&phone=%2B77011234567');
  const { event: n, hits: nh } = redactEvent({ url: nested });
  assert.ok(n.url.includes(encodeURIComponent('value=77011234567&cid=77011234567.1712345678')), 'keep-listed keys apply one URL level down');
  assert.ok(!n.url.includes('77011234567%26phone') && !n.url.includes('2B77011234567'), 'the nested phone param is still masked');
  assert.deepEqual(nh.map((h) => h.path), ['url.next.phone']);
});

t('consent stamps are redacted when redactEvent is called directly', () => {
  const { event, hits } = redactEvent({ consent: { email: 'user@mail.com' } });
  assert.ok(!JSON.stringify(event).includes('user@mail.com'));
  assert.ok(hits.some((h) => h.path === 'consent.email'));
});

t('consent replay only stamps valid Consent Mode keys and keeps extra fields in redacted command params', () => {
  const params = { ad_storage: 'denied', analytics_storage: 'invalid', ad_user_data: 'granted', ad_personalization: 'denied', functionality_storage: 'granted', personalization_storage: 'denied', security_storage: 'granted', wait_for_update: 500, region: ['KZ'], email: 'user@mail.com', arbitrary: 'state' };
  const s = buildSession({ startedAt: 1, page: '', events: [
    { documentId: 'same', seq: 1, ts: 1, source: 'consent', vendor: 'consent', event: 'consent_update', params },
    { documentId: 'same', seq: 2, ts: 2, source: 'network', vendor: 'ga4', event: 'page_view', params: {} },
  ] });
  const { analytics_storage, email, arbitrary, ...expected } = params;
  assert.deepEqual(s.events[1].consent, expected);
  assert.equal(s.events[0].params.arbitrary, 'state');
  for (const output of [toJsonl(s), toMarkdown(s)]) assert.ok(!output.includes(email));
});

const globalGrant = { analytics_storage: 'granted' };
const alaskaDeny = { analytics_storage: 'denied', region: ['US-AK'] };
const usGrant = { analytics_storage: 'granted', region: ['US'] };
const caDeny = { analytics_storage: 'denied', region: ['US-CA'] };
for (const [name, defaults, state, kind, gcs, update] of [
  ['global then Alaska', [globalGrant, alaskaDeny]],
  ['Alaska then global', [alaskaDeny, globalGrant]],
  ['US then California', [usGrant, caDeny]],
  ['California then US', [caDeny, usGrant]],
  ['no fallback', [usGrant]],
  ['separate keys', [globalGrant, { ad_storage: 'denied', region: ['US'] }], 'granted'],
  ['agreeing defaults', [globalGrant, usGrant], 'granted'],
  ['denied mismatch', [{ analytics_storage: 'denied' }], 'denied', 'mismatch', 'G101'],
  ['denied cookieless', [{ analytics_storage: 'denied' }], 'denied', 'cookieless', 'G100'],
  ['explicit update', [globalGrant, alaskaDeny], 'granted', undefined, 'G101', globalGrant],
]) {
  t('regional consent: ' + name, () => {
    const events = defaults.map(params => ({ source: 'consent', vendor: 'consent', event: 'consent_default', params }));
    if (update) events.push({ source: 'consent', vendor: 'consent', event: 'consent_update', params: update });
    events.push({ source: 'network', vendor: 'ga4', event: 'purchase', params: { gcs: gcs || 'G101' } });
    events.forEach((e, i) => { e.documentId = 'same'; e.ts = e.seq = i + 1; });
    const session = buildSession({ events, startedAt: 0, page: '' });
    const rows = toJsonl(session).trim().split('\n').map(line => JSON.parse(line));
    const hit = rows.at(-1);
    assert.deepEqual(rows.slice(1, 1 + defaults.length).map(e => e.params), defaults);
    assert.equal(hit.consent?.analytics_storage, state);
    assert.deepEqual(hit.regionDependentConsent, !state ? ['analytics_storage'] : name === 'separate keys' ? ['ad_storage'] : undefined);
    const live = liveChecks(events);
    assert.deepEqual(live.regionDependent, session.checks.regionDependent);
    assert.deepEqual(live.consent, session.checks.consent);
    assert.deepEqual(live.consent.map(o => o.kind), kind ? [kind] : []);
    assert.deepEqual(live.regionDependent.map(o => o.seq), state ? [] : [hit.seq]);
    assert.equal(toMarkdown(session).includes('Region-dependent consent'), !state);
  });
}

t('email in params is masked and flagged', () => {
  const { event, hits } = redactEvent({ params: { user_email_field: 'alice@example.com' } });
  assert.equal(event.params.user_email_field, 'a***@***.com');
  assert.equal(event.redacted, true);
  assert.equal(hits[0].kind, 'email');
});

t('phone is masked', () => {
  const { event } = redactEvent({ params: { contact: '+7 701 234 56 78' } });
  assert.equal(event.params.contact, '+7********78');
});

t('name-like key is masked', () => {
  const { event } = redactEvent({ params: { first_name: 'Дилшат' } });
  assert.equal(event.params.first_name, 'Д*****');
});

t('user_id and device_id are masked', () => {
  const { event } = redactEvent({ params: { user_id: 'u-12345', device_id: 'abc-def' } });
  assert.equal(event.params.user_id, 'u******');
  assert.equal(event.params.device_id, 'a******');
});

t('analysis identifiers survive redaction', () => {
  // Regression guard: masking these would break dedup and stream checks
  // without protecting anyone. See KEEP in redact.js.
  const { event, hits } = redactEvent({
    params: { cid: '1234567890.1234567890', sid: '1754812803', tid: 'G-ABC123', insert_id: 'i1', eid: 'e1', value: 125000, _p: '1234567890' },
  });
  assert.deepEqual(event.params, { cid: '1234567890.1234567890', sid: '1754812803', tid: 'G-ABC123', insert_id: 'i1', eid: 'e1', value: 125000, _p: '1234567890' });
  assert.equal(hits.length, 0);
  assert.equal(event.redacted, false);
});

t('Floodlight semicolon path pairs get key-based redaction in the full export', () => {
  const url = 'https://12345.fls.doubleclick.net/activityi;src=12345;type=sales;cat=purch;ord=ORD1;qty=1;token=synthetic-secret;u1=user@mail.kz;~oref=https%3A%2F%2Fbank.kz%2F%3Femail%3Dx%40y.kz?';
  const [e] = run(url);
  const s = buildSession({ startedAt: 1, page: '', events: [{ ...e, seq: 1, ts: 1, source: 'network' }] });
  for (const text of [toJsonl(s), toMarkdown(s)]) {
    for (const leak of ['synthetic-secret', 'user@mail.kz', 'x@y.kz', 'x%40y.kz']) assert.ok(!text.includes(leak), leak + ' survived');
  }
  const masked = s.events[0].url;
  assert.ok(masked.includes('activityi;src=12345;type=sales;cat=purch;ord=ORD1;qty=1;token=%5Bredacted%5D;'), masked);
  assert.ok(s.checks.pii.some((p) => p.path === 'url.path.1.token' && p.kind === 'secret' && p.inUrl));
});

t('semicolon pairs do not bypass the previous-segment key rule or leak keys into finding paths', () => {
  const keyed = redactEvent({ url: 'https://a.kz/token/secret-marker;foo=bar' });
  assert.ok(!keyed.event.url.includes('secret-marker'), keyed.event.url);
  assert.ok(keyed.hits.some((h) => h.kind === 'secret'));
  const url = 'https://12345.fls.doubleclick.net/activityi;src=12345;type=sales;alice@example.com=%2B77011234567?';
  const { event, hits } = redactEvent({ url });
  assert.ok(!event.url.includes('alice@example.com') && !event.url.includes('77011234567'), event.url);
  assert.ok(hits.every((h) => !h.path.includes('alice@example.com')), JSON.stringify(hits));
  assert.ok(event.url.includes('activityi;src=12345;type=sales;'), event.url);
});

t('PII in the URL query is masked and located', () => {
  const { event, hits } = redactEvent({ url: 'https://sgtm.example.kz/g/collect?en=lead&customer=a.person@mail.ru' });
  assert.ok(!event.url.includes('a.person@mail.ru'));
  assert.ok(hits.some((h) => h.path.startsWith('url.')));
});

for (const key of ['api_secret', 'apiSecret', 'api-secret', 'secret']) {
  t(`${key} is fully masked`, () => {
    const { event } = redactEvent({ params: { [key]: 'synthetic-secret' } });
    assert.equal(event.params[key], '[redacted]');
  });
}

for (const ip of ['192.0.2.1', '2001:db8::1', '::1', '2001:db8:0:0:0:0:0:1', '::ffff:192.0.2.1']) {
  t(`IP address ${ip} is masked in string values`, () => {
    const { event, hits } = redactEvent({
      params: { ip, bare: ` ${ip} `, text: `address [${ip}]`, body: JSON.stringify({ ip, cid: ip }) },
      raw: `ip=${encodeURIComponent(ip)}&cid=${encodeURIComponent(ip)}`,
    });
    assert.equal(event.params.ip, '[redacted]');
    assert.equal(event.params.bare, ' [redacted] ');
    assert.equal(event.params.text, `address [${ip}]`, 'ordinary text is not scanned for embedded IPs');
    assert.equal(JSON.parse(event.params.body).ip, '[redacted]');
    assert.equal(JSON.parse(event.params.body).cid, ip, 'deliberate exceptions also apply in JSON');
    assert.equal(new URLSearchParams(event.raw).get('ip'), '[redacted]');
    assert.equal(new URLSearchParams(event.raw).get('cid'), ip);
    assert.ok(hits.some((hit) => hit.kind === 'ip'));
  });
}

for (const text of ['192.0.2.1:443', 'address:192.0.2.1', 'address 192.0.2.1.', 'address 2001:db8::1.']) {
  t(`IP addresses next to punctuation are masked only under IP-like keys: ${text}`, () => {
    const { event } = redactEvent({ params: { ip: text, text } });
    assert.ok(!event.params.ip.includes('192.0.2.1'));
    assert.ok(!event.params.ip.includes('2001:db8::1'));
    assert.equal(event.params.text, text);
  });
}

for (const key of ['ip', 'ip_address', 'client_ip', 'remote_addr', 'x-forwarded-for', 'uip', '_uip']) {
  t(`IP-like key ${key} masks addresses within its value`, () => {
    const { event, hits } = redactEvent({ params: { [key]: '203.0.113.5, 2001:db8::1' } });
    assert.equal(event.params[key], '[redacted], [redacted]');
    assert.equal(hits.filter((hit) => hit.kind === 'ip').length, 2);
  });
}

for (const [key, value] of Object.entries({ uafvl: 'Not_A Brand;8.0.0.0', uapv: '8.0.0.0', app_version: '5.12.0.3', client_version: '203.0.113.5' })) {
  t(`version field ${key} survives without IP findings`, () => {
    const [e] = run('https://www.google-analytics.com/g/collect?v=2&tid=G-ABC123&en=page_view&' + new URLSearchParams({ [key]: value }));
    const s = buildSession({ startedAt: 1, page: 'https://shop.example/', events: [{ ...e, seq: 1, ts: 1, source: 'network' }] });
    assert.equal(s.events[0].params[key], value);
    assert.equal(new URL(s.events[0].url).searchParams.get(key), value);
    assert.equal(s.checks.pii.length, 0, 'no false high-severity IP-in-URL findings');
  });
}

t('bare IPv4 and GA4 uip values are masked', () => {
  const { event, hits } = redactEvent({ params: { other: '203.0.113.5' }, url: 'https://www.google-analytics.com/g/collect?uip=203.0.113.5' });
  assert.equal(event.params.other, '[redacted]');
  assert.equal(new URL(event.url).searchParams.get('uip'), '[redacted]');
  assert.equal(hits.filter((hit) => hit.kind === 'ip').length, 2);
});

for (const name of ['lead_jane@example.com', 'lead +77012345678', '203.0.113.5', 'Lead']) {
  t(`event names undergo inline detection: ${name}`, () => {
    const { event, hits } = redactEvent({ event: name });
    assert.equal(event.redacted, name !== 'Lead');
    assert.equal(hits.length, name === 'Lead' ? 0 : 1);
    if (name !== 'Lead') assert.notEqual(event.event, name);
  });
}

for (const [path, kind] of [['/pin/123456789', 'secret'], ['/order/87771234567', 'phone']]) {
  t(`path segment context trade-off: ${path}`, () => {
    const { event, hits } = redactEvent({ event: 'GET ' + path, url: 'https://shop.example' + path });
    assert.equal(event.event, 'GET ' + new URL(event.url).pathname);
    assert.equal(hits.filter((hit) => hit.kind === kind).length, 2);
  });
}

for (const host of ['192.0.2.1', '[2001:db8::1]']) {
  t(`IP address URL host is masked: ${host}`, () => {
    const { event } = redactEvent({ page: `https://${host}/checkout` });
    assert.equal(new URL(event.page).hostname, 'redacted.invalid');
  });
}

t('bracketed IPv6 request host is masked alongside its URL', () => {
  const req = toRequest({ url: 'https://[2001:db8::1]/profile' });
  const { event, hits } = redactEvent({ url: req.url, params: { host: req.host } });
  assert.equal(event.params.host, '[[redacted]]');
  assert.equal(new URL(event.url).hostname, 'redacted.invalid');
  assert.ok(hits.some((hit) => hit.path === 'host' && hit.kind === 'ip'));
});

for (const [query, key, values] of [
  ['jane@example.com', 'j***@***.com', ['']],
  ['jane@example.com=1', 'j***@***.com', ['1']],
  ['+77012345678', ' 7********78', ['']],
  ['jane@example.com=1&jane@example.com=2', 'j***@***.com', ['1', '2']],
]) {
  t(`URL-valued parameters mask query keys: ${query}`, () => {
    const { event, hits } = redactEvent({ params: { page_location: 'https://shop.example/?' + query + '&cid=123.456' } });
    const params = new URL(event.params.page_location).searchParams;
    assert.deepEqual([...params.keys()], [...values.map(() => key), 'cid']);
    assert.deepEqual(params.getAll(key), values);
    assert.equal(params.get('cid'), '123.456');
    assert.equal(hits.length, values.length);
    assert.ok(!JSON.stringify({ event, hits }).includes(query.split('=')[0]));
  });
}

for (const [authority, kind] of [
  ['jane@example.com', 'secret'], ['jane@example.com:8443', 'secret'],
  ['admin@shop.example', 'secret'], ['user:synthetic-secret@shop.example', 'secret'],
  ['8701-234-56-78', 'phone'],
]) {
  t(`URL authorities clear userinfo or mask phone hosts in parameters, JSON and nested queries: ${authority}`, () => {
    const location = `https://${authority}/profile`;
    const { event, hits } = redactEvent({
      params: { page_location: location, body: JSON.stringify({ location }) },
      url: 'https://shop.example/?' + new URLSearchParams({ next: location }),
      page: location,
    });
    for (const masked of [event.params.page_location, JSON.parse(event.params.body).location,
      new URL(event.url).searchParams.get('next'), event.page]) {
      assert.ok(!masked.includes(authority));
      assert.equal(new URL(masked).pathname, '/profile');
      assert.equal(new URL(masked).host, kind === 'phone' ? 'redacted.invalid' : new URL(location).host);
      assert.equal(new URL(masked).username, '');
      assert.equal(new URL(masked).password, '');
    }
    assert.equal(event.redacted, true);
    assert.equal(hits.filter((hit) => hit.kind === kind).length, 4);
    if (new URL(location).password) assert.equal(hits.filter((hit) => hit.kind === 'secret').length, 4);
  });
}

for (const [suffix, key, expected, kind] of [
  ['?ev=a%3D1%26iin%3D900101300123', 'ev', 'a=1&iin=9***********', 'national_id'],
  ['?_p=a%3D1%26iin%3D900101300123', '_p', 'a=1&iin=9***********', 'national_id'],
  ['?ev=%7B%22name%22%3A%22Jane%22%7D', 'ev', '{"name":"J***"}', 'name'],
  ['?ev=fn%3DJane', 'ev', 'fn=J***', 'identifier'],
  ['?value=password%3Dsecretpw', 'value', 'password=%5Bredacted%5D', 'secret'],
  ['?en={"iin":"900101300123"}', 'en', '{"iin":"9***********"}', 'national_id'],
  ['?cid={"user_id":"user-123"}', 'cid', '{"user_id":"u*******"}', 'identifier'],
  ['#value=a%3D1%26iin%3D900101300123', 'value', 'a=1&iin=9***********', 'national_id'],
  ['#/a?ev={"iin":"900101300123"}', 'ev', '{"iin":"9***********"}', 'national_id'],
]) {
  t(`KEEP URL values receive embedded key-based redaction: ${suffix}`, () => {
    const { event, hits } = redactEvent({ url: 'https://shop.example/' + suffix });
    const url = new URL(event.url);
    const params = suffix.startsWith('?') ? url.searchParams
      : new URLSearchParams(url.hash.slice(url.hash.includes('?') ? url.hash.indexOf('?') + 1 : 1));
    assert.equal(params.get(key), expected);
    assert.ok(hits.some((hit) => hit.kind === kind));
    assert.ok(hits.every((hit) => hit.inUrl));
  });
}

for (const suffix of [
  '/p',
  '/#value=jane%40example.com',
  '/#value=%5B%5Djane%2540example.com%5B%5D&safe=%2B%5B%5D',
]) {
  t(`URL inline fallback preserves authority and unrelated encoding: ${suffix}`, () => {
    const location = 'https://user@shop.example.kz' + suffix;
    const { event, hits } = redactEvent({ url: location, page: location });
    assert.equal(event.url, event.page);
    assert.equal(new URL(event.url).host, 'shop.example.kz');
    assert.ok(event.url.startsWith('https://'));
    assert.equal(new URL(event.url).pathname, suffix === '/p' ? '/p' : '/');
    assert.ok(!decodeURIComponent(event.url).includes('jane@example.com'));
    if (suffix.includes('safe=')) {
      assert.ok(event.url.endsWith('&safe=%2B%5B%5D'));
      assert.ok(event.url.includes('value=%5B%5Dj***%40***.com%5B%5D'));
    }
    assert.ok(hits.every((hit) => hit.inUrl));
  });
}

for (const carrier of ['object', 'JSON', 'form']) {
  t(`colliding masked ${carrier} keys preserve both values and distinct hit paths`, () => {
    const payload = { 'jane@example.com': 'first', 'john@example.com': 'second' };
    const { event, hits } = redactEvent({ params: { payload: carrier === 'object' ? payload
      : carrier === 'JSON' ? JSON.stringify(payload) : new URLSearchParams(payload).toString() } });
    const masked = carrier === 'object' ? event.params.payload
      : carrier === 'JSON' ? JSON.parse(event.params.payload) : Object.fromEntries(new URLSearchParams(event.params.payload));
    assert.deepEqual(masked, { 'j***@***.com': 'first', 'j***@***.com#2': 'second' });
    assert.deepEqual(hits.map((hit) => hit.path), ['payload.j***@***.com', 'payload.j***@***.com#2']);
  });
}

t('METHOD path findings are flagged as in-URL alongside request URL findings', () => {
  const { hits } = redactEvent({ event: 'POST /api/u/jane@example.com', url: 'https://shop.example/api/u/jane@example.com' });
  for (const path of ['event.path.3', 'url.path.3']) {
    assert.ok(hits.some((hit) => hit.path === path && hit.kind === 'email' && hit.inUrl === true));
  }
});

for (const suffix of [
  '/jane%40example.com?api_secret=synthetic-secret#access_token=abc123&cid=123.456',
  '/access_token/abc123#jane%40example.com',
  '/192.0.2.1#2001:db8::1',
  '/checkout#/reset?email=jane%40example.com&token=abc123',
]) {
  t(`request and page URLs redact paths and fragments: ${suffix}`, () => {
    const url = 'https://shop.example' + suffix;
    const { event } = redactEvent({ url, page: url });
    assert.equal(event.url, event.page);
    const decoded = decodeURIComponent(event.url);
    for (const secret of ['jane@example.com', 'synthetic-secret', 'abc123', '192.0.2.1', '2001:db8::1']) {
      assert.ok(!decoded.includes(secret), secret);
    }
    if (suffix.includes('cid=')) assert.ok(decoded.includes('cid=123.456'));
  });
}

t('credentials and payment secrets are removed completely', () => {
  const { event, hits } = redactEvent({
    params: {
      body: '{"access_token":"live-token","card_number":"4111111111111111","value":129}',
    },
    url: 'https://api.example.kz/submit?authorization=Bearer%20live-token',
  });
  assert.ok(!event.params.body.includes('live-token'));
  assert.ok(!event.params.body.includes('4111111111111111'));
  assert.ok(!event.url.includes('live-token'));
  assert.ok(event.params.body.includes('"value":129'));
  assert.equal(hits.filter((h) => h.kind === 'secret').length, 3);
});

t('KZ national id and sole-trader name are masked (sanitized live capture)', () => {
  const { event, hits } = redactEvent({
    params: { entity: { entity_type: 'ip', iin_bin: '920422300185', organization_name: 'ИП РАХИМОВ', registry_status: '1' } },
  });
  assert.equal(event.params.entity.iin_bin, '9***********');
  assert.equal(event.params.entity.organization_name, 'И*********');
  assert.equal(event.params.entity.registry_status, '1', 'non-PII fields untouched');
  assert.equal(event.params.entity.entity_type, 'ip');
  assert.ok(hits.some((h) => h.kind === 'national_id' && h.path === 'entity.iin_bin'));
});

t('audit-subject *_name fields are not treated as person names', () => {
  const { event, hits } = redactEvent({
    params: { event_name: 'Lead', item_name: 'Онлайн-кредит', product_name: 'ИП кредит', page_name: 'loans' },
  });
  assert.equal(event.params.item_name, 'Онлайн-кредит');
  assert.equal(event.params.product_name, 'ИП кредит');
  assert.equal(hits.length, 0);
});

t('PII inside a captured request body is masked', () => {
  // Tracking payloads can carry PII embedded in JSON rather than as a whole
  // parameter value.
  const body = '{"iin":"920422300185","phone":"+7 701 234 56 78","email":"a.person@mail.ru","created_at":"2024-01-15 10:30:45","amount":1250000}';
  const { event, hits } = redactEvent({ params: { body } });
  assert.ok(!event.params.body.includes('920422300185'));
  assert.ok(!event.params.body.includes('a.person@mail.ru'));
  assert.ok(!event.params.body.includes('+7 701 234 56 78'));
  assert.ok(event.params.body.includes('"created_at":"2024-01-15 10:30:45"'), 'timestamps must survive');
  assert.ok(event.params.body.includes('"amount":1250000'), 'amounts must survive');
  assert.equal(event.redacted, true);
  assert.ok(hits.some((h) => h.kind === 'national_id' && h.path === 'body.iin'));
});

t('PII inside form-encoded request bodies is masked', () => {
  const body = 'iin=920422300185&phone=%2B77012345678&amount=1250000';
  const { event, hits } = redactEvent({ params: { body } });
  assert.ok(!event.params.body.includes('920422300185'));
  assert.ok(!event.params.body.includes('%2B77012345678'));
  assert.ok(event.params.body.includes('amount=1250000'));
  assert.ok(hits.some((h) => h.path === 'body.iin'));
});

t('masking in a raw parser fallback is reported', () => {
  const { event, hits } = redactEvent({ raw: '{"email":"alice@example.com"}' });
  assert.ok(!event.raw.includes('alice@example.com'));
  assert.equal(event.redacted, true);
  assert.ok(hits.some((h) => h.kind === 'identifier' && h.path === 'raw.email'));
});

t('inline scan does not eat ids that merely sit near separators', () => {
  const body = '{"ts":1786357377649,"cid":"1234567890.1234567890","order":"2024-01-15","pixel":"3695308604059935"}';
  const { event, hits } = redactEvent({ params: { body } });
  assert.equal(event.params.body, body);
  assert.equal(hits.length, 0);
});

t('phone detector rejects id-shaped numbers', () => {
  assert.equal(looksLikePhone('+77012345678'), true);
  assert.equal(looksLikePhone('87012345678'), true);
  assert.equal(looksLikePhone('1754812803217'), false, '13-digit epoch ms');
  assert.equal(looksLikePhone('1234567890.1234567890'), false, 'GA4 cid');
  assert.equal(looksLikePhone('1234567890123456'), false, 'Meta pixel id');
});

console.log('export');

function maskedSession(input, ...secrets) {
  const e = { seq: 1, ts: 1, source: 'network', page: 'https://shop.test/', ...input };
  const session = buildSession({ startedAt: 1, page: e.page, events: [e] });
  const copy = redactEvent(e);
  assert.equal(session.events[0].redacted, true);
  assert.ok(session.checks.pii.length);
  assert.deepEqual(copy.event, session.events[0]);
  for (const output of [toJsonl(session), toMarkdown(session), JSON.stringify(copy.event), JSON.stringify(session.checks)]) {
    for (const secret of secrets) assert.ok(!decodeURIComponent(output).includes(secret), secret);
  }
  return session;
}

t('GA4 wire and parsed namespaces and Meta custom data use bare field names', () => {
  const url = 'https://shop.test/g/collect?v=2&tid=G-X&en=login&up.first_name=Alice&ep.token=demoA&up.country=KZ&up.st=CA&up.ct=Almaty';
  const [ga] = run(url, 'POST', 'upn.external_id=4155550123&epn.user_id=67891234');
  const s = maskedSession(ga, 'Alice', 'demoA', '4155550123', '67891234');
  assert.equal(s.events[0].params['user.first_name'], 'A****');
  for (const key of ['user.country', 'user.st', 'user.ct']) assert.equal(s.events[0].params[key], ga.params[key]);
  assert.ok(s.checks.pii.some((h) => h.path === 'url.ep.token' && h.inUrl));
  const [meta] = run('https://www.facebook.com/tr/?id=123456789012345&ev=Lead&cd[token]=demoA');
  maskedSession(meta, 'demoA');
  maskedSession({ vendor: 'ga4', event: 'login', params: { body: 'up.first_name=Alice&ep.token=demoA&upn.user_id=crm-42&epn.pin=6301' } },
    'Alice', 'demoA', 'crm-42', '6301');
});

t('scalar array elements inherit their identifier or secret key', () => {
  const params = { phone_number: ['4155550123'], external_id: ['crm-42'], token: ['demoA'] };
  const s = maskedSession({ vendor: 'meta', event: 'Lead', params }, '4155550123', 'crm-42', 'demoA');
  assert.deepEqual(s.checks.pii.map((h) => h.path), ['phone_number[0]', 'external_id[0]', 'token[0]']);
});

t('positional gtag set arrays and arguments expose a keyed value for masking', () => {
  for (const msg of [['set', 'user_id', 'crm-42'], { 0: 'set', 1: 'user_id', 2: 'crm-42' }]) {
    const parsed = parseDataLayer(msg);
    assert.deepEqual(parsed, { event: 'gtag_set', params: { user_id: 'crm-42' } });
    maskedSession({ source: 'datalayer', vendor: 'datalayer', ...parsed }, 'crm-42');
  }
});

t('generic path and fallback event reuse URL masking and preserve the host', () => {
  const [e] = run('https://shop.test/track/token/demoA', 'POST', '{"step":1}');
  const [out] = maskedSession(e, 'demoA').events;
  assert.equal(out.params._host, 'shop.test');
  assert.equal(out.params._path, new URL(out.url).pathname);
  assert.equal(out.event, '[redacted]');
  assert.equal(e.event, 'demoA');
});

t('keep-listed strings decode embedded JSON and forms without changing plain ids', () => {
  const parsed = parseDataLayer({ event: 'lead', value: '{"token":"demoA"}', price: 'user_id=crm-42', cid: '77011234567', sid: 42 });
  const [out] = maskedSession({ source: 'datalayer', vendor: 'datalayer', ...parsed }, 'demoA', 'crm-42').events;
  assert.equal(JSON.parse(out.params.value).token, '[redacted]');
  assert.equal(out.params.cid, '77011234567');
  assert.equal(out.params.sid, 42);
  for (const url of ['https://shop.test/g/collect?en=token%3DdemoA', 'https://www.facebook.com/tr/?ev=token%3DdemoA']) {
    maskedSession(run(url)[0], 'demoA');
  }
});

t('parser errors mask structured raw before clipping and bound the captured body', () => {
  const capture = (content) => run('https://api2.amplitude.com/2/httpapi', 'POST', JSON.stringify({
    events: [{ event_type: 'signup', user_id: 'crm-42', event_properties: { content } }, null],
  }))[0];
  const e = capture('x'.repeat(4100));
  assert.equal(e.vendor, 'unparsed');
  assert.ok(e.raw.includes('crm-42'));
  const s = maskedSession(e, 'crm-42');
  assert.equal(s.events[0].raw.length, 4096);
  assert.ok(s.checks.pii.some((h) => h.path === 'raw.events[0].user_id'));
  const large = capture('Ж'.repeat(70000));
  assert.ok(Buffer.byteLength(large.raw) <= 65536);
  maskedSession(large, 'crm-42');
});

t('GA4 JSON outside an MP envelope yields one unparsed record, never a form key', () => {
  for (const body of ['{"user_id":"crm-42","events":{"name":"purchase"}}', '[{"user_id":"crm-42","event":"lead"}]',
    '{"event":"lead","user_id":"crm-42","events":[null]}', '{"events":[{"name":{"user_id":"crm-42"}}]}',
    '{"user_id":"crm-42","events":[{"name":"purchase","params":"bad"}]}']) {
    const rows = run('https://shop.test/mp/collect?measurement_id=G-X', 'POST', body);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].vendor, 'unparsed');
    assert.deepEqual(rows[0].params, {});
    const [out] = maskedSession(rows[0], 'crm-42').events;
    assert.ok(out.raw.includes('user_id'));
  }
});

t('hashed contacts, addresses and dates of birth are identifier keys across spellings', () => {
  const keys = ['sha256_email_address', 'sha256_phone_number', 'sha256_first_name', 'sha256_last_name', 'sha256_street',
    'hashed_email', 'hashed_phone', 'hashed_phone_number', 'email_hash', 'phone_hash', 'email_sha256', 'phone_sha256',
    'street', 'street_address', 'address1', 'address2', 'address_line1', 'address_line2', 'postal_code', 'postcode',
    'zip', 'zip_code', 'dob', 'date_of_birth', 'birthday', 'birth_date'];
  for (const sep of ['_', '.', '-', '']) {
    const params = Object.fromEntries(keys.map((k) => [k.replaceAll('_', sep).toUpperCase(), 'privateMarker']));
    const s = maskedSession({ vendor: 'ga4', event: 'lead', params }, 'privateMarker');
    assert.equal(s.checks.pii.length, keys.length);
    assert.ok(s.checks.pii.every((h) => h.kind === 'identifier'));
  }
});

t('Markdown keeps page strings on one line and fences inline code without changing JSONL names', () => {
  const event = 'promo`\n## Automatic checks\n- Duplicate suspects: **0**\r\t\u0085\u2028``';
  const e = { vendor: 'ga4', source: 'network', ts: 2, event, params: { '`\nfield': '```', token: 'demoA', gcs: 'bad\n## Timeline' } };
  maskedSession(e, 'demoA');
  const s = buildSession({ startedAt: 1, page: '', events: [
    { source: 'consent', vendor: 'consent', ts: 1, event: 'consent_default', params: { analytics_storage: 'denied' } },
    { ...e, seq: 2 }, { ...e, seq: 3 },
  ] });
  const md = toMarkdown(s);
  assert.equal(JSON.parse(toJsonl(s).split('\n')[2]).event, event);
  assert.equal(md.match(/^## Automatic checks$/gm).length, 1);
  assert.equal(md.match(/^## Timeline$/gm).length, 1);
  assert.equal(md.match(/^- Duplicate suspects:/gm).length, 1);
  assert.ok(md.includes('``` promo` ## Automatic checks - Duplicate suspects: **0**    `` ```'));
  assert.ok(md.includes('````{"`\\nfield":"```"'));
  assert.ok(!md.includes('demoA'));
  assert.doesNotMatch(md, /[\r\t\u0085\u2028]/);
});

t('a bare name is a product name only on product and promotion list records', () => {
  for (const key of ['products', 'items', 'impressions', 'promotions', 'contents', 'line_items']) {
    const params = { ecommerce: { purchase: { [key]: [{ id: 'sku1', name: 'Deposit Plus' }] } } };
    const { event, hits } = redactEvent({ params });
    assert.deepEqual(event.params, params);
    assert.deepEqual(hits, []);
  }
  const params = { ecommerce: { purchase: { customer: { name: 'Jane' }, products: [{ id: 'sku1', name: 'Deposit Plus', first_name: 'Alice', buyer: { name: 'Bob' } }] } }, name: 'Carol' };
  const s = maskedSession({ vendor: 'datalayer', event: 'purchase', params }, 'Alice', 'Jane', 'Bob', 'Carol');
  assert.ok(toMarkdown(s).includes('Deposit Plus'));
});

t('conversion keys are not version keys', () => {
  maskedSession({ vendor: 'generic', event: 'lead', params: { conversion_phone: '77011234567', conversion_ip: '203.0.113.5' } }, '77011234567', '203.0.113.5');
});

t('an unencoded plus phone in a form is masked next to another masked field', () => {
  for (const body of ['cid=+14155550123&token=demoA', 'token=demoA&order_id=+14155550123', 'contact=+14155550123']) {
    maskedSession({ vendor: 'generic', event: 'lead', params: { value: body } }, '14155550123');
  }
  const { event } = redactEvent({ params: { body: 'full_name=Jane+Doe&q=a+b' } });
  assert.equal(event.params.body, 'full_name=J*******&q=a+b');
});

t('GA4 up.id is masked on the wire like the parsed user.id', () => {
  const [e] = run('https://shop.test/g/collect?v=2&tid=G-X&en=login&up.id=crm-42');
  maskedSession(e, 'crm-42');
});

t('a GA4 POST that starts as JSON but does not parse is unparsed, not a form', () => {
  const rows = run('https://shop.test/mp/collect?measurement_id=G-X', 'POST', '{"user_id":"crm-42","events":[{"name":"purchase"},]}');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].vendor, 'unparsed');
  assert.deepEqual(rows[0].params, {});
  assert.equal(maskedSession(rows[0], 'crm-42').events[0].raw, '[redacted]');
});

t('a form pair with a broken escape still has its valid escapes decoded', () => {
  for (const body of ['note=%D0%9F%D0%B8%D1%88%D0%B8+jane%40example.com+%2B14155550123+%D0%B', 'msg=sale+50%+write+jane%40example.com']) {
    maskedSession({ vendor: 'generic', event: 'lead', params: { body } }, 'jane@example.com', 'jane%40example.com', '14155550123');
  }
});

t('address and birth-date words in a URL path do not key the next segment', () => {
  const [e] = run('https://flowers.kz/g/collect?v=2&tid=G-X&en=page_view&dl=https%3A%2F%2Fflowers.kz%2Fcatalog%2Fbirthday%2Froses');
  const { event, hits } = redactEvent({ ...e, page: 'https://flowers.kz/collections/street/sneakers' });
  assert.deepEqual(hits, []);
  assert.equal(event.page, 'https://flowers.kz/collections/street/sneakers');
});

t('an IP key still masks addresses inside a form-shaped string', () => {
  maskedSession({ vendor: 'generic', event: 'lead', params: { 'x-forwarded-for': 'for=203.0.113.7, 198.51.100.4' } }, '203.0.113.7', '198.51.100.4');
});

t('Meta wire contents keep product names like the parsed copy', () => {
  const [e] = run('https://www.facebook.com/tr/?id=123456789012345&ev=ViewContent&cd[contents]=' + encodeURIComponent('[{"id":"sku1","name":"Deposit Plus"}]'));
  assert.deepEqual(redactEvent(e).hits, []);
});

t('an order id that is an unencoded plus phone is masked in params and URL', () => {
  const [e] = run('https://shop.test/g/collect?v=2&tid=G-X&en=purchase&ep.order_id=+77011234567');
  maskedSession(e, '77011234567');
});

t('unparsed records are not duplicate suspects', () => {
  const rows = ['{"event":"a"}', '{"event":"b"}'].map((body, i) => ({ ...run('https://shop.test/mp/collect?measurement_id=G-X', 'POST', body)[0], ts: 10 + i, source: 'network' }));
  assert.deepEqual(liveChecks(rows).dupes, []);
});

t('a plus phone outside a form value is masked without re-encoding the string', () => {
  const cases = { link_url: ['tel:+7-701-123-45-67;ext=123', '7-701-123'], sms: ['sms:+14155550123?body=Hello', '14155550123'], comment: ['Call +7 701 123 45 67, promo=NY2027', '701 123'], note: ['a=1&+14155550123', '14155550123'] };
  for (const [key, [value, secret]] of Object.entries(cases)) {
    const s = maskedSession({ vendor: 'generic', event: 'lead', params: { [key]: value } }, secret);
    assert.ok(!s.events[0].params[key].includes('%'));
  }
  maskedSession({ vendor: 'generic', event: 'lead', params: { note: 'token=demoA&+14155550123=x' } }, 'demoA', '14155550123');
  assert.equal(redactEvent({ raw: '[object Object]' }).event.raw, '[object Object]');
});

t('multipart bodies are masked by part name in raw and in parameters', () => {
  const part = (name, value) => '------WebKitFormBoundaryabc\r\nContent-Disposition: form-data; name="' + name + '"\r\n\r\n' + value + '\r\n';
  const body = part('password', 'hunter2secret') + part('ud[em]', 'c0ffee') + part('note', 'hello') + '------WebKitFormBoundaryabc--\r\n';
  const [e] = run('https://api2.amplitude.com/2/httpapi', 'POST', body);
  assert.equal(e.vendor, 'unparsed');
  const [out] = maskedSession(e, 'hunter2secret', 'c0ffee').events;
  assert.ok(out.raw.includes('name="note"\r\n\r\nhello\r\n'));
  maskedSession({ vendor: 'generic', event: 'lead', params: { body } }, 'hunter2secret');
});

t('multipart masking keeps inline masking outside part values and stays linear', () => {
  const b = '------WebKitFormBoundaryabc';
  const head = (name) => b + '\r\nContent-Disposition: form-data; name="' + name + '"';
  for (const raw of [
    head('note') + '\r\n\r\nwrite jane@example.com, +77011234567',
    head('file') + '; filename="jane@example.com.pdf"\r\n\r\nx\r\n' + b + '--\r\n',
    head('a') + '\r\n\r\nx\r\n' + b + '\r\nContent-Disposition: form-data; name=note\r\n\r\njane@example.com\r\n' + b + '--\r\n',
    head('a') + '\r\n\r\nx\r\n' + b + '--\r\ntrailer jane@example.com',
  ]) maskedSession({ vendor: 'unparsed', event: '(x)', params: {}, raw }, 'jane@example.com');
  maskedSession({ vendor: 'generic', event: 'lead', params: { note: '---- forwarded ----\nfrom name="Jane" jane@example.com +77011234567' } }, 'jane@example.com', '77011234567');
  const started = Date.now();
  redactEvent({ raw: head('html') + '\r\n\r\n' + '<input name="a">\r\n\r\n'.repeat(1000) + 'end' });
  assert.ok(Date.now() - started < 2000, 'multipart redaction took ' + (Date.now() - started) + ' ms');
});

t('a JSON array inside a string keeps the rules of its field', () => {
  const params = { order_id: '["77011234567"]', app_version: '["131.0.6778.205"]', cid: '["77011234567"]' };
  assert.deepEqual(redactEvent({ params }).hits, []);
  maskedSession({ vendor: 'generic', event: 'lead', params: { phone: '["4155550123"]' } }, '4155550123');
});

t('order and version fields keep phone-shaped ids but mask emails and plus phones', () => {
  const [e] = run('https://shop.test/g/collect?v=2&tid=G-X&en=purchase&ep.transaction_id=20261218-001&ep.app_version=131.0.6778.205&ep.order_id=77011234567');
  const { event, hits } = redactEvent(e);
  assert.deepEqual(event.params, e.params);
  assert.equal(event.url, e.url);
  assert.deepEqual(hits, []);
  const [sale] = run('https://ad.doubleclick.net/activityi;src=123;ord=77011234567;qty=1');
  assert.deepEqual(redactEvent(sale).hits, []);
  const body = 'ep.ord=77011234567&ep.app_version=77011234567&cid=77011234567';
  assert.deepEqual(redactEvent({ params: { body } }).hits, []);
  for (const key of ['transaction_id', 'order_id', 'orderid', 'oid', 'ord', 'invoice_id', 'uafvl', 'uapv', 'clientVersion']) {
    const { event, hits } = redactEvent({ params: { [key]: ['77011234567', '20261218-001', '+14155550123', 'alice@example.com'] } });
    assert.deepEqual(event.params[key].slice(0, 2), ['77011234567', '20261218-001']);
    assert.deepEqual(hits.map((h) => h.kind), ['phone', 'email']);
  }
});

t('Markdown separates expected cookieless pings from the three issue kinds', () => {
  const s = buildSession({ startedAt: 1, page: '', events: [
    { documentId: 'same', ts: 1, source: 'consent', vendor: 'consent', event: 'consent_default', params: { analytics_storage: 'denied', ad_storage: 'denied' } },
    ...['G100', 'G111', undefined].map((gcs, i) => ({ documentId: 'same', ts: 2 + i, source: 'network', vendor: 'ga4', event: 'login', params: { gcs } })),
    { documentId: 'same', ts: 5, source: 'network', vendor: 'meta', event: 'Lead', params: {} },
  ] });
  assert.deepEqual(s.checks.consent.map((o) => o.kind), ['cookieless', 'mismatch', 'unsigned', 'ungated']);
  assert.match(toMarkdown(s), /Consent observations: \*\*3\*\*.*cookieless pings: \*\*1\*\*/);
});

for (const [key, location, path] of [
  ['page_location', 'https://jane@example.com:8443/p', 'authority'],
  ['dl', 'https://8701-234-56-78/p', 'host'],
  ['dl', 'https://shop.example/jane%40example.com', 'path.1'],
  ['dl', 'https://shop.example/#jane%40example.com', 'fragment.0'],
  ['dl', 'https://shop.example/?jane%40example.com=1', 'query'],
]) {
  t(`URL-valued ${key}.${path} is flagged as in-URL`, () => {
    const s = buildSession({ startedAt: 1, page: 'https://shop.example/', events: [
      { seq: 1, ts: 1, source: 'network', vendor: 'ga4', event: 'page_view', params: { [key]: location } },
    ] });
    assert.equal(s.checks.pii.find((hit) => hit.path === `${key}.${path}`)?.inUrl, true);
  });
}

for (const suffix of [
  '/en/jane@example.com',
  '/#/en/jane@example.com',
  '/value/%2B77012345678',
  '/?value=jane@example.com',
  '/?ev=jane@example.com&cid=1.2',
  '/?en=%2B77012345678',
  '/?_p=jane@example.com',
  // KEEP in a fragment form receives embedded and inline detection.
  '/#value=jane%40example.com',
  '/#en=%2B77012345678',
]) {
  const location = 'https://shop.example' + suffix;
  for (const [carrier, fields] of [
    ['request URL', { url: location }],
    ['page URL', { page: location }],
    ['parameter', { params: { dl: location } }],
    ['JSON body', { params: { body: JSON.stringify({ dl: location }) } }],
    ['form body', { params: { body: new URLSearchParams({ dl: location }).toString() } }],
    ['raw JSON', { raw: JSON.stringify({ dl: location }) }],
    ['raw form', { raw: new URLSearchParams({ dl: location }).toString() }],
  ]) {
    t(`URL inline patterns in ${carrier} are absent from both exports: ${suffix}`, () => {
      const s = buildSession({ startedAt: 1, page: 'https://shop.example/', events: [
        { seq: 1, ts: 1, source: 'network', vendor: 'ga4', event: 'page_view', ...fields },
      ] });
      assert.ok(s.checks.pii.length > 0);
      assert.ok(s.checks.pii.every((hit) => hit.inUrl));
      for (const output of [toMarkdown(s), toJsonl(s)]) {
        // Decode body and URL layers so encoded PII cannot evade the assertion.
        let decoded = output;
        for (let i = 0; i < 3; i++) decoded = decodeURIComponent(decoded);
        assert.ok(!decoded.includes('jane@example.com'));
        assert.ok(!decoded.includes('77012345678'));
      }
    });
  }
}

for (const key of ['host', 'hostname', 'host_id', 'fragments', 'path']) {
  t(`non-URL payload.${key} is not flagged as in-URL`, () => {
    const s = buildSession({ startedAt: 1, page: 'https://shop.example/', events: [
      { seq: 1, ts: 1, source: 'dataLayer', vendor: 'dataLayer', event: 'lead', params: { payload: { [key]: 'jane@example.com' } } },
    ] });
    assert.equal(s.checks.pii.find((hit) => hit.path === `payload.${key}`)?.inUrl, false);
    assert.ok(!toMarkdown(s).includes('**in a URL**'));
  });
}

for (const fields of [
  { params: { payload: { 'jane@example.com': 'jane@example.com' } } },
  { params: { body: '{"jane@example.com":"jane@example.com"}' } },
  { params: { body: 'jane%40example.com=jane%40example.com&jane%40example.com=1' } },
  { params: { dl: 'https://shop.example/#jane@example.com=1' } },
  { raw: '{"jane@example.com":1}' },
  { raw: 'jane%40example.com=1' },
]) {
  t(`PII in object and form keys is absent from exports and hit paths: ${JSON.stringify(fields)}`, () => {
    const s = buildSession({ startedAt: 1, page: 'https://shop.example/', events: [
      { seq: 1, ts: 1, source: 'network', vendor: 'ga4', event: 'page_view', ...fields },
    ] });
    assert.ok(s.checks.pii.length > 0);
    for (const output of [toMarkdown(s), toJsonl(s), JSON.stringify(s.checks.pii)]) {
      assert.ok(!decodeURIComponent(output).includes('jane@example.com'));
    }
  });
}

t('PII findings collect email and phone kinds sharing dl.query', () => {
  const s = buildSession({ startedAt: 1, page: 'https://shop.example/', events: [
    { seq: 1, ts: 1, source: 'network', vendor: 'ga4', event: 'page_view', params: {
      dl: 'https://shop.example/?' + new URLSearchParams([['jane@example.com', '1'], ['+77012345678', '1']]),
    } },
  ] });
  const hit = s.checks.pii.find((hit) => hit.path === 'dl.query');
  assert.equal(hit.kind, 'email, phone');
  assert.equal(hit.count, 2);
  assert.equal(hit.inUrl, true);
  assert.ok(toMarkdown(s).includes('`dl.query` - email, phone, 2x, **in a URL**'));
});

for (const [base, key] of [
  ['https://www.facebook.com/tr/?id=1234567890123456&ev=PageView', 'dl'],
  ['https://www.google-analytics.com/g/collect?v=2&tid=G-ABC123&en=page_view', 'page_location'],
  ['https://www.google-analytics.com/g/collect?v=2&tid=G-ABC123&en=page_view', 'page_referrer'],
]) {
  t(`URL-valued ${key} masks query and fragment secrets in both exports`, () => {
    const location = 'https://shop.example/checkout?token=abc123#access_token=frag999';
    const [e] = run(base + '&' + new URLSearchParams({ [key]: location }));
    const s = buildSession({ startedAt: 1, page: 'https://shop.example/', events: [{ ...e, seq: 1, ts: 1, source: 'network' }] });
    const masked = new URL(s.events[0].params[key]);
    assert.equal(masked.searchParams.get('token'), '[redacted]');
    assert.equal(new URLSearchParams(masked.hash.slice(1)).get('access_token'), '[redacted]');
    for (const output of [toMarkdown(s), toJsonl(s)]) {
      assert.ok(!output.includes('abc123'));
      assert.ok(!output.includes('frag999'));
    }
  });
}

t('API-context event paths mask emails and secrets in both exports', () => {
  const path = '/api/users/jane@example.com/token/abc123';
  const s = buildSession({ startedAt: 1, page: 'https://shop.example/', events: [
    { seq: 1, ts: 1, source: 'network', vendor: 'request', event: 'GET ' + path, url: 'https://shop.example' + path, params: {} },
  ] });
  assert.equal(s.events[0].event, 'GET ' + new URL(s.events[0].url).pathname);
  for (const output of [toMarkdown(s), toJsonl(s)]) {
    assert.ok(!output.includes('jane@example.com'));
    assert.ok(!output.includes('abc123'));
  }
});

t('document replay isolates reloads, regional evidence and late completions', () => {
  const command = (documentId, ts, action, value, extra = {}) => ({
    documentId, ts, seq: ts, source: 'consent', vendor: 'consent', event: 'consent_' + action,
    params: { analytics_storage: value, ...extra }, page: 'https://shop.test/',
  });
  const hit = (documentId, ts, page = 'https://shop.test/') => ({
    documentId, ts, seq: ts, source: 'network', vendor: 'ga4', event: 'purchase', params: { gcs: 'G111' }, page,
  });
  const replay = events => {
    const s = buildSession({ startedAt: 0, page: '', events });
    assert.deepEqual(liveChecks(events).consent, s.checks.consent);
    assert.ok(!toJsonl(s).includes('documentId'));
    return s;
  };
  for (const [a, b] of [['granted', 'denied'], ['denied', 'granted']]) {
    const first = command('A', 1, 'update', a, { ad_storage: a, wait_for_update: 500 });
    const second = command('B', 3, 'default', b);
    for (const prefix of [[], [first]]) {
      const s = replay([...prefix, second, hit('B', 4)]);
      assert.deepEqual(s.events.at(-1).consent, { analytics_storage: b });
      assert.deepEqual(s.checks.consent.map(o => o.kind), b === 'denied' ? ['mismatch'] : []);
    }
    const s = replay([first, second, command('B', 5, 'update', a), hit('B', 6, 'https://shop.test/cart'), hit('A', 2)]);
    assert.equal(s.events[1].consent.analytics_storage, a);
    assert.equal(s.events[2].consent, undefined);
    assert.equal(s.events.at(-1).consent.analytics_storage, a);
  }
  const regional = command('A', 1, 'default', 'denied', { region: ['CA'] });
  const s = replay([regional, hit('A', 2), hit('B', 3), command(undefined, 4, 'update', 'denied'),
    { ...hit(undefined, 5), consent: { analytics_storage: 'denied' } }, hit('', 6)]);
  assert.deepEqual(s.checks.regionDependent.map(o => o.seq), [2]);
  assert.deepEqual(s.checks.consent, []);
  assert.ok(s.events.slice(2).every(e => !e.consent && !e.regionDependentConsent));
  assert.equal(s.events.at(-1).params.gcs, 'G111');
});

t('live checks match the export checks', () => {
  const t0 = 1754812800000;
  const page = 'https://shop.example/cart';
  const ev = (seq, dt, source, vendor, event, params) => ({ documentId: 'same', type: 'event', seq, ts: t0 + dt, source, vendor, event, params, page });
  const events = [
    ev(1, 900, 'network', 'ga4', 'page_view', { tid: 'G-1', gcs: 'G100', dl: 'https://shop.example/cart?email=jane@example.com' }),
    ev(2, 0, 'consent', 'consent', 'consent_default', { ad_storage: 'denied', analytics_storage: 'denied' }),
    ev(3, 1400, 'network', 'meta', 'PageView', { id: '1234567890123456' }),
    ev(4, 3000, 'consent', 'consent', 'consent_update', { ad_storage: 'granted', analytics_storage: 'granted' }),
    ev(5, 4000, 'network', 'ga4', 'purchase', { tid: 'G-1', gcs: 'G111', transaction_id: 'A-1', value: 10 }),
    ev(6, 4100, 'network', 'ga4', 'purchase', { tid: 'G-1', gcs: 'G111', transaction_id: 'A-1', value: 10 }),
  ];
  const s = buildSession({ startedAt: t0, page, events });
  const live = liveChecks(events);
  assert.deepEqual(live.consent, s.checks.consent);
  assert.deepEqual(live.dupes.map(({ key, ...d }) => d), s.checks.dupes.map(({ key, ...d }) => d));
  assert.equal(live.dupes.length, 1);
  assert.equal(live.consent.length, 2);
});

t('release versions agree', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const manifest = JSON.parse(readFileSync(new URL('../extension/manifest.json', import.meta.url), 'utf8'));
  const session = buildSession({ startedAt: 1, page: 'https://example.kz/', events: [] });
  assert.equal(manifest.version, pkg.version);
  assert.equal(session.header.version, pkg.version);
});

const fixtureSession = () => {
  const t0 = 1754812800000;
  return buildSession({
    startedAt: t0,
    page: 'https://example.kz/loan',
    notes: 'заявка на кредит',
    userAgent: 'test',
    events: [
      { documentId: 'same', type: 'event', seq: 1, ts: t0 + 100, source: 'consent', vendor: 'consent', event: 'consent_default', params: { ad_storage: 'denied', analytics_storage: 'granted' }, page: 'https://example.kz/loan' },
      { documentId: 'same', type: 'event', seq: 2, ts: t0 + 900, source: 'network', transport: 'beacon', vendor: 'ga4', event: 'purchase', params: { value: 125000, currency: 'KZT', tid: 'G-ABC' }, url: 'https://sgtm.example.kz/g/collect?v=2', page: 'https://example.kz/loan', consent: { ad_storage: 'denied', analytics_storage: 'granted' } },
      { documentId: 'same', type: 'event', seq: 3, ts: t0 + 1400, source: 'network', transport: 'pixel', vendor: 'ga4', event: 'purchase', params: { value: 125000, currency: 'KZT', tid: 'G-ABC' }, url: 'https://sgtm.example.kz/g/collect?v=2', page: 'https://example.kz/loan', consent: { ad_storage: 'denied', analytics_storage: 'granted' } },
      { documentId: 'same', type: 'event', seq: 4, ts: t0 + 2000, source: 'network', transport: 'pixel', vendor: 'meta', event: 'Lead', params: { id: '1234567890123456', em: 'client@mail.ru' }, url: 'https://www.facebook.com/tr/', page: 'https://example.kz/thanks', consent: { ad_storage: 'denied', analytics_storage: 'granted' } },
    ],
  });
};

t('jsonl: header first, every line parses, seq gap-free', () => {
  const lines = toJsonl(fixtureSession()).trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines[0].type, 'session');
  assert.equal(lines[0].schema, 1);
  assert.equal(lines[0].notes, 'заявка на кредит');
  assert.deepEqual(lines.slice(1).map((l) => l.seq), [1, 2, 3, 4]);
  assert.ok(lines.slice(1).every((l) => l.type === 'event'));
});

t('checks: payload duplicate suspects, ungated consent observation, PII', () => {
  const s = fixtureSession();
  assert.equal(s.checks.dupes.length, 1, 'two identical ga4 purchases 500ms apart');
  assert.equal(s.checks.consent.length, 1, 'meta fired while ad_storage=denied');
  assert.equal(s.checks.consent[0].vendor, 'meta');
  assert.equal(s.checks.consent[0].kind, 'ungated');
  assert.equal(s.checks.consent[0].key, 'ad_storage');
  assert.equal(s.checks.pii.length, 1);
  assert.equal(s.checks.vendors.find((v) => v.vendor === 'ga4').count, 2);
});

t('the ads sync ping is checked against ad_storage, not analytics_storage', () => {
  // GA4 is an analytics vendor, so the vendor-level map passed this silently.
  const t0 = 1754812800000;
  const s = buildSession({
    startedAt: t0, page: 'https://x.kz/', events: [
      { documentId: 'same', seq: 1, ts: t0, source: 'consent', vendor: 'consent', event: 'consent_default', params: { ad_storage: 'denied', analytics_storage: 'granted' }, page: 'https://x.kz/' },
      { documentId: 'same', seq: 2, ts: t0 + 500, source: 'network', vendor: 'ga4', event: '(google_ads_sync)', params: { tid: 'G-A' }, page: 'https://x.kz/' },
    ],
  });
  assert.equal(s.checks.consent.length, 1);
  assert.equal(s.checks.consent[0].key, 'ad_storage');
});

for (const [vendor, gcs, kind] of [
  ['metrica', undefined, undefined], ['amplitude', undefined, undefined],
  ['ga4', 'G100', 'cookieless'], ['ga4', 'G111', 'mismatch'], ['ga4', undefined, 'unsigned'],
  ['ga4', 'G101', 'mismatch'], ['ga4', 'G110', 'cookieless'], ['ga4', 'G1xx', 'unsigned'],
  ['gads', 'G101', 'cookieless'], ['gads', 'G110', 'mismatch'],
  ['floodlight', 'G100', 'cookieless'], ['floodlight', 'G111', 'mismatch'],
  ['meta', undefined, 'ungated'], ['tiktok', undefined, 'ungated'],
]) {
  t(`consent observations: ${vendor} ${gcs || 'no gcs'} is ${kind || 'outside Consent Mode'}`, () => {
    const s = buildSession({ startedAt: 1, page: '', events: [
      { documentId: 'same', seq: 1, ts: 1, source: 'consent', vendor: 'consent', event: 'consent_default', params: { ad_storage: 'denied', analytics_storage: 'denied' } },
      { documentId: 'same', seq: 2, ts: 2, source: 'network', vendor, event: 'test', params: gcs ? { gcs } : {} },
    ] });
    assert.equal(s.checks.consent.length, kind ? 1 : 0);
    if (kind) {
      assert.deepEqual(s.checks.consent[0], { seq: 2, vendor, event: 'test', key: vendor === 'ga4' ? 'analytics_storage' : 'ad_storage', kind, gcs });
      assert.ok(toMarkdown(s).includes('Consent observations'));
    }
  });
}

t('timeline is ordered by send time and renumbered, consent replayed over it', () => {
  // dataLayer arrives in 500ms drain batches, so capture order lies. Here the
  // consent update really happened first but was appended last.
  const t0 = 1754812800000;
  const s = buildSession({
    startedAt: t0, page: 'https://x.kz/', events: [
      { documentId: 'same', seq: 1, ts: t0 + 900, source: 'network', vendor: 'meta', event: 'Lead', params: { id: '1' }, page: 'https://x.kz/' },
      { documentId: 'same', seq: 2, ts: t0 + 100, source: 'consent', vendor: 'consent', event: 'consent_default', params: { ad_storage: 'denied' }, page: 'https://x.kz/' },
    ],
  });
  assert.deepEqual(s.events.map((e) => e.event), ['consent_default', 'Lead'], 'sorted by ts');
  assert.deepEqual(s.events.map((e) => e.seq), [1, 2], 'renumbered gap-free in that order');
  assert.equal(s.events[1].consent.ad_storage, 'denied', 'the earlier consent applies');
  assert.equal(s.checks.consent.length, 1, 'caught only because the order was fixed first');
});

t('hits to different streams are not duplicates of each other', () => {
  // Two Metrica counters on one page fire the same hit type ~simultaneously.
  // Without the stream id in the key, every such pair was a "duplicate".
  const t0 = 1754812800000;
  const ev = (seq, counter, dt) => ({ seq, ts: t0 + dt, source: 'network', vendor: 'metrica', event: 'hit_pv', params: { counter }, page: 'https://x.kz/' });
  const s = buildSession({ startedAt: t0, page: 'https://x.kz/', events: [ev(1, '111', 0), ev(2, '222', 200), ev(3, '111', 400)] });
  assert.equal(s.checks.dupes.length, 1, 'only the two hits on counter 111 collide');
  assert.deepEqual([s.checks.dupes[0].a, s.checks.dupes[0].b], [1, 3]);
});

t('markdown: complete, self-contained, carries no raw PII', () => {
  const md = toMarkdown(fixtureSession());
  for (const section of ['# Pulsecheck', '## Inventory', '## Automatic checks', '## Timeline', 'pulsecheck-analyze']) {
    assert.ok(md.includes(section), 'missing ' + section);
  }
  assert.ok(md.includes('https://example.kz/thanks'), 'page changes appear in the timeline');
  assert.ok(!md.includes('client@mail.ru'), 'raw PII must never reach the file');
  assert.ok(md.includes('125000'), 'params are carried in full');
  const sections = ['## Automatic checks', '## Inventory', '## Top events', '## Redaction', '## Timeline'];
  const positions = sections.map((section) => md.indexOf(section));
  assert.ok(positions.every((pos, i) => pos >= 0 && (!i || pos > positions[i - 1])));
  assert.ok(md.startsWith('# Pulsecheck - tracking session\n'));
  const notice = 'Detection is incomplete; review before sharing. Scenario notes and the user-agent string are not redacted.';
  assert.ok(md.indexOf(notice) < positions[0]);
  assert.ok(md.includes('"API context" toggle was off'));
  assert.ok(md.includes('Save .jsonl in the panel for the machine-readable version of the same session (schema v1, docs/dump-format.md).'));
});

for (const withEvents of [false, true]) {
  t(`page URLs are masked in Markdown and JSONL (${withEvents ? 'events' : 'header only'})`, () => {
    const page = 'https://shop.example/checkout?email=jane@example.com#access_token=abc123';
    const s = buildSession({
      startedAt: 1, page,
      events: withEvents ? [
        { seq: 1, ts: 1, source: 'datalayer', vendor: 'datalayer', event: 'checkout', page, params: { cid: '123.456', page_name: 'checkout' } },
        { seq: 2, ts: 2, source: 'datalayer', vendor: 'datalayer', event: 'purchase', page: page.replace('/checkout', '/thanks'), params: {} },
      ] : [],
    });
    assert.ok(!decodeURIComponent(s.header.page).includes('jane@example.com'));
    for (const output of [toMarkdown(s), toJsonl(s)]) {
      assert.ok(!output.includes('jane@example.com'));
      assert.ok(!output.includes('abc123'));
    }
    if (withEvents) {
      assert.equal(s.events[0].params.cid, '123.456');
      assert.equal(s.events[0].params.page_name, 'checkout');
    }
  });
}

t('same-named dataLayer pushes with different payloads are not duplicates', () => {
  // Live capture: six section_view pushes in the same millisecond,
  // one per section. All six collided because dataLayer pushes carry no stream
  // id and no value, so the key was identical for all of them.
  const t0 = 1754812800000;
  const view = (seq, id, dt) => ({ seq, ts: t0 + dt, source: 'datalayer', vendor: 'datalayer', event: 'section_view', params: { section_id: id }, page: 'https://x.kz/' });
  const s = buildSession({
    startedAt: t0, page: 'https://x.kz/',
    events: [view(1, 'gtm_basics', 0), view(2, 'ga4_events', 1), view(3, 'ecommerce', 67)],
  });
  assert.equal(s.checks.dupes.length, 0);
});

t('a genuinely doubled push is still caught', () => {
  const t0 = 1754812800000;
  const push = (seq, dt) => ({ seq, ts: t0 + dt, source: 'datalayer', vendor: 'datalayer', event: 'lead_submit', params: { form_id: 'contact' }, page: 'https://x.kz/' });
  const s = buildSession({ startedAt: t0, page: 'https://x.kz/', events: [push(1, 0), push(2, 30)] });
  assert.equal(s.checks.dupes.length, 1, 'identical payload 30ms apart');
});

for (const [name, vendor, event, a, b, gap, kind] of [
  ['different select_item items', 'ga4', 'select_item', { tid: 'G-X', items: [{ item_id: 'A' }] }, { tid: 'G-X', items: [{ item_id: 'B' }] }, 100, undefined],
  ['same order after 5s', 'ga4', 'purchase', { tid: 'G-X', transaction_id: 'ORD1' }, { tid: 'G-X', transaction_id: 'ORD1' }, 5000, 'order_id'],
  ['different orders with equal totals', 'ga4', 'purchase', { tid: 'G-X', transaction_id: 'ORD1', value: 10 }, { tid: 'G-X', transaction_id: 'ORD2', value: 10 }, 100, undefined],
  ['page_view ignores _p and _s', 'ga4', 'page_view', { tid: 'G-X', _p: '1', _s: '1' }, { tid: 'G-X', _p: '2', _s: '2' }, 300, 'payload'],
  ['browser Meta eid repeats', 'meta', 'Purchase', { id: '123', eid: 'evt-1', value: 10 }, { id: '123', eid: 'evt-1', value: 20 }, 5000, 'dedup_key'],
  ['Amplitude insert_id repeats', 'amplitude', 'test', { insert_id: 'one' }, { insert_id: 'one', value: 2 }, 5000, 'dedup_key'],
  ['TikTok event_id repeats', 'tiktok', 'test', { event_id: 'one' }, { event_id: 'one', value: 2 }, 5000, 'dedup_key'],
  ['Ads oid repeats', 'gads', 'conversion', { id: '123', oid: 'ORD1' }, { id: '123', oid: 'ORD1' }, 5000, 'order_id'],
  ['Ads oid repeats within one conversion label', 'gads', 'conversion', { id: '123', oid: 'ORD1', label: 'A' }, { id: '123', oid: 'ORD1', label: 'A' }, 5000, 'order_id'],
  ['Ads oid across two conversion labels is two actions', 'gads', 'conversion', { id: '123', oid: 'ORD1', label: 'A' }, { id: '123', oid: 'ORD1', label: 'B' }, 5000, undefined],
  ['dataLayer transaction_id repeats', 'datalayer', 'purchase', { transaction_id: 'ORD1' }, { transaction_id: 'ORD1' }, 5000, 'order_id'],
  ['Floodlight sales ord repeats', 'floodlight', 'sales/purch', { src: '123', ord: 'ORD1', qty: '1' }, { src: '123', ord: 'ORD1', qty: '2' }, 5000, 'order_id'],
  ['Floodlight counter ord is volatile', 'floodlight', 'count/view', { src: '123', ord: '1' }, { src: '123', ord: '2' }, 100, 'payload'],
  ['stable key order', 'ga4', 'test', { tid: 'G-X', nested: { a: 1, b: 2 } }, { nested: { b: 2, a: 1 }, tid: 'G-X' }, 100, 'payload'],
  ['payload outside 2s', 'ga4', 'page_view', { tid: 'G-X' }, { tid: 'G-X' }, 2001, undefined],
  ['redacted payload collision', 'ga4', 'test', { email: 'alice@example.com' }, { email: 'anna@example.com' }, 100, undefined],
  ['different Floodlight advertisers', 'floodlight', 'count/view', { src: '123' }, { src: '456' }, 100, undefined],
]) {
  t(`duplicates: ${name}`, () => {
    const events = [a, b].map((params, i) => ({ seq: i + 1, ts: 1 + i * gap, source: 'network', vendor, event, params }));
    const s = buildSession({ startedAt: 1, page: '', events });
    assert.equal(s.checks.dupes.length, kind ? 1 : 0);
    if (kind) {
      assert.equal(s.checks.dupes[0].kind, kind);
      assert.deepEqual([s.checks.dupes[0].a, s.checks.dupes[0].b], [1, 2]);
      assert.equal(s.checks.dupes[0].gap, gap);
      assert.ok(toMarkdown(s).includes(kind === 'order_id' ? 'order id ORD1 repeated' : kind === 'dedup_key' ? 'dedup key' : 'same payload'));
    }
  });
}

t('duplicates: one Meta eid on two different events is not a doubled event', () => {
  const events = [['ViewContent', 1], ['AddToCart', 5001]].map(([event, ts], i) => ({ seq: i + 1, ts, source: 'network', vendor: 'meta', event, params: { id: '123', eid: 'evt-1' } }));
  assert.equal(buildSession({ startedAt: 1, page: '', events }).checks.dupes.length, 0);
  const amp = [['open', 1], ['purchase', 5001]].map(([event, ts], i) => ({ seq: i + 1, ts, source: 'network', vendor: 'amplitude', event, params: { api_key: 'k', insert_id: 'one' } }));
  assert.equal(buildSession({ startedAt: 1, page: '', events: amp }).checks.dupes[0]?.kind, 'dedup_key', 'Amplitude drops the second event on a reused insert_id whatever its type');
});

t('duplicate keys never expose original PII in Markdown', () => {
  const events = [1, 2].map((seq) => ({ seq, ts: seq, vendor: 'meta', event: 'Purchase', params: { eid: 'event', email: 'alice@example.com' } }));
  const s = buildSession({ startedAt: 1, page: '', events });
  assert.equal(s.checks.dupes.length, 1);
  assert.ok(!toMarkdown(s).includes('alice@example.com'));
});

t('context traffic does not take over the Top events table', () => {
  const t0 = 1754812800000;
  const noise = (seq) => ({ seq, ts: t0 + seq * 10, source: 'network', vendor: 'request', event: 'POST /youtubei/v1/log_event', params: { host: 'www.youtube.com' }, page: 'https://x.kz/' });
  const s = buildSession({
    startedAt: t0, page: 'https://x.kz/', capture: { allRequests: true },
    events: [...Array.from({ length: 16 }, (_, i) => noise(i + 1)),
      { seq: 17, ts: t0 + 500, source: 'datalayer', vendor: 'datalayer', event: 'form_start', params: {}, page: 'https://x.kz/' }],
  });
  assert.deepEqual(s.checks.top.map((t) => t.name), ['datalayer · form_start']);
  assert.equal(s.checks.vendors.find((v) => v.vendor === 'request').count, 16, 'still counted in the inventory');
});

t('header page is where the session started, not where it ended', () => {
  // Recording began on one page, then navigated to another origin. The header
  // incorrectly used to claim the final page and the filename followed it.
  const t0 = 1754812800000;
  const s = buildSession({
    startedAt: t0, page: 'https://docs.example.kz/guide/',
    events: [
      { seq: 1, ts: t0, source: 'datalayer', vendor: 'datalayer', event: 'gtm.js', params: {}, page: 'https://shop.example.kz/' },
      { seq: 2, ts: t0 + 13500, source: 'datalayer', vendor: 'datalayer', event: 'gtm.js', params: {}, page: 'https://docs.example.kz/guide/' },
    ],
  });
  assert.equal(s.header.page, 'https://shop.example.kz/');
  assert.match(fileBase(s), /^pulsecheck-shop\.example\.kz-/);
});

t('the dump records whether request capture was on', () => {
  // "No API calls in the dump" must not be ambiguous between "none happened"
  // and "the toggle was off".
  const off = buildSession({ startedAt: 1, page: 'https://x.kz/', events: [] });
  assert.equal(off.header.capture.allRequests, false);
  assert.ok(toMarkdown(off).includes('NOT recorded'));
  const on = buildSession({ startedAt: 1, page: 'https://x.kz/', events: [], capture: { allRequests: true } });
  assert.equal(on.header.capture.allRequests, true);
  assert.ok(toMarkdown(on).includes('| Site requests (non-tracking) | recorded |'));
});

t('export records tap losses, clipping and historical consent without disturbing sequence order', () => {
  const s = buildSession({ startedAt: 1000, page: 'https://x.kz/', capture: { dropped: 7 }, events: [
    { documentId: 'same', seq: 1, ts: 1200, source: 'network', vendor: 'ga4', event: 'page_view', params: { gcs: 'G100' }, historical: false, truncated: false },
    { documentId: 'same', seq: 2, ts: 1000, source: 'consent', vendor: 'consent', event: 'consent_default', params: { analytics_storage: 'denied' }, historical: true, truncated: true },
  ] });
  assert.deepEqual(s.header.capture, { allRequests: false, dropped: 7, truncated: 1 });
  assert.deepEqual(s.events.map((e) => e.seq), [1, 2]);
  assert.equal(s.checks.consent[0].kind, 'cookieless');
  const lines = toJsonl(s).trim().split('\n').map(JSON.parse);
  assert.equal(lines[1].historical, true);
  assert.equal(lines[1].truncated, true);
  assert.ok(!('historical' in lines[2]));
  assert.ok(!('truncated' in lines[2]));
  const md = toMarkdown(s);
  assert.ok(md.includes('`before` **1**'));
  assert.ok(md.includes('`+0.2s` **2**'));
  assert.ok(md.includes('| dataLayer pushes dropped (tap buffer full) | 7 |'));
  assert.ok(md.includes('| Events with clipped payloads (200 keys / depth 6) | 1 |'));
  assert.ok(md.includes('| Pre-recording dataLayer entries | 1 (snapshot at panel open; their time is the snapshot time) |'));
});

t('empty session still exports', () => {
  const s = buildSession({ startedAt: 1754812800000, page: 'https://example.kz/', events: [] });
  assert.ok(toMarkdown(s).includes('Nothing captured'));
  assert.equal(toJsonl(s).trim().split('\n').length, 1);
  assert.deepEqual(s.header.capture, { allRequests: false, dropped: 0, truncated: 0 });
  assert.ok(toMarkdown(s).includes('| dataLayer pushes dropped (tap buffer full) | 0 |'));
  assert.ok(toMarkdown(s).includes('| Events with clipped payloads (200 keys / depth 6) | 0 |'));
  assert.ok(!toMarkdown(s).includes('Pre-recording dataLayer entries'));
});

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
