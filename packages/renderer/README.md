# Renderer and reusable visual intervals

`renderComposition` still compiles and validates the complete plan against the
controller-resolved source metadata, privacy policy, claims, production, native
playback mapping and brand. Approval and source-byte checks occur in the calling
controller before rendering, including before a cache hit. Browser requests stay
inside the opaque, token-scoped loopback asset server.

With verified source metadata and a configured `managedRoot`, the integrated
renderer now uses actual rendered visual intervals. It divides the output at
source/effect/transition boundaries and a fixed 150-frame grid. Remotion renders
each missing interval using its original absolute output frames. A hold, moving
camera, caption or transition therefore retains exactly the original clock.
Changes to one interval can reuse unchanged intervals in another version of the
same project. A duration edit may conservatively invalidate shifted intervals.

The content key includes the active compiled source clips and hashes, native
playback maps and proxy hashes, source geometry, active operations and trusted
data, all applicable approved privacy policies, active legacy highlights, brand
and actual logo bytes, output geometry/clock, project/evidence identity and
global layout dependencies. Current layout reserves the lower text lane even
when its text is inactive; that dependency is deliberately global. It excludes
expiring HTTP tokens, unused sources/operations, version IDs and audio-only
tracks. Caption pixels are included. The resource fingerprint hashes the actual
bundle, browser engine resources, native compositor, FFmpeg/ffprobe and installed
font files, including fallback fonts used for non-Latin text.

Native intervals use PNG capture, explicit BT.709, H.264 CRF23, yuv420p and the
veryfast software preset. Each entry must pass exact frame count, geometry,
codec, start-time and duration checks, a complete native decode and SHA-256.
Every reuse repeats these integrity and decode checks. Video packets are then
concatenated without another video encoding pass, with final frame/timing/decode
validation. The current approved audio is rendered separately by the shared
`FactoryAudio` component at its original sequence offsets to 48kHz PCM, then
freshly encoded to AAC and muxed. Audio is never taken from the visual cache.

Entries live below `cache/visual-segments/<dependency-hash>/<attempt-uuid>`.
Atomic JSON journals progress through RENDERING, VALIDATING and READY; a crash
before READY cannot create a hit, even when a complete-looking MP4 exists. Failed
or corrupted attempts remain FAILED/INVALID and a new owned attempt is created.
No recovery deletes media or promotes an unverified orphan. Independent runs
use separate attempt directories; calls within the same process serialize only
for the same key. At most 100 interrupted attempts per key are admitted before
requiring inspection/managed cleanup. Paths are checked against the real managed
root before reuse. The `onVisualCacheDirectory` hook registers both interval and
assembly work under the existing `RENDER_SEGMENT` retention/cleanup policy;
cleanup remains explicitly previewed and excludes live jobs. Journals are local
regenerable cache, not project assets or approval records.

The returned `renderManifest.visualCache` records resource hash, interval keys
and media hashes, hits/misses, reused/rendered frame counts and elapsed time.
Diagnostic hit counts do not change the semantic identity; exact resource and
media hashes do. Legacy callers without managed-root/source provenance use the
original uncached render path. Derived delivery layouts currently retain their
separate original-source render path and profile deduplication.

Focused verification: `node --import tsx --test packages/renderer/segment-cache.test.ts`. The native fixture proves visual-only reuse, fresh changed audio at its measured slot, exact unchanged pixels, and recovery from deliberately corrupted and incomplete cache entries.

Primary API reference checked 2026-09-26:
https://www.remotion.dev/docs/renderer/render-media (inclusive frame ranges,
audio-only WAV, explicit image format and color-space conversion).

