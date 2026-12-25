import type {FastifyInstance} from 'fastify';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {z} from 'zod';
import {AppError, type Job} from '../../packages/core/contracts.js';
import {Store, hashJson, now} from '../../packages/core/store.js';
import {ApprovalStore} from '../../packages/approvals/store.js';
import {assertVersionTrustCurrent} from '../../packages/core/trust.js';
import {DeliveryService} from '../../packages/delivery/service.js';
import {contained, hashFile} from '../../packages/core/media.js';
import type {SourceVariantRef} from '../../packages/core/output-media.js';
import {isV2Enhancement, listOutputVersions, produceTreated, type OutputVersion} from './output-versions.js';

/**
 * Final approval and platform outputs (owner, 2026-10-01). The owner approves one exact finished file — the original preview
 * or an output version — then chooses platforms. Each platform file is derived from that approved variant with its captured
 * treatment: the variant file itself when the platform has the same size, otherwise a fresh composition of the same immutable
 * edit through delivery from the same enhanced footage files (captions and graphics drawn at the platform's size), then the
 * same cadence conversion. A platform file
 * with another size or shape needs its own review before download. Local files for manual upload; nothing is published.
 */
/** The approved file's treatment, captured at approval: its enhanced footage (exact variant files), frame rate, motion and encoder. */
type Treatment = {width: number; height: number; fps: number; motion?: 'REPEAT' | 'INTERPOLATE'; acceleration?: 'CPU' | 'GPU'; variants?: Record<string, SourceVariantRef>; enhancement: null | {preset: 'GENTLE' | 'STRONG'; denoise: boolean | string; sharpen: number; method?: string}};
type Source = {kind: 'ORIGINAL' | 'OUTPUT_VERSION'; outputVersionId: string | null; number: number | null; assetId: string; sha256: string} & Treatment;
type Item = {profileId: string; label: string; width: number; height: number; method: 'APPROVED_FILE' | 'FRESH_RENDER'; status: 'PENDING' | 'RUNNING' | 'READY' | 'FAILED';
  artifact: null | {assetId: string; sha256: string; width: number; height: number; fps: number}; steps: string[]; review: 'COVERED_BY_APPROVAL' | 'PENDING' | 'REVIEWED'; reviewedAt?: string; error: string | null};
export interface PlatformSet {id: string; projectId: string; versionId: string; createdAt: string; updatedAt: string; approvalId: string; source: Source; items: Item[]; status: 'QUEUED' | 'RUNNING' | 'READY' | 'FAILED' | 'CANCELLED'; jobIds: string[]; publishing: false}
/** Existing platform choices (style targetPlatforms) → existing delivery profiles. */
export const PLATFORM_PROFILES: Record<string, string[]> = {YOUTUBE: ['youtube_landscape'], TIKTOK: ['tiktok_portrait'], INSTAGRAM: ['instagram_reel'], FACEBOOK: ['facebook_feed'], X: ['x_feed']};
function migrate(store: Store) {store.db.exec('CREATE TABLE IF NOT EXISTS platform_outputs(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,version_id TEXT NOT NULL,json TEXT NOT NULL)');}
const read = (store: Store, id: string): PlatformSet => {migrate(store); const row = store.db.prepare('SELECT json FROM platform_outputs WHERE id=?').get(id) as {json: string} | undefined; if (!row) throw new AppError('PLATFORM_SET_NOT_FOUND', 'Those platform outputs do not exist.', 404); return JSON.parse(row.json);};
const save = (store: Store, value: PlatformSet) => {migrate(store); value.updatedAt = now(); store.db.prepare('INSERT INTO platform_outputs VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(value.id, value.projectId, value.versionId, JSON.stringify(value)); return value;};
export const listPlatformSets = (store: Store, projectId: string, versionId: string): PlatformSet[] => {migrate(store); return (store.db.prepare('SELECT json FROM platform_outputs WHERE project_id=? AND version_id=?').all(projectId, versionId) as Array<{json: string}>).map(r => JSON.parse(r.json) as PlatformSet).sort((a, b) => b.createdAt.localeCompare(a.createdAt));};
const intact = async (store: Store, a: {assetId: string; sha256: string} | null | undefined) => {if (!a) return false; try {const asset = store.asset(a.assetId); return asset.sha256 === a.sha256 && await hashFile(await contained(join(store.root, 'assets'), asset.path)) === a.sha256;} catch {return false;}};

/** Worker: prepares every pending platform file of one set from its approved source, bound to that exact file. */
export async function executePlatformOutputs(store: Store, job: Job, signal?: AbortSignal, onStage: (s: string) => void = () => {}) {
  let set = read(store, z.object({platformSetId: z.string().uuid()}).strict().parse(job.payload).platformSetId);
  const src = set.source, approvals = new ApprovalStore(store), delivery = new DeliveryService(store, approvals);
  if (!(await intact(store, src))) throw new AppError('APPROVED_FILE_CHANGED', 'The approved file is missing or changed; approve the version again.', 409);
  const approval = approvals.records(set.projectId).find(r => r.id === set.approvalId);
  if (!approval) throw new AppError('APPROVAL_REQUIRED', 'The approval these files depend on no longer exists.', 409);
  set = save(store, {...set, status: 'RUNNING'});
  const update = (profileId: string, patch: Partial<Item>) => {set = save(store, {...set, items: set.items.map(i => i.profileId === profileId ? {...i, ...patch} : i)});};
  let failed = 0;
  for (const item of set.items) {
    if (item.status === 'READY' && await intact(store, item.artifact)) continue;
    if (signal?.aborted) break;
    update(item.profileId, {status: 'RUNNING', error: null, steps: []});
    try {
      if (item.method === 'APPROVED_FILE') {update(item.profileId, {status: 'READY', artifact: {assetId: src.assetId, sha256: src.sha256, width: src.width, height: src.height, fps: src.fps}, steps: ['Same size as the approved file: that exact file is used']}); continue;}
      // Fresh composition of the same immutable edit at the platform's size (content approval of this edit required), from
      // exactly the approved version's enhanced footage, then exactly its cadence conversion.
      approvals.require(set.projectId, set.versionId, 'CONTENT'); assertVersionTrustCurrent(store, set.projectId, set.versionId);
      if (src.enhancement && !src.variants && !('method' in src.enhancement)) throw new AppError('ENHANCEMENT_RETIRED', 'This version was enhanced by an earlier build whose method was replaced; create and approve a new version to prepare other sizes.', 409);
      for (const v of Object.values(src.variants ?? {})) if (!(await intact(store, v))) throw new AppError('APPROVED_FILE_CHANGED', 'The enhanced footage of the approved version is missing or changed; create and approve a new version.', 409);
      const steps: string[] = [];
      const made = await produceTreated(store, {projectId: set.projectId, versionId: set.versionId, profileId: item.profileId, fps: src.fps, motion: src.motion ?? 'REPEAT', acceleration: src.acceleration ?? 'CPU', variants: src.variants ?? {}, authorization: {kind: 'CONTENT'}, label: `Rendering · ${item.label}`}, {},
        {stage: (name, status) => {if (status === 'DONE' || status === 'REUSED') steps.push(name === 'RENDER' ? `Rendered ${item.width} × ${item.height} from the approved edit${Object.keys(src.variants ?? {}).length ? ' with its enhanced footage' : ''}` : `Converted to ${src.fps} fps (${src.motion === 'INTERPOLATE' ? 'interpolated' : src.fps > 30 ? 'frames repeated' : 'frames dropped'})`);}, saveRender: () => {}, saveCadence: () => {}}, signal, onStage);
      const current = made.final;
      update(item.profileId, {status: 'READY', artifact: current, steps, review: 'PENDING'});
    } catch (error) {
      if (signal?.aborted) {update(item.profileId, {status: 'PENDING'}); break;}
      failed++; update(item.profileId, {status: 'FAILED', error: error instanceof Error ? error.message.slice(0, 400) : String(error)});
    }
  }
  set = save(store, {...set, status: signal?.aborted ? 'CANCELLED' : failed ? 'FAILED' : 'READY'});
  store.audit('PLATFORM_OUTPUTS_PREPARED', {projectId: set.projectId, versionId: set.versionId, platformSetId: set.id, approvalId: set.approvalId, source: {kind: src.kind, outputVersionId: src.outputVersionId, sha256: src.sha256}, ready: set.items.filter(i => i.status === 'READY').length, failed, publishing: false});
  if (signal?.aborted) throw new AppError('CANCELLED', 'Cancelled. Finished platform files are kept; Retry continues.');
  if (failed) throw new AppError('PLATFORM_PARTIAL_FAILURE', `${failed} platform file(s) failed; the others are ready. Retry prepares only the failed ones.`);
  onStage('Complete · 100 %');
}

export function registerPlatformOutputs(app: FastifyInstance, store: Store, changed: () => void) {
  const uuid = z.string().uuid(), approvals = new ApprovalStore(store), delivery = new DeliveryService(store, approvals);
  const style = (projectId: string) => {try {const row = store.db.prepare('SELECT json FROM auto_style WHERE project_id=?').get(projectId) as {json: string} | undefined; return row ? JSON.parse(row.json) as {targetPlatforms?: string[]} : null;} catch {return null;}};
  /** Platform choices: the existing delivery profiles, prefilled from the project's chosen platforms. */
  app.get<{Params: {id: string}}>('/api/projects/:id/platforms', async req => {
    const projectId = uuid.parse(req.params.id); store.project(projectId);
    const preferred = new Set((style(projectId)?.targetPlatforms ?? []).flatMap(p => PLATFORM_PROFILES[p] ?? []));
    return {profiles: delivery.profiles().filter(p => !p.id.startsWith('out_')).map(p => ({id: p.id, label: p.label, width: p.width, height: p.height, preferred: preferred.has(p.id)})), publishing: false};
  });
  const view = (projectId: string, versionId: string) => {
    const jobs = new Map(store.jobs(projectId).filter(j => j.type === 'PLATFORM_OUTPUTS').map(j => [j.id, j]));
    return listPlatformSets(store, projectId, versionId).map(s => {
      const job = s.jobIds.length ? jobs.get(s.jobIds.at(-1)!) : undefined;
      if ((s.status === 'QUEUED' || s.status === 'RUNNING') && job && ['CANCELLED', 'FAILED'].includes(job.status)) s = save(store, {...s, status: job.status === 'CANCELLED' ? 'CANCELLED' : 'FAILED', items: s.items.map(i => i.status === 'RUNNING' ? {...i, status: 'PENDING'} : i)});
      const m = /(\d{1,3}) ?%/.exec(job?.stage ?? '');
      return {...s, job: job ? {id: job.id, status: job.status, stage: job.stage, percent: m ? Math.min(100, Number(m[1])) : null} : null};
    });
  };
  app.get<{Params: {id: string}; Querystring: {versionId: string}}>('/api/projects/:id/platform-outputs', async req => {const projectId = uuid.parse(req.params.id), versionId = uuid.parse(req.query.versionId); store.version(projectId, versionId); return {sets: view(projectId, versionId)};});
  /**
   * "Approve this version" → confirm platforms: records the owner's approval of exactly that file (original preview or
   * output version, by id and hash) with the mix listening review, saves the platform set, then queues one job.
   */
  app.post<{Params: {id: string}}>('/api/projects/:id/final-approval', async req => {
    const projectId = uuid.parse(req.params.id);
    const body = z.object({versionId: uuid, source: z.union([z.literal('ORIGINAL'), uuid]), sha256: z.string().regex(/^[a-f0-9]{64}$/), watched: z.literal(true), listened: z.literal(true), profileIds: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,47}$/)).max(8), includeApprovedFile: z.boolean()}).strict().parse(req.body);
    if (store.project(projectId).evidenceClass !== 'REAL_OWNER_MEDIA') throw new AppError('OWNER_REVIEW_REQUIRED', 'Final approval records a real owner review.', 403);
    if (!body.profileIds.length && !body.includeApprovedFile) throw new AppError('PLATFORMS_REQUIRED', 'Choose at least one destination.', 400);
    assertVersionTrustCurrent(store, projectId, body.versionId);
    const version = store.version(projectId, body.versionId);
    let source: Source;
    if (body.source === 'ORIGINAL') {
      if (!version.previewId) throw new AppError('PREVIEW_REQUIRED', 'The original preview is not ready.', 409);
      const asset = store.asset(version.previewId), meta = (() => {try {return JSON.parse((asset as {json?: string}).json ?? '{}') as {width?: number; height?: number; renderScale?: number};} catch {return {};}})(), scale = meta.renderScale ?? 1;
      source = {kind: 'ORIGINAL', outputVersionId: null, number: null, assetId: asset.id, sha256: asset.sha256, width: meta.width ?? Math.round(version.plan.width * scale), height: meta.height ?? Math.round(version.plan.height * scale), fps: 30, enhancement: null};
    } else {
      const ov: OutputVersion | undefined = listOutputVersions(store, projectId, body.versionId).find(v => v.id === body.source);
      if (!ov) throw new AppError('OUTPUT_VERSION_NOT_FOUND', 'That version does not exist.', 404);
      if (ov.status !== 'READY' || !ov.final) throw new AppError('OUTPUT_VERSION_NOT_READY', 'Only a finished version can be approved.', 409);
      const e = ov.snapshot.enhancement;
      source = {kind: 'OUTPUT_VERSION', outputVersionId: ov.id, number: ov.number, assetId: ov.final.assetId, sha256: ov.final.sha256, width: ov.final.width, height: ov.final.height, fps: ov.final.fps, motion: ov.snapshot.motion ?? 'REPEAT', acceleration: ov.snapshot.acceleration ?? 'CPU', ...(ov.artifacts.sources && Object.keys(ov.artifacts.sources).length ? {variants: ov.artifacts.sources} : {}), enhancement: e ? {preset: e.preset, denoise: e.denoise, sharpen: e.sharpen, ...(isV2Enhancement(e) ? {method: e.method} : {})} : null};
    }
    if (source.sha256 !== body.sha256) throw new AppError('STALE_RENDER', 'Approve the exact file you watched; it changed. Reopen it.', 409);
    if (!(await intact(store, source))) throw new AppError('ASSET_CORRUPT', 'The file failed its integrity check; it cannot be approved.', 409);
    // The owner listened to this exact edit's mix (the same audio in every version).
    const mix = store.db.prepare('SELECT json FROM production_audio WHERE project_id=? AND version_id=?').get(projectId, body.versionId) as {json: string} | undefined;
    if (mix) {const value = JSON.parse(mix.json); if (value.listeningStatus !== 'REVIEWED') {value.listeningStatus = 'REVIEWED'; value.review = {id: randomUUID(), audioSha256: value.sha256, createdAt: now(), actorKind: 'OWNER', listened: true}; store.db.prepare('UPDATE production_audio SET json=? WHERE project_id=? AND version_id=?').run(JSON.stringify(value), projectId, body.versionId); store.audit('OWNER_MIX_REVIEW', {projectId, versionId: body.versionId, audioSha256: value.sha256, reviewId: value.review.id, via: 'FINAL_APPROVAL'});}}
    const master = approvals.render(projectId, body.versionId);
    const record = approvals.approve(projectId, source.kind === 'ORIGINAL'
      ? {scope: 'CONTENT', action: 'APPROVE_EXACT_RENDER', versionId: version.id, planHash: version.hash, expectedLatestVersionId: store.versions(projectId)[0].id, expectedRevision: approvals.revision(projectId), requestId: randomUUID(), assetId: source.assetId, assetHash: source.sha256}
      : {scope: 'CONTENT', action: 'APPROVE_EXACT_OUTPUT_VARIANT', versionId: version.id, planHash: version.hash, expectedLatestVersionId: store.versions(projectId)[0].id, expectedRevision: approvals.revision(projectId), requestId: randomUUID(), assetId: source.assetId, assetHash: source.sha256, outputVersionId: source.outputVersionId!});
    if (!master) throw new AppError('PREVIEW_REQUIRED', 'The edit has no checked preview.', 409);
    // Destinations: the approved file itself (no processing) and/or platform profiles.
    const profiles = delivery.profiles();
    const items: Item[] = [...(body.includeApprovedFile ? [{profileId: 'approved_file', label: `This version as approved (${source.width} × ${source.height})`, width: source.width, height: source.height, method: 'APPROVED_FILE' as const}] : []),
      ...body.profileIds.map(id => {const p = profiles.find(x => x.id === id); if (!p) throw new AppError('UNKNOWN_PROFILE', `Unknown platform profile ${id}.`, 400); return {profileId: p.id, label: p.label, width: p.width, height: p.height, method: p.width === source.width && p.height === source.height ? 'APPROVED_FILE' as const : 'FRESH_RENDER' as const};})]
      .map(i => ({...i, status: 'PENDING' as const, artifact: null, steps: [], review: i.method === 'APPROVED_FILE' ? 'COVERED_BY_APPROVAL' as const : 'PENDING' as const, error: null}));
    const set: PlatformSet = {id: randomUUID(), projectId, versionId: body.versionId, createdAt: now(), updatedAt: now(), approvalId: record.id, source, items, status: 'QUEUED', jobIds: [], publishing: false};
    save(store, set); // persisted before work is queued
    if (source.kind === 'OUTPUT_VERSION') {const ov = listOutputVersions(store, projectId, body.versionId).find(v => v.id === source.outputVersionId)!; store.db.prepare('UPDATE output_versions SET json=? WHERE id=?').run(JSON.stringify({...ov, approval: {approvalId: record.id, assetId: source.assetId, sha256: source.sha256, approvedAt: now()}}), ov.id);}
    const job = store.enqueue(projectId, 'PLATFORM_OUTPUTS', {platformSetId: set.id}, `${projectId}:platform-outputs:${set.id}:1`);
    save(store, {...set, jobIds: [job.id]});
    store.audit('FINAL_VERSION_APPROVED', {projectId, versionId: body.versionId, approvalId: record.id, source: {kind: source.kind, outputVersionId: source.outputVersionId, sha256: source.sha256}, destinations: items.map(i => i.profileId), publishing: false});
    changed(); return {approval: record, sets: view(projectId, body.versionId)};
  });
  /** The owner watched one platform file (another size or shape needs its own look before download). */
  app.post<{Params: {id: string; setId: string}}>('/api/projects/:id/platform-outputs/:setId/review', async req => {
    const projectId = uuid.parse(req.params.id), set = read(store, uuid.parse(req.params.setId)), body = z.object({profileId: z.string().max(48), sha256: z.string().regex(/^[a-f0-9]{64}$/), watched: z.literal(true)}).strict().parse(req.body);
    if (set.projectId !== projectId) throw new AppError('PLATFORM_SET_NOT_FOUND', 'Those platform outputs do not exist.', 404);
    const item = set.items.find(i => i.profileId === body.profileId);
    if (!item?.artifact || item.status !== 'READY' || item.artifact.sha256 !== body.sha256 || !(await intact(store, item.artifact))) throw new AppError('STALE_RENDER', 'Review the exact finished file; it changed or is not ready.', 409);
    save(store, {...set, items: set.items.map(i => i === item ? {...i, review: 'REVIEWED', reviewedAt: now()} : i)});
    store.audit('PLATFORM_OUTPUT_REVIEWED', {projectId, platformSetId: set.id, profileId: item.profileId, sha256: item.artifact.sha256, publishing: false});
    changed(); return {sets: view(projectId, set.versionId)};
  });
  app.post<{Params: {id: string; setId: string}}>('/api/projects/:id/platform-outputs/:setId/retry', async req => {
    const projectId = uuid.parse(req.params.id), set = read(store, uuid.parse(req.params.setId)); z.object({}).strict().parse(req.body ?? {});
    if (set.projectId !== projectId || !['FAILED', 'CANCELLED'].includes(set.status)) throw new AppError('PLATFORM_SET_NOT_RETRYABLE', 'Only failed or cancelled platform outputs can be retried.', 409);
    if (store.jobs(projectId).some(j => j.type === 'PLATFORM_OUTPUTS' && ['QUEUED', 'RUNNING'].includes(j.status))) throw new AppError('PLATFORM_OUTPUTS_RUNNING', 'Platform files are already being prepared.', 409);
    const job = store.enqueue(projectId, 'PLATFORM_OUTPUTS', {platformSetId: set.id}, `${projectId}:platform-outputs:${set.id}:${set.jobIds.length + 1}:${hashJson({at: now()})}`);
    save(store, {...set, status: 'QUEUED', jobIds: [...set.jobIds, job.id]}); changed(); return {sets: view(projectId, set.versionId)};
  });
}
