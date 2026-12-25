import type {Box, FilmItem, FilmNumber, FilmShot, FilmType} from '../../packages/photofilm/types.js';
import {losingFigure, norm, rankNumber, readingSeconds} from '../../packages/photofilm/rules.js';
import {resolveTune, type FilmTune, type Tune} from '../../packages/photofilm/catalog.js';
import {digitsOf, sameNumber} from '../../packages/core/ocr.js';
import {HERO_FLOOR, HERO_MIN, MAX_ENLARGED, MAX_UPSCALE, cutoutLayout, heroTextHeight} from '../../packages/photofilm/cutout.js';
import {isGroup, slices} from './photo-film-layers.js';
import {widgetFor} from '../../packages/photofilm/widget-spec.js';
import type {Read} from './photo-film-plan.js';

/**
 * The PREMIUM TRAILER RECIPE (universal: no brand or brief values in here). The Director picks the content; this
 * recipe sets the rhythm and keeps the owner's words:
 *  1. Owner copy is law: the brief's own lines (quoted, "Example:", "Copy idea:", a numbered story) are used verbatim, in order,
 *     on their beats; the Director's words fill only beats without an owner line, and cold / cautious words are left out of
 *     trailer, promo and motivational films unless the owner asked for that voice.
 *  2. Never still, cut-out cards: every screen shot becomes a cut-out of its hero card (no losing figure inside any crop).
 *  4. Big moments: the climax is a full-screen NUMBER (the top verified number), then a fast stack of the next two.
 *  6. Pacing: hook 0-8 %, build 8-40 % (3-5 fast card shots), a type beat 40-46 %, climax 46-62 %, proof 62-80 %, title 80-90 %,
 *     CTA 90-100 % of the target length — the owner's story order always wins over the template's order.
 *  7. Transitions: motion-matched (whip, zoom-through, light sweep, match-cut); never a dip to black between screens.
 */
export interface StepPicture {id: string; width: number; height: number; elements?: Box[]; losses?: Box[]; radii?: number[];
  /** Where the read numbers sit, and the charts / bars of the screen (fractions of the picture). */ numberBoxes?: Box[]; chartBoxes?: Box[]}
export interface OwnerStep {n: number; name: string; text: string; kind: 'HOOK' | 'PICTURE' | 'END'; lines: string[]; numbers: string[]; picture: number | null; climax: boolean}

const STOP = new Set(['the', 'and', 'with', 'then', 'that', 'this', 'from', 'into', 'your', 'their', 'them', 'over', 'only', 'never', 'show', 'keep', 'zoom', 'close', 'copy', 'idea', 'example', 'line', 'whole', 'screen', 'drawn', 'light', 'counting', 'lighting', 'one', 'by']);
const wordsOf = (t: string) => new Set((t.toLowerCase().match(/\p{L}{4,}/gu) ?? []).filter(w => !STOP.has(w)));
const QUOTED = /[“"]([^“”"\n]{2,90})[”"]/g;
/** Values written in a line ("+108.1%", "+$5,406", "+317.58 USDT") — at least two digits. */
export const valuesIn = (t: string) => [...t.matchAll(/[+\-−]?[$€£¥]?\d[\d,]*(?:\.\d+)?\s?%?/g)].map(m => m[0].trim()).filter(v => digitsOf(v).length >= 2);

/**
 * The owner's numbered story ("1. HOOK - … Example: "…"", "2. COMMAND - the dashboard …"): each step with its own lines (the
 * quoted words after Example / Copy idea / Line / Caption, or its only quote), its named values, its kind (a hook on black, a
 * picture step, the end card) and whether it is the climax. Empty when the brief has no numbered story.
 */
export function parseSteps(instruction: string | null | undefined): OwnerStep[] {
  const out: OwnerStep[] = [], src = instruction ?? '';
  // A step starts a line ("1. …"), or runs inline after a space / colon when the brief was flattened ("…order): 1. HOOK - …
  // 2. COMMAND - …", the step name in capitals). It ends at the next step or at the next heading ("RULES:").
  const marks = [...src.matchAll(/(?:^|\n)[ \t]*(\d{1,2})[.)][ \t]+|(?<=[\s:;])(\d{1,2})[.)][ \t]+(?=\p{Lu})/gu)];
  for (const [k, mk] of marks.entries()) {
    const start = (mk.index ?? 0) + mk[0].length, stop = k + 1 < marks.length ? marks[k + 1].index ?? src.length : src.length;
    // The step's own name ("HOOK:") starts the segment; a later capitalised "RULES:" (after a space or a stop) ends it.
    let seg = src.slice(start, stop); const heading = /[\s.]\p{Lu}[\p{Lu} ]{2,}:\s/u.exec(seg); if (heading) seg = seg.slice(0, heading.index + 1);
    const m = [mk[0], mk[1] ?? mk[2], seg.split('\n')[0]] as const;
    const n = Number(m[1]), body = m[2].trim(), head = /^([\p{Lu}0-9 &/'-]{2,40}?(?:\s*\([^)]{1,30}\))?)\s*(?:[-–—:]\s+)(.*)$/u.exec(body), name = (head?.[1] ?? '').trim(), text = (head?.[2] ?? body).trim();
    const quotes = [...text.matchAll(QUOTED)], cued = quotes.filter(q => /\b(example|copy(\s+idea)?|line|caption|say|text|tagline|title)\s*[:=]?\s*$/i.test(text.slice(Math.max(0, (q.index ?? 0) - 26), q.index)));
    const lines = (cued.length ? cued : quotes.length === 1 ? quotes : []).map(q => q[1].trim());
    const end = /\b(end|outro|close|ending|finale)\b/i.test(name) || (/\bcall to action\b|\bcta\b/i.test(text) && /\btitle|logo\b/i.test(text));
    const hook = !end && (/\b(hook|cold open|opening|intro)\b/i.test(name) || (/\b(type line|on black|title card)\b/i.test(text) && !/\b(dashboard|screen|chart|card)\b/i.test(text)));
    out.push({n, name, text, kind: end ? 'END' : hook ? 'HOOK' : 'PICTURE', lines: end ? quotes.map(q => q[1].trim()) : lines, numbers: valuesIn(text), picture: null, climax: /\bclimax\b/i.test(`${name} ${text}`)});
  }
  // A list counts as the story only when it runs 1, 2, 3… (rules lists use dashes); keep the first such run.
  const run: OwnerStep[] = []; for (const s of out) {if (s.n === run.length + 1) run.push(s); else if (run.length >= 3) break; else if (s.n === 1) run.splice(0, run.length, s);}
  return run.length >= 3 ? run : [];
}
/**
 * Which picture each picture step shows: the order the brief states when it names one picture per step; else the best match
 * (an explicit "photo N" > the step's values found in a picture's facts > the brief's required items "Photo N: …" > shared
 * words with the picture's read), each picture used once.
 */
export function mapSteps(steps: OwnerStep[], reads: Read[], count: number, order: number[], required: string[]): OwnerStep[] {
  const out = steps.map(s => ({...s})), pics = out.filter(s => s.kind === 'PICTURE');
  // The owner's own words decide first (an explicit photo number, the values, the words); a stated order (a summary written
  // by the setup step) only fills the steps the words could not place.
  const reqWords = new Map<number, Set<string>>(); for (const r of required) {const m = /\b(?:photo|picture|screen(?:shot)?|image)\s*(\d{1,2})\b/i.exec(r); if (m) reqWords.set(Number(m[1]), new Set([...(reqWords.get(Number(m[1])) ?? []), ...wordsOf(r)]));}
  const score = (s: OwnerStep, n: number) => {
    const q = reads.find(r => r.photo === n), sw = wordsOf(`${s.name} ${s.text}`); let v = 0;
    if (new RegExp(`\\b(?:photo|picture|screen(?:shot)?|image)\\s*${n}\\b`, 'i').test(s.text)) v += 100;
    if (q) {const facts = [...q.facts.numbers.map(x => digitsOf(x.value)), ...q.facts.pairs.flatMap(p => [digitsOf(p.before), digitsOf(p.after)])]; for (const val of s.numbers) if (facts.includes(digitsOf(val))) v += 20;
      const own = wordsOf([q.shows, q.role, ...q.facts.labels].join(' ')); for (const w of sw) if (own.has(w)) v += 1;}
    for (const w of reqWords.get(n) ?? []) if (sw.has(w)) v += 3;
    return v;};
  const pairs = pics.flatMap(s => Array.from({length: count}, (_, i) => ({s, n: i + 1, v: score(s, i + 1)}))).filter(p => p.v > 0).sort((a, b) => b.v - a.v), taken = new Set<number>();
  for (const p of pairs) if (p.v >= 3 && p.s.picture == null && !taken.has(p.n)) {p.s.picture = p.n; taken.add(p.n);}
  if (order.length === pics.length) pics.forEach((s, i) => {if (s.picture == null && !taken.has(order[i])) {s.picture = order[i]; taken.add(order[i]);}});
  for (const p of pairs) if (p.s.picture == null && !taken.has(p.n)) {p.s.picture = p.n; taken.add(p.n);}
  return markClimax(out, reads);
}
/** The climax: the step the owner marks "climax", else the picture step holding the strongest number. */
function markClimax(steps: OwnerStep[], reads: Read[]): OwnerStep[] {
  if (steps.some(s => s.climax)) return steps;
  const best = steps.filter(s => s.kind === 'PICTURE' && s.picture).map(s => ({s, r: Math.max(-1, ...(reads.find(q => q.photo === s.picture)?.facts.numbers ?? []).map(x => rankNumber(x.value, x.label)))})).sort((a, b) => b.r - a.r)[0];
  if (best && best.r >= 90) best.s.climax = true;
  return steps;
}
/** The end card's words from the end step: the call to action (the quote after "call to action"), the tagline, the title. */
export function endWords(step: OwnerStep | undefined): {cta: string | null; tagline: string | null; title: string | null} {
  if (!step) return {cta: null, tagline: null, title: null};
  const quotes = [...step.text.matchAll(QUOTED)], ctaQ = quotes.find(q => /\b(call to action|cta)\b[^"“]{0,24}$/i.test(step.text.slice(Math.max(0, (q.index ?? 0) - 40), q.index))) ?? (quotes.length > 1 ? quotes.at(-1) : undefined);
  const tag = quotes.find(q => q !== ctaQ), title = /\b([\p{Lu}][\p{Lu}0-9]{2,})\s+(?:title|logo|wordmark)\b/u.exec(step.text)?.[1] ?? null;
  return {cta: ctaQ?.[1].trim() ?? null, tagline: tag?.[1].trim() ?? null, title};
}

/** Cold / cautious words that do not belong in a confident trailer, promo or motivational film (unless the owner asked). */
export const COLD_WORDS = /\b(question\w*|attentive\w*|careful\w*|perspective\w*|evidence|inspect\w*|doubt\w*|cautio\w*|skeptic\w*|wary)\b/i;
/** Whether the brief asks for that cautious voice itself (then the words stay). */
export const wantsCautious = (instruction: string | null | undefined) => /\b(cautious|careful|skeptical|sceptical|attentive|thoughtful|questioning)\s+(voice|tone|copy|words)\b/i.test(instruction ?? '');
/** The film voice the recipe asks for: confident and energetic for trailers, promos and motivational films. */
export const RECIPE_VOICE = 'Confident, energetic and motivating: short active lines with a verb and a benefit (e.g. "Build it. Prove it. Run it."). Never cautious, cold or questioning.';

/** Splits a hook line into type lines at its sentence stops ("Your edge. Engineered." → ["Your edge.", "Engineered."]). */
export const typeLines = (line: string) => {const parts = line.match(/[^.!?]+[.!?]*/g)?.map(t => t.trim()).filter(Boolean) ?? [line]; return parts.length <= 3 ? parts : [line];};

/** Template proportions of the target length T (seconds). */
export const TEMPLATE = {hook: 0.08, build: 0.32, beat: 0.06, climax: 0.16, proof: 0.18, title: 0.10, cta: 0.10} as const;
/** The seconds an item with words needs: reading time + its caption fades + about two cuts. */
export const wordSeconds = (text: string | null | undefined, tune: Tune, typeScene = false) => text ? readingSeconds(text) + (typeScene ? 0 : tune.captionIn + tune.captionOut) + 0.45 : 0;
/** A card shot's length in the recipe: its share of the section, 1.6-2.8 s, never shorter than its words need. */
export const shotSeconds = (share: number, words: number) => Math.max(words, Math.min(2.8, Math.max(1.6, share)));

const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const union = (l: Box[]): Box => {const x0 = Math.min(...l.map(q => q.x)), y0 = Math.min(...l.map(q => q.y)), x1 = Math.max(...l.map(q => q.x + q.w)), y1 = Math.max(...l.map(q => q.y + q.h)); return {x: x0, y: y0, w: x1 - x0, h: y1 - y0};};
const contains = (o: Box, b: Box) => o.x <= b.x + 0.004 && o.y <= b.y + 0.004 && o.x + o.w >= b.x + b.w - 0.004 && o.y + o.h >= b.y + b.h - 0.004;
const clean = (b: Box, losses: Box[]) => !losses.some(l => overlaps(b, l));
/**
 * How much information an element carries — the read numbers inside it, a chart or
 * bars inside it, then its area. A pill, badge, toolbar, nav strip, date row, dropdown or a lone button (a thin strip, a
 * tiny chip, or a full-width bar without a number or chart) carries none and is never a hero.
 */
/**
 * The largest part of the screen around the hero that holds no losing panel — the
 * soft background plane of a cut-out shows only that part (a red BEFORE panel or a falling pair never shows, even blurred).
 * null = the whole screen is clear.
 */
export function clearPlane(hero: Box, losses: Box[]): Box | null {
  let r: Box = {x: 0, y: 0, w: 1, h: 1}; const hit = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  for (let guard = 0; guard < 12; guard++) {
    const l = losses.find(q => hit(q, r) && !hit(q, hero)); if (!l) break;
    const opts: Box[] = [{x: r.x, y: r.y, w: l.x - r.x, h: r.h}, {x: l.x + l.w, y: r.y, w: r.x + r.w - l.x - l.w, h: r.h}, {x: r.x, y: r.y, w: r.w, h: l.y - r.y}, {x: r.x, y: l.y + l.h, w: r.w, h: r.y + r.h - l.y - l.h}]
      .filter(o => o.w > 0 && o.h > 0 && o.x <= hero.x + 1e-6 && o.y <= hero.y + 1e-6 && o.x + o.w >= hero.x + hero.w - 1e-6 && o.y + o.h >= hero.y + hero.h - 1e-6);
    const best = opts.sort((a, b) => b.w * b.h - a.w * a.h)[0]; if (!best) return {x: hero.x, y: hero.y, w: hero.w, h: hero.h};
    r = best;
  }
  return r.w >= 0.999 && r.h >= 0.999 ? null : r;
}
/** A pill, value chip, toolbar strip or full-width bar (never a cut-out hero). */
export function isChip(b: Box, pic: StepPicture): boolean {const pxH = b.h * pic.height, ratio = (b.w * pic.width) / Math.max(1, pxH); return pxH < pic.height * 0.07 || b.w * b.h < 0.012 || ratio > 7 || (b.w > 0.85 && b.h < 0.14);}
export function infoValue(b: Box, pic: StepPicture): number {
  const inside = (q: Box) => q.x >= b.x - 0.004 && q.y >= b.y - 0.004 && q.x + q.w <= b.x + b.w + 0.004 && q.y + q.h <= b.y + b.h + 0.004;
  const numbers = (pic.numberBoxes ?? []).filter(inside).length, charts = (pic.chartBoxes ?? []).filter(q => inside(q) || overlaps(q, b) && q.w * q.h > b.w * b.h * 0.25).length;
  const pxW = b.w * pic.width, pxH = b.h * pic.height, ratio = pxW / Math.max(1, pxH);
  const chip = pxH < pic.height * 0.07 || b.w * b.h < 0.012 || ratio > 7, bar = b.w > 0.85 && b.h < 0.14;
  if ((chip || bar) && !charts && numbers < 2) return 0;
  return numbers * 3 + charts * 4 + Math.min(3, b.w * b.h * 20) + (ratio >= 0.8 && ratio <= 3.5 ? 1 : 0);
}
/**
 * The hero crop of a screen shot: ONE real element — never a union of several, never a widened
 * region, never a group of cards (isGroup) and never a crop that slices through a neighbour. The card that holds every
 * highlight first, then the card holding the first one, then the highlighted element itself; another card only when none
 * fits. Size: big enough to fill 45 % of the frame width within the 1.25× rule, else within the enlarged limit
 * (a sharper copy is made first, ≤ 2×), and never under 35 % — a bigger element is chosen instead. Padded by a small EVEN
 * margin (the same pixels on every side) only where the margin stays clean and slices nothing.
 */
export function heroCrop(pops: Box[], pic: StepPicture, frameW: number, maxK = 1.25, enlargedK = maxK): Box | null {
  const losses = pic.losses ?? [], els = pic.elements ?? [], first = pops[0], area = (b: Box) => b.w * b.h;
  const holdsAll = pops.length > 1 ? els.filter(o => pops.every(q => contains(o, q)) && area(o) <= 0.45).sort((a, b) => area(a) - area(b)) : [];
  const parents = first ? els.filter(o => contains(o, first) && area(o) <= 0.45 && (o.w !== first.w || o.h !== first.h)).sort((a, b) => area(a) - area(b)) : [];
  // Candidates carry information first (numbers, charts, a titled card), size second; a chip / bar is never a hero.
  const info = (b: Box) => infoValue(b, pic), meaningful = (b: Box) => info(b) > 0;
  const own = [...new Set([...holdsAll, ...parents, ...pops])].filter(meaningful), other = [...els].filter(o => area(o) <= 0.35 && meaningful(o)).sort((a, b) => info(b) - info(a) || area(b) - area(a));
  const shape = (b: Box) => {const r = (b.w * pic.width) / Math.max(1, b.h * pic.height); return r >= 0.55 && r <= 5.5 && area(b) <= 0.45;};
  const single = (b: Box) => !isGroup(b, els) && !slices(b, els);
  const reach = (b: Box, k: number, share: number) => b.w * pic.width * k >= frameW * share;
  const tiers = [(b: Box) => shape(b) && single(b) && reach(b, maxK, HERO_MIN), (b: Box) => shape(b) && single(b) && reach(b, enlargedK, HERO_MIN), (b: Box) => shape(b) && single(b) && reach(b, enlargedK, HERO_FLOOR)];
  const loose = [(b: Box) => single(b) && reach(b, enlargedK, HERO_FLOOR)];
  let pick: Box | undefined;
  for (const [list, set] of [[own, tiers], [other, tiers], [own, loose], [other, loose]] as Array<[Box[], Array<(b: Box) => boolean>]>) {for (const ok of set) {pick = list.find(b => clean(b, losses) && ok(b)); if (pick) break;} if (pick) break;}
  if (!pick) return null;
  const m = Math.max(4, Math.min(pick.w * pic.width, pick.h * pic.height) * 0.012), mx = m / Math.max(1, pic.width), my = m / Math.max(1, pic.height), base = pick;
  const padded = {x: Math.max(0, pick.x - mx), y: Math.max(0, pick.y - my), w: 0, h: 0};
  padded.w = Math.min(1, pick.x + pick.w + mx) - padded.x; padded.h = Math.min(1, pick.y + pick.h + my) - padded.y;
  return clean(padded, losses) && !slices(padded, els.filter(o => !contains(base, o) && !contains(o, base))) ? padded : pick;
}
/** The measured corner radius of the element a crop was cut from (fraction of its shorter side), when known. */
export function radiusOf(b: Box, pic: StepPicture): number | undefined {
  const els = pic.elements ?? [], iou = (a: Box, o: Box) => {const ix = Math.max(0, Math.min(a.x + a.w, o.x + o.w) - Math.max(a.x, o.x)), iy = Math.max(0, Math.min(a.y + a.h, o.y + o.h) - Math.max(a.y, o.y)), i = ix * iy; return i / Math.max(1e-9, a.w * a.h + o.w * o.h - i);};
  let best = -1, at = -1; els.forEach((o, i) => {const v = iou(o, b); if (v > best) {best = v; at = i;}});
  return best >= 0.8 && at >= 0 ? pic.radii?.[at] : undefined;
}
/** Up to two sibling crops beside the hero: clean, card-shaped, ONE element each, not part of the hero, nearest first. */
export function siblingCrops(hero: Box, candidates: Box[], pic: StepPicture): Box[] {
  const losses = pic.losses ?? [], out: Box[] = [], cx = hero.x + hero.w / 2, cy = hero.y + hero.h / 2, els = pic.elements ?? [];
  const ok = (b: Box) => {const r = (b.w * pic.width) / Math.max(1, b.h * pic.height); return clean(b, losses) && !overlaps(b, hero) && r >= 0.5 && r <= 6 && b.w * b.h >= 0.008 && b.w * b.h <= 0.25 && !isGroup(b, els) && !slices(b, els);};
  for (const b of candidates.filter(ok).sort((a, b) => Math.hypot(a.x + a.w / 2 - cx, a.y + a.h / 2 - cy) - Math.hypot(b.x + b.w / 2 - cx, b.y + b.h / 2 - cy))) {if (out.length >= 2) break; if (out.every(o => !overlaps(o, b))) out.push(b);}
  return out;
}

/** A verified number ready for a NUMBER scene: its value, label, the crop that proves it and how it was verified. */
export interface Proof {value: string; label: string | null; box: Box; rank: number; how: string; line?: {x: number; y: number; w: number; h: number}; bg?: string; fg?: string;
  /** The picture (1-based) the number was read on. */ picture?: number;
  /** The owner named this number (brief or chat) — it is the climax whatever its rank. */ owner?: boolean;
  /** The plate under the value would be invisible (its ring is uniform) — the count may run in place. */ uniform?: boolean}
export interface RecipeCtx {
  fps: number; tune: Tune; T: number; W: number; H?: number; photoIds: string[]; pictures: StepPicture[]; reads: Read[]; steps: OwnerStep[]; cautious: boolean; motivational: boolean;
  /** The climax proofs (top number first, then the stack), found and verified by the caller (OCR re-read). */ proofs: Proof[];
  /** The hero's tallest text line (fraction of the photo height), measured by the caller. */ textHeight: (photo: number, box: Box) => Promise<number | null>;
  /** The largest enlargement of a crop (layout px per source px, the drift included). */ maxK?: number;
  /** The hero's enlargement limit once a sharper copy of its crop exists (≤ 2×, drift included), and the
   * caller's maker of that copy (text-safe AI upscale kept only when the text still reads, else Lanczos + light sharpen). */
  enlargedK?: number; enlarge?: (photo: number, box: Box) => Promise<{assetId: string; how: string} | null>;
  /** An element's living-data read (uniform background, rows) and whether it is a WHOLE card (no glyph cut by its edges). */
  liveRead?: (photo: number, box: Box) => Promise<{bg: string; uniform: boolean; rows: Array<[number, number]>; whole: boolean} | null>;
}
export interface Recipe {scenes: FilmItem[]; intro: string | null; title: string | null; tagline: string | null; cta: string | null; ownerLines: string[]; notes: string[]; filmTune: FilmTune; climaxId: string | null}

const TRANSITIONS = ['WHIP', 'BLUR_ZOOM', 'LIGHT_LEAK', 'MATCH_CUT'] as const;
const photoOf = (it: FilmItem): string | null => it.kind === 'SHOT' || it.kind === 'NUMBER' || it.kind === 'WIDGET' ? it.photoId : it.kind === 'STACK' ? it.layers[0]?.photoId ?? null : it.kind === 'MORPH' ? it.a.photoId : null;

/** Applies the recipe to a built scene list (the Director's scenes against the real pixels). */
export async function applyRecipe(scenes: FilmItem[], x: RecipeCtx, base: {intro: string | null; title: string | null; tagline: string | null; cta: string | null}): Promise<Recipe> {
  const notes: string[] = [], ownerLines: string[] = [], tune = x.tune, fps = x.fps, sec = (s: number) => Math.max(1, Math.round(s * fps)), T = x.T;
  const pictureOf = (id: string | null) => id ? x.photoIds.indexOf(id) + 1 : 0;
  const steps = x.steps, hookStep = steps.find(s => s.kind === 'HOOK'), endStep = steps.find(s => s.kind === 'END'), picSteps = steps.filter(s => s.kind === 'PICTURE' && s.picture);
  const cold = (t: string | null | undefined) => !!t && !x.cautious && x.motivational && COLD_WORDS.test(t);
  const coldDropped: string[] = [];
  const director = scenes.map(s => ({...s}) as FilmItem);
  // ── The order: the owner's steps (their pictures), else the Director's own order.
  type Slot = {item: FilmItem; section: 'hook' | 'build' | 'beat' | 'climax' | 'proof'; words: string | null; owner: boolean};
  const slots: Slot[] = [];
  const hookLine = hookStep?.lines[0] ?? null;
  const directorHook = director[0]?.kind === 'TYPE' ? director[0] as FilmType : null;
  if (hookLine) {slots.push({item: {kind: 'TYPE', id: directorHook?.id ?? 'hook', from: 0, frames: 0, lines: typeLines(hookLine), key: typeLines(hookLine).at(-1)?.replace(/[.!?]+$/, '') ?? null, textStyle: directorHook?.textStyle && directorHook.textStyle !== 'NEON_FLICKER' ? directorHook.textStyle : 'ARRIVE'}, section: 'hook', words: hookLine, owner: true}); ownerLines.push(hookLine);}
  else if (directorHook && !cold(directorHook.lines.join(' '))) slots.push({item: directorHook, section: 'hook', words: directorHook.lines.join(' '), owner: false});
  // The stack after the top number holds only positive numbers; the climax picture is
  // the one the top number was read on (not only a picture the Director happened to make a NUMBER scene of).
  const proofs = x.proofs.filter((q, i) => !i || (q.rank >= 50 && !losingFigure(q.value, q.label)));
  const proofPic = proofs[0] ? proofs[0].picture ?? x.reads.find(r => r.facts.numbers.some(n => digitsOf(n.value) === digitsOf(proofs[0].value)))?.photo ?? 0 : 0;
  const climaxStep = picSteps.find(s => s.climax) ?? null, climaxPic = climaxStep?.picture ?? (proofs.length ? proofPic || pictureOf(scenes.find(s => s.kind === 'NUMBER')?.kind === 'NUMBER' ? (scenes.find(s => s.kind === 'NUMBER') as FilmNumber).photoId : null) : 0);
  const usedPics = new Set<number>();
  const pickItems = (pic: number, max: number, preferChart: boolean) => {
    const own = director.filter(it => pictureOf(photoOf(it)) === pic && it.kind !== 'TYPE' && it.kind !== 'CARD' && !(it.kind === 'NUMBER' && proofs.some(q => digitsOf(q.value) === digitsOf(it.value))));
    // One appearance per card: a second shot of the same screen only with a different hero (the build makes it different).
    const ordered = preferChart ? [...own].sort((a, b) => Number(b.kind === 'SHOT' && b.pops.some(q => q.kind === 'CHART')) - Number(a.kind === 'SHOT' && a.pops.some(q => q.kind === 'CHART'))) : own;
    return ordered.slice(0, max);};
  let climaxId: string | null = null;
  const climaxSlots = (pic: number): Slot[] => {
    const photoId = x.photoIds[pic - 1];
    notes.push(`climax: ${proofs.slice(0, Math.max(1, Math.min(2, Math.floor(2 * x.T / 30)))).map(q => `${q.value}${q.label ? ` ${q.label}` : ''} (${q.how})`).join(', then ')}`);
    // At most two number beats per 30 s — the climax and one support (never a run of 3+ number screens).
    // The climax counts on its REAL element (the ring, the card) with the camera pushing in — a
    // full-screen number only for the climax, and only when its element is too small to read on the screen itself.
    return proofs.slice(0, Math.max(1, Math.min(2, Math.floor(2 * x.T / 30)))).flatMap((q, i): Slot[] => {const id = i ? `stack-${i}` : 'climax';
      const pid = q.picture ? x.photoIds[q.picture - 1] ?? photoId : photoId, pp = x.pictures[q.picture ? q.picture - 1 : pic - 1], b = q.box;
      const readable = !!pp && b.w * pp.width * (x.maxK ?? 1.25) >= x.W * 0.16;
      if (!readable) {if (i) return []; climaxId = id; notes.push(`climax: ${q.value} sits in an element too small to read in place — shown full screen once`);
        return [{item: {kind: 'NUMBER', id, from: 0, frames: 0, photoId: pid, box: b, value: q.value, label: q.label ? q.label.slice(0, 30) : null, ...(q.line ? {line: q.line} : {}), ...(q.bg ? {bg: q.bg} : {}), ...(q.fg ? {fg: q.fg} : {}), caption: null, textStyle: 'ARRIVE'}, section: 'climax', words: null, owner: false}];}
      if (!i) climaxId = id;
      const pad = 0.3, vw = Math.min(1, b.w * (1 + 2 * pad)), vh = Math.min(1, b.h * (1 + 2 * pad)), view = {x: Math.max(0, Math.min(1 - vw, b.x - b.w * pad)), y: Math.max(0, Math.min(1 - vh, b.y - b.h * pad)), w: vw, h: vh};
      const count = !!q.line && !!q.bg && q.uniform !== false, wgt = pp ? widgetFor({box: b, photoW: pp.width, photoH: pp.height, value: {text: q.value, line: q.line ?? null, bg: q.bg ?? null, fg: q.fg ?? null}, label: q.label, radius: radiusOf(b, pp) ?? null}) : null;
      return [{item: {kind: 'SHOT', id, photoId: pid, from: 0, frames: 0, move: 'PUSH_3D', camera: 'DOLLY_IN', scene: 'MACRO', caption: null, view, fresh: true,
        pops: [{...b, kind: count ? 'COUNT' : 'GLOW', label: null, value: q.value, result: true, ...(q.line ? {line: q.line} : {}), ...(q.bg ? {bg: q.bg} : {}), ...(q.fg ? {fg: q.fg} : {}), uniform: q.uniform !== false && !!q.bg, ...(wgt ? {widget: wgt} : {}), ...(i ? {} : {climax: true})}],
        ...(i ? {tune: {countSeconds: 0.8}} : {})}, section: 'climax', words: null, owner: false}];});
  };
  const sequence = picSteps.length ? picSteps : [...new Set(director.map(it => pictureOf(photoOf(it))).filter(n => n > 0))].map((n, i): OwnerStep => ({n: i + 1, name: '', text: '', kind: 'PICTURE', lines: [], numbers: [], picture: n, climax: n === climaxPic}));
  let afterClimax = false;
  for (const s of sequence) {
    const pic = s.picture!; usedPics.add(pic);
    const line = s.lines[0] ?? null; if (line) ownerLines.push(line);
    if (s.climax && proofs.length) {
      // The climax: the owner's line as a type beat, the top number full screen, then the next two as a fast stack.
      if (line) slots.push({item: {kind: 'TYPE', id: `beat-${s.n}`, from: 0, frames: 0, lines: typeLines(line), key: null, textStyle: 'ARRIVE'}, section: 'beat', words: line, owner: true});
      slots.push(...climaxSlots(pic)); afterClimax = true; continue;
    }
    const items = pickItems(pic, 2, afterClimax);
    if (!items.length) {notes.push(`step ${s.n} (${s.name || `picture ${pic}`}): the Director made no scene of picture ${pic}`); continue;}
    items.forEach((it, i) => {const c = it as FilmItem & {caption?: string | null}, mine = i === 0 && !!line;
      if ('caption' in c) {if (mine) c.caption = line; else if (line) c.caption = null; else if (cold(c.caption)) {coldDropped.push(c.caption!); c.caption = null;}}
      slots.push({item: it, section: afterClimax ? 'proof' : 'build', words: 'caption' in c ? c.caption ?? null : null, owner: mine});});
  }
  if (picSteps.length) {const left = [...new Set(director.map(it => pictureOf(photoOf(it))).filter(n => n > 0 && !usedPics.has(n)))]; if (left.length) notes.push(`left out picture ${left.join(', ')}: not part of your story steps`);}
  // A verified number of rank ≥ 90 always makes the climax — when its picture had no place in the story (or no step
  // was marked), the full-screen number and its stack go in where the proof part starts (else at about 60 % of the film).
  if (!climaxId && proofs.length && (proofs[0].rank >= 90 || proofs[0].owner) && climaxPic) {
    const at = slots.findIndex(q => q.section === 'proof'), pos = at >= 0 ? at : Math.max(1, Math.round(slots.length * 0.6));
    slots.splice(pos, 0, ...climaxSlots(climaxPic)); for (const q of slots.slice(pos + 1)) if (q.section === 'build') q.section = 'proof';
    notes.push(`the strongest verified number (${proofs[0].value}) was placed as the climax — counted in place on its own element`);
  }
  if (climaxStep && !proofs.length) notes.push(`step ${climaxStep.n}: no verified number to count up on — its card shots carry the climax`);
  const droppedTypes = director.filter(it => it.kind === 'TYPE' && it !== directorHook).length; if (droppedTypes && picSteps.length) notes.push(`${droppedTypes} extra type scene${droppedTypes > 1 ? 's' : ''} of the Director left out (the recipe has one hook and one beat)`);
  if (coldDropped.length) notes.push(`cold / cautious lines left out (the brief asks a confident, motivating film): ${coldDropped.map(t => `"${t}"`).join(', ')}`);
  // Without a hook line the film opens on a type line — another of the Director's
  // type lines, else the film's intro / tagline — never on a still card.
  let introUsed = false;
  if (slots[0]?.section !== 'hook') {
    const anyType = director.find((it): it is FilmType => it.kind === 'TYPE' && it !== directorHook && !cold(it.lines.join(' '))), line = anyType ? null : [base.intro, base.tagline].find(t => !!t?.trim() && !cold(t)) ?? null;
    if (anyType) slots.unshift({item: anyType, section: 'hook', words: anyType.lines.join(' '), owner: false});
    else if (line) {slots.unshift({item: {kind: 'TYPE', id: 'hook', from: 0, frames: 0, lines: typeLines(line), key: null, textStyle: 'ARRIVE'}, section: 'hook', words: line, owner: false}); introUsed = line === base.intro;}
    notes.push(anyType || line ? `opening: a hook line ("${anyType ? anyType.lines.join(' ') : line}") opens the film — never a still card` : 'opening: no hook line to open on — the film opens on its first moving card shot');
  }
  // ── Cut-out cards for every screen shot (hero crop clean of losses, siblings beside it, side alternating).
  // The hero is ONE element (no group, no slice of a neighbour) at its own corner radius; it fills 45-70 % of the
  // frame width — a hero too small for 45 % within the 1.25× rule gets a sharper copy of its crop first and may grow to 2×;
  // never under 35 % (a bigger element instead). Two cut-outs of the same picture in a row never show the same card.
  let side: 1 | -1 = 1;
  const k0 = x.maxK ?? MAX_UPSCALE, k2 = x.enlarge ? x.enlargedK ?? k0 * MAX_ENLARGED / MAX_UPSCALE : k0, Hf = x.H ?? Math.round(x.W * 9 / 16), drop = new Set<Slot>();
  const iouOf = (a: Box, b: Box) => {const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)), iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)), i = ix * iy; return i / Math.max(1e-9, a.w * a.h + b.w * b.h - i);};
  for (const [si, sl] of slots.entries()) {
    const it = sl.item; if (it.kind !== 'SHOT' || it.scene === 'MONTAGE' || it.id === 'climax' || it.id?.startsWith('stack-')) continue;
    const pic = pictureOf(it.photoId), p0 = x.pictures[pic - 1]; if (!p0) continue;
    const prev = slots[si - 1]?.item, prevHero = prev?.kind === 'SHOT' && prev.photoId === it.photoId && prev.cutout ? prev.cutout.hero : null;
    // The same picture right after itself: its card is not offered again (a different element, and the side alternates).
    const p = prevHero ? {...p0, elements: (p0.elements ?? []).filter(o => iouOf(o, prevHero) < 0.3 && !contains(o, prevHero) && !contains(prevHero, o))} : p0;
    const pops = it.pops.filter(q => q.kind !== 'BAR' && (!prevHero || iouOf(q, prevHero) < 0.3)), hero = heroCrop(pops, p, x.W, k0, k2);
    if (!hero) {if (prevHero) {drop.add(sl); notes.push(`picture ${pic}: no other card to show right after the same picture — the repeat was left out`);} else notes.push(`picture ${pic}: no clean single card to cut out — a regular fly-over`); continue;}
    // A cut-out only for a WHOLE card — every glyph inside its edges, with a margin; otherwise the
    // shot stays a fly-over that focuses the element in place. Siblings are whole cards too (never a floating pill or row).
    const read = x.liveRead ? await x.liveRead(pic, hero).catch(() => null) : null;
    if (read && !read.whole) {notes.push(`picture ${pic}: its card's text runs to its edges (a crop would cut glyphs) — focused in place instead of cut out`); continue;}
    // Never a cut-out pill or value chip — such an element comes alive in place on the screen instead.
    if (isChip(hero, p0)) {notes.push(`picture ${pic}: the card is a small pill / chip — it comes alive in place instead of being cut out`); continue;}
    const sibs0 = siblingCrops(hero, [...(it.shelf ?? []), ...(p.elements ?? [])], p), sibs: Box[] = [];
    void sibs0; // No floating sibling crops beside the hero
    const radius = radiusOf(hero, p0);
    it.cutout = {hero, sibs, heroW: tune.heroWidth, side, textH: await x.textHeight(pic, hero).catch(() => null), ...(x.maxK ? {maxK: x.maxK} : {}), ...(radius != null ? {radius} : {}), live: read ? {bg: read.bg, uniform: read.uniform, rows: read.rows} : null, plane: clearPlane(hero, p0.losses ?? [])};
    // Readable: the hero's main text must reach 2.2 % of the frame height on screen; otherwise a tighter card inside
    // it (still clean of losses, one element) is tried — the sharpness limit is never passed to make text bigger.
    const onScreen = (c: NonNullable<FilmShot['cutout']>) => heroTextHeight(cutoutLayout(x.W, Hf, p.width, p.height, c, !!it.caption), c.textH, p.height, Hf);
    if ((onScreen(it.cutout) ?? 1) < 0.022) {
      const inner = (p.elements ?? []).filter(o => o !== hero && contains(hero, o) && clean(o, p.losses ?? []) && o.w * o.h >= 0.006 && !isGroup(o, p.elements ?? []) && o.w * p.width * k2 >= x.W * HERO_FLOOR).sort((m, n) => n.w * n.h - m.w * m.h).slice(0, 3);
      for (const o of inner) {const r2 = radiusOf(o, p0), c2 = {...it.cutout, hero: o, sibs: siblingCrops(o, p.elements ?? [], p), textH: await x.textHeight(pic, o).catch(() => null), ...(r2 != null ? {radius: r2} : {radius: undefined})};
        if ((onScreen(c2) ?? 0) >= 0.022) {it.cutout = c2; notes.push(`picture ${pic}: a tighter card was cut out so its text reads (≥ 2.2 % of the frame height)`); break;}}
    }
    // Hero size: under 45 % of the frame width within the 1.25× rule → a sharper copy of exactly its crop, then up to 2×.
    const widthOf = (c: NonNullable<FilmShot['cutout']>) => cutoutLayout(x.W, Hf, p.width, p.height, c, !!it.caption).hero.w / x.W;
    if (widthOf(it.cutout) < HERO_MIN - 0.005 && x.enlarge && k2 > k0) {
      const made = await x.enlarge(pic, it.cutout.hero).catch(() => null);
      if (made) {it.cutout = {...it.cutout, heroAsset: made.assetId, heroMaxK: k2}; notes.push(`picture ${pic}: the hero card was made sharper first (${made.how}) so it fills ${Math.round(widthOf(it.cutout) * 100)} % of the frame width`);}
    }
    if (widthOf(it.cutout) < HERO_FLOOR) {
      // Never a thumbnail: a bigger single card of the same picture that reaches 35 % instead (else a regular fly-over).
      const kk = it.cutout.heroMaxK ?? k0, bigger = (p.elements ?? []).filter(o => clean(o, p.losses ?? []) && !isGroup(o, p.elements ?? []) && !slices(o, p.elements ?? []) && o.w * o.h <= 0.35 && widthOf({...it.cutout!, hero: o, heroMaxK: kk}) >= HERO_FLOOR).sort((m, n) => n.w * n.h - m.w * m.h)[0];
      if (bigger) {const r3 = radiusOf(bigger, p0); it.cutout = {...it.cutout, hero: bigger, sibs: siblingCrops(bigger, p.elements ?? [], p), heroAsset: undefined, textH: await x.textHeight(pic, bigger).catch(() => null), ...(r3 != null ? {radius: r3} : {radius: undefined})}; notes.push(`picture ${pic}: the card was too small to show sharp at 35 % of the frame — a bigger card of the same screen instead`);}
      else {delete it.cutout; notes.push(`picture ${pic}: no single card big enough to show sharp (≥ 35 % of the frame) — a regular fly-over`); continue;}
    }
    // One frame per card: a highlight that is the hero card itself adds no second box (counters and chart lines stay).
    const h0 = it.cutout.hero, kept = it.pops.filter(q => overlaps(q, h0) && (q.widget || q.kind === 'COUNT' || q.kind === 'CHART' || q.kind === 'BAR' || iouOf(q, h0) < 0.7));
    // The cut-out keeps a living widget — its own (the hero card's rows) when none of the shot's widgets is inside it;
    // a hero with neither stays a fly-over, where its widgets live in place.
    if (!kept.some(q => q.widget)) {const own = read ? widgetFor({box: h0, photoW: p0.width, photoH: p0.height, bg: read.bg, rows: read.rows, radius: radiusOf(h0, p0) ?? null}) : null;
      if (own) kept.push({...h0, kind: 'GLOW', label: null, widget: own}); else {delete it.cutout; notes.push(`picture ${pic}: its card has nothing to bring alive — a fly-over with its living widgets instead`); continue;}}
    it.pops = kept; side = side === 1 ? -1 : 1;
    delete it.toVoid; delete it.emerge;
  }
  for (const sl of drop) slots.splice(slots.indexOf(sl), 1);
  // Fly-overs, macros and the climax show only the part of their screen that holds no
  // losing panel (red panels, falling pairs, red sub-charts, negative values) around their living elements.
  for (const sl of slots) {const it = sl.item; if (it.kind !== 'SHOT' || it.cutout) continue; const p0 = x.pictures[pictureOf(it.photoId) - 1], losses = p0?.losses ?? []; if (!losses.length || !it.pops.length) continue;
    const pad = 0.02, u = {x: Math.max(0, Math.min(...it.pops.map(q => q.x)) - pad), y: Math.max(0, Math.min(...it.pops.map(q => q.y)) - pad)}, box = {...u, w: Math.min(1, Math.max(...it.pops.map(q => q.x + q.w)) + pad) - u.x, h: Math.min(1, Math.max(...it.pops.map(q => q.y + q.h)) + pad) - u.y};
    const clip = clearPlane(box, losses); if (clip) {it.clip = clip; notes.push(`picture ${pictureOf(it.photoId)}: only the part of the screen clear of losing figures is shown`);}}
  // ── The rhythm of the template (the owner's order wins; the template sets each slot's length).
  const count = (k: Slot['section']) => slots.filter(s => s.section === k).length;
  for (const sl of slots) {
    const words = wordSeconds(sl.words, resolveTune(tune, sl.item.tune), sl.item.kind === 'TYPE');
    let s = 2.1;
    if (sl.section === 'hook') s = Math.max(TEMPLATE.hook * T, words);
    else if (sl.section === 'beat') s = Math.max(TEMPLATE.beat * T, words);
    else if (sl.section === 'build') s = shotSeconds(TEMPLATE.build * T / Math.max(1, count('build')), words);
    else if (sl.section === 'proof') s = shotSeconds(TEMPLATE.proof * T / Math.max(1, count('proof')), words);
    else if (sl.section === 'climax') s = sl.item.id === 'climax' ? Math.max(2.4, tune.countSeconds + 0.9) : Math.max(1.6, Math.min(2.0, (TEMPLATE.climax * T - 2.6) / Math.max(1, count('climax') - 1)));
    sl.item.frames = sec(s);
  }
  // ── Length: a film shorter than its target gets more card shots — another clean card of a step's own screen (a different
  // card and a different move, never a repeat) — then its card shots grow toward 2.8 s.
  const cardSeconds = Math.min(3.6, Math.max(2.4, TEMPLATE.title * T)) + Math.min(3.8, Math.max(2.8, TEMPLATE.cta * T));
  const total = () => slots.reduce((n, s) => n + s.item.frames, 0) / fps - 0.2 * slots.length + cardSeconds;
  const iou = (a: Box, b: Box) => {const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)), iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)), i = ix * iy; return i / (a.w * a.h + b.w * b.h - i);};
  for (let guard = 0; guard < 8 && total() < T * 0.95; guard++) {
    const shots = slots.filter(s => s.item.kind === 'SHOT' && (s.section === 'build' || s.section === 'proof') && (s.item as FilmShot).cutout);
    const counts = new Map<string, number>(); for (const s of shots) counts.set((s.item as FilmShot).photoId, (counts.get((s.item as FilmShot).photoId) ?? 0) + 1);
    let added = false;
    for (const s of [...shots].sort((a, b) => (counts.get((a.item as FilmShot).photoId) ?? 0) - (counts.get((b.item as FilmShot).photoId) ?? 0))) {
      const it = s.item as FilmShot, p = x.pictures[pictureOf(it.photoId) - 1]; if (!p || (counts.get(it.photoId) ?? 0) >= 2) continue;
      const used = slots.flatMap(q => q.item.kind === 'SHOT' && q.item.photoId === it.photoId && q.item.cutout ? [q.item.cutout.hero] : []);
      const hero = heroCrop([], {...p, elements: (p.elements ?? []).filter(o => used.every(u => iou(o, u) < 0.3 && !(o.x <= u.x && o.y <= u.y && o.x + o.w >= u.x + u.w && o.y + o.h >= u.y + u.h)))}, x.W, x.maxK ?? 1.25);
      if (!hero || used.some(u => iou(hero, u) >= 0.3)) continue;
      const extra: FilmShot = {kind: 'SHOT', id: `${it.id ?? 'shot'}-b`, photoId: it.photoId, from: 0, frames: sec(2.1), move: 'PUSH_3D', caption: null, view: it.view, pops: [], stage: it.stage,
        cutout: {hero, sibs: siblingCrops(hero, p.elements ?? [], p), heroW: tune.heroWidth, side: it.cutout?.side === 1 ? -1 : 1, textH: await x.textHeight(pictureOf(it.photoId), hero).catch(() => null), ...(x.maxK ? {maxK: x.maxK} : {}), ...(radiusOf(hero, p) != null ? {radius: radiusOf(hero, p)} : {})}};
      slots.splice(slots.indexOf(s) + 1, 0, {item: extra, section: s.section, words: null, owner: false}); added = true;
      notes.push(`picture ${pictureOf(it.photoId)}: a second card cut out (the film was shorter than its ${T} s target)`); break;
    }
    if (!added) break;
  }
  for (const sl of slots) if (total() < T * 0.95 && sl.item.kind === 'SHOT' && (sl.section === 'build' || sl.section === 'proof')) sl.item.frames = Math.max(sl.item.frames, sec(2.8));
  // Shots with living widgets grow toward 3.6 s (more of the data animating).
  for (let guard = 0; guard < 6 && total() < T - 2; guard++) {let grew = false; for (const sl of slots) {const it = sl.item; if (total() >= T - 1 || it.kind !== 'SHOT' || !it.pops.some(q => q.widget) || it.frames >= sec(3.6)) continue; it.frames = Math.min(sec(3.6), it.frames + sec(0.3)); grew = true;} if (!grew) break;}
  // ── Motion-matched transitions between pictures (never a dip to black), hard cuts around type.
  let k = 0;
  slots.forEach((sl, i) => {const it = sl.item as FilmItem & {tin?: string}; if (!i) {delete it.tin; return;}
    const prev = slots[i - 1].item; it.tin = it.kind === 'TYPE' || prev.kind === 'TYPE' ? 'CUT' : it.kind === 'NUMBER' && prev.kind === 'NUMBER' ? 'WHIP' : TRANSITIONS[k++ % TRANSITIONS.length];});
  // ── The ending: the owner's title, tagline and call to action verbatim.
  const end = endWords(endStep);
  if (end.tagline) ownerLines.push(end.tagline); if (end.cta) ownerLines.push(end.cta);
  const filmTune: FilmTune = {titleSeconds: Math.min(3.6, Math.max(2.4, TEMPLATE.title * T)), ctaSeconds: Math.min(3.8, Math.max(2.8, TEMPLATE.cta * T)), letterbox: 'OFF', captionIn: 0.1, captionOut: 0.1};
  return {scenes: slots.map(s => s.item), intro: hookLine || introUsed ? null : base.intro, title: end.title ?? base.title, tagline: end.tagline ?? (cold(base.tagline) ? null : base.tagline), cta: end.cta ?? base.cta, ownerLines, notes, filmTune, climaxId};
}
/** Owner lines the film does not show word for word (norm-compared against every caption, type line and card). */
export function missingOwnerLines(lines: string[], items: FilmItem[]): string[] {
  const shown = items.flatMap(it => [...('caption' in it && it.caption ? [it.caption] : []), ...(it.kind === 'TYPE' ? [it.lines.join(' ')] : []), ...(it.kind === 'CARD' ? [it.text, it.sub ?? ''] : [])]).map(norm);
  return lines.filter(l => !shown.includes(norm(l)));
}
/** Candidate numbers of the climax picture, best first: the owner's named values (in their order), then by rank. */
export function climaxCandidates(step: OwnerStep | null, read: Read | undefined): Array<{value: string; label: string | null; element: number; rank: number; verified: boolean | null; owner: boolean}> {
  if (!read) return [];
  const facts = read.facts.numbers.map((n, i) => ({value: n.value.replace(/\s+/g, ' ').trim(), label: n.label, element: n.element, rank: rankNumber(n.value, n.label), verified: read.facts.checked?.numbers[i] ?? null, owner: false}));
  const pairs = read.facts.pairs.map(p => ({value: p.after, label: p.label, element: 0, rank: rankNumber(p.after, p.label), verified: null as boolean | null, owner: false}));
  const all = [...facts, ...pairs].filter(c => c.rank >= 50 && c.verified !== false);
  const named = (step?.numbers ?? []).map(v => all.find(c => sameNumber(c.value, v))).filter((c): c is NonNullable<typeof c> => !!c);
  const out: typeof all = []; for (const c of [...named.map(c => ({...c, owner: true})), ...all.sort((a, b) => b.rank - a.rank)]) if (!out.some(o => digitsOf(o.value) === digitsOf(c.value))) out.push(c);
  return out;
}
