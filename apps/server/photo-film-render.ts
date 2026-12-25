import {mkdir, readdir, rename, rm, stat, utimes, writeFile} from 'node:fs/promises';
import type {VideoConfig} from 'remotion';
import {cpus, freemem} from 'node:os';
import {join} from 'node:path';
import {AppError} from '../../packages/core/contracts.js';
import {Store, hashJson} from '../../packages/core/store.js';
import {contained, run, tools} from '../../packages/core/media.js';
import {defaultIn} from '../../packages/photofilm/transitions.js';
import type {FilmItem, FilmProps} from '../../packages/photofilm/types.js';

/**
 * Memory-safe, resumable, scene-reusing film rendering.
 * 1. Chunks follow the film's own scene boundaries (each scene's start; long scenes split into ≤ 4 s pieces from their start)
 *    and each chunk is kept under a key of exactly what draws its frames: the
 *    film-wide look (style, tune, photos as assets, output settings) plus only the scenes that overlap the chunk, the scene
 *    after each (its cut), the camera continuity chain before each, the cut accents, beats and music loudness inside the
 *    chunk. A revision that changes the opening therefore re-renders only the opening's chunks: every unchanged scene that
 *    keeps its timing is reused exactly. A stop (low memory, a crash, a cancel) loses only the chunk in progress.
 * 2. Memory is measured while each chunk renders (free memory sampled twice a second). The next chunk gets as many tabs as
 *    the measured per-tab use allows; when free memory approaches the reserve, the chunk is stopped by this renderer, the
 *    tabs are halved and the chunk is rendered again — so the job runner's hard reserve is never reached.
 * 3. The measured per-tab memory is remembered per output size, so the next film starts with the right number of tabs.
 */
const MiB = 1024 * 1024;
/** Free memory below this stops a chunk early (the job runner's hard reserve is lower, so it never has to step in). */
const SOFT_FLOOR = 1536 * MiB;
/** Memory left for the app, the encoder and the rest of the PC when budgeting tabs. */
const KEEP_FREE = 3072 * MiB;
/** Kept chunks: unused for a week, or beyond this total, are removed (oldest first). */
const KEEP_DAYS = 7, KEEP_BYTES = 20 * 1024 * MiB;
function migrate(store: Store) {store.db.exec('CREATE TABLE IF NOT EXISTS film_render_memory(key TEXT PRIMARY KEY,json TEXT NOT NULL)');}
type Learned = {perTab: number; samples: number; updatedAt: string};
const sizeKey = (w: number, h: number) => `${Math.round(w)}x${Math.round(h)}`;
function learned(store: Store, w: number, h: number): Learned | null {migrate(store); const row = store.db.prepare('SELECT json FROM film_render_memory WHERE key=?').get(sizeKey(w, h)) as {json: string} | undefined; return row ? JSON.parse(row.json) as Learned : null;}
function remember(store: Store, w: number, h: number, perTab: number) {
  migrate(store); const old = learned(store, w, h);
  // Weighted toward the larger value: a heavy film should raise the estimate quickly, a light one lower it slowly.
  const value = old ? (perTab > old.perTab ? perTab * 0.7 + old.perTab * 0.3 : perTab * 0.25 + old.perTab * 0.75) : perTab;
  store.db.prepare('INSERT INTO film_render_memory VALUES(?,?) ON CONFLICT(key) DO UPDATE SET json=excluded.json').run(sizeKey(w, h), JSON.stringify({perTab: Math.round(value), samples: (old?.samples ?? 0) + 1, updatedAt: new Date().toISOString()}));
}
/** The first estimate when nothing was measured for this size yet: a layered 3D film tab plus its frame buffers. */
const firstEstimate = (w: number, h: number) => 2200 * MiB + w * h * 4 * 24;
const tabsFor = (perTab: number) => Math.max(1, Math.min(8, Math.floor(cpus().length / 2), Math.floor((freemem() - KEEP_FREE) / Math.max(256 * MiB, perTab))));
/** Browser tabs a render of this output size may use right now (measured memory per tab, else the first estimate). */
export const suggestedTabs = (store: Store, w: number, h: number) => tabsFor(learned(store, w, h)?.perTab ?? firstEstimate(w, h));

export interface ChunkedRender {
  store: Store; serveUrl: string; composition: VideoConfig; inputProps: FilmProps; browserExecutable: string | null; gpu: boolean; output: string; outW: number; outH: number; scale: number;
  encode: {codec: 'h264' | 'h265'; crf: number; preset?: string; imageFormat: 'png' | 'jpeg'; jpegQuality?: number}; hasAudio: boolean; signal?: AbortSignal; onProgress: (p: number) => void; onNote?: (text: string) => void;
}
/** A served asset URL as its asset id (the per-run port and token never change pixels). */
const assetOf = (url: string | undefined | null) => {if (!url) return null; try {return new URL(url).pathname.slice(1);} catch {return url;}};

/** The chunk ranges of a film: each scene's start is a boundary; very short pieces join the next; long ones split at ≤ 4 s. */
export function chunkRanges(p: FilmProps): Array<[number, number]> {
  const total = p.frames, min = Math.round(p.fps * 0.5), max = Math.round(p.fps * 4);
  const cuts = [...new Set([0, ...p.items.map(i => i.from).filter(f => f > 0 && f < total), total])].sort((a, b) => a - b), merged: number[] = [0];
  for (const c of cuts.slice(1)) {if (c - merged[merged.length - 1] < min && c !== total) continue; if (c === total && total - merged[merged.length - 1] < min && merged.length > 1) merged.pop(); merged.push(c);}
  const out: Array<[number, number]> = [];
  for (let k = 0; k + 1 < merged.length; k++) {const a = merged[k], b = merged[k + 1], n = Math.ceil((b - a) / max); for (let j = 0; j < n; j++) out.push([a + Math.round((b - a) * j / n), a + Math.round((b - a) * (j + 1) / n)]);}
  return out;
}
/** The whole-film grade keys, applied by ffmpeg after the chunks are joined — never part of a chunk's key. */
export const POST_GRADE_KEYS = ['postGain', 'postBlack'] as const;
const withoutPost = (tune: Record<string, unknown> | undefined) => {const t = {...(tune ?? {})}; for (const k of POST_GRADE_KEYS) delete t[k]; return t;};
/** The ffmpeg filter for the whole-film grade (null when it is neutral): a gain on every channel and a black level lift. */
export function postGradeFilter(tune: Record<string, unknown> | undefined): string | null {
  const g = Math.min(1.6, Math.max(1, Number(tune?.postGain ?? 1) || 1)), b = Math.min(0.15, Math.max(0, Number(tune?.postBlack ?? 0) || 0));
  if (g === 1 && b === 0) return null;
  const f: string[] = []; if (g !== 1) f.push(`lutrgb=r='clip(val*${g.toFixed(3)},0,255)':g='clip(val*${g.toFixed(3)},0,255)':b='clip(val*${g.toFixed(3)},0,255)'`); if (b) f.push(`curves=all='0/${b.toFixed(3)} 1/1'`);
  return f.join(',');
}
/** The cache key of one chunk: everything that draws its frames, and nothing else. */
export function chunkKey(p: FilmProps, range: [number, number], encode: ChunkedRender['encode'], scale: number) {
  const [a, b] = range, fps = p.fps, pad = fps;
  const global = {engine: 'film-chunks-v3', width: p.width, height: p.height, fps, purpose: p.purpose, style: p.style, tune: withoutPost(p.tune as Record<string, unknown> | undefined), techniques: p.techniques ?? [], footage: p.footage ?? {}, domain: p.domain ?? null,
    photos: p.photos.map(({url, blurUrl, glowUrl, ...rest}) => ({...rest, url: assetOf(url), blur: assetOf(blurUrl), glow: assetOf(glowUrl)})), urls: Object.fromEntries(Object.entries(p.urls ?? {}).map(([k, v]) => [k, assetOf(v)]).sort()), encode, scale};
  // Every time inside the key is RELATIVE to the chunk's own start, and the scene's index is left out — a retime
  // or an added / removed scene earlier in the film moves the later scenes but no longer changes what they draw, so they
  // are reused; only the chunks whose own scenes (or cuts into them) changed are drawn again.
  const rel = (it: FilmItem): FilmItem => ({...it, from: it.from - a});
  const at = p.items.map((it, i) => ({it, i})), inRange = at.filter(({it}) => it.from < b && it.from + it.frames > a);
  const chain = (i: number): FilmItem[] => {const out: FilmItem[] = []; for (let k = i - 1; k >= 0; k--) {const prev = p.items[k], cur = p.items[k + 1]; if (prev.kind !== 'SHOT' || cur.kind !== 'SHOT' || prev.photoId !== cur.photoId || cur.fresh || cur.tin === 'SMASH_CUT') break; out.push(rel(prev));} return out;};
  const local = {length: b - a, items: inRange.map(({it, i}) => ({it: rel(it), next: p.items[i + 1] ? defaultIn(p.items[i + 1], p.style) : null, chain: it.kind === 'SHOT' ? chain(i) : []})),
    hits: p.hits.map((h, k) => ({h: h - a, kind: p.hitKinds?.[k] ?? null})).filter(x => x.h >= -pad && x.h < b - a + pad), beats: (p.beats ?? []).filter(x => x >= a - 2 && x < b + 2).map(x => x - a), pulse: (p.pulse ?? []).slice(a, b),
    // The film's last second fades out (and a loop ending shows the first scene again): those chunks depend on the length.
    end: b > p.frames - Math.round(fps * 0.9) ? {fromEnd: p.frames - a, loop: !!p.loopEnd, first: p.loopEnd ? p.items[0] : null} : null};
  return hashJson({global, local}).slice(0, 40);
}

export async function renderFilmChunked(x: ChunkedRender): Promise<{chunks: number; reused: number; tabs: number[]; perTabMiB: number}> {
  const {renderMedia, openBrowser, makeCancelSignal} = await import('@remotion/renderer'), t = await tools(), total = x.inputProps.frames;
  const dir = join(x.store.root, 'cache', 'film-chunks'); await mkdir(dir, {recursive: true}); await contained(x.store.root, dir);
  const ranges = chunkRanges(x.inputProps), keys = ranges.map(r => chunkKey(x.inputProps, r, x.encode, x.scale)), file = (i: number) => join(dir, `${keys[i]}.mp4`);
  const exists = async (p: string) => {try {const st = await stat(p); if (st.size <= 0) return false; const now = new Date(); await utimes(p, now, now).catch(() => {}); return true;} catch {return false;}};
  let perTab = learned(x.store, x.outW, x.outH)?.perTab ?? firstEstimate(x.outW, x.outH), reused = 0;
  const usedTabs: number[] = [], done = new Array<number>(ranges.length).fill(0);
  const report = () => x.onProgress(done.reduce((a, b) => a + b, 0) / total);
  for (const [i] of ranges.entries()) if (await exists(file(i))) {done[i] = ranges[i][1] - ranges[i][0]; reused++;}
  if (reused) {x.onNote?.(`${reused} of ${ranges.length} parts reused (unchanged scenes)`); report();}
  let browser: Awaited<ReturnType<typeof openBrowser>> | null = null, gpu = x.gpu;
  const open = async () => {browser = await openBrowser('chrome', {browserExecutable: x.browserExecutable, chromiumOptions: gpu ? {gl: 'angle'} : {}}); return browser;};
  const closeBrowser = async () => {await (browser as {close: (o: {silent: boolean}) => Promise<void>} | null)?.close({silent: true}).catch(() => {}); browser = null;};
  try {
    for (const [i, [a, b]] of ranges.entries()) {
      if (done[i]) continue;
      let tabs = tabsFor(perTab), attempt = 0;
      for (;;) {
        if (x.signal?.aborted) throw new AppError('CANCELLED', 'Cancelled.');
        // Wait (briefly) for memory to come back before starting a chunk when the PC is short right now.
        for (let w = 0; w < 30 && freemem() < SOFT_FLOOR + 512 * MiB; w++) await new Promise(r => setTimeout(r, 1000));
        const instance = browser ?? await open(), {cancel, cancelSignal} = makeCancelSignal(), outer = () => cancel(); x.signal?.addEventListener('abort', outer, {once: true});
        const freeBefore = freemem(); let minFree = freeBefore, pressured = false;
        const watch = setInterval(() => {const f = freemem(); minFree = Math.min(minFree, f); if (f < SOFT_FLOOR && !pressured) {pressured = true; cancel();}}, 500);
        const tmp = `${file(i)}.part.mp4`;
        try {
          await renderMedia({serveUrl: x.serveUrl, composition: x.composition, inputProps: x.inputProps, puppeteerInstance: instance, browserExecutable: x.browserExecutable, chromiumOptions: gpu ? {gl: 'angle'} : {},
            codec: x.encode.codec, crf: x.encode.crf, ...(x.encode.codec === 'h264' && x.encode.preset ? {x264Preset: x.encode.preset as 'medium'} : {}), imageFormat: x.encode.imageFormat, ...(x.encode.imageFormat === 'jpeg' ? {jpegQuality: x.encode.jpegQuality ?? 92} : {}),
            pixelFormat: 'yuv420p', colorSpace: 'bt709', scale: x.scale, frameRange: [a, b - 1], muted: true, outputLocation: tmp, overwrite: true, concurrency: tabs,
            mediaCacheSizeInBytes: 128 * MiB, offthreadVideoCacheSizeInBytes: 512 * MiB, cancelSignal, timeoutInMilliseconds: 180_000, licenseKey: null, isProduction: false,
            onProgress: ({progress}) => {done[i] = Math.floor((b - a) * progress); report();}});
          await rename(tmp, file(i)); done[i] = b - a; report(); usedTabs.push(tabs);
          // What the chunk really used: the drop in free memory, per tab (plus a margin), remembered for the next films.
          const measured = Math.max(256 * MiB, (freeBefore - minFree) / Math.max(1, tabs) * 1.2);
          perTab = measured; remember(x.store, x.outW, x.outH, measured);
          break;
        } catch (error) {
          await rm(tmp, {force: true}).catch(() => {});
          if (x.signal?.aborted) throw error;
          if (pressured) {
            // Memory ran short: this chunk is redone with half the tabs (the finished chunks are kept).
            attempt++; perTab = Math.max(perTab, (freeBefore - SOFT_FLOOR) / Math.max(1, tabs)); remember(x.store, x.outW, x.outH, perTab);
            if (tabs <= 1 && attempt > 2) throw new AppError('MEMORY_RESERVE_REQUIRED', 'The PC ran low on memory even with one render tab. Close other programs and resume the job — the finished parts are kept.', 409);
            tabs = Math.max(1, Math.floor(tabs / 2)); x.onNote?.(`memory was getting short: continuing with ${tabs} tab${tabs > 1 ? 's' : ''}`);
            await closeBrowser(); continue;
          }
          // The graphics card path failed once: software rendering from here on (same pixels).
          if (gpu) {gpu = false; await closeBrowser(); x.onNote?.('graphics acceleration failed; continuing in software'); continue;}
          throw error;
        } finally {clearInterval(watch); x.signal?.removeEventListener('abort', outer);}
      }
    }
  } finally {await closeBrowser();}
  // Audio (music, sound effects) in one fast pass without pictures (kept by the whole film's sound), then the chunks are joined by stream copy.
  const audio = x.hasAudio ? await filmAudio(x) : null;
  const list = `${x.output}.chunks.txt`; await writeFile(list, ranges.map((_, i) => `file '${file(i).replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
  // A whole-film grade change (brightness, black level) is one fast encode pass over the kept parts.
  const post = postGradeFilter(x.inputProps.tune as Record<string, unknown> | undefined), video = post ? ['-vf', `${post},format=yuv420p`, '-c:v', x.encode.codec === 'h265' ? 'libx265' : 'libx264', '-crf', String(x.encode.crf), '-preset', 'veryfast'] : ['-c:v', 'copy'];
  if (post) x.onNote?.('whole-film grade applied after rendering (no scene drawn again)');
  await run(t.ffmpeg, ['-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, ...(audio ? ['-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c:a', 'aac', '-b:a', '192k', '-shortest'] : ['-map', '0:v:0']), ...video, '-movflags', '+faststart', '-y', x.output], {signal: x.signal});
  await rm(list, {force: true}).catch(() => {});
  x.onProgress(1);
  return {chunks: ranges.length, reused, tabs: usedTabs, perTabMiB: Math.round(perTab / MiB)};
}
/**
 * The film's sound (music, sound effects, ducking) rendered once without pictures and kept by exactly what it is made of —
 * the review preview and the final render share it.
 */
export async function filmAudio(x: {store: Store; serveUrl: string; composition: VideoConfig; inputProps: FilmProps; browserExecutable: string | null; signal?: AbortSignal}) {
  const {renderMedia, makeCancelSignal} = await import('@remotion/renderer'), p = x.inputProps, dir = join(x.store.root, 'cache', 'film-chunks'); await mkdir(dir, {recursive: true});
  const audio = join(dir, `audio-${hashJson({engine: 'film-audio-v1', frames: p.frames, fps: p.fps, music: p.music ? {...p.music, url: assetOf(p.music.url)} : null, sfx: (p.sfx ?? []).map(s => ({...s, url: assetOf(s.url)})), tune: p.tune ?? {}, musicBreak: p.musicBreak ?? null}).slice(0, 40)}.wav`);
  try {if ((await stat(audio)).size > 0) {const now = new Date(); await utimes(audio, now, now).catch(() => {}); return audio;}} catch {/* rendered below */}
  const tmp = `${audio}.part.wav`;
  await renderMedia({serveUrl: x.serveUrl, composition: x.composition, inputProps: p, browserExecutable: x.browserExecutable, codec: 'wav', audioCodec: 'pcm-16', sampleRate: 48000, imageFormat: 'none', outputLocation: tmp, overwrite: true, licenseKey: null, isProduction: false, timeoutInMilliseconds: 180_000, cancelSignal: x.signal ? (() => {const c = makeCancelSignal(); x.signal!.addEventListener('abort', () => c.cancel(), {once: true}); return c.cancelSignal;})() : undefined});
  await rename(tmp, audio); return audio;
}
/** Keeps the chunk cache bounded: parts unused for a week go, then the oldest until the total fits. */
export async function pruneChunks(store: Store) {
  const root = join(store.root, 'cache', 'film-chunks');
  try {
    const files = await Promise.all((await readdir(root)).map(async name => {const p = join(root, name), st = await stat(p); return {p, size: st.size, used: st.mtimeMs, dir: st.isDirectory()};}));
    let total = files.reduce((n, f) => n + f.size, 0);
    for (const f of files.sort((m, n) => m.used - n.used)) {const old = Date.now() - f.used > KEEP_DAYS * 86400_000; if (!old && total <= KEEP_BYTES && !f.dir) continue; await rm(f.p, {recursive: true, force: true}).catch(() => {}); total -= f.size;}
  } catch {/* nothing kept */}
}
