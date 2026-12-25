/**
 * Kinetic type (§1 TYPE, §10F): one component draws every text style of the catalogue — slam, staggers (letter, word, line,
 * centre-out, random), mask reveal, split line, typewriter with a caret, scramble/decode, blur in, tracking expand, kinetic
 * stack, highlight sweep, underline draw, outline-to-fill, 3D flip, wave, spring pop (≤ 6 % overshoot), word swap, gradient
 * shimmer, hero word and (on request) neon flicker without strobing.
 * Rules: ≤ 9 words on screen; ease-out entering, ease-in leaving; staggers of 30-60 ms per unit (tune); sized to fit.
 */
import React from 'react';
import {random} from 'remotion';
import {fitText} from '@remotion/layout-utils';
import {bezier, clamp01, easeInCubic, easeOutCubic, lerp} from './rig.js';
import {hexA} from './shared.js';
import {TYPE_TOKENS} from './type-tokens.js';

export type Font = {family: string; weight: number; upper: boolean; track: number; italic?: boolean};
const easeIn = easeInCubic, easeOut = easeOutCubic, soft = bezier(0.33, 0, 0.2, 1);
const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#$%&*+=<>/';

/** The largest size (px) at which the longest line fits the width, capped. */
export function fitSize(lines: string[], width: number, font: Font, max: number, min = 12) {
  let size = max;
  for (const line of lines) {if (!line.trim()) continue; try {const r = fitText({text: font.upper ? line.toUpperCase() : line, withinWidth: width, fontFamily: font.family, fontWeight: font.weight, letterSpacing: `${font.track}em`}); size = Math.min(size, r.fontSize);} catch {size = Math.min(size, width / Math.max(4, line.length * 0.62));}}
  return Math.max(min, size);
}

/** Text that arrives like a film title: wide tracking settling into place. */
export const Arrive: React.FC<{text: string; f: number; fps: number; size: number; font: Font; color: string; glow?: string; delay?: number; out?: number; shimmer?: boolean; weight?: number; maxTrack?: number}> = ({text, f, fps, size, font, color, glow, delay = 0, out, shimmer, weight, maxTrack = 0.06}) => {
  const k = fps / 30, t = soft(clamp01((f - delay) / (14 * k))), gone = out === undefined ? 1 : 1 - clamp01((f - (out - 10 * k)) / (10 * k)), sweep = lerp(clamp01((f - delay - 10 * k) / (50 * k)), -30, 130);
  return <div style={{fontFamily: font.family, fontStyle: font.italic ? 'italic' : 'normal', fontSize: size, fontWeight: weight ?? font.weight, lineHeight: 1.08, textAlign: 'center', textTransform: font.upper ? 'uppercase' : 'none',
    letterSpacing: `${Math.min(maxTrack, lerp(t, font.track + 0.3, font.track))}em`, opacity: t * gone, transform: `scale(${lerp(t, 1.05, 1)})`,
    ...(shimmer ? {backgroundImage: `linear-gradient(100deg, ${color} ${sweep - 25}%, #ffffff ${sweep}%, ${color} ${sweep + 25}%)`, WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent'} : {color}),
    textShadow: shimmer ? undefined : glow ? TYPE_TOKENS.line.shadow : undefined, overflowWrap: 'anywhere'}}>{text}</div>;
};

export interface KineticProps {lines: string[]; keyWord?: string | null; style: string; f: number; fps: number; size: number; font: Font; color: string; accent: string; out?: number; staggerMs: number; overshoot: number; align?: 'center' | 'left'; swap?: string[]; glow?: boolean;
  /** The widest letter-spacing any style may reach (em). */ maxTrack?: number}
/** Splits text into the units a style animates (letters, words or lines), keeping spaces and line breaks. */
function units(lines: string[], by: 'char' | 'word' | 'line') {
  const out: Array<{line: number; text: string; space: boolean; index: number}> = []; let i = 0;
  lines.forEach((line, li) => {
    if (by === 'line') {out.push({line: li, text: line, space: false, index: i++}); return;}
    const words = line.split(/(\s+)/).filter(Boolean);
    for (const w of words) {if (/^\s+$/.test(w)) {out.push({line: li, text: ' ', space: true, index: -1}); continue;}
      if (by === 'word') out.push({line: li, text: w, space: false, index: i++}); else for (const ch of [...w]) out.push({line: li, text: ch, space: false, index: i++});}
  });
  return {list: out, count: i};
}
const isKey = (word: string, key: string | null | undefined) => !!key && word.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase() === key.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

export const KineticText: React.FC<KineticProps> = props => {
  const {lines: raw, keyWord, style, f, fps, size, font: font0, color, accent, out, staggerMs, overshoot, align = 'center', swap, glow = true, maxTrack = 0.06} = props /* Every text style, tracking ≤ 0.06 em */, font = {...font0, track: Math.min(maxTrack, font0.track)};
  const lines = raw.map(l => font.upper ? l.toUpperCase() : l), k = fps / 30, stagger = staggerMs / 1000 * fps, dur = 12 * k;
  const leave = out === undefined ? 0 : clamp01((f - (out - 10 * k)) / (10 * k)), leaveE = easeIn(leave);
  const base: React.CSSProperties = {fontFamily: font.family, fontStyle: font.italic ? 'italic' : 'normal', fontWeight: font.weight, fontSize: size, letterSpacing: `${font.track}em`, lineHeight: 1.06, color, textAlign: align, whiteSpace: 'pre-wrap'};
  // One soft dark shadow; the key word takes the accent colour without glow. The `glow` prop only
  // matters for the neon style, which is used when the owner asks.
  const shadow = TYPE_TOKENS.line.shadow;
  const keyStyle = (w: string): React.CSSProperties => isKey(w, keyWord) ? {color: accent, textShadow: TYPE_TOKENS.key.shadow} : {};
  const wrap = (children: React.ReactNode, extra: React.CSSProperties = {}) => <div style={{...base, textShadow: shadow, opacity: 1 - leaveE, transform: `translateY(${-leaveE * size * 0.15}px)`, ...extra}}>{children}</div>;
  const lineBlocks = (render: (line: string, li: number) => React.ReactNode) => lines.map((l, li) => <div key={li} style={{display: 'block'}}>{render(l, li)}</div>);
  const wordsOf = (line: string, render: (w: string, wi: number) => React.ReactNode) => line.split(/(\s+)/).filter(Boolean).map((w, wi) => /^\s+$/.test(w) ? <span key={`s${wi}`}> </span> : <React.Fragment key={wi}>{render(w, wi)}</React.Fragment>);
  const p = (delay: number) => easeOut(clamp01((f - delay) / dur));

  switch (style) {
    case 'SLAM': {const e = easeOut(clamp01(f / (6 * k))), s = lerp(e, 1.45, 1);
      return wrap(lineBlocks(l => wordsOf(l, w => <span style={keyStyle(w)}>{w}</span>)), {transform: `scale(${s})`, opacity: Math.min(1, f / (2 * k)) * (1 - leaveE)});}
    case 'HERO_WORD': {const all = lines.join(' '), word0 = keyWord ?? all.split(/\s+/)[0] ?? '', word = word0.toUpperCase(), e = easeOut(clamp01(f / (10 * k)));
      // The rest of the line is always on
      // screen too — in white above the hero word — so the owner's whole line is read, never cut to one word.
      const rest = all.split(/\s+/).filter(w => !isKey(w, word0)).join(' ').replace(/^[\s.,;:–—-]+|[\s,;:–—-]+$/g, ''), re = easeOut(clamp01((f - 4 * k) / (10 * k)));
      return wrap(<>{/\p{L}/u.test(rest) && <div style={{display: 'block', fontSize: size * 0.72, opacity: re, transform: `translateY(${(1 - re) * size * 0.2}px)`, marginBottom: size * 0.12}}>{rest}</div>}
        <span style={{fontSize: size * 1.9, display: 'inline-block', transform: `perspective(${size * 10}px) rotateX(${(1 - e) * 40}deg) scale(${lerp(e, 1.25, 1) * (1 + 0.02 * f / fps)})`, color: accent, fontWeight: TYPE_TOKENS.hero.weight, letterSpacing: `${TYPE_TOKENS.hero.track}em`, textShadow: TYPE_TOKENS.hero.shadow}}>{word}</span></>);}
    case 'STAGGER_CHAR': case 'STAGGER_CENTER': case 'STAGGER_RANDOM': case 'WAVE': {
      const u = units(lines, 'char'), mid = (u.count - 1) / 2;
      let n = 0;
      return wrap(lineBlocks(l => wordsOf(l, w => <span style={{display: 'inline-block', ...keyStyle(w)}}>{[...w].map((ch, ci) => {
        const idx = n++, order = style === 'STAGGER_CENTER' ? Math.abs(idx - mid) : style === 'STAGGER_RANDOM' ? Math.floor(random(`ks${idx}`) * u.count) : idx, e = p(order * stagger);
        const y = style === 'WAVE' ? Math.sin(e * Math.PI) * -size * 0.25 + (1 - e) * size * 0.5 : (1 - e) * size * 0.35;
        return <span key={ci} style={{display: 'inline-block', opacity: e, transform: `translateY(${y}px)`}}>{ch}</span>;})}</span>)));}
    case 'STAGGER_WORD': case 'FLIP_3D': case 'SPRING_POP': {
      let n = 0;
      return wrap(lineBlocks(l => wordsOf(l, w => {const e = p((n++) * stagger * 2.2), sp = style === 'SPRING_POP' ? 1 + Math.min(0.06, overshoot) * Math.sin(Math.PI * e) * (1 - e) * 4 : 1;
        return <span style={{display: 'inline-block', opacity: e, transform: style === 'FLIP_3D' ? `perspective(${size * 8}px) rotateX(${(1 - e) * -90}deg)` : `translateY(${(1 - e) * size * 0.4}px) scale(${lerp(e, 0.85, 1) * sp})`, transformOrigin: '50% 100%', ...keyStyle(w)}}>{w}</span>;})));}
    case 'KINETIC_STACK': {
      return wrap(lines.map((l, li) => {const e = p(li * stagger * 5), push = lines.slice(li + 1).reduce((m, _, j) => m + p((li + 1 + j) * stagger * 5), 0);
        return <div key={li} style={{opacity: e, transform: `translateY(${(1 - e) * size * 0.9 - push * size * 0.08}px) scale(${lerp(e, 1.2, 1)})`}}>{wordsOf(l, w => <span style={keyStyle(w)}>{w}</span>)}</div>;}));}
    case 'STAGGER_LINE': case 'MASK_REVEAL': {
      return wrap(lines.map((l, li) => {const e = p(li * stagger * 4);
        return <div key={li} style={{overflow: style === 'MASK_REVEAL' ? 'hidden' : 'visible', paddingBottom: '0.08em'}}><div style={{transform: `translateY(${(1 - e) * 105}%)`, opacity: style === 'MASK_REVEAL' ? 1 : e}}>{wordsOf(l, w => <span style={keyStyle(w)}>{w}</span>)}</div></div>;}));}
    case 'SPLIT_LINE': {const e = p(0);
      return wrap(lines.map((l, li) => <div key={li} style={{position: 'relative'}}>
        <div style={{clipPath: 'inset(0 0 50% 0)', transform: `translateY(${-(1 - e) * size * 0.5}px)`}}>{wordsOf(l, w => <span style={keyStyle(w)}>{w}</span>)}</div>
        <div style={{position: 'absolute', inset: 0, clipPath: 'inset(50% 0 0 0)', transform: `translateY(${(1 - e) * size * 0.5}px)`}}>{wordsOf(l, w => <span style={keyStyle(w)}>{w}</span>)}</div>
      </div>), {opacity: Math.min(1, e * 2) * (1 - leaveE)});}
    case 'TYPEWRITER': case 'SCRAMBLE': {
      const all = lines.join('\n'), total = [...all].length, perChar = Math.max(0.6 * k, stagger * 0.9), shown = Math.floor(clamp01(f / (total * perChar + 1)) * total), caret = Math.floor(f / (8 * k)) % 2 === 0;
      let n = 0;
      return wrap(lineBlocks(l => wordsOf(l, w => <span style={keyStyle(w)}>{[...w].map((ch, ci) => {const idx = n++; const on = idx < shown + (lines.length ? 0 : 0);
        const settle = style === 'SCRAMBLE' ? clamp01((f - idx * perChar * 0.6) / (8 * k)) : on ? 1 : 0;
        return <span key={ci} style={{opacity: style === 'TYPEWRITER' ? (on ? 1 : 0) : Math.min(1, (f - idx * perChar * 0.3) / (2 * k))}}>{style === 'SCRAMBLE' && settle < 1 ? GLYPHS[Math.floor(random(`sc${idx}-${Math.floor(f / (2 * k))}`) * GLYPHS.length)] : ch}</span>;})}</span>)).concat(
        style === 'TYPEWRITER' && shown < total + 6 ? [<span key="caret" style={{display: 'inline-block', width: '0.08em', height: '1em', marginLeft: '0.06em', background: accent, opacity: caret ? 1 : 0, verticalAlign: '-0.1em'}}/>] : []));}
    case 'BLUR_IN': {const e = soft(clamp01(f / (18 * k)));
      return wrap(lineBlocks(l => wordsOf(l, w => <span style={keyStyle(w)}>{w}</span>)), {opacity: e * (1 - leaveE), transform: `translateY(${((1 - e) * size * 0.12).toFixed(2)}px)`});}
    case 'TRACKING_EXPAND': {const e = soft(clamp01(f / (30 * k)));
      return wrap(lineBlocks(l => wordsOf(l, w => <span style={keyStyle(w)}>{w}</span>)), {letterSpacing: `${Math.min(maxTrack, lerp(e, font.track - 0.04, font.track + 0.22))}em`, opacity: Math.min(1, e * 3) * (1 - leaveE)});}
    case 'OUTLINE_TO_FILL': {const e = soft(clamp01((f - 6 * k) / (20 * k)));
      return wrap(lineBlocks(l => wordsOf(l, w => <span style={{WebkitTextStroke: `${Math.max(1, size * 0.02)}px ${isKey(w, keyWord) ? accent : color}`, color: hexA(isKey(w, keyWord) ? accent : color.startsWith('#') ? color : '#ffffff', e)}}>{w}</span>)), {opacity: Math.min(1, f / (6 * k)) * (1 - leaveE)});}
    case 'HIGHLIGHT_SWEEP': case 'UNDERLINE_DRAW': {const e = soft(clamp01((f - 8 * k) / (16 * k))), a = Math.min(1, f / (6 * k));
      return wrap(lineBlocks(l => wordsOf(l, w => isKey(w, keyWord) ? <span style={{position: 'relative', display: 'inline-block'}}>
        {style === 'HIGHLIGHT_SWEEP' ? <span style={{position: 'absolute', left: '-0.08em', right: '-0.08em', top: '18%', bottom: '8%', background: hexA(accent, 0.55), transformOrigin: '0 50%', transform: `scaleX(${e})`, zIndex: 0, borderRadius: '0.08em'}}/>
          : <span style={{position: 'absolute', left: 0, right: 0, bottom: '-0.06em', height: Math.max(2, size * 0.06), background: accent, transformOrigin: '0 50%', transform: `scaleX(${e})`}}/>}
        <span style={{position: 'relative'}}>{w}</span></span> : <span>{w}</span>)), {opacity: a * (1 - leaveE)});}
    case 'GRADIENT_SHIMMER': {const sweep = lerp(clamp01(f / (60 * k)), -30, 130), a = Math.min(1, f / (8 * k));
      return wrap(lineBlocks(l => <span style={{backgroundImage: `linear-gradient(100deg, ${color} ${sweep - 25}%, ${accent} ${sweep - 8}%, #ffffff ${sweep}%, ${accent} ${sweep + 8}%, ${color} ${sweep + 25}%)`, WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent'}}>{l}</span>), {opacity: a * (1 - leaveE), textShadow: 'none'});}
    case 'WORD_SWAP': {
      const words = [keyWord ?? '', ...(swap ?? [])].filter(Boolean), slot = Math.max(12 * k, (out ?? 90) / Math.max(1, words.length)), i = Math.min(words.length - 1, Math.floor(f / slot)), e = p(i * slot);
      return wrap(lineBlocks(l => wordsOf(l, w => isKey(w, keyWord) ? <span style={{display: 'inline-block', overflow: 'hidden', verticalAlign: 'bottom'}}><span style={{display: 'inline-block', color: accent, transform: `translateY(${(1 - e) * 100}%)`}}>{font.upper ? words[i]?.toUpperCase() : words[i]}</span></span> : <span>{w}</span>)), {opacity: Math.min(1, f / (6 * k)) * (1 - leaveE)});}
    case 'NEON_FLICKER': {
      // A sign switching on: a few soft steps up to full light, never a strobe (each step ≥ 3 frames, brightness only rises).
      const steps = [0.25, 0.25, 0.5, 0.5, 0.8, 1], i = Math.min(steps.length - 1, Math.floor(f / (3 * k))), a = steps[i];
      return wrap(lineBlocks(l => wordsOf(l, w => <span style={{color: accent, textShadow: `0 0 ${size * 0.2 * a}px ${accent}, 0 0 ${size * 0.6 * a}px ${hexA(accent, 0.6 * a)}`}}>{w}</span>)), {opacity: (0.35 + 0.65 * a) * (1 - leaveE)});}
    default: // ARRIVE and anything unknown: the original title arrival.
      return <div style={{opacity: 1 - leaveE}}>{lines.map((l, li) => <Arrive key={li} text={l} f={f} fps={fps} delay={li * stagger * 4} size={size} font={font} color={color} glow={glow ? accent : undefined} maxTrack={maxTrack}/>)}</div>;
  }
};
