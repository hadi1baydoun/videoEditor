/**
 * The v3 scene kinds that are not fly-overs (§1, §9, §10C): kinetic TYPE, big NUMBER with its receipt, STACK / SPLIT / BENTO /
 * EXPLODED arrangements of real crops, grounded WIDGETs (ring gauge, before/after, rule pills, sharp metric tile), MORPH
 * (shared element), BRIDGE / TUNNEL fly-throughs, the owner's QUOTE and AI footage scenes.
 * Data rule (owner 2026-10-15): every word and number shown here comes from the screens' facts, the screenshots or the owner's
 * own words — these components only arrange, light and animate them.
 */
import React from 'react';
import {AbsoluteFill, Img, OffthreadVideo, random, useCurrentFrame} from 'remotion';
import {evolvePath} from '@remotion/paths';
import {Backdrop, StageLift} from './look.js';
import {FootageLayer} from './common.js';
import {bezier, clamp01, easeOutCubic, lerp} from './rig.js';
import {accentOf, barsOf, bodyFont, countProgress, countText, displayFont, formatCount, hexA, lookOf, parseCount, pulseAt, safeZone, secondOf, tuneOf, UI_FONT, urlOf} from './shared.js';
import {KineticText, fitSize} from './text.js';
import {CAPTION_MAX_TRACK, TYPE_TOKENS, captionSize} from './type-tokens.js';
import {fitCrop} from './cutout.js';
import {defaultIn, transit, transitionFrames} from './transitions.js';
import type {Box, FilmBridge, FilmClip, FilmGraphic, FilmItem, FilmLayer, FilmMorph, FilmNumber, FilmPhoto, FilmProps, FilmQuote, FilmStack, FilmType, FilmWidget, ItemTransition} from './types.js';

const soft = bezier(0.33, 0, 0.2, 1);
type Common = {p: FilmProps; index: number; at: number; first: boolean; last: boolean; tout: ItemTransition};

/** The frame of a scene: its transition, its background (brand void or the look's gradient) and its text-safe box. */
function useScene(item: FilmItem, c: Common) {
  const f = useCurrentFrame(), {p} = c, {width: W, height: H, style, fps} = p, tune = tuneOf(p, item), look = lookOf(style, tune), accent = accentOf(style, tune), d = item.frames;
  const tr = transit({tin: defaultIn(item, style), tout: c.tout, f, d, W, fps, first: c.first, last: c.last, scale: tune.transitionScale, dir: 'FLAT'}), bars = barsOf(p, tune), zone = safeZone(W, H, bars);
  const outAt = d - (c.last ? 0 : transitionFrames(c.tout, fps, tune.transitionScale)) - Math.round(tune.captionOut * fps);
  const bgKind = tune.background !== 'AUTO' ? tune.background : style.background ?? 'NEBULA';
  const bg = style.brand ? <Backdrop kind={bgKind === 'WORLD_STAGE' ? 'NEBULA' : bgKind} brand={style.brand} f={c.at + f} W={W} H={H} fps={fps} total={p.frames} tune={tune}/>
    : <><AbsoluteFill style={{background: `radial-gradient(ellipse at 50% 45%, ${look.haze} 0%, ${look.bg} 72%)`}}/>
      {/* The same lit stage as every shot and card. */}
      <StageLift brand={{primary: accent, background: look.bg, backgroundTo: look.haze, nebula: [look.bg, look.haze, accent], text: '#ffffff'}} amount={tune.backdropLift ?? 0.75}/></>;
  return {f, W, H, fps, tune, look, accent, d, tr, bars, zone, outAt, bg, unit: Math.min(W, H), portrait: H > W, music: pulseAt(p, c.at + f)};
}
/** A real crop of a screen as a lit glass slab (positions in screen px). */
const Slab: React.FC<{photo: FilmPhoto; box: Box; x: number; y: number; w: number; h: number; accent: string; W: number; glow?: number; style?: React.CSSProperties}> = ({photo, box, x, y, w, h, accent, W, glow = 1, style}) => {
  const sx = w / box.w, sy = h / box.h, px = W / 1920;
  return <div style={{position: 'absolute', left: x, top: y, width: w, height: h, borderRadius: Math.min(w, h) * 0.05, overflow: 'hidden', border: `${2 * px}px solid ${hexA(accent, 0.75 * glow)}`,
    boxShadow: `0 ${24 * px}px ${50 * px}px rgba(0,0,0,.75), 0 0 ${40 * px}px ${hexA(accent, 0.3 * glow)}`, ...style}}>
    <Img src={photo.url} style={{position: 'absolute', left: -box.x * sx, top: -box.y * sy, width: sx, height: sy, maxWidth: 'none'}}/>
    <div style={{position: 'absolute', left: '6%', right: '6%', top: 0, height: Math.max(1, px * 1.5), background: 'linear-gradient(90deg, transparent, rgba(255,255,255,.7), transparent)'}}/>
  </div>;
};
/** A crop's size fitted into a w×h box keeping the real aspect ratio. */
// Never enlarged past the film's sharpness limit (sharpK, layout px per source px).
const fitBox = (photo: FilmPhoto, box: Box, maxW: number, maxH: number, maxK = Infinity) => {const f = fitCrop(photo.width, photo.height, box, maxW, maxH, maxK); return {w: f.w, h: f.h};};
const captionOf = (text: string | null, s: ReturnType<typeof useScene>, style: FilmProps['style'], textStyle?: string) => text ? <div style={{position: 'absolute', left: s.zone.left, right: s.zone.right, bottom: s.zone.bottom + s.unit * 0.02}}>
  <KineticText lines={[text]} style={textStyle ?? style.textStyle ?? 'BLUR_IN'} f={s.f - Math.round(0.3 * s.fps)} fps={s.fps} size={captionSize(s.H, s.unit * 0.05 * s.tune.typeScale)} font={displayFont(style, s.tune)} color="#ffffff" accent={s.accent} out={s.outAt - Math.round(0.3 * s.fps)} staggerMs={s.tune.staggerMs} overshoot={s.tune.overshoot} maxTrack={CAPTION_MAX_TRACK}/>
</div> : null;

/** TYPE: a full-screen kinetic phrase, sized to fit, one key word in the brand colour (numbered for countdown films). */
export const TypeScene: React.FC<Common & {item: FilmType}> = ({item, ...c}) => {
  const s = useScene(item, c), {style} = c.p, font = displayFont(style, s.tune), width = s.W - s.zone.left - s.zone.right;
  const max = s.unit * (item.lines.length > 1 ? 0.1 : 0.13) * s.tune.typeScale, size = fitSize(item.lines, width * 0.92, font, max, s.unit * 0.035);
  return <AbsoluteFill style={s.tr}>
    {item.footage ? <AbsoluteFill style={{filter: 'brightness(0.8)'}}><FootageLayer p={c.p} id={item.footage} tune={{...s.tune, footageBlend: 1}} accent={s.accent}/></AbsoluteFill> : s.bg}
    <AbsoluteFill style={{background: `radial-gradient(ellipse at 50% 50%, ${hexA(s.accent, 0.1 * (1 + (s.music - 0.5) * 2 * s.tune.pulse))} 0%, transparent 62%)`}}/>
    <AbsoluteFill style={{justifyContent: 'center', alignItems: 'center', padding: `${s.zone.top}px ${s.zone.right}px ${s.zone.bottom}px ${s.zone.left}px`, flexDirection: 'column', gap: s.unit * 0.02}}>
      {item.numbered && <div style={{fontFamily: font.family, fontWeight: 800, fontSize: size * 0.9, color: 'transparent', WebkitTextStroke: `${Math.max(2, s.unit * 0.003)}px ${s.accent}`, opacity: easeOutCubic(clamp01(s.f / (0.3 * s.fps))), lineHeight: 1}}>{item.numbered}</div>}
      <KineticText lines={item.lines} keyWord={item.key} style={item.textStyle} f={s.f} fps={s.fps} size={size} font={font} color={s.look.text} accent={s.accent} out={s.outAt} staggerMs={s.tune.staggerMs} overshoot={s.tune.overshoot} swap={item.swap}/>
    </AbsoluteFill>
  </AbsoluteFill>;
};

/** NUMBER: a real number, very large; beside it the crop it came from (the receipt) lifting as a glass slab. */
export const NumberScene: React.FC<Common & {item: FilmNumber; photos: Map<string, FilmPhoto>}> = ({item, photos, ...c}) => {
  const s = useScene(item, c), photo = photos.get(item.photoId), {style} = c.p, font = displayFont(style, s.tune), counters = s.tune.counters === 'ON' || (s.tune.counters !== 'OFF' && !!style.counters);
  if (!photo) return null;
  const parsed = parseCount(item.value), cs = s.tune.countSeconds * s.fps, start = Math.round(0.35 * s.fps);
  const shown = counters && parsed ? countText(item.value, parsed, s.tune.countFrom, easeOutCubic(countProgress(s.f, start, cs, s.d, s.fps))) : item.value;
  const slabIn = easeOutCubic(clamp01(s.f / (0.6 * s.fps))), area = {x: s.zone.left, y: s.zone.top, w: s.W - s.zone.left - s.zone.right, h: s.H - s.zone.top - s.zone.bottom};
  const crop = fitBox(photo, item.box, s.portrait ? area.w * 0.8 : area.w * 0.38, s.portrait ? area.h * 0.34 : area.h * 0.6, c.p.sharpK);
  const numW = s.portrait ? area.w : area.w * 0.56, numSize = fitSize([item.value], numW, {...font, weight: 800}, s.unit * 0.24 * s.tune.typeScale, s.unit * 0.06);
  const reveal = counters ? 1 : soft(clamp01((s.f - start) / (0.5 * s.fps)));
  const cx = s.portrait ? area.x + (area.w - crop.w) / 2 : area.x + area.w - crop.w, cy = s.portrait ? area.y + area.h - crop.h - (item.caption ? s.unit * 0.12 : 0) : area.y + (area.h - crop.h) / 2;
  return <AbsoluteFill style={s.tr}>
    {s.bg}
    <div style={{position: 'absolute', inset: 0, perspective: s.W}}>
      <Slab photo={photo} box={item.box} x={cx} y={cy} w={crop.w} h={crop.h} accent={s.accent} W={s.W} style={{transform: `translateY(${(1 - slabIn) * s.unit * 0.08}px) rotateY(${s.portrait ? 0 : -8 * slabIn}deg) translateZ(${slabIn * s.unit * 0.04}px)`, opacity: slabIn}}/>
    </div>
    <div style={{position: 'absolute', left: area.x, top: s.portrait ? area.y + area.h * 0.08 : area.y, width: numW, height: s.portrait ? area.h * 0.45 : area.h, display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: s.portrait ? 'center' : 'flex-start'}}>
      {item.label && <div style={{fontFamily: UI_FONT, fontWeight: 700, fontSize: s.unit * 0.026, letterSpacing: '0.06em', textTransform: 'uppercase', color: s.accent, opacity: clamp01(s.f / (0.3 * s.fps)), marginBottom: s.unit * 0.01}}>{item.label}</div>}
      <div style={{fontFamily: font.family, fontWeight: 800, fontSize: numSize, lineHeight: 1, color: s.look.text, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', clipPath: `inset(${(1 - reveal) * 100}% 0 0 0)`, transform: `translateY(${(1 - reveal) * numSize * 0.3}px)`,
        textShadow: TYPE_TOKENS.number.shadow}}>{shown}</div>
      <div style={{height: Math.max(2, s.unit * 0.004), width: lerp(soft(clamp01((s.f - start - cs * 0.5) / (0.5 * s.fps))), 0, numW * 0.6), background: `linear-gradient(90deg, ${s.accent}, transparent)`, marginTop: s.unit * 0.02, boxShadow: `0 0 ${s.unit * 0.02}px ${s.accent}`}}/>
    </div>
    {captionOf(item.caption, s, style, item.textStyle)}
  </AbsoluteFill>;
};

/** STACK / SPLIT / BENTO / EXPLODED arrangements of real crops (rule → result → deploy, side by side, a wall, or layers). */
export const StackScene: React.FC<Common & {item: FilmStack; photos: Map<string, FilmPhoto>}> = ({item, photos, ...c}) => {
  const s = useScene(item, c), {style} = c.p, layers = item.layers.map(l => ({l, ph: photos.get(l.photoId)})).filter((x): x is {l: FilmLayer; ph: FilmPhoto} => !!x.ph);
  // STACK: one card per caption beat, 0.9 s apart, then a 1.2 s hold so every card is readable.
  const area = {x: s.zone.left, y: s.zone.top, w: s.W - s.zone.left - s.zone.right, h: s.H - s.zone.top - s.zone.bottom - (item.caption ? s.unit * 0.12 : 0)}, n = layers.length;
  const slot = item.mode === 'STACK' ? Math.max(0.3 * s.fps, Math.min(0.9 * s.fps, (s.d - 1.35 * s.fps) / Math.max(1, n))) : Math.max(0.3 * s.fps, (s.d * 0.55) / Math.max(1, n));
  const arrive = (i: number) => easeOutCubic(clamp01((s.f - Math.round(0.15 * s.fps) - i * slot) / (0.55 * s.fps)));
  let body: React.ReactNode = null;
  if (item.mode === 'SPLIT') {
    const cols = s.portrait ? 1 : n, rows = s.portrait ? n : 1, gw = area.w / cols, gh = area.h / rows;
    body = layers.map(({l, ph}, i) => {const fb = fitBox(ph, l.box, gw * 0.9, gh * 0.9, c.p.sharpK), a = arrive(i), x = area.x + (s.portrait ? 0 : i * gw) + (gw - fb.w) / 2, y = area.y + (s.portrait ? i * gh : 0) + (gh - fb.h) / 2;
      return <Slab key={i} photo={ph} box={l.box} x={x} y={y} w={fb.w} h={fb.h} accent={s.accent} W={s.W} style={{opacity: a, transform: `translateY(${(1 - a) * s.unit * 0.12}px)`}}/>;});
    body = <>{body}{!s.portrait && layers.slice(1).map((_, i) => <div key={`d${i}`} style={{position: 'absolute', left: area.x + (i + 1) * area.w / n, top: area.y + area.h * 0.1, height: area.h * 0.8 * arrive(i + 1), width: Math.max(1, s.W * 0.0015), background: s.accent, boxShadow: `0 0 ${s.W * 0.006}px ${s.accent}`}}/>)}</>;
  } else if (item.mode === 'BENTO') {
    const cols = s.portrait ? 2 : Math.min(3, Math.max(2, Math.ceil(Math.sqrt(n + 1)))), rows = Math.ceil(n / cols), gw = area.w / cols, gh = area.h / rows, lit = item.light ?? 0;
    body = layers.map(({l, ph}, i) => {const fb = fitBox(ph, l.box, gw * 0.92, gh * 0.9, c.p.sharpK), a = arrive(i), r = Math.floor(i / cols), col = i % cols, on = i === lit && s.f > s.d * 0.6;
      return <Slab key={i} photo={ph} box={l.box} x={area.x + col * gw + (gw - fb.w) / 2} y={area.y + r * gh + (gh - fb.h) / 2} w={fb.w} h={fb.h} accent={s.accent} W={s.W} glow={on ? 1.6 : 0.6} style={{opacity: a * (on || s.f < s.d * 0.6 ? 1 : 0.55), transform: `scale(${lerp(a, 0.85, on ? 1.05 : 1)})`}}/>;});
  } else if (item.mode === 'EXPLODED') {
    // The screen's layers separate into an isometric stack in depth: the full screen at the bottom, its elements above it.
    const base = layers[0], fb = base ? fitBox(base.ph, base.l.box, area.w * 0.62, area.h * 0.62, c.p.sharpK) : {w: 0, h: 0}, sep = easeOutCubic(clamp01((s.f - 0.3 * s.fps) / (s.d * 0.5)));
    body = base ? <div style={{position: 'absolute', left: area.x + (area.w - fb.w) / 2, top: area.y + (area.h - fb.h) / 2, width: fb.w, height: fb.h, transformStyle: 'preserve-3d', transform: `rotateX(${lerp(sep, 20, 55)}deg) rotateZ(${lerp(sep, -10, -35)}deg)`}}>
      {layers.map(({l, ph}, i) => {const sx = fb.w / base.l.box.w, sy = fb.h / base.l.box.h, x = i ? (l.box.x - base.l.box.x) * sx : 0, y = i ? (l.box.y - base.l.box.y) * sy : 0, w = i ? l.box.w * sx : fb.w, h = i ? l.box.h * sy : fb.h;
        return <Slab key={i} photo={ph} box={l.box} x={x} y={y} w={w} h={h} accent={s.accent} W={s.W} glow={i ? 1 : 0.5} style={{transform: `translateZ(${i * sep * s.unit * 0.09}px)`}}/>;})}
    </div> : null;
    body = <div style={{position: 'absolute', inset: 0, perspective: s.W * 1.4}}>{body}</div>;
  } else {
    // STACK: crops fly in one after another on the beat and stack in depth (the newest in front).
    body = <div style={{position: 'absolute', inset: 0, perspective: s.W * 1.2}}>{layers.map(({l, ph}, i) => {const a = arrive(i), fb = fitBox(ph, l.box, area.w * 0.55, area.h * 0.62, c.p.sharpK), depth = n - 1 - i;
      const settled = Math.max(0, ...layers.map((_, j) => j > i ? arrive(j) : 0)), x = area.x + (area.w - fb.w) / 2 + (i - (n - 1) / 2) * area.w * 0.12, y = area.y + (area.h - fb.h) / 2 + (i - (n - 1) / 2) * area.h * 0.06;
      return <Slab key={i} photo={ph} box={l.box} x={x} y={y} w={fb.w} h={fb.h} accent={s.accent} W={s.W} glow={depth === 0 ? 1.2 : 0.7} style={{opacity: a, transform: `translate3d(${(1 - a) * s.W * 0.4}px, ${(1 - a) * s.unit * 0.1}px, ${-settled * depth * s.unit * 0.08}px) rotateY(${lerp(a, -25, -6)}deg)`}}/>;})}</div>;
  }
  return <AbsoluteFill style={s.tr}>{s.bg}{body}{captionOf(item.caption, s, style, item.textStyle)}</AbsoluteFill>;
};

/** Grounded widgets (§9.1): each one shows only the exact values copied from the screen, its source crop beside it. */
export const WidgetScene: React.FC<Common & {item: FilmWidget; photos: Map<string, FilmPhoto>}> = ({item, photos, ...c}) => {
  const s = useScene(item, c), photo = photos.get(item.photoId), {style} = c.p, font = displayFont(style, s.tune), body = bodyFont(style), second = secondOf(style, s.tune), counters = s.tune.counters === 'ON' || (s.tune.counters !== 'OFF' && !!style.counters);
  if (!photo) return null;
  const area = {x: s.zone.left, y: s.zone.top, w: s.W - s.zone.left - s.zone.right, h: s.H - s.zone.top - s.zone.bottom - (item.caption ? s.unit * 0.12 : 0)}, start = Math.round(0.3 * s.fps), cs = s.tune.countSeconds * s.fps;
  const crop = fitBox(photo, item.box, s.portrait ? area.w * 0.6 : area.w * 0.3, s.portrait ? area.h * 0.22 : area.h * 0.5, c.p.sharpK), slabIn = easeOutCubic(clamp01(s.f / (0.5 * s.fps)));
  const receipt = <Slab photo={photo} box={item.box} x={s.portrait ? area.x + (area.w - crop.w) / 2 : area.x + area.w - crop.w} y={s.portrait ? area.y + area.h - crop.h : area.y + (area.h - crop.h) / 2} w={crop.w} h={crop.h} accent={s.accent} W={s.W} glow={0.6} style={{opacity: 0.9 * slabIn, transform: `translateY(${(1 - slabIn) * s.unit * 0.06}px)`}}/>;
  const main = {x: area.x, y: area.y, w: s.portrait ? area.w : area.w * 0.62, h: s.portrait ? area.h * 0.68 : area.h};
  const count = (v: string | undefined, t0: number) => {const pc = v ? parseCount(v) : null; return pc && counters ? countText(v!, pc, s.tune.countFrom, easeOutCubic(countProgress(s.f, t0, cs, s.d, s.fps))) : v ?? '';};
  let widget: React.ReactNode = null;
  if (item.widget === 'RING_GAUGE') {
    const R = Math.min(main.w, main.h) * 0.36, sw = R * 0.12, sweep = soft(clamp01((s.f - start) / cs)) * (item.data.percent != null ? clamp01(item.data.percent / 100) : 1), circ = 2 * Math.PI * R;
    widget = <div style={{position: 'absolute', left: main.x + main.w / 2 - R - sw, top: main.y + main.h / 2 - R - sw, width: 2 * (R + sw), height: 2 * (R + sw)}}>
      <svg width={2 * (R + sw)} height={2 * (R + sw)} style={{overflow: 'visible'}}>
        <circle cx={R + sw} cy={R + sw} r={R} fill="none" stroke={hexA(s.accent, 0.15)} strokeWidth={sw}/>
        <circle cx={R + sw} cy={R + sw} r={R} fill="none" stroke={s.accent} strokeWidth={sw} strokeLinecap="round" strokeDasharray={`${circ * sweep} ${circ}`} transform={`rotate(-90 ${R + sw} ${R + sw})`} style={{filter: `drop-shadow(0 0 ${sw * 0.8}px ${s.accent})`}}/>
      </svg>
      <div style={{position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center'}}>
        <div style={{fontFamily: font.family, fontWeight: 800, fontSize: R * 0.42, color: s.look.text, fontVariantNumeric: 'tabular-nums'}}>{count(item.data.value, start)}</div>
        {item.data.label && <div style={{fontFamily: body.family, fontWeight: 600, fontSize: R * 0.12, color: second, letterSpacing: '0.06em', textTransform: 'uppercase', textAlign: 'center', maxWidth: R * 1.5}}>{item.data.label}</div>}
      </div>
    </div>;
  } else if (item.widget === 'BEFORE_AFTER') {
    const a = parseCount(item.data.before ?? ''), b = parseCount(item.data.after ?? ''), max = Math.max(Math.abs(a?.n ?? 0), Math.abs(b?.n ?? 0), 1e-9), grow = soft(clamp01((s.f - start) / (0.9 * s.fps))), swap = clamp01((s.f - start - 0.9 * s.fps) / (0.5 * s.fps));
    const barH = main.h * 0.12, bw = main.w * 0.8, rows = [{v: item.data.before ?? '', n: a?.n ?? 0, c: hexA('#ffffff', 0.35)}, {v: item.data.after ?? '', n: b?.n ?? 0, c: s.accent}];
    widget = <div style={{position: 'absolute', left: main.x, top: main.y + main.h * 0.2, width: main.w}}>
      {item.data.pairLabel && <div style={{fontFamily: body.family, fontWeight: 700, fontSize: s.unit * 0.03, color: second, letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: s.unit * 0.03}}>{item.data.pairLabel}</div>}
      {rows.map((r, i) => {const show = i === 0 ? 1 : swap; return <div key={i} style={{display: 'flex', alignItems: 'center', gap: s.unit * 0.02, marginBottom: s.unit * 0.035, opacity: i === 0 ? 1 : 0.4 + 0.6 * show}}>
        <div style={{width: bw * Math.abs(r.n) / max * (i === 0 ? grow : swap), height: barH, borderRadius: barH * 0.25, background: r.c, boxShadow: i ? `0 0 ${s.unit * 0.03}px ${s.accent}` : undefined}}/>
        <div style={{fontFamily: font.family, fontWeight: 800, fontSize: barH * 0.9, color: s.look.text, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums'}}>{i === 0 ? '' : '→ '}{r.v}</div>
      </div>;})}
    </div>;
  } else if (item.widget === 'RULE_PILLS') {
    // Crisp pills from the screen's exact rules snap together in 3D, then a laser runs through each row.
    const rules = (item.data.rules ?? []).slice(0, 4), rowH = Math.min(main.h / Math.max(1, rules.length) * 0.7, s.unit * 0.09), fs = rowH * 0.42;
    widget = <div style={{position: 'absolute', left: main.x, top: main.y + (main.h - rules.length * rowH * 1.4) / 2, width: main.w, perspective: s.W}}>
      {rules.map((tokens, ri) => {const t0 = start + ri * 0.35 * s.fps, snap = easeOutCubic(clamp01((s.f - t0) / (0.5 * s.fps))), laser = soft(clamp01((s.f - t0 - 0.6 * s.fps) / (0.6 * s.fps)));
        const pathD = `M 0 ${rowH / 2} L ${main.w} ${rowH / 2}`, ev = evolvePath(laser, pathD);
        return <div key={ri} style={{position: 'relative', height: rowH, marginBottom: rowH * 0.4, display: 'flex', gap: rowH * 0.2, alignItems: 'center'}}>
          {tokens.slice(0, 6).map((tok, ti) => {const r = (k: number) => random(`rp${ri}-${ti}-${k}`); return <div key={ti} style={{fontFamily: body.family, fontWeight: 700, fontSize: fs, color: '#ffffff', padding: `${rowH * 0.18}px ${rowH * 0.32}px`, borderRadius: rowH,
            background: hexA(s.accent, 0.14), border: `${Math.max(1, s.unit * 0.0015)}px solid ${hexA(s.accent, laser > ti / tokens.length ? 1 : 0.45)}`, whiteSpace: 'nowrap', opacity: snap,
            transform: `translate3d(${(1 - snap) * (r(1) - 0.5) * s.W * 0.3}px, ${(1 - snap) * (r(2) - 0.5) * s.H * 0.3}px, ${(1 - snap) * -s.unit * 0.3}px) rotateY(${(1 - snap) * 40}deg)`}}>{tok}</div>;})}
          <svg width={main.w} height={rowH} style={{position: 'absolute', left: 0, top: 0, overflow: 'visible', mixBlendMode: 'screen', pointerEvents: 'none'}}><path d={pathD} stroke="#ffffff" strokeWidth={Math.max(1.5, s.unit * 0.002)} strokeDasharray={ev.strokeDasharray} strokeDashoffset={ev.strokeDashoffset} style={{filter: `drop-shadow(0 0 ${s.unit * 0.006}px ${s.accent})`}}/></svg>
        </div>;})}
    </div>;
  } else {
    // SHARP_TILE: a vector rebuild of a KPI card (label + exact value) when the crop would blur past the sharp limit.
    const a = easeOutCubic(clamp01((s.f - start * 0.5) / (0.5 * s.fps))), tw = Math.min(main.w * 0.85, s.unit * 0.9), th = tw * 0.5;
    widget = <div style={{position: 'absolute', left: main.x + (main.w - tw) / 2, top: main.y + (main.h - th) / 2, width: tw, height: th, borderRadius: th * 0.08, background: `linear-gradient(160deg, ${hexA(s.accent, 0.16)}, rgba(4,8,18,.92))`, border: `${Math.max(1.5, s.unit * 0.002)}px solid ${hexA(s.accent, 0.8)}`,
      boxShadow: `0 0 ${s.unit * 0.04}px ${hexA(s.accent, 0.35)}, 0 ${s.unit * 0.03}px ${s.unit * 0.06}px rgba(0,0,0,.7)`, padding: th * 0.12, display: 'flex', flexDirection: 'column', justifyContent: 'center', opacity: a, transform: `perspective(${s.W}px) rotateX(${(1 - a) * 20}deg)`}}>
      {item.data.label && <div style={{fontFamily: body.family, fontWeight: 600, fontSize: th * 0.12, color: second, letterSpacing: '0.06em', textTransform: 'uppercase'}}>{item.data.label}</div>}
      <div style={{fontFamily: font.family, fontWeight: 800, fontSize: th * 0.34, color: '#ffffff', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap'}}>{count(item.data.value, start)}</div>
    </div>;
  }
  return <AbsoluteFill style={s.tr}>{s.bg}{receipt}{widget}{captionOf(item.caption, s, style)}</AbsoluteFill>;
};

/** A screen fitted flat into the frame area; returns where a box of it lands (screen px). */
const flatFit = (photo: FilmPhoto, area: {x: number; y: number; w: number; h: number}) => {const k = Math.min(area.w / photo.width, area.h / photo.height), w = photo.width * k, h = photo.height * k; return {x: area.x + (area.w - w) / 2, y: area.y + (area.h - h) / 2, w, h, at: (b: Box) => ({x: area.x + (area.w - w) / 2 + b.x * w, y: area.y + (area.h - h) / 2 + b.y * h, w: b.w * w, h: b.h * h})};};
/** MORPH: the element on screen A flies into its matching element on screen B (a shared-element "magic move"). */
export const MorphScene: React.FC<Common & {item: FilmMorph; photos: Map<string, FilmPhoto>}> = ({item, photos, ...c}) => {
  const s = useScene(item, c), A = photos.get(item.a.photoId), B = photos.get(item.b.photoId), {style} = c.p; if (!A || !B) return null;
  const area = {x: s.zone.left, y: s.zone.top, w: s.W - s.zone.left - s.zone.right, h: s.H - s.zone.top - s.zone.bottom - (item.caption ? s.unit * 0.1 : 0)}, fa = flatFit(A, area), fb = flatFit(B, area);
  const lift = easeOutCubic(clamp01((s.f - 0.2 * s.fps) / (0.4 * s.fps))), fly = soft(clamp01((s.f - 0.7 * s.fps) / (s.d * 0.45))), land = clamp01((s.f - 0.7 * s.fps - s.d * 0.45) / (0.3 * s.fps));
  const ra = fa.at(item.a.box), rb = fb.at(item.b.box), r = {x: lerp(fly, ra.x, rb.x), y: lerp(fly, ra.y, rb.y), w: lerp(fly, ra.w, rb.w), h: lerp(fly, ra.h, rb.h)};
  const img = (ph: FilmPhoto, f0: ReturnType<typeof flatFit>, style0: React.CSSProperties) => <div style={{position: 'absolute', left: f0.x, top: f0.y, width: f0.w, height: f0.h, borderRadius: Math.min(f0.w, f0.h) * 0.01, overflow: 'hidden', boxShadow: '0 30px 80px rgba(0,0,0,.7)', ...style0}}><Img src={ph.url} style={{width: '100%', height: '100%'}}/></div>;
  return <AbsoluteFill style={s.tr}>
    {s.bg}
    {img(A, fa, {opacity: 1 - fly, transform: `translateX(${-fly * s.W * 0.25}px) scale(${1 - fly * 0.1})`, filter: `brightness(${1 - 0.4 * lift})`})}
    {img(B, fb, {opacity: fly, transform: `translateX(${(1 - fly) * s.W * 0.25}px) scale(${1.1 - 0.1 * fly})`})}
    {land < 1 && <Slab photo={fly < 0.5 ? A : B} box={fly < 0.5 ? item.a.box : item.b.box} x={r.x} y={r.y - lift * (1 - land) * s.unit * 0.02} w={r.w} h={r.h} accent={s.accent} W={s.W} style={{opacity: lift * (1 - land), transform: `scale(${1 + 0.06 * lift * (1 - land)})`}}/>}
    {captionOf(item.caption, s, style)}
  </AbsoluteFill>;
};

/** BRIDGE: a 0.8-1.2 s procedural fly-through between acts — a corridor of fibre nodes, a light-streak warp, or a TUNNEL zoom into an element. */
export const BridgeScene: React.FC<Common & {item: FilmBridge; photos: Map<string, FilmPhoto>}> = ({item, photos, ...c}) => {
  const s = useScene(item, c), t = clamp01(s.f / Math.max(1, s.d)), photo = item.photoId ? photos.get(item.photoId) : undefined;
  if (item.style === 'TUNNEL' && photo && item.box) {
    // An infinite zoom into one element of the screen until it fills the frame (the next screen continues from there).
    const b = item.box, z = Math.pow(Math.max(1.5, 1 / Math.max(0.05, b.w)) * 1.4, soft(t)), fitW = s.W, k = fitW / photo.width, cx = (b.x + b.w / 2) * photo.width * k, cy = (b.y + b.h / 2) * photo.height * k;
    return <AbsoluteFill style={{...s.tr, background: '#000'}}>
      <div style={{position: 'absolute', left: s.W / 2 - cx, top: s.H / 2 - cy, width: photo.width * k, height: photo.height * k, transformOrigin: `${cx}px ${cy}px`, transform: `scale(${z})`, filter: `blur(${Math.max(0, t - 0.75) * 4 * s.W * 0.003}px)`}}><Img src={photo.url} style={{width: '100%', height: '100%'}}/></div>
      <AbsoluteFill style={{background: `radial-gradient(ellipse at 50% 50%, transparent 40%, ${hexA(s.accent, 0.25 * t)} 100%)`, mixBlendMode: 'screen'}}/>
    </AbsoluteFill>;
  }
  if (item.style === 'WARP') return <AbsoluteFill style={{...s.tr, background: s.look.bg}}>
    {s.bg}
    <svg width={s.W} height={s.H} style={{position: 'absolute', inset: 0, mixBlendMode: 'screen'}}>{Array.from({length: 90}, (_, i) => {const a = random(`w${i}`) * Math.PI * 2, r0 = (0.05 + random(`r${i}`) * 0.2) * s.unit, len = (0.1 + random(`l${i}`) * 0.5) * s.unit * (0.3 + 2 * t * t), r1 = r0 + len * (1 + 3 * t);
      return <line key={i} x1={s.W / 2 + Math.cos(a) * r0 * (1 + 4 * t)} y1={s.H / 2 + Math.sin(a) * r0 * (1 + 4 * t)} x2={s.W / 2 + Math.cos(a) * r1} y2={s.H / 2 + Math.sin(a) * r1} stroke={i % 3 ? s.accent : '#ffffff'} strokeWidth={Math.max(1, s.unit * 0.002)} opacity={0.4 + 0.5 * t}/>;})}</svg>
  </AbsoluteFill>;
  // CORRIDOR: glowing fibre frames recede along Z and rush past the camera.
  return <AbsoluteFill style={{...s.tr, background: s.look.bg, perspective: s.W * 0.6}}>
    {s.bg}
    {Array.from({length: 12}, (_, i) => {const z = ((i / 12 + t * 1.6) % 1), depth = lerp(z, -s.W * 4, s.W * 0.5), a = clamp01(z * 3) * clamp01((1 - z) * 6);
      return <div key={i} style={{position: 'absolute', left: s.W * 0.15, top: s.H * 0.15, width: s.W * 0.7, height: s.H * 0.7, border: `${Math.max(2, s.unit * 0.003)}px solid ${hexA(i % 2 ? s.accent : '#ffffff', 0.7 * a)}`, borderRadius: s.unit * 0.02, boxShadow: `0 0 ${s.unit * 0.03}px ${hexA(s.accent, 0.5 * a)}, inset 0 0 ${s.unit * 0.03}px ${hexA(s.accent, 0.3 * a)}`, transform: `translateZ(${depth}px)`}}/>;})}
  </AbsoluteFill>;
};

/** QUOTE (on request only): the owner's own quote with the owner's attribution. */
export const QuoteScene: React.FC<Common & {item: FilmQuote}> = ({item, ...c}) => {
  const s = useScene(item, c), {style} = c.p, font = displayFont(style, s.tune), width = s.W - s.zone.left - s.zone.right, size = fitSize([item.text], width * 1.6, {...font, upper: false}, s.unit * 0.06 * s.tune.typeScale, s.unit * 0.03);
  return <AbsoluteFill style={s.tr}>
    {s.bg}
    <AbsoluteFill style={{justifyContent: 'center', alignItems: 'center', flexDirection: 'column', padding: `${s.zone.top}px ${s.zone.right}px ${s.zone.bottom}px ${s.zone.left}px`, gap: s.unit * 0.03}}>
      <div style={{fontFamily: 'Georgia, serif', fontSize: s.unit * 0.16, lineHeight: 0.6, color: s.accent, opacity: clamp01(s.f / (0.3 * s.fps))}}>“</div>
      <KineticText lines={[item.text]} style={item.textStyle ?? 'MASK_REVEAL'} f={s.f} fps={s.fps} size={size} font={{...font, upper: false}} color={s.look.text} accent={s.accent} out={s.outAt} staggerMs={s.tune.staggerMs} overshoot={s.tune.overshoot}/>
      {item.by && <div style={{fontFamily: bodyFont(style).family, fontSize: s.unit * 0.026, color: s.look.sub, letterSpacing: '0.06em', opacity: clamp01((s.f - 0.8 * s.fps) / (0.4 * s.fps))}}>— {item.by}</div>}
    </AbsoluteFill>
  </AbsoluteFill>;
};

/** Where a followed subject is at a time of the range (linear between the tracked samples). */
const trackAt = (track: number[], t: number) => {
  let a = 0; while (a + 3 < track.length && track[a + 3] <= t) a += 3;
  const b = Math.min(track.length - 3, a + 3), span = Math.max(1e-6, track[b] - track[a]), q = b === a ? 0 : clamp01((t - track[a]) / span);
  return {cx: lerp(q, track[a + 1], track[b + 1]), cy: lerp(q, track[a + 2], track[b + 2])};
};
/**
 * CLIP: a real video range on the film's timeline — a recording (evidence) or AI footage (atmosphere: brand-graded and
 * blended like the backdrops). The kept part of the frame (view) fills the picture; a followed subject stays centred.
 */
export const ClipScene: React.FC<Common & {item: FilmClip}> = ({item, ...c}) => {
  const s = useScene(item, c), {style} = c.p, url = urlOf(c.p, item.asset); if (!url) return null;
  const v = item.view, t = s.f / s.fps * item.rate, at = item.track && item.track.length >= 6 ? trackAt(item.track, t) : null;
  const k = Math.max(s.W / Math.max(1, v.w * item.srcW), s.H / Math.max(1, v.h * item.srcH)), vw = item.srcW * k, vh = item.srcH * k;
  const cx = (at?.cx ?? v.x + v.w / 2) * vw, cy = (at?.cy ?? v.y + v.h / 2) * vh, left = Math.min(0, Math.max(s.W - vw, s.W / 2 - cx)), top = Math.min(0, Math.max(s.H - vh, s.H / 2 - cy));
  const atmosphere = item.source === 'FOOTAGE';
  // The clip always drifts a little — a slow push plus a glide with its own movement — so a calm
  // range never reads as a frozen frame. The push stays tiny (≤ 3.5 %), well inside the sharpness limit.
  const u = clamp01(s.f / Math.max(1, item.frames - 1)), push = 1 + 0.035 * u, glide = (item.motion ? Math.sign(item.motion.dx || 0) : 1) * s.W * 0.012 * u;
  return <AbsoluteFill style={{...s.tr, background: '#000', overflow: 'hidden'}}>
    <OffthreadVideo src={url} trimBefore={Math.round(item.start * s.fps)} playbackRate={item.rate} muted={!item.sound} style={{position: 'absolute', left, top, width: vw, height: vh, maxWidth: 'none', transformOrigin: `${s.W / 2 - left}px ${s.H / 2 - top}px`, transform: `translateX(${glide.toFixed(2)}px) scale(${push.toFixed(4)})`, opacity: atmosphere ? s.tune.footageBlend : 1, filter: atmosphere ? `saturate(${1 - 0.5 * s.tune.footageGrade}) brightness(${(0.95 * s.tune.exposure).toFixed(3)})` : s.tune.exposure > 1.01 ? `brightness(${s.tune.exposure.toFixed(3)})` : undefined}}/>
    {atmosphere && <AbsoluteFill style={{background: hexA(s.accent, 0.18 * s.tune.footageGrade), mixBlendMode: 'color'}}/>}
    {captionOf(item.caption, s, style, item.textStyle)}
  </AbsoluteFill>;
};

/**
 * MOTION_GRAPHIC scenes drawn by the engine — a chart / equity curve drawing in, an order
 * route on a city map with the courier moving, a counter, an icon grid, flowing data lines, a logo build. They sit on a bright
 * floating board (always bright, Round 5) that drifts in 3D for the whole shot (never still), in the brand colours and fonts.
 * Values shown are the owner's own figures or neutral illustrative ones — never invented claims (the planner checks the words).
 */
export const GraphicScene: React.FC<Common & {item: FilmGraphic}> = ({item, ...c}) => {
  const s = useScene(item, c), {style} = c.p, d = item.frames, u = clamp01(s.f / Math.max(1, d - 1)), e = easeOutCubic(clamp01(s.f / (0.5 * s.fps))), draw = soft(clamp01((s.f - 0.25 * s.fps) / Math.max(1, d * 0.6)));
  const bw = s.W * (s.portrait ? 0.86 : 0.74), bh = s.H * (s.portrait ? 0.56 : 0.66), bx = (s.W - bw) / 2, by = (s.H - bh) / 2 - s.H * 0.04, ink = '#101828', muted = '#667085', a2 = secondOf(style, s.tune), font = displayFont(style, s.tune), body = bodyFont(style), unit = s.unit;
  const title = item.title && item.graphic !== 'LOGO_BUILD' ? <div style={{position: 'absolute', left: bw * 0.06, top: bh * 0.07, fontFamily: font.family, fontWeight: font.weight, fontSize: unit * 0.042, color: ink, letterSpacing: `${font.track}em`, textTransform: font.upper ? 'uppercase' : 'none', opacity: e}}>{item.title}</div> : null;
  const area = {x: bw * 0.07, y: bh * 0.26, w: bw * 0.86, h: bh * 0.62};
  let art: React.ReactNode = null;
  if (item.graphic === 'CHART_DRAW') {
    const v = (item.series?.length ?? 0) >= 2 ? item.series! : [3, 3.4, 3.1, 4.2, 4, 5.1, 5.6, 6.8], lo = Math.min(...v), hi = Math.max(...v), pts = v.map((n, k) => [area.x + area.w * k / (v.length - 1), area.y + area.h * (1 - (0.06 + (hi > lo ? (n - lo) / (hi - lo) : 0.5) * 0.86))]);
    const dPath = `M ${pts.map(q => `${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join(' L ')}`, ev = evolvePath(Math.max(0.001, draw), dPath), head = pts[Math.min(pts.length - 1, Math.floor(draw * (pts.length - 1)))];
    art = <svg width={bw} height={bh} style={{position: 'absolute', left: 0, top: 0}}>
      {[0.25, 0.5, 0.75].map(k => <line key={k} x1={area.x} x2={area.x + area.w} y1={area.y + area.h * k} y2={area.y + area.h * k} stroke="#e4e7ec" strokeWidth={2}/>)}
      <path d={`${dPath} L ${area.x + area.w} ${area.y + area.h} L ${area.x} ${area.y + area.h} Z`} fill={hexA(s.accent, 0.12 * draw)}/>
      <path d={dPath} fill="none" stroke={s.accent} strokeWidth={unit * 0.007} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={ev.strokeDasharray} strokeDashoffset={ev.strokeDashoffset}/>
      {draw < 1 && head && <circle cx={head[0]} cy={head[1]} r={unit * 0.01} fill="#ffffff" stroke={s.accent} strokeWidth={unit * 0.004}/>}
    </svg>;
  } else if (item.graphic === 'ROUTE_MAP') {
    const pts = [[0.06, 0.86], [0.24, 0.86], [0.24, 0.6], [0.48, 0.6], [0.48, 0.36], [0.72, 0.36], [0.72, 0.16], [0.92, 0.16]].map(([x, y]) => [area.x + x * area.w, area.y + y * area.h]);
    const dPath = `M ${pts.map(q => `${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join(' L ')}`, ev = evolvePath(Math.max(0.001, draw), dPath), at = Math.min(pts.length - 1, Math.floor(draw * (pts.length - 1))), nx = pts[Math.min(pts.length - 1, at + 1)], fr = draw * (pts.length - 1) - at;
    const cx = pts[at][0] + (nx[0] - pts[at][0]) * fr, cy = pts[at][1] + (nx[1] - pts[at][1]) * fr;
    art = <svg width={bw} height={bh} style={{position: 'absolute', left: 0, top: 0}}>
      <rect x={area.x} y={area.y} width={area.w} height={area.h} rx={unit * 0.02} fill="#eef2f7"/>
      {Array.from({length: 9}, (_, k) => <line key={`v${k}`} x1={area.x + area.w * (k + 0.5) / 9} y1={area.y} x2={area.x + area.w * (k + 0.5) / 9} y2={area.y + area.h} stroke="#ffffff" strokeWidth={unit * (k % 3 ? 0.006 : 0.012)}/>)}
      {Array.from({length: 6}, (_, k) => <line key={`h${k}`} x1={area.x} y1={area.y + area.h * (k + 0.5) / 6} x2={area.x + area.w} y2={area.y + area.h * (k + 0.5) / 6} stroke="#ffffff" strokeWidth={unit * (k % 2 ? 0.006 : 0.012)}/>)}
      <path d={dPath} fill="none" stroke={hexA(s.accent, 0.25)} strokeWidth={unit * 0.016} strokeLinecap="round" strokeLinejoin="round"/>
      <path d={dPath} fill="none" stroke={s.accent} strokeWidth={unit * 0.006} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={ev.strokeDasharray} strokeDashoffset={ev.strokeDashoffset}/>
      <circle cx={pts[0][0]} cy={pts[0][1]} r={unit * 0.011} fill="#ffffff" stroke={s.accent} strokeWidth={unit * 0.004}/>
      <circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r={unit * 0.016} fill={s.accent}/>
      <circle cx={cx} cy={cy} r={unit * 0.014} fill={a2} stroke="#ffffff" strokeWidth={unit * 0.005}/>
    </svg>;
  } else if (item.graphic === 'COUNTER') {
    const pc = item.value ? parseCount(item.value) : null, k = easeOutCubic(countProgress(s.f, 0, Math.round(1.4 * s.fps), s.d, s.fps)), shown = pc ? countText(item.value!, pc, 0.4, k) : item.value ?? '';
    art = <div style={{position: 'absolute', left: 0, right: 0, top: bh * 0.28, textAlign: 'center', fontFamily: font.family, fontWeight: 800, fontSize: unit * 0.15, color: ink, letterSpacing: '-0.03em', fontVariantNumeric: 'tabular-nums', transform: `scale(${(1 + 0.04 * k).toFixed(4)})`}}>
      <span style={{background: `linear-gradient(135deg, ${s.accent}, ${a2})`, WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent'}}>{shown}</span>
      {item.words[0] && <div style={{fontFamily: body.family, fontWeight: 600, fontSize: unit * 0.032, color: muted, letterSpacing: 0, marginTop: unit * 0.01}}>{item.words[0]}</div>}</div>;
  } else if (item.graphic === 'ICON_GRID') {
    const words = item.words.slice(0, 6), n = Math.max(1, words.length), cols = n <= 3 ? n : Math.ceil(n / 2), rows = Math.ceil(n / cols), tw = area.w / cols, th = area.h / rows;
    art = <>{words.map((w, k) => {const a = easeOutCubic(clamp01((s.f - (0.2 + k * 0.18) * s.fps) / (0.35 * s.fps))), shape = k % 4;
      return <div key={k} style={{position: 'absolute', left: area.x + (k % cols) * tw + tw * 0.06, top: area.y + Math.floor(k / cols) * th + th * 0.06, width: tw * 0.88, height: th * 0.88, borderRadius: unit * 0.02, background: '#f4f6fb', opacity: a, transform: `translateY(${((1 - a) * unit * 0.03).toFixed(2)}px)`, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: unit * 0.014}}>
        <div style={{width: unit * 0.06, height: unit * 0.06, background: k % 2 ? a2 : s.accent, borderRadius: shape === 0 ? '50%' : shape === 1 ? unit * 0.012 : 0, transform: shape === 2 ? 'rotate(45deg) scale(0.8)' : undefined, clipPath: shape === 3 ? 'polygon(50% 0, 100% 100%, 0 100%)' : undefined}}/>
        <div style={{fontFamily: body.family, fontWeight: 700, fontSize: unit * 0.028, color: ink, textAlign: 'center', padding: `0 ${unit * 0.01}px`}}>{w}</div></div>;})}</>;
  } else if (item.graphic === 'DATA_LINES') {
    const words = item.words.slice(0, 6);
    art = <><svg width={bw} height={bh} style={{position: 'absolute', left: 0, top: 0}}>
      {Array.from({length: 7}, (_, k) => {const y0 = area.y + area.h * (k + 0.5) / 7, dPath = `M ${area.x} ${y0} C ${area.x + area.w * 0.3} ${y0 - area.h * 0.12}, ${area.x + area.w * 0.6} ${y0 + area.h * 0.12}, ${area.x + area.w} ${y0}`, len = area.w * 1.2, off = len - ((s.f * (6 + k) * unit / 1000) % (len * 1.4));
        return <g key={k}><path d={dPath} fill="none" stroke={hexA(k % 2 ? a2 : s.accent, 0.2)} strokeWidth={unit * 0.003}/><path d={dPath} fill="none" stroke={k % 2 ? a2 : s.accent} strokeWidth={unit * 0.005} strokeLinecap="round" strokeDasharray={`${len * 0.18} ${len * 2}`} strokeDashoffset={off}/></g>;})}
    </svg>{words.map((w, k) => {const a = easeOutCubic(clamp01((s.f - (0.3 + k * 0.3) * s.fps) / (0.35 * s.fps))); return <div key={k} style={{position: 'absolute', left: area.x + area.w * (0.06 + (k % 3) * 0.31), top: area.y + area.h * (0.1 + Math.floor(k / 3) * 0.5), padding: `${unit * 0.008}px ${unit * 0.016}px`, borderRadius: 999, background: '#ffffff', boxShadow: '0 4px 14px rgba(16,24,40,.12)', fontFamily: body.family, fontWeight: 700, fontSize: unit * 0.026, color: ink, opacity: a}}>{w}</div>;})}</>;
  } else {
    const pieces = [[-1, -1], [1, -1], [-1, 1], [1, 1]], m = unit * 0.12, cx = bw / 2, cy = bh * 0.42, build = easeOutCubic(clamp01((s.f - 0.15 * s.fps) / (0.7 * s.fps))), name = item.title ?? item.words[0] ?? '', typed = Math.floor(clamp01((s.f - 0.8 * s.fps) / (0.6 * s.fps)) * name.length);
    art = <>{pieces.map(([dx, dy], k) => <div key={k} style={{position: 'absolute', left: cx - m / 2 + (dx > 0 ? m / 2 : 0) + dx * (1 - build) * unit * 0.12, top: cy - m / 2 + (dy > 0 ? m / 2 : 0) + dy * (1 - build) * unit * 0.12, width: m / 2, height: m / 2, background: k % 3 ? s.accent : a2, opacity: build,
      borderRadius: k === 0 ? `${m * 0.2}px 0 0 0` : k === 1 ? `0 ${m * 0.2}px 0 0` : k === 2 ? `0 0 0 ${m * 0.2}px` : `0 0 ${m * 0.2}px 0`}}/>)}
      <div style={{position: 'absolute', left: 0, right: 0, top: cy + m * 0.75, textAlign: 'center', fontFamily: font.family, fontWeight: 800, fontSize: unit * 0.07, color: ink, letterSpacing: '-0.02em'}}>{name.slice(0, typed)}</div></>;
  }
  return <AbsoluteFill style={s.tr}>{s.bg}
    <AbsoluteFill style={{perspective: s.W * 1.4}}>
      <div style={{position: 'absolute', left: bx, top: by, width: bw, height: bh, borderRadius: unit * 0.03, background: 'linear-gradient(160deg, #ffffff 0%, #f6f8fc 100%)', boxShadow: `0 ${unit * 0.03}px ${unit * 0.08}px rgba(0,0,0,.35), 0 0 ${unit * 0.05}px ${hexA(s.accent, 0.25)}`, overflow: 'hidden', opacity: Math.min(1, 0.2 + e),
        transform: `translateY(${((1 - e) * s.H * 0.05).toFixed(2)}px) rotateY(${lerp(u, -5, 4).toFixed(3)}deg) rotateX(${lerp(u, 3, -2).toFixed(3)}deg) scale(${(0.94 + 0.06 * e + 0.04 * u).toFixed(4)})`}}>
        {title}{art}
      </div>
    </AbsoluteFill>
    {captionOf(item.caption, s, style, item.textStyle)}
  </AbsoluteFill>;
};
