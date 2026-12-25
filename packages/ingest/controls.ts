import {spawn} from 'node:child_process';
import type {Region} from './visual-analysis.js';
import {frameSplitter} from './frames.js';

/**
 * Control boundaries: the 16×9 change grid only says "something changed around here", so highlights
 * drawn from it covered half a field or unrelated areas. This pass finds the actual on-screen boxes once per source hash:
 * one mid-resolution gray frame per second → edge map → short dilation (letters join into words, a border into one ring)
 * → connected components. Each component keeps its bounding box, how much of it is a closed straight outline ("ring":
 * fields, buttons, cards, charts) and how much of it changed since the previous second. No provider call, deterministic.
 */
export const CONTROL_INTERVAL_US = 500_000;
const WIDTH = 960, EDGE = 16, DILATE_X = 3, DILATE_Y = 1, MAX_BOXES = 90, Q = 4095;
export interface ControlBox {x: number; y: number; w: number; h: number; /** 0–1: straight closed outline coverage. */ ring: number; /** 0–1: pixels changed since the previous second. */ change: number}
export interface ControlAnalysis {width: number; height: number; intervalUs: number; /** One encoded box list per second (14 hex characters per box). */ frames: string[]}
/** A box whose outline is at least this closed is a control, card or chart frame rather than loose text. */
export const RING_BOX = 0.8;

const hex = (value: number, digits: number) => Math.max(0, Math.min(16 ** digits - 1, Math.round(value))).toString(16).padStart(digits, '0');
export function encodeBoxes(boxes: ControlBox[]) {return boxes.map(b => hex(b.x * Q, 3) + hex(b.y * Q, 3) + hex(b.w * Q, 3) + hex(b.h * Q, 3) + hex(b.ring * 15, 1) + hex(b.change * 15, 1)).join('');}
export function decodeBoxes(text: string): ControlBox[] {
  const out: ControlBox[] = [];
  for (let i = 0; i + 14 <= text.length; i += 14) {const n = (a: number, l: number) => parseInt(text.slice(i + a, i + a + l), 16); out.push({x: n(0, 3) / Q, y: n(3, 3) / Q, w: n(6, 3) / Q, h: n(9, 3) / Q, ring: n(12, 1) / 15, change: n(13, 1) / 15});}
  return out;
}

/** One gray frame → boxes (normalized to the full frame). prev: the frame one second earlier, for the change level. */
export function detectBoxes(frame: Uint8Array, prev: Uint8Array | null, W: number, H: number, content: Region): ControlBox[] {
  const y0 = Math.max(0, Math.floor(content.y * H)), y1 = Math.min(H - 1, Math.ceil((content.y + content.h) * H));
  const edge = new Uint8Array(W * H);
  for (let y = y0; y < y1; y++) for (let x = 0; x < W - 1; x++) {const i = y * W + x, v = frame[i]; if (Math.abs(frame[i + 1] - v) >= EDGE || Math.abs(frame[i + W] - v) >= EDGE) edge[i] = 1;}
  // Dilation with running counts: horizontal ±DILATE_X, then vertical ±DILATE_Y.
  const horizontal = new Uint8Array(W * H), mask = new Uint8Array(W * H);
  for (let y = y0; y < y1; y++) {let count = 0; const row = y * W; for (let x = 0; x < DILATE_X && x < W; x++) count += edge[row + x]; for (let x = 0; x < W; x++) {if (x + DILATE_X < W) count += edge[row + x + DILATE_X]; if (x - DILATE_X - 1 >= 0) count -= edge[row + x - DILATE_X - 1]; horizontal[row + x] = count > 0 ? 1 : 0;}}
  for (let x = 0; x < W; x++) for (let y = y0; y < y1; y++) {let on = 0; for (let d = -DILATE_Y; d <= DILATE_Y && !on; d++) {const yy = y + d; if (yy >= y0 && yy < y1) on = horizontal[yy * W + x];} mask[y * W + x] = on;}
  const label = new Int32Array(W * H), stack = new Int32Array(W * H), boxes: Array<ControlBox & {area: number}> = [];
  const areaLimit = W * (y1 - y0) * 0.5;
  let next = 0;
  for (let start = y0 * W; start < y1 * W; start++) {
    if (!mask[start] || label[start]) continue;
    next++; let top = 0, minX = W, maxX = 0, minY = H, maxY = 0; stack[top++] = start; label[start] = next;
    while (top) {
      const i = stack[--top], x = i % W, y = (i - x) / W;
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (x > 0 && mask[i - 1] && !label[i - 1]) {label[i - 1] = next; stack[top++] = i - 1;}
      if (x < W - 1 && mask[i + 1] && !label[i + 1]) {label[i + 1] = next; stack[top++] = i + 1;}
      if (y > y0 && mask[i - W] && !label[i - W]) {label[i - W] = next; stack[top++] = i - W;}
      if (y < y1 - 1 && mask[i + W] && !label[i + W]) {label[i + W] = next; stack[top++] = i + W;}
    }
    // Undo the dilation margin so the box follows the drawn edges.
    minX = Math.min(maxX, minX + DILATE_X); maxX = Math.max(minX, maxX - DILATE_X); minY = Math.min(maxY, minY + DILATE_Y); maxY = Math.max(minY, maxY - DILATE_Y);
    const bw = maxX - minX + 1, bh = maxY - minY + 1;
    if (bw < 10 || bh < 8 || bw * bh > areaLimit || bw > W * 0.96) continue;
    // Outline: the best straight row/column of edges near each side, as a fraction of that side.
    const rowCover = (from: number, to: number) => {let best = 0; for (let y = Math.max(y0, from); y <= Math.min(y1 - 1, to); y++) {let n = 0; for (let x = minX; x <= maxX; x++) n += edge[y * W + x] | (y > 0 ? edge[(y - 1) * W + x] : 0); best = Math.max(best, n);} return best / bw;};
    const colCover = (from: number, to: number) => {let best = 0; for (let x = Math.max(0, from); x <= Math.min(W - 1, to); x++) {let n = 0; for (let y = minY; y <= maxY; y++) n += edge[y * W + x] | (x > 0 ? edge[y * W + x - 1] : 0); best = Math.max(best, n);} return best / bh;};
    const ring = Math.min(1, (rowCover(minY - 1, minY + 2) + rowCover(maxY - 2, maxY + 1) + colCover(minX - 1, minX + 2) + colCover(maxX - 2, maxX + 1)) / 4);
    let change = 0;
    if (prev) {let n = 0, step = bw * bh > 40_000 ? 2 : 1, total = 0; for (let y = minY; y <= maxY; y += step) for (let x = minX; x <= maxX; x += step) {total++; if (Math.abs(frame[y * W + x] - prev[y * W + x]) > 16) n++;} change = total ? n / total : 0;}
    boxes.push({x: minX / W, y: minY / H, w: bw / W, h: bh / H, ring, change, area: bw * bh});
  }
  // Outlined elements nested inside panels (fields, buttons, table rows) touch their labels and merge into one component;
  // the rectangle pass finds them independently. A rectangle replaces a component covering the same area.
  const rects = detectRects(frame, W, H, y0, y1).map(r => {
    let change = 0; if (prev) {let n = 0, total = 0; const step = r.w * r.h > 40_000 ? 2 : 1; for (let y = r.y; y < r.y + r.h; y += step) for (let x = r.x; x < r.x + r.w; x += step) {total++; if (Math.abs(frame[y * W + x] - prev[y * W + x]) > 16) n++;} change = total ? n / total : 0;}
    return {x: r.x / W, y: r.y / H, w: r.w / W, h: r.h / H, ring: r.ring, change, area: r.w * r.h};
  });
  const merged = [...rects, ...boxes.filter(b => !rects.some(r => iou(r, b) >= 0.8))];
  return merged.sort((a, b) => Number(b.ring >= RING_BOX) - Number(a.ring >= RING_BOX) || b.area - a.area).slice(0, MAX_BOXES).map(({area: _area, ...box}) => box);
}

/** Rectangles from straight edges: a top and a bottom horizontal edge with the same extent (±3 px) and a vertical edge near
 * each end covering at least half the height (rounded corners shorten every side). Pixel coordinates. */
function detectRects(g: Uint8Array, W: number, H: number, y0: number, y1: number): Array<{x: number; y: number; w: number; h: number; ring: number}> {
  const MIN_W = 18, MIN_H = 10, MAX_H = Math.round(H * 0.6);
  // Straight runs are required, so a lower contrast than the component pass is safe: a light 1 px border on a 1080p source
  // keeps about half its contrast after the 960 px downscale.
  const T = 8, hEdge = (x: number, y: number) => Math.abs(g[(y + 1) * W + x] - g[y * W + x]) >= T, vEdge = (x: number, y: number) => x + 1 < W && Math.abs(g[y * W + x + 1] - g[y * W + x]) >= T;
  const runs: Array<{y: number; x0: number; x1: number}> = [];
  for (let y = y0; y < y1 - 1; y++) {let start = -1, gap = 0; for (let x = 0; x <= W; x++) {const on = x < W && hEdge(x, y); if (on) {if (start < 0) start = x; gap = 0;} else if (start >= 0 && ++gap > 1) {const end = x - gap; if (end - start + 1 >= MIN_W) runs.push({y, x0: start, x1: end}); start = -1; gap = 0;}}}
  if (runs.length > 6000) return []; // a noisy frame (photo, video): no reliable outlines
  const byStart = new Map<number, typeof runs>(); for (const r of runs) {const k = r.x0 >> 2; for (const key of [k - 1, k, k + 1]) {const list = byStart.get(key) ?? []; list.push(r); byStart.set(key, list);}}
  const side = (xFrom: number, xTo: number, top: number, bottom: number) => {let best = 0; for (let x = Math.max(0, xFrom); x <= Math.min(W - 2, xTo); x++) {let n = 0; for (let y = top + 1; y < bottom; y++) if (vEdge(x, y)) n++; if (n > best) {best = n; if (best >= bottom - top - 1) break;}} return best / Math.max(1, bottom - top - 1);};
  const out: Array<{x: number; y: number; w: number; h: number; ring: number}> = [];
  for (const a of runs) {
    let tried = 0;
    for (const b of byStart.get(a.x0 >> 2) ?? []) {
      if (b.y - a.y < MIN_H || b.y - a.y > MAX_H || Math.abs(b.x0 - a.x0) > 3 || Math.abs(b.x1 - a.x1) > 3 || tried > 8) continue;
      tried++;
      const r = Math.min(14, Math.round((b.y - a.y) / 2)), left = side(a.x0 - r - 2, a.x0 + 2, a.y, b.y), right = side(a.x1 - 2, a.x1 + r + 2, a.y, b.y);
      if (left < 0.5 || right < 0.5) continue;
      // Sides may sit a few pixels outside the straight part of the top edge (rounded corners).
      // The nearest qualifying column on each side (not the farthest: that can be a neighbouring field's border).
      let lx = a.x0, rx = a.x1; for (let x = a.x0 + 2; x >= a.x0 - r - 2 && x >= 0; x--) if (side(x, x, a.y, b.y) >= 0.5) {lx = x; break;} for (let x = a.x1 - 2; x <= a.x1 + r + 2 && x < W - 1; x++) if (side(x, x, a.y, b.y) >= 0.5) {rx = x; break;}
      const rect = {x: lx, y: a.y, w: rx - lx + 1, h: b.y - a.y + 1, ring: Math.min(1, (left + right) / 2 * 0.5 + 0.5)};
      if (rect.w * rect.h > W * (y1 - y0) * 0.5 || out.some(o => iou(o, rect) >= 0.85)) break;
      out.push(rect); break; // the nearest matching bottom edge closes this rectangle
    }
    if (out.length >= 120) break;
  }
  return out;
}

/** Frame size and per-frame box detection for one source; fed by analyzeControls or the shared analysis decode. */
export function controlScanner(input: {width: number; height: number}, content: Region) {
  const W = Math.min(WIDTH, input.width - (input.width % 2)), H = Math.max(2, Math.round(W * input.height / input.width / 2) * 2), frames: string[] = [];
  let prev: Uint8Array | null = null;
  return {W, H, push(frame: Uint8Array) {frames.push(encodeBoxes(detectBoxes(frame, prev, W, H, content))); prev = frame;}, result: (): ControlAnalysis => ({width: W, height: H, intervalUs: CONTROL_INTERVAL_US, frames})};
}

/** Streaming decode (one frame in memory at a time) → encoded boxes per second. */
export function analyzeControls(ffmpeg: string, input: {path: string; width: number; height: number}, content: Region, signal?: AbortSignal): Promise<ControlAnalysis> {
  const scanner = controlScanner(input, content), {W, H} = scanner;
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', input.path, '-vf', `fps=${1e6 / CONTROL_INTERVAL_US},scale=${W}:${H}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'], {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    let error = '';
    const abort = () => child.kill(); signal?.addEventListener('abort', abort, {once: true});
    child.stdout.on('data', frameSplitter(W * H, frame => scanner.push(frame)));
    child.stderr.on('data', (chunk: Buffer) => {error = (error + chunk.toString()).slice(-2000);});
    child.on('error', reject);
    child.on('close', code => {signal?.removeEventListener('abort', abort); if (signal?.aborted) reject(new Error('Control analysis cancelled.')); else if (code !== 0) reject(new Error(`Control analysis failed: ${error.trim().slice(-300)}`)); else resolve(scanner.result());});
  });
}

// ── queries ───────────────────────────────────────────────────────────────────────────────────────────────
type Rect = {x: number; y: number; w: number; h: number};
export const iou = (a: Rect, b: Rect) => {const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)), iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)), i = ix * iy; return i / (a.w * a.h + b.w * b.h - i || 1);};
const insideFraction = (a: Rect, b: Rect) => {const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)), iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)); return ix * iy / (a.w * a.h || 1);};
const frameIndex = (c: ControlAnalysis, timeUs: number) => Math.max(0, Math.min(c.frames.length - 1, Math.round(timeUs / c.intervalUs)));
export const boxesAt = (c: ControlAnalysis, timeUs: number) => decodeBoxes(c.frames[frameIndex(c, timeUs)] ?? '');
/** The same box (same place and size) in another second, or null. */
export const matchBox = (list: ControlBox[], box: Rect, minIou = 0.7) => {let best: ControlBox | null = null, score = minIou; for (const b of list) {const v = iou(b, box); if (v >= score) {score = v; best = b;}} return best;};
/** Consistent margin around a snapped control: about 8 px on a 1080p source, the same on every side. */
export function padRect(rect: Rect, aspect: number, px = 8 / 1920): Rect {const mx = px, my = px * aspect; const x = Math.max(0, rect.x - mx), y = Math.max(0, rect.y - my); return {x, y, w: Math.min(1 - x, rect.w + 2 * mx), h: Math.min(1 - y, rect.h + 2 * my)};}

export interface SnapResult {rect: Rect; confidence: number; ring: number; /** The box without its margin (for QA). */ box: Rect}
/**
 * Best control for a planned target during [fromUs, toUs): a box that lies inside the hint (a focus target, a grid cell),
 * preferring closed outlines, boxes that change around the action, boxes near the hint's centre and a size that suits the
 * effect. Returns null when nothing is convincing: callers must not draw a box on a guess.
 */
/**
 * Owner review #3: a field is explained with its label, a label with its value. A text box directly above (a label) joins
 * the box; when the box itself is text (a label or caption), the text or field directly below it (its value) joins too.
 * Only immediate neighbours (≤ 24 px on 1080p) that line up horizontally are joined, one each way.
 */
export function withLabel(list: ControlBox[], box: Rect): Rect {
  const overlapX = (a: Rect, b: Rect) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const aligned = (a: Rect, b: Rect) => overlapX(a, b) >= 0.5 * Math.min(a.w, b.w) || Math.abs(a.x - b.x) <= 0.008;
  const self = list.find(b => iou(b, box) >= 0.85), isText = !self || self.ring < RING_BOX;
  let r = {...box};
  const near = (gap: (c: ControlBox) => number) => list.filter(c => iou(c, box) < 0.85 && c.h <= 0.05 && c.w <= 0.5 && aligned(c, r) && gap(c) >= -0.003 && gap(c) <= 0.022).sort((a, b) => gap(a) - gap(b))[0];
  const above = near(c => r.y - (c.y + c.h));
  if (above && above.ring < RING_BOX) r = union(r, above);
  const below = isText ? near(c => c.y - (box.y + box.h)) : undefined;
  if (below) r = union(r, below);
  // A joined neighbour must not make the outline cut through another field (an open dropdown's
  // option joined the closed select above it, and the outline ran through that select's text).
  const cuts = r !== box && list.some(c => iou(c, box) < 0.85 && c !== above && c !== below && c.ring >= RING_BOX && (() => {const f = insideFraction(c, r); return f > 0.15 && f < 0.85;})());
  return !cuts && r.w <= 0.6 && r.h <= 0.22 ? r : box;
}
const union = (a: Rect, b: Rect): Rect => {const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y); return {x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y};};
export function snapToControl(c: ControlAnalysis, hint: Rect, fromUs: number, toUs: number, purpose: 'HIGHLIGHT' | 'CALLOUT' | 'ZOOM', aspect: number, options: {preferActive?: boolean; exact?: boolean} = {}): SnapResult | null {
  const list = boxesAt(c, fromUs), mx = hint.w * 0.1 + 0.01, my = hint.h * 0.1 + 0.01, wide = {x: hint.x - mx, y: hint.y - my, w: hint.w + 2 * mx, h: hint.h + 2 * my};
  const hintArea = hint.w * hint.h, cx = hint.x + hint.w / 2, cy = hint.y + hint.h / 2, diag = Math.hypot(wide.w, wide.h);
  // Change around the action: the same box in the seconds leading into and during the effect.
  const window: ControlBox[][] = []; for (let t = fromUs - 2 * c.intervalUs; t <= toUs; t += c.intervalUs) if (t >= 0) window.push(boxesAt(c, t));
  const scored: Array<{b: ControlBox; score: number; activity: number}> = [];
  for (const b of list) {
    const area = b.w * b.h;
    if (area < 0.0004 || insideFraction(b, wide) < 0.8) continue;
    // Owner review #1: an exact target (a panel, a field the Director chose) keeps its own boundary; a smaller outlined box
    // inside it (a notice, a neighbouring field) is never substituted for it.
    if (options.exact && iou(b, hint) < 0.6) continue;
    if (purpose !== 'ZOOM' && (b.w > 0.6 || b.h > 0.5)) continue;
    if (purpose === 'ZOOM' && area < 0.01) continue;
    const change = Math.max(b.change, ...window.map(frame => matchBox(frame, b)?.change ?? 0)), overlap = iou(b, hint);
    const ring = Math.min(1, b.ring / 0.85), activity = Math.min(1, change * 4), near = Math.max(0, 1 - Math.hypot(b.x + b.w / 2 - cx, b.y + b.h / 2 - cy) / (diag / 2)), size = Math.min(1, area / hintArea / (purpose === 'ZOOM' ? 0.35 : 0.08));
    let score = 0.3 * ring + 0.3 * activity + 0.2 * near + 0.2 * size;
    if (overlap >= 0.85) score = Math.max(score, 0.8);
    if (!(ring >= 0.7 || activity >= 0.25 || overlap >= 0.5)) continue;
    // An outline must stay on its element while it is explained. A box that is gone before half
    // of the effect (an open dropdown's option, a hover menu) would leave an empty frame or vanish at once; skip it.
    if (purpose !== 'ZOOM' && toUs - fromUs >= 1_000_000) {const gone = controlChangeUs(c, b, fromUs, toUs); if (gone !== null && gone - fromUs < (toUs - fromUs) * 0.5) continue;}
    scored.push({b, score, activity});
  }
  // Owner review #1: an approximate target (a grid cell, an activity area) means what is being worked on: when an element in
  // it changes around the action, an unchanging notice or label next to it is not chosen.
  const pool = options.preferActive && scored.some(s => s.activity >= 0.25) ? scored.filter(s => s.activity >= 0.25) : scored;
  const top = pool.sort((a, b) => b.score - a.score)[0];
  if (!top || top.score < 0.45) return null;
  const box = purpose === 'ZOOM' ? {x: top.b.x, y: top.b.y, w: top.b.w, h: top.b.h} : withLabel(list, top.b);
  return {rect: padRect(box, aspect), confidence: Math.round(top.score * 100) / 100, ring: top.b.ring, box};
}
/** First time in (fromUs, toUs] at which the box is no longer at the same place (scrolled, closed, page changed), or null. */
export function controlChangeUs(c: ControlAnalysis, box: Rect, fromUs: number, toUs: number): number | null {
  for (let i = frameIndex(c, fromUs) + 1; i <= frameIndex(c, toUs) && i < c.frames.length; i++) if (!matchBox(decodeBoxes(c.frames[i]), box, 0.6)) return Math.max(fromUs, (i - 0.5) * c.intervalUs);
  return null;
}
/** Boxes that appear at timeUs but were not on screen shortly before: how much new information a still screen shows. */
export function newInformation(c: ControlAnalysis, timeUs: number, beforeUs = 2_000_000) {
  const now = boxesAt(c, timeUs), before = boxesAt(c, Math.max(0, timeUs - beforeUs));
  return now.filter(b => b.w * b.h >= 0.0004 && !matchBox(before, b, 0.6)).length;
}
/** True when an on-screen box fills this (margin-padded) target at timeUs: the target is an exact control, still in place. */
export function targetPresent(c: ControlAnalysis, rect: Rect, timeUs: number) {
  const area = rect.w * rect.h;
  // A label + value target (withLabel) is made of several boxes: together they must fill it.
  const padded = {x: rect.x - 0.004, y: rect.y - 0.006, w: rect.w + 0.008, h: rect.h + 0.012}, inside = boxesAt(c, timeUs).filter(b => insideFraction(b, padded) >= 0.9);
  return inside.some(b => b.w * b.h >= area * 0.45) || inside.filter(b => b.w * b.h >= area * 0.08).reduce((n, b) => n + b.w * b.h, 0) >= area * 0.5;
}
