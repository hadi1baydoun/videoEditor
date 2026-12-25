/**
 * The CUT-OUT shot. The hero card is the crop of its own element
 * box, shown big (60-80 % of the frame width) on its own 3D depth plane, sharp and at full brightness; 1-2 sibling crops float
 * on mid planes beside it; the full screenshot is only a soft, blurred far background (≥ 60 % of its own brightness). Cropping is not masking: a
 * losing figure next to the card is simply not part of any crop. The camera never stops: the hero drifts (scale +4-8 % across
 * the shot, a slow turn), the siblings and the background move against it (parallax) — also while the caption is read.
 * Inside the hero, its own elements come alive: counters roll up to the screen's exact value, a traced chart line is drawn in
 * light, smaller elements glow one after another.
 */
import React from 'react';
import {AbsoluteFill, Img, useCurrentFrame} from 'remotion';
import {Backdrop, StageLift} from './look.js';
import {FootageLayer} from './common.js';
import {chartHeadAt, clamp01, easeOutCubic, lerp} from './rig.js';
import {accentOf, formatCount, hexA, lookOf, parseCount, pulseAt, tuneOf, UI_FONT, urlOf} from './shared.js';
import {defaultIn, transit} from './transitions.js';
import {cutoutLayout, type Placed} from './cutout.js';
import {LivingWidget} from './widgets/index.js';
import {BarEdge, ChartComet, CountInPlace, RevealCover, RowsReveal, StatusPulse, beatLength, type LivePlane} from './living.js';
import type {Box, FilmPhoto, FilmPop, FilmProps, FilmShot, ItemTransition} from './types.js';

/**
 * Thin light streams flowing along curved paths from the screen's edges into the hero — each a short
 * bright dash with a soft trail, staggered, in the brand colour; they arrive while the hero lands and keep flowing slowly.
 */
export const LightStreams: React.FC<{W: number; H: number; to: {x: number; y: number}; f: number; fps: number; color: string; glow: number; seed: number}> = ({W, H, to, f, fps, color, glow, seed}) => {
  const n = 6, rnd = (k: number) => {const v = Math.sin((seed + 1) * 12.9898 + k * 78.233) * 43758.5453; return v - Math.floor(v);};
  return <svg width={W} height={H} style={{position: 'absolute', inset: 0, mixBlendMode: 'screen', pointerEvents: 'none', overflow: 'visible'}}>
    {Array.from({length: n}, (_, k) => {
      const side = k % 4, sx = side === 0 ? 0 : side === 1 ? W : rnd(k) * W, sy = side === 2 ? 0 : side === 3 ? H : rnd(k + 9) * H;
      const c1x = lerp(0.35 + rnd(k + 3) * 0.3, sx, to.x), c1y = lerp(0.1 + rnd(k + 5) * 0.3, sy, to.y) + (rnd(k + 7) - 0.5) * H * 0.3;
      const d = `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${c1x.toFixed(1)} ${c1y.toFixed(1)} ${to.x.toFixed(1)} ${to.y.toFixed(1)}`, len = Math.hypot(to.x - sx, to.y - sy) * 1.15;
      const period = (1.6 + rnd(k + 11) * 0.9) * fps, phase = ((f + rnd(k + 13) * period) % period) / period, dash = len * 0.16;
      return <g key={k}>
        <path d={d} fill="none" stroke={color} strokeWidth={W * 0.0012} opacity={0.12 * glow}/>
        <path d={d} fill="none" stroke={color} strokeWidth={W * 0.0022} strokeLinecap="round" strokeDasharray={`${dash.toFixed(1)} ${len.toFixed(1)}`} strokeDashoffset={(-phase * len).toFixed(1)} opacity={0.75 * glow} style={{filter: `drop-shadow(0 0 ${W * 0.004}px ${color})`}}/>
      </g>;})}
  </svg>;
};
const inside = (q: Box, b: Box) => {const ix = Math.max(0, Math.min(q.x + q.w, b.x + b.w) - Math.max(q.x, b.x)), iy = Math.max(0, Math.min(q.y + q.h, b.y + b.h) - Math.max(q.y, b.y)); return ix * iy >= 0.6 * q.w * q.h;};

/**
 * A crop of the picture drawn at a placement (frame px), with the pops that live inside it (photo-plane coordinates).
 * The crop follows the element's own corner radius and carries exactly ONE frame, on the
 * crop's own edge (the old inner top light line read as a second, offset box); a hero made sharper first draws its own
 * copy of exactly its box.
 */
const Crop: React.FC<{photo: FilmPhoto; at: Placed; src: string; dark: boolean; accent: string; W: number; hero: boolean; exposure: number; radius?: number; asset?: string | null; heroGain?: number; children?: React.ReactNode}> = ({photo, at, src, dark, accent, W, hero, exposure, radius, asset, heroGain = 1, children}) => {
  const px = W / 1920, k = at.k, b = at.box, r = Math.min(at.w, at.h) * Math.min(0.5, Math.max(0.01, radius ?? 0.035));
  // The hero is never dimmer than its screenshot (≥ 1 × its own pixels), then × the scene's hero light (heroGain).
  const filter = `brightness(${(hero ? Math.max(1, (dark ? 1.22 : 1.03) * exposure) * heroGain : (dark ? 1.1 : 1.03) * exposure).toFixed(3)}) contrast(1.04)`;
  // No accent frame on a crop — its own edge and a real soft shadow only.
  return <div style={{position: 'absolute', left: 0, top: 0, width: at.w, height: at.h, borderRadius: r, overflow: 'hidden',
    boxShadow: hero ? `0 ${34 * px}px ${80 * px}px rgba(0,0,0,.55), 0 0 ${46 * px}px ${hexA(accent, 0.32)}` : `0 ${18 * px}px ${40 * px}px rgba(0,0,0,.5)`}}>
    <div style={{position: 'absolute', left: -b.x * photo.width * k, top: -b.y * photo.height * k, width: photo.width * k, height: photo.height * k}}>
      {asset ? <Img src={asset} style={{position: 'absolute', left: b.x * photo.width * k, top: b.y * photo.height * k, width: b.w * photo.width * k, height: b.h * photo.height * k, maxWidth: 'none', filter}}/>
        : <Img src={src} style={{position: 'absolute', inset: 0, width: '100%', height: '100%', maxWidth: 'none', filter}}/>}
      {children}
    </div>
  </div>;
};

/**
 * The living parts of the hero (photo px × k inside the crop) — Round 11 (LIVING DATA): counters count IN PLACE on a plate of
 * their own uniform colour, charts / bars / rings reveal their real pixels (comet head, glowing edge), smaller elements get a
 * soft light sweep or a pulse — no outline strokes. When nothing inside the hero lives, the hero's own text rows reveal row by
 * row. Everything starts when the hero lands (0.45 s).
 */
const Alive: React.FC<{pops: FilmPop[]; photo: FilmPhoto; k: number; f: number; d: number; fps: number; accent: string; W: number; counters: boolean; countFrom: number; countSeconds: number; hero: Box; src: string; live?: NonNullable<FilmShot['cutout']>['live']; beats?: number[]; at: number; delay?: number}> = ({pops: all, photo, k, f, d, fps, accent, W, counters, countFrom, countSeconds, hero, src, live, beats, at, delay = 0}) => {
  // A highlight that IS the hero card (≥ 80 % of the crop) adds no second element inside it.
  const pops = all.filter(q => q.kind === 'COUNT' || q.kind === 'CHART' || q.kind === 'BAR' || q.ring || q.w * q.h < 0.8 * hero.w * hero.h);
  const cw = photo.width * k, ch = photo.height * k, start = Math.min(Math.round((0.45 + delay) * fps), Math.max(0, d - Math.round(1.2 * fps))), c: LivePlane = {cw, ch, src, f, fps, W, accent, beats, at};
  const lives = pops.some(q => q.widget || (q.kind === 'COUNT' && counters) || q.kind === 'CHART' || q.kind === 'BAR' || q.ring);
  const hx = hero.x * cw, hy = hero.y * ch, hw = hero.w * cw, hh = hero.h * ch;
  return <>
    {!lives && live && <div style={{position: 'absolute', left: hx, top: hy, width: hw, height: hh, overflow: 'hidden'}}><RowsReveal pop={{...hero, kind: 'CARD', label: null, bg: live.bg, uniform: live.uniform, rows: live.rows}} c={c} age={f - start} w={hw} h={hh} x={hx} y={hy}/></div>}
    {pops.map((q, i) => {
      const x = q.x * cw, y = q.y * ch, w = q.w * cw, h = q.h * ch, s0 = start + i * Math.round(0.35 * fps), age = f - s0;
      // A living widget re-creates the element exactly over it.
      if (q.widget) return age < 0 ? null : <div key={i} style={{position: 'absolute', left: x, top: y, width: w, height: h}}><LivingWidget spec={q.widget} w={w} h={h} x={x} y={y} cw={cw} ch={ch} src={src} age={age} f={f} fps={fps} W={W} accent={accent} countFrom={countFrom} countSeconds={countSeconds} beatLen={beatLength(c, s0)}/></div>;
      if (q.kind === 'COUNT' && counters && q.value) return <div key={i} style={{position: 'absolute', left: x, top: y, width: w, height: h}}><CountInPlace pop={q} w={w} h={h} age={age} fps={fps} from={countFrom} seconds={countSeconds} accent={accent}/></div>;
      if (q.kind === 'CHART' || q.kind === 'BAR' || q.ring) {
        const prog = q.kind === 'CHART' && !q.ring ? clamp01((f - s0) / Math.max(1, d * 0.62)) : easeOutCubic(clamp01((f - s0) / Math.max(1, beatLength(c, s0))));
        return <React.Fragment key={i}><RevealCover pop={q} c={c} progress={prog}/>{q.kind === 'CHART' ? <ChartComet pop={q} c={c} progress={prog} glow={1}/> : <BarEdge pop={q} c={c} progress={prog} glow={1}/>}</React.Fragment>;
      }
      // One focus at a time (each leaves before the next arrives): a soft light sweep across the element, or a soft pulse
      // behind a number / badge — never a box or an outline over its text.
      const slot = Math.max(Math.round(0.9 * fps), Math.round((d - start) / Math.max(1, pops.length))), own = f - start - i * slot;
      if (own < 0 || own > slot) return null;
      if ((q.value && /\d/.test(q.value)) || q.statusPulse) return <div key={i} style={{position: 'absolute', left: x, top: y, width: w, height: h}}><StatusPulse w={w} h={h} f={f} fps={fps} accent={accent}/></div>;
      const sw = lerp(clamp01(own / (0.8 * fps)), -30, 130);
      return <div key={i} style={{position: 'absolute', left: x, top: y, width: w, height: h, overflow: 'hidden', borderRadius: Math.min(w, h) * (q.radius ?? 0.08), mixBlendMode: 'screen', pointerEvents: 'none',
        background: `linear-gradient(112deg, transparent ${sw - 14}%, rgba(255,255,255,.18) ${sw}%, ${hexA(accent, 0.1)} ${sw + 4}%, transparent ${sw + 14}%)`}}/>;
    })}
  </>;
};

export const CutoutShot: React.FC<{shot: FilmShot; photo: FilmPhoto; p: FilmProps; index: number; at: number; first: boolean; last: boolean; tout: ItemTransition; caption: (f: number) => React.ReactNode}> = ({shot, photo, p, index, at, first, last, tout, caption}) => {
  const f = useCurrentFrame(), {width: W, height: H, style, fps} = p, tune = tuneOf(p, shot), look = lookOf(style, tune), accent = accentOf(style, tune), d = shot.frames, c = shot.cutout!;
  const lay = cutoutLayout(W, H, photo.width, photo.height, c, !!shot.caption), side = c.side ?? (index % 2 ? -1 : 1), u = clamp01(f / Math.max(1, d - 1)), dark = photo.luma < 60;
  const tr = transit({tin: defaultIn(shot, style), tout, f, d, W, fps, first, last, scale: tune.transitionScale, dir: 'OUT'}), music = pulseAt(p, at + f);
  const src = photo.rawUrl || photo.url, drift = tune.cutDrift;
  // The hero rises out of depth in 0.45 s, then never stops: a steady push (scale), a slow turn and a lateral glide.
  const e = easeOutCubic(clamp01(f / (0.45 * fps))), e0 = e, heroScale = (0.86 + 0.14 * e) * (1 + drift * u), turn = side * (lerp(e, -9, 3) - 6 * u), tilt = lerp(e, 7, 2.5) - 2 * u, glide = -side * W * 0.022 * u;
  const counters = !!style.counters && tune.counters !== 'OFF' || tune.counters === 'ON';
  const heroPops = (shot.pops ?? []).filter(q => inside(q, c.hero));
  const sheen = lerp(clamp01((f - 0.35 * fps) / (0.9 * fps)), -40, 140);
  const bgKind = tune.background !== 'AUTO' ? tune.background : style.background ?? 'NEBULA';
  return <AbsoluteFill style={tr}>
    {style.brand ? <Backdrop kind={bgKind === 'WORLD_STAGE' ? 'NEBULA' : bgKind} brand={style.brand} f={at + f} W={W} H={H} fps={fps} total={p.frames} tune={tune}/> : <>
      <AbsoluteFill style={{background: `radial-gradient(ellipse at 50% 45%, ${look.haze} 0%, ${look.bg} 72%)`}}/>
      <StageLift brand={{primary: accent, background: look.bg, backgroundTo: look.haze, nebula: [look.bg, look.haze, accent], text: '#ffffff'}} amount={tune.backdropLift ?? 0.75}/></>}
    {/* The real screen is a full-frame tilted 3D plane (pitch 18-24°, a slow orbit that never stops)
        filling more than the frame — never small chips on an empty gradient. Depth of field: the plane is soft and a little
        darker so the sharp hero reads with strong contrast. With a hybrid AI plate (image-to-video of this very screenshot),
        the plate moves behind instead; every readable text and number still comes from the engine's sharp layer on top. */}
    {shot.aiPlate ? <AbsoluteFill style={{filter: `blur(${(W * 0.0015).toFixed(2)}px) saturate(1.05)`}}><FootageLayer p={p} id={shot.aiPlate} tune={{...tune, footageBlend: 1}} accent={accent}/></AbsoluteFill>
      : <AbsoluteFill style={{perspective: W * 1.1, perspectiveOrigin: '50% 38%', overflow: 'hidden'}}>
        {(() => {const pw = W * 1.18, ph = Math.max(H * 1.05, pw * photo.height / Math.max(1, photo.width)), pitch = lerp(u, 24, 18), orbit = side * lerp(u, 14, 5);
          return <div style={{position: 'absolute', left: (W - pw) / 2, top: (H - ph) / 2 + H * 0.04, width: pw, height: ph, overflow: 'hidden', transformOrigin: '50% 45%',
            transform: `rotateX(${pitch.toFixed(3)}deg) rotateY(${orbit.toFixed(3)}deg) rotateZ(${(-side * 1.5).toFixed(3)}deg) scale(${(1.02 + 0.07 * u).toFixed(4)})`}}>
            {/* The plane shows only the part of the screen clear of losing panels (c.plane). */}
            {(() => {const R0 = c.plane ?? {x: 0, y: 0, w: 1, h: 1}, s0 = Math.max(pw / (R0.w * photo.width), ph / (R0.h * photo.height)), rw = R0.w * photo.width * s0, rh = R0.h * photo.height * s0;
              return <div style={{position: 'absolute', left: (pw - rw) / 2, top: (ph - rh) / 2, width: rw, height: rh, overflow: 'hidden', borderRadius: W * 0.006, boxShadow: `0 0 0 1px ${hexA(accent, 0.35)}, 0 0 ${W * 0.05}px ${hexA(accent, 0.18)}`}}>
                <Img src={photo.url} style={{position: 'absolute', left: -R0.x * photo.width * s0, top: -R0.y * photo.height * s0, width: photo.width * s0, height: photo.height * s0, maxWidth: 'none', filter: `blur(${(W * 0.0024).toFixed(2)}px) brightness(${Math.max(1, tune.exposure * (tune.planeLight ?? 1)).toFixed(3)}) saturate(1.08)`}}/>
              </div>;})()}
            {/* The lifted card's own spot on the plane reads as the soft shadow it left. */}
            {(() => {const R0 = c.plane ?? {x: 0, y: 0, w: 1, h: 1}, sc = Math.max(pw / (R0.w * photo.width), ph / (R0.h * photo.height)), ox = (pw - R0.w * photo.width * sc) / 2 - R0.x * photo.width * sc, oy = (ph - R0.h * photo.height * sc) / 2 - R0.y * photo.height * sc, b = c.hero, e = Math.min(b.w * photo.width, b.h * photo.height) * sc * 0.12;
              return <div style={{position: 'absolute', left: ox + b.x * photo.width * sc, top: oy + b.y * photo.height * sc, width: b.w * photo.width * sc, height: b.h * photo.height * sc, borderRadius: e, background: 'rgba(2,4,10,.45)', filter: `blur(${e.toFixed(1)}px)`, opacity: Math.min(1, 0.2 + e0)}}/>;})()}
          </div>;})()}
      </AbsoluteFill>}
    <LightStreams W={W} H={H} to={{x: lay.hero.x + lay.hero.w / 2, y: lay.hero.y + lay.hero.h / 2}} f={f} fps={fps} color={accent} glow={0.7 + 0.5 * music} seed={index}/>
    {/* Soft brand light right behind the hero card. */}
    <AbsoluteFill style={{mixBlendMode: 'screen', background: `radial-gradient(ellipse 52% 48% at ${((lay.hero.x + lay.hero.w / 2) / W * 100).toFixed(1)}% ${((lay.hero.y + lay.hero.h / 2) / H * 100).toFixed(1)}%, ${hexA(accent, 0.2 * (0.8 + 0.4 * music))} 0%, transparent 72%)`}}/>
    <AbsoluteFill style={{perspective: W * 1.2}}>
      {lay.sibs.map((s, i) => {const a = easeOutCubic(clamp01((f - 0.12 * fps) / (0.5 * fps))), dir = s.x + s.w / 2 < W / 2 ? -1 : 1;
        return <div key={i} style={{position: 'absolute', left: s.x, top: s.y, width: s.w, height: s.h, opacity: a, transformStyle: 'preserve-3d',
          transform: `translateX(${(side * W * 0.04 * u + dir * (1 - a) * W * 0.05).toFixed(2)}px) translateZ(${(-W * 0.06).toFixed(1)}px) rotateY(${(-dir * 10).toFixed(2)}deg) scale(${(1 + 0.04 * u).toFixed(4)})`}}>
          <Crop photo={photo} at={s} src={src} dark={dark} accent={accent} W={W} hero={false} exposure={tune.exposure * (photo.gain ?? 1)}/>
        </div>;})}
      <div style={{position: 'absolute', left: lay.hero.x, top: lay.hero.y, width: lay.hero.w, height: lay.hero.h, transformStyle: 'preserve-3d', transformOrigin: '50% 50%',
        transform: `translateX(${glide.toFixed(2)}px) translateY(${((1 - e) * H * 0.05).toFixed(2)}px) rotateX(${tilt.toFixed(3)}deg) rotateY(${turn.toFixed(3)}deg) scale(${heroScale.toFixed(4)})`, opacity: Math.min(1, 0.2 + e),
        // A soft glow pulse on the hero (with the music), so the key element reads as the light source of the shot.
        filter: `drop-shadow(0 0 ${(W * (0.012 + 0.01 * music)).toFixed(1)}px ${hexA(accent, 0.45 + 0.25 * music)})`}}>
        <Crop photo={photo} at={lay.hero} src={src} dark={dark} accent={accent} W={W} hero exposure={tune.exposure * (photo.gain ?? 1)} heroGain={tune.heroGain ?? 1} radius={c.radius} asset={c.heroAsset ? urlOf(p, c.heroAsset) || null : null}>
          <Alive pops={heroPops} photo={photo} k={lay.hero.k} f={f} d={d} fps={fps} accent={accent} W={W} counters={counters} countFrom={tune.countFrom} countSeconds={tune.countSeconds} hero={c.hero} src={src} live={c.live} beats={p.beats} at={at} delay={tune.liveDelay}/>
        </Crop>
        {/* One light sweep across the card as it lands (gone before the reading part). */}
        {sheen > -40 && sheen < 140 && <div style={{position: 'absolute', inset: 0, overflow: 'hidden', borderRadius: Math.min(lay.hero.w, lay.hero.h) * Math.min(0.5, Math.max(0.01, c.radius ?? 0.035)), mixBlendMode: 'screen', pointerEvents: 'none',
          background: `linear-gradient(112deg, transparent ${sheen - 12}%, rgba(255,255,255,.14) ${sheen}%, ${hexA(accent, 0.1)} ${sheen + 4}%, transparent ${sheen + 14}%)`}}/>}
      </div>
    </AbsoluteFill>
    {caption(f)}
  </AbsoluteFill>;
};
