# Tracking plan check

**Check against a plan** in the live checks loads a tracking plan and holds the
session to it while you record. Hits that differ are flagged in the event list
and counted under **Plan issues**. The band above the list shows how many planned
events were seen, and **Save plan check .md** writes the whole result.

![Plan check with the coverage list open](images/plan.png)

The plan stays loaded after **Clear**, so one plan can cover several scenarios.
It is read in the panel, kept in memory until **Remove plan** or until DevTools
closes, and never written or sent anywhere.

## Plan files

JSON, as exported by
[figma-taxonomy-gen](https://github.com/arcbaslow/figma-taxonomy-gen):

```json
{
  "events": {
    "purchase": {
      "required": ["value", "currency"],
      "properties": {
        "value": { "type": "number" },
        "currency": { "type": "string", "enum": ["KZT", "USD"] },
        "coupon": { "type": "string" }
      }
    }
  }
}
```

`events` can also be a list of objects with `name`, and `properties` a list of
objects with `name`. `required` works as a list on the event or as `true` on a
property.

CSV, one property per row, separated by commas, semicolons or tabs. The
figma-taxonomy-gen review CSV and the Amplitude Data import CSV load as they are.
For your own sheet, use these columns; only the first is needed:

| Column | Other accepted names |
|---|---|
| Event name | Event, Event type, Object name |
| Property | Property name, Event property name, Parameter, Parameter name |
| Type | Property type, Property value type, Parameter type, Data type |
| Required | Property required; yes, no, true, false, 1, 0 |
| Enum | Enum values, Allowed values; separated by commas or `\|` |

A blank event name continues the event above. An Excel workbook has to be saved
as CSV first. A file that cannot be read in full is refused with the reason,
because lost lines would come back as unplanned events. The limit is 5 MB.

Types are string, number, integer, boolean, array, object and common synonyms
such as `text`, `int` and `float`. Unknown types, and JSON Schema rules other than
`type`, `enum`, `const` and `required`, are not checked, and the result says so.

## Who is checked

A plan does not say which vendor should receive an event. Only senders that sent
at least one planned event are held to the plan, so a Meta Pixel with its own
names is not reported next to a GA4 plan. Until a sender does that, nothing is
flagged and the count stays neutral.

The dataLayer is held to the plan only when no network sender is. Otherwise a
planned event that reached the dataLayer but no vendor is listed as **dataLayer
only, no hit** and does not count as seen.

## What is reported

- **Not in the plan.** Event names must match exactly. A name that differs only
  in case or separators, such as `addToCart` for `add_to_cart`, is reported with
  the planned spelling. Events that a vendor sends on its own are left out:
  [automatic and enhanced measurement events](https://support.google.com/analytics/answer/9234069)
  in GA4, `[Amplitude]` autocapture, `gtm.*`, and Metrica hits.
- **Missing or empty properties.** Required ones only. If the plan marks nothing
  as required, every listed property is expected on every hit.
- **No real value.** The text `undefined`, `null`, `NaN` or `[object Object]`.
- **Wrong type.** GA4 marks numbers on the wire, so `"129"` in a number property
  is reported there. Meta, Google Ads, Floodlight, Metrica and generic collectors
  can send text only; there a number has to look like one, and lists and objects
  are not checked.
- **Value not allowed** by the plan's enum.

Properties that the plan does not list are not reported. An event that was not
seen was not triggered in this scenario or not captured; it is not proof that it
is not implemented.

GA4 wire names are resolved (`cu` is `currency`, `dl` is `page_location`), and
`items` counts as set when the hit has products; their fields are not checked.
In the dataLayer a property is also looked up under `ecommerce`. Amplitude sends
`platform`, `app_version` and similar fields outside the event properties, so
they are not checked there. Clipped payloads are not reported for missing
properties.

## Redaction

The check runs on captured values, so masking cannot create or hide a finding.
The saved file quotes values after the normal export redaction. The plan's own
names and allowed values, its file name and the scenario notes are not redacted.
