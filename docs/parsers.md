# Vendor parsers - spec

Parsers are declarative: a matcher (host/path/query signature) plus a param
map. Adding a vendor must not require touching capture code. Do not chase
Omnibug's vendor count - focus on formats observed in audits.

## Interface

```ts
interface Parser {
  id: string;                            // "ga4", "meta", ...
  match(req: CapturedRequest): boolean;  // cheap, no body access
  extract(req: CapturedRequest): ParsedEvent[];  // may read body; N events per request
}
```

Order matters: specific vendors first, `generic` last, `unparsed` fallback
is not a parser (emitted when extract throws, or a specific match decodes nothing).

## v0.1 vendors

### ga4
- Match: path `/g/collect`, `/mp/collect` or `/debug/mp/collect` on any host (sGTM custom
  domains!), OR query has `v=2` AND `tid=G-*`. Also `region1.google-analytics.com`
  style regional endpoints.
- Extract: query params + body lines (batch: each body line = one event,
  `en` = event name, `ep.*`/`epn.*` = params, `up.*` = user props). Keep
  `tid`, `cid`, `sid` in params - the skill needs them for stream/dedup
  checks. Flag `_dbg` presence.
- Measurement Protocol POST JSON with `events[]`: one event per entry, named
  by `name`, carrying its `params`. `tid` comes from query `measurement_id`
  or `firebase_app_id`; body `client_id`, `app_instance_id`, `user_id` and
  `timestamp_micros` are retained when present. Body `consent` is kept in
  params as the hit's own claim, separate from stamped page consent.
  `/debug/mp/collect` sets `debug_mode:true`. Never copy `api_secret` into
  params; the request URL is retained and its secret is redacted on export.
  A GA4 POST that parses as JSON must be an object with a nonempty `events`
  array of objects. When present, `name` must be a string and `params` an
  object. Missing event names use `(no event name)`. Any other
  JSON envelope yields one `unparsed` record with `raw` redacted at export.
  A body that starts as JSON but does not parse is also `unparsed`.
  Only other bodies use the form-line batch path.

### meta
- Match: host `facebook.com` or `connect.facebook.net`, path `/tr`
  (pixel GET/POST); note CAPI-gateway custom domains match by query
  signature `id=<15-16 digit>` + `ev=`.
- Extract: `ev` = event, `cd[*]` = custom data, `id` = pixel id, `eid` =
  event_id (dedup key - critical for CAPI audits).

### metrica
- Match: host `mc.yandex.ru` (also `mc.webvisor.org`), paths `/watch/<id>`,
  `/webvisor/<id>` and `/clmap/<id>`.
- Recording endpoints: `/webvisor/` yields `webvisor`, `/clmap/` yields
  `clickmap`. Keep only `counter`; do not decode or retain recording bodies.
- Extract: counter id from path; `page-url`; goals from
  `site-info`/`params` JSON when present; browser-info parsed only for
  event type flags (hit vs goal vs webvisor chunk - webvisor chunks are
  counted, not decoded).
- Naming: Metrica fires several hits per pageview and names none of them.
  Take the leading browser-info type flag and emit it verbatim -
  `hit_pv`, `hit_pa`, `hit_nb` - rather than translating Yandex's
  semantics into ours. Collapsing them all to `hit` makes every pair look
  like a duplicate. `nohit=1` means Metrica is explicitly not counting the
  request: name it `nohit`, never `hit`.
- Redirect: `/watch/<id>` can answer with a redirect to `/watch/<id>/1` on the
  same host. The panel keeps the first request and skips the redirect target.

### amplitude
- Match: amplitude.com or its subdomains (api2, api.eu, api.lab), path
  `/2/httpapi` or `/batch`; proxied setups match by body signature
  (`api_key` + `events[]`).
- Extract: each `events[]` item = one line; `event_type`,
  `event_properties`, `user_properties` keys only (values pass through
  redaction), `device_id`/`user_id` masked by redaction, `insert_id`
  kept (dedup key).

### tiktok
- Match: host `analytics.tiktok.com`, path `/api/v2/pixel/track` or
  `/api/v2/pixel/events`; the script `/i18n/pixel/events.js` is not a hit; body `event` + `pixel_code`.
- Extract: `event`, `properties`, `pixel_code`, `event_id` (dedup).

### gads
- Match: `/pagead/conversion/<id>`, `/pagead/viewthroughconversion/<id>`
  or `/pagead/1p-conversion/<id>` on googleadservices.com, doubleclick.net
  and google.* hosts (including subdomains and regional TLDs).
- Extract: event named by path (`conversion`, `viewthroughconversion`,
  `1p_conversion`), numeric conversion id in `params.id`, all query params
  preserved. `label` present means a conversion action; absent means
  remarketing or sync. Do not infer intent from `viewthroughconversion` alone.
- The `1p-conversion` host has not been verified against a live capture;
  www.google.com and regional Google hosts are expected, matched by path.

### floodlight
- Match: any doubleclick.net host whose path carries `/activityi`,
  `/activityj` or `/ddm/activity/` (`<n>.fls.`, `ad.` and `td.` hosts; the
  `td.doubleclick.net/td/fls/rul/` shape is not verified against a live capture).
- Extract: semicolon-delimited path params after the activity word, decoded
  like form params; normal query params override them. Event is `type/cat`,
  whichever exists, or `activity`. Keep advertiser id `src`, `ord`, `qty`,
  `cost`, custom `uN` variables and all other params. `ord` is an order id
  only when `qty` or `cost` exists; otherwise it is a cache buster.

### mixpanel
- Match: `mixpanel.com` hosts with path `/track`, `/engage`, `/groups` or
  `/record`; on any other host, a `data` payload whose rows carry
  `properties.token`, or `$token` with `$distinct_id` or `$group_key`.
- Extract: `data` is JSON or base64 JSON, one object or a batch, in a form
  body or in the query. Events keep their name and properties; `token` becomes
  `project_token`. Profile and group updates are `(profile $set)`,
  `(group $set)` and so on. `/record` is `(session_recording)`, not decoded.
- Source: `mixpanel-browser` 2.88.0, by reading it and by running it in Chromium.

### linkedin
- Match: `px.ads.linkedin.com/collect`, without `cookiesTest` or `liSync`.
  Those mark the redirect steps of a request already listed.
- Extract: `conversion` with a `conversionId`, else `page_visit`. All query
  params are kept: `pid` partner id, `eventId` dedup key, `oid` order id.
- Source: [conversion tracking](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/conversion-tracking)
  and [deduplication](https://learn.microsoft.com/en-us/linkedin/marketing/conversions/deduplication)
  document the image pixel. The script's `v=2&fmt=js` request and the redirect
  chain match the live script (31 December 2026) and [a published capture](https://jacobfilipp.com/solving-conversion-tracking-problems-on-linkedin-ads/).

- Not listed: the script also POSTs gzipped website signals to `/wa/` (page visits,
  clicks and a hashed-email field, `hem`). The body cannot be read synchronously.

### msads
- Match: `bat.bing.com` or `bat.bing.net`, path `/action/<n>`, or `/actionp/<n>` for consent
  commands.
- Extract: `pageLoad`, or the `ea` action of a `custom` event, `(custom)` without
  one. `ti` is the tag id; `gv`/`gc` revenue and currency.
- Source: [UET parameters](https://learn.microsoft.com/en-us/advertising/msa-help/hlp_ba_conc_uet_parameters_table).
  `bat.bing.net`, `/actionp/`, `event_id` and the hashed `pid` come from running the
  live `bat.js` (31 December 2026). `asc` is the tag's own consent state.

### topmailru
- Match: `top-fwz1.mail.ru`, path `/tracker` or `/counter`. One counter serves
  Top.Mail.Ru, MyTracker and the VK Ads pixel. `/counter2` is a redirect target
  and is skipped.
- Extract: `/counter` is `page_view`. On `/tracker`, `e=RG:<value>/<goal>` is
  the goal, with `value` when present; any other `e` is shown verbatim.
  Parameters are split on both `;` and `&`.
- Source: the `RG` format is in the [VK Ads offline events help](https://ads.vk.ru/en/help/general/sites/offline_events).
  `/counter`, `params`, `pid`, `userid` and the per-hit timing params come from
  running the live `code.js` (31 December 2026). `/counter2` rests on published
  captures only. `RT/load` is the script's page timing hit.

### clarity
- Match: POST to `/collect` on a `clarity.ms` host.
- Extract: `(session_recording)` per upload with project id, sequence and page.
  A plain upload also yields its custom events by name and custom tags as
  `(set)`. Playback is never retained. Most uploads are gzipped: they give
  `decoded:false` and their custom events are not visible.
- Source: `clarity-js` 0.8.78, by reading it and by running it in Chromium. The
  `/collect` path is set by Microsoft's hosted loader and rests on a published capture.

### generic (last)
- Match: POST with JSON body containing any of `event`, `event_name`,
  `event_type`, `en`, `e` at top level or in an `events[]` array; or GET
  whose query contains `event=`; or a collector-shaped path
  (`/collect`, `/track`, `/event(s)`, `/hit`, `/beacon`, `/log`) carrying a
  JSON payload in the body or in a `data`/`payload`/`json` query param.
- The payload requirement is the noise filter: `/api/events?page=2` is a
  listing endpoint and stays out, `/api/collect/open?data={...}` is a
  first-party event stream and comes in.
- Extract: best-effort name + flat params, `vendor:"generic"`, host kept in
  params. When the payload carries no name key, fall back to the last path
  segment (`/api/collect/open` -> `open`). Purpose: nothing event-shaped is
  lost, ever - home-grown first-party collectors are the usual blind spot,
  and they are the ones most likely to be shipping raw identifiers.

## Fixtures and tests

Cases live inline in `test/run.mjs`, grouped by `console.log` headings,
using synthetic requests and sanitised live captures. There are no fixture
files and tests use no live network. When a vendor changes wire format,
add a case alongside existing cases so old formats stay supported.

## Out of scope v0.1

Adobe Analytics, Tealium, Segment, Matomo. The older VK retargeting pixel
(`VK.Retargeting`) is documented only as a JavaScript API, so its request needs
a real capture before a parser is written.
