# Create missing scenes

Implemented as an optional project setting in the Simple workspace, default **Off**. Ordinary editing remains available. Director Plan V2 reports `missingSceneGaps` regardless of the switch and can propose up to six referenced, purposeful inserts when enabled. Scene plans retain the intended explanation, method, placement, duration, references and settings/brand/provider snapshots.

Local graphics use reusable explanation, process and comparison compositions. Approved brand colors, wordmark, raster logo and the selected installed font are rendered as exact local layers. Graphics are rendered at 1920 × 1080 / 30 fps and redrawn in delivery compositions, including a stacked portrait layout. Screenshots must come from the exact supplied sanitized evidence. Genuine recording inserts are rendered through the existing source masks, cleanup and mapped playback path. AI footage is labelled illustrative; it cannot stand in for real product steps, results, prices or screenshots.

Enable scene-image sharing in the project controls for actual Director visual review. Existing reference-image permission is also required. A current native Director vision authority is required to accept any candidate. Rendering does not mean quality acceptance: full decode, cadence, geometry, BT.709 output, temporal luma-change heuristics and chronological/adjacent frame samples are combined with a schema-validated native review of relevance, readability, consistency, factual accuracy, malformed output, flicker, motion, text integrity and reference quality. These are runtime feature checks, not an assertion that they have run or that samples establish continuous semantic coverage. Failed candidates are bounded by the saved/current attempt limits; cinematic failures can use a referenced graphic replacement. Rejected candidates and unresolved reasons are retained.

## Optional AI footage configuration

No cinematic provider is enabled or contacted by implementation. Graphics need no cinematic key. To configure the Replicate image-to-video adapter:

1. Copy `config/scene-generation.example.json` to `config/scene-generation.json` (gitignored).
2. Pin a real version of `bytedance/seedance-1-pro`. The adapter checks that the version belongs to this supported video model and verifies the configured input fields before dispatch. Arbitrary LLM models are not accepted.
3. Set the image/prompt/duration input names from the pinned model's API schema. Use `lastFrameInput: null` unless that exact version supports a boundary frame. The selected provider supports five- or ten-second shots; shorter planned inserts use the next supported duration and trim locally. Exact text and logos are rendered locally over the result. No model-generated audio is used for illustrative shots.
4. Set fixed output parameters, preferably 1080p. Set `maxChargeMicrousd` to an audited **upper bound** covering a ten-second request with those parameters and the provider request deadline. It is not a guessed price. One USD is 1,000,000 micro-USD. Confirm the model's applicable media rights with `rightsConfirmed`.
5. Put `REPLICATE_API_TOKEN` in the owner-managed local `.env` or process environment. The secret follows the existing local credential loader and is never returned to the browser, Director or exports.
6. In the project, choose Graphics + AI footage, allow scene-image sharing, and save the separate generation cap. A real supplied sanitized reference is selected and visually reviewed before motion generation. Missing reference material is reported rather than replaced with an invented factual image.

The official [Replicate predictions API](https://replicate.com/docs/reference/http/) defines create/poll/cancel and version-pinned predictions. The official [Seedance model page](https://replicate.com/bytedance/seedance-1-pro/api/schema) describes image-to-video support, five/ten-second durations and 1080p output. No SDK or dependency was added.

## Spending, recovery and edits

SQLite reservations atomically include all reserved, ambiguous and committed request ceilings. Both the project’s current cap and the job’s saved cap apply. Off cancels queued/running scene jobs and is checked again immediately before paid dispatch. Turning Off cannot undo an already dispatched provider request or its charge. Cancellation requests are sent for known active predictions; uncertain charges remain reserved. A provider timeout with no prediction ID is never blindly replayed. Refresh provider request status performs read-only reconciliation of known prediction IDs; an ambiguous dispatch without an ID requires owner/provider reconciliation and retains its reservation.

Replicate does not provide an actual invoice amount through this prediction response. Consequently actual cost is recorded as unknown, and committed ceilings are labelled **ceilings**, not actual spending. The application enforces its request allowance against the configured upper bounds; a truthful bound is required from the provider configuration. It cannot cap a provider invoice independently of that configuration.

Scene jobs use the existing persistent queue and cancellation system. Cache identities include actual content, reference hashes, brand/style, pinned provider/model/version and output settings. Explicit Regenerate bypasses accepted cache reuse but cannot reset attempt limits or release uncertain charges.

Accepted inserts become normalized immutable media sources in the canonical segment timeline. Narration is fitted using measured configured TTS audio in the automatic production path. Existing narration/captions and music cues move with the insertion; original source-time masks and cleanup remain intact. Scene captions and SRT/VTT entries are labelled `SCENE_WINDOW_NOT_WORD_ALIGNED` when the existing generic TTS provider has no word alignment. Keep/Remove/Regenerate create a new preview run from the saved Director base and require fresh final owner approval. Existing exports and original media remain preserved. Delivery manifests retain the immutable insert plans, settings, references, provider provenance and cost records.

## Implementation execution limits

