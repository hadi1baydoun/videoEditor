import {spawn} from 'node:child_process';
import {analyzeControls, controlScanner, CONTROL_INTERVAL_US, type ControlAnalysis} from './controls.js';
import {analyzeCleanup, type CleanupAnalysis} from './cleanup.js';
import {frameSplitter} from './frames.js';

/**
 * Deterministic, provider-independent screen-recording analysis computed once per source hash.
 * - content: the useful picture (browser tabs/address/bookmark bars and the OS taskbar excluded) used as default framing;
 * - samples: per-cell visual change between consecutive samples, so overlays end when the thing they point at scrolls or
 *   the page navigates, whatever Director produced the plan;
 * - blank: samples whose content is mostly empty (loading pages), for Director context and QA.
 * Thresholds were measured on a real owner recording: normal pages 8–36 % flat cells,
 * loading pages 80 %; scroll/navigation changed 40–96 of 144 cells while typing/cursor moves changed 0–20.
 */
/** v4: per-second control boundaries (controls.ts) for exact highlight targets. */
export const VISUAL_ANALYSIS_VERSION = 5;
/** Detail grid for empty-target checks: 48×27 cells (40 px on a 1920×1080 source) from 384×216 frames. */
export const DETAIL_GRID = {cols: 48, rows: 27} as const;
const DETAIL = {width: 384, height: 216};
/** Fraction of a target's detail cells that must be empty for the target to count as empty space. */
export const EMPTY_TARGET_FRACTION = 0.85;
export const GRID = {cols: 16, rows: 9} as const;
export const SAMPLE_INTERVAL_US = 500_000;
const SMALL = {width: 160, height: 90};
/** Hex level (0–15) per cell at or above which a cell counts as changed (≈ 6 luma mean absolute difference). */
export const CELL_CHANGE_LEVEL = 3;
/** Fraction of all cells that must change for a scene change (scroll, navigation, dialog). */
export const SCENE_CHANGE_FRACTION = 0.2;
/** Fraction of an overlay target's cells that must change to end that overlay. */
export const TARGET_CHANGE_FRACTION = 0.4;
export const BLANK_FLAT_FRACTION = 0.6;

export interface Region {x: number; y: number; w: number; h: number}
export interface SourceVisualAnalysis {
  version: typeof VISUAL_ANALYSIS_VERSION;
  sourceSha256: string;
  width: number;
  height: number;
  content: Region;
  chrome: {topPx: number; bottomPx: number};
  sampleIntervalUs: number;
  grid: {cols: number; rows: number};
  /** One string per sample: GRID.cols*GRID.rows hex digits, change versus the previous sample (first sample all zero). */
  samples: string[];
  blank: number[];
  /** One string per sample: a hex bitmask (4 cells per digit, row-major, DETAIL_GRID) of cells with no visible detail. */
  flat: string[];
  detailGrid: {cols: number; rows: number};
  /** Per-second on-screen boxes (fields, buttons, panels, text). Optional: absent on analyses that could not decode them. */
  controls?: ControlAnalysis;
  /** Owner review items 18–20: patches that remove the recorder strip, error banners and browser menus. Optional. */
  cleanup?: CleanupAnalysis;
}

const FULL: Region = {x: 0, y: 0, w: 1, h: 1};

/** Gray frames (width × height, one byte per pixel) sampled across the recording → content region.
 * Top: the strongest full-width brightness step inside the static top band (browser chrome ends at a hard edge; the
 * page's own sticky header below it is kept). Bottom: a static band 2.5–8 % high with a clear edge (OS taskbar). */
export function detectContentRegion(frames: Uint8Array[], width: number, height: number): {content: Region; topPx: number; bottomPx: number} {
  if (frames.length < 3) return {content: FULL, topPx: 0, bottomPx: 0};
  const rowMean = frames.map(frame => Array.from({length: height}, (_, y) => {let s = 0; for (let x = 0; x < width; x++) s += frame[y * width + x]; return s / width;}));
  // Per row: mean temporal deviation, and the share of the row that never changes (a changing tab
  // title, a loading favicon or the taskbar clock used to make the whole band count as moving, so nothing was cropped).
  const stillShare: number[] = new Array(height).fill(0);
  const temporal = Array.from({length: height}, (_, y) => {
    let acc = 0, n = 0, still = 0;
    for (let x = 0; x < width; x += 2) {let s = 0, ss = 0; for (const frame of frames) {const v = frame[y * width + x]; s += v; ss += v * v;} const m = s / frames.length, sd = Math.sqrt(Math.max(0, ss / frames.length - m * m)); acc += sd; n++; if (sd < 4) still++;}
    stillShare[y] = still / n; return acc / n;
  });
  const contentMotion = temporal.slice(Math.round(height * 0.3), Math.round(height * 0.7)).reduce((a, b) => a + b, 0) / Math.max(1, Math.round(height * 0.4));
  // A recording where the page itself hardly moves cannot tell chrome from page by motion: only the usual browser-bar height is searched.
  const topLimit = Math.round(height * (contentMotion < 2 ? 0.14 : 0.2));
  // Edge strength between the rows above and below y in each sampled frame: robust to one odd frame (median, most frames).
  const step = (y: number) => {const d = rowMean.map(rows => Math.abs((rows[y - 3] + rows[y - 2] + rows[y - 1]) / 3 - (rows[y] + rows[y + 1] + rows[y + 2]) / 3)).sort((a, b) => a - b); return {median: d[Math.floor(d.length / 2)], strong: d.filter(v => v >= 8).length / d.length, mean: d.reduce((a, b) => a + b, 0) / d.length};};
  let topPx = 0, best = 0;
  for (let y = Math.max(3, Math.round(height * 0.02)); y < topLimit; y++) {
    // An edge is accepted only below a mostly still band; a busy tab strip near the top must not end the search early.
    if (stillShare.slice(0, y).reduce((a, b) => a + b, 0) / y < 0.75) continue;
    const s = step(y);
    if (s.median >= 12 && s.strong >= 0.7 && s.mean > best) {best = s.mean; topPx = y;}
  }
  let bottomPx = 0;
  // Same for a still recording at the bottom: only the usual taskbar height, never a line of the page above it.
  let band = 0; while (band < Math.round(height * (contentMotion < 2 ? 0.05 : 0.08)) && stillShare[height - 1 - band] >= 0.85) band++;
  if (band >= Math.round(height * 0.025)) {
    let bestBottom = 0;
    for (let k = Math.round(height * 0.02); k <= band; k++) {const y = height - k, s = step(y); if (s.median >= 6 && s.strong >= 0.6 && s.mean > bestBottom) {bestBottom = s.mean; bottomPx = k;}}
  }
  if (height - topPx - bottomPx < height * 0.7) return {content: FULL, topPx: 0, bottomPx: 0};
  return {content: {x: 0, y: topPx / height, w: 1, h: (height - topPx - bottomPx) / height}, topPx, bottomPx};
}

/** Small gray frames (160×90) at SAMPLE_INTERVAL_US → per-cell change strings and blank samples. */
/** Detail frames (384×216) → per-sample bitmask of detail cells without visible structure. */
export function analyzeDetail(frames: Uint8Array[]): string[] {
  const cw = DETAIL.width / DETAIL_GRID.cols, ch = DETAIL.height / DETAIL_GRID.rows;
  return frames.map(frame => {const bits: number[] = [];
    for (let r = 0; r < DETAIL_GRID.rows; r++) for (let c = 0; c < DETAIL_GRID.cols; c++) {let s = 0, ss = 0; for (let y = r * ch; y < r * ch + ch; y++) for (let x = c * cw; x < c * cw + cw; x++) {const v = frame[y * DETAIL.width + x]; s += v; ss += v * v;} const n = cw * ch, m = s / n; bits.push(Math.sqrt(Math.max(0, ss / n - m * m)) < 3 ? 1 : 0);}
    let mask = ''; for (let i = 0; i < bits.length; i += 4) mask += ((bits[i] << 3) | ((bits[i + 1] ?? 0) << 2) | ((bits[i + 2] ?? 0) << 1) | (bits[i + 3] ?? 0)).toString(16); return mask;});
}
export function analyzeChanges(frames: Uint8Array[], content: Region): {samples: string[]; blank: number[]; flat: string[]} {
  const cw = SMALL.width / GRID.cols, ch = SMALL.height / GRID.rows, samples: string[] = [], blank: number[] = [], flatMasks: string[] = [];
  const contentRows = [Math.floor(content.y * GRID.rows), Math.ceil((content.y + content.h) * GRID.rows)];
  frames.forEach((frame, index) => {
    const prev = index ? frames[index - 1] : null;
    let text = '', flat = 0, counted = 0; const bits: number[] = [];
    for (let r = 0; r < GRID.rows; r++) for (let c = 0; c < GRID.cols; c++) {
      let s = 0, ss = 0, d = 0;
      for (let y = r * ch; y < r * ch + ch; y++) for (let x = c * cw; x < c * cw + cw; x++) {const i = y * SMALL.width + x, v = frame[i]; s += v; ss += v * v; if (prev) d += Math.abs(v - prev[i]);}
      const n = cw * ch, m = s / n, isFlat = Math.sqrt(Math.max(0, ss / n - m * m)) < 2.5;
      bits.push(isFlat ? 1 : 0);
      if (r >= contentRows[0] && r < contentRows[1]) {counted++; if (isFlat) flat++;}
      text += Math.min(15, Math.floor(d / n / 2)).toString(16);
    }
    samples.push(text);
    let mask = ''; for (let i = 0; i < bits.length; i += 4) mask += ((bits[i] << 3) | ((bits[i + 1] ?? 0) << 2) | ((bits[i + 2] ?? 0) << 1) | (bits[i + 3] ?? 0)).toString(16); flatMasks.push(mask);
    if (counted && flat / counted >= BLANK_FLAT_FRACTION) blank.push(index);
  });
  return {samples, blank, flat: flatMasks};
}

const cellsFor = (analysis: SourceVisualAnalysis, rect: Region) => {
  const {cols, rows} = analysis.grid, out: number[] = [];
  const c0 = Math.max(0, Math.floor(rect.x * cols)), c1 = Math.min(cols, Math.ceil((rect.x + rect.w) * cols)), r0 = Math.max(0, Math.floor(rect.y * rows)), r1 = Math.min(rows, Math.ceil((rect.y + rect.h) * rows));
  for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) out.push(r * cols + c);
  return out;
};
const changed = (sample: string, cell: number) => parseInt(sample[cell], 16) >= CELL_CHANGE_LEVEL;
export const isSceneChange = (analysis: SourceVisualAnalysis, index: number) => {const s = analysis.samples[index]; if (!s) return false; let n = 0; for (let i = 0; i < s.length; i++) if (changed(s, i)) n++; return n >= s.length * SCENE_CHANGE_FRACTION;};

/** Estimated source time of the first change under rect (its own cells or the whole scene) detected by a sample in (fromUs, toUs], or null.
 * The change happened between two samples; the midpoint is returned, which can precede fromUs (callers clamp to their own start). */
export function firstTargetChangeUs(analysis: SourceVisualAnalysis, rect: Region, fromUs: number, toUs: number): number | null {
  const cells = cellsFor(analysis, rect);
  const first = Math.floor(fromUs / analysis.sampleIntervalUs) + 1, last = Math.min(analysis.samples.length - 1, Math.floor(toUs / analysis.sampleIntervalUs));
  for (let index = first; index <= last; index++) {
    const s = analysis.samples[index], hit = cells.filter(cell => changed(s, cell)).length;
    if (isSceneChange(analysis, index) || (cells.length && hit >= Math.max(1, cells.length * TARGET_CHANGE_FRACTION))) return (index - 1) * analysis.sampleIntervalUs + analysis.sampleIntervalUs / 2;
  }
  return null;
}
/** True when at least EMPTY_TARGET_FRACTION of the detail cells under rect show no structure at timeUs: the overlay would point at empty space. */
export function targetIsEmpty(analysis: SourceVisualAnalysis, rect: Region, timeUs: number) {
  const mask = analysis.flat?.[Math.min(analysis.flat.length - 1, Math.max(0, Math.round(timeUs / analysis.sampleIntervalUs)))], grid = analysis.detailGrid;
  if (!mask || !grid) return false;
  const cells: number[] = [], c0 = Math.max(0, Math.floor(rect.x * grid.cols)), c1 = Math.min(grid.cols, Math.ceil((rect.x + rect.w) * grid.cols)), r0 = Math.max(0, Math.floor(rect.y * grid.rows)), r1 = Math.min(grid.rows, Math.ceil((rect.y + rect.h) * grid.rows));
  for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) cells.push(r * grid.cols + c);
  return cells.length > 0 && cells.filter(cell => (parseInt(mask[cell >> 2], 16) >> (3 - (cell & 3))) & 1).length >= cells.length * EMPTY_TARGET_FRACTION;
}
/** Runs of at least minUs in which no grid cell changes at all (typing and small UI changes break a run): candidates to trim or speed up. */
export function staticIntervalsUs(analysis: SourceVisualAnalysis, minUs = 3_000_000, tolerantCells = 0): {startUs: number; endUs: number}[] {
  const out: {startUs: number; endUs: number}[] = []; let start: number | null = null;
  const quiet = (s: string) => {let n = 0; for (let i = 0; i < s.length; i++) if (changed(s, i) && ++n > tolerantCells) return false; return true;};
  analysis.samples.forEach((sample, index) => {const t = index * analysis.sampleIntervalUs; if (index > 0 && quiet(sample)) {if (start === null) start = t - analysis.sampleIntervalUs;} else {if (start !== null && t - analysis.sampleIntervalUs - start >= minUs) out.push({startUs: start, endUs: t - analysis.sampleIntervalUs}); start = null;}});
  const end = (analysis.samples.length - 1) * analysis.sampleIntervalUs; if (start !== null && end - start >= minUs) out.push({startUs: start, endUs: end});
  if (!tolerantCells) return out;
  // A loading spinner, a blinking caret or a moving pointer changes a cell or two while nothing
  // else happens. Such a stretch is still waiting, unless something lasting appeared (typed text, a new element): then only
  // its fully unchanged parts count.
  const strict = staticIntervalsUs(analysis, minUs, 0), at = (us: number) => analysis.flat?.[Math.min(analysis.flat.length - 1, Math.max(0, Math.round(us / analysis.sampleIntervalUs)))];
  const lasting = (r: {startUs: number; endUs: number}) => {const a = at(r.startUs), b = at(r.endUs); if (!a || !b) return true; let n = 0; for (let i = 0; i < a.length; i++) {let x = parseInt(a[i], 16) ^ parseInt(b[i], 16); while (x) {n += x & 1; x >>= 1;}} return n > 3;};
  return out.flatMap(r => lasting(r) ? strict.filter(s => s.startUs >= r.startUs && s.endUs <= r.endUs) : [r]);
}
const detailCells = (analysis: SourceVisualAnalysis, rect: Region) => {const grid = analysis.detailGrid, out: number[] = []; if (!grid) return out; const c0 = Math.max(0, Math.floor(rect.x * grid.cols)), c1 = Math.min(grid.cols, Math.ceil((rect.x + rect.w) * grid.cols)), r0 = Math.max(0, Math.floor(rect.y * grid.rows)), r1 = Math.min(grid.rows, Math.ceil((rect.y + rect.h) * grid.rows)); for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) out.push(r * grid.cols + c); return out;};
const flatBit = (mask: string, cell: number) => (parseInt(mask[cell >> 2], 16) >> (3 - (cell & 3))) & 1;
/** Fraction of the target's detail cells whose empty/structured state differs between two times: small targets (an opened
 * dropdown, a toast) change within one coarse cell, so this catches what the 16×9 change grid cannot. */
export function detailChangeFraction(analysis: SourceVisualAnalysis, rect: Region, fromUs: number, toUs: number) {
  const index = (t: number) => Math.min(analysis.flat.length - 1, Math.max(0, Math.round(t / analysis.sampleIntervalUs)));
  const a = analysis.flat?.[index(fromUs)], b = analysis.flat?.[index(toUs)], cells = detailCells(analysis, rect);
  if (!a || !b || !cells.length) return 0;
  return cells.filter(cell => flatBit(a, cell) !== flatBit(b, cell)).length / cells.length;
}
export const DETAIL_CHANGE_FRACTION = 0.5;
export const sceneChangeTimesUs = (analysis: SourceVisualAnalysis) => analysis.samples.map((_, i) => i).filter(i => isSceneChange(analysis, i)).map(i => i * analysis.sampleIntervalUs);
/** Merged blank intervals in source microseconds. */
export function blankIntervalsUs(analysis: SourceVisualAnalysis) {
  const out: {startUs: number; endUs: number}[] = [];
  for (const index of analysis.blank) {const startUs = index * analysis.sampleIntervalUs, endUs = startUs + analysis.sampleIntervalUs, last = out.at(-1); if (last && last.endUs >= startUs) last.endUs = endUs; else out.push({startUs, endUs});}
  return out;
}
/** True when rect lies (mostly) outside the useful content, e.g. on the taskbar. */
export function outsideContent(rect: Region, content: Region) {
  const ix = Math.max(0, Math.min(rect.x + rect.w, content.x + content.w) - Math.max(rect.x, content.x)), iy = Math.max(0, Math.min(rect.y + rect.h, content.y + content.h) - Math.max(rect.y, content.y));
  return ix * iy < rect.w * rect.h * 0.5;
}
export function clampRegionToContent<T extends Region>(rect: T, content: Region): T {
  const x = Math.max(content.x, rect.x), y = Math.max(content.y, rect.y), r = Math.min(content.x + content.w, rect.x + rect.w), b = Math.min(content.y + content.h, rect.y + rect.h);
  return {...rect, x, y, w: Math.max(0.001, r - x), h: Math.max(0.001, b - y)};
}

function readFrames(ffmpeg: string, args: string[], frameBytes: number, signal?: AbortSignal): Promise<Uint8Array[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']}), frames: Uint8Array[] = [];
    let error = '';
    const abort = () => child.kill();
    signal?.addEventListener('abort', abort, {once: true});
    child.stdout.on('data', frameSplitter(frameBytes, frame => frames.push(frame)));
    child.stderr.on('data', (chunk: Buffer) => {error = (error + chunk.toString()).slice(-2000);});
    child.on('error', reject);
    child.on('close', code => {signal?.removeEventListener('abort', abort); if (signal?.aborted) reject(new Error('Visual analysis cancelled.')); else if (code !== 0) reject(new Error(`Visual analysis failed: ${error.trim().slice(-300)}`)); else resolve(frames);});
  });
}

/**
 * One decode for the three 2 fps gray sample streams (changes 160×90, detail 384×216, controls ≤960 wide): the frames are
 * scaled exactly as the separate passes scale them, padded to one height and placed side by side, then cut apart here.
 */
async function sharedSamples(ffmpeg: string, input: {path: string; width: number; height: number}, content: Region, signal?: AbortSignal): Promise<{small: Uint8Array[]; detail: Uint8Array[]; controls: ControlAnalysis}> {
  if (CONTROL_INTERVAL_US !== SAMPLE_INTERVAL_US) throw new Error('Control and change samples use different rates.');
  const scanner = controlScanner(input, content), parts = [SMALL, DETAIL, {width: scanner.W, height: scanner.H}], rowH = Math.max(...parts.map(p => p.height)), rowW = parts.reduce((n, p) => n + p.width, 0);
  const branch = (p: {width: number; height: number}, i: number) => `[v${i}]scale=${p.width}:${p.height}:flags=area,format=gray,pad=${p.width}:${rowH}[p${i}]`;
  const graph = `[0:v]fps=${1e6 / SAMPLE_INTERVAL_US},split=3[v0][v1][v2];${parts.map(branch).join(';')};[p0][p1][p2]hstack=inputs=3`;
  const small: Uint8Array[] = [], detail: Uint8Array[] = [];
  const cut = (row: Uint8Array, x0: number, p: {width: number; height: number}) => {const out = new Uint8Array(p.width * p.height); for (let y = 0; y < p.height; y++) out.set(row.subarray(y * rowW + x0, y * rowW + x0 + p.width), y * p.width); return out;};
  await new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', input.path, '-filter_complex', graph, '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'], {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    let error = '';
    const abort = () => child.kill(); signal?.addEventListener('abort', abort, {once: true});
    child.stdout.on('data', frameSplitter(rowW * rowH, row => {small.push(cut(row, 0, SMALL)); detail.push(cut(row, SMALL.width, DETAIL)); scanner.push(cut(row, SMALL.width + DETAIL.width, parts[2]));}));
    child.stderr.on('data', (chunk: Buffer) => {error = (error + chunk.toString()).slice(-2000);});
    child.on('error', reject);
    child.on('close', code => {signal?.removeEventListener('abort', abort); if (signal?.aborted) reject(new Error('Visual analysis cancelled.')); else if (code !== 0) reject(new Error(`Visual analysis failed: ${error.trim().slice(-300)}`)); else resolve();});
  });
  return {small, detail, controls: scanner.result()};
}

/** Bounded decodes: ≤ 16 full-height frames for the content region, one shared 2 fps pass for changes, detail and controls (separate passes as fallback), then the cleanup passes. */
export async function analyzeSourceVisual(ffmpeg: string, input: {path: string; sha256: string; width: number; height: number; durationUs: number}, signal?: AbortSignal): Promise<SourceVisualAnalysis> {
  const seconds = Math.max(1, input.durationUs / 1e6), stripWidth = Math.min(480, input.width), regionFrames = await readFrames(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', input.path, '-vf', `fps=${Math.min(1, 16 / seconds).toFixed(6)},scale=${stripWidth}:${input.height}:flags=area,format=gray`, '-frames:v', '16', '-f', 'rawvideo', 'pipe:1'], stripWidth * input.height, signal);
  const region = detectContentRegion(regionFrames, stripWidth, input.height);
  let small: Uint8Array[], detail: Uint8Array[], controls: ControlAnalysis | undefined;
  try {({small, detail, controls} = await sharedSamples(ffmpeg, input, region.content, signal));}
  catch (error) {
    if (signal?.aborted) throw error;
    // Separate decodes, as before the shared pass: the change and detail samples are required, control boxes optional.
    small = await readFrames(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', input.path, '-vf', `fps=${1e6 / SAMPLE_INTERVAL_US},scale=${SMALL.width}:${SMALL.height}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'], SMALL.width * SMALL.height, signal);
    detail = await readFrames(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', input.path, '-vf', `fps=${1e6 / SAMPLE_INTERVAL_US},scale=${DETAIL.width}:${DETAIL.height}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'], DETAIL.width * DETAIL.height, signal);
    try {controls = await analyzeControls(ffmpeg, input, region.content, signal);} catch (inner) {if (signal?.aborted) throw inner; /* Highlights then fall back to the coarse grid. */}
  }
  const {samples, blank} = analyzeChanges(small, region.content);
  const flat = analyzeDetail(detail);
  let cleanup: CleanupAnalysis | undefined;
  try {cleanup = await analyzeCleanup(ffmpeg, input, region.content, signal);} catch (error) {if (signal?.aborted) throw error; /* The picture is then shown as recorded. */}
  return {version: VISUAL_ANALYSIS_VERSION, sourceSha256: input.sha256, width: input.width, height: input.height, content: region.content, chrome: {topPx: region.topPx, bottomPx: region.bottomPx}, sampleIntervalUs: SAMPLE_INTERVAL_US, grid: {...GRID}, samples, blank, flat, detailGrid: {...DETAIL_GRID}, ...(controls ? {controls} : {}), ...(cleanup ? {cleanup} : {})};
}
