# Local evidence and fact consistency

These modules implement composable local workflows.

`extractEvidence({managedRoot, source, privacy, requests, executables, signal})` reads a hash-verified immutable asset, applies the approved privacy policy in source coordinates at the actual frame PTS, and atomically creates PNG frames under `cache/evidence/<id>/`. Crops and contact sheets read only the sanitized PNGs. The manifest has no absolute source/output paths; private local mappings and command records are stored separately. Source hashes are rechecked after processing. A caller must supply real probe dimensions/timebase/start offset and a persisted privacy approval; test actors are accepted only for `TEST_FIXTURE` sources.

Before owner review, explicitly pass `mode: 'LOCAL_PREVIEW'` and a source-bound privacy record with `actorKind: 'LOCAL_SYSTEM'`, `approvalId: null`, `masks: []`, and `reviewRequired: true`. This produces unredacted local preview images with `privacyApprovalStatus: 'PENDING'`. Every external delivery attempt against that manifest is rejected. An approved privacy policy must regenerate sanitized evidence as a new manifest before any image can be delivered; a pending preview cannot be relabelled by the delivery function.

`overviewSamples()` and `windowSamples()` make bounded requests. `extractPts()` records actual decoded frame ticks/timebase rather than assuming requested seek time is the observed frame. Normalized rectangles use a named coordinate space and transform version, and mask edges round outward. Source rotation is disabled during extraction to preserve that raw-source coordinate space; integration must present and approve the same coordinate convention.

`analyzeLocalCandidates()` runs local freeze, scene-change, and optional audio-silence filters. It returns `REVIEW_ONLY` heuristics. A silent source produces an explicit no-audio candidate and is never automatically cut. No function declares a click, spinner, low motion, or repeated action successful or expendable.

`coverage()` distinguishes sampled points from inspected points and lists uninspected gaps. A crop or contact-sheet inspection does not silently mark full frames or intervening video as watched. `recordDelivery()` requires exact artifact hashes plus current source/privacy consent and required image-review hashes. `recordInspection()` requires an observation record and prior image delivery for a provider actor. These functions validate bookkeeping; they do not manufacture transport/vision proof. Only the actual adapter may create delivery receipts after image-content transmission, and its capability observation must reference a real vision test. Owner inspection/consent must come from an explicit persisted action.

`validateNumericClaim()` checks exact decimal values, units, scope, readable inspection provenance, evidence class, conflicting observations, and mismatched numbers inside the claim text. Event records cannot support result claims. It validates consistency with recorded facts; it cannot read pixels or certify that the supplied observations are true. Semantic correctness and live provider access remain separate gates.

`MediaRunner` is injectable for contract/failure tests. The default runner uses bounded child processes with argument arrays, local file/pipe protocols, and a small OS environment allowlist. No source is sent externally by these modules.

Run `node --import tsx --test tests/understanding.test.ts` for geometry, privacy lineage, coverage, claims, heuristics, and filesystem rejection tests. Real media/privacy pixel verification must also pass before marking corresponding tasks complete.

