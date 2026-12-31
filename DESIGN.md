---
name: Pulsecheck
description: DevTools panel that records one tracking scenario as an ordered, checked timeline.
colors:
  bg: "#ffffff"
  surface: "#f8f9fd"
  surface-2: "#eff3fa"
  line: "#d3e3fd"
  line-soft: "#e9eef8"
  line-strong: "#c7c7c7"
  text: "#1f1f1f"
  text-2: "#474747"
  text-3: "#5e5e5e"
  blue: "#0b57d0"
  on-blue: "#ffffff"
  blue-strong: "#0b57d0"
  blue-tint: "#d3e3fd"
  on-blue-tint: "#041e49"
  blue-outline: "#a8c7fa"
  select: "#ecf3fe"
  ok: "#146c2e"
  ok-tint: "#dbf3e2"
  warn: "#8a4b00"
  warn-mark: "#f9ab00"
  warn-tint: "#fef6d5"
  bad: "#b3261e"
  bad-mark: "#dc362e"
  bad-tint: "#fcebeb"
  rec: "#dc362e"
  json: "#ffffff"
  v-consent: "#9334e6"
  v-datalayer: "#80868b"
  v-ga4: "#1a73e8"
  v-gads: "#12b5cb"
  v-floodlight: "#7cacf8"
  v-meta: "#e52592"
  v-metrica: "#e8710a"
  v-amplitude: "#00897b"
  v-tiktok: "#3c4043"
  v-generic: "#9aa0a6"
  v-unparsed: "#d93025"
  v-request: "#c4c7c5"
typography:
  title:
    fontFamily: "system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 500
    lineHeight: "20px"
  body:
    fontFamily: "system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "16px"
  label:
    fontFamily: "system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: "16px"
  label-sm:
    fontFamily: "system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: "16px"
  table-head:
    fontFamily: "system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "16px"
  caption:
    fontFamily: "system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 400
    lineHeight: "15px"
  mono:
    fontFamily: "ui-monospace, \"Cascadia Mono\", \"SF Mono\", Menlo, Consolas, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "16px"
    fontFeature: "\"tnum\""
  mono-block:
    fontFamily: "ui-monospace, \"Cascadia Mono\", \"SF Mono\", Menlo, Consolas, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "18px"
  count:
    fontFamily: "ui-monospace, \"Cascadia Mono\", \"SF Mono\", Menlo, Consolas, monospace"
    fontSize: "11px"
    fontWeight: 600
    lineHeight: "18px"
    fontFeature: "\"tnum\""
rounded:
  swatch: "2px"
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  full: "9999px"
spacing:
  xs: "6px"
  sm: "8px"
  md: "10px"
  lg: "12px"
  xl: "14px"
components:
  button:
    backgroundColor: "transparent"
    textColor: "{colors.blue-strong}"
    typography: "{typography.label}"
    rounded: "{rounded.full}"
    padding: "0 12px"
    height: "28px"
  button-primary:
    backgroundColor: "{colors.blue}"
    textColor: "{colors.on-blue}"
    typography: "{typography.label}"
    rounded: "{rounded.full}"
    padding: "0 12px"
    height: "28px"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.blue-strong}"
    typography: "{typography.label}"
    rounded: "{rounded.full}"
    padding: "0 12px"
    height: "28px"
  button-toggle:
    backgroundColor: "transparent"
    textColor: "{colors.text}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: "28px"
  button-toggle-on:
    backgroundColor: "{colors.blue-tint}"
    textColor: "{colors.on-blue-tint}"
  segment:
    backgroundColor: "transparent"
    textColor: "{colors.text}"
    typography: "{typography.label}"
    padding: "0 12px"
    height: "24px"
  segment-on:
    backgroundColor: "{colors.blue-tint}"
    textColor: "{colors.on-blue-tint}"
  field:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text}"
    typography: "{typography.body}"
    rounded: "{rounded.full}"
    padding: "0 12px"
    height: "28px"
  field-focus:
    backgroundColor: "{colors.bg}"
  chip:
    backgroundColor: "transparent"
    textColor: "{colors.text-3}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.sm}"
    padding: "0 10px 0 8px"
    height: "24px"
  chip-on:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text}"
  check:
    backgroundColor: "transparent"
    textColor: "{colors.text}"
    typography: "{typography.body}"
    rounded: "{rounded.full}"
    padding: "0 8px"
    height: "26px"
  check-on:
    backgroundColor: "{colors.blue-tint}"
    textColor: "{colors.on-blue-tint}"
  check-count:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text-2}"
    typography: "{typography.count}"
    rounded: "{rounded.full}"
    padding: "0 6px"
    height: "18px"
  check-count-ok:
    backgroundColor: "{colors.ok-tint}"
    textColor: "{colors.ok}"
  check-count-warn:
    backgroundColor: "{colors.warn-tint}"
    textColor: "{colors.warn}"
  check-count-bad:
    backgroundColor: "{colors.bad-tint}"
    textColor: "{colors.bad}"
  table-head:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text-2}"
    typography: "{typography.table-head}"
    padding: "4px 14px"
  row:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.text}"
    typography: "{typography.body}"
    padding: "4px 14px 3px"
    height: "24px"
  row-open:
    backgroundColor: "{colors.select}"
  payload-block:
    backgroundColor: "{colors.json}"
    textColor: "{colors.text}"
    typography: "{typography.mono-block}"
    rounded: "{rounded.sm}"
    padding: "10px 12px"
  popover:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.text}"
    rounded: "{rounded.lg}"
    padding: "16px 16px 12px"
    width: "320px"
---

# Design System: Pulsecheck

## Overview

**Creative North Star: "The Instrument Strip"**

Pulsecheck is a DevTools panel that sits next to Elements and Network, so it uses the same Material 3 system: colour, shape, type and elevation values come from Chrome DevTools' own `design_system_tokens.css` (default theme, checked 2026-12-29 in chrome-devtools-frontend 1.0.1780921). White ground, blue-tinted tonal surfaces separated by 1px hairlines, system sans at 12px, monospace for anything that is evidence. Google blue carries every action, selection and focus state. Green, amber and red appear only where a check has a result. Vendors get their own categorical palette, used on the pulse strip, the vendor chips and the swatch in each row.

The signature is the session pulse strip: a canvas timeline across the top where every event is a 3px bar, coloured by vendor and sized by source, with dashed page boundaries and finding marks under the baseline. Live checks sit to its right, and each count rolls when it changes. Clicking a count filters the table to the rows behind it. The table below is dense (24px rows), grouped by page under sticky headers, with a Check column that states each finding in plain words.

Density is the default. Decoration is limited to tonal fills, hairlines and the vendor swatches; there are no gradients, no illustrations inside the panel and no shadows on resting surfaces. Light and dark follow the DevTools theme.

**Key Characteristics:**
- White first, blue-tinted tonal layers, 1px hairlines between every band.
- One action colour (Google blue) for actions, selection and focus.
- Semantic green, amber and red reserved for check results and finding rows.
- A categorical vendor palette, separate from the semantic one.
- Monospace with tabular figures for times, counts and payloads.
- Pill buttons and fields, 8px chips, tonal fills for on states, state layers for hover and press.

## Colors

A neutral Material system with one blue voice, three semantic hues for findings and a categorical set for vendors.

### Primary
- **Google Blue** (`blue`): filled primary button (Save .md, with `on-blue` text), focus outline, field focus border. The only filled colour in the toolbar.
- **Deep Blue** (`blue-strong`): outlined and text button labels, link text. Same value as `blue`; kept as a separate name for text use.
- **Blue Tint** (`blue-tint`): the Material tonal container: on state of toggles, checks and segments, the selected column behind strip bars. Text on it is `on-blue-tint`.
- **Blue Outline** (`blue-outline`): border of outlined buttons, text selection.
- **Select** (`select`): the open row. Lighter than the tonal container because it covers a large area.

### Semantic
- **Pass Green** (`ok`, `ok-tint`): a live check count when the check is clean.
- **Amber** (`warn`, `warn-mark`, `warn-tint`): warning text in the Check column, warning counts, the banner for capture errors (`#err`), the masked lines in the expanded JSON (`warn-tint`), and the amber mark under the strip baseline. `warn-mark` is the strip mark only; `warn` is the text colour.
- **Finding Red** (`bad`, `bad-mark`, `bad-tint`): failing check text and counts, failing row tint, red strip mark, unparsed vendor text.
- **Record Red** (`rec`): the recording dot.

Finding rows are tinted with `color-mix(in srgb, <tint> 55%, bg)` so a hit row reads lighter than the check count badge.

### Vendor (categorical)
- **Consent Violet** (`v-consent`), **dataLayer Grey** (`v-datalayer`), **GA4 Blue** (`v-ga4`), **Google Ads Cyan** (`v-gads`), **Floodlight Sky** (`v-floodlight`), **Meta Magenta** (`v-meta`), **Metrica Orange** (`v-metrica`), **Amplitude Teal** (`v-amplitude`), **TikTok Graphite** (`v-tiktok`), **Generic Grey** (`v-generic`), **Unparsed Red** (`v-unparsed`), **Request Grey** (`v-request`, API context bars).

Vendor colours appear only as the 3px strip bars and the 8px square swatch (2px corners) in chips and rows. A vendor without a token falls back to `v-generic`.

### Neutral
- **White** (`bg`): page ground, sticky page headers, popovers (dark popovers use `surface-2`).
- **Mist** (`surface`): table header band.
- **Fog** (`surface-2`): input fields, vendor chips that are on, neutral count badges, popup notes.
- **Hairline** (`line`): every band divider. **Soft Hairline** (`line-soft`): row dividers and the payload block border.
- **Strong Hairline** (`line-strong`): record button, toggle, segment and off chip borders, strip baseline and ticks, scrollbar thumb.
- **Ink** (`text`), **Slate** (`text-2`, secondary text, vendor names, parameters, page paths), **Pewter** (`text-3`, tick labels, legend, note-severity checks).
- **Payload Paper** (`json`): background of the expanded JSON block.

### Dark mode
Applied as `:root.dark` when `chrome.devtools.panels.themeName` is `dark`; the popup uses `prefers-color-scheme`. Same token names, values: bg `#282828`, surface `#2d2f31`, surface-2 `#383a3e`, line `#5e5e5e`, line-soft `#3c3c3c`, line-strong `#757575`, text `#e3e3e3`, text-2 `#c7c7c7`, text-3 `#ababab`, blue `#a8c7fa`, on-blue `#062e6f`, blue-strong `#a8c7fa`, blue-tint `#004a77`, on-blue-tint `#c2e7ff`, blue-outline `#047db7`, select `#16374c`, ok `#6dd58c`, ok-tint `#2b4633`, warn `#fde047`, warn-mark `#facc15`, warn-tint `#413c26`, bad `#f2b8b5`, bad-mark `#e46962`, bad-tint `#4e3534`, rec `#e46962`, json `#1f1f1f`, v-consent `#c58af9`, v-meta `#ff63b8`, v-amplitude `#4db6ac`, v-datalayer `#9aa0a6`, v-ga4 `#8ab4f8`, v-tiktok `#e3e3e3`, v-request `#5f6368`. Consent, Meta and Amplitude take lighter tones so their 3px bars stay at least 3:1 on the dark ground.

### Named Rules
**The One Blue Rule.** Blue means action, selection or focus. Nothing decorative is blue; a blue thing can be clicked or is the current selection.

**The Findings Own Colour Rule.** Green, amber and red appear only where a check has a result: count badges, the Check column, finding row tints, masked lines in the expanded JSON, strip marks and the capture error banner. Never use them for chrome or emphasis.

**The Two Palettes Rule.** Vendor colours identify the sender; semantic colours judge the event. A vendor swatch never carries a verdict and a verdict never takes a vendor colour.

## Typography

**Body Font:** system-ui, the font DevTools uses
**Mono Font:** ui-monospace (with Cascadia Mono, SF Mono, Menlo, Consolas)

**Character:** The platform sans of the DevTools host, so the panel reads as part of Chrome. Monospace marks evidence: times, counts, URLs, paths and payloads.

### Hierarchy
- **Title** (500, 14px, 20px line): popover heading. The empty-state heading is 600. The popup heading is 16px and popup text 13px.
- **Body** (400, 12px, 16px line): base text, event table, field input, check labels. Explanations in the detail view cap at 46ch; empty-state paragraphs at 56ch.
- **Label** (500, 12px): buttons, event names and page headers in the table.
- **Label small** (500, 12px): vendor chips, Check column text.
- **Table head** (400, 12px, sentence case): column headers, as in the DevTools data grid.
- **Caption** (400, 11px, 15px line): strip legend; strip page labels are 500 11px on the canvas.
- **Mono** (400, 12px, tabular figures): row times, parameters, page paths, record timer, strip tick labels (11px).
- **Mono block** (400, 12px, 18px line): expanded JSON, pre-wrapped.
- **Count** (600, 11px mono, tabular, 18px line): live check numbers.

### Named Rules
**The Evidence Is Mono Rule.** Anything copied from the wire (timestamps, payloads, URLs, IDs, counts) is set in monospace with tabular figures. Prose and labels never are.

**The Sentence Case Rule.** Every label is sentence case with normal tracking, column headers included.

## Layout

Full-height flex column inside the DevTools frame. Bands from top: toolbar (`#bar`, 6px 8px padding, wraps), the undo band for 60 seconds after Clear, overview (pulse strip plus a 280px checks column), vendor chips, tracking plan, capture error banner, comparison, table header, scrolling event list. The optional bands show only when used, and the list keeps at least 120px or 20% of the panel height. Each band ends with a 1px `line` border.

- **Toolbar order:** record toggle, Clear, API context, scenario field (`flex: 1 1 120px`), filter field (`1 1 120px`, max 240px), then event count, export actions and Compare pushed right. Both fields shrink to 120px before anything wraps; at 1080px and below they shrink to 108px, ghost buttons take 8px side padding and the count drops its unit, so the toolbar is one row from 960px. Save .md is the only filled button.
- **Pulse strip:** 108px tall, 14px side padding, canvas drawn at device pixel ratio. Page labels at 14px from top, bars grow upward from a baseline 26px above the bottom, tick labels below, finding marks (4px squares) just under the baseline.
- **Event table:** CSS grid, columns 74px time (right-aligned), 112px vendor, 140 to 240px event, flexible parameters, 150 to 220px check; 14px column gap and side padding. Page headers are sticky and indent to the event column (102px).
- **Spacing rhythm:** 6, 8, 10, 12 and 14px. Toolbar controls are 28px tall; checks 26px; chips and segments 24px; rows at least 24px.
- **Narrow (max-width 860px):** checks drop below the strip and lay out in a row without the bar-height legend. Vendor chips stay on one line and scroll sideways inside their band. The table has three columns (64px time, 96px vendor, flexible event) and the header shows Time, Vendor, Event. The parameters cell is hidden; the Check cell moves to a second line from the vendor column to the right edge, wraps, and takes no space when empty. An expanded row spans the full width and stacks: reason, then the view switch and JSON, then the actions. The page and the event list do not scroll sideways from 360px up.
- **Below 640px:** the filter field may take a full line; the record button shows the dot and timer only; the label stays in the accessibility tree and the `title`. The export group wraps if it does not fit.
- **Popup:** 300px wide, 16px padding, numbered steps on a 22px grid column.

## Elevation & Depth

Flat by default. Depth comes from tonal layering (`bg`, `surface`, `surface-2`) and hairlines. Shadows exist only on floating layers that cover content.

### Shadow Vocabulary
- **Level 3** (`--elevation: 0 4px 8px 3px rgb(0 0 0 / 15%), 0 1px 3px 0 rgb(0 0 0 / 30%)`): the API context confirm dialog and the strip hover tooltip.

### Named Rules
**The Float-Only Shadow Rule.** A shadow means the layer floats over content and will go away. Bars, rows, chips, buttons and fields never cast one.

## Shapes

The Material shape scale. Buttons, fields, checks and count badges are full pills. Chips, the API context toggle and the payload block use 8px, popup notes 12px, the popover 16px, the tooltip 4px. Vendor swatches are 8px squares with 2px corners; strip bars and finding marks are square-cut. The record dot and popup step numbers are circles. An off state is drawn as an inset ring (1.5px) rather than a fill: the paused record dot and an off vendor chip swatch.

## Components

### Buttons
Material buttons at DevTools density.
- **Shape:** full pill, 28px tall, 12px side padding, 500 weight, 16px icons with a 6px gap. Icons are CSS masks in `currentColor`; no icon font or image file.
- **Outlined (default):** `blue-outline` border, `blue-strong` text. The record toggle takes a `line-strong` border and `text` instead.
- **Filled (`primary`):** `blue` fill, `on-blue` text, download icon on Save .md. One per surface (Save .md, Enable for this session).
- **Text (`ghost`):** no border, `blue-strong` text. Secondary exports, Clear, Cancel, detail actions. In the detail side column the label aligns with the text above it.
- **Toggle:** a Material filter chip: 8px corners, `line-strong` border; pressed it takes `blue-tint`, `on-blue-tint` text and a check icon (API context).
- **Segmented (`views`):** 24px connected buttons with full outer corners; the pressed segment is `blue-tint`.
- **Record toggle:** red dot plus label plus mono timer while recording; paused shows a hollow ring, secondary text and no timer.
- **States:** hover and press are state layers (`hover`, `press`, `hover-on-blue`) drawn over the current fill, so a component needs no hover colour of its own.
- **Transitions:** background and border colour, 120ms ease-out; none under reduced motion.
- **Forced colours:** buttons get a system border, pressed ones a 2px one in the system highlight colour.

### Inputs / Fields
- **Style:** `surface-2` fill, full pill, 28px tall, 16px leading icon in `text-2`.
- **Focus:** fill returns to `bg` with a 2px `blue` ring.

### Chips
- **Style:** vendor filter chips, 24px, 8px corners, 500 text, 8px vendor swatch, then the vendor's event count in mono with tabular figures (`ga4 5`). Counts update as events arrive.
- **State:** on is a `surface-2` fill with a filled swatch; off is a `line-strong` outline with `text-3` label and count and a hollow swatch. No blue in either state; focus uses the standard ring.

### Live checks
- **Style:** full-width rows of 26px in the checks column: count badge then label. Badge is an 18px mono count on a tint that follows the check state (neutral, ok, warn, bad).
- **State:** pressed check takes `blue-tint` with `on-blue-tint` text and filters the table.
- **Motion:** when a count changes, the number rolls up from 45% below at 0.35 opacity over 320ms, `cubic-bezier(.16, 1, .3, 1)`. Off under reduced motion.

### Tracking plan
- **Entry:** a ghost button under the live checks, not in the toolbar. Once a plan is loaded it becomes the fourth live check, **Plan issues**, in `warn`; the count stays neutral until a sender has sent a planned event.
- **Band:** under the vendor chips. A disclosure button with the coverage (`4 of 8 planned events seen`), the file name in `text-2`, then ghost actions. Closed by default. Open, it lists planned events in 340px columns, unseen first, up to 220px or 30% of the panel height, then scrolls. It gives up height, down to 56px, before the event list does.

### Event table
- **Header:** `surface` band, table-head type, `text-2`.
- **Page header:** sticky, `bg`, 500 page number plus mono path in `text-2`.
- **Row:** 24px minimum, `line-soft` divider, vendor swatch and name in `text-2`, event name 500, parameters mono truncated with an ellipsis, Check column text coloured by severity (bad, warn, note in `text-3`). A masked-field finding names the first masked path (`Masked in export: user.email`, then `and N more`).
- **States:** hover is a state layer, on finding rows too; finding rows tinted from their severity; open row `select` with the detail view below.
- **Detail:** JSON block (`json` fill, `line-soft` border, 8px corners, max 360px tall) beside a side column (200 to 280px) with the plain-language reason and ghost actions. Go to links jump to the paired duplicate or, for a consent finding, to the consent command that denied the storage (`Go to consent at +0.0s`). A hit sent before the default links forward to that default.
- **Payload view:** when an event has masked values, a segmented button above the JSON, Captured and As exported, with `aria-pressed`. Lines that differ between the two views carry a `warn-tint` band.

### Comparison
- **Band:** appears under the vendor chips once a baseline is loaded: Events / Comparison switch (same buttons as the payload view), baseline file name, four counts in the live check style, then ghost actions. Missing is `bad`, Changed is `warn`, Added and Unchanged stay neutral.
- **Rows:** the event table grid with Difference in the last column. A missing event shows `-` for time. Unchanged events are hidden until their count is pressed.
- **Detail:** a three-column table (parameter, baseline, this session) on `json` fill, beside the pairing sentence and a Show in Events link.

### Popover
API context confirm: 320px, 16px corners, level 3 elevation, 14px 500 title, `text-2` body, right-aligned ghost then primary action.

### Undo band
`surface` band under the toolbar with a hairline: what was cleared in `text-2` (`Cleared 14 events`) and a ghost Undo. It is a status, not a warning, so it takes no semantic colour.

### Pulse strip (signature)
Canvas timeline. Each event is a 3px bar in its vendor colour; bar height by source (network 100%, consent 72%, dataLayer 52%, API request 30%). Events within 4px stack upward with a 2px gap; a slot too crowded to fit drops the gap and scales its bars to the plot height. Page boundaries are dashed `text-3` verticals with the page label in `text-2`. Filtered-out events drop to 0.22 opacity. The selected event is drawn in `text` (ink) on a 9px `blue-tint` column, so selection never reads as a GA4 bar. A 4px square under the baseline marks a slot with a warning (`warn-mark`) or a failure (`bad-mark`). Tick labels are mono 11px `text-3`. The legend under the checks explains bar height.

## Do's and Don'ts

### Do:
- **Do** use `blue` for one filled primary action per surface and `blue-strong` text for every other action.
- **Do** separate bands and rows with 1px `line` hairlines and layer with `surface` and `surface-2`.
- **Do** set times, counts, paths and payloads in monospace with tabular figures.
- **Do** tie every semantic colour to a check result that a user can click through to rows.
- **Do** show on states of toggles and checks with a `blue-tint` fill and off states with an outline ring.
- **Do** define every colour for both the light and the dark theme under the same token name.

### Don't:
- **Don't** use green, amber or red for chrome, emphasis or vendor identity.
- **Don't** use vendor colours for anything other than strip bars and swatches.
- **Don't** add shadows to resting surfaces; only popovers and tooltips float.
- **Don't** use uppercase or wide tracking for labels.
- **Don't** write a hover colour for a component; the state layer covers it.
- **Don't** set any text below 4.5:1 against `bg`, `surface`, `surface-2` or `select`; `text-3` is the floor of the text ramp, not a starting point for lighter greys.
