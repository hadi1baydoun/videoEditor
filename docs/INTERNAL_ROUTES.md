# Internal and developer routes

These HTTP routes are part of the app on purpose but have **no button in the UI**. They are used by the launcher, scripts, tests, support or recovery. They stay protected by the normal local session and CSRF checks, except `/api/health`, which is public so the launcher can detect a running app.

| Route | File | Who uses it | Purpose |
|---|---|---|---|
| `GET /api/health` | apps/server/app.ts | launcher (`scripts/dev.mjs`), monitoring | Build and identity of the running app. No session needed. |
| `POST /api/system/shutdown` | apps/server/app.ts | launcher / desktop shell | Stops the app cleanly (open writes finish first). |
| `GET /api/functions` | apps/server/app.ts | diagnostics, docs | The operation registry (every job the app can run). |
| `GET /api/fixtures/scenarios`, `POST /api/fixtures/scenarios`, `POST /api/fixtures` | apps/server/app.ts | tests, developers | Synthetic test projects (never real owner media). |
| `POST /api/native/revoke` | apps/server/native.ts | support / recovery | Forgets every stored Director provider authority (the owner reconnects afterwards). |
| `POST /api/speech/revoke` | apps/server/speech.ts | support / recovery | Revokes stored speech outputs. |
| `GET /api/operations/support/:id` | apps/server/operations.ts | support | Downloads one sanitized support bundle by id. |
| `POST /api/operations/resources/estimate` | apps/server/operations.ts | Produce card (UI) | Checks working space and memory before a render. |
| `GET /api/learning/youtube`, `POST …/connect`, `POST …/disconnect` | apps/server/learning.ts | not wired (needs a YouTube OAuth app) | YouTube analytics learning. Kept for when the owner sets up an OAuth client. |
| `GET /api/music`, `POST /api/music/rank`, `POST /api/music/search`, `POST /api/music/:id/source-evidence`, `POST /api/music/:id/acquire`, `POST /api/music/:id/analyze`, `GET /api/music/:id/history`, `POST /api/music/:id/revoke-rights` | apps/server/music.ts | catalog rights workflow (scripts, tests) | The full Openverse catalog workflow (evidence → rights → acquire → measure). The Music tab uses the simpler library, My music and Starter pack routes. Films use online search only when "Search online music" is on. |
