# Changelog

Pulsecheck is now available on the
[Chrome Web Store](https://chromewebstore.google.com/detail/pulsecheck-tracking-audit/fcdnmpffnfcbfhkokkfnilicjbpjdmnp).

## 0.3.0 - Unreleased

- Flag hits sent before the page set a consent default that denies the storage they answer to. The panel counts them in Consent issues with a link to the default; Markdown has its own check line and JSONL a `beforeConsentDefault` field. Sites that never set a default are not flagged.
- Offer Undo for 60 seconds after Clear. Undo puts the cleared session back and keeps what was recorded since. A double-click on Clear counts once.
- Compare the current session with a saved .jsonl: missing, added and changed events and parameters, updated while recording, with a redacted Markdown export. Unsupported schema versions and damaged files are rejected with the reason. See `docs/compare.md`.
- Keep the shape of email and phone masks when an already exported value is redacted again.
- Check the session against a tracking plan in JSON or CSV: planned events not seen, unplanned names, missing properties, wrong types and disallowed values, updated while recording, with a redacted Markdown export. See `docs/tracking-plan.md`.
- Restyle the panel and the popup with the Material 3 colours, shapes and type scale that Chrome DevTools uses, in light and dark: pill buttons, filter chips, a segmented payload switch, sentence-case column headers and 12px text. Rows are 24px instead of 26px.
- Lighten the consent, Meta and Amplitude colours in the dark theme, raise the contrast of secondary text and show pressed buttons in forced-colours mode.
- Stop the vendor chips from being cut off below 860px when the event list is long.
- Keep the event name in view when a Go to link opens a row taller than the list.

## 0.2.2 - 2026-12-29

- Fit the panel to narrow DevTools docks: below 860px the table has three columns, the Check text moves to a second line and wraps, and an expanded row stacks the reason above the JSON. The page and the event list do not scroll sideways from 360px up; vendor chips stay on one line and scroll inside their band.
- Keep the toolbar on one row from 960px; below 640px the record button shows the dot and timer only. Hide the bar-height legend below 860px.
- Name the masked fields in the masked-field finding and its reason, and add a Captured / As exported switch above the JSON that tints the lines the export changes.
- Draw vendor chips neutral when on and add each vendor's event count.
- Add a Go to link from a consent finding to the consent command that denied the storage.
- Show the event name and, for unparsed records, the raw body in the expanded JSON and in Copy redacted JSON.
- Keep the API context confirmation inside the panel below 640px.
- Keep filtering fast in long sessions: at 5,000 events a filter keystroke reaches the screen in about 20 ms instead of about 190 ms, and the slowest one in about 30 ms instead of about 830 ms. Rows stay in place and are hidden, so expanded rows stay open while you filter. `node tools/bench-filter.mjs` repeats the measurement.
- Mask multipart form bodies part by part under each part's name, in parameters and in unparsed `raw` bodies.
- Replay consent per page load: a fresh document no longer inherits consent commands from the previous one, and single-page route changes keep them. A network hit gets a consent state only when it matches one main-frame resource entry by URL and start time; otherwise its consent is left unknown and raises no finding.
- Keep the early `dataLayer` pushes, including the consent default, of a page loaded after Clear.
- Count a Metrica hit once when `/watch/<id>` redirects to `/watch/<id>/1`; both steps were listed and flagged as duplicates.
- Leave out CORS preflights and TikTok's `events.js` script, which were listed as hits.
- Say in the timeline that network page labels show the last inspected page seen when the request completed, which may not be the page that sent it.

## 0.2.1 - 2026-12-18

- Mask GA4 and Meta fields by their bare keys, including values in arrays, positional gtag set commands and JSON or forms inside retained fields.
- Mask hashed contact fields, street addresses, postal codes and dates of birth. Apply URL path masking to generic collector paths and fallback event names.
- Keep invalid GA4 Measurement Protocol envelopes as unparsed records. Hold up to 64 KB of a fallback body, redact it before clipping the export to 4,096 characters, and replace a JSON body that cannot be decoded with `[redacted]`.
- Keep ecommerce product names readable and stop treating order ids and software versions as phone numbers unless they start with a plus sign.
- Count expected cookieless pings separately from consent observations in Markdown, and leave unparsed records out of the duplicate check.
- Report consent as region-dependent when regional defaults leave the effective value unknown.
- Clear starts a new audit: only requests and pushes that started after it are kept.
- Keep page-supplied text on one line in Markdown and size inline code delimiters to fit the content.

## 0.2.0 - 2026-11-05

Panel redesign.

- Redraw the panel white first, with Google blue for actions and selection and semantic colours only for findings; follow the DevTools dark theme.
- Add a session pulse strip: every event as a bar on one time axis, page boundaries marked, findings flagged under the axis; hover for details, click to open the row.
- Run the duplicate, consent and masked-field checks live, each clickable to show the rows behind it, with a plain-language reason in the expanded row. The live consent count leaves out cookieless pings that Consent Mode allows; the export still lists every consent observation.
- Keep rows in send order and grouped by page, add a Check column, Go to links between duplicate pairs, Copy redacted JSON in the expanded row, and an inline confirmation for API context instead of a browser dialog.
- Restyle the toolbar popup and regenerate the store screenshots from a scripted demo session (`tools/demo/`).

- Decode GA4 Measurement Protocol JSON, Google Ads conversion requests and Floodlight activity tags.
- Classify consent observations by the hit's gcs claim and page state; exclude vendors outside Google Consent Mode.
- Detect duplicate suspects by order ids, browser dedup keys and stable payloads before redaction.
- Mark pre-recording dataLayer snapshots and report tap buffer losses and clipped payloads in exports.
- Filter stamped consent, scan keep-listed identifiers for emails and plus-prefixed phones, clear URL userinfo, bound nested URL decoding and redact Floodlight path pairs by key.
- Tighten Amplitude host matching, count Metrica recording endpoints, keep requests a parser matched but could not decode as unparsed records, and reorder the Markdown export around the checks.
- Mask Meta advanced matching fields (`ud[...]` and `udff[...]`) and `phone_number`, `email_address` and `external_id` keys in exports.

- Redact page URLs, URL-valued parameters, URL paths and fragments, event names and API secrets in exports; limit IP masking to whole addresses or IP-like keys, excluding version fields; clarify redaction limits and deliberate exceptions.
- Stop page-side recording and clear its buffer on pause, panel close or expiry of a 60-second fallback recording lease.

## 0.1.1 - 2026-09-05

Chrome Web Store preparation.

- Keep optional API context to method, host, path, status and MIME type; request
  bodies and query strings are excluded.
- Remove named credential and payment-secret fields before export.
- Add keyboard access to expandable event rows.
- Add a privacy policy, store listing material and upload-ready assets.
- Align the manifest description and store metadata.

## 0.1.0 - 2026-09-04

First public alpha.

- Record network hits, data-layer pushes, consent changes and page navigation in
  one DevTools timeline.
- Parse GA4, Meta Pixel, Yandex Metrica, Amplitude and TikTok traffic, with a
  generic fallback for event-shaped first-party collectors.
- Export a self-contained audit session as Markdown or JSONL.
- Check duplicate candidates, consent conflicts and detected PII.
- Redact detected identifiers in parameters, URLs, JSON bodies, form bodies and
  parser fallbacks before export.
