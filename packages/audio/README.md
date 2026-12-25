# Local measured audio and captions

This package makes no network, TTS, ASR or model calls. The configured production voice remains inactive. The backend must resolve asset IDs, approval/rights records and alignment receipts from its own store. Do not accept authorization objects, hashes, receipt claims or executable paths directly from an HTTP client or Director response.

## Backend API

```ts
import {LocalAudioProcessor, segmentMeasuredAlignment, exportSrt, exportVtt} from './packages/audio/index.js';

const audio = await LocalAudioProcessor.create(store.root); // uses core media tools()
const input = {
  id: storedAsset.id,
  sha256: storedAsset.sha256,
  role: 'NARRATION' as const,
  authorization: {
    kind: 'APPROVED_LOCAL_AUDIO' as const,
    approvalId: verifiedApproval.id,
    rightsId: verifiedRights.id,
  },
};
const measured = await audio.analyze(input, signal);
const result = await audio.normalize(input, {}, signal);
// Commit only successful results with the existing core commitFile boundary.
// Its outputPath is an app-created cache file, never an input supplied by a user.
```

`AudioAsset` has only `id`, `sha256`, `role` (`NARRATION`, `MUSIC`, `MIX`) and `authorization`. Test actors use `{kind:'TEST_FIXTURE'}`. The boundary rejects mixed real/fixture provenance. Real local assets require both an approval ID and a rights ID, including owner-created speech. These IDs are references, not proof on their own: the backend must check their project, asset hash, eligibility, expiry and intended use.

- `capabilities(signal?)`: checks actual native filter availability; throws if any required audio filter is missing. Successful processing separately proves codec/muxer support for that operation.
- `analyze(asset, signal?)`: probes duration/rate/channels and runs actual FFmpeg loudness, true-peak and sample-peak measurement.
- `normalize(asset, {integratedLufs?,truePeakDbtp?,loudnessRangeLu?}, signal?)`: measured two-pass normalization; defaults −16 LUFS, −1.2 dBTP and 7 LU. FFmpeg may choose dynamic mode when linear constraints cannot hold. The actual mode is reported. Post-measurement must stay within 1 LU, at/below −1 dBTP, and within 1 ms of the source duration.
- `fade(asset, {fadeInUs?,fadeOutUs?}, signal?)`: half-sine fades, defaults 150/500 ms; overlapping or out-of-range fades fail. The caller must review speech endpoints to avoid fading syllables.
- `mix(narration, music, {musicBelowNarrationDb?,musicFadeInUs?,musicFadeOutUs?,duck?}, signal?)`: gains music using measured integrated loudness (default 16 dB below speech), applies fades, optionally runs a fixed sidechain compressor, and mixes onto the narration clock. Short music gets silence padding, not a hidden loop or download. The final true peak must be ≤−1 dBTP. Excessive gain and clipping fail with a review error.

All processing uses fixed argument arrays with a small numeric option schema; there are no arbitrary filters, command strings, URLs or source/output paths. Inputs are resolved as `assets/<sha256-prefix>/<sha256>` and verified before and after processing. WAV/FLAC/MP3/Ogg signatures and demuxers are allowed; playlists and other formats are rejected. Limits are 512 MiB/input, one mono/stereo stream, 30 minutes, 4 MiB diagnostics/stream and a bounded child timeout. Only that child is cancelled. Subprocess environment uses an OS allowlist and carries no provider tokens. Cache directories reject links, outputs use fresh UUID folders, and the processor never deletes or replaces originals.

`AudioOutput` includes a cache output path, output SHA-256/size, input hashes, approval IDs, measured analysis, command evidence and `listeningStatus:'PENDING'`. The parent commits this to the asset store, persists source dependencies, and binds it to a job/version. A failed result must not be indexed as a successful output. Failed owned cache files remain available for normal app cleanup.

Measurement uses a canonical 48 kHz stereo interpretation. `sampleRate` and `channels` describe the probed file; `measurementLayout` records that loudness/peak measurement layout. A mono source can therefore measure differently after the standard stereo conversion. Durations below 10 seconds are labelled `SHORT_CLIP_LIMITED`; the cutoff is a conservative project interpretation, not a platform mandate. Silence/unmeasurable loudness remains null and blocks normalization. No measurement claims pleasantness, pronunciation or intelligibility.

## Measured caption API

`segmentMeasuredAlignment(input)` takes strict schema version `1.0`, audio ID/hash/measured duration, `language` (`en`, `ar`, `fr`, `es`), original/normalized/display text, character alignment, receipt provenance, optional complete normalization spans and a readability profile. `alignment` has `characters`, `characterStartTimesSeconds` and `characterEndTimesSeconds`; arrays must exactly cover the normalized text. Missing/null values, another audio hash, invalid bounds, zero-length spoken characters and nonmonotonic timing block synchronized captions. No words-per-minute fallback exists.

All text offsets count Unicode code points. Identical text gets an exact identity mapping. Changed pronunciation/display text requires ordered, contiguous, nonempty spans covering all three texts. An expansion such as `$10` to `ten dollars` is one atomic mapping span and cannot be split across cues. Insertions/deletions must be represented within a surrounding nonempty span; unsupported/ambiguous mappings fail. Cue boundaries use actual character endpoints and prefer clauses; a bounded solver enforces line length, reading speed and duration without stretching timestamps. Unreadable text returns `CAPTION_READABILITY_BLOCKED`.

`validateCaptionTrack(track)` rejects unknown fields and validates cue bounds, overlap, unique IDs/groups, complete mapping coverage, text consistency and the declared readability profile. `translateCueGroups(source, supplied)` accepts supplied text keyed to every semantic group, language, receipt ID, nullable approval ID, optional profile and glossary (`source`/`target`). It makes no translation call. Timings remain inside the original spoken cue. Numeric token additions/removals/changes and missing glossary terms fail; locale-specific numeric rewriting needs a separately reviewed mapping instead of silent conversion. Even supplied approval references do not change the returned `PENDING` review state. Store owner review separately after resolving the reference.

Translations retain the original/spoken/source-display mapping; cue `text`/`lines` are the supplied translated display, linked by `groupId`. The `translation.sourceTrackId` identifies that distinction. No translated text is claimed to be the generated spoken text.

`exportSrt(track)` and `exportVtt(track)` return UTF-8 buffers, escape caption markup, and quantize timestamps to nearest milliseconds (≤0.5 ms rounding). Arabic keeps its logical character order with RLM direction marks and WebVTT end alignment. `renderShapingStatus:'NOT_VERIFIED'` remains explicit: sidecar serialization does not prove font coverage or Arabic shaping in the preview. Times use only the generated-audio clock; the renderer must map this clock through the approved output timeline. There is no implicit source-video offset.

## Verification and remaining gates

Run `node --import tsx --test tests/audio.test.ts` and `node ./node_modules/typescript/bin/tsc --noEmit --pretty false`. The tests run actual configured FFmpeg on 12-second sine bursts/harmonics, measure PCM results, check fades and compare the music frequency with/without ducking. These are `TEST_FIXTURE`, not real speech. No ElevenLabs request or spend occurs.

Real provider timestamps tied to approved generated speech, approximately 150 ms anchor verification on real speech, selected/development voice access, commercial allowance, actual listening, reviewed translations and rendered Arabic shaping remain pending. This package alone does not satisfy AT-024/026/027/028/031 in full.

Implementation checked against official FFmpeg documentation on 2026-09-26: [loudnorm](https://ffmpeg.org/ffmpeg-filters.html#loudnorm), [sidechaincompress](https://ffmpeg.org/ffmpeg-filters.html#sidechaincompress), [afade](https://ffmpeg.org/ffmpeg-filters.html#afade-1). Installed full tool used for tests: FFmpeg 9.0.2 essentials build.

