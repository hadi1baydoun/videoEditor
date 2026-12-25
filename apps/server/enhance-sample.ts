import type {FastifyInstance} from 'fastify';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {rm} from 'node:fs/promises';
import {z} from 'zod';
import {AppError, type Job} from '../../packages/core/contracts.js';
import {Store, hashJson, now} from '../../packages/core/store.js';
import {ApprovalStore} from '../../packages/approvals/store.js';
import {assertVersionTrustCurrent} from '../../packages/core/trust.js';
import {DeliveryService} from '../../packages/delivery/service.js';
import {DELIVERY_ENCODE} from '../../packages/delivery/render.js';
import {compileDeliveryVersion} from '../../packages/delivery/version.js';
import {commitFile, contained, probe, tools, writableDirectory} from '../../packages/core/media.js';
import {ENHANCE_VERSION, OutputSettingsSchema, enhancementParams, readEnhanced, readOutputSettings, resolveOutput, saveEnhanced, type OutputSettings} from '../../packages/core/output-settings.js';
import {ANALYSIS_ALGORITHM, analyzeTreatment, checkInterpolation, buildSourceVariant, compareFiles, detectCapabilities, encodeSampleClip, momentLabel, pickMoments, type FileQuality, type Moment, type SourceVariantRef, type Treatment} from '../../packages/core/output-media.js';
import {QUALITY_ALGORITHM, detailBlocks, readRaw, type Plane} from '../../packages/core/visual-quality.js';
import {editDurationUs, intactAsset, originalOf} from './output-versions.js';
import {outputProfileInput} from './output.js';

/**
 * "Try on a sample" (enhancement review 2026-10-01): before committing to a full version, a short Before/After of the current
 * settings — the same composition, geometry, frame rate and encode the full version would have — at up to five representative
 * moments of this edit (setup text, densest text or chart, changing values, scrolling, a transition). Before is the edit with
 * enhancement Off; After is the same moments with the analyzed treatment. Both are measured at matching timestamps and the most
 * text-dense areas are saved as side-by-side crops. Zero AI tokens; nothing is uploaded; nothing is approved.
 */
export const SAMPLE_VERSION = 'sample-v3';
export interface SampleRecord {
  key: string; versionId: string; createdAt: string; settings: OutputSettings; output: {width: number; height: number; fps: number; cadence: string};
  moments: Array<{kind: Moment['kind']; label: string; editStartUs: number; sampleStartUs: number; durationUs: number}>;
  before: {assetId: string; sha256: string}; after: {assetId: string; sha256: string};
  crops: Array<{moment: string; assetId: string; region: {x: number; y: number; w: number; h: number}}>;
  quality: FileQuality | null; treatment: Treatment | null; interpolationCheck: null | {framesChecked: number; warpedBlocks: number; staticBlocks: number; flags: string[]};
  measurements: {analysisMs: number; sourceMs: number; renderBeforeMs: number; renderAfterMs: number; encodeMs: number; totalMs: number; framesRendered: number; peakEncodeMemoryBytes: number | null};
  engine: {ffmpeg: string; renderer: string; encode: string; algorithm: string};
}
const SampleRequest = z.object({versionId: z.string().uuid()}).strict();
const relevant = (s: OutputSettings) => ({preset: s.preset, aspect: s.aspect, customWidth: s.customWidth ?? null, customHeight: s.customHeight ?? null, fps: s.fps, motion: s.motion, acceleration: s.acceleration, enhancement: s.enhancement});
export function sampleKeyFor(store: Store, projectId: string, versionId: string, settings: OutputSettings) {
  const version = store.version(projectId, versionId), original = originalOf(store, projectId, versionId);
  return `SAMPLE2:${hashJson({projectId, versionId, plan: version.hash, original: original?.sha256 ?? null, settings: relevant(settings), versions: [SAMPLE_VERSION, ENHANCE_VERSION, ANALYSIS_ALGORITHM, QUALITY_ALGORITHM, DELIVERY_ENCODE.version]})}`;
}
/** Source-time spans (µs) shown in output frame ranges, from the compiled clip map (with half a second of margin). */
function sourceSpans(clips: Array<{assetId: string; inUs: number; outUs: number; rate: number; kind: string; outputStartFrame: number; outputEndFrame: number}>, ranges: Array<[number, number]>, fps: number) {
  const spans: Record<string, Array<[number, number]>> = {};
  for (const [a, b] of ranges) for (const c of clips) {
    const s = Math.max(a, c.outputStartFrame), e = Math.min(b, c.outputEndFrame); if (s >= e) continue;
    const t0 = c.kind === 'HOLD' ? c.inUs : c.inUs + (s - c.outputStartFrame) / fps * 1e6 * c.rate, t1 = c.kind === 'HOLD' ? c.inUs + 1e6 / fps : c.inUs + (e - c.outputStartFrame) / fps * 1e6 * c.rate;
    (spans[c.assetId] ??= []).push([Math.max(0, Math.round(t0 - 500_000)), Math.round(t1 + 500_000)]);
  }
  return spans;
}
/** Two most text-dense regions (16:9, a quarter of the width) of a frame, away from the borders. */
function textRegions(p: Plane, count = 2) {
  const w = Math.round(p.width / 4 / 16) * 16, h = Math.round(w * 9 / 16 / 16) * 16, blocks = detailBlocks(p), out: Array<{x: number; y: number; w: number; h: number; n: number}> = [];
  for (let y = Math.round(p.height * 0.05); y + h <= p.height * 0.95; y += h / 2) for (let x = Math.round(p.width * 0.03); x + w <= p.width * 0.97; x += w / 2) {const n = blocks.filter(b => b.x >= x && b.x < x + w && b.y >= y && b.y < y + h).length; out.push({x: Math.round(x / 2) * 2, y: Math.round(y / 2) * 2, w, h, n});}
  const picked: typeof out = [];
  for (const r of out.sort((a, b) => b.n - a.n)) {if (r.n < 4) break; if (picked.every(q => r.x + r.w <= q.x || r.x >= q.x + q.w || r.y + r.h <= q.y || r.y >= q.y + q.h)) picked.push(r); if (picked.length >= count) break;}
  return picked;
}

export async function executeEnhanceSample(store: Store, job: Job, signal?: AbortSignal, onStage: (s: string) => void = () => {}) {
  const payload = z.object({versionId: z.string().uuid(), settings: OutputSettingsSchema, key: z.string()}).strict().parse(job.payload), projectId = job.projectId;
  const settings = payload.settings as OutputSettings, out = resolveOutput(settings), params = enhancementParams(settings), began = Date.now();
  if (out.problems.length) throw new AppError('OUTPUT_DIMENSIONS_UNSUPPORTED', out.problems.join(' '), 400);
  const prior = readEnhanced(store, payload.key); if (prior) return prior;
  new ApprovalStore(store).require(projectId, payload.versionId, 'PLAN'); assertVersionTrustCurrent(store, projectId, payload.versionId);
  const original = originalOf(store, projectId, payload.versionId); if (!original || !(await intactAsset(store, original))) throw new AppError('PREVIEW_REQUIRED', 'The first preview of this edit is needed to choose sample moments.', 409);
  const t = await tools(), caps = await detectCapabilities(), originalPath = await contained(join(store.root, 'assets'), store.asset(original.assetId).path);
  onStage('Choosing sample moments · 2 %');
  const moments = await pickMoments(originalPath, editDurationUs(store, projectId, payload.versionId), signal);
  if (!moments.length) throw new AppError('SAMPLE_FAILED', 'No sample moments could be chosen from this edit.');
  const fps = 30, ranges = moments.map(m => [Math.round(m.startUs * fps / 1e6), Math.round((m.startUs + m.durationUs) * fps / 1e6)] as [number, number]);
  const {compiled} = compileDeliveryVersion(store, projectId, payload.versionId);
  // Treatment for exactly these settings (same analysis as a full version) and footage treated only around the sample moments.
  let treatment: Treatment | null = null, analysisMs = 0, sourceMs = 0; const variants: Record<string, SourceVariantRef> = {};
  if (params) {
    const a0 = Date.now();
    treatment = await analyzeTreatment(store, projectId, {clips: compiled.map, usedAssetIds: compiled.usedAssetIds, output: {width: out.width, height: out.height}, params}, signal, s => onStage(`${s.replace(/ · \d+ %$/, '')} · ${5 + Math.round(Number(/(\d+) %$/.exec(s)?.[1] ?? 0) * 0.2)} %`));
    analysisMs = Date.now() - a0;
    const spans = sourceSpans(compiled.map as never, ranges, fps), s0 = Date.now();
    for (const d of treatment.sources.filter(x => x.method !== 'NONE' && spans[x.assetId])) {
      const v = await buildSourceVariant(store, projectId, d, treatment.engine, signal, s => onStage(`Preparing the treated recording · ${s.replace(/^.* · /, '')}`.replace(/(\d+) %$/, (_m, p) => `${25 + Math.round(Number(p) * 0.15)} %`)), {ranges: spans[d.assetId], preset: 'superfast'});
      variants[d.assetId] = {assetId: v.assetId, sha256: v.sha256, width: v.width, height: v.height, key: v.key, ...(v.patchFilter ? {patchFilter: v.patchFilter} : {})};
    }
    sourceMs = Date.now() - s0;
  }
  const work = join(store.root, 'cache', `sample-${randomUUID()}`); await writableDirectory(store, work);
  try {
    const delivery = new DeliveryService(store, new ApprovalStore(store)), profile = outputProfileInput(settings);
    const render = async (label: string, v: Record<string, SourceVariantRef>, from: number, span: number) => {const r0 = Date.now(); const r = await delivery.renderSample(projectId, {versionId: payload.versionId, width: out.width, height: out.height, safeArea: profile.safeArea, ranges, variants: v}, work, signal, (done, total) => onStage(`Rendering the ${label} sample · ${Math.round(from + done / total * span)} %`)); return {...r, ms: Date.now() - r0};};
    const before = await render('Before (enhancement off)', {}, 40, 20), after = await render('After', variants, 60, 20);
    const e0 = Date.now(), beforeFile = join(work, 'before.mp4'), afterFile = join(work, 'after.mp4');
    const encodeOpts = {fps: out.fps, motion: settings.motion, acceleration: settings.acceleration};
    await encodeSampleClip(before.files, beforeFile, encodeOpts, signal, p => onStage(`Encoding the samples like the final file · ${80 + Math.round(p * 4)} %`));
    const enc = await encodeSampleClip(after.files, afterFile, encodeOpts, signal, p => onStage(`Encoding the samples like the final file · ${84 + Math.round(p * 4)} %`));
    // Interpolated frames are checked against the native frames they were made from (warped static text).
    let interpolationCheck: SampleRecord['interpolationCheck'] = null;
    if (out.fps > 30 && settings.motion === 'INTERPOLATE') {const native = join(work, 'after-native.mp4'); await encodeSampleClip(after.files, native, {fps: 30, motion: 'REPEAT', acceleration: 'CPU'}, signal); interpolationCheck = await checkInterpolation(t.ffmpeg, native, afterFile, await probe(native, signal), out.fps, signal);}
    const encodeMs = Date.now() - e0;
    // Measurements at matching timestamps; then the text crops.
    const sampleMoments: Moment[] = moments.map((m, i) => ({...m, startUs: i * m.durationUs}));
    const quality = await compareFiles(beforeFile, afterFile, sampleMoments, 'OFF_SAMPLE', signal, p => onStage(`Measuring Before and After · ${88 + Math.round(p * 7)} %`));
    const crops: SampleRecord['crops'] = [];
    for (const [i, m] of sampleMoments.entries()) {
      const at = (m.startUs + m.durationUs / 2) / 1e6, frame = (await readRaw(t.ffmpeg, ['-ss', at.toFixed(3), '-i', beforeFile, '-frames:v', '1', '-vf', 'scale=out_range=pc,format=gray'], out.width * out.height, signal, 1))[0];
      for (const r of textRegions({width: out.width, height: out.height, data: frame})) {
        const file = join(work, `crop-${i}-${r.x}-${r.y}.png`), z = Math.max(1, Math.min(3, Math.round(960 / r.w)));
        const crop = `crop=${r.w}:${r.h}:${r.x}:${r.y},scale=iw*${z}:ih*${z}:flags=neighbor`;
        await new Promise<void>((resolve, reject) => {const c = spawn(t.ffmpeg, ['-hide_banner', '-v', 'error', '-ss', at.toFixed(3), '-i', beforeFile, '-ss', at.toFixed(3), '-i', afterFile, '-filter_complex', `[0:v]${crop}[a];[1:v]${crop}[b];[a][b]hstack=2`, '-frames:v', '1', '-y', file], {windowsHide: true}); c.on('error', reject); c.on('close', (code: number) => code === 0 ? resolve() : reject(new AppError('SAMPLE_FAILED', 'A text crop could not be made.')));});
        const asset = await commitFile(store, file, 'image/png', {kind: 'ENHANCE_SAMPLE_CROP', projectId, key: payload.key, moment: m.kind, region: r, zoom: z});
        crops.push({moment: `${momentLabel(m.kind)} (${(moments[i].startUs / 1e6).toFixed(1)} s)`, assetId: asset.id, region: {x: r.x, y: r.y, w: r.w, h: r.h}});
      }
    }
    onStage('Saving the sample · 98 %');
    const b = await commitFile(store, beforeFile, 'video/mp4', {kind: 'ENHANCE_SAMPLE_BEFORE', projectId, key: payload.key}), a = await commitFile(store, afterFile, 'video/mp4', {kind: 'ENHANCE_SAMPLE_AFTER', projectId, key: payload.key, settings: relevant(settings)});
    const record: SampleRecord = {key: payload.key, versionId: payload.versionId, createdAt: now(), settings, output: {width: out.width, height: out.height, fps: out.fps, cadence: out.cadence.label},
      moments: moments.map((m, i) => ({kind: m.kind, label: momentLabel(m.kind), editStartUs: m.startUs, sampleStartUs: i * m.durationUs, durationUs: m.durationUs})),
      before: {assetId: b.id, sha256: b.sha256}, after: {assetId: a.id, sha256: a.sha256}, crops, quality, treatment, interpolationCheck,
      measurements: {analysisMs, sourceMs, renderBeforeMs: before.ms, renderAfterMs: after.ms, encodeMs, totalMs: Date.now() - began, framesRendered: before.frames + after.frames, peakEncodeMemoryBytes: enc.peakRssBytes},
      engine: {ffmpeg: t.version, renderer: caps.renderer.engine, encode: `${DELIVERY_ENCODE.version} + ${enc.encoder}`, algorithm: `${SAMPLE_VERSION}/${ANALYSIS_ALGORITHM}/${QUALITY_ALGORITHM}`}};
    saveEnhanced(store, {key: payload.key, projectId, kind: 'SAMPLE', subjectId: payload.versionId, basisSha256: original.sha256, assetId: a.id, sha256: a.sha256, beforeAssetId: b.id, width: out.width, height: out.height, params: relevant(settings), createdAt: record.createdAt, elapsedMs: record.measurements.totalMs, versionId: payload.versionId, sample: record});
    store.audit('ENHANCE_SAMPLE_COMPARED', {projectId, versionId: payload.versionId, key: payload.key, output: record.output, verdict: quality?.verdict ?? null, flags: quality?.flags ?? [], totalMs: record.measurements.totalMs, zeroAiTokens: true});
    onStage('Sample ready · 100 %');
    return record;
  } finally {await rm(work, {recursive: true, force: true}).catch(() => {});}
}

export function registerEnhanceSample(app: FastifyInstance, store: Store, changed: () => void) {
  const uuid = z.string().uuid(), ACTIVE = new Set(['QUEUED', 'RUNNING']);
  const state = (projectId: string, versionId: string) => {
    const settings = readOutputSettings(store, projectId), key = sampleKeyFor(store, projectId, versionId, settings), out = resolveOutput(settings);
    const jobs = store.jobs(projectId).filter(j => j.type === 'ENHANCE_SAMPLE' && (j.payload as {key?: string}).key === key), job = jobs.at(-1) ?? null, m = /(\d{1,3}) ?%/.exec(job?.stage ?? '');
    const sample = readEnhanced(store, key)?.sample as SampleRecord | undefined;
    return {key, applicable: !!enhancementParams(settings) || out.fps !== 30, record: sample ?? null, job: job ? {id: job.id, type: job.type, status: job.status, stage: job.stage, percent: m ? Math.min(100, Number(m[1])) : null, error: job.error ?? null, diagnostic: (job as {diagnostic?: string | null}).diagnostic ?? null} : null};
  };
  app.get<{Params: {id: string}; Querystring: {versionId: string}}>('/api/projects/:id/output/sample', async req => {const projectId = uuid.parse(req.params.id), versionId = uuid.parse(req.query.versionId); store.version(projectId, versionId); return state(projectId, versionId);});
  /** Starts (or returns) the sample for the saved settings. A finished identical sample is reused; one runs at a time. */
  app.post<{Params: {id: string}}>('/api/projects/:id/output/sample', async req => {
    const projectId = uuid.parse(req.params.id), body = SampleRequest.parse(req.body);
    new ApprovalStore(store).require(projectId, body.versionId, 'PLAN'); assertVersionTrustCurrent(store, projectId, body.versionId);
    const current = state(projectId, body.versionId);
    if (!current.applicable) throw new AppError('NOTHING_TO_COMPARE', 'Enhancement is Off and the frame rate is native: Before and After would be identical.', 409);
    if (current.record || (current.job && ACTIVE.has(current.job.status))) return current;
    if (store.jobs(projectId).some(j => j.type === 'ENHANCE_SAMPLE' && ACTIVE.has(j.status))) throw new AppError('SAMPLE_RUNNING', 'Another sample is being made; wait for it to finish.', 409);
    const settings = readOutputSettings(store, projectId), {savedAt: _s, ...snapshot} = settings;
    store.enqueue(projectId, 'ENHANCE_SAMPLE', {versionId: body.versionId, settings: snapshot, key: current.key}, `${current.key}:${hashJson({at: now()})}`);
    changed(); return state(projectId, body.versionId);
  });
}
