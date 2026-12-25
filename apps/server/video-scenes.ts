/**
 * A plan rebuilt from the video itself: a video with no saved plan — an old film, a hand-cut
 * edit, an outside upload — is read on this PC, with no AI call:
 * - the scene boundaries by free scene-cut detection (a hard cut, or a dissolve with its length);
 * - only for the scenes in and next to the requested seconds: sampled frames, the caption text and where it sits, upper case
 *   or not, the background colour and brightness, the camera move, and which source picture the scene shows (by the words
 *   the scene and each picture share).
 * The result is kept per video file, so later revisions of the same video are precise and the scenes read once stay read.
 * Also here: finding a label burned into a corner (a static overlay while the picture changes) and patching it locally.
 */
import {randomUUID} from 'node:crypto';
import {copyFile, readFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {Store, now} from '../../packages/core/store.js';
import {commitFile, run, tools, writableDirectory} from '../../packages/core/media.js';
import {readText} from '../../packages/core/ocr.js';
import {assetPath, type Photo} from './photo-film-store.js';
import type {RevisionRange} from './revision.js';

export type Move = 'STILL' | 'PUSH_IN' | 'PULL_BACK' | 'PAN_LEFT' | 'PAN_RIGHT' | 'TILT_UP' | 'TILT_DOWN';
export interface SceneRead {frames: string[]; seconds: number[]; caption: string | null; captionPlace: 'TOP' | 'MIDDLE' | 'BOTTOM' | null; upper: boolean; bg: string; luma: number; move: Move; words: string[];
  picture: {photoId: string; name: string; score: number} | null}
export interface VideoScene {n: number; from: number; to: number; cutIn: 'CUT' | 'FADE'; fade: number; read: SceneRead | null}
export interface RebuiltPlan {version: 1; assetId: string; seconds: number; width: number; height: number; fps: number; scenes: VideoScene[]; at: string}

const migrate = (store: Store) => store.db.exec('CREATE TABLE IF NOT EXISTS rebuilt_plans(asset_id TEXT PRIMARY KEY,json TEXT NOT NULL)');
export function readRebuilt(store: Store, assetId: string): RebuiltPlan | null {migrate(store); const row = store.db.prepare('SELECT json FROM rebuilt_plans WHERE asset_id=?').get(assetId) as {json: string} | undefined; return row ? JSON.parse(row.json) : null;}
const saveRebuilt = (store: Store, p: RebuiltPlan) => {migrate(store); store.db.prepare('INSERT INTO rebuilt_plans VALUES(?,?) ON CONFLICT(asset_id) DO UPDATE SET json=excluded.json').run(p.assetId, JSON.stringify(p));};

async function probeVideo(path: string, signal?: AbortSignal) {
  const t = await tools(), r = await run(t.ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate:format=duration', '-of', 'json', path], {signal});
  const j = JSON.parse(r.stdout) as {streams: Array<{width: number; height: number; r_frame_rate: string}>; format: {duration: string}}, [a, b] = j.streams[0].r_frame_rate.split('/').map(Number);
  return {width: j.streams[0].width, height: j.streams[0].height, fps: a && b ? a / b : 30, seconds: Number(j.format.duration)};
}
/** Scene boundaries: a hard cut (one frame scores high) or a dissolve (a run of medium scores), merged when closer than 0.4 s. */
async function detectScenes(path: string, seconds: number, work: string, signal?: AbortSignal): Promise<VideoScene[]> {
  const t = await tools();
  await run(t.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', path, '-an', '-vf', "scale=320:-2,select='gte(scene\\,0)',metadata=print:key=lavfi.scene_score:file=scores.txt", '-f', 'null', '-'], {signal, cwd: work, timeoutMs: 30 * 60_000});
  const text = await readFile(join(work, 'scores.txt'), 'utf8').catch(() => ''), times: number[] = [], scores: number[] = [];
  for (const block of text.split(/\r?\n(?=frame:)/)) {const tm = /pts_time:([\d.]+)/.exec(block), sc = /lavfi\.scene_score=([\d.]+)/.exec(block); if (tm && sc) {times.push(Number(tm[1])); scores.push(Number(sc[1]));}}
  // Adaptive (owner test 2026-10-16: a dark trailer of smooth glides scored 0.05-0.12 at its scene changes, never 0.3): a scene
  // change is a local peak (±0.3 s) clearly above the video's own baseline; a strong spike is a hard cut, a gentle peak a
  // dissolve whose length is the run around it above a third of the peak.
  const sorted = [...scores].sort((a, b) => a - b), median = sorted[Math.floor(sorted.length / 2)] ?? 0, floor = Math.max(0.045, median * 5), span = Math.max(1, Math.round(0.3 * (times.length / Math.max(0.1, seconds))));
  const cuts: Array<{at: number; kind: 'CUT' | 'FADE'; fade: number}> = [];
  for (let i = 1; i < scores.length; i++) {
    const v = scores[i]; if (v < floor) continue;
    let peak = true; for (let j = Math.max(0, i - span); j <= Math.min(scores.length - 1, i + span); j++) if (j !== i && (scores[j] > v || (scores[j] === v && j < i))) {peak = false; break;}
    if (!peak) continue;
    if (v > 0.25) {cuts.push({at: times[i], kind: 'CUT', fade: 0}); continue;}
    let a = i, b = i; while (a > 0 && scores[a - 1] > v / 3) a--; while (b < scores.length - 1 && scores[b + 1] > v / 3) b++;
    cuts.push({at: times[i], kind: 'FADE', fade: Math.round(Math.min(1, Math.max(0.2, times[b] - times[a])) * 100) / 100});
  }
  cuts.sort((a, b) => a.at - b.at);
  const merged: typeof cuts = []; for (const c of cuts) {const last = merged.at(-1); if (last && c.at - last.at < 0.4) {if (c.kind === 'CUT') merged[merged.length - 1] = c;} else if (c.at > 0.3 && c.at < seconds - 0.3) merged.push(c);}
  const edges = [{at: 0, kind: 'CUT' as const, fade: 0}, ...merged];
  return edges.map((e, i) => ({n: i + 1, from: Math.round(e.at * 1000) / 1000, to: Math.round((edges[i + 1]?.at ?? seconds) * 1000) / 1000, cutIn: e.kind, fade: e.fade, read: null}));
}

const hex = (r: number, g: number, b: number) => `#${[r, g, b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const wordsOf = (lines: string[]) => [...new Set(lines.join(' ').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 3 && !/^\d+$/.test(w)))];
async function rawOf(input: string, vf: string, out: string, signal?: AbortSignal) {const t = await tools(); await run(t.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-vf', vf, '-f', 'rawvideo', out], {signal}); return readFile(out);}
/** The camera move between two frames: the zoom and shift that best map the first onto the second (tiny grey copies). */
function moveOf(a: Buffer, b: Buffer, W: number, H: number): Move {
  let best = {s: 1, dx: 0, dy: 0, err: Infinity};
  for (let s = 0.85; s <= 1.151; s += 0.03) for (let dx = -8; dx <= 8; dx += 2) for (let dy = -6; dy <= 6; dy += 2) {
    let err = 0, n = 0;
    for (let y = 6; y < H - 6; y += 2) for (let x = 6; x < W - 6; x += 2) {const sx = Math.round((x - W / 2) / s + W / 2 - dx), sy = Math.round((y - H / 2) / s + H / 2 - dy); if (sx < 0 || sy < 0 || sx >= W || sy >= H) continue; err += Math.abs(b[y * W + x] - a[sy * W + sx]); n++;}
    if (n && err / n < best.err) best = {s, dx, dy, err: err / n};
  }
  return best.s > 1.04 ? 'PUSH_IN' : best.s < 0.96 ? 'PULL_BACK' : Math.abs(best.dx) >= 4 ? (best.dx > 0 ? 'PAN_LEFT' : 'PAN_RIGHT') : Math.abs(best.dy) >= 4 ? (best.dy > 0 ? 'TILT_UP' : 'TILT_DOWN') : 'STILL';
}
const pictureWords = new Map<string, string[]>();
/** The words each source picture shows (OCR once per picture). */
async function wordsOfPicture(store: Store, p: Photo): Promise<string[]> {
  const known = pictureWords.get(p.assetId); if (known) return known;
  const path = await assetPath(store, p.assetId), read = await readText([path]).catch(() => null), words = wordsOf(read?.get(path) ?? []);
  pictureWords.set(p.assetId, words); return words;
}
/** One scene read from its frames: caption, place, case, background, brightness, camera move and source picture. */
async function readScene(store: Store, path: string, scene: VideoScene, size: {width: number; height: number}, pictures: Photo[], work: string, signal?: AbortSignal): Promise<SceneRead> {
  const t = await tools(), len = scene.to - scene.from, at = [scene.from + Math.min(0.25, len * 0.15), scene.from + len / 2, scene.to - Math.min(0.25, len * 0.15)].map(x => Math.round(x * 1000) / 1000);
  const frames: string[] = [], files: string[] = [];
  for (const [k, second] of at.entries()) {
    const out = join(work, `s${scene.n}-${k}.png`);
    await run(t.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-ss', second.toFixed(3), '-i', path, '-frames:v', '1', out], {signal});
    // Saving moves the file into the store, so a copy is saved and the frame stays here for the reads below.
    const keep = join(work, `s${scene.n}-${k}-keep.png`); await copyFile(out, keep);
    files.push(out); frames.push((await commitFile(store, keep, 'image/png', {kind: 'REVISION_FRAME', second})).id);
  }
  // Caption bands (top, middle, bottom) read on the middle frame.
  const mid = files[1], bands: Array<['TOP' | 'MIDDLE' | 'BOTTOM', string]> = [['TOP', 'crop=iw:ih*0.22:0:0'], ['MIDDLE', 'crop=iw:ih*0.3:0:ih*0.35'], ['BOTTOM', 'crop=iw:ih*0.3:0:ih*0.7']], paths: string[] = [];
  for (const [place, vf] of bands) {const out = join(work, `s${scene.n}-${place}.png`); await run(t.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', mid, '-vf', vf, out], {signal}); paths.push(out);}
  const text = await readText([...paths, mid]).catch(() => null), line = (p: string) => (text?.get(p) ?? []).map(l => l.trim()).filter(l => /\p{L}{2,}/u.test(l));
  const bottom = line(paths[2]), top = line(paths[0]), placed: SceneRead['captionPlace'] = bottom.length && bottom.join(' ').split(/\s+/).length <= 14 ? 'BOTTOM' : top.length && top.join(' ').split(/\s+/).length <= 14 ? 'TOP' : null;
  const caption = placed === 'BOTTOM' ? bottom.join(' ') : placed === 'TOP' ? top.join(' ') : null;
  // The background: the four corners' mean colour; the brightness: the whole frame's mean luma.
  const corners = await rawOf(mid, 'scale=40:22,format=rgb24', join(work, `s${scene.n}.rgb`), signal), C = 40, R = 22, pick: number[][] = [];
  for (const [x0, y0] of [[0, 0], [C - 4, 0], [0, R - 3], [C - 4, R - 3]]) for (let y = y0; y < y0 + 3; y++) for (let x = x0; x < x0 + 4; x++) {const i = (y * C + x) * 3; pick.push([corners[i], corners[i + 1], corners[i + 2]]);}
  const avg = [0, 1, 2].map(c => pick.reduce((n, p) => n + p[c], 0) / pick.length);
  let lum = 0; for (let i = 0; i < corners.length; i += 3) lum += 0.2126 * corners[i] + 0.7152 * corners[i + 1] + 0.0722 * corners[i + 2];
  const a = await rawOf(files[0], 'scale=96:54,format=gray', join(work, `s${scene.n}-a.gray`), signal), b = await rawOf(files[2], 'scale=96:54,format=gray', join(work, `s${scene.n}-b.gray`), signal);
  // The source picture: the one sharing the most words with the scene (screens are matched by their own text).
  const words = wordsOf([...(text?.get(mid) ?? []), ...top, ...bottom]);
  let picture: SceneRead['picture'] = null;
  for (const p of pictures) {const pw = new Set(await wordsOfPicture(store, p)); if (!pw.size || !words.length) continue; const score = words.filter(w => pw.has(w)).length / words.length; if (score >= 0.25 && (!picture || score > picture.score)) picture = {photoId: p.id, name: p.name, score: Math.round(score * 100) / 100};}
  void size;
  return {frames, seconds: at, caption: caption?.slice(0, 200) ?? null, captionPlace: placed, upper: !!caption && caption === caption.toUpperCase(), bg: hex(avg[0], avg[1], avg[2]), luma: Math.round(lum / (corners.length / 3)), move: moveOf(a, b, 96, 54), words: words.slice(0, 40), picture};
}

/**
 * The rebuilt plan of a video file, with the scenes in and next to the given ranges read (kept; read once). `pictures` are the
 * source pictures the scenes may show (the project's, and those of the film the video came from).
 */
export async function rebuildPlan(store: Store, assetId: string, ranges: RevisionRange[], pictures: Photo[], signal?: AbortSignal, onStage: (s: string) => void = () => {}): Promise<RebuiltPlan> {
  const path = await assetPath(store, assetId), work = join(store.root, 'cache', `rebuild-${randomUUID()}`); await writableDirectory(store, work);
  try {
    let plan = readRebuilt(store, assetId);
    if (!plan) {onStage('Finding the scenes of the video (scene-cut detection on this PC)'); const info = await probeVideo(path, signal);
      plan = {version: 1, assetId, seconds: info.seconds, width: info.width, height: info.height, fps: info.fps, scenes: await detectScenes(path, info.seconds, work, signal), at: now()};}
    const touch = new Set<number>();
    for (const r of ranges) plan.scenes.forEach((s, i) => {if (s.to > r.from && s.from < r.to) {touch.add(i); if (i > 0) touch.add(i - 1); if (i < plan!.scenes.length - 1) touch.add(i + 1);}});
    const todo = [...touch].filter(i => !plan!.scenes[i].read || (!plan!.scenes[i].read!.picture && pictures.length));
    for (const [k, i] of todo.entries()) {onStage(`Reading scene ${plan.scenes[i].n} (${k + 1} of ${todo.length}): caption, colours, camera and source picture`); plan.scenes[i] = {...plan.scenes[i], read: await readScene(store, path, plan.scenes[i], plan, pictures, work, signal)};}
    plan.at = now(); saveRebuilt(store, plan); return plan;
  } finally {await rm(work, {recursive: true, force: true}).catch(() => {});}
}

/**
 * A label burned into a corner: pixels that stay the same and carry edges while the rest of the picture changes, in one
 * corner, compact. Returned in source pixels (null when there is none).
 */
export async function findBurnedLabel(store: Store, assetId: string, signal?: AbortSignal): Promise<{x: number; y: number; w: number; h: number} | null> {
  const path = await assetPath(store, assetId), info = await probeVideo(path, signal), work = join(store.root, 'cache', `label-${randomUUID()}`); await writableDirectory(store, work);
  try {
    const W = 320, H = 180, N = 12, buf = await rawOf(path, `fps=${(N / Math.max(1, info.seconds)).toFixed(4)},scale=${W}:${H},format=gray`, join(work, 'frames.gray'), signal), frames = Math.floor(buf.length / (W * H));
    if (frames < 4) return null;
    const mean = new Float32Array(W * H), sd = new Float32Array(W * H);
    for (let f = 0; f < frames; f++) for (let i = 0; i < W * H; i++) mean[i] += buf[f * W * H + i] / frames;
    for (let f = 0; f < frames; f++) for (let i = 0; i < W * H; i++) sd[i] += (buf[f * W * H + i] - mean[i]) ** 2 / frames;
    for (let i = 0; i < W * H; i++) sd[i] = Math.sqrt(sd[i]);
    let centre = 0, cn = 0; for (let y = H * 0.3; y < H * 0.7; y++) for (let x = W * 0.3; x < W * 0.7; x++) {centre += sd[Math.floor(y) * W + Math.floor(x)]; cn++;}
    if (centre / cn < 8) return null; // the picture hardly changes: a static corner proves nothing
    const corners = [{x0: 0, x1: W * 0.35, y0: 0, y1: H * 0.2}, {x0: W * 0.65, x1: W, y0: 0, y1: H * 0.2}, {x0: 0, x1: W * 0.35, y0: H * 0.8, y1: H}, {x0: W * 0.65, x1: W, y0: H * 0.8, y1: H}];
    let best: {n: number; x0: number; x1: number; y0: number; y1: number} | null = null;
    for (const c of corners) {
      let n = 0, x0 = W, x1 = 0, y0 = H, y1 = 0;
      for (let y = Math.floor(c.y0) + 1; y < Math.floor(c.y1) - 1; y++) for (let x = Math.floor(c.x0) + 1; x < Math.floor(c.x1) - 1; x++) {
        const i = y * W + x, edge = Math.abs(mean[i + 1] - mean[i - 1]) + Math.abs(mean[i + W] - mean[i - W]);
        if (sd[i] < 6 && edge > 30) {n++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);}
      }
      if (n >= 30 && (!best || n > best.n)) best = {n, x0, x1, y0, y1};
    }
    if (!best || best.x1 - best.x0 > W * 0.32 || best.y1 - best.y0 > H * 0.16) return null;
    const k = info.width / W, kh = info.height / H, pad = 6;
    const x = Math.max(1, Math.floor((best.x0 - pad) * k)), y = Math.max(1, Math.floor((best.y0 - pad) * kh));
    return {x, y, w: Math.min(info.width - x - 1, Math.ceil((best.x1 - best.x0 + 2 * pad) * k)), h: Math.min(info.height - y - 1, Math.ceil((best.y1 - best.y0 + 2 * pad) * kh))};
  } finally {await rm(work, {recursive: true, force: true}).catch(() => {});}
}
/** The burned label patched away (a local fill from the pixels around it, the whole video; the sound is copied). */
export async function patchLabel(input: string, box: {x: number; y: number; w: number; h: number}, out: string, signal?: AbortSignal) {
  const t = await tools();
  await run(t.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-vf', `delogo=x=${box.x}:y=${box.y}:w=${box.w}:h=${box.h}`, '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', out], {signal, timeoutMs: 60 * 60_000});
}
