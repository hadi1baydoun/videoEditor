# Architecture

One local app, one process, no cloud server and no Docker.

```mermaid
flowchart LR
  UI["Web UI (React)"] --> API["Local server (Fastify, 127.0.0.1)"]
  API --> DB[("SQLite + media files")]
  API --> Queue["Job queue"]
  Queue --> Understand["Look at the media"]
  Understand --> Director["AI Director: returns a plan"]
  Director --> Check["Plan validation + compiler"]
  Check --> Render["Remotion + FFmpeg"]
  Render --> QA["Quality checks"]
  QA --> Export["Finished video"]
```

The AI never edits video itself. It returns a structured plan, the app checks every part of it against a schema, and ordinary code renders it. The operations a plan can use are listed in [FUNCTION_CATALOG.md](FUNCTION_CATALOG.md).

## Folders

| Folder | What it holds |
|---|---|
| `apps/web` | The interface: projects, editor, chat, settings |
| `apps/server` | Routes, the job worker, the photo-film engine, provider connections |
| `apps/recorder-extension` | Optional Chrome / Edge extension that records click times |
| `packages/core` | Storage, contracts, media tools, brand, job queue |
| `packages/director` | Director prompts, plan schemas, AI transports |
| `packages/providers` | The list of AI providers and their status checks |
| `packages/understanding`, `packages/ingest` | Import, frames, scenes, on-screen elements |
| `packages/timeline`, `packages/renderer` | Plan to timeline, timeline to video |
| `packages/photofilm`, `packages/scenes` | Films from photos or from scratch |
| `packages/aigen` | Adapters for optional AI image, video and presenter services |
| `packages/voice`, `packages/audio`, `packages/music` | Narration, mixing, captions, licensed music |
| `packages/qa`, `packages/delivery` | Checks on the finished file, platform versions |
| `config` | Style presets and the price list used by the cost card |
| `scripts` | Setup, start, stop, build and the sound downloader |

## Your data

Projects, media and settings are in `%LOCALAPPDATA%\AlgonneyVideoFactory`, outside this repository. Finished videos are also copied to `Desktop\videosedited`.

| Setting | Meaning |
|---|---|
| `AVF_DATA_DIR` | Another data folder |
| `AVF_PORT` | Another port (default 4317) |
| `AVF_VIDEOS_DIR` | Another folder for the finished copies |

Set them as environment variables before you start the app.

More: [routes without a button](INTERNAL_ROUTES.md) · [output settings](VIDEO_OUTPUT_GUIDE.md) · [generated scenes](CREATE_MISSING_SCENES.md)
