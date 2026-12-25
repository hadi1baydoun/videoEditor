/**
 * Look layers (§8, §9.3, §10H): backgrounds (nebula void, WORLD_STAGE floor, aurora, perspective grid, frosted glass), film
 * grain, haze and light beams, anamorphic flare, halation, vignette. Everything is tinted from the brand colours and every
 * strength comes from the tune; nothing here reacts to the music except light (never the camera).
 */
import React from 'react';
import {AbsoluteFill, random} from 'remotion';
import {noise2D, noise3D} from '@remotion/noise';
import type {Tune} from './catalog.js';
import type {Brand} from './types.js';
import {hexA, mixHex} from './shared.js';

/**
 * The deep-space void — slow drifting nebula clouds in the brand's nebula colours and fine star dust. The same field runs
 * through every shot and card (seeded once), shifting slightly against the camera for parallax.
 */
export const Nebula: React.FC<{brand: Brand; f: number; W: number; H: number; fps: number; px?: number; py?: number; total?: number}> = ({brand, f, W, H, fps, px = 0, py = 0, total = 900}) => {
  const [a, b, c] = brand.nebula, t = f / fps, breathe = 1 + 0.06 * Math.sin(t * 0.9), g = Math.min(1, Math.max(0, f / Math.max(1, total))), FW = W * 1.5, FH = H * 1.5, k = 30 / fps;
  const cloud = (cx: number, cy: number, r: number, color: string, alpha: number) => `radial-gradient(ellipse ${r}% ${r * 0.72}% at ${cx}% ${cy}%, ${hexA(color, alpha)} 0%, transparent 72%)`;
  const bg = [cloud(26 + 9 * Math.sin(t * 0.45), 32 + 6 * Math.cos(t * 0.38), 74 * breathe, a, 0.9), cloud(76 + 8 * Math.cos(t * 0.33), 64 + 7 * Math.sin(t * 0.41), 62 / breathe, b, 0.62 + 0.12 * Math.sin(t * 0.7)),
    cloud(56 + 12 * Math.sin(t * 0.27 + 1), 22 + 5 * Math.cos(t * 0.5), 44 * breathe, c, 0.3 + 0.1 * Math.sin(t * 1.1 + 2)), `linear-gradient(160deg, ${brand.backgroundTo}, ${brand.background} 62%)`].join(', ');
  return <AbsoluteFill style={{background: brand.background, overflow: 'hidden'}}>
    <div style={{position: 'absolute', left: -W * 0.25, top: -H * 0.25, width: FW, height: FH, background: bg, transform: `rotate(${(8 * g).toFixed(3)}deg) scale(${(1 + 0.18 * g).toFixed(4)})`}}>
      {Array.from({length: 110}, (_, i) => {
        const r = (q: number) => random(`nebula-${i}-${q}`), size = (0.8 + r(1) ** 3 * 2.6) * W / 1920, depth = 0.2 + r(2) * 0.8;
        const x = ((r(3) * FW - px * 0.08 * depth - f * k * 0.9 * depth * W / 1920) % FW + FW) % FW, y = ((r(4) * FH - py * 0.08 * depth + f * k * 0.25 * depth * W / 1920) % FH + FH) % FH, tw = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(f * k / (12 + r(5) * 20) + r(6) * 6));
        return <div key={i} style={{position: 'absolute', left: x, top: y, width: size, height: size, borderRadius: '50%', background: r(7) > 0.6 ? '#ffffff' : brand.primary, opacity: tw * (0.25 + depth * 0.5), boxShadow: `0 0 ${size * 3}px ${hexA(brand.primary, 0.35)}`}}/>;
      })}
    </div>
  </AbsoluteFill>;
};

/** A slow mesh / aurora gradient in the brand colours. */
export const Aurora: React.FC<{brand: Brand; f: number; fps: number}> = ({brand, f, fps}) => {
  const t = f / fps, blob = (seed: string, color: string, a: number) => {const x = 50 + 32 * noise2D(seed, t * 0.05, 0), y = 50 + 28 * noise2D(seed, 0, t * 0.05); return `radial-gradient(ellipse 60% 48% at ${x.toFixed(2)}% ${y.toFixed(2)}%, ${hexA(color, a)} 0%, transparent 70%)`;};
  return <AbsoluteFill style={{background: [blob('a', brand.primary, 0.42), blob('b', brand.nebula[1], 0.55), blob('c', brand.secondary ?? brand.nebula[2], 0.38), `linear-gradient(170deg, ${brand.backgroundTo}, ${brand.background})`].join(', ')}}/>;
};

/** A brand-tint perspective grid receding to the horizon. */
export const PerspectiveGrid: React.FC<{brand: Brand; f: number; W: number; H: number; fps: number}> = ({brand, f, W, H, fps}) => {
  const step = W * 0.06, shift = (f / fps * step * 0.4) % step;
  return <AbsoluteFill style={{background: `linear-gradient(180deg, ${brand.background} 0%, ${brand.backgroundTo} 100%)`, overflow: 'hidden', perspective: W * 0.8, perspectiveOrigin: '50% 30%'}}>
    <div style={{position: 'absolute', left: -W, width: W * 3, top: H * 0.45, height: H * 2, transform: 'rotateX(76deg)', transformOrigin: '50% 0',
      backgroundImage: `linear-gradient(${hexA(brand.primary, 0.32)} 1px, transparent 1px), linear-gradient(90deg, ${hexA(brand.primary, 0.32)} 1px, transparent 1px)`, backgroundSize: `${step}px ${step}px`, backgroundPosition: `0 ${shift}px`,
      WebkitMaskImage: 'linear-gradient(180deg, transparent 0%, #000 25%, #000 70%, transparent 100%)', maskImage: 'linear-gradient(180deg, transparent 0%, #000 25%, #000 70%, transparent 100%)'}}/>
    <AbsoluteFill style={{background: `radial-gradient(ellipse 70% 30% at 50% 45%, ${hexA(brand.primary, 0.18)} 0%, transparent 70%)`}}/>
  </AbsoluteFill>;
};

/** Frosted glass with grain ("tactile materiality"): soft brand light behind a matte pane. */
export const Frosted: React.FC<{brand: Brand; f: number; fps: number}> = ({brand, f, fps}) => <AbsoluteFill>
  <Aurora brand={brand} f={f} fps={fps}/>
  <AbsoluteFill style={{backdropFilter: 'blur(40px) saturate(1.2)', WebkitBackdropFilter: 'blur(40px) saturate(1.2)', background: 'rgba(255,255,255,0.04)'}}/>
  <Grain amount={0.35} f={f}/>
</AbsoluteFill>;

/**
 * WORLD_STAGE (§9.3): a receding obsidian floor with a faint brand-tint grid, depth fog toward the horizon, and abstract
 * domain atmosphere in the depth layers (faint candlestick silhouettes, rising data particles, light shafts). It is kept
 * very faint and away from the screen plane, so nothing in it can be read as real data.
 */
export const WorldStage: React.FC<{brand: Brand; f: number; W: number; H: number; fps: number; domain?: string | null; haze: number}> = ({brand, f, W, H, fps, domain, haze}) => {
  const t = f / fps, step = W * 0.05, trading = /trad|fin|crypto|stock|invest|market/i.test(domain ?? '');
  return <AbsoluteFill style={{background: `linear-gradient(180deg, ${brand.background} 0%, ${mixHex(brand.background, brand.primary, 0.06)} 55%, ${brand.background} 100%)`, overflow: 'hidden'}}>
    <div style={{position: 'absolute', inset: 0, perspective: W * 0.9, perspectiveOrigin: '50% 38%'}}>
      <div style={{position: 'absolute', left: -W, width: W * 3, top: H * 0.58, height: H * 1.6, transform: 'rotateX(75deg)', transformOrigin: '50% 0',
        background: `linear-gradient(180deg, ${hexA('#000000', 0.2)}, #02040a 60%)`,
        backgroundImage: `linear-gradient(${hexA(brand.primary, 0.13)} 1px, transparent 1px), linear-gradient(90deg, ${hexA(brand.primary, 0.13)} 1px, transparent 1px)`, backgroundSize: `${step}px ${step}px`,
        WebkitMaskImage: 'linear-gradient(180deg, transparent 0%, #000 18%, #000 100%)', maskImage: 'linear-gradient(180deg, transparent 0%, #000 18%, #000 100%)'}}/>
    </div>
    {/* Depth fog toward the horizon. */}
    <AbsoluteFill style={{background: `linear-gradient(180deg, transparent 40%, ${hexA(brand.backgroundTo, 0.85 * haze + 0.1)} 58%, transparent 74%)`}}/>
    {/* Abstract domain atmosphere: faint candlestick silhouettes far behind (never in a chart area, never readable as data). */}
    {trading && <div style={{position: 'absolute', left: 0, right: 0, top: H * 0.3, height: H * 0.22, opacity: 0.07, filter: `blur(${W * 0.002}px)`}}>
      {Array.from({length: 36}, (_, i) => {const r = (q: number) => random(`candle-${i}-${q}`), x = ((i / 36 * W * 1.3 - t * W * 0.01) % (W * 1.3) + W * 1.3) % (W * 1.3) - W * 0.15, h = H * (0.04 + r(1) * 0.12);
        return <div key={i} style={{position: 'absolute', left: x, bottom: H * 0.05 * r(2), width: W * 0.006, height: h, background: brand.primary, borderRadius: 2}}/>;})}
    </div>}
    {/* Rising data particles (noise drift). */}
    {Array.from({length: 40}, (_, i) => {const r = (q: number) => random(`rise-${i}-${q}`), x = r(1) * W + noise3D('px', i, 0, t * 0.1) * W * 0.03, y = ((r(2) * H - t * H * (0.02 + r(3) * 0.04)) % H + H) % H, s = (1 + r(4) * 2) * W / 1920;
      return <div key={i} style={{position: 'absolute', left: x, top: y, width: s, height: s, borderRadius: '50%', background: brand.primary, opacity: 0.12 + 0.2 * r(5)}}/>;})}
    <LightShafts brand={brand} f={f} fps={fps} amount={haze}/>
  </AbsoluteFill>;
};

/** Soft volumetric light beams from above, drifting slowly. */
export const LightShafts: React.FC<{brand: Brand; f: number; fps: number; amount: number}> = ({brand, f, fps, amount}) => {
  if (amount <= 0.01) return null;
  const t = f / fps;
  return <AbsoluteFill style={{mixBlendMode: 'screen', opacity: amount, pointerEvents: 'none'}}>
    {[0, 1, 2].map(i => <div key={i} style={{position: 'absolute', top: '-20%', left: `${18 + i * 28 + 6 * Math.sin(t * 0.2 + i)}%`, width: '14%', height: '140%', transform: `rotate(${18 - i * 6}deg)`,
      background: `linear-gradient(180deg, ${hexA(brand.primary, 0.14)}, transparent 75%)`, filter: 'blur(30px)'}}/>)}
  </AbsoluteFill>;
};

/** Haze in the void behind the plane. */
export const Haze: React.FC<{color: string; amount: number; f: number; fps: number}> = ({color, amount, f, fps}) => amount <= 0.01 ? null :
  <AbsoluteFill style={{pointerEvents: 'none', opacity: amount, background: `radial-gradient(ellipse 80% 50% at ${50 + 8 * Math.sin(f / fps * 0.15)}% 70%, ${hexA(color, 0.22)} 0%, transparent 70%)`}}/>;

/** Film grain from one pre-built noise tile (cheap: the tile is drawn once and only shifted per frame). */
const GRAIN = `url("data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="220" height="220"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 1.1 -0.2"/></filter><rect width="220" height="220" filter="url(#n)"/></svg>')}")`;
export const Grain: React.FC<{amount: number; f: number}> = ({amount, f}) => amount <= 0.01 ? null :
  <AbsoluteFill style={{pointerEvents: 'none', backgroundImage: GRAIN, backgroundPosition: `${Math.floor(random(`g${f}`) * 220)}px ${Math.floor(random(`h${f}`) * 220)}px`, opacity: amount * 0.35, mixBlendMode: 'overlay'}}/>;

/** Vignette (always graded, strength from the tune). */
export const Vignette: React.FC<{amount: number; dark: boolean}> = ({amount, dark}) => amount <= 0.01 ? null :
  <AbsoluteFill style={{background: `radial-gradient(ellipse at 50% 50%, transparent 58%, rgba(0,0,0,${(dark ? 0.5 : 0.18) * amount * 2}) 100%)`, pointerEvents: 'none'}}/>;

/** A subtle anamorphic flare: a horizontal streak of brand light through a point (light hits, transitions). */
export const Flare: React.FC<{x: number; y: number; W: number; color: string; amount: number}> = ({x, y, W, color, amount}) => amount <= 0.01 ? null : <>
  <div style={{position: 'absolute', left: x - W * 0.45, top: y - W * 0.002, width: W * 0.9, height: W * 0.004, background: `linear-gradient(90deg, transparent, ${hexA(color, 0.5 * amount)} 35%, ${hexA('#ffffff', 0.7 * amount)} 50%, ${hexA(color, 0.5 * amount)} 65%, transparent)`, filter: `blur(${W * 0.0015}px)`, mixBlendMode: 'screen', pointerEvents: 'none'}}/>
  <div style={{position: 'absolute', left: x - W * 0.03, top: y - W * 0.03, width: W * 0.06, height: W * 0.06, borderRadius: '50%', background: `radial-gradient(circle, ${hexA('#ffffff', 0.5 * amount)} 0%, ${hexA(color, 0.25 * amount)} 40%, transparent 70%)`, mixBlendMode: 'screen', pointerEvents: 'none'}}/>
</>;

/** Grey level (0-255, Rec. 709) of a #rrggbb colour. */
export const lumaOfHex = (c: string) => {const n = parseInt(c.replace('#', '').slice(0, 6), 16); return 0.2126 * (n >> 16 & 255) + 0.7152 * (n >> 8 & 255) + 0.0722 * (n & 255);};
/** A colour mixed toward `toward` just until its grey level reaches `target` (never darker; unchanged when already lighter). */
export const liftTo = (c: string, toward: string, target: number) => {const l0 = lumaOfHex(c), l1 = lumaOfHex(toward); return l0 >= target || l1 <= l0 ? c : mixHex(c, toward, Math.min(1, (target - l0) / (l1 - l0)));};
/**
 * The designed brand background is lit — a screen-blended lift of the
 * brand's own colours to a stage level (grey ≈ 34 + 46 × amount at the centre, a little darker at the edges), and a soft
 * pool of brand light behind the hero (cx, cy in % of the frame). Universal: every level comes from the brand colours and
 * the tune (backdropLift), so any brand palette reaches the same light level; text cards use the same layer, so the ending
 * keeps the light of the shots.
 */
export const StageLift: React.FC<{brand: Brand; amount: number; cx?: number; cy?: number; pool?: number}> = ({brand, amount, cx = 50, cy = 46, pool = 1}) => {
  if (amount <= 0.01) return null;
  const light = mixHex(brand.primary, '#ffffff', 0.45), base = liftTo(mixHex(brand.background, brand.primary, 0.18), light, 34 + 46 * amount), edge = liftTo(mixHex(brand.backgroundTo, brand.primary, 0.12), light, 24 + 36 * amount);
  return <>
    <AbsoluteFill style={{pointerEvents: 'none', mixBlendMode: 'screen', background: `radial-gradient(ellipse 125% 110% at 50% 45%, ${base} 0%, ${edge} 100%)`}}/>
    {pool > 0.01 && <AbsoluteFill style={{pointerEvents: 'none', mixBlendMode: 'screen', background: `radial-gradient(ellipse 58% 52% at ${cx}% ${cy}%, ${hexA(light, (0.2 + 0.32 * amount) * pool)} 0%, ${hexA(light, 0.08 * amount * pool)} 55%, transparent 82%)`}}/>}
  </>;
};
/** The background of a shot or card, chosen by the tune or the style — Round 9: always lit by the stage lift (tune.backdropLift). */
export const Backdrop: React.FC<{kind: string; brand: Brand; f: number; W: number; H: number; fps: number; total: number; px?: number; py?: number; tune: Tune; domain?: string | null}> = ({kind, brand, f, W, H, fps, total, px, py, tune, domain}) => <>
  {kind === 'WORLD_STAGE' ? <WorldStage brand={brand} f={f} W={W} H={H} fps={fps} domain={domain} haze={tune.haze}/>
  : kind === 'AURORA' ? <Aurora brand={brand} f={f} fps={fps}/>
  : kind === 'GRID' ? <PerspectiveGrid brand={brand} f={f} W={W} H={H} fps={fps}/>
  : kind === 'FROSTED' ? <Frosted brand={brand} f={f} fps={fps}/>
  : <Nebula brand={brand} f={f} W={W} H={H} fps={fps} px={px} py={py} total={total}/>}
  <StageLift brand={brand} amount={tune.backdropLift ?? 0.75}/>
</>;
