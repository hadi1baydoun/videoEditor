/**
 * The single camera of a photo film ("the view keeps pushing forward and pulling back").
 *
 * Confirmed causes in the old Shot: every element had its own zoom (in-out-in between elements), a 0.4 % push on every
 * beat, a focus-dependent depth bump, card lifts with a bounce, a hold micro-drift, and every shot restarted its own path.
 *
 * Rules enforced here (§15), shared by the server planner and the renderer:
 * - Only the rig writes the camera transform. Pops, counters, chart chases, cursors and transitions request intents.
 * - One smooth camera path per shot, computed once from keyframes (move / hold segments) before rendering.
 * - Within a shot the zoom moves in ONE direction only: push presets only in, pull presets only out, FLAT presets keep
 *   their scale. Elements of different sizes are covered by one framing of their union, or a lateral truck at a constant
 *   scale (or the planner splits the shot).
 * - The camera is still while viewers read; movement happens between holds. Nothing reacts to the music's beats.
 * - A cut to the same screen continues from where the previous shot ended (no reset).
 * - Layer lifts have no bounce by default (ease-out or critically damped).
 * - The motion guard samples the path per frame (zoom reversals, speed peaks, motion inside holds, jumps) and re-plans the
 *   shot when ANY of them fails (rotation locked and a slower move, then a static framing) — every threshold comes from the
 *   tune. The film-level guard (motion.ts) then checks the same path together with transitions, layers and cuts.
 * Plain TypeScript (no React, no Remotion) so the server can run the same rig for planning and the review's camera graph.
 */
import {CAMERA_PRESETS, type CameraPreset, type Pose, type Ramp, type Tune, type ZoomDirection} from './catalog.js';
import type {Box} from './types.js';

const DEG = Math.PI / 180;
export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const lerp = (p: number, a: number, b: number) => a + (b - a) * p;

// ── Curves ───────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A cubic-bezier easing (the same curve CSS / Remotion's Easing.bezier use). */
export function bezier(x1: number, y1: number, x2: number, y2: number) {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx, cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const X = (t: number) => ((ax * t + bx) * t + cx) * t, Y = (t: number) => ((ay * t + by) * t + cy) * t, dX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  return (p: number) => {
    if (p <= 0) return 0; if (p >= 1) return 1;
    let t = p; for (let i = 0; i < 8; i++) {const e = X(t) - p, d = dX(t); if (Math.abs(e) < 1e-6 || Math.abs(d) < 1e-6) break; t -= e / d;}
    t = clamp01(t); return Y(t);
  };
}
/** A critically damped spring (no overshoot): monotonic from 0 to 1. */
export const critical = (k = 8) => {const n = 1 - (1 + k) * Math.exp(-k); return (p: number) => p <= 0 ? 0 : p >= 1 ? 1 : (1 - (1 + k * p) * Math.exp(-k * p)) / n;};
const RAMPS: Record<Ramp, (p: number) => number> = {SMOOTH: bezier(0.33, 0, 0.2, 1), RAMP: bezier(0.7, 0, 0.3, 1), FAST_START: bezier(0.12, 0.8, 0.2, 1), LINEAR: p => clamp01(p), SLOW_START: bezier(0.55, 0, 0.25, 1)};
const TUNE_EASE: Record<string, ((p: number) => number) | null> = {SMOOTH: null, GENTLE: bezier(0.4, 0, 0.4, 1), SNAPPY: bezier(0.2, 0.9, 0.1, 1), LINEAR: p => clamp01(p), SPRING: critical(7)};
export const easeOutCubic = (p: number) => 1 - (1 - clamp01(p)) ** 3;
export const easeInCubic = (p: number) => clamp01(p) ** 3;
/** Lift curves for layers (§14): ease-out / critically damped by default; overshoot only when SPRING is chosen (≤ tune.overshoot). */
export function liftCurve(kind: string, overshoot: number) {
  if (kind === 'LINEAR') return (p: number) => clamp01(p);
  if (kind === 'CRITICAL') return critical(8);
  if (kind === 'SPRING') {const o = Math.max(0, Math.min(0.06, overshoot)); return (p: number) => {const q = clamp01(p); return q >= 1 ? 1 : easeOutCubic(q) + o * Math.sin(Math.PI * q) * (1 - q);};}
  return easeOutCubic;
}

// ── Projection (the browser's own 3D math for the photo plane) ──────────────────────────────────────────────────────
export type Cam = {rx: number; ry: number; rz: number; tx: number; ty: number; tz: number; cx: number; cy: number; W: number; H: number; P: number};
/**
 * A point of the photo plane (u, v in plane px, w = height above it) projected to the screen exactly as the browser does it:
 * rotateZ → rotateY → rotateX about the plane's origin, the plane's translation, then the perspective (origin 50 % 40 %).
 */
export const project = (c: Cam, u: number, v: number, w: number) => {
  const x = u - c.cx, y = v - c.cy, sz = Math.sin(c.rz * DEG), cz = Math.cos(c.rz * DEG), sy = Math.sin(c.ry * DEG), cyr = Math.cos(c.ry * DEG), sx = Math.sin(c.rx * DEG), cx = Math.cos(c.rx * DEG);
  const x1 = x * cz - y * sz, y1 = x * sz + y * cz, x2 = x1 * cyr + w * sy, z2 = -x1 * sy + w * cyr, y3 = y1 * cx - z2 * sx, z3 = y1 * sx + z2 * cx;
  const X = c.W / 2 + x2 + c.tx, Y = c.H / 2 + y3 + c.ty, Z = z3 + c.tz, k = c.P / Math.max(1, c.P - Z);
  return {x: c.W / 2 + (X - c.W / 2) * k, y: c.H * 0.4 + (Y - c.H * 0.4) * k, z: Z};
};
/** The in-plane shift that keeps a slab raised by z exactly over its own footprint on screen under the camera's tilt. */
export const liftOffset = (z: number, cam: {rx: number; ry: number; rz: number}) => {const a1 = -z * Math.tan(cam.ry * DEG), b1 = z * Math.tan(cam.rx * DEG) / Math.cos(cam.ry * DEG), rz = cam.rz * DEG;
  return {a: a1 * Math.cos(rz) + b1 * Math.sin(rz), b: -a1 * Math.sin(rz) + b1 * Math.cos(rz)};};

/** Where the reveal of a measured chart line has reached at progress q (fractions of the chart box). */
export function chartHeadAt(path: number[] | undefined, q: number) {
  const pts: Array<[number, number]> = []; for (let k = 0; k + 1 < (path?.length ?? 0); k += 2) pts.push([path![k], path![k + 1]]); if (pts.length < 2) return null;
  const pos = clamp01(q) * (pts.length - 1), i = Math.min(pts.length - 2, Math.floor(pos)), fr = pos - i;
  return {x: lerp(fr, pts[i][0], pts[i + 1][0]), y: lerp(fr, pts[i][1], pts[i + 1][1]), done: q >= 1, index: i};
}

// ── The rig ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface RigPop {box: Box; ctx?: Box; depth: number; result: boolean; chart?: number[] | null}
export interface RigEnd {photoId: string; win: {cx: number; cy: number; w: number}; rot: {rx: number; ry: number; rz: number}; dir: ZoomDirection}
export interface RigInput {
  W: number; H: number; fps: number; frames: number; photo: {id: string; width: number; height: number; sharpW?: number}; view: Box; pops: RigPop[];
  preset: string; mode: 'FLY' | 'MACRO' | 'SCROLL'; tune: Tune; safe: {x0: number; x1: number; y0: number; y1: number}; loose?: boolean;
  intensity: number; perspective: number; trajectory?: 'CRANE' | 'DIVE' | null; dutch?: number;
  emerge?: boolean; toVoid?: boolean; chase?: number | null; rack?: boolean; prev?: RigEnd | null; continuity?: boolean;
  /** CHAIN: the boxes light up one after another this many frames apart. */ stagger?: number;
}
type Win = {cx: number; cy: number; w: number};
type Rot = {rx: number; ry: number; rz: number};
type Key = {win: Win; rot: Rot; tz: number};
type Segment = {t0: number; t1: number; kind: 'MOVE' | 'HOLD'; a: Key; b: Key; ease: (p: number) => number; follow?: boolean};
export interface CamState {rx: number; ry: number; rz: number; tz: number; P: number; S: number; TX: number; TY: number; opacity: number; fast: number; win: Win}
export interface RigReport {direction: ZoomDirection; reversals: number; peakSpeed: number; holdMotion: number; jumps: number; fixes: string[]; mode: string; scale: number[]}
export interface Rig {
  cw: number; ch: number; cx: number; cy: number; frames: number; dir: ZoomDirection; preset: string; fast: boolean;
  lifts: Array<{start: number; rise: number}>; reveal: {pop: number; start: number; frames: number} | null;
  camera: (f: number) => CamState; focus: (f: number) => {y: number; band: number}; accent: number; end: RigEnd; report: RigReport; segments: Array<{t0: number; t1: number; kind: 'MOVE' | 'HOLD'}>;
  /** The subject's apparent size on screen per frame (px): the camera's visible zoom, used by the film-level motion guard. */ apparent: number[];
}

const scalePose = (p: Pose, k: number): Rot => ({rx: p.rx * k, ry: p.ry * k, rz: p.rz * k});
const mixRot = (p: number, a: Rot, b: Rot): Rot => ({rx: lerp(p, a.rx, b.rx), ry: lerp(p, a.ry, b.ry), rz: lerp(p, a.rz, b.rz)});
/** Zoom is interpolated in log space (perceptually even), centres linearly — both monotonic in p. */
const mixWin = (p: number, a: Win, b: Win): Win => ({cx: lerp(p, a.cx, b.cx), cy: lerp(p, a.cy, b.cy), w: a.w * Math.pow(b.w / Math.max(1e-6, a.w), p)});

export function makeRig(input: RigInput): Rig {
  const first = build(input, {lockRotation: false, damp: 1, slow: 1});
  if (first.ok) return first.rig;
  // Motion guard re-plan 1: the rotation no longer changes during moves (only the framing does) — the zoom can then only
  // move one way — and moves take half again as long (no jumps). Re-plan 2: a calmer, static framing.
  const second = build(input, {lockRotation: true, damp: first.damp, slow: 1.5});
  if (second.ok) {second.rig.report.fixes.unshift(...first.rig.report.fixes, 'rotation locked and the move slowed'); return second.rig;}
  const third = build({...input, preset: 'STATIC_HOLD', emerge: false}, {lockRotation: true, damp: 0.5, slow: 1.5});
  third.rig.report.fixes.unshift(...first.rig.report.fixes, ...second.rig.report.fixes, 'replaced by a static framing');
  return third.rig;
}

function build(input: RigInput, opt: {lockRotation: boolean; damp: number; slow: number}): {ok: boolean; rig: Rig; damp: number} {
  const {W, H, fps, photo, view: v, tune} = input, d = Math.max(2, Math.round(input.frames)), sec = (s: number) => s * fps;
  const portrait = H > W;
  // The photo plane: the framed view fills the picture (a little more than the frame), whatever the photo's size.
  const scale = Math.min((portrait ? W * 1.25 : W * 1.08) / (v.w * photo.width), (portrait ? H * 0.95 : H * 1.25) / (v.h * photo.height));
  const cw = photo.width * scale, ch = photo.height * scale, cx = (v.x + v.w / 2) * cw, cy = (v.y + v.h / 2) * ch;
  // Emerging openings move in; the last shot into the void moves out — never against its own direction.
  let presetId = CAMERA_PRESETS[input.preset] ? input.preset : 'PUSH_3D';
  if (input.emerge && CAMERA_PRESETS[presetId].dir === 'OUT') presetId = 'PUSH_3D';
  if (input.toVoid && CAMERA_PRESETS[presetId].dir !== 'OUT') presetId = 'PULL_BACK';
  if (input.chase != null && input.pops[input.chase]?.chart?.length) presetId = 'CHART_CHASE';
  if (input.mode === 'SCROLL') presetId = 'SCROLL';
  if (input.rack && input.pops.length >= 2) presetId = 'RACK_FOCUS';
  const pre: CameraPreset = CAMERA_PRESETS[presetId], k = input.intensity * tune.cameraIntensity * opt.damp;
  const ease = TUNE_EASE[tune.easing] ?? RAMPS[pre.ramp];
  const safe = input.safe, sw = Math.max(1, safe.x1 - safe.x0), sh = Math.max(1, safe.y1 - safe.y0), aspect = sw / sh;
  const P0 = W * 0.95 * input.perspective * tune.perspective * (pre.lens / 35), P1 = pre.perspectiveTo ? P0 * pre.perspectiveTo : P0;
  const px = (b: Box) => ({x0: b.x * cw, y0: b.y * ch, x1: (b.x + b.w) * cw, y1: (b.y + b.h) * ch});
  const pops = input.pops, n = pops.length;
  // ── Window sizes (plane px) ──
  // Zoom limits: the window is never wider than the screen / zoomFloor (no whole-desktop framing), never
  // narrower than the screen / zoomMax; the sharp limit only applies inside that band.
  const wFloor = cw / Math.max(1, tune.zoomFloor), wHold = cw / Math.max(tune.zoomFloor, tune.holdZoom), wTight = cw / Math.max(tune.holdZoom, tune.zoomMax);
  const sharpMin = Math.min(wFloor, Math.max(0.02, input.photo.sharpW ?? 0) * cw);
  const clampW = (w: number) => Math.min(wFloor, Math.max(wTight, sharpMin, w));
  const fill = input.mode === 'MACRO' ? tune.macroElementWidth : tune.cardFill;
  const need = (boxes: Box[], margin = 0.12) => {const r = boxes.map(px), x0 = Math.min(...r.map(q => q.x0)), y0 = Math.min(...r.map(q => q.y0)), x1 = Math.max(...r.map(q => q.x1)), y1 = Math.max(...r.map(q => q.y1));
    return {cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: Math.max((x1 - x0) * (1 + 2 * margin), (y1 - y0) * (1 + 2 * margin) * aspect)};};
  // A reading framing: the active card(s) fill `fill` of the frame width, inside the zoom band; ok = it reads at holdZoom or closer.
  const fit = (boxes: Box[]) => {const u = need(boxes), r = boxes.map(px), bw = Math.max(...r.map(q => q.x1)) - Math.min(...r.map(q => q.x0)), w = clampW(Math.max(u.w, bw / Math.max(0.2, fill)));
    return {win: {cx: u.cx, cy: u.cy, w}, ok: Math.max(u.w, bw / 0.75) <= wHold * 1.02};};
  const popBoxes = pops.map(q => q.ctx ? [q.box, q.ctx] : [q.box]);
  const viewWin: Win = (() => {const u = need([v], input.loose ? 0.02 : 0.04); return {cx: u.cx, cy: u.cy, w: clampW(Math.min(u.w, wHold))};})();
  // ── Holds: one framing of the union, or a lateral truck at one constant scale ──
  let holds: Array<{win: Win; pops: number[]}> = [], mode = 'UNION';
  if (!n) holds = [{win: viewWin, pops: []}];
  else {
    // One framing of all cards when it still reads close; otherwise the camera trucks card → card at one constant close scale.
    const union = fit(popBoxes.flat());
    if (union.ok || n === 1) holds = [{win: union.win, pops: pops.map((_, i) => i)}];
    else {
      mode = 'TRUCK';
      const each = popBoxes.map(b => fit(b).win), wConst = clampW(Math.max(...each.map(e => e.w)));
      holds = each.map((e, i) => ({win: {cx: e.cx, cy: e.cy, w: wConst}, pops: [i]}));
    }
  }
  const front = 0.3, rotHold = scalePose(pre.to, k * front), rotFrom = scalePose(pre.from, k), rotOutEnd = scalePose(pre.to, k), rotOutHold = scalePose(pre.from, k * front);
  const dutch = input.dutch ?? 0, withDutch = (r: Rot): Rot => ({...r, rz: r.rz + dutch});
  // Versions made together fly differently: a sideways crane or a centred dive — added to the move only, never to a hold.
  const traj = input.trajectory, swing = (r: Rot, sign: number): Rot => traj === 'CRANE' ? {rx: r.rx + 6 * sign * opt.damp, ry: r.ry - 12 * sign * opt.damp, rz: r.rz} : r, dive = traj === 'DIVE' ? -0.2 * opt.damp : 0;
  const tzHold = pre.to.tz, tzFrom = pre.from.tz;
  const push = Math.max(1, (pre.push ?? tune.pushAmount) ** opt.damp);
  const moveF = Math.max(2, Math.min(sec(tune.moveSeconds / tune.cameraSpeed) * opt.slow / (pre.fast ? 2 : 1), d * 0.45));
  const segs: Segment[] = [];
  const key = (win: Win, rot: Rot, tz: number): Key => ({win, rot: withDutch(rot), tz});
  const lifts: Array<{start: number; rise: number}> = pops.map(() => ({start: d, rise: Math.max(2, sec(tune.liftSeconds))}));
  const offset = (w: Win, p: Pose): Win => ({cx: w.cx + p.dx * w.w, cy: w.cy + p.dy * w.w / aspect, w: w.w});
  let reveal: Rig['reveal'] = null, dir: ZoomDirection = pre.dir, focusPath: ((f: number) => number) | null = null;
  const prev = input.continuity !== false && input.prev && input.prev.photoId === photo.id && tune.continuity ? input.prev : null;
  const prevWin = prev ? {cx: prev.win.cx * cw, cy: prev.win.cy * ch, w: clampW(prev.win.w * cw)} : null;
  const startFrom = (fallback: Key): Key => prevWin ? key(prevWin, {rx: prev!.rot.rx, ry: prev!.rot.ry, rz: prev!.rot.rz - dutch}, fallback.tz) : fallback;
  const chartPop = input.chase != null ? pops[input.chase] : null;
  if (presetId === 'CHART_CHASE' && chartPop?.chart?.length) {
    // §7D: start close (no push first), follow the light drawing the real line at a constant scale, then crane back once.
    // Close on the chart (tune.chaseZoom), panning with the light along the line, then one pull-back to tune.chaseBackZoom.
    const a = Math.round(d * 0.6), b0 = px(chartPop.box), wc = clampW(Math.min(cw / Math.max(1, tune.chaseZoom), Math.max((b0.x1 - b0.x0) * 0.55, (b0.y1 - b0.y0) * 1.1 * aspect)));
    const headAt = (f: number): Win => {const h = chartHeadAt(chartPop.chart!, RAMPS.SMOOTH(f / Math.max(1, a))) ?? {x: 0.5, y: 0.5}; return {cx: Math.min(b0.x1 - wc * 0.3, Math.max(b0.x0 + wc * 0.3, b0.x0 + h.x * (b0.x1 - b0.x0))), cy: b0.y0 + h.y * (b0.y1 - b0.y0), w: wc};};
    const rotA = scalePose(pre.from, k * 0.6), endWin = (() => {const u = need([chartPop.box], 0.08); return {cx: u.cx, cy: u.cy, w: Math.max(wc * 1.05, clampW(Math.min(cw / Math.max(1, tune.chaseBackZoom), Math.max(u.w, wc * 1.2))))};})();
    segs.push({t0: 0, t1: a, kind: 'MOVE', a: key(headAt(0), rotA, 0), b: key(headAt(a), rotA, 0), ease: p => p, follow: true});
    (segs[0] as Segment & {path?: (f: number) => Win}).path = headAt;
    segs.push({t0: a, t1: d, kind: 'MOVE', a: key(headAt(a), rotA, 0), b: key(endWin, scalePose(pre.to, k), 0), ease: RAMPS.SMOOTH});
    reveal = {pop: input.chase!, start: 0, frames: a}; dir = 'OUT';
    pops.forEach((_, i) => {lifts[i] = {start: i === input.chase ? 0 : a, rise: Math.max(2, sec(tune.liftSeconds))};});
  } else if (presetId === 'SCROLL') {
    const w = clampW(v.w * cw), h = w / aspect, top = v.y * ch + h / 2, bottom = Math.max(top, (v.y + v.h) * ch - h / 2), cx0 = cx;
    const a = Math.round(d * 0.12), b = Math.round(d * 0.88), r = scalePose(pre.to, k);
    segs.push({t0: 0, t1: a, kind: 'HOLD', a: key({cx: cx0, cy: top, w}, r, 0), b: key({cx: cx0, cy: top, w}, r, 0), ease: p => p});
    segs.push({t0: a, t1: b, kind: 'MOVE', a: key({cx: cx0, cy: top, w}, r, 0), b: key({cx: cx0, cy: bottom, w}, r, 0), ease: RAMPS.LINEAR});
    segs.push({t0: b, t1: d, kind: 'HOLD', a: key({cx: cx0, cy: bottom, w}, r, 0), b: key({cx: cx0, cy: bottom, w}, r, 0), ease: p => p});
    pops.forEach((q, i) => {const y = (q.box.y + q.box.h / 2) * ch, p = clamp01((y - top) / Math.max(1, bottom - top)); lifts[i] = {start: Math.round(a + p * (b - a)), rise: Math.max(2, sec(tune.liftSeconds))};});
    dir = 'FLAT';
  } else if (presetId === 'RACK_FOCUS' || presetId === 'STATIC_HOLD') {
    const all = n ? need(popBoxes.flat()) : null, hk = key(holds.length > 1 && all ? {cx: all.cx, cy: all.cy, w: clampW(Math.max(holds[0].win.w, all.w))} : holds[0].win, rotHold, tzHold);
    segs.push({t0: 0, t1: d, kind: 'HOLD', a: hk, b: hk, ease: p => p}); dir = 'FLAT';
    const slot = n ? (d - sec(0.2)) / n : d; pops.forEach((_, i) => {lifts[i] = {start: Math.round(sec(0.2) + i * slot), rise: Math.max(2, sec(tune.liftSeconds))};});
    if (presetId === 'RACK_FOCUS' && n >= 2) {const y0 = (pops[0].box.y + pops[0].box.h / 2) * ch, y1 = (pops[1].box.y + pops[1].box.h / 2) * ch; focusPath = f => lerp(RAMPS.SMOOTH((f - d * 0.4) / (d * 0.25)), y0, y1);
      lifts[0] = {start: Math.round(sec(0.15)), rise: lifts[0].rise}; lifts[1] = {start: Math.round(d * 0.45), rise: lifts[1].rise};}
  } else if (pre.dir === 'OUT' && !prevWin) {
    // Pull presets: hold (the elements lift and are read while the camera is still), then one move outward.
    const h = holds[0].win, end = offset({...h, w: Math.max(h.w, Math.min(h.w * push, wFloor))}, pre.to), m = input.toVoid ? Math.max(moveF, Math.min(sec(0.9), d * 0.45)) : moveF;
    const hk = key(h, rotOutHold, tzFrom), ek = key(end, swing(rotOutEnd, -1), pre.to.tz);
    segs.push({t0: 0, t1: d - m, kind: 'HOLD', a: hk, b: hk, ease: p => p});
    segs.push({t0: d - m, t1: d, kind: 'MOVE', a: hk, b: ek, ease});
    const lead = Math.min(sec(0.2), (d - m) * 0.1), slot = n ? (input.stagger && n > 1 ? Math.min(input.stagger, (d - m - lead) / n) : (d - m - lead) / n) : 0; pops.forEach((_, i) => {lifts[i] = {start: Math.round(lead + i * slot), rise: Math.max(2, Math.min(sec(tune.liftSeconds), slot * 0.6))};});
  } else {
    // Push / flat presets: one move onto the first hold, then still holds (a truck at constant scale between elements).
    const h0 = holds[0].win;
    let s0: Win = pre.dir === 'IN' ? offset({...h0, w: Math.max(h0.w, Math.min(h0.w * push, wFloor))}, pre.from) : pre.dir === 'FLAT' ? offset(h0, pre.from) : h0;
    if (presetId === 'DOLLY_ZOOM' || presetId === 'BULLET_ORBIT' || presetId === 'TILT') s0 = {...h0};
    const startKey = startFrom(key(s0, swing(rotFrom, 1), tzFrom));
    if (prevWin) dir = prevWin.w > h0.w * 1.001 ? 'IN' : prevWin.w < h0.w * 0.999 ? 'OUT' : 'FLAT';
    const m = holds.length > 1 ? Math.min(moveF, d * 0.25) : moveF;
    segs.push({t0: 0, t1: m, kind: 'MOVE', a: startKey, b: key(h0, rotHold, tzHold), ease});
    const between = holds.length > 1 ? Math.max(2, Math.min(sec(0.5 / tune.cameraSpeed), (d - m) / holds.length * 0.3)) : 0;
    const slot = (d - m) / holds.length;
    holds.forEach((h, i) => {
      const t0 = Math.round(m + i * slot), t1 = Math.round(m + (i + 1) * slot - (i < holds.length - 1 ? between : 0)), hk = key(h.win, rotHold, tzHold);
      segs.push({t0, t1, kind: 'HOLD', a: hk, b: hk, ease: p => p});
      if (i < holds.length - 1) segs.push({t0: t1, t1: Math.round(m + (i + 1) * slot), kind: 'MOVE', a: hk, b: key(holds[i + 1].win, rotHold, tzHold), ease: RAMPS.SMOOTH});
      const inner = h.pops.length ? (t1 - t0) / h.pops.length : 0;
      const step = input.stagger && h.pops.length > 1 ? Math.min(input.stagger, inner) : inner;
      h.pops.forEach((pi, j) => {lifts[pi] = {start: Math.round(t0 + j * step), rise: Math.max(2, Math.min(sec(tune.liftSeconds), Math.max(2, step * 0.6)))};});
    });
    if (presetId === 'DOLLY_ZOOM') dir = 'FLAT';
  }
  // ── Per-frame camera ──
  const segAt = (f: number) => segs.find(s => f >= s.t0 && f < s.t1) ?? segs[segs.length - 1];
  const keyAt = (f: number): {win: Win; rot: Rot; tz: number; p: number} => {
    const s = segAt(f), span = Math.max(1, s.t1 - s.t0), p = s.kind === 'HOLD' ? 0 : s.ease(clamp01((f - s.t0) / span)), path = (s as Segment & {path?: (f: number) => Win}).path;
    const win = path ? path(f) : mixWin(p, s.a.win, s.b.win);
    const rot = opt.lockRotation && s.kind === 'MOVE' && !path ? s.b.rot : mixRot(p, s.a.rot, s.b.rot);
    return {win, rot, tz: lerp(p, s.a.tz, s.b.tz), p};
  };
  const moving = segs.some(s => s.kind === 'MOVE');
  const raised = (win: Win) => pops.filter(q => {const c = px(q.box); return c.x0 >= win.cx - win.w && c.x1 <= win.cx + win.w;}).map(q => ({b: px(q.box), z: q.depth}));
  // The emergence and a dolly zoom's perspective change belong to the first move only — never to a reading hold.
  const firstMove = segs[0]?.kind === 'MOVE' ? segs[0] : null, emergeF = firstMove ? Math.max(2, firstMove.t1) : sec(1.2);
  const frame = (f: number): CamState => {
    const kk = keyAt(f), P = lerp(firstMove ? firstMove.ease(clamp01(f / Math.max(1, firstMove.t1))) : 0, P0, P1), cam0: Cam = {rx: kk.rot.rx, ry: kk.rot.ry, rz: kk.rot.rz, tx: 0, ty: 0, tz: 0, cx, cy, W, H, P};
    const nearest = Math.max(...[[0, 0], [cw, 0], [0, ch], [cw, ch]].map(([u, w0]) => project(cam0, u, w0, 0).z)) + 100 * (W / 1920);
    const tzBase = Math.min(kk.tz * W, P * 0.72 - nearest);
    const cam: Cam = {...cam0, tz: tzBase}, wh = kk.win.w / aspect;
    const pts = [[kk.win.cx - kk.win.w / 2, kk.win.cy - wh / 2], [kk.win.cx + kk.win.w / 2, kk.win.cy - wh / 2], [kk.win.cx - kk.win.w / 2, kk.win.cy + wh / 2], [kk.win.cx + kk.win.w / 2, kk.win.cy + wh / 2]].map(([u, w0]) => project(cam, u, w0, 0));
    for (const r of raised(kk.win)) {const o = liftOffset(r.z, cam); for (const [u, w0] of [[r.b.x0, r.b.y0], [r.b.x1, r.b.y0], [r.b.x0, r.b.y1], [r.b.x1, r.b.y1]]) if (u >= kk.win.cx - kk.win.w / 2 && u <= kk.win.cx + kk.win.w / 2) pts.push(project(cam, u + o.a, w0 + o.b, r.z));}
    const bx0 = Math.min(...pts.map(q => q.x)), bx1 = Math.max(...pts.map(q => q.x)), by0 = Math.min(...pts.map(q => q.y)), by1 = Math.max(...pts.map(q => q.y));
    const S = Math.max(0.2, Math.min(sw / Math.max(1, bx1 - bx0), sh / Math.max(1, by1 - by0)));
    const TX = (safe.x0 + safe.x1) / 2 - S * (bx0 + bx1) / 2, TY = (safe.y0 + safe.y1) / 2 - S * (by0 + by1) / 2;
    // The opening rises out of the void; the last shot pulls back into it (offsets after the framing, so they read as moves).
    const e = input.emerge ? easeOutCubic(f / emergeF) : 1, vanish = input.toVoid ? easeInCubic((f - (d - Math.min(sec(0.73), d * 0.4))) / Math.min(sec(0.73), d * 0.4)) : 0;
    const first = segs[0], diveP = dive && first.kind === 'MOVE' && dir === 'IN' && f < first.t1 ? 1 - first.ease(f / Math.max(1, first.t1)) : 0;
    const tz = tzBase - (1 - e) * 0.55 * W - vanish * 0.7 * W + dive * W * diveP;
    return {rx: kk.rot.rx, ry: kk.rot.ry, rz: kk.rot.rz, tz, P, S, TX, TY, opacity: Math.min(1, e * 1.6, 1 - vanish), fast: 0, win: kk.win};
  };
  // ── Motion guard (§15): sample the whole path once ──
  const states: CamState[] = [], apparent: number[] = [];
  const subject = holds[0].win, sh0 = subject.w / aspect;
  for (let f = 0; f < d; f++) {
    const s = frame(f); states.push(s);
    const cam: Cam = {rx: s.rx, ry: s.ry, rz: s.rz, tx: 0, ty: 0, tz: s.tz, cx, cy, W, H, P: s.P};
    const a = project(cam, subject.cx - subject.w / 2, subject.cy, 0), b = project(cam, subject.cx + subject.w / 2, subject.cy, 0), c2 = project(cam, subject.cx, subject.cy - sh0 / 2, 0), d2 = project(cam, subject.cx, subject.cy + sh0 / 2, 0);
    apparent.push(s.S * Math.hypot(b.x - a.x, b.y - a.y) + s.S * Math.hypot(d2.x - c2.x, d2.y - c2.y));
  }
  const tol = tune.guardReversal, report: RigReport = {direction: dir, reversals: 0, peakSpeed: 0, holdMotion: 0, jumps: 0, fixes: [], mode, scale: []};
  let trend = 0;
  for (let f = 1; f < d; f++) {
    const rel = (apparent[f] - apparent[f - 1]) / Math.max(1e-6, apparent[f - 1]);
    if (Math.abs(rel) > tol) {const sgn = Math.sign(rel); if (dir === 'IN' && sgn < 0 || dir === 'OUT' && sgn > 0) report.reversals++; else if (dir === 'FLAT') {if (trend && sgn !== trend) report.reversals++; trend = sgn;}}
    const a = states[f - 1], b = states[f], move = Math.hypot(b.TX - a.TX, b.TY - a.TY) / W + Math.abs(Math.log(b.S / a.S)) + Math.abs(b.rx - a.rx + b.ry - a.ry) / 90;
    b.fast = move * fps;
    report.peakSpeed = Math.max(report.peakSpeed, move * fps);
    if (segAt(f).kind === 'HOLD' && segAt(f - 1).kind === 'HOLD' && segAt(f) === segAt(f - 1)) report.holdMotion = Math.max(report.holdMotion, move);
    if (move > tune.guardJump && !pre.fast && !(input.emerge && f < emergeF) && !(input.toVoid && f > d * 0.5)) report.jumps++;
  }
  report.scale = apparent.filter((_, i) => i % Math.max(1, Math.round(d / 48)) === 0).map(x => Math.round(x));
  for (const s of states) s.fast = clamp01(s.fast / Math.max(0.05, tune.maxCameraSpeed));
  const tooFast = report.peakSpeed > tune.maxCameraSpeed && !pre.fast;
  if (tooFast) report.fixes.push(`camera peak ${report.peakSpeed.toFixed(2)} > ${tune.maxCameraSpeed} — calmer move`);
  if (report.reversals) report.fixes.push(`${report.reversals} zoom reversal${report.reversals > 1 ? 's' : ''}`);
  if (report.jumps) report.fixes.push(`${report.jumps} frame jump${report.jumps > 1 ? 's' : ''} over ${tune.guardJump}`);
  const holdShake = report.holdMotion > tune.guardHold;
  if (holdShake) report.fixes.push(`camera moved ${report.holdMotion.toFixed(4)} per frame while text was read`);
  const ok = !report.reversals && !report.jumps && !holdShake && (!tooFast || opt.damp < 0.6);
  const last = keyAt(d - 1), endRot = {rx: last.rot.rx, ry: last.rot.ry, rz: last.rot.rz};
  // The scene's living data can start later (into a still moment), never past its last reading part.
  if (tune.liveDelay > 0) for (const l of lifts) l.start = Math.max(l.start, Math.min(d - l.rise - 2, l.start + sec(tune.liveDelay)));
  const rig: Rig = {cw, ch, cx, cy, frames: d, dir, preset: presetId, fast: !!pre.fast, lifts, reveal, accent: Math.round(lifts.length ? lifts[lifts.length - 1].start + lifts[lifts.length - 1].rise : moving ? (segs.find(s => s.kind === 'MOVE')?.t1 ?? 0) : 0),
    camera: f => {const i = Math.max(0, Math.min(d - 1, Math.floor(f))), j = Math.min(d - 1, i + 1), q = clamp01(f - i), a = states[i], b = states[j]; if (q < 1e-3 || i === j) return a;
      // Sub-frame samples (motion blur) interpolate between two planned frames.
      return {rx: lerp(q, a.rx, b.rx), ry: lerp(q, a.ry, b.ry), rz: lerp(q, a.rz, b.rz), tz: lerp(q, a.tz, b.tz), P: lerp(q, a.P, b.P), S: lerp(q, a.S, b.S), TX: lerp(q, a.TX, b.TX), TY: lerp(q, a.TY, b.TY), opacity: lerp(q, a.opacity, b.opacity), fast: lerp(q, a.fast, b.fast), win: mixWin(q, a.win, b.win)};},
    focus: f => {const s = states[Math.max(0, Math.min(d - 1, Math.round(f)))], y = focusPath ? focusPath(f) : s.win.cy, hMax = Math.max(0, ...pops.map(q => q.box.h * ch));
      return {y, band: Math.max(s.win.w / aspect * 0.58, hMax * 1.2) * pre.dof * tune.dofBand};},
    end: {photoId: photo.id, win: {cx: last.win.cx / cw, cy: last.win.cy / ch, w: last.win.w / cw}, rot: endRot, dir}, report,
    segments: segs.map(s => ({t0: s.t0, t1: s.t1, kind: s.kind})), apparent};
  if (!ok && tooFast && opt.damp > 0.6) return {ok: false, rig, damp: Math.max(0.5, tune.maxCameraSpeed / report.peakSpeed)};
  return {ok, rig, damp: opt.damp};
}
