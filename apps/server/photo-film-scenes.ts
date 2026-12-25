import {randomUUID} from 'node:crypto';
import {infoValue} from './photo-film-recipe.js';
import {widgetFor} from '../../packages/photofilm/widget-spec.js';
import {mkdir, readdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {AppError} from '../../packages/core/contracts.js';
import type {Store} from '../../packages/core/store.js';
import {commitFile, run, tools, writableDirectory} from '../../packages/core/media.js';
import {detectCapabilities, runRestoration} from '../../packages/core/output-media.js';
import {digitsOf, holdsDigits, readText} from '../../packages/core/ocr.js';
import {ARCHETYPE, RECIPES, boxKey, type Archetype, type Box, type FilmItem, type FilmLayer, type FilmPop, type FilmShot, type FilmType, type Purpose} from '../../packages/photofilm/types.js';
import {SHAPE_RULES, cleanTune, resolveTune, type FilmTune, type Tune} from '../../packages/photofilm/catalog.js';
import {tuneText, type Concept, type ConceptShot, type Facts, type Read} from './photo-film-plan.js';
import {cleanFor, supports, type Shows, type StoryProfile} from './photo-film-story.js';
import {copiedLabels, losingFigure, losingText, norm, rankNumber, readingSeconds, sameWords, statesFact} from '../../packages/photofilm/rules.js';
import {cleanPlate, PLATE_VERSION} from './photo-film-plates.js';
import {boxIou, insideBox, isGroup, overlaps, raw, slices, smallEl} from './photo-film-layers.js';
import {ocrBoxes, ocrConfirms, trackSubject, type Clip, type ClipRead} from './photo-film-media.js';
import {assetPath, freshPhoto, savePhoto, type Photo} from './photo-film-store.js';
import {GOOD_SEGMENT, type ClipIntel, type ClipSegment} from './clip-intel.js';
import {treatClip, type FilmGrade} from './clip-treatment.js';

/**
 * Pixels → scenes: preparing pictures (normalised copies, sharp 2× copies, dark-theme copies of light screenshots), measuring
 * what comes alive (chart lines, number lines, bars, the page behind a lifted card) and building the Director's scene list
 * against the real pixels, the media facts and the film's story profile — fly-overs whose elements or cut-out subjects lift,
 * type, numbers, stacks, widgets, morphs, bridges and real video clips.
 */
// ── Local photo preparation and analysis ───────────────────────────────────────────────────────────────────────────────
const hex = (r: number, g: number, b: number) => `#${[r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
/** Normalized photo (≤ 3200 px), a thumbnail, the soft (depth-of-field) and bloom copies, and its measurements. */
export async function preparePhoto(store: Store, input: string, png: boolean) {
  const t = await tools(), work = join(store.root, 'staging', `photo-${randomUUID()}`); await writableDirectory(store, work);
  try {
    const info = JSON.parse((await run(t.ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', input])).stdout) as {streams?: Array<{width?: number; height?: number}>};
    const w0 = info.streams?.[0]?.width ?? 0, h0 = info.streams?.[0]?.height ?? 0;
    if (!w0 || !h0) throw new AppError('PHOTO_UNREADABLE', 'This file could not be read as an image. Save it again as PNG or JPG and add it.');
    // Every image size is accepted (a thin strip, a tiny icon, a 20,000 px poster). The working copy
    // keeps the long side ≤ 3200 px; a short side under 64 px is enlarged to 64 (Lanczos) and, when the long side cannot grow
    // that far, the strip is centred on a 64 px band filled with its own edge pixels — never cropped, never distorted.
    const MIN = 64, MAX = 3200, short0 = Math.min(w0, h0), long0 = Math.max(w0, h0);
    const k = short0 * Math.min(1, MAX / long0) >= MIN ? Math.min(1, MAX / long0) : Math.min(MIN / short0, MAX / long0);
    const fw = Math.max(2, Math.round(w0 * k / 2) * 2), fh = Math.max(2, Math.round(h0 * k / 2) * 2), w = Math.max(fw, MIN), h = Math.max(fh, MIN);
    const pl = Math.floor((w - fw) / 2), pt = Math.floor((h - fh) / 2), band = w > fw || h > fh ? `,pad=${w}:${h}:${pl}:${pt},fillborders=left=${pl}:right=${w - fw - pl}:top=${pt}:bottom=${h - fh - pt}:mode=smear` : '';
    const main = join(work, png ? 'photo.png' : 'photo.jpg'), thumb = join(work, 'thumb.jpg'), blur = join(work, 'blur.jpg'), glow = join(work, 'glow.jpg');
    const small = (side: number) => `scale=${w >= h ? side : -2}:${w >= h ? -2 : side}:flags=lanczos`;
    const normalise = (src: string) => run(t.ffmpeg, ['-v', 'error', '-i', src, '-frames:v', '1', '-vf', `scale=${fw}:${fh}:flags=lanczos${band},format=${png ? 'rgb24' : 'yuvj444p'}`, ...(png ? [] : ['-q:v', '2']), '-y', main]);
    // A very large image (beyond what ffmpeg decodes at once, about 16,000 × 16,000) is first decoded at a smaller size by Windows.
    try {await normalise(input);} catch (error) {const smaller = await windowsDecode(input, work, MAX).catch(() => null); if (!smaller) throw error; await normalise(smaller);}
    await run(t.ffmpeg, ['-v', 'error', '-i', main, '-frames:v', '1', '-vf', small(480), '-q:v', '4', '-y', thumb]);
    await run(t.ffmpeg, ['-v', 'error', '-i', main, '-frames:v', '1', '-vf', `${small(1280)},gblur=sigma=7`, '-q:v', '3', '-y', blur]);
    await run(t.ffmpeg, ['-v', 'error', '-i', main, '-frames:v', '1', '-vf', `${small(960)},colorlevels=rimin=0.42:gimin=0.42:bimin=0.42,eq=saturation=1.4,gblur=sigma=14`, '-q:v', '3', '-y', glow]);
    const px = await raw(t.ffmpeg, main, 'scale=32:18:flags=area', 32 * 18 * 3, 'rgb24');
    let lum = 0, best = -1, accent = '#36e0ff';
    for (let i = 0; i < 32 * 18; i++) {
      const r = px[i * 3], g = px[i * 3 + 1], b = px[i * 3 + 2], max = Math.max(r, g, b), min = Math.min(r, g, b), sat = max ? (max - min) / max : 0;
      lum += 0.2126 * r + 0.7152 * g + 0.0722 * b; const score = sat * sat * max;
      if (max > 90 && score > best) {best = score; accent = hex(r * 255 / max, g * 255 / max, b * 255 / max);}
    }
    if (best < 20) accent = '#36e0ff';
    const edges = await raw(t.ffmpeg, main, 'scale=64:36:flags=area,edgedetect=low=0.08:high=0.3,format=gray', 64 * 36, 'gray');
    let sx = 0, sy = 0, sw = 0; for (let y = 0; y < 36; y++) for (let x = 0; x < 64; x++) {const e = edges[y * 64 + x] / 255, wgt = e * e; sx += wgt * (x + 0.5) / 64; sy += wgt * (y + 0.5) / 36; sw += wgt;}
    const focusX = sw ? Math.min(0.72, Math.max(0.28, sx / sw)) : 0.5, focusY = sw ? Math.min(0.72, Math.max(0.28, sy / sw)) : 0.5;
    const commit = (path: string, mime: string, kind: string) => commitFile(store, path, mime, {kind});
    const [a, th, bl, gl] = [await commit(main, png ? 'image/png' : 'image/jpeg', 'PHOTO'), await commit(thumb, 'image/jpeg', 'PHOTO_THUMB'), await commit(blur, 'image/jpeg', 'PHOTO_SOFT'), await commit(glow, 'image/jpeg', 'PHOTO_GLOW')];
    return {assetId: a.id, thumbId: th.id, blurId: bl.id, glowId: gl.id, width: w, height: h, luma: Math.round(lum / (32 * 18)), accent, focusX: Math.round(focusX * 1000) / 1000, focusY: Math.round(focusY * 1000) / 1000};
  } finally {await rm(work, {recursive: true, force: true}).catch(() => {});}
}
/** A picture too large for ffmpeg, decoded by Windows (WPF) straight to at most `max` px on its long side, as PNG. */
async function windowsDecode(input: string, work: string, max: number): Promise<string> {
  const out = join(work, 'decoded.png'), q = (v: string) => `'${v.replace(/'/g, "''")}'`;
  const script = `Add-Type -AssemblyName PresentationCore; $s=[IO.File]::OpenRead(${q(input)}); try { $f=[Windows.Media.Imaging.BitmapDecoder]::Create($s,[Windows.Media.Imaging.BitmapCreateOptions]::None,[Windows.Media.Imaging.BitmapCacheOption]::None).Frames[0]; $k=[Math]::Min(1.0, ${max} / [Math]::Max($f.PixelWidth,$f.PixelHeight)); $b=New-Object Windows.Media.Imaging.BitmapImage; $s.Position=0; $b.BeginInit(); $b.CacheOption=[Windows.Media.Imaging.BitmapCacheOption]::OnLoad; $b.StreamSource=$s; if ($f.PixelWidth -ge $f.PixelHeight) { $b.DecodePixelWidth=[int]($f.PixelWidth*$k) } else { $b.DecodePixelHeight=[int]($f.PixelHeight*$k) }; $b.EndInit(); $e=New-Object Windows.Media.Imaging.PngBitmapEncoder; $e.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($b)); $o=[IO.File]::Create(${q(out)}); try { $e.Save($o) } finally { $o.Close() } } finally { $s.Close() }`;
  await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', script]);
  return out;
}
/** Sharp close-ups: a 2× Real-ESRGAN copy of photos under 2600 px wide (local, made once and kept). Falls back to the photo. */
export async function ensureHd(store: Store, list: Photo[], work: string, signal: AbortSignal | undefined, onStage: (s: string) => void) {
  const need = list.filter(p => p.hdId === undefined && Math.max(p.width, p.height) < 2600);
  if (!need.length) return;
  const caps = await detectCapabilities();
  if (!caps.restoration.available) {for (const p of need) savePhoto(store, {...p, hdId: null}); return;}
  const t = await tools();
  for (const [i, p] of need.entries()) {
    if (signal?.aborted) throw new AppError('CANCELLED', 'Cancelled.');
    onStage(`Sharpening photo ${i + 1} of ${need.length} for close-ups (AI, on this PC) · ${4 + Math.round(i / need.length * 6)} %`);
    const dir = join(work, `hd-${p.id}`), inDir = join(dir, 'in'), outDir = join(dir, 'out'); await mkdir(inDir, {recursive: true});
    try {
      await run(t.ffmpeg, ['-v', 'error', '-i', await assetPath(store, p.assetId), '-frames:v', '1', '-vf', 'format=rgb24', '-y', join(inDir, 'p.png')]);
      await runRestoration(inDir, outDir, signal, undefined, 2);
      const out = (await readdir(outDir)).find(f => f.endsWith('.png')); if (!out) throw new Error('no output');
      const a = await commitFile(store, join(outDir, out), 'image/png', {kind: 'PHOTO_HD', photoId: p.id, model: 'realesr-animevideov3-x2'});
      savePhoto(store, {...freshPhoto(store, p), hdId: a.id});
    } catch (error) {if (signal?.aborted) throw error; savePhoto(store, {...freshPhoto(store, p), hdId: null});}
    finally {await rm(dir, {recursive: true, force: true}).catch(() => {});}
  }
}

/** A Director box made safe: inside the photo, not tiny, not most of it. */
export const safeBox = (b: {x: number; y: number; w: number; h: number}, minW: number, minH: number, maxArea = 0.5) => {
  const w = Math.min(0.95, Math.max(minW, b.w)), h = Math.min(0.95, Math.max(minH, b.h)), x = Math.min(1 - w, Math.max(0, b.x)), y = Math.min(1 - h, Math.max(0, b.y));
  return w * h > maxArea ? null : {x, y, w, h};
};
const unionOf = (list: Box[]): Box => {const x0 = Math.min(...list.map(q => q.x)), y0 = Math.min(...list.map(q => q.y)), x1 = Math.max(...list.map(q => q.x + q.w)), y1 = Math.max(...list.map(q => q.y + q.h)); return {x: x0, y: y0, w: x1 - x0, h: y1 - y0};};
const clampBox = (b: Box): Box => {const w = Math.min(1, b.w), h = Math.min(1, b.h); return {x: Math.min(1 - w, Math.max(0, b.x)), y: Math.min(1 - h, Math.max(0, b.y)), w, h};};
/** The framing tightened onto the lifted elements (padded), as close as the sharpness limit allows, same aspect. */
export function closeOn(view: Box, keep: Box[], minW: number): Box {
  if (!keep.length) return view;
  const u = unionOf(keep), pad = 0.06, ratio = view.h / Math.max(0.01, view.w);
  const w = Math.min(view.w, Math.max(minW, u.w + 2 * pad, (u.h + 2 * pad) / ratio)), h = w * ratio;
  return w >= view.w - 0.005 ? view : clampBox({x: u.x + u.w / 2 - w / 2, y: u.y + u.h / 2 - h / 2, w, h});
}
/** A framing moved or shrunk off every losing figure, keeping all lifted elements inside and ≥ minW wide; null when impossible. */
export function clearOfLosses(view: Box, keep: Box[], losses: Box[], minW: number): Box | null {
  let v = {...view}; const u = keep.length ? unionOf(keep) : null;
  for (let pass = 0; pass < 6; pass++) {
    const hit = losses.find(l => overlaps(v, l)); if (!hit) return v;
    const cands: Box[] = [
      {x: v.x, y: v.y, w: hit.x - v.x, h: v.h}, {x: hit.x + hit.w, y: v.y, w: v.x + v.w - hit.x - hit.w, h: v.h},
      {x: v.x, y: v.y, w: v.w, h: hit.y - v.y}, {x: v.x, y: hit.y + hit.h, w: v.w, h: v.y + v.h - hit.y - hit.h},
      {...v, x: hit.x - v.w}, {...v, x: hit.x + hit.w}, {...v, y: hit.y - v.h}, {...v, y: hit.y + hit.h},
    ].filter(c => c.x >= -0.001 && c.y >= -0.001 && c.x + c.w <= 1.001 && c.y + c.h <= 1.001 && c.w >= minW && c.h >= 0.12 && (!u || insideBox(u, c)) && !overlaps(c, hit));
    if (!cands.length) return null;
    v = cands.sort((a, b) => losses.filter(l => overlaps(a, l)).length - losses.filter(l => overlaps(b, l)).length || b.w * b.h - a.w * a.h)[0];
  }
  return losses.some(l => overlaps(v, l)) ? null : v;
}
/**
 * The chart's line, measured from the photo at its own resolution: per column the most vivid bright pixel, a light 3-point
 * median, and only between the first and last column where the line really is — never extended to the box edge.
 */
async function chartPath(store: Store, p: Photo, b: Box) {
  const t = await tools(), X = Math.round(b.x * p.width), Y = Math.round(b.y * p.height), Wd = Math.max(8, Math.round(b.w * p.width)), Ht = Math.max(8, Math.round(b.h * p.height));
  const C = Math.min(Wd, 900), R = Math.min(Ht, 420);
  const px = await raw(t.ffmpeg, await assetPath(store, p.assetId), `crop=${Wd}:${Ht}:${X}:${Y},scale=${C}:${R}:flags=area`, C * R * 3, 'rgb24');
  const cands: Array<Array<{r: number; s: number}>> = [], bg = [0, 0, 0]; let bn = 0, seed = {c: -1, r: 0, s: 0};
  for (let c = 0; c < C; c++) {const col: number[] = []; for (let r = 0; r < R; r++) {const i = (r * C + c) * 3, mx = Math.max(px[i], px[i + 1], px[i + 2]), mn = Math.min(px[i], px[i + 1], px[i + 2]); col.push(mx > 110 ? (mx - mn) * mx : 0); if (mx - mn < 24) {bg[0] += px[i]; bg[1] += px[i + 1]; bg[2] += px[i + 2]; bn++;}}
    const peaks = col.flatMap((v, r) => v > 4000 && v >= (col[r - 1] ?? 0) && v >= (col[r + 1] ?? 0) ? [{r, s: v}] : []); cands.push(peaks);
    for (const q of peaks) if (q.s > seed.s) seed = {c, r: q.r, s: q.s};}
  const back = bn > C * 4 ? hex(bg[0] / bn, bg[1] / bn, bg[2] / bn) : null;
  const measure = (ys: Array<number | null>) => {const c0 = ys.findIndex(v => v !== null), c1 = ys.length - 1 - [...ys].reverse().findIndex(v => v !== null);
    const found = c0 < 0 ? 0 : ys.slice(c0, c1 + 1).filter(v => v !== null).length; return {ys, c0, c1, confidence: c0 < 0 ? 0 : found / (c1 - c0 + 1)};};
  const usable = (m: ReturnType<typeof measure>) => m.c0 >= 0 && m.c1 - m.c0 >= C * 0.3 && m.confidence >= 0.5;
  const series: Array<number | null> = Array.from({length: C}, () => null), jump = Math.max(2, R * 0.08);
  if (seed.c >= 0) for (const dir of [1, -1]) {let prev = seed.r; for (let c = dir > 0 ? seed.c : seed.c - 1; c >= 0 && c < C; c += dir) {const near = cands[c].reduce<{r: number; s: number} | null>((m, q) => Math.abs(q.r - prev) <= jump && (!m || Math.abs(q.r - prev) < Math.abs(m.r - prev)) ? q : m, null); if (near) {series[c] = (near.r + 0.5) / R; prev = near.r;}}}
  const tracked = measure(series), envelope = measure(cands.map(col => col.length ? (Math.min(...col.map(q => q.r)) + 0.5) / R : null));
  const pick = usable(tracked) ? tracked : usable(envelope) ? envelope : null;
  if (!pick) return back ? {path: null, bg: back, tip: false} : null;
  const {ys, c0, c1, confidence} = pick;
  const span = ys.slice(c0, c1 + 1), filled = span.map((v, i) => {if (v !== null) return v; let a = i, z0 = i; while (a > 0 && span[a] === null) a--; while (z0 < span.length - 1 && span[z0] === null) z0++; const va = span[a], vz = span[z0]; return va !== null && vz !== null ? va + (vz - va) * (i - a) / Math.max(1, z0 - a) : (va ?? vz ?? 0.5);});
  const smooth = filled.map((_, i) => {const win = filled.slice(Math.max(0, i - 1), i + 2).sort((m, n) => m - n); return win[Math.floor(win.length / 2)];});
  const step = Math.max(1, Math.floor(smooth.length / 200)), r4 = (v: number) => Math.round(v * 10000) / 10000, out: number[] = [];
  for (let i = 0; i < smooth.length; i += step) out.push(r4((c0 + i + 0.5) / C), r4(smooth[i]));
  if ((smooth.length - 1) % step) out.push(r4((c1 + 0.5) / C), r4(smooth[smooth.length - 1]));
  // The traced line's own colour — a red series reads as losing.
  let sr = 0, sg = 0, sb = 0, sn = 0; for (let c = c0; c <= c1; c++) {const y = ys[c]; if (y == null) continue; const i = (Math.min(R - 1, Math.max(0, Math.round(y * R - 0.5))) * C + c) * 3; sr += px[i]; sg += px[i + 1]; sb += px[i + 2]; sn++;}
  const red = sn > 0 && sr / sn > 140 && sr / sn - sg / sn > 55 && sr / sn - sb / sn > 40;
  return {path: out as number[] | null, bg: back, tip: confidence >= 0.55, red};
}
/** A traced chart series that declines (ends ≥ 10 % of its box lower than it starts, mostly falling). */
export const declining = (path: number[] | undefined) => {if (!path || path.length < 8) return false; const v = path.filter((_, k) => k % 2 === 1).map(y => -y), steps = v.slice(1).map((q, k) => q - v[k]); return v[0] - v[v.length - 1] > 0.1 && steps.filter(d => d <= 0.02).length >= steps.length * 0.6;};
/**
 * A big number (or a line of text) inside an element: its own line (the tallest line), the element's background and the
 * text's colour, measured from the photo — so a counter or a typing cover sits exactly on the real line.
 */
export async function numberLine(store: Store, p: Photo, b: Box) {
  const t = await tools(), C = 160, R = Math.max(16, Math.min(120, Math.round(C * (b.h * p.height) / Math.max(1, b.w * p.width))));
  const X = Math.round(b.x * p.width), Y = Math.round(b.y * p.height), Wd = Math.max(8, Math.round(b.w * p.width)), Ht = Math.max(8, Math.round(b.h * p.height));
  const px = await raw(t.ffmpeg, await assetPath(store, p.assetId), `crop=${Wd}:${Ht}:${X}:${Y},scale=${C}:${R}:flags=area`, C * R * 3, 'rgb24'), at = (x: number, y: number) => (y * C + x) * 3;
  const bg = [0, 0, 0]; let n = 0; const add = (i: number) => {bg[0] += px[i]; bg[1] += px[i + 1]; bg[2] += px[i + 2]; n++;};
  for (let x = 2; x < C - 2; x++) {add(at(x, 2)); add(at(x, R - 3));} for (let y = 2; y < R - 2; y++) {add(at(2, y)); add(at(C - 3, y));}
  bg.forEach((v, k) => bg[k] = v / Math.max(1, n));
  const ink = (i: number) => Math.abs(px[i] - bg[0]) + Math.abs(px[i + 1] - bg[1]) + Math.abs(px[i + 2] - bg[2]) > 90;
  let best: [number, number] | null = null, runY: number | null = null;
  for (let y = 3; y <= R - 3; y++) {let c = 0; if (y < R - 3) for (let x = 3; x < C - 3; x++) if (ink(at(x, y))) c++;
    if (c >= 2 && runY === null) runY = y; else if (c < 2 && runY !== null) {if (!best || y - runY > best[1] - best[0]) best = [runY, y]; runY = null;}}
  if (!best || best[1] - best[0] < R * 0.12 || best[1] - best[0] > R * 0.6) return null;
  let x0 = C, x1 = 0; const fg = [0, 0, 0]; let m = 0;
  for (let y = best[0]; y < best[1]; y++) for (let x = 3; x < C - 3; x++) {const i = at(x, y); if (ink(i)) {x0 = Math.min(x0, x); x1 = Math.max(x1, x); fg[0] += px[i]; fg[1] += px[i + 1]; fg[2] += px[i + 2]; m++;}}
  if (!m || x1 <= x0) return null;
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  // The plate's colour is the MEDIAN of a ring just outside the value's own box, and the count is
  // drawn only when that ring is uniform (else a plate would show as a patch: the number only glows).
  const ring: number[][] = [[], [], []], take = (x: number, y: number) => {if (x < 0 || y < 0 || x >= C || y >= R) return; const i = at(x, y); for (let k = 0; k < 3; k++) ring[k].push(px[i + k]);};
  for (let x = x0 - 3; x <= x1 + 3; x++) {take(x, best[0] - 2); take(x, best[1] + 1);} for (let y = best[0] - 2; y <= best[1] + 1; y++) {take(x0 - 3, y); take(x1 + 3, y);}
  const med = ring.map(ch => {const v = [...ch].sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : 0;}), mad = ring.reduce((a, ch, k) => a + ch.reduce((q, v) => q + Math.abs(v - med[k]), 0) / Math.max(1, ch.length), 0) / 3;
  const uniform = ring[0].length >= 8 && mad < 7;
  return {line: {x: r3(x0 / C), y: r3(best[0] / R), w: r3((x1 - x0 + 1) / C), h: r3((best[1] - best[0]) / R)}, bg: uniform ? hex(med[0], med[1], med[2]) : hex(bg[0], bg[1], bg[2]), fg: hex(fg[0] / m, fg[1] / m, fg[2] / m), uniform};
}
/**
 * One read of an element's pixels —
 * - bg / uniform: the median colour of a ring 3-5 px inside its edge, and whether that ring is uniform (a cover of it is invisible);
 * - rows: its text / list / table rows (fractions of the element: [top, bottom]) for a row-by-row reveal (≤ 12, close ones merged);
 * - whole: no glyph is cut by its edges — the outer 2.5 % band on each side holds no partial ink (a border line, which runs
 *   along the whole side, is not ink of a glyph), so a crop of it never cuts a glyph and holds every text box with a margin.
 */
export async function liveRead(store: Store, p: Photo, b: Box): Promise<{bg: string; uniform: boolean; rows: Array<[number, number]>; whole: boolean} | null> {
  const t = await tools(), C = 240, R = Math.max(24, Math.min(420, Math.round(C * (b.h * p.height) / Math.max(1, b.w * p.width))));
  const X = Math.round(b.x * p.width), Y = Math.round(b.y * p.height), Wd = Math.max(8, Math.round(b.w * p.width)), Ht = Math.max(8, Math.round(b.h * p.height));
  const px = await raw(t.ffmpeg, await assetPath(store, p.assetId), `crop=${Wd}:${Ht}:${X}:${Y},scale=${C}:${R}:flags=area`, C * R * 3, 'rgb24'), at = (x: number, y: number) => (y * C + x) * 3;
  const ring: number[][] = [[], [], []], take = (x: number, y: number) => {const i = at(x, y); for (let k = 0; k < 3; k++) ring[k].push(px[i + k]);};
  for (const d of [3, 5]) {for (let x = d; x < C - d; x += 2) {take(x, d); take(x, R - 1 - d);} for (let y = d; y < R - d; y += 2) {take(d, y); take(C - 1 - d, y);}}
  const med = ring.map(ch => {const v = [...ch].sort((m, n) => m - n); return v[Math.floor(v.length / 2)] ?? 0;});
  const mad = ring.reduce((a, ch, k) => a + ch.reduce((q, v) => q + Math.abs(v - med[k]), 0) / Math.max(1, ch.length), 0) / 3;
  const ink = (x: number, y: number) => {const i = at(x, y); return Math.abs(px[i] - med[0]) + Math.abs(px[i + 1] - med[1]) + Math.abs(px[i + 2] - med[2]) > 90;};
  // Rows: runs of lines with ink across ≥ 1 % of the width (inside a 3 px inset), gaps under 2 px merged.
  const runs: Array<[number, number]> = []; let s0 = -1;
  for (let y = 3; y <= R - 3; y++) {let n = 0; if (y < R - 3) for (let x = 3; x < C - 3; x++) if (ink(x, y)) n++; const on = y < R - 3 && n >= Math.max(2, C * 0.01);
    if (on && s0 < 0) s0 = y; else if (!on && s0 >= 0) {const last = runs.at(-1); if (last && s0 - last[1] < 2) last[1] = y; else if (y - s0 >= 2) runs.push([s0, y]); s0 = -1;}}
  while (runs.length > 12) {let k = 0; for (let i = 1; i < runs.length - 1; i++) if (runs[i + 1][0] - runs[i][1] < runs[k + 1][0] - runs[k][1]) k = i; runs.splice(k, 2, [runs[k][0], runs[k + 1][1]]);}
  const pad = (v: number) => Math.round(v * 1000) / 1000, rows = runs.map(([a, z]): [number, number] => [pad(Math.max(0, (a - 1) / R)), pad(Math.min(1, (z + 1) / R))]);
  // Whole: partial ink (3-75 % of a band line) in the outer band of any side means a glyph is cut there.
  const band = Math.max(2, Math.round(Math.min(C, R) * 0.025));
  const cutH = (y: number) => {let n = 0; for (let x = 0; x < C; x++) if (ink(x, y)) n++; return n >= C * 0.03 && n <= C * 0.75;};
  const cutV = (x: number) => {let n = 0; for (let y = 0; y < R; y++) if (ink(x, y)) n++; return n >= R * 0.03 && n <= R * 0.75;};
  let cuts = 0; for (let d = 1; d <= band; d++) {if (cutH(d)) cuts++; if (cutH(R - 1 - d)) cuts++; if (cutV(d)) cuts++; if (cutV(C - 1 - d)) cuts++;}
  return {bg: hex(med[0], med[1], med[2]), uniform: mad < 7, rows: rows.length >= 2 ? rows : [], whole: cuts <= 1};
}
/**
 * The text lines of a card, measured from its pixels — rows whose ink (pixels far from the card's
 * own background) runs across at least 1.5 % of the width form a line; returns the tallest line and the median line height,
 * as fractions of the PHOTO height (null when no line is found).
 */
export async function textRows(store: Store, p: Photo, b: Box): Promise<{tallest: number; median: number; lines: number} | null> {
  const t = await tools(), C = 480, R = Math.max(24, Math.min(720, Math.round(C * (b.h * p.height) / Math.max(1, b.w * p.width))));
  const X = Math.round(b.x * p.width), Y = Math.round(b.y * p.height), Wd = Math.max(8, Math.round(b.w * p.width)), Ht = Math.max(8, Math.round(b.h * p.height));
  const px = await raw(t.ffmpeg, await assetPath(store, p.assetId), `crop=${Wd}:${Ht}:${X}:${Y},scale=${C}:${R}:flags=area`, C * R * 3, 'rgb24');
  const bg = [0, 0, 0]; let n = 0; for (let x = 0; x < C; x += 3) for (const y of [1, R - 2]) {const i = (y * C + x) * 3; bg[0] += px[i]; bg[1] += px[i + 1]; bg[2] += px[i + 2]; n++;}
  bg.forEach((v, k) => bg[k] = v / Math.max(1, n));
  const runs: number[] = []; let start = -1;
  for (let y = 0; y <= R; y++) {
    let ink = 0; if (y < R) for (let x = 0; x < C; x++) {const i = (y * C + x) * 3; if (Math.abs(px[i] - bg[0]) + Math.abs(px[i + 1] - bg[1]) + Math.abs(px[i + 2] - bg[2]) > 110) ink++;}
    const on = y < R && ink >= C * 0.015; if (on && start < 0) start = y; else if (!on && start >= 0) {if (y - start >= 2 && y - start <= R * 0.5) runs.push(y - start); start = -1;}
  }
  if (!runs.length) return null;
  const toPhoto = (rows: number) => rows / R * b.h, sorted = [...runs].sort((m, k) => m - k);
  return {tallest: toPhoto(sorted.at(-1)!), median: toPhoto(sorted[Math.floor(sorted.length / 2)]), lines: runs.length};
}
/** The colour around a bar (its track / the card behind it), measured above and below it. */
async function barBackground(store: Store, p: Photo, b: Box) {
  const t = await tools(), pad = Math.max(0.004, b.h * 1.5), box = {x: b.x, y: Math.max(0, b.y - pad), w: b.w, h: Math.min(1 - Math.max(0, b.y - pad), b.h + 2 * pad)};
  const C = 64, R = 12, X = Math.round(box.x * p.width), Y = Math.round(box.y * p.height), Wd = Math.max(8, Math.round(box.w * p.width)), Ht = Math.max(4, Math.round(box.h * p.height));
  const px = await raw(t.ffmpeg, await assetPath(store, p.assetId), `crop=${Wd}:${Ht}:${X}:${Y},scale=${C}:${R}:flags=area`, C * R * 3, 'rgb24');
  const s = [0, 0, 0]; let n = 0; for (const y of [0, R - 1]) for (let x = 0; x < C; x++) {const i = (y * C + x) * 3; s[0] += px[i]; s[1] += px[i + 1]; s[2] += px[i + 2]; n++;}
  return hex(s[0] / n, s[1] / n, s[2] / n);
}
const COUNT_VALUE = /^[^\d-]{0,3}-?[\d,]*\.?\d+[^\d]{0,3}$/;
/** A value is grounded when the screen's facts (copied by the Director from the screen) hold exactly those digits. */
export const numberInFacts = (value: string, facts: Facts | undefined) => !!facts && facts.numbers.some(n => digitsOf(n.value) === digitsOf(value) && digitsOf(value).length > 0);
/**
 * Light-mode screenshots in a trailer: never a raw colour inversion. Neutral surfaces and text are remapped to the dark brand
 * theme (white → navy, black text → near white) while saturated colours keep their own colour; the same formula maps measured colours.
 */
export const LIGHT_LUMA = 150;
const DARK_EXPR = (k: number, base: number, span: number) => `st(0,r(X,Y));st(1,g(X,Y));st(2,b(X,Y));st(3,clip((max(max(ld(0),ld(1)),ld(2))-min(min(ld(0),ld(1)),ld(2))-30)/50,0,1));st(4,1-(0.2126*ld(0)+0.7152*ld(1)+0.0722*ld(2))/255);ld(3)*ld(${k})+(1-ld(3))*(${base}+ld(4)*${span})`;
const darkMap = (c: string) => {const n = parseInt(c.slice(1), 16), r = n >> 16 & 255, g = n >> 8 & 255, b = n & 255, w = Math.min(1, Math.max(0, (Math.max(r, g, b) - Math.min(r, g, b) - 30) / 50)), v = 1 - (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return hex(w * r + (1 - w) * (10 + v * 226), w * g + (1 - w) * (17 + v * 225), w * b + (1 - w) * (40 + v * 215));};
/** Films never show a dark-theme copy of a screen any more — a screenshot is never darker than the owner's. */
export const darkFor = (_p: Photo): Photo['dark'] => null;
export const EXPOSE_VERSION = 1;
/** The picture a film shows: the auto-exposed copy when it is current, else the sharp (HD) copy, else the photo. */
export const shownOf = (p: Photo) => p.exposed && p.exposed.version === EXPOSE_VERSION && p.exposed.from === (p.hdId ?? p.assetId) ? p.exposed.sharp : p.hdId ?? p.assetId;
/**
 * Auto-exposure per screenshot, made once and kept — the levels are lifted so a dark UI's navy is
 * never crushed (black point up), a gentle S-curve adds contrast with an overall +5-10 % lift (more for darker screens), the
 * same curve on every channel (brand colours keep their hue), then a light unsharp for crisp text. Never darker than the source.
 */
export async function ensureExposed(store: Store, list: Photo[], work: string, signal: AbortSignal | undefined, onStage: (s: string) => void) {
  const need = list.filter(p => shownOf(p) !== (p.exposed?.sharp ?? '') ); if (!need.length) return;
  const t = await tools();
  for (const [i, p] of need.entries()) {
    if (signal?.aborted) throw new AppError('CANCELLED', 'Cancelled.');
    onStage(`Brightening and sharpening screenshot ${i + 1} of ${need.length} · 5 %`);
    const from = p.hdId ?? p.assetId, dir = join(work, `exp-${p.id}`); await mkdir(dir, {recursive: true});
    const lift = p.luma < 60 ? 0.1 : p.luma < 150 ? 0.07 : 0.05, b = (v: number) => Math.min(1, v).toFixed(3);
    // Black point up (0 → lift × 0.4), shadows and mids lifted, highlights kept (an S-shaped rise that never lowers a value).
    const curve = `0/${b(lift * 0.4)} 0.12/${b(0.12 + lift * 0.75)} 0.5/${b(0.5 + lift)} 0.85/${b(0.85 + lift * 0.5)} 1/1`;
    try {
      const out = join(dir, 'exposed.png');
      await run(t.ffmpeg, ['-v', 'error', '-i', await assetPath(store, from), '-frames:v', '1', '-vf', `format=rgb24,curves=all='${curve}',unsharp=5:5:0.35:5:5:0,format=rgb24`, '-y', out], {signal});
      const a = await commitFile(store, out, 'image/png', {kind: 'PHOTO_EXPOSED', photoId: p.id, lift});
      savePhoto(store, {...freshPhoto(store, p), exposed: {from, sharp: a.id, version: EXPOSE_VERSION}});
    } catch (error) {if (signal?.aborted) throw error; store.audit('PHOTO_FILM_EXPOSURE_SKIPPED', {photoId: p.id, reason: error instanceof Error ? error.message.slice(0, 200) : 'unknown'});}
    finally {await rm(dir, {recursive: true, force: true}).catch(() => {});}
  }
}
export async function ensureDark(store: Store, list: Photo[], work: string, signal: AbortSignal | undefined, onStage: (s: string) => void) {
  const need = list.filter(p => p.luma > LIGHT_LUMA && !darkFor(p)); if (!need.length) return;
  const t = await tools();
  for (const [i, p] of need.entries()) {
    if (signal?.aborted) throw new AppError('CANCELLED', 'Cancelled.');
    onStage(`Turning light screenshot ${i + 1} of ${need.length} into the dark theme · 11 %`);
    const from = p.hdId ?? p.assetId, dir = join(work, `dark-${p.id}`); await mkdir(dir, {recursive: true});
    const sharp = join(dir, 'dark.png'), blur = join(dir, 'blur.jpg'), glow = join(dir, 'glow.jpg'), small = (side: number) => `scale=${p.width >= p.height ? side : -2}:${p.width >= p.height ? -2 : side}:flags=lanczos`;
    try {
      await run(t.ffmpeg, ['-v', 'error', '-i', await assetPath(store, from), '-frames:v', '1', '-vf', `format=gbrp,geq=r='${DARK_EXPR(0, 10, 226)}':g='${DARK_EXPR(1, 17, 225)}':b='${DARK_EXPR(2, 40, 215)}',format=rgb24`, '-y', sharp], {signal});
      await run(t.ffmpeg, ['-v', 'error', '-i', sharp, '-frames:v', '1', '-vf', `${small(1280)},gblur=sigma=7`, '-q:v', '3', '-y', blur], {signal});
      await run(t.ffmpeg, ['-v', 'error', '-i', sharp, '-frames:v', '1', '-vf', `${small(960)},colorlevels=rimin=0.42:gimin=0.42:bimin=0.42,eq=saturation=1.4,gblur=sigma=14`, '-q:v', '3', '-y', glow], {signal});
      const a = await commitFile(store, sharp, 'image/png', {kind: 'PHOTO_DARK', photoId: p.id}), bl = await commitFile(store, blur, 'image/jpeg', {kind: 'PHOTO_DARK_SOFT', photoId: p.id}), gl = await commitFile(store, glow, 'image/jpeg', {kind: 'PHOTO_DARK_GLOW', photoId: p.id});
      savePhoto(store, {...freshPhoto(store, p), dark: {from, sharp: a.id, blur: bl.id, glow: gl.id}});
    } catch (error) {if (signal?.aborted) throw error; store.audit('PHOTO_FILM_DARK_SKIPPED', {photoId: p.id, reason: error instanceof Error ? error.message.slice(0, 200) : 'unknown'});}
    finally {await rm(dir, {recursive: true, force: true}).catch(() => {});}
  }
}
/** The exact image the film renders for a photo (dark copy in trailers, else the HD copy, else the photo) and its pixel size. */
export const sourceOf = (p: Photo, _purpose: Purpose) => {const k = p.hdId ? 2 : 1;
  return {assetId: shownOf(p), w: p.width * k, h: p.height * k};};
/** The narrowest window (fraction of the photo width) that stays sharp at this output width (≤ ~1.3× enlargement). */
export const sharpWOf = (p: Photo, outputW: number) => Math.min(0.95, Math.max(0.12, outputW * 1.08 / ((p.hdId ? p.width * 2 : p.width) * 1.3)));

/** The beats of a caption ("Rule. Proof. Boost." → 3): sentence-final stops, else 1. */
const captionBeats = (text: string | null) => text ? Math.max(1, text.split(/[.!?]+/).map(t => t.trim()).filter(Boolean).length) : 0;
/**
 * Film length budget. When the scenes plus the
 * ending cards run long: repeated screens (a later appearance of a screen already shown), then extra type and bridge
 * scenes, are left out, latest first; then shots shrink toward 2.4 s. Short films are left as they are (nothing invented).
 */
function fitLength(items: FilmItem[], o: {fps: number; tune: Tune; cards: number; notes: string[]}) {
  const max = Math.max(o.tune.filmMinSeconds, o.tune.filmMaxSeconds) * o.fps, total = () => items.reduce((n, it) => n + it.frames, 0) + o.cards * o.fps;
  if (total() <= max) return;
  const seen = new Set<string>(), repeats: FilmItem[] = [];
  for (const it of items) if (it.kind === 'SHOT' && it.scene !== 'MONTAGE') {if (seen.has(it.photoId)) repeats.push(it); seen.add(it.photoId);}
  const firstType = items.find(it => it.kind === 'TYPE'), extras = items.filter(it => (it.kind === 'TYPE' && it !== firstType) || it.kind === 'BRIDGE' || (it.kind === 'CLIP' && it.source === 'FOOTAGE'));
  for (const it of [...repeats.reverse(), ...extras.reverse()]) {if (total() <= max) break; if (it === items.at(-1)) continue; items.splice(items.indexOf(it), 1); o.notes.push(`film length: a ${it.kind === 'SHOT' ? 'repeated screen' : it.kind.toLowerCase()} scene was left out to stay under ${o.tune.filmMaxSeconds} s`);}
  // Shots shrink toward 2.4 s — never the last one (its reading hold before the pull into the void) nor one with its own length.
  // A shot never shrinks below its words' reading time.
  const over = total() - max, floorOf = (it: FilmItem) => Math.max(Math.round(2.4 * o.fps), readFrames(it, o.fps, o.tune)), shrinks = (it: FilmItem) => it.kind === 'SHOT' && !it.toVoid && !(it.tune?.shotSeconds) && it.frames > floorOf(it), room = items.reduce((n, it) => n + (shrinks(it) ? it.frames - floorOf(it) : 0), 0);
  if (over > 0 && room > 0) {const k = Math.min(1, over / room); for (const it of items) if (shrinks(it)) it.frames = Math.round(it.frames - (it.frames - floorOf(it)) * k);}
}
/** The frames an item needs so its caption / type line is read (reading time + caption fades + about two cuts). */
function readFrames(it: FilmItem, fps: number, tune: Tune) {
  const text = it.kind === 'TYPE' ? it.lines.join(' ') : 'caption' in it && it.caption ? it.caption : null; if (!text) return 0;
  return Math.ceil((readingSeconds(text) + (it.kind === 'TYPE' ? 0 : tune.captionIn + tune.captionOut) + 0.45) * fps);
}

// ── Round 9: semantic losses, sharper hero crops and the local repairs the review loop can call ───────────────────────────
/** The brief asks to show losses / drawdowns itself (then losing figures may be featured). */
export const wantsLosses = (instruction: string | null | undefined) => /\b(show|include|feature|highlight|honest(ly)?|transparent(ly)?)\b[^.\n]{0,40}\b(loss(es)?|losing|drawdowns?|red (trades|figures|numbers))\b/i.test(instruction ?? '');
const semanticCache = new Map<string, Box[]>();
/**
 * The elements of a picture whose own text shows a losing figure — a negative
 * value, a loss / drawdown / losing label, a win rate under 40 % — from the Director's read (numbers bound to an element) and
 * one Windows OCR pass over every element at 3×. Only the innermost such element is returned (a panel holding a flagged card
 * is not itself blocked; a panel with sub-cards none of which is flagged is skipped — the figure sits in an undetected part
 * of it, and the red-pixel losses still guard that part). Empty when the brief asks for losses. Made once per picture.
 */
export async function semanticLosses(store: Store, p: Photo, facts: Facts | undefined, instruction: string | null | undefined): Promise<Box[]> {
  if (wantsLosses(instruction) || p.mockup) return [];
  const els = p.elements ?? [], key = `${p.assetId}:${p.elementsVersion ?? 0}:${hashLite(JSON.stringify(facts?.numbers ?? []))}`, kept = semanticCache.get(key); if (kept) return kept;
  if (!els.length) return [];
  const flagged = new Set<number>();
  for (const n of facts?.numbers ?? []) if (n.element > 0 && n.element <= els.length && losingFigure(n.value, n.label)) flagged.add(n.element - 1);
  const texts = await ocrBoxes(store, p, els, 3).catch(() => null);
  texts?.forEach((t, i) => {if (losingText(t)) flagged.add(i);});
  const area = (b: Box) => b.w * b.h, list = [...flagged];
  const out = list.filter(i => !list.some(j => j !== i && area(els[j]) < area(els[i]) && insideBox(els[j], els[i])) && !els.some((o, j) => j !== i && insideBox(o, els[i]) && area(o) >= area(els[i]) * 0.1 && area(o) < area(els[i]) * 0.9)).map(i => els[i]);
  semanticCache.set(key, out); return out;
}
const hashLite = (t: string) => {let h = 0; for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0; return (h >>> 0).toString(36);};
/** The pictures with their semantic losses added to the red-pixel ones (every lossy() check then honours both). */
export async function withSemanticLosses(store: Store, list: Photo[], reads: Map<number, Read>, instruction: string | null | undefined): Promise<Photo[]> {
  const out: Photo[] = [];
  for (const [i, p] of list.entries()) {const extra = await semanticLosses(store, p, reads.get(i + 1)?.facts, instruction).catch(() => []); out.push(extra.length ? {...p, losses: [...(p.losses ?? []), ...extra]} : p);}
  return out;
}
/** Words and digits a crop's text reads as (OCR lines → lower-case tokens of 2+ letters / digits). */
const tokensOf = (lines: string[]) => lines.join(' ').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}.,%$]*/gu)?.filter(t => t.length >= 2) ?? [];
const enlarged = new Map<string, {assetId: string; how: string}>();
/**
 * A sharper copy of exactly a hero crop, twice its pixels — the local text-safe AI upscale
 * (Real-ESRGAN, the same backend as recording upscales), kept ONLY when OCR still reads the same words and the same digits as
 * on the plain crop; otherwise (or without the AI backend) Lanczos 2× with a light sharpen. Made once per picture and box.
 */
export async function enlargeHero(store: Store, p: Photo, b: Box, signal?: AbortSignal): Promise<{assetId: string; how: string} | null> {
  const key = `${p.assetId}:${boxKey(b)}`, hit = enlarged.get(key); if (hit) return hit;
  const t = await tools(), dir = join(store.root, 'staging', `hero-${randomUUID()}`), inDir = join(dir, 'in'), outDir = join(dir, 'out'); await writableDirectory(store, dir); await mkdir(inDir, {recursive: true});
  try {
    const X = Math.max(0, Math.round(b.x * p.width)), Y = Math.max(0, Math.round(b.y * p.height)), Wd = Math.max(8, Math.min(p.width - X, Math.round(b.w * p.width))), Ht = Math.max(8, Math.min(p.height - Y, Math.round(b.h * p.height)));
    const plain = join(inDir, 'crop.png'), lanczos = join(dir, 'lanczos.png'), src = await assetPath(store, p.assetId);
    await run(t.ffmpeg, ['-v', 'error', '-i', src, '-frames:v', '1', '-vf', `crop=${Wd}:${Ht}:${X}:${Y},format=rgb24`, '-y', plain], {signal});
    await run(t.ffmpeg, ['-v', 'error', '-i', plain, '-frames:v', '1', '-vf', 'scale=iw*2:ih*2:flags=lanczos,unsharp=5:5:0.45:5:5:0,format=rgb24', '-y', lanczos], {signal});
    let out = lanczos, how = 'Lanczos 2× with a light sharpen';
    if ((await detectCapabilities()).restoration.available) try {
      await runRestoration(inDir, outDir, signal, undefined, 2);
      const ai = (await readdir(outDir)).find(n => n.endsWith('.png')), read = ai ? await readText([lanczos, join(outDir, ai)]).catch(() => null) : null;
      if (ai && read) {const was = tokensOf(read.get(lanczos) ?? []), now = new Set(tokensOf(read.get(join(outDir, ai)) ?? [])), digits = digitsOf(was.join(' '));
        const same = was.length > 0 && was.filter(w => now.has(w)).length >= was.length * 0.9 && digitsOf([...now].join(' ')).includes(digits);
        if (same) {out = join(outDir, ai); how = 'AI upscale 2×, its text checked by OCR';} else how = 'Lanczos 2× with a light sharpen (the AI copy changed the text)';}
    } catch (error) {if (signal?.aborted) throw error;}
    const a = await commitFile(store, out, 'image/png', {kind: 'PHOTO_HERO_SHARP', photoId: p.id, how});
    const made = {assetId: a.id, how}; enlarged.set(key, made); return made;
  } catch (error) {if (signal?.aborted) throw error; return null;}
  finally {await rm(dir, {recursive: true, force: true}).catch(() => {});}
}
/**
 * Local repairs the review loop can apply to a stored plan for measured faults. Each returns the notes of what it
 * changed (empty = nothing to do); none of them invents content.
 * liftBrightness: scenes too dark (measured average luma under the target) get a brighter stage and screen exposure.
 */
export function liftBrightness(items: FilmItem[], measuredLuma: number, target = 70): string[] {
  if (!(measuredLuma > 0) || measuredLuma >= target) return [];
  const k = Math.min(1.6, target / measuredLuma), notes: string[] = [];
  for (const it of items) {
    const tune = (it.tune ?? {}) as Record<string, unknown>, lift = Math.min(1, Number(tune.backdropLift ?? 0.75) + 0.5 * (k - 1)), exposure = Math.min(1.4, Number(tune.exposure ?? 1) * Math.sqrt(k));
    it.tune = {...(it.tune ?? {}), backdropLift: Math.round(lift * 100) / 100, ...(it.kind === 'CARD' || it.kind === 'TYPE' ? {} : {exposure: Math.round(exposure * 100) / 100}), vignette: 0} as FilmItem['tune'];
  }
  notes.push(`brightness lifted toward ${target}/255 (measured ${Math.round(measuredLuma)}): brighter stage light, screens ×${Math.sqrt(k).toFixed(2)} exposure, no vignette`);
  return notes;
}
/** enforceHeroSize: every cut-out hero aims at least 45 % of the frame width (the sharpness limits still decide the real size). */
export function enforceHeroSize(items: FilmItem[], share = 0.55): string[] {
  let n = 0; for (const it of items) if (it.kind === 'SHOT' && it.cutout && (it.cutout.heroW ?? 0) < share) {it.cutout = {...it.cutout, heroW: Math.min(0.7, Math.max(0.45, share))}; n++;}
  return n ? [`${n} hero card${n > 1 ? 's' : ''} set to ${Math.round(Math.min(0.7, Math.max(0.45, share)) * 100)} % of the frame width`] : [];
}
/** enforceReadingTime: every caption and type line stays on screen for its reading time (the item is lengthened, the words kept). */
export function enforceReadingTime(items: FilmItem[], fps: number, tune: Tune): string[] {
  let n = 0; for (const it of items) {const f = readFrames(it, fps, tune); if (f > it.frames) {it.frames = f; n++;}}
  return n ? [`${n} scene${n === 1 ? '' : 's'} lengthened so ${n === 1 ? 'its words' : 'their words'} can be read`] : [];
}
const CAMERA_ROTATION = ['DOLLY_IN', 'ORBIT', 'PAN', 'RISE', 'TRUCK', 'PUSH_3D'];
/**
 * breakRepeats: two shots of the same picture in a row never hold the same card with the same move — the second takes another
 * clean single card of that picture (else it leaves) and a different camera move.
 */
export function breakRepeats(items: FilmItem[], list: Photo[]): string[] {
  const notes: string[] = [], byId = new Map(list.map(p => [p.id, p]));
  for (let i = items.length - 1; i >= 1; i--) {
    const a = items[i - 1], b = items[i]; if (a.kind !== 'SHOT' || b.kind !== 'SHOT' || a.photoId !== b.photoId || a.scene === 'MONTAGE' || b.scene === 'MONTAGE' || a.cutout || b.cutout) continue;
    const p = byId.get(b.photoId), ha = a.pops.find(q => q.kind !== 'BAR'), hb = b.pops.find(q => q.kind !== 'BAR');
    if (p && ha && hb && boxIou(ha, hb) >= 0.5) {
      const els = p.elements ?? [], alt = els.filter(o => boxIou(o, ha) < 0.3 && !insideBox(o, ha) && !insideBox(ha, o) && o.w * o.h >= 0.02 && o.w * o.h <= 0.35 && !(p.losses ?? []).some(l => overlaps(o, l)) && !isGroup(o, els) && !slices(o, els)).sort((m, n) => n.w * n.h - m.w * m.h)[0];
      if (alt) {const pad = 0.12; b.pops = [{...alt, kind: 'CARD', label: null}]; b.view = safeBox({x: alt.x - alt.w * pad, y: alt.y - alt.h * pad, w: alt.w * (1 + 2 * pad), h: alt.h * (1 + 2 * pad)}, Math.min(0.95, b.view.w), 0.12, 1) ?? b.view; notes.push(`scene ${b.id ?? i + 1}: the same card twice in a row — another card of the same screen instead`);}
      else {a.frames += Math.round(b.frames * 0.5); items.splice(i, 1); notes.push(`scene ${b.id ?? i + 1}: repeated the card before it with nothing new — left out`); continue;}
    }
    if ((b.camera ?? 'PUSH_3D') === (a.camera ?? 'PUSH_3D')) {b.camera = CAMERA_ROTATION.find(c => c !== (a.camera ?? 'PUSH_3D')) ?? 'DOLLY_IN'; notes.push(`scene ${b.id ?? i + 1}: a different camera move than the shot before (same screen)`);}
  }
  return notes;
}

// ── Scenes: the Director's scene list built against the real pixels and the screens' facts ────────────────────────────
export interface BuildCtx {purpose: Purpose; c: Concept; list: Photo[]; outputW: number; arch: Archetype | null; variant: number; variants: number; reads: Map<number, Read>; tune: Tune; counters: boolean; instruction: string; requested: Set<string>; fps: number; strong: boolean;
  /** The film's story profile, the project's videos (recordings and AI footage) with their reads, and whether the brief sets the length. */ profile: StoryProfile; clips: Clip[]; clipReads: ClipRead[]; fitToLength: boolean;
  /** Second build after the one rewrite ask: words that still only repeat a screen label are left out (with a note). */ dropCopied?: boolean;
  /** Ids the owner's words forbid — never placed (no pointer when the cursor is forbidden, no cursor scene). */ forbidden?: Set<string>;
  /** Each video's intelligence (by clip id), its useful area (browser bars / taskbar out) and the film's shared grade. */
  intel?: Map<string, ClipIntel>; crops?: Map<string, Box>; grade?: FilmGrade | null}
export interface Built {scenes: FilmItem[]; button: FilmItem | null; notPlaced: Array<{id: string; reason: string}>; used: Set<string>; notes: string[]; footageUsed: string[];
  /** Captions / type lines / montage and button words that only repeat a screen label (≤ 3 words). */ copied: string[];
  /** Every caption and type line the Director wrote: how many were kept, and each one removed with its reason. */ captions: {kept: number; removed: Array<{text: string; reason: string}>}}
export async function buildScenes(store: Store, x: BuildCtx): Promise<Built> {
  // Every picture's losing figures include the elements whose own text reads as a loss.
  const showLosses = wantsLosses(x.instruction), list = showLosses ? x.list : await withSemanticLosses(store, x.list, x.reads, x.instruction);
  const {purpose, c, arch, tune, fps, reads, profile} = x, clean = cleanFor(profile), footageClips = x.clips.filter(q => q.kind === 'FOOTAGE'), A = arch ? ARCHETYPE[arch] : null, r = RECIPES[purpose], sec = (s: number) => Math.max(1, Math.round(s * fps));
  const pace = (c.pace === 'SLOWER' ? 1.2 : c.pace === 'FASTER' ? 0.82 : 1) * tune.pace, vary = x.variants > 1 ? [1, 0.85, 1.15][x.variant % 3] : 1;
  const paper = new Set([...reads.values()].filter(q => q.mode === 'PAPER').map(q => q.photo)), live = new Set([...reads.values()].filter(q => q.mode === 'LIVE').map(q => q.photo)), stages = new Map([...reads.values()].map(q => [q.photo, q.stage]));
  const factsOf = (photo: number) => reads.get(photo)?.facts;
  const emptyPhotos = new Set([...reads.values()].filter(q => q.use === 'SKIP').map(q => q.photo));
  const tone = (p: Photo, col: string) => purpose === 'TRAILER' && darkFor(p) ? darkMap(col) : col, minWOf = (p: Photo) => sharpWOf(p, x.outputW);
  const items: FilmItem[] = [], meta = new Map<FilmItem, Array<Shows | undefined>>(), notPlaced: Built['notPlaced'] = [], used = new Set<string>(), notes: string[] = [], pending: Array<{item: FilmType; claim: string}> = [], footageUsed: string[] = [];
  const typeCount = {n: 0};
  let button: FilmItem | null = null;
  // A line that fails a check is repaired or kept as plain copy — it is removed only when it
  // states an unproven fact, and every removal is written down. text → null (kept) or the reason it was removed.
  const ledger = new Map<string, string | null>(), zooms: string[] = [];
  const cap = (t: string | null | undefined) => {const v = clean(t); if (t?.trim()) ledger.set(v ?? t.trim(), v ? null : 'generic or forbidden words'); return v;};
  const refBox = (p: Photo, element: number, region: Box | null) => element > 0 ? p.elements?.[element - 1] : region ? safeBox(region, 0.04, 0.03, 0.6) ?? undefined : undefined;
  const lossy = (p: Photo, q: Box) => (p.losses ?? []).some(l => overlaps(q, l));
  // OCR that misses a number inside its element re-reads that element at 3× before giving up.
  const reread = async (p: Photo, b: Box, value: string) => {const first = await ocrConfirms(store, p, b, value); if (first !== false) return first; const again = await ocrBoxes(store, p, [b], 3).catch(() => null); return again ? holdsDigits(again[0] ?? '', value) : false;};
  // A hero, shelf or macro card is ONE element — never a group of cards, never a slice of one.
  const single = (p: Photo, o: Box) => !isGroup(o, p.elements ?? []) && !slices(o, p.elements ?? []);
  const paperLabel = (photo: number) => paper.has(photo) ? factsOf(photo)?.labels.find(l => /backtest|paper|demo|simulat/i.test(l))?.slice(0, 30) ?? null : null;
  /** A fly-over (and its variants: MACRO, CHAIN, CURSOR, SCROLL, DEVICE, AI_PLATE / AI_BACKDROP) of one screen. */
  const buildShot = async (s: ConceptShot, index: number, scene: NonNullable<FilmShot['scene']>): Promise<FilmShot | null> => {
    if (s.photo < 1 || s.photo > list.length) return null;
    if (emptyPhotos.has(s.photo) && list.some((_, i) => !emptyPhotos.has(i + 1))) {notes.push(`photo ${s.photo} shows an empty / standby state the batch also shows populated: left out`); return null;}
    const p = list[s.photo - 1], macro = scene === 'MACRO', minW = minWOf(p), view = safeBox(s.view, Math.min(0.95, macro ? minW : minW), 0.2, 1) ?? {x: 0.1, y: 0.1, w: 0.8, h: 0.8};
    const pops: FilmPop[] = [];
    // Copy matches the screen's mode: a paper / simulated screen is never called live.
    const liveOnPaper = paper.has(s.photo) && /\b(live|real[- ]money|real funds)\b/i.test(s.caption ?? ''), caption = liveOnPaper ? null : cap(s.caption);
    if (liveOnPaper) ledger.set(s.caption!.trim(), 'calls a demo / paper screen live');
    // Action-to-target binding: a caption naming what an element says makes that element the one the shot ends on.
    const stems = (t: string | null | undefined) => (t ?? '').toLowerCase().match(/\p{L}{4,}/gu)?.map(w => w.slice(0, 5)) ?? [];
    const said = stems(caption), names = (h: ConceptShot['highlights'][number]) => !!said.length && stems(h.text).some(w => said.includes(w));
    const ordered = scene === 'CHAIN' ? s.highlights : s.highlights.some(names) ? [...s.highlights.filter(h => !names(h) && h.kind !== 'GLOW'), ...s.highlights.filter(names)] : s.highlights;
    const limit = macro ? 1 : scene === 'CHAIN' ? 3 : A?.maxShotSeconds ? Math.min(2, r.pops) : r.pops;
    const lit: Array<Shows | undefined> = []; let nameCards = 0;
    // An element's information value — read numbers and charts inside it first.
    // Toolbars, date rows, tabs, lone buttons and list rows without a value are never a highlight target of a fly-over, a
    // macro or a number scene (a button stays allowed only where it is pressed: CURSOR / BUTTON scenes).
    const els = p.elements ?? [], infoPic = {...p, numberBoxes: (factsOf(s.photo)?.numbers ?? []).map(n => n.element > 0 ? els[n.element - 1] : undefined).filter((q): q is Box => !!q), chartBoxes: p.bars ?? []};
    const dateLike = (t: string | null | undefined) => !!t && /\b(\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}|(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2})\b/i.test(t);
    const meaningful = (h: ConceptShot['highlights'][number], q: Box) => {
      if ((h.shows === 'ACTION' && (scene === 'CURSOR' || scene === 'BUTTON')) || h.shows === 'RULES' || h.shows === 'CHART' || (h.shows === 'STATUS' && pops.length > 0)) return true;
      const value = h.value && /\d/.test(h.value) && !dateLike(h.value) && !dateLike(h.text);
      return infoValue(q, infoPic) > 0 || !!value;
    };
    for (const h of ordered) {
      if (pops.length >= limit) break;
      if (h.state === 'EMPTY') continue;
      let b = refBox(p, h.element, h.region); if (!b) continue;
      if ((b.w * p.width) / Math.max(1, b.h * p.height) > 8 && h.shows !== 'ACTION' && h.shows !== 'RULES') continue;
      if (h.shows === 'NAME' && nameCards++ >= 1) continue;
      if (!meaningful(h, b)) {notes.push(`picture ${s.photo}: "${(h.text ?? h.label ?? 'an element').slice(0, 40)}" is a toolbar, tab, date row, lone button or a row without a value — not highlighted`); continue;}
      const ei = h.element > 0 ? h.element - 1 : -1, mask = ei >= 0 ? p.masks?.[ei] ?? null : null, depth = ei >= 0 ? p.depths?.[ei] : undefined;
      if (h.kind === 'CARD' && !mask) {const c0 = b, whole = (p.elements ?? []).filter(o => o !== c0 && o.x <= c0.x + 0.005 && o.y <= c0.y + 0.005 && o.x + o.w >= c0.x + c0.w - 0.005 && o.y + o.h >= c0.y + c0.h - 0.005 && Math.abs(o.w - c0.w) <= o.w * 0.12 && o.h <= c0.h * 3).sort((m, n) => m.w * m.h - n.w * n.h)[0]; if (whole) b = whole;}
      // A losing figure (red P&L, a drawdown) is never lifted or spotlighted.
      if (lossy(p, b)) {notes.push(`picture ${s.photo}: a highlight on a losing figure was skipped`); continue;}
      const bb = b; if (pops.some(q => q.x === bb.x && q.y === bb.y)) continue;
      const cx = b.x + b.w / 2, cy = b.y + b.h / 2; if (!macro && (cx < view.x - 0.05 || cx > view.x + view.w + 0.05 || cy < view.y - 0.05 || cy > view.y + view.h + 0.05)) continue;
      // A counter only for a strong number (a gain, money, a rate — never a count of things, a loss or zero).
      const strongNumber = rankNumber(h.value, factsOf(s.photo)?.numbers.find(n => digitsOf(n.value) === digitsOf(h.value ?? ''))?.label ?? h.label ?? h.text) >= 40;
      let kind: FilmPop['kind'] = mask ? 'CARD' : h.shows === 'CHART' && h.kind !== 'COUNT' ? 'CHART' : x.counters && h.kind !== 'CHART' && (h.shows === 'NUMBER' || h.shows === 'RESULT') && COUNT_VALUE.test((h.value ?? '').replace(/\s+/g, '')) && strongNumber ? 'COUNT' : h.kind === 'COUNT' ? 'GLOW' : h.kind;
      if (scene === 'CHAIN' && kind === 'CARD') kind = 'GLOW';
      let path: number[] | undefined, chartBg: string | null = null, count: {value: string; line: Box; bg: string; fg: string; uniform: boolean} | null = null, tip = false;
      if (kind === 'CHART') {const cp = await chartPath(store, p, b).catch(() => null); path = cp?.path ?? undefined; chartBg = cp?.bg ?? null; tip = !!cp?.tip; if (!path && !chartBg) kind = 'GLOW';
        // A red or declining series is a losing figure — never featured (unless the brief asks for losses).
        if (!showLosses && cp && (('red' in cp && cp.red) || (tip && declining(path)))) {notes.push(`picture ${s.photo}: a ${'red' in cp && cp.red ? 'red' : 'declining'} chart was not featured (it reads as a loss)`); continue;}}
      // A counter only when the value is grounded (copied, found in the element, and in the screen's facts when it has facts).
      if (kind === 'COUNT') {const value = (h.value ?? '').replace(/\s+/g, '').slice(0, 16), facts = factsOf(s.photo), grounded = COUNT_VALUE.test(value) && (!facts || !facts.numbers.length || numberInFacts(value, facts)), at = grounded ? await numberLine(store, p, b).catch(() => null) : null; if (at) count = {value, ...at}; else kind = 'GLOW';}
      // The element's own read — uniform background, rows, whole card, ring gauge.
      const lr = !mask ? await liveRead(store, p, b).catch(() => null) : null;
      if (count && Number(count.value.replace(/[^\d.-]/g, '')) === 0) continue;
      const bx = b, ctx = smallEl(b) ? (p.elements ?? []).filter(o => (o.x !== bx.x || o.y !== bx.y || o.w !== bx.w) && insideBox(bx, o) && o.w >= 0.18 && o.h >= 0.1 && o.w * o.h <= 0.5).sort((m, n) => m.w * m.h - n.w * n.h)[0] : undefined;
      const radius = ei >= 0 ? p.radii?.[ei] : undefined;
      const extra: Partial<FilmPop> = {};
      // Living UI on request: typing the field's own words, a hand-drawn annotation, a status dot pulse (LIVE screens only).
      if ((s.techniques.includes('TYPING_FIELD') || x.requested.has('TYPING_FIELD')) && h.text && kind === 'GLOW') {const at = await numberLine(store, p, b).catch(() => null); if (at) {Object.assign(extra, {typing: h.text.slice(0, 40), line: at.line, bg: tone(p, at.bg), fg: tone(p, at.fg)}); used.add('TYPING_FIELD');}}
      if ((s.techniques.includes('HAND_DRAWN') || x.requested.has('HAND_DRAWN')) && !pops.some(q => q.annotate)) {Object.assign(extra, {annotate: true}); used.add('HAND_DRAWN');}
      if (h.shows === 'STATUS' && live.has(s.photo)) {Object.assign(extra, {statusPulse: true}); used.add('STATUS_PULSE');}
      const squareish = (() => {const ar = (b.w * p.width) / Math.max(1, b.h * p.height); return ar >= 0.82 && ar <= 1.22;})(), ring = !!lr?.uniform && squareish && (kind === 'CHART' && !path || /%/.test(h.value ?? '')) && (lr?.rows.length ?? 0) <= 4;
      if (lr) Object.assign(extra, {uniform: count ? count.uniform : lr.uniform, whole: lr.whole, ...(lr.rows.length >= 2 ? {rows: lr.rows} : {}), ...(ring ? {ring: true} : {}), ...(!count && !(kind === 'CHART' && chartBg) && !extra.bg ? {bg: tone(p, lr.bg)} : {})});
      // The element re-created as a live component from its reads (a label only when the screen's
      // verified labels hold it).
      const said = clean(h.label), verifiedLabel = said && (factsOf(s.photo)?.labels ?? []).some(q => norm(q) === norm(said) || norm(q).includes(norm(said))) ? said : null;
      const widget = mask ? null : widgetFor({box: b, photoW: p.width, photoH: p.height, value: count ? {text: count.value, line: count.line, bg: tone(p, count.bg), fg: tone(p, count.fg)} : null, path: kind === 'CHART' ? path ?? null : null, tip,
        bg: lr ? tone(p, lr.bg) : chartBg ? tone(p, chartBg) : null, rows: lr?.rows, shows: h.shows, label: verifiedLabel, radius: radius ?? null, wish: (h as {animate?: string | null}).animate ?? null});
      if (widget) extra.widget = widget;
      const pop: FilmPop = {...b, kind, label: clean(h.label), result: h.shows === 'RESULT' || h.shows === 'CHART' || h.shows === 'NUMBER', ...(radius != null ? {radius} : {}), ...(kind === 'CHART' ? {...(path ? {path, tip} : {}), ...(chartBg ? {bg: tone(p, chartBg)} : {})} : {}), ...(count ? {...count, bg: tone(p, count.bg), fg: tone(p, count.fg)} : {}), ...(ctx ? {ctx} : {}), ...(mask ? {mask} : {}), ...(depth != null && depth !== 1 ? {depth} : {}), ...extra}; pops.push(pop); lit.push(h.shows);
    }
    const stripLike = (q: Box) => (q.w * p.width) / Math.max(1, q.h * p.height) > 6 || q.h < 0.05;
    const inView = (q: Box) => {const cx = q.x + q.w / 2, cy = q.y + q.h / 2; return cx >= view.x && cx <= view.x + view.w && cy >= view.y && cy <= view.y + view.h;};
    const heroOf = () => (p.elements ?? []).filter(o => !stripLike(o) && o.w * o.h >= 0.02 && o.w * o.h <= 0.35 && inView(o) && !lossy(p, o) && single(p, o) && infoValue(o, infoPic) > 0)
      .map(o => ({o, score: infoValue(o, infoPic) * (1.3 - Math.hypot(o.x + o.w / 2 - (view.x + view.w / 2), o.y + o.h / 2 - (view.y + view.h / 2)))})).sort((m, n) => n.score - m.score)[0]?.o;
    const narrow = pops.length > 0 && pops.every(stripLike);
    if (narrow && !lit.some(q => q === 'ACTION' || q === 'RULES')) {const hb = heroOf(); if (hb) {const was = lit.find(Boolean); pops.splice(0, pops.length, {...hb, kind: 'CARD', label: null}); lit.splice(0, lit.length, was);}}
    // No flat shots — every shot without a lifted element gets the hero card of its framing; when the framing
    // has none, the shot becomes a macro on the largest element of the screen that shows no loss.
    let forcedMacro = false;
    if (!pops.length && scene !== 'MONTAGE') {const hb = heroOf(); if (hb) {pops.push({...hb, kind: 'CARD', label: null}); lit.push(undefined);}
      else {const big = (p.elements ?? []).filter(o => !stripLike(o) && !lossy(p, o) && o.w * o.h >= 0.01 && o.w * o.h <= 0.35 && single(p, o) && infoValue(o, infoPic) > 0).sort((m, n) => infoValue(n, infoPic) - infoValue(m, infoPic) || n.w * n.h - m.w * m.h)[0];
        if (big) {pops.push({...big, kind: 'CARD', label: null}); lit.push(undefined); forcedMacro = true; notes.push(`picture ${s.photo}: no element to lift in the chosen framing — a macro on its largest clean element instead`);}}}
    // Progress / equity bars in frame fill left to right (result and monitoring screens, or on request).
    if (pops.length < 3 && (x.requested.has('BAR_FILL') || s.techniques.includes('BAR_FILL') || profile.payoff.includes(stages.get(s.photo) ?? ''))) for (const bar of (p.bars ?? []).filter(inView).filter(q => !lossy(p, q)).slice(0, 2)) {
      const bg = await barBackground(store, p, bar).catch(() => null); if (bg) {pops.push({...bar, kind: 'BAR', label: null, bg: tone(p, bg), widget: widgetFor({box: bar, photoW: p.width, photoH: p.height, bar: true, bg: tone(p, bg)})}); lit.push(undefined); used.add('BAR_FILL');}}
    // Every screen shot has at least one living widget — when no highlight could be re-created, the most informative
    // element of the framing that can be (a verified number, else its own rows) is added; a shot is never left static.
    if (scene !== 'MONTAGE' && !pops.some(q => q.widget)) {
      const facts = factsOf(s.photo), cands = els.map((o, i) => ({o, i})).filter(({o}) => inView(o) && !lossy(p, o) && single(p, o) && !stripLike(o) && o.w * o.h >= 0.01 && o.w * o.h <= 0.35)
        .sort((m, n) => infoValue(n.o, infoPic) - infoValue(m.o, infoPic) || n.o.w * n.o.h - m.o.w * m.o.h).slice(0, 4);
      for (const {o, i} of cands) {
        const num = facts?.numbers.find((n, k) => n.element === i + 1 && facts.checked?.numbers[k] !== false && COUNT_VALUE.test(n.value.replace(/\s+/g, '')) && !losingFigure(n.value, n.label));
        const at = num ? await numberLine(store, p, o).catch(() => null) : null, lr2 = await liveRead(store, p, o).catch(() => null);
        const w0 = widgetFor({box: o, photoW: p.width, photoH: p.height, value: num ? {text: num.value.replace(/\s+/g, ''), line: at?.line ?? null, bg: at ? tone(p, at.bg) : lr2 ? tone(p, lr2.bg) : null, fg: at ? tone(p, at.fg) : null} : null, bg: lr2 ? tone(p, lr2.bg) : null, rows: lr2?.rows, label: num?.label ?? null, radius: p.radii?.[i] ?? null});
        if (!w0) continue;
        const k = pops.findIndex(q => Math.abs(q.x - o.x) < 0.005 && Math.abs(q.y - o.y) < 0.005);
        if (k >= 0) pops[k] = {...pops[k], widget: w0}; else {pops.push({...o, kind: 'GLOW', label: null, widget: w0, result: !!num, ...(p.radii?.[i] != null ? {radius: p.radii[i]} : {})}); lit.push(num ? 'NUMBER' : undefined);}
        notes.push(`picture ${s.photo}: a living ${w0.type.toLowerCase()} widget was added (no highlight of the shot could be re-created)`); break;
      }
    }
    const order = pops.map((pp, i) => ({pp, sh: lit[i], i})).sort((a, b) => scene === 'CHAIN' ? a.i - b.i : (a.pp.kind === 'CHART' ? 0 : 1) - (b.pp.kind === 'CHART' ? 0 : 1) || a.i - b.i);
    pops.splice(0, pops.length, ...order.map(q => q.pp)); lit.splice(0, lit.length, ...order.map(q => q.sh));
    const rising = pops.some(pp => {if (pp.kind !== 'CHART' || !pp.path || !pp.tip) return false; const v = pp.path.filter((_, k) => k % 2 === 1).map(y => -y), steps = v.slice(1).map((q, k) => q - v[k]);
      return v[v.length - 1] - v[0] > 0.1 && steps.filter(dv => dv >= -0.02).length >= steps.length * 0.7;});
    // An unproven claim removes the caption only when it states a fact; plain copy stays (its claim counts as NONE).
    const backed = supports(profile, s.claim, {shows: lit, stage: stages.get(s.photo), rising}), proven = backed || !statesFact(caption) ? caption : null;
    if (caption) ledger.set(caption, proven ? null : 'states a fact the shot does not prove');
    if (pops.length && !macro && !forcedMacro) {const ux0 = Math.min(...pops.map(q => q.x)) - 0.05, uy0 = Math.min(...pops.map(q => q.y)) - 0.05, ux1 = Math.max(...pops.map(q => q.x + q.w)) + 0.05, uy1 = Math.max(...pops.map(q => q.y + q.h)) + 0.05;
      const x0 = Math.max(0, Math.min(view.x, ux0)), y0 = Math.max(0, Math.min(view.y, uy0)), x1 = Math.min(1, Math.max(view.x + view.w, ux1)), y1 = Math.min(1, Math.max(view.y + view.h, uy1));
      Object.assign(view, {x: x0, y: y0, w: x1 - x0, h: y1 - y0});}
    if ((macro || forcedMacro) && pops[0]) {const t0 = pops[0], pad = 0.18; Object.assign(view, safeBox({x: t0.x - t0.w * pad, y: t0.y - t0.h * pad, w: t0.w * (1 + 2 * pad), h: t0.h * (1 + 2 * pad)}, minW, 0.12, 1) ?? view);}
    // The camera goes as close to the lifted elements as the sharpness limit (minW) allows, and the final
    // framing never contains a losing figure (shifted or shrunk; else framed tightly on the first element).
    else if (pops.length && scene !== 'SCROLL') Object.assign(view, closeOn(view, pops, minW));
    // Round 9 (hero size): the hero card fills at least 45 % of the frame width (or the framing sits at
    // the sharpness limit). A wider view is tightened around the hero; elements that no longer fit leave this shot (noted).
    // A hero that still sits under 35 % at the sharpness limit gives way to a bigger single card of the framing.
    let hero = pops.find(q => q.kind !== 'BAR');
    if (hero && !macro && !forcedMacro && scene !== 'CHAIN' && scene !== 'SCROLL' && (hero.kind === 'CARD' || hero.kind === 'GLOW') && hero.w / Math.max(minW, view.w) < 0.35) {
      const bigger = (p.elements ?? []).filter(o => !stripLike(o) && !lossy(p, o) && single(p, o) && infoValue(o, infoPic) > 0 && o.w * o.h <= 0.35 && o.w / Math.max(minW, Math.min(view.w, o.w / 0.45)) >= 0.35 && inView(o)).sort((m, n) => Math.hypot(m.x - hero!.x, m.y - hero!.y) - Math.hypot(n.x - hero!.x, n.y - hero!.y))[0];
      if (bigger) {const k = pops.indexOf(hero); pops[k] = {...bigger, kind: 'CARD', label: hero.label, ...(p.radii?.[(p.elements ?? []).indexOf(bigger)] != null ? {radius: p.radii![(p.elements ?? []).indexOf(bigger)]} : {})}; hero = pops[k]; notes.push(`picture ${s.photo}: the highlighted card was too small to read sharp (under 35 % of the frame) — a bigger card of the same screen instead`);}
    }
    if (hero && !macro && !forcedMacro && scene !== 'CHAIN' && scene !== 'SCROLL' && hero.w / view.w < 0.45 && view.w > minW + 0.01) {
      const ratio = view.h / Math.max(0.01, view.w), w = Math.max(minW, Math.min(view.w, hero.w / 0.45)), h = Math.min(1, w * ratio), cx = hero.x + hero.w / 2, cy = hero.y + hero.h / 2, was = view.w;
      Object.assign(view, {x: Math.min(1 - w, Math.max(0, cx - w / 2)), y: Math.min(1 - h, Math.max(0, cy - h / 2)), w, h});
      const inside = (q: Box) => q.x >= view.x - 0.01 && q.y >= view.y - 0.01 && q.x + q.w <= view.x + view.w + 0.01 && q.y + q.h <= view.y + view.h + 0.01;
      for (let k = pops.length - 1; k >= 0; k--) if (pops[k] !== hero && !inside(pops[k])) {pops.splice(k, 1); lit.splice(k, 1);}
      notes.push(`picture ${s.photo}: framing tightened around the hero card (×${(1 / was).toFixed(1)} → ×${(1 / w).toFixed(1)}) so its text reads`);
    }
    if ((p.losses ?? []).some(l => overlaps(view, l))) {
      const clear = clearOfLosses(view, pops, p.losses ?? [], minW);
      if (clear) Object.assign(view, clear);
      else if (pops[0]) {const t0 = pops[0], pad = 0.12; Object.assign(view, safeBox({x: t0.x - t0.w * pad, y: t0.y - t0.h * pad, w: t0.w * (1 + 2 * pad), h: t0.h * (1 + 2 * pad)}, minW, 0.12, 1) ?? view); notes.push(`picture ${s.photo}: a loss sat next to the element — framed tightly on it`);}
    }
    zooms.push(`${index + 1}: ×${(1 / Math.max(0.05, view.w)).toFixed(1)} (sharp limit ×${(1 / Math.max(0.05, minW)).toFixed(1)})`);
    // SCROLL needs a tall screenshot; otherwise it is a fly-over (and reported).
    let shotScene = forcedMacro ? 'MACRO' : scene;
    if (scene === 'SCROLL') {if (p.height / p.width > 1.3) Object.assign(view, {x: 0, y: 0, w: 1, h: 1}); else {shotScene = 'FLY'; notPlaced.push({id: 'SCROLL', reason: 'no tall screenshot to scroll'});}}
    // The camera preset: the Director's, never an on-request one (DUTCH / SHAKE) unless the owner asked, never twice in a row.
    let camera = s.camera as string;
    if ((camera === 'DUTCH' && !x.requested.has('DUTCH')) || (camera === 'SHAKE' && !x.strong)) camera = 'PUSH_3D';
    if (scene === 'MONTAGE' || s.scene === 'MONTAGE') camera = 'CRASH_ZOOM';
    const tracedChart = pops.some(q => q.kind === 'CHART' && q.tip && q.path);
    const chase = tracedChart && (camera === 'CHART_CHASE' || macro || pops.length === 1);
    if (camera === 'CHART_CHASE' && !tracedChart) {camera = 'PUSH_3D'; notes.push('chart chase needs a measured chart line: a push instead');}
    // Reading holds: each element gets its hold (results, charts and numbers longer) after the camera's single move.
    // The scene's own tune (e.g. a longer hold the Director or the owner set for this scene) decides its length, else the film's.
    const st = s.tune ? resolveTune(tune, cleanTune(tuneText(s.tune))) : tune, ownLength = st.shotSeconds > 0 && st !== tune;
    const holds = pops.filter(q => q.kind !== 'BAR').map(q => (q.result || q.kind === 'CHART' || q.kind === 'COUNT') ? st.resultHoldSeconds : st.holdSeconds);
    const reading = pops.length ? st.moveSeconds / st.cameraSpeed + holds.reduce((a, b) => a + b + st.liftSeconds, 0) + 0.3 : 0;
    const shotSeconds = st.shotSeconds > 0 ? st.shotSeconds : A ? A.shotSeconds : r.shotSeconds;
    const base = Math.max(sec(reading), Math.round(shotSeconds * fps * pace * vary) + pops.length * sec(A ? A.popSeconds : r.popSeconds));
    const heroShot = pops.some(q => q.kind === 'CHART' || q.kind === 'COUNT') || lit.some(q => q === 'RESULT' || q === 'CHART' || q === 'NUMBER') || profile.payoff.includes(stages.get(s.photo) ?? '');
    const frames = Math.min(sec(st.maxShotSeconds), chase ? Math.max(base, sec(4)) : heroShot ? Math.max(base, sec(st.resultHoldSeconds + st.moveSeconds)) : A?.maxShotSeconds && !ownLength ? Math.min(base, Math.max(sec(reading), sec(A.maxShotSeconds))) : base);
    // The parallax shelf: 1-2 sibling cards of the same screen float on a mid plane around the hero (no strips, no red losses).
    const taken = (o: Box) => pops.some(q => boxIou(q, o) > 0.3 || insideBox(q, o) || insideBox(o, q));
    const shelf: Box[] = [];
    if (pops.length && !macro) for (const o of (p.elements ?? []).filter(o => !stripLike(o) && !lossy(p, o) && o.w * o.h >= 0.01 && o.w * o.h <= 0.2 && inView(o) && !taken(o) && single(p, o))
      .sort((m, n) => Math.hypot(m.x - pops[0].x, m.y - pops[0].y) - Math.hypot(n.x - pops[0].x, n.y - pops[0].y))) {if (shelf.length >= 2) break; if (shelf.every(q => !overlaps(q, o))) shelf.push(o);}
    // Losing figures are never masked (no dark patches) and no cards from other screens float over the shot —
    // the close camera framing (rig zoom band) keeps unwanted parts out of the frame instead.
    // AI footage behind / around the real screen (§17): only a usable imported clip, else a normal fly-over (reported).
    let footage: string | null = null;
    if (scene === 'AI_PLATE' || scene === 'AI_BACKDROP') {const clip = s.footage ? footageClips[s.footage - 1] : footageClips[0]; if (clip) {footage = clip.assetId; footageUsed.push(clip.name);} else {shotScene = 'FLY'; notPlaced.push({id: scene, reason: 'AI footage: not available (no usable clips imported or generated in Media → AI footage)'});}}
    // A press on the real button only when the press is not forbidden; the pointer arrow only when the owner asked
    // for a cursor and never when their words forbid it ("no cursor arrow").
    const noPress = !!x.forbidden?.has('CURSOR_PRESS'), noPointer = noPress || !!x.forbidden?.has('CURSOR');
    const chain = scene === 'CHAIN' && pops.length >= 2, cursor = scene === 'CURSOR' && !noPress ? (() => {const i = lit.findIndex(q => q === 'ACTION'); return i >= 0 ? i : pops.length ? pops.length - 1 : null;})() : null;
    if (scene === 'CHAIN' && !chain) {shotScene = 'FLY'; notes.push('chain needs 2+ elements: a fly-over instead');}
    const shot: FilmShot = {kind: 'SHOT', photoId: p.id, from: 0, frames, move: 'PUSH_3D', camera, caption: proven, view, pops, stage: stages.get(s.photo), scene: shotScene, ...(shelf.length ? {shelf} : {}),
      ...(chain ? {chain} : {}), ...(cursor != null ? {cursor, ...((x.requested.has('CURSOR') || x.requested.has('CURSOR_PRESS')) && !noPointer ? {pointer: true} : {})} : {}), ...(chase ? {chase} : {}), ...(footage ? {footage} : {}), ...(scene === 'DEVICE' ? {device: s.device ?? (list[s.photo - 1].height > list[s.photo - 1].width ? 'PHONE' : 'LAPTOP')} : {}),
      ...(s.textStyle ? {textStyle: s.textStyle} : {}), ...(s.transition ? {tin: s.transition} : {}), ...(s.techniques.length ? {techniques: s.techniques} : {}), ...(s.tune ? {tune: cleanTune(tuneText(s.tune))} : {}), paperLabel: paperLabel(s.photo), rack: camera === 'RACK_FOCUS'};
    meta.set(shot, lit); return shot;
  };
  // A picture of the same screen as a clip segment (shared words between the segment's text and the picture's read)
  // that is sharper than the clip (more pixels, or the segment is soft) — or any matching picture when the clip has no good segment.
  const usedSegments = new Set<string>(), segWords = (t: string) => new Set(t.toLowerCase().match(/\p{L}{4,}/gu) ?? []);
  const stillFor = (clip: Clip, seg: ClipSegment | null): number | null => {
    const intel = x.intel?.get(clip.id), text = seg?.text ?? (intel?.segments.map(g => g.text).join(' ') ?? ''), mine = segWords(text); if (mine.size < 3) return null;
    let best: {n: number; share: number} | null = null;
    for (const q of reads.values()) {const p = list[q.photo - 1]; if (!p || q.use === 'SKIP') continue; const theirs = segWords([q.shows, ...q.facts.labels].join(' ')), common = [...mine].filter(w => theirs.has(w)).length, share = common / Math.max(1, Math.min(mine.size, theirs.size));
      if (share >= 0.4 && common >= 3 && (!seg || p.width >= clip.width * 1.2 || seg.scores.sharpness < 80) && (!best || share > best.share)) best = {n: q.photo, share};}
    return best?.n ?? null;
  };
  const fallback = async (s: ConceptShot, index: number, why: string, kind: NonNullable<FilmShot['scene']> = 'MACRO') => {notes.push(why); const shot = s.photo >= 1 ? await buildShot({...s, scene: kind === 'MACRO' ? 'MACRO' : 'FLY'}, index, kind) : null; if (shot) items.push(shot);};
  for (const [index, s] of c.shots.slice(0, 40).entries()) {
    const sceneTune = s.tune ? cleanTune(tuneText(s.tune)) : undefined, tin = s.transition ?? undefined, before = items.length;
    switch (s.scene) {
      case 'TYPE': {
        // Words: the Director's own trailer copy or the owner's words (never a copied screen label); ≤ 9 words.
        const lines = (s.text?.length ? s.text : s.caption ? [s.caption] : []).map(l => clean(l)).filter((l): l is string => !!l).slice(0, 3);
        if (!lines.length) {notes.push('a type scene had no usable words'); for (const l of s.text ?? []) if (l.trim()) ledger.set(l.trim(), 'generic or forbidden words'); break;}
        ledger.set(lines.join(' '), null);
        const key = s.key && lines.join(' ').toLowerCase().includes(s.key.toLowerCase()) ? s.key : null, numbered = c.shape === 'COUNTDOWN' || c.hook === 'COUNTDOWN_OPEN' ? String(++typeCount.n).padStart(2, '0') : null;
        const item: FilmType = {kind: 'TYPE', from: 0, frames: sec(tune.typeSeconds * pace * Math.max(1, lines.join(' ').split(/\s+/).length / 5)), lines, key, textStyle: s.textStyle ?? c.textStyle ?? 'SLAM', ...(numbered ? {numbered} : {}), ...(s.swap?.length ? {swap: s.swap.map(w => clean(w)).filter((w): w is string => !!w)} : {}), ...(tin ? {tin} : {}), ...(sceneTune ? {tune: sceneTune} : {})};
        items.push(item); if (s.claim !== 'NONE') pending.push({item, claim: s.claim}); break;
      }
      case 'QUOTE': {
        const text = (s.text ?? []).join(' ').trim(), norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
        if (text && norm(x.instruction).includes(norm(text))) items.push({kind: 'QUOTE', from: 0, frames: sec(Math.max(3, text.split(/\s+/).length / 2.5 + 1.2)), text, by: s.key ?? null, textStyle: s.textStyle ?? undefined, ...(tin ? {tin} : {}), ...(sceneTune ? {tune: sceneTune} : {})});
        else notPlaced.push({id: 'QUOTE', reason: 'no quote from you to show (a testimonial is never invented)'});
        break;
      }
      case 'BRIDGE': items.push({kind: 'BRIDGE', from: 0, frames: sec(tune.bridgeSeconds), style: s.techniques.includes('WARP') ? 'WARP' : 'CORRIDOR', ...(tin ? {tin} : {}), ...(sceneTune ? {tune: sceneTune} : {})}); break;
      case 'AI_SCENE': case 'CLIP': {
        // A real video range on the timeline: a recording (evidence) or AI footage (atmosphere, never the product).
        const clip = s.scene === 'AI_SCENE' ? (s.footage ? footageClips[s.footage - 1] : footageClips[0]) : s.clip ? x.clips[s.clip - 1] : undefined;
        if (!clip) {notPlaced.push({id: s.scene, reason: s.scene === 'AI_SCENE' ? 'AI footage: not available (no usable clips imported or generated in Media → AI footage)' : 'that video is not in this project'}); break;}
        const read = x.clipReads.find(q => q.id === clip.id), range0 = read?.ranges.find(g => s.from != null && g.from <= s.from + 0.5 && g.to >= s.from) ?? read?.ranges[0];
        let from = Math.max(0, Math.min(clip.seconds - 0.5, s.from ?? range0?.from ?? 0)), to = Math.min(clip.seconds, Math.max(from + 0.5, s.to ?? range0?.to ?? from + 3));
        // Only segments scoring ≥ 70 are used — the Director's range is moved onto the best clean
        // segment it overlaps (else the best unused one), trimmed to its strongest moment; poor parts are cut.
        const intel = x.intel?.get(clip.id) ?? null, good = intel?.status === 'READY' ? intel.segments.filter(g => g.usable) : null;
        let seg: ClipSegment | null = null;
        if (good) {
          if (!good.length) {
            const still = stillFor(clip, null);
            if (still) {const shot = await buildShot({...s, photo: still, scene: 'FLY', highlights: [], view: {x: 0.1, y: 0.1, w: 0.8, h: 0.8}}, index, 'FLY'); if (shot) {items.push(shot); notes.push(`${clip.name}: no segment scores ≥ ${GOOD_SEGMENT} — picture ${still} of the same screen shown with 3D motion instead`);}}
            else notes.push(`${clip.name}: no segment scores ≥ ${GOOD_SEGMENT} (${intel!.summary}) — the clip was left out`);
            break;
          }
          const overlap = (g: ClipSegment) => Math.max(0, Math.min(g.to, to) - Math.max(g.from, from)), fresh = good.filter(g => !usedSegments.has(`${clip.id}:${g.n}`));
          const pick = [...(fresh.length ? fresh : good)].sort((a, b) => overlap(b) - overlap(a) || b.score - a.score)[0];
          seg = pick;
          if (overlap(pick) >= 0.5 && to - from <= 3.2) {from = Math.max(pick.from, from); to = Math.min(pick.to, to);} else {from = pick.best.from; to = pick.best.to;}
          if (to - from < 0.8) {from = pick.best.from; to = pick.best.to;}
          usedSegments.add(`${clip.id}:${pick.n}`);
          // A still picture of the same screen that is sharper than the clip is shown instead, with 3D motion.
          const still = clip.kind === 'RECORDING' ? stillFor(clip, pick) : null;
          if (still) {const shot = await buildShot({...s, photo: still, scene: 'FLY', highlights: [], view: {x: 0.1, y: 0.1, w: 0.8, h: 0.8}}, index, 'FLY'); if (shot) {items.push(shot); notes.push(`${clip.name} ${pick.from.toFixed(1)}–${pick.to.toFixed(1)} s: picture ${still} shows the same screen sharper — the still is used with 3D motion`); break;}}
        }
        const rate = s.speed ?? (clip.kind === 'FOOTAGE' ? tune.footageSpeed : 1);
        const v = s.view && s.view.w >= 0.3 && s.view.h >= 0.3 ? safeBox(s.view, 0.3, 0.3, 1) ?? {x: 0, y: 0, w: 1, h: 1} : {x: 0, y: 0, w: 1, h: 1};
        const subject = s.follow ? range0?.subject ?? null : null, track = subject ? await trackSubject(store, clip, from, to, subject.box).catch(() => null) : null;
        if (s.follow && !track) notes.push(`${clip.name}: the subject could not be followed — the framing stays fixed`);
        // Treatment: the range made into its own clean clip (ramp, light stabilisation, useful area, the film's grade, sharpened).
        const followed = !!track, crop = followed ? null : x.crops?.get(clip.id) ?? null, ramp = !followed && s.speed == null && clip.kind === 'RECORDING';
        const treated = await treatClip(store, {assetId: clip.assetId, width: clip.width, height: clip.height, range: {from, to}, payoff: seg?.payoff ?? null, segment: seg ?? (intel?.status === 'READY' ? {luma: intel.luma, rgb: intel.rgb} : null), grade: x.grade ?? null,
          crop, stabilise: !followed && clip.kind === 'RECORDING' && !!seg && seg.flags.includes('shaky'), ramp, maxWidth: Math.max(1280, x.outputW)}).catch(() => null);
        if (treated?.note) notes.push(`${clip.name} ${from.toFixed(1)}–${to.toFixed(1)} s: ${treated.note}`);
        // A treated clip plays from its start; a ramped one at its own (baked) speed.
        const start = treated ? 0 : from, end = treated ? treated.seconds : to, speed = treated && ramp && seg ? 1 : rate;
        const item: FilmItem = {kind: 'CLIP', from: 0, frames: sec(Math.min(clip.kind === 'FOOTAGE' ? 3 : tune.maxShotSeconds * 1.5, (end - start) / speed)), asset: treated?.assetId ?? clip.assetId, source: clip.kind, start, end, rate: speed, srcW: treated?.width ?? clip.width, srcH: treated?.height ?? clip.height,
          view: treated && crop ? {x: 0, y: 0, w: 1, h: 1} : v, track, sound: false, caption: cap(s.caption), ...(read && clip.kind === 'RECORDING' ? {stage: read.stage} : {}), ...(seg ? {score: seg.score, motion: seg.motion, segment: seg.n} : {}), clipId: clip.id,
          ...(s.textStyle ? {textStyle: s.textStyle} : {}), ...(tin ? {tin} : {}), ...(sceneTune ? {tune: sceneTune} : {})};
        items.push(item); if (clip.kind === 'FOOTAGE') footageUsed.push(clip.name); else meta.set(item, ['SUBJECT']); break;
      }
      case 'GRAPHIC': {
        // An engine-drawn motion graphic; without its content (a normal plan) the type words become an icon grid.
        const g = s.graphic, words = (g?.words ?? s.text ?? []).map(w => clean(w)).filter((w): w is string => !!w).slice(0, 6), st = s.tune ? resolveTune(tune, cleanTune(tuneText(s.tune))) : tune;
        items.push({kind: 'GRAPHIC', from: 0, frames: sec(Math.min(st.maxShotSeconds, st.shotSeconds > 0 ? st.shotSeconds : 2.6) * pace), graphic: g?.graphic ?? 'ICON_GRID', title: clean(g?.title ?? null), words, value: g?.value ?? null, series: g?.series ?? null, caption: cap(s.caption), ...(s.textStyle ? {textStyle: s.textStyle} : {}), ...(tin ? {tin} : {}), ...(sceneTune ? {tune: sceneTune} : {})});
        break;
      }
      case 'TUNNEL': {
        const p = list[s.photo - 1], h = s.highlights[0], b = p && h ? refBox(p, h.element, h.region) : undefined;
        if (p && b) items.push({kind: 'BRIDGE', from: 0, frames: sec(tune.bridgeSeconds), style: 'TUNNEL', photoId: p.id, box: b, ...(tin ? {tin} : {})}); else notes.push('tunnel without an element was left out');
        break;
      }
      case 'NUMBER': {
        // The strongest grounded number of the scene's highlights (a % gain > money > a win rate > another % >
        // a count); a count of things, a loss or zero is never the hero number — the scene becomes a macro instead.
        const p = list[s.photo - 1], facts = factsOf(s.photo), labelOf = (v: string) => facts?.numbers.find(n => digitsOf(n.value) === digitsOf(v))?.label ?? null;
        if (!p || !items.some(isEvidenceItem)) {await fallback(s, index, 'a number cannot open the film: a macro instead'); break;}
        const ranked = s.highlights.filter(q => !!q.value).map(q => {const v = (q.value ?? '').replace(/\s+/g, '').slice(0, 20); return {q, value: v, rank: rankNumber(v, labelOf(v) ?? q.label ?? q.text)};}).sort((m, n) => n.rank - m.rank);
        let pick: {b: Box; value: string; at: NonNullable<Awaited<ReturnType<typeof numberLine>>>; q: ConceptShot['highlights'][number]} | null = null;
        for (const o of ranked.filter(r => r.rank >= 40)) {
          const b = refBox(p, o.q.element, o.q.region); if (!b || lossy(p, b) || !COUNT_VALUE.test(o.value) || !numberInFacts(o.value, facts)) continue;
          const at = await numberLine(store, p, b).catch(() => null), ocr = at ? await reread(p, b, o.value) : null;
          if (at && ocr !== false) {pick = {b, value: o.value, at, q: o.q}; break;}
        }
        if (!pick) {await fallback({...s, highlights: s.highlights.filter(q => {const b = refBox(p, q.element, q.region); return !!b && !lossy(p, b);})}, index, ranked.length && ranked[0].rank < 40 ? `number ${ranked[0].value} is a count, a loss or zero — not a proof: a macro instead` : `no strong number of this scene was found exactly on the screen: a macro instead`); break;}
        // No flat full-screen number — the number counts on its real element, the camera pushing in.
        const {value, q} = pick, inPlace = await buildShot({...s, scene: 'MACRO', highlights: [{...q, kind: 'COUNT', shows: 'NUMBER', value}]}, index, 'MACRO');
        if (inPlace) {items.push(inPlace); meta.set(inPlace, ['NUMBER']); notes.push(`number ${value}: counted in place on its own element`);} else notes.push(`number ${value}: its element could not be framed — left out`);
        break;
      }
      case 'STACK': case 'SPLIT': case 'BENTO': {
        // No stack of small crops on an empty background — the group's first screen is flown over and its cards come
        // alive in place as living widgets at readable size.
        {const first = (s.stack ?? []).find(r0 => r0.photo >= 1 && r0.photo <= list.length && !emptyPhotos.has(r0.photo)); if (first) {await fallback({...s, photo: first.photo, scene: 'FLY', highlights: s.photo === first.photo ? s.highlights : []}, index, `${s.scene.toLowerCase()}: shown as one screen with its cards alive in place (no stack of small crops)`, 'FLY'); break;}}
        const beats = s.scene === 'STACK' ? captionBeats(clean(s.caption)) : 0;
        const layers = (s.stack ?? []).flatMap(ref => {const p = list[ref.photo - 1], b = p ? refBox(p, ref.element, ref.region) : undefined; return p && b && !lossy(p, b) && !emptyPhotos.has(ref.photo) ? [{photoId: p.id, box: b} as FilmLayer] : [];}).slice(0, s.scene === 'BENTO' ? 6 : s.scene === 'SPLIT' ? 3 : beats >= 2 ? Math.min(4, beats) : 4);
        if (layers.length < 2) {const first = s.stack?.[0]; await fallback({...s, photo: first?.photo ?? s.photo}, index, `${s.scene.toLowerCase()} needs 2+ real elements: a fly-over instead`, 'FLY'); break;}
        const item: FilmItem = {kind: 'STACK', from: 0, frames: sec(s.scene === 'STACK' ? 0.15 + 0.9 * layers.length + 1.2 : (s.scene === 'SPLIT' ? 3 : 3.4) * pace), mode: s.scene, layers, light: s.scene === 'BENTO' ? 0 : undefined, caption: cap(s.caption), ...(s.textStyle ? {textStyle: s.textStyle} : {}), ...(tin ? {tin} : {}), ...(sceneTune ? {tune: sceneTune} : {})};
        items.push(item); meta.set(item, layers.map(l => {const st = stages.get(list.findIndex(q => q.id === l.photoId) + 1) ?? ''; return profile.payoff.includes(st) ? 'RESULT' : profile.claims[st]?.[0];})); break;
      }
      case 'EXPLODED': {
        const p = list[s.photo - 1]; if (!p) break;
        const parts = s.highlights.flatMap(h => {const b = refBox(p, h.element, h.region); return b && !lossy(p, b) ? [{photoId: p.id, box: b} as FilmLayer] : [];}).slice(0, 4);
        if (parts.length < 1) {await fallback(s, index, 'exploded view needs elements: a fly-over instead', 'FLY'); break;}
        const item: FilmItem = {kind: 'STACK', from: 0, frames: sec(3.6 * pace), mode: 'EXPLODED', layers: [{photoId: p.id, box: safeBox(s.view, 0.3, 0.3, 1) ?? {x: 0, y: 0, w: 1, h: 1}}, ...parts], caption: cap(s.caption), ...(tin ? {tin} : {})};
        items.push(item); meta.set(item, s.highlights.map(h => h.shows)); break;
      }
      case 'WIDGET': {
        const p = list[s.photo - 1], facts = factsOf(s.photo), widget = s.widget ?? 'SHARP_TILE'; if (!p) break;
        // The strongest number of the highlights; a count / loss / zero never makes a number widget.
        const rankOf = (q: ConceptShot['highlights'][number]) => rankNumber(q.value, facts?.numbers.find(n => digitsOf(n.value) === digitsOf(q.value ?? ''))?.label ?? q.label ?? q.text);
        const h = [...s.highlights].filter(q => !!q.value).sort((m, n) => rankOf(n) - rankOf(m))[0] ?? s.highlights[0], b = h ? refBox(p, h.element, h.region) : undefined, crop = b ?? safeBox(s.view, 0.3, 0.2, 1) ?? {x: 0.1, y: 0.1, w: 0.8, h: 0.8};
        let data: Extract<FilmItem, {kind: 'WIDGET'}>['data'] | null = null;
        if (widget === 'RING_GAUGE' || widget === 'SHARP_TILE') {const value = (h?.value ?? '').replace(/\s+/g, '').slice(0, 20), ok = !!b && !!h && rankOf(h) >= 40 && COUNT_VALUE.test(value) && numberInFacts(value, facts) && !lossy(p, b), at = ok ? await numberLine(store, p, b!).catch(() => null) : null, ocr = at ? await reread(p, b!, value) : null;
          if (at && ocr !== false) {const pct = /%/.test(value) ? Number(value.replace(/[^\d.-]/g, '')) : null; data = {value, label: facts?.numbers.find(n => digitsOf(n.value) === digitsOf(value))?.label ?? null, percent: pct != null && Number.isFinite(pct) ? pct : null};}}
        else if (widget === 'BEFORE_AFTER') {const num = (v: string) => Number(v.replace(/[−]/g, '-').replace(/[^\d.-]/g, ''));
          // Only a pair that RISES, on a label that is not a loss, and neither value a losing figure.
          const pair = facts?.pairs.find(q => Number.isFinite(num(q.before)) && Number.isFinite(num(q.after)) && digitsOf(q.before) && digitsOf(q.after) && num(q.after) > num(q.before) && !losingText(q.label ?? '') && !losingFigure(q.after, q.label) && !losingFigure(q.before, q.label)); if (pair) data = {before: pair.before, after: pair.after, pairLabel: pair.label};}
        else if (widget === 'RULE_PILLS') {const rules = (facts?.rules ?? []).map(rule => rule.filter(t => t.trim())).filter(rule => rule.length >= 2); if (rules.length) data = {rules: rules.slice(0, 4)};}
        if (!data) {notPlaced.push({id: widget, reason: widget === 'BEFORE_AFTER' ? 'no screen shows a real before and after value' : widget === 'RULE_PILLS' ? 'no readable rules on that screen' : 'the number was not found exactly on the screen'}); await fallback(s, index, `${widget.toLowerCase()} could not be grounded: a macro instead`); break;}
        const item: FilmItem = {kind: 'WIDGET', from: 0, frames: sec(Math.max(3, tune.countSeconds + 1.4) * pace), widget, photoId: p.id, box: crop, data, caption: cap(s.caption), ...(tin ? {tin} : {}), ...(sceneTune ? {tune: sceneTune} : {})};
        items.push(item); meta.set(item, widget === 'RULE_PILLS' ? ['RULES'] : ['NUMBER']); break;
      }
      case 'MORPH': {
        const [ra, rb] = s.stack ?? [], pa = ra ? list[ra.photo - 1] : undefined, pb = rb ? list[rb.photo - 1] : undefined, ba = pa ? refBox(pa, ra.element, ra.region) : undefined, bb = pb ? refBox(pb, rb.element, rb.region) : undefined;
        const la = new Set((factsOf(ra?.photo ?? 0)?.labels ?? []).map(l => l.toLowerCase().trim())), shared = (factsOf(rb?.photo ?? 0)?.labels ?? []).some(l => la.has(l.toLowerCase().trim()));
        if (pa && pb && ba && bb && pa.id !== pb.id && shared) {const item: FilmItem = {kind: 'MORPH', from: 0, frames: sec(2.6 * pace), a: {photoId: pa.id, box: ba}, b: {photoId: pb.id, box: bb}, caption: cap(s.caption), ...(tin ? {tin} : {})}; items.push(item); meta.set(item, []);}
        else if (pa && pb && ba && bb) {notes.push('morph needs the same visible text on both screens: a stack instead'); const item: FilmItem = {kind: 'STACK', from: 0, frames: sec(3 * pace), mode: 'STACK', layers: [{photoId: pa.id, box: ba}, {photoId: pb.id, box: bb}], caption: cap(s.caption)}; items.push(item); meta.set(item, []);}
        break;
      }
      case 'LOGO': used.add('LOGO'); break;
      case 'BUTTON': {
        // The button beat keeps its press, but never repeats the call to action or the title in words.
        const shot = await buildShot({...s, highlights: s.highlights.slice(0, 1)}, index, 'BUTTON'), said = clean(s.text?.[0] ?? s.caption), word = said && !sameWords(said, c.cta) && !sameWords(said, c.title) ? said : null;
        if (said && !word) notes.push(`button word "${said}" repeated the call to action / title — the press is kept without it`);
        if (shot) {button = {...shot, id: 'button', scene: 'BUTTON', punch: true, camera: 'CRASH_ZOOM', frames: sec(1.2), caption: null, word: word ? word.toUpperCase().slice(0, 14) : null, tin: 'CUT'}; used.add('BUTTON');}
        break;
      }
      case 'MONTAGE': break;
      default: {const shot = await buildShot(s, index, s.scene as NonNullable<FilmShot['scene']>); if (shot) items.push(shot);}
    }
    // Every item made from this scene (or its fallback) carries the scene's stable id.
    for (const it of items.slice(before)) it.id = s.id;
  }
  // TYPE claim binding: a line that asserts something must be followed by an evidence scene that proves it.
  for (const {item, claim} of pending) {
    const at = items.indexOf(item), next = items.slice(at + 1).find(isEvidenceItem), shows = next ? meta.get(next) ?? [] : [], photo = next && 'photoId' in next ? list.findIndex(p => p.id === (next as {photoId: string}).photoId) + 1 : 0;
    const liveWords = /\b(live|real[- ]money|real funds)\b/i.test(item.lines.join(' ')) && paper.has(photo);
    // An unproven line is removed only when it states a fact; plain copy stays (its claim counts as NONE).
    const text = item.lines.join(' '), unproven = !next || !supports(profile, claim, {shows, stage: next.kind === 'CLIP' ? next.stage : stages.get(photo), rising: false});
    if (liveWords || (unproven && statesFact(text))) {items.splice(at, 1); ledger.set(text, liveWords ? 'calls a demo / paper screen live' : 'states a fact the next scene does not prove');}
  }
  // With a verified number of rank ≥ 90 on a real screen (never an engine-drawn mockup)
  // and no NUMBER scene yet, the climax becomes a full-screen NUMBER (count-up + its crop as proof), then a fast stack of the
  // next two positive numbers — placed at about 60 % of the scenes. A value OCR misses is re-read on its element at 3×.
  if (!items.some(it => it.kind === 'NUMBER' || (it.kind === 'SHOT' && it.scene === 'MACRO' && meta.get(it)?.[0] === 'NUMBER')) && items.some(isEvidenceItem)) {
    const cands = [...reads.values()].flatMap(q => {const p = list[q.photo - 1]; if (!p || p.mockup || q.use === 'SKIP') return []; return q.facts.numbers.map((n, i) => ({p, photo: q.photo, n, verified: q.facts.checked?.numbers[i] ?? null, rank: rankNumber(n.value, n.label)}));})
      .filter(c0 => c0.n.element > 0 && c0.verified !== false && c0.rank >= 50 && !losingFigure(c0.n.value, c0.n.label)).sort((m, n) => n.rank - m.rank);
    const made: Array<Extract<FilmItem, {kind: 'NUMBER'}> | FilmShot> = [];
    for (const cand of cands) {
      if (made.length >= 2 || (!made.length && cand.rank < 90)) break; // The climax + one support, never a run of 3+
      const b = cand.p.elements?.[cand.n.element - 1], value = cand.n.value.replace(/\s+/g, '').slice(0, 20).replace(/^([$€£¥])([+\-−])/, (_m, c: string, sg: string) => `${sg === '-' ? '−' : sg}${c}`);
      if (!b || lossy(cand.p, b) || !COUNT_VALUE.test(value) || made.some(m => digitsOf(m.kind === 'NUMBER' ? m.value : m.pops[0]?.value ?? '') === digitsOf(value))) continue;
      const at = await numberLine(store, cand.p, b).catch(() => null), ok = at ? await reread(cand.p, b, value) : null;
      if (!at || ok === false) continue;
      const label = paperLabel(cand.photo) ?? cand.n.label, stack = made.length > 0, frames = sec(stack ? 1.8 : Math.max(tune.numberSeconds, tune.countSeconds + 1.2) * pace), minW = minWOf(cand.p);
      // The climax counts on its real element; a full-screen number only for the climax, and only
      // when its element is too small to read on the screen itself (at the sharpness limit).
      const readable = b.w * 1.6 >= minW * 0.95;
      if (!readable && stack) continue;
      if (!readable) made.push({kind: 'NUMBER', id: 'climax-n', from: 0, frames, photoId: cand.p.id, box: b, value, label: label ? label.slice(0, 30) : null, line: at.line, bg: tone(cand.p, at.bg), fg: tone(cand.p, at.fg), caption: null, textStyle: 'ARRIVE'});
      else {const pad = 0.3, view = safeBox({x: b.x - b.w * pad, y: b.y - b.h * pad, w: b.w * (1 + 2 * pad), h: b.h * (1 + 2 * pad)}, minW, 0.12, 1) ?? {x: 0, y: 0, w: 1, h: 1};
        made.push({kind: 'SHOT', id: stack ? `stack-n${made.length}` : 'climax-n', photoId: cand.p.id, from: 0, frames, move: 'PUSH_3D', camera: 'DOLLY_IN', scene: 'MACRO', caption: null, view, fresh: true,
          pops: [{...b, kind: 'COUNT', label: null, value, line: at.line, bg: tone(cand.p, at.bg), fg: tone(cand.p, at.fg), uniform: at.uniform, result: true, ...(stack ? {} : {climax: true})}], ...(stack ? {tune: {countSeconds: 0.8}} : {})});}
    }
    if (made.length) {const pos = Math.max(1, Math.min(items.length, Math.round(items.length * 0.6))); items.splice(pos, 0, ...made); for (const m of made) meta.set(m, ['NUMBER']); used.add('NUMBER');
      notes.push(`climax: the strongest verified number (${made[0].kind === 'NUMBER' ? made[0].value : made[0].pops[0]?.value}) ${made[0].kind === 'NUMBER' ? 'became a full-screen number (its element is too small to read in place)' : 'counts in place on its own element'}${made.length > 1 ? `, then ${made.length - 1} more in place` : ''}`);}
  }
  // Never a still card first — a still first camera moves, and a first picture without words
  // gets the film's intro line as a type hook before it (when the Director wrote one).
  const first0 = items[0];
  if (first0?.kind === 'SHOT' && (first0.camera === 'STATIC_HOLD' || first0.camera === 'RACK_FOCUS')) {first0.camera = 'DOLLY_IN'; notes.push('opening: the first shot moves (a still opening is not a hook)');}
  if (first0 && first0.kind !== 'TYPE' && first0.kind !== 'QUOTE' && purpose !== 'PRODUCT' && !('caption' in first0 && first0.caption)) {
    const line = clean(c.intro ?? null);
    if (line) {items.unshift({kind: 'TYPE', id: 'hook', from: 0, frames: sec(Math.max(tune.typeSeconds, readingSeconds(line) + 0.45)), lines: [line], key: null, textStyle: c.textStyle ?? 'ARRIVE'}); ledger.set(line, null); notes.push(`opening: the intro line "${line}" opens the film as a hook`);}
  }
  // The same picture twice in a row shows another card with another camera move.
  notes.push(...breakRepeats(items, list));
  // Act 4 montage (the archetype's or the shape's): rapid punch-ins on elements already shown, each word bound to its screen.
  const montage = A?.montage ?? (SHAPE_RULES[c.shape]?.montage ? {cuts: 3, seconds: tune.montageSeconds} : null), shots = items.filter((q): q is FilmShot => q.kind === 'SHOT');
  if (montage && shots.length) {
    const byPhoto = new Map<string, Array<{shot: FilmShot; pop: FilmPop}>>();
    for (const shot of shots) for (const pop of shot.pops.filter(q => q.kind !== 'BAR')) byPhoto.set(shot.photoId, [...(byPhoto.get(shot.photoId) ?? []), {shot, pop}]);
    const word = (w: string) => {const v = clean(w); return v ? v.toUpperCase().slice(0, 14) : null;}, words = (c.montage ?? []).map(m => word(m.word)).filter((w): w is string => !!w);
    const cuts: Array<{photo: Photo; pop: FilmPop | null; word: string | null}> = [], bound = (c.montage ?? []).filter(m => m.photo >= 1 && m.photo <= list.length);
    if (bound.length) for (const m of bound) {
      if (cuts.length >= Math.min(3, montage.cuts)) break;
      const p = list[m.photo - 1], el = m.element ? p.elements?.[m.element - 1] ?? null : null, known = byPhoto.get(p.id) ?? [];
      const pop = el ? known.find(k => k.pop.x === el.x && k.pop.y === el.y)?.pop ?? null : null, lit = pop ? meta.get(known.find(k => k.pop === pop)!.shot) : undefined, shows = lit?.[known.find(k => k.pop === pop)!.shot.pops.indexOf(pop!)];
      if (!pop || !supports(profile, m.claim, {shows: [shows], stage: stages.get(m.photo), rising: false}) || shows === 'NAME') continue;
      cuts.push({photo: p, word: word(m.word), pop});
    } else {
      const queues = [...byPhoto.values()], picks: Array<{shot: FilmShot; pop: FilmPop}> = [];
      for (let round = 0; picks.length < Math.min(3, montage.cuts) && queues.some(q => q.length); round++) for (const q of queues) {const next = q.shift(); if (next && picks.length < Math.min(3, montage.cuts) && picks.at(-1)?.shot.photoId !== next.shot.photoId) picks.push(next);}
      if (picks[0]?.shot.photoId === shots.at(-1)!.photoId) picks.push(picks.shift()!);
      picks.forEach(({shot, pop}, m) => cuts.push({photo: list.find(q => q.id === shot.photoId)!, pop, word: words.length ? words[Math.min(words.length - 1, Math.floor(m * words.length / picks.length))] : null}));
    }
    for (const [k, {photo: p, pop, word: w}] of cuts.entries()) {
      // A sub-second cut without its word is a flash, not a beat — left out.
      if (!w) continue;
      const pad = 0.35, view = (pop ? safeBox({x: pop.x - pop.w * pad, y: pop.y - pop.h * pad, w: pop.w * (1 + 2 * pad), h: pop.h * (1 + 2 * pad)}, minWOf(p), 0.2, 1) : null) ?? {x: 0.15, y: 0.15, w: 0.7, h: 0.7};
      items.push({kind: 'SHOT', id: `m${k + 1}`, photoId: p.id, from: 0, frames: sec(montage.seconds), move: 'PUSH_3D', camera: 'CRASH_ZOOM', scene: 'MONTAGE', caption: null, view, pops: pop ? [{x: pop.x, y: pop.y, w: pop.w, h: pop.h, label: null, kind: pop.kind === 'CARD' ? 'CARD' : 'GLOW', plate: pop.plate}] : [], tin: 'CUT', punch: true, word: w});
    }
    if (cuts.length) used.add('MONTAGE');
  }
  // Captions, type lines, montage and button words of ≤ 3 words that only repeat a
  // label of the screens ("ENTRY LONG", "COMPLETED") are collected for one rewrite ask; on the second build they are left out.
  const labels = [...reads.values()].flatMap(q => q.facts?.labels ?? []), wordsOf = (it: FilmItem) => [...('caption' in it ? [it.caption] : []), ...('word' in it ? [it.word] : []), ...(it.kind === 'TYPE' ? [...it.lines, it.lines.join(' ')] : [])];
  const copied = copiedLabels([...items, ...(button ? [button] : [])].flatMap(wordsOf), labels);
  if (copied.length && x.dropCopied) {
    const bad = new Set(copied.map(norm)), isBad = (t: string | null | undefined) => !!t && bad.has(norm(t));
    for (const t of copied) ledger.set(t, 'repeats a screen label (not trailer copy)');
    for (let i = items.length - 1; i >= 0; i--) {const it = items[i] as FilmItem & {caption?: string | null; word?: string | null};
      if (isBad(it.caption)) it.caption = null;
      if (it.kind === 'TYPE') {it.lines = isBad(it.lines.join(' ')) ? [] : it.lines.filter(l => !isBad(l)); if (!it.lines.length) items.splice(i, 1);}
      if (isBad(it.word)) {it.word = null; if (it.kind === 'SHOT' && it.scene === 'MONTAGE') items.splice(i, 1);}}
    if (button && isBad((button as FilmShot).word)) (button as FilmShot).word = null;
    notes.push(`left out ${copied.length} line${copied.length === 1 ? '' : 's'} that only repeated a screen label: ${copied.map(t => `"${t}"`).join(', ')}`);
  }
  const lastShot = items.at(-1);
  // The last screen of a trailer pulls back into the void — only after a full reading hold (Director review 2026-10-15: a
  // capped last shot retreated before it could be read), so it is long enough for the hold plus the retreat.
  // A last shot the Director made deliberately still (STATIC_HOLD) keeps its still reading hold and is not pulled away.
  if (purpose === 'TRAILER' && lastShot?.kind === 'SHOT' && !lastShot.toVoid && !lastShot.punch && lastShot.camera !== 'STATIC_HOLD') Object.assign(lastShot, {camera: 'PULL_BACK', move: 'PULL_BACK', toVoid: true, frames: Math.max(lastShot.frames, sec(tune.resultHoldSeconds + tune.moveSeconds + 0.3))});
  // No uncaptioned sub-second leftovers right before the ending cards.
  while (items.length > 1) {const t = items.at(-1)!; if (t.kind === 'SHOT' && t.frames < sec(1) && !t.caption && !t.word) items.pop(); else break;}
  // Every caption and type line stays max(1.8 s, 0.3 s per word + 0.8 s) on screen, plus its fades
  // and cuts — the item is lengthened (the length budget then takes the time from motion-only moments), never the text cut.
  let lengthened = 0;
  for (const it of items) {const f = readFrames(it, fps, tune); if (f > it.frames) {it.frames = f; lengthened++;}}
  if (lengthened) notes.push(`${lengthened} scene${lengthened === 1 ? '' : 's'} lengthened so ${lengthened === 1 ? 'its words' : 'their words'} can be read`);
  if (purpose === 'TRAILER' || purpose === 'PROMO' || x.fitToLength) fitLength(items, {fps, tune, cards: (c.intro ? tune.introSeconds : 0) + tune.titleSeconds + (c.cta ? tune.ctaSeconds : 0) + (button ? 1.2 : 0), notes});
  // What was really used (after every fallback): scene kinds, cameras, transitions, text styles, widgets and techniques.
  for (const it of items) {
    if (it.kind === 'SHOT') {used.add(it.scene && it.scene !== 'BUTTON' ? it.scene : 'FLY'); if (it.camera) used.add(it.camera); if (it.chase) used.add('CHART_CHASE'); if (it.chain) used.add('CHAIN'); if (it.cursor != null) {used.add('CURSOR'); used.add('CURSOR_PRESS');} if (it.shelf?.length) used.add('SHELF');
      for (const q of it.pops) {if (q.kind === 'CARD') used.add('GLASS_LIFT'); if (q.kind === 'GLOW') used.add('GLOW_UP'); if (q.kind === 'COUNT') used.add('COUNT'); if (q.kind === 'CHART') {used.add('CHART_DRAW'); if (q.tip) used.add('AREA_FILL');}}}
    else if (it.kind === 'TYPE') {used.add('TYPE'); used.add(it.textStyle);}
    else if (it.kind === 'STACK') used.add(it.mode);
    else if (it.kind === 'WIDGET') {used.add('WIDGET'); used.add(it.widget);}
    else if (it.kind === 'BRIDGE') used.add(it.style === 'TUNNEL' ? 'TUNNEL' : 'BRIDGE');
    else if (it.kind === 'CLIP') used.add(it.source === 'FOOTAGE' ? 'AI_SCENE' : 'CLIP');
    else used.add(it.kind);
    const t = (it as {textStyle?: string}).textStyle; if (t) used.add(t);
    if (it.tin) used.add(it.tin);
    for (const q of (it as {techniques?: string[]}).techniques ?? []) used.add(q);
  }
  const removed = [...ledger].filter((e): e is [string, string] => !!e[1]).map(([text, reason]) => ({text: text.slice(0, 80), reason})), captions = {kept: [...ledger.values()].filter(v => v === null).length, removed};
  notes.unshift(`captions kept ${captions.kept} / removed ${removed.length}${removed.length ? `: ${removed.map(r => `"${r.text}" (${r.reason})`).join('; ')}` : ''}`);
  if (zooms.length) notes.push(`camera zoom on the hero per shot: ${zooms.join(', ')}`);
  return {scenes: items, button, notPlaced, used, notes, footageUsed, copied: x.dropCopied ? [] : copied, captions};
}
const isEvidenceItem = (it: FilmItem) => it.kind === 'SHOT' || it.kind === 'NUMBER' || it.kind === 'WIDGET' || it.kind === 'STACK' || it.kind === 'MORPH' || (it.kind === 'CLIP' && it.source === 'RECORDING');

/** §14: the repaired page behind every lifted element (and shelf card) of a film's shots, made once per source and box. */
export async function ensurePlates(store: Store, scenes: FilmItem[], list: Photo[], purpose: Purpose, tune: Tune, signal: AbortSignal | undefined, onStage: (s: string) => void) {
  if (!tune.plates) return {made: 0, refused: 0};
  const byId = new Map(list.map(p => [p.id, p])), jobs: Array<{p: Photo; box: Box; set: (id: string | undefined) => void}> = [];
  for (const it of scenes) if (it.kind === 'SHOT' && it.scene !== 'MONTAGE') {const p = byId.get(it.photoId); if (!p) continue;
    for (const q of it.pops) if (q.kind === 'CARD' || q.kind === 'GLOW' || q.kind === 'COUNT') jobs.push({p, box: q, set: id => {q.plate = id;}});
    for (const b of it.shelf ?? []) jobs.push({p, box: b, set: id => {b.plate = id;}});}
  let made = 0, refused = 0;
  for (const [i, job] of jobs.entries()) {
    if (signal?.aborted) throw new AppError('CANCELLED', 'Cancelled.');
    const fresh = freshPhoto(store, job.p), src = sourceOf(fresh, purpose), key = `${src.assetId}:${boxKey(job.box)}`, cached = fresh.plates?.[key];
    if (cached && cached.version === PLATE_VERSION) {job.set(cached.assetId ?? undefined); if (cached.assetId) made++; else refused++; continue;}
    if (i % 3 === 0) onStage(`Repairing the page behind the lifted cards (${i + 1} of ${jobs.length}) · 15 %`);
    const res = await cleanPlate(store, await assetPath(store, src.assetId), src.w, src.h, {x: job.box.x, y: job.box.y, w: job.box.w, h: job.box.h}, signal).catch(error => ({assetId: null, confidence: 0, reason: error instanceof Error ? error.message.slice(0, 80) : 'failed'}));
    const latest = freshPhoto(store, fresh);
    savePhoto(store, {...latest, plates: {...(latest.plates ?? {}), [key]: {assetId: res.assetId, confidence: Math.round(res.confidence * 100) / 100, reason: res.reason, version: PLATE_VERSION}}});
    job.set(res.assetId ?? undefined); if (res.assetId) made++; else refused++;
  }
  return {made, refused};
}

/** Film-level catalogue choices → the tune and style (looks, grade, background, sting, loop, emphasis). */
export function lookFrom(ids: Set<string>, base: FilmTune): {tune: FilmTune; background: string | null; grade: string | null; strong: boolean; loop: boolean; sting: string | null; titleStyle: string | null} {
  const t: FilmTune = {...base}, set = (k: keyof FilmTune, v: number | string) => {if (t[k] === undefined) (t as Record<string, unknown>)[k] = v;};
  if (ids.has('FILM_GRAIN')) set('grain', 0.35); if (ids.has('HAZE')) set('haze', 0.6); if (ids.has('ANAMORPHIC_FLARE')) set('flare', 0.85); if (ids.has('HALATION')) set('halation', 0.5); if (ids.has('BLOOM')) set('bloom', 0.45);
  if (ids.has('VIGNETTE')) set('vignette', 0.75); if (ids.has('MOTION_BLUR')) set('motionBlur', 0.8); if (ids.has('CHROMATIC')) set('chromatic', 0.6); if (ids.has('LETTERBOX')) set('letterbox', 'ON'); if (ids.has('BREATHING_UI')) set('breathe', 1);
  if (ids.has('MUSIC_BREAK')) set('musicBreak', 0.6); if (ids.has('EXPORT_4K')) set('resolution', '2160');
  const background = ids.has('WORLD_STAGE') ? 'WORLD_STAGE' : ids.has('AURORA') ? 'AURORA' : ids.has('PERSPECTIVE_GRID') ? 'GRID' : ids.has('FROSTED_GLASS') ? 'FROSTED' : ids.has('NEBULA') ? 'NEBULA' : null;
  const grade = ['BLEACH_BYPASS', 'HIGH_KEY_CLEAN', 'COLD_STEEL', 'NOIR', 'WARM_GOLD', 'SYNTH_PURPLE'].find(g => ids.has(g)) ?? null;
  const strong = ids.has('SHAKE') || ids.has('GLITCH') || ids.has('GLITCH_EXTRUDE');
  const sting = ['LIGHT_SWEEP', 'LINE_DRAW', 'PARTICLE_ASSEMBLE', 'GLASS_EXTRUDE', ...(strong ? ['GLITCH_EXTRUDE'] : [])].find(s => ids.has(s)) ?? null;
  return {tune: t, background, grade, strong, loop: ids.has('LOOP_END'), sting, titleStyle: ids.has('TITLE_SLAM') ? 'SLAM' : null};
}

