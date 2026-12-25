import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash, randomUUID} from 'node:crypto';
import {copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {compileTimeline} from '../timeline/compile.js';
import type {TimelinePlan} from '../timeline/schemas.js';
import type {ApprovedProduction, TimelineSource} from '../timeline/types.js';
import type {CompositionProps} from './types.js';
import {visualIntervals} from './segment-keys.js';
import {renderTimeline} from './render.js';
import {Store} from '../core/store.js';
import {commitFile, contained, hashFile, run, tools} from '../core/media.js';
import {serveRenderAssets} from '../core/render-server.js';

const id = '7e5d577c-dc54-45d3-8a5d-8524f6a96c1e';
const source: TimelineSource = {id, sha256: 'a'.repeat(64), width: 640, height: 360, durationUs: 8e6};
// Three 2.5 s+ pieces: clip boundaries at 3 s and 5.5 s.
const pieces = (assetId: string) => [{assetId, inUs: 0, outUs: 3e6, rate: 1}, {assetId, inUs: 3e6, outUs: 5.5e6, rate: 1}, {assetId, inUs: 5.5e6, outUs: 8e6, rate: 1}];
const fixturePlan: TimelinePlan = {schemaVersion: '1.0', evidenceClass: 'TEST_FIXTURE', projectId: randomUUID(), title: 'Synthetic cache revision proof', width: 1280, height: 720, fps: 30, segments: pieces(id), highlights: [], operations: [{id: 'intro', op: 'text.title', version: 1, dependsOn: [], params: {startUs: 0, endUs: 2e6, content: {kind: 'CREATIVE', text: 'Inspect the synthetic view'}}}]};
function props(plan = fixturePlan, s = source): CompositionProps {const compiled = compileTimeline(plan, [s]); return {plan: compiled.plan, durationInFrames: compiled.durationInFrames, map: compiled.map, clips: compiled.map, effects: compiled.effects, transitions: compiled.transitions, privacyPolicies: compiled.privacyPolicies, assetUrls: {[s.id]: `http://127.0.0.1:3456/${s.id}?token=${'b'.repeat(64)}`}, assetSizes: {[s.id]: s}};}

test('visual keys isolate active revisions and bind privacy, clock, layout, identity and resources', () => {
  const original = props(), baseline = visualIntervals(original, 'engine-a');
  assert.deepEqual(baseline.map(({startFrame, endFrame}) => [startFrame, endFrame]), [[0, 90], [90, 165], [165, 240]]);
  const edited = structuredClone(original); edited.effects![0].text = 'Check the synthetic controls';
  const changed = visualIntervals(edited, 'engine-a'); assert.notEqual(changed[0].key, baseline[0].key); assert.equal(changed[1].key, baseline[1].key); assert.equal(changed[2].key, baseline[2].key);
  const audio = {...original, audioTracks: [{assetId: randomUUID(), sha256: 'f'.repeat(64), durationUs: 1e6, startFrame: 60}], assetUrls: {[id]: `http://127.0.0.1:5678/${id}?token=${'c'.repeat(64)}`}};
  assert.deepEqual(visualIntervals(audio, 'engine-a'), baseline, 'Audio and expiring delivery URLs do not change cached pixels.');
  assert.notEqual(visualIntervals(original, 'engine-b')[1].key, baseline[1].key);
  const masked = structuredClone(original); masked.privacyPolicies = [{id: 'p', approvalId: 'TEST', actorKind: 'TEST', version: 1, sourceId: id, sourceSha256: source.sha256, masks: [{id: 'mask', startUs: 0, endUs: 8e6, rect: {space: 'source_normalized', transformVersion: '1', x: .2, y: .2, w: .2, h: .2}}]}];
  assert.notEqual(visualIntervals(masked, 'engine-a')[1].key, baseline[1].key);
  const identity = structuredClone(original); for (const clip of identity.clips!) clip.sourceSha256 = 'e'.repeat(64); assert.notEqual(visualIntervals(identity, 'engine-a')[1].key, baseline[1].key);
  const hold = structuredClone(original); for (const clip of hold.clips!) clip.kind = 'HOLD'; assert.notEqual(visualIntervals(hold, 'engine-a')[1].key, baseline[1].key);
  const globalLane = structuredClone(original); globalLane.effects![0].operation = {id: 'lane', op: 'text.chapter', version: 1, dependsOn: [], params: {startUs: 0, endUs: 2e6, content: {kind: 'CREATIVE', text: 'A synthetic chapter'}}};
  assert.notEqual(visualIntervals(globalLane, 'engine-a')[1].key, baseline[1].key, 'Inactive lower text still reserves layout space.');
  const brand = {...original, brand: {wordmark: 'Synthetic', primary: '#123456', accent: '#ffccaa', background: '#101b29', text: '#ffffff', logoAssetId: randomUUID()}};
  assert.notEqual(visualIntervals(brand, 'engine-a', 'logo-a')[1].key, visualIntervals(brand, 'engine-a', 'logo-b')[1].key);
});

test('native TEST_FIXTURE revision reuses verified visual intervals and freshly renders changed approved audio', {timeout: 360_000}, async context => {
  const preserved = process.env.AVF_PRESERVE_CACHE_TEST === '1', root = preserved ? path.resolve('evidence/local', `segment-cache-${Date.now()}`) : await mkdtemp(path.join(os.tmpdir(), 'avf-segment-cache-'));
  await mkdir(root, {recursive: true}); const store = new Store(path.join(root, 'managed-data')), startedAt = new Date().toISOString();
  try {
    const t = await tools('fixture'), input = path.join(store.root, 'staging', 'synthetic.mp4');
    await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=8', '-an', '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', '-n', input]);
    const video = await commitFile(store, input, 'video/mp4', {kind: 'TEST_FIXTURE_CACHE_SOURCE'}), s = {...source, id: video.id, sha256: video.sha256};
    const tones: Array<Awaited<ReturnType<typeof commitFile>>> = [];
    for (const frequency of [440, 880]) {const wav = path.join(store.root, 'staging', `tone-${frequency}.wav`); await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=${frequency}:sample_rate=48000:duration=1`, '-c:a', 'pcm_s16le', '-n', wav]); tones.push(await commitFile(store, wav, 'audio/wav', {kind: 'TEST_FIXTURE_TONE_NOT_SPEECH'}));}
    const server = await serveRenderAssets(store, [s.id, ...tones.map(tone => tone.id)]), results: Array<Record<string, unknown>> = [], registrations = new Set<string>();
    const base = {...fixturePlan, segments: pieces(s.id)};
    const revise = structuredClone(base); revise.operations = [{id: 'intro', op: 'text.title', version: 1, dependsOn: [], params: {startUs: 0, endUs: 2e6, content: {kind: 'CREATIVE', text: 'Check the synthetic controls'}}}];
    async function render(label: string, plan: TimelinePlan, tone: typeof tones[number]) {
      const parsed = compileTimeline(plan, [s]).plan, approved: ApprovedProduction = {schemaVersion: '1.0', versionId: randomUUID(), planHash: createHash('sha256').update(JSON.stringify(parsed)).digest('hex'), productionHash: createHash('sha256').update(tone.sha256 + label).digest('hex'), approvalId: `TEST-${label}`, actorKind: 'TEST', evidenceClass: 'TEST_FIXTURE', audioTracks: [{assetId: tone.id, sha256: tone.sha256, startUs: 2e6, endUs: 3e6, durationUs: 1e6}], captionTracks: []};
      const output = path.join(root, `${label}.mp4`), began = Date.now();
      const result = await renderTimeline({plan: parsed, sourceMetadata: [s], approvedProduction: approved, assetUrls: server.urls, assetSizes: {[s.id]: s}, outputPath: output, managedRoot: store.root, onVisualCacheDirectory: directory => {registrations.add(directory);}});
      const manifest = result.renderManifest; assert.ok(manifest.visualCache); assert.equal(manifest.visualCache.audio, 'FRESH_APPROVED_AUDIO_RENDER');
      const pcm = path.join(root, `${label}.pcm`); await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-i', output, '-map', '0:a:0', '-ac', '1', '-ar', '48000', '-f', 's16le', '-n', pcm]);
      const samples = await readFile(pcm), rms = (start: number, duration: number) => {let sum = 0; for (let frame = Math.round(start * 48000); frame < Math.round((start + duration) * 48000); frame++) {const value = samples.readInt16LE(frame * 2); sum += value * value;} return Math.sqrt(sum / (duration * 48000));};
      assert.ok(rms(.3, .5) < 10, 'Approved audio must not start early.'); assert.ok(rms(2.2, .5) > 500, 'Approved offset must contain the audible fixture tone.'); assert.ok(rms(3.5, .5) < 10, 'Audio must end at the approved slot.');
      let crossings = 0; for (let sample = Math.round(2.2 * 48000) + 1; sample < Math.round(2.7 * 48000); sample++) if (samples.readInt16LE((sample - 1) * 2) <= 0 && samples.readInt16LE(sample * 2) > 0) crossings++;
      const expectedFrequency = tone.id === tones[0].id ? 440 : 880; assert.ok(Math.abs(crossings * 2 - expectedFrequency) < 12, 'The current approved tone must replace old audio even on all visual hits.');
      results.push({label, output, sha256: await hashFile(output), elapsedMs: Date.now() - began, audioFrequencyHz: crossings * 2, manifest});
      return {output, cache: manifest.visualCache};
    }
    try {
      const first = await render('baseline', base, tones[0]); assert.equal(first.cache.misses, 3); assert.equal(first.cache.hits, 0);
      const second = await render('visual-revision', revise, tones[0]); assert.equal(second.cache.hits, 2); assert.equal(second.cache.misses, 1); assert.equal(second.cache.reusedFrames, 150);
      assert.deepEqual(first.cache.segments.slice(1).map(segment => segment.sha256), second.cache.segments.slice(1).map(segment => segment.sha256));
      const third = await render('audio-revision', revise, tones[1]); assert.equal(third.cache.hits, 3); assert.equal(third.cache.renderedFrames, 0);
      // Tampering and unfinished work cannot be promoted merely because a media file exists.
      const segment = third.cache.segments[1], entry = path.join(store.root, 'cache', 'visual-segments', segment.key), attempts = await readdir(entry), folder = path.join(entry, attempts.find(name => /^[a-f0-9-]{36}$/.test(name))!);
      await writeFile(path.join(folder, 'visual.mp4'), Buffer.from('TEST_FIXTURE deliberate cache corruption'));
      const orphan = path.join(entry, randomUUID()); await mkdir(orphan); await copyFile(first.output, path.join(orphan, 'visual.mp4')); await writeFile(path.join(orphan, 'journal.json'), JSON.stringify({schemaVersion: '1.0', key: segment.key, state: 'VALIDATING'}));
      const repaired = await render('corruption-repair', revise, tones[1]); assert.equal(repaired.cache.misses, 1); assert.equal(repaired.cache.hits, 2);
      assert.equal(JSON.parse(await readFile(path.join(folder, 'journal.json'), 'utf8')).state, 'INVALID');
      const frames = [];
      for (const [label, output] of [['baseline', first.output], ['visual-revision', second.output]] as const) for (const frame of [30, 90]) {const file = path.join(root, `${label}-frame-${frame}.png`); await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-i', output, '-vf', `select=eq(n\\,${frame})`, '-frames:v', '1', '-update', '1', '-n', file]); frames.push({label, frame, path: file, sha256: await hashFile(file)});}
      assert.equal(frames[1].sha256, frames[3].sha256, 'Unchanged assembled frames retain identical decoded pixels.'); assert.notEqual(frames[0].sha256, frames[2].sha256, 'Changed title produces changed pixels.');
      assert.ok(registrations.size >= 4); const reportPath = path.join(root, 'report.json');
      await writeFile(reportPath, JSON.stringify({evidenceClass: 'TEST_FIXTURE', command: 'node --import tsx --test packages/renderer/segment-cache.test.ts', startedAt, completedAt: new Date().toISOString(), node: process.version, ffmpeg: t.version, scope: 'Actual native visual reuse and current synthetic approved audio; no owner or provider acceptance.', sourceSha256: s.sha256, results, frames, cacheRegistrations: [...registrations], checks: ['SHA256_FRAME_COUNT_FULL_DECODE', 'UNCHANGED_PIXELS_EXACT', 'CHANGED_PIXELS_DIFFERENT', 'AUDIO_OFFSET_AND_REPLACEMENT', 'CORRUPTION_REBUILT', 'INCOMPLETE_JOURNAL_IGNORED']}, null, 2));
      context.diagnostic(JSON.stringify({reportPath}));
    } finally {await server.close();}
  } finally {store.close(); if (!preserved) {const verified = await contained(os.tmpdir(), root); assert.ok(path.basename(verified).startsWith('avf-segment-cache-')); await rm(verified, {recursive: true, force: true});}}
});
