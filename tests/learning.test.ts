import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Store, hashJson } from '../packages/core/store.js';
import { LearningStore } from '../packages/learning/store.js';
import { canonicalColumns, parseCsv, parseImport } from '../packages/learning/import.js';
import { observationInput, type ObservationInput, type Publication, type VerifiedExport } from '../packages/learning/contracts.js';
import { createApp } from '../apps/server/app.js';

const prefix = 'avf-learning-test-', code = (expected: string) => (error: unknown) => Boolean(error && typeof error === 'object' && 'code' in error && error.code === expected);
async function cleanup(root: string) { assert.equal(dirname(resolve(root)), resolve(tmpdir())); assert.ok(basename(root).startsWith(prefix)); await rm(root, { recursive: true, force: true }); }
const viewDefinition = { id: 'TEST_PLATFORM_VIEW', version: 'test-v1', description: 'Synthetic contract count; not real audience evidence', unit: 'COUNT' as const, denominator: null, source: 'TEST_FIXTURE' };
const retentionDefinition = { id: 'TEST_RETENTION', version: 'test-v1', description: 'Synthetic retention contract ratio', unit: 'FRACTION' as const, denominator: 'Synthetic viewing sessions', source: 'TEST_FIXTURE' };
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), prefix)), store = new Store(root), p = store.createProject({ title: 'Learning contract fixture', goal: 'Verify exact analytics mapping without real audience data' }, 'TEST_FIXTURE');
  // A trusted resolver contract fixture, not a claim that an MP4 was exported.
  const exported: VerifiedExport = { exportId: randomUUID(), projectId: p.id, versionId: randomUUID(), planHash: hashJson('fixture plan'), manifestHash: hashJson('fixture manifest'), evidenceClass: 'TEST_FIXTURE', approved: true, files: [{ assetId: randomUUID(), assetHash: hashJson('fixture video'), profileId: 'youtube_landscape', durationUs: 60e6 }], title: 'Synthetic tutorial', thumbnailVariants: [] };
  let date = new Date('2026-09-26T12:00:00Z'); let available = true;
  const learning = new LearningStore(store, { clock: () => date, resolveExport: async (projectId, exportId) => { if (!available || projectId !== p.id || exportId !== exported.exportId) throw new Error('TEST export unavailable'); return structuredClone(exported); } });
  const linkBody = (postId: string, platform: Publication['platform'] = 'YOUTUBE') => ({ exportId: exported.exportId, exportHash: exported.files[0].assetHash, manifestHash: exported.manifestHash, profileId: 'youtube_landscape', versionId: exported.versionId, platform, postId, url: platform === 'YOUTUBE' ? `https://youtube.com/watch?v=${postId}` : `https://x.com/test/status/${postId}`, publishedAt: '2026-09-20T00:00:00Z', titleVariant: 'TEST tutorial', thumbnailVariant: null, platformChanges: '', platformMediaChanged: false, contentType: 'TUTORIAL', action: 'LINK_MANUAL_PUBLICATION' });
  const publish = (postId = 'abcdefghijk', platform?: Publication['platform']) => learning.link(p.id, linkBody(postId, platform));
  const row = (publication: Publication, changes: Partial<ObservationInput> = {}) => observationInput.parse({ schemaVersion: '1.0', platform: publication.platform, postId: publication.postId, publicationId: publication.id, exportId: publication.exportId, exportHash: publication.exportHash, versionId: publication.versionId, publishedAt: publication.publishedAt, windowStart: '2026-09-20T00:00:00Z', windowEnd: '2026-09-21T00:00:00Z', observedAt: '2026-09-22T00:00:00Z', sourceReport: 'TEST_FIXTURE — no real audience data', views: 100, likes: 0, definitions: { views: viewDefinition, likes: { ...viewDefinition, id: 'TEST_LIKES' } }, denominators: {}, retentionPoints: [{ positionSeconds: 6, ratio: .4, denominator: 100 }], retentionDefinition, ...changes });
  const importRows = (rows: ObservationInput[]) => learning.import(p.id, { format: 'JSON', content: JSON.stringify(rows) });
  return { root, store, p, exported, learning, linkBody, publish, row, importRows, setClock: (value: string) => { date = new Date(value); }, setAvailable: (value: boolean) => { available = value; }, close: async () => { store.close(); await cleanup(root); } };
}

test('learning starts NO_DATA, requires a trusted exact export, and never links another version or platform URL', async () => {
  const f = await fixture();
  try {
    assert.equal(f.learning.state(f.p.id).status, 'NO_DATA'); assert.equal(f.learning.state(f.p.id).hypotheses.length, 0);
    await assert.rejects(new LearningStore(f.store).link(f.p.id, f.linkBody('abcdefghijk')), code('EXPORT_VERIFICATION_UNAVAILABLE'));
    await assert.rejects(f.learning.link(f.p.id, { ...f.linkBody('abcdefghijk'), versionId: randomUUID() }), code('EXPORT_MAPPING_MISMATCH'));
    await assert.rejects(f.learning.link(f.p.id, { ...f.linkBody('abcdefghijk'), url: 'https://youtube.com.evil.example/watch' }), code('PUBLICATION_URL_MISMATCH'));
    const publication = await f.publish(); assert.equal(publication.actorKind, 'TEST');
    await assert.rejects(f.publish(), code('PUBLICATION_ALREADY_LINKED'));
    f.learning.unlink(f.p.id, publication.id, { action: 'UNLINK_PUBLICATION' });
    const replacement = await f.publish(); assert.notEqual(replacement.id, publication.id); assert.equal(f.learning.publications(f.p.id).length, 2);
  } finally { await f.close(); }
});

test('JSON/CSV imports preserve null and real zero, dedupe exactly, and never evaluate cells', async () => {
  const f = await fixture();
  try {
    const publication = await f.publish(), row = f.row(publication, { views: null });
    const result = await f.importRows([row, row]); assert.equal(result.addedCount, 1); assert.equal(result.duplicateCount, 1);
    assert.equal(f.learning.observations(f.p.id)[0].views, null); assert.equal(f.learning.observations(f.p.id)[0].likes, 0);
    assert.equal((await f.importRows([row])).duplicateCount, 1);
    const cell = (value: unknown) => `"${(value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value)).replaceAll('"', '""')}"`;
    const csv = `${canonicalColumns.join(',')}\r\n${canonicalColumns.map(key => cell(row[key as keyof ObservationInput])).join(',')}\r\n`;
    assert.deepEqual(parseImport('CSV', csv)[0], row);
    assert.equal((await f.learning.import(f.p.id, { format: 'CSV', content: csv })).duplicateCount, 1);
    assert.throws(() => parseImport('CSV', csv.replace('"0"', '"=1+1"')), code('INVALID_METRIC'));
    assert.throws(() => parseCsv('a,"unclosed'), code('INVALID_CSV'));
    const template = JSON.parse(f.learning.template(f.p.id, publication.id, 'JSON')); assert.equal(template[0].views, null); assert.equal(template[0].observedAt, '');
  } finally { await f.close(); }
});

test('wrong windows, version/hash mismatches, platform edits and conflicting snapshots reject atomically', async () => {
  const f = await fixture();
  try {
    const publication = await f.publish(), row = f.row(publication);
    await assert.rejects(f.importRows([{ ...row, versionId: randomUUID() }]), code('OBSERVATION_MAPPING_MISMATCH'));
    await assert.rejects(f.importRows([{ ...row, windowEnd: row.windowStart }]), code('INVALID_OBSERVATION_WINDOW'));
    await assert.rejects(f.importRows([{ ...row, observedAt: '2026-09-27T00:00:00Z' }]), code('INVALID_OBSERVATION_WINDOW'));
    await assert.rejects(f.importRows([row, { ...row, views: 101 }]), code('OBSERVATION_CONFLICT')); assert.equal(f.learning.observations(f.p.id).length, 0);
    const changed = await f.learning.link(f.p.id, { ...f.linkBody('editedvideo'), platformMediaChanged: true, platformChanges: 'Platform trimmed the video' });
    await assert.rejects(f.importRows([f.row(changed)]), code('PLATFORM_MEDIA_CHANGED'));
    f.setAvailable(false); await assert.rejects(f.importRows([row]), /export unavailable/); assert.equal(f.learning.observations(f.p.id).length, 0);
  } finally { await f.close(); }
});

test('platforms, definition versions, source duration and window ages never become one comparable group', async () => {
  const f = await fixture();
  try {
    const youtube = await f.publish(), x = await f.publish('test-post', 'X');
    await f.importRows([f.row(youtube), f.row(x)]); assert.equal(f.learning.state(f.p.id).groups.length, 2);
    await f.importRows([f.row(youtube, { observedAt: '2026-09-23T00:00:00Z', definitions: { views: { ...viewDefinition, version: 'changed-definition' } }, likes: null })]);
    assert.equal(f.learning.state(f.p.id).groups.length, 3);
    await f.importRows([f.row(youtube, { windowStart: '2026-09-21T00:00:00Z', windowEnd: '2026-09-22T00:00:00Z', observedAt: '2026-09-23T00:00:00Z' })]);
    assert.equal(f.learning.state(f.p.id).groups.length, 4); assert.equal(f.learning.state(f.p.id).hypotheses.length, 0);
    f.setClock('2026-10-20T00:00:00Z'); assert.equal(f.learning.state(f.p.id).status, 'STALE_DATA');
  } finally { await f.close(); }
});

test('three fresh comparable reports create only a reversible hypothesis; stale/unlinked evidence cannot be adopted', async () => {
  const f = await fixture();
  try {
    const publications = await Promise.all(['video000001', 'video000002', 'video000003'].map(id => f.publish(id)));
    await f.importRows(publications.slice(0, 2).map(publication => f.row(publication))); assert.equal(f.learning.state(f.p.id).hypotheses.length, 0);
    await f.importRows([f.row(publications[2])]);
    const state = f.learning.state(f.p.id), hypothesis = state.hypotheses[0], preference = state.preferences.find(item => item.id === hypothesis.preferenceId)!;
    assert.equal(hypothesis.kind, 'HYPOTHESIS'); assert.equal(preference.state, 'SUGGESTED'); assert.equal(preference.confidence, 'LOW');
    assert.equal(f.learning.activePreferences(f.p.id, { platform: 'YOUTUBE', contentType: 'TUTORIAL' }).length, 0);
    const adopted = f.learning.actOnPreference(f.p.id, preference.id, { action: 'ADOPT_HYPOTHESIS', expectedRevision: 1 }); assert.equal(adopted.state, 'ACTIVE');
    assert.equal(f.learning.activePreferences(f.p.id, { platform: 'YOUTUBE', contentType: 'TUTORIAL' }).length, 1);
    f.learning.unlink(f.p.id, publications[0].id, { action: 'UNLINK_PUBLICATION' });
    assert.equal(f.learning.activePreferences(f.p.id, { platform: 'YOUTUBE', contentType: 'TUTORIAL' }).length, 0);
    f.learning.actOnPreference(f.p.id, preference.id, { action: 'DISABLE', expectedRevision: 2 });
    assert.throws(() => f.learning.actOnPreference(f.p.id, preference.id, { action: 'ADOPT_HYPOTHESIS', expectedRevision: 3 }), code('HYPOTHESIS_EVIDENCE_STALE'));
  } finally { await f.close(); }
});

test('explicit preferences have scoped reversible history and cannot change voice, rights, facts, budgets or approvals', async () => {
  const f = await fixture();
  try {
    const input = { choice: { key: 'PACING', value: 'SLOWER' }, scope: { kind: 'PROJECT', platform: 'YOUTUBE', contentType: 'TUTORIAL' }, note: 'More time to read the interface', expiresAt: '2026-10-20T00:00:00Z', action: 'SAVE_EXPLICIT_PREFERENCE' };
    for (const key of ['VOICE', 'BRAND', 'RIGHTS', 'BUDGETS', 'FACTS', 'APPROVALS']) assert.throws(() => f.learning.createPreference(f.p.id, { ...input, choice: { key, value: 'OVERRIDE' } }));
    assert.throws(() => f.learning.createPreference(f.p.id, { ...input, actorKind: 'OWNER' }));
    const first = f.learning.createPreference(f.p.id, input); assert.equal(first.actorKind, 'TEST'); assert.equal(first.confidence, 'OWNER_STATED');
    assert.equal(f.learning.activePreferences(f.p.id, { platform: 'X', contentType: 'TUTORIAL' }).length, 0);
    const second = f.learning.editPreference(f.p.id, first.id, { ...input, choice: { key: 'PACING', value: 'BALANCED' }, action: 'EDIT_PREFERENCE', expectedRevision: 1 });
    assert.throws(() => f.learning.actOnPreference(f.p.id, first.id, { action: 'DISABLE', expectedRevision: 1 }), code('STALE_PREFERENCE'));
    const restored = f.learning.actOnPreference(f.p.id, first.id, { action: 'RESTORE_REVISION', expectedRevision: second.revision, targetRevision: 1 });
    assert.equal(restored.choice.value, 'SLOWER'); assert.equal(restored.revision, 3); assert.equal(f.learning.history(f.p.id, first.id).length, 3);
    f.setClock('2026-10-21T00:00:00Z'); assert.equal(f.learning.activePreferences(f.p.id, { platform: 'YOUTUBE', contentType: 'TUTORIAL' }).length, 0);
    const real = f.store.createProject({ title: 'Real owner context', goal: 'No fixture learning leakage' }); assert.equal(f.learning.preferences(real.id).length, 0);
  } finally { await f.close(); }
});

test('integrated learning routes enforce local auth/CSRF and keep the unconfigured connector disconnected', async () => {
  const root = await mkdtemp(join(tmpdir(), prefix)), { app, store } = await createApp({ dataRoot: root, worker: false });
  try {
    const p = store.createProject({ title: 'Local API fixture', goal: 'No account access' }, 'TEST_FIXTURE'), host = '127.0.0.1:4317';
    assert.equal((await app.inject({ url: `/api/projects/${p.id}/learning`, headers: { host } })).statusCode, 401);
    const session = await app.inject({ url: '/api/session', headers: { host } }), cookie = String(session.headers['set-cookie']).split(';')[0];
    const headers = { host, cookie, 'x-csrf-token': session.json().csrfToken };
    const state = (await app.inject({ url: `/api/projects/${p.id}/learning`, headers })).json(); assert.equal(state.status, 'NO_DATA'); assert.equal(state.youtube.status, 'NOT_CONNECTED');
    assert.equal((await app.inject({ method: 'POST', url: `/api/projects/${p.id}/analytics/import`, headers: { host, cookie }, payload: { format: 'JSON', content: '[]' } })).statusCode, 403);
    assert.equal((await app.inject({ method: 'POST', url: '/api/learning/youtube/connect', headers: { host, cookie }, payload: { action: 'CONNECT_READ_ONLY_YOUTUBE' } })).statusCode, 403);
  } finally { await app.close(); await cleanup(root); }
});
