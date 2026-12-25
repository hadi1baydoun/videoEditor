import assert from 'node:assert/strict';
import {DRAFT_RENDER_SCALE} from './types.js';
import test from 'node:test';
import {createHash, randomUUID} from 'node:crypto';
import {copyFile, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {compileTimeline, mapOutputFrame, TimelineError} from '../timeline/compile.js';
import {applyApprovedProduction} from '../timeline/production.js';
import type {ApprovedProduction, CompileContext, TimelineSource, TrustedCaptionTrack} from '../timeline/types.js';
import type {TimelinePlan, Region} from '../timeline/schemas.js';
import {segmentMeasuredAlignment, translateCueGroups} from '../audio/captions.js';
import {subtitleSidecars} from '../delivery/subtitles.js';
import {maskRegionAt, clipViewport} from './visual-state.js';

/** Made locally by the media smoke run; tests that need it are skipped on a fresh clone. */
const FIXTURE_VIDEO = 'evidence/local/media-remotion-source-01fbb9536cd7374714287dd28773116e2fbe88e356b3d41e19693d79cd10068c.mp4';
const assetId = '18c5e808-5fcf-437b-957c-ddc8c54fe508';
const source: TimelineSource = {id: assetId, sha256: 'a'.repeat(64), durationUs: 6e6, width: 640, height: 360};
const region = (x = 0, y = 0, w = 1, h = 1): Region => ({space: 'source_normalized', transformVersion: '1', x, y, w, h});
const plan: TimelinePlan = {schemaVersion: '1.0', projectId: randomUUID(), evidenceClass: 'TEST_FIXTURE', title: 'Synthetic catalog demonstration', segments: [{assetId, inUs: 0, outUs: 6e6, rate: 1}], highlights: [], width: 1280, height: 720, fps: 30};
const error = (code: string) => (reason: unknown) => reason instanceof TimelineError && reason.code === code;
function context(s = source): CompileContext {
  const claims = [12, 18].map((value, index) => ({claim: {id: `claim-${index}`, evidenceClass: 'TEST_FIXTURE' as const, text: `${value} items`, subjectKey: `sample-${index}`, value: String(value), unit: 'items', scope: 'synthetic set', evidenceIds: [`fact-${index}`]}, facts: [{id: `fact-${index}`, kind: 'STRUCTURED_RESULT' as const, evidenceClass: 'TEST_FIXTURE' as const, subjectKey: `sample-${index}`, value: String(value), unit: 'items', scope: 'synthetic set', sourceSha256: s.sha256, artifactSha256: 'b'.repeat(64), status: 'READABLE' as const, inspectionRecordId: 'TEST-inspection'}], approvalId: 'TEST-facts', actorKind: 'TEST' as const}));
  return {claims, series: [{id: 'series', approvalId: 'TEST-series', actorKind: 'TEST', evidenceClass: 'TEST_FIXTURE', label: 'Measured samples', unit: 'items', scope: 'synthetic set', sourceLabel: 'Synthetic records', sourceHashes: [s.sha256], artifactSha256: 'b'.repeat(64), inspectionRecordId: 'TEST-inspection', points: claims.map((claim, index) => ({label: index ? 'Later' : 'Earlier', value: claim.claim.value, claimId: claim.claim.id}))}], privacyPolicies: [{id: 'privacy', version: 1, sourceId: s.id, sourceSha256: s.sha256, approvalId: 'TEST-privacy', actorKind: 'TEST', masks: [{id: 'opaque', startUs: 0, endUs: 6e6, rect: region(0.35, 0.3, 0.3, 0.4)}, {id: 'moving', startUs: 0, endUs: 6e6, rect: region(0.02, 0.1, 0.3, 0.3), mode: 'BLUR', blurRadiusPx: 24, keyframes: [{sourceTimeUs: 0, rect: region(0.02, 0.1, 0.15, 0.15)}, {sourceTimeUs: 6e6, rect: region(0.17, 0.25, 0.15, 0.15)}]}]}]};
}
function caption(audioAssetId: string = randomUUID(), audioSha256: string = 'c'.repeat(64)): TrustedCaptionTrack {
  const text = 'Inspect chart.', chars = Array.from(text);
  const track = segmentMeasuredAlignment({schemaVersion: '1.0', audioId: audioAssetId, audioSha256, audioDurationUs: 2e6, originalText: text, normalizedText: text, displayText: text, alignment: {characters: chars, characterStartTimesSeconds: chars.map((_, i) => i * 0.1), characterEndTimesSeconds: chars.map((_, i) => (i + 1) * 0.1)}, provenance: {kind: 'TEST_FIXTURE', receiptId: 'TEST-timing', audioSha256, measuredAt: new Date().toISOString()}});
  return {id: track.id, approvalId: 'TEST-captions', actorKind: 'TEST', evidenceClass: 'TEST_FIXTURE', track, audioAssetId, audioSha256, audioDurationUs: 2e6, claimIds: [], shapingReviewed: false};
}
function production(compiled: ReturnType<typeof compileTimeline>, c: TrustedCaptionTrack): ApprovedProduction {return {schemaVersion: '1.0', versionId: randomUUID(), planHash: createHash('sha256').update(JSON.stringify(compiled.plan)).digest('hex'), productionHash: 'd'.repeat(64), approvalId: 'TEST-production', actorKind: 'TEST', evidenceClass: 'TEST_FIXTURE', audioTracks: [{assetId: c.audioAssetId, sha256: c.audioSha256, startUs: 1e6, endUs: 3e6, durationUs: 2e6}], captionTracks: [{startUs: 1e6, caption: c}]};}

test('split sources replace hidden base contributors and preserve fixed source clocks', () => {
  const p = {...plan, operations: [{id: 'split', op: 'layout.split', version: 1, dependsOn: [], params: {startUs: 1e6, endUs: 2e6, panels: [{clipId: 'segment-0', rect: region(), box: {x: 0.02, y: 0.2, w: 0.46, h: 0.5}}, {clipId: 'segment-0', rect: region(0.3, 0.3, 0.4, 0.4), box: {x: 0.52, y: 0.2, w: 0.46, h: 0.5}}]}}]};
  const compiled = compileTimeline(p, [source], context());
  assert.equal(mapOutputFrame(compiled, 20).length, 1);
  const split = mapOutputFrame(compiled, 45); assert.equal(split.length, 2); assert.ok(split.every(c => c.sourceTimeUs === 500_000 && c.operationIds.includes('split')));
  assert.equal(mapOutputFrame(compiled, 60).length, 1);
});
test('charts and metrics require approved matching data; privacy paths stay inside evidence bounds', () => {
  const p = {...plan, operations: [{id: 'chart', op: 'chart.series', version: 1, dependsOn: [], params: {startUs: 0, endUs: 2e6, seriesId: 'series', style: 'bar', rect: {x: 0.1, y: 0.2, w: 0.8, h: 0.5}}}]};
  assert.equal(compileTimeline(p, [source], context()).effects[0].series![0].points[1].value, '18');
  assert.throws(() => compileTimeline(p, [source]), error('MISSING_EVIDENCE'));
  const wrong = context(); wrong.series![0].points[0].value = '99'; assert.throws(() => compileTimeline(p, [source], wrong), error('MISSING_EVIDENCE'));
  const mask = context().privacyPolicies![0].masks[1], expanded = maskRegionAt(mask, 3e6, 100_000);
  assert.ok(expanded.x < 0.095 && expanded.x + expanded.w > 0.245);
  mask.keyframes![1].rect.x = 0.8;
  const invalid = context(); invalid.privacyPolicies![0].masks[1] = mask; assert.throws(() => compileTimeline(plan, [source], invalid), error('INVALID_PRIVACY_TRACK'));
});
test('keyframes interpolate bounded camera motion and reject incomplete paths', () => {
  const operation = {id: 'motion', op: 'motion.keyframes', version: 1, dependsOn: [], params: {assetId, startUs: 0, endUs: 3e6, keys: [{atUs: 0, rect: region(0, 0, 0.6, 0.6)}, {atUs: 3e6, rect: region(0.4, 0.4, 0.6, 0.6)}]}};
  const compiled = compileTimeline({...plan, operations: [operation]}, [source]);
  assert.equal(clipViewport(assetId, source, 45, 1280, 720, compiled.effects).crop.x, 0.2);
  operation.params.keys[1].atUs = 2e6; assert.throws(() => compileTimeline({...plan, operations: [operation]}, [source]), error('INVALID_MOTION_PATH'));
});
test('post-approval speech is exact-plan bound, measured, and exports matching multilingual offsets', () => {
  const compiled = compileTimeline(plan, [source]), c = caption(), bundle = production(compiled, c);
  const attached = applyApprovedProduction(compiled, bundle, [source]);
  assert.equal(attached.audioTracks[0].startFrame, 30); assert.ok(attached.manifest.productionArtifactHash);
  assert.throws(() => applyApprovedProduction(compiled, {...bundle, planHash: 'e'.repeat(64)}, [source]), error('STALE_PRODUCTION'));
  assert.throws(() => applyApprovedProduction(compiled, {...bundle, audioTracks: [{...bundle.audioTracks[0], durationUs: 3e6}]}, [source]), error('NARRATION_FIT_REQUIRED'));
  const translated = translateCueGroups(c.track, {language: 'fr', receiptId: 'TEST-translation', approvalId: 'TEST-reviewed', cues: c.track.cues.map(cue => ({groupId: cue.groupId, text: 'Voir le graphe.'}))});
  const sidecars = subtitleSidecars(attached, [{startUs: 1e6, track: translated}]);
  assert.deepEqual(sidecars.languages, ['en', 'fr']); assert.match(sidecars.files.find(f => f.path === 'subtitles/en.srt')!.bytes.toString(), /00:00:01,000 --> 00:00:02,400/); assert.match(sidecars.files.find(f => f.path === 'subtitles/fr.vtt')!.bytes.toString(), /00:00:01\.000 --> 00:00:02\.400/);
});

test('native TEST_FIXTURE composition renders charts, split, tracked masks and measured fixture audio', {skip: existsSync(FIXTURE_VIDEO) ? false : 'local fixture video is not present', timeout: 300_000}, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'avf-catalog-test-'));
  const {Store} = await import('../core/store.js'); const {commitFile, hashFile, run, tools, probe, contained} = await import('../core/media.js'); const {serveRenderAssets} = await import('../core/render-server.js'); const {renderTimeline} = await import('./render.js');
  const store = new Store(root), startedAt = new Date().toISOString();
  try {
    const t = await tools('fixture'), input = path.join(root, 'staging', 'source.mp4');
    await copyFile(path.resolve(FIXTURE_VIDEO), input);
    const asset = await commitFile(store, input, 'video/mp4', {kind: 'TEST_FIXTURE'}), s = {...source, id: asset.id, sha256: asset.sha256};
    const wav = path.join(root, 'staging', 'tone.wav'); await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2', '-c:a', 'pcm_s16le', wav]);
    const audio = await commitFile(store, wav, 'audio/wav', {kind: 'TEST_FIXTURE_TONE_NOT_SPEECH'}), c = caption(audio.id, audio.sha256);
    const p: TimelinePlan = {...plan, segments: [{assetId: s.id, inUs: 0, outUs: 6e6, rate: 1}], operations: [
      {id: 'motion', op: 'motion.keyframes', version: 1, dependsOn: [], params: {assetId: s.id, startUs: 0, endUs: 1e6, keys: [{atUs: 0, rect: region()}, {atUs: 1e6, rect: region(0.15, 0.15, 0.7, 0.7)}]}},
      {id: 'chart', op: 'chart.series', version: 1, dependsOn: [], params: {startUs: 1e6, endUs: 3e6, seriesId: 'series', style: 'bar', rect: {x: 0.2, y: 0.2, w: 0.6, h: 0.55}}},
      {id: 'metric', op: 'layout.metric_card', version: 1, dependsOn: [], params: {startUs: 3e6, endUs: 4e6, claimId: 'claim-1', rect: {x: 0.2, y: 0.3, w: 0.6, h: 0.35}}},
      {id: 'split', op: 'layout.split', version: 1, dependsOn: [], params: {startUs: 4e6, endUs: 6e6, panels: [{clipId: 'segment-0', rect: region(), box: {x: 0.02, y: 0.2, w: 0.46, h: 0.55}}, {clipId: 'segment-0', rect: region(), box: {x: 0.52, y: 0.2, w: 0.46, h: 0.55}}]}},
      {id: 'blur', op: 'privacy.blur', version: 1, dependsOn: [], params: {policyId: 'privacy'}}, {id: 'tracked', op: 'privacy.track_region', version: 1, dependsOn: [], params: {policyId: 'privacy', maskId: 'moving'}},
    ]};
    const ctx = context(s), compiled = compileTimeline(p, [s], ctx), bundle = production(compiled, c), server = await serveRenderAssets(store, [s.id, audio.id]), output = path.join(root, 'catalog.mp4');
    let manifest;
    try {manifest = await renderTimeline({plan: compiled.plan, sourceMetadata: [s], compileContext: ctx, approvedProduction: bundle, assetUrls: server.urls, assetSizes: {[s.id]: {width: s.width, height: s.height}}, outputPath: output});} finally {await server.close();}
    const info = await probe(output); assert.equal(info.width, 1280 * DRAFT_RENDER_SCALE); assert.equal(info.height, 720 * DRAFT_RENDER_SCALE); assert.ok(info.raw.streams.some((stream: {codec_type: string}) => stream.codec_type === 'audio'));
    await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-xerror', '-i', output, '-c:v', 'rawvideo', '-f', 'null', '-']);
    const frames: string[] = [];
    for (const frame of [15, 45, 105, 150]) {const file = path.join(root, `frame-${frame}.png`); await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-i', output, '-vf', `select=eq(n\\,${frame})`, '-frames:v', '1', '-update', '1', file]); frames.push(file);}
    const pixels = path.join(root, 'split.rgb'); await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-i', frames[3], '-f', 'rawvideo', '-pix_fmt', 'rgb24', pixels]);
    const k = DRAFT_RENDER_SCALE, W = 1280 * k, rgb = await readFile(pixels); assert.equal(rgb.byteLength, W * 720 * k * 3);
    for (const x of [320, 960]) for (let y = 338; y <= 346; y++) for (let xx = x - 4; xx <= x + 4; xx++) for (let channel = 0; channel < 3; channel++) assert.ok(rgb[(Math.round(y * k) * W + Math.round(xx * k)) * 3 + channel] <= 16, 'The approved opaque source mask must cover both split views.');
    const volume = await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-i', output, '-vn', '-af', 'volumedetect', '-f', 'null', '-']);
    const mean = /mean_volume:\s*(-?[\d.]+) dB/.exec(volume.stderr); assert.ok(mean && Number(mean[1]) > -60, 'The synthetic production tone must remain audible.');
    await writeFile(path.join(root, 'report.json'), JSON.stringify({evidenceClass: 'TEST_FIXTURE', command: 'node --import tsx --test packages/renderer/catalog.test.ts', startedAt, completedAt: new Date().toISOString(), exitStatus: 0, nodeVersion: process.version, ffmpegVersion: t.version, fixtureAudio: 'SYNTHETIC_TONE_WITH_SYNTHETIC_TIMING_NOT_SPEECH_PROOF', meanVolumeDb: Number(mean![1]), opaqueSplitPixelCheck: 'PASS', output, sha256: await hashFile(output), manifest, frames, measuredOwnerTime: null, visualInspectionRequired: true}, null, 2));
    assert.equal(await hashFile(store.asset(asset.id).path), asset.sha256);
    if (process.env.AVF_PRESERVE_CATALOG_TEST === '1') console.log(JSON.stringify({catalogEvidence: root, frames}));
  } finally {store.db.close(); if (process.env.AVF_PRESERVE_CATALOG_TEST !== '1') {const verified = await contained(tmpdir(), root); if (!path.basename(verified).startsWith('avf-catalog-test-')) throw new Error('Unexpected test cleanup target'); await rm(verified, {recursive: true, force: true});}}
});
