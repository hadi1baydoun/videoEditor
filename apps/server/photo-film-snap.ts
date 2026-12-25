import type {Store} from '../../packages/core/store.js';
import {tools} from '../../packages/core/media.js';
import {holdsDigits} from '../../packages/core/ocr.js';
import type {Box, FilmItem, FilmPop} from '../../packages/photofilm/types.js';
import {raw} from './photo-film-layers.js';
import {locateValue, ocrBoxes} from './photo-film-media.js';
import {assetPath, type Photo} from './photo-film-store.js';

/**
 * Every highlight is snapped to its element's TRUE edges before the film is drawn —
 * 1. the box is refined with edge detection within ±3 % of the picture: each side moves to the strongest straight edge that
 *    runs along most of that side (a side with no clear edge keeps its place);
 * 2. its corner radius is measured where the top edge starts, so the drawn outline matches the element's rounded corners;
 * 3. a highlight that claims a number is verified with Windows OCR inside the snapped box; when the box does not hold it, the
 *    value is found again (tiled OCR) and the highlight moves there, else it is dropped — a box offset from its element is
 *    never drawn.
 */
const MARGIN = 0.03, EDGE = 18, ALONG = 0.45;
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
export interface Snapped {box: Box; radius: number | null; sides: number}
/** Snaps one box (fractions of the picture) to the strongest edges within ±3 %. */
export async function snapBox(store: Store, p: Photo, b: Box): Promise<Snapped> {
  const E = {x: clamp01(b.x - MARGIN), y: clamp01(b.y - MARGIN), w: 0, h: 0}; E.w = Math.min(1, b.x + b.w + MARGIN) - E.x; E.h = Math.min(1, b.y + b.h + MARGIN) - E.y;
  const pw = Math.max(16, Math.round(E.w * p.width)), ph = Math.max(16, Math.round(E.h * p.height)), k = Math.min(1, 640 / Math.max(pw, ph)), SW = Math.max(16, Math.round(pw * k)), SH = Math.max(16, Math.round(ph * k));
  const t = await tools(), g = await raw(t.ffmpeg, await assetPath(store, p.assetId), `crop=${pw}:${ph}:${Math.round(E.x * p.width)}:${Math.round(E.y * p.height)},scale=${SW}:${SH}:flags=area,format=gray`, SW * SH, 'gray');
  const at = (x: number, y: number) => g[Math.max(0, Math.min(SH - 1, y)) * SW + Math.max(0, Math.min(SW - 1, x))];
  // Box sides in sample pixels.
  const L = (b.x - E.x) / E.w * SW, R = (b.x + b.w - E.x) / E.w * SW, T = (b.y - E.y) / E.h * SH, B = (b.y + b.h - E.y) / E.h * SH, mx = MARGIN / E.w * SW, my = MARGIN / E.h * SH;
  const colScore = (cx: number) => {let n = 0, hit = 0; for (let y = Math.round(T + (B - T) * 0.1); y < B - (B - T) * 0.1; y++) {n++; if (Math.abs(at(cx + 1, y) - at(cx - 1, y)) > EDGE) hit++;} return n ? hit / n : 0;};
  const rowScore = (cy: number) => {let n = 0, hit = 0; for (let x = Math.round(L + (R - L) * 0.1); x < R - (R - L) * 0.1; x++) {n++; if (Math.abs(at(x, cy + 1) - at(x, cy - 1)) > EDGE) hit++;} return n ? hit / n : 0;};
  const best = (from: number, to: number, score: (v: number) => number) => {let at0 = -1, s0 = ALONG; for (let v = Math.max(1, Math.round(from)); v <= Math.min(to, 100_000); v++) {const s = score(v); if (s > s0) {s0 = s; at0 = v;}} return at0;};
  const l = best(L - mx, L + mx, colScore), r = best(R - mx, Math.min(SW - 2, R + mx), colScore), tp = best(T - my, T + my, rowScore), bt = best(B - my, Math.min(SH - 2, B + my), rowScore);
  const nl = l >= 0 ? l : L, nr = r >= 0 ? r : R, nt = tp >= 0 ? tp : T, nb = bt >= 0 ? bt : B, sides = [l, r, tp, bt].filter(v => v >= 0).length;
  if (nr - nl < (R - L) * 0.6 || nb - nt < (B - T) * 0.6) return {box: b, radius: null, sides: 0};
  const box = {x: E.x + nl / SW * E.w, y: E.y + nt / SH * E.h, w: (nr - nl) / SW * E.w, h: (nb - nt) / SH * E.h};
  // Corner radius: how far in from each top corner the top edge begins (a rounded corner starts its straight edge later).
  let radius: number | null = null;
  if (tp >= 0) {
    const run = (dir: 1 | -1) => {const x0 = dir > 0 ? nl : nr; for (let d = 0; d < (nr - nl) / 2; d++) {const x = Math.round(x0 + dir * d); if (Math.abs(at(x, nt + 1) - at(x, nt - 1)) > EDGE) return d;} return null;};
    const a = run(1), c = run(-1), off = a != null && c != null ? (a + c) / 2 : a ?? c; if (off != null) radius = Math.max(0, Math.min(0.5, off / Math.max(1, Math.min(nr - nl, nb - nt))));
  }
  return {box, radius, sides};
}
/** Snaps and verifies the highlights of every built scene (at most `budget` OCR reads). Notes say what moved or left. */
export async function snapHighlights(store: Store, items: FilmItem[], list: Photo[], notes: string[], budget = 14): Promise<FilmItem[]> {
  let reads = 0, snapped = 0, moved = 0, dropped = 0;
  const out: FilmItem[] = [];
  for (const it of items) {
    if (it.kind !== 'SHOT' || !it.pops.length) {out.push(it); continue;}
    const p = list.find(q => q.id === it.photoId); if (!p) {out.push(it); continue;}
    const pops: FilmPop[] = [];
    for (const q of it.pops) {
      // Charts, bars and cut-out subjects are measured shapes already; they keep their boxes.
      if (q.kind === 'CHART' || q.kind === 'BAR' || q.mask) {pops.push(q); continue;}
      const s = await snapBox(store, p, q).catch(() => null);
      let next: FilmPop = s && s.sides >= 2 ? {...q, x: s.box.x, y: s.box.y, w: s.box.w, h: s.box.h, ...(s.radius != null ? {radius: s.radius} : {})} : q;
      if (s && s.sides >= 2) snapped++;
      if (q.value && reads < budget) {
        reads++;
        const read = await ocrBoxes(store, p, [next], 3).catch(() => null);
        if (read && !holdsDigits(read[0] ?? '', q.value)) {
          const found = reads < budget ? await locateValue(store, p, q.value).catch(() => null) : null; reads++;
          if (found) {const s2 = await snapBox(store, p, found).catch(() => null), b = s2 && s2.sides >= 2 ? s2.box : found; moved++;
            next = {...next, x: b.x, y: b.y, w: b.w, h: b.h, kind: next.kind === 'COUNT' ? 'GLOW' : next.kind, line: undefined, bg: next.kind === 'COUNT' ? undefined : next.bg};}
          else {dropped++; continue;}
        }
      }
      pops.push(next);
    }
    out.push({...it, pops});
  }
  if (snapped || moved || dropped) notes.push(`highlights snapped to their elements' edges: ${snapped}${moved ? ` · ${moved} moved to where OCR reads their number` : ''}${dropped ? ` · ${dropped} dropped (OCR did not find their number anywhere on the picture)` : ''}`);
  return out;
}
