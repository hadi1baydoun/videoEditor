/**
 * The film's order and cuts (shared by the server, the scene editor's live preview and cut-downs). Text cards never
 * dissolve over a picture: trailers and promos cut hard on the beat (the camera flies through the words); calm films dip to
 * the void and back. Scenes of the same screen or story stage glide; others take the scene's own transition, else the
 * archetype's. Each cut lands on a strong beat when one is near — never inside an element's reading time. A short music
 * break can precede the title (silence before the drop). All lengths are seconds × fps from the tune.
 */
import {SHAPE_RULES, type Tune} from './catalog.js';
import {transitionFrames} from './transitions.js';
import {norm, readingSeconds, sameWords} from './rules.js';
import {ARCHETYPE, shotTransition, type Archetype, type FilmCard, type FilmItem, type Purpose, type Transition} from './types.js';

export interface AssembleInput {
  purpose: Purpose; fps: number; tune: Tune; scenes: FilmItem[]; arch: Archetype | null; beats: number[]; transition: Transition;
  title: string; tagline: string | null; intro: string | null; cta: string | null; destination: string | null;
  shape?: string | null; hook?: string | null; logo?: string | null; sting?: string | null; disclosure?: string | null; titleStyle?: string | null; button?: FilmItem | null; loop?: boolean;
  /** The end card's fine print (e.g. backtest / paper results, not financial advice): on the call to action, else the title. */ finePrint?: string | null;
  /** The music's strong hits (seconds, film time): the title is LOCKED onto the nearest one (the shot before it is
   * lengthened or shortened by up to 1.5 s, never under 1.2 s). */ titleHits?: number[];
  /** Brand clips behind the hook / the title and call to action (asset ids, reused from the brand library). */ cardFootage?: {intro?: string | null; logo?: string | null} | null;
}
export interface Assembled {items: FilmItem[]; hits: number[]; hitKinds: Array<string | null>; frames: number; beats: number[]; musicBreak: {at: number; frames: number} | null}

export function assemble(a: AssembleInput): Assembled {
  const {fps, tune, purpose} = a, s = (sec: number) => Math.max(1, Math.round(sec * fps));
  const card = (text: string | null, sub: string | null, style: FilmCard['style'], sec: number, extra: Partial<FilmCard> = {}): FilmItem[] => text ? [{kind: 'CARD', id: style.toLowerCase(), from: 0, frames: s(sec), text, sub, style, ...extra}] : [];
  const rule = a.shape ? SHAPE_RULES[a.shape] : null, scenes = a.scenes.map(x => ({...x}));
  // Two text cards never play back to back with the same words, and the ending never repeats the opening
  // line. An opening TYPE scene (first two items) replaces the auto intro card; a tagline / CTA equal to an opening line goes.
  // The ending is last shot → TITLE (logo) → CTA, each exactly once — a type scene or a card inside the
  // scenes that repeats the title or the call to action goes, and the button beat keeps its press without repeating them.
  const repeatsEnd = (x: FilmItem) => (x.kind === 'TYPE' && (sameWords(x.lines.join(' '), a.cta) || norm(x.lines.join(' ')) === norm(a.title))) || x.kind === 'CARD';
  for (let i = scenes.length - 1; i >= 2; i--) if (repeatsEnd(scenes[i])) scenes.splice(i, 1);
  const openingType = scenes.slice(0, 2).find(x => x.kind === 'TYPE') as Extract<FilmItem, {kind: 'TYPE'}> | undefined;
  const opening = new Set([openingType ? norm(openingType.lines.join(' ')) : '', ...(openingType ? openingType.lines.map(norm) : []), norm(a.intro)].filter(Boolean));
  const tagline = a.tagline && !opening.has(norm(a.tagline)) ? a.tagline : null, cta = a.cta && !opening.has(norm(a.cta)) && norm(a.cta) !== norm(a.title) ? a.cta : null;
  const join = (...t: Array<string | null | undefined>) => t.filter(Boolean).join(' · ') || null;
  const bg = a.cardFootage?.logo ? {footage: a.cardFootage.logo} : {};
  const title = card(a.title, tagline, 'TITLE', tune.titleSeconds, {logo: a.logo ?? null, sting: a.sting ?? null, textStyle: a.titleStyle ?? undefined, disclosure: join(a.disclosure, cta ? null : a.finePrint), ...bg});
  const ctaCard = card(cta, a.destination, 'CTA', tune.ctaSeconds, {...(a.finePrint ? {disclosure: a.finePrint} : {}), ...bg}), introCard = (rule && !rule.intro) || openingType ? [] : card(a.intro, null, 'INTRO', tune.introSeconds);
  const button = a.button ? [{...a.button} as FilmItem & {word?: string | null}] : [];
  for (const b of button) if (b.word && (sameWords(b.word, cta) || sameWords(b.word, a.title))) b.word = null;
  // A brand ending: the name with its line (and logo sting), the button beat when the shape has one, then ONE call to action.
  let order: FilmItem[];
  if (a.hook === 'TITLE_FIRST') order = [...scenes.slice(0, 1), ...title, ...scenes.slice(1), ...button, ...ctaCard];
  else if (purpose === 'TRAILER') order = [...scenes.slice(0, 1), ...introCard, ...scenes.slice(1), ...title, ...button, ...ctaCard];
  else if (purpose === 'PRODUCT') order = [...title, ...scenes, ...button, ...ctaCard];
  else if (purpose === 'MOTIVATION') order = [...card(a.intro, null, 'INTRO', tune.introSeconds + 0.3), ...scenes, ...card(a.title, a.tagline, 'TITLE', tune.titleSeconds + 1.6, {logo: a.logo ?? null, sting: a.sting ?? null})];
  else order = [...scenes.slice(0, 1), ...title, ...scenes.slice(1), ...button, ...ctaCard];
  order = order.map(i => ({...i}));
  // The brand's intro clip moves behind the opening type hook.
  if (a.cardFootage?.intro && order[0]?.kind === 'TYPE') (order[0] as Extract<FilmItem, {kind: 'TYPE'}>).footage = a.cardFootage.intro;
  // Accelerating cuts toward the climax (shapes that ask for it): only text scenes get shorter, never a reading hold.
  // Never below the line's reading time.
  if (rule?.accelerate) {const n = order.length; order.forEach((item, i) => {if (item.kind === 'TYPE') item.frames = Math.max(s(0.8), s(readingSeconds(item.lines.join(' ')) + 0.45), Math.min(item.frames, Math.round(item.frames * (1 - 0.3 * i / Math.max(1, n - 1)))));});}
  const textCut = purpose === 'TRAILER' || purpose === 'PROMO' ? 'CUT' : 'DIP', A = a.arch ? ARCHETYPE[a.arch] : null, textual = (x: FilmItem) => x.kind === 'CARD' || x.kind === 'TYPE' || x.kind === 'QUOTE';
  order.forEach((item, i) => {
    if (!i) {delete item.tin; if (purpose === 'TRAILER' && item.kind === 'SHOT') item.emerge = true; return;}
    const prev = order[i - 1];
    if (item.kind === 'CARD' || prev.kind === 'CARD') {item.tin = textCut; return;}
    if (item.tin) {item.tin = item.kind === 'SHOT' ? shotTransition(item.tin) : item.tin; return;}
    if (textual(item) || textual(prev)) {item.tin = purpose === 'TRAILER' || purpose === 'PROMO' ? 'CUT' : 'GLIDE'; return;}
    // Scenes that belong together (the same page, or the same story stage) glide into each other; a new stage gets the style's cut.
    const same = item.kind === 'SHOT' && prev.kind === 'SHOT' && (prev.photoId === item.photoId || (!!item.stage && prev.stage === item.stage));
    item.tin = same ? 'GLIDE' : shotTransition(A ? A.transition : a.transition);
  });
  // Consecutive items overlap by their transition's length (none at a hard cut); each cut lands on a strong beat when one is near.
  const beatF = a.beats.map(b => b * fps), hits: number[] = [], hitKinds: Array<string | null> = [];
  let at = 0;
  order.forEach((item, i) => {
    const next = order[i + 1], hard = !transitionFrames(next?.tin, fps, tune.transitionScale), ov = i ? transitionFrames(item.tin, fps, tune.transitionScale) : 0, half = next ? transitionFrames(next.tin, fps, tune.transitionScale) / 2 : 0;
    item.from = Math.max(0, at - (i ? ov : 0));
    let end = item.from + item.frames; const want = hard ? end : end - half, near = beatF.reduce((best, b) => Math.abs(b - want) < Math.abs(best - want) ? b : best, Infinity);
    // A beat may move a cut a little, never into an element's reading time (at most 4 frames earlier for shots with elements).
    if (next && Number.isFinite(near) && Math.abs(near - want) <= s(hard ? 0.25 : 0.4)) {const snapped = Math.round(hard ? near : near + half), read = item.kind === 'SHOT' && item.pops.length > 0 || item.kind === 'NUMBER' || item.kind === 'TYPE';
      if (snapped - item.from >= Math.min(s(1.2), item.frames * 0.75) && (!read || snapped >= end - Math.round(fps * 0.13))) end = snapped;}
    // The cut into the title lands exactly on the nearest strong hit within ±1.5 s.
    if (next?.kind === 'CARD' && next.style === 'TITLE' && a.titleHits?.length) {const tf = hard ? end : end - half, hit = a.titleHits.map(h => Math.round(h * fps)).reduce((best, h) => Math.abs(h - tf) < Math.abs(best - tf) ? h : best, Infinity);
      if (Number.isFinite(hit) && Math.abs(hit - tf) <= s(1.5) && (hard ? hit : hit + half) - item.from >= s(1.2)) end = hard ? hit : hit + half;}
    item.frames = end - item.from; at = end;
    if (i) {hits.push(item.from + Math.round(ov / 2)); hitKinds.push(item.tin ?? null);}
  });
  // Silence before the drop: the music breaks for tune.musicBreak seconds right before the title lands (trailers / promos).
  const ti = order.findIndex(x => x.kind === 'CARD' && x.style === 'TITLE');
  const musicBreak = tune.musicBreak > 0.05 && ti > 0 && (purpose === 'TRAILER' || purpose === 'PROMO' || a.shape === 'TEASER') ? {at: Math.max(0, order[ti].from - s(tune.musicBreak)), frames: s(tune.musicBreak)} : null;
  return {items: order, hits, hitKinds, frames: at + (a.loop ? s(0.5) : 0), beats: beatF.map(Math.round), musicBreak};
}
