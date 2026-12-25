/**
 * Export at a chosen resolution: the Director always works at the video's best native quality; the
 * size is picked only when the owner presses Export. The native size downloads the file as it is; any other size is made
 * then, once (kept for the next time): a sharp Lanczos scale at a high bitrate, with a light text-sharpening pass when it is
 * larger than the native size (marked "upscaled" in the picker). No size is rendered before it is asked for.
 */
import type {FastifyInstance} from 'fastify';
import {randomUUID} from 'node:crypto';
import {rm} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import {AppError, type Job} from '../../packages/core/contracts.js';
import {Store, now} from '../../packages/core/store.js';
import {commitFile, probe, run, tools, writableDirectory} from '../../packages/core/media.js';
import {assetPath} from './photo-film-store.js';

interface SizedExport {id: string; projectId: string; assetId: string; height: number; width: number; upscaled: boolean; status: 'RUNNING' | 'READY' | 'FAILED'; resultId: string | null; error: string | null; createdAt: string; jobId: string | null}
const migrate = (store: Store) => store.db.exec('CREATE TABLE IF NOT EXISTS sized_exports(id TEXT PRIMARY KEY,asset_id TEXT NOT NULL,height INTEGER NOT NULL,json TEXT NOT NULL)');
const read = (store: Store, id: string): SizedExport => {migrate(store); const row = store.db.prepare('SELECT json FROM sized_exports WHERE id=?').get(id) as {json: string} | undefined; if (!row) throw new AppError('EXPORT_NOT_FOUND', 'That export does not exist.', 404); return JSON.parse(row.json);};
const save = (store: Store, e: SizedExport) => {migrate(store); store.db.prepare('INSERT INTO sized_exports VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(e.id, e.assetId, e.height, JSON.stringify(e));};
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
const view = (e: SizedExport) => ({...e, url: e.resultId ? `/api/assets/${e.resultId}` : null});

export async function executeExportSize(store: Store, job: Job, signal?: AbortSignal, onStage: (s: string) => void = () => {}) {
  const {exportId} = z.object({exportId: z.string().uuid()}).strict().parse(job.payload), e = read(store, exportId), t = await tools();
  const work = join(store.root, 'cache', `export-${e.id}`); await writableDirectory(store, work);
  try {
    onStage(`Exporting at ${e.width}×${e.height} · 10 %`);
    const out = join(work, 'export.mp4'), vf = `scale=${e.width}:${e.height}:flags=lanczos${e.upscaled ? ',unsharp=5:5:0.45:5:5:0' : ''},setsar=1`;
    await run(t.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', await assetPath(store, e.assetId), '-vf', vf, '-c:v', 'libx264', '-preset', 'slow', '-crf', e.height >= 2160 ? '17' : '16', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', out], {signal, timeoutMs: 2 * 60 * 60_000});
    const asset = await commitFile(store, out, 'video/mp4', {kind: 'SIZED_EXPORT', from: e.assetId, width: e.width, height: e.height});
    save(store, {...e, status: 'READY', resultId: asset.id}); onStage('Complete · 100 %');
  } catch (error) {if (!signal?.aborted) save(store, {...e, status: 'FAILED', error: error instanceof Error ? error.message.slice(0, 300) : 'The export stopped.'}); throw error;}
  finally {await rm(work, {recursive: true, force: true}).catch(() => {});}
}

export function registerSizedExports(app: FastifyInstance, store: Store, changed: () => void) {
  const uuid = z.string().uuid();
  /** The sizes offered for a video: its native size, plus the standard sizes below and above it (above = upscaled). */
  app.get<{Params: {assetId: string}}>('/api/exports/sizes/:assetId', async req => {
    const assetId = uuid.parse(req.params.assetId), info = await probe(await assetPath(store, assetId)), short = Math.min(info.width, info.height), portrait = info.height > info.width;
    const heights = [...new Set([720, 1080, 1440, 2160, short])].sort((a, b) => a - b);
    return {native: {width: info.width, height: info.height}, sizes: heights.map(s => {const w = portrait ? s : even(s * info.width / info.height), h = portrait ? even(s * info.height / info.width) : s; return {short: s, width: w, height: h, native: s === short, upscaled: s > short};})};
  });
  app.post('/api/exports', async req => {
    const body = z.object({projectId: uuid, assetId: uuid, short: z.number().int().min(240).max(4320)}).strict().parse(req.body); store.project(body.projectId);
    const info = await probe(await assetPath(store, body.assetId)), short = Math.min(info.width, info.height), portrait = info.height > info.width;
    if (body.short === short) return {status: 'READY', url: `/api/assets/${body.assetId}`, width: info.width, height: info.height, upscaled: false};
    const width = portrait ? body.short : even(body.short * info.width / info.height), height = portrait ? even(body.short * info.height / info.width) : body.short;
    migrate(store);
    const known = (store.db.prepare('SELECT json FROM sized_exports WHERE asset_id=? AND height=?').all(body.assetId, height) as {json: string}[]).map(r => JSON.parse(r.json) as SizedExport).find(x => x.status !== 'FAILED');
    if (known) return view(known);
    const e: SizedExport = {id: randomUUID(), projectId: body.projectId, assetId: body.assetId, width, height, upscaled: body.short > short, status: 'RUNNING', resultId: null, error: null, createdAt: now(), jobId: null};
    save(store, e); const job = store.enqueue(body.projectId, 'EXPORT_SIZE', {exportId: e.id}, `${body.projectId}:export-size:${e.id}`); save(store, {...e, jobId: job.id}); changed();
    return view({...e, jobId: job.id});
  });
  app.get<{Params: {id: string}}>('/api/exports/:id', async req => {const e = read(store, uuid.parse(req.params.id)); let stage: string | null = null; if (e.jobId) try {stage = store.job(e.jobId).stage;} catch {/* gone */} return {...view(e), stage};});
}
