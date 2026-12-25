import {contentHash} from '../timeline/compile.js';
import type {CompositionProps} from './types.js';

/** Pieces are at least 2.5 s: fewer, longer pieces spend less time starting up. */
export const MIN_INTERVAL_FRAMES = 75;
/** V5: screen cleanup patches, close views, lighter emphasis, compact overlays. V4: shared overlay style, spotlight highlights, step labels and end card: earlier pixels are not reused. */
/** V11 (engine polish 2026-10-14): end card and end blur hold to the final frame, inspection pans. V10 (engine patch 2026-10-14): spotlight-coupled zoom, step badge off the logo, HeroCTA, no same-page blends. V9: motion look (2.5D plane, pop-out, flow lines, reveals, camera glide), no speed badge. */
export const VISUAL_CACHE_PROFILE = 'ABSOLUTE_FRAME_JPEG95_BT709_H264_CRF18_YUV420P_SCALED_V11';
export interface VisualInterval {startFrame: number; endFrame: number; key: string}
const intersects = (a: number, b: number, start: number, end: number) => a < end && start < b;

/** Fixed grid plus semantic boundaries. No local clock is substituted for the
 * original composition clock: motion, holds, transitions and captions retain it. */
export function visualIntervals(props: CompositionProps, resourceHash: string, logoHash: string | null = null): VisualInterval[] {
  const duration = props.durationInFrames, points = new Set([0, duration]);
  const add = (n: number) => {if (Number.isSafeInteger(n) && n > 0 && n < duration) points.add(n);};
  for (let frame = 300; frame < duration; frame += 300) add(frame);
  for (const clip of props.clips ?? []) {add(clip.outputStartFrame); add(clip.outputEndFrame); for (const interval of clip.visibleIntervals ?? []) {add(interval.startFrame); add(interval.endFrame);}}
  for (const effect of props.effects ?? []) {add(effect.startFrame); add(effect.endFrame);}
  for (const transition of props.transitions ?? []) {add(transition.startFrame); add(transition.endFrame);}
  for (const highlight of props.plan.highlights) {add(Math.ceil(highlight.startUs * props.plan.fps / 1e6)); add(Math.ceil(highlight.endUs * props.plan.fps / 1e6));}
  // Cache boundaries closer than one second are merged: pieces of one or two frames each add container timestamp rounding,
  // and joining dozens of them drifted the assembled clock off 30 fps (real run 2). Pixels are identical either way.
  const sorted = [...points].sort((a, b) => a - b), ordered = sorted.filter((point, index) => index === 0 || point === duration || (point - sorted[0] >= MIN_INTERVAL_FRAMES && duration - point >= MIN_INTERVAL_FRAMES)).reduce<number[]>((kept, point) => {if (!kept.length || point === duration || point - kept.at(-1)! >= MIN_INTERVAL_FRAMES) kept.push(point); return kept;}, []);
  // The layout currently reserves this lane throughout the entire composition.
  // An inactive lower-third can therefore still change every source viewport.
  const reservesLowerTextLane = (props.effects ?? []).some(effect => ['text.chapter', 'text.lower_third', 'text.cta', 'text.subtitle'].includes(effect.operation.op));
  return ordered.slice(0, -1).map((startFrame, index) => {
    const endFrame = ordered[index + 1];
    const clips = (props.clips ?? []).filter(clip => intersects(clip.outputStartFrame, clip.outputEndFrame, startFrame, endFrame) && (!clip.visibleIntervals || clip.visibleIntervals.some(range => intersects(range.startFrame, range.endFrame, startFrame, endFrame))));
    const ids = new Set(clips.map(clip => clip.assetId));
    // One frame back: a camera glide starts from where the previous close view ended, so that view is part of this piece's pixels.
    const effects = (props.effects ?? []).filter(effect => intersects(effect.startFrame, effect.endFrame, startFrame - 1, endFrame));
    // A step label's number depends on the labels before it, outside this interval.
    const chapterSteps = effects.filter(e => e.operation.op === 'text.chapter').map(e => (props.effects ?? []).filter(o => o.operation.op === 'text.chapter' && o.startFrame < e.startFrame).length + 1);
    const dependency = {
      profile: VISUAL_CACHE_PROFILE, resourceHash, startFrame, endFrame,
      // Project scope prevents reusing private pixels across otherwise identical projects.
      projectId: props.plan.projectId, width: props.plan.width, height: props.plan.height, fps: props.plan.fps,
      title: props.plan.title, evidenceClass: props.plan.evidenceClass, reservesLowerTextLane, chapterSteps,
      clips, effects, brand: props.brand ?? null, logoHash, motion: props.plan.motion ?? null, renderSize: props.renderSize ?? null,
      transitions: (props.transitions ?? []).filter(transition => intersects(transition.startFrame, transition.endFrame, startFrame, endFrame)),
      policies: (props.privacyPolicies ?? []).filter(policy => ids.has(policy.sourceId)),
      highlights: props.plan.highlights.filter(highlight => intersects(highlight.startUs * props.plan.fps / 1e6, highlight.endUs * props.plan.fps / 1e6, startFrame, endFrame)),
      cleanup: [...ids].sort().map(id => (props.cleanup?.[id] ?? []).filter(p => clips.some(c => c.assetId === id && p.startUs < Math.max(c.outUs, c.inUs + 1) && c.inUs <= p.endUs)).map(p => [p.hash, p.startUs, p.endUs])),
      sources: [...ids].sort().map(id => ({id, size: props.assetSizes[id] ?? {width: props.plan.width, height: props.plan.height}, playbackMap: props.playbackMaps?.[id] ?? null, content: props.contentRegions?.[id] ?? null, variant: props.sourceVariants?.[id] ?? null})),
    };
    return {startFrame, endFrame, key: contentHash(dependency)};
  });
}

export interface VisualCacheReport {
  schemaVersion: '1.0'; profile: typeof VISUAL_CACHE_PROFILE; resourceHash: string;
  hits: number; misses: number; reusedFrames: number; renderedFrames: number;
  elapsedMs: number; audio: 'FRESH_APPROVED_AUDIO_RENDER' | 'SILENT';
  segments: Array<VisualInterval & {sha256: string; reused: boolean; validation: 'SHA256_FRAME_COUNT_FULL_DECODE'}>;
}
