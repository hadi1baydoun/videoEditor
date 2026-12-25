# Algonney Capture Sidecar

Unbundled Manifest V3 source for Chrome / Edge. This captures **events, not video**. Record video independently in OBS and import the completed file into the local application.

## Owner installation and use

1. In a browser window the owner chooses, open `chrome://extensions` or `edge://extensions`. The owner must explicitly enable developer mode and choose **Load unpacked**, selecting the `apps/recorder-extension` folder of this project. No agent bypasses that native action. No Web Store publication is involved.
2. Open a dedicated demonstration HTTP(S) tab. Hide private information and notifications in the video recording. Open the extension and select **Start selected tab**. A red in-page banner and `REC` extension badge indicate activity. Only that tab's top frame is instrumented; restricted browser pages cannot be recorded.
3. Use **Pause**, **Resume**, **Stop**, and optional visible **Marker** in the banner or popup. Navigation, changing active tabs or browser restart pauses capture. Reopen the original tab/origin and resume explicitly. Resume starts a new recording interval; reinjection after reload creates a new page clock. Markers are candidates until they are found in actual recorded frames.
4. Pause/stop before **Download event sidecar**. Keep it beside the independently recorded video. The previous saved event queue is retained until the user acknowledges saving it and explicitly starts another session. A browser crash/page unload may lose unacknowledged content-script events; interruption is recorded and known loss counts are visible. An exact unknown loss count is never inferred.
5. Optional local delivery: copy the popup's extension ID and session ID into the local application's pairing form. Create a short-lived code there, then enter it in the popup. Pairing never starts capture or changes scope. Local events remain exportable if the controller is unavailable. A token is held in trusted-context `chrome.storage.session`, never in sidecars, content scripts or logs. The browser clears it on restart. Revoke the session in the app or popup when finished.

## Data boundary

Permissions: `activeTab`, `scripting`, `storage`, `alarms`; loopback host access only. No persistent website host grants, external extension messaging, network inspection, cookies, clipboard, browser history, keyboard logging, DOM snapshots or field values. The content script is injected into the isolated world after an explicit popup action. User-facing errors never print captured content or credentials.

Events (format 1.1) include a UUID session, pseudonymous tab/page/clock/interval IDs, sequence numbers, page monotonic microseconds, a session-relative time `sessionUs` (microseconds since Start, shared by every page of the session via `performance.timeOrigin`; exact within a page, approximate across page reloads), viewport dimensions, DPR, visual viewport scale, geometry revision, and a strict kind-specific payload. Click coordinates do not prove successful actions. Labels are restricted to a short generic vocabulary. Every unknown URL path segment becomes `~`; query, fragment and user-info are removed/rejected. Same sanitized routes cannot distinguish secret IDs by design. No selected-tab title is recorded. Cross-origin iframes, canvas and inaccessible shadow content may lack semantics. A generic label is not a semantic outcome.

At most 200 unacknowledged events are buffered in the page, 50 are sent per content batch, 5,000 retained in durable extension storage, and 100 sent per controller batch. Old sidecar events are dropped on overflow with an explicit loss count; successful delivery does not delete retained sidecar events. Worker mutations serialize through a queue and persist before acknowledgement. A persisted batch ID is reused after a delivery timeout. The one-minute delivery alarm is bounded to ten batches per wake; popup Send can request another bounded drain. No queue silently grows forever.

Clicks are captured by a window capture-phase listener, which runs before any page handler or default action, and are handed to the worker in the same task even while another batch is in flight, so a navigation triggered by the click cannot discard it.

### Calibration markers

On start, pause, resume and stop (and on the banner's **Marker** button) the page shows a full-viewport black calibration screen for 1.5 s: four magenta corner squares and a 2×20 grid of black/white cells encoding a random 16-bit marker code, the marker position, the milliseconds elapsed since its first painted frame (re-encoded on every animation frame) and a CRC-8. The marker event's time is its first painted animation frame. Keep the browser viewport fully inside the OBS capture. The layout and bit encoding are defined in `packages/capture/marker.ts`; `markerBits` is duplicated verbatim here and parity is tested.

While paired, the worker samples the page/controller clock after pairing, after each control and on the one-minute alarm, and sends the latest samples with each delivery batch.

Session export has `sourceId: null` and `syncStatus: UNVERIFIED`; synchronization happens only in the local app, against the actual recording. Pairing clock measurement only compares page/controller clocks; it does not align to encoded media. Source PTS offset, pauses and capture-source/scene changes need verified frame markers. Resize, DPR, visual viewport scale and window position changes increment geometry revision. OBS changes are not observable from the extension and require explicit new calibration. The media mapping helpers reject mismatched clocks/intervals/revisions, out-of-bounds rectangles, uncertainty above 100 ms, drift above 150 ms and spatial residual over 2 source pixels. That 2-pixel threshold is a conservative local engineering default, not a vendor guarantee. Fixture transforms cannot authorize real media mapping by default.

## Controller contract

All requests are pinned to `http://127.0.0.1:<port>` with redirects rejected, omitted cookies, no credentials in URLs, bounded payloads and a five-second timeout. Browser-controlled `Origin` must be exactly the enrolled `chrome-extension://<32 a-p ID>`; `extensionId` in JSON must match it. Do not trust a JSON origin field. Host validation and CORS/preflight must be enforced by the controller. Local app endpoints retain their existing session and CSRF requirements.

| Endpoint | Request | Response / required checks |
|---|---|---|
| `POST /capture/v1/pair` | `{schemaVersion:'1.1',code,sessionId,extensionId}` | One-use expiring code minted through authenticated app UI, bound in advance to exact extension/session. `{sessionId,token,expiresAt}`. Token URL-safe 32–256 chars; exact ISO expiry. |
| `POST /capture/v1/events` | Bearer token; `CaptureBatchSchema` JSON (max 100 events, up to 16 clock samples, max 128 KiB) | Validate token, Origin, session, strict event schema, order and duplicate batch IDs. Return `{sessionId,batchId,acceptedThrough}`; last sequence in a nonempty batch, previous accepted sequence for empty status batch. Reject mismatched duplicate batch content; do not reinterpret gaps as captured events. |
| `GET /capture/v1/clock` | Bearer token | `{sessionId,controllerClockId,controllerUs}`. Fresh controller monotonic time and boot/clock UUID, no wall-time/media inference. |
| `POST /capture/v1/revoke` | Bearer token; `{sessionId}` | Revoke exact enrolled session; return JSON. Authenticated local UI must also support revocation if the extension is unavailable. |

Canonical Zod schemas: `packages/capture/contracts.ts`. Runtime extension normalization parity is tested in `tests/capture.test.ts`. Tokens and pairing codes must never enter logs or exported sidecars.

## Verification and sources

Normal project verification: `node --import tsx --test tests/capture.test.ts`. A narrowly scoped Node 24 TypeScript-stripping fallback is available when the build tool cannot start: `node --import ./packages/capture/verify-native.mjs --test tests/capture.test.ts`. It resolves only missing local capture `.js` source imports to `.ts`; it does not replace the installed-browser acceptance test or project typecheck.

Official documentation checked 2026-09-26: [activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab), [storage/access levels](https://developer.chrome.com/docs/extensions/reference/api/storage), [service worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle), [content scripts](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts). The implementation uses original project code; no downloaded extension code was executed.
