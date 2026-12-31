# Session comparison

**Compare** in the panel loads a baseline saved with **Save .jsonl** and shows
what is missing, added or changed in the current session. The baseline stays
loaded after **Clear**, so you can repeat the flow and watch the differences
update. **Save comparison .md** writes the whole result.

![Comparison with an expanded event](images/compare.png)

## Input

Schema 1 JSONL from Pulsecheck, or from the pre-rename `signal-tap` alpha. An
unsupported schema version, a missing session header or a damaged line rejects
the whole file with the reason and line number, and any earlier baseline stays
loaded. A partial baseline would report the lost lines as added events. The
size limit is 64 MB.

The file is read in the panel and kept in memory until **Remove** or until
DevTools closes. It is never written anywhere.

## Matching repeated events

Each baseline event pairs with at most one current event. Both must have the
same source, vendor, event name and stream. The stream is the measurement,
pixel or counter ID, the Google Ads ID plus conversion label, or the host for
generic collectors. dataLayer and consent rows have no stream.

Repeats are paired in passes, each taking the nth occurrence with the nth:

1. events with no differences;
2. events on the same page path;
3. whatever is left.

If a stream exists in only one session, its unpaired events go through passes 2
and 3 again without it. A replaced measurement ID is then one changed parameter
per event. A stream that was simply lost is still reported as missing.

Unpaired baseline events are **missing**; unpaired current events are **added**.
A lost first `view_item` out of three is therefore one missing event, not two
changed ones. The rule does not know which repeat was meant: when several
repeats differ, order of occurrence decides.

## What counts as a change

Parameters are compared by path (`items[0].price`), including type: `129` and
`"129"` differ. The request host is compared too, so a move to a first-party
endpoint is visible.

- Only checked for being set: event, order, client, session and device IDs,
  timestamps, `gtm`, and short per-hit wire keys such as `cid`, `sid` and `_p`.
  A lost `event_id` is reported; a new one is not. `undefined`, `null`, `NaN`
  and empty strings count as not set.
- Ignored: GA4 hit counters and engagement timing, session-start flags, and
  screen, language and browser version keys. The lists are at the top of
  `extension/compare.js`.
- Not compared: API context rows, Metrica recording chunks, `raw` bodies of
  unparsed records, stamped consent state, event order and timing. Consent
  commands and `gcs` are compared like any other event and parameter.

## Redaction

The current session goes through the normal export, and both files are redacted
on load, so a baseline from an older version gets today's rules. The comparison
view and its export show only these masked values. Two different values with the
same mask count as equal. Scenario notes and the baseline file name are not
redacted.
