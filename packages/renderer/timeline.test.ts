import assert from 'node:assert/strict';
import test from 'node:test';
import {compileTimeline, mapOutputFrame, outputFrameToSources, TimelineError} from '../timeline/compile.js';
import {operationRegistry} from '../timeline/registry.js';
import {timelinePlanSchema, type TimelinePlan} from '../timeline/schemas.js';
import type {CompileContext} from '../timeline/types.js';
import {clipViewport} from './visual-state.js';

const assetId = '18c5e808-5fcf-437b-957c-ddc8c54fe508';
const source = {id: assetId, sha256: 'a'.repeat(64), durationUs: 6_000_000, width: 640, height: 360};
// This field order is the persisted output of the original core editPlan schema.
const plan: TimelinePlan = {schemaVersion: '1.0', evidenceClass: 'TEST_FIXTURE', projectId: 'daefc8ad-1347-4054-9ebf-8ce53c0b759f', title: 'Synthetic operation test', segments: [{assetId, inUs: 0, outUs: 3_000_000, rate: 1}], highlights: [], width: 1280, height: 720, fps: 30};
const rect = {space: 'source_normalized' as const, transformVersion: '1' as const, x: 0.35, y: 0.3, w: 0.3, h: 0.4};
const op = (id: string, operation: string, params: object, dependsOn: string[] = []) => ({id, op: operation, version: 1, params, dependsOn});
const error = (code: string) => (failure: unknown) => failure instanceof TimelineError && failure.code === code;

test('old plans preserve parsed JSON and hashes without injected operations', () => {
  assert.equal(JSON.stringify(timelinePlanSchema.parse(plan)), JSON.stringify(plan));
  const value = compileTimeline(plan, [source]);
  assert.equal(value.durationInFrames, 90); assert.equal(value.map[0].clipId, 'segment-0');
  assert.equal(value.manifest.semanticHash, compileTimeline(plan, [source]).manifest.semanticHash);
});
test('unknown operations, code fields, unversioned coordinates and outside intervals fail closed', () => {
  assert.throws(() => compileTimeline({...plan, operations: [op('bad', 'execute.shell', {command: 'anything'})]}, [source]), error('UNSUPPORTED_OPERATION'));
  assert.throws(() => compileTimeline({...plan, operations: [{...op('bad', 'text.title', {startUs: 0, endUs: 1_000_000, content: {kind: 'CREATIVE', text: 'Hello'}}), script: 'anything'}]}, [source]), error('INVALID_PLAN'));
  assert.throws(() => compileTimeline({...plan, operations: [op('bad', 'visual.reframe', {assetId, startUs: 0, endUs: 1_000_000, rect: {x: 0, y: 0, w: 1, h: 1}})]}, [source]), error('INVALID_PLAN'));
  assert.throws(() => compileTimeline({...plan, segments: [{assetId, inUs: 0, outUs: 7_000_000, rate: 1}]}, [source]), error('INVALID_SOURCE_RANGE'));
});
test('dependency graph rejects cycles, missing IDs and undeclared source producers', () => {
  const text = {startUs: 0, endUs: 1_000_000, content: {kind: 'CREATIVE', text: 'Inspect'}};
  assert.throws(() => compileTimeline({...plan, operations: [op('a', 'text.title', text, ['b']), op('b', 'text.title', text, ['a'])]}, [source]), error('DEPENDENCY_CYCLE'));
  assert.throws(() => compileTimeline({...plan, operations: [op('a', 'text.title', text, ['missing'])]}, [source]), error('INVALID_DEPENDENCY'));
  assert.throws(() => compileTimeline({...plan, operations: [op('trim', 'source.trim', {clipId: 'cut', assetId, inUs: 0, outUs: 1_000_000}), op('order', 'source.concat', {clipIds: ['cut']})]}, [source]), error('INVALID_DEPENDENCY'));
});
test('split, rational speed, explicit hold and concat preserve source clocks', () => {
  const value = compileTimeline({...plan, operations: [
    op('split', 'source.split', {inputClipId: 'segment-0', atUs: 1_000_000, leftClipId: 'left', rightClipId: 'right'}),
    op('speed', 'source.speed', {inputClipId: 'right', clipId: 'fast', rate: {num: 3, den: 2}}, ['split']),
    op('hold', 'source.hold', {clipId: 'pause', assetId, atUs: 2_500_000, durationUs: 1_000_000}),
    op('concat', 'source.concat', {clipIds: ['left', 'fast', 'pause']}, ['speed', 'hold']),
  ]}, [source]);
  assert.equal(value.durationInFrames, 100); assert.deepEqual(value.map[1].exactRate, {num: '3', den: '2'});
  assert.equal(mapOutputFrame(value, 50)[0].sourceTimeUs, 2_000_000);
  assert.equal(mapOutputFrame(value, 75)[0].sourceTimeUs, 2_500_000);
  assert.equal(mapOutputFrame(value, 99)[0].kind, 'HOLD');
  assert.throws(() => mapOutputFrame(value, 100), error('INVALID_OUTPUT_FRAME'));
});
test('transition overlap maps a master frame to both contributing clips', () => {
  const value = compileTimeline({...plan, segments: [{assetId, inUs: 0, outUs: 2_000_000, rate: 1}, {assetId, inUs: 3_000_000, outUs: 5_000_000, rate: 1}], operations: [op('fade', 'transition.fade', {afterClipId: 'segment-0', durationUs: 500_000})]}, [source]);
  assert.equal(value.durationInFrames, 105); assert.equal(mapOutputFrame(value, 50).length, 2);
  assert.deepEqual(outputFrameToSources(value.map, 50), mapOutputFrame(value, 50));
  assert.equal(value.transitions[0].startFrame, 45);
  assert.throws(() => compileTimeline({...plan, operations: [op('bad', 'transition.fade', {afterClipId: 'segment-0', durationUs: 1_000_000})]}, [source]), error('INVALID_TRANSITION'));
});
test('privacy cannot be approved by a plan or fixture actor on real media', () => {
  const value = {...plan, operations: [op('mask', 'privacy.mask', {policyId: 'approved-policy'})]};
  assert.throws(() => compileTimeline(value, [source]), error('STALE_APPROVAL'));
  const context: CompileContext = {privacyPolicies: [{id: 'approved-policy', version: 1, sourceId: assetId, sourceSha256: source.sha256, approvalId: 'explicit-test-approval', actorKind: 'TEST', masks: [{id: 'panel', startUs: 0, endUs: 6_000_000, rect}]}]};
  assert.equal(compileTimeline(value, [source], context).privacyPolicies.length, 1);
  assert.equal(compileTimeline(plan, [source], context).privacyPolicies.length, 1, 'omitting the mask operation cannot remove a trusted policy');
  assert.throws(() => compileTimeline({...value, evidenceClass: 'REAL_OWNER_MEDIA'}, [source], context), error('STALE_APPROVAL'));
  assert.throws(() => compileTimeline(value, [source], {privacyPolicies: [{...context.privacyPolicies![0], sourceSha256: 'b'.repeat(64)}]}), error('STALE_APPROVAL'));
});
test('factual text requires validated approved data and rejects contradictory figures', () => {
  const value = {...plan, operations: [op('fact', 'text.lower_third', {startUs: 0, endUs: 2_000_000, content: {kind: 'FACT', claimId: 'claim'}})]};
  assert.throws(() => compileTimeline(value, [source]), error('MISSING_EVIDENCE'));
  assert.throws(() => compileTimeline({...plan, operations: [op('bad', 'text.title', {startUs: 0, endUs: 2_000_000, content: {kind: 'CREATIVE', text: 'Return 99%'}})]}, [source]), error('MISSING_EVIDENCE'));
  const fact = {id: 'fact', kind: 'STRUCTURED_RESULT' as const, evidenceClass: 'TEST_FIXTURE' as const, subjectKey: 'count', value: '12', unit: 'items', scope: 'synthetic set', sourceSha256: source.sha256, artifactSha256: 'c'.repeat(64), status: 'READABLE' as const, inspectionRecordId: 'test-inspection'};
  const context: CompileContext = {claims: [{claim: {id: 'claim', evidenceClass: 'TEST_FIXTURE', text: '12 items', subjectKey: 'count', value: '12', unit: 'items', scope: 'synthetic set', evidenceIds: ['fact']}, facts: [fact], approvalId: 'test-approval', actorKind: 'TEST'}]};
  assert.equal(compileTimeline(value, [source], context).effects[0].text, '12 items');
  context.claims![0].facts.push({...fact, id: 'conflict', value: '13'});
  assert.throws(() => compileTimeline(value, [source], context), error('MISSING_EVIDENCE'));
});
test('overlapping camera or text lanes and absent displayed targets are rejected', () => {
  const common = {assetId, startUs: 0, endUs: 2_000_000, rect: {...rect, x: 0, y: 0, w: 1, h: 1}};
  assert.throws(() => compileTimeline({...plan, operations: [op('a', 'visual.reframe', common), op('b', 'visual.reframe', common)]}, [source]), error('AMBIGUOUS_CAMERA'));
  const text = {startUs: 0, endUs: 1_000_000, content: {kind: 'CREATIVE', text: 'Inspect'}};
  // Step labels (text.chapter) share the top lane with the title, not the lower lane with the CTA.
  assert.throws(() => compileTimeline({...plan, operations: [op('a', 'text.cta', text), op('b', 'text.lower_third', text)]}, [source]), error('LAYOUT_OVERFLOW'));
  assert.throws(() => compileTimeline({...plan, operations: [op('a', 'text.title', text), op('b', 'text.chapter', text)]}, [source]), error('LAYOUT_OVERFLOW'));
  assert.doesNotThrow(() => compileTimeline({...plan, operations: [op('a', 'text.cta', text), op('b', 'text.chapter', text)]}, [source]));
  assert.throws(() => compileTimeline({...plan, operations: [op('a', 'text.title', text), op('b', 'text.title', text)]}, [source]), error('LAYOUT_OVERFLOW'));
  const inset = {assetId, startUs: 0, endUs: 1_000_000, rect: {x: 0.7, y: 0.2, w: 0.2, h: 0.2}};
  assert.throws(() => compileTimeline({...plan, operations: [op('a', 'layout.inset', inset), op('b', 'layout.inset', inset)]}, [source]), error('LAYOUT_OVERFLOW'));
});
test('discarded intermediate inputs remain in operation provenance hashes', () => {
  const extra = {...source, id: '9a6f06ee-5edd-408d-99d2-b69962c27526', sha256: 'b'.repeat(64)};
  const input = {...plan, operations: [op('unused', 'source.trim', {assetId: extra.id, clipId: 'unused', inUs: 0, outUs: 1_000_000}), op('order', 'source.concat', {clipIds: ['segment-0']})]};
  const first = compileTimeline(input, [source, extra]); const second = compileTimeline(input, [source, {...extra, sha256: 'c'.repeat(64)}]);
  assert.notEqual(first.manifest.operationHashes.unused, second.manifest.operationHashes.unused);
  assert.notEqual(first.manifest.semanticHash, second.manifest.semanticHash);
  assert.deepEqual(first.usedAssetIds, [source.id]);
});
test('upstream parameter changes invalidate dependent operation hashes', () => {
  const operations = [op('trim', 'source.trim', {assetId, clipId: 'trimmed', inUs: 0, outUs: 1_000_000}), op('speed', 'source.speed', {inputClipId: 'trimmed', clipId: 'fast', rate: {num: 2, den: 1}}, ['trim']), op('order', 'source.concat', {clipIds: ['fast']}, ['speed'])];
  const first = compileTimeline({...plan, operations}, [source]);
  operations[0].params = {assetId, clipId: 'trimmed', inUs: 0, outUs: 2_000_000};
  const second = compileTimeline({...plan, operations}, [source]);
  assert.notEqual(first.manifest.operationHashes.speed, second.manifest.operationHashes.speed);
  assert.notEqual(first.manifest.operationHashes.order, second.manifest.operationHashes.order);
});
test('bounded frame arithmetic covers source interval and rate combinations', () => {
  for (let length = 1; length <= 120; length++) for (const rate of [0.25, 0.5, 1, 1.5, 2, 4]) {
    const endUs = Math.round(length * 1e6 / 30);
    if (Math.round(endUs / 1e6 / rate * 30) < 1) continue;
    const value = compileTimeline({...plan, segments: [{assetId, inUs: 0, outUs: endUs, rate}]}, [source]);
    assert.equal(value.durationInFrames, Math.round(endUs / 1e6 / rate * 30));
    for (const frame of [0, value.durationInFrames - 1]) assert.ok(mapOutputFrame(value, frame)[0].sourceTimeUs < endUs);
  }
});
test('camera geometry remains bounded and unsupported catalog functions are honest', () => {
  const value = compileTimeline({...plan, operations: [op('zoom', 'visual.zoom', {assetId, startUs: 0, endUs: 3_000_000, rect, fromScale: 1, toScale: 3})]}, [source]);
  for (let frame = 0; frame < 90; frame++) {const state = clipViewport(assetId, source, frame, 1280, 720, value.effects); assert.ok(state.crop.x >= 0 && state.crop.y >= 0 && state.crop.x + state.crop.w <= 1.0000001 && state.crop.y + state.crop.h <= 1.0000001); assert.ok(state.box.x >= 0 && state.box.y >= 0 && state.box.x + state.box.width <= 1280 && state.box.y + state.box.height <= 720);}
  const registry = operationRegistry(); assert.ok(registry.operations.some(op => op.name === 'source.hold' && op.schema)); assert.ok(registry.unsupported.some(op => op.name === 'privacy.auto_track'));
});

test('callout copy is bounded at compile time so an overlong label is repaired before any render', () => {
  const callout = (text: string) => op('c', 'visual.callout', {assetId, startUs: 0, endUs: 1_000_000, rect, color: 'mint', content: {kind: 'CREATIVE', text}});
  // The live GLM revision's label (59 characters) must compile and fit the renderer bound.
  assert.doesNotThrow(() => compileTimeline({...plan, operations: [callout('Every sample stays pending while context is still required.')]}, [source]));
  assert.throws(() => compileTimeline({...plan, operations: [callout('Every sample stays pending while more context is still being required.')]}, [source]), error('LAYOUT_OVERFLOW'));
  assert.throws(() => compileTimeline({...plan, operations: [callout('Supercalifragilisticexpialidocious')]}, [source]), error('LAYOUT_OVERFLOW'));
});
