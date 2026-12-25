import type {FastifyInstance} from 'fastify';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {AppError, type Job} from '../../packages/core/contracts.js';
import {Store, hashJson, now} from '../../packages/core/store.js';
import {ApprovalStore} from '../../packages/approvals/store.js';
import {assertVersionTrustCurrent} from '../../packages/core/trust.js';
import {DeliveryService} from '../../packages/delivery/service.js';
import {compileDeliveryVersion} from '../../packages/delivery/version.js';
import {hashFile, contained, tools, writableDirectory} from '../../packages/core/media.js';
import {rm} from 'node:fs/promises';
import {join} from 'node:path';
import {ENHANCE_VERSION, enhancementParams, readOutputSettings, resolveOutput, saveCalibration, type EnhancementParams, type OutputSettings} from '../../packages/core/output-settings.js';
import {analyzeTreatment, assessResources, buildSourceVariant, compareFiles, detectCapabilities, encodeCadence, encodeSampleClip, ffmpegWithProgress, fileProperties, pickMoments, renderCalibrationKey, type Assessment, type Moment, type FileProperties, type FileQuality, type SourceVariantRef, type Treatment} from '../../packages/core/output-media.js';
import {outputProfileInput} from './output.js';

/**
 * Output versions (owner, 2026-10-01): another output of the same approved edit — new size, shape, frame rate and optional
 * local enhancement — without a Director call, new speech or any AI tokens. The approved timeline, original media,
 * narration, music, captions, privacy masks and screen cleanup are reused exactly through the existing delivery path.
 * The record is saved before any work is queued; one worker job runs the stages in order, each bound to the exact artifact
 * the previous stage produced. The original approved video and earlier output versions are never changed.
 *
 * v2 order (enhancement review 2026-10-01): ANALYZE → SOURCE (recorded footage only) → RENDER (captions and graphics drawn
 * crisp on top, PNG frames, BT.709) → CADENCE (one final encode, only for another frame rate) → QUALITY (compared with the
 * original; problems flagged, never hidden). Every filter argument, engine version and actual file property is recorded.
 */
type Artifact = {assetId: string; sha256: string; width: number; height: number; fps: number};
/** FPS and ENHANCE are the stages of versions made by build v1 (shown as recorded, never re-run). */
type StageName = 'ANALYZE' | 'SOURCE' | 'RENDER' | 'CADENCE' | 'QUALITY' | 'FPS' | 'ENHANCE';
type Enhancement = EnhancementParams;
type CadenceArtifact = Artifact & {method: string; filter: string; encoder: string; interpolationCheck: unknown; basis: string};
export interface OutputVersion {
  id: string; projectId: string; versionId: string; number: number; createdAt: string; updatedAt: string;
  /** Immutable snapshot taken when Create was pressed; later setting changes never alter this record. */
  snapshot: {settings: OutputSettings; width: number; height: number; fps: number; motion?: 'REPEAT' | 'INTERPOLATE'; acceleration?: 'CPU' | 'GPU'; cadence?: {method: string; label: string}; profileId: string; enhancement: null | Enhancement | {preset: 'GENTLE' | 'STRONG'; denoise: boolean; sharpen: number; version: string};
    /** Local review render authorization: the edit's PLAN record + the owner's Create action (no content approval needed). */
    planApprovalId: string; authorizedAt: string; contentApprovalId?: string};
  /** The owner's explicit approval of exactly this version's final file (CONTENT approval of the variant). */
  approval?: {approvalId: string; assetId: string; sha256: string; approvedAt: string};
  status: 'QUEUED' | 'RUNNING' | 'READY' | 'FAILED' | 'CANCELLED';
  stages: Array<{name: StageName; status: 'PENDING' | 'RUNNING' | 'DONE' | 'REUSED' | 'FAILED' | 'SKIPPED'; detail?: string}>;
  treatment?: Treatment;
  artifacts: {sources?: Record<string, SourceVariantRef>; render?: Artifact & {exportId: string; inputs?: string; encode?: unknown}; cadence?: CadenceArtifact; fps?: Artifact; enhanced?: Artifact};
  final: Artifact | null; properties?: FileProperties; quality?: FileQuality | null; qualityNote?: string;
  jobIds: string[]; error: {code: string; message: string} | null;
  technicalReview: 'PENDING'; provenance: {masterPlanHash: string; masterPreviewSha256: string | null; zeroAiTokens: true; directorCalls: 0; speechGenerated: false; engines?: Record<string, string | null>; color?: string; pipeline?: string};
}
function migrate(store: Store) {store.db.exec('CREATE TABLE IF NOT EXISTS output_versions(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,version_id TEXT NOT NULL,json TEXT NOT NULL)');}
const read = (store: Store, id: string): OutputVersion => {migrate(store); const row = store.db.prepare('SELECT json FROM output_versions WHERE id=?').get(id) as {json: string} | undefined; if (!row) throw new AppError('OUTPUT_VERSION_NOT_FOUND', 'That output version does not exist.', 404); return JSON.parse(row.json);};
const save = (store: Store, value: OutputVersion) => {migrate(store); value.updatedAt = now(); store.db.prepare('INSERT INTO output_versions VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(value.id, value.projectId, value.versionId, JSON.stringify(value)); return value;};
export const listOutputVersions = (store: Store, projectId: string, versionId: string): OutputVersion[] => {migrate(store); return (store.db.prepare('SELECT json FROM output_versions WHERE project_id=? AND version_id=?').all(projectId, versionId) as Array<{json: string}>).map(r => JSON.parse(r.json) as OutputVersion).sort((a, b) => b.number - a.number);};
const ACTIVE = new Set(['QUEUED', 'RUNNING']);
const firstLine = (text?: string | null) => text ? text.split(String.fromCharCode(10))[0].trim() : null;
export const isV2Enhancement = (e: OutputVersion['snapshot']['enhancement']): e is Enhancement => !!e && 'method' in e;
export const editDurationUs = (store: Store, projectId: string, versionId: string) => store.version(projectId, versionId).plan.segments.reduce((n, s) => n + (s.holdUs ?? (s.outUs - s.inUs) / s.rate), 0);

/** Resource check for exactly the stages this output needs, per stage and backend. */
async function assessStages(store: Store, projectId: string, versionId: string, settings: OutputSettings): Promise<Assessment> {
  return assessResources(store, projectId, {purpose: 'OUTPUT_VERSION', durationUs: editDurationUs(store, projectId, versionId), settings});
}

/** The approved video as it is ("Original"): the exact preview file that was watched and approved. */
export function originalOf(store: Store, projectId: string, versionId: string) {
  const version = store.version(projectId, versionId); if (!version.previewId) return null;
  const asset = store.asset(version.previewId), meta = (() => {try {return JSON.parse((asset as {json?: string}).json ?? '{}') as {width?: number; height?: number; renderScale?: number};} catch {return {};}})();
  const scale = typeof meta.renderScale === 'number' ? meta.renderScale : 1;
  return {assetId: asset.id, sha256: asset.sha256, width: meta.width ?? Math.round(version.plan.width * scale), height: meta.height ?? Math.round(version.plan.height * scale), fps: version.plan.fps};
}
/** The approved edit render, when it was made at exactly this 16:9 size with the final encode. */
function finalPreviewAt(store: Store, projectId: string, versionId: string, width: number, height: number) {
  const version = store.version(projectId, versionId); if (!version.previewId || Math.abs(width * 9 - height * 16) > 16) return null;
  const asset = store.asset(version.previewId), meta = (() => {try {return JSON.parse(asset.json ?? '{}') as {width?: number; height?: number; encode?: string};} catch {return {};}})();
  return meta.encode === 'FINAL' && meta.width === width && meta.height === height ? {assetId: asset.id, sha256: asset.sha256} : null;
}
export const intactAsset = async (store: Store, a: {assetId: string; sha256: string} | undefined | null) => {if (!a) return false; try {const asset = store.asset(a.assetId); return asset.sha256 === a.sha256 && await hashFile(await contained(join(store.root, 'assets'), asset.path)) === a.sha256;} catch {return false;}};
/** Identity of the footage a render was made from (part of the render's reuse check). */
const inputsOf = (variants: Record<string, SourceVariantRef>) => hashJson(Object.fromEntries(Object.entries(variants).sort().map(([id, v]) => [id, {sha256: v.sha256, key: v.key}])));

type StageHook = (name: 'RENDER' | 'CADENCE', status: OutputVersion['stages'][number]['status'], detail?: string) => void;
/**
 * Renders an edit with optional treated footage and a cadence conversion through delivery: the shared core of output versions
 * and platform files. Each step is bound to the exact artifact before it; recorded steps are reused only when intact and made
 * from the same inputs.
 */
export async function produceTreated(store: Store, input: {projectId: string; versionId: string; profileId: string; fps: number; motion: 'REPEAT' | 'INTERPOLATE'; acceleration: 'CPU' | 'GPU'; variants: Record<string, SourceVariantRef>; authorization: {kind: 'LOCAL_REVIEW'; id: string} | {kind: 'CONTENT'}; label: string},
  done: {render?: OutputVersion['artifacts']['render']; cadence?: CadenceArtifact}, hooks: {stage: StageHook; saveRender: (r: NonNullable<OutputVersion['artifacts']['render']>) => void; saveCadence: (c: CadenceArtifact) => void}, signal?: AbortSignal, onStage: (s: string) => void = () => {}) {
  const delivery = new DeliveryService(store, new ApprovalStore(store)), cadence = input.fps !== 30, inputs = inputsOf(input.variants);
  let render = done.render;
  if (!(render && render.inputs === inputs && await intactAsset(store, render))) {
    const profile = delivery.profiles().find(p => p.id === input.profileId); if (!profile) throw new AppError('OUTPUT_PROFILE_CHANGED', 'The output profile for this size is missing; create a new version.', 409);
    const same = Object.keys(input.variants).length ? null : finalPreviewAt(store, input.projectId, input.versionId, profile.width, profile.height);
    if (same && await intactAsset(store, same)) {
      render = {exportId: `approved-preview:${same.assetId}`, assetId: same.assetId, sha256: same.sha256, width: profile.width, height: profile.height, fps: 30, inputs, encode: {reused: 'APPROVED_RENDER_FINAL_ENCODE'}};
      hooks.saveRender(render); hooks.stage('RENDER', 'REUSED', 'Your approved render already is this size with the final encode, so it was not rendered again.');
    }
  }
  if (!(render && render.inputs === inputs && await intactAsset(store, render))) {
    hooks.stage('RENDER', 'RUNNING');
    const profile = delivery.profiles().find(p => p.id === input.profileId)!;
    const began = Date.now();
    const result = await delivery.previewBatch(input.projectId, {versionId: input.versionId, profileIds: [profile.id], layout: {mode: 'FIT_CONTEXT'}}, signal, s => onStage(`${input.label} · ${s}`), {...(input.authorization.kind === 'LOCAL_REVIEW' ? {authorization: 'LOCAL_REVIEW' as const, localReviewId: input.authorization.id} : {}), variants: input.variants, quality: cadence ? 'INTERMEDIATE' : 'FINAL'});
    const preview = result.previews.find(p => p.profileId === profile.id);
    if (!preview || preview.status !== 'READY_FOR_TECHNICAL_REVIEW' || !preview.assetId || !preview.assetHash) throw new AppError(preview?.error?.code ?? 'RENDER_FAILED', preview?.error?.message ?? 'The render did not finish.');
    const checks = (preview.checks ?? {}) as {encodeReused?: boolean; machineElapsedMs?: number; encode?: unknown; durationUs?: number};
    render = {exportId: preview.id, assetId: preview.assetId, sha256: preview.assetHash, width: profile.width, height: profile.height, fps: 30, inputs, encode: checks.encode ?? null};
    hooks.saveRender(render); hooks.stage('RENDER', checks.encodeReused ? 'REUSED' : 'DONE');
    if (!checks.encodeReused && checks.durationUs) saveCalibration(store, input.projectId, randomUUID(), {stage: 'RENDER', key: renderCalibrationKey(profile.width, profile.height, cadence ? 'INTERMEDIATE' : 'FINAL'), measuredAt: now(), secondsPerUnit: Math.round((checks.machineElapsedMs ?? Date.now() - began) / 1000 / (checks.durationUs / 1e6) * 1000) / 1000, unit: 'OUTPUT_SECOND', peakMemoryBytes: null, sample: `${Math.round(checks.durationUs / 1e6)} s edit at ${profile.width} × ${profile.height}`});
  } else hooks.stage('RENDER', 'REUSED');
  let final: Artifact = render, cadenceArtifact = done.cadence;
  if (cadence) {
    if (!(cadenceArtifact && cadenceArtifact.basis === render.sha256 && await intactAsset(store, cadenceArtifact))) {
      hooks.stage('CADENCE', 'RUNNING');
      const c = await encodeCadence(store, input.projectId, {assetId: render.assetId, sha256: render.sha256}, {fps: input.fps, motion: input.motion, acceleration: input.acceleration, label: 'Frame rate'}, signal, onStage);
      cadenceArtifact = {assetId: c.assetId, sha256: c.sha256, width: c.width, height: c.height, fps: c.fps, method: c.method, filter: c.filter, encoder: c.encoder, interpolationCheck: c.interpolationCheck, basis: render.sha256};
      hooks.saveCadence(cadenceArtifact); hooks.stage('CADENCE', 'DONE', c.interpolationCheck?.flags.length ? `Warped text found in ${c.interpolationCheck.warpedBlocks} of ${c.interpolationCheck.staticBlocks} static text blocks.` : c.method === 'REPEAT' ? 'Each frame repeated (no new motion).' : undefined);
    } else hooks.stage('CADENCE', 'REUSED');
    final = cadenceArtifact;
  }
  return {render, cadence: cadenceArtifact, final: {assetId: final.assetId, sha256: final.sha256, width: final.width, height: final.height, fps: input.fps}};
}

/**
 * Before/After for a finished enhanced version: the representative moments rendered with enhancement Off at the version's
 * size, frame rate and encode, against the same moments cut from the finished file (matching timestamps and geometry).
 */
async function compareWithOff(store: Store, record: OutputVersion, finalPath: string, moments: Moment[], signal?: AbortSignal, onStage: (s: string) => void = () => {}) {
  const snap = record.snapshot, settings = snap.settings, profile = outputProfileInput(settings), fps = 30, t = await tools();
  const ranges = moments.map(m => [Math.round(m.startUs * fps / 1e6), Math.round((m.startUs + m.durationUs) * fps / 1e6)] as [number, number]);
  const work = join(store.root, 'cache', `quality-${randomUUID()}`); await writableDirectory(store, work);
  try {
    const delivery = new DeliveryService(store, new ApprovalStore(store));
    const off = await delivery.renderSample(record.projectId, {versionId: record.versionId, width: snap.width, height: snap.height, safeArea: profile.safeArea, ranges}, work, signal, (done, total) => onStage(`Quality check · rendering the moments with enhancement off · ${Math.round(done / total * 60)} %`));
    const before = join(work, 'off.mp4'), after = join(work, 'final-moments.mp4');
    await encodeSampleClip(off.files, before, {fps: snap.fps, motion: snap.motion ?? 'REPEAT', acceleration: 'CPU'}, signal);
    const cuts: string[] = [];
    for (const [i, m] of moments.entries()) {const file = join(work, `cut-${i}.mp4`); await ffmpegWithProgress(t.ffmpeg, ['-ss', (m.startUs / 1e6).toFixed(6), '-i', finalPath, '-t', (m.durationUs / 1e6).toFixed(6), '-map', '0:v:0', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '8', '-y', file], m.durationUs, signal, () => {}); cuts.push(file);}
    await encodeSampleClip(cuts, after, {fps: snap.fps, motion: 'REPEAT', acceleration: 'CPU'}, signal);
    const q = await compareFiles(before, after, moments.map((m, i) => ({...m, startUs: i * m.durationUs})), 'OFF_SAMPLE', signal, p => onStage(`Quality check · comparing with enhancement off · ${60 + Math.round(p * 40)} %`));
    return q ? {...q, moments: q.moments.map((m, i) => ({...m, startUs: moments[i].startUs}))} : q;
  } finally {await rm(work, {recursive: true, force: true}).catch(() => {});}
}

/** Worker: runs the remaining stages of one output version, reusing every stage artifact that is recorded, intact and current. */
export async function executeOutputVersion(store: Store, job: Job, signal?: AbortSignal, onStage: (s: string) => void = () => {}) {
  const id = z.object({outputVersionId: z.string().uuid()}).strict().parse(job.payload).outputVersionId;
  let record = read(store, id);
  if (record.projectId !== job.projectId) throw new AppError('OUTPUT_VERSION_MISMATCH', 'This job belongs to another project.', 409);
  const stage = (name: StageName, status: OutputVersion['stages'][number]['status'], detail?: string) => {record = save(store, {...record, stages: record.stages.map(s => s.name === name ? {...s, status, ...(detail ? {detail} : {})} : s)});};
  record = save(store, {...record, status: 'RUNNING', error: null});
  const snap = record.snapshot;
  try {
    if (snap.enhancement && !isV2Enhancement(snap.enhancement)) throw new AppError('ENHANCEMENT_RETIRED', 'This version was set up by an earlier build whose enhancement was replaced. Create a new version.', 409);
    if (record.stages.some(s => s.name === 'FPS' || s.name === 'ENHANCE')) throw new AppError('OUTPUT_VERSION_V1', 'This version was made by an earlier build; create a new version to use the corrected pipeline.', 409);
    const approvals = new ApprovalStore(store);
    if (approvals.require(record.projectId, record.versionId, 'PLAN').id !== snap.planApprovalId) throw new AppError('APPROVAL_CHANGED', 'The render permission of this edit changed since the output version was created. Create a new output version.', 409);
    assertVersionTrustCurrent(store, record.projectId, record.versionId);
    const params = isV2Enhancement(snap.enhancement) ? snap.enhancement : null, caps = await detectCapabilities();
    record = save(store, {...record, provenance: {...record.provenance, engines: {ffmpeg: caps.ffmpeg.version, renderer: caps.renderer.engine, encoder: snap.fps !== 30 && snap.acceleration === 'GPU' ? caps.ffmpeg.workingHardwareEncoder : 'libx264', restoration: params?.method === 'RESTORE' ? caps.restoration.available ? `${caps.restoration.backend} ${caps.restoration.model}` : 'not installed' : null, enhancement: params ? ENHANCE_VERSION : null}, color: 'BT.709, limited (tv) range, yuv420p, no ICC profile; PNG frames from Chrome', pipeline: 'analyze → recorded footage → render (graphics on top) → cadence → quality'}});
    // 1–2. Treatment of the recorded footage (only with enhancement).
    const variants: Record<string, SourceVariantRef> = {};
    if (params) {
      const {compiled} = compileDeliveryVersion(store, record.projectId, record.versionId);
      if (!record.treatment) {
        stage('ANALYZE', 'RUNNING'); onStage('Analyzing the recording · 0 %');
        const treatment = await analyzeTreatment(store, record.projectId, {clips: compiled.map, usedAssetIds: compiled.usedAssetIds, output: {width: snap.width, height: snap.height}, params}, signal, s => onStage(s));
        record = save(store, {...record, treatment});
        const refused = treatment.sources.find(d => d.restoration && !d.restoration.accepted)?.restoration?.reason;
        stage('ANALYZE', 'DONE', [...treatment.sources.map(d => d.method === 'NONE' ? 'No change needed.' : `${d.method === 'RESTORE' ? 'Restoration' : 'Finishing'}: sharpening ${d.sharpen.chosen}${d.noise.decision === 'APPLIED' ? `, denoise ${d.noise.spatialLuma}` : ', no denoise'}${d.raster.factor > 1 ? `, ${d.raster.factor}× Lanczos raster` : ''}. ${d.sharpen.reason}`), ...(refused ? [refused] : [])].join(' '));
      } else stage('ANALYZE', 'REUSED');
      const treatment = record.treatment!, active = treatment.sources.filter(d => d.method !== 'NONE');
      if (!active.length) stage('SOURCE', 'SKIPPED', 'The recording needs no treatment at this size.');
      let built = false;
      for (const [k, d] of active.entries()) {
        const prior = record.artifacts.sources?.[d.assetId];
        if (prior && await intactAsset(store, prior)) {variants[d.assetId] = prior; continue;}
        stage('SOURCE', 'RUNNING');
        const v = await buildSourceVariant(store, record.projectId, d, treatment.engine, signal, s => onStage(`Recording ${k + 1} of ${active.length} · ${s}`)); if (!v.reused) built = true;
        const ref: SourceVariantRef = {assetId: v.assetId, sha256: v.sha256, width: v.width, height: v.height, key: v.key, ...(v.patchFilter ? {patchFilter: v.patchFilter} : {})};
        variants[d.assetId] = ref; record = save(store, {...record, artifacts: {...record.artifacts, sources: {...record.artifacts.sources, [d.assetId]: ref}}});
      }
      if (active.length) stage('SOURCE', built ? 'DONE' : 'REUSED');
    }
    // 3–4. Render with the treated footage (graphics drawn on top), then the cadence conversion of exactly that render.
    const made = await produceTreated(store, {projectId: record.projectId, versionId: record.versionId, profileId: snap.profileId, fps: snap.fps, motion: snap.motion ?? 'REPEAT', acceleration: snap.acceleration ?? 'CPU', variants, authorization: {kind: 'LOCAL_REVIEW', id: record.id}, label: 'Rendering'}, {render: record.artifacts.render, cadence: record.artifacts.cadence},
      {stage: (n, s, d) => stage(n, s, d), saveRender: r => {record = save(store, {...record, artifacts: {...record.artifacts, render: r}});}, saveCadence: c => {record = save(store, {...record, artifacts: {...record.artifacts, cadence: c}});}}, signal, onStage);
    // 5. Quality. With enhancement: the finished file against the same moments rendered with enhancement Off at the same
    //    size and frame rate (the true Before/After). Without enhancement: against the approved original when the size is
    //    the same (the render path itself must not change the picture); a different size cannot be compared pixel for pixel.
    stage('QUALITY', 'RUNNING'); onStage('Quality check · 0 %');
    const original = originalOf(store, record.projectId, record.versionId), finalPath = await contained(join(store.root, 'assets'), store.asset(made.final.assetId).path);
    const properties = await fileProperties(finalPath, signal);
    let quality: FileQuality | null = null, qualityNote = '';
    if (original && await intactAsset(store, original)) {
      const originalPath = await contained(join(store.root, 'assets'), store.asset(original.assetId).path), moments = await pickMoments(originalPath, editDurationUs(store, record.projectId, record.versionId), signal);
      if (original.assetId === made.final.assetId) qualityNote = 'This file is your approved render itself (rendered once at this size), so there is nothing to compare.';
      else if (params && Object.keys(variants).length) quality = await compareWithOff(store, record, finalPath, moments, signal, onStage);
      else if (original.width === made.final.width && original.height === made.final.height) quality = await compareFiles(originalPath, finalPath, moments, 'ORIGINAL', signal, p => onStage(`Quality check · comparing with the original · ${Math.round(p * 100)} %`));
      else qualityNote = params ? 'No treatment was applied at this size, so there is nothing to compare.' : `No enhancement: this is the same edit rendered at ${made.final.width} × ${made.final.height}. A different size cannot be compared pixel for pixel with the ${original.width} × ${original.height} original; watch it yourself.`;
      if (!quality && !qualityNote) qualityNote = 'Not compared: this shape frames the edit differently from the original, so pixels cannot be matched. Watch it yourself.';
    } else qualityNote = 'Not compared: the original preview is not available.';
    stage('QUALITY', quality ? 'DONE' : 'SKIPPED', quality ? quality.summary : qualityNote);
    record = save(store, {...record, status: 'READY', final: made.final, properties, quality, qualityNote, error: null});
    store.audit('OUTPUT_VERSION_READY', {projectId: record.projectId, versionId: record.versionId, outputVersionId: record.id, number: record.number, width: made.final.width, height: made.final.height, fps: made.final.fps, enhancement: snap.enhancement, sha256: made.final.sha256, quality: quality ? {verdict: quality.verdict, flags: quality.flags} : null, technicalReview: 'PENDING', zeroAiTokens: true});
    onStage('Complete · 100 %');
  } catch (error) {
    const cancelled = signal?.aborted, code = error instanceof AppError ? error.code : 'OUTPUT_VERSION_FAILED', message = error instanceof Error ? error.message.slice(0, 600) : String(error);
    record = save(store, {...record, status: cancelled ? 'CANCELLED' : 'FAILED', error: cancelled ? {code: 'CANCELLED', message: 'Cancelled. Finished stages are kept; Retry continues from there.'} : {code, message}, stages: record.stages.map(s => s.status === 'RUNNING' ? {...s, status: 'FAILED'} : s)});
    throw error;
  }
}

export function registerOutputVersions(app: FastifyInstance, store: Store, changed: () => void) {
  const uuid = z.string().uuid(), approvals = new ApprovalStore(store), delivery = new DeliveryService(store, approvals);
  const view = (projectId: string, versionId: string) => {
    const jobs = new Map(store.jobs(projectId).filter(j => j.type === 'OUTPUT_VERSION').map(j => [j.id, j]));
    // A job stopped outside the worker (cancelled while queued, app closed) leaves the record waiting: settle it so the page is truthful.
    for (const v of listOutputVersions(store, projectId, versionId)) {const job = v.jobIds.length ? jobs.get(v.jobIds.at(-1)!) : undefined; if ((v.status === 'QUEUED' || v.status === 'RUNNING') && job && ['CANCELLED', 'FAILED'].includes(job.status)) save(store, {...v, status: job.status === 'CANCELLED' ? 'CANCELLED' : 'FAILED', error: v.error ?? {code: job.error ?? job.status, message: job.status === 'CANCELLED' ? 'Cancelled. Finished stages are kept; Retry continues from there.' : `Stopped: ${firstLine((job as {diagnostic?: string}).diagnostic) ?? job.error ?? 'unknown error'}`}, stages: v.stages.map(st => st.status === 'RUNNING' ? {...st, status: 'FAILED'} : st)});}
    return {original: originalOf(store, projectId, versionId), versions: listOutputVersions(store, projectId, versionId).map(v => {const job = v.jobIds.length ? jobs.get(v.jobIds.at(-1)!) ?? null : null; const m = /(\d{1,3}) ?%/.exec(job?.stage ?? ''); return {...v, job: job ? {id: job.id, status: job.status, stage: job.stage, percent: m ? Math.min(100, Number(m[1])) : null} : null};})};
  };
  app.get<{Params: {id: string}; Querystring: {versionId: string}}>('/api/projects/:id/output/versions', async req => {const projectId = uuid.parse(req.params.id), versionId = uuid.parse(req.query.versionId); store.version(projectId, versionId); return view(projectId, versionId);});
  /** Download tab: every finished exported file of the project, newest first, whatever edit it came from. */
  app.get<{Params: {id: string}}>('/api/projects/:id/downloads', async req => {
    const projectId = uuid.parse(req.params.id); store.project(projectId); migrate(store);
    const rows = (store.db.prepare('SELECT json FROM output_versions WHERE project_id=?').all(projectId) as Array<{json: string}>).map(r => JSON.parse(r.json) as OutputVersion);
    const files = rows.filter(v => v.status === 'READY' && v.final).flatMap(v => {try {const a = store.asset(v.final!.assetId); return [{id: v.id, number: v.number, versionId: v.versionId, assetId: a.id, width: v.final!.width, height: v.final!.height, fps: v.final!.fps, bytes: a.size, enhancement: v.snapshot.enhancement ? v.snapshot.enhancement.preset : 'OFF', madeAt: v.updatedAt}];} catch {return [];}});
    return {files: files.sort((a, b) => b.madeAt.localeCompare(a.madeAt))};
  });
  /** Resource check for the stages a new output version would run with the saved settings (nothing is created). */
  app.post<{Params: {id: string}}>('/api/projects/:id/output/versions/check', async req => {const projectId = uuid.parse(req.params.id), body = z.object({versionId: uuid}).strict().parse(req.body); store.version(projectId, body.versionId); return assessStages(store, projectId, body.versionId, readOutputSettings(store, projectId));});
  /** Create new video version: snapshot → resource check → record saved → one job queued. */
  app.post<{Params: {id: string}}>('/api/projects/:id/output/versions', async req => {
    const projectId = uuid.parse(req.params.id), body = z.object({versionId: uuid, settingsSavedAt: z.string().optional()}).strict().parse(req.body);
    // Local review render: the edit's render permission (PLAN) + this explicit Create action. Final approval comes later.
    const plan = approvals.require(projectId, body.versionId, 'PLAN'); assertVersionTrustCurrent(store, projectId, body.versionId);
    if (!store.version(projectId, body.versionId).previewId) throw new AppError('PREVIEW_REQUIRED', 'Wait for the first preview of this edit to finish; new versions are made from it.', 409);
    const settings = readOutputSettings(store, projectId);
    if (body.settingsSavedAt && settings.savedAt && body.settingsSavedAt !== settings.savedAt) throw new AppError('SETTINGS_CHANGED', 'The settings changed while you were pressing Create. Check them and press Create again.', 409);
    const out = resolveOutput(settings); if (out.problems.length) throw new AppError('OUTPUT_DIMENSIONS_UNSUPPORTED', out.problems.join(' '), 400);
    const existing = listOutputVersions(store, projectId, body.versionId), running = existing.find(v => v.status === 'QUEUED' || v.status === 'RUNNING');
    if (running) throw new AppError('OUTPUT_VERSION_RUNNING', `Output version ${running.number} is still being made. Wait for it or cancel it first.`, 409);
    const check = await assessStages(store, projectId, body.versionId, settings);
    if (check.verdict === 'BLOCKED') throw new AppError('RESOURCES_INSUFFICIENT', `This output cannot be made on this PC right now. ${check.reasons.join(' ')}${check.recommendations.length ? ` Suggestions: ${check.recommendations.join(' ')}` : ''}`, 409);
    const input = outputProfileInput(settings), known = delivery.profiles().find(p => p.id === input.id);
    const profile = known && known.width === input.width && known.height === input.height && JSON.stringify(known.safeArea) === JSON.stringify(input.safeArea) ? known : delivery.saveProfile(input);
    const params = enhancementParams(settings), version = store.version(projectId, body.versionId), original = originalOf(store, projectId, body.versionId);
    const record: OutputVersion = {id: randomUUID(), projectId, versionId: body.versionId, number: (existing[0]?.number ?? 0) + 1, createdAt: now(), updatedAt: now(),
      snapshot: {settings: {...settings}, width: out.width, height: out.height, fps: out.fps, motion: settings.motion, acceleration: settings.acceleration, cadence: out.cadence, profileId: profile.id, enhancement: params, planApprovalId: plan.id, authorizedAt: now()},
      status: 'QUEUED', stages: [...(params ? [{name: 'ANALYZE' as const, status: 'PENDING' as const}, {name: 'SOURCE' as const, status: 'PENDING' as const}] : []), {name: 'RENDER', status: 'PENDING'}, ...(out.fps !== 30 ? [{name: 'CADENCE' as const, status: 'PENDING' as const}] : []), {name: 'QUALITY', status: 'PENDING'}],
      artifacts: {}, final: null, jobIds: [], error: null, technicalReview: 'PENDING', provenance: {masterPlanHash: version.hash, masterPreviewSha256: original?.sha256 ?? null, zeroAiTokens: true, directorCalls: 0, speechGenerated: false}};
    save(store, record); // persisted before any work is queued
    const job = store.enqueue(projectId, 'OUTPUT_VERSION', {outputVersionId: record.id}, `${projectId}:output-version:${record.id}:1`);
    save(store, {...record, jobIds: [job.id]});
    store.audit('OUTPUT_VERSION_CREATED', {projectId, versionId: body.versionId, outputVersionId: record.id, number: record.number, snapshot: record.snapshot, assessment: check.verdict, zeroAiTokens: true});
    changed(); return {...view(projectId, body.versionId), created: record.id, check};
  });
  /** Safe retry: continues the same record with its snapshot; intact, current stage artifacts are reused, only the rest runs. */
  app.post<{Params: {id: string; outputId: string}}>('/api/projects/:id/output/versions/:outputId/retry', async req => {
    const projectId = uuid.parse(req.params.id), record = read(store, uuid.parse(req.params.outputId)); z.object({}).strict().parse(req.body ?? {});
    if (record.projectId !== projectId) throw new AppError('OUTPUT_VERSION_NOT_FOUND', 'That output version does not exist.', 404);
    if (!['FAILED', 'CANCELLED'].includes(record.status)) throw new AppError('OUTPUT_VERSION_NOT_RETRYABLE', 'Only a failed or cancelled output version can be retried.', 409);
    if (store.jobs(projectId).some(j => j.type === 'OUTPUT_VERSION' && ACTIVE.has(j.status))) throw new AppError('OUTPUT_VERSION_RUNNING', 'Another output version is being made; retry when it has finished.', 409);
    const job = store.enqueue(projectId, 'OUTPUT_VERSION', {outputVersionId: record.id}, `${projectId}:output-version:${record.id}:${record.jobIds.length + 1}:${hashJson({at: now()})}`);
    save(store, {...record, status: 'QUEUED', error: null, jobIds: [...record.jobIds, job.id], stages: record.stages.map(s => s.status === 'FAILED' ? {...s, status: 'PENDING'} : s)});
    changed(); return view(projectId, record.versionId);
  });
  app.post<{Params: {id: string; outputId: string}}>('/api/projects/:id/output/versions/:outputId/cancel', async req => {
    const projectId = uuid.parse(req.params.id), record = read(store, uuid.parse(req.params.outputId)); z.object({}).strict().parse(req.body ?? {});
    if (record.projectId !== projectId) throw new AppError('OUTPUT_VERSION_NOT_FOUND', 'That output version does not exist.', 404);
    const jobId = record.jobIds.at(-1); if (!jobId) throw new AppError('OUTPUT_VERSION_NOT_RUNNING', 'Nothing is running for this output.', 409);
    const job = store.job(jobId);
    if (job.status === 'QUEUED') {store.updateJob(jobId, {status: 'CANCELLED', stage: 'Cancelled'}); save(store, {...record, status: 'CANCELLED', error: {code: 'CANCELLED', message: 'Cancelled before it started.'}});}
    changed(); return {jobId, status: job.status};
  });
}
