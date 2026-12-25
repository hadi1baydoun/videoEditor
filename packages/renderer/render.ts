import {createHash,randomUUID} from 'node:crypto';
import {DRAFT_RENDER_SCALE} from './types.js';
import {access, mkdir, readFile, realpath, writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {AppError} from '../core/contracts.js';
import {compileTimeline, contentHash} from '../timeline/compile.js';
import {applyApprovedProduction} from '../timeline/production.js';
import {timelinePlanSchema, type TimelinePlan} from '../timeline/schemas.js';
import type {ApprovedProduction, CompileContext, CompiledTimeline, TimelineSource} from '../timeline/types.js';
import type {CompositionProps, RenderBrand, RenderSegment} from './types.js';
import type {PlaybackMap} from '../ingest/lookup.js';
import {lookupProxyFrame} from '../ingest/lookup.js';
import {z} from 'zod';
import {assembleVisualIntervals, cachedVisualInterval, renderResourceHash} from './segment-cache.js';
import {visualIntervals, VISUAL_CACHE_PROFILE, type VisualCacheReport} from './segment-keys.js';

/**
 * Decoded-frame cache for <OffthreadVideo> ("No frame found at position …" on a 2560×1440 recording).
 * A fixed 64 MB held only ~4 decoded 1440p frames (RGBA, ~15 MB each); with several render threads asking at once, a frame
 * was evicted between decoding and being handed over, and the render stopped. The cache now holds enough frames for every
 * thread to look ahead, sized by the largest video and the thread count, and kept within the machine's free memory.
 */
export function videoCacheBytes(sizes: Iterable<{width: number; height: number}>, concurrency: number) {
  let pixels = 1920 * 1080;
  for (const s of sizes) if (s.width > 0 && s.height > 0) pixels = Math.max(pixels, s.width * s.height);
  const threads = Math.max(2, Math.min(8, concurrency)), wanted = pixels * 4 * (threads + concurrency) * 8, MB = 1024 * 1024;
  const room = Math.max(512 * MB, Math.floor(os.freemem() * 0.35));
  return Math.round(Math.max(512 * MB, Math.min(wanted, room, 6 * 1024 * MB)));
}

export const ENGINE_VERSION = 'remotion-4.0.529';
const bundles = new Map<string, Promise<string>>();
const bundleRun = `${process.pid}-${randomUUID()}`;

export interface RenderOptions {
  /** Video output: the 1280×720 canvas is rendered at this scale (project preview size); default DRAFT_RENDER_SCALE. */
  renderScale?: number;
  /** Enhanced source derivatives served for sources (identity recorded in the manifest and cache keys). */
  sourceVariants?: Record<string, {assetId: string; sha256: string; width: number; height: number; params: unknown}>;
  plan: TimelinePlan;
  map: RenderSegment[];
  durationInFrames: number;
  assetUrls: Record<string, string>;
  assetSizes?: Record<string, {width: number; height: number}>;
  outputPath: string;
  browserExecutable?: string;
  concurrency?: number;
  /** DRAFT: JPEG frames, CRF 18 veryfast. FINAL: PNG frames, CRF 16 medium (the final export's encode; Export reuses the file). */
  encode?: 'DRAFT' | 'FINAL';
  signal?: AbortSignal;
  onProgress?: (progress: number) => void;
  sourceMetadata?: TimelineSource[];
  compileContext?: CompileContext;
  approvedProduction?: ApprovedProduction;
  playbackMaps?: Record<string, PlaybackMap>;
  brand?: RenderBrand;
  managedRoot?: string;
  onCacheDirectory?: (directory: string) => void | Promise<void>;
  onVisualCacheDirectory?: (directory: string) => void | Promise<void>;
  /** Sound effects (audio.sfx): the locally synthesized asset of each sound used. */
  sfxAssets?: Record<string, string>;
}
const brandSchema = z.object({fontFamily:z.enum(['Arial','Segoe UI','Georgia','Trebuchet MS']).optional(),wordmark: z.string().trim().min(1).max(60).refine(s => !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s)), primary: z.string().regex(/^#[0-9a-f]{6}$/i), accent: z.string().regex(/^#[0-9a-f]{6}$/i), background: z.string().regex(/^#[0-9a-f]{6}$/i), text: z.string().regex(/^#[0-9a-f]{6}$/i), logoAssetId: z.string().uuid().optional(), badge: z.boolean().optional()}).strict();
export function validateRenderPlaybackMaps(maps: Record<string, PlaybackMap>, sources: TimelineSource[], ids: string[], requireAll = false) {
  const hashes: Record<string, string> = {};
  for (const id of ids) {
    const map = maps[id], source = sources.find(s => s.id === id);
    if (!map) {if (requireAll) throw new AppError('NORMALIZATION_REQUIRED', 'Real source playback needs its verified native-to-proxy frame map.'); continue;}
    const sar = map.sourceSampleAspectRatio ?? {num: 1, den: 1};
    if (![sar.num, sar.den].every(value => Number.isSafeInteger(value) && value > 0) || sar.num / sar.den < 1 / 16 || sar.num / sar.den > 16) throw new AppError('INVALID_PLAYBACK_MAP', 'The native source sample aspect ratio is invalid.');
    if (!source || map.schemaVersion !== '1.0' || map.sourceSha256 !== source.sha256 || !/^[a-f0-9]{64}$/i.test(map.proxySha256) || map.sourceDurationUs !== source.durationUs || map.fps !== 30 || !Number.isSafeInteger(map.proxyFrameCount) || map.proxyFrameCount < 1 || map.proxyFrameCount > 2_000_000 || !map.runs.length || map.runs.length > 2_000_000 || ![0, 90, 180, 270].includes(map.orientation.rotationCcw)) throw new AppError('INVALID_PLAYBACK_MAP', 'Source playback mapping does not match verified metadata.');
    const matrices = {0: [1, 0, 0, 0, 1, 0], 90: [0, 1, 0, -1, 0, 1], 180: [-1, 0, 1, 0, -1, 1], 270: [0, -1, 1, 1, 0, 0]};
    if (JSON.stringify(map.orientation.sourceToProxy) !== JSON.stringify(matrices[map.orientation.rotationCcw])) throw new AppError('INVALID_PLAYBACK_MAP', 'The proxy orientation is not an approved orthogonal source transform.');
    let end = -1, proxyEnd = -1;
    for (const run of map.runs) {if (run.length !== 5 || run.some(v => !Number.isSafeInteger(v) || v < 0) || run[0] < end || run[1] <= run[0] || run[1] > map.sourceDurationUs || run[2] < proxyEnd || run[3] <= run[2] || run[3] > map.proxyFrameCount) throw new AppError('INVALID_PLAYBACK_MAP', 'Native playback intervals must remain ordered, bounded and immutable.'); end = run[1]; proxyEnd = run[3];}
    lookupProxyFrame(map, map.runs[0][0]); hashes[id] = contentHash(map);
  }
  return hashes;
}

export function validateLocalAssetUrl(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new AppError('INVALID_RENDER_ASSET', 'Render assets must be loopback HTTP URLs.'); }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password || url.hash || !/^\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(url.pathname)) {
    throw new AppError('INVALID_RENDER_ASSET', 'Render assets must use opaque paths on the application loopback server.');
  }
  for (const key of url.searchParams.keys()) if (key !== 'token') throw new AppError('INVALID_RENDER_ASSET', 'Only a scoped render token is permitted in asset queries.');
  if (url.searchParams.getAll('token').length !== 1 || !/^[a-f0-9]{64}$/i.test(url.searchParams.get('token') ?? '')) throw new AppError('INVALID_RENDER_ASSET', 'A scoped render token is required.');
  return url.href;
}

async function sourceDirectory() {
  const candidates = [path.dirname(fileURLToPath(import.meta.url)), path.resolve(process.cwd(), 'packages/renderer')];
  for (const directory of candidates) {
    try { await access(path.join(directory, 'index.tsx')); return directory; } catch { /* Try the repository source shipped beside dist. */ }
  }
  throw new AppError('RENDER_SOURCE_MISSING', 'Renderer source is unavailable. Launch from the application repository root.', 500);
}

export async function managedBundleDirectory(managedRoot: string | undefined, namespace: string, hash: string, runId: string) {
  if (!/^[a-z0-9-]+$/.test(namespace) || !/^[a-f0-9]{64}$/.test(hash) || !/^[a-z0-9-]+$/.test(runId)) throw new AppError('UNSAFE_PATH', 'Invalid render cache identity.', 403);
  const root = path.resolve(managedRoot ?? path.join(process.env.LOCALAPPDATA ?? os.tmpdir(), 'AlgonneyVideoFactory'));
  await mkdir(root, {recursive: true}); const verifiedRoot = await realpath(root); let directory = verifiedRoot;
  for (const component of ['cache', namespace, hash, runId]) {directory = path.join(directory, component); await mkdir(directory, {recursive: true}); directory = await realpath(directory); const relative = path.relative(verifiedRoot, directory); if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new AppError('UNSAFE_PATH', 'Render cache escaped the configured managed data root.', 403);}
  return directory;
}
async function localBundle(options: Pick<RenderOptions, 'managedRoot' | 'onCacheDirectory'>) {
  const directory = await sourceDirectory();
  const files = ['index.tsx', 'composition.tsx', 'types.ts', 'layers.tsx', 'visual-state.ts', 'graphics.tsx', 'style.ts', '../scenes/scene.tsx', '../ingest/lookup.ts', '../ingest/model.ts', '../timeline/motion.ts', '../timeline/source-clock.ts'];
  const hash = createHash('sha256').update(ENGINE_VERSION);
  for (const file of files) hash.update(await readFile(path.join(directory, file)));
  const content = hash.digest('hex'), key = `${path.resolve(options.managedRoot ?? path.join(process.env.LOCALAPPDATA ?? os.tmpdir(), 'AlgonneyVideoFactory'))}:${content}`;
  let promise = bundles.get(key);
  if (promise) {
    try {await access(path.join(await promise, 'index.html'));}
    catch {bundles.delete(key); promise = undefined;}
  }
  if (!promise) {
    promise = (async () => {
      const {bundle} = await import('@remotion/bundler');
      const cacheRoot = await managedBundleDirectory(options.managedRoot, 'remotion', content, bundleRun);
      await options.onCacheDirectory?.(cacheRoot);
      const serveUrl = await bundle({
        entryPoint: path.join(directory, 'index.tsx'), outDir: cacheRoot, publicDir: null, enableCaching: true,
        // NodeNext source imports intentionally use .js suffixes. Resolve those
        // suffixes to the authored TS/TSX while bundling the same composition.
        webpackOverride: config => ({...config, resolve: {...config.resolve, extensionAlias: {...config.resolve?.extensionAlias, '.js': ['.js', '.ts', '.tsx']}}}),
      });
      const htmlFile = path.join(serveUrl, 'index.html');
      const html = await readFile(htmlFile, 'utf8');
      // Only trusted code is bundled; all user strings become escaped JSX text. The
      // browser may fetch local media/compositor data, but no remote assets/fonts.
      const csp = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http://127.0.0.1:*; media-src 'self' blob: http://127.0.0.1:*; connect-src 'self' http://127.0.0.1:*; font-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
      if (!/<head(?:\s[^>]*)?>/i.test(html)) throw new AppError('RENDER_CSP_FAILED', 'The renderer bundle could not be restricted to local assets.', 500);
      await writeFile(htmlFile, html.replace(/<head(?:\s[^>]*)?>/i, (head) => `${head}<meta http-equiv="Content-Security-Policy" content="${csp}">`), 'utf8');
      return serveUrl;
    })().catch((error) => { bundles.delete(key); throw error; });
    bundles.set(key, promise);
  }
  const bundleDirectory = await promise; await options.onCacheDirectory?.(bundleDirectory); return bundleDirectory;
}

export async function findBrowser(explicit?: string) {
  const candidates = explicit ? [explicit] : [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  for (const candidate of candidates) {
    try { await access(candidate); return candidate; } catch { /* No automatic browser download. */ }
  }
  throw new AppError('BROWSER_MISSING', 'Install or configure a supported local Chrome/Edge browser before rendering.', 503);
}

const encodeOf = (encode: 'DRAFT' | 'FINAL' | undefined) => encode === 'FINAL' ? {imageFormat: 'png' as const, crf: 21, x264Preset: 'slow' as const} : {imageFormat: 'jpeg' as const, jpegQuality: 95, crf: 18, x264Preset: 'veryfast' as const};
export async function renderComposition(options: RenderOptions): Promise<{engineVersion: string; renderManifest: CompiledTimeline['manifest']; sourceMap: CompiledTimeline['map']}> {
  const plan = timelinePlanSchema.parse(options.plan);
  if (options.signal?.aborted) throw new AppError('JOB_CANCELLED', 'Render cancelled.');
  if ((plan.operations?.length || options.compileContext || options.approvedProduction) && !options.sourceMetadata) throw new AppError('MISSING_SOURCE_METADATA', 'Registered operations require verified source hashes, dimensions and durations.');
  const fallbackSources = [...new Set(plan.segments.map(s => s.assetId))].map(id => ({id, sha256: '0'.repeat(64), durationUs: Math.max(...plan.segments.filter(s => s.assetId === id).map(s => s.outUs)), width: options.assetSizes?.[id]?.width ?? plan.width, height: options.assetSizes?.[id]?.height ?? plan.height}));
  const compiled = applyApprovedProduction(compileTimeline(plan, options.sourceMetadata ?? fallbackSources, options.compileContext), options.approvedProduction, options.sourceMetadata ?? fallbackSources, options.compileContext);
  const playbackMaps = options.playbackMaps ?? {}, playbackMapHashes = validateRenderPlaybackMaps(playbackMaps, options.sourceMetadata ?? fallbackSources, compiled.usedAssetIds, plan.evidenceClass === 'REAL_OWNER_MEDIA');
  // Every clip, close view and spotlight layer draws from the
  // project's own recording with exactly this fingerprint — the clip's compiled source hash, the verified source record and
  // its playback copy's map must all agree, or the render stops. Cached pieces are keyed by the same hashes, so a piece made
  // from another take or file can never be reused.
  const sourceFileHashes: Record<string, string> = {};
  if (options.sourceMetadata) for (const clip of compiled.map) {
    const expected = options.sourceMetadata.find(s => s.id === clip.assetId)?.sha256, map = playbackMaps[clip.assetId];
    if (!expected || clip.sourceSha256 !== expected || (map && map.sourceSha256 !== expected)) throw new AppError('SOURCE_LOCK_MISMATCH', 'A clip does not come from the exact recording of this project (its file fingerprint differs). Nothing was rendered.');
    sourceFileHashes[clip.assetId] = expected;
  }
  // The corner badge is a draft-only overlay — never burned into a final export.
  const brand = options.brand ? {...brandSchema.parse(options.brand), badge: options.encode !== 'FINAL' && options.brand.badge !== false} : undefined;
  if (!Number.isInteger(options.durationInFrames) || options.durationInFrames !== compiled.durationInFrames || options.map.length !== compiled.map.length) throw new AppError('INVALID_TIMELINE', 'Compiled render map does not match its plan.');
  const assetUrls: Record<string, string> = {};
  for (const [index, segment] of options.map.entries()) {
    const expected = compiled.map[index];
    if (expected.assetId !== segment.assetId || expected.inUs !== segment.inUs || expected.outUs !== segment.outUs || expected.rate !== segment.rate || expected.outputStartFrame !== segment.outputStartFrame || expected.outputEndFrame !== segment.outputEndFrame || (expected.kind === 'HOLD' && (!('kind' in segment) || segment.kind !== 'HOLD'))) throw new AppError('INVALID_TIMELINE', 'Compiled render map does not match its plan.');
    const url = options.assetUrls[segment.assetId];
    if (!url) throw new AppError('MISSING_RENDER_ASSET', 'A render source is unavailable.');
    assetUrls[segment.assetId] = validateLocalAssetUrl(url);
    if (new URL(url).pathname.slice(1) !== segment.assetId) throw new AppError('INVALID_RENDER_ASSET', 'Asset URL does not match the compiled source.');
  }
  for (const audio of compiled.audioTracks) {
    const url = options.assetUrls[audio.assetId]; if (!url || new URL(validateLocalAssetUrl(url)).pathname.slice(1) !== audio.assetId) throw new AppError('MISSING_RENDER_AUDIO', 'The approved measured audio asset is unavailable on the scoped server.');
    assetUrls[audio.assetId] = url;
  }
  if (brand?.logoAssetId) {const url = options.assetUrls[brand.logoAssetId]; if (!url || new URL(validateLocalAssetUrl(url)).pathname.slice(1) !== brand.logoAssetId) throw new AppError('MISSING_BRAND_ASSET', 'The approved local raster logo is unavailable.'); assetUrls[brand.logoAssetId] = url;}
  // Sound effects: each used sound's synthesized asset must be served like any other audio.
  const sfxUsed = [...new Set(compiled.effects.filter(e => e.operation.op === 'audio.sfx').map(e => (e.operation.params as {sound: string}).sound))], sfxAssets: Record<string, string> = {};
  for (const sound of sfxUsed) {const id = options.sfxAssets?.[sound], url = id ? options.assetUrls[id] : undefined; if (!id || !url || new URL(validateLocalAssetUrl(url)).pathname.slice(1) !== id) throw new AppError('MISSING_RENDER_AUDIO', `The ${sound.toLowerCase()} sound effect is unavailable.`); assetUrls[id] = url; sfxAssets[sound] = id;}
  const sfxCount = sfxUsed.length;
  const assetSizes = options.assetSizes ?? {};
  for (const size of Object.values(assetSizes)) if (!Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width <= 0 || size.height <= 0) throw new AppError('INVALID_RENDER_ASSET', 'Invalid source dimensions.');
  for (const source of options.sourceMetadata ?? []) if (assetSizes[source.id] && (assetSizes[source.id].width !== source.width || assetSizes[source.id].height !== source.height)) throw new AppError('INVALID_RENDER_ASSET', 'Render geometry differs from verified source metadata.');
  // Video output: the pixel size follows the project's preview setting (the 1280×720 canvas scaled), not a fixed multiplier.
  const scale = options.renderScale ?? DRAFT_RENDER_SCALE, outWidth = Math.round(plan.width * scale), outHeight = Math.round(plan.height * scale);
  const inputProps: CompositionProps = {generatedScenes:Object.fromEntries((options.sourceMetadata??[]).filter(s=>s.generatedScene).map(s=>[s.id,s.generatedScene!])),renderSize: {width: outWidth, height: outHeight}, ...(compiled.sourceAudio ? {sourceAudio: compiled.sourceAudio} : {}), ...(options.sourceVariants && Object.keys(options.sourceVariants).length ? {sourceVariants: Object.fromEntries(Object.entries(options.sourceVariants).map(([id, v]) => [id, v.sha256]))} : {}), plan, map: compiled.map, clips: compiled.map, effects: compiled.effects, transitions: compiled.transitions, privacyPolicies: compiled.privacyPolicies, audioTracks: compiled.audioTracks, playbackMaps, brand, durationInFrames: options.durationInFrames, assetUrls, assetSizes, ...(sfxCount ? {sfxAssets} : {}), ...(compiled.contentRegions ? {contentRegions: compiled.contentRegions} : {}), ...(compiled.cleanup ? {cleanup: compiled.cleanup} : {})};
  const browserExecutable = await findBrowser(options.browserExecutable);
  const serveUrl = await localBundle(options);
  if (options.signal?.aborted) throw new AppError('JOB_CANCELLED', 'Render cancelled.');
  const {makeCancelSignal, renderMedia, selectComposition, openBrowser} = await import('@remotion/renderer');
  // One browser for the whole render. The video is rendered in many
  // cached pieces; each piece used to start its own Chrome, which cost seconds per piece.
  const browser = await openBrowser('chrome', {browserExecutable, chromeMode: 'chrome-for-testing'}), extraBrowsers: Array<typeof browser> = [];
  const {cancel, cancelSignal} = makeCancelSignal();
  const onAbort = () => cancel();
  options.signal?.addEventListener('abort', onAbort, {once: true});
  try {
    const composition = await selectComposition({serveUrl, id: 'FactoryDraft', inputProps, browserExecutable, chromeMode: 'chrome-for-testing', timeoutInMilliseconds: 60_000, puppeteerInstance: browser});
    if (options.signal?.aborted) throw new AppError('JOB_CANCELLED', 'Render cancelled.');
    await mkdir(path.dirname(options.outputPath), {recursive: true});
    const common = {
      serveUrl, inputProps, browserExecutable, chromeMode: 'chrome-for-testing' as const, concurrency: options.concurrency ?? 2, puppeteerInstance: browser,
      hardwareAcceleration: 'disable' as const, overwrite: false, offthreadVideoThreads: Math.max(2, Math.min(8, options.concurrency ?? 2)),
      mediaCacheSizeInBytes: 128 * 1024 * 1024, offthreadVideoCacheSizeInBytes: videoCacheBytes([...Object.values(assetSizes), ...Object.values(options.sourceVariants ?? {})], options.concurrency ?? 2),
      licenseKey: null, isProduction: false, cancelSignal, timeoutInMilliseconds: 60_000, scale,
    };
    let visualCache: VisualCacheReport | undefined;
    // A managed root and verified source identities are mandatory for reusable
    // pixels. Legacy adapter callers retain their original uncached behavior.
    if (options.managedRoot && options.sourceMetadata?.length && options.sourceMetadata.every(source => /^[a-f0-9]{64}$/.test(source.sha256) && source.sha256 !== '0'.repeat(64))) {
      const {tools, run} = await import('../core/media.js'), native = await tools(), began = Date.now();
      const baseResources = await renderResourceHash(serveUrl, browserExecutable, native.ffmpeg, native.ffprobe, options.signal), resourceHash = options.encode === 'FINAL' ? contentHash({resources: baseResources, encode: 'PNG_BT709_H264_CRF21_SLOW'}) : baseResources;
      let logoHash: string | null = null;
      if (brand?.logoAssetId) {
        const response = await fetch(assetUrls[brand.logoAssetId], {redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(options.signal ? [options.signal] : [])])});
        if (!response.ok || !response.body) throw new AppError('MISSING_BRAND_ASSET', 'The approved logo could not be verified.');
        const digest = createHash('sha256'); let bytes = 0;
        for await (const chunk of response.body) {bytes += chunk.length; if (bytes > 8 * 1024 * 1024) {await response.body.cancel().catch(() => {}); throw new AppError('BRAND_ASSET_LIMIT', 'The raster brand asset exceeded its bounded size.');} digest.update(chunk);}
        logoHash = digest.digest('hex');
      }
      const intervals = visualIntervals(inputProps, resourceHash, logoHash), entries: Array<{file: string; sha256: string}> = [];
      visualCache = {schemaVersion: '1.0', profile: VISUAL_CACHE_PROFILE, resourceHash, hits: 0, misses: 0, reusedFrames: 0, renderedFrames: 0, elapsedMs: 0, audio: (compiled.audioTracks.length || (compiled.sourceAudio ? 1 : 0) || sfxCount) ? 'FRESH_APPROVED_AUDIO_RENDER' : 'SILENT', segments: []};
      // One browser shares one compositor and
      // one video-frame decoder between all its tabs, so more tabs did not help (34 s for 140 frames with 8 or 16 tabs).
      // The pieces are rendered by three browsers at once, each with its own tabs and decoder (14 s for the same frames,
      // identical encode settings and pixels). Pieces are still checked one by one and joined in their original order.
      // Tabs are budgeted from free memory with the same per-tab estimate as the thread setting (Chrome tab + frame buffers),
      // so three browsers never take more memory than the machine has; with little memory it falls back to two or one.
      const total = options.concurrency ?? 2, MiB = 1024 * 1024, perTab = 300 * MiB + outWidth * outHeight * 4 * 16, roomTabs = Math.max(2, Math.floor((os.freemem() - 3772 * MiB) / perTab));
      const parts = Math.min(intervals.length, total >= 6 && roomTabs >= 9 ? 3 : total >= 4 && roomTabs >= 6 ? 2 : 1), tabsEach = Math.max(2, Math.min(5, Math.floor(roomTabs / parts), parts === 1 ? total : 5));
      const decodeCache = Math.max(512 * 1024 * 1024, Math.min(videoCacheBytes([...Object.values(assetSizes), ...Object.values(options.sourceVariants ?? {})], tabsEach), Math.floor(os.freemem() * 0.35 / parts)));
      const browsers = [browser, ...await Promise.all(Array.from({length: parts - 1}, () => openBrowser('chrome', {browserExecutable, chromeMode: 'chrome-for-testing'})))];
      extraBrowsers.push(...browsers.slice(1));
      const results: Array<Awaited<ReturnType<typeof cachedVisualInterval>>> = new Array(intervals.length), done = new Map<number, number>();
      const report = () => options.onProgress?.(.85 * [...done.values()].reduce((n, f) => n + f, 0) / compiled.durationInFrames);
      let next = 0;
      try {
        await Promise.all(browsers.map(async puppeteerInstance => {
          while (next < intervals.length) {
            if (options.signal?.aborted) throw new AppError('JOB_CANCELLED', 'Render cancelled.');
            const index = next++, interval = intervals[index], frames = interval.endFrame - interval.startFrame;
            results[index] = await cachedVisualInterval({managedRoot: options.managedRoot!, interval, width: outWidth, height: outHeight, fps: plan.fps, tools: native, signal: options.signal, onDirectory: options.onVisualCacheDirectory,
              render: async output => {await renderMedia({...common, puppeteerInstance, concurrency: tabsEach, offthreadVideoThreads: Math.max(2, Math.min(8, tabsEach)), offthreadVideoCacheSizeInBytes: decodeCache, composition, codec: 'h264', outputLocation: output, frameRange: [interval.startFrame, interval.endFrame - 1], ...encodeOf(options.encode), colorSpace: 'bt709', pixelFormat: 'yuv420p', muted: true, onProgress: ({progress}) => {done.set(index, progress * frames); report();}});}});
            done.set(index, frames); report();
          }
        }));
      } catch (error) {cancel(); throw error;}
      for (const [index, interval] of intervals.entries()) {
        const entry = results[index]; entries.push(entry); visualCache.segments.push({...interval, sha256: entry.sha256, reused: entry.reused, validation: 'SHA256_FRAME_COUNT_FULL_DECODE'});
        visualCache[entry.reused ? 'hits' : 'misses']++; visualCache[entry.reused ? 'reusedFrames' : 'renderedFrames'] += interval.endFrame - interval.startFrame;
      }
      const work = await managedBundleDirectory(options.managedRoot, 'render-assembly', contentHash({plan: compiled.manifest.planHash, resourceHash}), `${process.pid}-${randomUUID()}`);
      await options.onVisualCacheDirectory?.(work);
      let audioPath: string | undefined;
      if ((compiled.audioTracks.length || (compiled.sourceAudio ? 1 : 0) || sfxCount)) {
        audioPath = path.join(work, 'approved-audio.wav');
        const audioComposition = await selectComposition({...common, id: 'FactoryAudio'});
        await renderMedia({...common, composition: audioComposition, codec: 'wav', audioCodec: 'pcm-16', sampleRate: 48000, outputLocation: audioPath, muted: false, onProgress: ({progress}) => options.onProgress?.(.85 + progress * .1)});
        const audio = JSON.parse((await run(native.ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', audioPath], {signal: options.signal})).stdout);
        if (!audio.streams?.some((stream: {codec_type: string}) => stream.codec_type === 'audio') || Math.abs(Number(audio.format?.duration) - compiled.durationInFrames / plan.fps) > 1 / plan.fps + .001) throw new AppError('QA_AUDIO_TIMING', 'The fresh approved audio pass did not preserve the timeline duration.');
      }
      await assembleVisualIntervals({entries, workingDirectory: work, outputPath: options.outputPath, frames: compiled.durationInFrames, width: outWidth, height: outHeight, fps: plan.fps, tools: native, audioPath, signal: options.signal});
      visualCache.elapsedMs = Date.now() - began; options.onProgress?.(1);
    } else await renderMedia({
      composition, serveUrl, codec: 'h264', outputLocation: options.outputPath, scale,
      inputProps, browserExecutable, chromeMode: 'chrome-for-testing', concurrency: options.concurrency ?? 2,
      pixelFormat: 'yuv420p', ...encodeOf(options.encode), muted: (compiled.audioTracks.length || (compiled.sourceAudio ? 1 : 0) || sfxCount) === 0, audioCodec: 'aac',
      hardwareAcceleration: 'disable', overwrite: false,
      offthreadVideoThreads: 2, mediaCacheSizeInBytes: 128 * 1024 * 1024, offthreadVideoCacheSizeInBytes: videoCacheBytes([...Object.values(assetSizes), ...Object.values(options.sourceVariants ?? {})], options.concurrency ?? 2),
      // W01 runs are noncommercial local evaluation. Server-side telemetry is
      // optional under Remotion 4's evaluation/free terms; no account is assumed.
      licenseKey: null, isProduction: false,
      cancelSignal, timeoutInMilliseconds: 60_000,
      onProgress: ({progress}) => options.onProgress?.(progress),
    });
    if ((compiled.audioTracks.length || (compiled.sourceAudio ? 1 : 0) || sfxCount)) await masterAudio(options.outputPath, options.signal);
    // Preserve the original adapter call shape without misrepresenting absent
    // source hashes as verified provenance. The integrated controller supplies
    // sourceMetadata; compatibility-only callers receive no hash provenance.
    const detailedManifest = {...compiled.manifest, output: {width: outWidth, height: outHeight, scale}, ...(Object.keys(sourceFileHashes).length ? {sourceFileHashes} : {}), ...(options.sourceVariants && Object.keys(options.sourceVariants).length ? {sourceVariants: options.sourceVariants} : {}), ...(visualCache ? {visualCache} : {}), ...(brand ? {brandHash: contentHash((({badge: _badge, ...identity}) => identity)(brand))} : {}), ...(Object.keys(playbackMapHashes).length ? {playbackMapHashes, frameSelection: 'MEASURED_PROXY_FRAME_OR_EXPLICIT_NEAREST_RETAINED' as const} : {}), semanticHash: contentHash({timeline: compiled.manifest.semanticHash, brand: brand ?? null, playbackMapHashes, output: {width: outWidth, height: outHeight}, sourceVariants: options.sourceVariants ?? null, ...(visualCache ? {visualResources: visualCache.resourceHash, visualSegments: visualCache.segments.map(({key, startFrame, endFrame, sha256}) => ({key, startFrame, endFrame, sha256}))} : {})})};
    const renderManifest = options.sourceMetadata ? detailedManifest : {...detailedManifest, sourceHashes: {}, scope: `LEGACY_UNVERIFIED_SOURCE_METADATA. ${compiled.manifest.scope}`};
    const sourceMap = options.sourceMetadata ? compiled.map : compiled.map.map(clip => ({...clip, sourceSha256: ''}));
    return {engineVersion: ENGINE_VERSION, renderManifest, sourceMap};
  } finally {
    await Promise.all([browser, ...extraBrowsers].map(b => b.close({silent: true}).catch(() => {}))); options.signal?.removeEventListener('abort', onAbort);
  }
}

/** Delivery loudness for every preview. */
/** Changes when the final sound step changes, so a preview made by an older step is rendered again. */
export const MASTER_PROFILE = 'master-tp2';
export const MASTER_TARGET = {integratedLufs: -16, truePeakDbtp: -1.5, loudnessRangeLu: 11};
/**
 * Final audio mastering: two-pass EBU R128 loudnorm of the finished file's audio to −16 LUFS / −1.5 dBTP, video copied
 * bit-for-bit. Voice-only and music mixes both end at the same delivery loudness; a mix that is already within 0.5 LU is
 * left untouched. The mastered file replaces the render output before it is hashed and checked.
 */
export async function masterAudio(outputPath: string, signal?: AbortSignal) {
  const {tools, run} = await import('../core/media.js'), native = await tools(), {rename, rm} = await import('node:fs/promises'), t = MASTER_TARGET;
  const measure = await run(native.ffmpeg, ['-hide_banner', '-nostdin', '-i', outputPath, '-map', '0:a:0', '-vn', '-af', `loudnorm=I=${t.integratedLufs}:TP=${t.truePeakDbtp}:LRA=${t.loudnessRangeLu}:print_format=json`, '-f', 'null', '-'], {signal, timeoutMs: 10 * 60_000});
  const json = /\{[^{}]*"input_i"[^{}]*\}/.exec(`${measure.stderr ?? ''}${measure.stdout ?? ''}`);
  if (!json) throw new AppError('AUDIO_MASTERING_MEASURE_FAILED', 'Final loudness could not be measured.');
  const m = JSON.parse(json[0]) as Record<string, string>, input = Number(m.input_i);
  if (!Number.isFinite(input) || input < -70) return {mastered: false, inputLufs: Number.isFinite(input) ? input : null};
  if (Math.abs(input - t.integratedLufs) <= 0.5 && Number(m.input_tp) <= t.truePeakDbtp) return {mastered: false, inputLufs: input};
  const mastered = `${outputPath}.mastered.mp4`;
  // loudnorm falls back to dynamic mode when a linear gain would cross the ceiling, and AAC encoding adds inter-sample
  // overshoot, so the encoded file can land above −1 dBTP (seen: −0.90). An oversampled true-peak limiter follows the
  // loudness step, and the encoded result is measured; a miss lowers the limiter and encodes again.
  const loud = `loudnorm=I=${t.integratedLufs}:TP=${t.truePeakDbtp}:LRA=${t.loudnessRangeLu}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
  const peakOf = async (file: string) => {const r = await run(native.ffmpeg, ['-hide_banner', '-nostdin', '-i', file, '-map', '0:a:0', '-vn', '-af', 'loudnorm=print_format=json', '-f', 'null', '-'], {signal, timeoutMs: 10 * 60_000}); const j = /\{[^{}]*"input_tp"[^{}]*\}/.exec(`${r.stderr ?? ''}${r.stdout ?? ''}`); return j ? Number(JSON.parse(j[0]).input_tp) : NaN;};
  try {
    let limitDb = t.truePeakDbtp - 0.5;
    for (let attempt = 0; ; attempt++) {
      const filter = `${loud},aresample=192000,alimiter=limit=${Math.pow(10, limitDb / 20).toFixed(4)}:attack=1:release=50:level=disabled,aresample=48000`;
      await run(native.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-i', outputPath, '-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy', '-af', filter, '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', '-y', mastered], {signal, timeoutMs: 10 * 60_000});
      const peak = await peakOf(mastered);
      if (!(peak > -1.2) || attempt >= 3) break;
      limitDb -= 0.6;
    }
    await rm(outputPath); await rename(mastered, outputPath);
  } catch (error) {await rm(mastered, {force: true}); throw error;}
  return {mastered: true, inputLufs: input};
}

export async function renderTimeline(options: Omit<RenderOptions, 'map' | 'durationInFrames' | 'sourceMetadata'> & {sourceMetadata: TimelineSource[]}) {
  const compiled = compileTimeline(options.plan, options.sourceMetadata, options.compileContext);
  return renderComposition({...options, map: compiled.map, durationInFrames: compiled.durationInFrames});
}
