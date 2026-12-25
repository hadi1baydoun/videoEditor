import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {compileTimeline, mapOutputFrame} from '../timeline/compile.js';
import type {TimelinePlan, Region} from '../timeline/schemas.js';
import type {CompileContext} from '../timeline/types.js';
import {renderTimeline} from './render.js';
import {clipViewport} from './visual-state.js';

// Developer-only, labelled synthetic proof; this never authorizes owner output.
const startedUtc = new Date().toISOString();
const evidence = path.resolve('evidence/local');
const sourcePath = path.join(evidence, 'media-remotion-source-01fbb9536cd7374714287dd28773116e2fbe88e356b3d41e19693d79cd10068c.mp4');
const bytes = await readFile(sourcePath);
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const sourceHash = sha256(bytes);
const id = '18c5e808-5fcf-437b-957c-ddc8c54fe508';
const region = (x: number, y: number, w: number, h: number): Region => ({space: 'source_normalized', transformVersion: '1', x, y, w, h});
const tools = JSON.parse(await readFile('tools/media/paths.json', 'utf8')) as {ffmpeg: string; ffprobe: string; version: string};
const sourceMetadata = [{id, sha256: sourceHash, durationUs: 6_000_000, width: 640, height: 360}];
const plan: TimelinePlan = {
  schemaVersion: '1.0', evidenceClass: 'TEST_FIXTURE', projectId: 'daefc8ad-1347-4054-9ebf-8ce53c0b759f',
  title: 'Synthetic timeline demonstration', width: 1280, height: 720, fps: 30,
  segments: [{assetId: id, inUs: 0, outUs: 6_000_000, rate: 1}], highlights: [],
  operations: [
    {id: 'opening', op: 'source.trim', version: 1, dependsOn: [], params: {clipId: 'opening', assetId: id, inUs: 500_000, outUs: 2_000_000}},
    {id: 'split', op: 'source.split', version: 1, dependsOn: ['opening'], params: {inputClipId: 'opening', atUs: 1_500_000, leftClipId: 'left', rightClipId: 'right'}},
    {id: 'fast', op: 'source.speed', version: 1, dependsOn: ['split'], params: {inputClipId: 'right', clipId: 'fast', rate: {num: 2, den: 1}}},
    {id: 'hold', op: 'source.hold', version: 1, dependsOn: [], params: {clipId: 'hold', assetId: id, atUs: 2_500_000, durationUs: 1_000_000}},
    {id: 'tail', op: 'source.trim', version: 1, dependsOn: [], params: {clipId: 'tail', assetId: id, inUs: 3_000_000, outUs: 6_000_000}},
    {id: 'tail-fast', op: 'source.speed', version: 1, dependsOn: ['tail'], params: {inputClipId: 'tail', clipId: 'tail-fast', rate: {num: 2, den: 1}}},
    {id: 'order', op: 'source.concat', version: 1, dependsOn: ['fast', 'hold', 'tail-fast'], params: {clipIds: ['left', 'fast', 'hold', 'tail-fast']}},
    {id: 'fade', op: 'transition.fade', version: 1, dependsOn: ['order'], params: {afterClipId: 'left', durationUs: 100_000}},
    {id: 'slide', op: 'transition.slide', version: 1, dependsOn: ['order'], params: {afterClipId: 'hold', durationUs: 200_000, direction: 'left'}},
    {id: 'title', op: 'text.title', version: 1, dependsOn: [], params: {startUs: 0, endUs: 2_000_000, content: {kind: 'CREATIVE', text: 'Explore the synthetic interface'}}},
    {id: 'caption', op: 'text.lower_third', version: 1, dependsOn: [], params: {startUs: 0, endUs: 3_460_000, content: {kind: 'CREATIVE', text: 'Demonstration only · the dark region is a privacy mask'}}},
    {id: 'pan', op: 'visual.pan', version: 1, dependsOn: [], params: {startUs: 0, endUs: 700_000, assetId: id, from: region(0, 0, 0.8, 0.8), to: region(0.2, 0.1, 0.8, 0.8)}},
    {id: 'highlight', op: 'visual.highlight', version: 1, dependsOn: [], params: {startUs: 0, endUs: 700_000, assetId: id, rect: region(0.06, 0.1, 0.26, 0.16), color: 'mint'}},
    {id: 'arrow', op: 'visual.arrow', version: 1, dependsOn: [], params: {startUs: 0, endUs: 700_000, assetId: id, rect: region(0.08, 0.72, 0.24, 0.15), color: 'amber', direction: 'right'}},
    {id: 'zoom', op: 'visual.zoom', version: 1, dependsOn: [], params: {startUs: 2_600_000, endUs: 3_460_000, assetId: id, rect: region(0.35, 0.3, 0.3, 0.4), fromScale: 1, toScale: 1.5}},
    {id: 'inset', op: 'layout.inset', version: 1, dependsOn: [], params: {startUs: 2_600_000, endUs: 3_460_000, assetId: id, rect: {x: 0.76, y: 0.19, w: 0.2, h: 0.2}}},
    {id: 'privacy', op: 'privacy.mask', version: 1, dependsOn: [], params: {policyId: 'fixture-policy'}},
  ],
};
const compileContext: CompileContext = {privacyPolicies: [{id: 'fixture-policy', version: 1, sourceId: id, sourceSha256: sourceHash, approvalId: 'TEST-fixture-privacy', actorKind: 'TEST', masks: [{id: 'fixture-center', startUs: 0, endUs: 6_000_000, rect: region(0.35, 0.3, 0.3, 0.4)}]}]};
const compiled = compileTimeline(plan, sourceMetadata, compileContext);
assert.equal(compiled.durationInFrames, 104);
assert.deepEqual(compiled.map.map(c => [c.outputStartFrame, c.outputEndFrame]), [[0, 30], [27, 35], [35, 65], [59, 104]]);
const token = randomBytes(32).toString('hex');
const requests: {method: string; permitted: boolean}[] = [];
const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  const permitted = url.pathname === `/${id}` && url.searchParams.get('token') === token && ['GET', 'HEAD'].includes(request.method ?? '');
  requests.push({method: request.method ?? '', permitted});
  if (!permitted) {response.writeHead(403).end(); return;}
  let start = 0; let end = bytes.length - 1;
  if (request.headers.range) {
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range);
    if (!range) {response.writeHead(416).end(); return;}
    start = Number(range[1]); end = range[2] ? Math.min(end, Number(range[2])) : end;
    if (start > end) {response.writeHead(416).end(); return;}
    response.statusCode = 206; response.setHeader('Content-Range', `bytes ${start}-${end}/${bytes.length}`);
  }
  response.setHeader('Content-Type', 'video/mp4'); response.setHeader('Content-Length', end - start + 1);
  response.setHeader('Accept-Ranges', 'bytes'); response.setHeader('Access-Control-Allow-Origin', '*');
  response.end(request.method === 'HEAD' ? undefined : bytes.subarray(start, end + 1));
});
await new Promise<void>((resolve, reject) => {server.once('error', reject); server.listen(0, '127.0.0.1', resolve);});
const port = (server.address() as {port: number}).port;
const commandRecords: object[] = [];
const native = (executable: string, args: string[], name: string) => new Promise<Buffer>((resolve, reject) => {
  const began = Date.now(); const chunks: Buffer[] = []; let stderr = '';
  const child = spawn(executable, args, {windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe']});
  const timer = setTimeout(() => child.kill(), 60_000);
  child.stdout.on('data', chunk => chunks.push(chunk)); child.stderr.on('data', chunk => {stderr += chunk.toString();});
  child.on('error', error => {clearTimeout(timer); reject(error);});
  child.on('close', code => {clearTimeout(timer); commandRecords.push({name, executable, arguments: args, startedUtc: new Date(began).toISOString(), elapsedMs: Date.now() - began, exitCode: code, stderr}); if (code !== 0) reject(new Error(stderr)); else resolve(Buffer.concat(chunks));});
});
const outputPath = path.join(evidence, `media-timeline-${Date.now()}.mp4`);
try {
  const began = Date.now();
  const rendered = await renderTimeline({plan, sourceMetadata, compileContext, assetSizes: {[id]: {width: 640, height: 360}}, assetUrls: {[id]: `http://127.0.0.1:${port}/${id}?token=${token}`}, outputPath});
  const renderMs = Date.now() - began;
  const probe = JSON.parse((await native(tools.ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', outputPath], 'probe')).toString());
  const video = probe.streams.find((s: {codec_type: string}) => s.codec_type === 'video');
  assert.equal(video.codec_name, 'h264'); assert.equal(video.nb_frames, '104'); assert.equal(video.width, 1280); assert.equal(video.height, 720);
  await native(tools.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-xerror', '-i', outputPath, '-c:v', 'rawvideo', '-f', 'null', '-'], 'full-decode');
  const samples: object[] = [];
  const frameData = new Map<number, Buffer>();
  for (const frame of [6, 28, 45, 50, 62, 91]) {
    const outputFrame = outputPath.replace(/\.mp4$/, `-frame-${frame}.png`);
    await native(tools.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-y', '-i', outputPath, '-vf', `select=eq(n\\,${frame})`, '-frames:v', '1', '-update', '1', outputFrame], `sample-${frame}`);
    const rgb = await native(tools.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-i', outputFrame, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], `pixels-${frame}`);
    assert.equal(rgb.length, plan.width * plan.height * 3); frameData.set(frame, rgb);
    const contributors = mapOutputFrame(compiled, frame);
    let maskCenter: {x: number; y: number; maximumChannel: number} | undefined;
    if ([6, 45, 91].includes(frame)) {
      const view = clipViewport(id, {width: 640, height: 360}, frame, plan.width, plan.height, compiled.effects);
      const x = Math.round(view.box.x + view.sourceBox.x + view.sourceBox.width / 2); const y = Math.round(view.box.y + view.sourceBox.y + view.sourceBox.height / 2);
      let maximumChannel = 0;
      for (let yy = y - 5; yy <= y + 5; yy++) for (let xx = x - 5; xx <= x + 5; xx++) for (let c = 0; c < 3; c++) maximumChannel = Math.max(maximumChannel, rgb[(yy * plan.width + xx) * 3 + c]);
      assert.ok(maximumChannel <= 12, `Unmasked center at frame ${frame}: ${maximumChannel}`);
      maskCenter = {x, y, maximumChannel};
    }
    samples.push({frame, outputFrame, sha256: sha256(await readFile(outputFrame)), contributors, maskCenter});
  }
  // H.264 quantization can vary across a held interval; compare decoded source
  // area with a small tolerance rather than claiming byte-identical encoding.
  const a = frameData.get(45)!; const b = frameData.get(50)!;
  let deltaSum = 0; let differences = 0;
  for (let index = 0; index < a.length; index++) {const delta = Math.abs(a[index] - b[index]); deltaSum += delta; if (delta > 12) differences++;}
  const holdMeanAbsoluteDelta = deltaSum / a.length;
  assert.ok(holdMeanAbsoluteDelta < 0.5 && differences / a.length < 0.001, 'Held source frame changed unexpectedly.');
  assert.equal(sha256(await readFile(sourcePath)), sourceHash);
  const report = {evidenceClass: 'TEST_FIXTURE', command: 'node --import tsx packages/renderer/timeline-smoke.ts', startedUtc, completedUtc: new Date().toISOString(), exitCode: 0, plan, compileContext, sourcePath, sourceHash, outputPath, outputHash: sha256(await readFile(outputPath)), nodeVersion: process.version, ffmpegVersion: tools.version, renderMs, rendered, probe, samples, holdMeanAbsoluteDelta, requests, commandRecords, framesRequireVisualInspection: true, ownerAcceptance: false, audioIncluded: false};
  await writeFile(path.join(evidence, 'media-timeline-smoke.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({outputPath, samples, holdMeanAbsoluteDelta, renderMs, evidenceClass: 'TEST_FIXTURE'}));
} finally {server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));}
