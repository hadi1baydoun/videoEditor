import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir, readFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import type {Store} from '../../packages/core/store.js';
import {contained, run, tools} from '../../packages/core/media.js';
import {now} from '../../packages/core/store.js';
import {readText} from '../../packages/core/ocr.js';
import {assetPath} from './photo-film-store.js';

/**
 * Every video of a project is analysed once, on import, and cached by its asset —
 * 1. split into shots (cuts from the luma histogram and the frame difference), long shots into ≤ 6 s windows;
 * 2. every segment scored 0-100: sharpness and compression artefacts (ffmpeg blurdetect / blockdetect at full resolution),
 *    resolution, exposure, motion quality (shaky / jittery global motion), frozen or black frames, loading spinners and idle
 *    screens, empty states ($0.00, "Create your first…"), burned-in captions, titles and watermarks, and text readability;
 * 3. each segment's best 0.8-3 s moment (movement that settles: the payoff), its action and its on-screen text (Windows OCR);
 * 4. an ALREADY-EDITED video (dense cuts, burned captions / titles, a music bed) is marked a REFERENCE: only its clean
 *    segments may be used and a short summary of its structure is kept as inspiration, never material to copy.
 * Only segments scoring ≥ 70 are ever used in a film. Nothing here is tuned to one video.
 */
export const CLIP_INTEL_VERSION = 1;
export const GOOD_SEGMENT = 70;
export interface SegmentScores {sharpness: number; resolution: number; artefacts: number; exposure: number; motion: number; readability: number}
export interface ClipSegment {
  n: number; from: number; to: number; score: number; scores: SegmentScores; usable: boolean;
  /** Mean luma (0-255) and colour (0-255 per channel) for the shared grade. */ luma: number; rgb: [number, number, number];
  /** Mean global motion per second (fractions of the frame; + = content moves right / down) for motion-matched cuts. */ motion: {dx: number; dy: number};
  /** The best 0.8-3 s moment and where its movement settles (the payoff, seconds of the clip). */ best: {from: number; to: number}; payoff: number;
  action: 'STEADY' | 'SCROLL' | 'PAN' | 'PAGE_CHANGE' | 'TYPING' | 'LOADING' | 'IDLE' | 'CAMERA'; text: string; flags: string[];
}
export interface ClipIntel {
  version: number; assetId: string; name: string; seconds: number; width: number; height: number; at: string; status: 'READY' | 'FAILED'; error?: string;
  segments: ClipSegment[]; cutsPerMinute: number; musicBed: boolean; captions: boolean; titles: number; watermark: string | null;
  /** An already-edited video: a reference source (clean segments only, never its captions, titles or music). */ edited: boolean; editedWhy: string[];
  luma: number; rgb: [number, number, number]; usableSeconds: number; summary: string; structure: string | null;
}
function migrate(store: Store) {store.db.exec('CREATE TABLE IF NOT EXISTS clip_intel(asset_id TEXT PRIMARY KEY,json TEXT NOT NULL)');}
export function readIntel(store: Store, assetId: string): ClipIntel | null {
  migrate(store); const row = store.db.prepare('SELECT json FROM clip_intel WHERE asset_id=?').get(assetId) as {json: string} | undefined;
  if (!row) return null; const v = JSON.parse(row.json) as ClipIntel; return v.version === CLIP_INTEL_VERSION ? v : null;
}
const saveIntel = (store: Store, v: ClipIntel) => {migrate(store); store.db.prepare('INSERT INTO clip_intel VALUES(?,?) ON CONFLICT(asset_id) DO UPDATE SET json=excluded.json').run(v.assetId, JSON.stringify(v));};
/** Keeps the Director's reading of a reference video's structure with its analysis. */
export function setStructure(store: Store, assetId: string, structure: string | null) {const v = readIntel(store, assetId); if (v && structure) saveIntel(store, {...v, structure: structure.slice(0, 400)});}

const W = 128, H = 72, CW = 16, CH = 9;
const clamp = (v: number, a = 0, b = 100) => Math.max(a, Math.min(b, v));
const r1 = (v: number) => Math.round(v * 10) / 10, r2 = (v: number) => Math.round(v * 100) / 100;
/** Raw frames of a video through a filter chain (one Buffer per frame). */
function frames(ffmpeg: string, file: string, vf: string, size: number, signal?: AbortSignal): Promise<Buffer[]> {
  return new Promise((done, fail) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-v', 'error', '-i', file, '-an', '-vf', vf, '-f', 'rawvideo', 'pipe:1'], {windowsHide: true}), parts: Buffer[] = []; let n = 0;
    const stop = () => child.kill(); signal?.addEventListener('abort', stop, {once: true});
    child.stdout.on('data', (c: Buffer) => {parts.push(c); n += c.length;}); child.on('error', fail);
    child.on('close', code => {signal?.removeEventListener('abort', stop); if (code !== 0 && !n) return fail(new Error(`video decode failed (${code})`)); const all = Buffer.concat(parts, n), out: Buffer[] = []; for (let i = 0; i + size <= all.length; i += size) out.push(all.subarray(i, i + size)); done(out);});
  });
}
/** Mono 8 kHz audio samples (null when the video has no sound). */
function audio(ffmpeg: string, file: string, signal?: AbortSignal): Promise<Int16Array | null> {
  return new Promise(done => {
    const child = spawn(ffmpeg, ['-hide_banner', '-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1'], {windowsHide: true}), parts: Buffer[] = []; let n = 0;
    const stop = () => child.kill(); signal?.addEventListener('abort', stop, {once: true});
    child.stdout.on('data', (c: Buffer) => {parts.push(c); n += c.length;}); child.on('error', () => done(null));
    child.on('close', () => {signal?.removeEventListener('abort', stop); if (n < 16000) return done(null); const b = Buffer.concat(parts, n); done(new Int16Array(b.buffer, b.byteOffset, Math.floor(b.length / 2)));});
  });
}
/** Per sampled time: ffmpeg's blur width (px) and block-artefact level at full resolution (empty when the filters are missing). */
async function blurBlock(ffmpeg: string, file: string, rate: number, work: string, signal?: AbortSignal): Promise<Array<{t: number; blur: number | null; block: number | null}>> {
  try {
    await run(ffmpeg, ['-hide_banner', '-v', 'error', '-i', file, '-an', '-vf', `fps=${rate.toFixed(4)},blockdetect,blurdetect,metadata=mode=print:file=meta.txt`, '-f', 'null', '-'], {cwd: work, signal, timeoutMs: 600_000});
    const text = await readFile(join(work, 'meta.txt'), 'utf8'), out: Array<{t: number; blur: number | null; block: number | null}> = [];
    for (const line of text.split(/\r?\n/)) {
      const m = /pts_time:([\d.]+)/.exec(line); if (m) {out.push({t: Number(m[1]), blur: null, block: null}); continue;}
      const last = out[out.length - 1]; if (!last) continue;
      const b = /lavfi\.blur=([\d.]+)/.exec(line); if (b) last.blur = Number(b[1]);
      const k = /lavfi\.block=([\d.]+)/.exec(line); if (k) last.block = Number(k[1]);
    }
    return out;
  } catch {return [];}
}
const EMPTY_TEXT = /\b(create your( first)?|get started|no (data|results?|items|orders|trades|bots?)( yet)?|nothing (here|yet)|empty|standby|idle)\b/i;
const LOADING_TEXT = /\b(loading|please wait|connecting|buffering)\b/i;
const EDITED_NAME = /\b(trailer|promo|teaser|final|export(ed)?|edit(ed)?|cut|reel|ad)\b|—/i;

/** Analyses one video (≈ one decode pass at low size, one at full size for blur / blocks, its sound and a few OCR reads). */
export async function analyseClip(store: Store, clip: {assetId: string; name: string; seconds: number; width: number; height: number}, signal?: AbortSignal): Promise<ClipIntel> {
  const t = await tools(), work = join(store.root, 'staging', `intel-${randomUUID()}`); await contained(store.root, join(store.root, 'staging')); await mkdir(work, {recursive: true});
  const base = {version: CLIP_INTEL_VERSION, assetId: clip.assetId, name: clip.name, seconds: clip.seconds, width: clip.width, height: clip.height, at: now()};
  try {
    const file = await assetPath(store, clip.assetId), rate = Math.min(4, 1800 / Math.max(1, clip.seconds));
    const fr = await frames(t.ffmpeg, file, `fps=${rate.toFixed(4)},scale=${W}:${H}:flags=area,format=rgb24`, W * H * 3, signal);
    if (fr.length < 3) throw new Error('the video has too few readable frames');
    // Per frame: luma, colour, near-black and clipped shares, a 16-bin histogram, 16×9 cell means, edge share, row / column profiles.
    type F = {luma: number; rgb: [number, number, number]; black: number; white: number; hist: number[]; cells: number[]; edges: number; rows: number[]; cols: number[]; diff: number; dx: number; dy: number; changed: number[]};
    const stats: F[] = fr.map(b => {
      let r = 0, g = 0, bl = 0, black = 0, white = 0, edges = 0; const hist = new Array(16).fill(0), cells = new Array(CW * CH).fill(0), rows = new Array(H).fill(0), cols = new Array(W).fill(0), gray = new Float32Array(W * H);
      for (let i = 0; i < W * H; i++) {const R = b[i * 3], G = b[i * 3 + 1], B = b[i * 3 + 2], y = 0.2126 * R + 0.7152 * G + 0.0722 * B; gray[i] = y; r += R; g += G; bl += B; if (y < 14) black++; if (y > 250) white++; hist[Math.min(15, y >> 4)]++;
        const x = i % W, yy = (i / W) | 0; cells[Math.floor(yy / (H / CH)) * CW + Math.floor(x / (W / CW))] += y; rows[yy] += y; cols[x] += y;}
      for (let yy = 0; yy < H; yy++) for (let x = 1; x < W; x++) if (Math.abs(gray[yy * W + x] - gray[yy * W + x - 1]) > 24) edges++;
      const n = W * H, cellN = (W / CW) * (H / CH);
      return {luma: (r * 0.2126 + g * 0.7152 + bl * 0.0722) / n, rgb: [r / n, g / n, bl / n], black: black / n, white: white / n, hist: hist.map(v => v / n), cells: cells.map(v => v / cellN), edges: edges / n, rows: rows.map(v => v / W), cols: cols.map(v => v / H), diff: 0, dx: 0, dy: 0, changed: []};
    });
    // Global shift between frames (profile cross-correlation, ±6 px of 128) and the cells that changed.
    const shift = (a: number[], b: number[], reach: number) => {let best = Infinity, at = 0; for (let s = -reach; s <= reach; s++) {let d = 0, n = 0; for (let i = Math.max(0, -s); i < a.length && i + s < b.length; i++) {if (i + s < 0) continue; d += Math.abs(a[i] - b[i + s]); n++;} if (n && d / n < best) {best = d / n; at = s;}} return at;};
    for (let i = 1; i < stats.length; i++) {
      const a = stats[i - 1], b = stats[i]; let d = 0; for (let k = 0; k < CW * CH; k++) {const c = Math.abs(a.cells[k] - b.cells[k]); d += c; if (c > 6) b.changed.push(k);}
      b.diff = d / (CW * CH); b.dx = shift(a.cols, b.cols, 6); b.dy = shift(a.rows, b.rows, 4);
    }
    // Cuts: a large histogram change with a large frame change (or a huge frame change).
    const cuts: number[] = [];
    for (let i = 1; i < stats.length; i++) {const h = stats[i].hist.reduce((s, v, k) => s + Math.abs(v - stats[i - 1].hist[k]), 0) / 2;
      if (((h > 0.35 && stats[i].diff > 12) || stats[i].diff > 40) && (!cuts.length || (i - cuts[cuts.length - 1]) / rate >= 0.5)) cuts.push(i);}
    // Segments between cuts; very short ones merge back, long ones split into ≤ 6 s windows.
    const bounds = [0, ...cuts, stats.length], raw: Array<[number, number]> = [];
    for (let k = 0; k + 1 < bounds.length; k++) {const a = bounds[k], b = bounds[k + 1]; if (raw.length && (b - a) / rate < 0.6) raw[raw.length - 1][1] = b; else raw.push([a, b]);}
    const spans: Array<[number, number]> = [];
    for (const [a, b] of raw) {const len = (b - a) / rate, parts = Math.max(1, Math.ceil(len / 6)); for (let p = 0; p < parts; p++) spans.push([a + Math.round((b - a) * p / parts), a + Math.round((b - a) * (p + 1) / parts)]);}
    // Full-resolution blur / blocks, and the sound (a music bed is continuous and even).
    const bb = await blurBlock(t.ffmpeg, file, Math.min(2, 600 / Math.max(1, clip.seconds)), work, signal), pcm = await audio(t.ffmpeg, file, signal);
    let musicBed = false;
    if (pcm && clip.seconds >= 8) {const win = 4000, rms: number[] = []; for (let i = 0; i + win <= pcm.length; i += win) {let s = 0; for (let k = i; k < i + win; k++) s += (pcm[k] / 32768) ** 2; rms.push(Math.sqrt(s / win));}
      const on = rms.filter(v => v > 0.01), mean = on.reduce((a, v) => a + v, 0) / Math.max(1, on.length), sd = Math.sqrt(on.reduce((a, v) => a + (v - mean) ** 2, 0) / Math.max(1, on.length));
      musicBed = on.length / Math.max(1, rms.length) >= 0.85 && sd / Math.max(1e-6, mean) < 0.55;}
    // OCR: the middle frame of up to 12 segments (full frame + the bottom band, where captions sit).
    const ocrSet = [...spans.keys()].sort((m, n) => (spans[n][1] - spans[n][0]) - (spans[m][1] - spans[m][0])).slice(0, 12), texts = new Map<number, {all: string[]; bottom: string[]}>();
    const snaps: Array<{k: number; full: string; bottom: string}> = [];
    for (const k of ocrSet) {const mid = (spans[k][0] + spans[k][1]) / 2 / rate, full = join(work, `f${k}.png`), bottom = join(work, `b${k}.png`);
      try {await run(t.ffmpeg, ['-v', 'error', '-ss', mid.toFixed(2), '-i', file, '-frames:v', '1', '-vf', "scale='min(1600,iw)':-2", '-y', full]);
        await run(t.ffmpeg, ['-v', 'error', '-ss', mid.toFixed(2), '-i', file, '-frames:v', '1', '-vf', "crop=iw:ih*0.26:0:ih*0.72,scale='min(1600,iw)':-2", '-y', bottom]); snaps.push({k, full, bottom});} catch {/* a frame that cannot be read is skipped */}}
    for (const s of snaps) {const read = await readText([s.full, s.bottom], 60_000).catch(() => null); if (read) texts.set(s.k, {all: read.get(s.full) ?? [], bottom: read.get(s.bottom) ?? []});}
    const cutsPerMinute = r1(cuts.length / Math.max(1 / 60, clip.seconds / 60));
    const edgy = cutsPerMinute >= 8 || musicBed || EDITED_NAME.test(clip.name);
    // Persistent overlay text (a watermark / logo bug): the same short line in most segments of an edited video.
    const lineCount = new Map<string, number>(); for (const v of texts.values()) for (const l of new Set(v.all.map(x => x.trim().toLowerCase()).filter(x => x.length >= 3 && x.split(/\s+/).length <= 3))) lineCount.set(l, (lineCount.get(l) ?? 0) + 1);
    const watermark = edgy && texts.size >= 3 ? [...lineCount.entries()].find(([, n]) => n >= Math.max(3, texts.size * 0.6))?.[0] ?? null : null;
    let prevBottom = '', titles = 0, captionSegs = 0;
    const segments: ClipSegment[] = spans.map(([a, b], n) => {
      const seg = stats.slice(a, b), len = (b - a) / rate, from = a / rate, to = b / rate, avg = (f: (x: F) => number) => seg.reduce((s, x) => s + f(x), 0) / Math.max(1, seg.length);
      const luma = avg(x => x.luma), rgb: [number, number, number] = [avg(x => x.rgb[0]), avg(x => x.rgb[1]), avg(x => x.rgb[2])], flags: string[] = [];
      const near = bb.filter(q => q.t >= from - 0.01 && q.t < to + 0.01), blurs = near.map(q => q.blur).filter((v): v is number => v != null), blocks = near.map(q => q.block).filter((v): v is number => v != null);
      const blur = blurs.length ? blurs.reduce((s, v) => s + v, 0) / blurs.length : null, block = blocks.length ? blocks.reduce((s, v) => s + v, 0) / blocks.length : null;
      const sharpness = blur == null ? 75 : clamp((7 - blur) / 4.5 * 100), artefacts = block == null ? 80 : clamp(100 - Math.max(0, block - 1.2) * 80);
      const resolution = clamp(30 + (Math.min(clip.width, clip.height) - 360) / (1080 - 360) * 70);
      const exposure = clamp(100 - Math.max(0, 60 - luma) * 0.8 - (avg(x => x.white) > 0.5 && luma > 225 ? 25 : 0));
      const moves = seg.slice(1), jitter = moves.length > 2 ? moves.slice(1).reduce((s, x, i) => s + Math.abs(x.dx - moves[i].dx) + Math.abs(x.dy - moves[i].dy), 0) / (moves.length - 1) : 0;
      const motionScore = clamp(100 - Math.min(60, jitter * 30));
      // Idle and loading: a long frozen run, or change confined to a few neighbouring cells while the rest stands still (a spinner).
      let run0 = 0, longest = 0; for (const x of moves) {if (x.diff < 0.15) {run0++; longest = Math.max(longest, run0);} else run0 = 0;}
      const frozenSec = longest / rate, rateOf = new Array(CW * CH).fill(0); for (const x of moves) for (const c of x.changed) rateOf[c]++;
      const busy = rateOf.map((v, c) => ({c, r: v / Math.max(1, moves.length)})).filter(q => q.r >= 0.6), others = rateOf.reduce((s, v, c) => busy.some(q => q.c === c) ? s : s + v / Math.max(1, moves.length), 0) / Math.max(1, CW * CH - busy.length);
      const bx = busy.map(q => q.c % CW), by = busy.map(q => Math.floor(q.c / CW)), compact = busy.length >= 1 && busy.length <= 4 && Math.max(...bx) - Math.min(...bx) <= 2 && Math.max(...by) - Math.min(...by) <= 2;
      const txt = texts.get(n), all = txt?.all.join(' ') ?? '', bottom = txt?.bottom.join(' ').trim() ?? '';
      const spinner = (compact && others < 0.05 && len >= 1) || LOADING_TEXT.test(all), empty = EMPTY_TEXT.test(all) || (/\$\s?0\.00\b/.test(all) && !/[1-9]/.test(all.replace(/\$\s?0\.00/g, '')));
      const blackShare = seg.filter(x => x.black > 0.85).length / Math.max(1, seg.length);
      // A title card: text on an almost empty frame. Captions: changing sentences in the bottom band of an edited video.
      const title = !!all.trim() && avg(x => x.edges) < 0.035 && blackShare < 0.9;
      const caption = edgy && bottom.split(/\s+/).length >= 2 && bottom !== prevBottom && /\p{L}{3,}/u.test(bottom); if (bottom) prevBottom = bottom;
      if (title) titles++; if (caption) captionSegs++;
      const readability = clamp(0.6 * sharpness + 0.4 * resolution + (all.replace(/\s+/g, '').length >= 30 ? 10 : 0));
      let score = 0.25 * sharpness + 0.12 * resolution + 0.13 * artefacts + 0.15 * exposure + 0.15 * motionScore + 0.2 * readability;
      if (blackShare > 0.05) {score -= blackShare * 80; flags.push('black frames');}
      if (frozenSec >= 1.2) {score -= 35 * Math.min(1, frozenSec / len); flags.push(`frozen ${r1(frozenSec)} s`);}
      if (spinner) {score -= 35; flags.push('loading / idle');}
      if (empty) {score -= 35; flags.push('empty state');}
      if (title) {score -= 50; flags.push('burned-in title');}
      if (caption) {score -= 45; flags.push('burned-in captions');}
      if (watermark && all.toLowerCase().includes(watermark)) {score -= 20; flags.push(`watermark "${watermark}"`);}
      if (jitter > 1.2) flags.push('shaky');
      if (sharpness < 50) flags.push('soft');
      // Best moment: movement that settles (action in the first 70 %, calm in the last 30 %), 0.8-3 s.
      const L = Math.max(1, Math.min(seg.length, Math.round(Math.min(3, Math.max(0.8, len)) * rate))); let bestAt = 0, bestScore = -1;
      for (let s0 = 0; s0 + L <= seg.length; s0++) {const w = seg.slice(s0, s0 + L), cut = Math.max(1, Math.round(L * 0.7)), act = w.slice(0, cut).reduce((s, x) => s + Math.min(x.diff, 8) / 8, 0) / cut, calm = 1 - w.slice(cut).reduce((s, x) => s + Math.min(x.diff, 8) / 8, 0) / Math.max(1, L - cut);
        const sc = 0.6 * act + 0.4 * calm; if (sc > bestScore) {bestScore = sc; bestAt = s0;}}
      const bFrom = from + bestAt / rate, bTo = Math.min(to, bFrom + L / rate);
      const mdx = avg(x => x.dx) / W * rate, mdy = avg(x => x.dy) / H * rate, changedShare = avg(x => x.changed.length) / (CW * CH);
      const action: ClipSegment['action'] = spinner ? 'LOADING' : frozenSec >= len * 0.8 ? 'IDLE' : Math.abs(mdy) > 0.04 && Math.abs(mdy) > Math.abs(mdx) ? 'SCROLL' : Math.abs(mdx) > 0.04 ? 'PAN' : changedShare > 0.35 ? (edgy ? 'CAMERA' : 'PAGE_CHANGE') : changedShare > 0.01 ? 'TYPING' : 'STEADY';
      score = Math.round(clamp(score));
      return {n: n + 1, from: r2(from), to: r2(to), score, scores: {sharpness: Math.round(sharpness), resolution: Math.round(resolution), artefacts: Math.round(artefacts), exposure: Math.round(exposure), motion: Math.round(motionScore), readability: Math.round(readability)}, usable: score >= GOOD_SEGMENT,
        luma: Math.round(luma), rgb: rgb.map(Math.round) as [number, number, number], motion: {dx: r2(mdx), dy: r2(mdy)}, best: {from: r2(bFrom), to: r2(bTo)}, payoff: r2(bFrom + (bTo - bFrom) * 0.7), action, text: all.replace(/\s+/g, ' ').trim().slice(0, 160), flags};
    });
    const why: string[] = [];
    if (cutsPerMinute >= 10) why.push(`${cutsPerMinute} cuts per minute`);
    if (captionSegs >= 2 || titles >= 1) why.push(captionSegs >= 2 ? 'burned-in captions' : 'burned-in title cards');
    if (musicBed) why.push('a music bed under the whole video');
    if (EDITED_NAME.test(clip.name)) why.push('named like an exported edit');
    const edited = why.length >= 2;
    // A reference video: its burned text segments are never used (already penalised); its structure is summarised as inspiration.
    if (edited) for (const s of segments) if (s.flags.some(f => f.startsWith('burned') || f.startsWith('watermark'))) s.usable = false;
    const good = segments.filter(s => s.usable), lumaAll = segments.reduce((s, x) => s + x.luma * (x.to - x.from), 0) / Math.max(0.01, clip.seconds);
    const rgbAll = [0, 1, 2].map(c => segments.reduce((s, x) => s + x.rgb[c] * (x.to - x.from), 0) / Math.max(0.01, clip.seconds)) as [number, number, number];
    const label = (s: ClipSegment) => s.text ? `“${s.text.split(' ').slice(0, 6).join(' ')}”` : s.action.toLowerCase().replace('_', ' ');
    const peak = segments.reduce((m, s) => s.score > m.score ? s : m, segments[0]);
    const structure = edited ? `opens on ${label(segments[0])} (0–${segments[0].to.toFixed(1)} s), strongest moment at ${peak.best.from.toFixed(1)} s (${label(peak)}), ends on ${label(segments[segments.length - 1])}; ${segments.length} shots, ${cutsPerMinute} cuts/min` : null;
    const usableSeconds = r1(good.reduce((s, x) => s + x.to - x.from, 0));
    const summary = `${segments.length} segment${segments.length === 1 ? '' : 's'}, ${good.length} usable (score ≥ ${GOOD_SEGMENT}, ${usableSeconds} s)${edited ? `; already edited (${why.join(', ')}) — used only as a reference and for its clean shots` : ''}`;
    const intel: ClipIntel = {...base, status: 'READY', segments, cutsPerMinute, musicBed, captions: captionSegs >= 2, titles, watermark, edited, editedWhy: why, luma: Math.round(lumaAll), rgb: rgbAll.map(Math.round) as [number, number, number], usableSeconds, summary, structure};
    saveIntel(store, intel); store.audit('CLIP_ANALYSED', {assetId: clip.assetId, segments: segments.length, usable: good.length, edited});
    return intel;
  } catch (error) {
    const failed: ClipIntel = {...base, status: 'FAILED', error: error instanceof Error ? error.message.slice(0, 200) : 'analysis failed', segments: [], cutsPerMinute: 0, musicBed: false, captions: false, titles: 0, watermark: null, edited: false, editedWhy: [], luma: 0, rgb: [0, 0, 0], usableSeconds: 0, summary: 'could not be analysed', structure: null};
    if (!signal?.aborted) saveIntel(store, failed); return failed;
  } finally {await rm(work, {recursive: true, force: true}).catch(() => {});}
}

// ── Background analysis queue (one video at a time; every caller shares the same run) ──────────────────────────────
const running = new Map<string, Promise<ClipIntel>>();
let chain: Promise<unknown> = Promise.resolve();
export type IntelClip = {assetId: string; name: string; seconds: number; width: number; height: number};
/** 'READY' | 'ANALYSING' | 'NOT_ANALYSED' | 'FAILED' for one video. */
export function intelStatus(store: Store, assetId: string): 'READY' | 'ANALYSING' | 'NOT_ANALYSED' | 'FAILED' {
  if (running.has(assetId)) return 'ANALYSING'; const v = readIntel(store, assetId); return v ? v.status : 'NOT_ANALYSED';
}
/** Starts (or joins) the analysis of a video; resolves with its intelligence. */
export function ensureIntel(store: Store, clip: IntelClip, signal?: AbortSignal): Promise<ClipIntel> {
  const known = readIntel(store, clip.assetId); if (known) return Promise.resolve(known);
  const busy = running.get(clip.assetId); if (busy) return busy;
  const task = chain.then(() => analyseClip(store, clip, signal)).finally(() => running.delete(clip.assetId));
  running.set(clip.assetId, task); chain = task.catch(() => {}); return task;
}
/** Starts every missing analysis in the background; returns how many were started. */
export function startMissing(store: Store, clips: IntelClip[]): number {
  let n = 0; for (const c of clips) if (intelStatus(store, c.assetId) === 'NOT_ANALYSED') {void ensureIntel(store, c).catch(() => {}); n++;}
  return n;
}
/** The usable segments of a video, best first. */
export const goodSegments = (v: ClipIntel | null | undefined) => (v?.segments ?? []).filter(s => s.usable).sort((a, b) => b.score - a.score);
