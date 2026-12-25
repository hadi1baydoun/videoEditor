import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {attachApprovedMasterAudio, verifyDeliveryAudio} from '../packages/delivery/audio.js';
import {contained, hashFile, run, tools} from '../packages/core/media.js';

const code = (expected: string) => (error: unknown) => Boolean(error && typeof error === 'object' && 'code' in error && error.code === expected);
test('native delivery preserves exact AAC packets and decoded samples, measures final levels and rejects missing or changed audio', {timeout: 120_000}, async context => {
  const preserve = process.env.AVF_PRESERVE_DELIVERY_AUDIO_TEST === '1', root = preserve ? path.resolve('evidence/local', `delivery-audio-${Date.now()}`) : await mkdtemp(path.join(os.tmpdir(), 'avf-delivery-audio-'));
  await mkdir(root, {recursive: true});
  try {
    const t = await tools('fixture'), master = path.join(root, 'master.mp4'), visual = path.join(root, 'portrait-visual.mp4'), output = path.join(root, 'portrait-delivery.mp4');
    await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=550:sample_rate=48000:duration=1', '-filter:a', 'adelay=1000:all=1,apad=whole_dur=4', '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-t', '4', '-n', master]);
    await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=30:duration=4', '-an', '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', '-n', visual]);
    const proof = await attachApprovedMasterAudio({masterPath: master, visualPath: visual, outputPath: output, expectedAudio: true, tools: t});
    assert.equal(proof.mode, 'EXACT_APPROVED_MASTER_AAC'); assert.equal(proof.outputSha256, await hashFile(output)); assert.equal(proof.masterSha256, await hashFile(master)); assert.match(proof.packetSha256!, /^[a-f0-9]{64}$/); assert.match(proof.pcmSha256!, /^[a-f0-9]{64}$/);
    assert.ok(proof.measurement!.integratedLufs !== null && proof.measurement!.truePeakDbtp! <= -1); assert.equal(proof.measurement!.scope, 'SHORT_CLIP_LIMITED');
    await assert.rejects(verifyDeliveryAudio({masterPath: master, outputPath: visual, expectedAudio: true, tools: t}), code('DELIVERY_AUDIO_MISSING'));
    const changed = path.join(root, 'changed-audio.mp4'); await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-i', output, '-c:v', 'copy', '-af', 'volume=0.5', '-c:a', 'aac', '-ar', '48000', '-n', changed]);
    await assert.rejects(verifyDeliveryAudio({masterPath: master, outputPath: changed, expectedAudio: true, tools: t}), code('DELIVERY_AUDIO_CHANGED'));
    const silent = path.join(root, 'silent.mp4'), silence = await attachApprovedMasterAudio({masterPath: visual, visualPath: visual, outputPath: silent, expectedAudio: false, tools: t}); assert.equal(silence.mode, 'SILENT_APPROVED_CONTENT'); assert.equal(silence.measurement, undefined);
    const loud = path.join(root, 'excessive-master.mp4'), loudOutput = path.join(root, 'excessive-delivery.mp4');
    await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-i', master, '-c:v', 'copy', '-af', 'volume=20', '-c:a', 'aac', '-ar', '48000', '-n', loud]);
    await assert.rejects(attachApprovedMasterAudio({masterPath: loud, visualPath: visual, outputPath: loudOutput, expectedAudio: true, tools: t}), code('DELIVERY_AUDIO_PEAK_REVIEW'));
    const reportPath = path.join(root, 'report.json'); await writeFile(reportPath, JSON.stringify({evidenceClass: 'TEST_FIXTURE', command: 'node --import tsx --test tests/delivery-audio.test.ts', completedAt: new Date().toISOString(), node: process.version, ffmpeg: t.version, master, output, proof, checks: ['EXACT_AAC_PACKET_DIGEST', 'EXACT_DECODED_PCM_DIGEST', 'CURRENT_AUDIO_CLOCK', 'FINAL_LOUDNESS_TRUE_AND_SAMPLE_PEAK', 'MISSING_AUDIO_REJECTED', 'CHANGED_AUDIO_REJECTED', 'EXCESSIVE_PEAK_REJECTED', 'SILENT_CONTENT_EXPLICIT'], listeningReview: 'NOT_OWNER_ACCEPTANCE_SYNTHETIC_TONE'}, null, 2)); context.diagnostic(JSON.stringify({reportPath}));
  } finally {if (!preserve) {const verified = await contained(os.tmpdir(), root); assert.ok(path.basename(verified).startsWith('avf-delivery-audio-')); await rm(verified, {recursive: true, force: true});}}
});
