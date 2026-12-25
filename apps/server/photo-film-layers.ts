import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdir, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {AppError} from '../../packages/core/contracts.js';
import type {Store} from '../../packages/core/store.js';
import {commitFile, contained, run, tools} from '../../packages/core/media.js';
import type {Box} from '../../packages/photofilm/types.js';
import type {Subject} from './photo-film-plan.js';
import {assetPath, freshPhoto, savePhoto, type Photo} from './photo-film-store.js';

/**
 * Layer extraction: what lifts out of a picture, how exactly, how the
 * layers relate and how deep each sits.
 * - Screens: every detected element's edges are refined at the picture's full resolution (the detector works at 960 px), the
 *   elements form a containment tree (a pill inside a card inside a panel), and each element's depth grows with its nesting
 *   level — a child always floats above its parent.
 * - Real photographs: the Director names the subjects (a box, what it is, how near it is, what it stands on); each subject is
 *   cut out locally with a colour-model segmentation refined by an edge-aware random walk (seeds: the subject's centre and the
 *   area around its box), checked for a plausible size and a confident edge, and kept as an alpha mask. Depth combines the
 *   Director's near/far order with the measured sharpness of the subject (in-focus subjects sit nearer); a subject resting on
 *   another sits just above it. A subject whose mask is not confident is lifted as a plain card instead (reported).
 * No model weights are used: everything runs on this PC from the picture's own pixels.
 */
export function raw(ffmpeg: string, input: string, vf: string, bytes: number, pixFmt: string) {
  return new Promise<Buffer>((done, fail) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-v', 'error', '-i', input, '-frames:v', '1', '-vf', vf, '-f', 'rawvideo', '-pix_fmt', pixFmt, 'pipe:1'], {windowsHide: true}), parts: Buffer[] = [];
    child.stdout.on('data', c => parts.push(c)); child.on('error', fail);
    child.on('close', code => {const b = Buffer.concat(parts); code === 0 && b.length >= bytes ? done(b) : fail(new AppError('PHOTO_UNREADABLE', 'This image could not be read.'));});
  });
}
const round4 = (v: number) => Math.round(v * 10000) / 10000;

// ── Screens: detection ──────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Finds the real elements of an interface screenshot. Detector v3: the v2 passes (regions closed by
 * a border or a change of background, panels with their own fill, vivid hero widgets, a parent section for every small
 * pill) plus progress / equity bars (long thin vivid horizontal runs) and each element's measured corner radius, so a lifted
 * card keeps its real outline. Also the red (losing) figures on the screen, so wide views never feature them.
 */
/** v4: edges refined at full resolution and the layer tree (parents, depth by nesting). */
export const ELEMENTS_VERSION = 5;
/**
 * An element that holds two or more card-sized elements side by side (a group of cards, a grid
 * region) — never a hero, sibling or shelf card; its own cards are. Pure (works on the stored element boxes).
 */
export function isGroup(b: Box, els: Box[]): boolean {
  const a = b.w * b.h, kids = els.filter(o => o !== b && insideBox(o, b, 0.004) && o.w * o.h >= a * 0.12 && o.w * o.h <= a * 0.85 && o.w * o.h >= 0.004);
  // Two side-by-side cards that together cover most of it (a grid region is mostly its cards).
  for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) if (!overlaps(kids[i], kids[j]) && kids[i].w * kids[i].h + kids[j].w * kids[j].h >= a * 0.45) return true;
  return false;
}
/** Whether a crop slices through another element (covers a real part of it — more than the detector's few pixels of
 * padding — without holding it whole). */
export const slices = (b: Box, els: Box[]) => els.some(o => {const ix = Math.min(o.x + o.w, b.x + b.w) - Math.max(o.x, b.x), iy = Math.min(o.y + o.h, b.y + b.h) - Math.max(o.y, b.y);
  return ix > 0.006 && iy > 0.006 && ix * iy > 0.02 * Math.min(o.w * o.h, b.w * b.h) && !insideBox(o, b, 0.006) && !insideBox(b, o, 0.006);});
/** Dilates a mask by r pixels (square), separably. */
const dilateMask = (m: Uint8Array, W0: number, H0: number, r: number) => {
  if (r <= 0) return m; const a = new Uint8Array(m.length), b = new Uint8Array(m.length);
  for (let y = 0; y < H0; y++) {let last = -1e9; for (let x = 0; x < W0; x++) {if (m[y * W0 + x]) last = x; if (x - last <= r) a[y * W0 + x] = 1;} last = 1e9; for (let x = W0 - 1; x >= 0; x--) {if (m[y * W0 + x]) last = x; if (last - x <= r) a[y * W0 + x] = 1;}}
  for (let x = 0; x < W0; x++) {let last = -1e9; for (let y = 0; y < H0; y++) {if (a[y * W0 + x]) last = y; if (y - last <= r) b[y * W0 + x] = 1;} last = 1e9; for (let y = H0 - 1; y >= 0; y--) {if (a[y * W0 + x]) last = y; if (last - y <= r) b[y * W0 + x] = 1;}}
  return b;
};
/** Connected parts of a mask (4-connected): their bounding boxes, pixel counts, and how many of the source pixels they hold. */
const maskParts = (m: Uint8Array, W0: number, H0: number, src?: Uint8Array) => {
  const seen = new Uint8Array(m.length), stack = new Int32Array(m.length), out: Array<{x0: number; y0: number; x1: number; y1: number; n: number; s: number}> = [];
  for (let start = 0; start < m.length; start++) {
    if (!m[start] || seen[start]) continue;
    let top = 0, n = 0, s = 0, x0 = W0, y0 = H0, x1 = 0, y1 = 0; stack[top++] = start; seen[start] = 1;
    while (top) {const i = stack[--top], x = i % W0, y = (i - x) / W0; n++; if (src?.[i]) s++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const j of [x > 0 ? i - 1 : -1, x + 1 < W0 ? i + 1 : -1, y > 0 ? i - W0 : -1, y + 1 < H0 ? i + W0 : -1]) if (j >= 0 && m[j] && !seen[j]) {seen[j] = 1; stack[top++] = j;}}
    out.push({x0, y0, x1, y1, n, s});
  }
  return out;
};
export const boxIou = (a: Box, b: Box) => {const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)), iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)), i = ix * iy; return i / Math.max(1e-9, a.w * a.h + b.w * b.h - i);};
export const insideBox = (a: Box, b: Box, tol = 0.005) => a.x >= b.x - tol && a.y >= b.y - tol && a.x + a.w <= b.x + b.w + tol && a.y + a.h <= b.y + b.h + tol;
export const overlaps = (a: Box, o: Box) => a.x < o.x + o.w && o.x < a.x + a.w && a.y < o.y + o.h && o.y < a.y + a.h;
/** A small pill / button / badge (it is shown with its parent section for context). */
export const smallEl = (b: Box) => b.w < 0.18 || b.h < 0.08;
async function detectElements(store: Store, p: Photo): Promise<{elements: Box[]; losses: Box[]; bars: Box[]; radii: number[]}> {
  const t = await tools(), k = 960 / Math.max(p.width, p.height), W0 = Math.max(32, Math.round(p.width * k)), H0 = Math.max(32, Math.round(p.height * k)), N = W0 * H0;
  const rgb = await raw(t.ffmpeg, await assetPath(store, p.assetId), `scale=${W0}:${H0}:flags=area`, N * 3, 'rgb24');
  const g = new Uint8Array(N); for (let i = 0; i < N; i++) g[i] = Math.round(0.299 * rgb[i * 3] + 0.587 * rgb[i * 3 + 1] + 0.114 * rgb[i * 3 + 2]);
  const toBox = (r: {x0: number; y0: number; x1: number; y1: number}, pad = 2): Box => ({x: Math.max(0, r.x0 - pad) / W0, y: Math.max(0, r.y0 - pad) / H0, w: Math.min(W0, r.x1 - r.x0 + 1 + 2 * pad) / W0, h: Math.min(H0, r.y1 - r.y0 + 1 + 2 * pad) / H0});
  const edgeTouch = (r: {x0: number; y0: number; x1: number; y1: number}) => r.x0 <= 1 || r.y0 <= 1 || r.x1 >= W0 - 2 || r.y1 >= H0 - 2;
  // 1. Regions closed by a border or a change of background (contrast ≥ 8).
  const edge = new Uint8Array(N);
  for (let y = 0; y < H0; y++) for (let x = 0; x < W0; x++) {const i = y * W0 + x, v = g[i], d = Math.max(x + 1 < W0 ? Math.abs(g[i + 1] - v) : 0, y + 1 < H0 ? Math.abs(g[i + W0] - v) : 0); if (d >= 8) edge[i] = 1;}
  const wall = dilateMask(edge, W0, H0, 1), label = new Int32Array(N), stack = new Int32Array(N), found: Array<{x0: number; y0: number; x1: number; y1: number; area: number; id: number}> = [];
  let next = 0;
  for (let start = 0; start < N; start++) {
    if (wall[start] || label[start]) continue;
    next++; let top = 0, area = 0, x0 = W0, y0 = H0, x1 = 0, y1 = 0; stack[top++] = start; label[start] = next;
    while (top) {const i = stack[--top], x = i % W0, y = (i - x) / W0; area++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && !wall[i - 1] && !label[i - 1]) {label[i - 1] = next; stack[top++] = i - 1;} if (x + 1 < W0 && !wall[i + 1] && !label[i + 1]) {label[i + 1] = next; stack[top++] = i + 1;}
      if (y > 0 && !wall[i - W0] && !label[i - W0]) {label[i - W0] = next; stack[top++] = i - W0;} if (y + 1 < H0 && !wall[i + W0] && !label[i + W0]) {label[i + W0] = next; stack[top++] = i + W0;}}
    found.push({x0, y0, x1, y1, area, id: next});
  }
  const side = (r: typeof found[number], horizontal: boolean, at: number) => {let n = 0, len = 0; if (horizontal) for (let x = r.x0; x <= r.x1; x++) {len++; if (label[at * W0 + x] === r.id) n++;} else for (let y = r.y0; y <= r.y1; y++) {len++; if (label[y * W0 + at] === r.id) n++;} return n / Math.max(1, len);};
  const closed = found.filter(r => {const bw = r.x1 - r.x0 + 1, bh = r.y1 - r.y0 + 1;
    if (bw < W0 * 0.035 || bh < H0 * 0.025 || bw * bh > N * 0.4 || edgeTouch(r) || r.area / (bw * bh) < 0.3) return false;
    return side(r, true, r.y0) > 0.6 && side(r, true, r.y1) > 0.6 && side(r, false, r.x0) > 0.6 && side(r, false, r.x1) > 0.6;}).map(r => toBox(r));
  // 2. Panels filled with their own shade: everything that differs from the page background (its most common grey).
  const hist = new Uint32Array(256); for (let i = 0; i < N; i++) hist[g[i]]++;
  const page = hist.indexOf(Math.max(...hist)), fill = new Uint8Array(N); for (let i = 0; i < N; i++) if (Math.abs(g[i] - page) >= 3) fill[i] = 1;
  const panels = maskParts(dilateMask(fill, W0, H0, 1), W0, H0, fill).filter(r => {const bw = r.x1 - r.x0 + 1, bh = r.y1 - r.y0 + 1;
    return bw >= W0 * 0.12 && bh >= H0 * 0.08 && bw * bh <= N * 0.6 && !edgeTouch(r) && r.n / (bw * bh) >= 0.55;}).map(r => toBox(r, 0));
  // 3. Hero widgets in vivid colour (ring gauges, dials): a roughly square cluster of saturated strokes with room inside.
  const vivid = new Uint8Array(N); for (let i = 0; i < N; i++) {const r = rgb[i * 3], gg = rgb[i * 3 + 1], b = rgb[i * 3 + 2], mx = Math.max(r, gg, b); if (mx > 90 && mx - Math.min(r, gg, b) > 60) vivid[i] = 1;}
  const heroes = maskParts(dilateMask(vivid, W0, H0, Math.round(W0 * 0.008)), W0, H0, vivid).filter(r => {const bw = r.x1 - r.x0 + 1, bh = r.y1 - r.y0 + 1, a = bw / bh;
    return bw >= W0 * 0.05 && bh >= H0 * 0.08 && a >= 0.6 && a <= 1.7 && r.s / (bw * bh) >= 0.04 && r.s / (bw * bh) <= 0.6 && bw * bh <= N * 0.25;})
    .map(r => {const m = Math.round(Math.max(r.x1 - r.x0, r.y1 - r.y0) * 0.06); return toBox({x0: r.x0 - m, y0: r.y0 - m, x1: r.x1 + m, y1: r.y1 + m}, 0);});
  // 4. Progress / equity bars: long, thin, dense vivid horizontal runs.
  const bars = maskParts(vivid, W0, H0, vivid).filter(r => {const bw = r.x1 - r.x0 + 1, bh = r.y1 - r.y0 + 1; return bw >= W0 * 0.08 && bh <= H0 * 0.03 && bh >= 2 && bw / bh >= 6 && r.s / (bw * bh) >= 0.55 && !edgeTouch(r);})
    .map(r => toBox(r, 0)).slice(0, 12);
  // A detected "card" that is really a group (tiles merged into one blob, a grid region) is split
  // at its inner gutters — runs of ≥ 2 px columns (or rows) across the box with no edge, showing the PAGE background (its most
  // common grey), flanked on both sides by edges along ≥ 45 % of the box (the cards' own borders / fills) — into its own cards,
  // each trimmed to its content. The white space between text columns inside one card has the card's fill, so it never splits.
  const pageGrey = (x0: number, y0: number, x1: number, y1: number) => {const h = new Uint32Array(256); for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) h[g[y * W0 + x]]++; return h.indexOf(Math.max(...h));};
  const cutsOf = (x0: number, y0: number, x1: number, y1: number, vertical: boolean): Array<[number, number]> => {
    const a0 = vertical ? x0 : y0, a1 = vertical ? x1 : y1, b0 = (vertical ? y0 : x0) + 2, b1 = (vertical ? y1 : x1) - 2, span = a1 - a0, prof: number[] = [];
    for (let v = a0; v < a1; v++) {let n = 0; for (let u = b0; u < b1; u++) if (edge[vertical ? u * W0 + v : v * W0 + u]) n++; prof.push(n / Math.max(1, b1 - b0));}
    const out: Array<[number, number]> = []; let s0 = -1;
    for (let i = 0; i <= span; i++) {const empty = i < span && prof[i] <= 0.02; if (empty && s0 < 0) s0 = i; else if (!empty && s0 >= 0) {
      const before = Math.max(0, ...prof.slice(Math.max(0, s0 - 3), s0)), after = Math.max(0, ...prof.slice(i, Math.min(span, i + 3)));
      const grey = vertical ? pageGrey(a0 + s0, b0, a0 + i, b1) : pageGrey(b0, a0 + s0, b1, a0 + i);
      if (i - s0 >= 2 && s0 > span * 0.06 && i < span * 0.94 && before >= 0.45 && after >= 0.45 && Math.abs(grey - page) <= 3) out.push([a0 + s0, a0 + i]); s0 = -1;}}
    return out;
  };
  const trim = (x0: number, y0: number, x1: number, y1: number) => {let a = x1, b = y1, c = x0, d = y0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (edge[y * W0 + x] || Math.abs(g[y * W0 + x] - page) >= 3) {if (x < a) a = x; if (x > c) c = x; if (y < b) b = y; if (y > d) d = y;} return c > a && d > b ? {x0: a, y0: b, x1: c, y1: d} : null;};
  const split = (r: {x0: number; y0: number; x1: number; y1: number}, depth: number): Array<{x0: number; y0: number; x1: number; y1: number}> => {
    if (depth > 2) return [r];
    for (const vertical of [true, false]) {const cuts = cutsOf(r.x0, r.y0, r.x1 + 1, r.y1 + 1, vertical); if (!cuts.length) continue;
      const edges = [vertical ? r.x0 : r.y0, ...cuts.flat(), (vertical ? r.x1 : r.y1) + 1], parts: Array<{x0: number; y0: number; x1: number; y1: number}> = [];
      for (let k = 0; k + 1 < edges.length; k += 2) {const t = vertical ? trim(edges[k], r.y0, edges[k + 1], r.y1 + 1) : trim(r.x0, edges[k], r.x1 + 1, edges[k + 1]); if (t && t.x1 - t.x0 >= W0 * 0.035 && t.y1 - t.y0 >= H0 * 0.025) parts.push(t);}
      if (parts.length >= 2) return parts.flatMap(q => split(q, depth + 1));}
    return [r];
  };
  const pieces: Box[] = [];
  for (const b of [...closed, ...panels, ...heroes]) {
    const r = {x0: Math.max(0, Math.round(b.x * W0)), y0: Math.max(0, Math.round(b.y * H0)), x1: Math.min(W0 - 1, Math.round((b.x + b.w) * W0) - 1), y1: Math.min(H0 - 1, Math.round((b.y + b.h) * H0) - 1)};
    const parts = r.x1 - r.x0 >= 24 && r.y1 - r.y0 >= 16 ? split(r, 0) : [r];
    if (parts.length >= 2) pieces.push(...parts.map(q => toBox(q, 1))); else pieces.push(b);
  }
  const all: Box[] = []; for (const b of pieces.sort((m, n) => n.w * n.h - m.w * m.h)) if (all.every(q => boxIou(q, b) < 0.8)) all.push(b);
  // No padded "section" around a small pill any more — such a region cut through its neighbours (slices of other
  // cards in the crop). A small element is shown with its real parent card when it has one, else with its own crop enlarged.
  const round = (v: number) => Math.round(v * 10000) / 10000, tidy = (b: Box) => ({x: round(b.x), y: round(b.y), w: round(b.w), h: round(b.h)});
  const elements = all.sort((m, n) => n.w * n.h - m.w * m.h).slice(0, 40).sort((a, b) => Math.round(a.y * 20) - Math.round(b.y * 20) || a.x - b.x).map(tidy);
  // Corner radius: along the 45° diagonal from each corner, how far until the element's own surface starts (vs the outside).
  const radii = elements.map(b => {
    const x0 = Math.round(b.x * W0), y0 = Math.round(b.y * H0), x1 = Math.round((b.x + b.w) * W0) - 1, y1 = Math.round((b.y + b.h) * H0) - 1, short = Math.max(2, Math.min(x1 - x0, y1 - y0));
    const inner = g[Math.min(N - 1, Math.round((y0 + y1) / 2) * W0 + Math.round((x0 + x1) / 2))], outsideOf = (x: number, y: number) => g[Math.max(0, Math.min(H0 - 1, y)) * W0 + Math.max(0, Math.min(W0 - 1, x))];
    const corner = (cx: number, cy: number, dx: number, dy: number) => {const out = outsideOf(cx - dx * 2, cy - dy * 2); for (let s = 0; s < short / 2; s++) {const v = outsideOf(cx + dx * s, cy + dy * s); if (Math.abs(v - out) >= 6 || Math.abs(v - inner) < 4) return s;} return 0;};
    const d = [corner(x0, y0, 1, 1), corner(x1, y0, -1, 1), corner(x0, y1, 1, -1), corner(x1, y1, -1, -1)].sort((m, n) => m - n)[1];
    return Math.round(Math.min(0.5, d * 3.41 / short) * 1000) / 1000;
  });
  const red = new Uint8Array(N); for (let i = 0; i < N; i++) {const r = rgb[i * 3], gg = rgb[i * 3 + 1], b = rgb[i * 3 + 2]; if (r > 140 && r - gg > 55 && r - b > 40) red[i] = 1;}
  const losses = maskParts(dilateMask(red, W0, H0, Math.round(W0 * 0.006)), W0, H0, red).filter(r => r.s >= 6 && r.x1 - r.x0 < W0 * 0.25 && r.y1 - r.y0 < H0 * 0.12)
    .map(r => toBox(r, 3)).slice(0, 40).map(tidy);
  return {elements, losses, bars: bars.map(tidy), radii};
}
/**
 * The elements of every picture, made once per detector version: detected, refined at full resolution and arranged in the
 * layer tree. Pictures whose parts are cut-out subjects (photographs, set by the media analysis) keep them.
 */
export async function ensureElements(store: Store, list: Photo[]) {
  for (const p of list) {
    if (p.elementsVersion === ELEMENTS_VERSION) continue;
    let found: {elements: Box[]; losses: Box[]; bars: Box[]; radii: number[]} = {elements: [], losses: [], bars: [], radii: []};
    try {found = await detectElements(store, p); found.elements = await refineBoxes(await assetPath(store, p.assetId), p.width, p.height, found.elements);} catch {/* no elements: no highlights for this picture */}
    const tree = layerTree(found.elements), latest = freshPhoto(store, p);
    savePhoto(store, latest.elementsSource === 'SUBJECTS' ? {...latest, elementsVersion: ELEMENTS_VERSION} : {...latest, ...found, ...tree, masks: found.elements.map(() => null), elementsSource: 'DETECTED', elementsVersion: ELEMENTS_VERSION});
  }
}


// ── Screens: refined edges, containment tree, depth by nesting ──────────────────────────────────────────────────────
/**
 * Moves each side of each box onto the strongest straight edge within a few pixels, measured on the full-resolution picture
 * (the coarse detector boxes are padded and quantised to its 960 px working size).
 */
export async function refineBoxes(path: string, width: number, height: number, boxes: Box[]): Promise<Box[]> {
  if (!boxes.length) return boxes;
  const t = await tools(), W = width, H = height, g = await raw(t.ffmpeg, path, `scale=${W}:${H}:flags=area,format=gray`, W * H, 'gray');
  const at = (x: number, y: number) => g[Math.max(0, Math.min(H - 1, y)) * W + Math.max(0, Math.min(W - 1, x))];
  const reach = Math.max(3, Math.round(Math.max(W, H) * 0.006));
  return boxes.map(b => {
    const x0 = Math.round(b.x * W), y0 = Math.round(b.y * H), x1 = Math.round((b.x + b.w) * W), y1 = Math.round((b.y + b.h) * H);
    if (x1 - x0 < 8 || y1 - y0 < 8) return b;
    // Mean absolute step across a horizontal (y) or vertical (x) line, sampled along the box's side.
    const rowStep = (y: number) => {let s = 0, n = 0; for (let x = x0 + 2; x < x1 - 2; x += 2) {s += Math.abs(at(x, y) - at(x, y - 1)); n++;} return n ? s / n : 0;};
    const colStep = (x: number) => {let s = 0, n = 0; for (let y = y0 + 2; y < y1 - 2; y += 2) {s += Math.abs(at(x, y) - at(x - 1, y)); n++;} return n ? s / n : 0;};
    const best = (from: number, step: (v: number) => number, lo: number, hi: number) => {let at0 = from, top = step(from); for (let v = Math.max(lo, from - reach); v <= Math.min(hi, from + reach); v++) {const s = step(v); if (s > top * 1.15) {top = s; at0 = v;}} return top >= 6 ? at0 : from;};
    const nx0 = best(x0, colStep, 1, W - 1), nx1 = best(x1, colStep, 1, W - 1), ny0 = best(y0, rowStep, 1, H - 1), ny1 = best(y1, rowStep, 1, H - 1);
    return nx1 - nx0 >= 8 && ny1 - ny0 >= 8 ? {x: round4(nx0 / W), y: round4(ny0 / H), w: round4((nx1 - nx0) / W), h: round4((ny1 - ny0) / H)} : b;
  });
}
/** The containment tree of a picture's elements: each element's parent (the smallest element holding it) and its depth factor. */
export function layerTree(boxes: Box[]): {parents: Array<number | null>; depths: number[]} {
  const inside = (a: Box, o: Box) => a.x >= o.x - 0.004 && a.y >= o.y - 0.004 && a.x + a.w <= o.x + o.w + 0.004 && a.y + a.h <= o.y + o.h + 0.004 && o.w * o.h > a.w * a.h * 1.05;
  const parents = boxes.map(b => {let best: number | null = null; boxes.forEach((o, j) => {if (o !== b && inside(b, o) && (best === null || o.w * o.h < boxes[best].w * boxes[best].h)) best = j;}); return best;});
  const level = (i: number, seen = 0): number => parents[i] === null || seen > 8 ? 0 : 1 + level(parents[i]!, seen + 1);
  return {parents, depths: boxes.map((_, i) => Math.round((1 + 0.35 * level(i)) * 100) / 100)};
}

// ── Photographs: subject masks, depth and relations ─────────────────────────────────────────────────────────────────
const lab = (r: number, g: number, b: number) => {
  const f = (c: number) => {c /= 255; return c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92;}, R = f(r), G = f(g), B = f(b);
  const X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047, Y = 0.2126 * R + 0.7152 * G + 0.0722 * B, Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const h = (t: number) => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116, fx = h(X), fy = h(Y), fz = h(Z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
};
export interface SubjectLayer {box: Box; mask: string | null; depth: number; parent: number | null; confidence: number; reason: string}
/**
 * Cuts out each subject of a photograph: returns a refined box (the mask's bounds), the alpha mask asset (or null with why),
 * the depth factor and the parent subject.
 */
export async function extractSubjects(store: Store, path: string, width: number, height: number, subjects: Subject[], photoId: string, signal?: AbortSignal): Promise<SubjectLayer[]> {
  const t = await tools(), out: SubjectLayer[] = [], sharpness: number[] = [];
  const dir = join(store.root, 'staging', `layers-${randomUUID()}`); await contained(store.root, join(store.root, 'staging')); await mkdir(dir, {recursive: true});
  try {
    for (const [i, s] of subjects.entries()) {
      if (signal?.aborted) throw new AppError('CANCELLED', 'Cancelled.');
      const pad = 0.15, ex = {x: Math.max(0, s.box.x - s.box.w * pad), y: Math.max(0, s.box.y - s.box.h * pad), x1: Math.min(1, s.box.x + s.box.w * (1 + pad)), y1: Math.min(1, s.box.y + s.box.h * (1 + pad))};
      const X = Math.round(ex.x * width), Y = Math.round(ex.y * height), CW = Math.max(16, Math.round((ex.x1 - ex.x) * width)), CH = Math.max(16, Math.round((ex.y1 - ex.y) * height));
      const k = Math.min(1, 512 / Math.max(CW, CH)), Wd = Math.max(16, Math.round(CW * k)), Ht = Math.max(16, Math.round(CH * k)), N = Wd * Ht;
      const rgb = await raw(t.ffmpeg, path, `crop=${CW}:${CH}:${X}:${Y},scale=${Wd}:${Ht}:flags=area`, N * 3, 'rgb24');
      const L = new Float32Array(N), A = new Float32Array(N), B = new Float32Array(N);
      for (let j = 0; j < N; j++) {const v = lab(rgb[j * 3], rgb[j * 3 + 1], rgb[j * 3 + 2]); L[j] = v[0]; A[j] = v[1]; B[j] = v[2];}
      // Seeds: the inner ellipse of the subject's box is the subject; the margin outside its box is background.
      const bx0 = (s.box.x - ex.x) / (ex.x1 - ex.x) * Wd, by0 = (s.box.y - ex.y) / (ex.y1 - ex.y) * Ht, bx1 = (s.box.x + s.box.w - ex.x) / (ex.x1 - ex.x) * Wd, by1 = (s.box.y + s.box.h - ex.y) / (ex.y1 - ex.y) * Ht;
      const cx = (bx0 + bx1) / 2, cy = (by0 + by1) / 2, rx = (bx1 - bx0) * 0.22, ry = (by1 - by0) * 0.22, seed = new Int8Array(N);
      for (let y = 0; y < Ht; y++) for (let x = 0; x < Wd; x++) {const j = y * Wd + x; if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) seed[j] = 1; else if (x < bx0 - 1 || x > bx1 + 1 || y < by0 - 1 || y > by1 + 1) seed[j] = -1;}
      const bin = (j: number) => Math.min(7, Math.max(0, Math.floor(L[j] / 12.6))) * 64 + Math.min(7, Math.max(0, Math.floor((A[j] + 100) / 25))) * 8 + Math.min(7, Math.max(0, Math.floor((B[j] + 100) / 25)));
      const p = new Float32Array(N);
      for (let j = 0; j < N; j++) p[j] = seed[j] > 0 ? 1 : seed[j] < 0 ? 0 : 0.5;
      // Edge weights to the right and down neighbours (similar colours hold together, edges separate).
      const wr = new Float32Array(N), wd = new Float32Array(N), sigma = 2 * 12 * 12;
      for (let y = 0; y < Ht; y++) for (let x = 0; x < Wd; x++) {const j = y * Wd + x;
        if (x + 1 < Wd) {const d = (L[j] - L[j + 1]) ** 2 + (A[j] - A[j + 1]) ** 2 + (B[j] - B[j + 1]) ** 2; wr[j] = Math.exp(-d / sigma);}
        if (y + 1 < Ht) {const d = (L[j] - L[j + Wd]) ** 2 + (A[j] - A[j + Wd]) ** 2 + (B[j] - B[j + Wd]) ** 2; wd[j] = Math.exp(-d / sigma);}}
      for (let round = 0; round < 4; round++) {
        // Colour models from the current estimate (subject inside its box, background outside or clearly not subject).
        const fg = new Float32Array(512).fill(1), bg = new Float32Array(512).fill(1); let nf = 512, nb = 512;
        for (let j = 0; j < N; j++) {if (p[j] > 0.6) {fg[bin(j)]++; nf++;} else if (p[j] < 0.4) {bg[bin(j)]++; nb++;}}
        const data = new Float32Array(N); for (let j = 0; j < N; j++) {const f = fg[bin(j)] / nf, b = bg[bin(j)] / nb; data[j] = f / (f + b);}
        // Edge-aware random walk: each unknown pixel takes the weighted mean of its neighbours and its colour likelihood.
        for (let it = 0; it < 30; it++) for (let j = 0; j < N; j++) {
          if (seed[j]) continue; const x = j % Wd;
          let s = data[j] * 0.6, w = 0.6;
          if (x > 0) {s += wr[j - 1] * p[j - 1]; w += wr[j - 1];} if (x + 1 < Wd) {s += wr[j] * p[j + 1]; w += wr[j];}
          if (j >= Wd) {s += wd[j - Wd] * p[j - Wd]; w += wd[j - Wd];} if (j + Wd < N) {s += wd[j] * p[j + Wd]; w += wd[j];}
          p[j] = s / w;
        }
      }
      // The subject: the connected part over 0.5 that holds the centre, with its holes filled.
      const on = new Uint8Array(N); for (let j = 0; j < N; j++) on[j] = p[j] > 0.5 ? 1 : 0;
      const keep = new Uint8Array(N), stack: number[] = [Math.round(cy) * Wd + Math.round(cx)];
      if (on[stack[0]]) {keep[stack[0]] = 1; while (stack.length) {const j = stack.pop()!, x = j % Wd; for (const q of [x > 0 ? j - 1 : -1, x + 1 < Wd ? j + 1 : -1, j - Wd, j + Wd]) if (q >= 0 && q < N && on[q] && !keep[q]) {keep[q] = 1; stack.push(q);}}}
      const outside = new Uint8Array(N), fill: number[] = [];
      for (let x = 0; x < Wd; x++) for (const y of [0, Ht - 1]) {const j = y * Wd + x; if (!keep[j] && !outside[j]) {outside[j] = 1; fill.push(j);}}
      for (let y = 0; y < Ht; y++) for (const x of [0, Wd - 1]) {const j = y * Wd + x; if (!keep[j] && !outside[j]) {outside[j] = 1; fill.push(j);}}
      while (fill.length) {const j = fill.pop()!, x = j % Wd; for (const q of [x > 0 ? j - 1 : -1, x + 1 < Wd ? j + 1 : -1, j - Wd, j + Wd]) if (q >= 0 && q < N && !keep[q] && !outside[q]) {outside[q] = 1; fill.push(q);}}
      let area = 0, mx0 = Wd, my0 = Ht, mx1 = 0, my1 = 0, sure = 0, band = 0;
      for (let j = 0; j < N; j++) {const inS = !outside[j]; if (inS) {area++; const x = j % Wd, y = (j - x) / Wd; mx0 = Math.min(mx0, x); my0 = Math.min(my0, y); mx1 = Math.max(mx1, x); my1 = Math.max(my1, y);} if (!seed[j]) {band++; sure += Math.abs(p[j] - 0.5) * 2;}}
      const boxArea = Math.max(1, (bx1 - bx0) * (by1 - by0)), coverage = area / boxArea, confidence = band ? sure / band : 0;
      // Sharpness of the subject (variance of the Laplacian inside it), for the depth order.
      let lv = 0, ln = 0; for (let y = 1; y < Ht - 1; y++) for (let x = 1; x < Wd - 1; x++) {const j = y * Wd + x; if (outside[j]) continue; const v = 4 * L[j] - L[j - 1] - L[j + 1] - L[j - Wd] - L[j + Wd]; lv += v * v; ln++;}
      sharpness.push(ln ? lv / ln : 0);
      const ok = coverage >= 0.12 && coverage <= 0.97 && confidence >= 0.35 && mx1 - mx0 >= 6 && my1 - my0 >= 6;
      if (!ok) {out.push({box: s.box, mask: null, depth: 1, parent: s.parent ? s.parent - 1 : null, confidence: Math.round(confidence * 100) / 100, reason: coverage < 0.12 ? 'the cut-out found too little of the subject' : coverage > 0.97 ? 'the subject could not be separated from its surroundings' : 'the subject\'s edge was not confident'}); continue;}
      // The alpha mask over the subject's own bounds, feathered by about one pixel.
      const fw = mx1 - mx0 + 1, fh = my1 - my0 + 1, alpha = Buffer.alloc(fw * fh);
      for (let y = 0; y < fh; y++) for (let x = 0; x < fw; x++) {const j = (my0 + y) * Wd + mx0 + x; let s2 = 0, n2 = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {const xx = mx0 + x + dx, yy = my0 + y + dy; if (xx < 0 || yy < 0 || xx >= Wd || yy >= Ht) continue; s2 += outside[yy * Wd + xx] ? 0 : 1; n2++;} alpha[y * fw + x] = Math.round(255 * (outside[j] ? s2 / n2 * 0.5 : 0.5 + 0.5 * s2 / n2));}
      const rawFile = join(dir, `m${i}.gray`), png = join(dir, `m${i}.png`); await writeFile(rawFile, alpha);
      await run(t.ffmpeg, ['-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${fw}x${fh}`, '-i', rawFile, '-frames:v', '1', '-y', png]);
      const asset = await commitFile(store, png, 'image/png', {kind: 'PHOTO_SUBJECT_MASK', photoId, subject: s.label});
      const fx = (v: number) => ex.x + v / Wd * (ex.x1 - ex.x), fy = (v: number) => ex.y + v / Ht * (ex.y1 - ex.y);
      out.push({box: {x: round4(fx(mx0)), y: round4(fy(my0)), w: round4(fx(mx1 + 1) - fx(mx0)), h: round4(fy(my1 + 1) - fy(my0))}, mask: asset.id, depth: 1, parent: s.parent ? s.parent - 1 : null, confidence: Math.round(confidence * 100) / 100, reason: 'cut out'});
    }
  } finally {await rm(dir, {recursive: true, force: true}).catch(() => {});}
  // Depth: the Director's near/far order first, the sharper subject nearer within a rank; a subject on another sits just above it.
  const sharpest = Math.max(1e-6, ...sharpness), base = subjects.map((s, i) => 1 + (5 - s.depth) * 0.35 + 0.15 * (sharpness[i] ?? 0) / sharpest);
  out.forEach((l, i) => {l.depth = Math.round(base[i] * 100) / 100;});
  out.forEach((l, i) => {const par = l.parent; if (par !== null && par !== i && out[par]) l.depth = Math.round(Math.max(l.depth, out[par].depth + 0.3) * 100) / 100;});
  return out;
}
