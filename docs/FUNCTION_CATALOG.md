# Function catalog

## Design rule

Functions implement transformations; they do not magically solve semantic questions. `detect_static_spans` proposes candidates. The Director decides whether a candidate is expendable; `source.trim` executes the approved decision. `visual.zoom` follows an approved target/path; it does not assume every click deserves a zoom.

The registry is versioned, introspectable and schema-validated. Every function specifies inputs, outputs, constraints, dependencies, cost class, cancellation, idempotency/cache key and failure codes. Never accept arbitrary code, shell command strings, raw FFmpeg filter expressions or remote scripts from an AI plan.

## Function families — mandatory implementations

| Family | Required operations | Important contract |
|---|---|---|
| Ingest | `ingest.import`, `media.probe`, `media.proxy`, `asset.hash` | immutable source, stream verification, preserved time map |
| Local analysis | `detect.scenes`, `detect.static`, `detect.audio`, `frames.extract`, `frames.contact_sheet` | candidates plus provenance/coverage, not semantic certainties |
| Evidence | `evidence.crop`, `evidence.expand_window`, `evidence.link_claim`, `evidence.validate` | actual pixels, bounded requests, uncertainty retained |
| Source edits | `source.trim`, `source.split`, `source.concat`, `source.speed`, `source.hold` | half-open intervals, no source modification, explicit speed/hold |
| Camera | `visual.zoom`, `visual.pan`, `visual.reframe`, `visual.fit` | calibrated regions, source/output transforms, readable limits |
| Emphasis | `visual.highlight`, `visual.arrow`, `visual.dim_surroundings`, `visual.callout` | avoid obscuring evidence; target must exist at displayed time |
| Text | `text.title`, `text.subtitle`, `text.chapter`, `text.lower_third`, `text.cta` | measured overflow/safe area, brand rules, escaped text |
| Layout | `layout.panel`, `layout.split`, `layout.inset`, `layout.metric_card` | alternative to destructive portrait crop |
| Motion | `motion.keyframes`, `transition.cut`, `transition.fade`, `transition.slide` | approved bounded parameters, no distracting default motion |
| Privacy | `privacy.mask`, `privacy.blur`, `privacy.track_region` | safe region continuity; untrusted tracking triggers review |
| Charts | `chart.series`, `chart.comparison`, `chart.annotation` | approved structured data only; label units/range/source |
| Voice | `voice.preflight`, `voice.estimate`, `voice.generate`, `voice.cache_lookup` | exact chosen voice, spend permit, actual request results |
| Captions | `caption.align`, `caption.segment`, `caption.layout`, `caption.translate`, `caption.export` | actual-audio timing, normalization, review status |
| Music | `music.search`, `music.inspect_rights`, `music.acquire`, `music.analyze`, `music.rank` | authorized sources, rights ledger, no paid automatic acquisition |
| Audio | `audio.resample`, `audio.normalize`, `audio.duck`, `audio.fade`, `audio.mix`, `audio.measure` | measured loudness/peaks, no distorted speech |
| Compilation | `plan.validate`, `timeline.compile`, `timeline.fit_narration`, `timeline.map` | explicit clocks/overlaps; no invented source time |
| Render | `render.preview`, `render.frame`, `render.segment`, `render.final` | exact version/hash, same semantic composition |
| Derivatives | `short.select_candidates`, `short.compile`, `profile.validate` | semantic approval, profile-aware story and readability |
| QA | `qa.media`, `qa.audio`, `qa.captions`, `qa.layout`, `qa.claims`, `qa.rights`, `qa.manifest` | checks report measured scope; no fabricated universal proof |
| Export | `export.package`, `export.thumbnail`, `export.sidecars`, `export.verify` | local files, checksums, metadata and rights attribution |
| Learning | `feedback.record`, `metrics.import`, `metrics.fetch_authorized`, `preferences.propose` | real data and contextual recommendations |

Translation and semantic short selection may call the Director through the existing bounded subscription layer; they are registered workflows, **not deterministic intelligence**. Voice generation is a metered external service. Classify these accurately in the registry instead of pretending everything is pure local arithmetic.

## Capability expansion without runtime coding

Most variation comes from composing existing primitives and parameters. Registry functions can be extended by future engineering changes with tests/versioning. When the Director asks for an unknown operation, the product shows a capability gap and a supported alternative, not arbitrary generated source code.

## Timeline compilation

1. Validate all source references, rights, intervals, coordinates, claims and current approvals.
2. Resolve narration segments to actual audio and alignment.
3. Compile source and synthetic graphic/hold beats into an output timeline; fit narration and transitions.
4. Build profile-specific layouts and readable caption lanes.
5. Produce a deterministic render manifest and source-to-output maps.
6. Validate duration, crossfade overlap, audio/caption alignment and missing assets before rendering.

Cuts and speed changes must be frame-aware. Stream-copy operations are allowed only when boundaries/codecs permit exact behavior; otherwise re-encode. Normalize variable-frame-rate recordings for editing while preserving the original timestamp map.

## Rendering and cache

Use Remotion for reusable visual compositions and FFmpeg for media/audio operations/finishing as appropriate. The AI emits structured values; code builds the composition. Pin renderer/browser/font/FFmpeg versions for reproducibility.

Cache successful operation outputs by content and relevant settings. Do not promise bit-identical output across different encoders/hardware; demand semantic/layout consistency and repeatable tests under the pinned environment.

Preview: same edit/narration/masks/captions, lower rendering cost. Final: approved delivery profile. Avoid repeatedly transcoding the original at every edit; compile transformations and share assets. Reuse portrait encodes when multiple platform profiles truly match.

All assets used during render should be resolved locally in advance. Disable arbitrary remote page scripts, fonts and network assets in renderer contexts. No secret access from browser composition code.

## Audio/timing fitting

Estimate duration for the proposal; after speech generation, use the measured waveform length. Adjust safe holds, beat spacing or minor permitted delivery changes. Never crop a sentence silently to fit a pre-chosen duration. Material script/duration changes return for approval.

A voiceover can start over a stable screen before a click and finish after a result. Keep semantic correspondence rather than anchoring every sentence to click time. Regenerate only affected narration segments on revision.

## Output profiles and readable reframing

A portrait result is not a center crop of a landscape screen. Choose among region tracking, fit-with-callout, stacked panels or inset context. Preserve labels and context for important numbers. Limit zoom when source resolution would become unreadable; switch layout rather than upscale endlessly.

Represent safe areas as versioned project profiles, not claims about fixed platform overlays forever. Store crop previews and QA thumbnails so the owner can judge readability before final export.

## Failures and corrective actions

Typed failures include `INVALID_SOURCE_RANGE`, `STALE_APPROVAL`, `UNCALIBRATED_COORDS`, `UNSUPPORTED_OPERATION`, `MISSING_EVIDENCE`, `RIGHTS_UNVERIFIED`, `INSUFFICIENT_CREDITS`, `DISK_LOW`, `DECODE_FAILED`, `RENDER_FAILED`, `CAPTION_OVERFLOW` and `QA_FAILED`.

Automatically correct only deterministic safe issues within approved policy, such as reducing overflowing caption line length or retrying a crashed local render once. Corrections must be logged. Material semantic changes need a new draft/review.
