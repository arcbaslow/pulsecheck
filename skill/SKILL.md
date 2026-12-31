---
name: pulsecheck-analyze
description: Analyze a pulsecheck session dump (pulsecheck-*.md or session.jsonl) and produce a tracking audit report. Use when the user provides a pulsecheck dump, asks to analyze a tracking session, audit captured analytics events, check a dump against a tracking plan, or mentions session.jsonl or a pulsecheck markdown dump.
---

# pulsecheck-analyze

Turn a pulsecheck dump into an audit report in the Good Labs deliverable
format. Input, either form (see docs/dump-format.md):

- `pulsecheck-<host>-<date>.md` - the usual case. Carries session meta,
  automatic checks, vendor inventory, top events, redaction details and the
  full timeline with every parameter.
- `pulsecheck-<host>-<date>.jsonl` - schema v1, one event per line. Prefer
  this when both are present: it is exact, and `seq` numbers are the
  evidence you cite.

Optional second input: a tracking plan (JSON Schema from figma-taxonomy-gen
or a markdown plan).

Optional third input: `pulsecheck-<host>-<date>-plan.md`, the panel's own check
of the session against a plan. Use its coverage and `seq` numbers as a starting
point; the dump and the plan stay the source.

## Procedure

1. **Validate**: for JSONL, line 1 is a `type:"session"` header with
   `schema:1` and every line parses as JSON; report and skip bad lines, do
   not abort. `tool` reads `"pulsecheck"`, or `"signal-tap"` on dumps from
   the pre-rename alpha - both are valid v1, do not reject either. For the `.md`, read the meta table and the timeline; each
   timeline line is `+Ns · seq · source · vendor · event · params` (`before`
   for pre-recording dataLayer snapshots; their timestamp is snapshot time).
   The panel's own "Automatic checks" section is a starting point. Re-check
   it against the timeline where possible and flag unexplained differences.
   Redaction can hide distinctions in original duplicate keys, so exact
   reproduction from the exported payloads may be impossible.
2. **Inventory**: events per vendor, unique event names with counts,
   dataLayer messages vs network hits, `unparsed`/`generic` share (a high
   share is itself a finding: unknown senders on the page).
3. **Checks** (each produces findings with severity high/medium/low):
   - **Duplicates**: same vendor + stream + event + order id anywhere in the
     session, or same vendor + stream + browser dedup key (`eid` for Meta, event name included for Meta and TikTok,
     `insert_id` for Amplitude, `event_id` for TikTok), or identical stable
     payloads within 2s, excluding volatile fields. Floodlight `ord` is an
     order id only on sales tags (`qty` or `cost` present). Checks compare
     original payloads before redaction; displayed keys are redacted.
     Repeated browser dedup keys mean doubled browser events: this capture
     cannot observe or establish pixel + CAPI pairs.
   - For keys in `regionDependentConsent`, the effective region is unknown. Report that uncertainty without inferring a grant, denial or breach.
   - **Consent**: observations under denied Google Consent Mode storage:
     `cookieless` means the Google hit's `gcs` agrees with denied (expected),
     `mismatch` means it claims granted, `unsigned` means no decodable `gcs`,
     and `ungated` means Meta/TikTok fired despite denied ad storage.
     The legal reading is the skill's job, not a verdict in the file.
     Judge vendors outside Consent Mode (Metrica, Amplitude) from the timeline;
     the file does not classify them.
     `beforeConsentDefault` marks a hit that left `gap` ms before the page's
     first default denied its storage: an ordering bug, so the default did not
     apply to it. Absence proves nothing when the default is `historical` or
     missing; review early hits by hand there.
   - **PII**: `redacted:true` lines - report field and location (already
     masked); PII in a URL = high severity always.
   - **Naming**: event names against snake_case `{object}_{action}`
     convention (or the plan's convention if a plan is provided); mixed
     languages, spaces, camelCase mixed with snake_case.
   - **Coverage vs plan** (only if a plan is given): planned events never
     seen; seen events not in the plan; param mismatches (missing required,
     type drift). State clearly that absence of an event in ONE session is
     "not observed in this scenario", not "not implemented".
   - **Infrastructure**: GA4 via sGTM custom domain or direct; `debug_mode`
     traffic in a production capture; regional endpoints; multiple GA4 `tid`,
     Metrica `counter` or Meta pixel ids on one page (why?).
     `(google_ads_sync)` on a doubleclick host means Google Signals is
     active - cross-check it against the consent state, it is an ad cookie.
     `vendor:"generic"` with a first-party `_host` is a home-grown collector:
     name it, say what it sends, and flag it if it carries identifiers the
     client did not mention.
     Exclude `vendor:"request"` context rows from inventory and duplicate
     checks. Cite the method, path, status and both network rows’ start
     times (or their gap) to describe the observed sequence. Context rows
     omit the body and query. Require independent evidence for claims about
     request contents, identifier origin, forwarding, matching, storage or
     processing. For duplicate purchases, report repeated outbound sends;
     a claim about counted conversions needs destination-side evidence.
     If no context row appears, check `capture.allRequests` (JSONL) or
     “Site requests (non-tracking)” (Markdown). Report capture off, state
     unknown if unspecified, or capture enabled with no context row observed.
     None of these establishes that no API call occurred.
4. **Report** (Russian by default, match the user's language if they asked
   in English). Structure:
   - Сводка: 3-5 предложений, самое дорогое - первым.
   - Инвентарь: таблица вендор / события / количество.
   - Находки: по severity, каждая - что, где (seq/URL), чем грозит, что
     сделать. Ссылайся на seq конкретных строк дампа как на доказательство.
   - Покрытие плана (если план дан): таблица план vs факт.
   - Следующие шаги: максимум 5, приоритезированы.

## Rules

- Every number in the report must be derivable from the dump. No estimates
  presented as measurements.
- Do not unmask redacted values or attempt to reconstruct PII.
- One session is one scenario: never claim site-wide conclusions from a
  single dump; say what scenario the dump covers (from header `page` and
  navigation events).
- Findings without a fix recommendation are not findings.
