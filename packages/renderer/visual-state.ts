import type {CompiledEffect, CompiledTransition, TimelineClip, TrustedPrivacyMask} from '../timeline/types.js';
import type {Region} from '../timeline/schemas.js';
import type {PlaybackMap} from '../ingest/lookup.js';
import {transformRegion} from '../ingest/model.js';
import {sourceTimeAtFrame} from '../timeline/source-clock.js';

export function displayedSourceSize(size: {width: number; height: number}, map?: PlaybackMap) {if (!map) return size; const sar = map.sourceSampleAspectRatio ?? {num: 1, den: 1}, width = Math.ceil(size.width * sar.num / sar.den / 2) * 2, height = Math.ceil(size.height / 2) * 2, swap = map.orientation.rotationCcw === 90 || map.orientation.rotationCcw === 270; return swap ? {width: height, height: width} : {width, height};}
export function sourceRectForDisplay<T extends {x: number; y: number; w: number; h: number}>(rect: T, map?: PlaybackMap): T {return map ? {...rect, ...transformRegion(rect, map.orientation)} : rect;}
function sourceDirectionForDisplay(direction: 'left' | 'right' | 'up' | 'down', map: PlaybackMap) {
  const vectors = {left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1]}, [x, y] = vectors[direction], [a, b, , d, e] = map.orientation.sourceToProxy, dx = a * x + b * y, dy = d * x + e * y;
  return dx < 0 ? 'left' as const : dx > 0 ? 'right' as const : dy < 0 ? 'up' as const : 'down' as const;
}
/** Source-space edits remain source-bound; only their display geometry changes. */
export function effectsForDisplay(effects: CompiledEffect[], assetId: string, map?: PlaybackMap): CompiledEffect[] {
  if (!map) return effects;
  return effects.map(effect => {
    const op = effect.operation;
    if (!('assetId' in op.params) || op.params.assetId !== assetId) return effect;
    if (op.op === 'visual.pan') return {...effect, operation: {...op, params: {...op.params, from: sourceRectForDisplay(op.params.from, map), to: sourceRectForDisplay(op.params.to, map)}}};
    if (op.op === 'motion.keyframes') return {...effect, operation: {...op, params: {...op.params, keys: op.params.keys.map(key => ({...key, rect: sourceRectForDisplay(key.rect, map)}))}}};
    if (op.op === 'visual.flow') return {...effect, operation: {...op, params: {...op.params, rect: sourceRectForDisplay(op.params.rect, map), from: sourceRectForDisplay(op.params.from, map)}}};
    if (op.op === 'visual.reveal') return {...effect, operation: {...op, params: {...op.params, rect: sourceRectForDisplay(op.params.rect, map)}}};
    if (op.op === 'visual.arrow') return {...effect, operation: {...op, params: {...op.params, rect: sourceRectForDisplay(op.params.rect, map), direction: sourceDirectionForDisplay(op.params.direction, map)}}};
    if (op.op === 'visual.reframe' || op.op === 'visual.zoom' || op.op === 'visual.highlight' || op.op === 'visual.dim_surroundings' || op.op === 'visual.callout' || op.op === 'visual.click') return {...effect, operation: {...op, params: {...op.params, rect: sourceRectForDisplay(op.params.rect, map)}}} as CompiledEffect;
    return effect;
  });
}

const full: Region = {space: 'source_normalized', transformVersion: '1', x: 0, y: 0, w: 1, h: 1};
const lerp = (a: number, b: number, p: number) => a + (b - a) * p;
export const activeEffects = (effects: CompiledEffect[], frame: number, assetId?: string) => effects.filter(e => frame >= e.startFrame && frame < e.endFrame && (!assetId || !('assetId' in e.operation.params) || e.operation.params.assetId === assetId));
/** Smooth start/stop for camera moves (cubic ease-in-out). */
export const easeInOut = (p: number) => p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
/** CSS cubic-bezier(x1, y1, x2, y2) evaluated at time t (Newton steps on x, then y). */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number, t: number) {
  const bez = (a: number, b: number, s: number) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  let s = t; for (let i = 0; i < 8; i++) {const x = bez(x1, x2, s) - t, d = 3 * x1 * (1 - s) ** 2 + 6 * (x2 - x1) * s * (1 - s) + 3 * (1 - x2) * s * s; if (Math.abs(x) < 1e-5 || Math.abs(d) < 1e-6) break; s = Math.max(0, Math.min(1, s - x / d));}
  return bez(y1, y2, s);
}
/** The adjustable curves (tune.easing): SMOOTH = the standard cubic ease-in-out. */
export function easeBy(name: string | undefined, p: number) {
  const t = Math.max(0, Math.min(1, p));
  if (name === 'LINEAR') return t;
  if (name === 'GENTLE') return 0.5 - Math.cos(Math.PI * t) / 2;
  if (name === 'SNAPPY') return t < 0.5 ? 16 * t ** 5 : 1 - Math.pow(-2 * t + 2, 5) / 2;
  if (name === 'DECELERATE') return cubicBezier(0.22, 1, 0.36, 1, t);
  if (name === 'BOUNCE') {const c = 1.70158 * 1.525; return t < 0.5 ? (Math.pow(2 * t, 2) * ((c + 1) * 2 * t - c)) / 2 : (Math.pow(2 * t - 2, 2) * ((c + 1) * (t * 2 - 2) + c) + 2) / 2;}
  return easeInOut(t);
}
type CameraTune = {easeInMs?: number; easeOutMs?: number; easing?: string; hold?: boolean; glide?: boolean};
const tuneOf = (op: {params: unknown}): CameraTune => ((op.params as {tune?: CameraTune}).tune ?? {});
/** Zoom scale over its interval: ease in over the first 35 % (at most 0.8 s), hold, ease back to fromScale over the last 20 % (at most 0.6 s), so a zoom never snaps. */
/** Frames a camera move takes to arrive (in) and to return to the full view (out; 0 when it holds). */
export function zoomPhases(startFrame: number, endFrame: number, fps = 30, tune: CameraTune = {}) {
  const length = Math.max(1, endFrame - startFrame);
  // Move in over up to 0.9 s, settle while the detail is explained, return to context over up to 0.8 s.
  // Both times, the curve and whether it moves back out are adjustable (tune).
  const inFrames = Math.max(1, Math.min(Math.round(length * (tune.easeInMs != null ? 0.95 : 0.3)), Math.round((tune.easeInMs != null ? tune.easeInMs / 1000 : 0.9) * fps)));
  const outFrames = tune.hold ? 0 : Math.max(1, Math.min(Math.round(length * (tune.easeOutMs != null ? 0.95 : 0.25)) , Math.round((tune.easeOutMs != null ? tune.easeOutMs / 1000 : 0.8) * fps), length - inFrames));
  return {length, inFrames, outFrames};
}
export function zoomScaleAt(fromScale: number, toScale: number, frame: number, startFrame: number, endFrame: number, fps = 30, tune: CameraTune = {}) {
  const {length, inFrames, outFrames} = zoomPhases(startFrame, endFrame, fps, tune), local = frame - startFrame;
  if (local < inFrames) return lerp(fromScale, toScale, easeBy(tune.easing, local / inFrames));
  if (outFrames > 0 && local >= length - outFrames) return lerp(toScale, fromScale, easeBy(tune.easing, (local - (length - outFrames) + 1) / outFrames));
  return toScale;
}
/** Keep a crop inside the source content region (browser/OS chrome excluded). */
export function clampToContent(crop: {x: number; y: number; w: number; h: number}, content: {x: number; y: number; w: number; h: number}) {
  const w = Math.min(crop.w, content.w), h = Math.min(crop.h, content.h);
  return {...full, w, h, x: Math.max(content.x, Math.min(content.x + content.w - w, crop.x)), y: Math.max(content.y, Math.min(content.y + content.h - h, crop.y))};
}
/** content: the useful part of the recording (e.g. the web page without browser tabs and the OS taskbar). It is the
 * default framing; camera moves stay inside it. Text overlays never shrink the picture. */
export function clipViewport(assetId: string, source: {width: number; height: number}, frame: number, width: number, height: number, effects: CompiledEffect[], content: {x: number; y: number; w: number; h: number} = full) {
  const active = activeEffects(effects, frame, assetId);
  const panel = active.find(e => e.operation.op === 'layout.panel');
  let crop = clampToContent(content, full);
  const camera = active.find(e => ['visual.reframe', 'visual.zoom', 'visual.pan', 'motion.keyframes'].includes(e.operation.op));
  if (camera) {
    // A close view followed directly by a gliding one stays close (the next view travels on from it); if that next view is
    // gone (e.g. dropped with its mark), it eases back out as usual.
    const followed = camera.operation.op === 'visual.zoom' && effects.some(e => e !== camera && e.operation.op === 'visual.zoom' && (e.operation.params as {assetId?: string; tune?: {glide?: boolean}}).assetId === assetId && (e.operation.params as {tune?: {glide?: boolean}}).tune?.glide && Math.abs(e.startFrame - camera.endFrame) <= 1);
    const ct = followed ? {...tuneOf(camera.operation), hold: true} : tuneOf(camera.operation), progress = easeBy(ct.easing, Math.max(0, Math.min(1, (frame - camera.startFrame) / Math.max(1, Math.min(camera.endFrame - camera.startFrame - 1, ct.easeInMs != null ? Math.round(ct.easeInMs / 1000 * 30) : Infinity)))));
    if (camera.operation.op === 'visual.reframe') crop = clampToContent(camera.operation.params.rect, content);
    if (camera.operation.op === 'visual.pan') {
      const {from, to} = camera.operation.params;
      crop = clampToContent({x: lerp(from.x, to.x, progress), y: lerp(from.y, to.y, progress), w: lerp(from.w, to.w, progress), h: lerp(from.h, to.h, progress)}, content);
    }
    if (camera.operation.op === 'visual.zoom') {
      // A close view fills the whole frame. The page area (browser bar cut away) is wider than 16:9,
      // so a crop with its shape left dark bars above and below; as the camera moves in, the crop takes the output's shape.
      const p = camera.operation.params, zoomCrop = (scale: number) => {const w = content.w / scale, into = p.toScale !== p.fromScale ? Math.max(0, Math.min(1, (scale - p.fromScale) / (p.toScale - p.fromScale))) : 1, fill = Math.min(content.h, w * (source.width / source.height) * (height / width)), h = lerp(content.h / scale, Math.max(content.h / scale, fill), into); return clampToContent({x: p.rect.x + p.rect.w / 2 - w / 2, y: p.rect.y + p.rect.h / 2 - h / 2, w, h}, content);};
      crop = zoomCrop(zoomScaleAt(p.fromScale, p.toScale, frame, camera.startFrame, camera.endFrame, 30, ct));
      // A glide starts exactly where the previous close view of this recording
      // ended and travels to the new element on one eased curve — no zoom out to the full page and cut back in.
      const previous = ct.glide ? effects.filter(e => e !== camera && ['visual.zoom', 'visual.pan', 'visual.reframe', 'motion.keyframes'].includes(e.operation.op) && (e.operation.params as {assetId?: string}).assetId === assetId && e.endFrame >= camera.startFrame - 1 && e.endFrame <= camera.startFrame + 1).sort((a, b) => b.endFrame - a.endFrame)[0] : undefined;
      if (previous) {
        const {inFrames} = zoomPhases(camera.startFrame, camera.endFrame, 30, ct), local = frame - camera.startFrame;
        if (local < inFrames) {const from = clipViewport(assetId, source, previous.endFrame - 1, width, height, effects, content).crop, to = zoomCrop(p.toScale), q = easeBy(ct.easing, (local + 1) / inFrames); crop = clampToContent({x: lerp(from.x, to.x, q), y: lerp(from.y, to.y, q), w: lerp(from.w, to.w, q), h: lerp(from.h, to.h, q)}, content);}
      }
    }
    if (camera.operation.op === 'motion.keyframes') {
      const keys = camera.operation.params.keys, time = Math.min(keys.at(-1)!.atUs, Math.max(0, (frame - camera.startFrame) * 1e6 / 30));
      crop = clampToContent(interpolateRegions(keys.map(k => ({time: k.atUs, rect: k.rect})), time), content);
    }
  }
  // A spotlight, highlight or callout never leaves its element small at the full
  // view. When no camera move of its own is active, the camera comes in on the marked box —
  // scale = clamp(content area / box area × 0.65, 1.45, 1.90), never so close that the box no longer fits — easing in over
  // 400 ms (cubic-bezier(0.22, 1, 0.36, 1)) and back out over the last 400 ms. Only the recording's own pixels are scaled.
  if (!camera) {
    const mark = active.filter(e => ['visual.highlight', 'visual.dim_surroundings', 'visual.callout'].includes(e.operation.op) && 'rect' in e.operation.params).sort((a, b) => a.startFrame - b.startFrame)[0];
    if (mark) {
      const r = (mark.operation.params as {rect: Region}).rect, fit = Math.min(0.92 * content.w / (r.w * 1.15), 0.92 * content.h / (r.h * 1.15));
      const target = Math.min(fit, Math.max(1.45, Math.min(1.9, content.w * content.h / Math.max(1e-6, r.w * r.h) * 0.65)));
      if (target >= 1.15) {
        const length = Math.max(1, mark.endFrame - mark.startFrame), ramp = Math.max(1, Math.min(12, Math.floor(length / 3))), local = frame - mark.startFrame;
        const q = local < ramp ? easeBy('DECELERATE', (local + 1) / ramp) : mark.endFrame - frame <= ramp ? easeBy('SMOOTH', (mark.endFrame - frame - 1) / ramp) : 1;
        const scale = 1 + (target - 1) * Math.max(0, Math.min(1, q)), w = content.w / scale, fill = Math.min(content.h, w * (source.width / source.height) * (height / width)), h = lerp(content.h / scale, Math.max(content.h / scale, fill), (scale - 1) / Math.max(1e-6, target - 1));
        crop = clampToContent({x: r.x + r.w / 2 - w / 2, y: r.y + r.h / 2 - h / 2, w, h}, content);
      }
    }
  }
  const croppedWidth = source.width * crop.w; const croppedHeight = source.height * crop.h;
  let box = panel?.operation.op === 'layout.panel' ? {x: panel.operation.params.rect.x * width, y: panel.operation.params.rect.y * height, width: panel.operation.params.rect.w * width, height: panel.operation.params.rect.h * height} : {x: 0, y: 0, width, height};
  const scale = Math.min(box.width / croppedWidth, box.height / croppedHeight);
  box = {x: box.x + (box.width - croppedWidth * scale) / 2, y: box.y + (box.height - croppedHeight * scale) / 2, width: croppedWidth * scale, height: croppedHeight * scale};
  // zoom: how far the camera is in (1 = the full content area) — the 2.5D plane flattens as the camera moves close.
  return {box, crop, zoom: Math.max(1, content.w / crop.w), sourceBox: {x: -crop.x / crop.w * box.width, y: -crop.y / crop.h * box.height, width: box.width / crop.w, height: box.height / crop.h}};
}
export const sourceTimeAt = sourceTimeAtFrame;
export function isClipVisible(clip: TimelineClip, frame: number) {return frame >= clip.outputStartFrame && frame < clip.outputEndFrame && (!clip.visibleIntervals || clip.visibleIntervals.some(r => frame >= r.startFrame && frame < r.endFrame));}
function interpolateRegions(keys: Array<{time: number; rect: Region}>, time: number): Region {
  const nextIndex = keys.findIndex(k => k.time > time);
  if (nextIndex <= 0) return {...keys[nextIndex === 0 ? 0 : keys.length - 1].rect};
  const a = keys[nextIndex - 1], b = keys[nextIndex], progress = (time - a.time) / (b.time - a.time);
  return {...a.rect, x: lerp(a.rect.x, b.rect.x, progress), y: lerp(a.rect.y, b.rect.y, progress), w: lerp(a.rect.w, b.rect.w, progress), h: lerp(a.rect.h, b.rect.h, progress)};
}
export function maskRegionAt(mask: TrustedPrivacyMask, time: number, tolerance: number): Region {
  if (!mask.keyframes?.length) return mask.rect;
  const keys = mask.keyframes.map(k => ({time: k.sourceTimeUs, rect: k.rect}));
  const candidates = [interpolateRegions(keys, time - tolerance), interpolateRegions(keys, time), interpolateRegions(keys, time + tolerance), ...keys.filter(k => k.time >= time - tolerance && k.time <= time + tolerance).map(k => k.rect)];
  const left = Math.min(...candidates.map(r => r.x)), top = Math.min(...candidates.map(r => r.y));
  return {...mask.rect, x: left, y: top, w: Math.max(...candidates.map(r => r.x + r.w)) - left, h: Math.max(...candidates.map(r => r.y + r.h)) - top};
}
export function transitionStyle(clip: TimelineClip, frame: number, width: number, transitions: CompiledTransition[]) {
  let opacity = 1; let translateX = 0;
  for (const t of transitions) if (frame >= t.startFrame && frame < t.endFrame) {
    const progress = (frame - t.startFrame) / Math.max(1, t.endFrame - t.startFrame);
    if (t.kind === 'FADE' && clip.clipId === t.beforeClipId) opacity = progress;
    if (t.kind === 'SLIDE') {const sign = t.direction === 'right' ? -1 : 1; if (clip.clipId === t.beforeClipId) translateX = (1 - progress) * width * sign; if (clip.clipId === t.afterClipId) translateX = -progress * width * sign;}
  }
  return {opacity, transform: `translateX(${translateX}px)`};
}
