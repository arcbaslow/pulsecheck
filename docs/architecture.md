# Architecture - pulsecheck

MV3 extension, DevTools-panel-first. No background logic beyond what MV3
requires, no state outside the panel except the session buffer.

## Components

```
extension/                             # loads unpacked as-is, no build step
├── manifest.json                      # zero permissions (see below)
├── devtools.html / devtools.js        # registers the panel
├── panel.html / panel.js              # UI + session state (owns everything)
├── parsers.js                         # vendor table + dataLayer message parser
├── plan.js                            # tracking plan reader and check
├── redact.js                          # PII masking, runs before export
├── export.js                          # session.md + session.jsonl
├── compare.js                         # baseline .jsonl vs current session (docs/compare.md)
└── tap.js                             # MAIN world: wraps dataLayer.push
test/run.mjs                           # node test/run.mjs - no deps, no framework
skill/SKILL.md                         # Claude Code analysis skill
```

Plain ES modules, loaded natively by the panel page. No TypeScript and no
bundler in v0.1: a build step buys types at the cost of the "clone and load
unpacked" install, and the panel is ~700 lines. Revisit if the parser table
outgrows what JSDoc can describe.

## Data flow

1. **Network**: `chrome.devtools.network.onRequestFinished` fires per
   request; the event payload is in `request.postData` / the query string,
   both already on the HAR entry - `getContent()` is never called because we
   never read response bodies. Parsers run in the panel, synchronously per
   request; one request may yield N events (GA4/Amplitude batches).
2. **dataLayer**: the panel injects `tap.js` with
   `chrome.devtools.inspectedWindow.eval`, which runs in the inspected page's
   MAIN world and needs no permissions at all. The tap snapshots existing
   entries, then wraps `push` (non-enumerably - page code must not see it).
   The panel drains the tap's buffer every 500 ms; timestamps are taken at
   push time, not at drain time. Re-armed on navigation and once a second,
   because gtm.js replaces `dataLayer.push` with its own after it loads.
   Each drain renews a 60-second fallback recording lease. Pause and panel `pagehide`
   explicitly stop the tap, clear its buffer and cancel scanning. If the panel
   disappears without stopping it, lease expiry does the same at the next timer
   tick or push. Installed wrappers then pass through without recording.
   Resuming an existing tap skips entries accumulated while stopped. If the page
   loaded while paused, resuming injects a fresh tap whose first scan records
   that page's existing dataLayer entries with the resume timestamp.
3. **Consent**: replay defaults, regional alternatives and updates per tap
   in timestamp order. The [main-frame evaluation](https://developer.chrome.com/docs/extensions/reference/api/devtools/inspectedWindow)
   creates an in-memory token per tap installation. Re-arming a surviving
   window preserves it across history changes. A fresh document gets a
   new token even on same-URL reload. Navigation notifications prompt
   re-arming only. No webNavigation permission is requested.
   [DevTools network](https://developer.chrome.com/docs/extensions/reference/api/devtools/network)
   delivers completed HAR entries without a guaranteed initiator document ID.
   For parsed hits the panel sends only the numeric start time to the tap,
   then compares the exact request URL locally against main-frame
   [Resource Timing](https://www.w3.org/TR/resource-timing/) names near that
   instant. Start must be at or after performance.timeOrigin and within
   2 ms of one matching entry (allowing for millisecond timestamp rounding).
   This is correlation, not proof of the initiating frame. Simultaneous
   identical requests can collide. A late completion predating the active
   document, missing tap or timestamp, ambiguous match, clock skew, a full
   timing buffer or an export before the lookup returns can leave consent
   unknown. Timing candidates are discarded. Clear leaves outstanding
   lookups attached to the cleared rows only, never to the next audit. The page can modify MAIN-world evidence.
   See Google's [per-page consent guidance](https://developers.google.com/tag-platform/security/guides/consent)
   and [debugging guide](https://developers.google.com/tag-platform/security/guides/consent-debugging).
4. **Export**: redaction pass -> `session.md` (the artifact you hand to an
   LLM: inventory, mechanical checks, full timeline) + `session.jsonl`
   (contract: docs/dump-format.md), saved via a blob download or copied to
   the clipboard. Nothing is persisted anywhere else.
   URL path segments and paths in `METHOD /path` event names use the previous
   segment as the redaction key: `/pin/123456789` is masked as a secret and
   `/order/87771234567` as a phone number. This trade-off can mask ordinary path
   identifiers while protecting sensitive values.

## Why these choices

- **DevTools panel, not chrome.debugger**: debugger API shows a scary
  banner on every tab and breaks user trust; devtools.network gives bodies
  without extra permissions beyond the devtools page itself.
- **inspectedWindow.eval, not registerContentScripts**: a MAIN-world content
  script needs `scripting` plus host permissions, which is the "read and
  change all your data on all websites" install warning - on a tool whose
  whole pitch is that it does not exfiltrate anything. DevTools eval reaches
  the same world with an empty permissions array. The tap records only under
  a lease renewed by the panel; inactive wrappers remain until page reload.
- **Not webRequest**: MV3 webRequest has no response bodies and request
  bodies are awkward; we need request payloads (that is where events live).
- **Parsers in the panel, declarative**: matchers are data (host/path/query
  signatures), so adding a vendor is a table row + param map, not a code
  path. Custom sGTM domains make host-only matching insufficient - GA4 is
  detected by query signature (`v=2` + `tid=G-...`) on any host.
- **Session state lives in the panel**: closing DevTools ends the session.
  That is a feature - the tool is a recorder you consciously run, not
  surveillance that is always on.

## Permissions budget

`manifest.json` declares `devtools_page` and **no `permissions` array at
all** - not `scripting`, not `activeTab`, not `downloads`, not `storage`.
Chrome shows no install warning. Downloads go through a blob URL and an
`<a download>`; injection goes through DevTools eval. Every permission
addition needs a written reason in the PR, and "it was easier" is not one.

## Failure policy

Capture must never break the page. Parser exceptions are caught per event,
logged to the panel's own error strip, and the raw request is kept as
`vendor: "unparsed"` - losing decode is acceptable, losing the record is not.
