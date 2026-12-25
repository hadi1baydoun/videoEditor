import test from 'node:test';
import {DRAFT_RENDER_SCALE} from './types.js';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {Store} from '../core/store.js';
import {commitFile, contained, hashFile, run, tools} from '../core/media.js';
import {normalizeProxy} from '../ingest/normalize.js';
import {loadPlaybackMap} from '../ingest/playback.js';
import {serveRenderAssets} from '../core/render-server.js';
import {renderTimeline, validateRenderPlaybackMaps} from './render.js';
import {clipViewport, displayedSourceSize, effectsForDisplay, sourceRectForDisplay} from './visual-state.js';
import type {TimelinePlan} from '../timeline/schemas.js';

test('TEST_FIXTURE normalized rotation preserves sample aspect and coded-source privacy geometry', {timeout: 240_000}, async testContext => {
  const root = await mkdtemp(path.join(tmpdir(), 'avf-render-rotation-')), store = new Store(root);
  try {
    const t = await tools('fixture'), base = path.join(root, 'staging', 'quadrants.mp4'), rotated = path.join(root, 'staging', 'rotated.mp4');
    await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:size=320x180:rate=30:duration=1', '-vf', 'drawbox=x=160:y=0:w=160:h=90:color=lime:t=fill,drawbox=x=0:y=90:w=160:h=90:color=blue:t=fill,drawbox=x=160:y=90:w=160:h=90:color=white:t=fill,setsar=2', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-n', base]);
    await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-display_rotation:v:0', '90', '-i', base, '-map', '0', '-c', 'copy', '-n', rotated]);
    const raw = JSON.parse((await run(t.ffprobe, ['-v', 'error', '-show_streams', '-of', 'json', rotated])).stdout);
    assert.equal(raw.streams[0].side_data_list?.find((item: {side_data_type: string}) => item.side_data_type === 'Display Matrix')?.rotation, 90, 'The test original must contain an actual native display matrix.');
    const original = await commitFile(store, rotated, 'video/mp4', {kind: 'TEST_FIXTURE_ROTATION'});
    const normalized = await normalizeProxy({managedRoot: root, source: {id: original.id, sha256: original.sha256, path: original.path}, executables: t});
    const map = await loadPlaybackMap(root, normalized.mappingPath, normalized.manifest.mapping.sha256, normalized.manifest);
    const proxy = await commitFile(store, normalized.proxyPath, 'video/mp4', {kind: 'TEST_FIXTURE_PROXY'});
    const source = {id: original.id, sha256: original.sha256, width: 320, height: 180, durationUs: normalized.manifest.source.durationUs};
    assert.equal(map.orientation.rotationCcw, 90); assert.equal(normalized.manifest.proxy.width, 180); assert.equal(normalized.manifest.proxy.height, 640);
    assert.equal(map.sourceSampleAspectRatio!.num / map.sourceSampleAspectRatio!.den, 2);
    assert.deepEqual(displayedSourceSize(source, map), {width: 180, height: 640});
    const rect = {space: 'source_normalized' as const, transformVersion: '1' as const, x: .6, y: .1, w: .2, h: .2}, displayed = sourceRectForDisplay(rect, map);
    assert.ok(Math.abs(displayed.x - .1) < 1e-9 && Math.abs(displayed.y - .2) < 1e-9);
    const arrow = effectsForDisplay([{operation: {id: 'arrow', op: 'visual.arrow', version: 1, dependsOn: [], params: {assetId: source.id, startUs: 0, endUs: 1e6, rect, direction: 'left', color: 'amber'}}, startFrame: 0, endFrame: 30}], source.id, map)[0].operation;
    assert.equal(arrow.op, 'visual.arrow'); if (arrow.op === 'visual.arrow') assert.equal(arrow.params.direction, 'down');
    assert.throws(() => validateRenderPlaybackMaps({[source.id]: {...map, sourceSha256: 'f'.repeat(64)}}, [source], [source.id]), /metadata/);
    const plan: TimelinePlan = {schemaVersion: '1.0', projectId: randomUUID(), evidenceClass: 'TEST_FIXTURE', title: 'Synthetic orientation and privacy', segments: [{assetId: source.id, inUs: 0, outUs: source.durationUs, rate: 1}], highlights: [], width: 1280, height: 720, fps: 30};
    const server = await serveRenderAssets(store, [source.id], {[source.id]: proxy.id}), output = path.join(root, 'rotation-proof.mp4');
    try {
      const result = await renderTimeline({plan, sourceMetadata: [source], playbackMaps: {[source.id]: map}, managedRoot: root, assetUrls: server.urls, assetSizes: {[source.id]: source}, outputPath: output, compileContext: {privacyPolicies: [{id: 'TEST-mask', version: 1, sourceId: source.id, sourceSha256: source.sha256, actorKind: 'TEST', approvalId: 'TEST-review', masks: [{id: 'protected', startUs: 0, endUs: source.durationUs, rect: {space: 'source_normalized', transformVersion: '1', x: .6, y: .1, w: .2, h: .2}}]}]}});
      assert.ok(result.renderManifest.playbackMapHashes?.[source.id]);
    } finally {await server.close();}
    await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-xerror', '-i', output, '-f', 'null', '-']);
    const pixelPath = path.join(root, 'frame.rgb'); await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-i', output, '-vf', 'select=eq(n\\,15)', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', pixelPath]);
    const pixels = await readFile(pixelPath), viewport = clipViewport(source.id, displayedSourceSize(source, map), 15, 1280, 720, []).box;
    // Draft previews render the 1280×720 layout at DRAFT_RENDER_SCALE.
    const k = DRAFT_RENDER_SCALE, pixel = (x: number, y: number) => {const at = (Math.floor((viewport.y + viewport.height * y) * k) * 1280 * k + Math.floor((viewport.x + viewport.width * x) * k)) * 3; return [...pixels.subarray(at, at + 3)];};
    const red = pixel(.2, .8), blue = pixel(.8, .8), white = pixel(.8, .2), masked = pixel(.2, .3);
    assert.ok(red[0] > 180 && red[1] < 40 && red[2] < 40, `Upright display lower left red: ${red}`);
    assert.ok(blue[2] > 180 && blue[0] < 40, `Upright display lower right blue: ${blue}`);
    assert.ok(white.every(c => c > 210), `Upright display upper right white: ${white}`);
    assert.ok(masked.every(c => c < 20), `Source-coordinate mask transformed into upright proxy: ${masked}`);
    assert.equal(await hashFile(original.path), original.sha256);
    if (process.env.AVF_PRESERVE_ROTATION_TEST === '1') {
      const framePath = path.join(root, 'upright-frame.png'); await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-i', output, '-vf', 'select=eq(n\\,15)', '-frames:v', '1', '-update', '1', '-n', framePath]);
      const reportPath = path.join(root, 'rotation-report.json'); await writeFile(reportPath, JSON.stringify({evidenceClass: 'TEST_FIXTURE', command: 'node --import tsx --test packages/renderer/normalization.test.ts tests/ingest.test.ts', completedAt: new Date().toISOString(), node: process.version, ffmpeg: t.version, sourceProbe: raw, sourceHash: original.sha256, normalization: normalized.manifest, output, outputHash: await hashFile(output), framePath, pixels: {red, blue, white, masked}, ownerAcceptance: false}, null, 2)); testContext.diagnostic(JSON.stringify({evidenceClass: 'TEST_FIXTURE', reportPath, output, framePath}));
    }
  } finally {store.close(); if (process.env.AVF_PRESERVE_ROTATION_TEST !== '1') {const verified = await contained(tmpdir(), root); assert.ok(path.basename(verified).startsWith('avf-render-rotation-')); await rm(verified, {recursive: true, force: true});}}
});
