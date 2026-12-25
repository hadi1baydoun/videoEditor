# Exact approvals and bounded credit accounting

It does not grant source rights, factual-claim approval, privacy consent, real paid voice or publishing permission. `REAL_OWNER_MEDIA` approval fails closed with `DIRECTOR_PROVENANCE_REQUIRED` until a trusted Director proposal and the required real evidence/rights are connected. No client flag can bypass that boundary.

`ApprovalStore.approve` requires the selected version ID, exact plan hash, expected latest version, optimistic approval revision, a request ID and an explicit scope-specific action. A restore has a different version ID even when its plan hash matches an older version; it inherits no approvals. Replaying the same request returns its original record and does not advance a later version. Reusing an ID for a different action fails. Records are append-only; idempotency aliases retain their original request hashes.

- PLAN covers source order, timing, highlights and validated additional visual operations. The current fixture plan is silent. The UI exposes compiled source/output intervals, holds, operation parameters and plan hash.
- CONTENT additionally binds the checked rendered asset ID and SHA-256. The current QA prerequisite is `LOCAL_DRAFT_CHECKED` for that plan hash; this is technical validation, not a claim that a model inspected the imagery.
- TECHNICAL_FORMAT binds a group of exact profile definitions, profile hashes, artifact hashes and the current content approval. `requireTechnical(projectId, versionId, subjects)` is the export gate; a generic scope check must never authorize arbitrary profiles. `registerTechnicalPreview` is a trusted renderer-only hook with no HTTP writer. A renderer must validate its own artifact/profile before registration. Platform policy remains explicitly unverified for the local draft.

The approval API uses the controller's existing local-session and CSRF hooks. The selected-version UI callback reports `{projectId, versionId, planApproved, loading}` so a caller can disable rendering until the current version has a persisted plan approval. The server and worker must independently call `require(projectId, versionId, 'PLAN')` before new work.

## Credit ledger boundary

`CreditLedger` is durable accounting with **no network calls**. A silent-plan approval contains `authorizedCredits: null`. A separate explicit TEST monthly ceiling and TEST credit permit are required even for accounting tests. No real allowance defaults exist. The permit binds the exact speech request hash, plan approval/version/hash, maximum credits and expiry; the speech hash includes the exact text, voice, model, settings and pronunciation inputs. Fixture accounting numbers are test data, not money spent or a real provider entitlement.

`prepare` acquires SQLite's write lock before checking limits and atomically writing PREPARED. It enforces both per-permit cumulative credits and the global actor-specific monthly ceiling. Repeated exact operation IDs return the prior reservation; changed content conflicts. A repeated request hash cannot generate a second reservation while PREPARED, SENT, UNKNOWN or SUCCEEDED. A known FAILED request requires an explicit reference to the latest failure before another attempt; a charged failure still consumes its actual credits.

The trusted provider adapter must persist `markSent(id, expectedRevision)` before a single outbound attempt. Repeated sends fail. Only PREPARED may be cancelled with a known zero charge through `failBeforeSend`. A timeout, interrupted SENT record or ambiguous service result becomes UNKNOWN and retains the complete reserved amount. Restart recovery performs SENT → UNKNOWN and never retries. There are no browser endpoints for sending, marking success, declaring actual usage or releasing uncertain charges.

Only `settle` accepts a trusted provider receipt containing actual credits, request ID and receipt hash. Actual usage is nullable until known; a missing receipt is not zero. Reconciliation may complete after the plan or permit expires because historical cost remains real. Provider overruns are stored truthfully and freeze new preparation/sending for accounting review; the current slice has no unfreeze endpoint. Receipt IDs cannot settle two reservations and terminal records cannot be overwritten by conflicting receipts.

Accounting months use UTC at preparation/send. Unresolved prior-month holds remain encumbered in later months, and an unsent PREPARED record cannot be sent across a month boundary. Known actual charges remain attributed to their original request month. These conservative rules do not assert a provider's billing calendar.

Current routes expose TEST ceiling/permit/reservation preparation solely for fixture integration. Real projects cannot create these permits, and the native speech adapter must refuse TEST authority. The ordinary UI has no paid budget controls. Future live execution needs separately verified voice/rights/egress/allowance prerequisites and trusted Director provenance; that integration is not asserted here.

## Verification

`node --import tsx --test tests/approvals.test.ts` exercises exact/idempotent approvals, restores, stale heads, content and profile hashes, fixture/owner isolation, no default allowance, per-permit/global bounds, two simultaneous SQLite worker reservations, receipt reconciliation, crash/UNKNOWN behavior, overrun freezes, UTC rollover, local auth/CSRF and absent browser spend/settlement routes. Contract fixtures contain metadata rather than media proof.
