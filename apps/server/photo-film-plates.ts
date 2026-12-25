import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdir, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {Store} from '../../packages/core/store.js';
import {commitFile, contained, run, tools} from '../../packages/core/media.js';
import {hasGlyphs, readText} from '../../packages/core/ocr.js';
import type {Box} from '../../packages/photofilm/types.js';

/**
 * Clean plates: when a card lifts out of a screenshot, the page behind it is repaired instead of
 * left as a dark hole — so the page stays intact, as in the owner's reference trailer.
 * 1. Flat or gradient surroundings (most UI panels): a ring 6-12 px around the element is measured; when it is smooth, the
 *    hole is filled by smooth (Laplace membrane) interpolation from the ring — exact for flat panels and gradients.
 * 2. Structured surroundings: horizontal / vertical grid lines, table rows and panel borders crossing the hole's edge are
 *    continued straight through it.
 * 3. Textured or uncertain surroundings: no plate (the renderer keeps today's dark contact shadow). Confidence comes from
 *    the ring's texture and the seam contrast; low confidence → no plate. Never a fake fill.
 * A plate only fills background: it never invents text or numbers — when Windows OCR is available it must find no readable
 * glyphs in the fill. Each plate is made once and cached as an asset (PHOTO_PLATE).
 */
export const PLATE_VERSION = 1;
export interface PlateResult {assetId: string | null; confidence: number; reason: string}

function rawCrop(ffmpeg: string, input: string, x: number, y: number, w: number, h: number) {
  return new Promise<Buffer>((done, fail) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-v', 'error', '-i', input, '-frames:v', '1', '-vf', `crop=${w}:${h}:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], {windowsHide: true}), parts: Buffer[] = [];
    child.stdout.on('data', c => parts.push(c)); child.on('error', fail);
    child.on('close', code => {const b = Buffer.concat(parts); code === 0 && b.length >= w * h * 3 ? done(b) : fail(new Error('crop'));});
  });
}

/** Solves Laplace's equation inside the hole (SOR), boundary values fixed. Works on one channel of a float grid. */
function membrane(grid: Float32Array, known: Uint8Array, W: number, H: number, iterations: number) {
  const omega = 1.9;
  for (let it = 0; it < iterations; it++) {
    let change = 0;
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x; if (known[i]) continue;
      const v = (grid[i - 1] + grid[i + 1] + grid[i - W] + grid[i + W]) / 4, d = v - grid[i];
      grid[i] += omega * d; change = Math.max(change, Math.abs(d));
    }
    if (change < 0.02) break;
  }
}

/** Coarse-to-fine Laplace fill: fast even for large holes. */
function multigrid(c: Float32Array, known: Uint8Array, W: number, H: number) {
  const k = Math.max(1, Math.ceil(Math.max(W, H) / 64)), cw = Math.ceil(W / k), chh = Math.ceil(H / k), coarse = new Float32Array(cw * chh), cKnown = new Uint8Array(cw * chh), sum = new Float32Array(cw * chh), cnt = new Uint16Array(cw * chh);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {const i = y * W + x; if (!known[i]) continue; const j = Math.floor(y / k) * cw + Math.floor(x / k); sum[j] += c[i]; cnt[j]++;}
  let mean = 0, mn = 0; for (let j = 0; j < cw * chh; j++) if (cnt[j]) {mean += sum[j] / cnt[j]; mn++;} mean /= Math.max(1, mn);
  for (let j = 0; j < cw * chh; j++) {cKnown[j] = cnt[j] ? 1 : 0; coarse[j] = cnt[j] ? sum[j] / cnt[j] : mean;}
  if (k > 1) membrane(coarse, cKnown, cw, chh, 800);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {const i = y * W + x; if (known[i]) continue;
    const fx = Math.min(cw - 1.001, Math.max(0, x / k - 0.5)), fy = Math.min(chh - 1.001, Math.max(0, y / k - 0.5)), x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0, x1 = Math.min(cw - 1, x0 + 1), y1 = Math.min(chh - 1, y0 + 1);
    c[i] = (1 - ay) * ((1 - ax) * coarse[y0 * cw + x0] + ax * coarse[y0 * cw + x1]) + ay * ((1 - ax) * coarse[y1 * cw + x0] + ax * coarse[y1 * cw + x1]);}
  membrane(c, known, W, H, k > 1 ? 60 : 400);
}

/**
 * The repaired page behind one element of a photo source (the exact image the film renders: dark copy, HD copy or the
 * photo), or null with the reason. `srcW` / `srcH` are that source's pixel size.
 */
export async function cleanPlate(store: Store, sourcePath: string, srcW: number, srcH: number, box: Box, signal?: AbortSignal): Promise<PlateResult> {
  const t = await tools();
  const hx = Math.max(0, Math.floor(box.x * srcW)), hy = Math.max(0, Math.floor(box.y * srcH)), hw = Math.min(srcW - hx, Math.ceil(box.w * srcW)), hh = Math.min(srcH - hy, Math.ceil(box.h * srcH));
  if (hw < 4 || hh < 4) return {assetId: null, confidence: 0, reason: 'too small'};
  // Very large holes are repaired at half resolution (the fill is smooth; the renderer stretches it over the element).
  const half = hw * hh > 900_000 ? 2 : 1, R = Math.max(6, Math.min(12, Math.round(Math.min(hw, hh) * 0.08)));
  const x0 = Math.max(0, hx - R), y0 = Math.max(0, hy - R), x1 = Math.min(srcW, hx + hw + R), y1 = Math.min(srcH, hy + hh + R), CW = x1 - x0, CH = y1 - y0;
  if (hx - x0 < 3 || hy - y0 < 3 || x1 - (hx + hw) < 3 || y1 - (hy + hh) < 3) return {assetId: null, confidence: 0, reason: 'touches the edge of the screen'};
  if (signal?.aborted) throw new Error('cancelled');
  const rgb = await rawCrop(t.ffmpeg, sourcePath, x0, y0, CW, CH);
  const W = Math.ceil(CW / half), H = Math.ceil(CH / half), N = W * H, ch = [new Float32Array(N), new Float32Array(N), new Float32Array(N)], known = new Uint8Array(N);
  const ix0 = Math.floor((hx - x0) / half), iy0 = Math.floor((hy - y0) / half), ix1 = Math.ceil((hx + hw - x0) / half), iy1 = Math.ceil((hy + hh - y0) / half);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sx = Math.min(CW - 1, x * half), sy = Math.min(CH - 1, y * half), s = (sy * CW + sx) * 3, i = y * W + x;
    ch[0][i] = rgb[s]; ch[1][i] = rgb[s + 1]; ch[2][i] = rgb[s + 2];
    known[i] = x < ix0 || x >= ix1 || y < iy0 || y >= iy1 ? 1 : 0;
  }
  // Ring texture: the mean absolute Laplacian of the ring (flat panels and gradients ≈ 0; text, icons or photos are high).
  let tex = 0, ringN = 0;
  const lum = (i: number) => 0.299 * ch[0][i] + 0.587 * ch[1][i] + 0.114 * ch[2][i];
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {const i = y * W + x; if (!known[i]) continue; const inner = x >= ix0 - Math.ceil(R / half) && x < ix1 + Math.ceil(R / half) && y >= iy0 - Math.ceil(R / half) && y < iy1 + Math.ceil(R / half); if (!inner) continue;
    tex += Math.abs(4 * lum(i) - lum(i - 1) - lum(i + 1) - lum(i - W) - lum(i + W)); ringN++;}
  tex /= Math.max(1, ringN);
  // Structured surroundings: thin lines that cross the hole's edge on both sides continue straight through it.
  const median = (vals: number[]) => {const a = [...vals].sort((m, n) => m - n); return a[Math.floor(a.length / 2)] ?? 0;};
  const left = (y: number) => y * W + Math.max(0, ix0 - 2), right = (y: number) => y * W + Math.min(W - 1, ix1 + 1), top = (x: number) => Math.max(0, iy0 - 2) * W + x, bottom = (x: number) => Math.min(H - 1, iy1 + 1) * W + x;
  const rowsL: number[] = [], colsL: number[] = [];
  for (let y = iy0; y < iy1; y++) rowsL.push(lum(left(y)), lum(right(y)));
  for (let x = ix0; x < ix1; x++) colsL.push(lum(top(x)), lum(bottom(x)));
  const mRow = median(rowsL), mCol = median(colsL), lines: Array<{kind: 'row' | 'col'; at: number}> = [];
  for (let y = iy0; y < iy1; y++) if (Math.abs(lum(left(y)) - mRow) > 18 && Math.abs(lum(right(y)) - mRow) > 18 && Math.abs(lum(left(y)) - lum(right(y))) < 20) lines.push({kind: 'row', at: y});
  for (let x = ix0; x < ix1; x++) if (Math.abs(lum(top(x)) - mCol) > 18 && Math.abs(lum(bottom(x)) - mCol) > 18 && Math.abs(lum(top(x)) - lum(bottom(x))) < 20) lines.push({kind: 'col', at: x});
  // Too many crossing "lines" is text or texture, not structure.
  const structured = lines.length > 0 && lines.length <= Math.max(4, Math.round((iy1 - iy0 + ix1 - ix0) * 0.06));
  const confidence = Math.max(0, Math.min(1, 1 - tex / (structured ? 26 : 16)));
  if (confidence < 0.55) return {assetId: null, confidence, reason: 'textured surroundings'};
  // Fill: a coarse membrane (≤ 64 cells a side) solved to convergence, upsampled as the start, then refined on the full grid.
  for (const c of ch) multigrid(c, known, W, H);
  if (structured) for (const l of lines) {
    if (l.kind === 'row') {const a = left(l.at), b = right(l.at); for (let x = ix0; x < ix1; x++) {const q = (x - ix0 + 0.5) / Math.max(1, ix1 - ix0), i = l.at * W + x; for (const c of ch) c[i] = (1 - q) * c[a] + q * c[b];}}
    else {const a = top(l.at), b = bottom(l.at); for (let y = iy0; y < iy1; y++) {const q = (y - iy0 + 0.5) / Math.max(1, iy1 - iy0), i = y * W + l.at; for (const c of ch) c[i] = (1 - q) * c[a] + q * c[b];}}
  }
  // Seam contrast: the fill next to the edge against the ring just outside it.
  let seam = 0, seamN = 0;
  for (let y = iy0; y < iy1; y++) {seam += Math.abs(lum(y * W + ix0) - lum(y * W + ix0 - 1)) + Math.abs(lum(y * W + ix1 - 1) - lum(y * W + ix1)); seamN += 2;}
  for (let x = ix0; x < ix1; x++) {seam += Math.abs(lum(iy0 * W + x) - lum((iy0 - 1) * W + x)) + Math.abs(lum((iy1 - 1) * W + x) - lum(iy1 * W + x)); seamN += 2;}
  seam /= Math.max(1, seamN);
  if (seam > 14) return {assetId: null, confidence: Math.min(confidence, 1 - seam / 40), reason: 'visible seam'};
  // The patch (the hole only) as a PNG.
  const pw = ix1 - ix0, ph = iy1 - iy0, patch = Buffer.alloc(pw * ph * 3);
  for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {const i = (y + iy0) * W + (x + ix0), o = (y * pw + x) * 3; for (let k = 0; k < 3; k++) patch[o + k] = Math.max(0, Math.min(255, Math.round(ch[k][i])));}
  const dir = join(store.root, 'staging', `plate-${randomUUID()}`); await mkdir(dir, {recursive: true}); await contained(store.root, dir);
  try {
    const rawPath = join(dir, 'patch.rgb'), png = join(dir, 'patch.png'); await writeFile(rawPath, patch);
    await run(t.ffmpeg, ['-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${pw}x${ph}`, '-i', rawPath, '-frames:v', '1', '-y', png], {signal});
    // A plate never shows text or numbers: when Windows OCR is available, any readable glyph in the fill refuses it.
    const ocr = await readText([png]).catch(() => null);
    if (ocr && hasGlyphs(ocr.get(png))) return {assetId: null, confidence, reason: 'the fill would show text'};
    const asset = await commitFile(store, png, 'image/png', {kind: 'PHOTO_PLATE', version: PLATE_VERSION, box, confidence: Math.round(confidence * 100) / 100, structured});
    return {assetId: asset.id, confidence, reason: structured ? 'membrane fill with continued lines' : 'membrane fill'};
  } finally {await rm(dir, {recursive: true, force: true}).catch(() => {});}
}
