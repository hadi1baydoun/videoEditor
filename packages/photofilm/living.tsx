/**
 * LIVING DATA: the screen's own content moves as the camera arrives, from the element reads (OCR / pixel boxes,
 * values, the traced chart path, bars, rings). Every effect works on the REAL pixels:
 * - charts: the real chart is revealed left → right by a clip that follows the traced path, a glowing comet head at the
 *   frontier with a soft trail (the line and its area fill appear as the head passes);
 * - bars / progress: revealed by a clip from the left (or the bottom for a vertical bar), timed to the music's next beat;
 *   rings: a conic sweep;
 * - numbers count IN PLACE: a clean plate of the element's own (uniform) colour just over the value's box, the live value on
 *   top at the same size, weight, colour and alignment, counting from ~60 % with a digit roll, then a short glow as it lands;
 * - text / list / table rows: revealed row by row (clip + a small rise, staggered);
 * - status dots / badges: a soft pulse.
 * A cover or plate is used ONLY when the element's background was measured uniform (never a visible patch); otherwise only
 * light (the sweep, the glow) moves. Everything is drawn in the photo plane: (cw, ch) = the photo's size in plane px.
 */
import React from 'react';
import {Img} from 'remotion';
import {chartHeadAt, clamp01, easeOutCubic} from './rig.js';
import {formatCount, hexA, mixHex, parseCount, UI_FONT} from './shared.js';
import type {FilmPop} from './types.js';

export interface LivePlane {cw: number; ch: number; src: string; f: number; fps: number; W: number; accent: string;
  /** The film's beats (frames, absolute) and this shot's start frame, so reveals end on a beat. */ beats?: number[]; at?: number}

/** Frames from a reveal's start to the next beat 0.7-1.6 s later (else 1.1 s), so bars and rings fill with the music. */
export function beatLength(c: LivePlane, start: number) {
  const fps = c.fps, abs = (c.at ?? 0) + start, hit = (c.beats ?? []).find(b => b - abs >= 0.7 * fps && b - abs <= 1.6 * fps);
  return hit != null ? hit - abs : Math.round(1.1 * fps);
}

/** A counting value: whole digits only; the final value
 * is the source's own string. */
export const RollingValue: React.FC<{value: number; parsed: NonNullable<ReturnType<typeof parseCount>>; style: React.CSSProperties; final?: string}> = ({value, parsed, style, final}) => {
  const step = 10 ** -parsed.decimals, landed = Math.abs(value - parsed.n) < step / 2, text = landed ? final ?? formatCount(parsed, parsed.n) : formatCount(parsed, Math.round(value / step) * step);
  return <span style={{...style, display: 'inline-flex', whiteSpace: 'nowrap', lineHeight: 1}}>{text}</span>;
};

/**
 * The count IN PLACE (element px: w, h): a plate of the measured uniform colour just over the value's own box, the live value
 * drawn at the box's height (digit cap ≈ 0.72 em), weight and colour, aligned as on the screen; then a short positive glow and
 * the real pixels again. Without a uniform background there is no plate: only the glow.
 */
export const CountInPlace: React.FC<{pop: FilmPop; w: number; h: number; age: number; fps: number; from: number; seconds: number; accent: string}> = ({pop, w, h, age, fps, from, seconds, accent}) => {
  const c = pop.value ? parseCount(pop.value) : null, ln = pop.line;
  const cs = Math.max(1, seconds * fps), glowEnd = cs + 0.5 * fps, positive = mixHex(accent, '#7dffb0', 0.35);
  if (age < 0) return null;
  const glow = clamp01((age - cs) / (0.12 * fps)) * clamp01((glowEnd - age) / (0.3 * fps));
  if (!c || !ln || !pop.bg || pop.uniform === false) {
    // Glow only (no plate over a busy background).
    const a = clamp01(age / (0.3 * fps)) * clamp01((cs + 0.8 * fps - age) / (0.4 * fps));
    return a > 0.01 ? <div style={{position: 'absolute', left: -w * 0.15, top: -h * 0.3, width: w * 1.3, height: h * 1.6, borderRadius: '50%', mixBlendMode: 'screen', pointerEvents: 'none', background: `radial-gradient(ellipse at 50% 50%, ${hexA(positive, 0.32 * a)} 0%, transparent 70%)`}}/> : null;
  }
  const cover = 1 - clamp01((age - glowEnd) / 4); if (cover <= 0.01) return null;
  const lx = ln.x * w, ly = ln.y * h, lw = ln.w * w, lh = ln.h * h, padX = lh * 0.18, padY = lh * 0.16;
  const centre = ln.x + ln.w / 2, align = Math.abs(centre - 0.5) < 0.12 ? 'center' : ln.x + ln.w > 0.88 ? 'right' : 'left';
  const v = c.n * (from + (1 - from) * easeOutCubic(clamp01(age / cs))), chars = formatCount(c, c.n).length;
  const size = Math.min(lh / 0.72, (lw + padX) / Math.max(2, chars * 0.6));
  return <div style={{position: 'absolute', left: lx - padX, top: ly - padY, width: lw + 2 * padX, height: lh + 2 * padY, background: pop.bg, opacity: cover, overflow: 'hidden',
    display: 'flex', alignItems: 'center', justifyContent: align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'flex-start', padding: `0 ${padX}px`, boxSizing: 'border-box'}}>
    <RollingValue value={age >= cs ? c.n : v} parsed={c} final={pop.value} style={{fontFamily: UI_FONT, fontWeight: 700, fontVariantNumeric: 'tabular-nums', fontSize: size, color: pop.fg ?? '#ffffff',
      textShadow: glow > 0.01 ? `0 0 ${(lh * 0.5).toFixed(1)}px ${hexA(positive, 0.75 * glow)}, 0 0 ${(lh * 0.15).toFixed(1)}px ${hexA('#ffffff', 0.5 * glow)}` : undefined}}/>
  </div>;
};

/**
 * Covers that hide the not-yet-revealed part of a chart, bar or ring — drawn on the screen itself from the shot's first frame
 * (so the data is drawn when the focus lands, never shown first and erased). Only with a measured uniform background.
 * progress: 0 (nothing shown) → 1 (all real pixels).
 */
export const RevealCover: React.FC<{pop: FilmPop; c: LivePlane; progress: number}> = ({pop, c, progress}) => {
  if (!pop.bg || pop.uniform === false || progress >= 0.999) return null;
  const x = pop.x * c.cw, y = pop.y * c.ch, w = pop.w * c.cw, h = pop.h * c.ch, feather = Math.max(2, w * 0.02);
  if (pop.ring) {const deg = (progress * 360).toFixed(2);
    return <div style={{position: 'absolute', left: x, top: y, width: w, height: h, background: pop.bg, borderRadius: '50%', pointerEvents: 'none',
      WebkitMaskImage: `conic-gradient(from -90deg, transparent 0deg ${deg}deg, #000 ${deg}deg 360deg)`, maskImage: `conic-gradient(from -90deg, transparent 0deg ${deg}deg, #000 ${deg}deg 360deg)`}}/>;}
  const vertical = pop.kind === 'BAR' && h > w * 1.4;
  if (vertical) {const top = y + h * (1 - progress); return <div style={{position: 'absolute', left: x - 1, top: y - 1, width: w + 2, height: Math.max(0, top - y) + 1, background: pop.bg, pointerEvents: 'none'}}/>;}
  // The frontier: the traced path's head for a chart (the clip follows chartPath), the fill for a bar.
  const head = pop.kind === 'CHART' && pop.path && pop.path.length >= 4 ? chartHeadAt(pop.path, progress) : null;
  const fx = x + (head ? head.x : progress) * w;
  return <div style={{position: 'absolute', left: fx, top: y - 1, width: Math.max(0, x + w - fx) + 1, height: h + 2, background: pop.bg, pointerEvents: 'none',
    WebkitMaskImage: `linear-gradient(90deg, transparent 0, #000 ${feather}px)`, maskImage: `linear-gradient(90deg, transparent 0, #000 ${feather}px)`}}/>;
};

/** The glowing comet at a chart's frontier with a soft trail along the revealed line (plane px). */
export const ChartComet: React.FC<{pop: FilmPop; c: LivePlane; progress: number; glow: number}> = ({pop, c, progress, glow}) => {
  if (!pop.path || pop.path.length < 4 || progress <= 0 || progress >= 1) return null;
  const head = chartHeadAt(pop.path, progress); if (!head || head.done) return null;
  const x = pop.x * c.cw, y = pop.y * c.ch, w = pop.w * c.cw, h = pop.h * c.ch, edge = Math.max(1.5, c.W * 0.0013), comet = mixHex(c.accent, '#ffffff', 0.35);
  const pts: Array<[number, number]> = []; for (let k = 0; k + 1 < pop.path.length; k += 2) pts.push([x + pop.path[k] * w, y + pop.path[k + 1] * h]);
  const hx = x + head.x * w, hy = y + head.y * h, tailFrom = Math.max(0, head.index - Math.round(pts.length * 0.12)), tail = [...pts.slice(tailFrom, head.index + 1), [hx, hy] as [number, number]];
  const d = tail.length > 1 ? `M ${tail.map(q => `${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join(' L ')}` : null, gid = `ct-${Math.round(x)}-${Math.round(y)}`;
  return <svg width={c.cw} height={c.ch} style={{position: 'absolute', left: 0, top: 0, overflow: 'visible', mixBlendMode: 'screen', pointerEvents: 'none'}}>
    {d && <><defs><linearGradient id={gid} gradientUnits="userSpaceOnUse" x1={tail[0][0]} y1={tail[0][1]} x2={hx} y2={hy}><stop offset="0%" stopColor={comet} stopOpacity={0}/><stop offset="100%" stopColor={comet} stopOpacity={0.85 * glow}/></linearGradient></defs>
      <path d={d} fill="none" stroke={`url(#${gid})`} strokeWidth={edge * 5} strokeLinecap="round" strokeLinejoin="round"/></>}
    <circle cx={hx} cy={hy} r={edge * 11} fill={c.accent} opacity={0.2 * glow}/><circle cx={hx} cy={hy} r={edge * 5} fill={comet} opacity={0.55}/>
    <circle cx={hx} cy={hy} r={edge * 2.4} fill="#ffffff" style={{filter: `drop-shadow(0 0 ${edge * 6}px ${c.accent})`}}/>
  </svg>;
};

/** The glowing leading edge of a filling bar (plane px). */
export const BarEdge: React.FC<{pop: FilmPop; c: LivePlane; progress: number; glow: number}> = ({pop, c, progress, glow}) => {
  if (progress <= 0 || progress >= 1 || pop.ring) return null;
  const x = pop.x * c.cw, y = pop.y * c.ch, w = pop.w * c.cw, h = pop.h * c.ch, edge = Math.max(1.5, c.W * 0.0013), vertical = h > w * 1.4;
  return vertical ? <div style={{position: 'absolute', left: x - w * 0.2, top: y + h * (1 - progress) - edge, width: w * 1.4, height: edge * 2, background: '#ffffff', boxShadow: `0 0 ${edge * 8}px ${c.accent}`, opacity: 0.9 * glow, pointerEvents: 'none'}}/>
    : <div style={{position: 'absolute', left: x + progress * w - edge, top: y - h * 0.2, width: edge * 2, height: h * 1.4, background: '#ffffff', boxShadow: `0 0 ${edge * 8}px ${c.accent}`, opacity: 0.9 * glow, pointerEvents: 'none'}}/>;
};

/**
 * Text / list / table rows revealed row by row inside an element (element px; the element's crop is `src` positioned at
 * (-x, -y) in a cw × ch plane): a cover of the element's uniform colour, then each row's real pixels clip in with a 6-10 px
 * rise, 40-70 ms apart. Nothing when the background is not uniform or there is only one row.
 */
export const RowsReveal: React.FC<{pop: FilmPop; c: LivePlane; age: number; w: number; h: number; x: number; y: number}> = ({pop, c, age, w, h, x, y}) => {
  const rows = pop.rows ?? []; if (!pop.bg || pop.uniform === false || rows.length < 2 || age < 0) return null;
  const fps = c.fps, gap = Math.round(Math.min(0.07, Math.max(0.04, 0.6 / rows.length)) * fps), each = Math.round(0.3 * fps), done = (rows.length - 1) * gap + each;
  if (age > done + 2) return null;
  const rise = Math.min(10, Math.max(6, h * 0.02)) * c.W / 1920;
  return <>
    <div style={{position: 'absolute', inset: 0, background: pop.bg, pointerEvents: 'none'}}/>
    {rows.map(([t, b], i) => {const e = easeOutCubic(clamp01((age - i * gap) / each)); if (e <= 0) return null; const top = t * h, hh = Math.max(1, (b - t) * h);
      return <div key={i} style={{position: 'absolute', left: 0, top, width: w, height: hh + rise, overflow: 'hidden', opacity: e, pointerEvents: 'none'}}>
        <Img src={c.src} style={{position: 'absolute', left: -x, top: -y - top + (1 - e) * rise, width: c.cw, height: c.ch, maxWidth: 'none'}}/>
      </div>;})}
  </>;
};

/** A soft pulse behind a status dot / badge (never a flash). */
export const StatusPulse: React.FC<{w: number; h: number; f: number; fps: number; accent: string}> = ({w, h, f, fps, accent}) => {
  const k = 0.5 + 0.5 * Math.sin(f / fps * Math.PI * 1.4);
  return <div style={{position: 'absolute', left: -w * 0.25, top: -h * 0.5, width: w * 1.5, height: h * 2, borderRadius: '50%', mixBlendMode: 'screen', pointerEvents: 'none', background: `radial-gradient(ellipse at 50% 50%, ${hexA(accent, 0.18 + 0.2 * k)} 0%, transparent 70%)`}}/>;
};
