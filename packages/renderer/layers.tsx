import React, {useLayoutEffect, useRef} from 'react';
import {AbsoluteFill, Freeze, Img, OffthreadVideo, Sequence} from 'remotion';
import type {CleanupPatch} from '../ingest/cleanup.js';
import type {CompiledEffect, CompiledTransition, TimelineClip, TrustedPrivacyPolicy} from '../timeline/types.js';
import type {TimelinePlan} from '../timeline/schemas.js';
import {activeEffects, clipViewport, displayedSourceSize, effectsForDisplay, maskRegionAt, sourceRectForDisplay, sourceTimeAt, transitionStyle} from './visual-state.js';
import {lookupProxyFrame, type PlaybackMap} from '../ingest/lookup.js';
import type {RenderBrand} from './types.js';
import {STYLE, accentOf, fade} from './style.js';
import {resolveMotion, type MotionConfig} from '../timeline/motion.js';

/** The motion look of a plan, resolved once per plan object (absent = Clean 2D). */
const motionCache = new WeakMap<object, MotionConfig>();
export function motionOf(plan: TimelinePlan): MotionConfig {
  const key = (plan.motion ?? plan) as object; let value = motionCache.get(key);
  if (!value) {value = resolveMotion(plan.motion); motionCache.set(key, value);}
  return value;
}
/** The one emphasis colour: the motion look's brand primary, else the reviewed brand's, else the Algonney default. */
export const primaryOf = (motion: MotionConfig, brand?: RenderBrand) => motion.brandColors?.primary ?? accentOf(brand);

export const colors = {amber: '#f4b552', blue: '#58a8ff', white: '#ffffff', mint: '#34dbc0'} as const;
/** Up to four 22px lines plus padding and border. The compiler limits callout copy so this bound holds; MeasuredText still refuses overflow. */
export const CALLOUT_LABEL_MAX_HEIGHT = 4 * 26 + 18;
/** Label above the region when it fits, otherwise below it; never outside the source box. */
export function calloutPlacement(y: number, h: number, boxHeight: number): React.CSSProperties {
  if (y - 4 >= CALLOUT_LABEL_MAX_HEIGHT) return {bottom: boxHeight - (y - 4)};
  if (boxHeight - (y + h + 4) >= CALLOUT_LABEL_MAX_HEIGHT) return {top: y + h + 4};
  return {top: 0};
}
/** The part of the source box that is actually on screen (source-box coordinates). Callout labels stay inside it. */
export function visibleSourceArea(viewport: {box: {width: number; height: number}}, sourceBox: {x: number; y: number}) {return {x: -sourceBox.x, y: -sourceBox.y, width: viewport.box.width, height: viewport.box.height};}
const CALLOUT_MIN_TARGET = 22;
/** Label + leader line + slim target ring. The ring is never thicker than 3 px and never thinner than CALLOUT_MIN_TARGET, so a
 * thin target cannot render as a solid bar; white is reserved for text. The label is placed above or below the target inside the visible area. */
export const CalloutMark: React.FC<{target: {x: number; y: number; w: number; h: number}; boxWidth: number; boxHeight: number; visible: {x: number; y: number; width: number; height: number}; text: string; color: string; thickness?: number}> = ({target, visible, text, color, thickness}) => {
  const h = Math.max(target.h, CALLOUT_MIN_TARGET), y = target.y + target.h / 2 - h / 2, labelWidth = Math.min(Math.max(target.w, 220), 420, visible.width - 16);
  const left = Math.max(visible.x + 8, Math.min(target.x, visible.x + visible.width - labelWidth - 8));
  const place = calloutPlacement(y - visible.y, h, visible.height), above = 'bottom' in place;
  const labelTop = above ? visible.y + visible.height - (place.bottom as number) - CALLOUT_LABEL_MAX_HEIGHT : visible.y + (place.top as number);
  const anchor = {x: Math.max(left + 12, Math.min(left + labelWidth - 12, target.x + target.w / 2)), y: above ? y - 4 : y + h + 4};
  return <>
    <div style={{position: 'absolute', boxSizing: 'border-box', left: target.x - 2, top: y - 2, width: target.w + 4, height: h + 4, border: `${thickness ?? STYLE.outline}px solid ${color}`, borderRadius: 6, boxShadow: '0 0 0 1px rgba(0,0,0,.18)'}} />
    <svg style={{position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none'}}><line x1={anchor.x} y1={anchor.y} x2={anchor.x} y2={above ? labelTop + CALLOUT_LABEL_MAX_HEIGHT : labelTop} stroke={color} strokeWidth={1.5} /></svg>
    <div style={{position: 'absolute', left, top: labelTop, width: labelWidth, height: CALLOUT_LABEL_MAX_HEIGHT, display: 'flex', alignItems: above ? 'flex-end' : 'flex-start'}}><MeasuredText text={text} style={{width: 'fit-content', maxWidth: '100%', maxHeight: CALLOUT_LABEL_MAX_HEIGHT, padding: '7px 13px', background: STYLE.panel, border: `1px solid ${STYLE.panelBorder}`, boxShadow: STYLE.shadow, borderRadius: STYLE.radius, fontSize: 18, fontWeight: 600, lineHeight: 1.18, color: STYLE.ink, fontFamily: STYLE.font}} /></div>
  </>;
};
export const MeasuredText: React.FC<{text: string; style: React.CSSProperties}> = ({text, style}) => {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {const element = ref.current; if (element && (element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1)) throw new Error(`LAYOUT_OVERFLOW: measured ${element.scrollWidth}×${element.scrollHeight} exceeds ${element.clientWidth}×${element.clientHeight}.`);}, [text]);
  return <div ref={ref} style={{boxSizing: 'border-box', overflowWrap: 'anywhere', whiteSpace: 'normal', ...style}}>{text}</div>;
};

/** The shared transition catalog (report 2026-10-13 #8): each entrance declares its length and easing; it never changes
 * timing or overlaps footage, so every clock stays as compiled. */
export const ENTRANCES = {FADE: {seconds: 0.5}, DIP: {seconds: 0.7}, SLIDE: {seconds: 0.55}, WIPE: {seconds: 0.6}, IRIS: {seconds: 0.65}, WHIP: {seconds: 0.35}, ZOOM: {seconds: 0.55}, BLUR: {seconds: 0.55}} as const;
export type EnterKind = keyof typeof ENTRANCES;
const easeOut = (p: number) => 1 - Math.pow(1 - p, 3), easeInOut = (p: number) => p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
/** Where a clip is in its entrance (null outside it). */
export function enterProgress(clip: TimelineClip, frame: number, fps: number): {kind: EnterKind; p: number} | null {
  const kind = clip.enter as EnterKind | undefined, local = frame - clip.outputStartFrame; if (!kind || !ENTRANCES[kind]) return null;
  const span = Math.max(1, Math.round(fps * (clip.enterMs ? clip.enterMs / 1000 : ENTRANCES[kind].seconds))); if (local < 0 || local >= span) return null;
  return {kind, p: (local + 1) / (span + 1)};
}
/** A clip's entrance (segment.enter). transitions went through black because the new scene faded
 * in over nothing; the composition now keeps the previous scene's last frame underneath (exitStyle), so each one blends
 * picture to picture. Timing and the clip's length are unchanged. */
export function enterStyle(clip: TimelineClip, frame: number, fps: number): React.CSSProperties {
  const t = enterProgress(clip, frame, fps); if (!t) return {};
  const {kind, p} = t, e = easeInOut(p), o = easeOut(p);
  if (kind === 'DIP') return {opacity: p < 0.42 ? 0 : easeInOut((p - 0.42) / 0.58)};
  if (kind === 'SLIDE') return {transform: `translateX(${((1 - o) * 100).toFixed(3)}%)`, boxShadow: '-30px 0 60px rgba(0,0,0,.35)'};
  if (kind === 'WIPE') return {clipPath: `inset(0 ${((1 - e) * 100).toFixed(3)}% 0 0)`};
  if (kind === 'IRIS') return {clipPath: `circle(${(e * 76).toFixed(3)}% at 50% 50%)`};
  if (kind === 'WHIP') return {transform: `translateX(${((1 - o) * 100).toFixed(3)}%)`, filter: `blur(${((1 - o) * 16).toFixed(2)}px)`};
  if (kind === 'ZOOM') return {opacity: Math.min(1, e * 1.4), transform: `scale(${(1.1 - 0.1 * o).toFixed(4)})`};
  if (kind === 'BLUR') return {opacity: e, filter: `blur(${((1 - o) * 12).toFixed(2)}px)`};
  return {opacity: e};
}
/** What the previous scene's last frame does underneath an entrance (it never goes fully dark). */
export function exitStyle(kind: EnterKind, p: number): React.CSSProperties {
  const e = easeInOut(p), o = easeOut(p);
  if (kind === 'DIP') return {filter: `brightness(${(1 - 0.6 * Math.min(1, p / 0.42)).toFixed(3)})`};
  if (kind === 'SLIDE') return {transform: `translateX(${(-o * 28).toFixed(3)}%)`, filter: `brightness(${(1 - 0.25 * o).toFixed(3)})`};
  if (kind === 'WHIP') return {transform: `translateX(${(-o * 100).toFixed(3)}%)`, filter: `blur(${(o * 16).toFixed(2)}px)`};
  if (kind === 'ZOOM') return {transform: `scale(${(1 + 0.08 * e).toFixed(4)})`};
  if (kind === 'BLUR') return {filter: `blur(${(e * 10).toFixed(2)}px)`};
  if (kind === 'IRIS' || kind === 'WIPE') return {filter: `brightness(${(1 - 0.2 * e).toFixed(3)})`};
  return {};
}

/** Every mark reads its adjustable settings (tune); absent values keep the standard look. */
type MarkTune = {shape?: string; thickness?: number; dim?: number; glow?: number; pulse?: boolean; padding?: number; size?: number; color?: string; opacity?: number; radius?: number; amount?: number};
const tuneOf = (op: {params: unknown}): MarkTune => ((op.params as {tune?: MarkTune}).tune ?? {});
const hexAlpha = (a: number) => Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, '0');
/** The outline of a highlighted element in the chosen shape (ROUNDED standard, BOX, RING, PILL, UNDERLINE, BRACKETS). */
const MarkShape: React.FC<{x: number; y: number; w: number; h: number; color: string; t: MarkTune; local: number}> = ({x, y, w, h, color, t, local}) => {
  const pad = (t.padding ?? 2) + (t.shape === 'RING' ? Math.max(w, h) * 0.12 : 0), thick = t.thickness ?? STYLE.outline, glow = t.glow ?? 0.33;
  const settle = 1 + 0.05 * Math.max(0, 1 - local / 8), beat = t.pulse ? 1 + 0.035 * Math.sin(local / 4.5) : 1;
  const box = {left: x - pad, top: y - pad, width: w + 2 * pad, height: h + 2 * pad};
  const shadow = `0 0 0 1px rgba(0,0,0,.18)${glow > 0 ? `, 0 0 ${Math.round(6 + 30 * glow)}px ${color.slice(0, 7)}${hexAlpha(glow * 1.6)}` : ''}`;
  const common: React.CSSProperties = {position: 'absolute', boxSizing: 'border-box', ...box, transform: `scale(${(settle * beat).toFixed(4)})`, transformOrigin: 'center'};
  if (t.shape === 'UNDERLINE') return <div style={{...common, top: box.top + box.height - thick, height: thick, background: color, borderRadius: thick, boxShadow: shadow, transformOrigin: 'left center', transform: `scaleX(${Math.min(1, local / 10).toFixed(4)})`}} />;
  if (t.shape === 'BRACKETS') {const c = Math.max(10, Math.min(box.width, box.height) * 0.28); return <svg style={{...common, overflow: 'visible', filter: glow > 0 ? `drop-shadow(0 0 ${Math.round(4 + 12 * glow)}px ${color})` : undefined}} viewBox={`0 0 ${box.width} ${box.height}`}><path d={`M0 ${c}V0H${c} M${box.width - c} 0H${box.width}V${c} M${box.width} ${box.height - c}V${box.height}H${box.width - c} M${c} ${box.height}H0V${box.height - c}`} fill="none" stroke={color} strokeWidth={thick} strokeLinecap="round" /></svg>;}
  const radius = t.radius ?? (t.shape === 'BOX' ? 0 : t.shape === 'PILL' ? 999 : t.shape === 'RING' ? '50%' : 6);
  return <div style={{...common, border: `${thick}px solid ${color}`, borderRadius: radius, boxShadow: shadow}} />;
};
export const SourceLayer: React.FC<{clip: TimelineClip; frame: number; plan: TimelinePlan; src: string; size: {width: number; height: number}; effects: CompiledEffect[]; transitions: CompiledTransition[]; policies: TrustedPrivacyPolicy[]; playbackMap?: PlaybackMap; brand?: RenderBrand; content?: {x: number; y: number; w: number; h: number}; enterFadeFrames?: number; cleanup?: CleanupPatch[]}> = ({clip, frame, plan, src, size, effects, transitions, policies, playbackMap, brand, content, enterFadeFrames = 0, cleanup = []}) => {
  // One emphasis colour for every highlight, callout and arrow: colour changes carried no meaning for viewers (first real review).
  const motion = motionOf(plan), accent = primaryOf(motion, brand), palette = {amber: accent, blue: accent, white: accent, mint: accent};
  if (clip.splitPanel) {
    effects = effects.filter(e => !['visual.fit', 'visual.reframe', 'visual.zoom', 'visual.pan', 'motion.keyframes', 'layout.panel', 'layout.inset'].includes(e.operation.op));
    effects = [...effects, {operation: {id: `${clip.clipId}-region`, op: 'visual.reframe', version: 1, dependsOn: [], params: {assetId: clip.assetId, startUs: 0, endUs: 1, rect: clip.splitPanel.rect}}, startFrame: clip.outputStartFrame, endFrame: clip.outputEndFrame}, {operation: {id: `${clip.clipId}-panel`, op: 'layout.panel', version: 1, dependsOn: [], params: {assetId: clip.assetId, startUs: 0, endUs: 1, rect: clip.splitPanel.box}}, startFrame: clip.outputStartFrame, endFrame: clip.outputEndFrame}];
  }
  effects = effectsForDisplay(effects, clip.assetId, playbackMap);
  const displaySize = displayedSourceSize(size, playbackMap);
  const viewport = clipViewport(clip.assetId, displaySize, frame, plan.width, plan.height, effects, content ? sourceRectForDisplay(content, playbackMap) : undefined);
  const active = activeEffects(effects, frame, clip.assetId);
  const insets = active.filter(e => e.operation.op === 'layout.inset');
  const requestedTime = sourceTimeAt(clip, frame, plan.fps);
  const selected = playbackMap ? lookupProxyFrame(playbackMap, requestedTime) : null;
  const sourceTime = selected?.sourceTimeUs ?? requestedTime;
  // Cover encoded-frame boundary uncertainty conservatively. This is not a
  // claim of VFR normalization or automatic region tracking.
  const tolerance = Math.max(1e6 / plan.fps * clip.rate, selected ? selected.sourceEndUs - selected.sourceTimeUs + selected.gapUs : 0);
  const masks = policies.filter(p => p.sourceId === clip.assetId).flatMap(p => p.masks.filter(m => sourceTime + tolerance >= m.startUs && sourceTime - tolerance < m.endUs).map(m => ({...m, rect: sourceRectForDisplay(maskRegionAt(m, sourceTime, tolerance), playbackMap), key: `${p.id}:${m.id}`}))).sort((a, b) => (a.mode === 'BLUR' ? a.blurRadiusPx! : Infinity) - (b.mode === 'BLUR' ? b.blurRadiusPx! : Infinity));
  // Owner review 18–20: the recorder strip, error banners and browser menus are covered by exact patches of the page.
  const patches = cleanup.filter(p => sourceTime >= p.startUs && sourceTime < p.endUs).map(p => ({...p, rect: sourceRectForDisplay(p.rect, playbackMap)}));
  const video = (style: React.CSSProperties) => {
    if (selected && playbackMap) {
      return <Freeze frame={0}><OffthreadVideo src={src} trimBefore={selected.proxyFrame} trimAfter={selected.proxyFrame + 1} muted style={{...style, objectFit: 'fill'}} /></Freeze>;
    }
    return clip.kind === 'HOLD' ? <Freeze frame={0}><OffthreadVideo src={src} trimBefore={clip.inUs / 1e6 * plan.fps} muted style={style} /></Freeze> : <OffthreadVideo src={src} trimBefore={clip.inUs / 1e6 * plan.fps} trimAfter={clip.outUs / 1e6 * plan.fps} playbackRate={clip.rate} muted style={style} />;
  };
  // The video layer keeps a fixed layout size and moves only by transform. Layout boxes snap to whole pixels, so resizing
  // them every frame during a zoom or pan made the picture wobble; a sub-pixel transform keeps camera motion smooth.
  // Privacy masks and cleanup patches present on screen now: a pop-out card or a reveal never re-draws pixels under them.
  const touchesProtected = (r: {x: number; y: number; w: number; h: number}) => [...masks, ...patches].some(m => m.rect.x < r.x + r.w && r.x < m.rect.x + m.rect.w && m.rect.y < r.y + r.h && r.y < m.rect.y + m.rect.h);
  /** The recording's own pixels of one source rectangle (source-box coordinates), for a pop-out card or a reveal layer. */
  const pixelsOf = (x: number, y: number, sourceBox: {width: number; height: number}, style: React.CSSProperties = {}) => <div style={{position: 'absolute', left: -x, top: -y, width: sourceBox.width, height: sourceBox.height, ...style}}>{video({width: '100%', height: '100%'})}</div>;
  const sourceView = (box: {x: number; y: number; width: number; height: number}, sourceBox: {x: number; y: number; width: number; height: number}, key: string, frameStyle: React.CSSProperties = {}) => <div key={key} style={{position: 'absolute', left: Math.round(box.x), top: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height), overflow: 'hidden', background: '#101b29', ...frameStyle}}>
    <div data-camera-layer style={{position: 'absolute', left: 0, top: 0, width: box.width, height: box.height, transformOrigin: '0 0', transform: `translate(${sourceBox.x}px, ${sourceBox.y}px) scale(${sourceBox.width / box.width}, ${sourceBox.height / box.height})`, willChange: 'transform'}}>{video({width: '100%', height: '100%'})}</div>
    <div style={{position: 'absolute', left: sourceBox.x, top: sourceBox.y, width: sourceBox.width, height: sourceBox.height}}>
      {patches.map(p => <Img key={`cleanup-${p.hash}-${p.startUs}`} data-cleanup={p.kind} src={p.image} style={{position: 'absolute', left: p.rect.x * sourceBox.width, top: p.rect.y * sourceBox.height, width: p.rect.w * sourceBox.width, height: p.rect.h * sourceBox.height}} />)}
      {plan.highlights.filter(h => frame / plan.fps * 1e6 >= h.startUs && frame / plan.fps * 1e6 < h.endUs).map(h => ({...h, rect: sourceRectForDisplay(h.rect, playbackMap)})).map((h, i) => <div key={`legacy-${i}`} style={{position: 'absolute', boxSizing: 'border-box', left: `${h.rect.x * 100}%`, top: `${h.rect.y * 100}%`, width: `${h.rect.w * 100}%`, height: `${h.rect.h * 100}%`, border: `5px solid ${palette[h.color]}`, borderRadius: 5, boxShadow: '0 0 0 2px rgba(0,0,0,.55)'}} />)}
      {active.map(effect => {
        const op = effect.operation;
        if (!['visual.highlight', 'visual.arrow', 'visual.dim_surroundings', 'visual.callout', 'visual.click', 'visual.flow', 'visual.reveal'].includes(op.op) || !('rect' in op.params)) return null;
        const rect = op.params.rect; const x = rect.x * sourceBox.width; const y = rect.y * sourceBox.height; const w = rect.w * sourceBox.width; const h = rect.h * sourceBox.height;
        const t = tuneOf(op), alpha = t.opacity ?? 1;
        if (op.op === 'visual.flow') {
          // A glowing trail draws from the previous marked element to the next one just
          // before its action, then fades; it lives on the page, so it follows every camera move.
          const from = op.params.from, ax = (from.x + from.w / 2) * sourceBox.width, ay = (from.y + from.h / 2) * sourceBox.height, bx = x + w / 2, by = y + h / 2;
          const length = Math.max(1, effect.endFrame - effect.startFrame), local = frame - effect.startFrame, draw = easeOut(Math.min(1, local / (length * 0.6))), out = Math.min(1, (effect.endFrame - frame) / Math.max(1, length * 0.3));
          const dx = bx - ax, dy = by - ay, bend = 0.22, c1 = {x: ax + dx * 0.35 - dy * bend, y: ay + dy * 0.35 + dx * bend}, c2 = {x: ax + dx * 0.65 - dy * bend, y: ay + dy * 0.65 + dx * bend};
          const at = (q: number) => {const u = 1 - q; return {x: u * u * u * ax + 3 * u * u * q * c1.x + 3 * u * q * q * c2.x + q * q * q * bx, y: u * u * u * ay + 3 * u * u * q * c1.y + 3 * u * q * q * c2.y + q * q * q * by};};
          const head = at(draw), color = t.color ?? accent, glow = Math.round(6 + 14 * motion.spotlightConfig.borderGlowIntensity), d = `M${ax} ${ay}C${c1.x} ${c1.y} ${c2.x} ${c2.y} ${bx} ${by}`;
          return <svg key={op.id} style={{position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible', opacity: alpha * out, filter: `drop-shadow(0 0 ${glow}px ${color})`}} viewBox={`0 0 ${sourceBox.width} ${sourceBox.height}`}>
            <path d={d} fill="none" stroke={color} strokeOpacity={0.35} strokeWidth={(t.thickness ?? 3) + 3} strokeLinecap="round" pathLength={1} strokeDasharray="1 1" strokeDashoffset={1 - draw} />
            <path d={d} fill="none" stroke={color} strokeWidth={t.thickness ?? 3} strokeLinecap="round" pathLength={1} strokeDasharray="1 1" strokeDashoffset={1 - draw} />
            <circle cx={head.x} cy={head.y} r={5 + 2 * Math.sin(local / 3)} fill="#ffffff" stroke={color} strokeWidth={3} />
          </svg>;
        }
        if (op.op === 'visual.reveal') {
          // A just-loaded area builds itself in from the recording's own pixels; the part
          // not yet revealed is the same picture softened and dimmed, never generated imagery. WIPE draws left to right with a
          // glowing leading edge (charts); ROWS fades in top-to-bottom bands one after another (tables, lists, badges).
          if (touchesProtected(rect)) return null;
          const length = Math.max(1, effect.endFrame - effect.startFrame), p = Math.min(1, (frame - effect.startFrame + 1) / length), color = t.color ?? accent;
          if (p >= 1) return null;
          let mask: string, edge: React.ReactNode = null;
          if (op.params.style === 'WIPE') {const at = easeInOut(p) * 100; mask = `linear-gradient(to right, transparent ${Math.max(0, at - 2).toFixed(2)}%, black ${Math.min(100, at + 2).toFixed(2)}%)`; edge = <div style={{position: 'absolute', left: x + w * at / 100 - 2, top: y, width: 4, height: h, background: color, boxShadow: `0 0 18px 4px ${color}`, opacity: Math.min(1, (1 - p) * 4)}}><div style={{position: 'absolute', left: -5, top: h / 2 - 7, width: 14, height: 14, borderRadius: 999, background: '#fff', boxShadow: `0 0 16px 6px ${color}`}} /></div>;}
          else {const rows = Math.max(4, Math.min(14, Math.round(h / 34))), stops: string[] = []; for (let i = 0; i < rows; i++) {const q = easeOut(Math.max(0, Math.min(1, (p * (rows + 3) - i) / 3))), a = (1 - q).toFixed(3); stops.push(`rgba(0,0,0,${a}) ${(i / rows * 100).toFixed(2)}%`, `rgba(0,0,0,${a}) ${((i + 1) / rows * 100).toFixed(2)}%`);} mask = `linear-gradient(to bottom, ${stops.join(', ')})`;}
          return <div key={op.id} style={{position: 'absolute', inset: 0}}>
            <div style={{position: 'absolute', left: x, top: y, width: w, height: h, overflow: 'hidden', WebkitMaskImage: mask, maskImage: mask}}>{pixelsOf(x, y, sourceBox, {filter: 'blur(9px) brightness(0.45) saturate(0.6)', transform: 'scale(1.03)'})}</div>
            {edge}
          </div>;
        }
        if (op.op === 'visual.dim_surroundings') {const pad = t.padding ?? 0; return <svg key={op.id} style={{position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: fade(frame, effect.startFrame, effect.endFrame, 8) * alpha}} viewBox={`0 0 ${sourceBox.width} ${sourceBox.height}`}><path d={`M0 0H${sourceBox.width}V${sourceBox.height}H0Z M${x - pad} ${y - pad}V${y + h + pad}H${x + w + pad}V${y - pad}Z`} fill={t.color ?? 'black'} fillRule="evenodd" opacity={t.dim ?? op.params.opacity} /></svg>;}
        if (op.op === 'visual.arrow') {
          // The arrow sits beside the control and points at it (never across it), draws itself in,
          // then bobs gently toward the target while it is explained.
          const dir = {left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1]}[op.params.direction], local = frame - effect.startFrame;
          const k = t.size ?? 1, grow = Math.min(1, Math.max(0, local / 9)), bob = t.pulse === false ? 0 : Math.sin(local / 7) * 5, len = Math.max(54, Math.min(110, Math.max(w, h) * 1.1)) * k, gap = (t.padding ?? 10) + bob;
          const tip = {x: x + w / 2 - dir[0] * (w / 2 + gap), y: y + h / 2 - dir[1] * (h / 2 + gap)}, tail = {x: tip.x - dir[0] * len * grow, y: tip.y - dir[1] * len * grow};
          const angle = Math.atan2(dir[1], dir[0]), head = 18 * k, a = {x: tip.x - head * Math.cos(angle - 0.6), y: tip.y - head * Math.sin(angle - 0.6)}, b = {x: tip.x - head * Math.cos(angle + 0.6), y: tip.y - head * Math.sin(angle + 0.6)};
          const opacity = fade(frame, effect.startFrame, effect.endFrame, 6) * alpha, color = t.color ?? palette[op.params.color], stroke = t.thickness ?? 7;
          return <svg key={op.id} style={{position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible', opacity, filter: 'drop-shadow(0 3px 6px rgba(0,0,0,.45))'}} viewBox={`0 0 ${sourceBox.width} ${sourceBox.height}`}><path d={`M${tail.x} ${tail.y}L${tip.x} ${tip.y}`} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" />{grow > 0.6 && <path d={`M${a.x} ${a.y}L${tip.x} ${tip.y}L${b.x} ${b.y}`} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" />}</svg>;
        }
        if (op.op === 'visual.click') {
          // A click ripple: a dot and rings spreading from the control's centre (pulse = repeats while it lasts).
          const local = frame - effect.startFrame, color = t.color ?? palette[op.params.color], k = t.size ?? 1, period = 18, cx = x + w / 2, cy = y + h / 2, r0 = Math.max(10, Math.min(w, h) / 2) * k;
          const waves = t.pulse ? [local % period, (local + period / 2) % period] : [local];
          return <svg key={op.id} style={{position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible', opacity: fade(frame, effect.startFrame, effect.endFrame, 4) * alpha}} viewBox={`0 0 ${sourceBox.width} ${sourceBox.height}`}>
            <circle cx={cx} cy={cy} r={r0 * 0.35} fill={color} opacity={0.85} />
            {waves.map((f, i) => {const p = Math.min(1, f / period); return <circle key={i} cx={cx} cy={cy} r={r0 * (0.4 + 1.6 * easeOut(p))} fill="none" stroke={color} strokeWidth={(t.thickness ?? 4) * (1 - p * 0.6)} opacity={1 - p} />;})}
          </svg>;
        }
        if (op.op !== 'visual.highlight' && op.op !== 'visual.callout') return null;
        // A spotlight, not a block: the surroundings dim gently and a thin rounded outline follows the
        // element's boundary; the element itself stays untouched and readable. Both fade in and out.
        const opacity = fade(frame, effect.startFrame, effect.endFrame, 6) * alpha, markColor = t.color ?? palette[op.params.color], dim = t.dim ?? STYLE.spotlightDim;
        // The element lifts off the page as a card of its own pixels, scaled 110–120 %
        // with a soft shadow and an animated glass border in the brand colour; the page behind dims and softens.
        const pop = motion.spotlightConfig;
        if (op.op === 'visual.highlight' && pop.enableZPopout && !touchesProtected(rect)) {
          const local = frame - effect.startFrame, lift = easeOut(Math.min(1, local / 10)) * fade(frame, effect.startFrame, effect.endFrame, 8), s = 1 + (pop.popScale - 1) * lift, glow = pop.borderGlowIntensity, angle = (local * 4) % 360, r = t.radius ?? 10;
          return <div key={op.id} style={{position: 'absolute', inset: 0, opacity: alpha}}>
            <div style={{position: 'absolute', inset: 0, background: `rgba(4,8,14,${(pop.backdropDimOpacity * lift).toFixed(3)})`, ...(pop.backdropBlurPx > 0 ? {backdropFilter: `blur(${(pop.backdropBlurPx * lift).toFixed(2)}px)`} : {})}} />
            <div style={{position: 'absolute', left: x, top: y, width: w, height: h, transform: `scale(${s.toFixed(4)})`, transformOrigin: 'center', borderRadius: r, overflow: 'hidden', boxShadow: `0 ${(20 * lift).toFixed(1)}px ${(44 * lift).toFixed(1)}px rgba(0,0,0,${(0.5 * lift).toFixed(3)})`}}>{pixelsOf(x, y, sourceBox)}</div>
            <div style={{position: 'absolute', left: x - 2, top: y - 2, width: w + 4, height: h + 4, boxSizing: 'border-box', transform: `scale(${s.toFixed(4)})`, transformOrigin: 'center', borderRadius: r + 2, padding: 2, opacity: lift, background: `conic-gradient(from ${angle}deg, ${markColor}, ${markColor.slice(0, 7)}22 25%, #ffffffcc 50%, ${markColor.slice(0, 7)}22 75%, ${markColor})`, WebkitMask: 'linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0)', WebkitMaskComposite: 'xor', maskComposite: 'exclude', boxShadow: glow > 0 ? `0 0 ${Math.round(8 + 30 * glow)}px ${markColor.slice(0, 7)}${hexAlpha(glow * 0.9)}` : undefined} as React.CSSProperties} />
          </div>;
        }
        if (op.op === 'visual.highlight') return <div key={op.id} style={{position: 'absolute', inset: 0, opacity}}>
          {dim > 0 && <svg style={{position: 'absolute', inset: 0, width: '100%', height: '100%'}} viewBox={`0 0 ${sourceBox.width} ${sourceBox.height}`}><path d={`M0 0H${sourceBox.width}V${sourceBox.height}H0Z M${x - 2} ${y - 2}V${y + h + 2}H${x + w + 2}V${y - 2}Z`} fill="black" fillRule="evenodd" opacity={dim} /></svg>}
          <MarkShape x={x} y={y} w={w} h={h} color={markColor} t={t} local={frame - effect.startFrame} />
        </div>;
        return <div key={op.id} style={{position: 'absolute', inset: 0, opacity}}><CalloutMark target={{x, y, w, h}} boxWidth={sourceBox.width} boxHeight={sourceBox.height} visible={visibleSourceArea({box}, sourceBox)} text={effect.text ?? ''} color={t.color ?? accent} thickness={t.thickness} /></div>;
      })}
      {masks.map(mask => {
        const left = Math.floor(mask.rect.x * sourceBox.width), top = Math.floor(mask.rect.y * sourceBox.height), width = Math.ceil((mask.rect.x + mask.rect.w) * sourceBox.width) - left, height = Math.ceil((mask.rect.y + mask.rect.h) * sourceBox.height) - top;
        const sar = playbackMap?.sourceSampleAspectRatio, sourcePixelScale = Math.max(sourceBox.width / displaySize.width, sourceBox.height / displaySize.height) * Math.max(1, sar ? sar.num / sar.den : 1);
        return <div key={mask.key} data-privacy-mask={mask.id} style={{position: 'absolute', background: '#000000', overflow: 'hidden', left, top, width, height}}>{mask.mode === 'BLUR' && <div style={{position: 'absolute', left: -left, top: -top, width: sourceBox.width, height: sourceBox.height, filter: `blur(${mask.blurRadiusPx! * sourcePixelScale}px)`}}>{video({width: '100%', height: '100%'})}</div>}</div>;
      })}
    </div>
  </div>;
  // The recording sits on a plane with perspective, pitch, yaw and a slow
  // orbit drift, its edges softened by depth of field. The camera state is one continuous {x, y, scale, pitch, yaw}: as a
  // close view moves in, the plane turns flat and fills the frame, so every close-up is read straight on. The drift follows
  // the master clock, so it never jumps at a cut.
  const cam = motion.cameraConfig, tiltOn = cam.enable3DTilt && !clip.splitPanel && (cam.tiltAngles.pitch > 0 || cam.tiltAngles.yaw !== 0 || cam.tiltAngles.drift > 0);
  const flat = tiltOn ? Math.max(0, Math.min(1, (viewport.zoom - 1) / Math.max(0.2, cam.minScale - 1))) : 1, depth = tiltOn ? easeInOut(1 - flat) : 0;
  const orbit = 2 * Math.PI * frame / (plan.fps * 16), yaw = depth * (cam.tiltAngles.yaw + cam.tiltAngles.drift * Math.sin(orbit)), pitch = depth * (cam.tiltAngles.pitch + cam.tiltAngles.drift * 0.4 * Math.cos(orbit));
  const planeFrame: React.CSSProperties = depth > 0 ? {borderRadius: 14 * depth, boxShadow: `0 ${(30 * depth).toFixed(1)}px ${(80 * depth).toFixed(1)}px rgba(0,0,0,${(0.55 * depth).toFixed(3)}), 0 0 0 1px rgba(255,255,255,${(0.08 * depth).toFixed(3)})`} : {};
  const plane = (view: React.ReactNode) => depth <= 0 ? view : <div style={{position: 'absolute', inset: 0, transformOrigin: '50% 50%', transform: `perspective(${cam.perspectivePx}px) rotateX(${pitch.toFixed(3)}deg) rotateY(${yaw.toFixed(3)}deg) scale(${(1 - 0.13 * depth).toFixed(4)})`}}>
    {view}
    {cam.edgeBlur > 0 && <div style={{position: 'absolute', left: Math.round(viewport.box.x), top: Math.round(viewport.box.y), width: Math.round(viewport.box.width), height: Math.round(viewport.box.height), borderRadius: 14 * depth, backdropFilter: `blur(${(cam.edgeBlur * 7 * depth).toFixed(2)}px)`, WebkitMaskImage: 'radial-gradient(ellipse at center, transparent 58%, black 100%)', maskImage: 'radial-gradient(ellipse at center, transparent 58%, black 100%)'}} />}
  </div>;
  return <Sequence from={clip.outputStartFrame} durationInFrames={clip.outputEndFrame - clip.outputStartFrame}><AbsoluteFill style={{...transitionStyle(clip, frame, plan.width, transitions), ...(enterFadeFrames > 0 && frame - clip.outputStartFrame < enterFadeFrames ? {opacity: Math.max(0, (frame - clip.outputStartFrame + 1) / (enterFadeFrames + 1))} : {}), ...enterStyle(clip, frame, plan.fps)}}>
    {(() => {const blur = activeEffects(effects, frame).find(e => e.operation.op === 'visual.blur'), main = plane(sourceView(viewport.box, viewport.sourceBox, 'main', planeFrame)); if (!blur) return main; const amount = (tuneOf(blur.operation).amount ?? 8) * fade(frame, blur.startFrame, effects.some(e => e.operation.op === 'text.cta' && e.endFrame === blur.endFrame) ? Number.MAX_SAFE_INTEGER : blur.endFrame, 12); return <div style={{position: 'absolute', inset: 0, filter: `blur(${amount.toFixed(2)}px)`, transform: 'scale(1.02)'}}>{main}</div>;})()}
    {insets.map(effect => {if (effect.operation.op !== 'layout.inset') return null; const r = effect.operation.params.rect; const outer = {x: r.x * plan.width, y: r.y * plan.height, width: r.w * plan.width, height: r.h * plan.height}; const scale = Math.min(outer.width / displaySize.width, outer.height / displaySize.height); const box = {...outer, x: outer.x + (outer.width - displaySize.width * scale) / 2, y: outer.y + (outer.height - displaySize.height * scale) / 2, width: displaySize.width * scale, height: displaySize.height * scale}; return sourceView(box, {x: 0, y: 0, width: box.width, height: box.height}, effect.operation.id);})}
  </AbsoluteFill></Sequence>;
};
