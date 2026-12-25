import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {segmentMeasuredAlignment, translateCueGroups, type CaptionTrack} from '../packages/audio/captions.js';
import {compileTimeline} from '../packages/timeline/compile.js';
import type {TrustedCaptionTrack} from '../packages/timeline/types.js';
import {subtitleSidecars} from '../packages/delivery/subtitles.js';

const code = (expected: string) => (error: unknown) => error instanceof Error && 'code' in error && error.code === expected;
function measured(text: string, audioId: string, audioSha256: string) {
  const characters = [...text];
  return segmentMeasuredAlignment({schemaVersion: '1.0', audioId, audioSha256, audioDurationUs: 3e6, language: 'en', originalText: text, normalizedText: text, displayText: text, alignment: {characters, characterStartTimesSeconds: characters.map((_, index) => index * .14), characterEndTimesSeconds: characters.map((_, index) => (index + 1) * .14)}, provenance: {kind: 'TEST_FIXTURE', receiptId: `fixture-${audioId}`, audioSha256, measuredAt: '2026-09-26T00:00:00Z'}});
}
function fixture(repeat = false) {
  const sourceId = randomUUID(), first = measured('First fixture.', randomUUID(), 'a'.repeat(64)), second = repeat ? first : measured('Next fixture.', randomUUID(), 'b'.repeat(64));
  const tracks = [first, second], trusted: TrustedCaptionTrack[] = [...new Map(tracks.map(track => [track.id, track])).values()].map(track => ({id: track.id, approvalId: `test-${track.id}`, actorKind: 'TEST', evidenceClass: 'TEST_FIXTURE', track, audioAssetId: track.audioId, audioSha256: track.audioSha256, audioDurationUs: track.audioDurationUs, claimIds: [], shapingReviewed: true}));
  const compiled = compileTimeline({schemaVersion: '1.0', projectId: randomUUID(), evidenceClass: 'TEST_FIXTURE', title: 'Caption completeness fixture', segments: [{assetId: sourceId, inUs: 0, outUs: 8e6, rate: 1}], highlights: [], width: 1280, height: 720, fps: 30, operations: tracks.map((track, index) => ({id: `caption-${index}`, op: 'text.subtitle', version: 1, dependsOn: [], params: {trackId: track.id, startUs: index * 4e6, endUs: index * 4e6 + 3e6}}))}, [{id: sourceId, sha256: 'c'.repeat(64), durationUs: 8e6, width: 1280, height: 720}], {captionTracks: trusted});
  const translate = (track: CaptionTrack, language: 'ar' | 'fr') => translateCueGroups(track, {language, receiptId: `test-${language}`, approvalId: `test-review-${language}-${track.id}`, cues: track.cues.map(cue => ({groupId: cue.groupId, text: language === 'ar' ? 'اختبار واضح.' : 'Test clair.'}))});
  return {compiled, tracks, arabic: tracks.map((track, index) => ({startUs: index * 4e6, track: translate(track, 'ar')})), french: tracks.map((track, index) => ({startUs: index * 4e6, track: translate(track, 'fr')}))};
}

test('translated sidecars reject partial coverage and preserve full measured output offsets', () => {
  const {compiled, arabic, french} = fixture();
  assert.throws(() => subtitleSidecars(compiled, [arabic[0]]), code('INCOMPLETE_CAPTION_TRANSLATION'));
  assert.throws(() => subtitleSidecars(compiled, [...arabic, french[0]]), code('INCOMPLETE_CAPTION_TRANSLATION'));
  const output = subtitleSidecars(compiled, [...arabic, ...french]);
  assert.deepEqual(output.languages.sort(), ['ar', 'en', 'fr']);
  const ar = output.files.find(file => file.path === 'subtitles/ar.srt')!.bytes.toString('utf8');
  assert.match(ar, /00:00:00,000/); assert.match(ar, /00:00:04,000/); assert.equal(output.provenance.filter(item => item.language === 'ar').length, 2);
  assert.deepEqual(subtitleSidecars(compiled).languages, ['en']);
});

test('coverage is tied to exact source track, approval, cue groups and repeated output placement', () => {
  const {compiled, arabic} = fixture(true);
  assert.throws(() => subtitleSidecars(compiled, [arabic[0]]), code('INCOMPLETE_CAPTION_TRANSLATION'));
  assert.throws(() => subtitleSidecars(compiled, [arabic[0], arabic[0], arabic[1]]), code('DUPLICATE_CAPTION_TRANSLATION'));
  assert.throws(() => subtitleSidecars(compiled, [{...arabic[0], startUs: 1}, arabic[1]]), code('INVALID_CAPTION_ALIGNMENT'));
  assert.throws(() => subtitleSidecars(compiled, [{...arabic[0], track: {...arabic[0].track, translation: {...arabic[0].track.translation!, approvalId: null}}}, arabic[1]]), code('INVALID_CAPTION_ALIGNMENT'));
  assert.throws(() => subtitleSidecars(compiled, [{...arabic[0], track: {...arabic[0].track, audioSha256: 'e'.repeat(64)}}, arabic[1]]), code('INVALID_CAPTION_ALIGNMENT'));
  assert.deepEqual(subtitleSidecars(compiled, arabic).languages.sort(), ['ar', 'en']);
});
