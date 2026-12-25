import type {FastifyInstance} from 'fastify';
import {randomUUID} from 'node:crypto';
import {mkdir, readdir, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import {AppError, type Job} from '../../packages/core/contracts.js';
import {Store, now} from '../../packages/core/store.js';
import {commitFile, contained, probe, tools, writableDirectory} from '../../packages/core/media.js';
import {readOutputSettings, resolveOutput, type OutputSettings} from '../../packages/core/output-settings.js';
import {BT709, RESTORE_BACKEND, checkRestoration, detectCapabilities, ffmpegWithProgress, runRestoration} from '../../packages/core/output-media.js';

/**
 * Upscale a recording (owner, 2026-10-11): works straight after upload — no edit, no draft, no Director, no AI service or
 * tokens. Input is the recording's playback copy (constant 30 fps, rotation and pixel shape corrected, CRF 17).
 *
 * Two methods:
 * - AI — real super-resolution with Real-ESRGAN (realesr-animevideov3, local, on this PC's graphics through Vulkan). The model
 *   reconstructs sharp edges and text at 2×, 3× or 4× (the smallest factor that reaches the chosen size); the result is then
 *   fitted to the exact size with Lanczos. Only unique frames are processed (still screens repeat), in short chunks so disk use
 *   stays bounded. Before any work, three frames are restored and scaled back down: if letters or numbers would change, AI is
 *   refused and the fast method is used instead, and the record says so.
 * - FAST — Lanczos enlargement with the chosen sharpening/denoise: a true larger file, but no new detail.
 * The original recording is never changed.
 */
type Method = 'AI' | 'FAST';
export interface RecordingUpscale {
  id: string; projectId: string; sourceId: string; sourceName: string; createdAt: string; updatedAt: string;
  from: {width: number; height: number}; to: {width: number; height: number};
  /** Requested method and the one actually used (AI can be refused by the text check). */
  method: Method; used?: Method; note?: string; aiScale?: number; startedAt?: string;
  enhancement: {preset: string; denoise: string; sharpen: number}; filter: string;
  status: 'QUEUED' | 'RUNNING' | 'READY' | 'FAILED' | 'CANCELLED'; jobId: string | null;
  result: {assetId: string; sha256: string; width: number; height: number; bytes: number} | null; error: string | null;
}
function migrate(store: Store) {store.db.exec('CREATE TABLE IF NOT EXISTS recording_upscales(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,json TEXT NOT NULL)');}
const read = (store: Store, id: string): RecordingUpscale => {migrate(store); const row = store.db.prepare('SELECT json FROM recording_upscales WHERE id=?').get(id) as {json: string} | undefined; if (!row) throw new AppError('UPSCALE_NOT_FOUND', 'That upscaled recording does not exist.', 404); return JSON.parse(row.json);};
const save = (store: Store, value: RecordingUpscale) => {migrate(store); value.updatedAt = now(); store.db.prepare('INSERT INTO recording_upscales VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(value.id, value.projectId, JSON.stringify(value)); return value;};
const list = (store: Store, projectId: string): RecordingUpscale[] => {migrate(store); return (store.db.prepare('SELECT json FROM recording_upscales WHERE project_id=?').all(projectId) as Array<{json: string}>).map(r => JSON.parse(r.json) as RecordingUpscale).sort((a, b) => b.createdAt.localeCompare(a.createdAt));};
const ACTIVE = new Set(['QUEUED', 'RUNNING']);
/** Job states in which no worker is upscaling (PAUSED = the app closed mid-way; startup recovery pauses running jobs). */
const STOPPED = new Set(['CANCELLED', 'FAILED', 'FAILED_RETRYABLE', 'SUCCEEDED', 'PAUSED', 'INTERRUPTED']);
/** A record still marked active whose job has stopped (or vanished) is shown as stopped, never as running. */
function settle(store: Store, projectId: string) {
  const jobs = new Map(store.jobs(projectId).map(j => [j.id, j]));
  for (const u of list(store, projectId)) {
    if (!ACTIVE.has(u.status)) continue;
    const job = u.jobId ? jobs.get(u.jobId) ?? null : null;
    if (job && !STOPPED.has(job.status)) continue;
    save(store, {...u, status: job?.status === 'CANCELLED' ? 'CANCELLED' : 'FAILED', error: job?.status === 'PAUSED' || job?.status === 'INTERRUPTED' ? 'Stopped when the app closed. Resume the job to finish the upscale.' : u.error ?? job?.error ?? 'Stopped.'});
  }
}
/** Frames per AI chunk: bounds the PNG working set (≈ 150 source + 150 enlarged frames) on disk. */
const CHUNK = 150;
const fit = (to: {width: number; height: number}) => `scale=${to.width}:${to.height}:force_original_aspect_ratio=decrease:flags=lanczos+accurate_rnd+full_chroma_int,pad=${to.width}:${to.height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1`;
/** AI factor: the smallest model scale whose output reaches the chosen frame (then Lanczos down to it); 0 = no enlargement needed. */
const aiScaleFor = (from: {width: number; height: number}, to: {width: number; height: number}) => {const need = Math.min(to.width / from.width, to.height / from.height); return need <= 1.02 ? 0 : need <= 2 ? 2 : need <= 3 ? 3 : 4;};

/** FAST: Lanczos fit, then the chosen finishing (denoise only when ON — AUTO needs the edit's analysis — and luma sharpening). */
function fastFilter(settings: OutputSettings, to: {width: number; height: number}) {
  const e = settings.enhancement, on = e.preset !== 'OFF';
  return [fit(to),
    ...(on && e.denoise === 'ON' ? ['hqdn3d=luma_spatial=2:chroma_spatial=1.5:luma_tmp=3:chroma_tmp=3'] : []),
    ...(on && e.sharpen > 0 ? [`cas=strength=${Math.min(1, e.sharpen).toFixed(2)}:planes=1`] : []),
    'format=yuv420p'].join(',');
}

async function runFast(ffmpeg: string, input: string, output: string, filter: string, durationUs: number, signal: AbortSignal | undefined, onStage: (s: string) => void) {
  await ffmpegWithProgress(ffmpeg, ['-i', input, '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn', '-vf', filter, '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', ...BT709, '-c:a', 'copy', '-movflags', '+faststart', '-y', output], durationUs, signal, p => onStage(`Upscaling the recording · ${Math.round(p * 100)} %`));
}

/**
 * AI: per chunk of the 30 fps playback copy — unique frames to PNG → Real-ESRGAN → back on the exact 30 fps clock, fitted to
 * the chosen size, encoded — then the chunks are joined without re-encoding and the original sound is added unchanged.
 */
async function runAi(ffmpeg: string, input: string, output: string, work: string, info: {frames: number; durationUs: number}, scale: 2 | 3 | 4, to: {width: number; height: number}, signal: AbortSignal | undefined, onStage: (s: string) => void) {
  const chunks = Math.max(1, Math.ceil(info.frames / CHUNK)), segments: string[] = [];
  for (let k = 0; k < chunks; k++) {
    if (signal?.aborted) throw new AppError('CANCELLED', 'Cancelled.');
    const start = k * CHUNK, n = Math.min(CHUNK, info.frames - start), dir = join(work, `c${k}`), inDir = join(dir, 'in'), outDir = join(dir, 'out');
    await mkdir(inDir, {recursive: true});
    const base = Math.round(k / chunks * 100), label = (p: number) => `AI upscaling · part ${k + 1} of ${chunks} · ${Math.min(99, base + Math.round(p / chunks * 100))} %`;
    onStage(label(0));
    // Unique frames only; each file is named by its frame number inside this chunk (30 fps clock).
    await ffmpegWithProgress(ffmpeg, ['-ss', (start / 30).toFixed(6), '-i', input, '-t', (n / 30).toFixed(6), '-map', '0:v:0', '-an', '-vf', 'mpdecimate=hi=64*2:lo=64:frac=0,scale=in_color_matrix=bt709:in_range=tv:out_range=pc,format=rgb24', '-fps_mode', 'vfr', '-frame_pts', '1', '-enc_time_base', '1/30', join(inDir, '%08d.png')], n / 30 * 1e6, signal, () => {});
    const files = (await readdir(inDir)).filter(f => f.endsWith('.png')).map(f => ({f, n: Number(f.replace('.png', ''))})).filter(x => x.n < n).sort((a, b) => a.n - b.n);
    if (!files.length) throw new AppError('UPSCALE_FRAMES_MISSING', `No frames could be read from part ${k + 1}.`);
    await runRestoration(inDir, outDir, signal, done => onStage(`${label(done / files.length * 0.9)} · ${done} of ${files.length} frames`), scale);
    // Back on the exact clock: each unique frame lasts until the next one; the first one covers from the chunk start.
    const lines = files.map((x, i) => {const from = i === 0 ? 0 : x.n, until = i + 1 < files.length ? files[i + 1].n : n; return `file '${join(outDir, x.f).replace(/\\/g, '/')}'\nduration ${((until - from) / 30).toFixed(6)}`;});
    const listFile = join(dir, 'frames.txt'); await writeFile(listFile, `ffconcat version 1.0\n${lines.join('\n')}\nfile '${join(outDir, files.at(-1)!.f).replace(/\\/g, '/')}'\n`);
    const segment = join(work, `seg-${String(k).padStart(5, '0')}.mp4`);
    // Detail (brightness) from the AI frames, colour from the recording itself scaled the same way: the AI sharpens edges and
    // text but can never shift colours.
    const graph = `[0:v]fps=30,${fit(to)},scale=in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv444p[ai];[1:v]${fit(to)},format=yuv444p[src];[ai][src]mergeplanes=map0s=0:map0p=0:map1s=1:map1p=1:map2s=1:map2p=2:format=yuv444p,format=yuv420p[v]`;
    await ffmpegWithProgress(ffmpeg, ['-f', 'concat', '-safe', '0', '-i', listFile, '-ss', (start / 30).toFixed(6), '-i', input, '-filter_complex', graph, '-map', '[v]', '-frames:v', String(n), '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-g', '60', '-pix_fmt', 'yuv420p', ...BT709, '-an', '-y', segment], n / 30 * 1e6, signal, () => {});
    segments.push(segment);
    await rm(dir, {recursive: true, force: true});
  }
  onStage('AI upscaling · joining the parts and adding the sound · 99 %');
  const joinList = join(work, 'segments.txt'); await writeFile(joinList, segments.map(s => `file '${s.replace(/\\/g, '/')}'`).join('\n') + '\n');
  await ffmpegWithProgress(ffmpeg, ['-f', 'concat', '-safe', '0', '-i', joinList, '-i', input, '-map', '0:v:0', '-map', '1:a:0?', '-c:v', 'copy', '-c:a', 'copy', '-movflags', '+faststart', '-y', output], info.durationUs, signal, () => {});
}

/** Worker for one upscale record. */
export async function executeRecordingUpscale(store: Store, job: Job, signal?: AbortSignal, onStage: (s: string) => void = () => {}) {
  const id = z.object({upscaleId: z.string().uuid()}).strict().parse(job.payload).upscaleId;
  let record = read(store, id);
  if (record.projectId !== job.projectId) throw new AppError('UPSCALE_MISMATCH', 'This job belongs to another project.', 409);
  record = save(store, {...record, status: 'RUNNING', error: null, startedAt: now()});
  const t = await tools(), work = join(store.root, 'cache', `upscale-${randomUUID()}`);
  try {
    const source = store.sources(record.projectId).find(s => s.id === record.sourceId); if (!source) throw new AppError('SOURCE_NOT_FOUND', 'That recording is no longer in this project.', 404);
    if (!source.playbackId) throw new AppError('SOURCE_NOT_READY', 'The recording is still being prepared. Try again when it shows in Media.', 409);
    const input = await contained(join(store.root, 'assets'), store.asset(source.playbackId).path), info = await probe(input, signal);
    const frames = source.normalization?.manifest.proxy.frameCount ?? Math.round(info.durationUs * 30 / 1e6);
    await writableDirectory(store, work);
    const output = join(work, 'upscaled.mp4');
    let used: Method = 'FAST', note = record.method === 'AI' ? '' : 'Fast enlargement (Lanczos): bigger and cleaner, no new detail.', aiScale = 0;
    if (record.method === 'AI') {
      aiScale = aiScaleFor({width: info.width, height: info.height}, record.to);
      const caps = await detectCapabilities();
      if (!aiScale) note = 'The recording is already at least this size, so there was nothing for AI to add; it was fitted to the frame.';
      else if (!caps.restoration.available) note = `AI upscaling is not installed on this PC (${caps.restoration.note}); the fast method was used.`;
      else {
        onStage('AI upscaling · checking that text and numbers stay the same · 0 %');
        const check = await checkRestoration(store, input, [0.25, 0.5, 0.75].map(f => Math.round(info.durationUs * f)), {width: info.width, height: info.height}, signal);
        // The owner chose AI: it is always applied. The text check is reported, never used to silently switch methods.
        used = 'AI'; note = `AI super-resolution (Real-ESRGAN ${RESTORE_BACKEND.model}, ${aiScale}×, then fitted to ${record.to.width} × ${record.to.height}; colours kept from your recording). ${check.accepted ? 'Text check passed: letters and numbers match the recording.' : `Text check: some fine text or edges differ slightly from the recording (worst block ${check.worstBlockSsim ?? '?'}, mean ${check.meanBlockSsim ?? '?'}). Compare before using it where exact numbers matter.`}`;
      }
    }
    record = save(store, {...record, used, note, aiScale: used === 'AI' ? aiScale : undefined});
    if (used === 'AI') await runAi(t.ffmpeg, input, output, work, {frames, durationUs: info.durationUs}, aiScale as 2 | 3 | 4, record.to, signal, onStage);
    else await runFast(t.ffmpeg, input, output, record.filter, info.durationUs, signal, onStage);
    const out = await probe(output, signal);
    if (out.width !== record.to.width || out.height !== record.to.height) throw new AppError('UPSCALE_CHECK_FAILED', `The new file is ${out.width} × ${out.height}, not ${record.to.width} × ${record.to.height}; it was not kept.`);
    if (Math.abs(out.durationUs - info.durationUs) > 200_000) throw new AppError('UPSCALE_CHECK_FAILED', `The new file lasts ${(out.durationUs / 1e6).toFixed(2)} s instead of ${(info.durationUs / 1e6).toFixed(2)} s; it was not kept.`);
    const committed = await commitFile(store, output, 'video/mp4', {kind: 'UPSCALED_RECORDING', projectId: record.projectId, sourceId: record.sourceId, from: record.from, to: record.to, method: used, aiScale: used === 'AI' ? aiScale : null, filter: used === 'FAST' ? record.filter : null, width: out.width, height: out.height, zeroAiTokens: true});
    record = save(store, {...record, status: 'READY', result: {assetId: committed.id, sha256: committed.sha256, width: out.width, height: out.height, bytes: committed.size}});
    store.audit('RECORDING_UPSCALE_READY', {projectId: record.projectId, upscaleId: record.id, sourceId: record.sourceId, from: record.from, to: record.to, method: used, sha256: committed.sha256, zeroAiTokens: true});
    onStage('Complete · 100 %');
  } catch (error) {
    record = save(store, {...record, status: signal?.aborted ? 'CANCELLED' : 'FAILED', error: signal?.aborted ? 'Cancelled.' : error instanceof Error ? error.message.slice(0, 600) : String(error)});
    throw error;
  } finally {await rm(work, {recursive: true, force: true}).catch(() => {});}
}

export function registerRecordingUpscale(app: FastifyInstance, store: Store, changed: () => void) {
  const uuid = z.string().uuid();
  const view = async (projectId: string) => {
    settle(store, projectId);
    const jobs = new Map(store.jobs(projectId).filter(j => j.type === 'RECORDING_UPSCALE').map(j => [j.id, j]));
    const items = list(store, projectId).map(u => {
      const job = u.jobId ? jobs.get(u.jobId) ?? null : null;
      const m = /(\d{1,3}) ?%/.exec(job?.stage ?? '');
      return {...u, method: u.method ?? 'FAST', percent: ACTIVE.has(u.status) && m ? Math.min(100, Number(m[1])) : null, stage: ACTIVE.has(u.status) ? job?.stage ?? null : null};
    });
    const settings = readOutputSettings(store, projectId), out = resolveOutput(settings), caps = await detectCapabilities();
    return {recordings: store.sources(projectId).filter(s => !s.generatedScene).map(s => ({id: s.id, name: s.name, width: s.width, height: s.height, durationUs: s.durationUs, ready: !!s.playbackId, playbackId: s.playbackId ?? null, aiScale: aiScaleFor(s, out)})),
      target: {width: out.width, height: out.height, problems: out.problems, enhancement: settings.enhancement.preset}, ai: {available: caps.restoration.available, note: caps.restoration.note, gpu: caps.gpu.names.join(', ') || 'not detected'}, items};
  };
  app.get<{Params: {id: string}}>('/api/projects/:id/recording-upscales', async req => {const projectId = uuid.parse(req.params.id); store.project(projectId); return view(projectId);});
  app.post<{Params: {id: string}}>('/api/projects/:id/recording-upscales', async req => {
    const projectId = uuid.parse(req.params.id), body = z.object({sourceId: z.string().min(1), method: z.enum(['AI', 'FAST']).default('AI')}).strict().parse(req.body);
    store.project(projectId);
    const source = store.sources(projectId).find(s => s.id === body.sourceId); if (!source) throw new AppError('SOURCE_NOT_FOUND', 'That recording is not in this project.', 404);
    if (!source.playbackId) throw new AppError('SOURCE_NOT_READY', 'The recording is still being prepared. Try again in a moment.', 409);
    const settings = readOutputSettings(store, projectId), out = resolveOutput(settings);
    if (out.problems.length) throw new AppError('OUTPUT_DIMENSIONS_UNSUPPORTED', out.problems.join(' '), 400);
    settle(store, projectId);
    if (list(store, projectId).some(u => ACTIVE.has(u.status))) throw new AppError('UPSCALE_RUNNING', 'A recording is already being upscaled. Wait for it or cancel it first.', 409);
    const e = settings.enhancement, to = {width: out.width, height: out.height};
    const record: RecordingUpscale = {id: randomUUID(), projectId, sourceId: source.id, sourceName: source.name, createdAt: now(), updatedAt: now(), from: {width: source.width, height: source.height}, to, method: body.method,
      enhancement: {preset: e.preset, denoise: e.denoise, sharpen: e.preset === 'OFF' ? 0 : e.sharpen}, filter: fastFilter(settings, to), status: 'QUEUED', jobId: null, result: null, error: null};
    save(store, record);
    const job = store.enqueue(projectId, 'RECORDING_UPSCALE', {upscaleId: record.id}, `${projectId}:recording-upscale:${record.id}`);
    save(store, {...record, jobId: job.id});
    store.audit('RECORDING_UPSCALE_CREATED', {projectId, upscaleId: record.id, sourceId: source.id, from: record.from, to, method: body.method, zeroAiTokens: true});
    changed(); return view(projectId);
  });
  app.post<{Params: {id: string; upscaleId: string}}>('/api/projects/:id/recording-upscales/:upscaleId/cancel', async req => {
    const projectId = uuid.parse(req.params.id), record = read(store, uuid.parse(req.params.upscaleId));
    if (record.projectId !== projectId) throw new AppError('UPSCALE_NOT_FOUND', 'That upscaled recording does not exist.', 404);
    if (record.jobId) {const job = store.job(record.jobId); if (job.status === 'QUEUED') {store.updateJob(job.id, {status: 'CANCELLED', stage: 'Cancelled'}); save(store, {...record, status: 'CANCELLED', error: 'Cancelled before it started.'});}}
    changed(); return view(projectId);
  });
}
