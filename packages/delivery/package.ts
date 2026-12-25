import {migrateScenes, sceneRecords} from '../scenes/store.js';
import {randomUUID, createHash} from 'node:crypto';
import {copyFile, mkdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {AppError} from '../core/contracts.js';
import {contained, hashFile, probe, run, tools} from '../core/media.js';
import {now} from '../core/store.js';
import {contentHash} from '../timeline/compile.js';
import {assertVersionTrustCurrent} from '../core/trust.js';
import {getApprovedProduction, getApprovedSubtitleTracks, getApprovedMusicAttribution, getApprovedMusicAttributions} from '../core/production.js';
import {exportRequest, type ExportRecord} from './contracts.js';
import {profileProblems} from './profiles.js';
import type {DeliveryService} from './service.js';
import {compileDeliveryVersion} from './version.js';
import {subtitleSidecars} from './subtitles.js';
import {QaService} from '../qa/service.js';
import {hashJson} from '../core/store.js';
import {beginExportAttempt, updateExportAttempt, commitExportAttempt} from './recovery.js';
import {MetadataStore,resolveReviewedMetadata,type ReviewedMetadata} from './metadata.js';
import {verifyDeliveryAudio, type DeliveryAudioProof} from './audio.js';
import {requireDeliveryAudioProof, audioByteIdentity} from './audio-proof.js';
import {captureMusicExportReference, historicalMusicExportReference, musicExportReference, recordMusicExport, type MusicExportReference} from '../music/export-history.js';

interface PublicFile {path: string; sha256: string; bytes: number; mime: string}
interface Manifest {
  schemaVersion: '1.0'; evidenceClass: 'TEST_FIXTURE' | 'REAL_OWNER_MEDIA'; packageId: string; projectId: string; versionId: string; planHash: string; title: string;
  contentApprovalId: string; technicalApprovalIds: string[]; approvalSubjects: Array<{id: string; subjectHash: string}>;
  releaseApprovalId?: string | null; releaseEligibilityHash?: string | null; licenseId?: string | null;
  quality?: {reportId: string; reportHash: string; reviewId: string; reviewHash: string; actorKind: 'OWNER' | 'TEST'; semanticProviderStatus: 'UNVERIFIED' | 'VERIFIED'; semanticQaRecordId?: string | null; previewId: string; previewHash: string};
  publishingMetadata?: ReviewedMetadata;
  audioVerification?: Array<{profileId: string; assetHash: string; proofHash: string}>;
  music?: MusicExportReference[];
  createdScenes?:unknown[];
  profiles: Array<{profileId: string; profileHash: string; assetId: string; assetHash: string; file: string; durationUs: number; policyStatus: 'UNVERIFIED_PROFILE'}>;
  files: PublicFile[]; createdAt: string; uploadReady: false; publishingEnabled: false;
}
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
// The scene tables are created on first scene use; a project that never made a scene has none yet.
function createdScenes(store: DeliveryService['store'], projectId: string, versionId: string): unknown[] {migrateScenes(store); const row = store.db.prepare('SELECT json FROM scene_versions WHERE project_id=? AND version_id=?').get(projectId, versionId); return row ? JSON.parse(String(row.json)).inserts ?? [] : [];}
async function checkFile(root: string, file: PublicFile) {
  if (path.isAbsolute(file.path) || file.path.split(/[\\/]/).some(part => !part || part === '..' || part === '.') || file.path.includes(':')) throw new AppError('EXPORT_CORRUPT', 'An export manifest contains an unsafe file reference.');
  const absolute = await contained(root, path.join(root, file.path));
  if ((await stat(absolute)).size !== file.bytes || await hashFile(absolute) !== file.sha256) throw new AppError('EXPORT_CORRUPT', 'A packaged file changed after export.');
}
const pendingExports = new Map<string, Promise<ExportRecord>>();
const activeRoots = new Map<string, number>();
export function hasActivePackage(root: string) {return (activeRoots.get(root) ?? 0) > 0;}
export function exportPackage(service: DeliveryService, projectId: string, input: unknown, signal?: AbortSignal): Promise<ExportRecord> {
  const request = exportRequest.parse(input);
  const metadataRecords=new MetadataStore(service.store);
  const key = contentHash({root: service.store.root, projectId, versionId: request.versionId, subjects: [...request.subjects].sort((a, b) => a.id.localeCompare(b.id)),metadataHead:metadataRecords.drafts(projectId,request.versionId)[0]?.hash??null,metadataReview:metadataRecords.reviews(projectId,request.versionId)[0]?.hash??null});
  const pending = pendingExports.get(key); if (pending) return pending;
  activeRoots.set(service.store.root, (activeRoots.get(service.store.root) ?? 0) + 1);
  const promise = createPackage(service, projectId, request, signal).finally(() => {pendingExports.delete(key); const remaining = (activeRoots.get(service.store.root) ?? 1) - 1; if (remaining) activeRoots.set(service.store.root, remaining); else activeRoots.delete(service.store.root);});
  pendingExports.set(key, promise); return promise;
}
async function createPackage(service: DeliveryService, projectId: string, input: unknown, signal?: AbortSignal): Promise<ExportRecord> {
  const request = exportRequest.parse(input), {store, approvals} = service;
  const checked = approvals.requireTechnical(projectId, request.versionId, request.subjects);
  assertVersionTrustCurrent(store, projectId, request.versionId);
  const authorization = await service.release.authorizePackage(projectId, request), release = authorization.approval;
  const reviewedMetadata=authorization.eligibility.metadata;
  const {version, compiled, production} = compileDeliveryVersion(store, projectId, request.versionId);
  const fixture = version.plan.evidenceClass === 'TEST_FIXTURE';
  const subtitleTracks = getApprovedSubtitleTracks(store, projectId, version.id), subtitleHash = contentHash(subtitleTracks);
  const musicTracks = getApprovedMusicAttributions(store, projectId, version.id), music = musicTracks.length === 1 ? musicTracks[0] : null, musicHash = contentHash(getApprovedMusicAttribution(store, projectId, version.id));
  // Every licensed track in the mix (one bed or each sectional cue track) is recorded in export/usage history.
  const musicReferences = musicTracks.map(track => captureMusicExportReference(store, projectId, track));
  const requestHash = contentHash({versionId: version.id, planHash: version.hash, subjects: [...request.subjects].sort((a, b) => a.id.localeCompare(b.id)), contentApprovalId: checked.contentApproval.id, productionArtifactHash: compiled.manifest.productionArtifactHash ?? null, subtitleHash, musicHash, metadataHash:reviewedMetadata.hash,metadataReviewHash:reviewedMetadata.reviewHash,releaseEligibilityHash: authorization.eligibility.eligibilityHash});
  const prior = service.listExports(projectId).find(item => item.requestHash === requestHash);
  if (prior) {await resolveExport(service, projectId, prior.id); return prior;}
  const began = Date.now(), id = randomUUID();
  let attempt = beginExportAttempt(store, {id, projectId, versionId: version.id, requestHash});
  await contained(store.root, path.join(store.root, 'staging')); await contained(store.root, path.join(store.root, 'exports'));
  const staging = path.join(store.root, 'staging', `export-${id}`);
  await mkdir(staging); await contained(store.root, staging);
  let published = false;
  try {
    const files = new Map<string, PublicFile>(), profiles: Manifest['profiles'] = [], previews = service.previews(projectId), t = await tools();
    const audioByAsset = new Map<string, DeliveryAudioProof>(), audioVerification: Array<{profileId: string; assetHash: string; proof: DeliveryAudioProof}> = [];
    const master = approvals.render(projectId, version.id)!, masterAsset = store.asset(master.assetId); await contained(store.root, masterAsset.path);
    await mkdir(path.join(staging, 'media')); await mkdir(path.join(staging, 'metadata')); await mkdir(path.join(staging, 'thumbnails'));
    for (const subject of checked.profiles) {
      if (signal?.aborted) throw new AppError('CANCELLED', 'Export cancelled.');
      const preview = previews.find(p => p.technicalSubject?.id === subject.id && p.technicalSubject.subjectHash === subject.subjectHash && p.status === 'READY_FOR_TECHNICAL_REVIEW');
      if (subject.profile.id !== 'draft_720p' && !preview) throw new AppError('DELIVERY_PREVIEW_REQUIRED', 'A derived export requires its exact verified delivery preview.');
      const asset = store.asset(subject.assetId); await contained(store.root, asset.path);
      if (asset.sha256 !== subject.assetHash || await hashFile(asset.path) !== subject.assetHash) throw new AppError('ASSET_CORRUPT', 'A reviewed delivery file changed before packaging.');
      const info = await probe(asset.path, signal);
      if (info.width !== subject.profile.width || info.height !== subject.profile.height) throw new AppError('EXPORT_QA_FAILED', 'Profile dimensions differ from the reviewed artifact.');
      if (preview && profileProblems(preview.profile, info.durationUs, asset.size).length) throw new AppError('PROFILE_CONSTRAINT', 'A current profile limit blocks this package.');
      let audioProof = audioByAsset.get(asset.sha256);
      if (!audioProof) {audioProof = requireDeliveryAudioProof(await verifyDeliveryAudio({masterPath: masterAsset.path, outputPath: asset.path, expectedAudio: compiled.audioTracks.length > 0, tools: t, signal}), {masterHash: master.assetHash, outputHash: asset.sha256, audio: compiled.audioTracks.length > 0}); audioByAsset.set(asset.sha256, audioProof);}
      if (preview && audioByteIdentity(requireDeliveryAudioProof(preview.checks.audioVerification, {masterHash: master.assetHash, outputHash: asset.sha256, audio: compiled.audioTracks.length > 0})) !== audioByteIdentity(audioProof)) throw new AppError('DELIVERY_AUDIO_CHANGED', 'Final packaged audio differs from its reviewed preview proof.');
      audioVerification.push({profileId: preview?.profileId ?? subject.profile.id, assetHash: asset.sha256, proof: audioProof});
      const file = `media/${asset.sha256}.mp4`;
      if (!files.has(file)) {
        await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'file,pipe', '-i', asset.path, '-c:v', 'rawvideo', '-f', 'null', '-'], {signal, timeoutMs: 30 * 60_000});
        await copyFile(asset.path, path.join(staging, file));
        const publicFile = {path: file, sha256: asset.sha256, bytes: asset.size, mime: 'video/mp4'};
        await checkFile(staging, publicFile); files.set(file, publicFile);
      }
      profiles.push({profileId: preview?.profileId ?? subject.profile.id, profileHash: preview?.profile.profileHash ?? subject.profileHash, assetId: asset.id, assetHash: asset.sha256, file, durationUs: info.durationUs, policyStatus: 'UNVERIFIED_PROFILE'});
      for (const thumbnailId of preview?.thumbnailIds ?? []) {
        const thumbnail = store.asset(thumbnailId); await contained(store.root, thumbnail.path);
        if (await hashFile(thumbnail.path) !== thumbnail.sha256) throw new AppError('ASSET_CORRUPT', 'A preview thumbnail changed.');
        const name = `thumbnails/${thumbnail.sha256}.jpg`;
        if (!files.has(name)) {await copyFile(thumbnail.path, path.join(staging, name)); files.set(name, {path: name, sha256: thumbnail.sha256, bytes: thumbnail.size, mime: 'image/jpeg'});}
      }
    }
    const subtitles = subtitleSidecars(compiled, subtitleTracks);
    if (subtitles.files.length) await mkdir(path.join(staging, 'subtitles'));
    for (const file of subtitles.files) {await writeFile(path.join(staging, file.path), file.bytes); files.set(file.path, {path: file.path, sha256: createHash('sha256').update(file.bytes).digest('hex'), bytes: file.bytes.byteLength, mime: file.mime});}
    const musicRecord = (track: typeof musicTracks[number]) => ({trackId: track.trackId, audioSha256: track.sha256, rightsId: track.rightsId, title: track.title, creator: track.creator, attribution: track.attribution, licenseUrl: track.licenseUrl});
    const attribution = music ? {status: 'CURRENT_APPROVED_MUSIC_RECORD', ...musicRecord(music), standaloneMusicIncluded: false} : musicTracks.length ? {status: 'CURRENT_APPROVED_MUSIC_RECORDS', tracks: musicTracks.map(musicRecord), standaloneMusicIncluded: false} : {status: 'NO_MUSIC_REQUESTED', standaloneMusicIncluded: false};
    if (musicTracks.length) {const credit = musicTracks.map(track => `${track.title}\n${track.creator}\n${track.attribution}\nLicense: ${track.licenseUrl}\n`).join('\n'); await writeFile(path.join(staging, 'metadata/attribution.txt'), credit); files.set('metadata/attribution.txt', {path: 'metadata/attribution.txt', sha256: digest(credit), bytes: Buffer.byteLength(credit), mime: 'text/plain'});}
    const metadata: Record<string, unknown> = {evidenceClass: version.plan.evidenceClass, title: reviewedMetadata.title, description: reviewedMetadata.description,chapters:reviewedMetadata.chapters,chapterClock:'MASTER_OUTPUT_MICROSECONDS',metadataApproval:{id:reviewedMetadata.id,hash:reviewedMetadata.hash,reviewId:reviewedMetadata.reviewId,reviewHash:reviewedMetadata.reviewHash,actorKind:reviewedMetadata.actorKind}, subtitles: {status: subtitles.sceneCaptionTiming.length?'MEASURED_CAPTIONS_WITH_SCENE_WINDOW_INSERT_CAPTIONS':subtitles.files.length ? 'APPROVED_MEASURED_CAPTIONS' : 'NOT_REQUESTED', languages: subtitles.languages, timing: 'MEASURED_AUDIO_CUES_PLUS_REALIZED_OUTPUT_FRAME_OFFSET', sceneCaptionTiming:subtitles.sceneCaptionTiming,provenance: subtitles.provenance}, productionHash: compiled.manifest.productionHash ?? null, productionArtifactHash: compiled.manifest.productionArtifactHash ?? null, musicAttribution: attribution, profiles: checked.profiles.map(subject => {const p = previews.find(p => p.technicalSubject?.id === subject.id); return {id: p?.profileId ?? subject.profile.id, definition: p?.profile ?? subject.profile, layout: p?.layout ?? {mode: 'FIT_CONTEXT'}, sourceMap: p?.map ?? null};})};
    const metadataText = JSON.stringify(metadata, null, 2); await writeFile(path.join(staging, 'metadata/content.json'), metadataText);
    files.set('metadata/content.json', {path: 'metadata/content.json', sha256: digest(metadataText), bytes: Buffer.byteLength(metadataText), mime: 'application/json'});
    // Re-check after the copy/decode interval to prevent stale approvals from
    // publishing a package when the version or reviewed artifact changed.
    approvals.requireTechnical(projectId, version.id, request.subjects);
    assertVersionTrustCurrent(store, projectId, version.id);
    if (contentHash(getApprovedProduction(store, projectId, version.id) ?? null) !== contentHash(production ?? null)) throw new AppError('STALE_PRODUCTION', 'Approved production assets changed during packaging.');
    if (contentHash(getApprovedSubtitleTracks(store, projectId, version.id)) !== subtitleHash) throw new AppError('STALE_PRODUCTION', 'Approved translations changed during packaging.');
    if (contentHash(getApprovedMusicAttribution(store, projectId, version.id)) !== musicHash) throw new AppError('STALE_PRODUCTION', 'Music rights or attribution changed during packaging.');
    if ((await service.release.authorizePackage(projectId, request)).eligibility.eligibilityHash !== authorization.eligibility.eligibilityHash) throw new AppError('STALE_RELEASE_REVIEW', 'Local release or final-media QA eligibility changed during packaging.');
    if (release) {const license = service.release.licenseOrNull(projectId); const releaseText = JSON.stringify(license ? {releaseApprovalId: release.id, eligibilityHash: release.eligibilityHash, licenseId: license.id, licensingBasis: license.basis, officialEvidence: [license.remotionEvidenceUrl, license.ffmpegEvidenceUrl, license.fontEvidenceUrl], inventory: license.inventory, verification: license.verification, permitsPublishing: false} : {releaseApprovalId: release.id, eligibilityHash: release.eligibilityHash, licenseId: null, licensingBasis: 'DEVELOPMENT_PERSONAL_INFORMATIONAL', officialEvidence: [], inventory: null, verification: 'DEVELOPMENT_PERSONAL_INFORMATIONAL', permitsPublishing: false}, null, 2); await writeFile(path.join(staging, 'metadata/release.json'), releaseText); files.set('metadata/release.json', {path: 'metadata/release.json', sha256: digest(releaseText), bytes: Buffer.byteLength(releaseText), mime: 'application/json'});}
    const technicalApprovalIds = approvals.records(projectId).filter(r => r.scope === 'TECHNICAL_FORMAT' && r.contentApprovalId === checked.contentApproval.id && request.subjects.some(s => r.profiles.some(p => p.id === s.id && p.subjectHash === s.subjectHash))).map(r => r.id);
    const qa = {evidenceClass: version.plan.evidenceClass, status: fixture ? 'LOCAL_FIXTURE_PACKAGE_CHECKED' : 'LOCAL_OWNER_PACKAGE_CHECKED', fullDecode: 'PASS', fileHashes: 'PASS', audioVerification, contentApprovalId: checked.contentApproval.id, technicalApprovalIds, releaseApprovalId: release?.id ?? null, requestedProfileCount: profiles.length, uniqueVideoFiles: new Set(profiles.map(p => p.file)).size, profileCompliance: 'UNVERIFIED_PROFILE', ownerActiveMinutes: null, underTwentyMinuteTarget: 'UNMEASURED', publishingEnabled: false};
    const qaText = JSON.stringify(qa, null, 2); await writeFile(path.join(staging, 'qa-report.json'), qaText);
    files.set('qa-report.json', {path: 'qa-report.json', sha256: digest(qaText), bytes: Buffer.byteLength(qaText), mime: 'application/json'});
    const manifest: Manifest = {createdScenes:createdScenes(service.store,projectId,version.id), schemaVersion: '1.0', evidenceClass: version.plan.evidenceClass, packageId: id, projectId, versionId: version.id, planHash: version.hash, title: reviewedMetadata.title, contentApprovalId: checked.contentApproval.id, technicalApprovalIds, releaseApprovalId: release?.id ?? null, releaseEligibilityHash: authorization.eligibility.eligibilityHash, licenseId: release?.licenseId ?? null, quality: authorization.eligibility.qa,publishingMetadata:reviewedMetadata,audioVerification:audioVerification.map(item=>({profileId:item.profileId,assetHash:item.assetHash,proofHash:hashJson(item.proof)})), music:musicReferences, approvalSubjects: request.subjects, profiles, files: [...files.values()], createdAt: now(), uploadReady: false, publishingEnabled: false};
    const manifestText = JSON.stringify(manifest, null, 2); await writeFile(path.join(staging, 'manifest.json'), manifestText);
    for (const file of files.values()) await checkFile(staging, file);
    if (signal?.aborted) throw new AppError('CANCELLED', 'Export cancelled.');
    const projectFolder = path.join(store.root, 'exports', projectId); await mkdir(projectFolder, {recursive: true}); await contained(path.join(store.root, 'exports'), projectFolder);
    const parent = path.join(projectFolder, version.id); await mkdir(parent, {recursive: true}); await contained(projectFolder, parent);
    const final = path.join(parent, id);
    if((await service.release.authorizePackage(projectId,request)).eligibility.eligibilityHash!==authorization.eligibility.eligibilityHash)throw new AppError('STALE_RELEASE_REVIEW','Reviewed package inputs changed before final publication.');
    const record: ExportRecord = {id, projectId, versionId: version.id, requestHash, status: fixture ? 'LOCAL_FIXTURE_PACKAGE_READY' : 'LOCAL_OWNER_PACKAGE_READY', evidenceClass: version.plan.evidenceClass, releaseApprovalId: release?.id ?? null, relativePath: path.relative(store.root, final).split(path.sep).join('/'), manifestHash: digest(manifestText), fileCount: files.size + 1, createdAt: manifest.createdAt, ownerActiveMinutes: null, machineElapsedMs: Date.now() - began, uploadReady: false, publishingEnabled: false};
    attempt = updateExportAttempt(store, attempt, {state: 'PREPARED', record, recordHash: hashJson(record)});
    await rename(staging, final); published = true;
    commitExportAttempt(store, attempt, {planHash:version.hash,music:musicReferences});
    store.audit(fixture ? 'LOCAL_FIXTURE_EXPORT_CREATED' : 'LOCAL_OWNER_EXPORT_CREATED', {id, versionId: version.id, manifestHash: record.manifestHash, fileCount: record.fileCount}); return record;
  } finally {
    if (!published) {const verified = await contained(path.join(store.root, 'staging'), staging); if (path.basename(verified) === `export-${id}`) await rm(verified, {recursive: true, force: true}); updateExportAttempt(store, attempt, {state: 'ABORTED', error: 'EXPORT_NOT_PUBLISHED'});}
  }
}
export async function resolveExport(service: DeliveryService, projectId: string, exportId: string) {
  const record = service.listExports(projectId).find(item => item.id === exportId);
  if (!record) throw new AppError('EXPORT_NOT_FOUND', 'No verified export belongs to this project and identity.', 404);
  const verified = await verifyExportRecord(service, record);
  await recordMusicExport(service.store, record.id, async () => ({id:record.id,projectId:record.projectId,versionId:record.versionId,planHash:verified.planHash,manifestHash:record.manifestHash,completedAt:record.createdAt,status:'SUCCEEDED',evidenceClass:record.evidenceClass,music:verified.music}));
  return verified;
}
/** Internal historical-byte verification shared by normal resolution and restart recovery. */
export async function verifyExportRecord(service: DeliveryService, record: ExportRecord) {
  const projectId = record.projectId, exportId = record.id;
  const root = await contained(path.join(service.store.root, 'exports'), path.join(service.store.root, record.relativePath));
  const text = await readFile(await contained(root, path.join(root, 'manifest.json')), 'utf8');
  if (digest(text) !== record.manifestHash) throw new AppError('EXPORT_CORRUPT', 'The export manifest changed.');
  const manifest = JSON.parse(text) as Manifest;
  if (!Array.isArray(manifest.files) || !Array.isArray(manifest.profiles) || !manifest.profiles.length || manifest.profiles.length > 12 || manifest.files.length + 1 !== record.fileCount || new Set(manifest.files.map(file => file.path)).size !== manifest.files.length || !manifest.files.some(file => file.path === 'metadata/content.json') || !manifest.files.some(file => file.path === 'qa-report.json') || manifest.profiles.some(profile => !manifest.files.some(file => file.path === profile.file && file.sha256 === profile.assetHash && file.mime === 'video/mp4'))) throw new AppError('EXPORT_CORRUPT', 'The package manifest is incomplete or has inconsistent profile files.');
  if (manifest.packageId !== exportId || manifest.projectId !== projectId || manifest.versionId !== record.versionId || manifest.evidenceClass !== record.evidenceClass || !['TEST_FIXTURE', 'REAL_OWNER_MEDIA'].includes(manifest.evidenceClass)) throw new AppError('EXPORT_CORRUPT', 'The manifest identity differs from its trusted export record.');
  const actor = manifest.evidenceClass === 'TEST_FIXTURE' ? 'TEST' : 'OWNER';
  const records = service.approvals.records(projectId), content = records.find(r => r.id === manifest.contentApprovalId && r.scope === 'CONTENT' && r.actorKind === actor && r.versionId === manifest.versionId && r.planHash === manifest.planHash);
  if (!content || !manifest.approvalSubjects.every(subject => records.some(r => manifest.technicalApprovalIds.includes(r.id) && r.scope === 'TECHNICAL_FORMAT' && r.actorKind === actor && r.contentApprovalId === content.id && r.profiles.some(p => p.id === subject.id && p.subjectHash === subject.subjectHash)))) throw new AppError('EXPORT_APPROVAL_MISMATCH', 'The package no longer has matching trusted historical approval records.');
  if (actor === 'OWNER' && !service.release.records(projectId).some(r => r.id === manifest.releaseApprovalId && r.versionId === manifest.versionId && r.eligibilityHash === manifest.releaseEligibilityHash && r.licenseId === manifest.licenseId && r.contentApprovalId === manifest.contentApprovalId && manifest.approvalSubjects.every(s => r.subjects.some(p => p.id === s.id && p.subjectHash === s.subjectHash)))) throw new AppError('EXPORT_APPROVAL_MISMATCH', 'The real-media package lacks its exact historical owner release record.');
  if (manifest.quality) {
    const qa = new QaService(service.store), proof = manifest.quality;
    const report = qa.reports(projectId).find(r => r.id === proof.reportId && r.versionId === manifest.versionId && r.reportHash === proof.reportHash && r.previewHash === proof.previewHash);
    const review = qa.reviews(projectId).find(r => r.id === proof.reviewId && r.reportId === proof.reportId && r.hash === proof.reviewHash && r.actorKind === actor);
    if (!report || !review || hashJson({...report, reportHash: null}) !== proof.reportHash) throw new AppError('EXPORT_QA_MISMATCH', 'The package lacks matching historical final-media QA and explicit review.');
    const {hash, ...unsigned} = review; if (hashJson(unsigned) !== hash) throw new AppError('EXPORT_QA_MISMATCH', 'The saved historical quality review changed.');
  } else if (actor === 'OWNER') throw new AppError('EXPORT_QA_MISMATCH', 'Real local packages require an exact quality-review record.');
  for (const file of manifest.files) await checkFile(root, file);
  if (manifest.audioVerification) {
    const qa = JSON.parse(await readFile(await contained(root, path.join(root, 'qa-report.json')), 'utf8')) as {audioVerification?: Array<{profileId: string; assetHash: string; proof: DeliveryAudioProof}>};
    if (!manifest.quality || manifest.audioVerification.length !== manifest.profiles.length || qa.audioVerification?.length !== manifest.profiles.length) throw new AppError('EXPORT_AUDIO_MISMATCH', 'The package is missing exact per-profile final audio evidence.');
    for (const profile of manifest.profiles) {const entry = manifest.audioVerification.find(item => item.profileId === profile.profileId && item.assetHash === profile.assetHash), saved = qa.audioVerification.find(item => item.profileId === profile.profileId && item.assetHash === profile.assetHash);if (!entry || !saved || hashJson(saved.proof) !== entry.proofHash) throw new AppError('EXPORT_AUDIO_MISMATCH', 'The historical final audio evidence changed.');requireDeliveryAudioProof(saved.proof, {masterHash: manifest.quality.previewHash, outputHash: profile.assetHash, audio: saved.proof.mode === 'EXACT_APPROVED_MASTER_AAC'});}
  } else if (actor === 'OWNER') throw new AppError('EXPORT_AUDIO_MISMATCH', 'Owner packages require final audio verification for every profile.');
  if(manifest.publishingMetadata){const saved=await resolveReviewedMetadata(service.store,projectId,manifest.versionId,manifest.publishingMetadata.id,manifest.publishingMetadata.reviewId);if(hashJson(saved)!==hashJson(manifest.publishingMetadata)||manifest.title!==saved.title)throw new AppError('EXPORT_METADATA_MISMATCH','The package does not match its historical reviewed metadata.');const content=JSON.parse(await readFile(await contained(root,path.join(root,'metadata/content.json')),'utf8'));if(content.title!==saved.title||content.description!==saved.description||hashJson(content.chapters)!==hashJson(saved.chapters))throw new AppError('EXPORT_METADATA_MISMATCH','Packaged title, description or chapters differ from their reviewed version.');}else if(actor==='OWNER')throw new AppError('EXPORT_METADATA_MISMATCH','Owner media packages require exact reviewed metadata.');
  const contentMetadata=JSON.parse(await readFile(await contained(root,path.join(root,'metadata/content.json')),'utf8')) as {musicAttribution?:{status:string;trackId?:string;audioSha256?:string;rightsId?:string;tracks?:{trackId?:string;audioSha256?:string;rightsId?:string}[]}};
  const attribution=contentMetadata.musicAttribution;
  let music:MusicExportReference[]=[];
  const sealed=attribution?.status==='CURRENT_APPROVED_MUSIC_RECORD'?[attribution]:attribution?.status==='CURRENT_APPROVED_MUSIC_RECORDS'?attribution.tracks??[]:[];
  if(manifest.music!==undefined){music=musicExportReference.array().max(16).parse(manifest.music);if(music.length!==sealed.length||music.some((item,i)=>item.trackId!==sealed[i].trackId||item.sourceSha256!==sealed[i].audioSha256||item.rightsId!==sealed[i].rightsId))throw new AppError('EXPORT_MUSIC_MISMATCH','Music provenance differs from the sealed package attribution.');}
  else if(sealed.length){music=sealed.map(item=>{if(!item.trackId||!item.audioSha256||!item.rightsId)throw new AppError('EXPORT_MUSIC_MISMATCH','The historical music attribution is incomplete.');return historicalMusicExportReference(service.store,projectId,{trackId:item.trackId,sha256:item.audioSha256,rightsId:item.rightsId});});}
  return {exportId, projectId, versionId: manifest.versionId, planHash: manifest.planHash, manifestHash: record.manifestHash, evidenceClass: manifest.evidenceClass, approved: true as const, files: manifest.profiles.map(p => ({assetId: p.assetId, assetHash: p.assetHash, profileId: p.profileId, durationUs: p.durationUs})), title: manifest.title, thumbnailVariants: [],music};
}
