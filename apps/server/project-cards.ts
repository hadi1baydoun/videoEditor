import type {FastifyInstance} from 'fastify';
import {mkdir, readFile, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import {AppError} from '../../packages/core/contracts.js';
import type {Store} from '../../packages/core/store.js';
import {contained, run, tools} from '../../packages/core/media.js';

const uuid = z.string().uuid();
/** Where a project stands, in the owner's words. */
export type CardPhase = 'EMPTY' | 'READY' | 'MAKING' | 'REVIEW' | 'VIDEO' | 'EXPORTED' | 'STOPPED';
interface Run {id: string; status: string; createdAt: string; updatedAt?: string; previewAssetId?: string | null; compile?: {outputDurationUs?: number} | null; error?: {message?: string} | null}
interface Card {id: string; phase: CardPhase; recordingUs: number; recordings: number; videoUs: number | null; exports: number; updatedAt: string; banner: {assetId: string; atUs: number} | null; error: string | null}

/** Some tables are made on first use: on a new install they do not exist yet, which means "no rows". */
const has = (store: Store, table: string) => !!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
const rows = <T>(store: Store, table: string, projectId: string) => !has(store, table) ? [] : (store.db.prepare(`SELECT json FROM ${table} WHERE project_id=?`).all(projectId) as Array<{json: string}>).flatMap(r => {try {return [JSON.parse(r.json) as T];} catch {return [];}});

function card(store: Store, projectId: string, createdAt: string): Card {
  const sources = store.sources(projectId), runs = rows<Run>(store, 'auto_productions', projectId).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const outputs = rows<{status: string; updatedAt?: string}>(store, 'output_versions', projectId).filter(o => o.status === 'READY');
  const latest = runs[0], finished = runs.find(r => r.status === 'PREVIEW_READY' && r.previewAssetId);
  const phase: CardPhase = !sources.length ? 'EMPTY' : !latest ? 'READY' : ['RUNNING', 'QUEUED'].includes(latest.status) ? 'MAKING' : latest.status === 'WAITING_OWNER' ? 'REVIEW'
    : latest.status === 'PREVIEW_READY' ? (outputs.length ? 'EXPORTED' : 'VIDEO') : finished ? (outputs.length ? 'EXPORTED' : 'VIDEO') : latest.status === 'FAILED' ? 'STOPPED' : 'READY';
  const videoUs = finished?.compile?.outputDurationUs ?? latest?.compile?.outputDurationUs ?? null, recordingUs = sources.reduce((n, s) => n + s.durationUs, 0);
  // The picture: a moment of the finished video, else of the first recording, a third of the way in (past the idle start).
  const banner = finished?.previewAssetId && finished.compile?.outputDurationUs ? {assetId: finished.previewAssetId, atUs: Math.round(finished.compile.outputDurationUs * 0.3)} : sources[0] ? {assetId: sources[0].id, atUs: Math.round(sources[0].durationUs * 0.3)} : null;
  const times = [createdAt, ...runs.map(r => r.updatedAt ?? r.createdAt), ...outputs.map(o => o.updatedAt ?? '')].filter(Boolean).sort();
  return {id: projectId, phase, recordingUs, recordings: sources.length, videoUs, exports: outputs.length, updatedAt: times.at(-1)!, banner, error: phase === 'STOPPED' ? (latest?.error?.message ?? null)?.slice(0, 160) ?? null : null};
}

const making = new Map<string, Promise<string>>();
/** One still picture (JPEG, 960 px wide) of an asset of this project, cropped to the page area for recordings; cached by content. */
async function bannerFile(store: Store, projectId: string, assetId: string, atUs: number) {
  const source = store.sources(projectId).find(s => s.id === assetId), runOwned = rows<Run>(store, 'auto_productions', projectId).some(r => r.previewAssetId === assetId);
  if (!source && !runOwned) throw new AppError('NOT_FOUND', 'This picture does not belong to the project.', 404);
  const asset = store.asset(assetId), input = await contained(join(store.root, 'assets'), asset.path), dir = join(store.root, 'cache', 'banners'), out = join(dir, `${asset.sha256}-${atUs}.jpg`);
  try {await stat(out); return out;} catch {/* made below */}
  const key = out, pending = making.get(key); if (pending) return pending;
  const work = (async () => {
    await mkdir(dir, {recursive: true}); const t = await tools();
    const c = (source as {visual?: {content?: {x: number; y: number; w: number; h: number}}} | undefined)?.visual?.content;
    const crop = c && (c.y > 0 || c.h < 1 || c.x > 0 || c.w < 1) ? `crop=iw*${c.w.toFixed(4)}:ih*${c.h.toFixed(4)}:iw*${c.x.toFixed(4)}:ih*${c.y.toFixed(4)},` : '';
    await run(t.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-ss', (atUs / 1e6).toFixed(3), '-i', input, '-frames:v', '1', '-vf', `${crop}scale=960:-2`, '-q:v', '3', '-y', out], {timeoutMs: 30_000});
    return out;
  })();
  making.set(key, work); try {return await work;} finally {making.delete(key);}
}

export function registerProjectCards(app: FastifyInstance, store: Store) {
  app.get('/api/projects/cards', async () => ({cards: store.projects().map(p => card(store, p.id, p.createdAt))}));
  app.get<{Params: {id: string}; Querystring: {asset?: string; at?: string}}>('/api/projects/:id/banner', async (req, reply) => {
    const projectId = uuid.parse(req.params.id), assetId = uuid.parse(req.query.asset), atUs = z.coerce.number().int().min(0).max(24 * 3600e6).parse(req.query.at ?? '0');
    const file = await bannerFile(store, projectId, assetId, atUs);
    reply.type('image/jpeg').header('Cache-Control', 'private, max-age=86400'); return reply.send(await readFile(file));
  });
}
