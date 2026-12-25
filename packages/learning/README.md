# Local observations and contextual preferences

Migration 13 contains publication mappings, immutable import/observation records, preference revisions and bounded hypothesis records. `registerLearning(app, store, changed)` wires authenticated/CSRF-protected routes and returns `{learning, youtube}`. Mount `LearningWorkspace` with `projectId`, the existing generic `request` helper and optional `disabled`.

## Publication and import contract

The trusted `DeliveryService.resolveExport` verifies the completed package and actual file hashes before a publication is linked or its observations are imported. A mapping records exact package manifest, export/version/plan/file/profile identities, title and thumbnail variants, platform changes and publication time. It is owner-entered evidence of manual publication, never a claim that the application posted or independently checked the remote page. Fixture mappings remain TEST. A post already mapped in the same evidence class must be unlinked before replacement; old observations stay attached to the old mapping and leave current summaries. A platform-modified/trimmed video cannot receive observations against the original export.

Routes: `GET /api/projects/:id/learning`, `GET .../learning/exports/:exportId`, `POST .../publications`, `POST .../publications/:publicationId/unlink`, `GET .../publications/:publicationId/import-template?format=CSV|JSON`, and `POST .../analytics/import` with `{format,content}`. Imports are limited to 900 KB/500 rows. Downloaded templates deliberately contain null metric values and blank report dates: they are not seeded analytics.

Canonical JSON is an array. CSV has the same named fields, using JSON cells for definitions, denominators and retention points. `canonicalColumns` is authoritative. Each numeric metric requires its own source definition ID/version/description/unit; units are counts, seconds or fractional ratios. A supplied sample size requires a named denominator. Blank CSV metrics and missing JSON metrics are null; an actual numeric zero remains zero. No formula is evaluated. Future observations, nonpositive/pre-publication windows, out-of-video retention, unknown fields and incorrect export identities fail. Re-importing an identical report is a duplicate. Conflicting values at the same publication/definition/window/report time fail without overwriting the earlier record; a later report becomes a new snapshot. Imports are atomic.

Summaries retain platform, source definition hash, content type, exact video duration, window age and window duration. They never combine different platform view counts or pretend denominator counts are known. Displayed means are explicitly unweighted means of reported values, with missing counts and individual denominators. Fourteen days is a disclosed local freshness policy, not a platform guarantee. Historical definition versions remain separate; shifted/ambiguous definitions cannot support current inferences. Unlinked reports remain preserved but are excluded from current learning.

At most five hypotheses are generated in one batch after new data. The current conservative opening rule needs three distinct comparable recent publications with reported early retention below one half and denominators of at least 30. Its output is explicitly LOW-confidence observational context, not a causal conclusion. No hypothesis is generated from absent, stale or sparse qualifying evidence. It creates only a SUGGESTED preference; applying it needs a separate explicit adoption. Expired, superseded or unlinked evidence prevents adoption/use.

## Preferences

Only pacing, opening length, context density and motion amount have writable choices. Voice, brand, rights, money, facts and approval rules have no writable learning fields. Notes and analytics metadata are untrusted text, not executable instructions. TEST/OWNER provenance is inferred from the project and cannot be supplied by a browser.

Explicit preferences and inferred suggestions retain origin, scope, confidence, evidence IDs, expiry and revision history. `POST .../preferences`, `POST .../preferences/:id/edit`, `GET .../preferences/:id/history`, and `POST .../preferences/:id/action` provide edit, disable, reactivate/adopt and restore-as-new-revision. Every change requires the current revision. A restored expired preference stays ineffective. `activePreferences(projectId,{platform,contentType})` returns one applicable choice per creative key: explicit feedback first, more-specific context second, most recent revision third. This method provides contextual suggestions; it does not mutate creative plans or protected settings.

## Official YouTube adapter

`YouTubeAnalytics` implements the installed desktop authorization-code flow with random loopback port, one-use state, PKCE S256 and the single scope `https://www.googleapis.com/auth/yt-analytics.readonly`. OAuth client configuration is read server-side from `AVF_YOUTUBE_CLIENT_ID` and optional `AVF_YOUTUBE_CLIENT_SECRET`; it is never returned or logged. No owner credentials, provider stores or `.env` files are read by these modules. Tokens are memory-only and disappear on app restart; the UI states that reconnecting is required. Online consent is requested, and refresh is supported only if Google actually returns a refresh token. Expiry/revocation requires reauthorization. Local disconnect clears tokens/schedules; it does not falsely claim remote grant revocation.

The current fixed report is `channel==MINE`, one verified unchanged YouTube video, daily rows, and views/watch minutes/average view duration/likes/comments/shares. Requests are GET-only for analytics, with fixed official hosts, no redirects, 20-second timeouts and bounded responses. OAuth token exchange is a fixed-host POST. No upload, account-management, revenue, contacts or advertising permissions are requested. Absent rows are not zero. Pacific calendar boundaries—including 23/25-hour DST days—are retained. Partial publication days are excluded instead of being relabelled as complete periods. Impressions, clicks, CTR and retention are not inferred from this report.

Connection/read/schedule actions require explicit local UI actions. Refresh is opt-in, bounded to 1–24 hours, has no overlapping read, runs only while the controller is open and pauses on failure. A TEST fixture cannot query a real account; protocol tests use an explicitly injected transport.

Adapter routes: `GET /api/learning/youtube`, `POST .../connect`, `POST .../disconnect`, `POST /api/projects/:id/learning/youtube/read`, and `POST .../schedule`. `onClose` clears tokens and stops callback/schedule listeners.

Official references reviewed 2026-09-26: [desktop OAuth and PKCE](https://developers.google.com/identity/protocols/oauth2/native-app), [supported channel reports](https://developers.google.com/youtube/analytics/channel_reports), [reports.query and scope](https://developers.google.com/youtube/analytics/reference/reports/query), [metric definitions](https://developers.google.com/youtube/analytics/metrics), [Pacific report dates](https://developers.google.com/youtube/analytics/dimensions#day).

## Verification queued

`tests/learning.test.ts` and `tests/learning-youtube.test.ts` contain fixture/contract/failure coverage. Live setup remains permission/configuration-dependent. 
