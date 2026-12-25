import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {compileTimeline} from '../packages/timeline/compile.js';
import {segmentMeasuredAlignment} from '../packages/audio/captions.js';
import {suggestMetadata} from '../packages/delivery/metadata-suggestion.js';
import {requireDeliveryAudioProof, audioByteIdentity} from '../packages/delivery/audio-proof.js';

function fixture(operations: unknown[] = []) {
  const id = randomUUID(); return compileTimeline({schemaVersion: '1.0', projectId: randomUUID(), evidenceClass: 'TEST_FIXTURE', title: 'Controlled tutorial fixture', segments: [{assetId: id, inUs: 0, outUs: 3e6, rate: 1}, {assetId: id, inUs: 4e6, outUs: 7e6, rate: 1}], highlights: [], width: 1280, height: 720, fps: 30, operations}, [{id, sha256: 'a'.repeat(64), durationUs: 8e6, width: 1280, height: 720}]);
}
test('metadata suggestions use visible titles and actual compiled output markers without inventing descriptions', () => {
  const plain = fixture(), basic = suggestMetadata(plain);
  assert.equal(basic.status, 'LOCAL_DRAFT_NOT_REVIEWED'); assert.equal(basic.description, 'Controlled tutorial fixture\n\nScene 1\n\nScene 2');
  assert.deepEqual(basic.chapters, [{startUs: 0, title: 'Scene 1'}, {startUs: 3e6, title: 'Scene 2'}]);
  const titled = fixture([{id: 'opening', op: 'text.title', version: 1, dependsOn: [], params: {startUs: 0, endUs: 2e6, content: {kind: 'CREATIVE', text: 'Setup and assumptions'}}}, {id: 'review', op: 'text.chapter', version: 1, dependsOn: [], params: {startUs: 3e6, endUs: 5e6, content: {kind: 'CREATIVE', text: 'Review the result'}}}]);
  const suggestion = suggestMetadata(titled);
  assert.equal(suggestion.basis, 'VISIBLE_TITLE_TEXT'); assert.equal(suggestion.description, 'Setup and assumptions\n\nReview the result');
  assert.deepEqual(suggestion.chapters, [{startUs: 0, title: 'Setup and assumptions'}, {startUs: 3e6, title: 'Review the result'}]);
  assert.equal(suggestion.references.filter(item => item.kind === 'VISIBLE_TITLE').length, 2);
});
test('metadata suggestions copy complete measured display text and do not truncate a long factual context', () => {
  const compiled = fixture(), text = 'Fixture caveats stay.', characters = [...text], track = segmentMeasuredAlignment({schemaVersion: '1.0', audioId: randomUUID(), audioSha256: 'b'.repeat(64), audioDurationUs: 3e6, originalText: text, normalizedText: text, displayText: text, alignment: {characters, characterStartTimesSeconds: characters.map((_, i) => i * .1), characterEndTimesSeconds: characters.map((_, i) => (i + 1) * .1)}, provenance: {kind: 'TEST_FIXTURE', receiptId: 'fixture-timing', audioSha256: 'b'.repeat(64), measuredAt: '2026-09-26T00:00:00Z'}});
  compiled.effects.push({operation: {id: 'measured-caption', op: 'text.subtitle', version: 1, dependsOn: [], params: {trackId: track.id, startUs: 0, endUs: 3e6}}, startFrame: 0, endFrame: 90, caption: {id: track.id, approvalId: 'TEST-reviewed-track', actorKind: 'TEST', evidenceClass: 'TEST_FIXTURE', track, audioAssetId: track.audioId, audioSha256: track.audioSha256, audioDurationUs: track.audioDurationUs, claimIds: [], shapingReviewed: true}});
  const suggestion = suggestMetadata(compiled); assert.equal(suggestion.basis, 'MEASURED_NARRATION_TEXT'); assert.equal(suggestion.description, text); assert.equal(suggestion.references.find(item => item.kind === 'MEASURED_CAPTION')?.id, track.id);
  const extended = structuredClone(compiled); extended.effects[0].caption!.track.displayText = 'Whole reviewed condition. '.repeat(250); const long = suggestMetadata(extended); assert.equal(long.description, ''); assert.ok(long.warnings.some(warning => warning.includes('no partial transcript')));
});
test('release audio proof refuses unknown, mismatched, clipped or unmeasurable final audio', () => {
  const masterHash = 'a'.repeat(64), outputHash = 'b'.repeat(64), silent = {schemaVersion: '1.0', mode: 'SILENT_APPROVED_CONTENT', masterSha256: masterHash, outputSha256: outputHash, measuredAt: '2026-09-26T00:00:00Z', ffmpegVersion: 'TEST protocol record'} as const;
  assert.equal(requireDeliveryAudioProof(silent, {masterHash, outputHash, audio: false}).mode, silent.mode);
  assert.throws(() => requireDeliveryAudioProof(undefined, {masterHash, outputHash, audio: false}));
  assert.throws(() => requireDeliveryAudioProof(silent, {masterHash, outputHash: 'c'.repeat(64), audio: false}));
  const audio = {...silent, mode: 'EXACT_APPROVED_MASTER_AAC' as const, stream: {codec: 'aac' as const, sampleRate: 48000 as const, channels: 2, startUs: 0, durationUs: 6e6}, packetSha256: 'd'.repeat(64), pcmSha256: 'e'.repeat(64), measurement: {integratedLufs: -16, truePeakDbtp: -1.2, samplePeakDbfs: -1.3, loudnessRangeLu: 3, scope: 'SHORT_CLIP_LIMITED' as const, silenceOrUnmeasurable: false, listeningReview: 'INHERITED_EXACT_MASTER_AUDIO' as const, targetIntegratedLufs: -16 as const, truePeakCeilingDbtp: -1 as const}};
  assert.equal(requireDeliveryAudioProof(audio, {masterHash, outputHash, audio: true}).pcmSha256, audio.pcmSha256);
  assert.equal(audioByteIdentity(audio), audioByteIdentity({...audio, measuredAt: '2026-09-26T01:00:00Z'}));
  for (const measurement of [{...audio.measurement, truePeakDbtp: -.9}, {...audio.measurement, integratedLufs: null, silenceOrUnmeasurable: true}]) assert.throws(() => requireDeliveryAudioProof({...audio, measurement}, {masterHash, outputHash, audio: true}));
});
