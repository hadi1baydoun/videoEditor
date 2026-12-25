# Capture boundaries

`contracts.ts` validates event batches and downloaded sidecars. Unknown fields, versions, IDs and unsafe routes fail closed. `sanitize.ts` exposes the equivalent route/label policy. The raw browser implementation and Zod boundary are checked together in `tests/capture.test.ts`.

`calibration.ts` retains separate browser/controller/media clocks. A controller RTT estimate is explicitly not a source-video mapping. A map must cite verified media marker evidence and a single session/clock/recording interval. Exact placement declines on pauses, page reloads, changed viewport/DPR/visual scale or geometry revision, excess uncertainty/drift and source bounds failures. Fixture maps require an explicit test-only call option.

`marker.ts` defines the visible calibration marker shared with the extension: viewport-fraction layout, 40-bit payload (16-bit code, position, elapsed ms, CRC-8), a frame decoder that fails closed (all four corners, clean cells and CRC required) and a fixture painter.

`sync.ts` joins a session to a finished recording:

```
Browser timestamp (page monotonic µs, sessionUs)
  -> controller clock        (clock samples: RTT midpoint offset + uncertainty)
  -> OBS recording observation (RecordStateChanged / GetRecordStatus duration, timed on the controller clock)
  -> visible marker verification (FFmpeg decode of search windows; each marker frame is one timing sample)
  -> actual video timestamp  (ClockMap per page clock + recording interval; SpatialMap per geometry revision)
```

Search windows come from the OBS estimate when one exists, otherwise the first/last two minutes; missing markers get a second pass predicted from found ones through `sessionUs`. Detection runs downscaled, then re-reads each found marker at full resolution for geometry. Per interval: two consistent markers give a `ClockMap` (`SYNCHRONIZED` within ±100 ms uncertainty and 150 ms drift, else `APPROXIMATE`); markers that disagree (rate error over 0.2 %, e.g. OBS paused inside the interval) never produce a map; one marker is `APPROXIMATE` with an unmeasured-drift allowance; no marker but controller samples plus an observed OBS start is `ESTIMATED` (±RTT/2 + 300 ms engineering allowance); otherwise `UNSYNCHRONIZED`. Events while OBS was paused/stopped are `NOT_IN_VIDEO`. `TEST_FIXTURE` maps still need the explicit opt-in to authorize exact timing or coordinates.

`buildEventEvidence` turns each non-marker event into evidence: video time, confidence, uncertainty, target role/label, click point and target rectangle in video pixels (or labelled uncalibrated browser pixels), and for clicks a 4 s verification window, a local pixel-change check (`VISIBLE_CHANGE_AFTER_CLICK` / `NO_VISIBLE_CHANGE_DETECTED` / `NOT_CHECKED`) and suggested frame times. A detected change is not success; the note says so and the Director still has to inspect frames.

`obs.ts` implements opt-in OBS WebSocket v5 RPC 1 with Node's WebSocket implementation. It creates no connection at import or construction. Endpoint validation requires `ws://127.0.0.1:<port>`; the server must advertise an authentication challenge, and the caller must explicitly supply its password. Authentication strings are derived in memory and never logged or persisted. The bridge does not read OBS configuration or stored secrets, start OBS, enable its server or change scenes/settings.

After `connect(endpoint, password)` authenticates, the bridge verifies `GetVersion` capabilities and returns the measured `GetRecordStatus`. Before that it reports `NOT_CONNECTED`. Filtered output-state observations omit recording paths, scene names and arbitrary server fields. Scene-collection changes block requests until the change completes; scene/transform changes invalidate calibration. Even a successful status response retains `mediaSync: UNVERIFIED` because OBS timecode is not actual frame-marker verification.

Recording mutation is limited to `START`, `STOP`, `PAUSE`, and `RESUME`. `control(action, sessionId)` requires an `authorizeControl` callback from the authenticated application UI and a matching approved session/action. The default callback denies all controls. Do not derive approval from Director output or treat engineering fixture actors as owner approval. The controller must connect this callback to explicit real owner intent. Requests are bounded; uncertain timed-out actions never retry automatically. Call `disconnect()` on revocation/app shutdown. Independent recording/import does not require this bridge.

All current OBS tests use a synthetic protocol socket. No real OBS endpoint has been connected or controlled by this implementation run. Native OBS authentication/setup, explicit recording-control authorization, actual session observation and the controlled ten-minute pause/resume marker benchmark remain **LIVE_CAPTURE PENDING**.

Source checked 2026-09-26: [official obsproject WebSocket v5 protocol](https://github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md), including authentication, GetVersion, GetRecordStatus, recording requests, event subscriptions and record/scene events. Code is original and no downloaded implementation was executed.

