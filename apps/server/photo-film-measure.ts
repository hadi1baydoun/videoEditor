import {spawn} from 'node:child_process';
import type {FilmProps} from '../../packages/photofilm/types.js';

/**
 * The film is decoded at 10 fps as small grey frames;
 * per frame the motion (mean absolute difference to the previous frame, 0-255) and the share of near-black pixels are kept.
 * From them: still windows (≥ 0.7 s below the motion threshold), frozen frames (≥ 0.5 s identical), dark windows (near-black
 * > 55 % for > 1 s) — all outside text cards (TYPE, title, intro, CTA), which may hold still on a dark background.
 */
export const MEASURE_FPS = 10;
/** Mean absolute grey difference (0-255) between consecutive 10 fps frames below which a frame counts as "still". */
export const MOTION_THRESHOLD = 0.3;
/** Below this the two frames are identical (a frozen picture). */
export const FROZEN_THRESHOLD = 0.02;
/** A pixel darker than this (grey 0-255) is near-black. */
export const BLACK_LEVEL = 14;
const MW = 192, MH = 108;

export interface Span {from: number; to: number}
export interface FilmMeasures {
  seconds: number; motion: number[]; black: number[];
  /** Windows ≥ 0.7 s whose motion stays below the threshold (outside text cards), and their total seconds. */ still: Span[]; stillSeconds: number;
  /** Identical frames ≥ 0.5 s (outside text cards). */ frozen: Span[];
  /** Near-black share of the frame, averaged over the picture scenes (outside text cards), and the windows > 55 % for > 1 s. */ nearBlackAvg: number; dark: Span[];
  /** Mean grey (0-255) per frame, its average over the picture scenes and the windows under 45 for > 1 s. */ luma: number[]; averageLuma: number; dim: Span[];
  /** The decoded grey frames (192×108), for region checks. */ frames?: Buffer[];
  /** Windows > 0.3 s where the frame is only background (almost no detail), outside a deliberate black beat. */ empty?: Span[];
}

/** Grey 192×108 frames of a video at 10 fps (one Buffer per frame). */
export function greyFrames(ffmpeg: string, file: string, signal?: AbortSignal, rate = MEASURE_FPS): Promise<Buffer[]> {
  return new Promise((done, fail) => {
    const child = spawn(ffmpeg, ['-v', 'error', '-i', file, '-vf', `fps=${rate},scale=${MW}:${MH}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'], {windowsHide: true});
    const parts: Buffer[] = []; let size = 0;
    const stop = () => child.kill(); signal?.addEventListener('abort', stop, {once: true});
    child.stdout.on('data', (c: Buffer) => {parts.push(c); size += c.length;});
    child.on('error', fail);
    child.on('close', code => {signal?.removeEventListener('abort', stop); if (code !== 0) {fail(new Error(`frame decode failed (${code})`)); return;}
      const all = Buffer.concat(parts, size), n = Math.floor(all.length / (MW * MH)); done(Array.from({length: n}, (_, i) => all.subarray(i * MW * MH, (i + 1) * MW * MH)));});
  });
}
/** Seconds ranges of text cards (TYPE, intro / title / CTA cards): still and dark there is allowed. */
export const textSpans = (p: Pick<FilmProps, 'items' | 'fps'>): Span[] => p.items.filter(i => i.kind === 'TYPE' || i.kind === 'CARD' || i.kind === 'QUOTE').map(i => ({from: i.from / p.fps, to: (i.from + i.frames) / p.fps}));
const inside = (t: number, spans: Span[]) => spans.some(s => t >= s.from - 0.05 && t <= s.to + 0.05);
/** Runs of frames where test holds, at least minSeconds long, outside the excluded spans. */
export function runsOf(values: number[], test: (v: number) => boolean, minSeconds: number, exclude: Span[], rate = MEASURE_FPS): Span[] {
  const out: Span[] = []; let start = -1;
  const close = (end: number) => {if (start >= 0 && (end - start) / rate >= minSeconds - 1e-9) out.push({from: start / rate, to: end / rate}); start = -1;};
  values.forEach((v, i) => {const t = i / rate, ok = test(v) && !inside(t, exclude); if (ok && start < 0) start = i; else if (!ok) close(i);});
  close(values.length);
  return out;
}
/** The pure measures from per-frame motion and near-black values (exported for tests). */
export function measuresOf(motion: number[], black: number[], exclude: Span[], rate = MEASURE_FPS, luma: number[] = []): FilmMeasures {
  // A lower sampling rate sees more change per step: the threshold scales with the step length.
  const seconds = black.length / rate, k = MEASURE_FPS / rate;
  const still = runsOf(motion, v => v < MOTION_THRESHOLD * k, 0.7, exclude, rate), frozen = runsOf(motion, v => v < FROZEN_THRESHOLD, 0.5, exclude, rate), dark = runsOf(black, v => v > 0.55, 1.0001, exclude, rate);
  const picture = black.filter((_, i) => !inside(i / rate, exclude)), nearBlackAvg = picture.length ? picture.reduce((a, v) => a + v, 0) / picture.length : 0;
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const lit = luma.filter((_, i) => !inside(i / rate, exclude)), averageLuma = lit.length ? Math.round(lit.reduce((a, v) => a + v, 0) / lit.length * 10) / 10 : 0, dim = runsOf(luma, v => v < 45, 1.0001, exclude, rate);
  return {seconds, motion: motion.map(r2), black: black.map(v => Math.round(v * 1000) / 1000), still, stillSeconds: r2(still.reduce((a, s) => a + s.to - s.from, 0)), frozen, nearBlackAvg: Math.round(nearBlackAvg * 1000) / 1000, dark, luma: luma.map(r2), averageLuma, dim};
}
/** Measures a rendered film (motion, stillness, near-black) outside its text cards. */
export async function measureFilm(ffmpeg: string, file: string, exclude: Span[], signal?: AbortSignal, rate = MEASURE_FPS): Promise<FilmMeasures> {
  const frames = await greyFrames(ffmpeg, file, signal, rate), motion: number[] = [], black: number[] = [], luma: number[] = [];
  frames.forEach((fr, i) => {
    let dark = 0, sum = 0; for (let k = 0; k < fr.length; k++) {if (fr[k] < BLACK_LEVEL) dark++; sum += fr[k];}
    black.push(dark / fr.length); luma.push(sum / fr.length);
    if (!i) {motion.push(999); return;}
    const prev = frames[i - 1]; let d = 0; for (let k = 0; k < fr.length; k++) d += Math.abs(fr[k] - prev[k]);
    motion.push(d / fr.length);
  });
  if (motion.length > 1) motion[0] = motion[1];
  // A frame's detail is the mean difference between neighbouring pixels — a background-only frame
  // (a gradient, fog, a blurred plate with nothing on it) has almost none. A near-black frame is a deliberate beat, not empty.
  const W0 = 192, detail = frames.map(fr => {let d = 0, n = 0; for (let k = 1; k < fr.length; k++) {if (k % W0 === 0) continue; d += Math.abs(fr[k] - fr[k - 1]); n++;} return n ? d / n : 0;});
  const empty = runsOf(detail.map((v, i) => black[i] > 0.9 ? 99 : v), v => v < 1.1, 0.3001, [], rate);
  return {...measuresOf(motion, black, exclude, rate, luma), frames, empty};
}
/** Mean grey (0-255) of a region of a 192×108 measured frame (fractions of the frame). */
export function regionLuma(frame: Buffer, r: {x: number; y: number; w: number; h: number}) {
  const x0 = Math.max(0, Math.floor(r.x * MW)), x1 = Math.min(MW, Math.ceil((r.x + r.w) * MW)), y0 = Math.max(0, Math.floor(r.y * MH)), y1 = Math.min(MH, Math.ceil((r.y + r.h) * MH));
  let s = 0, n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {s += frame[y * MW + x]; n++;}
  return n ? s / n : 0;
}
/**
 * The energy rise of a mix into its drop (dB): the mean RMS level around the drop (−0.3…+1.0 s) over the mean level of the
 * window's opening (0.5…2.5 s, after the fade-in). env is an RMS envelope at 20 values per second.
 */
export function energyRise(env: number[], dropSeconds: number, openFrom = 0.5, openTo = 2.5): number | null {
  const avg = (a: number, b: number) => {const i0 = Math.max(0, Math.round(a * 20)), i1 = Math.min(env.length, Math.round(b * 20)); if (i1 <= i0) return null; let s = 0; for (let i = i0; i < i1; i++) s += env[i]; return s / (i1 - i0);};
  const open = avg(openFrom, openTo), drop = avg(dropSeconds - 0.3, dropSeconds + 1);
  if (open == null || drop == null || open <= 1e-6 || drop <= 1e-6) return null;
  return Math.round(20 * Math.log10(drop / open) * 10) / 10 || 0;
}
/** Average shot length of a film (seconds): all scenes, text cards included, as a viewer counts the cuts. */
export const averageShot = (p: Pick<FilmProps, 'items' | 'fps' | 'frames'>) => p.items.length ? Math.round(p.frames / p.fps / p.items.length * 100) / 100 : 0;
