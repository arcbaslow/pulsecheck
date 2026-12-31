# Pulsecheck - tracking session

| Field | Value |
|---|---|
| Page | https://shop.example/checkout |
| Scenario | checkout with a promo code |
| Started | 2026-09-04T10:00:00.000Z |
| Duration | 15s |
| Events | 10 |
| dataLayer pushes dropped (tap buffer full) | 0 |
| Events with clipped payloads (200 keys / depth 6) | 0 |
| Pre-recording dataLayer entries | 2 (snapshot at panel open; their time is the snapshot time) |
| Site requests (non-tracking) | NOT recorded - the "API context" toggle was off |
| User agent | Chrome |
| Dump schema | v1 (Pulsecheck 0.3.0) |

Detection is incomplete; review before sharing. Scenario notes and the user-agent string are not redacted.

## Automatic checks

- Duplicate suspects: **1**
  - `["ga4","G-DEMO123","purchase","A-1042"]` - seq 9 and 10, 100ms apart (order id A-1042 repeated)
- Consent observations: **1** (storage denied), expected cookieless pings: **0**
  - seq 6: meta `InitiateCheckout`, ad_storage=denied: not gated by Consent Mode
- Hits before the consent default: **not checked** (no consent default was captured while recording)
- Sensitive fields (masked): **0**
- Not recognised by any parser: **0**, caught by the generic parser: **0**

## Inventory

| Vendor | Events | Unique names | Identifiers |
|---|---|---|---|
| ga4 | 4 | 3 | G-DEMO123 |
| datalayer | 3 | 3 | - |
| consent | 2 | 2 | - |
| meta | 1 | 1 | 1234567890123456 |

## Top events

| Event | Count |
|---|---|
| ga4 · purchase | 2 |
| consent · consent_default | 1 |
| datalayer · gtm.js | 1 |
| ga4 · page_view | 1 |
| datalayer · begin_checkout | 1 |
| ga4 · begin_checkout | 1 |
| meta · InitiateCheckout | 1 |
| consent · consent_update | 1 |
| datalayer · purchase | 1 |

## Redaction

Pattern-based redaction masks detected emails, phones and IP addresses, plus values under recognised personal-identifier, person-name and secret keys in parameters, bodies, request URLs, page URLs and URL-valued parameters (including paths and fragments). IP detection applies to whole trimmed addresses or values under IP-like keys, excluding uafvl, uapv and keys containing version. Every event name undergoes inline pattern detection; paths in METHOD /path names use the same segment rules as URL paths. Client ids and other audit identifiers are kept by design. Event names and page_name are not treated as person-name keys. Detection is incomplete; review before sharing. Scenario notes and the user-agent string are not redacted. Every number in this file is derivable from the timeline at the end of the document.

## Timeline

Network page labels show the last inspected page observed at completion. The initiator may differ. Missing consent means unknown.

### https://shop.example/checkout

- `before` **1** · consent · `consent_default` `{"analytics_storage":"granted","ad_storage":"denied","wait_for_update":500}`
- `before` **2** · datalayer · `gtm.js` `{"gtm.start":1788516000000}`
- `+0.9s` **3** · network/collect.shop.example · **ga4** · `page_view` `{"tid":"G-DEMO123","gcs":"G101","page_title":"Checkout"}`
- `+8.2s` **4** · datalayer · `begin_checkout` `{"currency":"USD","value":129}`
- `+8.4s` **5** · network/collect.shop.example · **ga4** · `begin_checkout` `{"tid":"G-DEMO123","gcs":"G101","currency":"USD","value":129}`
- `+8.5s` **6** · network/www.facebook.com · **meta** · `InitiateCheckout` `{"id":"1234567890123456","currency":"USD","value":129,"eid":"evt-42"}`
- `+10.1s` **7** · consent · `consent_update` `{"ad_storage":"granted"}`

### https://shop.example/confirmation

- `+14.3s` **8** · datalayer · `purchase` `{"transaction_id":"A-1042","currency":"USD","value":129}`
- `+14.4s` **9** · network/collect.shop.example · **ga4** · `purchase` `{"tid":"G-DEMO123","gcs":"G101","transaction_id":"A-1042","currency":"USD","value":129}`
- `+14.5s` **10** · network/collect.shop.example · **ga4** · `purchase` `{"tid":"G-DEMO123","gcs":"G101","transaction_id":"A-1042","currency":"USD","value":129}`

---

## What to do with this

Hand this file to Claude Code with the `pulsecheck-analyze` skill (`skill/SKILL.md`),
or just ask: "analyse this tracking dump as an audit".
Save .jsonl in the panel for the machine-readable version of the same session (schema v1, docs/dump-format.md).
