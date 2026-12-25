import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {deflateSync} from 'node:zlib';
import type {Region} from './visual-analysis.js';
import {frameSplitter} from './frames.js';

/**
 * Screen cleanup: things that are not part of the product page are
 * removed without blur and without cropping the page:
 * - CAPTURE_TOOL: the recorder extension's own floating strip (#b42318 recording/interrupted, #5c4a16 paused) and its shadow;
 * - ERROR_BANNER: a light-red application error banner (e.g. "Failed to fetch backtest runs");
 * - BROWSER_POPUP: a dark browser menu hanging from the toolbar over the page (Chrome's extensions menu) and its shadow.
 * Each detection gets a still patch for its moment: the same area from the nearest frame where it is absent and the
 * surrounding pixels match exactly (CLEAN_FRAME), or the page background continued across it when the rows above and below
 * agree (RECONSTRUCTED). A patch is only made when its seam check passes; otherwise the area is reported as unresolved and
 * left untouched (never a damaged or guessed patch). Deterministic, local, no provider call.
 */
export const CLEANUP_VERSION = 1;
export const CLEANUP_INTERVAL_US = 250_000;
export type CleanupKind = 'CAPTURE_TOOL' | 'ERROR_BANNER' | 'BROWSER_POPUP';
export interface CleanupPatch {
  kind: CleanupKind; startUs: number; endUs: number;
  /** Source-normalized (full frame). */
  rect: Region; method: 'CLEAN_FRAME' | 'RECONSTRUCTED'; fromUs?: number;
  /** PNG data URI of exactly rect. */
  image: string; hash: string;
}
export interface CleanupAnalysis {version: typeof CLEANUP_VERSION; intervalUs: number; patches: CleanupPatch[]; unresolved: Array<{kind: CleanupKind; startUs: number; endUs: number; reason: string}>}

interface Box {x: number; y: number; w: number; h: number}
interface Detection {kind: CleanupKind; box: Box}
const THUMB = 4;
const MARGIN: Record<CleanupKind, {side: number; top: number; bottom: number}> = {CAPTURE_TOOL: {side: 30, top: 16, bottom: 28}, ERROR_BANNER: {side: 4, top: 4, bottom: 4}, BROWSER_POPUP: {side: 18, top: 0, bottom: 22}};
const near = (r: number, g: number, b: number, c: [number, number, number], d: number) => Math.abs(r - c[0]) <= d && Math.abs(g - c[1]) <= d && Math.abs(b - c[2]) <= d;
const MATCH: Record<CleanupKind, (r: number, g: number, b: number) => boolean> = {
  CAPTURE_TOOL: (r, g, b) => near(r, g, b, [0xb4, 0x23, 0x18], 34) || near(r, g, b, [0x5c, 0x4a, 0x16], 26),
  ERROR_BANNER: (r, g, b) => r >= 238 && g >= 200 && g <= 240 && b >= 200 && b <= 240 && r - g >= 10 && Math.abs(g - b) <= 14,
  BROWSER_POPUP: (r, g, b) => r < 52 && g < 52 && b < 56 && Math.max(r, g, b) - Math.min(r, g, b) < 14,
};
const SIZE: Record<CleanupKind, {minW: number; minH: number; maxH: number; fill: number}> = {CAPTURE_TOOL: {minW: 120, minH: 24, maxH: 140, fill: 0.4}, ERROR_BANNER: {minW: 200, minH: 18, maxH: 100, fill: 0.55}, BROWSER_POPUP: {minW: 180, minH: 120, maxH: 2000, fill: 0.55}};

/** Colour components on a half-resolution mask → boxes in crop pixels. */
function colorBoxes(rgb: Uint8Array, W: number, H: number, kind: CleanupKind): Box[] {
  const w = W >> 1, h = H >> 1, mask = new Uint8Array(w * h), match = MATCH[kind];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {const i = ((y * 2) * W + x * 2) * 3; if (match(rgb[i], rgb[i + 1], rgb[i + 2])) mask[y * w + x] = 1;}
  const seen = new Uint8Array(w * h), stack = new Int32Array(w * h), out: Box[] = [], s = SIZE[kind];
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || seen[start]) continue;
    let top = 0, n = 0, x0 = w, x1 = 0, y0 = h, y1 = 0; stack[top++] = start; seen[start] = 1;
    while (top) {
      const i = stack[--top], x = i % w, y = (i - x) / w; n++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      // 8-neighbourhood with a one-pixel bridge: text and buttons inside a filled strip do not split it.
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) {const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue; const j = yy * w + xx; if (mask[j] && !seen[j]) {seen[j] = 1; stack[top++] = j;}}
    }
    const bw = (x1 - x0 + 1) * 2, bh = (y1 - y0 + 1) * 2;
    if (bw < s.minW || bh < s.minH || bh > s.maxH || n / ((x1 - x0 + 1) * (y1 - y0 + 1)) < s.fill) continue;
    if (kind === 'BROWSER_POPUP' && y0 * 2 > 3) continue; // hangs from the browser toolbar: touches the top of the page area
    out.push({x: x0 * 2, y: y0 * 2, w: bw, h: bh});
  }
  return out;
}
export function detectCleanup(rgb: Uint8Array, W: number, H: number): Detection[] {
  const out: Detection[] = [];
  for (const kind of ['CAPTURE_TOOL', 'ERROR_BANNER', 'BROWSER_POPUP'] as const) for (const b of colorBoxes(rgb, W, H, kind)) {
    const m = MARGIN[kind], x = Math.max(0, b.x - m.side), y = Math.max(0, b.y - m.top);
    // Within a few pixels of the page edge the box reaches it, so no sliver of the overlay's border or shadow is left.
    const right = b.x + b.w + m.side >= W - 8 ? W : Math.min(W, b.x + b.w + m.side), bottom = b.y + b.h + m.bottom >= H - 8 ? H : Math.min(H, b.y + b.h + m.bottom);
    out.push({kind, box: {x, y, w: right - x, h: bottom - y}});
  }
  return out;
}

const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** Ring (3 thumb pixels around the box) and interior agreement between two luma thumbnails. */
function ringDiff(a: Uint8Array, b: Uint8Array, tw: number, th: number, box: Box) {
  const x0 = Math.floor(box.x / THUMB) - 1, y0 = Math.floor(box.y / THUMB) - 1, x1 = Math.ceil((box.x + box.w) / THUMB), y1 = Math.ceil((box.y + box.h) / THUMB);
  let n = 0, sum = 0, big = 0;
  for (let y = y0 - 3; y <= y1 + 3; y++) for (let x = x0 - 3; x <= x1 + 3; x++) {
    if (x < 0 || y < 0 || x >= tw || y >= th || (x >= x0 && x <= x1 && y >= y0 && y <= y1)) continue;
    const d = Math.abs(a[y * tw + x] - b[y * tw + x]); n++; sum += d; if (d > 12) big++;
  }
  return n < 12 ? null : {mean: sum / n, big: big / n};
}

function streamFrames(ffmpeg: string, path: string, vf: string, bytes: number, onFrame: (frame: Uint8Array, index: number) => void, signal?: AbortSignal): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', path, '-vf', vf, '-f', 'rawvideo', 'pipe:1'], {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    let index = 0, error = '';
    const abort = () => child.kill(); signal?.addEventListener('abort', abort, {once: true});
    child.stdout.on('data', frameSplitter(bytes, frame => onFrame(frame, index++)));
    child.stderr.on('data', (chunk: Buffer) => {error = (error + chunk.toString()).slice(-2000);});
    child.on('error', reject);
    child.on('close', code => {signal?.removeEventListener('abort', abort); if (signal?.aborted) reject(new Error('Cleanup analysis cancelled.')); else if (code !== 0) reject(new Error(`Cleanup analysis failed: ${error.trim().slice(-300)}`)); else resolve(index);});
  });
}

const CRC = (() => {const t = new Int32Array(256); for (let n = 0; n < 256; n++) {let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c;} return t;})();
const crc32 = (buf: Buffer) => {let c = -1; for (const byte of buf) c = CRC[(c ^ byte) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0;};
export function encodePng(rgb: Uint8Array, w: number, h: number): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {raw[y * (w * 3 + 1)] = 0; Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1);}
  const chunk = (type: string, data: Buffer) => {const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type, 'ascii'), data]), crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]);};
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, {level: 9})), chunk('IEND', Buffer.alloc(0))]);
}
const crop = (rgb: Uint8Array, W: number, box: Box) => {const out = new Uint8Array(box.w * box.h * 3); for (let y = 0; y < box.h; y++) out.set(rgb.subarray(((box.y + y) * W + box.x) * 3, ((box.y + y) * W + box.x + box.w) * 3), y * box.w * 3); return out;};
/** The page continued across the box: each column repeats the row just above it, accepted only when the row just below
 * agrees (a flat card or page background, vertical stripes). Otherwise the same from the left/right columns. */
function reconstruct(rgb: Uint8Array, W: number, H: number, box: Box): Uint8Array | null {
  const px = (x: number, y: number) => (y * W + x) * 3, agree = (pairs: Array<[number, number]>) => {let sum = 0, big = 0; for (const [a, b] of pairs) {const d = Math.abs(rgb[a] - rgb[b]) + Math.abs(rgb[a + 1] - rgb[b + 1]) + Math.abs(rgb[a + 2] - rgb[b + 2]); sum += d; if (d > 30) big++;} return pairs.length > 0 && sum / pairs.length <= 9 && big / pairs.length <= 0.01;};
  const above = box.y - 2, below = box.y + box.h + 1, left = box.x - 2, right = box.x + box.w + 1, out = new Uint8Array(box.w * box.h * 3);
  if (above >= 0 && below < H) {
    const pairs: Array<[number, number]> = []; for (let x = box.x; x < box.x + box.w; x++) pairs.push([px(x, above), px(x, below)]);
    if (agree(pairs)) {for (let y = 0; y < box.h; y++) for (let x = 0; x < box.w; x++) {const t = y / Math.max(1, box.h - 1), a = px(box.x + x, above), b = px(box.x + x, below), o = (y * box.w + x) * 3; for (let c = 0; c < 3; c++) out[o + c] = Math.round(rgb[a + c] * (1 - t) + rgb[b + c] * t);} return out;}
  }
  if (left >= 0 && right < W) {
    const pairs: Array<[number, number]> = []; for (let y = box.y; y < box.y + box.h; y++) pairs.push([px(left, y), px(right, y)]);
    if (agree(pairs)) {for (let y = 0; y < box.h; y++) for (let x = 0; x < box.w; x++) {const t = x / Math.max(1, box.w - 1), a = px(left, box.y + y), b = px(right, box.y + y), o = (y * box.w + x) * 3; for (let c = 0; c < 3; c++) out[o + c] = Math.round(rgb[a + c] * (1 - t) + rgb[b + c] * t);} return out;}
  }
  return null;
}

/**
 * Three bounded decode passes at 4 fps over the page area only: detect (and keep quarter-size luma thumbnails for the seam
 * checks), choose a patch source per detection, then copy the exact pixels and encode small PNG patches.
 */
export async function analyzeCleanup(ffmpeg: string, input: {path: string; width: number; height: number}, content: Region, signal?: AbortSignal): Promise<CleanupAnalysis> {
  const even = (v: number) => Math.max(2, Math.floor(v / 2) * 2);
  const cx = even(content.x * input.width), cy = even(content.y * input.height), W = even(Math.min(input.width - cx, content.w * input.width)), H = even(Math.min(input.height - cy, content.h * input.height));
  const tw = Math.floor(W / THUMB), th = Math.floor(H / THUMB), fps = 1e6 / CLEANUP_INTERVAL_US, vf = `fps=${fps},crop=${W}:${H}:${cx}:${cy},format=rgb24`;
  const detections: Detection[][] = [], thumbs: Uint8Array[] = [];
  await streamFrames(ffmpeg, input.path, vf, W * H * 3, (rgb, index) => {
    detections[index] = detectCleanup(rgb, W, H);
    const t = new Uint8Array(tw * th); for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {let s = 0; for (let dy = 0; dy < THUMB; dy += 2) for (let dx = 0; dx < THUMB; dx += 2) {const i = ((y * THUMB + dy) * W + x * THUMB + dx) * 3; s += rgb[i] * 0.299 + rgb[i + 1] * 0.587 + rgb[i + 2] * 0.114;} t[y * tw + x] = Math.round(s / 4);} thumbs[index] = t;
  }, signal);
  const count = detections.length;
  // A one-sample miss inside a run (motion, a partial repaint) is filled from its neighbours.
  for (let i = 1; i + 1 < count; i++) for (const d of detections[i - 1]) if (!detections[i].some(o => o.kind === d.kind && overlaps(o.box, d.box)) && detections[i + 1].some(o => o.kind === d.kind && overlaps(o.box, d.box))) detections[i].push({...d});
  // A clean source frame is clear of the overlay for ±0.75 s: menus and strips fade in and out, and a faint one is not detected.
  const blocked = (j: number, box: Box) => {for (let k = Math.max(0, j - 3); k <= Math.min(count - 1, j + 3); k++) if (detections[k].some(d => overlaps(d.box, box))) return true; return false;};
  interface Plan {index: number; det: Detection; from: number | null}
  const plans: Plan[] = [];
  const lastSource = new Map<string, number>();
  for (let i = 0; i < count; i++) for (const det of detections[i]) {
    const key = `${det.kind}:${Math.round(det.box.x / 40)}:${Math.round(det.box.y / 40)}`, ok = (j: number) => {if (j < 0 || j >= count || j === i || blocked(j, det.box)) return false; const r = ringDiff(thumbs[i], thumbs[j], tw, th, det.box); return !!r && r.mean <= 2.5 && r.big <= 0.03;};
    let from: number | null = null; const previous = lastSource.get(key);
    if (previous !== undefined && ok(previous)) from = previous;
    for (let d = 1; d <= 160 && from === null; d++) {if (ok(i - d)) from = i - d; else if (ok(i + d)) from = i + d;}
    if (from !== null) lastSource.set(key, from);
    plans.push({index: i, det, from});
  }
  // Pixels: the clean source area and the detection frame's own surroundings (for reconstruction).
  const want = new Map<number, Array<{plan: Plan; role: 'from' | 'self'}>>();
  for (const plan of plans) {(want.get(plan.index) ?? want.set(plan.index, []).get(plan.index)!).push({plan, role: 'self'}); if (plan.from !== null) (want.get(plan.from) ?? want.set(plan.from, []).get(plan.from)!).push({plan, role: 'from'});}
  // A recorder strip that stays on screen while the page scrolls rarely has one clean frame with identical surroundings. Its
  // area is rebuilt column by column instead: fixed page pixels (a support button, the page background) from the median of
  // the frames where the strip is absent, else the background continued from just above when that column is plain.
  const BAND = 14, captures = plans.filter(p => p.det.kind === 'CAPTURE_TOOL' && p.from === null);
  const union = captures.length ? (() => {const x0 = Math.max(0, Math.min(...captures.map(p => p.det.box.x)) - 3), y0 = Math.max(0, Math.min(...captures.map(p => p.det.box.y)) - BAND), x1 = Math.max(...captures.map(p => p.det.box.x + p.det.box.w)), y1 = Math.max(...captures.map(p => p.det.box.y + p.det.box.h)); return {x: x0, y: y0, w: x1 - x0, h: y1 - y0};})() : null;
  const cleanIndexes = union ? detections.map((list, i) => list.some(d => overlaps(d.box, union)) ? -1 : i).filter(i => i >= 0) : [];
  const staticPick = new Set(cleanIndexes.filter((_, k) => k % Math.max(1, Math.floor(cleanIndexes.length / 48)) === 0).slice(0, 48));
  const staticCrops: Uint8Array[] = [], selfBands = new Map<Plan, Uint8Array>();
  const cleanPixels = new Map<Plan, Uint8Array>(), rebuilt = new Map<Plan, Uint8Array | null>();
  await streamFrames(ffmpeg, input.path, vf, W * H * 3, (rgb, index) => {
    for (const {plan, role} of want.get(index) ?? []) {
      if (role === 'from') cleanPixels.set(plan, crop(rgb, W, plan.det.box));
      else {rebuilt.set(plan, reconstruct(rgb, W, H, plan.det.box)); if (union && captures.includes(plan)) selfBands.set(plan, crop(rgb, W, union));}
    }
    if (union && staticPick.has(index)) staticCrops.push(crop(rgb, W, union));
  }, signal);
  const composite = (plan: Plan): Uint8Array | null => {
    if (!union || staticCrops.length < 3) return null;
    const self = selfBands.get(plan); if (!self) return null;
    const box = plan.det.box, out = new Uint8Array(box.w * box.h * 3), U = union.w, at = (x: number, y: number) => ((y - union.y) * U + (x - union.x)) * 3;
    const median = (x: number, y: number, c: number) => {const v = staticCrops.map(s => s[at(x, y) + c]).sort((a, b) => a - b); return {m: v[v.length >> 1], spread: v[Math.floor(v.length * 0.85)] - v[Math.floor(v.length * 0.15)]};};
    const top = Math.max(union.y, box.y - BAND);
    const failed: number[] = [], columns: Array<{static: number[] | null; loose: number[] | null}> = [];
    for (let x = box.x; x < box.x + box.w; x++) {
      // Static: every pixel of this column is the same in the clean frames (a fixed button, the page background), and this
      // frame agrees with them just above the box. A few unsteady pixels (video noise on an anti-aliased edge) are tolerated.
      let unsteady = 0, agree = 0, n = 0;
      const column: number[] = [];
      for (let y = top; y < box.y + box.h; y++) {let bad = false; for (let c = 0; c < 3; c++) {const {m, spread} = median(x, y, c); if (spread > 8) bad = true; column.push(m); if (y < box.y) {n++; agree += Math.abs(self[at(x, y) + c] - m);}} if (bad) unsteady++;}
      const rows = box.y + box.h - top, fits = n > 0 && agree / n <= 4;
      columns.push({static: fits && unsteady <= rows * 0.12 ? column : null, loose: fits && unsteady <= rows * 0.6 ? column : null});
    }
    // A column between two static neighbours belongs to the same fixed element (the support button), not to the background.
    for (let i = 0; i < columns.length; i++) if (!columns[i].static && columns[i].loose && columns.slice(Math.max(0, i - 3), i).some(c => c.static) && columns.slice(i + 1, i + 4).some(c => c.static)) columns[i].static = columns[i].loose;
    // The page's own vertical colour profile next to the box (a step or fade below the cards), carried into continued columns.
    const edge = box.x - 2, profile = new Array<number>(box.h * 3).fill(0);
    if (edge >= union.x) {let smooth = true; for (let y = box.y; y < box.y + box.h; y++) for (let c = 0; c < 3; c++) {const d = self[at(edge, y) + c] - self[at(edge, box.y - 2) + c]; if (Math.abs(d) > 14) smooth = false; profile[(y - box.y) * 3 + c] = d;} if (!smooth) profile.fill(0);}
    for (let x = box.x; x < box.x + box.w; x++) {
      const column = columns[x - box.x].static;
      if (column) {for (let y = box.y; y < box.y + box.h; y++) for (let c = 0; c < 3; c++) out[((y - box.y) * box.w + (x - box.x)) * 3 + c] = column[(y - top) * 3 + c]; continue;}
      // Plain: the last rows above the box are the same colour (a page background, vertical stripes); continue it downwards.
      let plain = box.y - 4 >= union.y; for (let y = box.y - 4; y < box.y - 1 && plain; y++) for (let c = 0; c < 3; c++) if (Math.abs(self[at(x, y) + c] - self[at(x, box.y - 2) + c]) > 5) {plain = false; break;}
      if (!plain) {failed.push(x); continue;}
      for (let y = box.y; y < box.y + box.h; y++) for (let c = 0; c < 3; c++) out[((y - box.y) * box.w + (x - box.x)) * 3 + c] = Math.max(0, Math.min(255, self[at(x, box.y - 2) + c] + profile[(y - box.y) * 3 + c]));
    }
    // A few unresolved columns (an anti-aliased edge) take their nearest resolved neighbour; more than that is not a clean repair.
    if (failed.length > box.w * 0.06) return null;
    const bad = new Set(failed);
    for (const x of failed) {let from = -1; for (let d = 1; d <= 8 && from < 0; d++) {if (x - d >= box.x && !bad.has(x - d)) from = x - d; else if (x + d < box.x + box.w && !bad.has(x + d)) from = x + d;} if (from < 0) return null; for (let y = 0; y < box.h; y++) for (let c = 0; c < 3; c++) out[(y * box.w + (x - box.x)) * 3 + c] = out[(y * box.w + (from - box.x)) * 3 + c];}
    return out;
  };
  const patches: CleanupPatch[] = [], unresolved: CleanupAnalysis['unresolved'] = [], pixels = new Map<string, Uint8Array>();
  const norm = (box: Box): Region => ({x: (cx + box.x) / input.width, y: (cy + box.y) / input.height, w: box.w / input.width, h: box.h / input.height});
  const similar = (a: Uint8Array, b: Uint8Array) => {if (a.length !== b.length) return false; let sum = 0; for (let i = 0; i < a.length; i += 3) sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]); return sum / (a.length / 3) <= 6;};
  for (const plan of plans) {
    const clean = cleanPixels.get(plan), rebuild = rebuilt.get(plan) ?? null, kind = plan.det.kind;
    // An error banner sits inside a card: continuing the card is the faithful repair; overlays prefer the real page from a
    // clean frame. A browser menu is only removed where the page is seen without it (a dark area that never goes away is page content).
    const built = kind === 'CAPTURE_TOOL' && !clean ? (rebuild ?? composite(plan)) : null;
    const pick = kind === 'ERROR_BANNER' ? (rebuild ? {px: rebuild, method: 'RECONSTRUCTED' as const} : clean ? {px: clean, method: 'CLEAN_FRAME' as const} : null)
      : clean ? {px: clean, method: 'CLEAN_FRAME' as const} : built ? {px: built, method: 'RECONSTRUCTED' as const} : null;
    const t = plan.index * CLEANUP_INTERVAL_US, startUs = Math.max(0, t - CLEANUP_INTERVAL_US / 2), endUs = t + CLEANUP_INTERVAL_US / 2;
    if (!pick) {const last = unresolved.findLast(u => u.kind === kind); if (last && last.endUs >= startUs) last.endUs = endUs; else unresolved.push({kind, startUs, endUs, reason: 'No clean frame with matching surroundings and no seamless background to continue; left unchanged.'}); continue;}
    const rect = norm(plan.det.box), box = JSON.stringify(plan.det.box);
    // Consecutive patches of the same place whose pixels agree (video noise only) are one patch: no flicker between them.
    const previous = patches.findLast(p => p.kind === kind && p.endUs >= startUs - 1 && JSON.stringify(p.rect) === JSON.stringify(rect));
    if (previous && similar(pixels.get(previous.hash)!, pick.px)) {previous.endUs = endUs; continue;}
    const hash = createHash('sha256').update(pick.px).update(box).digest('hex');
    pixels.set(hash, pick.px);
    patches.push({kind, startUs, endUs, rect, method: pick.method, ...(pick.method === 'CLEAN_FRAME' ? {fromUs: plan.from! * CLEANUP_INTERVAL_US} : {}), image: `data:image/png;base64,${encodePng(pick.px, plan.det.box.w, plan.det.box.h).toString('base64')}`, hash});
  }
  // Run edges: the overlay can appear between two samples; extend each run by a quarter interval.
  for (const p of patches) {p.startUs = Math.max(0, p.startUs - CLEANUP_INTERVAL_US / 4); p.endUs += CLEANUP_INTERVAL_US / 4;}
  return {version: CLEANUP_VERSION, intervalUs: CLEANUP_INTERVAL_US, patches: patches.slice(0, 2000), unresolved: unresolved.slice(0, 200)};
}
