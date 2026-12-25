
## Interrupted speech recovery

`recoverSettledSpeech()` repairs retained cache metadata when the durable credit ledger is already SUCCEEDED and the request, actor, audio hash and native receipt match. It neither loads a key nor performs a request. `SegmentedSpeechGenerator.generate()` uses that repair before considering a stale SENT/UNKNOWN cache state, so a crash after settlement cannot cause another paid request. A corrupt or missing artifact remains blocked.

`reconcileSpeechHistory()` is a separate explicit GET-only path. Its trusted backend authorization callback must match the persisted project/draft and confirm that its worker is inactive. The helper looks within a bounded provider-history time/voice/model window, requires the exact retained provider request ID, fetches that history item and its existing audio, and verifies text/voice/model, counters and any retained audio hash. Only actual returned usage settles the ledger. Caption alignment comes from the original response or official history alignment; absent or invalid alignment still blocks synchronized captions.

No request ID, missing/deleted history, denied history permission, conflicting usage/audio, pagination limits and unknown provider states preserve the unresolved hold. A similar text or timestamp does not identify a billable request. No history deletion, paid synthesis retry, transcription or forced alignment is performed. Returned errors are sanitized. TEST transports require TEST actors and cannot create owner receipts.

These are labelled fixture transports, plus actual local MP3 decode; no ElevenLabs request or charge was made while implementing or testing this code.

Official contracts checked 2026-09-26: [history list](https://elevenlabs.io/docs/api-reference/history/list), [exact history item](https://elevenlabs.io/docs/api-reference/history/get), [existing audio](https://elevenlabs.io/docs/api-reference/history/get-audio), [official history alignment schema](https://github.com/elevenlabs/elevenlabs-python/blob/main/src/elevenlabs/types/history_alignments_response_model.py).

## Explicit production activation and pronunciation

The default remains development. The configured production identifier is read from project configuration, never substituted for a missing development voice. `SpeechService` exposes read-only production metadata inspection followed by a separate `ACTIVATE_EXACT_PRODUCTION_VOICE` action. The latter binds the configured voice, observed account fingerprint, account and voice observation hashes, model, rights statement/evidence and monthly ceiling. It is transactional, revocable and creates no speech request. Owner decisions and revocations are retained in the local rights history. No real activation was performed during engineering.

Production checks require fresh account/voice observations, commercial account eligibility, disabled overages, available voice with explicit unrestricted safety metadata, sufficient expiry horizon and its presence in an official voice search excluding custom-rate voices. A public library page or voice ID is insufficient. Unsupported metadata, unknown pricing or restricted dictionary access fails closed. Each actual new production send rechecks the account, voice and model rate using the same local key that will send the request. The exact plan, script, current rights, consent and bounded permit remain mandatory.

Observations expire after 15 minutes. Refreshing the legacy development account check invalidates the older production binding; the Speech production check can renew eligibility without silently changing the recorded owner decision. A changed account or voice metadata requires renewed explicit activation. `selectedPlanningVoice()` exposes only the valid selected planning voice; it never authorizes generation.

Pronunciation is an explicit per-segment reviewed configuration. Literal written/spoken pairs retain the immutable approved display text and a complete Unicode character map. Numerical/currency rewrites are rejected. A supplied dictionary must be an actual observed accessible ID/version on the same account; phoneme dictionaries require an officially supported model. Exact text, profile, voice, model, settings, pronunciation version and dictionary locators bind the speech cache and permit. An unsent draft may be replaced; sent or retained speech requires a new reviewed version before changing its spoken form. The native response alone supplies timing. Unexpected provider normalization without a supported exact map remains blocked rather than receiving estimated timings.

In the Speech workspace, preparation displays the exact spoken form and original script before a separate spending/egress action. Generated output still requires listening and measured-caption review. Production and development evidence are distinct; test transports can produce only `TEST_FIXTURE` records.

Read-only official contracts checked 2026-09-26: [user identity](https://elevenlabs.io/docs/api-reference/user/get), [voice metadata](https://elevenlabs.io/docs/api-reference/voices/get), [voice search and custom-rate filter](https://elevenlabs.io/docs/api-reference/voices/search), [dictionary metadata and exact version](https://elevenlabs.io/docs/api-reference/pronunciation-dictionaries/get), [dictionary model compatibility](https://elevenlabs.io/docs/eleven-api/guides/how-to/text-to-speech/pronunciation-dictionaries), [custom-rate credit multipliers](https://elevenlabs.io/docs/help-center/product/voices/voice-library/what-are-custom-rates-and-credit-multipliers). No authenticated API reads were exercised against a real account.

## Subscription subtitle translation

`packages/director/translation.ts` and `apps/server/translation.ts` prepare ar/fr/es translation from an exact reviewed English caption track, immutable narration version and measured audio lineage. Only selected cue text/timing, opaque IDs and an explicit glossary may be sent; no media or filenames are attached. Native Codex authority, subscription-only transport, exact text consent, bounded calls/repairs and quota/UNKNOWN recovery apply.

Returned translations preserve measured cue-group windows, numbers and required glossary terms. They remain drafts until a separate exact-response review writes approved UTF-8 SRT/VTT. Preparation or a model response cannot self-approve a translation.
