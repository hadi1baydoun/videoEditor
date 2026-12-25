/**
 * The film-level motion guard. The rig guards one camera path; what the
 * viewer sees is more: the camera, the transitions' own zoom and shift, the raised layers floating, and the motion between
 * shots. This module measures all of it together, per frame, for every screen shot of the assembled film:
 * - REVERSAL: the visible zoom (camera × transition) changes direction inside a shot (pumping);
 * - JUMP: a frame-to-frame jump of the visible picture outside a transition and outside deliberate fast moves;
 * - HOLD_MOTION: the picture moves while an element is being read (camera, transition overlap);
 * - LAYER_MOTION: a raised card floats more than the reading limit (tune.breathe);
 * - CUT_REVERSAL: a push-in followed by a pull-back (or the reverse) across a cut that continues the camera on the same screen.
 * Fixes are applied to the scenes (a fresh framing with a hard cut, a calmer float, a hard cut instead of a transition, a
 * still framing) and the film is assembled again; whatever still fails is reported, never hidden. Shared by the server (every
 * render, review and preview) and the scene editor's live preview, so all of them show the same guarded film.
 */
import {assemble, type AssembleInput} from './assemble.js';
import {resolveTune} from './catalog.js';
import {planRigs} from './rig-plan.js';
import type {Rig} from './rig.js';
import {defaultIn, transitionFrames, transitionMotion} from './transitions.js';
import type {FilmItem, FilmProps, FilmPropsCore} from './types.js';

export type FilmBase = Omit<FilmPropsCore, 'frames' | 'items' | 'hits' | 'hitKinds' | 'beats' | 'musicBreak' | 'loopEnd'>;
export type MotionKind = 'REVERSAL' | 'JUMP' | 'HOLD_MOTION' | 'LAYER_MOTION' | 'CUT_REVERSAL';
export interface MotionIssue {item: number; id: string | null; kind: MotionKind; frame: number; value: number}
export interface Composed {props: FilmProps; rigs: Map<number, Rig>; issues: MotionIssue[]; report: string[]}
const WORDS: Record<MotionKind, string> = {REVERSAL: 'the visible zoom changes direction (pumping)', JUMP: 'the picture jumps between frames', HOLD_MOTION: 'the picture moves while text is read',
  LAYER_MOTION: 'raised cards float while text is read', CUT_REVERSAL: 'a push-in and a pull-back meet across a continuous cut'};

/** Every combined-motion problem of an assembled film (screen shots: camera × transition × layers, and the cuts between them). */
export function analyzeMotion(p: FilmProps, rigs: Map<number, Rig>): MotionIssue[] {
  const out: MotionIssue[] = [], W = p.width, fps = p.fps;
  p.items.forEach((item, i) => {
    if (item.kind !== 'SHOT') return;
    const rig = rigs.get(i); if (!rig) return;
    const t = resolveTune(p.tune, item.tune), d = item.frames, next = p.items[i + 1], id = item.id ?? null, first = i === 0, last = i === p.items.length - 1;
    const tin = defaultIn(item, p.style), tout = next ? defaultIn(next, p.style) : 'CUT', ti = first ? 0 : transitionFrames(tin, fps, t.transitionScale), to = last ? 0 : transitionFrames(tout, fps, t.transitionScale);
    const C: number[] = [], X: number[] = [], Y: number[] = [], seen: boolean[] = [];
    for (let f = 0; f < d; f++) {
      const m = transitionMotion({tin, tout, f, d, W, fps, first, last, scale: t.transitionScale, dir: rig.dir}), cam = rig.camera(f);
      C.push((rig.apparent[Math.min(f, rig.apparent.length - 1)] ?? 1) * m.scale); X.push((cam.TX + m.tx) / W); Y.push(cam.TY / W); seen.push(m.opacity > 0.3 && cam.opacity > 0.3);
    }
    const inTransition = (f: number) => f < ti || f >= d - to;
    // 1. Zoom direction of the visible picture (camera and transitions together).
    let wrong = 0, at = -1, worst = 0, trend = 0;
    for (let f = 1; f < d; f++) {
      if (!seen[f] || !seen[f - 1]) continue;
      const rel = (C[f] - C[f - 1]) / Math.max(1e-6, C[f - 1]); if (Math.abs(rel) <= t.guardReversal) continue;
      const sgn = Math.sign(rel), bad = rig.dir === 'IN' ? sgn < 0 : rig.dir === 'OUT' ? sgn > 0 : !!trend && sgn !== trend;
      if (rig.dir === 'FLAT') trend = sgn;
      if (bad) {wrong++; if (at < 0) at = f; worst = Math.max(worst, Math.abs(rel));}
    }
    if (wrong) out.push({item: i, id, kind: 'REVERSAL', frame: at, value: worst});
    // 2. Jumps outside transitions and deliberate fast presets (the opening's emergence and the last pull into the void excluded).
    const firstMove = rig.segments[0]?.kind === 'MOVE' ? rig.segments[0].t1 : 0, move = (f: number) => Math.hypot(X[f] - X[f - 1], Y[f] - Y[f - 1]) + Math.abs(Math.log(C[f] / Math.max(1e-6, C[f - 1])));
    if (!rig.fast) {let jumps = 0, jAt = -1, jMax = 0;
      for (let f = 1; f < d; f++) {if (!seen[f] || !seen[f - 1] || inTransition(f) || (item.emerge && f < firstMove) || (item.toVoid && f > d * 0.5)) continue; const m = move(f); if (m > t.guardJump) {jumps++; if (jAt < 0) jAt = f; jMax = Math.max(jMax, m);}}
      if (jumps) out.push({item: i, id, kind: 'JUMP', frame: jAt, value: jMax});}
    // 3. Reading windows: from each element's landed lift to the end of the camera hold it lands in.
    const breathe = t.breathe, px = W / 1920;
    let hold = 0, hAt = -1, layer = 0, lAt = -1;
    item.pops.forEach((pop, j) => {
      const l = rig.lifts[j]; if (!l || pop.kind === 'BAR' || pop.kind === 'CHART') return;
      const start = l.start + l.rise, seg = rig.segments.find(s => s.kind === 'HOLD' && start >= s.t0 && start < s.t1), end = Math.min(d - to, seg ? seg.t1 : d);
      for (let f = Math.max(1, start); f < end; f++) {
        if (!seen[f] || !seen[f - 1] || inTransition(f)) continue;
        const m = move(f); if (m > hold) {hold = m; hAt = f;}
        // The float of a raised card (film.tsx Pop): a slow sway of ±1.5 px and a tilt of ±0.6° (× breathe), at its size on screen.
        const cardPx = pop.w * rig.cw * rig.camera(f).S, v = (1.5 * px * breathe * 1.76 + cardPx / 2 * (0.6 * breathe * Math.PI / 180) * 1.3) / fps / W;
        if (v > layer) {layer = v; lAt = f;}
      }
    });
    if (hold > t.guardHold) out.push({item: i, id, kind: 'HOLD_MOTION', frame: hAt, value: hold});
    if (layer > t.guardHold) out.push({item: i, id, kind: 'LAYER_MOTION', frame: lAt, value: layer});
    // 4. A cut that continues the camera on the same screen must keep the zoom's direction.
    const prev = p.items[i - 1], prevRig = rigs.get(i - 1);
    if (prev?.kind === 'SHOT' && prevRig && prev.photoId === item.photoId && item.tin !== 'SMASH_CUT' && !item.fresh && t.continuity && (prevRig.dir === 'IN' && rig.dir === 'OUT' || prevRig.dir === 'OUT' && rig.dir === 'IN'))
      out.push({item: i, id, kind: 'CUT_REVERSAL', frame: 0, value: 1});
  });
  return out;
}

/**
 * Assembles a film and runs the combined motion guard on it: problems are fixed in the scenes (by id) and the film is assembled
 * again (at most twice); the report lists the rig's own re-plans, every fix and anything still failing.
 */
export function composeFilm(a: AssembleInput, base: FilmBase): Composed {
  const ids = new Set<string>(), withId = (s: FilmItem, i: number, prefix: string) => {let id = s.id ?? `${prefix}${i + 1}`; while (ids.has(id)) id = `${id}x`; ids.add(id); return {...s, id} as FilmItem;};
  const scenes = a.scenes.map((s, i) => withId(s, i, 's')), button = a.button ? withId(a.button, 0, 'button') : null, fixes: string[] = [];
  for (let round = 0; ; round++) {
    const asm = assemble({...a, scenes, button});
    const props: FilmProps = {...base, frames: asm.frames, items: asm.items, hits: asm.hits, hitKinds: asm.hitKinds, beats: asm.beats, musicBreak: asm.musicBreak, loopEnd: !!a.loop, music: base.music ? {...base.music, frames: asm.frames} : null};
    const rigs = planRigs(props), issues = analyzeMotion(props, rigs);
    let changed = false;
    if (round < 2) for (const q of issues) {
      const sc = [...scenes, ...(button ? [button] : [])].find(s => s.id === q.id); if (!sc || sc.kind !== 'SHOT') continue;
      const n = props.items.findIndex(x => x.id === sc.id) + 1;
      if (q.kind === 'CUT_REVERSAL' && !sc.fresh) {sc.fresh = true; sc.tin = 'CUT'; fixes.push(`scene ${n}: ${WORDS[q.kind]} — now a hard cut with its own framing`); changed = true;}
      else if (q.kind === 'LAYER_MOTION') {const b = resolveTune(base.tune, sc.tune).breathe, nb = Math.floor(b * resolveTune(base.tune, sc.tune).guardHold / q.value * 90) / 100;
        if (nb < b) {sc.tune = {...sc.tune, breathe: nb}; fixes.push(`scene ${n}: ${WORDS[q.kind]} — card float lowered to ${nb}`); changed = true;}}
      else if (q.kind === 'REVERSAL' || q.kind === 'JUMP' || q.kind === 'HOLD_MOTION') {
        // The transitions are taken out first (a hard cut); if the camera itself still fails, the shot gets a still framing.
        const next = props.items[n];
        if (sc.tin && sc.tin !== 'CUT') {sc.tin = 'CUT'; fixes.push(`scene ${n}: ${WORDS[q.kind]} — its transition became a hard cut`); changed = true;}
        else if (next && next.tin && next.tin !== 'CUT' && next.kind === 'SHOT') {const ns = scenes.find(s => s.id === next.id); if (ns) {ns.tin = 'CUT'; fixes.push(`scene ${n}: ${WORDS[q.kind]} — the cut after it became a hard cut`); changed = true;}}
        else if (sc.camera !== 'STATIC_HOLD') {sc.camera = 'STATIC_HOLD'; fixes.push(`scene ${n}: ${WORDS[q.kind]} — replaced by a still framing`); changed = true;}
      }
    }
    if (changed) continue;
    const shots = props.items.filter(x => x.kind === 'SHOT').length, report = [
      `Combined motion check (camera, transitions, raised layers, cuts): ${shots} screen shot${shots === 1 ? '' : 's'} — ${issues.length ? `${issues.length} problem${issues.length > 1 ? 's' : ''} left` : 'all pass'}.`,
      ...[...rigs.entries()].flatMap(([k, rig]) => rig.report.fixes.length ? [`scene ${k + 1}: camera re-planned (${rig.report.fixes.join('; ')})`] : []),
      ...fixes, ...issues.map(q => `scene ${q.item + 1}: still ${WORDS[q.kind]} (${q.value.toFixed(4)} at frame ${q.frame})`)];
    return {props, rigs, issues, report};
  }
}
