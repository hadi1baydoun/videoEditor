import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { Store, hashJson } from '../packages/core/store.js';
import { ApprovalStore } from '../packages/approvals/store.js';
import { CreditLedger } from '../packages/approvals/ledger.js';
import { createApp } from '../apps/server/app.js';
import { operationReview } from '../apps/web/ApprovalWorkspace.js';

const prefix = 'avf-approvals-test-';
const hasCode = (code: string) => (error: unknown) => Boolean(error && typeof error === 'object' && 'code' in error && error.code === code);
async function remove(root: string) {
  assert.equal(dirname(resolve(root)), resolve(tmpdir())); assert.ok(basename(root).startsWith(prefix));
  await rm(root, { recursive: true, force: true });
}
async function project(store: Store, evidenceClass: 'TEST_FIXTURE' | 'REAL_OWNER_MEDIA' = 'TEST_FIXTURE') {
  const p = store.createProject({ title: 'Approval contract fixture', goal: 'Exercise explicit review records without provider calls' }, evidenceClass);
  const path = join(store.root, 'assets', `contract-${p.id}`), body = 'TEST_FIXTURE contract metadata only; not visual or media proof';
  await writeFile(path, body);
  const asset = store.putAsset(hashJson(body), path, 'video/mp4', body.length);
  store.linkSource(p.id, { id: asset.id, name: 'Synthetic contract source', sha256: asset.sha256, durationUs: 10e6, width: 1280, height: 720, mime: 'video/mp4', playbackId: null, thumbnailIds: [] });
  const version = store.addVersion(p.id, { schemaVersion: '1.0', evidenceClass, projectId: p.id, title: 'Silent test plan', segments: [{ assetId: asset.id, inUs: 0, outUs: 5e6, rate: 1 }], highlights: [], width: 1280, height: 720, fps: 30 });
  return { p, asset, version };
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), prefix)), store = new Store(root), data = await project(store);
  const approvals = new ApprovalStore(store);
  let clock = new Date('2026-09-26T12:00:00.000Z');
  const ledger = new CreditLedger(approvals, () => clock);
  const planBody = () => ({ versionId: data.version.id, planHash: data.version.hash, expectedLatestVersionId: data.version.id, expectedRevision: approvals.revision(data.p.id), requestId: randomUUID(), scope: 'PLAN', action: 'APPROVE_EXACT_PLAN' });
  const approve = () => approvals.approve(data.p.id, planBody());
  const render = () => store.finishVersion(data.p.id, data.version.id, data.asset.id, { status: 'LOCAL_DRAFT_CHECKED', planHash: data.version.hash, evidenceClass: 'TEST_FIXTURE', note: 'Contract metadata, not actual render proof' });
  const policy = (amount = 100) => ledger.setMonthlyPolicy(data.p.id, { ceilingCredits: amount, expectedRevision: ledger.policy('TEST')?.revision ?? 0, action: 'AUTHORIZE_TEST_MONTHLY_CEILING' });
  const permit = (requestHash: string, limit = 80) => ledger.createPermit(data.p.id, { planApprovalId: approvals.require(data.p.id, data.version.id, 'PLAN').id, versionId: data.version.id, planHash: data.version.hash, expectedLatestVersionId: data.version.id, requestHash, limitCredits: limit, expiresAt: new Date(clock.getTime() + 86400_000).toISOString(), action: 'AUTHORIZE_TEST_CREDIT_PERMIT' });
  const reserve = (permitId: string, requestHash: string, amount = 60, retryOf?: string) => ({ permitId, operationId: randomUUID(), requestHash, estimatedCredits: amount - 1, reservedCredits: amount, ...(retryOf ? { retryOf } : {}) });
  return { root, store, approvals, ledger, ...data, planBody, approve, render, policy, permit, reserve, setClock: (value: string) => { clock = new Date(value); }, close: async () => { store.close(); await remove(root); } };
}

test('immutable exact PLAN approval is explicit, TEST labelled, idempotent and stale-safe', async () => {
  const f = await fixture();
  try {
    assert.throws(() => f.approvals.require(f.p.id, f.version.id, 'PLAN'), hasCode('APPROVAL_REQUIRED'));
    const body = f.planBody(), result = f.approvals.approve(f.p.id, body);
    assert.equal(result.actorKind, 'TEST'); assert.equal(result.authorizedCredits, null); assert.equal(result.permitsPublishing, false);
    assert.equal(result.actionSource, 'LOCAL_EXPLICIT_ACTION'); assert.equal(result.planHash, f.version.hash);
    assert.deepEqual(f.approvals.approve(f.p.id, body), result);
    assert.throws(() => f.approvals.approve(f.p.id, { ...body, action: 'APPROVE_EXACT_RENDER', scope: 'CONTENT', assetId: f.asset.id, assetHash: f.asset.sha256 }), hasCode('APPROVAL_REQUEST_CONFLICT'));
    assert.throws(() => f.approvals.approve(f.p.id, { ...f.planBody(), expectedRevision: 0 }), hasCode('STALE_APPROVAL_STATE'));
    assert.throws(() => f.approvals.approve(f.p.id, { ...f.planBody(), actorKind: 'OWNER' }), /Unrecognized key/);
    const duplicate = f.planBody();
    assert.equal(f.approvals.approve(f.p.id, duplicate).id, result.id);
    assert.throws(() => f.approvals.approve(f.p.id, { ...duplicate, planHash: 'c'.repeat(64) }), hasCode('APPROVAL_REQUEST_CONFLICT'));
    const second = f.store.addVersion(f.p.id, f.version.plan, { restoredFrom: f.version.id, parentVersionId: f.version.id });
    assert.equal(second.hash, f.version.hash);
    assert.throws(() => f.approvals.require(f.p.id, f.version.id, 'PLAN'), hasCode('STALE_VERSION'));
    assert.throws(() => f.approvals.require(f.p.id, second.id, 'PLAN'), hasCode('APPROVAL_REQUIRED'));
    assert.throws(() => f.approvals.approve(f.p.id, f.planBody()), hasCode('STALE_VERSION'));
    assert.equal(f.approvals.state(f.p.id).versions[0].approved.PLAN, undefined);
    assert.equal(f.approvals.records(f.p.id).length, 1);
  } finally { await f.close(); }
});

test('real-media plan and paid-voice approval fail closed without trusted provenance, even with copied fixture proof', async () => {
  const f = await fixture();
  try {
    const real = await project(f.store, 'REAL_OWNER_MEDIA');
    assert.throws(() => f.approvals.approve(real.p.id, { ...f.planBody(), versionId: real.version.id, planHash: real.version.hash, expectedLatestVersionId: real.version.id }), hasCode('DIRECTOR_PROVENANCE_REQUIRED'));
    assert.equal(f.approvals.state(real.p.id).actorKind, 'OWNER');
    assert.equal(f.approvals.state(real.p.id).paidVoice.allowance, null);
    assert.throws(() => f.ledger.setMonthlyPolicy(real.p.id, { ceilingCredits: 1, expectedRevision: 0, action: 'AUTHORIZE_TEST_MONTHLY_CEILING' }), hasCode('PAID_VOICE_LOCKED'));
    const mislabeled = f.store.addVersion(real.p.id, { ...real.version.plan, evidenceClass: 'TEST_FIXTURE' });
    assert.throws(() => f.approvals.approve(real.p.id, { ...f.planBody(), versionId: mislabeled.id, planHash: mislabeled.hash, expectedLatestVersionId: mislabeled.id }), hasCode('EVIDENCE_CLASS_MISMATCH'));
    assert.equal(f.approvals.records(real.p.id).length, 0);
  } finally { await f.close(); }
});

test('content binds the actual render hash and grouped format approvals bind reviewed profile artifacts', async () => {
  const f = await fixture();
  try {
    f.approve();
    const contentBody = () => ({ ...f.planBody(), scope: 'CONTENT', action: 'APPROVE_EXACT_RENDER', assetId: f.asset.id, assetHash: f.asset.sha256 });
    assert.throws(() => f.approvals.approve(f.p.id, contentBody()), hasCode('PREVIEW_REQUIRED'));
    f.render();
    assert.throws(() => f.approvals.approve(f.p.id, { ...contentBody(), assetHash: '0'.repeat(64) }), hasCode('STALE_RENDER'));
    const content = f.approvals.approve(f.p.id, contentBody());
    const technical = f.approvals.registerTechnicalPreview(f.p.id, f.version.id, { id: 'square_test', version: '1.0', width: 720, height: 720, fps: 30, policyStatus: 'UNVERIFIED_PROFILE' }, f.asset.id);
    const profiles = f.approvals.profiles(f.p.id, f.version.id).map(item => ({ id: item.id, subjectHash: item.subjectHash }));
    const body = () => ({ ...f.planBody(), scope: 'TECHNICAL_FORMAT', action: 'APPROVE_REVIEWED_FORMATS', contentApprovalId: content.id, profiles });
    assert.throws(() => f.approvals.approve(f.p.id, { ...body(), profiles: [{ ...profiles[0], subjectHash: 'f'.repeat(64) }] }), hasCode('STALE_PROFILE'));
    assert.throws(() => f.approvals.approve(f.p.id, { ...body(), profiles: [profiles[0], profiles[0]] }), hasCode('DUPLICATE_PROFILE'));
    const approval = f.approvals.approve(f.p.id, body());
    assert.equal(approval.profiles.length, 2); assert.equal(approval.contentApprovalId, content.id);
    assert.equal(f.approvals.requireTechnical(f.p.id, f.version.id, profiles).profiles.length, 2);
    assert.throws(() => f.approvals.requireTechnical(f.p.id, f.version.id, [{ id: randomUUID(), subjectHash: technical.subjectHash }]), hasCode('FORMAT_APPROVAL_REQUIRED'));
    const changed = { ...technical, profile: { ...technical.profile, width: 1080 }, subjectHash: 'd'.repeat(64) };
    f.store.db.prepare('UPDATE approval_technical_previews SET json=? WHERE id=?').run(JSON.stringify(changed), technical.id);
    assert.throws(() => f.approvals.requireTechnical(f.p.id, f.version.id, profiles), hasCode('FORMAT_APPROVAL_REQUIRED'));
    assert.equal(f.approvals.records(f.p.id).at(-1)?.profiles.find(item => item.id === technical.id)?.profile.width, 720);
    f.store.db.prepare('UPDATE assets SET sha256=? WHERE id=?').run('c'.repeat(64), f.asset.id);
    assert.throws(() => f.approvals.require(f.p.id, f.version.id, 'CONTENT'), hasCode('APPROVAL_REQUIRED'));
  } finally { await f.close(); }
});

test('credits require explicit ceilings and a separate exact request permit; no silent allowance', async () => {
  const f = await fixture();
  try {
    f.approve(); const hash = hashJson({ text: 'TEST_FIXTURE', voice: 'fixture-only' });
    assert.equal(f.ledger.state(f.p.id).policy, null);
    assert.throws(() => f.permit(hash), hasCode('CREDIT_CEILING_REQUIRED'));
    f.policy();
    assert.throws(() => f.ledger.setMonthlyPolicy(f.p.id, { ceilingCredits: 100, expectedRevision: 0, action: 'AUTHORIZE_TEST_MONTHLY_CEILING' }), hasCode('STALE_CREDIT_POLICY'));
    assert.throws(() => f.permit(hash, 101), hasCode('PERMIT_EXCEEDS_CEILING'));
    const permit = f.permit(hash);
    assert.throws(() => f.ledger.prepare(f.p.id, f.reserve(permit.id, '1'.repeat(64))), hasCode('PERMIT_REQUEST_MISMATCH'));
    assert.throws(() => f.ledger.prepare(f.p.id, { ...f.reserve(permit.id, hash), actualCredits: 0 }), /Unrecognized key/);
    assert.throws(() => f.ledger.prepare(f.p.id, { ...f.reserve(permit.id, hash), estimatedCredits: 100 }), /Estimate exceeds/);
    assert.equal(f.ledger.reservations().length, 0);
    f.setClock('2026-09-28T12:00:00Z');
    assert.throws(() => f.ledger.prepare(f.p.id, f.reserve(permit.id, hash)), hasCode('PERMIT_EXPIRED'));
  } finally { await f.close(); }
});

test('plan operation review explains hold/time/claims without treating plan content as approval', () => {
  assert.match(operationReview({ id: 'hold', op: 'source.hold', version: 1, dependsOn: [], params: { clipId: 'pause', assetId: randomUUID(), atUs: 2e6, durationUs: 3e6 } }), /Hold source frame 2\.00s for 3\.00s/);
  assert.match(operationReview({ id: 'claim', op: 'text.title', version: 1, dependsOn: [], params: { startUs: 0, endUs: 2e6, content: { kind: 'FACT', claimId: 'fact-1' } } }), /requires separate verified claim approval/);
  assert.match(operationReview({ id: 'privacy', op: 'privacy.mask', version: 1, dependsOn: [], params: { policyId: 'privacy-1' } }), /plan cannot approve the policy/);
});

test('atomic reservation enforces per-permit and monthly bounds across projects and database connections', async () => {
  const f = await fixture(); let second: Store | undefined;
  try {
    f.approve(); f.policy();
    const hash = hashJson('first TEST request'), permit = f.permit(hash), body = f.reserve(permit.id, hash);
    const first = f.ledger.prepare(f.p.id, body);
    assert.deepEqual(f.ledger.prepare(f.p.id, body), first);
    assert.throws(() => f.ledger.prepare(f.p.id, { ...body, reservedCredits: 61 }), hasCode('RESERVATION_CONFLICT'));
    assert.throws(() => f.ledger.prepare(f.p.id, f.reserve(permit.id, hash)), hasCode('REQUEST_ALREADY_RESERVED'));
    second = new Store(f.root); const otherLedger = new CreditLedger(new ApprovalStore(second), () => new Date('2026-09-26T12:00:00Z'));
    const secondHash = hashJson('second TEST request'), secondPermit = f.permit(secondHash);
    assert.throws(() => otherLedger.prepare(f.p.id, f.reserve(secondPermit.id, secondHash, 50)), hasCode('MONTHLY_CEILING_EXCEEDED'));
    assert.throws(() => f.policy(59), hasCode('CEILING_BELOW_COMMITMENTS'));
    const otherProject = await project(f.store), otherApprovals = new ApprovalStore(f.store);
    const approval = otherApprovals.approve(otherProject.p.id, { ...f.planBody(), versionId: otherProject.version.id, planHash: otherProject.version.hash, expectedLatestVersionId: otherProject.version.id, expectedRevision: 0 });
    const otherPermit = f.ledger.createPermit(otherProject.p.id, { planApprovalId: approval.id, versionId: otherProject.version.id, planHash: otherProject.version.hash, expectedLatestVersionId: otherProject.version.id, requestHash: secondHash, limitCredits: 80, expiresAt: '2026-09-27T12:00:00Z', action: 'AUTHORIZE_TEST_CREDIT_PERMIT' });
    assert.throws(() => f.ledger.prepare(otherProject.p.id, f.reserve(otherPermit.id, secondHash, 50)), hasCode('MONTHLY_CEILING_EXCEEDED'));
    assert.throws(() => f.ledger.prepare(otherProject.p.id, f.reserve(permit.id, hash)), hasCode('PERMIT_NOT_FOUND'));
    assert.equal(f.ledger.state(f.p.id).encumberedCredits, 60);
    f.ledger.failBeforeSend(first.id);
    assert.throws(() => f.ledger.prepare(f.p.id, f.reserve(permit.id, hash)), hasCode('EXPLICIT_RETRY_REQUIRED'));
    const retry = f.ledger.prepare(f.p.id, f.reserve(permit.id, hash, 60, first.id));
    f.ledger.markSent(retry.id, retry.revision);
    f.ledger.settle(retry.id, { outcome: 'FAILED', actualCredits: 30, providerRequestId: 'test-known-failure', receiptHash: hashJson('TEST receipt') });
    assert.throws(() => f.ledger.prepare(f.p.id, f.reserve(permit.id, hash, 60, retry.id)), hasCode('PERMIT_EXHAUSTED'));
  } finally { second?.close(); await f.close(); }
});

test('two simultaneous worker processes cannot reserve past one monthly ceiling', { timeout: 20000 }, async () => {
  const f = await fixture(), children: ChildProcess[] = [], completions: Promise<void>[] = [];
  try {
    f.approve(); f.policy();
    const requests = ['worker-a', 'worker-b'].map(name => { const hash = hashJson(name), permit = f.permit(hash); return f.reserve(permit.id, hash, 70); });
    const script = `
      import {Store} from ${JSON.stringify(pathToFileURL(resolve('packages/core/store.ts')).href)};
      import {ApprovalStore} from ${JSON.stringify(pathToFileURL(resolve('packages/approvals/store.ts')).href)};
      import {CreditLedger} from ${JSON.stringify(pathToFileURL(resolve('packages/approvals/ledger.ts')).href)};
      const store=new Store(process.env.AVF_TEST_ROOT);
      const ledger=new CreditLedger(new ApprovalStore(store),()=>new Date('2026-09-26T12:00:00Z'));
      process.on('message', body=>{try { const result=ledger.prepare(process.env.AVF_TEST_PROJECT,body); process.send({state:result.state}); }
      catch(error) { process.send({code:error.code,message:error.message}); } finally { store.close(); process.disconnect(); }});
      process.send({ready:true});
    `;
    const workers: Array<{ child: ChildProcess; ready: Promise<void>; result: Promise<{ state?: string; code?: string }>; closed: Promise<void> }> = [];
    for (const _ of requests) {
      const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { cwd: process.cwd(), env: { ...process.env, AVF_TEST_ROOT: f.root, AVF_TEST_PROJECT: f.p.id }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true });
      children.push(child); let stderr = ''; child.stderr?.on('data', chunk => { stderr += String(chunk); });
      const closed = new Promise<void>((resolve, reject) => { child.once('error', reject); child.once('close', code => code === 0 ? resolve() : reject(new Error(`TEST worker exited ${code}: ${stderr}`))); });
      completions.push(closed); void closed.catch(() => {});
      const ready = new Promise<void>((resolve, reject) => { child.once('error', reject); child.on('message', message => { if ((message as { ready?: boolean }).ready) resolve(); }); void closed.catch(reject); });
      const result = new Promise<{ state?: string; code?: string }>((resolve, reject) => { child.once('error', reject); child.on('message', message => { if (!(message as { ready?: boolean }).ready) resolve(message as { state?: string; code?: string }); }); void closed.catch(reject); });
      void result.catch(() => {}); workers.push({ child, ready, result, closed });
      // App startup is exclusive; open workers sequentially, then race only the
      // budget check-and-reserve transaction under test.
      await ready;
    }
    workers.forEach((worker, index) => worker.child.send(requests[index]));
    const results = await Promise.all(workers.map(worker => worker.result));
    await Promise.all(workers.map(worker => worker.closed));
    assert.equal(results.filter(result => result.state === 'PREPARED').length, 1);
    assert.equal(results.filter(result => result.code === 'MONTHLY_CEILING_EXCEEDED').length, 1);
    assert.equal(f.ledger.state(f.p.id).encumberedCredits, 70);
  } finally { for (const child of children) if (child.exitCode === null) child.kill(); await Promise.allSettled(completions); await f.close(); }
});

test('sent/unknown requests keep credit holds through restart and refuse retry or client-style zero release', async () => {
  const f = await fixture();
  try {
    f.approve(); f.policy(); const hash = hashJson('uncertain TEST request'), permit = f.permit(hash);
    const prepared = f.ledger.prepare(f.p.id, f.reserve(permit.id, hash));
    assert.throws(() => f.ledger.markSent(prepared.id, 10), hasCode('STALE_RESERVATION'));
    const sent = f.ledger.markSent(prepared.id, 0); assert.equal(sent.state, 'SENT');
    assert.throws(() => f.ledger.markSent(prepared.id, 1), hasCode('REQUEST_ALREADY_SENT'));
    const restarted = new CreditLedger(new ApprovalStore(f.store), () => new Date('2026-09-26T12:00:00Z'));
    assert.equal(restarted.recoverInterrupted().length, 1);
    assert.equal(restarted.reservation(sent.id).state, 'UNKNOWN'); assert.equal(restarted.reservation(sent.id).actualCredits, null);
    assert.equal(restarted.state(f.p.id).encumberedCredits, 60);
    assert.throws(() => restarted.failBeforeSend(sent.id), hasCode('CANNOT_RELEASE_SENT_CREDITS'));
    assert.throws(() => restarted.prepare(f.p.id, f.reserve(permit.id, hash, 60, sent.id)), hasCode('REQUEST_ALREADY_RESERVED'));
    const receipt = { outcome: 'SUCCEEDED' as const, actualCredits: 42, providerRequestId: 'TEST-provider-request', receiptHash: hashJson('trusted TEST receipt') };
    const succeeded = restarted.settle(sent.id, receipt);
    assert.equal(succeeded.actualCredits, 42); assert.equal(succeeded.state, 'SUCCEEDED');
    assert.deepEqual(restarted.settle(sent.id, receipt), succeeded);
    assert.throws(() => restarted.settle(sent.id, { ...receipt, actualCredits: 0 }), hasCode('RECEIPT_CONFLICT'));
    assert.equal(restarted.state(f.p.id).encumberedCredits, 42);
  } finally { await f.close(); }
});

test('usage above the bound is recorded truthfully and freezes further preparation and sending', async () => {
  const f = await fixture();
  try {
    f.approve(); f.policy(200);
    const hash = hashJson('overrun TEST'), permit = f.permit(hash), first = f.ledger.prepare(f.p.id, f.reserve(permit.id, hash));
    const otherHash = hashJson('queued TEST'), otherPermit = f.permit(otherHash), waiting = f.ledger.prepare(f.p.id, f.reserve(otherPermit.id, otherHash));
    f.ledger.markSent(first.id, 0);
    const actual = f.ledger.settle(first.id, { outcome: 'SUCCEEDED', actualCredits: 120, providerRequestId: 'TEST-overrun', receiptHash: hashJson('120 actual TEST credits') });
    assert.equal(actual.actualCredits, 120); assert.equal(actual.overrun, true); assert.equal(f.ledger.state(f.p.id).encumberedCredits, 180);
    assert.throws(() => f.ledger.markSent(waiting.id, 0), hasCode('CREDIT_OVERRUN_REQUIRES_REVIEW'));
    const thirdHash = hashJson('third TEST'), thirdPermit = f.permit(thirdHash);
    assert.throws(() => f.ledger.prepare(f.p.id, f.reserve(thirdPermit.id, thirdHash)), hasCode('CREDIT_OVERRUN_REQUIRES_REVIEW'));
  } finally { await f.close(); }
});

test('unknown holds survive UTC rollover, unsent old-month work cannot send, and stale versions cannot spend', async () => {
  const f = await fixture();
  try {
    f.approve(); f.policy(); f.setClock('2026-09-30T23:59:59Z');
    const hash = hashJson('rollover TEST'), permit = f.permit(hash), first = f.ledger.prepare(f.p.id, f.reserve(permit.id, hash));
    const otherHash = hashJson('unsent TEST'), otherPermit = f.permit(otherHash), waiting = f.ledger.prepare(f.p.id, f.reserve(otherPermit.id, otherHash, 30));
    f.ledger.markSent(first.id, 0); f.ledger.markUnknown(first.id);
    f.setClock('2026-10-01T00:00:01Z'); assert.equal(f.ledger.state(f.p.id).encumberedCredits, 90);
    assert.throws(() => f.ledger.markSent(waiting.id, 0), hasCode('RESERVATION_MONTH_CHANGED'));
    f.ledger.failBeforeSend(waiting.id); assert.equal(f.ledger.state(f.p.id).encumberedCredits, 60);
    const next = f.ledger.prepare(f.p.id, f.reserve(otherPermit.id, otherHash, 30, waiting.id));
    f.store.addVersion(f.p.id, { ...f.version.plan, title: 'New proposal' });
    assert.throws(() => f.ledger.markSent(next.id, 0), hasCode('STALE_VERSION'));
    // Real usage can still be reconciled after the plan changes.
    f.ledger.settle(first.id, { outcome: 'FAILED', actualCredits: 5, providerRequestId: 'TEST-late-receipt', receiptHash: hashJson('known 5 TEST credits') });
    assert.equal(f.ledger.reservation(first.id).actualCredits, 5);
  } finally { await f.close(); }
});

test('local approval API enforces auth/CSRF, exact bodies and exposes no spend/receipt mutation endpoint', async () => {
  const root = await mkdtemp(join(tmpdir(), prefix));
  const { app, store } = await createApp({ dataRoot: root, worker: false });
  try {
    const { p, version } = await project(store), path = `/api/projects/${p.id}`;
    const host = '127.0.0.1:4317';
    assert.equal((await app.inject({ url: `${path}/approvals`, headers: { host } })).statusCode, 401);
    const session = await app.inject({ url: '/api/session', headers: { host } });
    const cookie = String(session.headers['set-cookie']).split(';')[0], headers = { host, cookie, 'x-csrf-token': session.json().csrfToken };
    const body = { scope: 'PLAN', action: 'APPROVE_EXACT_PLAN', versionId: version.id, planHash: version.hash, expectedLatestVersionId: version.id, expectedRevision: 0, requestId: randomUUID() };
    assert.equal((await app.inject({ method: 'POST', url: `${path}/approvals`, headers: { host, cookie }, payload: body })).statusCode, 403);
    assert.equal((await app.inject({ method: 'POST', url: `${path}/approvals`, headers, payload: { ...body, actorKind: 'OWNER' } })).statusCode, 400);
    const approved = await app.inject({ method: 'POST', url: `${path}/approvals`, headers, payload: body });
    assert.equal(approved.statusCode, 200); assert.equal(approved.json().actorKind, 'TEST');
    assert.equal((await app.inject({ url: `${path}/approvals`, headers })).json().records.length, 1);
    assert.equal((await app.inject({ method: 'POST', url: `${path}/credit-reservations/${randomUUID()}/settle`, headers, payload: { actualCredits: 0 } })).statusCode, 404);
    assert.equal((await app.inject({ method: 'POST', url: `${path}/credit-reservations/${randomUUID()}/send`, headers, payload: {} })).statusCode, 404);
    assert.equal((await app.inject({ url: `${path}/credits`, headers })).json().generationEnabled, false);
    assert.equal(store.db.prepare('SELECT version FROM schema_migrations WHERE version=8').get()?.version, 8);
  } finally { await app.close(); await remove(root); }
});
