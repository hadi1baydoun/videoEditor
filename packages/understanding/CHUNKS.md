# Chronological source understanding

`ChunkStore.create` creates an immutable source-hash and privacy-policy-bound plan. Core windows partition the source in chronological order; context windows add bounded overlap. Defaults are 300-second cores, five-second overlap and twelve requested frame samples per chunk. Limits are 60–600 seconds per core, 1–30 seconds overlap (less than half the core), 3–24 samples, 720 chunks and 64 immutable plans per project. No manifest asserts that an interval was watched.

The **Evidence review → Chronological chunks** control selects an exact chunk and queues the existing durable `REVIEWED_EVIDENCE` worker. It extracts actual decoded frames, records requested versus decoded timestamps and immutable image hashes, and applies the approved source privacy masks. The core worker calls `recordChunkPackage` only after committing the actual package. Restart recovery can link an already committed matching package without regenerating it. Extraction is local and grants no egress permission.

The owner reviews each exact image before named-provider image consent. `prepare-summary` prepares a normal durable Director request with stage `SUMMARIZE_CHUNK`. Its response is strictly `CHUNK_SUMMARY`, `NEED_EVIDENCE` or `NEED_OWNER_INPUT`; no plan or version is created by summarization. Every observation cites a reported image inspection and an exact decoded frame point. It distinguishes observed, inferred and ambiguous statements and retains uncertainty. Additional requested images must come from the same source/privacy policy and inside the exact chunk window. They can be selected in the Director's ordinary `MORE_EVIDENCE` continuation, retaining the original chunk package, with at most four packages and 48 actual attachments total.

The actual subscription-native path uses the existing isolation, executable, model, auth, privacy, call and repair checks. Its trusted completion hook checks the strict response, native response bytes, actual attachment hashes and recorded vision-capability observation. Delivery receipts cover submitted images; inspection receipts cover only images reported inspected. Path strings, owner consent or preparation cannot write these receipts. There is no public summary or native-proof writer. Each request has at most three calls and two repairs, and ambiguous sends cannot silently retry.

Each next chronological chunk requires the immediately preceding exact reviewed summary. Review grants no factual, voice, music, spend or content approval. Reusing summary text additionally requires explicit named-provider permission for that exact summary hash, valid for seven days. Current source rights, privacy, underlying image grants and every inherited summary's permission are rechecked. Revocation of an ancestor stops later summaries from replaying its text. Portable backups preserve the history but revoke restored summary-text permissions.

Director planning can explicitly select up to 24 reviewed, authorized summaries with relevant actual images. Summaries remain untrusted historical pointers. They cannot supply approved facts or substitute for current image evidence. The UI shows extracted and reviewed chunk counts, exact sampled/inspected points, gaps, source hashes, native response provenance and uncertainties.

Migration 27 uses `evidence_chunk_plans`, `evidence_chunks`, `evidence_chunk_summaries` and `evidence_chunk_consents`. Each has `id`, `project_id`, and `json`. HTTP routes are mounted by `registerDirector` through `registerChunks`:

- `GET/POST /api/projects/:projectId/chunks`
- `POST /api/projects/:projectId/chunks/:id/extract`
- `POST /api/projects/:projectId/chunks/:id/prepare-summary`
- `POST /api/projects/:projectId/chunks/summaries/:id/review`
- `POST /api/projects/:projectId/chunks/summaries/:id/consent`
- `POST /api/projects/:projectId/chunks/consents/:id/revoke`

Verification: `tests/chunks.test.ts` generates a real 65-second synthetic video and exercises the actual local worker/extractor across two overlapping chunks. Its native-response records are explicitly synthetic protocol receipts.
