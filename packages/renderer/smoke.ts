import {randomBytes, createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {createReadStream} from 'node:fs';
import {readFile, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {compilePlan, type EditPlan} from '../core/contracts.js';
import {renderComposition} from './render.js';

// Explicit developer smoke command. Never used to supply a runtime Director plan.
const startedUtc = new Date().toISOString();
const root = process.cwd();
const evidence = path.join(root, 'evidence/local');
const sourceBytes = await readFile(path.join(evidence, 'media-fixture.mp4'));
const sourceHash = createHash('sha256').update(sourceBytes).digest('hex');
const sourcePath = path.join(evidence, `media-remotion-source-${sourceHash}.mp4`);
try {await writeFile(sourcePath, sourceBytes, {flag: 'wx'});}
catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || createHash('sha256').update(await readFile(sourcePath)).digest('hex') !== sourceHash) throw error;
}
const mediaTools = JSON.parse(await readFile(path.join(root, 'tools/media/paths.json'), 'utf8')) as {ffmpeg: string; ffprobe: string; version: string};
const sourceId = '18c5e808-5fcf-437b-957c-ddc8c54fe508';
const token = randomBytes(32).toString('hex');
const requests: {method: string; permitted: boolean; range: boolean}[] = [];
const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  const permitted = url.pathname === `/${sourceId}` && url.searchParams.get('token') === token && ['GET', 'HEAD'].includes(request.method ?? '');
  requests.push({method: request.method ?? 'UNKNOWN', permitted, range: Boolean(request.headers.range)});
  if (!permitted) { response.writeHead(403).end(); return; }
  let start = 0;
  let end = sourceBytes.length - 1;
  if (request.headers.range) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range);
    if (!match) { response.writeHead(416).end(); return; }
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), end) : end;
    if (start > end || start >= sourceBytes.length) { response.writeHead(416).end(); return; }
    response.statusCode = 206;
    response.setHeader('Content-Range', `bytes ${start}-${end}/${sourceBytes.length}`);
  }
  response.setHeader('Content-Type', 'video/mp4');
  response.setHeader('Content-Length', end - start + 1);
  response.setHeader('Accept-Ranges', 'bytes');
  response.setHeader('Access-Control-Allow-Origin', '*');
  if (request.method === 'HEAD') { response.end(); return; }
  const stream = createReadStream(sourcePath, {start, end});
  response.on('close', () => stream.destroy());
  stream.on('error', () => response.destroy());
  stream.pipe(response);
});
await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const port = (server.address() as {port: number}).port;
const plan: EditPlan = {
  schemaVersion: '1.0', evidenceClass: 'TEST_FIXTURE', projectId: 'daefc8ad-1347-4054-9ebf-8ce53c0b759f',
  title: 'Local render smoke — synthetic demonstration', width: 1280, height: 720, fps: 30,
  segments: [{assetId: sourceId, inUs: 500_000, outUs: 2_000_000, rate: 1}, {assetId: sourceId, inUs: 3_000_000, outUs: 6_000_000, rate: 2}],
  highlights: [{startUs: 500_000, endUs: 2_500_000, color: 'amber', rect: {x: 0.28, y: 0.3, w: 0.44, h: 0.42}}],
};
const compiled = compilePlan(plan, [{id: sourceId, name: 'Synthetic media fixture', sha256: sourceHash, durationUs: 6_000_000, width: 640, height: 360, mime: 'video/mp4', playbackId: null, thumbnailIds: []}]);
const outputPath = path.join(evidence, `media-remotion-${Date.now()}.mp4`);
const commandRecords: object[] = [];
async function native(executable: string, args: string[], name: string) {
  const start = Date.now();
  return new Promise<string>((resolve, reject) => {
    const child = spawn(executable, args, {windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe']});
    let stdout = ''; let stderr = '';
    const timer = setTimeout(() => child.kill(), 60_000);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => {
      clearTimeout(timer);
      commandRecords.push({name, executable, arguments: args, startedUtc: new Date(start).toISOString(), elapsedMs: Date.now() - start, exitCode: code, stdout, stderr});
      if (code !== 0) reject(new Error(`${name} failed: ${stderr}`)); else resolve(stdout);
    });
  });
}

try {
  const renderStart = Date.now();
  const engine = await renderComposition({plan, map: compiled.map, durationInFrames: compiled.durationInFrames, assetUrls: {[sourceId]: `http://127.0.0.1:${port}/${sourceId}?token=${token}`}, assetSizes: {[sourceId]: {width: 640, height: 360}}, outputPath});
  const renderMs = Date.now() - renderStart;
  const probe = JSON.parse(await native(mediaTools.ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', outputPath], 'probe'));
  const video = probe.streams.find((stream: {codec_type: string}) => stream.codec_type === 'video');
  if (!video || video.codec_name !== 'h264' || video.width !== plan.width || video.height !== plan.height || video.avg_frame_rate !== `${plan.fps}/1` || Number(video.nb_frames) !== compiled.durationInFrames) throw new Error('Rendered codec, geometry, frame rate or frame count differs from the compiled plan.');
  await native(mediaTools.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-xerror', '-i', outputPath, '-c:v', 'rawvideo', '-f', 'null', '-'], 'full-decode');
  if (Math.abs(Number(probe.format.duration) - compiled.durationUs / 1e6) > 1 / plan.fps) throw new Error('Duration exceeds one-frame tolerance');
  const framePaths: string[] = [];
  for (const at of ['0.200', '1.000', '2.800']) {
    const frame = outputPath.replace(/\.mp4$/, `-frame-${at}.png`);
    await native(mediaTools.ffmpeg, ['-hide_banner', '-nostdin', '-y', '-ss', at, '-i', outputPath, '-frames:v', '1', '-update', '1', frame], `frame-${at}`);
    framePaths.push(frame);
  }
  const outputHash = createHash('sha256').update(await readFile(outputPath)).digest('hex');
  await writeFile(path.join(evidence, 'media-remotion-smoke.json'), JSON.stringify({
    evidenceClass: 'TEST_FIXTURE', command: 'node --import tsx packages/renderer/smoke.ts', startedUtc, completedUtc: new Date().toISOString(), exitCode: 0,
    engine, ffmpegVersion: mediaTools.version, nodeVersion: process.version, renderMs, plan, sourceHash, sourcePath,
    outputPath, outputBytes: (await stat(outputPath)).size, outputHash, probe, requests, framePaths, commandRecords,
    framesRequireVisualInspection: true, ownerAcceptance: false, audioIncluded: false,
  }, null, 2));
  console.log(JSON.stringify({outputPath, renderMs, framePaths, durationSeconds: probe.format.duration, evidenceClass: 'TEST_FIXTURE'}));
} finally {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
