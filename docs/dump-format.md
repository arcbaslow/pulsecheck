# Dump format - session.jsonl (schema v1)

The export format is a contract. tracking-plan-lint and the analysis skill
depend on it. Breaking changes bump `schema` and get a migration note here.

## Migrations

**Unreleased, hits before the consent default.** Schema stays `1`. The
optional `beforeConsentDefault` event field and `checks.early` are additive.

**2026-10-29, capture metadata and checks.** Schema stays `1`. Optional
`historical` and `truncated` event flags and `capture.dropped` /
`capture.truncated` counters are additive; absent counters mean zero.
Vendor names now include `gads` and `floodlight`. Companion checks expose
`checks.consent` observations and duplicate `kind`; consumers of earlier
companion checks should switch to these fields. Checks are returned by
`buildSession`, not written into JSONL event lines.

**2026-08-10, `tool` renamed.** The project was renamed from `signal-tap` to
`pulsecheck` before any dump left the machine, so `tool` now reads
`"pulsecheck"` and export filenames are `pulsecheck-<host>-<date>.*`.
`schema` stays `1` - no field changed shape. Readers that key on `tool` must
accept `"signal-tap"` as an alias: dumps taken during the pre-rename alpha
are still valid v1 and still worth analysing.

## File layout

JSONL: one JSON object per line. Line 1 is the session header; every
subsequent line is an event.

Order = send time. The panel appends events as they arrive, but dataLayer
pushes surface in drain batches, so arrival order is not send order. Export
sorts by `ts` (arrival order breaks ties), replays consent over the sorted
timeline, and assigns `seq` last. File order, time order and `seq` order are
therefore always identical, in both outputs. `seq` is what findings cite.

Consent replay uses capture-only document tokens. Updates override defaults
within one document, including SPA routes. Fresh documents start unknown
even when reloading the same URL. Network matches require a unique matching
resource name and start time in the inspected document (see [capture
limits](architecture.md)). Missing evidence leaves the stamp absent and
produces no inferred warning. Absence does not establish a grant. Original
commands and hit signals such as gcs remain subject to normal redaction.
Schema 1 is unchanged. Tokens and timing candidates are never exported.
Page labels alone cannot reconstruct consent from an older dump.

## Session header (line 1)

```json
{"type":"session","schema":1,"tool":"pulsecheck","version":"0.2.1",
 "startedAt":1754812800000,"page":"https://example.kz/loan",
 "userAgent":"...","notes":"","capture":{"allRequests":false,"dropped":0,"truncated":0}}
```

## Event lines

```json
{"type":"event","seq":42,"ts":1754812803217,
 "source":"network","transport":"fetch",
 "vendor":"ga4","event":"add_to_cart",
 "params":{"currency":"KZT","value":125000,"tid":"G-XXXX"},
 "url":"https://sgtm.example.kz/g/collect?v=2&...",
 "page":"https://example.kz/loan",
 "consent":{"ad_storage":"denied","analytics_storage":"granted"},
 "redacted":false}
```

| Field | Type | Notes |
|---|---|---|
| `seq` | int | monotonic per session, gap-free, assigned at export in `ts` order |
| `ts` | int | epoch ms, taken at send (push time for dataLayer, request start for network); historical entries use snapshot time |
| `source` | enum | `network` \| `datalayer` \| `consent` |
| `transport` | enum? | network only: `fetch` \| `xhr` \| `beacon` \| `pixel` \| `other` |
| `vendor` | string | `ga4`, `gads`, `floodlight`, `meta`, `metrica`, `amplitude`, `tiktok`, `generic`, `unparsed`, `datalayer`, `consent`, `request` |
| `event` | string | vendor event name; dataLayer: value of `event` key or `(message)`; inline patterns are masked, and `METHOD /path` names also use URL path-segment rules |
| `params` | object | flat-ish decoded params; vendor-native keys, not normalized |
| `url` | string? | network only: context rows keep origin and path only; parsed hits can retain query and body parameters |
| `page` | string | for network rows, the last inspected page observed by completion, which may differ from the initiator. For tap rows, the page at observation. Redacted like `url` and the session header's `page` |
| `consent` | object? | observed GCM state before this event in the matched document |
| `redacted` | bool | true if the redaction pass masked anything in this line |
| `raw` | string? | only for `vendor:"unparsed"` - body redacted before the 4 KB clip (4,096 characters) |
| `regionDependentConsent` | string[]? | Consent keys whose effective default depends on an unknown region. These keys are omitted from `consent`. |
| `beforeConsentDefault` | object? | `{key, seq, gap, regionDependent?}`: the hit left `gap` ms before the event at `seq` set a default denying `key`. `regionDependent:true` if only some regions are denied. See [the rule](#hits-before-the-consent-default) |
| `historical` | true? | pre-recording dataLayer entry, snapshotted at panel open; timeline displays `before`, consent commands still apply to later events |
| `truncated` | true? | tap clipped payload at 200 keys/items or depth 6; omitted unless set |

Positional `gtag('set', 'user_id', 'crm-42')` commands arrive as arrays or
arguments objects. Both yield `event:"gtag_set"` with the supplied key in
`params`, for example `{"user_id":"c*****"}` after masking.

`capture.dropped` counts dataLayer pushes lost when the tap's 5000-entry
buffer filled. Each drain reports losses since the preceding drain and
resets its counter; the panel accumulates them until Clear.
`capture.truncated` counts exported events with `truncated:true`. Both
counters are always shown in Markdown, including zero. When historical
entries exist, meta also gives their count and explains snapshot timestamps.

## Batch expansion

One network request carrying N events (GA4 `/g/collect` body lines,
GA4 Measurement Protocol JSON `events[]`, Amplitude `events[]`) becomes N event lines sharing `url` and `ts`,
with consecutive `seq`. The skill counts events, not requests.

## vendor: "request" - context, not measurement

**API context** is off by default. When there are no context rows, check
`capture.allRequests` in JSONL or “Site requests (non-tracking)” in Markdown.
Report “capture off” if disabled, “capture state unknown” if unspecified,
or “capture enabled; no context row observed” if enabled. The setting at
export does not establish coverage throughout the session.

For unrecognised calls that pass the static URL and response MIME filters,
`event` gives the method and path, `params` gives host, status and MIME,
and the row includes transport and request start time. The URL omits the
query, and the body is absent. Exclude these rows from measurement inventory
and duplicate checks.

For example, “POST /form (204) started 200 ms before the pixel request”
describes the sequence. The same row could represent POSTs with different
queries and bodies. Establishing what the POST contained, where a pixel
identifier came from, or whether anyone forwarded, matched, stored or
processed it requires independent evidence, such as a correlated application
trace covering the claimed operation.

## Redaction

Runs before export, never after. Masks detected emails, phone numbers, IP
addresses and values under recognised personal-identifier, person-name and
national-id keys in `params`, including JSON and form-encoded bodies.
Request URLs, page URLs (including the session header) and absolute HTTP(S)
URL-valued parameters receive authority, query, path and fragment checks.
Path segments use the previous segment as their key (address and birth-date
words are not keys there, since they are ordinary catalogue paths), and a segment packed
with `;`-separated `key=value` pairs (Floodlight) is redacted pair by pair
under its own keys; this also applies to
paths in `METHOD /path` event names. Generic `_path` and fallback event names
use the masked request path. Every event name receives inline pattern
detection, but is not treated as a person-name value.

GA4 `ep.`, `epn.`, `up.`, `upn.` and parsed `user.` keys and Meta `cd[...]`
use the field name inside the namespace. Scalar array entries inherit their
field's key. Identifier rules include hashed contacts, street addresses,
postal codes and birth dates. A bare `name` on a record of a `products`, `items`, `impressions`,
`promotions`, `contents` or `line_items` list is a product name and is kept.
Order ids (`transaction_id`, `order_id`, `orderid`, `oid`, `ord`, `invoice_id`)
and version fields only trigger phone detection with a leading `+`.

IP detection applies to whole trimmed addresses (including bracketed IPv6)
or values under IP-like keys (`ip`, `ip_address`, `client_ip`, `remote_addr`,
`x-forwarded-for`, `uip`, `_uip`), excluding `uafvl`, `uapv` and keys containing
`version` (`conversion` keys are not version keys). URL hosts detected as IP addresses or phone numbers become
`redacted.invalid`. The panel retains up to 64 KB of each parser-error `raw`
body. Redaction decodes JSON and forms and applies inline detection before
the 4,096-character export clip. If a JSON body with keys cannot be decoded, the
export replaces it with `[redacted]`. Multipart bodies are masked part by part under each part's `name`.
Standalone URL strings do not receive URL-aware handling in `raw`.

Masking sets `redacted:true` on affected event lines. Detected PII locations
are themselves an audit finding; PII in a URL is always high severity.
Shape-preserving masks (`d***@***.com`, `+7*******42`) retain evidence of a leak.

Named credential and payment-secret fields are replaced with `[redacted]`
rather than shape-preserving masks.
Client ids and other audit identifiers are retained deliberately, but keep-listed
strings still decode embedded JSON and forms and mask emails and
plus-prefixed phones (never bare numeric ids).
URL userinfo is cleared structurally, including encoded usernames. Nested
URL decoding is bounded at three levels. Consent replay stamps only valid
Consent Mode storage/user-data/personalization keys with granted/denied,
numeric `wait_for_update` and legacy update metadata; extra command fields
stay in the command's own params and are redacted there. Stamped consent
also passes through redaction. Detection
is incomplete; review exports before sharing. Scenario notes and the
user-agent string are not redacted.

## session.md (companion, human- and LLM-facing)

Exported alongside the JSONL and generated from the same redacted events:
session meta, automatic checks, vendor inventory, top events, redaction
information, then the full timeline with every parameter, split by page.

`checks.dupes` entries carry `key`, `a`/`b` (seq), `gap` (ms) and `kind`:
`order_id` (same vendor, stream, event and order id anywhere in the session),
`dedup_key` (same vendor, stream and browser dedup key anywhere; the event name is part of the key for Meta and TikTok, not for Amplitude), or `payload`
(same vendor, stream, event and stable payload within 2s).
Order ids are GA4/dataLayer `transaction_id`, Ads `oid` within one conversion `label` and Floodlight `ord`
only with `qty` or `cost`. Browser dedup keys are Meta `eid`, Amplitude
`insert_id` and TikTok `event_id`. Payload comparison sorts object keys and
omits top-level keys starting with `_`, plus `sct`, `seg`, `ts`, `random`,
`rqm`, `r`, `num`, `timestamp`, `time`, `event_time`, dedup keys, `message_id`
and non-sales Floodlight `ord`. Checks compare events before redaction;
displayed keys are redacted. One suspect per repeated event, with order id
taking priority over dedup key, then payload. Context rows and `unparsed` records are excluded.

`checks.consent` entries are `{seq, vendor, event, key, kind, gcs}` (`gcs`
optional). GA4 answers to analytics_storage; Ads, Floodlight, Meta, TikTok
and the GA4 `(google_ads_sync)` ping answer to ad_storage. Under denied:
`cookieless` = Google hit's gcs agrees (expected), `mismatch` = it claims
granted, `unsigned` = missing or undecodable gcs, `ungated` = Meta/TikTok
not gated by Consent Mode. Decode `G1ab` as ad_storage=a, analytics_storage=b,
0 denied / 1 granted. The Markdown headline counts `mismatch`, `unsigned` and
`ungated` together and reports `cookieless` separately. All four kinds remain
in `checks.consent`. These are observations; legal interpretation belongs
to the analysis skill. Metrica and Amplitude are outside Consent Mode and
are judged by the skill from the timeline. Other checks report masked PII
locations and unparsed/generic counts.

### Hits before the consent default

`checks.early` entries are `{seq, vendor, event, key, defaultSeq, gap,
regionDependent, gcs}`. Google requires the default
[before any command that sends measurement data](https://developers.google.com/tag-platform/security/guides/consent).
A hit is reported only when all of these hold:

- the first consent command its document gave for the storage it answers to is
  a `default` recorded live, at least 2 ms after the hit started;
- that default denies the storage, everywhere or in some regions; and
- the hit's own `gcs` does not already say denied.

No default, a granted default, an unmatched document and a default recovered
from the pre-recording snapshot (its real time is unknown) produce no finding.
Neither does a document with a gap in its record from Clear, a pause or
dropped pushes, because an earlier default may be missing. Markdown says
`not checked` when no default was captured while recording. Region-dependent
hits are listed but left out of the headline count.

This is the file you hand to an LLM, and it is the primary v0.1 output: it
is self-contained, so a dump is legible and analysable without any tooling.
The skill regenerates a richer analysis on top of it. The JSONL stays the
machine contract for tracking-plan-lint.

Regional default commands retain their scopes in redacted timeline parameters. For each key, a missing global fallback or disagreeing regional and fallback values leave the effective state indeterminate. An explicit update resolves the keys it sets. Live checks and Markdown report affected hits separately from denied-storage observations (`checks.regionDependent`). The hit signal, URL, timezone and locale do not establish the effective region. See [Google’s region-specific behavior](https://developers.google.com/tag-platform/security/guides/consent#region-specific_behavior).
