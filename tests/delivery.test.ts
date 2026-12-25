import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, mkdir, rm, copyFile, readFile, writeFile, stat} from 'node:fs/promises';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {Store} from '../packages/core/store.js';
import {importSource, renderDraft, hashFile} from '../packages/core/media.js';
import {ApprovalStore} from '../packages/approvals/store.js';
import {DeliveryService} from '../packages/delivery/service.js';
import {defaultProfiles, makeProfile, profileProblems} from '../packages/delivery/profiles.js';
import {layoutSchema, type DeliveryLayout} from '../packages/delivery/contracts.js';
import {derivedFrameToSources, validateLayout} from '../packages/delivery/layout.js';
import {focusAt, layoutBoxes} from '../packages/delivery/visual.js';
import {compileTimeline} from '../packages/timeline/compile.js';
import {runFixtureQa} from './qa-support.js';
import {reviewFixtureMetadata} from './metadata-support.js';
import {MetadataStore} from '../packages/delivery/metadata.js';
import {beginExportAttempt, exportAttempts, updateExportAttempt} from '../packages/delivery/recovery.js';

/** Made locally by the media smoke run; tests that need it are skipped on a fresh clone. */
const FIXTURE_VIDEO = 'evidence/local/media-remotion-source-01fbb9536cd7374714287dd28773116e2fbe88e356b3d41e19693d79cd10068c.mp4';
const code = (value: string) => (e: unknown) => !!e && typeof e === 'object' && 'code' in e && e.code === value;
const assetId = '18c5e808-5fcf-437b-957c-ddc8c54fe508';
const source = {id: assetId, sha256: 'a'.repeat(64), durationUs: 6_000_000, width: 640, height: 360};
const rect = {space: 'source_normalized' as const, transformVersion: '1' as const, x: 0, y: 0.2, w: 0.5, h: 0.6};
test('house dimensions and checked limits do not imply account compliance', () => {
  const profiles = defaultProfiles();
  assert.equal(profiles.length, 8); assert.ok(profiles.every(p => !p.uploadReady && p.policyStatus === 'UNVERIFIED_PROFILE' && p.accountStatus === 'NOT_CHECKED'));
  assert.ok(profileProblems(profiles.find(p => p.id === 'youtube_short')!, 181e6).includes('DURATION_EXCEEDS_CHECKED_OR_HOUSE_LIMIT'));
  assert.ok(profileProblems(profiles.find(p => p.id === 'x_feed')!, 141e6).length);
  assert.ok(profiles.find(p => p.id === 'facebook_reel')!.checks.every(c => c.scope === 'CONFLICTING_GUIDANCE'));
  assert.ok(profiles.find(p => p.id === 'tiktok_portrait')!.checks.every(c => c.maxDurationUs === undefined));
});
test('reviewed focus paths are source-bound, bounded and preserve full context', () => {
  const layout = layoutSchema.parse({mode: 'CONTEXT_DETAIL', focusTracks: [{assetId, sourceSha256: source.sha256, keys: [{sourceTimeUs: 0, rect}, {sourceTimeUs: 6e6, rect: {...rect, x: 0.5}}]}]});
  if (layout.mode !== 'CONTEXT_DETAIL') throw new Error('Unexpected fixture layout');
  validateLayout(layout, [source], [assetId]);
  assert.equal(focusAt(layout, assetId, 3e6)!.x, 0.25);
  for (let n = 0; n <= 60; n++) {const r = focusAt(layout, assetId, n * 1e5)!; assert.ok(r.x >= 0 && r.x + r.w <= 1 && r.y + r.h <= 1);}
  const boxes = layoutBoxes(defaultProfiles()[1], layout); assert.ok(boxes.context.height > 0 && boxes.detail!.y >= boxes.context.y + boxes.context.height);
  assert.throws(() => validateLayout({...layout, focusTracks: [{...layout.focusTracks[0], sourceSha256: 'b'.repeat(64)}]}, [source], [assetId]), code('STALE_FOCUS_PATH'));
  assert.throws(() => validateLayout({...layout, focusTracks: [{...layout.focusTracks[0], keys: [{sourceTimeUs: 1, rect}]}]}, [source], [assetId]), code('INCOMPLETE_FOCUS_PATH'));
  assert.throws(() => layoutSchema.parse({mode: 'CONTEXT_DETAIL', script: 'anything', focusTracks: []}));
});
test('derived master mapping keeps holds fixed and both overlap contributors', () => {
  const plan = {schemaVersion: '1.0', evidenceClass: 'TEST_FIXTURE', projectId: randomUUID(), title: 'Synthetic map', segments: [{assetId, inUs: 0, outUs: 2e6, rate: 1}, {assetId, inUs: 3e6, outUs: 5e6, rate: 1}], highlights: [], width: 1280, height: 720, fps: 30, operations: [{id: 'fade', op: 'transition.fade', version: 1, dependsOn: [], params: {afterClipId: 'segment-0', durationUs: 500_000}}]};
  const compiled = compileTimeline(plan, [source]);
  const map = {schemaVersion: '1.0' as const, relationship: 'SAME_APPROVED_CONTENT' as const, masterVersionId: randomUUID(), masterPlanHash: 'b'.repeat(64), masterAssetHash: 'c'.repeat(64), masterFps: 30 as const, derivedFps: 30 as const, durationInFrames: compiled.durationInFrames, frameMapping: 'IDENTITY' as const, sources: compiled.map};
  assert.equal(derivedFrameToSources(map, 50).references.length, 2); assert.equal(derivedFrameToSources(map, 50).masterFrame, 50);
  assert.throws(() => derivedFrameToSources(map, 105), code('INVALID_OUTPUT_FRAME'));
});

test('actual original-source portraits, deduplication, approvals, atomic package and historical integrity', {skip: existsSync(FIXTURE_VIDEO) ? false : 'local fixture video is not present', timeout: 180_000}, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'avf-delivery-test-')), store = new Store(root), approvals = new ApprovalStore(store), service = new DeliveryService(store, approvals);
  const preserve = process.env.AVF_PRESERVE_DELIVERY_TEST === '1';
  try {
    const p = store.createProject({title: 'TEST_FIXTURE delivery', goal: 'Verify actual local delivery with no live provider or publication'}, 'TEST_FIXTURE');
    const staging = path.join(root, 'staging', `${randomUUID()}.mp4`);
    await copyFile(path.resolve(FIXTURE_VIDEO), staging);
    const original = await importSource(store, p.id, staging, 'TEST_FIXTURE frame markers');
    const version = store.addVersion(p.id, {schemaVersion: '1.0', evidenceClass: 'TEST_FIXTURE', projectId: p.id, title: 'Synthetic delivery demonstration', segments: [{assetId: original.id, inUs: 500_000, outUs: 1_700_000, rate: 1}], highlights: [], width: 1280, height: 720, fps: 30});
    const approvalBase = () => ({versionId: version.id, planHash: version.hash, expectedLatestVersionId: version.id, expectedRevision: approvals.revision(p.id), requestId: randomUUID()});
    await assert.rejects(service.previewBatch(p.id, {versionId: version.id, profileIds: ['youtube_short']}), code('APPROVAL_REQUIRED'));
    approvals.approve(p.id, {...approvalBase(), scope: 'PLAN', action: 'APPROVE_EXACT_PLAN'});
    const master = await renderDraft(store, p.id, version.id);
    await runFixtureQa(store, p.id, version.id);
    const publishingMetadata=await reviewFixtureMetadata(store,p.id,version.id);
    const content = approvals.approve(p.id, {...approvalBase(), scope: 'CONTENT', action: 'APPROVE_EXACT_RENDER', assetId: master.id, assetHash: master.sha256});
    const bad = defaultProfiles()[1]; service.saveProfile({id: 'duration_test', label: 'TEST fixture limit', width: bad.width, height: bad.height, fps: 30, videoCodec: 'h264', audioCodec: 'aac', maxDurationUs: 100_000, maxBytes: null, safeArea: bad.safeArea});
    const batch = await service.previewBatch(p.id, {versionId: version.id, profileIds: ['youtube_short', 'tiktok_portrait', 'duration_test']});
    assert.equal(batch.status, 'PARTIAL_FAILURE');
    const [first, same, failed] = batch.previews;
    assert.equal(first.status, 'READY_FOR_TECHNICAL_REVIEW', JSON.stringify(first.error)); assert.equal(same.assetHash, first.assetHash); assert.equal(same.checks.encodeReused, true); assert.equal(failed.status, 'FAILED');
    assert.deepEqual(first.checks.dimensions, [1080, 1920]); assert.equal(first.map.sources[0].sourceSha256, original.sha256);
    const retry = await service.previewBatch(p.id, {versionId: version.id, profileIds: ['youtube_short']}); assert.equal(retry.previews[0].id, first.id);
    const layout: DeliveryLayout = {mode: 'CONTEXT_DETAIL', focusTracks: [{assetId: original.id, sourceSha256: original.sha256, keys: [{sourceTimeUs: 0, rect}, {sourceTimeUs: original.durationUs, rect: {...rect, x: 0.5}}]}]};
    const detail = await service.previewBatch(p.id, {versionId: version.id, profileIds: ['square_optional'], layout});
    assert.equal(detail.status, 'PREVIEWS_READY', JSON.stringify(detail.previews[0].error));
    const subjects = [first, same, detail.previews[0]].map(item => ({id: item.technicalSubject!.id, subjectHash: item.technicalSubject!.subjectHash}));
    await assert.rejects(service.exportPackage(p.id, {versionId: version.id, subjects}), code('FORMAT_APPROVAL_REQUIRED'));
    approvals.approve(p.id, {...approvalBase(), scope: 'TECHNICAL_FORMAT', action: 'APPROVE_REVIEWED_FORMATS', contentApprovalId: content.id, profiles: subjects});
    const [exported, duplicate] = await Promise.all([service.exportPackage(p.id, {versionId: version.id, subjects}), service.exportPackage(p.id, {versionId: version.id, subjects})]);
    assert.equal(exported.id, duplicate.id); assert.equal(exported.status, 'LOCAL_FIXTURE_PACKAGE_READY'); assert.equal(exported.uploadReady, false);
    const packagedMetadata=JSON.parse(await readFile(path.join(root,exported.relativePath,'metadata/content.json'),'utf8'));assert.equal(packagedMetadata.title,publishingMetadata.title);assert.equal(packagedMetadata.description,publishingMetadata.description);assert.deepEqual(packagedMetadata.chapters,publishingMetadata.chapters);
    // Fault injection reproduces a complete atomic rename with its final database commit absent.
    const journal = exportAttempts(store, p.id).find(attempt => attempt.id === exported.id)!;
    assert.equal(journal.state, 'COMMITTED'); assert.equal(journal.record?.manifestHash, exported.manifestHash);
    store.db.prepare('DELETE FROM delivery_exports WHERE id=?').run(exported.id); updateExportAttempt(store, journal, {state: 'PREPARED'});
    assert.equal(service.listExports(p.id).length, 0);
    assert.deepEqual(await service.reconcileExports(p.id), [{attemptId: exported.id, status: 'COMMITTED', exportId: exported.id}]);
    assert.equal(service.listExports(p.id)[0].id, exported.id); assert.deepEqual(await service.reconcileExports(p.id), []);
    const resolved = await service.resolveExport(p.id, exported.id); assert.equal(resolved.files.length, 3); assert.equal(new Set(resolved.files.map(file => file.assetHash)).size, 2);
    const manifestPath = path.join(root, exported.relativePath, 'manifest.json'), manifestText = await readFile(manifestPath, 'utf8'), manifest = JSON.parse(manifestText);
    assert.equal(manifest.files.filter((file: {mime: string}) => file.mime === 'video/mp4').length, 2); assert.ok(!manifestText.includes(root) && !manifestText.includes('token='));
    const packageQa=JSON.parse(await readFile(path.join(root,exported.relativePath,'qa-report.json'),'utf8'));assert.equal(packageQa.audioVerification.length,3);assert.equal(manifest.audioVerification.length,3);assert.ok(packageQa.audioVerification.every((entry:{proof:{mode:string;masterSha256:string}})=>entry.proof.mode==='SILENT_APPROVED_CONTENT'&&entry.proof.masterSha256===master.sha256));
    const metadataStore=new MetadataStore(store),metadataState=metadataStore.state(p.id,version.id);metadataStore.save(p.id,{requestId:randomUUID(),versionId:version.id,planHash:version.hash,previewHash:master.sha256,expectedLatestMetadataId:publishingMetadata.id,title:'Unreviewed fixture title edit',description:'Different fixture description requiring a fresh explicit metadata review.',chapters:[],action:'SAVE_METADATA_DRAFT'});
    await assert.rejects(service.exportPackage(p.id,{versionId:version.id,subjects}),code('METADATA_REVIEW_REQUIRED'));assert.equal((await service.resolveExport(p.id,exported.id)).title,publishingMetadata.title,'Historical export retains its prior exact reviewed metadata after a newer draft');assert.equal(metadataState.reviewed,true);
    store.addVersion(p.id, version.plan);
    assert.equal((await service.resolveExport(p.id, exported.id)).versionId, version.id, 'historical approved exports survive later versions');
    await assert.rejects(service.exportPackage(p.id, {versionId: version.id, subjects}), code('STALE_VERSION'));
    const report = {evidenceClass: 'TEST_FIXTURE', root, projectId: p.id, versionId: version.id, batch, detail, exported, resolved, manifestPath, originalHash: original.sha256, originalAfterHash: await hashFile(store.asset(original.id).path), thumbnailPaths: [...first.thumbnailIds, ...detail.previews[0].thumbnailIds].map(id => store.asset(id).path), videoPaths: [store.asset(first.assetId!).path, store.asset(detail.previews[0].assetId!).path], ownerAcceptance: false};
    assert.equal(report.originalHash, report.originalAfterHash);
    if (preserve) await writeFile(path.resolve('evidence/local/media-delivery-smoke.json'), JSON.stringify(report, null, 2));
    const publicPath = path.join(root, exported.relativePath, manifest.files.find((file: {mime: string}) => file.mime === 'video/mp4').path), saved = await readFile(publicPath);
    await writeFile(publicPath, 'TEST_FIXTURE corruption'); await assert.rejects(service.resolveExport(p.id, exported.id), code('EXPORT_CORRUPT'));
    store.db.prepare('DELETE FROM delivery_exports WHERE id=?').run(exported.id); updateExportAttempt(store, journal, {state: 'PREPARED'});
    assert.equal((await service.reconcileExports(p.id))[0].status, 'NEEDS_REVIEW'); assert.equal(service.listExports(p.id).length, 0);
    assert.equal(await readFile(publicPath, 'utf8'), 'TEST_FIXTURE corruption', 'Recovery must not delete or replace corrupt files.');
    await writeFile(publicPath, saved); updateExportAttempt(store, journal, {state: 'PREPARED'}); assert.equal((await service.reconcileExports(p.id))[0].status, 'COMMITTED');
    const unfinished = beginExportAttempt(store, {id: randomUUID(), projectId: p.id, versionId: version.id, requestHash: 'f'.repeat(64)}), unfinishedPath = path.join(root, unfinished.stagingRelativePath);
    await mkdir(unfinishedPath); await writeFile(path.join(unfinishedPath, 'partial.txt'), 'Preserve incomplete TEST_FIXTURE bytes');
    assert.equal((await service.reconcileExports(p.id))[0].status, 'ABORTED'); assert.equal(await readFile(path.join(unfinishedPath, 'partial.txt'), 'utf8'), 'Preserve incomplete TEST_FIXTURE bytes');
    assert.ok((await stat(publicPath)).size > 0);
  } finally {store.close(); if (!preserve) {assert.equal(path.dirname(root), tmpdir()); assert.ok(path.basename(root).startsWith('avf-delivery-test-')); await rm(root, {recursive: true, force: true});}}
});
