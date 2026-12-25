# Local operations


## Controller integration

`registerOperations(app, store, changed, {build})` returns one `OperationsService` instance. The controller must check `canClaimJobs()` before claiming work, and call `await preflight({estimatedBytes})` with a server-derived conservative stage estimate before starting it. Pause jobs on resource failures; do not retry automatically. Once those hooks are installed, call `markWorkerHooksInstalled()`. Maintenance remains locked without that handshake. The existing worker runs one job at a time. Native adapters keep their own bounded thread/process/time limits; this policy does not claim to resize a running process.

The registrar calls `recoverStartup()` once before worker startup. This explicit, idempotent hook reconciles interrupted maintenance and owner-time sessions. Constructing a service for a render-cache callback does not perform startup recovery or interrupt live owner-time measurement.

After creating a regenerable cache directory, call `await registerCacheDirectory(relativePath, kind)` with `IMPORT_PROXY`, `DRAFT_RENDER`, `RENDER_SEGMENT` or `REMOTION_BUNDLE`. This is a trusted code interface, not an HTTP action. Unregistered legacy directories, journal-owned evidence/audio/production work, committed assets and originals are protected.

Mount `OperationsSettings({projects,request})` in Settings and `OwnerTimeHeartbeat({request})` once at the app root. The registrar closes measurement/log state in `preClose`, before the controller closes SQLite.

## Backup and recovery

Migration 15 records backup/recovery requests, cleanup manifests, policies, cache ownership, support bundles and active owner-time sessions. Backups snapshot one project's rows, referenced shared assets/music, child records, approvals, rights, speech/production results and approved export packages. Speech cache receipts and audio bound to this project's durable reservation IDs are also retained, including audio preserved after uncertain usage. Raw service settings, provider credentials, global credit policies, unrelated projects and unreferenced library items are excluded. Snapshot SQL is never executed: restore uses the application's current trusted schema and requires its exact schema hash. Unknown new project tables fail closed until explicitly covered by backup policy.

`PORTABLE` includes all referenced file bytes; `METADATA_ONLY` records identity/hashes but needs unchanged media/export files in the current root to restore. Files are copied exclusively and hashed before and after copy. Symlinks/junctions and traversals are refused. Backups preserve immutable approved history; restore never creates fresh approvals. Keep the backup folder and its manifest SHA-256 on separate storage if protection against disk loss is needed.

Restore creates a unique `backups/recoveries/<uuid>` workspace. It never overwrites a project or activates the copied workspace. SQLite integrity/foreign-key checks run, the copied project is opened, and each approved export is resolved against its recorded manifest/file hashes. Original IDs/plan hashes and rights/approval history survive. Jobs become non-retryable history, capture sessions are revoked, temporary journals are not replayed, spending policies are absent, permits expire, PREPARED voice reservations become unsent FAILED, and SENT becomes UNKNOWN with its hold retained. Provider authentication and cache registry are not restored. To use the copy, stop the current app and select that separate folder with `AVF_DATA_DIR` before normal startup.

After losing the original SQLite catalog, copy a portable backup folder to the new app-owned `backups/<backupId>` folder and use **Recover a portable backup after database loss**. Supply its UUID and the manifest hash saved independently when creating it. The controller verifies the snapshot and every file before cataloging it. No arbitrary filesystem path is accepted and no placeholder project is created. Restore requires the matching trusted schema hash/version; the build label itself is not a compatibility gate. Metadata-only backups cannot use this database-loss path.

Failed/interrupted folders are retained with explicit status, not recursively deleted. They are not successful restore points. A new request creates a separate attempt; a repeated request ID returns the original record. No worker or service request resumes from a backup automatically.

## Retention and resources

The default reserve is 1024 MiB disk and 512 MiB available RAM. Disk reserve is bounded to 512–16384 MiB, memory to 256–8192 MiB, cache retention to 1–365 days (default 14), and renderer concurrency to one or two. The worker still claims one job at a time. Resource edits use optimistic revisions. Operation estimates include both source copies and the configured reserve; they are bounds for admission, not a promised final file size. Active resource pressure pauses the owned job and requires explicit resume.

Cache cleanup requires a 15-minute preview bound to the policy revision, exact relative paths, byte sizes, mtimes and hashes. Only explicitly registered, old, unreferenced cache files qualify; the entire proposed batch is validated before deleting any file. Each deletion revalidates the path/hash, and partial progress is durable. Batches stop at 2000 files/4 GiB; there is no automatic deletion. Active workers and maintenance cannot overlap. Empty directories and unknown folders are retained. Original media, asset-store files, exports, backups, rights and recovery journals are outside this operation.

## Diagnostics and measurement

Support files use an allowlist: runtime/build, migration numbers, resource policy, aggregate project/job counts and known error codes. They exclude raw logs, paths, project text, analytics, environment variables, media, event payloads and provider output. The authenticated download route rechecks its hash. Nothing is transmitted outside the local controller.

`OperationsLog` writes only schema-validated event kinds, known codes and optional UUIDs. `logs/operations.ndjson` rotates at 1 MiB, retaining four previous files. Arbitrary error messages are never accepted. `recordDiagnostic` can record a root worker stop with `JOB_STOPPED`; unknown codes must become `REDACTED_ERROR`. Raw launcher stdout/stderr are separate from these support-safe structured logs.

Owner-time recording starts explicitly for an actual project and keeps TEST/OWNER identity. A single app-wide heartbeat reports visible/focused recent interaction; the server computes elapsed time from its monotonic clock. It never accepts a client duration. Hidden/idle intervals, intervals over 30 seconds, app downtime and machine work receive no credit. Each heartbeat credits at most 15 seconds; app shutdown/restart pauses sessions.

## API

All routes inherit local session, Origin and CSRF protections. UUIDs, action literals and strict input schemas are required on mutations.

- `GET /api/operations`
- `POST /api/operations/resources`, `/resources/estimate`
- `POST /api/projects/:id/backups` with request ID and `PORTABLE`/`METADATA_ONLY`
- `POST /api/operations/backups/catalog` with backup ID and saved manifest hash
- `POST /api/operations/backups/:id/restore` with a request ID
- `POST /api/operations/cache/preview`, `/cache/:id/apply`
- `POST /api/operations/support`, `GET /api/operations/support/:id`
- `GET /api/operations/owner-time/active`
- `GET /api/projects/:id/owner-time`, `POST /owner-time/start`, `/owner-time/:sessionId/heartbeat`, `/owner-time/:sessionId/stop`

Checks are in `tests/operations.test.ts` and `tests/operations-launch.test.ts`. The launch regression copies scripts into an isolated checkout/data root, reserves then closes an ephemeral port, starts only its test HTTP controller, verifies controller identity and performs an authenticated graceful stop. It never restarts the real app. Sampled Windows owned-process memory/CPU includes observed descendants, with explicit sample coverage and missed-peak/shared-page limitations; it is separate from system and controller measurements.

