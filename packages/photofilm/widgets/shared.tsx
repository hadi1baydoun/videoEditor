/** What every living widget receives, and the pieces they share (background, label, counting value). */
import React from 'react';
import {clamp01, easeOutCubic} from '../rig.js';
import {formatCount, hexA, mixHex, parseCount, UI_FONT} from '../shared.js';
import {RollingValue} from '../living.js';
import type {WidgetSpec} from '../types.js';

export interface WidgetProps {
  spec: WidgetSpec;
  /** The element's size in plane px and its place in the photo plane (cw × ch), for widgets that animate the real pixels. */
  w: number; h: number; x: number; y: number; cw: number; ch: number; src: string;
  /** Frames since the camera arrived on it (negative before), the current frame, fps, the output width (scale). */
  age: number; f: number; fps: number; W: number; accent: string;
  /** Where the counting starts (share of the value) and how long it runs (s); the frames to the next beat. */
  countFrom: number; countSeconds: number; beatLen: number;
}
/** The widget's own surface: the screenshot's sampled background colour, radius and border — it hides the original pixels. */
export const Surface: React.FC<{spec: WidgetSpec; w: number; h: number; children?: React.ReactNode}> = ({spec, w, h, children}) =>
  <div style={{position: 'absolute', inset: 0, background: spec.style.bg, borderRadius: Math.min(w, h) * spec.style.radius, overflow: 'hidden', boxShadow: spec.style.border ? `inset 0 0 0 1px ${spec.style.border}` : undefined}}>{children}</div>;
/** The label in the sampled secondary colour, revealed with a short mask wipe. */
export const Label: React.FC<{text: string | null | undefined; size: number; color: string; age: number; fps: number; style?: React.CSSProperties}> = ({text, size, color, age, fps, style}) => {
  if (!text) return null; const e = easeOutCubic(clamp01(age / (0.35 * fps)));
  return <div style={{position: 'absolute', fontFamily: UI_FONT, fontSize: size, fontWeight: 600, letterSpacing: '0.04em', color, whiteSpace: 'nowrap', lineHeight: 1.1, clipPath: `inset(0 ${((1 - e) * 100).toFixed(1)}% 0 0)`, transform: `translateY(${((1 - e) * size * 0.4).toFixed(2)}px)`, ...style}}>{text}</div>;
};
/** A verified value counting up from countFrom with a digit roll, and a short positive glow as it lands. Non-numeric values reveal. */
export const CountingValue: React.FC<{value: string; size: number; color: string; accent: string; age: number; fps: number; from: number; seconds: number; weight?: number; style?: React.CSSProperties}> = ({value, size, color, accent, age, fps, from, seconds, weight = 700, style}) => {
  const c = parseCount(value), cs = Math.max(1, seconds * fps), glow = clamp01((age - cs) / (0.12 * fps)) * clamp01((cs + 0.6 * fps - age) / (0.3 * fps)), positive = mixHex(accent, '#7dffb0', 0.35);
  const base: React.CSSProperties = {fontFamily: UI_FONT, fontWeight: weight, fontVariantNumeric: 'tabular-nums', fontSize: size, color, lineHeight: 1, whiteSpace: 'nowrap',
    textShadow: glow > 0.01 ? `0 0 ${(size * 0.45).toFixed(1)}px ${hexA(positive, 0.8 * glow)}, 0 0 ${(size * 0.12).toFixed(1)}px ${hexA('#ffffff', 0.5 * glow)}` : undefined};
  const appear = clamp01(age / (0.15 * fps));
  if (!c) return <span style={{...base, ...style, opacity: appear}}>{value}</span>;
  const v = c.n * (from + (1 - from) * easeOutCubic(clamp01(age / cs)));
  return <span style={{...style, opacity: appear}}><RollingValue value={age >= cs ? c.n : v} parsed={c} final={value} style={base}/></span>;
};
export const finalText = (value: string) => {const c = parseCount(value); return c ? formatCount(c, c.n) : value;};
