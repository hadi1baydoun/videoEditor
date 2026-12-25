import type {FastifyInstance} from 'fastify';
import {randomUUID} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {mkdir, rm} from 'node:fs/promises';
import {extname, join} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {z} from 'zod';
import {AppError} from '../../packages/core/contracts.js';
import {Store, now} from '../../packages/core/store.js';
import {commitFile, contained, run, tools} from '../../packages/core/media.js';
import {hasGlyphs, ocrAvailable, readText} from '../../packages/core/ocr.js';

/**
 * AI footage, bring-your-own: clips the owner generated in their own tools are imported in
 * Media → AI footage and used ONLY as cinematic backgrounds and extra scenes behind and between the real screens — never
 * the product, its text, numbers, charts, logos or prices, never people presented as customers.
 * - Every clip is checked locally with Windows OCR on sample frames: a clip with readable text or digits is not used (and
 *   when OCR is not available on this PC the clip cannot be confirmed, so it is not used either — no assumed success).
 * - Provenance (tool, date, the owner's rights statement) is stored with the asset; each version lists "AI footage: <source>".
 * - Clips can also be generated on this PC (videogen.ts, owner-installed local engine); they arrive here through the same
 *   checks and carry their generation record (prompt, seed, model) — they are always labelled AI-generated.
 */
export interface Footage {id: string; projectId: string; name: string; assetId: string; thumbId: string; samples: string[]; seconds: number; width: number; height: number; addedAt: string;
  provenance: {tool: string; date: string; rights: string}; check: {ocr: 'PASSED' | 'TEXT_FOUND' | 'UNAVAILABLE'; text: string | null}; usable: boolean; reason: string | null;
  /** Made on this PC by the video engine: the prompt, seed, model and how long it took. */ generated?: {prompt: string; seed: number; model: string; engine: string; device: string; tookSeconds: number; tags?: Record<string, string>;
    /** Made by a provider model, a stock library or reused: the cost (provider amount when returned, else the estimate), the provider job id, size, length and the licence / terms note. */
    costUsd?: number; costActual?: boolean; providerJobId?: string; resolution?: string | null; seconds?: number | null; licence?: string | null}}
/** A generated candidate that lost its shot's comparison leaves the project's AI footage (its file stays cached). */
export const removeFootage = (store: Store, projectId: string, id: string) => {migrate(store); store.db.prepare('DELETE FROM project_footage WHERE id=? AND project_id=?').run(id, projectId);};
const VIDEO_EXT = ['.mp4', '.mov', '.webm', '.mkv', '.m4v'];
function migrate(store: Store) {store.db.exec('CREATE TABLE IF NOT EXISTS project_footage(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,json TEXT NOT NULL)');}
export const listFootage = (store: Store, projectId: string): Footage[] => {migrate(store); return (store.db.prepare('SELECT json FROM project_footage WHERE project_id=?').all(projectId) as Array<{json: string}>).map(r => JSON.parse(r.json) as Footage).sort((a, b) => a.addedAt.localeCompare(b.addedAt));};
export const usableFootage = (store: Store, projectId: string) => listFootage(store, projectId).filter(f => f.usable);
const save = (store: Store, f: Footage) => {migrate(store); store.db.prepare('INSERT INTO project_footage VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(f.id, f.projectId, JSON.stringify(f));};
export const publicFootage = (f: Footage) => ({id: f.id, name: f.name, assetId: f.assetId, thumbId: f.thumbId, seconds: f.seconds, usable: f.usable, reason: f.reason, provenance: f.provenance, check: f.check.ocr, generated: f.generated ?? null});
/** A clip generated on this PC: imported through the same checks as an owner's clip, with its generation record. */
export async function addGeneratedClip(store: Store, projectId: string, path: string, name: string, provenance: Footage['provenance'], generated: NonNullable<Footage['generated']>) {
  const clip = {...await importClip(store, projectId, path, name, provenance), generated};
  save(store, clip); store.audit('AI_FOOTAGE_GENERATED', {projectId, footageId: clip.id, usable: clip.usable, ocr: clip.check.ocr, model: generated.model, seed: generated.seed});
  return clip;
}

async function importClip(store: Store, projectId: string, input: string, name: string, provenance: Footage['provenance']): Promise<Footage> {
  const t = await tools(), work = join(store.root, 'staging', `footage-${randomUUID()}`);
  // The folder must exist before the containment check resolves it.
  await mkdir(work, {recursive: true}); await contained(store.root, work);
  try {
    const probe = JSON.parse((await run(t.ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', input])).stdout) as {streams?: Array<{width?: number; height?: number}>; format?: {duration?: string}};
    const seconds = Math.min(30, Number(probe.format?.duration ?? 0)), w0 = probe.streams?.[0]?.width ?? 0, h0 = probe.streams?.[0]?.height ?? 0;
    if (!seconds || seconds < 0.5 || w0 < 64 || h0 < 64) throw new AppError('FOOTAGE_UNREADABLE', 'This clip could not be read (use MP4, MOV or WebM, at least half a second).');
    const out = join(work, 'clip.mp4');
    // A clean, silent, ≤ 1920 px H.264 copy (at most 30 s) — the film loops and slows it.
    await run(t.ffmpeg, ['-v', 'error', '-i', input, '-t', String(seconds), '-an', '-vf', "scale='min(1920,iw)':-2,fps=30,format=yuv420p", '-c:v', 'libx264', '-crf', '20', '-preset', 'veryfast', '-movflags', '+faststart', '-y', out]);
    const samples: string[] = [];
    for (const [i, at] of [0.15, 0.5, 0.85].entries()) {const p = join(work, `s${i}.jpg`); await run(t.ffmpeg, ['-v', 'error', '-ss', (seconds * at).toFixed(2), '-i', out, '-frames:v', '1', '-vf', "scale='min(1280,iw)':-2", '-q:v', '3', '-y', p]); samples.push(p);}
    // Local OCR on the samples: readable words or digits mean the clip could be read as product data — not used.
    const available = await ocrAvailable(), ocr = available ? await readText(samples).catch(() => null) : null;
    const text = ocr ? samples.flatMap(p => ocr.get(p) ?? []).filter(l => /[\p{L}\p{N}]{2,}/u.test(l)).join(' · ').slice(0, 300) : null;
    const check: Footage['check'] = !available || !ocr ? {ocr: 'UNAVAILABLE', text: null} : samples.some(p => hasGlyphs(ocr.get(p))) ? {ocr: 'TEXT_FOUND', text} : {ocr: 'PASSED', text: null};
    const clip = await commitFile(store, out, 'video/mp4', {kind: 'AI_FOOTAGE', projectId, provenance}), sampleIds: string[] = [];
    for (const p of samples) sampleIds.push((await commitFile(store, p, 'image/jpeg', {kind: 'AI_FOOTAGE_SAMPLE', projectId})).id);
    const usable = check.ocr === 'PASSED', reason = check.ocr === 'TEXT_FOUND' ? `Not used: readable text in the clip (${text})` : check.ocr === 'UNAVAILABLE' ? 'Not used: Windows OCR is not available on this PC to confirm the clip shows no text or numbers.' : null;
    return {id: randomUUID(), projectId, name: name.slice(0, 200), assetId: clip.id, thumbId: sampleIds[1] ?? sampleIds[0], samples: sampleIds, seconds: Math.round(seconds * 100) / 100, width: Math.min(1920, w0), height: Math.round(h0 * Math.min(1920, w0) / w0), addedAt: now(), provenance, check, usable, reason};
  } finally {await rm(work, {recursive: true, force: true}).catch(() => {});}
}

export function registerFootage(app: FastifyInstance, store: Store, changed: () => void) {
  const uuid = z.string().uuid();
  app.get<{Params: {id: string}}>('/api/projects/:id/footage', async req => {const projectId = uuid.parse(req.params.id); store.project(projectId); return {footage: listFootage(store, projectId).map(publicFootage)};});
  app.post<{Params: {id: string}}>('/api/projects/:id/footage', async req => {
    const projectId = uuid.parse(req.params.id); store.project(projectId);
    if (listFootage(store, projectId).length >= 20) throw new AppError('FOOTAGE_LIMIT', 'A project can hold up to 20 AI footage clips.', 409);
    const staging = join(store.root, 'staging'); await contained(store.root, staging);
    let path: string | null = null, name = 'clip', fields: Record<string, string> = {};
    try {
      for await (const part of req.parts({limits: {files: 1, fields: 4, fileSize: 400 * 1024 * 1024, fieldSize: 4000}})) {
        if (part.type === 'file') {const ext = extname(part.filename).toLowerCase(); if (!VIDEO_EXT.includes(ext)) {part.file.resume(); throw new AppError('UNSUPPORTED_FORMAT', 'Choose an MP4, MOV, WebM or MKV clip.');}
          name = part.filename; path = join(staging, `${randomUUID()}${ext}`); await pipeline(part.file, createWriteStream(path, {flags: 'wx'})); if (part.file.truncated) throw new AppError('FOOTAGE_TOO_LARGE', 'Clips can be up to 400 MB.', 413);}
        else if (typeof part.value === 'string') fields[part.fieldname] = part.value;
      }
      if (!path) throw new AppError('FILE_REQUIRED', 'Choose a clip.');
      const body = z.object({tool: z.string().trim().min(1).max(120), rights: z.string().trim().min(10).max(2000), date: z.string().trim().max(40).optional()}).strict().parse(fields);
      const clip = await importClip(store, projectId, path, name, {tool: body.tool, date: body.date || now().slice(0, 10), rights: body.rights});
      save(store, clip); store.audit('AI_FOOTAGE_IMPORTED', {projectId, footageId: clip.id, tool: clip.provenance.tool, usable: clip.usable, ocr: clip.check.ocr}); changed();
      return {footage: listFootage(store, projectId).map(publicFootage), added: publicFootage(clip)};
    } finally {if (path) await rm(path, {force: true}).catch(() => {});}
  });
  app.post<{Params: {id: string; fid: string}}>('/api/projects/:id/footage/:fid/remove', async req => {
    const projectId = uuid.parse(req.params.id), fid = uuid.parse(req.params.fid); migrate(store);
    store.db.prepare('DELETE FROM project_footage WHERE id=? AND project_id=?').run(fid, projectId); changed(); return {footage: listFootage(store, projectId).map(publicFootage)};
  });
}
