import {spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {copyFile, lstat, mkdir, readFile, realpath, rename, rm, stat, statfs, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {EvidenceError, conservativeCandidates, coverage, pixelRegion, validatePrivacyPolicy, validateSampling, validateSource, type EvidenceManifest, type FrameArtifact, type Interval, type PrivacyPolicy, type SamplingRequest, type SourceDescription} from './logic.js';
import {roundedUs,sameTime} from '../ingest/model.js';
import {displayedFrame,inspectEvidenceSource,type NativeEvidenceSource} from './native-frames.js';

export interface Executables {ffmpeg: string; ffprobe: string}
export interface CommandEvidence {tool: 'ffmpeg' | 'ffprobe'; arguments: string[]; startedAtUtc: string; durationMs: number; exitCode: number | null}
export type MediaRunner = (tool: 'ffmpeg' | 'ffprobe', args: string[], signal?: AbortSignal) => Promise<{stdout: string; stderr: string; evidence: CommandEvidence}>;
export interface ExtractOptions {
  managedRoot: string; source: SourceDescription; privacy: PrivacyPolicy; requests: SamplingRequest[];
  mode?: 'APPROVED' | 'LOCAL_PREVIEW';
  executables: Executables; signal?: AbortSignal; runner?: MediaRunner; contactSheets?: boolean;
  onDirectory?: (id: string) => void;
  /** Backend-owned native inventory, reusable within this exact extraction. */
  nativeSource?: NativeEvidenceSource;
}

/** Remove only the exact generated evidence attempt, never originals or committed assets. */
export async function cleanupEvidenceFolder(managedRoot: string, id: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(id)) throw new EvidenceError('UNSAFE_OUTPUT_PATH', 'Invalid evidence attempt ID.');
  const root = await realpath(managedRoot);
  const cache = path.join(root, 'cache', 'evidence');
  const target = path.join(cache, id);
  try {
    for (const candidate of [path.join(root, 'cache'), cache, target]) {
      if ((await lstat(candidate)).isSymbolicLink() || !inside(root, await realpath(candidate))) throw new EvidenceError('UNSAFE_OUTPUT_PATH', 'Evidence cleanup cannot follow links or escape managed storage.');
    }
    await rm(target, {recursive: true, force: false});
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

export function createMediaRunner(executables: Executables, timeoutMs = 120_000): MediaRunner {
  return (tool, args, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) {reject(new EvidenceError('CANCELLED', 'Evidence operation cancelled.')); return;}
    const startedAtUtc = new Date().toISOString(); const started = Date.now();
    // Only this child receives these basic OS settings; application/provider
    // credentials are not inherited by the media worker.
    const env: NodeJS.ProcessEnv = {};
    for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP']) if (process.env[key]) env[key] = process.env[key];
    const child = spawn(executables[tool], args, {shell: false, windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe']});
    let stdout = ''; let stderr = ''; let error: Error | null = null; let settled = false;
    const stop = (reason: Error) => {error ??= reason; child.kill();};
    const timer = setTimeout(() => stop(new EvidenceError('PROCESS_TIMEOUT', 'Bounded media operation timed out.')), timeoutMs);
    const abort = () => stop(new EvidenceError('CANCELLED', 'Evidence operation cancelled.'));
    signal?.addEventListener('abort', abort, {once: true});
    const finish = (failure: Error | null, exitCode: number | null) => {
      if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort);
      if (failure) reject(failure);
      else resolve({stdout, stderr, evidence: {tool, arguments: args, startedAtUtc, durationMs: Date.now() - started, exitCode}});
    };
    child.stdout.on('data', chunk => {stdout += chunk.toString(); if (stdout.length > 2_000_000) stop(new EvidenceError('OUTPUT_LIMIT', 'Media stdout exceeded its bound.'));});
    child.stderr.on('data', chunk => {stderr += chunk.toString(); if (stderr.length > 2_000_000) stop(new EvidenceError('OUTPUT_LIMIT', 'Media diagnostics exceeded their bound.'));});
    child.on('error', failure => finish(failure, null));
    child.on('close', code => finish(error ?? (code === 0 ? null : new EvidenceError('MEDIA_FAILED', `Evidence media command exited ${code}.`)), code));
  });
}

const inside = (root: string, target: string) => {
  const relative = path.relative(root, target);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};
async function safeSource(managedRoot: string, source: SourceDescription) {
  const root = await realpath(managedRoot);
  const assets = await realpath(path.join(root, 'assets'));
  const resolved = await realpath(source.path);
  if (!inside(root, assets) || !inside(assets, resolved)) throw new EvidenceError('UNSAFE_SOURCE_PATH', 'Evidence source must be inside the managed immutable assets root.');
  if (!(await stat(resolved)).isFile()) throw new EvidenceError('INVALID_SOURCE', 'Source is not a regular managed asset.');
  return {root, sourcePath: resolved};
}
async function safeDirectory(root: string, components: string[]) {
  let current = root;
  for (const component of components) {
    if (!/^[a-zA-Z0-9_-]+$/.test(component)) throw new EvidenceError('UNSAFE_OUTPUT_PATH', 'Unsafe evidence directory component.');
    const candidate = path.join(current, component);
    try {if ((await lstat(candidate)).isSymbolicLink()) throw new EvidenceError('UNSAFE_OUTPUT_PATH', 'Evidence directories cannot be reparse links.');}
    catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;}
    await mkdir(candidate, {recursive: false}).catch(error => {if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;});
    current = await realpath(candidate);
    if (!inside(root, current)) throw new EvidenceError('UNSAFE_OUTPUT_PATH', 'Evidence output escaped its managed root.');
  }
  return current;
}
async function sha256(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
function seconds(timeUs: number) {return (timeUs / 1_000_000).toFixed(6);}
export function approvedMaskFilters(source: SourceDescription, policy: PrivacyPolicy) {
  validateSource(source); validatePrivacyPolicy(policy, source);
  return policy.masks.map(mask => {
    const rect = pixelRegion(mask.rect, source.width, source.height);
    return `drawbox=x=${rect.x}:y=${rect.y}:w=${rect.w}:h=${rect.h}:color=black:t=fill:enable='gte(t,${seconds(source.startTimeUs + mask.startUs)})*lt(t,${seconds(source.startTimeUs + mask.endUs)})'`;
  });
}
export function extractPts(stderr: string, source: SourceDescription) {
  const match = /\bn:\s*0\s+pts:\s*(-?\d+)\s+pts_time:/m.exec(stderr);
  if (!match) throw new EvidenceError('TIMESTAMP_UNVERIFIED', 'FFmpeg did not report the extracted frame PTS.');
  const ticks = BigInt(match[1]);
  const timeUs = source.timing ? roundedUs(ticks-BigInt(source.timing.firstPts),source.timebase) : roundedUs(ticks,source.timebase)-source.startTimeUs;
  if (!Number.isSafeInteger(timeUs) || timeUs < 0 || timeUs >= source.durationUs) throw new EvidenceError('TIMESTAMP_UNVERIFIED', 'Reported frame time is outside the source interval.');
  return {ticks: match[1], timeUs};
}
async function imageInfo(file: string, run: MediaRunner, signal?: AbortSignal) {
  const result = await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', file], signal);
  const value = JSON.parse(result.stdout); const stream = value.streams?.[0];
  if (!stream || !Number.isSafeInteger(stream.width) || !Number.isSafeInteger(stream.height) || stream.width < 1 || stream.height < 1) throw new EvidenceError('INVALID_IMAGE', 'Extracted image dimensions are unavailable.');
  return {width: stream.width as number, height: stream.height as number, evidence: result.evidence};
}

/** Longest edge sent to a Director for a whole frame (1280 keeps 1080p screen text legible). */
export const EVIDENCE_MAX_WIDTH = 1280;
export async function extractEvidence(options: ExtractOptions) {
  let source = validateSource(options.source); const mode = options.mode ?? 'APPROVED'; validatePrivacyPolicy(options.privacy, source, mode);
  const requests = validateSampling(options.requests, source);
  if (source.width * source.height > 34_000_000 || source.width * source.height * requests.length > 500_000_000) throw new EvidenceError('EVIDENCE_RESOURCE_LIMIT', 'Reduce source resolution or the frame request count.');
  const safe = await safeSource(options.managedRoot, source);
  if (await sha256(safe.sourcePath) !== source.sha256) throw new EvidenceError('SOURCE_HASH_MISMATCH', 'Source changed before evidence extraction.');
  const disk = await statfs(safe.root);
  if (disk.bavail * disk.bsize < source.width * source.height * requests.length * 8 + 512 * 1024 * 1024) throw new EvidenceError('DISK_LOW', 'Insufficient disk headroom for evidence images.');
  const id = randomUUID(); const folder = await safeDirectory(safe.root, ['cache', 'evidence', id]);
  try {
  options.onDirectory?.(id);
  const run = options.runner ?? createMediaRunner(options.executables);
  const native = options.nativeSource ?? await inspectEvidenceSource({managedRoot:options.managedRoot,source,executables:options.executables,runner:run,signal:options.signal,expected:source});
  if(native.source.id!==source.id||native.source.sha256!==source.sha256||await realpath(native.source.path)!==safe.sourcePath||native.source.durationUs!==source.durationUs||native.source.width!==source.width||native.source.height!==source.height||native.source.startTimeUs!==source.startTimeUs||!sameTime('1',native.source.timebase,'1',source.timebase))throw new EvidenceError('SOURCE_TIMING_MISMATCH','Evidence inventory does not match the requested immutable source and clock.');
  source=native.source;
  const paths: Record<string, string> = {}; const artifacts: FrameArtifact[] = []; const commands: CommandEvidence[] = [...native.commands];
  const selected=[...new Map(requests.map(request=>{const frame=displayedFrame(native.inventory,request.timeUs);return [frame.index,frame] as const;})).values()].sort((a,b)=>a.index-b.index);
  // Decode once from the original. Seeking to an arbitrary point would discard
  // a frame whose presentation began earlier but is still displayed at that time.
  const selection=`select='${selected.map(frame=>`eq(n,${frame.index})`).join('+')}'`;
  const masks = mode === 'LOCAL_PREVIEW' ? [] : options.privacy.masks.flatMap(mask=>{
    // A frame held across a privacy boundary is sanitized in its entirety. This
    // conservative envelope also protects requests before/after that boundary.
    const positions=selected.flatMap((frame,index)=>frame.startUs<mask.endUs&&frame.endUs>mask.startUs?[index]:[]);
    if(!positions.length)return [];
    const rect=pixelRegion(mask.rect,source.width,source.height);
    return [`drawbox=x=${rect.x}:y=${rect.y}:w=${rect.w}:h=${rect.h}:color=black:t=fill:enable='between(n,${positions[0]},${positions.at(-1)!})'`];
  });
  const batchPattern=path.join(folder,'sample-%03d.partial.png');
  const decoded=await run('ffmpeg',['-hide_banner','-nostdin','-copyts','-noautorotate','-protocol_whitelist','file,pipe','-i',safe.sourcePath,'-map','0:v:0','-vf',[selection,...masks,'format=rgb24','showinfo'].join(','),'-frames:v',String(selected.length),'-fps_mode','passthrough','-map_metadata','-1','-start_number','0',batchPattern],options.signal);
  commands.push(decoded.evidence);
  const timebaseMatch=/config in time_base:\s*(\d+)\/(\d+)/.exec(decoded.stderr);
  if(!timebaseMatch||!sameTime('1',{num:Number(timebaseMatch[1]),den:Number(timebaseMatch[2])},'1',source.timebase))throw new EvidenceError('TIMESTAMP_UNVERIFIED','Extracted frame timebase differs from the native source inventory.');
  const decodedPts=[...decoded.stderr.matchAll(/\bn:\s*(\d+)\s+pts:\s*(-?\d+)\s+pts_time:/g)];
  if(decodedPts.length!==selected.length||decodedPts.some((match,index)=>Number(match[1])!==index||match[2]!==selected[index].pts))throw new EvidenceError('TIMESTAMP_UNVERIFIED','Extracted frame identities differ from the selected decoded source frames.');
  const batchInfo=await imageInfo(path.join(folder,'sample-000.partial.png'),run,options.signal);commands.push(batchInfo.evidence);
  if(batchInfo.width!==source.width||batchInfo.height!==source.height)throw new EvidenceError('UNCALIBRATED_COORDS','Decoded dimensions differ from the approved privacy coordinate space.');
  for(let index=1;index<selected.length;index++){const info=await imageInfo(path.join(folder,`sample-${String(index).padStart(3,'0')}.partial.png`),run,options.signal);commands.push(info.evidence);if(info.width!==source.width||info.height!==source.height)throw new EvidenceError('UNCALIBRATED_COORDS','A selected frame changed dimensions; privacy coordinates need review.');}
  for (const request of requests) {
    if (options.signal?.aborted) throw new EvidenceError('CANCELLED', 'Evidence extraction cancelled.');
    const frameId = randomUUID(); const partial = path.join(folder, `${frameId}.partial.png`); const output = path.join(folder, `${frameId}.png`);
    const actual=displayedFrame(native.inventory,request.timeUs),batchIndex=selected.findIndex(frame=>frame.index===actual.index);
    await copyFile(path.join(folder,`sample-${String(batchIndex).padStart(3,'0')}.partial.png`),partial);
    await rename(partial, output);
    const maskIds = options.privacy.masks.filter(mask => actual.startUs<mask.endUs&&actual.endUs>mask.startUs).map(mask => mask.id);
    const frame: FrameArtifact = {id: frameId, kind: 'FRAME', sha256: await sha256(output), bytes: (await stat(output)).size, width: batchInfo.width, height: batchInfo.height, parentId: null, requestedTimeUs: request.timeUs, sourceTimeUs: actual.startUs, ptsTicks: actual.pts, nativeFrame:{index:actual.index,sourceEndUs:actual.endUs,selection:'DISPLAYED_DECODED_FRAME_INTERVAL',inventorySha256:source.timing!.inventorySha256}, maskIds, crop: null, delivery: 'LOCAL_ONLY', inspection: 'NOT_INSPECTED'};
    artifacts.push(frame); paths[frameId] = output;
    for (const crop of request.crops ?? []) {
      const cropId = randomUUID(); const rect = pixelRegion(crop.rect, source.width, source.height);
      const cropPartial = path.join(folder, `${cropId}.partial.png`); const cropOutput = path.join(folder, `${cropId}.png`);
      const cropped = await run('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-i', output, '-vf', `crop=${rect.w}:${rect.h}:${rect.x}:${rect.y}`, '-frames:v', '1', '-map_metadata', '-1', '-update', '1', cropPartial], options.signal);
      commands.push(cropped.evidence); await rename(cropPartial, cropOutput);
      artifacts.push({...frame, id: cropId, kind: 'CROP', width: rect.w, height: rect.h, parentId: frameId, crop: crop.rect, sha256: await sha256(cropOutput), bytes: (await stat(cropOutput)).size});
      paths[cropId] = cropOutput;
    }
    // Director frames are stored at most EVIDENCE_MAX_WIDTH wide (crops above keep full resolution): screen text stays
    // readable while each image costs about half the vision tokens. Regions are normalized, so nothing else moves.
    if (frame.width > EVIDENCE_MAX_WIDTH) {
      const scaledPartial = path.join(folder, `${frameId}.scaled.partial.png`);
      const scaled = await run('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-i', output, '-vf', `scale=${EVIDENCE_MAX_WIDTH}:-2:flags=lanczos`, '-frames:v', '1', '-map_metadata', '-1', '-update', '1', scaledPartial], options.signal);
      commands.push(scaled.evidence); await rename(scaledPartial, output);
      const info = await imageInfo(output, run, options.signal); commands.push(info.evidence);
      frame.width = info.width; frame.height = info.height; frame.sha256 = await sha256(output); frame.bytes = (await stat(output)).size;
    }
  }
  const sheets: {artifactId: string; cellWidth: number; cellHeight: number; columns: number; members: {artifactId: string; cell: number}[]}[] = [];
  if (options.contactSheets !== false) {
    const frames = artifacts.filter(item => item.kind === 'FRAME');
    for (let offset = 0; offset < frames.length; offset += 16) {
      const members = frames.slice(offset, offset + 16); const columns = Math.min(4, members.length); const rows = Math.ceil(members.length / columns);
      const sheetId = randomUUID(); const partial = path.join(folder, `${sheetId}.partial.png`); const output = path.join(folder, `${sheetId}.png`);
      const filters = members.map((_, index) => `[${index}:v]scale=320:180:force_original_aspect_ratio=decrease,pad=320:180:(ow-iw)/2:(oh-ih)/2:color=black[t${index}]`);
      const inputs = members.map((_, index) => `[t${index}]`).join('');
      if (members.length > 1) filters.push(`${inputs}xstack=inputs=${members.length}:layout=${members.map((_, index) => `${index % columns * 320}_${Math.floor(index / columns) * 180}`).join('|')}:fill=black[out]`);
      else filters.push('[t0]null[out]');
      const result = await run('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', ...members.flatMap(member => ['-protocol_whitelist', 'file,pipe', '-i', paths[member.id]]), '-filter_complex', filters.join(';'), '-map', '[out]', '-frames:v', '1', '-map_metadata', '-1', '-update', '1', partial], options.signal);
      commands.push(result.evidence); await rename(partial, output);
      artifacts.push({id: sheetId, kind: 'CONTACT_SHEET', sha256: await sha256(output), bytes: (await stat(output)).size, width: columns * 320, height: rows * 180, parentId: null, requestedTimeUs: null, sourceTimeUs: null, ptsTicks: null, maskIds: [...new Set(members.flatMap(member => member.maskIds))], crop: null, delivery: 'LOCAL_ONLY', inspection: 'NOT_INSPECTED'});
      paths[sheetId] = output; sheets.push({artifactId: sheetId, cellWidth: 320, cellHeight: 180, columns, members: members.map((member, cell) => ({artifactId: member.id, cell}))});
    }
  }
  if (await sha256(safe.sourcePath) !== source.sha256) throw new EvidenceError('SOURCE_HASH_MISMATCH', 'Source changed during evidence extraction; artifacts are not accepted.');
  const {path: _privateSourcePath, ...sourceMetadata} = source;
  const manifest: EvidenceManifest = {schemaVersion: '1.0', id, createdAtUtc: new Date().toISOString(), evidenceClass: source.evidenceClass, source: sourceMetadata, privacyPolicyId: options.privacy.id, privacyPolicyVersion: options.privacy.version, privacyApprovalStatus: mode === 'LOCAL_PREVIEW' ? 'PENDING' : 'APPROVED', privacyReviewRequired: options.privacy.reviewRequired, artifacts, deliveries: [], inspections: [], coverage: coverage(source.durationUs, artifacts)};
  const manifestPath = path.join(folder, 'manifest.json'); const partialManifest = path.join(folder, 'manifest.partial.json');
  await writeFile(partialManifest, JSON.stringify({manifest, contactSheets: sheets}, null, 2), {flag: 'wx'}); await rename(partialManifest, manifestPath);
  // Command records and private path mappings remain local, never inside the
  // model-bound manifest. An adapter must provide real delivery receipts later.
  await writeFile(path.join(folder, 'local-execution.json'), JSON.stringify({commands, paths}, null, 2), {flag: 'wx'});
  return {manifest, manifestPath, artifactPaths: paths, contactSheets: sheets, commands};
  } catch (error) {
    try { await cleanupEvidenceFolder(safe.root, id); } catch { /* Caller recovery retains the attempt ID for a safe later retry. */ }
    throw error;
  }
}

function parseSpans(stderr: string, startName: string, endName: string, durationUs: number): Interval[] {
  const spans: Interval[] = []; let start: number | null = null;
  const pattern = new RegExp(`(?:${startName}|${endName}):\\s*(-?[0-9.]+)`, 'g');
  for (const match of stderr.matchAll(pattern)) {
    const time = Math.min(durationUs, Math.max(0, Math.round(Number(match[1]) * 1e6)));
    if (!Number.isFinite(time)) continue;
    if (match[0].startsWith(startName)) start = time;
    else if (start !== null && time > start) {spans.push({startUs: start, endUs: time}); start = null;}
  }
  if (start !== null && start < durationUs) spans.push({startUs: start, endUs: durationUs});
  return spans;
}
export async function analyzeLocalCandidates(options: {managedRoot: string; source: SourceDescription; executables: Executables; signal?: AbortSignal; runner?: MediaRunner}) {
  const source = validateSource(options.source); const safe = await safeSource(options.managedRoot, source);
  if (await sha256(safe.sourcePath) !== source.sha256) throw new EvidenceError('SOURCE_HASH_MISMATCH', 'Source changed before local analysis.');
  const run = options.runner ?? createMediaRunner(options.executables); const commands: CommandEvidence[] = [];
  const visual = await run('ffmpeg', ['-hide_banner', '-nostdin', '-protocol_whitelist', 'file,pipe', '-i', safe.sourcePath, '-map', '0:v:0', '-vf', 'setpts=PTS-STARTPTS,freezedetect=n=-50dB:d=2', '-an', '-f', 'null', '-'], options.signal);
  commands.push(visual.evidence);
  let silenceSpans: Interval[] = [];
  if (source.hasAudio) {
    const audio = await run('ffmpeg', ['-hide_banner', '-nostdin', '-protocol_whitelist', 'file,pipe', '-i', safe.sourcePath, '-map', '0:a:0', '-af', 'asetpts=PTS-STARTPTS,silencedetect=noise=-40dB:d=1.5', '-vn', '-f', 'null', '-'], options.signal);
    commands.push(audio.evidence); silenceSpans = parseSpans(audio.stderr, 'silence_start', 'silence_end', source.durationUs);
  }
  const scenes = await run('ffmpeg', ['-hide_banner', '-nostdin', '-protocol_whitelist', 'file,pipe', '-i', safe.sourcePath, '-map', '0:v:0', '-vf', "setpts=PTS-STARTPTS,select='gt(scene,0.3)',showinfo", '-an', '-f', 'null', '-'], options.signal);
  commands.push(scenes.evidence);
  const sceneTimesUs = [...scenes.stderr.matchAll(/\bpts_time:([0-9.]+)/g)].map(match => Math.round(Number(match[1]) * 1e6)).filter(value => Number.isSafeInteger(value) && value >= 0 && value < source.durationUs);
  if (await sha256(safe.sourcePath) !== source.sha256) throw new EvidenceError('SOURCE_HASH_MISMATCH', 'Source changed during local analysis.');
  return {schemaVersion: '1.0', sourceId: source.id, sourceSha256: source.sha256, evidenceClass: source.evidenceClass, candidates: conservativeCandidates(source.durationUs, {staticSpans: parseSpans(visual.stderr, 'freeze_start', 'freeze_end', source.durationUs), silenceSpans, sceneTimesUs, hasAudio: source.hasAudio}), commands, semanticUnderstanding: false as const};
}
