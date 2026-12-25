import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtemp, rm,writeFile} from 'node:fs/promises';
import {join, relative} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../packages/core/store.js';
import {DeliveryService} from '../packages/delivery/service.js';
import {recordProfileCheck, requireCurrentDeliveryProfiles} from '../packages/delivery/profile-checks.js';
import {profileProblems} from '../packages/delivery/profiles.js';
import {createApp} from '../apps/server/app.js';

const code = (expected: string) => (error: unknown) => error instanceof Error && 'code' in error && error.code === expected;
const body = (hash: string) => ({expectedProfileHash: hash, sourceUrl: 'https://support.google.com/youtube/answer/15424877?hl=en', checkedAt: '2026-09-26', reviewBy: '2026-10-26', scope: 'PUBLIC_LIMIT', summary: 'TEST_FIXTURE supplied public-check record; no live verification claimed.', maxDurationUs: 170e6, maxBytes: null, confirmsPublicSourceReviewed: true, action: 'RECORD_PUBLIC_PROFILE_CHECK'});
async function cleanup(root: string) {assert.ok(relative(tmpdir(), root).startsWith('avf-profile-')); await rm(root, {recursive: true, force: true});}

test('public check records are versioned separately from house settings and reject stale or misleading evidence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avf-profile-record-')), store = new Store(root);
  try {
    const service = new DeliveryService(store), original = service.profiles().find(profile => profile.id === 'youtube_short')!, request = body(original.profileHash);
    const updated = recordProfileCheck(store, original.id, request, '2026-09-26T10:00:00Z');
    assert.equal(updated.version, 2); assert.equal(updated.maxDurationUs, null); assert.equal(updated.uploadReady, false); assert.equal(updated.accountStatus, 'NOT_CHECKED'); assert.equal(updated.policyStatus, 'UNVERIFIED_PROFILE');
    assert.equal(updated.checks.filter(check => check.sourceUrl === request.sourceUrl).length, 1); assert.equal(updated.checks.at(-1)?.recordedBy, 'LOCAL_USER'); assert.ok(profileProblems(updated, 175e6).length); assert.notEqual(updated.profileHash, original.profileHash);
    assert.throws(() => recordProfileCheck(store, original.id, request, '2026-09-26T10:00:00Z'), code('STALE_DELIVERY_PROFILE'));
    const next = {...request, expectedProfileHash: updated.profileHash};
    for (const invalid of [{sourceUrl: 'https://evil.example/help'}, {sourceUrl: 'https://support.google.com/youtube?token=secret'}, {sourceUrl: 'https://person:secret@support.google.com/youtube'}, {sourceUrl: 'https://help.x.com/en/using-x/x-videos'}]) assert.throws(() => recordProfileCheck(store, original.id, {...next, ...invalid}, '2026-09-26T10:00:00Z'), code('PROFILE_PUBLIC_SOURCE_REQUIRED'));
    assert.throws(() => recordProfileCheck(store, original.id, {...next, checkedAt: '2026-09-27'}, '2026-09-26T10:00:00Z'), code('PROFILE_CHECK_DATE'));
    assert.throws(() => recordProfileCheck(store, original.id, {...next, scope: 'UNAVAILABLE'}, '2026-09-26T10:00:00Z'));
    assert.throws(() => recordProfileCheck(store, original.id, {...next, confirmsPublicSourceReviewed: false}, '2026-09-26T10:00:00Z'));
    const revised = recordProfileCheck(store, original.id, {...next, maxDurationUs: 160e6}, '2026-09-26T11:00:00Z');
    assert.equal(revised.version, 3); const prior = JSON.parse(String(store.db.prepare('SELECT json FROM delivery_profiles WHERE profile_id=? AND version=2').get(original.id)!.json)); assert.equal(prior.checks.at(-1).maxDurationUs, 170e6);
  } finally {store.close(); await cleanup(root);}
});

test('new profile snapshots block new package eligibility while preserving historical preview rows', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avf-profile-eligibility-')), store = new Store(root);
  try {
    const service = new DeliveryService(store), project = store.createProject({title: 'Profile fixture', goal: 'Test current profile binding'}, 'TEST_FIXTURE'), profile = service.profiles()[0], bytes=Buffer.from('TEST_FIXTURE contract source, not a decoded media proof'),file=join(root,'assets',randomUUID());await writeFile(file,bytes);const asset=store.putAsset(createHash('sha256').update(bytes).digest('hex'),file,'video/mp4',bytes.length);store.linkSource(project.id,{id:asset.id,sha256:asset.sha256,name:'TEST fixture source',durationUs:1e6,width:1280,height:720,mime:'video/mp4',playbackId:null,thumbnailIds:[]});
    const version = store.addVersion(project.id, {schemaVersion: '1.0', projectId: project.id, evidenceClass: 'TEST_FIXTURE', title: 'Fixture', segments: [{assetId: asset.id, inUs: 0, outUs: 1e6, rate: 1}], highlights: [], width: 1280, height: 720, fps: 30}), subject = {id: randomUUID(), subjectHash: 'a'.repeat(64)}, preview = {profileId: profile.id, profile, technicalSubject: subject};
    store.db.prepare('INSERT INTO delivery_previews VALUES(?,?,?,?,?)').run(randomUUID(), project.id, version.id, 'test-fixture', JSON.stringify(preview));
    assert.deepEqual(requireCurrentDeliveryProfiles(store, project.id, [subject]), [{profileId: profile.id, profileHash: profile.profileHash}]);
    recordProfileCheck(store, profile.id, {...body(profile.profileHash), sourceUrl: profile.checks[0].sourceUrl}, '2026-09-26T10:00:00Z');
    assert.throws(() => requireCurrentDeliveryProfiles(store, project.id, [subject]), code('STALE_DELIVERY_PROFILE'));
    assert.deepEqual(JSON.parse(String(store.db.prepare('SELECT json FROM delivery_previews WHERE request_key=?').get('test-fixture')!.json)), preview);
  } finally {store.close(); await cleanup(root);}
});

test('mounted API saves editable margins and dated checks under the local session/CSRF boundary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avf-profile-api-')), {app} = await createApp({dataRoot: root, worker: false});
  try {
    const session = await app.inject({url: '/api/session', headers: {host: '127.0.0.1:4317'}}), headers = {host: '127.0.0.1:4317', cookie: String(session.headers['set-cookie']).split(';')[0], 'x-csrf-token': session.json().csrfToken};
    const profile = (await app.inject({url: '/api/delivery/profiles', headers})).json().profiles.find((item: {id: string}) => item.id === 'youtube_short');
    const {id, label, width, height, fps, videoCodec, audioCodec, maxDurationUs, maxBytes} = profile;
    const saved = await app.inject({method: 'POST', url: '/api/delivery/profiles', headers, payload: {id, label, width, height, fps, videoCodec, audioCodec, maxDurationUs, maxBytes, safeArea: {left: .08, right: .08, top: .12, bottom: .2}}});
    assert.equal(saved.statusCode, 200, saved.body); assert.equal(saved.json().safeArea.bottom, .2);
    const today = new Date().toISOString().slice(0, 10), request = {...body(saved.json().profileHash), checkedAt: today, reviewBy: today}, url = `/api/delivery/profiles/${id}/checks`;
    const checked = await app.inject({method: 'POST', url, headers, payload: request}); assert.equal(checked.statusCode, 200, checked.body); assert.equal(checked.json().checks.at(-1).verification, 'USER_RECORDED_PUBLIC_SOURCE');
    const denied = await app.inject({method: 'POST', url, headers: {host: headers.host, cookie: headers.cookie}, payload: request}); assert.equal(denied.statusCode, 403);
  } finally {await app.close(); await cleanup(root);}
});
