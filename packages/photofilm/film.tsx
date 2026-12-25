import React, {useMemo} from 'react';
import {AbsoluteFill, Audio, Freeze, Img, Sequence, random, useCurrentFrame} from 'remotion';
import {evolvePath} from '@remotion/paths';
import {CameraMotionBlur} from '@remotion/motion-blur';
import type {Tune} from './catalog.js';
import {ensureFonts} from './fonts.js';
import {Backdrop, Flare, Grain, Haze, LightShafts, StageLift, Vignette} from './look.js';
import {captionPlaceOf, planRigs, popDepth} from './rig-plan.js';
import {bezier, chartHeadAt, clamp01, easeInCubic, easeOutCubic, lerp, liftCurve, liftOffset, type Rig} from './rig.js';
import {accentOf, archOf, barsOf, bodyFont, countText, displayFont, hexA, lookOf, mixHex, parseCount, pulseAt, safeZone, tuneOf, UI_FONT, urlOf} from './shared.js';
import {Arrive, KineticText, fitSize} from './text.js';
import {CAPTION_MAX_TRACK, TYPE_TOKENS, captionFont, captionSize} from './type-tokens.js';
import {defaultIn, transit, transitionFrames} from './transitions.js';
import {BridgeScene, ClipScene, GraphicScene, MorphScene, NumberScene, QuoteScene, StackScene, TypeScene, WidgetScene} from './scenes.js';
import {FootageLayer} from './common.js';
import {CutoutShot, LightStreams} from './cutout-shot.js';
import {LivingWidget} from './widgets/index.js';
import {BarEdge, ChartComet, CountInPlace, RevealCover, RowsReveal, StatusPulse, beatLength, type LivePlane} from './living.js';
import {type FilmCard, type FilmItem, type FilmPhoto, type FilmPop, type FilmProps, type FilmShot, type ItemTransition} from './types.js';
import type {HighlightStyle} from './families.js';

/** The highlight style of one element — numbers pulse, small values are magnified, otherwise the film's style
 * (tune.highlight, set from the style family) or, on AUTO, a lift for cards and an edge trace for buttons and pills. */
export function highlightStyleOf(pop: FilmPop, tune: Tune, photo: FilmPhoto): HighlightStyle {
  if (pop.kind === 'COUNT' || (pop.value && /\d/.test(pop.value))) return 'NUMBER_PULSE';
  if (pop.w * photo.width < 150 || pop.w < 0.05) return 'MAGNIFY';
  const t = tune.highlight as string;
  if (t && t !== 'AUTO' && t !== 'NUMBER_PULSE' && t !== 'MAGNIFY') return t as HighlightStyle;
  return pop.kind === 'CARD' ? 'LIFT' : 'EDGE_TRACE';
}

/**
 * Cinematic photo film, v3. A film is a list of scenes of many
 * kinds; the shot renderer flies over a real screen whose elements come alive as glass slabs, chart lines, counters, bars,
 * cursor presses and chain lasers. The camera is planned ONCE per shot by the rig (rig.ts): one smooth path, zoom in one
 * direction only, still while reading, never moved by the music. Lifted cards leave the page repaired behind them (clean
 * plates) where a confident plate exists. Every number comes from the tune (catalog.ts).
 */
ensureFonts();
/** Items whose layers carry only text over a background: the film's grade applies to them (never to the real screens). */
const TEXT_ITEM = new Set<FilmItem['kind']>(['TYPE', 'CARD', 'QUOTE', 'BRIDGE']);
const soft = bezier(0.33, 0, 0.2, 1);
const AMOUNT = {NONE: 0, LOW: 0.5, HIGH: 1} as const;

/**
 * Background fibre streams: 5-7 curved light cables in the void BEHIND the screen plane, spanning the whole
 * frame width, carrying energy pulses while an element comes alive. They never cross a card or its text, and never run on
 * chart shots, so no decorative curve can be read as a data line. Their brightness breathes with the music (<= tune.pulse).
 */
const Fibers: React.FC<{alive: number; f: number; fps: number; W: number; H: number; color: string; strands: number; glow: number; seed: number}> = ({alive, f, fps, W, H, color, strands, glow, seed}) => {
  if (strands <= 0 || alive <= 0.02) return null;
  const px = W / 1920, edge = Math.max(1.2, W * 0.0011), k = 30 / fps, light = mixHex(color, '#ffffff', 0.35), alpha = Math.min(1, alive * 1.4) * glow;
  return <AbsoluteFill style={{pointerEvents: 'none', mixBlendMode: 'screen', opacity: alpha}}><svg width={W} height={H} style={{position: 'absolute', left: 0, top: 0}}>
    {Array.from({length: strands}, (_, q) => {
      const y0 = H * (0.18 + 0.64 * random(`fy${seed}-${q}`)), y1 = H * (0.18 + 0.64 * random(`fz${seed}-${q}`)), bow = (q % 2 ? 1 : -1) * H * (0.12 + 0.1 * random(`fb${seed}-${q}`));
      const d = `M ${-W * 0.05} ${y0} C ${W * 0.3} ${y0 + bow}, ${W * 0.7} ${y1 - bow}, ${W * 1.05} ${y1}`, len = W * 1.25, seg = len * 0.16, c = q % 2 ? light : color, off = seg - ((f * k * (9 + q) * px + q * len * 0.17) % (len + seg));
      return <g key={q}><path d={d} fill="none" stroke={c} strokeWidth={edge} opacity={0.16}/>
        <path d={d} fill="none" stroke={c} strokeWidth={edge * 6} strokeLinecap="round" strokeDasharray={`${seg} ${len * 2}`} strokeDashoffset={off} opacity={0.26}/>
        <path d={d} fill="none" stroke="#ffffff" strokeWidth={edge * 1.6} strokeLinecap="round" strokeDasharray={`${seg} ${len * 2}`} strokeDashoffset={off}/></g>;
    })}
  </svg></AbsoluteFill>;
};

/** The chart reveal of a pop: the chase's own clock when the camera chases it, else 1.2 s from its lift (rig.lifts). */
const revealOf = (rig: Rig, i: number, f: number, fps: number) => {
  const r = rig.reveal?.pop === i ? rig.reveal : {start: rig.lifts[i]?.start ?? 0, frames: Math.round(1.2 * fps)};
  return f < r.start ? 0 : rig.reveal?.pop === i ? soft(clamp01((f - r.start) / Math.max(1, r.frames))) : bezier(0.45, 0, 0.55, 1)(clamp01((f - r.start) / Math.max(1, r.frames)));
};

/**
 * HAND_DRAWN (on request): a stroke-drawn ellipse around the element, drawn in 12 fps steps (the "imperfect by design" look).
 */
const Annotation: React.FC<{x: number; y: number; w: number; h: number; age: number; fps: number; color: string; z: number; cam: {rx: number; ry: number; rz: number}; W: number}> = ({x, y, w, h, age, fps, color, z, cam, W}) => {
  if (age < 0) return null;
  const stepped = Math.floor(age / (fps / 12)) * (fps / 12), q = Math.min(1, stepped / (0.7 * fps)), o = liftOffset(z, cam), pad = Math.max(w, h) * 0.08;
  const cx = x + w / 2, cy = y + h / 2, rx = w / 2 + pad, ry = h / 2 + pad, pts = Array.from({length: 41}, (_, i) => {const a = -Math.PI * 0.6 + i / 40 * Math.PI * 2.15, j = 1 + 0.035 * Math.sin(i * 1.7 + 0.5); return `${(cx + Math.cos(a) * rx * j).toFixed(1)} ${(cy + Math.sin(a) * ry * j).toFixed(1)}`;});
  const d = `M ${pts.join(' L ')}`, ev = evolvePath(q, d);
  return <svg width={x + w + pad * 3} height={y + h + pad * 3} style={{position: 'absolute', left: 0, top: 0, overflow: 'visible', transform: `translate3d(${o.a}px, ${o.b}px, ${z}px)`, pointerEvents: 'none'}}>
    <path d={d} fill="none" stroke={color} strokeWidth={Math.max(2, W * 0.0028)} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={ev.strokeDasharray} strokeDashoffset={ev.strokeDashoffset} style={{filter: `drop-shadow(0 0 ${W * 0.003}px ${color})`}}/>
  </svg>;
};

/**
 * A real element coming alive (positions in the photo plane, px), on its own depth plane: hero cards +75 px, panels +70,
 * buttons and pills +100 (× tune.liftDepth). Lifts use the rig's clock and an ease-out (no bounce). No tooltip repeats what
 * the element already says — labels only in product films.
 */
const Pop: React.FC<{pop: FilmPop; photo: FilmPhoto; maskUrl: string | null; lift: number; t: number; age: number; f: number; fps: number; cw: number; ch: number; W: number; accent: string; label: boolean; index: number; cam: {rx: number; ry: number; rz: number}; counters: boolean; tune: Tune; reveal: number; press: number; light: number; glow: number; live: LivePlane}> = props => {
  const {pop, photo, maskUrl, lift, t, age, f, fps, cw, ch, W, accent, label, index, cam, counters, tune, reveal, press, light, glow, live} = props;
  if (lift <= 0.001) return null;
  // A slab raised along Z on a tilted plane is compensated inside the plane, so it stays exactly over its footprint on screen.
  const off = (z: number) => {const o = liftOffset(z, cam); return `translate3d(${o.a.toFixed(2)}px, ${o.b.toFixed(2)}px, ${z.toFixed(2)}px)`;};
  const x = pop.x * cw, y = pop.y * ch, w = pop.w * cw, h = pop.h * ch, r = Math.min(w, h) * (pop.radius ?? 0.06), edge = Math.max(1.5, W * 0.0013), px = W / 1920, ts = f / fps;
  // Ambient "breathing" of a raised layer (never the camera), gentle enough to stay readable.
  const b = tune.breathe, s = press;
  const tilt = `rotateX(${(-2 + Math.sin(ts * 1.3 + index) * 0.6 * b) * lift}deg) rotateY(${((index % 2 ? 1.5 : -1.5) + Math.cos(ts * 1.03 + index) * 0.6 * b) * lift}deg) translateY(${Math.sin(ts * 1.76 + index * 2) * 1.5 * px * lift * b}px) scale(${s.toFixed(4)})`;
  const crop = <Img src={photo.url} style={{position: 'absolute', left: -x, top: -y, width: cw, height: ch, maxWidth: 'none'}}/>;
  const tag = label && pop.label ? (() => {const above = pop.y > 0.12, appear = Math.min(1, t * 6);
    return <div style={{position: 'absolute', left: x, top: above ? y - W * 0.04 : y + h + W * 0.012, transform: `translateZ(${lift * W * 0.07}px) translateY(${(1 - appear) * W * 0.006}px)`, display: 'flex', alignItems: 'center', gap: W * 0.006, opacity: Math.min(1, lift) * appear}}>
      <span style={{width: W * 0.006, height: W * 0.006, borderRadius: '50%', background: accent, boxShadow: `0 0 ${W * 0.01}px ${accent}`}}/>
      <span style={{fontFamily: UI_FONT, fontSize: W * 0.0135, fontWeight: 600, letterSpacing: '0.04em', color: '#fff', padding: `${W * 0.004}px ${W * 0.01}px`, borderRadius: W * 0.006, background: 'rgba(6,12,18,.86)', border: `1px solid ${hexA(accent, 0.7)}`, boxShadow: `0 ${W * 0.004}px ${W * 0.014}px rgba(0,0,0,.45)`, whiteSpace: 'nowrap'}}>{pop.label}</span>
    </div>;})() : null;
  // Bars, rings and charts reveal their REAL pixels by a clip drawn on the screen itself (RevealCover
  // in the shot); here only the light at the frontier moves — the bar's glowing edge, the chart's comet head and trail.
  // A re-created living widget takes the element over (its own surface hides the original pixels).
  if (pop.widget) {const vis = Math.min(1, lift), lightK = 1 + (Math.max(1, 1.08 * (tune.heroGain ?? 1)) - 1) * vis, sweepAt = lerp(clamp01(age / (0.9 * fps)), -30, 130);
    return <><div style={{position: 'absolute', left: x, top: y, width: w, height: h, transform: off(0.6 * px), filter: lightK > 1.005 ? `brightness(${lightK.toFixed(3)})` : undefined, opacity: Math.min(1, vis * 3)}}>
      <LivingWidget spec={pop.widget} w={w} h={h} x={x} y={y} cw={cw} ch={ch} src={photo.url} age={age} f={f} fps={fps} W={W} accent={accent} countFrom={tune.countFrom} countSeconds={tune.countSeconds} beatLen={beatLength(live, age >= 0 ? f - age : f)}/>
      {age > 0 && sweepAt < 130 && <div style={{position: 'absolute', inset: 0, borderRadius: r, mixBlendMode: 'screen', pointerEvents: 'none', background: `linear-gradient(112deg, transparent ${sweepAt - 14}%, rgba(255,255,255,0.14) ${sweepAt}%, transparent ${sweepAt + 14}%)`}}/>}
    </div>{tag}</>;}
  if (pop.kind === 'BAR') {const len = beatLength(live, 0), fill = easeOutCubic(clamp01(age / Math.max(1, len)));
    return <>{pop.ring ? null : <BarEdge pop={pop} c={live} progress={fill} glow={glow}/>}{tag}</>;}
  if (pop.kind === 'CHART') {
    if (!(pop.path && pop.path.length >= 4)) {
      // No measured line: a thin vertical light sweeps across the chart once with its reveal.
      if (reveal <= 0 || reveal >= 1) return tag; const ex = x + reveal * w;
      return <><svg width={cw} height={ch} style={{position: 'absolute', left: 0, top: 0, overflow: 'visible', mixBlendMode: 'screen'}}>
        <rect x={ex - edge * 4} y={y} width={edge * 8} height={h} fill={accent} opacity={0.18}/><rect x={ex - edge * 0.8} y={y} width={edge * 1.6} height={h} fill="#ffffff" opacity={0.85}/></svg>{tag}</>;
    }
    return <>{pop.tip !== false && <ChartComet pop={pop} c={live} progress={reveal} glow={glow}/>}{tag}</>;
  }
  const z = lift * popDepth(pop, px) * tune.liftDepth, rim = 0.8 * glow + light * 0.2;
  // The element is emphasised where it is — the camera pushes toward it, the rest of
  // the screen goes soft and 20 % darker (the shot's focus overlay), the element itself is at least as bright as its
  // screenshot (+12 % × the scene's hero light), one soft light sweep crosses it and light streams converge on it. No outline,
  // no floating pill or row. Only a WHOLE card (every glyph inside its edges) with a clean plate behind it may be lifted, with
  // a real soft shadow — so no glyph is cut and no ghost copy stays behind.
  if (!maskUrl) {
    const vis = Math.min(1, lift), canLift = pop.kind === 'CARD' && pop.whole === true && !!pop.plate, sweepAt = lerp(clamp01(age / (0.9 * fps)), -30, 130);
    const lightK = 1 + (Math.max(1, 1.12 * (tune.heroGain ?? 1) * Math.max(1, photo.gain ?? 1)) - 1) * vis, zz = canLift ? z : 0.6 * px;
    const shadow = canLift ? `0 ${26 * px * vis}px ${64 * px * vis}px rgba(0,0,0,${(0.34 * vis).toFixed(3)}), 0 ${6 * px * vis}px ${16 * px * vis}px rgba(0,0,0,${(0.2 * vis).toFixed(3)})` : undefined;
    const counting = counters && pop.kind === 'COUNT' && !!pop.value, small = pop.w * photo.width < 150 || pop.w < 0.05;
    const typed = pop.typing && pop.bg && pop.line ? Math.floor(clamp01(age / (Math.max(0.6, pop.typing.length * 0.06) * fps)) * pop.typing.length) : -1, typingCover = pop.typing && pop.line ? 1 - clamp01((age - (pop.typing.length * 0.06 + 0.5) * fps) / 4) : 0;
    return <>
      {(pop.statusPulse || (small && !counting)) && <div style={{position: 'absolute', left: x, top: y, width: w, height: h, transform: off(zz - 1), pointerEvents: 'none'}}><StatusPulse w={w} h={h} f={f} fps={fps} accent={accent}/></div>}
      <div style={{position: 'absolute', left: x, top: y, width: w, height: h, borderRadius: r, overflow: 'hidden', transformOrigin: '50% 50%', transform: `${off(zz)} ${canLift ? tilt : ''} scale(${(canLift ? 1 + 0.02 * vis : press).toFixed(4)})`, boxShadow: shadow,
        filter: lightK > 1.005 ? `brightness(${lightK.toFixed(3)})` : undefined}}>
        {crop}
        {!counting && !pop.typing && <RowsReveal pop={pop} c={live} age={age} w={w} h={h} x={x} y={y}/>}
        {typed >= 0 && typingCover > 0.01 && <div style={{position: 'absolute', left: (pop.line!.x - 0.01) * w, top: (pop.line!.y - 0.08 * pop.line!.h) * h, width: (1 - pop.line!.x + 0.01) * w, height: pop.line!.h * 1.16 * h, background: pop.bg, opacity: typingCover, display: 'flex', alignItems: 'center', overflow: 'hidden'}}>
          <span style={{paddingLeft: 0.01 * w, fontFamily: UI_FONT, fontWeight: 600, whiteSpace: 'nowrap', lineHeight: 1, color: pop.fg ?? '#ffffff', fontSize: pop.line!.h * h * 0.95}}>{pop.typing!.slice(0, typed)}<span style={{opacity: Math.floor(f / (fps * 0.27)) % 2 ? 0 : 1, color: accent}}>|</span></span></div>}
        {counting && <CountInPlace pop={pop} w={w} h={h} age={age} fps={fps} from={tune.countFrom} seconds={tune.countSeconds} accent={accent}/>}
        {age > 0 && sweepAt < 130 && <div style={{position: 'absolute', inset: 0, mixBlendMode: 'screen', pointerEvents: 'none', background: `linear-gradient(112deg, transparent ${sweepAt - 14}%, rgba(255,255,255,0.16) ${sweepAt}%, ${hexA(accent, 0.08)} ${sweepAt + 4}%, transparent ${sweepAt + 14}%)`}}/>}
      </div>
      {pop.annotate && <Annotation x={x} y={y} w={w} h={h} age={age} fps={fps} color={accent} z={zz + 2} cam={cam} W={W}/>}
      {tag}
    </>;
  }
  if (pop.kind === 'GLOW' || pop.kind === 'COUNT') {
    // COUNT (on by default in trailers): from tune.countFrom of the value to exactly the photo's value over tune.countSeconds,
    // then the real source pixels show.
    const cs = tune.countSeconds * fps, c = counters && pop.kind === 'COUNT' && pop.value && pop.bg && pop.line ? parseCount(pop.value) : null, ln = pop.line ?? {x: 0, y: 0, w: 1, h: 1}, cover = c ? 1 - clamp01((age - cs) / 4) : 0;
    const roll = c ? countText(pop.value!, c, tune.countFrom, easeOutCubic(clamp01(age / cs))) : '';
    // TYPING_FIELD: the field's own words (read from the screen) type in over its real line, then the real pixels show.
    const typed = pop.typing && pop.bg && pop.line ? Math.floor(clamp01(age / (Math.max(0.6, pop.typing.length * 0.06) * fps)) * pop.typing.length) : -1, typingCover = pop.typing && pop.line ? 1 - clamp01((age - (pop.typing.length * 0.06 + 0.5) * fps) / 4) : 0;
    // STATUS_PULSE: a soft ring breathing around a live status element (never a flash).
    const statusRing = pop.statusPulse ? 0.5 + 0.5 * Math.sin(f / fps * Math.PI * 1.4) : 0;
    return <>
      {pop.annotate && <Annotation x={x} y={y} w={w} h={h} age={age} fps={fps} color={accent} z={z + 2} cam={cam} W={W}/>}
      <div style={{position: 'absolute', left: x, top: y, width: w, height: h, borderRadius: r, overflow: 'hidden', transform: `${off(z)} ${tilt}`, boxShadow: `0 ${30 * px * lift}px ${60 * px * lift}px rgba(0,0,0,${0.85 * lift}), 0 0 ${W * 0.0117 * lift * (1 + statusRing * 0.8)}px ${hexA(accent, 0.65 * glow)}`, border: `${2 * px}px solid ${hexA(accent, rim * lift)}`}}>
        {crop}
        {typed >= 0 && typingCover > 0.01 && <div style={{position: 'absolute', left: (pop.line!.x - 0.01) * w, top: (pop.line!.y - 0.08 * pop.line!.h) * h, width: (1 - pop.line!.x + 0.01) * w, height: pop.line!.h * 1.16 * h, background: pop.bg, opacity: typingCover, display: 'flex', alignItems: 'center', overflow: 'hidden'}}>
          <span style={{paddingLeft: 0.01 * w, fontFamily: UI_FONT, fontWeight: 600, whiteSpace: 'nowrap', lineHeight: 1, color: pop.fg ?? '#ffffff', fontSize: pop.line!.h * h * 0.95}}>{pop.typing!.slice(0, typed)}<span style={{opacity: Math.floor(f / (fps * 0.27)) % 2 ? 0 : 1, color: accent}}>|</span></span>
        </div>}
        {c && cover > 0.01 && <div style={{position: 'absolute', left: (ln.x - 0.01) * w, top: (ln.y - 0.08 * ln.h) * h, width: (1 - ln.x + 0.01) * w, height: ln.h * 1.16 * h, background: pop.bg, opacity: cover, display: 'flex', alignItems: 'center', overflow: 'hidden'}}>
          <span style={{paddingLeft: 0.01 * w, fontFamily: UI_FONT, fontWeight: 700, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', lineHeight: 1, color: pop.fg ?? '#ffffff', fontSize: Math.min(ln.h * h * 1.02, (1 - ln.x) * w * 1.7 / Math.max(3, roll.length)), textShadow: `0 0 ${ln.h * h * 0.3}px ${hexA(accent, 0.45)}`}}>{roll}</span>
        </div>}
      </div>{tag}</>;
  }
  // A photograph's subject: the cut-out itself rises on its own depth plane (its silhouette, a soft shadow and a faint brand
  // glow — no slab, no border), so a dish, a person or a product lifts out of the picture as itself.
  if (maskUrl) {const mask = {WebkitMaskImage: `url(${maskUrl})`, maskImage: `url(${maskUrl})`, WebkitMaskSize: '100% 100%', maskSize: '100% 100%'};
    return <><div style={{position: 'absolute', left: x, top: y, width: w, height: h, transform: `${off(z)} ${tilt}`, filter: `drop-shadow(0 ${24 * px * lift}px ${36 * px * lift}px rgba(0,0,0,${(0.7 * lift).toFixed(3)})) drop-shadow(0 0 ${W * 0.006 * lift}px ${hexA(accent, 0.45 * glow)})`}}>
      <div style={{position: 'absolute', inset: 0, overflow: 'hidden', ...mask}}>{crop}</div></div>{tag}</>;}
  return tag;
};

/** A sibling card of the parallax shelf: the real crop on a mid plane with a faint brand rim, rising with the hero. */
const ShelfCard: React.FC<{b: {x: number; y: number; w: number; h: number}; photo: FilmPhoto; lift: number; z: number; cw: number; ch: number; W: number; accent: string; cam: {rx: number; ry: number; rz: number}; index: number; f: number; fps: number; breathe: number}> = ({b, photo, lift, z, cw, ch, W, accent, cam, index, f, fps, breathe}) => {
  if (lift <= 0.001) return null;
  const x = b.x * cw, y = b.y * ch, w = b.w * cw, h = b.h * ch, px = W / 1920, o = liftOffset(z, cam), ts = f / fps;
  const tilt = `rotateX(${(-1 + Math.sin(ts * 0.97 + index) * 0.4 * breathe) * lift}deg) rotateY(${((index % 2 ? 1 : -1) + Math.cos(ts * 0.81 + index) * 0.4 * breathe) * lift}deg)`;
  return <div style={{position: 'absolute', left: x, top: y, width: w, height: h, borderRadius: Math.min(w, h) * 0.06, overflow: 'hidden', transform: `translate3d(${o.a.toFixed(2)}px, ${o.b.toFixed(2)}px, ${z.toFixed(2)}px) ${tilt}`,
    border: `${1.5 * px}px solid ${hexA(accent, 0.35 * lift)}`, boxShadow: `0 ${16 * px * lift}px ${36 * px * lift}px rgba(0,0,0,${0.7 * lift})`}}>
    <Img src={photo.url} style={{position: 'absolute', left: -x, top: -y, width: cw, height: ch, maxWidth: 'none'}}/>
  </div>;
};

/**
 * CHAIN: the boxes lift one after another (tune.chainStagger apart) and each gets a clean perimeter glow
 * wave as it lifts — no line or pole is ever drawn across the cards or their text.
 */
const ChainPulse: React.FC<{pops: FilmPop[]; rig: Rig; f: number; fps: number; cw: number; ch: number; W: number; accent: string; glow: number; cam: {rx: number; ry: number; rz: number}; depth: number[]}> = ({pops, rig, f, fps, cw, ch, W, accent, glow, cam, depth}) => <>
  {pops.map((q, i) => {const t0 = rig.lifts[i]?.start ?? 0; if (f < t0) return null;
    const age = (f - t0) / fps, wave = Math.exp(-age / 0.35), steady = 0.35 + 0.15 * Math.sin(f / fps * Math.PI * 1.2 + i), a = Math.min(1, age / 0.12), x = q.x * cw, y = q.y * ch, w = q.w * cw, h = q.h * ch, r = Math.min(w, h) * (q.radius ?? 0.12);
    const z = depth[i] ?? 0, o = liftOffset(z, cam), edge = Math.max(1.5, W * 0.0014);
    return <div key={i} style={{position: 'absolute', left: x, top: y, width: w, height: h, borderRadius: r, pointerEvents: 'none', transform: `translate3d(${o.a.toFixed(2)}px, ${o.b.toFixed(2)}px, ${(z + 1).toFixed(2)}px)`,
      border: `${edge}px solid ${hexA(accent, Math.min(1, (0.55 + 0.45 * wave) * glow) * a)}`, boxShadow: `0 0 ${W * (0.006 + 0.03 * wave)}px ${W * 0.002 * (1 + 4 * wave)}px ${hexA(accent, Math.min(0.85, (steady + 0.6 * wave) * glow) * a)}`}}/>;})}
</>;

/**
 * SYNTH_ACTION / CURSOR (§9.2): the real button is pressed — anticipation (0.95) then overshoot (≤ tune.overshoot)
 * on the button itself — with ONE thin soft ring; no particles, no white disc, no glow. A pointer arrow is drawn only when
 * the owner asked for a cursor: a small realistic pointer (~1.1 % of the output width on screen, after the camera zoom),
 * white with a dark outline and a soft shadow.
 */
const pressScale = (f: number, at: number, fps: number, overshoot: number) => {const t = (f - at) / fps; if (t < -0.12 || t > 0.3) return 1; if (t < 0) return 1 - 0.05 * ((t + 0.12) / 0.12); const o = Math.min(0.06, overshoot); return t < 0.1 ? lerp(t / 0.1, 0.95, 1 + o) : lerp((t - 0.1) / 0.2, 1 + o, 1);};
const CursorPress: React.FC<{pop: FilmPop; at: number; f: number; fps: number; cw: number; ch: number; W: number; accent: string; z: number; zoom: number; pointer: boolean}> = ({pop, at, f, fps, cw, ch, W, accent, z, zoom, pointer}) => {
  // Sizes are on-screen sizes divided by the camera's zoom on the screen plane, so they look the same at any framing.
  const k = 1 / Math.max(0.2, zoom), tx = (pop.x + pop.w * 0.55) * cw, ty = (pop.y + pop.h * 0.6) * ch, glideStart = at - Math.round(0.9 * fps), since = (f - at) / fps, px = W / 1920;
  if (f < (pointer ? glideStart : at)) return null;
  const ring = since >= 0 && since < 0.6 ? easeOutCubic(since / 0.6) : null, r0 = Math.max(pop.w * cw, pop.h * ch) * 0.5;
  const size = W * 0.011 * k, sx = tx + size * 6, sy = ty + size * 5, g = soft(clamp01((f - glideStart) / Math.max(1, at - glideStart))), cx = lerp(g, sx, tx), cy = lerp(g, sy, ty), press = since >= 0 && since < 0.15 ? 0.9 : 1;
  return <div style={{position: 'absolute', left: 0, top: 0, width: cw, height: ch, transform: `translateZ(${z + 6 * px}px)`, pointerEvents: 'none'}}>
    {ring != null && <div style={{position: 'absolute', left: tx - (r0 + ring * r0 * 0.6), top: ty - (r0 + ring * r0 * 0.6), width: 2 * (r0 + ring * r0 * 0.6), height: 2 * (r0 + ring * r0 * 0.6), borderRadius: '50%', border: `${Math.max(1, 1.5 * px * k)}px solid ${hexA(accent, 0.55 * (1 - ring))}`}}/>}
    {pointer && <svg width={size * 1.2} height={size * 1.6} viewBox="0 0 12 16" style={{position: 'absolute', left: cx, top: cy, transform: `scale(${press})`, transformOrigin: '0 0', filter: `drop-shadow(0 ${1.5 * px * k}px ${3 * px * k}px rgba(0,0,0,.45))`}}>
      <path d="M0 0 L0 13 L3.6 9.8 L6.2 15.4 L8.4 14.4 L5.8 8.9 L10.6 8.9 Z" fill="#ffffff" stroke="#111418" strokeWidth={0.9} strokeLinejoin="round"/>
    </svg>}
  </div>;
};

/** A locally drawn device frame (laptop or phone) around the screen plane (§10C DEVICE). */
const DeviceFrame: React.FC<{kind: 'LAPTOP' | 'PHONE'; cw: number; ch: number; W: number}> = ({kind, cw, ch, W}) => {
  const px = W / 1920, b = kind === 'PHONE' ? cw * 0.05 : cw * 0.025;
  return <>
    <div style={{position: 'absolute', left: -b, top: -b, width: cw + 2 * b, height: ch + 2 * b, borderRadius: kind === 'PHONE' ? cw * 0.12 : cw * 0.02, background: 'linear-gradient(145deg, #2b313b, #0d1015 60%)', boxShadow: `0 0 0 ${1.5 * px}px #4a5361, 0 ${40 * px}px ${80 * px}px rgba(0,0,0,.7)`, transform: 'translateZ(-2px)'}}/>
    {kind === 'LAPTOP' && <div style={{position: 'absolute', left: -cw * 0.08, top: ch + b, width: cw * 1.16, height: ch * 0.06, background: 'linear-gradient(180deg, #3a414d, #151920)', borderRadius: `0 0 ${cw * 0.03}px ${cw * 0.03}px`, transform: 'rotateX(-70deg)', transformOrigin: '50% 0'}}/>}
    {kind === 'PHONE' && <div style={{position: 'absolute', left: cw / 2 - cw * 0.15, top: -b * 0.6, width: cw * 0.3, height: b * 0.45, borderRadius: b, background: '#05070a', transform: 'translateZ(1px)'}}/>}
  </>;
};

/**
 * A caption is one phrase block: it appears tune.captionIn after the cut and is gone tune.captionOut before the next cut —
 * never a word flashing across a cut. With a text style it animates with that style inside the same window.
 */
const Caption: React.FC<{text: string; f: number; fps: number; start: number; end: number; size: number; font: {family: string; weight: number; upper: boolean; track: number; italic?: boolean}; align: 'center' | 'left'; accent: string; textStyle?: string; tune: Tune}> = ({text, f, fps, start, end, size, font, align, accent, textStyle, tune}) => {
  if (end - start < 0.6 * fps) return null;
  // Every caption is kinetic (word / line stagger, mask reveal) and keeps a subtle drift while it is read.
  const kin = textStyle && textStyle !== 'BLOCK' && textStyle !== 'ARRIVE' ? textStyle : 'STAGGER_WORD', drift = (f - start) / fps;
  if (kin) return f < start || f > end ? null : <div style={{padding: '12px 0', transform: `translateX(${(Math.sin(drift * 0.9) * size * 0.04).toFixed(2)}px) translateY(${(-drift * size * 0.03).toFixed(2)}px)`}}><KineticText lines={[text]} style={kin} f={f - start} fps={fps} size={size} font={font} color={TYPE_TOKENS.caption.color} accent={accent} out={end - start} staggerMs={tune.staggerMs} overshoot={tune.overshoot} align={align} glow={false} maxTrack={CAPTION_MAX_TRACK}/></div>;
  const a = clamp01((f - start) / (0.17 * fps)) * clamp01((end - f) / (0.2 * fps)); if (a <= 0) return null;
  // Inter 600, white, one soft dark shadow — no accent glow.
  return <div style={{padding: '12px 0', overflow: 'visible', opacity: a, transform: `translateY(${((1 - clamp01((f - start) / (0.17 * fps))) * size * 0.15).toFixed(2)}px)`, textAlign: align, fontFamily: font.family, fontStyle: font.italic ? 'italic' : 'normal', fontSize: size,
    fontWeight: font.weight, letterSpacing: `${Math.min(CAPTION_MAX_TRACK, font.track)}em`, textTransform: font.upper ? 'uppercase' : 'none', color: TYPE_TOKENS.caption.color, lineHeight: 1.12, textShadow: TYPE_TOKENS.caption.shadow, overflowWrap: 'anywhere'}}>{text}</div>;
};

const Shot: React.FC<{shot: FilmShot; photo: FilmPhoto; p: FilmProps; index: number; at: number; first: boolean; last: boolean; tout: ItemTransition; rig: Rig}> = ({shot, photo, p, index, at, first, last, tout, rig}) => {
  const frame = useCurrentFrame(), f = frame, {width: W, height: H, style, fps} = p, tune = tuneOf(p, shot), look = lookOf(style, tune), accent = accentOf(style, tune), arch = archOf(style), d = shot.frames, px = W / 1920, exploded = arch?.exploded ?? 1;
  const cam = rig.camera(f), {cw, ch, cx, cy} = rig, v = shot.view, portrait = H > W;
  const pops = shot.pops ?? [], n = pops.length, curve = liftCurve(tune.liftEasing, tune.overshoot), techniques = new Set([...(p.techniques ?? []), ...(shot.techniques ?? [])]);
  const strong = style.emphasis === 'STRONG', music = pulseAt(p, at + f), glow = (tune.glow / 0.65) * (1 + (music - 0.5) * 2 * tune.pulse);
  // Each highlight arrives in 0.25-0.4 s (ease-out), holds, and leaves before the next one.
  const lifts = pops.map((_, i) => {const l = rig.lifts[i], rise = Math.max(0.25 * fps, Math.min(0.4 * fps, l.rise)), up = f < l.start ? 0 : curve((f - l.start) / Math.max(1, rise)), next = rig.lifts[i + 1];
    const down = next && next.start - l.start > rise + 0.3 * fps ? clamp01((next.start - f) / (0.25 * fps)) : 1; return up * down;});
  const ts = pops.map((_, i) => clamp01((f - rig.lifts[i].start) / Math.max(1, d - rig.lifts[i].start)));
  const camRot = {rx: cam.rx, ry: cam.ry, rz: cam.rz};
  const P = cam.P, tx = 0, ty = 0;
  // Depth of field: a sharp band through what the camera frames (the rig's window, or the rack-focus subject).
  const fo = rig.focus(f), cyPct = fo.y / ch * 100, band = fo.band / ch * 100, softEdge = v.h * 100 * 0.35;
  const mask = `linear-gradient(180deg, transparent ${cyPct - band - softEdge}%, #000 ${cyPct - band}%, #000 ${cyPct + band}%, transparent ${cyPct + band + softEdge}%)`;
  const sweep = lerp(clamp01((f - d * 0.1) / (d * 0.5)), -40, 140);
  const strands = pops.some(pp => pp.kind === 'CHART') || shot.chain ? 0 : Math.round(({NONE: 0, LOW: 5, HIGH: 7} as const)[arch ? arch.streaks : style.streaks] * tune.fibres);
  // Shake and the beat glitch exist only on request (STRONG emphasis with SHAKE / GLITCH); the camera never moves on beats otherwise.
  const hit = strong && (techniques.has('SHAKE') || arch?.shake) ? rig.lifts.reduce((m, l) => f >= l.start && f - l.start < 0.47 * fps ? Math.max(m, Math.exp(-(f - l.start) / (0.13 * fps))) : m, 0) : 0;
  const shake = hit > 0.01 ? `translate(${(Math.sin(f * 2.7) * W * 0.004 * hit).toFixed(2)}px, ${(Math.cos(f * 3.3) * W * 0.003 * hit).toFixed(2)}px)` : '';
  const glitch = strong && (techniques.has('GLITCH') || !!arch?.glitch) && (p.beats ?? []).some(b => at + f - b >= 0 && at + f - b < 1);
  // A slow creep of 1.2 % across the shot, in
  // the shot's own zoom direction (never a reversal), about the frame centre — the text stays readable, the frame never freezes.
  // The camera also dollies a little toward the focused element while it is in focus.
  const focusI = lifts.reduce((m, l, i) => pops[i].kind !== 'BAR' && l > (m >= 0 ? lifts[m] : 0.01) ? i : m, -1), focusVis = focusI >= 0 ? Math.min(1, lifts[focusI]) : 0;
  const creep = (1 + (rig.dir === 'OUT' ? -1 : 1) * 0.012 * clamp01(f / Math.max(1, d - 1))) * (1 + 0.035 * easeOutCubic(focusVis));
  const camera = `translate(${W / 2}px, ${H / 2}px) scale(${creep.toFixed(5)}) translate(${-W / 2}px, ${-H / 2}px) ${shake} ${glitch ? `translateX(${W * 0.006}px)` : ''} translate(${cam.TX.toFixed(2)}px, ${cam.TY.toFixed(2)}px) scale(${cam.S.toFixed(4)})`.replace(/\s+/g, ' ').trim();
  // Readability (§4): a dark UI is never dimmed behind a raised element — it gets a small exposure lift and stays visible; a
  // bright one is dimmed as before. With a repaired page (clean plate) there is no hole to hide, so no dimming at all.
  const solid = pops.map((pp, i) => pp.kind === 'CHART' || pp.kind === 'BAR' ? 0 : lifts[i]), base = Math.min(1, Math.max(0, ...solid)), darkUi = photo.luma < 45;
  const plated = pops.length > 0 && pops.every((pp, i) => !solid[i] || !!urlOf(p, pp.plate));
  // The real screen is never dimmed or blurred behind a raised card; a dark screen gets a small lift.
  const baseFilter = base <= 0.01 || !darkUi ? undefined : `brightness(${lerp(base, 1, tune.darkLift).toFixed(3)}) contrast(${lerp(base, 1, 1.04).toFixed(3)})`; void plated;
  const shelf = n ? (shot.shelf ?? []).filter(b => !!urlOf(p, b.plate)) : [] /* A sibling floats out only over its clean plate (no ghost copy) */, shelfStart = n ? rig.lifts[0].start : d, shelfLift = n ? easeOutCubic(clamp01((f - shelfStart + 0.13 * fps) / (0.53 * fps))) : 0, shelfZ = 28 * px * Math.min(1.5, exploded) * tune.shelfDepth;
  const tin = defaultIn(shot, style), tr = transit({tin, tout, f, d, W, fps, first, last, scale: tune.transitionScale, dir: rig.dir});
  const capStart = (first ? Math.round(0.2 * fps) : transitionFrames(tin, fps, tune.transitionScale)) + Math.round(tune.captionIn * fps), capEnd = d - (last ? 0 : transitionFrames(tout, fps, tune.transitionScale)) - Math.round(tune.captionOut * fps);
  const bars = barsOf(p, tune), vh = H - 2 * bars, place = captionPlaceOf(p, shot, tune), font = displayFont(style, tune), zone = safeZone(W, H, bars);
  const bgKind = tune.background !== 'AUTO' ? tune.background : style.background ?? 'NEBULA', footageId = shot.footage && (shot.scene === 'AI_BACKDROP' || shot.scene === 'AI_PLATE') ? shot.footage : null;
  // A paid hero plate is SEEN — full frame for the shot's opening, then it dissolves into the real screen as the data comes alive.
  const plateEnd = shot.aiPlate ? Math.max(Math.round(1.6 * fps), (pops.length ? rig.lifts[0].start : Math.round(2 * fps))) : 0, plateA = shot.aiPlate ? 1 - clamp01((f - (plateEnd - 0.4 * fps)) / (0.4 * fps)) : 0;
  const cursorAt = shot.cursor != null && pops[shot.cursor] ? rig.lifts[shot.cursor].start + rig.lifts[shot.cursor].rise : null;
  const live: LivePlane = {cw, ch, src: photo.url, f, fps, W, accent, beats: p.beats, at};
  const fastBlur = rig.fast && tune.motionBlur > 0, chroma = cam.fast > 0.5 && tune.chromatic > 0 ? tune.chromatic * (cam.fast - 0.5) * 2 : 0;
  const scene = <AbsoluteFill style={tr}>
    {footageId ? <FootageLayer p={p} id={footageId} tune={tune} accent={accent}/> : style.brand ? <Backdrop kind={bgKind} brand={style.brand} f={at + f} W={W} H={H} fps={fps} total={p.frames} px={cam.TX * 0.05} py={cam.TY * 0.05} tune={tune} domain={(p as {domain?: string}).domain}/> : <>
      <AbsoluteFill style={{background: `radial-gradient(ellipse at 50% 40%, ${look.haze} 0%, ${look.bg} 70%)`}}/>
      {/* The blurred screenshot is only a subtle layer (≤ 35 %, ≥ 60 % of its brightness) over the lit stage. */}
      <StageLift brand={{primary: accent, background: look.bg, backgroundTo: look.haze, nebula: [look.bg, look.haze, accent], text: '#ffffff'}} amount={tune.backdropLift ?? 0.75}/>
      <Img src={photo.blurUrl} style={{position: 'absolute', inset: '-10%', width: '120%', height: '120%', objectFit: 'cover', opacity: look.dark ? 0.3 : 0.25, filter: `brightness(${look.dark ? 0.8 : 1.2})`}}/></>}
    <Haze color={accent} amount={tune.haze * 0.6} f={at + f} fps={fps}/>
    {/* Ambient backlight behind a dark dashboard, so it reads as a lit 3D environment rather than a void. */}
    {darkUi && <AbsoluteFill style={{background: `radial-gradient(ellipse 62% 58% at 50% 45%, ${hexA(accent, 0.11 * glow)} 0%, ${hexA(accent, 0.045 * glow)} 42%, transparent 74%)`, pointerEvents: 'none'}}/>}
    <Fibers alive={Math.max(0, ...lifts)} f={f} fps={fps} W={W} H={H} color={accent} strands={strands} glow={Math.min(1.3, glow)} seed={index}/>
    <AbsoluteFill style={{perspective: `${P}px`, perspectiveOrigin: '50% 40%', transformOrigin: '0 0', transform: camera, opacity: cam.opacity, filter: chroma > 0.01 ? `drop-shadow(${(W * 0.003 * chroma).toFixed(2)}px 0 rgba(255,0,70,${(0.45 * chroma).toFixed(3)})) drop-shadow(-${(W * 0.003 * chroma).toFixed(2)}px 0 rgba(0,220,255,${(0.45 * chroma).toFixed(3)}))` : undefined}}>
      <div style={{position: 'absolute', left: W / 2 - cx, top: H / 2 - cy, width: cw, height: ch, transformOrigin: `${cx}px ${cy}px`, transformStyle: 'preserve-3d',
        transform: `translate3d(${tx}px, ${ty}px, ${cam.tz.toFixed(2)}px) rotateX(${cam.rx.toFixed(3)}deg) rotateY(${cam.ry.toFixed(3)}deg) rotateZ(${cam.rz.toFixed(3)}deg)`}}>
        {shot.device && <DeviceFrame kind={shot.device} cw={cw} ch={ch} W={W}/>}
        {/* WORLD_STAGE / AI plate: a soft reflection of the lifted cards on the floor below the screen (brand tint, faint). */}
        {(bgKind === 'WORLD_STAGE' || shot.scene === 'AI_PLATE') && base > 0.01 && <div style={{position: 'absolute', left: cw * 0.1, top: ch * 1.02, width: cw * 0.8, height: ch * 0.25, background: `radial-gradient(ellipse at 50% 0%, ${hexA(accent, tune.reflection * base * glow)} 0%, transparent 70%)`, filter: `blur(${W * 0.01}px)`, transform: 'rotateX(80deg)', transformOrigin: '50% 0'}}/>}
        <div style={{position: 'absolute', inset: 0, overflow: 'hidden', borderRadius: Math.min(cw, ch) * 0.01, filter: baseFilter, ...(shot.clip ? {clipPath: `inset(${(shot.clip.y * 100).toFixed(2)}% ${((1 - shot.clip.x - shot.clip.w) * 100).toFixed(2)}% ${((1 - shot.clip.y - shot.clip.h) * 100).toFixed(2)}% ${(shot.clip.x * 100).toFixed(2)}% round ${(Math.min(cw, ch) * 0.012).toFixed(1)}px)`} : {}), boxShadow: `0 ${H * 0.06}px ${H * 0.14}px rgba(0,0,0,${look.dark ? 0.8 : 0.35}), 0 0 0 1px ${hexA(accent, 0.25)}${darkUi || shot.scene === 'AI_PLATE' ? `, 0 0 ${W * 0.06}px ${hexA(accent, (shot.scene === 'AI_PLATE' ? 0.3 : 0.12) * glow)}` : ''}`}}>
          <Img src={photo.blurUrl} style={{position: 'absolute', inset: 0, width: '100%', height: '100%'}}/>
          {/* Depth of field — while a card of this screen is lifted, the rest of the screen
              goes soft (the blurred copy below shows through) and only the camera's focus band stays sharp; the lifted card
              itself is always drawn sharp on its own plane. Without a lifted card the whole screen stays sharp. */}
          <Img src={photo.url} style={{position: 'absolute', inset: 0, width: '100%', height: '100%', filter: photo.gain && Math.abs(photo.gain - 1) > 0.01 ? `brightness(${photo.gain.toFixed(3)})` : undefined}}/>
          {/* Charts, bars and rings are drawn by revealing their real pixels when the focus lands. */}
          {pops.map((pp, i) => !pp.widget && (pp.kind === 'CHART' || pp.kind === 'BAR' || pp.ring) ? <RevealCover key={`rc${i}`} pop={pp} c={live} progress={pp.kind === 'BAR' || pp.ring ? easeOutCubic(clamp01((f - rig.lifts[i].start) / Math.max(1, beatLength(live, rig.lifts[i].start)))) : revealOf(rig, i, f, fps)}/> : null)}
          <Img src={photo.glowUrl} style={{position: 'absolute', inset: 0, width: '100%', height: '100%', mixBlendMode: 'screen', opacity: (style.brand ? tune.bloom : look.dark ? tune.bloom * 2 : tune.bloom) * (1 + (music - 0.5) * 2 * tune.pulse) + (strong ? 0.1 : 0)}}/>
          {/* Halation: a warm glow on the brightest edges. */}
          {tune.halation > 0.01 && <Img src={photo.glowUrl} style={{position: 'absolute', inset: 0, width: '100%', height: '100%', mixBlendMode: 'screen', opacity: tune.halation * 0.5, filter: 'sepia(1) saturate(4) hue-rotate(-30deg) blur(6px)'}}/>}
          {/* Nothing on the screen is ever covered by a patch — no masks over red figures, charts or bars.
              Unwanted parts leave the frame through the camera's framing instead. */}
          <div style={{position: 'absolute', inset: 0, mixBlendMode: 'screen', background: `linear-gradient(105deg, transparent ${sweep - 10}%, rgba(255,255,255,${(0.13 * Math.min(1, glow)).toFixed(3)}) ${sweep}%, transparent ${sweep + 10}%)`}}/>
          {/* The rest of the screen goes soft and 20 % darker around the focused element — a feathered
              hole keeps the element itself exactly as sharp and bright as on the screen. The plane's own light (planeLight)
              darkens the screen around the hero for contrast. */}
          {focusI >= 0 && focusVis > 0.01 && (() => {const q = pops[focusI], fx = q.x * cw, fy = q.y * ch, fw = q.w * cw, fh = q.h * ch, fe = Math.max(4, Math.min(fw, fh) * 0.12), id = `fo-${index}-${focusI}`;
            return <svg width={cw} height={ch} style={{position: 'absolute', left: 0, top: 0, pointerEvents: 'none', opacity: easeOutCubic(focusVis)}}>
              <defs><filter id={`${id}-f`} x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation={fe}/></filter>
                <mask id={`${id}-m`} maskUnits="userSpaceOnUse" x={0} y={0} width={cw} height={ch}><rect width={cw} height={ch} fill="#fff"/><rect x={fx - fe} y={fy - fe} width={fw + 2 * fe} height={fh + 2 * fe} rx={Math.min(fw, fh) * 0.08 + fe} fill="#000" filter={`url(#${id}-f)`}/></mask></defs>
              <g mask={`url(#${id}-m)`}><image href={photo.blurUrl} x={0} y={0} width={cw} height={ch} preserveAspectRatio="none"/></g>{/* Depth of field only — the plane is never darkened */}
            </svg>;})()}
          {/* §14: each lifted element's own spot — the repaired page (clean plate) where one is confident; otherwise the real
              pixels stay (the raised slab sits exactly over its footprint) with only a soft feathered contact shadow, never a
              solid dark box. */}
          {pops.map((pp, i) => {if (solid[i] <= 0.01) return null; const plate = urlOf(p, pp.plate), rr = Math.min(pp.w * cw, pp.h * ch) * (pp.radius ?? 0.06), mask = urlOf(p, pp.mask);
            // A cut-out subject's plate shows only through its own silhouette (the hole it leaves); without a plate it needs no shadow box.
            const shape = mask ? {WebkitMaskImage: `url(${mask})`, maskImage: `url(${mask})`, WebkitMaskSize: '100% 100%', maskSize: '100% 100%'} : {borderRadius: rr};
            return plate ? <Img key={i} src={plate} style={{position: 'absolute', left: `${pp.x * 100}%`, top: `${pp.y * 100}%`, width: `${pp.w * 100}%`, height: `${pp.h * 100}%`, opacity: Math.min(1, solid[i] * 1.5), ...shape}}/>
              : mask ? null : <div key={i} style={{position: 'absolute', left: `${pp.x * 100}%`, top: `${pp.y * 100}%`, width: `${pp.w * 100}%`, height: `${pp.h * 100}%`, borderRadius: rr, boxShadow: `0 ${W * 0.008}px ${W * 0.03}px ${W * 0.004}px rgba(0,0,0,${(0.4 * Math.min(1, solid[i])).toFixed(3)})`}}/>;})}
          {shelfLift > 0.01 && shelf.map((b, i) => {const plate = urlOf(p, b.plate);
            return plate ? <Img key={`s${i}`} src={plate} style={{position: 'absolute', left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%`, opacity: shelfLift}}/> : null;})}
        </div>
        {focusI >= 0 && focusVis > 0.01 && <div style={{position: 'absolute', left: 0, top: 0, width: cw, height: ch, transform: 'translateZ(0.3px)', opacity: Math.min(1, focusVis * 1.2), pointerEvents: 'none'}}>
          <LightStreams W={cw} H={ch} to={{x: (pops[focusI].x + pops[focusI].w / 2) * cw, y: (pops[focusI].y + pops[focusI].h / 2) * ch}} f={f} fps={fps} color={accent} glow={0.6 + 0.4 * music} seed={index + focusI}/></div>}
        {shelf.map((b, i) => <ShelfCard key={`s${i}`} b={b} photo={photo} lift={shelfLift} z={shelfLift * shelfZ} cw={cw} ch={ch} W={W} accent={accent} cam={camRot} index={i} f={f} fps={fps} breathe={tune.breathe}/>)}
        {pops.map((pop, i) => <Pop key={i} index={i} pop={pop} photo={photo} maskUrl={urlOf(p, pop.mask)} lift={lifts[i]} t={ts[i]} f={f} fps={fps} cw={cw} ch={ch} W={W} accent={accent} label={p.purpose === 'PRODUCT'} cam={camRot} age={f - rig.lifts[i].start} counters={!!style.counters && tune.counters !== 'OFF' || tune.counters === 'ON'} tune={tune} reveal={revealOf(rig, i, f, fps)} press={cursorAt != null && shot.cursor === i ? pressScale(f, cursorAt, fps, tune.overshoot) : 1} light={music} glow={Math.min(1.3, glow)} live={live}/>)}
        {shot.chain && <ChainPulse pops={pops} rig={rig} f={f} fps={fps} cw={cw} ch={ch} W={W} accent={accent} glow={Math.min(1.3, glow)} cam={camRot} depth={pops.map((pp, i) => lifts[i] * popDepth(pp, px) * tune.liftDepth)}/>}
        {cursorAt != null && <CursorPress pop={pops[shot.cursor!]} at={cursorAt} f={f} fps={fps} cw={cw} ch={ch} W={W} accent={accent} z={popDepth(pops[shot.cursor!], px) * tune.liftDepth * lifts[shot.cursor!]} zoom={cam.S * P / Math.max(1, P - cam.tz)} pointer={!!shot.pointer}/>}
      </div>
    </AbsoluteFill>
    {shot.aiPlate && plateA > 0.01 && <AbsoluteFill style={{opacity: plateA}}><FootageLayer p={p} id={shot.aiPlate} tune={{...tune, footageBlend: 1}} accent={accent}/></AbsoluteFill>}
    <LightShafts brand={style.brand ?? {primary: accent, background: look.bg, backgroundTo: look.haze, nebula: [look.bg, look.haze, accent], text: '#fff'}} f={at + f} fps={fps} amount={tune.haze * 0.4}/>
    {glitch && <AbsoluteFill style={{background: hexA(accent, 0.08), mixBlendMode: 'screen'}}/>}
    {shot.punch && f < 0.27 * fps && <AbsoluteFill style={{mixBlendMode: 'screen', background: `radial-gradient(ellipse at 50% 50%, ${hexA(accent, 0.15 * (1 - f / (0.27 * fps)))} 0%, ${hexA(accent, 0.06 * (1 - f / (0.27 * fps)))} 40%, transparent 70%)`}}/>}
    <Particles count={Math.round(40 * AMOUNT[style.particles] * tune.particles * 2)} seed={`${shot.photoId}-${index}`} color={accent} f={f} fps={fps} w={W} h={H}/>
    {/* Montage word: slammed in the caption zone (ease-out, no bounce), below the element (never on top of it). */}
    {shot.word && <div style={{position: 'absolute', left: portrait ? zone.left : '4%', right: portrait ? zone.right : '4%', bottom: portrait ? zone.bottom : bars + vh * 0.04, display: 'flex', justifyContent: 'center', pointerEvents: 'none'}}>
      <KineticText lines={[shot.word]} keyWord={shot.word} style={shot.textStyle ?? 'SLAM'} f={f} fps={fps} size={Math.min(W, H) * 0.12 * tune.typeScale} font={{...font, weight: TYPE_TOKENS.hero.weight, track: TYPE_TOKENS.hero.track, upper: true}} color="#ffffff" accent={accent} out={d} staggerMs={tune.staggerMs} overshoot={tune.overshoot} glow={false}/>
    </div>}
    {shot.caption && cam.opacity > 0.5 && <CaptionBlock p={p} shot={shot} f={f} start={capStart} end={capEnd} place={place} bars={bars} accent={accent} tune={tune} rigWin={cam.win} cw={cw}/>}
  </AbsoluteFill>;
  // Motion blur only while the camera really moves fast (it multiplies the scene per frame, so never on holds).
  // No motion blur over screens that carry text (fast moves stay sharp).
  void mask;
  return false && fastBlur && cam.fast > 0.3 ? <CameraMotionBlur shutterAngle={Math.round(120 + 120 * tune.motionBlur)} samples={Math.max(2, Math.round(2 + 4 * tune.motionBlur))}>{scene}</CameraMotionBlur> : scene;
};

/**
 * The caption safe band: captions over a screen sit only in a subtle bottom gradient band (36 px above the
 * bottom edge / letterbox, padded 18 x 32 px), never over the top of UI headers or raised cards. Bottom-centre or bottom-left.
 */
const CaptionBlock: React.FC<{p: FilmProps; shot: FilmShot; f: number; start: number; end: number; place: string; bars: number; accent: string; tune: Tune; rigWin: {cx: number}; cw: number}> = ({p, shot, f, start, end, place, bars, accent, tune}) => {
  const {width: W, height: H, fps} = p, portrait = H > W, font = captionFont(), zone = safeZone(W, H, bars), size = captionSize(H, Math.min(W, H) * (portrait ? 0.058 : 0.05) * tune.typeScale), text = shot.caption!, k = W / 1920;
  const left = place === 'BOTTOM_LEFT', a = clamp01((f - start) / (0.17 * fps)) * clamp01((end - f) / (0.2 * fps));
  const cap = <Caption text={text} f={f} fps={fps} start={start} end={end} size={size} font={font} align={left ? 'left' : 'center'} accent={accent} textStyle={shot.textStyle ?? p.style.textStyle} tune={tune}/>;
  const bottom = portrait ? zone.bottom : bars + 36 * k;
  return <>
    {a > 0 && <div style={{position: 'absolute', left: 0, right: 0, bottom: portrait ? Math.max(0, zone.bottom - 36 * k) : bars, height: size * 2.6 + 72 * k, background: TYPE_TOKENS.band, opacity: a, pointerEvents: 'none'}}/>}
    {/* No glowing accent bar beside the caption — only the soft bottom band. */}
    <div style={{position: 'absolute', left: portrait ? zone.left : left ? '6%' : '8%', right: portrait ? zone.right : left ? '30%' : '8%', bottom, padding: `${18 * k}px ${32 * k}px`, display: 'flex', alignItems: 'stretch'}}>
      <div style={{flex: 1}}>{cap}</div>
    </div>
  </>;
};

export const Particles: React.FC<{count: number; seed: string; color: string; f: number; fps: number; w: number; h: number}> = ({count, seed, color, f, fps, w, h}) => count <= 0 ? null : <AbsoluteFill style={{pointerEvents: 'none'}}>
  {Array.from({length: count}, (_, i) => {
    const r = (k: number) => random(`${seed}-p${i}-${k}`), k = 30 / fps, size = (1.5 + r(1) ** 2 * 6) * w / 1920, x = r(2) * w + Math.sin(f * k / (40 + r(3) * 60) + r(4) * 6) * 18, y = ((r(5) * h - f * k * (0.3 + r(6) * 1.1) * w / 1920) % h + h) % h;
    const tw = 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(f * k / (9 + r(7) * 14) + r(8) * 6));
    return <div key={i} style={{position: 'absolute', left: x, top: y, width: size, height: size, borderRadius: '50%', background: r(9) > 0.7 ? '#fff' : color, opacity: tw * (0.2 + r(10) * 0.5), boxShadow: `0 0 ${size * 3}px ${size}px ${hexA(color, 0.4)}`}}/>;
  })}
</AbsoluteFill>;

/**
 * Title / intro / CTA cards, and the LOGO sting (§10K): the brand logo (or the wordmark) lands with the title as a light
 * sweep, line draw, particle assembly, glass extrusion or (on request) glitch extrusion. A disclosure line (AI footage) is
 * shown only when the owner switched it on.
 */
const Card: React.FC<{card: FilmCard; p: FilmProps; photo: FilmPhoto | undefined; index: number; at: number; first: boolean; last: boolean; tout: ItemTransition}> = ({card, p, photo, index, at, first, last, tout}) => {
  const f = useCurrentFrame(), {width: W, height: H, style, fps} = p, tune = tuneOf(p, card), look = lookOf(style, tune), accent = accentOf(style, tune), d = card.frames, unit = Math.min(W, H), portrait = H > W, font = displayFont(style, tune), k = fps / 30;
  const tr0 = transit({tin: defaultIn(card, style), tout, f, d, W, fps, first, last, scale: tune.transitionScale, dir: 'FLAT'}), music = pulseAt(p, at + f);
  // The title and the call to action stay sharp through their transitions (no blur, no blur fly-through).
  const tr = card.style === 'INTRO' ? tr0 : {...tr0, filter: typeof tr0.filter === 'string' ? tr0.filter.replace(/blur\([^)]*\)\s*/g, '').trim() || undefined : tr0.filter};
  const slam = card.style === 'TITLE' ? easeOutCubic(Math.min(1, f / (10 * k))) : 1, burst = card.style === 'TITLE' ? Math.max(0, 1 - f / (9 * k)) * 0.3 : 0;
  // Before a hard cut the camera flies through the words into the next shot (never a dissolve of text over the picture).
  // The words stay sharp while they fly (no blur fly-through on the title or any card).
  const through = !last && tout === 'CUT' ? easeInCubic(clamp01((f - (d - 9 * k)) / (9 * k))) : 0;
  const zone = safeZone(W, H, barsOf(p, tune)), width = W - zone.left - zone.right;
  const base = card.style === 'TITLE' ? unit * (portrait ? 0.105 : 0.115) : card.style === 'CTA' ? unit * 0.07 : unit * 0.05;
  // Never clipped: sized for the card's largest zoom (1.18 × 1.04 drift).
  const size = fitSize([card.text], width * 0.9 / 1.23, card.style === 'INTRO' ? {...font, weight: Math.min(500, font.weight)} : font, base * tune.typeScale, unit * 0.03);
  const logo = urlOf(p, card.logo), sting = card.sting ?? (logo ? 'LIGHT_SWEEP' : null) ?? (card.style === 'TITLE' ? 'LIGHT_SWEEP' : null), bg = tune.background !== 'AUTO' ? tune.background : 'NEBULA';
  // The title, the intro and the call to action are always kinetic (mask reveal / word stagger), never a plain appear.
  const asked = card.textStyle ?? (card.style === 'TITLE' ? null : style.textStyle ?? null), textStyle = asked && asked !== 'ARRIVE' && asked !== 'BLOCK' ? asked : card.style === 'TITLE' ? 'MASK_REVEAL' : 'STAGGER_WORD';
  const live = f / fps, float = `translateY(${(Math.sin(live * 1.4) * unit * 0.004).toFixed(2)}px)`, ctaSweep = card.style !== 'INTRO' ? lerp(((f - 0.8 * fps) % Math.round(1.2 * fps)) / Math.round(1.2 * fps), -30, 130) : -99;
  return <AbsoluteFill style={{...tr, background: look.bg}}>
    {/* The ending cards keep the light level of the shots — the same lit stage, the screenshot at most a subtle layer. */}
    {card.footage ? <AbsoluteFill style={{filter: 'brightness(0.85)'}}><FootageLayer p={p} id={card.footage} tune={{...tune, footageBlend: 1}} accent={accent}/></AbsoluteFill> : style.brand ? <Backdrop kind={bg === 'WORLD_STAGE' ? 'NEBULA' : bg} brand={style.brand} f={at + f} W={W} H={H} fps={fps} total={p.frames} tune={tune}/> : <>
      <StageLift brand={{primary: accent, background: look.bg, backgroundTo: look.haze, nebula: [look.bg, look.haze, accent], text: '#ffffff'}} amount={tune.backdropLift ?? 0.75}/>
      {photo && <Img src={photo.blurUrl} style={{position: 'absolute', inset: '-10%', width: '120%', height: '120%', objectFit: 'cover', opacity: look.dark ? 0.3 : 0.2, filter: `brightness(${look.dark ? 0.8 : 1.2})`, transform: `scale(${1.1 + f / d * 0.08})`}}/>}</>}
    <AbsoluteFill style={{background: `radial-gradient(ellipse at 50% 55%, ${hexA(accent, (look.dark ? 0.16 : 0.12) * (1 + (music - 0.5) * 2 * tune.pulse))} 0%, transparent 60%)`}}/>
    {!style.brand && <Particles count={Math.round(30 * AMOUNT[style.particles] * tune.particles * 2)} seed={`card${index}`} color={accent} f={f} fps={fps} w={W} h={H}/>}
    <AbsoluteFill style={{justifyContent: 'center', alignItems: 'center', padding: `${zone.top}px ${zone.right}px ${zone.bottom}px ${zone.left}px`, gap: unit * 0.03, opacity: 1 - through * 0.7,
      transform: `scale(${(card.style === 'TITLE' ? 1.18 - 0.18 * slam : 1) * (1 + f / d * 0.04) * (1 + through * through * 2.2)})`}}>
      {sting && card.style === 'TITLE' && <LogoSting kind={sting} url={logo} text={logo ? null : card.text} f={f} fps={fps} size={unit * 0.16} maxW={width * 0.9 / 1.23 / 1.14} accent={accent} font={font}/>}
      {card.style === 'TITLE' && <div style={{width: lerp(soft(clamp01((f - 4 * k) / (26 * k))), 0, unit * 0.5), height: Math.max(2, unit * 0.003), background: `linear-gradient(90deg, transparent, ${accent}, transparent)`, boxShadow: `0 0 ${unit * 0.02}px ${accent}`}}/>}
      {!(sting && !logo && card.style === 'TITLE') && <div style={{position: 'relative', transform: float}}>
        <KineticText lines={[card.text]} style={textStyle} f={f - (card.style === 'TITLE' && sting ? Math.round(0.25 * fps) : 0)} fps={fps} size={size} font={card.style === 'CTA' ? {...font, weight: Math.max(600, font.weight), track: Math.min(0.12, font.track)} : font} color={look.text} accent={accent} staggerMs={tune.staggerMs} overshoot={tune.overshoot}/>
        {f > 0.8 * fps && ctaSweep > -40 && <div style={{position: 'absolute', inset: '-6% -4%', mixBlendMode: 'screen', pointerEvents: 'none', background: `linear-gradient(105deg, transparent ${ctaSweep - 10}%, ${hexA('#ffffff', 0.16)} ${ctaSweep}%, transparent ${ctaSweep + 10}%)`}}/>}
      </div>}
      {card.sub && <Arrive text={card.sub} f={f} fps={fps} delay={18 * k} size={size * (card.style === 'TITLE' ? 0.3 : 0.5)} font={{...bodyFont(style), track: 0.2, upper: true}} color={look.sub}/>}
      {card.disclosure && <div style={{fontFamily: UI_FONT, fontSize: unit * 0.018, color: look.sub, opacity: 0.8 * clamp01((f - 10 * k) / (10 * k)), letterSpacing: '0.04em'}}>{card.disclosure}</div>}
    </AbsoluteFill>
    {/* The title opens with a soft brand-colour glow of at most 15 % (never a white flash). */}
    {burst > 0 && <AbsoluteFill style={{mixBlendMode: 'screen', background: `radial-gradient(ellipse at 50% 50%, ${hexA(accent, 0.5 * burst)} 0%, transparent 65%)`}}/>}
  </AbsoluteFill>;
};

/** The logo sting styles (§10K). The logo is the owner's own file; without one, the wordmark text is drawn. */
const LogoSting: React.FC<{kind: string; url: string | null; text: string | null; f: number; fps: number; size: number; maxW: number; accent: string; font: {family: string; weight: number; upper: boolean; track: number}}> = ({kind, url, text, f, fps, size, maxW, accent, font}) => {
  // Every style settles from scale and blur, blooms once, gathers
  // particles and light streams into the mark and keeps a soft breathing glow — the style family picks the reveal itself.
  const k = fps / 30, settle = easeOutCubic(clamp01(f / (20 * k))), reveal = easeOutCubic(clamp01((f - 2 * k) / (16 * k))), gather = easeInCubic(clamp01(f / (14 * k)));
  const t = f / fps, bloom = Math.exp(-(((t - 0.45) / 0.22) ** 2)), breathe = 0.5 + 0.5 * Math.sin(t * 2.2), sweep = lerp(clamp01((f - 10 * k) / (24 * k)), -40, 140);
  // The mark always fits the safe width (a wide logo is scaled down whole, a long wordmark gets a smaller size — never cut).
  const markSize = text ? fitSize([text], maxW, {...font, weight: Math.max(700, font.weight)}, size * 0.7, 8) : size * 0.7;
  const mark = url ? <Img src={url} style={{height: size, maxWidth: maxW, width: 'auto', objectFit: 'contain', display: 'block'}}/> : <div style={{fontFamily: font.family, fontWeight: Math.max(700, font.weight), fontSize: markSize, letterSpacing: `${font.track}em`, textTransform: font.upper ? 'uppercase' : 'none', color: '#ffffff', lineHeight: 1, whiteSpace: 'nowrap'}}>{text}</div>;
  const reveals: Record<string, React.CSSProperties> = {
    LINE_DRAW: {clipPath: `inset(0 ${((1 - reveal) * 100).toFixed(2)}% 0 0)`},
    GLASS_EXTRUDE: {transform: `perspective(${size * 8}px) rotateX(${((1 - reveal) * 35).toFixed(2)}deg)`, opacity: reveal},
    GLITCH_EXTRUDE: {transform: `translateX(${(f < 12 * k ? Math.round(random(`gx${Math.floor(f / (2 * k))}`) * 3) * 2 : 0)}px)`, opacity: Math.min(1, f / (3 * k))},
    PARTICLE_ASSEMBLE: {opacity: clamp01((f - 8 * k) / (10 * k))},
  };
  const own = reveals[kind] ?? {clipPath: `circle(${(reveal * 75).toFixed(2)}% at 50% 50%)`};
  return <div style={{position: 'relative', transform: `scale(${lerp(settle, 1.14, 1).toFixed(4)})`, filter: `blur(${((1 - settle) * size * 0.05).toFixed(2)}px) drop-shadow(0 0 ${(size * (0.04 + 0.22 * bloom + 0.02 * breathe)).toFixed(1)}px ${hexA(accent, 0.55 + 0.35 * bloom)})`}}>
    {/* Light gathering: particles and thin streams converge on the mark as it lands. */}
    {gather < 1 && Array.from({length: 36}, (_, i) => {const a = random(`pa${i}`) * Math.PI * 2, r = size * (1.2 + random(`pr${i}`) * 1.8) * (1 - gather); return <div key={i} style={{position: 'absolute', left: '50%', top: '50%', width: 3, height: 3, borderRadius: '50%', background: i % 3 ? accent : '#ffffff', transform: `translate(${(Math.cos(a) * r).toFixed(1)}px, ${(Math.sin(a) * r).toFixed(1)}px)`, opacity: (1 - gather) * 0.9, boxShadow: `0 0 6px ${accent}`}}/>;})}
    {gather < 1 && Array.from({length: 6}, (_, i) => {const a = i / 6 * Math.PI * 2 + 0.4, r0 = size * 2.4 * (1 - gather), len = size * 0.6 * (1 - gather); return <div key={`s${i}`} style={{position: 'absolute', left: '50%', top: '50%', width: len, height: 2, background: `linear-gradient(90deg, transparent, ${accent})`, transformOrigin: '0 50%', transform: `rotate(${(a * 180 / Math.PI + 180).toFixed(1)}deg) translateX(${(-r0).toFixed(1)}px)`, opacity: 0.8 * (1 - gather)}}/>;})}
    <div style={{position: 'relative', ...own}}>
      {kind === 'GLASS_EXTRUDE' && [3, 2, 1].map(q => <div key={q} style={{position: 'absolute', inset: 0, transform: `translateY(${q * 2}px)`, opacity: 0.2}}>{mark}</div>)}
      {mark}
      <div style={{position: 'absolute', inset: 0, mixBlendMode: 'screen', background: `linear-gradient(110deg, transparent ${sweep - 12}%, rgba(255,255,255,.7) ${sweep}%, transparent ${sweep + 12}%)`}}/>
    </div>
    {kind === 'LINE_DRAW' && <div style={{position: 'absolute', left: 0, right: 0, bottom: -size * 0.08, height: Math.max(2, size * 0.02), background: accent, transformOrigin: '0 50%', transform: `scaleX(${reveal})`, boxShadow: `0 0 ${size * 0.1}px ${accent}`}}/>}
  </div>;
};

/** Transition accents at cuts (bloom, flare wipe edge, light leak, flash frame ≤ 15 %), never a blinding disc over the UI. */
const Hits: React.FC<{p: FilmProps}> = ({p}) => {
  const f = useCurrentFrame(), {style, width: W, height: H, fps} = p, tune = tuneOf(p), accent = accentOf(style, tune), k = fps / 30;
  for (const [i, h] of p.hits.entries()) {
    const kind = p.hitKinds?.[i] ?? style.transition, x0 = f - h;
    if (kind === 'LIGHT_LEAK') {const span = Math.round(0.6 * fps); if (x0 < -span / 2 || x0 > span) continue; const q = (x0 + span / 2) / (span * 1.5);
      return <AbsoluteFill style={{mixBlendMode: 'screen', pointerEvents: 'none', background: `radial-gradient(ellipse 60% 90% at ${lerp(q, -20, 120)}% 40%, ${hexA(mixHex(accent, '#ffb36b', 0.5), 0.35 * Math.sin(Math.PI * q))} 0%, transparent 70%)`}}/>;}
    if (kind === 'FLARE_WIPE') {const span = transitionFrames('FLARE_WIPE', fps, tune.transitionScale); if (x0 < 0 || x0 > span) continue; const q = easeOutCubic(x0 / Math.max(1, span)), x = (q * 1.2 - 0.1) * W;
      return <AbsoluteFill style={{pointerEvents: 'none'}}><Flare x={x} y={H * 0.5} W={W} color={accent} amount={Math.max(0.4, tune.flare)}/><div style={{position: 'absolute', left: x - W * 0.002, top: 0, bottom: 0, width: W * 0.004, background: hexA('#ffffff', 0.7), boxShadow: `0 0 ${W * 0.02}px ${accent}`}}/></AbsoluteFill>;}
    if (kind === 'FLASH_FRAME') {if (x0 < 0 || x0 >= Math.max(2, Math.round(3 * k))) continue; return <AbsoluteFill style={{background: '#ffffff', opacity: 0.15 * (1 - x0 / Math.max(2, Math.round(3 * k))), pointerEvents: 'none'}}/>;}
    if (kind !== 'FLASH' && kind !== 'CUT' && kind !== 'LIGHT' && kind !== 'SMASH_CUT' && kind !== 'PUNCH') continue;
    const [pre, post] = kind === 'CUT' || kind === 'SMASH_CUT' ? [2 * k, 9 * k] : [5 * k, 14 * k]; if (x0 <= -pre || x0 >= post) continue;
    const v = x0 < 0 ? easeInCubic((x0 + pre) / pre) : 1 - easeOutCubic(x0 / (post - 1));
    return <AbsoluteFill style={{mixBlendMode: 'screen', pointerEvents: 'none'}}>
      <AbsoluteFill style={{background: `radial-gradient(ellipse at 50% 50%, ${hexA(accent, 0.15)} 0%, ${hexA(accent, 0.05)} 45%, transparent 75%)`, opacity: v}}/>
      {kind === 'FLASH' && <Flare x={W / 2} y={H / 2} W={W} color={accent} amount={tune.flare * v}/>}
    </AbsoluteFill>;
  }
  return null;
};

export const PhotoFilm: React.FC<FilmProps> = p => {
  const f = useCurrentFrame(), {style, fps} = p, tune = tuneOf(p), look = lookOf(style, tune), photos = new Map(p.photos.map(x => [x.id, x]));
  const rigs = useMemo(() => planRigs(p), [p]);
  const open = clamp01(f / (0.53 * fps)), close = p.loopEnd ? 1 : 1 - clamp01((f - (p.frames - 0.4 * fps)) / (0.4 * fps)), bars = barsOf(p, tune), music = p.music;
  const brk = p.musicBreak, fadeIn = Math.max(1, tune.fadeIn * fps), fadeOut = Math.max(1, tune.fadeOut * fps);
  // The music fades in and out, breaks for the silence before the title, and ducks a little under the big hits (tune.duck).
  const hitsAt = (p.sfx ?? []).filter(s => s.volume >= 0.7).map(s => s.at), duckF = 0.25 * fps;
  const volume = (x: number) => {const base = Math.min(clamp01(x / fadeIn), clamp01((p.frames - 1 - x) / fadeOut)) * tune.musicVolume, gap = brk && x >= brk.at - 3 && x < brk.at + brk.frames ? (x < brk.at ? 1 - (x - brk.at + 3) / 3 : 0) : 1;
    const duck = hitsAt.reduce((m, at) => x >= at && x - at < duckF * 3 ? Math.max(m, Math.exp(-(x - at) / duckF)) : m, 0);
    // The music builds from its floor to full level at the drop (a cosine rise), so the film
    // keeps a real dynamic range instead of one flat level.
    const build = p.musicBuild && x < p.musicBuild.to ? p.musicBuild.floor + (1 - p.musicBuild.floor) * (0.5 - 0.5 * Math.cos(Math.PI * clamp01(x / Math.max(1, p.musicBuild.to)))) : 1;
    return base * build * Math.max(0, gap) * (1 - tune.duck * duck);};
  const firstItem = p.items[0];
  return <AbsoluteFill style={{background: look.bg, overflow: 'hidden'}}>
    {/* The colour grade lights only text cards and backgrounds — never the real screens. */}
    <AbsoluteFill style={{opacity: Math.min(open, close)}}>
      {p.items.map((item, i) => {const next = p.items[i + 1], tout: ItemTransition = next ? defaultIn(next, style) : 'CUT', first = i === 0, last = i === p.items.length - 1;
        return <Sequence key={i} from={item.from} durationInFrames={item.frames} layout="none">{TEXT_ITEM.has(item.kind) ? <AbsoluteFill style={{filter: look.filter}}>{renderItem(item, p, photos, i, first, last, tout, rigs)}</AbsoluteFill> : renderItem(item, p, photos, i, first, last, tout, rigs)}</Sequence>;})}
      {/* LOOP_END: the first scene returns under the last frames, so the last frame matches the first. */}
      {p.loopEnd && firstItem && <Sequence from={p.frames - Math.round(0.5 * fps)} durationInFrames={Math.round(0.5 * fps)} layout="none"><AbsoluteFill style={{opacity: clamp01((f - (p.frames - Math.round(0.5 * fps))) / (0.5 * fps))}}><Freeze frame={0}>{renderItem({...firstItem, from: 0} as FilmItem, p, photos, 0, true, true, 'CUT', rigs)}</Freeze></AbsoluteFill></Sequence>}
      <Hits p={p}/>
    </AbsoluteFill>
    {/* At most a trace of grain (≤ 0.02) and a light vignette (≤ 0.12) over the screens. */}
    <Grain amount={Math.min(0.02, tune.grain)} f={f}/>
    <Vignette amount={Math.min(0.12, tune.vignette)} dark={look.dark}/>
    {bars > 0 && <><div style={{position: 'absolute', left: 0, right: 0, top: 0, height: bars, background: '#000'}}/><div style={{position: 'absolute', left: 0, right: 0, bottom: 0, height: bars, background: '#000'}}/></>}
    {(p.sfx ?? []).map((s, i) => <Sequence key={`sfx${i}`} from={Math.max(0, s.at)} durationInFrames={s.frames ?? Math.round(2 * fps)} layout="none"><Audio src={s.url} volume={s.volume * tune.sfxVolume}/></Sequence>)}
    {music && <Audio src={music.url} trimBefore={Math.round(music.startSeconds * fps)} volume={volume}/>}
  </AbsoluteFill>;
};

function renderItem(item: FilmItem, p: FilmProps, photos: Map<string, FilmPhoto>, i: number, first: boolean, last: boolean, tout: ItemTransition, rigs: Map<number, Rig>): React.ReactNode {
  const common = {p, index: i, at: item.from, first, last, tout};
  switch (item.kind) {
    case 'SHOT': {const photo = photos.get(item.photoId), rig = rigs.get(i); if (photo && item.cutout) return <CutoutShot shot={item} photo={photo} caption={f => cutoutCaption(item, p, f, first, last, tout)} {...common}/>;
      return photo && rig ? <Shot shot={item} photo={photo} rig={rig} {...common}/> : null;}
    case 'CARD': return <Card card={item} photo={p.photos[i % Math.max(1, p.photos.length)]} {...common}/>;
    case 'TYPE': return <TypeScene item={item} {...common}/>;
    case 'NUMBER': return <Drift item={item} p={p}><NumberScene item={item} photos={photos} {...common}/></Drift>;
    case 'STACK': return <Drift item={item} p={p}><StackScene item={item} photos={photos} {...common}/></Drift>;
    case 'WIDGET': return <Drift item={item} p={p}><WidgetScene item={item} photos={photos} {...common}/></Drift>;
    case 'MORPH': return <Drift item={item} p={p}><MorphScene item={item} photos={photos} {...common}/></Drift>;
    case 'BRIDGE': return <BridgeScene item={item} photos={photos} {...common}/>;
    case 'QUOTE': return <QuoteScene item={item} {...common}/>;
    case 'CLIP': return <ClipScene item={item} {...common}/>;
    case 'GRAPHIC': return <GraphicScene item={item} {...common}/>;
    default: return null;
  }
}

/**
 * Picture scenes that are not fly-overs (numbers, stacks, widgets, morphs) drift the whole time —
 * a steady push of tune.cutDrift across the scene with a slight lateral glide — so no frame freezes while it is read.
 */
const Drift: React.FC<{item: FilmItem; p: FilmProps; children: React.ReactNode}> = ({item, p, children}) => {
  const f = useCurrentFrame(), tune = tuneOf(p, item), u = clamp01(f / Math.max(1, item.frames - 1)), dir = (item.from / Math.max(1, item.frames)) % 2 < 1 ? 1 : -1;
  return <AbsoluteFill style={{transform: `translateX(${(dir * p.width * 0.012 * u).toFixed(2)}px) scale(${(1 + tune.cutDrift * u).toFixed(4)})`}}>{children}</AbsoluteFill>;
};
/** The caption of a cut-out shot: the same bottom band and timing as a fly-over's caption (no letterbox in the recipe). */
function cutoutCaption(shot: FilmShot, p: FilmProps, f: number, first: boolean, last: boolean, tout: ItemTransition): React.ReactNode {
  if (!shot.caption) return null;
  const {fps, style} = p, tune = tuneOf(p, shot), d = shot.frames, tin = defaultIn(shot, style), bars = barsOf(p, tune);
  const start = (first ? Math.round(0.2 * fps) : transitionFrames(tin, fps, tune.transitionScale)) + Math.round(tune.captionIn * fps), end = d - (last ? 0 : transitionFrames(tout, fps, tune.transitionScale)) - Math.round(tune.captionOut * fps);
  return <CaptionBlock p={p} shot={shot} f={f} start={start} end={end} place={captionPlaceOf(p, shot, tune)} bars={bars} accent={accentOf(style, tune)} tune={tune} rigWin={{cx: 0}} cw={0}/>;
}
