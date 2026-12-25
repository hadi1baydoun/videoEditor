# Guide for AI coding agents

This is **Algonney Video Factory**, a local Windows app that turns screen recordings, photos and clips into finished videos. TypeScript everywhere: React UI, Fastify server, Remotion and FFmpeg for rendering, SQLite (`node:sqlite`) for data.

## Help someone use it

1. Run `setup.cmd` once (`setup.cmd --voice --sounds` adds the free voice and the starter sounds).
2. Run `start.cmd`. The app opens at http://127.0.0.1:4317. Stop it with `stop.cmd`.
3. The person connects their own AI account in **Settings > AI & Models**. Never ask them to paste a key into a chat.

## Change the code

- `npm run dev` runs the server from source and keeps a log; `npm run logs` shows it. The UI is served from `dist/web`, so run `npm run build` after changing `apps/web`.
- `npm run build` must pass before you finish. `npm run typecheck` is the quick check, `npm test` the full test run.
- Where things are: see `docs/ARCHITECTURE.md`. Follow the style of the file you are editing.

## Rules

- Never commit `.env`, keys, recordings, or anything from the data folder (`%LOCALAPPDATA%\AlgonneyVideoFactory`).
- Bind to `127.0.0.1` only. Keep the session, origin and CSRF checks on every route that changes something.
- Sign-ins belong to the provider's own tool (Codex, OpenCode). Do not read, copy or replay login tokens.
- Nothing paid happens without the cost card the user approves. No silent switch to a paid provider.
- The Director returns validated plans only. It never runs commands or edits files.
- Never change imported originals. Do not invent facts, numbers or results in a video.
- Only add media whose licence allows redistribution.
