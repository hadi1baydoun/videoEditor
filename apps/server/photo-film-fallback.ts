import {z} from 'zod';
import {ARCHETYPE_MIX} from '../../packages/photofilm/catalog.js';
import type {Archetype, Box} from '../../packages/photofilm/types.js';
import {norm, paperSafe, rankNumber} from '../../packages/photofilm/rules.js';
import {conceptSchema, normalizeConcept, type Concept, type Read} from './photo-film-plan.js';
import {lenientParse} from './photo-film-lenient.js';
import type {FilmBrief} from './photo-film-media.js';
import type {StoryProfile} from './photo-film-story.js';

/**
 * When the Director's plan cannot be used even after one exact repair and a compact
 * retry, the version is planned on this PC from what is already known — the preflight's story (order, hook line, copy ideas,
 * call to action) and the media analysis (each picture's stage and step, its elements and its verified numbers). The result
 * is a normal concept that goes through the same story rules, repairs, scene build, review and checks; the film view marks it
 * "auto plan". It never invents a fact: numbers come only from the verified facts, words only from the owner's brief.
 */
export interface FallbackInput {
  pictures: Array<{elements?: Box[]; losses?: Box[]; width: number; height: number}>;
  reads: Read[]; brief: FilmBrief | null; profile: StoryProfile; arch: Archetype | null; title: string; ownerWords: string; accent: string; musicQuery: string;
}
/** The quoted lines of the owner's words (copy ideas, the hook line, the tagline…), in order. */
export const quotedLines = (text: string) => [...text.matchAll(/[“"]([^“”"\n]{2,80})[”"]/g)].map(m => m[1].trim());
/**
 * The picture order the brief states ("Hook type, then 4 Command header, 5 rule builder, 1 backtest result…" → [4, 5, 1]):
 * numbers followed by words, within the picture count, first appearance only. Empty when the brief names no order.
 */
export function briefOrder(order: string | null | undefined, count: number): number[] {
  const out: number[] = [], add = (n: number) => {if (n >= 1 && n <= count && !out.includes(n)) out.push(n);};
  // A chain of picture numbers ("4 → 5 → 1 → 2 → 3", "4 -> 5 -> 1", "4, 5, 1 then 2") is an order too.
  const chain = /\b\d{1,2}(?:\s*(?:→|->|–>|=>|>|,|\bthen\b)\s*\d{1,2}\b)+/iu.exec(order ?? '');
  if (chain) for (const d of chain[0].match(/\d{1,2}/g) ?? []) add(Number(d));
  if (out.length >= 2) return out;
  for (const m of (order ?? '').matchAll(/(?:^|[\s,;(#])(?:picture|screen|photo|image|shot)?\s*(\d{1,2})(?=\s*[-–:.)]?\s*\p{L})/giu)) add(Number(m[1]));
  return out.length >= 2 ? out : [];
}
const center = (b: Box) => ({x: b.x + b.w / 2, y: b.y + b.h / 2});
const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** A framing around an element: padded, 0.38-0.62 of the picture wide (never the whole screen), inside the picture. */
function viewAround(b: Box | null): Box {
  if (!b) return {x: 0.2, y: 0.2, w: 0.6, h: 0.6};
  const c = center(b), w = Math.min(0.62, Math.max(0.38, b.w * 1.6)), h = Math.min(0.62, Math.max(0.38, b.h * 1.8));
  return {x: Math.min(1 - w, Math.max(0, c.x - w / 2)), y: Math.min(1 - h, Math.max(0, c.y - h / 2)), w, h};
}

export function fallbackConcept(x: FallbackInput): {concept: Concept; notes: string[]} {
  const notes: string[] = [], count = x.pictures.length, readOf = (photo: number) => x.reads.find(q => q.photo === photo);
  const usable = Array.from({length: count}, (_, i) => i + 1).filter(n => readOf(n)?.use !== 'SKIP');
  // The order: the brief's picture order when it names one, else the analysis' step order.
  const stated = briefOrder(x.brief?.story.order, count).filter(n => usable.includes(n));
  const order = stated.length >= 2 ? [...stated, ...usable.filter(n => !stated.includes(n))] : [...usable].sort((a, b) => (readOf(a)?.step ?? a) - (readOf(b)?.step ?? b));
  notes.push(stated.length >= 2 ? `auto plan: the pictures in the brief's order (${order.join(', ')})` : `auto plan: the pictures in the order of the media reading (${order.join(', ')})`);
  // Words: the hook line and the copy ideas are the owner's own (quoted in the brief); nothing is invented.
  const words = `${x.brief?.story.hook ?? ''}\n${x.ownerWords}`, quotes = quotedLines(words).map(q => paperSafe(q).text).filter((q): q is string => !!q);
  const cta = x.brief?.cta ?? null, skip = new Set([norm(cta), norm(x.title)]);
  const hook = quotedLines(x.brief?.story.hook ?? '')[0] ?? quotes[0] ?? null;
  const tagline = (x.brief?.preserve ?? []).find(p => !/\d/.test(p) && p.split(/\s+/).length >= 2 && !skip.has(norm(p)) && norm(p) !== norm(hook) && !/\b(name|title|logo)\b/i.test(p)) ?? null;
  const copy = quotes.filter(q => q !== hook && !skip.has(norm(q)) && norm(q) !== norm(tagline) && !/financial advice/i.test(q));
  const cams = x.arch ? ARCHETYPE_MIX[x.arch].cameras : ['PUSH_3D', 'DOLLY_IN', 'TRUCK', 'CRANE_DOWN'];
  const shots: Array<Record<string, unknown>> = [];
  if (hook) shots.push({photo: 0, scene: 'TYPE', beat: 'HOOK', why: 'the hook line of the brief', camera: 'PUSH_3D', view: {x: 0, y: 0, w: 1, h: 1}, caption: null, claim: 'NONE', highlights: [],
    text: hook.split(/(?<=[.!?])\s+/).slice(0, 3), key: null, swap: null, stack: null, widget: null, textStyle: null, transition: null, techniques: [], footage: null, device: null, tune: null, clip: null, from: null, to: null, speed: null, follow: false});
  // The copy ideas go to the last screens (the opening screen introduces the product, the ideas carry the story after it).
  const firstCaptioned = Math.max(0, order.length - copy.length);
  order.forEach((photo, k) => {
    const read = readOf(photo), pic = x.pictures[photo - 1], els = pic.elements ?? [], losses = pic.losses ?? [];
    const clean = (i: number) => {const b = els[i - 1]; return !!b && !losses.some(l => overlaps(b, l));};
    // The hero: the element of the strongest verified number (a gain, money, a rate), else the largest clean element.
    const nums = (read?.facts.numbers ?? []).map((n, i) => ({...n, rank: rankNumber(n.value, n.label), ok: read?.facts.checked?.numbers[i] !== false})).filter(n => n.rank >= 40 && n.ok && n.element >= 1 && clean(n.element)).sort((a, b) => b.rank - a.rank);
    const largest = els.map((b, i) => ({b, i: i + 1})).filter(e => clean(e.i) && e.b.w * e.b.h >= 0.01 && e.b.w * e.b.h <= 0.35).sort((a, b) => b.b.w * b.b.h - a.b.w * a.b.h)[0];
    const heroEl = nums[0]?.element ?? largest?.i ?? 0, hero = heroEl ? els[heroEl - 1] : null;
    const highlights = heroEl ? [{element: heroEl, region: null, kind: 'CARD', label: null, value: nums[0]?.value ?? null, text: nums[0]?.label ?? null, state: nums[0] ? 'RESULT' : 'NEUTRAL', shows: nums[0] ? 'RESULT' : 'OTHER'}] : [];
    const payoff = !!read && x.profile.payoff.includes(read.stage), caption = k >= firstCaptioned ? copy[k - firstCaptioned] ?? null : null;
    shots.push({photo, scene: 'FLY', beat: k === 0 ? 'SETUP' : payoff ? 'PROOF' : 'STEP', why: read?.role?.slice(0, 150) || 'a screen of the story', camera: cams[k % cams.length], view: viewAround(hero), caption, claim: 'NONE', highlights,
      text: null, key: null, swap: null, stack: null, widget: null, textStyle: null, transition: null, techniques: [], footage: null, device: null, tune: null, clip: null, from: null, to: null, speed: null, follow: false});
    // A strong % gain on a payoff screen becomes its big NUMBER moment (verified value only).
    const pct = nums.find(n => /%/.test(n.value) && n.rank >= 100);
    if (payoff && pct && k > 0) shots.push({photo, scene: 'NUMBER', beat: 'CLIMAX', why: 'the strongest verified number', camera: 'PUSH_3D', view: viewAround(els[pct.element - 1]), caption: null, claim: 'NONE',
      highlights: [{element: pct.element, region: null, kind: 'COUNT', label: null, value: pct.value, text: pct.label, state: 'RESULT', shows: 'NUMBER'}], text: null, key: null, swap: null, stack: null, widget: null, textStyle: null, transition: null, techniques: [], footage: null, device: null, tune: null, clip: null, from: null, to: null, speed: null, follow: false});
  });
  // Owner run 2026-10-16: the auto plan had no treatment, so its concept defaulted to an empty string and the whole film failed.
  const logline = (x.brief?.goal ?? 'The story of the media, in their real order').slice(0, 200) || 'The story of the media, in their real order';
  const raw = {variants: [{treatment: {concept: logline, family: 'SMOOTH_3D', arc: '', music: (x.musicQuery || 'cinematic').slice(0, 140), signature: ''}, concept: 'Auto plan', look: x.brief?.style.look ?? 'The brief, planned on this PC', logline: (x.brief?.goal ?? 'The story of the media, in their real order').slice(0, 200),
    style: {grade: 'NEON_DARK', accent: x.accent, transition: 'FADE', letterbox: false, titleFont: 'BOLD', streaks: 'LOW', particles: 'NONE', camera: 'CALM'},
    title: x.title, tagline, intro: null, cta, shape: x.brief?.story.shape ?? 'TRAILER_5', hook: hook ? (x.brief?.story.hookId ?? 'CAPABILITY_LINE') : 'EMERGE', ending: 'TITLE_SLAM', voice: 'APPLE_RESTRAINT', textStyle: 'ARRIVE', font: null, background: 'NEBULA',
    looks: [], sound: [], techniques: [], notPlaced: [], tune: null, shots, musicQuery: x.musicQuery, pace: 'NORMAL', montage: []}]};
  const parsed = lenientParse(z1(x.profile), JSON.stringify(raw));
  if (!parsed.data) throw new Error(`the auto plan did not fit the plan form (${parsed.issues.join('; ')})`);
  notes.push(`auto plan: ${shots.length} scenes, ${copy.length ? `${Math.min(copy.length, order.length)} captions from the brief's copy ideas` : 'no captions (the brief gave no copy ideas)'}${hook ? `, hook "${hook}"` : ''}`);
  return {concept: normalizeConcept((parsed.data as {variants: unknown[]}).variants[0]), notes};
}
const z1 = (p: StoryProfile) => z.object({variants: z.array(conceptSchema(p)).min(1).max(1)}).strict();
