# Reviewer notes

Pulsecheck is a DevTools extension; its primary interface is not the toolbar
popup.

1. Open any ordinary HTTPS website.
2. Open Chrome DevTools.
3. Select **Pulsecheck** in the DevTools tab strip or the `»` overflow menu.
4. Reload the inspected page to see its initial tracking traffic.
5. Trigger a page interaction that sends analytics events.
6. Expand an event row or use **Save .md** to inspect the local export.
7. Optional: use **Save .jsonl**, select **Clear**, then **Compare** and pick the
   saved file. **Check against a plan** reads a JSON or CSV tracking plan the same
   way. Both files are read locally with a file picker.

The toolbar popup only explains where to find the DevTools panel.

The extension requests no permissions and makes no extension-owned network
requests. It reads request information exposed to the open DevTools panel and
injects only the bundled `tap.js` through the DevTools inspected-window API; the
panel reads `tap.js` from its own package with `fetch('tap.js')`. All session
state is in memory, plus a short-lived data-layer buffer in the inspected page
that is cleared on pause, panel close or a 60-second lease expiry. The optional API-context mode is off by default and
does not retain request bodies or query strings.
