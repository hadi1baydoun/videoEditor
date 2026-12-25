import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFile, mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {analyzeLocalCandidates, extractEvidence} from './extract.js';
import {pixelRegion, recordDelivery, type Region, type SourceDescription} from './logic.js';

const startedUtc = new Date().toISOString();
const execute = promisify(execFile);
const evidenceRoot = path.resolve('evidence/local');
const tools = JSON.parse(await readFile(path.resolve('tools/media/paths.json'), 'utf8')) as {ffmpeg: string; ffprobe: string; version: string};
const managedRoot = await mkdtemp(path.join(evidenceRoot, 'understanding-smoke-'));
await mkdir(path.join(managedRoot, 'assets'));
const originalFixture = path.join(evidenceRoot, 'media-fixture.mp4');
const fixturePath = path.join(managedRoot, 'assets', 'fixture.mp4');
await copyFile(originalFixture, fixturePath);
const sha256 = createHash('sha256').update(await readFile(fixturePath)).digest('hex');
const probe = await execute(tools.ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', fixturePath], {windowsHide: true, timeout: 30_000});
const metadata = JSON.parse(probe.stdout); const video = metadata.streams.find((stream: {codec_type: string}) => stream.codec_type === 'video');
const rational = (value: string) => {const [num, den] = value.split('/').map(Number); return {num, den};};
const source: SourceDescription = {id: 'synthetic-privacy-source', sha256, path: fixturePath, durationUs: Math.round(Number(metadata.format.duration) * 1e6), startTimeUs: Math.round(Number(video.start_time ?? 0) * 1e6), width: video.width, height: video.height, timebase: rational(video.time_base), fps: rational(video.avg_frame_rate), hasAudio: metadata.streams.some((stream: {codec_type: string}) => stream.codec_type === 'audio'), evidenceClass: 'TEST_FIXTURE'};
const mask: Region = {space: 'source_normalized', transformVersion: '1', x: 0.35, y: 0.3, w: 0.3, h: 0.4};
const crop: Region = {space: 'source_normalized', transformVersion: '1', x: 0.4, y: 0.35, w: 0.1, h: 0.1};
const result = await extractEvidence({managedRoot, source, executables: tools, privacy: {id: 'fixture-privacy-policy', version: 1, sourceSha256: sha256, approvalId: 'TEST_ACTOR_APPROVAL_ONLY', actorKind: 'TEST', masks: [{id: 'seeded-private-panel', rect: mask, startUs: 0, endUs: source.durationUs}], reviewRequired: true}, requests: [{timeUs: 500_000, crops: [{id: 'private-panel-detail', rect: crop}]}, {timeUs: 1_500_000}, {timeUs: 3_500_000}]});
const rect = pixelRegion(mask, source.width, source.height);
const checks: {name: string; pass: boolean; detail?: unknown}[] = [];
async function pixels(file: string, filter: string, seek?: string) {
  const args = ['-hide_banner', '-nostdin', '-v', 'error', ...(seek ? ['-ss', seek] : []), '-protocol_whitelist', 'file,pipe', '-i', file, '-vf', filter, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'];
  const value = await execute(tools.ffmpeg, args, {windowsHide: true, timeout: 30_000, encoding: 'buffer', maxBuffer: 4 * 1024 * 1024});
  return value.stdout;
}
const originalPixels = await pixels(fixturePath, `crop=${rect.w}:${rect.h}:${rect.x}:${rect.y}`, '0.500');
checks.push({name: 'Seeded protected region originally contains visible pixels', pass: originalPixels.some(value => value > 80)});
for (const artifact of result.manifest.artifacts.filter(a => a.kind === 'FRAME')) {
  const data = await pixels(result.artifactPaths[artifact.id], `crop=${rect.w}:${rect.h}:${rect.x}:${rect.y}`);
  checks.push({name: `Entire masked region is black in frame ${artifact.sourceTimeUs}`, pass: data.length === rect.w * rect.h * 3 && data.every(value => value <= 2), detail: {bytes: data.length, maximumChannel: Math.max(...data)}});
}
const cropped = result.manifest.artifacts.find(a => a.kind === 'CROP');
if (!cropped) throw new Error('Expected privacy crop is missing.');
const cropPixels = await pixels(result.artifactPaths[cropped.id], 'null');
checks.push({name: 'Crop contains already-masked pixels only', pass: cropPixels.length > 0 && cropPixels.every(value => value <= 2)});
const sheet = result.manifest.artifacts.find(a => a.kind === 'CONTACT_SHEET');
if (!sheet) throw new Error('Expected privacy contact sheet is missing.');
const sheetPixels = await pixels(result.artifactPaths[sheet.id], 'crop=2:2:160:90');
checks.push({name: 'Contact sheet center retains the mask', pass: sheetPixels.length === 12 && sheetPixels.every(value => value <= 2)});
checks.push({name: 'Local extraction does not imply delivery or inspection', pass: result.manifest.artifacts.every(a => a.delivery === 'LOCAL_ONLY' && a.inspection === 'NOT_INSPECTED')});
checks.push({name: 'Entire source remains semantically uninspected', pass: result.manifest.coverage.uninspectedSpans.length === 1 && result.manifest.coverage.uninspectedSpans[0].endUs === source.durationUs});
const localPreview = await extractEvidence({managedRoot, source, executables: tools, mode: 'LOCAL_PREVIEW', privacy: {id: 'local-preview-fixture', version: 1, sourceSha256: sha256, approvalId: null, actorKind: 'LOCAL_SYSTEM', masks: [], reviewRequired: true}, requests: [{timeUs: 500_000}], contactSheets: false});
const previewImage = localPreview.manifest.artifacts[0];
const previewPixels = await pixels(localPreview.artifactPaths[previewImage.id], `crop=${rect.w}:${rect.h}:${rect.x}:${rect.y}`);
checks.push({name: 'Local preview stays unredacted with pending privacy review', pass: previewPixels.some(value => value > 80) && localPreview.manifest.privacyApprovalStatus === 'PENDING' && previewImage.delivery === 'LOCAL_ONLY'});
let pendingDeliveryBlocked = false;
try {recordDelivery(localPreview.manifest, {id: 'TEST_ATTEMPT_NOT_SENT', providerRequestId: 'TEST_ATTEMPT_NOT_SENT', providerCapabilityObservationId: 'TEST_FIXTURE', artifactId: previewImage.id, artifactSha256: previewImage.sha256, transportedAs: 'IMAGE_CONTENT', deliveredAtUtc: new Date().toISOString()}, {id: 'TEST_APPROVAL_CANNOT_OVERRIDE_PENDING_PRIVACY', sourceSha256: sha256, privacyPolicyId: localPreview.manifest.privacyPolicyId, privacyPolicyVersion: 1, reviewedArtifactHashes: [previewImage.sha256]});}
catch (error) {pendingDeliveryBlocked = (error as {code?: string}).code === 'EGRESS_PRIVACY_PENDING';}
checks.push({name: 'Unredacted local preview cannot become externally delivered', pass: pendingDeliveryBlocked});

// An offset MP4 catches accidental comparison of relative mask intervals with
// absolute source PTS. All generated bytes remain synthetic and local.
const offsetPath = path.join(managedRoot, 'assets', 'fixture-offset.mp4');
await execute(tools.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-i', fixturePath, '-map', '0:v:0', '-c', 'copy', '-output_ts_offset', '5', offsetPath], {windowsHide: true, timeout: 30_000});
const offsetProbe = JSON.parse((await execute(tools.ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', offsetPath], {windowsHide: true, timeout: 30_000})).stdout);
const offsetVideo = offsetProbe.streams.find((stream: {codec_type: string}) => stream.codec_type === 'video');
const offsetHash = createHash('sha256').update(await readFile(offsetPath)).digest('hex');
const offsetSource: SourceDescription = {...source, id: 'synthetic-offset-source', path: offsetPath, sha256: offsetHash, startTimeUs: Math.round(Number(offsetVideo.start_time) * 1e6), durationUs: Math.round(Number(offsetVideo.duration) * 1e6), timebase: rational(offsetVideo.time_base)};
const timed = await extractEvidence({managedRoot, source: offsetSource, executables: tools, privacy: {id: 'timed-offset-fixture-policy', version: 1, sourceSha256: offsetHash, approvalId: 'TEST_ACTOR_APPROVAL_ONLY', actorKind: 'TEST', masks: [{id: 'timed-panel', rect: mask, startUs: 1_000_000, endUs: 2_000_000}], reviewRequired: true}, requests: [{timeUs: 500_000}, {timeUs: 1_500_000}, {timeUs: 3_500_000}], contactSheets: false});
checks.push({name: 'Offset fixture actually starts five seconds into the PTS timeline', pass: offsetSource.startTimeUs === 5_000_000});
for (const frame of timed.manifest.artifacts) {
  const data = await pixels(timed.artifactPaths[frame.id], `crop=${rect.w}:${rect.h}:${rect.x}:${rect.y}`);
  const active = frame.requestedTimeUs === 1_500_000;
  checks.push({name: `Timed mask and PTS-relative frame agree at ${frame.requestedTimeUs}`, pass: frame.sourceTimeUs === frame.requestedTimeUs && (active ? data.every(value => value <= 2) && frame.maskIds.length === 1 : data.some(value => value > 80) && frame.maskIds.length === 0)});
}
const candidates = await analyzeLocalCandidates({managedRoot, source, executables: tools});
checks.push({name: 'Silent recording remains review-only across its duration', pass: candidates.candidates.some(c => c.kind === 'SILENCE' && c.startUs === 0 && c.endUs === source.durationUs) && candidates.candidates.every(c => c.action === 'REVIEW_ONLY')});
checks.push({name: 'Immutable fixture bytes are unchanged', pass: createHash('sha256').update(await readFile(fixturePath)).digest('hex') === sha256});
const report = {evidenceClass: 'TEST_FIXTURE', command: 'node --import tsx packages/understanding/smoke.ts', startedUtc, completedUtc: new Date().toISOString(), node: process.version, ffmpeg: tools.version, managedRoot, manifestPath: result.manifestPath, artifactPaths: result.artifactPaths, localPreviewManifestPath: localPreview.manifestPath, offsetManifestPath: timed.manifestPath, offsetProbe, checks, candidates, passed: checks.every(c => c.pass), actualProviderInspection: false, ownerAcceptance: false};
await writeFile(path.join(evidenceRoot, 'media-understanding-smoke.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({passed: report.passed, checks: checks.length, manifestPath: result.manifestPath, artifactPaths: result.artifactPaths}));
if (!report.passed) throw new Error('One or more privacy/coverage smoke checks failed; see evidence report.');
