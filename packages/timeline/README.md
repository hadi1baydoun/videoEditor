# Structured timeline and local renderer

Registry 1.1.0 defines 32 strict supported operations. Source trim/split/speed/ hold/concat, camera and bounded keyframes, annotations, titles/chapters/lower thirds/CTA, source panels/insets/split, trusted metrics/series/comparisons/chart annotations, measured subtitles, cut/fade/slide and approved opaque/blur/tracked regions have executable compiler and composition paths. `privacy.auto_track` and arbitrary shell execution remain explicitly unsupported.

Existing schemaVersion 1.0 plans preserve parsed JSON and field order when
`operations` is absent. Core delegates validation to `compileTimeline`.
Controllers supply immutable source metadata and persisted `CompileContext`;
plans cannot create approvals, facts, caption timings, masks or rights. Numeric
creative text is rejected. Metrics and charts resolve exact approved facts and
structured series with matching units, scopes and readable evidence records.

Source times use relative microseconds and rational rate arithmetic; the master
clock is integer 30 fps output frames. `outputFrameToSources(map,frame)` returns
all visible contributors, including both transition/split sources and fixed
hold timestamps. A targeted revision must select its clip when more than one
contributor is present. A temporal map alone is not proof of a UI event outcome.

`renderComposition`/`renderTimeline` accept `sourceMetadata`, `compileContext`,
`approvedProduction`, `playbackMaps`, `brand`, `managedRoot` and
`onCacheDirectory`. The controller resolves scoped opaque local asset URLs,
mapped normalization aliases and the version-bound brand snapshot. Real media
requires verified native-to-proxy maps. The core loader requires the current
full-display CRF17 normalization profile. Rendering selects a measured upright
proxy frame and transforms every source crop, motion path, annotation, arrow
direction and privacy region using its recorded orthogonal source transform.
Display geometry preserves measured sample aspect ratio and callouts stay
upright. Dropped frames retain
explicit nearest-frame semantics; no continuous original-frame accuracy is
invented. The output manifest binds actual source/proxy maps and brand hashes.

Approved masks apply even when a plan omits mask operations. Tracked regions
require a reviewed, bounded keyframe path inside the approved conservative
envelope. Blur supports reviewed radii and opaque masks are applied last.
Frame uncertainty expands masks conservatively. Automatic tracking is not
claimed. Dense split panels cannot silently override simultaneous cameras.

`ApprovedProduction` is an immutable backend-resolved contract separate from
the original plan. Exact plan/production approvals, measured audio hashes,
slots, caption timing and approved mix lineage bind the actual render. Missing
or overlong required speech fails instead of silently producing a silent final.
The renderer plays approved tracks; the audio service owns acquisition, mixing,
listening reviews and current voice rights. Translated sidecars preserve exact
approved cue groups and offsets; one reviewed language is burned at a time.

Local Chrome/Edge and pinned Remotion 4.0.529 are used with concurrency two,
bounded caches and a loopback-only content policy. Bundles live under the
configured managed root and are registered for lifecycle management. No font,
image, provider or media is fetched from the public network by the composition.

## Verification state

Fixtures never satisfy those live gates.

Focused rotation repair on 2026-09-26 passed all eight tests in `packages/renderer/normalization.test.ts` and `tests/ingest.test.ts`. FFmpeg 9's legacy `rotate=90` metadata assignment had created no display matrix; fixture construction now uses its documented input `-display_rotation:v:0 90` option and asserts raw native side data before testing normalization. Parsing was unchanged. The native upright/SAR/privacy frame was inspected.
