import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {join, relative} from 'node:path';
import {tmpdir} from 'node:os';
import {Store, hashJson} from '../packages/core/store.js';
import {ApprovalStore} from '../packages/approvals/store.js';
import {DeliveryService} from '../packages/delivery/service.js';
import {beginExportAttempt, commitExportAttempt, updateExportAttempt} from '../packages/delivery/recovery.js';
import {captureMusicExportReference, historicalMusicExportReference, recordMusicExport} from '../packages/music/export-history.js';
import {snapshotProject} from '../packages/operations/snapshot.js';
import {rankMusic} from '../packages/music/catalog.js';
import type {ExportRecord} from '../packages/delivery/contracts.js';

const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const code = (expected: string) => (error: unknown) => error instanceof Error && 'code' in error && error.code === expected;
/** Actual file/hash/SQLite/approval/recovery integration using TEST contract
 * bytes, never a claim of native audio playback, owner rights or live authority. */
async function fixture(historical = false) {
  const root = await mkdtemp(join(tmpdir(), 'avf-music-export-')), store = new Store(root), approvals = new ApprovalStore(store), service = new DeliveryService(store, approvals);
  const project = store.createProject({title: 'TEST music package history', goal: 'Verify immutable completed-package use accounting only'}, 'TEST_FIXTURE');
  const mediaBytes = Buffer.from('TEST_FIXTURE media contract bytes; not native decoding proof'), mediaPath = join(root, 'assets', randomUUID()); await writeFile(mediaPath, mediaBytes);
  const media = store.putAsset(digest(mediaBytes), mediaPath, 'video/mp4', mediaBytes.length);
  store.linkSource(project.id, {id: media.id, sha256: media.sha256, name: 'TEST source', width: 1280, height: 720, durationUs: 1e6, mime: 'video/mp4', playbackId: null, thumbnailIds: []});
  const version = store.addVersion(project.id, {schemaVersion: '1.0', projectId: project.id, evidenceClass: 'TEST_FIXTURE', title: 'Synthetic history contract', segments: [{assetId: media.id, inUs: 0, outUs: 1e6, rate: 1}], highlights: [], width: 1280, height: 720, fps: 30});
  const base = () => ({versionId: version.id, planHash: version.hash, expectedLatestVersionId: version.id, expectedRevision: approvals.revision(project.id), requestId: randomUUID()});
  approvals.approve(project.id, {...base(), scope: 'PLAN', action: 'APPROVE_EXACT_PLAN'});
  store.finishVersion(project.id, version.id, media.id, {status: 'LOCAL_DRAFT_CHECKED', planHash: version.hash, evidenceScope: 'TEST_CONTRACT_ONLY_NO_NATIVE_MEASUREMENTS'});
  const content = approvals.approve(project.id, {...base(), scope: 'CONTENT', action: 'APPROVE_EXACT_RENDER', assetId: media.id, assetHash: media.sha256});
  const subject = approvals.profiles(project.id, version.id)[0], subjects = [{id: subject.id, subjectHash: subject.subjectHash}];
  const format = approvals.approve(project.id, {...base(), scope: 'TECHNICAL_FORMAT', action: 'APPROVE_REVIEWED_FORMATS', contentApprovalId: content.id, profiles: subjects});
  store.db.exec('CREATE TABLE music_local(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),json TEXT NOT NULL);CREATE TABLE music_history(id TEXT PRIMARY KEY,track_id TEXT NOT NULL,kind TEXT NOT NULL,json TEXT NOT NULL)');
  const musicBytes = Buffer.from('TEST_FIXTURE isolated music contract source'), musicPath = join(root, 'assets', randomUUID()); await writeFile(musicPath, musicBytes); const musicAsset = store.putAsset(digest(musicBytes), musicPath, 'audio/wav', musicBytes.length);
  const completedAt = new Date(Date.now() - (historical ? 120000 : 0)).toISOString(), trackId = randomUUID(), rights = {id: randomUUID(), actorKind: 'TEST', assetSha256: musicAsset.sha256, basis: 'OWN_COMPOSITION', evidenceText: 'Synthetic TEST rights contract only, no owner approval', licenseUrl: null, approvedAt: new Date(Date.parse(completedAt) - 60000).toISOString(), commercial: true, synchronization: true, crossPlatform: true, attribution: 'Synthetic fixture tone', expiresAt: historical ? new Date(Date.parse(completedAt) + 60000).toISOString() : null, restrictions: 'NONE'};
  const item = {id: trackId, projectId: project.id, assetId: musicAsset.id, sha256: musicAsset.sha256, title: 'TEST tone', creator: 'TEST actor', status: 'IMPORTED', rights};
  store.db.prepare('INSERT INTO music_local VALUES(?,?,?)').run(trackId, project.id, JSON.stringify(item)); store.db.prepare('INSERT INTO music_history VALUES(?,?,?,?)').run(randomUUID(), trackId, 'LOCAL_RIGHTS_RECORDED', JSON.stringify(rights));
  const reference = historical ? historicalMusicExportReference(store, project.id, {trackId, sha256: musicAsset.sha256, rightsId: rights.id}) : captureMusicExportReference(store, project.id, {trackId, assetId: musicAsset.id, sha256: musicAsset.sha256, rightsId: rights.id});
  async function prepare(patch: {rightsHash?: string} = {}) {
    const id = randomUUID(), requestHash = digest(id); let attempt = beginExportAttempt(store, {id, projectId: project.id, versionId: version.id, requestHash});
    const staging = join(root, attempt.stagingRelativePath), final = join(root, attempt.finalRelativePath); await mkdir(staging); await mkdir(join(staging, 'media')); await mkdir(join(staging, 'metadata'));
    const music = [{...reference, ...patch}], contentText = JSON.stringify({evidenceClass: 'TEST_FIXTURE', musicAttribution: {status: 'CURRENT_APPROVED_MUSIC_RECORD', trackId, audioSha256: musicAsset.sha256, rightsId: rights.id}, testScope: 'HISTORY_CONTRACT_ONLY'}), qaText = JSON.stringify({evidenceClass: 'TEST_FIXTURE', scope: 'HISTORY_CONTRACT_ONLY_NO_NATIVE_MEASUREMENTS'});
    await copyFile(media.path, join(staging, 'media/fixture.mp4')); await writeFile(join(staging, 'metadata/content.json'), contentText); await writeFile(join(staging, 'qa-report.json'), qaText);
    const files = [{path: 'media/fixture.mp4', sha256: media.sha256, bytes: mediaBytes.length, mime: 'video/mp4'}, {path: 'metadata/content.json', sha256: digest(contentText), bytes: Buffer.byteLength(contentText), mime: 'application/json'}, {path: 'qa-report.json', sha256: digest(qaText), bytes: Buffer.byteLength(qaText), mime: 'application/json'}];
    const manifest = {schemaVersion: '1.0', evidenceClass: 'TEST_FIXTURE', packageId: id, projectId: project.id, versionId: version.id, planHash: version.hash, title: version.plan.title, contentApprovalId: content.id, technicalApprovalIds: [format.id], approvalSubjects: subjects, profiles: [{profileId: 'draft_720p', profileHash: subject.profileHash, assetId: media.id, assetHash: media.sha256, file: files[0].path, durationUs: 1e6, policyStatus: 'UNVERIFIED_PROFILE'}], files, createdAt: completedAt, uploadReady: false, publishingEnabled: false, music};
    const text = JSON.stringify(manifest); await writeFile(join(staging, 'manifest.json'), text);
    const record: ExportRecord = {id, projectId: project.id, versionId: version.id, requestHash, status: 'LOCAL_FIXTURE_PACKAGE_READY', evidenceClass: 'TEST_FIXTURE', relativePath: attempt.finalRelativePath, manifestHash: digest(text), fileCount: 4, createdAt: completedAt, ownerActiveMinutes: null, machineElapsedMs: 0, uploadReady: false, publishingEnabled: false};
    attempt = updateExportAttempt(store, attempt, {state: 'PREPARED', record, recordHash: hashJson(record)});
    return {attempt, record, verified: {planHash: version.hash, music}, async publish() {await mkdir(join(root, 'exports', project.id, version.id), {recursive: true}); await rename(staging, final);}};
  }
  let closed=false;const stop=()=>{if(!closed){store.close();closed=true;}};
  return {root, store, service, project, version, item, reference, rights, prepare, stop, async close() {stop(); assert.ok(relative(tmpdir(), root).startsWith('avf-music-export-')); await rm(root, {recursive: true, force: true});}};
}

test('successful immutable package commit records exact music once and feeds repeat ranking', async () => {
  const f = await fixture(); try {
    const p = await f.prepare(); assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM music_export_uses').get()!.n, 0);
    await p.publish(); commitExportAttempt(f.store, p.attempt, p.verified); commitExportAttempt(f.store, p.attempt, p.verified);
    await f.service.resolveExport(f.project.id, p.record.id); assert.deepEqual(await f.service.reconcileExports(f.project.id), []);
    const rows = f.store.db.prepare('SELECT json FROM music_export_uses').all(); assert.equal(rows.length, 1); const usage = JSON.parse(String(rows[0].json));
    assert.equal(usage.exportId, p.record.id); assert.equal(usage.exportSha256, p.record.manifestHash); assert.equal(usage.exportHashKind, 'PACKAGE_MANIFEST'); assert.equal(usage.sourceSha256, f.reference.sourceSha256); assert.equal(usage.rightsHash, f.reference.rightsHash); assert.equal(usage.rights.id, f.rights.id); assert.equal(usage.actorKind, 'TEST');
    const ranked = rankMusic([{id: f.item.id, sha256: f.item.sha256, rightsStatus: 'VERIFIED', durationUs: 1e6, tags: [], usedAt: [usage.usedAt]}, {id: randomUUID(), sha256: 'c'.repeat(64), rightsStatus: 'VERIFIED', durationUs: 1e6, tags: [], usedAt: []}], {durationUs: 1e6, tags: [], nowMs: Date.now()}); assert.notEqual(ranked[0].track.id, f.item.id); assert.equal(ranked.find(row => row.track.id === f.item.id)!.recentUses, 1);
    const snapshot = snapshotProject(f.store, f.project.id); assert.equal(snapshot.tables.music_export_uses.length, 1); assert.equal(snapshot.tables.music_history.length, 1);
  } finally {await f.close();}
});
test('restart and historical backfill preserve use after current permission expires or is revoked', async () => {
  const f = await fixture(true); let reopened: Store | undefined;
  try {
    const p = await f.prepare(); await p.publish(); // crash after atomic rename, before the transaction
    f.store.db.prepare('UPDATE music_local SET json=? WHERE id=?').run(JSON.stringify({...f.item, rights: null}), f.item.id);
    f.stop(); reopened = new Store(f.root); const service = new DeliveryService(reopened);
    assert.deepEqual(await service.reconcileExports(f.project.id), [{attemptId: p.record.id, status: 'COMMITTED', exportId: p.record.id}]);
    assert.equal(reopened.db.prepare('SELECT COUNT(*) n FROM music_export_uses').get()!.n, 1);
    reopened.db.prepare('DELETE FROM music_export_uses').run(); // a restored pre-integration completed catalog
    assert.deepEqual(await service.reconcileExports(f.project.id), [{attemptId: p.record.id, status: 'COMMITTED', exportId: p.record.id}]);
    assert.deepEqual(await service.reconcileExports(f.project.id), []);
    const saved = JSON.parse(String(reopened.db.prepare('SELECT json FROM music_export_uses').get()!.json)); assert.equal(saved.usedAt, p.record.createdAt); assert.equal(saved.rights.expiresAt, f.rights.expiresAt); assert.equal(saved.actorKind, 'TEST');
  } finally {reopened?.close(); await f.close();}
});
test('unpublished, corrupt and invalid-rights packages never advance music history or commit a failed export', async () => {
  const f = await fixture(); try {
    const unpublished = await f.prepare(); assert.equal((await f.service.reconcileExports(f.project.id))[0].status, 'ABORTED');
    await assert.rejects(recordMusicExport(f.store, unpublished.record.id, async () => ({id: unpublished.record.id, projectId: f.project.id, versionId: f.version.id, planHash: f.version.hash, manifestHash: unpublished.record.manifestHash, completedAt: unpublished.record.createdAt, status: 'SUCCEEDED', evidenceClass: 'TEST_FIXTURE', music: unpublished.verified.music})), code('MUSIC_EXPORT_UNVERIFIED'));
    const invalid = await f.prepare({rightsHash: 'f'.repeat(64)}); await invalid.publish(); assert.throws(() => commitExportAttempt(f.store, invalid.attempt, invalid.verified), code('MUSIC_EXPORT_RIGHTS_MISMATCH')); assert.equal(f.service.listExports(f.project.id).length, 0);
    assert.equal((await f.service.reconcileExports(f.project.id))[0].status, 'NEEDS_REVIEW');
    const corrupt = await f.prepare(); await corrupt.publish(); await writeFile(join(f.root, corrupt.record.relativePath, 'media/fixture.mp4'), 'changed'); assert.equal((await f.service.reconcileExports(f.project.id))[0].status, 'NEEDS_REVIEW');
    assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM music_export_uses').get()!.n, 0); assert.equal(f.service.listExports(f.project.id).length, 0);
  } finally {await f.close();}
});
