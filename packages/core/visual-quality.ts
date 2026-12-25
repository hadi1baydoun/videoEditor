import {spawn} from 'node:child_process';
import {AppError} from './contracts.js';

/**
 * Deterministic local image measurements for enhancement decisions and the quality result (2026-10-01, algorithm below).
 * Every number here is a statistic with a stated meaning, never "quality" or "recovered detail":
 * - edgeContrast: mean |dx|+|dy| of luma. Sharpening raises it, and so do halos and amplified compression noise, so it is
 *   reported as an edge statistic only;
 * - haloPct: share of edge pixels whose processed value leaves the original 3×3 range by more than 12 levels (a visible rim;
 *   smaller overshoot is what any sharpening does and reads as crisper);
 * - clippedPct: share of edge pixels pushed to pure black/white that were not at the limit before (lost stroke contrast);
 * - flatNoiseRatio: Laplacian energy on flat pixels, processed ÷ original (amplified noise or compression blocks); flagged
 *   only when the processed level is also visible (mean |Laplacian| above 4 levels ≈ noise σ 1.1), since invisible values double easily;
 * - structure: SSIM of 16×16 blocks that contain text-like detail (worst and mean): broken or changed strokes lower it;
 * - colorShift: mean |ΔCb|+|ΔCr| and the worst 16×16 block (colored text and charts must keep their color);
 * - shimmerRatio / ghostPct: temporal checks on consecutive frames (static areas that start flickering; moving areas that
 *   follow the previous frame = trails from temporal filtering or interpolation).
 * Readability is judged from these together, with the owner's own Before/After look as the deciding check.
 */
export const QUALITY_ALGORITHM = 'screen-quality-v2';
const HALO_LEVELS = 12;
export interface Plane {width: number; height: number; data: Uint8Array}
export interface Yuv {y: Plane; u: Plane; v: Plane}

/** Raw frames from FFmpeg (gray or yuv444p, full range so white = 255). */
export function readRaw(ffmpeg: string, args: string[], frameBytes: number, signal?: AbortSignal, limitFrames = 64) {
  return new Promise<Uint8Array[]>((resolve, reject) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', ...args, '-f', 'rawvideo', 'pipe:1'], {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    const chunks: Buffer[] = []; let size = 0, error = '';
    const abort = () => child.kill(); signal?.addEventListener('abort', abort, {once: true});
    child.stdout.on('data', (c: Buffer) => {chunks.push(c); size += c.length; if (size > frameBytes * (limitFrames + 1)) child.kill();});
    child.stderr.on('data', (c: Buffer) => {error = (error + c.toString()).slice(-600);});
    child.on('error', reject);
    child.on('close', code => {
      signal?.removeEventListener('abort', abort);
      if (signal?.aborted) return reject(new AppError('CANCELLED', 'Cancelled.'));
      const all = Buffer.concat(chunks), n = Math.min(limitFrames, Math.floor(all.length / frameBytes));
      if (!n) return reject(new AppError('SAMPLE_FAILED', `A sample frame could not be decoded: ${error.trim().slice(-200) || `exit code ${code}`}`));
      resolve(Array.from({length: n}, (_, i) => new Uint8Array(all.subarray(i * frameBytes, (i + 1) * frameBytes))));
    });
  });
}
export const splitYuv = (frame: Uint8Array, width: number, height: number): Yuv => {const n = width * height; return {y: {width, height, data: frame.subarray(0, n)}, u: {width, height, data: frame.subarray(n, 2 * n)}, v: {width, height, data: frame.subarray(2 * n, 3 * n)}};};

/** 16×16 blocks with text-like detail: enough strong edges, not a smooth gradient or photo texture only. */
export function detailBlocks(p: Plane, block = 16) {
  const out: Array<{x: number; y: number}> = [], {width: W, height: H, data} = p;
  const marginX = Math.round(W * 0.02), marginY = Math.round(H * 0.02);
  for (let by = marginY; by + block <= H - marginY; by += block) for (let bx = marginX; bx + block <= W - marginX; bx += block) {
    let strong = 0, lo = 255, hi = 0;
    for (let y = by; y < by + block; y++) for (let x = bx; x < bx + block - 1; x++) {const i = y * W + x, d = Math.abs(data[i + 1] - data[i]); if (d >= 40) strong++; if (data[i] < lo) lo = data[i]; if (data[i] > hi) hi = data[i];}
    if (strong >= 6 && hi - lo >= 60) out.push({x: bx, y: by});
  }
  return out;
}
function blockSsim(a: Plane, b: Plane, bx: number, by: number, block = 16) {
  let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0; const n = block * block, W = a.width;
  for (let y = by; y < by + block; y++) for (let x = bx; x < bx + block; x++) {const i = y * W + x, va = a.data[i], vb = b.data[i]; sa += va; sb += vb; saa += va * va; sbb += vb * vb; sab += va * vb;}
  const ma = sa / n, mb = sb / n, va = saa / n - ma * ma, vb = sbb / n - mb * mb, cov = sab / n - ma * mb, c1 = (0.01 * 255) ** 2, c2 = (0.03 * 255) ** 2;
  return ((2 * ma * mb + c1) * (2 * cov + c2)) / ((ma * ma + mb * mb + c1) * (va + vb + c2));
}
export interface FrameComparison {edgeA: number; edgeB: number; edges: number; halo: number; clipped: number; flatA: number; flatB: number; flatN: number; blocks: number; ssimMin: number; ssimSum: number; colorSum: number; colorN: number; colorWorst: number}
/** Before (a) and after (b) of the same moment at the same size. Chroma optional. */
export function compareFrames(a: Yuv | Plane, b: Yuv | Plane): FrameComparison {
  const A = 'y' in a ? a.y : a, B = 'y' in b ? b.y : b, W = A.width, H = A.height, x0 = Math.round(W * 0.02), y0 = Math.round(H * 0.02);
  if (B.width !== W || B.height !== H) throw new AppError('SAMPLE_GEOMETRY_MISMATCH', 'Before and after frames must have the same size to be compared.');
  let gA = 0, gB = 0, n = 0, edges = 0, halo = 0, clipped = 0, flatA = 0, flatB = 0, flatN = 0;
  const a8 = A.data, b8 = B.data;
  for (let y = Math.max(1, y0); y < H - Math.max(1, y0); y++) for (let x = Math.max(1, x0); x < W - Math.max(1, x0); x++) {
    const i = y * W + x;
    gA += Math.abs(a8[i + 1] - a8[i]) + Math.abs(a8[i + W] - a8[i]); gB += Math.abs(b8[i + 1] - b8[i]) + Math.abs(b8[i + W] - b8[i]); n++;
    let lo = 255, hi = 0;
    for (let dy = -W; dy <= W; dy += W) for (let dx = -1; dx <= 1; dx++) {const v = a8[i + dy + dx]; if (v < lo) lo = v; if (v > hi) hi = v;}
    if (hi - lo >= 20) {edges++; if (b8[i] < lo - HALO_LEVELS || b8[i] > hi + HALO_LEVELS) halo++; if ((b8[i] === 0 && lo > 3) || (b8[i] === 255 && hi < 252)) clipped++;}
    else if (hi - lo <= 3) {flatN++; flatA += Math.abs(4 * a8[i] - a8[i - 1] - a8[i + 1] - a8[i - W] - a8[i + W]); flatB += Math.abs(4 * b8[i] - b8[i - 1] - b8[i + 1] - b8[i - W] - b8[i + W]);}
  }
  const blocks = detailBlocks(A); let ssimMin = 1, ssimSum = 0;
  for (const k of blocks) {const s = blockSsim(A, B, k.x, k.y); ssimSum += s; if (s < ssimMin) ssimMin = s;}
  let colorSum = 0, colorN = 0, colorWorst = 0;
  if ('y' in a && 'y' in b) {
    for (let by = y0; by + 16 <= H - y0; by += 16) for (let bx = x0; bx + 16 <= W - x0; bx += 16) {
      let s = 0;
      for (let y = by; y < by + 16; y++) for (let x = bx; x < bx + 16; x++) {const i = y * W + x; s += Math.abs(a.u.data[i] - b.u.data[i]) + Math.abs(a.v.data[i] - b.v.data[i]);}
      colorSum += s; colorN += 256; colorWorst = Math.max(colorWorst, s / 256);
    }
  }
  return {edgeA: gA / Math.max(1, n), edgeB: gB / Math.max(1, n), edges, halo, clipped, flatA, flatB, flatN, blocks: blocks.length, ssimMin: blocks.length ? ssimMin : 1, ssimSum, colorSum, colorN, colorWorst};
}
/** Temporal check over consecutive frames of the same moment (before[i], after[i] at matching timestamps). */
export function temporal(before: Plane[], after: Plane[]) {
  let staticPx = 0, shimmerA = 0, shimmerB = 0, moving = 0, ghost = 0;
  for (let t = 1; t < Math.min(before.length, after.length); t++) {
    const a0 = before[t - 1].data, a1 = before[t].data, b0 = after[t - 1].data, b1 = after[t].data;
    for (let i = 0; i < a1.length; i += 2) {
      const da = Math.abs(a1[i] - a0[i]);
      if (da <= 1) {staticPx++; shimmerA += da; shimmerB += Math.abs(b1[i] - b0[i]);}
      else if (da >= 24) {moving++; if (Math.abs(b1[i] - a0[i]) + 4 < Math.abs(b1[i] - a1[i])) ghost++;}
    }
  }
  return {staticPx, shimmerRatio: staticPx ? Math.round((shimmerB + staticPx * 0.05) / (shimmerA + staticPx * 0.05) * 100) / 100 : 1, movingPx: moving, ghostPct: moving ? Math.round(ghost / moving * 1000) / 10 : 0};
}

export type QualityFlag = 'HALOS' | 'CLIPPED_STROKES' | 'NOISE_AMPLIFIED' | 'STRUCTURE_CHANGED' | 'COLOR_SHIFT' | 'SHIMMER' | 'GHOSTING';
export interface QualityResult {
  algorithm: typeof QUALITY_ALGORITHM; framesCompared: number; textBlocks: number;
  edgeStatisticChangePct: number | null; haloPct: number; clippedPct: number; flatNoiseRatio: number; flatNoiseLevel: number;
  structure: {worstBlockSsim: number; meanBlockSsim: number}; color: {meanShift: number; worstBlockShift: number};
  temporal: {shimmerRatio: number; ghostPct: number; staticSamples: number; movingSamples: number} | null;
  flags: QualityFlag[]; verdict: 'NO_ARTIFACTS_DETECTED' | 'LITTLE_VISIBLE_CHANGE' | 'ARTIFACTS_DETECTED'; summary: string;
}
/** Thresholds (documented, conservative for screen recordings with text). */
export const QUALITY_LIMITS = {haloPct: 1.5, clippedPct: 0.5, flatNoiseRatio: 1.5, flatLevel: 4.0, worstBlockSsim: 0.75, meanBlockSsim: 0.93, colorMean: 2.0, colorWorstBlock: 8, shimmerRatio: 1.6, ghostPct: 12} as const;
export function summarize(frames: FrameComparison[], time: ReturnType<typeof temporal> | null): QualityResult {
  const sum = (k: keyof FrameComparison) => frames.reduce((n, f) => n + (f[k] as number), 0);
  const edges = sum('edges'), blocks = sum('blocks'), edgeA = sum('edgeA'), edgeB = sum('edgeB');
  const haloPct = edges ? Math.round(sum('halo') / edges * 1000) / 10 : 0, clippedPct = edges ? Math.round(sum('clipped') / edges * 1000) / 10 : 0;
  const flatNoiseRatio = sum('flatA') > 0 ? Math.round(sum('flatB') / sum('flatA') * 100) / 100 : 1, flatLevel = sum('flatN') ? sum('flatB') / sum('flatN') : 0;
  const worst = frames.reduce((m, f) => Math.min(m, f.ssimMin), 1), mean = blocks ? sum('ssimSum') / blocks : 1;
  const colorN = sum('colorN'), colorMean = colorN ? Math.round(sum('colorSum') / colorN * 100) / 100 : 0, colorWorst = Math.round(frames.reduce((m, f) => Math.max(m, f.colorWorst), 0) * 10) / 10;
  const change = edgeA > 0 && frames.length ? Math.round((edgeB / edgeA - 1) * 1000) / 10 : null;
  const L = QUALITY_LIMITS, flags: QualityFlag[] = [];
  if (haloPct > L.haloPct) flags.push('HALOS');
  if (clippedPct > L.clippedPct) flags.push('CLIPPED_STROKES');
  if (flatNoiseRatio > L.flatNoiseRatio && flatLevel > L.flatLevel) flags.push('NOISE_AMPLIFIED');
  if (blocks && (worst < L.worstBlockSsim || mean < L.meanBlockSsim)) flags.push('STRUCTURE_CHANGED');
  if (colorN && (colorMean > L.colorMean || colorWorst > L.colorWorstBlock)) flags.push('COLOR_SHIFT');
  if (time && time.staticPx > 1000 && time.shimmerRatio > L.shimmerRatio) flags.push('SHIMMER');
  if (time && time.movingPx > 1000 && time.ghostPct > L.ghostPct) flags.push('GHOSTING');
  const verdict = flags.length ? 'ARTIFACTS_DETECTED' as const : change !== null && Math.abs(change) < 3 ? 'LITTLE_VISIBLE_CHANGE' as const : 'NO_ARTIFACTS_DETECTED' as const;
  const words: Record<QualityFlag, string> = {HALOS: `halos around ${haloPct} % of edges`, CLIPPED_STROKES: `${clippedPct} % of stroke pixels clipped to pure black or white`, NOISE_AMPLIFIED: `flat areas ${flatNoiseRatio}× noisier`, STRUCTURE_CHANGED: `text structure changed (worst block similarity ${worst.toFixed(2)})`, COLOR_SHIFT: `colors shifted (worst area ${colorWorst})`, SHIMMER: `static areas flicker ${time?.shimmerRatio}× more`, GHOSTING: `${time?.ghostPct} % of moving pixels trail the previous frame`};
  const summary = flags.length ? `Problems found: ${flags.map(f => words[f]).join('; ')}. Keep the original or try a gentler setting.` : verdict === 'LITTLE_VISIBLE_CHANGE' ? 'Little visible change: edges are about as strong as before. No artifacts were detected in the sampled text and chart areas.' : `No halos, clipping, noise, color or flicker problems were detected in the sampled text and chart areas; the edge statistic changed ${change! >= 0 ? '+' : ''}${change} % (an edge measure, not perceived quality). Compare Before/After to judge readability.`;
  return {algorithm: QUALITY_ALGORITHM, framesCompared: frames.length, textBlocks: blocks, edgeStatisticChangePct: change, haloPct, clippedPct, flatNoiseRatio, flatNoiseLevel: Math.round(flatLevel * 100) / 100, structure: {worstBlockSsim: Math.round(worst * 1000) / 1000, meanBlockSsim: Math.round(mean * 1000) / 1000}, color: {meanShift: colorMean, worstBlockShift: colorWorst}, temporal: time ? {shimmerRatio: time.shimmerRatio, ghostPct: time.ghostPct, staticSamples: time.staticPx, movingSamples: time.movingPx} : null, flags, verdict, summary};
}
