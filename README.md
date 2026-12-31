<p align="center">
  <img src="assets/hero.jpg" alt="Pulsecheck: a doctor robot listens to a browser window with a stethoscope while a paper tape of heartbeat blips runs out, read by one robot with a magnifier and logged by another." width="100%">
</p>

# Pulsecheck

[![Test](https://github.com/arcbaslow/pulsecheck/actions/workflows/test.yml/badge.svg)](https://github.com/arcbaslow/pulsecheck/actions/workflows/test.yml)

Pulsecheck is a Chrome DevTools extension for recording tracking sessions. It
puts network hits, `dataLayer` pushes and consent changes in one timeline, then
exports the session as Markdown or JSONL.

The Markdown file is the main output. It contains enough context to review the
session by hand or give it to an LLM: scenario, vendors, checks, parameters and
the full event order.

[Install](#install) | [How a recording works](#how-a-recording-works) | [Output](#output) | [Privacy](#privacy) | [Where it fits](#where-it-fits)

![Pulsecheck recording a session](store/01-session-1280x800.png)

## Install

Install [Pulsecheck from the Chrome Web Store](https://chromewebstore.google.com/detail/pulsecheck-tracking-audit/fcdnmpffnfcbfhkokkfnilicjbpjdmnp),
then open DevTools on a normal website and select **Pulsecheck**. The tab may
be behind `»`.

### Load unpacked for development

There is no build step. Clone the repository, or download and extract the
[current source](https://github.com/arcbaslow/pulsecheck/archive/refs/heads/main.zip).

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the `extension/` directory.
4. Open DevTools on a normal website and select **Pulsecheck**. The tab may be
   behind `»`.

If DevTools was open when the extension was installed or reloaded, close and
reopen it. DevTools extensions do not run on `chrome://` pages, the New Tab page
or the Chrome Web Store.

The manifest requests no extension permissions.

## Use

1. Open the panel before starting the flow you want to test.
2. Enter a short scenario name, such as `checkout with a promo code`.
3. Walk through the flow.
4. Watch the pulse strip and live checks, then inspect or filter the recorded events.
5. Save the Markdown file, copy it, or export JSONL.
6. To check a release, select **Compare** and load a `.jsonl` saved earlier. The panel lists missing, added and changed events and parameters.

To hold the session to a tracking plan, select **Check against a plan** and load
a JSON or CSV file. See [`docs/tracking-plan.md`](docs/tracking-plan.md).

The pulse strip draws every event on one time axis, with page loads and
findings marked; hover a bar for details or click it to open the row. Live
checks count duplicates, consent issues and masked fields as you record; the
consent count includes hits sent before the page's consent default and leaves
out cookieless pings that Consent Mode allows. Click a check to see the rows behind it; the expanded row says
what was found and why it matters.

Recording starts when the panel opens and ends when DevTools closes. Optional
**API context** adds the method, host, path, status and MIME type for non-static
site requests. It excludes request bodies and query strings. Context rows are
not counted as tracking events or duplicates.

![Expanded event details](store/02-event-1280x800.png)

## How a recording works

```mermaid
flowchart LR
  A["Network hits<br/>fetch, XHR, sendBeacon, pixels"] --> P["Vendor parsers<br/>or generic fallback"]
  B["dataLayer and<br/>digitalData pushes"] --> T
  B --> C["Consent Mode commands<br/>split out of pushes"]
  C --> T
  P --> T["Timeline<br/>sorted by send time"]
  T --> R["Consent replay,<br/>then redaction"]
  R --> M["session .md"]
  R --> J["session .jsonl"]
  classDef step fill:#e8f5f0,stroke:#1D9E75,color:#17202a
  class A,B,C,P,T,R,M,J step
```

Both exports are built from the same redacted event list, so they hold the same events in the same order.

## Captured data

- Network requests sent with fetch, XHR, `sendBeacon` or pixels.
- GA4, including batched hits, regional endpoints and custom-domain sGTM.
- Meta Pixel, Yandex Metrica, Amplitude, TikTok, Google Ads conversion and Floodlight.
- Event-shaped first-party collectors through a generic fallback.
- Existing and new `dataLayer` pushes, including custom names containing
  `dataLayer`, plus `digitalData`.
- Google Consent Mode defaults and updates.
- Page changes during the session.

Unknown event-shaped traffic is kept as `generic`. If a matched parser throws,
the request is kept as `unparsed` rather than discarded.

## Output

`pulsecheck-<host>-<date>.md` contains:

- session metadata and scenario notes;
- event counts by vendor;
- top event names;
- duplicate, consent and sensitive-field checks; and
- the complete timeline, split by page and numbered for citation.

`pulsecheck-<host>-<date>.jsonl` contains the same session as schema v1: one
header followed by one JSON object per event. See
[`docs/dump-format.md`](docs/dump-format.md).

The repository includes an anonymized
[`sample session`](examples/sample-session.md) generated by the same exporter.

The export is sorted by send time before consent is replayed and sequence
numbers are assigned. File order, timestamp order and sequence order therefore
match.

![Markdown session export](store/03-export-1280x800.png)

## Privacy

- No backend, account, telemetry or extension-owned network requests.
- No host, storage, download, `webRequest` or debugger permission.
- Redaction runs before any export is created.
- A session or tracking plan you load is read in the panel, kept in memory until
  you remove it or close DevTools, and not sent anywhere.
- Detected emails, phone numbers and IP addresses are masked, along with
  structured fields for personal names, street addresses, postal codes,
  birth dates, hashed contact details, national IDs and user/device identifiers.
- Structured credential and payment-secret fields are replaced completely.
- Measurement and deduplication keys such as `tid`, `cid`, `sid`, `eid`,
  `event_id` and `insert_id` are preserved because the audit needs them.

JSON and form-encoded request bodies are decoded before key-based masking. For
arbitrary unstructured strings, Pulsecheck masks email and phone shapes but does
not guess whether every long number is an identifier. Review exported alpha
sessions before sharing them.

See the full [`privacy policy`](PRIVACY.md).

## Analysis skill

[`skill/SKILL.md`](skill/SKILL.md) describes the companion analysis workflow. It
turns a Pulsecheck dump into an audit report and, when a tracking plan is
provided, compares observed events and parameters with the plan. The panel's own
plan check covers the same ground while you record.

## Where it fits

```mermaid
flowchart LR
  A["Figma design"] -- "figma-taxonomy-gen" --> B["Tracking plan"]
  B --> C["GTM container"]
  C --> D["Live site"]
  D -- "pulsecheck" --> E["Recorded session"]
  E -- "analysis skill" --> F["Coverage vs plan"]
  B -.-> F
  classDef here fill:#e8f5f0,stroke:#1D9E75,color:#17202a
  class E here
```

Each tool works on its own inputs and runs without the others. Give the analysis skill a plan from [figma-taxonomy-gen](https://github.com/arcbaslow/figma-taxonomy-gen) or a Markdown plan, and it reports planned events not seen in the session and seen events missing from the plan.

## Development

The extension is plain JavaScript with native ES modules. There are no runtime
dependencies and no persistent session state.

```text
extension/
├── manifest.json
├── devtools.html / devtools.js
├── panel.html / panel.js
├── parsers.js
├── plan.js
├── tap.js
├── redact.js
├── export.js
└── compare.js
test/run.mjs
skill/SKILL.md
tools/demo/         # synthetic session for UI checks and store screenshots
```

Run the test suite:

```sh
npm test
```

Run the panel in a normal browser tab with a synthetic checkout session
(`chrome.devtools` is mocked; the extension never loads the demo files):

```sh
node tools/demo/server.mjs
```

Then open `http://localhost:8480/panel.html`, or `/__demo/store.html?shot=1`
to `3` for the store screenshot frames.

Validate the store package inputs:

```sh
npm run validate:store
```

The test suite covers parsers, sanitized live captures, the
data-layer tap, redaction, consent replay, duplicate detection, session
comparison, the plan check and the export formats. `node test/panel.mjs` runs the
panel itself in headless Chrome.

Further documentation:

- [`docs/architecture.md`](docs/architecture.md)
- [`docs/dump-format.md`](docs/dump-format.md)
- [`docs/compare.md`](docs/compare.md)
- [`docs/parsers.md`](docs/parsers.md)
- [`docs/tracking-plan.md`](docs/tracking-plan.md)
- [`docs/codebase-analysis.md`](docs/codebase-analysis.md)
- [`docs/competitive-analysis.md`](docs/competitive-analysis.md)
- [`STORE_SUBMISSION.md`](STORE_SUBMISSION.md)

## License

MIT. See [`LICENSE`](LICENSE).

Built by [Good Labs](https://goodlabs.kz).
