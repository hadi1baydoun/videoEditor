import {createHash, randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {access, lstat, mkdir, readFile, readdir, realpath, rename, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
import {AppError} from '../core/contracts.js';
import {contentHash} from '../timeline/compile.js';
import type {VisualInterval} from './segment-keys.js';
import {VISUAL_CACHE_PROFILE} from './segment-keys.js';

const require = createRequire(import.meta.url);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const hash = /^[a-f0-9]{64}$/;
const pending = new Map<string, Promise<unknown>>();
export async function sha256(file: string, signal?: AbortSignal) {const digest = createHash('sha256'); for await (const bytes of createReadStream(file)) {if (signal?.aborted) throw new AppError('CANCELLED', 'Renderer resource verification cancelled.'); digest.update(bytes);} return digest.digest('hex');}

async function boundedPath(root: string, target: string) {
  const [base, actual] = await Promise.all([realpath(root), realpath(target)]), relative = path.relative(base, actual);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new AppError('UNSAFE_PATH', 'Visual cache escaped its managed root.', 403);
  return actual;
}
async function subdirectory(root: string, parent: string, name: string) {
  const directory = path.join(parent, name);
  try {if ((await lstat(directory)).isSymbolicLink()) throw new AppError('UNSAFE_PATH', 'Visual cache directories cannot be links.', 403);} catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;}
  // Parent components are already verified. Never create recursive children
  // through an existing junction before checking containment.
  await mkdir(directory).catch(error => {if (error.code !== 'EEXIST') throw error;}); return boundedPath(root, directory);
}
async function atomicJson(directory: string, name: string, value: unknown) {
  const temporary = path.join(directory, `${randomUUID()}.json.partial`);
  await writeFile(temporary, JSON.stringify(value), {flag: 'wx'}); await rename(temporary, path.join(directory, name));
}

/** Hash actual executing resources, including all installed font files because
 * fallback glyph selection (e.g. Arabic) must invalidate old shaped pixels. */
export async function renderResourceHash(serveUrl: string, browserExecutable: string, ffmpeg: string, ffprobe: string, signal?: AbortSignal) {
  const values: Array<[string, string]> = [];
  const collect = async (directory: string, prefix: string, accept: (name: string) => boolean, depth = 0) => {
    if (depth > 8) throw new AppError('RENDER_RESOURCE_LIMIT', 'Renderer resources exceeded their bounded inventory.');
    const entries = (await readdir(directory, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name));
    for (const item of entries) {
      if (signal?.aborted) throw new AppError('CANCELLED', 'Renderer resource verification cancelled.');
      if (item.isSymbolicLink()) throw new AppError('RENDER_RESOURCE_LINK', 'Renderer resources must be concrete local files.');
      const name = `${prefix}/${item.name}`, file = path.join(directory, item.name);
      if (item.isDirectory() && item.name !== 'Installer' && item.name !== 'SetupMetrics') await collect(file, name, accept, depth + 1);
      else if (item.isFile() && accept(item.name)) {values.push([name, await sha256(file, signal)]); if (values.length > 12_000) throw new AppError('RENDER_RESOURCE_LIMIT', 'Renderer resource inventory is too large.');}
    }
  };
  await collect(serveUrl, 'composition', name => /\.(js|html|css|json)$/i.test(name));
  values.push(['browser-launcher', await sha256(browserExecutable, signal)], ['ffmpeg', await sha256(ffmpeg, signal)], ['ffprobe', await sha256(ffprobe, signal)]);
  for (const name of ['dwrite.dll', 'd2d1.dll']) values.push([`windows-rendering/${name}`, await sha256(path.join(process.env.WINDIR ?? 'C:\\Windows', 'System32', name), signal)]);
  // Chrome/Edge put their real engine and ICU resources in version subfolders.
  const browserRoot = path.dirname(browserExecutable);
  for (const item of await readdir(browserRoot, {withFileTypes: true})) if (item.isDirectory() && /^\d+(\.\d+){3}$/.test(item.name)) await collect(path.join(browserRoot, item.name), `browser/${item.name}`, name => /\.(dll|exe|pak|bin|dat)$/i.test(name));
  const compositor = path.dirname(require.resolve('@remotion/compositor-win32-x64-msvc/package.json'));
  await collect(compositor, 'compositor', name => /\.(dll|exe|node|json)$/i.test(name));
  const fontDirectories = [path.join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts'), ...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Windows', 'Fonts')] : [])];
  for (const [index, directory] of fontDirectories.entries()) {try {await access(directory);} catch {if (index === 0) throw new AppError('RENDER_FONTS_MISSING', 'The local font resources could not be verified.'); continue;} await collect(directory, `fonts-${index}`, name => /\.(ttf|ttc|otf|fon)$/i.test(name));}
  return contentHash({profile: VISUAL_CACHE_PROFILE, platform: process.platform, architecture: process.arch, resources: values});
}

export interface NativeMediaTools {ffmpeg: string; ffprobe: string}
export async function validateVisual(file: string, expected: {frames: number; width: number; height: number; fps: number}, tools: NativeMediaTools, signal?: AbortSignal, allowAudio = false) {
  const {run} = await import('../core/media.js');
  const raw = JSON.parse((await run(tools.ffprobe, ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-count_frames', '-show_streams', '-show_format', '-of', 'json', file], {signal})).stdout);
  const videos = raw.streams?.filter((stream: {codec_type: string}) => stream.codec_type === 'video') ?? [], video = videos[0];
  const [num, den] = String(video?.avg_frame_rate ?? '0/1').split('/').map(Number);
  if (videos.length !== 1 || (!allowAudio && raw.streams.length !== 1) || video.codec_name !== 'h264' || video.pix_fmt !== 'yuv420p' || video.color_range !== 'tv' || video.color_space !== 'bt709' || video.color_transfer !== 'bt709' || video.color_primaries !== 'bt709' || video.width !== expected.width || video.height !== expected.height || Number(video.nb_read_frames) !== expected.frames || num / den !== expected.fps || Math.abs(Number(video.start_time ?? 0)) > 0.001 || Math.abs(Number(video.duration) - expected.frames / expected.fps) > 1 / expected.fps + .001) throw new AppError('RENDER_CACHE_INVALID', 'Visual interval failed its exact frame, dimensions, codec or clock checks.');
  await run(tools.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-xerror', '-err_detect', 'explode', '-protocol_whitelist', 'file,pipe', '-i', file, '-map', '0:v:0', '-f', 'null', '-'], {signal, timeoutMs: 30 * 60_000});
  return {sha256: await sha256(file), bytes: (await lstat(file)).size};
}

interface Journal {
  schemaVersion: '1.0'; profile: string; key: string; attemptId: string; processId: number;
  state: 'RENDERING' | 'VALIDATING' | 'READY' | 'FAILED' | 'INVALID';
  createdAt: string; updatedAt: string; startFrame: number; endFrame: number;
  sha256?: string; bytes?: number; error?: string;
}
export interface CacheEntryOptions {
  managedRoot: string; interval: VisualInterval; width: number; height: number; fps: number;
  tools: NativeMediaTools; signal?: AbortSignal;
  onDirectory?: (directory: string) => void | Promise<void>;
  render: (output: string) => Promise<void>;
}
async function resolveEntry(options: CacheEntryOptions): Promise<{file: string; sha256: string; reused: boolean}> {
  const {interval} = options; if (!hash.test(interval.key)) throw new AppError('RENDER_CACHE_INVALID', 'Invalid visual interval identity.');
  const root = await realpath(options.managedRoot), cache = await subdirectory(root, root, 'cache'), namespace = await subdirectory(root, cache, 'visual-segments'), directory = await subdirectory(root, namespace, interval.key);
  await options.onDirectory?.(directory);
  const expected = {frames: interval.endFrame - interval.startFrame, width: options.width, height: options.height, fps: options.fps};
  const attempts = (await readdir(directory, {withFileTypes: true})).filter(entry => entry.isDirectory() && uuid.test(entry.name));
  if (attempts.length > 100) throw new AppError('RENDER_CACHE_ATTEMPT_LIMIT', 'Inspect or clean this repeatedly interrupted visual cache entry before retrying.');
  for (const entry of attempts) {
    if (options.signal?.aborted) throw new AppError('CANCELLED', 'Visual render cancelled.');
    const folder = await boundedPath(root, path.join(directory, entry.name)); let journal: Journal;
    try {const file = await boundedPath(root, path.join(folder, 'journal.json')); if ((await lstat(file)).size > 16_384) continue; journal = JSON.parse(await readFile(file, 'utf8'));} catch (error) {if (error instanceof AppError) throw error; continue;}
    // Interrupted entries are never inferred complete from an MP4 filename.
    if (journal.state !== 'READY' || journal.schemaVersion !== '1.0' || journal.profile !== VISUAL_CACHE_PROFILE || journal.attemptId !== entry.name || journal.key !== interval.key || journal.startFrame !== interval.startFrame || journal.endFrame !== interval.endFrame || !hash.test(journal.sha256 ?? '')) continue;
    try {
      const file = await boundedPath(root, path.join(folder, 'visual.mp4'));
      if (!(await lstat(file)).isFile() || await sha256(file) !== journal.sha256) throw new AppError('RENDER_CACHE_INVALID', 'Cached pixels changed.');
      const verified = await validateVisual(file, expected, options.tools, options.signal);
      if (verified.sha256 !== journal.sha256 || verified.bytes !== journal.bytes) throw new AppError('RENDER_CACHE_INVALID', 'Cached pixels changed during validation.');
      return {file, sha256: verified.sha256, reused: true};
    } catch (error) {
      if (options.signal?.aborted || error instanceof AppError && error.code === 'UNSAFE_PATH') throw error;
      await atomicJson(folder, 'journal.json', {...journal, state: 'INVALID', updatedAt: new Date().toISOString(), error: 'INTEGRITY_OR_DECODE_FAILED'});
    }
  }
  const attemptId = randomUUID(), folder = await subdirectory(root, directory, attemptId), createdAt = new Date().toISOString();
  let journal: Journal = {schemaVersion: '1.0', profile: VISUAL_CACHE_PROFILE, key: interval.key, attemptId, processId: process.pid, state: 'RENDERING', createdAt, updatedAt: createdAt, startFrame: interval.startFrame, endFrame: interval.endFrame};
  await atomicJson(folder, 'journal.json', journal);
  const partial = path.join(folder, 'rendering.mp4'), file = path.join(folder, 'visual.mp4');
  try {
    await options.render(partial); journal = {...journal, state: 'VALIDATING', updatedAt: new Date().toISOString()}; await atomicJson(folder, 'journal.json', journal);
    await boundedPath(root, partial); const verified = await validateVisual(partial, expected, options.tools, options.signal);
    await rename(partial, file); journal = {...journal, state: 'READY', ...verified, updatedAt: new Date().toISOString()}; await atomicJson(folder, 'journal.json', journal);
    return {file, sha256: verified.sha256, reused: false};
  } catch (error) {await atomicJson(folder, 'journal.json', {...journal, state: 'FAILED', updatedAt: new Date().toISOString(), error: options.signal?.aborted ? 'CANCELLED' : 'RENDER_OR_VALIDATION_FAILED'}); throw error;}
}
/**
* Not called. Every render starts from the recording itself — finished visual pieces from
 * earlier renders are purged first, so no older pixels can ever be stitched into a new video. A piece another job is
 * rendering or validating right now (journal RENDERING/VALIDATING, written in the last 30 minutes) is left alone.
 */
export async function purgeVisualCache(managedRoot: string) {
  const {rm} = await import('node:fs/promises');
  const root = await realpath(managedRoot); let namespace: string;
  try {namespace = await boundedPath(root, path.join(root, 'cache', 'visual-segments'));} catch {return {removed: 0};}
  let removed = 0; const fresh = Date.now() - 30 * 60_000;
  for (const key of await readdir(namespace, {withFileTypes: true})) {
    if (!key.isDirectory() || !hash.test(key.name)) continue;
    const directory = path.join(namespace, key.name); let busy = false;
    for (const attempt of await readdir(directory, {withFileTypes: true}).catch(() => [])) {
      if (!attempt.isDirectory()) continue;
      try {const j = JSON.parse(await readFile(path.join(directory, attempt.name, 'journal.json'), 'utf8')) as Journal; if ((j.state === 'RENDERING' || j.state === 'VALIDATING') && Date.parse(j.updatedAt) > fresh) busy = true;} catch {/* unreadable journal: not in use */}
    }
    if (busy) continue;
    await boundedPath(root, directory); await rm(directory, {recursive: true, force: true}).catch(() => {}); removed++;
  }
  return {removed};
}
export async function cachedVisualInterval(options: CacheEntryOptions) {
  const key = `${path.resolve(options.managedRoot)}:${options.interval.key}`, previous = pending.get(key);
  const result = (async () => {if (previous) await previous.catch(() => {}); return resolveEntry(options);})(); pending.set(key, result);
  try {return await result;} finally {if (pending.get(key) === result) pending.delete(key);}
}

/** All files have just passed SHA + full decode checks. Native concatenation
 * copies video packets; audio is independently rendered from current approval. */
export async function assembleVisualIntervals(options: {entries: Array<{file: string; sha256: string}>; workingDirectory: string; outputPath: string; frames: number; width: number; height: number; fps: number; tools: NativeMediaTools; audioPath?: string; signal?: AbortSignal}) {
  const {run} = await import('../core/media.js');
  for (const entry of options.entries) if (await sha256(entry.file) !== entry.sha256) throw new AppError('RENDER_CACHE_CHANGED', 'A visual interval changed before assembly.');
  const list = path.join(options.workingDirectory, 'visual-concat.txt');
  // FFmpeg concat quoting is not shell quoting. These are our verified local paths.
  const quote = (file: string) => file.replaceAll('\\', '/').replaceAll("'", "'\\''");
  await writeFile(list, options.entries.map(entry => `file '${quote(entry.file)}'`).join('\n') + '\n', {flag: 'wx'});
  const args = ['-hide_banner', '-nostdin', '-v', 'error', '-f', 'concat', '-safe', '0', '-protocol_whitelist', 'file,pipe', '-i', list];
  if (options.audioPath) args.push('-protocol_whitelist', 'file,pipe', '-i', options.audioPath);
  args.push('-map', '0:v:0');
  // The sound fades out over the last 1.5 s, ending with the final frame.
  if (options.audioPath) {const seconds = options.frames / options.fps, start = Math.max(0, seconds - 1.5); args.push('-map', '1:a:0', '-af', `afade=t=out:st=${start.toFixed(3)}:d=${Math.min(1.5, seconds).toFixed(3)}`, '-c:a', 'aac', '-b:a', '320k', '-ar', '48000');} else args.push('-an');
  args.push('-c:v', 'copy', '-t', String(options.frames / options.fps), '-movflags', '+faststart', '-n', options.outputPath);
  await run(options.tools.ffmpeg, args, {signal: options.signal, timeoutMs: 30 * 60_000});
  await validateVisual(options.outputPath, options, options.tools, options.signal, Boolean(options.audioPath));
}
