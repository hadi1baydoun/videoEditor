import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {conservativeCandidates, coverage, overviewSamples, pixelRegion, recordDelivery, recordInspection, validateNumericClaim, validatePrivacyPolicy, validateRegion, validateSampling, windowSamples, type EvidenceManifest, type FrameArtifact, type NumericFact, type PrivacyPolicy, type Region, type SourceDescription} from '../packages/understanding/logic.js';
import {approvedMaskFilters, extractEvidence, extractPts} from '../packages/understanding/extract.js';

const hash = 'a'.repeat(64);
const region: Region = {space: 'source_normalized', transformVersion: '1', x: 0.101, y: 0.201, w: 0.1, h: 0.1};
const source: SourceDescription = {id: 'fixture-source', sha256: hash, path: 'unused', durationUs: 6_000_000, startTimeUs: 0, width: 640, height: 360, timebase: {num: 1, den: 15360}, fps: {num: 30, den: 1}, hasAudio: false, evidenceClass: 'TEST_FIXTURE'};
const privacy: PrivacyPolicy = {id: 'test-privacy', version: 1, sourceSha256: hash, approvalId: 'test-approval', actorKind: 'TEST', masks: [{id: 'protected-field', startUs: 0, endUs: 6_000_000, rect: region}], reviewRequired: true};
const frame: FrameArtifact = {id: 'frame-1', kind: 'FRAME', sha256: hash, bytes: 1024, width: 640, height: 360, parentId: null, requestedTimeUs: 1_000_000, sourceTimeUs: 1_000_000, ptsTicks: '15360', maskIds: ['protected-field'], crop: null, delivery: 'LOCAL_ONLY', inspection: 'NOT_INSPECTED'};
function manifest(): EvidenceManifest {
  const {path: _privatePath, ...metadata} = source;
  return {schemaVersion: '1.0', id: 'fixture-manifest', createdAtUtc: '2026-09-26T00:00:00Z', evidenceClass: 'TEST_FIXTURE', source: metadata, privacyPolicyId: privacy.id, privacyPolicyVersion: 1, privacyApprovalStatus: 'APPROVED', privacyReviewRequired: true, artifacts: [{...frame}], deliveries: [], inspections: [], coverage: coverage(source.durationUs, [frame])};
}

test('privacy rectangles round outward to cover fractional edge pixels', () => {
  assert.deepEqual(pixelRegion(region, 640, 360), {x: 64, y: 72, w: 65, h: 37});
  assert.throws(() => validateRegion({...region, x: 0.95}), /exceeds/);
  assert.throws(() => validateRegion({...region, w: Number.NaN}), /exceeds/);
});
test('privacy policy is bound to the exact immutable source and actor class', () => {
  assert.equal(validatePrivacyPolicy(privacy, source), privacy);
  assert.throws(() => validatePrivacyPolicy({...privacy, sourceSha256: 'b'.repeat(64)}, source), /exact source/);
  assert.throws(() => validatePrivacyPolicy(privacy, {...source, evidenceClass: 'REAL_OWNER_MEDIA'}), /test actor/);
});
test('local preview mode cannot forge approval or be used for egress', () => {
  const local = {...privacy, actorKind: 'LOCAL_SYSTEM' as const, approvalId: null, masks: []};
  assert.equal(validatePrivacyPolicy(local, {...source, evidenceClass: 'REAL_OWNER_MEDIA'}, 'LOCAL_PREVIEW'), local);
  assert.throws(() => validatePrivacyPolicy(local, source), /approval/);
  assert.throws(() => validatePrivacyPolicy({...local, reviewRequired: false}, source, 'LOCAL_PREVIEW'), /mandatory privacy review/);
  assert.throws(() => recordDelivery({...manifest(), privacyApprovalStatus: 'PENDING'}, {id: 'attempt', artifactId: frame.id, artifactSha256: hash, deliveredAtUtc: '2026-09-26T01:00:00Z', transportedAs: 'IMAGE_CONTENT', providerRequestId: 'unused', providerCapabilityObservationId: 'unused'}, {id: 'even-an-existing-consent', sourceSha256: hash, privacyPolicyId: privacy.id, privacyPolicyVersion: 1, reviewedArtifactHashes: [hash]}), /cannot be delivered externally/);
});
test('overview and window requests remain bounded, ordered, and half-open', () => {
  assert.equal(overviewSamples(30 * 60 * 1e6).length, 12);
  assert.deepEqual(windowSamples({startUs: 0, endUs: 2_000_000}, source.durationUs, 500_000).map(s => s.timeUs), [0, 500_000, 1_000_000, 1_500_000]);
  assert.throws(() => windowSamples({startUs: 0, endUs: 6_000_000}, source.durationUs, 1000), /budget/);
  assert.throws(() => validateSampling([{timeUs: source.durationUs}], source), /within/);
  assert.throws(() => validateSampling([{timeUs: 0}, {timeUs: 0}], source), /unique/);
});
test('sampling and image delivery do not become visual inspection', () => {
  const before = manifest();
  assert.deepEqual(before.coverage.uninspectedSpans, [{startUs: 0, endUs: 6_000_000}]);
  const delivered = recordDelivery(before, {id: 'test-delivery', providerRequestId: 'fixture-native-request', providerCapabilityObservationId: 'fixture-transport-proof', artifactId: frame.id, artifactSha256: frame.sha256, transportedAs: 'IMAGE_CONTENT', deliveredAtUtc: '2026-09-26T01:00:00Z'}, {id: 'test-consent', sourceSha256: hash, privacyPolicyId: privacy.id, privacyPolicyVersion: 1, reviewedArtifactHashes: [hash]});
  assert.equal(delivered.artifacts[0].delivery, 'DELIVERED');
  assert.equal(delivered.artifacts[0].inspection, 'NOT_INSPECTED');
  assert.deepEqual(delivered.coverage, before.coverage);
});
test('provider inspection requires prior actual-image transport receipt', () => {
  assert.throws(() => recordInspection(manifest(), {id: 'inspection', artifactId: frame.id, artifactSha256: hash, actorKind: 'VISION_PROVIDER', observationRef: 'fixture-response', readable: true, inspectedAtUtc: '2026-09-26T02:00:00Z'}), /not been delivered/);
});
test('stale privacy version and missing required image review deny egress receipt', () => {
  const receipt = {id: 'test-delivery', providerRequestId: 'fixture-native-request', providerCapabilityObservationId: 'fixture-proof', artifactId: frame.id, artifactSha256: frame.sha256, transportedAs: 'IMAGE_CONTENT' as const, deliveredAtUtc: '2026-09-26T01:00:00Z'};
  assert.throws(() => recordDelivery(manifest(), receipt, {id: 'test-consent', sourceSha256: hash, privacyPolicyId: privacy.id, privacyPolicyVersion: 0, reviewedArtifactHashes: [hash]}), /consent/);
  assert.throws(() => recordDelivery(manifest(), receipt, {id: 'test-consent', sourceSha256: hash, privacyPolicyId: privacy.id, privacyPolicyVersion: 1, reviewedArtifactHashes: []}), /review/);
});
test('inspected crop does not turn its parent frame or video interval into watched footage', () => {
  const m = manifest();
  m.artifacts.push({...frame, id: 'crop', kind: 'CROP', parentId: frame.id, crop: region});
  const result = recordInspection(m, {id: 'inspection', artifactId: 'crop', artifactSha256: hash, actorKind: 'TEST', observationRef: 'fixture-eye-check', readable: true, inspectedAtUtc: '2026-09-26T02:00:00Z'});
  assert.deepEqual(result.coverage.inspectedFrameTimesUs, []);
  assert.deepEqual(result.coverage.uninspectedSpans, [{startUs: 0, endUs: 6_000_000}]);
});
test('only exact inspected frame points leave the uninspected ledger', () => {
  const result = recordInspection(manifest(), {id: 'inspection', artifactId: frame.id, artifactSha256: hash, actorKind: 'TEST', observationRef: 'fixture-eye-check', readable: true, inspectedAtUtc: '2026-09-26T02:00:00Z'});
  assert.deepEqual(result.coverage.inspectedFrameTimesUs, [1_000_000]);
  assert.deepEqual(result.coverage.uninspectedSpans, [{startUs: 0, endUs: 1_000_000}, {startUs: 1_000_001, endUs: 6_000_000}]);
});
const fact: NumericFact = {id: 'fact-1', kind: 'IMAGE_OBSERVATION', evidenceClass: 'TEST_FIXTURE', subjectKey: 'synthetic-value', value: '23.00', unit: '%', scope: 'synthetic scope only', sourceSha256: hash, artifactSha256: hash, status: 'READABLE', inspectionRecordId: 'fixture-inspection'};
const claim = {id: 'claim-1', evidenceClass: 'TEST_FIXTURE' as const, text: 'Synthetic value: 23%', subjectKey: 'synthetic-value', value: '23', unit: '%', scope: 'synthetic scope only', evidenceIds: ['fact-1']};
test('numeric claims require matching readable values, units, scope, and provenance', () => {
  assert.equal(validateNumericClaim(claim, [fact]).status, 'SUPPORTED_BY_RECORDED_FACTS');
  for (const changed of [{...fact, status: 'UNREADABLE' as const}, {...fact, status: 'NOT_INSPECTED' as const}, {...fact, value: null}, {...fact, unit: 'USD'}, {...fact, inspectionRecordId: null}]) assert.equal(validateNumericClaim(claim, [changed]).status, 'BLOCKED');
});
test('a click cannot establish successful results or a numeric claim', () => {
  const result = validateNumericClaim(claim, [{...fact, kind: 'CAPTURE_EVENT'}]);
  assert.ok(result.reasons.includes('CLICK_IS_NOT_OUTCOME'));
});
test('contradictions cannot be omitted from the claimed evidence list', () => {
  const result = validateNumericClaim(claim, [fact, {...fact, id: 'contradiction', kind: 'STRUCTURED_RESULT', value: '12', sourceSha256: 'b'.repeat(64)}]);
  assert.ok(result.reasons.includes('CONTRADICTORY_EVIDENCE'));
});
test('matching structured value cannot authorize a different number inside narration', () => {
  assert.ok(validateNumericClaim({...claim, text: 'Synthetic value: 99%'}, [fact]).reasons.includes('TEXT_VALUE_MISMATCH'));
});
test('fixture observations cannot support a real owner-media claim', () => {
  assert.ok(validateNumericClaim({...claim, evidenceClass: 'REAL_OWNER_MEDIA'}, [fact]).reasons.includes('EVIDENCE_CLASS_MISMATCH'));
});
test('silent footage and static reading only nominate review candidates', () => {
  const result = conservativeCandidates(source.durationUs, {hasAudio: false, staticSpans: [{startUs: 0, endUs: 6_000_000}], sceneTimesUs: [3_000_000]});
  assert.equal(result.length, 3);
  assert.ok(result.every(c => c.action === 'REVIEW_ONLY' && c.classification === 'HEURISTIC'));
  assert.equal(result.find(c => c.kind === 'SILENCE')?.endUs, source.durationUs);
});
test('mask filters use actual absolute source PTS and literal numeric pixel regions', () => {
  const filter = approvedMaskFilters({...source, startTimeUs: 2_000_000}, privacy)[0];
  assert.match(filter, /^drawbox=x=64:y=72:w=65:h=37:color=black:t=fill:/);
  assert.match(filter, /gte\(t,2\.000000\)\*lt\(t,8\.000000\)/);
});
test('frame timestamps use exact source ticks and start offset, never the requested seek alone', () => {
  const pts = extractPts('[showinfo] n:   0 pts: 46080 pts_time:3 duration:512', {...source, startTimeUs: 2_000_000});
  assert.deepEqual(pts, {ticks: '46080', timeUs: 1_000_000});
  assert.throws(() => extractPts('no actual PTS available', source), /did not report/);
});
test('immutable-source hash mismatch fails before launching media tools', async () => {
  const evidenceRoot = path.join(process.cwd(), 'evidence/local');
  await mkdir(evidenceRoot, {recursive: true});
  const managedRoot = await mkdtemp(path.join(evidenceRoot, 'understanding-test-'));
  await mkdir(path.join(managedRoot, 'assets')); const file = path.join(managedRoot, 'assets', 'synthetic.bin');
  await writeFile(file, 'TEST_FIXTURE deliberately not a video');
  let calls = 0;
  await assert.rejects(extractEvidence({managedRoot, source: {...source, path: file}, privacy, requests: [{timeUs: 0}], executables: {ffmpeg: 'unused', ffprobe: 'unused'}, runner: async () => {calls++; throw new Error('must not run');}}), /Source changed/);
  assert.equal(calls, 0);
});
test('outside-root source path is rejected even when its content hash matches', async () => {
  const evidenceRoot = path.join(process.cwd(), 'evidence/local');
  const managedRoot = await mkdtemp(path.join(evidenceRoot, 'understanding-test-'));
  await mkdir(path.join(managedRoot, 'assets')); const file = path.join(managedRoot, 'outside-assets.bin');
  const content = 'TEST_FIXTURE not inside managed assets'; await writeFile(file, content);
  const sha = createHash('sha256').update(content).digest('hex');
  await assert.rejects(extractEvidence({managedRoot, source: {...source, path: file, sha256: sha}, privacy: {...privacy, sourceSha256: sha}, requests: [{timeUs: 0}], executables: {ffmpeg: 'unused', ffprobe: 'unused'}}), /immutable assets root/);
});
