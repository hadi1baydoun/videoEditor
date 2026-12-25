/**
 * Transitions (§10E), entering (p: 0 → 1 = fully in) and leaving (p: 0 → 1 = gone). never a
 * cross-dissolve between two pictures — the incoming item covers the outgoing one by motion or by a mask (wipe, iris, clock,
 * luma), never by opacity. FADE / DIP remain only for text cards. Lengths are seconds in the catalogue, scaled by the tune.
 *
 * Combined motion: a transition's zoom is part of the visible motion of its scene, so it is returned
 * as numbers (scale, shift) the motion guard measures together with the camera, and it always keeps the scene's own zoom
 * direction — an entering zoom settles from larger (an outward move), a leaving zoom grows (an inward move); the one that
 * would run against the scene's zoom is left out (its light, blur and lateral motion stay), so no transition pumps.
 */
import type React from 'react';
import {TRANSITION_SECONDS, type ZoomDirection} from './catalog.js';
import {clamp01, easeInCubic, easeOutCubic} from './rig.js';
import {shotTransition, type FilmItem, type FilmStyle, type ItemTransition} from './types.js';

/** How the cut into an item looks: the planner's choice, else the film's transition. */
export const defaultIn = (item: FilmItem, style: FilmStyle): ItemTransition => item.tin ? (item.kind === 'SHOT' ? shotTransition(item.tin) : item.tin) : item.kind === 'SHOT' ? shotTransition(style.transition) : 'DIP';
/** One side of a transition: opacity, zoom (1 = none), lateral shift (px), blur (px), and an optional mask / filter. */
export type Fx = {opacity: number; scale: number; tx: number; blur: number; mask?: string; filter?: string};
const NONE: Fx = {opacity: 1, scale: 1, tx: 0, blur: 0};
/** Frames a transition overlaps two items at this frame rate and tune. */
export const transitionFrames = (kind: string | undefined, fps: number, scale = 1) => Math.round((TRANSITION_SECONDS[kind ?? 'CUT'] ?? 0) * fps * scale);
/** A transition zoom may run only with the scene's own zoom: entering zooms are outward, leaving zooms inward (FLAT = outward). */
const zoomAllowed = (entering: boolean, dir: ZoomDirection) => entering ? dir !== 'IN' : dir === 'IN';

export function enter(kind: string, p: number, W: number, dir: ZoomDirection): Fx {
  const e = easeOutCubic(p), z = (a: number) => zoomAllowed(true, dir) ? 1 + a * (1 - e) : 1;
  switch (kind) {
    case 'CUT': case 'SMASH_CUT': case 'J_CUT': case 'L_CUT': case 'FLASH_FRAME': return NONE;
    case 'FLASH': case 'LIGHT': case 'PUNCH': return {opacity: 1, scale: z(0.32), tx: 0, blur: (1 - e) * W * 0.006};
    case 'WHIP': return {opacity: 1, scale: z(0.06), tx: (1 - e) * W * 0.75, blur: (1 - e) * W * 0.012};
    case 'WHIP_L': return {opacity: 1, scale: z(0.06), tx: -(1 - e) * W * 0.75, blur: (1 - e) * W * 0.012};
    case 'GLIDE': return {opacity: 1, scale: z(0.04), tx: (1 - e) * W * 0.35, blur: (1 - e) * W * 0.006};
    case 'DIP': return {...NONE, opacity: clamp01(p * 2 - 1)};
    case 'FADE': return {opacity: e, scale: z(0.04), tx: 0, blur: (1 - e) * W * 0.004};
    case 'MATCH_CUT': return {opacity: 1, scale: z(0.06), tx: 0, blur: 0};
    case 'MORPH_CUT': return {opacity: 1, scale: z(0.16), tx: 0, blur: (1 - e) * W * 0.004};
    case 'BLUR_ZOOM': return {opacity: 1, scale: z(0.25), tx: 0, blur: (1 - e) * W * 0.014};
    case 'SLIDE': return {...NONE, tx: (1 - e) * W};
    case 'LIGHT_LEAK': return {...NONE, filter: `brightness(${1 + (1 - e) * 0.35})`};
    case 'IRIS': {const r = e * 75; return {...NONE, mask: `radial-gradient(circle at 50% 50%, #000 ${r}%, transparent ${r + 2}%)`};}
    case 'CLOCK_WIPE': {const deg = e * 360; return {...NONE, mask: `conic-gradient(from 0deg at 50% 50%, #000 ${deg}deg, transparent ${deg + 0.5}deg)`};}
    case 'FLARE_WIPE': {const x = e * 120 - 10; return {...NONE, mask: `linear-gradient(90deg, #000 ${x - 6}%, transparent ${x + 6}%)`};}
    case 'LUMA_WIPE': {const r = e * 110; return {...NONE, mask: `radial-gradient(ellipse 120% 90% at 30% 40%, #000 ${r - 18}%, transparent ${r}%)`};}
    case 'GLITCH': {const j = p < 1 ? Math.round((1 - p) * 3) : 0; return {...NONE, tx: (j % 2 ? 1 : -1) * j * W * 0.004, filter: j ? `drop-shadow(${W * 0.004}px 0 rgba(255,0,80,.5)) drop-shadow(-${W * 0.004}px 0 rgba(0,240,255,.5))` : undefined};}
    default: return {opacity: 1, scale: z(0.04), tx: 0, blur: (1 - e) * W * 0.004};
  }
}
export function leave(kind: string, p: number, W: number, dir: ZoomDirection): Fx {
  const e = easeInCubic(p), z = (a: number) => zoomAllowed(false, dir) ? 1 + a * e : 1;
  switch (kind) {
    case 'CUT': case 'SMASH_CUT': case 'J_CUT': case 'L_CUT': case 'FLASH_FRAME': case 'IRIS': case 'CLOCK_WIPE': case 'FLARE_WIPE': case 'LUMA_WIPE': case 'LIGHT_LEAK': case 'MATCH_CUT': case 'GLITCH': return NONE;
    case 'FLASH': case 'LIGHT': case 'PUNCH': return {opacity: 1 - p ** 2.2, scale: z(0.6), tx: 0, blur: e * W * 0.006};
    case 'WHIP': return {opacity: 1, scale: z(0.06), tx: -e * W * 0.75, blur: e * W * 0.012};
    case 'WHIP_L': return {opacity: 1, scale: z(0.06), tx: e * W * 0.75, blur: e * W * 0.012};
    case 'GLIDE': return {opacity: 1, scale: 1, tx: -e * W * 0.35, blur: e * W * 0.006};
    case 'DIP': return {...NONE, opacity: 1 - clamp01(p * 2)};
    case 'FADE': return {opacity: 1 - e * 0.9, scale: 1, tx: 0, blur: e * W * 0.004};
    case 'MORPH_CUT': return {opacity: 1, scale: z(0.12), tx: 0, blur: e * W * 0.004};
    case 'BLUR_ZOOM': return {opacity: 1, scale: z(0.25), tx: 0, blur: e * W * 0.014};
    case 'SLIDE': return {...NONE, tx: -e * W * 0.6};
    default: return {opacity: 1 - e * 0.9, scale: 1, tx: 0, blur: e * W * 0.004};
  }
}
export interface TransitInput {tin: string; tout: string; f: number; d: number; W: number; fps: number; first: boolean; last: boolean; scale?: number; dir: ZoomDirection}
/** The entering and leaving transitions of an item at frame f, combined (the numbers the motion guard measures). */
export function transitionMotion(x: TransitInput): Fx & {masked: boolean} {
  const ti = transitionFrames(x.tin, x.fps, x.scale), to = transitionFrames(x.tout, x.fps, x.scale);
  const a = x.first || !ti ? NONE : enter(x.tin, clamp01(x.f / ti), x.W, x.dir), b = x.last || !to ? NONE : leave(x.tout, clamp01((x.f - (x.d - to)) / to), x.W, x.dir);
  // A DIP is dark for at most 4 frames — the outgoing item is gone 2 frames before
  // the middle of the overlap, the incoming one starts 2 frames after it (each fades over the rest of its half).
  const dipIn = (n: number, len: number) => {const half = len / 2, gap = Math.min(2, half * 0.5); return clamp01((n - half - gap) / Math.max(1, half - gap));};
  if (!x.first && ti && x.tin === 'DIP') a.opacity = dipIn(x.f, ti);
  if (!x.last && to && x.tout === 'DIP') b.opacity = 1 - clamp01((x.f - (x.d - to)) / Math.max(1, to / 2 - Math.min(2, to / 4)));
  // Round 9: a transition may blur only within 4 frames of its cut — never a fully soft frame for longer.
  const near = x.f < 4 || x.d - x.f <= 4;
  return {opacity: Math.min(a.opacity, b.opacity), scale: a.scale * b.scale, tx: a.tx + b.tx, blur: near ? a.blur + b.blur : 0, filter: [a.filter, b.filter].filter(Boolean).join(' ') || undefined, mask: a.mask, masked: !!a.mask && x.f < ti};
}
/** The style of an item for its entering and leaving transitions (fps- and tune-aware). */
export function transit(x: TransitInput): React.CSSProperties {
  const m = transitionMotion(x), transform = [Math.abs(m.tx) > 0.01 ? `translateX(${m.tx.toFixed(2)}px)` : '', Math.abs(m.scale - 1) > 1e-4 ? `scale(${m.scale.toFixed(4)})` : ''].filter(Boolean).join(' ');
  const filters = [m.blur > 0.02 ? `blur(${m.blur.toFixed(2)}px)` : '', m.filter ?? ''].filter(Boolean).join(' ');
  return {opacity: m.opacity, transform: transform || undefined, filter: filters || undefined, ...(m.masked && m.mask ? {WebkitMaskImage: m.mask, maskImage: m.mask} : {})};
}
