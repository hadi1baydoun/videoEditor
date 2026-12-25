import {MissingScene} from '../scenes/scene.js';
import React from 'react';
import {AbsoluteFill, Audio, Freeze, Img, Sequence, useCurrentFrame} from 'remotion';
import type {CompositionProps} from './types.js';
import {coveringFrames} from '../timeline/frames.js';
import {MeasuredText, SourceLayer, enterProgress, exitStyle, motionOf, primaryOf, type EnterKind} from './layers.js';
import {activeEffects, clipViewport, isClipVisible} from './visual-state.js';
import {GraphicLayer} from './graphics.js';
import {STYLE, fade} from './style.js';
import {isInternalName} from '../photofilm/rules.js';

/** Shared by the video and fresh audio-only pass; sequence offsets cannot drift. */
export const FactoryAudio: React.FC<CompositionProps> = ({plan, audioTracks = [], assetUrls, clips = [], effects = [], sourceAudio, sfxAssets = {}}) => {
  // The recordings' own sound (owner choice, frozen per version): each normal-speed clip plays its recording's audio in
  // place; sped-up clips and holds stay silent. Under narration it is lowered while a narration caption is on screen.
  const speech = effects.filter(e => e.caption).map(e => [e.startFrame, e.endFrame] as const);
  const level = (frame: number) => sourceAudio === 'FULL' ? 0.7 : speech.some(([a, b]) => frame >= a - 6 && frame < b + 6) ? 0.16 : 0.55;
  return <>{audioTracks.map(audio => <Sequence key={`${audio.assetId}-${audio.startFrame}`} from={audio.startFrame} durationInFrames={coveringFrames(audio.durationUs, plan.fps)}><Audio src={assetUrls[audio.assetId]} /></Sequence>)}
    {sourceAudio && clips.filter(c => c.kind === 'VIDEO' && Math.abs(c.rate - 1) < 0.01 && assetUrls[c.assetId]).map(c => <Sequence key={`source-${c.clipId}`} from={c.outputStartFrame} durationInFrames={c.outputEndFrame - c.outputStartFrame}><Audio src={assetUrls[c.assetId]} trimBefore={Math.round(c.inUs / 1e6 * plan.fps)} trimAfter={Math.round(c.outUs / 1e6 * plan.fps)} volume={f => level(c.outputStartFrame + f)} /></Sequence>)}
    {/* Sound-effects track: each audio.sfx plays its sound at its frame with its own loudness. */}
    {effects.filter(e => e.operation.op === 'audio.sfx' && sfxAssets[(e.operation.params as {sound: string}).sound] && assetUrls[sfxAssets[(e.operation.params as {sound: string}).sound]]).map(e => {const p = e.operation.params as {sound: string; gainDb: number}; return <Sequence key={`sfx-${e.operation.id}`} from={e.startFrame} durationInFrames={Math.max(1, e.endFrame - e.startFrame)}><Audio src={assetUrls[sfxAssets[p.sound]]} volume={Math.pow(10, p.gainDb / 20)} /></Sequence>;})}</>;
};

/** Shown automatically on sped-up footage so viewers know time is compressed. */
export const SpeedBadge: React.FC<{rate: number; top: number; accent?: string}> = ({rate, top, accent = STYLE.accent}) => <div data-speed-badge={rate} style={{position: 'absolute', right: STYLE.safeX, top, padding: '4px 11px', borderRadius: 999, background: STYLE.panel, border: `1px solid ${STYLE.panelBorder}`, color: STYLE.ink, fontSize: 15, fontWeight: 600, fontFamily: STYLE.font, boxShadow: STYLE.shadow}}><span style={{color: accent}}>▶▶</span>{` ${Number.isInteger(rate) ? rate : rate.toFixed(1)}×`}</div>;

type Box = {x: number; y: number; w: number; h: number};
/**
 * Every text is adjustable (tune) — size, text/panel/key-word colours, corner radius, weight,
 * alignment, enter and exit animation (FADE, RISE, SLIDE, POP, TYPE, BLUR, NONE), animation length, word-by-word on/off and
 * opacity. Without tune a text renders exactly in its design's standard look.
 */
type TextTune = {size?: number; textColor?: string; background?: string; color?: string; weight?: number; align?: string; enter?: string; exit?: string; animMs?: number; wordByWord?: boolean; radius?: number; opacity?: number};
const TextCtx = React.createContext<{still?: boolean; typeP?: number}>({});
function motionStyle(kind: string, p: number): React.CSSProperties {
  const e = 1 - Math.pow(1 - Math.max(0, Math.min(1, p)), 3), back = 1 + 2.7 * Math.pow(p - 1, 3) + 1.7 * Math.pow(p - 1, 2);
  if (kind === 'NONE' || kind === 'TYPE') return {};
  if (kind === 'RISE') return {opacity: e, transform: `translateY(${((1 - e) * 18).toFixed(2)}px)`};
  if (kind === 'SLIDE') return {opacity: e, transform: `translateX(${((1 - e) * -60).toFixed(2)}px)`};
  if (kind === 'POP') return {opacity: Math.min(1, e * 1.5), transform: `scale(${(0.8 + 0.2 * back).toFixed(4)})`};
  if (kind === 'BLUR') return {opacity: e, filter: `blur(${((1 - e) * 10).toFixed(2)}px)`};
  return {opacity: e};
}
const TextFx: React.FC<{effect: {operation: {id: string; params: unknown}; startFrame: number; endFrame: number}; frame: number; at?: {x: number; y: number}; size?: {w: number; h: number}; width?: number; height?: number; children: React.ReactNode}> = ({effect, frame, at, size, width = 1280, height = 720, children}) => {
  const t = ((effect.operation.params as {tune?: TextTune}).tune ?? {});
  if (!Object.keys(t).length) return <>{children}</>;
  const id = effect.operation.id.replace(/[^A-Za-z0-9_-]/g, ''), dur = Math.max(1, Math.round((t.animMs ?? 330) / 1000 * 30));
  const inP = Math.min(1, (frame - effect.startFrame + 1) / dur), outP = Math.min(1, (effect.endFrame - frame) / dur);
  const phase = inP < 1 ? {kind: t.enter ?? 'FADE', p: inP} : outP < 1 ? {kind: t.exit ?? t.enter ?? 'FADE', p: outP} : null, m = phase ? motionStyle(phase.kind, phase.p) : {};
  const typeP = t.enter === 'TYPE' ? Math.min(1, (frame - effect.startFrame) / Math.max(dur, 24)) : undefined;
  const origin = at && size ? `${at.x + size.w / 2 < width / 3 ? 'left' : at.x + size.w / 2 > 2 * width / 3 ? 'right' : 'center'} ${at.y + size.h / 2 > height / 2 ? 'bottom' : 'top'}` : 'center';
  const panel = `${t.background ? `background:${t.background} !important;backdrop-filter:none !important;` : ''}${t.radius != null ? `border-radius:${t.radius}px !important;` : ''}${t.textColor ? `color:${t.textColor} !important;` : ''}${t.weight ? `font-weight:${t.weight} !important;` : ''}${t.align ? `text-align:${t.align.toLowerCase()} !important;` : ''}${t.size && t.size !== 1 ? `scale:${t.size};transform-origin:${origin};` : ''}`;
  const css = `${panel ? `[data-tx="${id}"] [data-panel]{${panel}}` : ''}${t.textColor ? `[data-tx="${id}"] [data-panel] *:not([data-key]){color:inherit !important;}` : ''}${t.color ? `[data-tx="${id}"] [data-key]{color:${t.color} !important;}` : ''}`;
  return <div data-tx={id} style={{position: 'absolute', inset: 0, opacity: (t.opacity ?? 1) * (m.opacity as number ?? 1), transform: m.transform, filter: m.filter, transformOrigin: origin}}>{css && <style>{css}</style>}<TextCtx.Provider value={{still: t.wordByWord === false, typeP}}>{children}</TextCtx.Provider></div>;
};
/** Key words marked with *asterisks* are drawn in the accent colour; words appear one by one. */
const Words: React.FC<{text: string; frame: number; start: number; accent: string; stagger?: number; keyStyle?: React.CSSProperties}> = ({text, frame, start, accent, stagger = 2, keyStyle}) => {
  const ctx = React.useContext(TextCtx);
  let key = false, index = 0;
  if (ctx.typeP !== undefined || ctx.still) {
    // Typewriter (enter TYPE) or the whole text at once (wordByWord false): no per-word entrance.
    const parts = text.split(/(\*\*?[^*]+\*\*?)/g).filter(Boolean).map(part => ({part: part.replace(/^\*+|\*+$/g, ''), marked: /^\*.*\*$/.test(part)})), total = parts.reduce((n, p) => n + p.part.length, 0);
    let left = ctx.typeP !== undefined ? Math.floor(total * ctx.typeP) : total;
    return <>{parts.map(({part, marked}, i) => {const shown = part.slice(0, Math.max(0, left)); left -= part.length; return <span key={i} {...(marked ? {'data-key': ''} : {})} style={marked ? {color: accent, fontWeight: 700, ...keyStyle} : undefined}>{shown}</span>;})}</>;
  }
  const parts = text.split(/(\*\*?[^*]+\*\*?)/g).filter(Boolean).flatMap(part => {const marked = /^\*.*\*$/.test(part); return part.replace(/^\*+|\*+$/g, '').split(/(\s+)/).filter(Boolean).map(word => ({word, marked}));});
  return <>{parts.map(({word, marked}, i) => {
    if (/^\s+$/.test(word)) return <span key={i}>{word}</span>;
    const local = frame - start - (index++) * stagger, p = Math.max(0, Math.min(1, local / 7)), eased = 1 - Math.pow(1 - p, 3); key = key || marked;
    return <span key={i} {...(marked ? {'data-key': ''} : {})} style={{display: 'inline-block', opacity: eased, transform: `translateY(${((1 - eased) * 0.45).toFixed(3)}em)`, ...(marked ? {color: accent, fontWeight: 700, ...keyStyle} : {})}}>{word}</span>;
  })}</>;
};
const plainText = (text: string) => text.replace(/\*+/g, '');
/** One design dresses every text of the video the same way (title, step labels, captions, end
 * card). LOWER_THIRD is the older name of GLASS; HERO/CORNER only shape the title. */
export const DESIGNS = ['GLASS', 'SUBTITLE', 'KEYWORD', 'NOTE', 'BOLD', 'MINIMAL', 'TECH'] as const;
type Design = typeof DESIGNS[number];
const designOf = (look: unknown): Design | null => typeof look !== 'string' ? null : look === 'LOWER_THIRD' ? 'GLASS' : (DESIGNS as readonly string[]).includes(look) ? look as Design : null;
const MONO = '"Cascadia Code", "Consolas", ui-monospace, monospace';
function skin(design: Design | null, accent: string): {panel: React.CSSProperties; ink: string; key: string; bare?: boolean; mono?: boolean} {
  const glass = {background: STYLE.panel, backdropFilter: 'blur(10px)', border: `1px solid ${STYLE.panelBorder}`, boxShadow: STYLE.shadow, borderRadius: STYLE.radius};
  if (design === 'NOTE') return {panel: {background: '#fdfaf2', borderRadius: 10, boxShadow: '0 8px 22px rgba(0,0,0,.35)'}, ink: '#17202b', key: '#0d7a68'};
  if (design === 'BOLD') return {panel: {background: accent, borderRadius: 6, boxShadow: '0 10px 26px rgba(0,0,0,.35)'}, ink: '#0b1520', key: '#ffffff'};
  if (design === 'MINIMAL' || design === 'SUBTITLE') return {panel: {background: 'transparent', textShadow: '0 2px 3px rgba(0,0,0,.8), 0 0 14px rgba(0,0,0,.55)'}, ink: '#ffffff', key: accent, bare: true};
  if (design === 'TECH') return {panel: {background: 'rgba(6,12,20,.92)', border: `1px solid ${accent}`, boxShadow: `0 0 0 1px ${accent}33, 0 0 24px ${accent}44`, borderRadius: 4}, ink: '#e8fbff', key: accent, mono: true};
  return {panel: glass, ink: STYLE.ink, key: accent};
}
/** KEYWORD look: the *marked* term (else the first three words) is the headline, the rest explains it. */
const keywordParts = (text: string): string[] => {const m = /\*+([^*]+)\*+/.exec(text); if (m) {const rest = plainText(text.replace(m[0], '')).replace(/^[\s:—–-]+/, '').trim(); return [m[1].trim(), ...(rest ? [rest] : [])];} const words = plainText(text).split(/\s+/); return [words.slice(0, 3).join(' '), ...(words.length > 3 ? [words.slice(3).join(' ')] : [])];};
const hits = (a: Box, b: Box, margin = 14) => a.x - margin < b.x + b.w && b.x - margin < a.x + a.w && a.y - margin < b.y + b.h && b.y - margin < a.y + a.h;
/** Caption/label size estimate (Arial, composition pixels): width follows the text up to maxWidth, lines wrap. */
const textBox = (text: string, fontSize: number, maxWidth: number, padX: number, padY: number) => {const perLine = Math.max(8, Math.floor((maxWidth - 2 * padX - 6) / (fontSize * 0.52))), lines = Math.max(1, Math.ceil(text.length / perLine)), w = Math.min(maxWidth, Math.ceil(Math.min(text.length, perLine) * fontSize * 0.52) + 2 * padX + 10); return {w, h: Math.ceil(lines * fontSize * 1.22 + 2 * padY + 2)};};

export const FactoryComposition: React.FC<CompositionProps> = ({plan, map, assetUrls, assetSizes, clips, effects: allEffects = [], transitions = [], privacyPolicies = [], audioTracks = [], playbackMaps = {}, brand, contentRegions = {}, cleanup = {}, generatedScenes = {}}) => {
  // File names and internal ids are never drawn as titles, captions or labels (in every render).
  const effects = React.useMemo(() => allEffects.map(e => e.text && isInternalName(e.text) ? {...e, text: ''} : e), [allEffects]);
  const frame = useCurrentFrame();
  const active = activeEffects(effects, frame);
  // A title shows only while a text.title operation is active; the plan title is metadata, never a permanent header.
  const title = active.find(e => e.operation.op === 'text.title')?.text ?? null;
  const fixture = plan.evidenceClass === 'TEST_FIXTURE';
  const timelineClips = clips ?? map.map((segment, index) => ({...segment, clipId: `segment-${index}`, sourceSha256: '', kind: 'VIDEO' as const, exactRate: {num: String(segment.rate), den: '1'}, operationIds: []}));
  const visibleClips = timelineClips.filter(clip => isClipVisible(clip, frame));
  // A jump to non-continuous footage without a planned transition fades in briefly so viewers keep their place.
  const ordered = [...timelineClips].sort((x, y) => x.outputStartFrame - y.outputStartFrame);
  // A jump within the same recording (same page layout) is a clean cut — a blend
  // there shows a ghosted double image; only a change to another recording gets the short blend.
  const jumpIn = new Set(ordered.filter((clip, index) => index > 0 && !transitions.some(t => t.beforeClipId === clip.clipId) && ordered[index - 1].assetId !== clip.assetId).map(clip => clip.clipId));
  // Picture-to-picture transitions: while a scene comes in (its own transition or the short jump-cut blend), the previous
  // scene's last frame stays underneath, so nothing ever fades through black.
  const jumpFrames = Math.round(plan.fps / 5);
  const underlays = visibleClips.flatMap(clip => {
    const planned = enterProgress(clip, frame, plan.fps), local = frame - clip.outputStartFrame;
    const t: {kind: EnterKind; p: number} | null = planned ?? (jumpIn.has(clip.clipId) && local >= 0 && local < jumpFrames ? {kind: 'FADE', p: (local + 1) / (jumpFrames + 1)} : null);
    const prev = t ? ordered.find(c => c.outputEndFrame >= clip.outputStartFrame - 1 && c.outputEndFrame <= clip.outputStartFrame + 1 && c.clipId !== clip.clipId) : undefined;
    return t && prev ? [{prev, ...t}] : [];
  });
  // No burned-in playback-speed badge unless the motion look asks for one (pacingConfig.hideSpeedBadges).
  const motion = motionOf(plan), speed = motion.pacingConfig.hideSpeedBadges ? undefined : visibleClips.find(clip => clip.kind !== 'HOLD' && clip.rate >= 1.5)?.rate;
  const accent = primaryOf(motion, brand), chapters = effects.filter(e => e.operation.op === 'text.chapter').sort((x, y) => x.startFrame - y.startFrame);
  const titleEffect = active.find(e => e.operation.op === 'text.title'), closing = active.find(e => e.operation.op === 'text.cta');
  const corner = fixture || brand ? 250 : 0;
  // Owner review #13: text panels never cover the control being explained. The focused element (an active highlight or
  // callout, else a zoom's area) is mapped through the current camera to output pixels; each text panel takes the first
  // clear place among its candidates.
  // Click targets and arrows count as the explained control too, a popped-out card is
  // kept clear at its lifted size, and the brand logo is never covered.
  const lift = motion.spotlightConfig.enableZPopout ? motion.spotlightConfig.popScale : 1;
  const focus: Box[] = active.filter(e => ['visual.highlight', 'visual.callout', 'visual.zoom', 'visual.click', 'visual.arrow'].includes(e.operation.op)).flatMap(e => {
    const p = e.operation.params as {assetId?: string; rect?: Box}; if (!p.assetId || !p.rect) return [];
    const clip = visibleClips.find(c => c.assetId === p.assetId); if (!clip) return [];
    const v = clipViewport(clip.assetId, assetSizes[clip.assetId] ?? {width: plan.width, height: plan.height}, frame, plan.width, plan.height, effects, contentRegions[clip.assetId]);
    const k = e.operation.op === 'visual.highlight' ? lift : 1, r0 = {x: v.box.x + v.sourceBox.x + p.rect.x * v.sourceBox.width, y: v.box.y + v.sourceBox.y + p.rect.y * v.sourceBox.height, w: p.rect.w * v.sourceBox.width, h: p.rect.h * v.sourceBox.height};
    const r = {x: r0.x - r0.w * (k - 1) / 2, y: r0.y - r0.h * (k - 1) / 2, w: r0.w * k, h: r0.h * k};
    // A zoom's whole area is context, not a control: only its centre third must stay clear.
    return e.operation.op === 'visual.zoom' ? [{x: plan.width / 3, y: plan.height / 3, w: plan.width / 3, h: plan.height / 3}] : [r];
  });
  if (brand) focus.push({x: plan.width - STYLE.safeX - 220, y: STYLE.safeY, w: 220, h: (fixture ? 46 : 0) + 40});
  const place = (size: {w: number; h: number}, candidates: Array<{x: number; y: number}>, taken: Box[] = []) => candidates.map(c => ({...c, ...size})).find(b => !focus.some(f => hits(b, f)) && !taken.some(t => hits(b, t, 6))) ?? {...candidates[0], ...size};
  const W = plan.width, H = plan.height, top = STYLE.safeY, badgeTop = fixture || brand ? 110 : STYLE.safeY;
  const lowerThirds = active.filter(e => e.operation.op === 'text.lower_third');
  const lookOf = (effect: typeof active[number]): Design => designOf((effect.operation.params as {look?: string}).look) ?? 'GLASS';
  const placedAt = (effect: typeof active[number], size: {w: number; h: number}) => {const p = (effect.operation.params as {place?: {x: number; y: number}}).place; return p ? {x: Math.max(0, Math.min(W - size.w, p.x * W)), y: Math.max(0, Math.min(H - size.h, p.y * H)), ...size} : null;};
  const captionBoxes = lowerThirds.map(effect => {const box = captionBox(effect), own = placedAt(effect, box.size); return own ? {...box, at: own} : box;});
  function captionBox(effect: typeof active[number]) {
    const text = effect.text ?? '', look = lookOf(effect), plain = plainText(text);
    if (look === 'SUBTITLE') {const size = textBox(plain, 26, 900, 12, 6); return {effect, text, look, size, at: place(size, [{x: (W - size.w) / 2, y: H - STYLE.safeY - size.h - 6}, {x: (W - size.w) / 2, y: top + 70}])};}
    if (look === 'KEYWORD') {const [head, ...rest] = keywordParts(text), size = {w: Math.max(textBox(head, 34, 640, 22, 0).w, textBox(rest.join(' '), 19, 640, 22, 0).w), h: 34 * 1.15 + (rest.length ? textBox(rest.join(' '), 19, 640, 22, 0).h : 0) + 28}; return {effect, text, look, size, at: place(size, [{x: STYLE.safeX, y: H - STYLE.safeY - size.h}, {x: W - STYLE.safeX - size.w, y: H - STYLE.safeY - size.h}, {x: STYLE.safeX, y: top + 64}])};}
    if (look === 'NOTE') {const size = textBox(plain, 19, 360, 16, 10), f = focus[0]; const near = f ? [{x: f.x + f.w + 22, y: f.y + f.h / 2 - size.h / 2}, {x: f.x - size.w - 22, y: f.y + f.h / 2 - size.h / 2}, {x: f.x + f.w / 2 - size.w / 2, y: f.y + f.h + 22}, {x: f.x + f.w / 2 - size.w / 2, y: f.y - size.h - 22}].filter(c => c.x >= STYLE.safeX && c.y >= top && c.x + size.w <= W - STYLE.safeX && c.y + size.h <= H - STYLE.safeY) : []; return {effect, text, look, size, at: place(size, [...near, {x: STYLE.safeX, y: H - STYLE.safeY - size.h}, {x: W - STYLE.safeX - size.w, y: H - STYLE.safeY - size.h}])};}
    const size = textBox(plain, 22, 680, 20, 12); return {effect, text, look, size, at: place(size, [{x: STYLE.safeX, y: H - STYLE.safeY - size.h}, {x: W - STYLE.safeX - size.w, y: H - STYLE.safeY - size.h}, {x: W - STYLE.safeX - size.w, y: badgeTop + 40}, {x: STYLE.safeX, y: top + 64}])};
  }
  const topCard = (key: string, opacity: number, children: React.ReactNode, size: {w: number; h: number}, panel?: React.CSSProperties, own?: {x: number; y: number} | null) => {
    // Top cards never sit on the recording's own brand logo (top-left of most apps):
    // top-centre first, then top-right (left of the profile icons), then top-left below the header bar.
    const at = own ?? place(size, [{x: (W - size.w) / 2, y: top}, {x: W - STYLE.safeX - corner - size.w, y: top}, {x: Math.max(STYLE.safeX, 240), y: top + 64}, {x: STYLE.safeX, y: H - STYLE.safeY - size.h - 8}], captionBoxes.map(c => c.at));
    return <div key={key} data-panel style={{position: 'absolute', left: at.x, top: at.y, width: size.w, opacity, transform: `translateY(${(1 - opacity) * -6}px)`, background: STYLE.panel, border: `1px solid ${STYLE.panelBorder}`, boxShadow: STYLE.shadow, borderRadius: STYLE.radius, boxSizing: 'border-box', ...panel}}>{children}</div>;
  };
  const backdrop = motion.brandColors?.background ?? brand?.background ?? '#101b29';
  return <AbsoluteFill style={{width: plan.width, height: plan.height, backgroundColor: backdrop, color: motion.brandColors?.text ?? brand?.text ?? STYLE.ink, fontFamily: brand?.fontFamily??STYLE.font, overflow: 'hidden'}}>
    {/* A tilted 2.5D plane floats over a soft branded stage instead of a flat colour. */}
    {motion.cameraConfig.enable3DTilt && <AbsoluteFill style={{background: `radial-gradient(ellipse at 30% 20%, ${accent.slice(0, 7)}33 0%, transparent 55%), radial-gradient(ellipse at 80% 90%, ${(motion.brandColors?.secondary ?? accent).slice(0, 7)}26 0%, transparent 60%), ${backdrop}`}} />}
    {underlays.map(({prev, kind, p}) => <AbsoluteFill key={`under-${prev.clipId}`} style={exitStyle(kind, p)}><Freeze frame={Math.max(prev.outputStartFrame, prev.outputEndFrame - 1)}><SourceLayer clip={prev} frame={Math.max(prev.outputStartFrame, prev.outputEndFrame - 1)} plan={plan} src={assetUrls[prev.assetId]} size={assetSizes[prev.assetId] ?? {width: plan.width, height: plan.height}} effects={effects} transitions={transitions} policies={privacyPolicies} playbackMap={playbackMaps[prev.assetId]} brand={brand} content={contentRegions[prev.assetId]} cleanup={cleanup[prev.assetId]} /></Freeze></AbsoluteFill>)}
    {visibleClips.map(clip => <SourceLayer key={clip.clipId} clip={clip} frame={frame} plan={plan} src={assetUrls[clip.assetId]} size={assetSizes[clip.assetId] ?? {width: plan.width, height: plan.height}} effects={effects} transitions={transitions} policies={privacyPolicies} playbackMap={playbackMaps[clip.assetId]} brand={brand} content={contentRegions[clip.assetId]} enterFadeFrames={!(clip as {enter?: string}).enter && jumpIn.has(clip.clipId) ? Math.round(plan.fps / 5) : 0} cleanup={cleanup[clip.assetId]} />)}
    {visibleClips.filter(c=>generatedScenes[c.assetId]?.graphic).map(c=>{const scene=generatedScenes[c.assetId];return <Sequence key={`created-${c.clipId}`} from={c.outputStartFrame} durationInFrames={c.outputEndFrame-c.outputStartFrame}><MissingScene scene={scene.plan} brand={scene.brand} logoUrl={scene.brand?.logoAssetId?assetUrls[scene.brand.logoAssetId]:undefined} width={plan.width} height={plan.height} frames={c.outputEndFrame-c.outputStartFrame}/></Sequence>;})}
    {visibleClips.filter(c=>generatedScenes[c.assetId]&&!generatedScenes[c.assetId].graphic&&generatedScenes[c.assetId].plan.method==='GENUINE_RECORDING'&&generatedScenes[c.assetId].plan.narration).map(c=><div key={`scene-caption-${c.clipId}`} style={{position:'absolute',left:'7%',right:'7%',bottom:'2%',padding:14,fontSize:26,lineHeight:1.22,textAlign:'center',background:brand?.background??'#101923'}}>{generatedScenes[c.assetId].plan.narration}</div>)}
    {active.filter(e => e.operation.op.startsWith('chart.') || e.operation.op === 'layout.metric_card').map(effect => <GraphicLayer key={effect.operation.id} effect={effect} width={plan.width} height={plan.height} animate={motion.spotlightConfig.enableRevealHooks} />)}
    <FactoryAudio plan={plan} map={map} durationInFrames={1} assetUrls={assetUrls} assetSizes={assetSizes} audioTracks={audioTracks} />
    {speed !== undefined && !closing && <SpeedBadge rate={speed} top={badgeTop} accent={accent} />}
    {/* Owner review #13: a compact opening line sized to its text, not a full-width banner. */}
    {titleEffect && <TextFx effect={titleEffect} frame={frame} width={W} height={H}>
    {title !== null && titleEffect && (() => {const d = designOf((titleEffect.operation.params as {look?: string}).look); return d === 'NOTE' || d === 'MINIMAL';})() && (() => {
      const d = designOf((titleEffect.operation.params as {look?: string}).look)!, k = skin(d, accent), size = textBox(title, 32, 680, 22, 12), box = {w: size.w, h: size.h + 6};
      return topCard('title', fade(frame, titleEffect.startFrame, titleEffect.endFrame, 10), <div style={{padding: d === 'MINIMAL' ? '6px 4px' : '12px 22px 14px', fontFamily: STYLE.displayFont, fontWeight: 750, fontSize: 32, lineHeight: 1.15, letterSpacing: -0.5, color: k.ink}}><Words text={title} frame={frame} start={titleEffect.startFrame + 3} accent={k.key} stagger={3} /></div>, box, d === 'MINIMAL' ? {...k.panel, border: 'none', boxShadow: 'none'} : k.panel, placedAt(titleEffect, box));})()}
    {title !== null && titleEffect && (() => {const look = (titleEffect.operation.params as {look?: string}).look, d = designOf(look); return look !== 'CORNER' && d !== 'NOTE' && d !== 'MINIMAL';})() && (() => {
      const d = designOf((titleEffect.operation.params as {look?: string}).look), opacity = fade(frame, titleEffect.startFrame, titleEffect.endFrame, 10), local = frame - titleEffect.startFrame, rule = Math.min(1, Math.max(0, (local - 4) / 14));
      if (d === 'BOLD' || d === 'TECH') return <AbsoluteFill key="title-hero" style={{opacity, background: `rgba(6,10,18,${0.35 * opacity})`, display: 'flex', alignItems: 'center', justifyContent: 'center'}}>
        <div data-panel style={{maxWidth: 1000, padding: '0 40px', textAlign: 'center'}}>
          {d === 'TECH' && <div style={{fontFamily: MONO, fontSize: 14, letterSpacing: 4, color: accent, marginBottom: 14, textShadow: `0 0 12px ${accent}`}}>{'> TUTORIAL'}</div>}
          <div style={{display: 'inline', fontFamily: d === 'TECH' ? STYLE.displayFont : STYLE.displayFont, fontSize: 52, fontWeight: 800, lineHeight: 1.3, letterSpacing: -0.8, color: d === 'BOLD' ? '#0b1520' : '#e8fbff', ...(d === 'BOLD' ? {background: accent, boxDecorationBreak: 'clone', WebkitBoxDecorationBreak: 'clone', padding: '2px 16px', borderRadius: 6, boxShadow: '0 12px 30px rgba(0,0,0,.4)'} : {textShadow: `0 0 18px ${accent}66`})}}><Words text={title} frame={frame} start={titleEffect.startFrame + 3} accent={d === 'BOLD' ? '#ffffff' : accent} stagger={3} /></div>
        </div></AbsoluteFill>;
      const own = (titleEffect.operation.params as {place?: {x: number; y: number}}).place;
      return <AbsoluteFill key="title-hero" style={{opacity, background: `radial-gradient(ellipse at center, rgba(6,10,18,${0.55 * opacity}) 0%, rgba(6,10,18,${0.3 * opacity}) 60%, rgba(6,10,18,${0.15 * opacity}) 100%)`, display: 'flex', alignItems: own ? 'flex-start' : 'center', justifyContent: own ? 'flex-start' : 'center', ...(own ? {paddingLeft: own.x * W, paddingTop: own.y * H} : {})}}>
        <div data-panel style={{maxWidth: 980, padding: '0 40px', textAlign: 'center', transform: `scale(${(1.03 - 0.03 * Math.min(1, local / 20)).toFixed(4)})`}}>
          <div style={{fontFamily: STYLE.displayFont, fontSize: 54, fontWeight: 750, lineHeight: 1.1, letterSpacing: -1, color: '#fff', textShadow: '0 4px 24px rgba(0,0,0,.55)'}}><Words text={title} frame={frame} start={titleEffect.startFrame + 3} accent={accent} stagger={3} /></div>
          <div style={{width: 96 * rule, height: 4, borderRadius: 2, background: accent, margin: '18px auto 0'}} />
        </div></AbsoluteFill>;})()}
    {title !== null && titleEffect && (titleEffect.operation.params as {look?: string}).look === 'CORNER' && (() => {const size = textBox(title, 26, 620, 20, 12), box = {w: size.w, h: size.h + 8}; return topCard('title', fade(frame, titleEffect.startFrame, titleEffect.endFrame), <div style={{padding: '12px 20px 14px', fontFamily: STYLE.displayFont, fontWeight: 600, fontSize: 26, lineHeight: 1.2, letterSpacing: -0.2, color: STYLE.ink}}><div style={{width: 28, height: 3, borderRadius: 2, background: accent, marginBottom: 7}} />{title}</div>, box);})()}
    </TextFx>}
    {active.filter(e => e.operation.op === 'text.chapter').map(effect => {
      // One step index feeds both the number badge and the STEP label, and a
      // "Step 3:" written into the label text itself is removed, so the two can never disagree.
      const step = chapters.findIndex(c => c.operation.id === effect.operation.id) + 1, stepLabel = `Step ${step}`, text = plainText(effect.text ?? '').replace(/^\s*step\s*\d+\s*[:.\-–—)]?\s*/i, '') || plainText(effect.text ?? ''), size = textBox(text, 24, 520, 16, 10), box = {w: size.w + 64, h: Math.max(64, size.h + 22)};
      const reveal = Math.min(1, Math.max(0, (frame - effect.startFrame) / 10)), wipe = 1 - Math.pow(1 - reveal, 3), d = designOf((effect.operation.params as {look?: string}).look), k = skin(d, accent);
      const badge = d === 'BOLD' ? {background: '#0b1520', color: accent} : d === 'NOTE' ? {background: '#0d7a68', color: '#fff'} : {background: accent, color: '#0b1520'};
      return <TextFx key={effect.operation.id} effect={effect} frame={frame} width={W} height={H}>{topCard(effect.operation.id, fade(frame, effect.startFrame, effect.endFrame), <div style={{display: 'flex', alignItems: 'center', gap: 14, padding: k.bare ? '4px 4px' : '10px 18px 10px 12px', clipPath: `inset(0 ${((1 - wipe) * 100).toFixed(2)}% 0 0)`}}>
        {!k.bare && <div style={{flex: '0 0 auto', width: 42, height: 42, borderRadius: d === 'TECH' ? 4 : 999, ...badge, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: d === 'TECH' ? MONO : STYLE.displayFont, fontSize: 22, fontWeight: 800}}>{step}</div>}
        <div><div style={{fontSize: 11, fontWeight: 700, letterSpacing: 1.8, color: d === 'BOLD' ? '#0b1520' : d === 'NOTE' ? '#0d7a68' : accent, textTransform: 'uppercase', lineHeight: 1.3, ...(k.mono ? {fontFamily: MONO} : {})}}>{stepLabel}</div><div style={{fontFamily: STYLE.displayFont, fontSize: 24, fontWeight: 700, lineHeight: 1.15, letterSpacing: -0.3, color: k.ink}}>{text}</div></div>
      </div>, box, k.bare ? {...k.panel, border: 'none', boxShadow: 'none'} : k.panel, placedAt(effect, box))}</TextFx>;})}
    {(fixture || (brand && brand.badge !== false)) && <div style={{position: 'absolute', right: STYLE.safeX, top: STYLE.safeY, width: brand && brand.badge !== false ? 220 : undefined}}>{fixture && <div style={{fontSize: 18, fontWeight: 700, color: '#f4b552', border: '1px solid currentColor', borderRadius: 6, padding: '9px 12px', background: STYLE.panel}}>TEST_FIXTURE</div>}{brand && brand.badge !== false && <div style={{display: 'flex', gap: 8, alignItems: 'center', marginTop: fixture ? 5 : 0, padding: '4px 6px', background: STYLE.panel, borderRadius: 6, borderLeft: `3px solid ${accent}`}}>{brand.logoAssetId && <Img src={assetUrls[brand.logoAssetId]} style={{width: 28, height: 28, objectFit: 'contain'}} />}<MeasuredText text={brand.wordmark} style={{flex: 1, minWidth: 0, height: 28, fontSize: 13, lineHeight: 1.05, color: brand.text}} /></div>}</div>}
    {captionBoxes.map(({effect, text, look, size, at}) => <TextFx key={effect.operation.id} effect={effect} frame={frame} at={at} size={size} width={W} height={H}>{(() => {
      const opacity = fade(frame, effect.startFrame, effect.endFrame), place = `${Math.round(at.x)},${Math.round(at.y)}`, glass = {background: STYLE.panel, backdropFilter: 'blur(10px)', border: `1px solid ${STYLE.panelBorder}`, boxShadow: STYLE.shadow};
      if (look === 'SUBTITLE') return <div key={effect.operation.id} data-caption-place={place} data-caption-look={look} data-panel style={{position: 'absolute', left: at.x, top: at.y, width: size.w, boxSizing: 'border-box', padding: '6px 12px', opacity, textAlign: 'center', fontSize: 26, fontWeight: 650, lineHeight: 1.22, color: '#fff', textShadow: '0 2px 3px rgba(0,0,0,.85), 0 0 14px rgba(0,0,0,.6)', overflowWrap: 'anywhere'}}><Words text={text} frame={frame} start={effect.startFrame} accent={accent} /></div>;
      if (look === 'KEYWORD') {const [head, ...rest] = keywordParts(text); return <div key={effect.operation.id} data-caption-place={place} data-caption-look={look} data-panel style={{position: 'absolute', left: at.x, top: at.y, width: size.w, boxSizing: 'border-box', padding: '12px 22px 14px', opacity, transform: `translateY(${(1 - opacity) * 10}px)`, ...glass, borderRadius: STYLE.radius + 2}}>
        <div style={{fontFamily: STYLE.displayFont, fontSize: 34, fontWeight: 750, lineHeight: 1.12, letterSpacing: -0.4, color: accent}}><Words text={head} frame={frame} start={effect.startFrame} accent={accent} stagger={3} /></div>
        {rest.length > 0 && <div style={{marginTop: 4, fontSize: 19, fontWeight: 500, lineHeight: 1.3, color: STYLE.ink}}><Words text={rest.join(' ')} frame={frame} start={effect.startFrame + 6} accent={accent} /></div>}</div>;}
      if (look === 'NOTE') {const pop = Math.min(1, Math.max(0, (frame - effect.startFrame) / 8)), s = 0.92 + 0.08 * (1 - Math.pow(1 - pop, 3)); return <div key={effect.operation.id} data-caption-place={place} data-caption-look={look} data-panel style={{position: 'absolute', left: at.x, top: at.y, width: size.w, boxSizing: 'border-box', padding: '9px 15px', opacity, transform: `scale(${s.toFixed(4)})`, transformOrigin: 'left center', background: '#fdfaf2', color: '#17202b', borderRadius: 10, boxShadow: '0 8px 22px rgba(0,0,0,.35)', fontSize: 19, fontWeight: 600, lineHeight: 1.28, overflowWrap: 'anywhere'}}><div style={{position: 'absolute', left: -5, top: 12, width: 10, height: 10, background: accent, borderRadius: 999}} /><Words text={text} frame={frame} start={effect.startFrame} accent={accent} keyStyle={{color: '#0d7a68'}} /></div>;}
      const k = skin(look, accent);
      return <div key={effect.operation.id} data-caption-place={place} data-caption-look={look} data-panel style={{position: 'absolute', left: at.x, top: at.y, width: size.w, boxSizing: 'border-box', padding: k.bare ? '4px 4px' : '12px 20px', opacity, transform: `translateY(${(1 - opacity) * 12}px)`, ...k.panel, fontSize: 22, fontWeight: look === 'BOLD' || k.bare ? 650 : 520, lineHeight: 1.28, color: k.ink, ...(k.mono ? {letterSpacing: 0.2} : {}), overflowWrap: 'anywhere'}}>{k.mono && <div style={{fontFamily: MONO, fontSize: 11, letterSpacing: 2, color: accent, marginBottom: 4}}>{'// NOTE'}</div>}<Words text={text} frame={frame} start={effect.startFrame} accent={k.key} /></div>;
    })()}</TextFx>)}
    {active.filter(e => e.operation.op === 'text.subtitle' && e.caption).map(effect => {
      const time = (frame - effect.startFrame) * 1e6 / plan.fps, track = effect.caption!.track, cue = track.cues.find(c => time >= c.startUs && time < c.endUs);
      return cue ? <MeasuredText key={effect.operation.id} text={cue.lines.join('\n')} style={{position: 'absolute', left: STYLE.safeX, right: STYLE.safeX, bottom: STYLE.safeY - 8, height: 88, padding: '8px 18px', background: STYLE.panel, borderRadius: STYLE.radius, fontSize: 30, lineHeight: 1.18, textAlign: 'center', whiteSpace: 'pre-line', direction: track.direction, unicodeBidi: 'isolate'}} /> : null;
    })}
    {/* HeroCTA: the end card is its own centred hero over the softened final
        screen — a large glass card (max 680 px, 40 px padding) with a glowing brand-colour border and a deep shadow, a 36 px
        headline and a 22 px sub-line — never the small caption box. An owner-placed card keeps its place. */}
    {closing && <TextFx effect={closing} frame={frame} width={W} height={H}>{(() => {
      // Fades in only: it holds at full strength to the very last frame (engine polish #1).
      const text = plainText(closing.text ?? ''), opacity = fade(frame, closing.startFrame, Number.MAX_SAFE_INTEGER, 10), local = frame - closing.startFrame, rise = 1 - Math.pow(1 - Math.min(1, local / 14), 3);
      const cut = /^(.{8,90}?[.!?:—–])\s+(.+)$/.exec(text), head = (cut ? cut[1].replace(/[:—–]$/, '') : text).trim(), sub = cut ? cut[2].trim() : '';
      const headSize = textBox(head, 36, 600, 0, 0), subSize = sub ? textBox(sub, 22, 600, 0, 0) : {w: 0, h: 0}, box = {w: Math.min(680, Math.max(headSize.w, subSize.w) + 80), h: headSize.h + (sub ? subSize.h + 14 : 0) + 80};
      const own = placedAt(closing, box), glow = motion.spotlightConfig.borderGlowIntensity, color = accent.slice(0, 7);
      return <AbsoluteFill key={closing.operation.id} style={{background: `rgba(6, 10, 18, ${(0.42 * opacity).toFixed(3)})`, backdropFilter: `blur(${(6 * opacity).toFixed(2)}px)`}}>
        <div data-panel data-hero-cta style={{position: 'absolute', left: own ? own.x : '50%', top: own ? own.y : '50%', transform: `${own ? '' : 'translate(-50%, -50%) '}translateY(${((1 - rise) * 18).toFixed(2)}px) scale(${(0.96 + 0.04 * rise).toFixed(4)})`, width: box.w, maxWidth: 680, boxSizing: 'border-box', padding: 40, opacity, textAlign: 'center', background: 'rgba(14, 18, 26, 0.72)', backdropFilter: 'blur(14px)', border: `1.5px solid ${color}`, borderRadius: 22, boxShadow: `0 30px 80px rgba(0,0,0,.55), 0 0 ${Math.round(18 + 34 * glow)}px ${color}${Math.round(Math.max(0.2, glow) * 0.6 * 255).toString(16).padStart(2, '0')}, inset 0 1px 0 rgba(255,255,255,.12)`}}>
          <div style={{fontFamily: STYLE.displayFont, fontSize: 36, fontWeight: 750, lineHeight: 1.15, letterSpacing: -0.5, color: '#ffffff'}}><Words text={head} frame={frame} start={closing.startFrame + 2} accent={accent} stagger={3} /></div>
          {sub && <div style={{marginTop: 14, fontSize: 22, fontWeight: 550, lineHeight: 1.3, color: STYLE.ink, opacity: 0.92}}><Words text={sub} frame={frame} start={closing.startFrame + 10} accent={accent} /></div>}
          <div style={{width: 64 * rise, height: 3, borderRadius: 2, background: color, margin: '20px auto 0', boxShadow: `0 0 12px ${color}`}} />
        </div>
      </AbsoluteFill>;})()}</TextFx>}
  </AbsoluteFill>;
};
