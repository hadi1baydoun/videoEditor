import {randomUUID} from 'node:crypto';
import {readOutputSettings, renderConcurrency} from '../core/output-settings.js';
import {mkdir, stat, rm} from 'node:fs/promises';
import path from 'node:path';
import {ApprovalStore} from '../approvals/store.js';
import {AppError} from '../core/contracts.js';
import {Store, now} from '../core/store.js';
import {commitFile, contained, diskCheck, hashFile, probe, run, tools} from '../core/media.js';
import {serveRenderAssets} from '../core/render-server.js';
import {assertVersionTrustCurrent} from '../core/trust.js';
import {getApprovedProduction} from '../core/production.js';
import {contentHash, TimelineError} from '../timeline/compile.js';
import {compileDeliveryVersion} from './version.js';
import {previewRequest, profileInput, type DeliveryPreview, type DeliveryProfile, type ExportRecord} from './contracts.js';
import {defaultProfiles, makeProfile, profileProblems} from './profiles.js';
import {validateLayout} from './layout.js';
import {renderDerived} from './render.js';
import {exportPackage, resolveExport} from './package.js';
import {ReleaseStore} from './release.js';
import {getRenderPlaybackMaps} from '../core/playback.js';
import {getVersionBrand} from '../core/brand.js';
import {validateRenderPlaybackMaps} from '../renderer/render.js';
import {OperationsService} from '../operations/service.js';
import {reconcileDeliveryExports, exportAttempts} from './recovery.js';
import {deliveryProfiles, recordProfileCheck} from './profile-checks.js';
import {ensureMusicExportHistory} from '../music/export-history.js';
import {attachApprovedMasterAudio} from './audio.js';
import {DELIVERY_ENCODE} from './render.js';
import {filterCleanupPatches, type SourceVariantRef} from '../core/output-media.js';

const decode = <T>(row: unknown): T => JSON.parse((row as {json: string}).json);
const active = new Set<string>();
export class DeliveryService {
  readonly release: ReleaseStore;
  constructor(public store: Store, public approvals = new ApprovalStore(store)) {
    ensureMusicExportHistory(store);
    this.release = new ReleaseStore(store);
    store.db.transaction(() => {
      store.db.exec(`CREATE TABLE IF NOT EXISTS delivery_profiles(profile_id TEXT NOT NULL,version INTEGER NOT NULL,hash TEXT NOT NULL,json TEXT NOT NULL,PRIMARY KEY(profile_id,version));
        CREATE TABLE IF NOT EXISTS delivery_previews(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),version_id TEXT NOT NULL REFERENCES versions(id),request_key TEXT UNIQUE NOT NULL,json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS delivery_exports(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),version_id TEXT NOT NULL REFERENCES versions(id),request_hash TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(project_id,request_hash));
        CREATE TABLE IF NOT EXISTS delivery_export_attempts(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),version_id TEXT NOT NULL REFERENCES versions(id),request_hash TEXT NOT NULL,json TEXT NOT NULL);`);
      store.db.prepare('INSERT OR IGNORE INTO schema_migrations VALUES(12,?)').run(now());
    })();
  }
  profiles(): DeliveryProfile[] {
    return deliveryProfiles(this.store);
  }
  recordProfileCheck(profileId: string, value: unknown) {return recordProfileCheck(this.store, profileId, value);}
  saveProfile(value: unknown) {
    const input = profileInput.parse(value), previous = this.profiles().find(p => p.id === input.id);
    const result = makeProfile(input, (previous?.version ?? 0) + 1, previous?.checks ?? []);
    this.store.db.prepare('INSERT INTO delivery_profiles VALUES(?,?,?,?)').run(result.id, result.version, result.profileHash, JSON.stringify(result));
    this.store.audit('DELIVERY_HOUSE_PROFILE_CHANGED', {profileId: result.id, profileHash: result.profileHash, version: result.version}); return result;
  }
  previews(projectId: string): DeliveryPreview[] {this.store.project(projectId); return this.store.db.prepare('SELECT json FROM delivery_previews WHERE project_id=? ORDER BY rowid DESC').all(projectId).map(row => decode<DeliveryPreview>(row));}
  listExports(projectId: string): ExportRecord[] {this.store.project(projectId); return this.store.db.prepare('SELECT json FROM delivery_exports WHERE project_id=? ORDER BY rowid DESC').all(projectId).map(row => decode<ExportRecord>(row));}
  reconcileExports(projectId?: string) {return reconcileDeliveryExports(this, projectId);}
  attempts(projectId: string) {this.store.project(projectId); return exportAttempts(this.store, projectId).map(({id, versionId, state, error, createdAt, updatedAt}) => ({id, versionId, state, error, createdAt, updatedAt}));}
  state(projectId: string) {const release = this.release.state(projectId); return {profiles: this.profiles(), previews: this.previews(projectId), exports: this.listExports(projectId), release, sources: this.store.sources(projectId).map(({id, name, sha256, durationUs, width, height}) => ({id, name, sha256, durationUs, width, height})), versionSources: Object.fromEntries(this.store.versions(projectId).map(version => [version.id, [...new Set(((version.qa as {sourceMap?: Array<{assetId: string}>} | null)?.sourceMap ?? []).map(c => c.assetId))]])), uploadReady: false, publishingEnabled: false, realReleaseBlocker: release.blocker?.message ?? 'Exact owner content, technical, source/privacy/facts, audio rights and local-release approvals are checked again before packaging.'};}
  /**
   * options.authorization LOCAL_REVIEW (owner, 2026-10-01): a local review render of the approved edit before final approval,
   * authorized by the PLAN record plus the owner's explicit "Create new video version" action (localReviewId). It keeps every
   * plan, trust, source and privacy check, writes a normal delivery file, and registers no technical subject: it cannot pass
   * a format, package or release gate. The default (CONTENT) path is unchanged.
   * options.variants (2026-10-01): enhanced source footage (same frame clock as the playback proxy, possibly more pixels) that
   * replaces the proxy pixels under the composition, so captions, logos and highlight outlines are drawn crisp on top and never
   * filtered. Privacy masks and cleanup still apply; cleanup patches get the same treatment as their footage.
   * options.quality INTERMEDIATE: near-lossless encode for a following cadence conversion.
   */
  async previewBatch(projectId: string, value: unknown, signal?: AbortSignal, onStage?: (s: string) => void, options: {authorization?: 'CONTENT' | 'LOCAL_REVIEW'; localReviewId?: string; variants?: Record<string, SourceVariantRef>; quality?: 'FINAL' | 'INTERMEDIATE'; onProgress?: (p: number) => void} = {}) {
    const request = previewRequest.parse(value), localReview = options.authorization === 'LOCAL_REVIEW';
    if (new Set(request.profileIds).size !== request.profileIds.length) throw new AppError('DUPLICATE_PROFILE', 'Choose each delivery profile once.');
    if (localReview && !options.localReviewId) throw new AppError('LOCAL_REVIEW_AUTHORIZATION_REQUIRED', 'A local review render needs the owner action that requested it.', 409);
    const contentApproval = localReview ? {id: `local-review:${this.approvals.require(projectId, request.versionId, 'PLAN').id}:${options.localReviewId}`} : this.approvals.require(projectId, request.versionId, 'CONTENT');
    assertVersionTrustCurrent(this.store, projectId, request.versionId);
    const {version, sources, compiled, production} = compileDeliveryVersion(this.store, projectId, request.versionId);
    const playback = await getRenderPlaybackMaps(this.store, projectId, compiled), variants = options.variants ?? {}, brand = getVersionBrand(this.store, projectId, version.id);
    const playbackHashes = validateRenderPlaybackMaps(playback.playbackMaps, sources, compiled.usedAssetIds, version.plan.evidenceClass === 'REAL_OWNER_MEDIA');
    const masterManifest = (version.qa as {operationManifest?: {brandHash?: string; playbackMapHashes?: Record<string, string>}} | null)?.operationManifest;
    if ((masterManifest?.brandHash ?? null) !== (brand ? contentHash((({badge: _badge, ...identity}) => identity)(brand)) : null) || contentHash(masterManifest?.playbackMapHashes ?? {}) !== contentHash(playbackHashes)) throw new AppError('STALE_RENDER_INPUTS', 'Brand or source playback mapping differs from the approved master. Review a new render before deriving formats.');
    validateLayout(request.layout, sources, compiled.usedAssetIds);
    const master = this.approvals.render(projectId, version.id)!;
    const masterAsset = this.store.asset(master.assetId);
    await contained(this.store.root, masterAsset.path);
    if (await hashFile(masterAsset.path) !== master.assetHash) throw new AppError('ASSET_CORRUPT', 'The approved master file changed.');
    const masterProbe = await probe(masterAsset.path, signal);
    const hasAudio = masterProbe.raw.streams.some((s: {codec_type: string}) => s.codec_type === 'audio');
    if ((compiled.audioTracks.length > 0 || compiled.sourceAudio) && !hasAudio) throw new AppError('DELIVERY_AUDIO_MISSING', 'Approved measured production is missing from the reviewed master.');
    const profiles = request.profileIds.map(id => {const profile = this.profiles().find(p => p.id === id); if (!profile) throw new AppError('UNKNOWN_PROFILE', 'A requested delivery profile is unavailable.'); return profile;});
    const map = {schemaVersion: '1.0' as const, relationship: 'SAME_APPROVED_CONTENT' as const, masterVersionId: version.id, masterPlanHash: version.hash, masterAssetHash: master.assetHash, masterFps: 30 as const, derivedFps: 30 as const, durationInFrames: compiled.durationInFrames, frameMapping: 'IDENTITY' as const, sources: compiled.map};
    const result: DeliveryPreview[] = [];
    for (const profile of profiles) {
      if (signal?.aborted) throw new AppError('CANCELLED', 'Delivery previews cancelled.');
      for (const id of Object.keys(variants)) if (!compiled.usedAssetIds.includes(id)) throw new AppError('INVALID_SOURCE_VARIANT', 'An enhanced source does not belong to this edit.');
      const encodeKey = contentHash({engine: 'delivery-6-devicescale-png-bt709', encode: DELIVERY_ENCODE.version, quality: options.quality ?? 'FINAL', variants: Object.fromEntries(Object.entries(variants).map(([id, v]) => [id, {sha256: v.sha256, key: v.key, width: v.width, height: v.height, patchFilter: v.patchFilter ?? null}])), semanticHash: compiled.manifest.semanticHash, masterHash: master.assetHash, brand: brand ?? null, playbackHashes, layout: request.layout, width: profile.width, height: profile.height, fps: profile.fps, safeArea: profile.safeArea, videoCodec: profile.videoCodec, audioCodec: profile.audioCodec});
      const requestKey = contentHash({projectId, versionId: version.id, contentApprovalId: contentApproval.id, profileHash: profile.profileHash, encodeKey});
      const priorRow = this.store.db.prepare('SELECT json FROM delivery_previews WHERE request_key=?').get(requestKey);
      const prior = priorRow ? decode<DeliveryPreview>(priorRow) : undefined;
      if (prior?.status === 'READY_FOR_TECHNICAL_REVIEW' && prior.assetId && await this.validAsset(prior.assetId, prior.assetHash!)) {result.push(prior); continue;}
      const item: DeliveryPreview = {id: prior?.id ?? randomUUID(), projectId, versionId: version.id, profileId: profile.id, profile, layout: request.layout, encodeKey, status: 'FAILED', error: null, assetId: null, assetHash: null, technicalSubject: null, map, thumbnailIds: [], warnings: ['UNVERIFIED_PROFILE', 'READABILITY_REVIEW_REQUIRED', ...(request.layout.mode === 'CONTEXT_DETAIL' ? ['REVIEW_FOCUS_PATH_CONTINUITY', 'CONTEXT_PRESERVED_IN_SEPARATE_PANEL'] : [])], checks: {}, startedAt: now(), completedAt: now()};
      const workId = randomUUID(), work = path.join(this.store.root, 'cache', `delivery-${workId}`);
      let ownsActive = false;
      try {
        const problems = profileProblems(profile, compiled.durationUs); if (problems.length) throw new AppError('PROFILE_CONSTRAINT', problems.join(', '));
        const activeKey = `${this.store.root}:${encodeKey}`;
        if (active.has(activeKey)) throw new AppError('DELIVERY_BUSY', 'This identical encode is already running; retry after its result is available.', 409);
        active.add(activeKey); ownsActive = true;
        await contained(this.store.root, path.join(this.store.root, 'cache')); await mkdir(work); await contained(this.store.root, work);
        await diskCheck(this.store.root, 300 * 1024 * 1024);
        const cached = this.previews(projectId).find(p => p.encodeKey === encodeKey && p.status === 'READY_FOR_TECHNICAL_REVIEW' && p.assetId && p.assetHash);
        if (cached?.assetId && await this.validAsset(cached.assetId, cached.assetHash!)) {
          item.assetId = cached.assetId; item.assetHash = cached.assetHash; item.thumbnailIds = cached.thumbnailIds; item.checks = {...cached.checks, encodeReused: true};
        } else {
          onStage?.(`Rendering ${profile.label} from original sources`);
          const server = await serveRenderAssets(this.store, [...compiled.usedAssetIds, ...(brand?.logoAssetId ? [brand.logoAssetId] : [])], {...playback.aliases, ...Object.fromEntries(Object.entries(variants).map(([id, v]) => [id, v.assetId]))}), visual = path.join(work, `${randomUUID()}.mp4`);
          let engine;
          const began = Date.now();
          try {engine = await renderDerived({generatedScenes:Object.fromEntries(sources.filter(s=>s.generatedScene).map(s=>[s.id,s.generatedScene!])),plan: compiled.plan, map: compiled.map, clips: compiled.map, effects: compiled.effects, transitions: compiled.transitions, privacyPolicies: compiled.privacyPolicies, playbackMaps: playback.playbackMaps, brand, durationInFrames: compiled.durationInFrames, assetUrls: server.urls, assetSizes: Object.fromEntries(sources.map(s => [s.id, {width: s.width, height: s.height}])), ...(compiled.contentRegions ? {contentRegions: compiled.contentRegions} : {}), ...(compiled.cleanup ? {cleanup: Object.keys(variants).length ? await filterCleanupPatches(compiled.cleanup, variants, signal) : compiled.cleanup} : {}), delivery: {width: profile.width, height: profile.height, safeArea: profile.safeArea, layout: request.layout}}, visual, signal, p => {options.onProgress?.(p); onStage?.(`Rendering ${profile.label} · ${Math.round(p * 100)} %`);}, {managedRoot: this.store.root, onCacheDirectory: async directory => {await new OperationsService(this.store).registerCacheDirectory(path.relative(this.store.root, directory), 'REMOTION_BUNDLE');}}, {quality: options.quality ?? 'FINAL', concurrency: renderConcurrency(readOutputSettings(this.store, projectId), profile.width, profile.height)});} finally {await server.close();}
          const t = await tools(), output = path.join(work, `${randomUUID()}.mp4`);
          const audioVerification = await attachApprovedMasterAudio({visualPath: visual, masterPath: masterAsset.path, outputPath: output, expectedAudio: hasAudio, tools: t, signal});
          const info = await probe(output, signal), video = info.raw.streams.find((s: {codec_type: string}) => s.codec_type === 'video');
          if (info.width !== profile.width || info.height !== profile.height || video.codec_name !== 'h264' || video.avg_frame_rate !== '30/1' || Number(video.nb_frames) !== compiled.durationInFrames || Math.abs(info.durationUs - compiled.durationUs) > 1e6 / 30) throw new AppError('DELIVERY_QA_FAILED', 'Derived geometry, duration, frame count or codec differs from the compiled delivery.');
          await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'file,pipe', '-i', output, '-c:v', 'rawvideo', '-f', 'null', '-'], {signal, timeoutMs: 30 * 60_000});
          const bytes = (await stat(output)).size, constraints = profileProblems(profile, info.durationUs, bytes); if (constraints.length) throw new AppError('PROFILE_CONSTRAINT', constraints.join(', '));
          for (const frame of [...new Set([0, Math.floor(compiled.durationInFrames / 2), compiled.durationInFrames - 1])]) {
            const file = path.join(work, `${randomUUID()}.jpg`);
            await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-i', output, '-vf', `select=eq(n\\,${frame}),scale=480:-2`, '-frames:v', '1', '-update', '1', '-y', file], {signal});
            const thumb = await commitFile(this.store, file, 'image/jpeg', {kind: 'delivery-thumbnail', frame, versionId: version.id}); item.thumbnailIds.push(thumb.id);
          }
          const asset = await commitFile(this.store, output, 'video/mp4', {kind: 'delivery-preview', versionId: version.id, encodeKey, evidenceClass: version.plan.evidenceClass});
          item.assetId = asset.id; item.assetHash = asset.sha256; item.checks = {fullDecode: 'PASS', sourceMode: engine.sourceMode, engineVersion: engine.engineVersion, durationUs: info.durationUs, frameCount: compiled.durationInFrames, dimensions: [info.width, info.height], audio: audioVerification.mode, audioVerification, encodeReused: false, machineElapsedMs: Date.now() - began, bytes, encode: {version: DELIVERY_ENCODE.version, quality: options.quality ?? 'FINAL', ...DELIVERY_ENCODE[options.quality ?? 'FINAL'], imageFormat: DELIVERY_ENCODE.imageFormat, colorSpace: DELIVERY_ENCODE.colorSpace}, sourceVariants: Object.fromEntries(Object.entries(variants).map(([id, v]) => [id, {assetId: v.assetId, sha256: v.sha256, width: v.width, height: v.height, key: v.key}]))};
        }
        const finalAsset = this.store.asset(item.assetId!);
        const finalProblems = profileProblems(profile, compiled.durationUs, finalAsset.size);
        if (finalProblems.length) throw new AppError('PROFILE_CONSTRAINT', finalProblems.join(', '));
        this.approvals.require(projectId, version.id, localReview ? 'PLAN' : 'CONTENT');
        assertVersionTrustCurrent(this.store, projectId, version.id);
        if (contentHash(getApprovedProduction(this.store, projectId, version.id) ?? null) !== contentHash(production ?? null)) throw new AppError('STALE_PRODUCTION', 'Approved production assets changed during delivery.');
        if (!localReview) item.technicalSubject = this.approvals.registerTechnicalPreview(projectId, version.id, {id: `delivery_${profile.profileHash.slice(0, 48)}`, version: '1.0', width: profile.width, height: profile.height, fps: profile.fps, policyStatus: 'UNVERIFIED_PROFILE'}, item.assetId!);
        item.status = 'READY_FOR_TECHNICAL_REVIEW';
      } catch (error) {
        item.status = signal?.aborted ? 'CANCELLED' : 'FAILED';
        item.error = error instanceof AppError || error instanceof TimelineError ? {code: error.code, message: error.message} : {code: 'DELIVERY_FAILED', message: 'The local encoder or compositor failed. Successful files were retained; check local tool readiness before retrying.'};
        this.store.audit('DELIVERY_PROFILE_FAILED', {previewId: item.id, versionId: version.id, profileId: profile.id, code: item.error.code, exceptionKind: error instanceof Error ? error.name : 'UnknownFailure'});
      } finally {
        if (ownsActive) active.delete(`${this.store.root}:${encodeKey}`);
        item.completedAt = now();
        this.store.db.prepare('INSERT INTO delivery_previews VALUES(?,?,?,?,?) ON CONFLICT(request_key) DO UPDATE SET json=excluded.json').run(item.id, projectId, version.id, requestKey, JSON.stringify(item));
        try {const verified = await contained(path.join(this.store.root, 'cache'), work); if (path.basename(verified) === `delivery-${workId}`) await rm(verified, {recursive: true, force: true});} catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.store.audit('DELIVERY_CLEANUP_FAILED', {workId, code: 'MANAGED_CLEANUP_FAILED'});}
      }
      result.push(item);
    }
    if (signal?.aborted) throw new AppError('CANCELLED', 'Delivery previews cancelled.');
    return {status: result.every(p => p.status === 'READY_FOR_TECHNICAL_REVIEW') ? 'PREVIEWS_READY' : result.some(p => p.status === 'READY_FOR_TECHNICAL_REVIEW') ? 'PARTIAL_FAILURE' : 'FAILED', previews: result, uploadReady: false, ownerActiveMinutes: null};
  }
  /**
   * Short sample renders for the Before/After comparison (2026-10-01): the same composition, geometry and encoder as a
   * delivery file, for a few frame ranges only. Authorized like a local review render (the edit's PLAN record); nothing is
   * registered as a preview, export or technical subject. Returns one file per range.
   */
  async renderSample(projectId: string, input: {versionId: string; width: number; height: number; safeArea: DeliveryProfile['safeArea']; ranges: Array<[number, number]>; variants?: Record<string, SourceVariantRef>}, work: string, signal?: AbortSignal, onProgress?: (done: number, total: number) => void) {
    this.approvals.require(projectId, input.versionId, 'PLAN'); assertVersionTrustCurrent(this.store, projectId, input.versionId);
    const {version, sources, compiled} = compileDeliveryVersion(this.store, projectId, input.versionId), variants = input.variants ?? {};
    const playback = await getRenderPlaybackMaps(this.store, projectId, compiled), brand = getVersionBrand(this.store, projectId, version.id);
    validateRenderPlaybackMaps(playback.playbackMaps, sources, compiled.usedAssetIds, version.plan.evidenceClass === 'REAL_OWNER_MEDIA');
    for (const id of Object.keys(variants)) if (!compiled.usedAssetIds.includes(id)) throw new AppError('INVALID_SOURCE_VARIANT', 'An enhanced source does not belong to this edit.');
    const frames = input.ranges.reduce((n, [a, b]) => n + b - a, 0); let done = 0;
    const server = await serveRenderAssets(this.store, [...compiled.usedAssetIds, ...(brand?.logoAssetId ? [brand.logoAssetId] : [])], {...playback.aliases, ...Object.fromEntries(Object.entries(variants).map(([id, v]) => [id, v.assetId]))});
    const files: string[] = [];
    try {
      const cleanup = compiled.cleanup ? (Object.keys(variants).length ? await filterCleanupPatches(compiled.cleanup, variants, signal) : compiled.cleanup) : undefined;
      for (const [a, b] of input.ranges) {
        const file = path.join(work, `range-${a}-${b}-${randomUUID()}.mp4`);
        await renderDerived({generatedScenes:Object.fromEntries(sources.filter(s=>s.generatedScene).map(s=>[s.id,s.generatedScene!])),plan: compiled.plan, map: compiled.map, clips: compiled.map, effects: compiled.effects, transitions: compiled.transitions, privacyPolicies: compiled.privacyPolicies, playbackMaps: playback.playbackMaps, brand, durationInFrames: compiled.durationInFrames, assetUrls: server.urls, assetSizes: Object.fromEntries(sources.map(s => [s.id, {width: s.width, height: s.height}])), ...(compiled.contentRegions ? {contentRegions: compiled.contentRegions} : {}), ...(cleanup ? {cleanup} : {}), delivery: {width: input.width, height: input.height, safeArea: input.safeArea, layout: {mode: 'FIT_CONTEXT'}}}, file, signal, p => onProgress?.(done + p * (b - a), frames), {managedRoot: this.store.root}, {quality: 'INTERMEDIATE', frameRange: [a, b - 1], concurrency: renderConcurrency(readOutputSettings(this.store, projectId), input.width, input.height)});
        done += b - a; files.push(file);
      }
    } finally {await server.close();}
    return {files, frames, durationInFrames: compiled.durationInFrames, fps: compiled.plan.fps, segments: compiled.map.map(c => ({start: c.outputStartFrame, end: c.outputEndFrame, assetId: c.assetId, kind: (c as {kind?: string}).kind ?? 'CLIP'}))};
  }
  private async validAsset(id: string, hash: string) {try {const asset = this.store.asset(id); await contained(this.store.root, asset.path); return asset.sha256 === hash && await hashFile(asset.path) === hash;} catch {return false;}}
  exportPackage(projectId: string, input: unknown, signal?: AbortSignal) {return exportPackage(this, projectId, input, signal);}
  resolveExport(projectId: string, exportId: string) {return resolveExport(this, projectId, exportId);}
}
