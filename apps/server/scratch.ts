import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {z} from 'zod';
import type {Store} from '../../packages/core/store.js';
import {hashJson, now} from '../../packages/core/store.js';
import {CAMERAS, FONT_FAMILIES, type FontId} from '../../packages/photofilm/catalog.js';
import {FAMILIES, familyBrief, type FamilyId, type StyleFamily} from '../../packages/photofilm/families.js';
import {CARD_KINDS, SCREEN_KINDS, frac, layoutMock, type MockScreen, type MockTheme} from '../../packages/photofilm/mockup-layout.js';
import {GRAPHIC_KINDS, type Aspect, type Purpose} from '../../packages/photofilm/types.js';
import {AiShotSchema, BEATS, TreatmentSchema, words, type Concept, type ConceptShot, type Read} from './photo-film-plan.js';
import {cleanFor, type StoryProfile} from './photo-film-story.js';
import {askJson, savePhoto, type Photo} from './photo-film-store.js';
import {ELEMENTS_VERSION, layerTree} from './photo-film-layers.js';
import {preparePhoto} from './photo-film-scenes.js';
import {filmstrip, type Clip, type ClipRead} from './photo-film-media.js';
import {ensureIntel, type ClipIntel} from './clip-intel.js';
import {listFootage, removeFootage, type Footage} from './photo-film-footage.js';
import {generationEstimate, videogenReady} from './videogen.js';
import {runLocal} from '../../packages/aigen/local.js';
import {AppError} from '../../packages/core/contracts.js';
import {addGeneratedClip} from './photo-film-footage.js';
import {presetById, presetForFamily, type Preset} from '../../packages/aigen/presets.js';
import {resolveModel} from '../../packages/aigen/registry.js';
import {aiJobs, aiSettings, aiSetup, callContext, projectAi, round, spentOf, usableModels} from './ai-models.js';
import {imageLimits, padPlate, plateShape} from './ai-plate-fit.js';
import {NotApproved, addMood, awaitCard, filmCard, makeCard, paidStep, reuseMood, saveCard, card as costCard, cardSpent, type AiNeed, type CardItem, type CostCard} from './ai-cost.js';
import {commitFile, contained, run, tools} from '../../packages/core/media.js';
import {mkdir} from 'node:fs/promises';

/**
 * When a project has no media (or too few), the Director makes the whole film itself.
 * 1. The owner's short gate (name, colours, logo, audience, promise, length) becomes a BRAND KIT ("Decide for me": a tasteful
 *    palette and type pairing, a wordmark from the name — or a clearly marked placeholder name, swappable in one click).
 * 2. Per version the Director writes the TREATMENT first (style family, arc, signature move, music) and a SHOT LIST where
 *    every shot has a SOURCE: AI_FOOTAGE (atmosphere, people, places, abstract — the local video engine), UI_MOCKUP (product
 *    screens drawn by the engine), TYPE, MOTION_GRAPHIC (charts, route maps, counters, icons, data lines, logo builds) or
 *    AI_STILL (no image model is connected: it becomes a motion graphic) — plus, in mixed mode, the owner's own pictures and
 *    videos first.
 * 3. Honest content: mockup numbers are illustrative examples, never claims; no profit / return / win-rate claims in finance
 *    films, no invented delivery times, ratings, user counts, prices, awards or testimonials anywhere — unless the owner gave
 *    them; no real third-party brands, logos or likenesses. The end card says "Illustrative interface." (finance: "… Not
 *    financial advice.").
 * 4. The screens are rendered as sharp PNG "screenshots" whose element boxes are known exactly, the footage is generated with
 *    2-3 candidates per shot, scored (clip intelligence + flicker + text + the Director's artefact check) and cached in Media,
 *    and the result becomes an ordinary concept: the same pipeline as photo films takes it from there.
 */
export const SCRATCH_MIN_MEDIA = 3;
export const PLACEHOLDER_NAME = 'Your Brand';
export interface BrandKit {name: string; placeholder: boolean; primary: string; secondary: string; mode: 'LIGHT' | 'DARK'; font: FontId; bodyFont: FontId; radius: number; promise: string; audience: string; logo: string | null}
export interface ScratchBrief {name: string; placeholder: boolean; promise: string; audience: string; family: FamilyId | null; kit: BrandKit}
/** Owner media counted for the from-scratch decision (engine-drawn mockups never count). */
export const ownerPictures = (list: Photo[]) => list.filter(p => !p.mockup);
export const needsScratch = (pictures: number, videos: number) => pictures + videos < SCRATCH_MIN_MEDIA;

// ── Brand kit ────────────────────────────────────────────────────────────────────────────────────────────────────────
const PALETTES: Array<[string, string]> = [['#2f6bff', '#16c79a'], ['#7c5cff', '#ff6fa9'], ['#ff6a3d', '#ffb800'], ['#0ea5a4', '#3b82f6'], ['#e11d48', '#f59e0b'], ['#16a34a', '#0ea5e9']];
const hex = /#[0-9a-fA-F]{6}\b/g;
/** A product name stated in the owner's words ("for a delivery app called Zippy", "named Atlas", quotes). */
export function nameFromWords(text: string | null | undefined): string | null {
  const t = text ?? '', m = /\b(?:called|named|name is|brand(?:ed)? as|product is)\s+["“']?([A-Z][\w&.-]{1,24}(?:\s[A-Z][\w&.-]{1,24})?)/.exec(t) ?? /["“]([A-Z][\w&.\- ]{1,30})["”]/.exec(t);
  return m ? m[1].trim() : null;
}
/** The kit: the owner's words and Brand settings first, the family's type pairing, a light (or lifted dark) UI. */
export function makeKit(o: {name: string | null; colours: string[]; family: FamilyId | null; promise: string; audience: string; logo: string | null; seed: number}): BrandKit {
  const fam = o.family ? FAMILIES[o.family] : null, pal = PALETTES[Math.abs(o.seed) % PALETTES.length];
  return {name: o.name?.trim() || PLACEHOLDER_NAME, placeholder: !o.name?.trim(), primary: (o.colours[0] ?? pal[0]).toLowerCase(), secondary: (o.colours[1] ?? pal[1]).toLowerCase(),
    mode: fam && ['MYSTERY_REVEAL', 'HIGH_ENERGY_HYPE'].includes(fam.id) ? 'DARK' : 'LIGHT', font: (fam?.font ?? 'INTER') as FontId, bodyFont: (fam?.bodyFont ?? 'INTER') as FontId, radius: fam?.id === 'PRECISE_MINIMAL' ? 20 : fam?.id === 'HIGH_ENERGY_HYPE' ? 10 : 16, promise: o.promise, audience: o.audience, logo: o.logo};
}
export const coloursIn = (text: string | null | undefined) => (text ?? '').match(hex) ?? [];
/** The screens' theme for one version (each version / family themes its screens differently). */
export function themeOf(kit: BrandKit, fam: StyleFamily | null, variant: number): MockTheme {
  const mode = variant % 2 && kit.mode === 'LIGHT' && fam && ['SPORT_MOTIVATION', 'KINETIC_TYPE'].includes(fam.id) ? 'DARK' : kit.mode;
  return {mode, primary: kit.primary, secondary: kit.secondary, name: kit.name, font: `${FONT_FAMILIES[fam?.bodyFont as FontId ?? kit.bodyFont]?.family ?? 'Inter'}, "Segoe UI", Arial, sans-serif`, radius: kit.radius + (variant % 3) * 2};
}

// ── Honest content ───────────────────────────────────────────────────────────────────────────────────────────────────
const CLAIM_WORDS = /\b(guarantee[ds]?|risk[- ]free|#\s?1|number one|best[- ]rated|award[- ]winning|award|top[- ]rated|fastest|cheapest|world'?s best|proven|certified|official partner|trusted by|millions? of|thousands? of)\b/i;
const CLAIM_LABELS = /\b(rating|rated|reviews?|stars?|users|customers|downloads|installs|award|testimonial|clients)\b/i;
const FINANCE_LABELS = /\b(profit|return|roi|p&l|pnl|gain|win[- ]?rate|yield|apy|apr|performance|earnings|income)\b/i;
const owned = (text: string, ownerWords: string) => {const o = ownerWords.toLowerCase(), digits = text.match(/\d[\d,.]*/g) ?? []; return digits.every(d => o.includes(d.replace(/[,]/g, '')) || o.includes(d)) && !(CLAIM_WORDS.test(text) && !CLAIM_WORDS.test(ownerWords));};
/** A line of copy without invented facts: no digits or claim words the owner did not state (else left out, noted). */
export function claimSafe(text: string | null | undefined, ownerWords: string, notes: string[]): string | null {
  const t = text?.trim(); if (!t) return null;
  if (owned(t, ownerWords)) return t;
  notes.push(`"${t}" was left out — a from-scratch film states no figures or claims you did not give`); return null;
}
/** Every line of a concept through claimSafe (the owner's own lines always stay). */
export function scratchCopy(c: Concept, ownerWords: string, notes: string[]): Concept {
  const keep = (t: string | null) => t && ownerWords.toLowerCase().includes(t.toLowerCase()) ? t : claimSafe(t, ownerWords, notes);
  return {...c, tagline: keep(c.tagline), intro: keep(c.intro), cta: keep(c.cta) ?? c.cta, montage: c.montage.filter(m => !!keep(m.word)),
    shots: c.shots.map(s => ({...s, caption: keep(s.caption), text: s.text ? s.text.map(l => keep(l)).filter((l): l is string => !!l) : s.text, graphic: s.graphic ? {...s.graphic, title: keep(s.graphic.title), words: s.graphic.words.map(w => keep(w)).filter((w): w is string => !!w), value: s.graphic.value && owned(s.graphic.value, ownerWords) ? s.graphic.value : null} : s.graphic}))};
}
/** A screen's cards made honest: claim cards (ratings, user counts, awards) leave; finance results become neutral examples. */
function honestScreen(sc: ScratchPlan['screens'][number], finance: boolean, ownerWords: string, notes: string[]): ScratchPlan['screens'][number] {
  const cards = sc.cards.filter(c => {const bad = CLAIM_LABELS.test(`${c.title} ${c.sub ?? ''}`) && !owned(c.value ?? '', ownerWords); if (bad) notes.push(`mockup card "${c.title}" left out — it would state a rating, user count or award you did not give`); return !bad;})
    .map(c => {const fin = finance && (FINANCE_LABELS.test(`${c.title} ${c.sub ?? ''}`) || /[+−-]\s?\$|%/.test(c.value ?? '')) && !owned(c.value ?? '', ownerWords);
      return fin ? {...c, value: c.kind === 'CHART' ? null : '—', sub: 'Illustrative data', items: c.items?.map(i => i.replace(/[+−-]?\$?[\d,.]+%?/g, '').trim()) ?? null} : c;});
  if (finance && cards.length < sc.cards.length) notes.push('finance mockups show neutral illustrative values (no profit, return or win-rate claims)');
  return {...sc, cards: cards.length >= 2 ? cards : sc.cards.filter(c => c.kind !== 'STAT').slice(0, 4)};
}
const NO_TEXT = /\b(text|words?|letters?|logo|logos|brand(ed)?|sign(age)?|screen|ui|interface|app|website|numbers?|label|caption|watermark|celebrity|famous)\b/gi;

// ── The Director's from-scratch plan ─────────────────────────────────────────────────────────────────────────────────
const CardSchema = z.object({kind: z.enum(CARD_KINDS), title: z.string().trim().min(1).max(40), value: z.string().trim().max(24).nullable(), sub: z.string().trim().max(60).nullable(), items: z.array(z.string().trim().max(48)).max(6).nullable(), series: z.array(z.number()).max(24).nullable()}).strict();
const ScreenSchema = z.object({screen: z.enum(SCREEN_KINDS), device: z.enum(['LAPTOP', 'PHONE']), title: z.string().trim().min(1).max(40), nav: z.array(z.string().trim().min(1).max(18)).max(5), cards: z.array(CardSchema).min(2).max(8)}).strict();
const FootageSchema = AiShotSchema;
const GraphicSchema = z.object({graphic: z.enum(GRAPHIC_KINDS), title: words(40), words: z.array(z.string().trim().max(28)).max(6), value: z.string().trim().max(20).nullable(), series: z.array(z.number()).max(24).nullable()}).strict();
const ShotSchema = z.object({source: z.enum(['AI_FOOTAGE', 'UI_MOCKUP', 'TYPE', 'MOTION_GRAPHIC', 'AI_STILL', 'PRESENTER', 'OWNER_PICTURE', 'OWNER_VIDEO']), ref: z.number().int().min(0).max(40), beat: z.enum(BEATS), seconds: z.number().min(0.8).max(4.5),
  caption: words(64), text: z.array(z.string().trim().max(60)).max(3).nullable(), key: words(30), highlights: z.array(z.number().int().min(1).max(8)).max(3), camera: z.enum(CAMERAS), still: words(200)}).strict();
export const ScratchPlanSchema = z.object({treatment: TreatmentSchema, title: z.string().trim().min(1).max(48), tagline: words(70), cta: words(40), musicQuery: z.string().trim().min(2).max(80),
  screens: z.array(ScreenSchema).min(1).max(5), footage: z.array(FootageSchema).max(5), graphics: z.array(GraphicSchema).max(5), shots: z.array(ShotSchema).min(4).max(18)}).strict();
export type ScratchPlan = z.infer<typeof ScratchPlanSchema>;
const SCRATCH_INSTRUCTIONS = `You are the creative director of a top studio making a short film FROM SCRATCH inside Algonney Video Factory: the owner has no (or too few) pictures and videos, so you design every shot. Write the TREATMENT first (treatment: concept — the idea in one sentence; family — request.styleFamily.family; arc — the emotional arc; music — the music direction; signature — ONE signature move), then the plan follows it exactly: the family's camera set, transitions, type, pacing and music mood.
SHOTS (shots[], film order, request.seconds in total, each 1.6-2.8 s unless a hold matters; 8-16 shots): every shot has a source —
- UI_MOCKUP (ref = 1-based screen in screens[]): the product's screens, drawn crisply by the engine; highlights = the card numbers (1-based, of that screen's cards) to bring to life, most important first.
- AI_FOOTAGE (ref = 1-based clip in footage[]): atmosphere, people, places, abstract — generated by a video model that garbles text, so a footage shot NEVER shows readable text, UI, screens, logos, numbers, real brands or recognisable real people.
- TYPE: text = 1-3 short lines (≤ 9 words), key = the word lit in the brand colour.
- MOTION_GRAPHIC (ref = 1-based in graphics[]): CHART_DRAW, ROUTE_MAP, COUNTER, ICON_GRID, DATA_LINES or LOGO_BUILD (the logo build of the name is a strong ending).
- AI_STILL: a background image (still = its prompt, visual words only). When untrustedData.imageModel is CONNECTED it is generated by an image model, else drawn as a motion graphic.
- PRESENTER (only when untrustedData.presenter is CONNECTED and the film benefits from a person explaining): still = the presenter's short script (≤ 30 words, the owner's language), caption = its key line. At most ONE presenter shot, 2.5-4 s. The presenter is the owner's own or a stock avatar — never an imitation of a real person.
- OWNER_PICTURE / OWNER_VIDEO (ref = the owner's picture / video number in untrustedData.ownerMedia): MIXED MODE — use the owner's own media FIRST wherever they fit; generate only what is missing.
camera: a camera preset (from the family's set). caption: on-screen words or null. seconds: the shot length.
SCREENS (screens[], 2-4): realistic, modern product screens for THIS product (dashboard, chart / equity curve, order list, order tracking with a route map, checkout, notifications, profile, settings, onboarding) on LAPTOP or PHONE, each with a title, up to 5 navigation words and 2-8 cards: STAT (title, value, sub), CHART (title, series of 6-12 numbers), LIST (items like "Name | value"), ROUTE (a map with a route; value like "On the way"), BUTTON (title = its label), TOAST (a notification: title, sub), TEXT (heading, sub), TABS (items), PROGRESS (title, value "64%"), AVATAR (a fictional first name, sub), INPUT, TOGGLE. Names of people are fictional first names only.
FOOTAGE (footage[], 0-5, only when untrustedData.videoEngine is READY, else []; untrustedData.aiSetup is the live AI setup — the mode, the model chosen per role, the budget and missingMaterial, the order each footage shot is made in (reused → the paid model through the owner's cost card → free stock → motion graphic); in SMART with no chosen video model keep paid-worthy shots — people, real-world scenes, the hero mood shot — to 2-4; with a chosen video model use footage wherever the story needs a real-world shot): cinematography language — subject, action, lens (e.g. "35mm", "85mm macro"), camera move ("slow dolly in", "orbit", "handheld follow"), lighting ("soft window light", "golden hour"), mood, colour grade — always BRIGHT, clean exposure, matching the style family; 2-4 s; hero = the one most important shot (it gets an extra candidate).
GRAPHICS (graphics[], 0-5): title, words (≤ 6 short words), value (null unless the owner gave that figure), series (numbers for a chart line, illustrative).
HONEST CONTENT (absolute): numbers in mockups are ILLUSTRATIVE plausible examples, never claims. Copy (captions, type, tagline, cta, graphic words) sells the promise and the feeling — it never states figures, delivery times, ratings, user counts, prices, awards, rankings or testimonials the owner did not give. Finance / trading products: no profit, return %, win-rate or "guaranteed" anywhere unless the owner provided real figures; use neutral values. Never real third-party brands, logos or people's likenesses.
PRESET: request.preset (when given) is the owner's chosen look — follow its camera, lens, light, motion, grade and edit grammar in every footage prompt and in the shot lengths.
title: the product name (request.brandKit.name — never change it). The owner's own lines (ownerWishes) are used verbatim where they fit. request.otherVersions lists the versions already planned: yours must differ (another hook and opening shot, another order of the free beats, other screens arrangement, footage prompts, transitions and type). Reply in the owner's language when they wrote in Arabic, else English. Use no tools. Return only the JSON object required by the schema.`;

/** A local plan when the Director cannot answer: the family's grammar, the kit, three screens of the product's kind, type and graphics. */
export function localScratchPlan(o: {kit: BrandKit; fam: StyleFamily; purpose: Purpose; seconds: number; finance: boolean; delivery: boolean}): ScratchPlan {
  const n = o.kit.name, screens: ScratchPlan['screens'] = o.delivery ? [
    {screen: 'TRACKING', device: 'PHONE', title: 'Your order', nav: ['Home', 'Orders', 'Profile'], cards: [{kind: 'ROUTE', title: 'On the way', value: 'Arriving soon', sub: null, items: null, series: null}, {kind: 'AVATAR', title: 'Sam', value: null, sub: 'Your courier', items: null, series: null}, {kind: 'PROGRESS', title: 'Order status', value: '70%', sub: 'Picked up', items: null, series: null}]},
    {screen: 'ORDER_LIST', device: 'PHONE', title: 'Order', nav: ['Home', 'Orders', 'Profile'], cards: [{kind: 'LIST', title: 'Basket', value: null, sub: null, items: ['Fresh bowl | 1', 'Green juice | 2', 'Dessert | 1'], series: null}, {kind: 'BUTTON', title: 'Place order', value: null, sub: null, items: null, series: null}]},
    {screen: 'NOTIFICATIONS', device: 'PHONE', title: 'Updates', nav: ['Home', 'Orders', 'Profile'], cards: [{kind: 'TOAST', title: 'Your order is here', sub: 'Enjoy your meal', value: null, items: null, series: null}, {kind: 'TOAST', title: 'Courier nearby', sub: 'Two streets away', value: null, items: null, series: null}]}]
    : [{screen: 'DASHBOARD', device: 'LAPTOP', title: 'Overview', nav: ['Overview', 'Activity', 'Reports', 'Settings'], cards: [{kind: 'STAT', title: o.finance ? 'Strategies' : 'Projects', value: '12', sub: 'Active', items: null, series: null}, {kind: 'STAT', title: 'Tasks', value: '48', sub: 'This week', items: null, series: null}, {kind: 'CHART', title: o.finance ? 'Equity (illustrative)' : 'Activity', value: null, sub: null, items: null, series: [3, 4, 3.6, 5, 4.8, 6.1, 6, 7.2]}, {kind: 'LIST', title: 'Recent', value: null, sub: null, items: ['Alpha | Ready', 'Bravo | Running', 'Charlie | Draft'], series: null}]},
      {screen: 'SETTINGS', device: 'LAPTOP', title: 'Build', nav: ['Overview', 'Activity', 'Reports', 'Settings'], cards: [{kind: 'INPUT', title: 'Name', value: 'My first setup', sub: null, items: null, series: null}, {kind: 'TOGGLE', title: 'Alerts', value: null, sub: null, items: null, series: null}, {kind: 'TABS', title: 'Mode', value: null, sub: null, items: ['Simple', 'Advanced', 'Expert'], series: null}, {kind: 'BUTTON', title: 'Launch', value: null, sub: null, items: null, series: null}]},
      {screen: 'NOTIFICATIONS', device: 'PHONE', title: 'Alerts', nav: ['Home', 'Alerts', 'Me'], cards: [{kind: 'TOAST', title: 'Everything is running', sub: 'All set', value: null, items: null, series: null}, {kind: 'PROGRESS', title: 'Setup', value: '80%', sub: 'Almost there', items: null, series: null}]}];
  const promise = o.kit.promise || `Meet ${n}`, cam = (k: number) => o.fam.cameras[k % o.fam.cameras.length] as ScratchPlan['shots'][number]['camera'];
  const shots: ScratchPlan['shots'] = [
    {source: 'TYPE', ref: 0, beat: 'HOOK', seconds: 1.8, caption: null, text: [promise.split(/\s+/).slice(0, 6).join(' ')], key: null, highlights: [], camera: cam(0), still: null},
    {source: 'UI_MOCKUP', ref: 1, beat: 'SETUP', seconds: 2.6, caption: null, text: null, key: null, highlights: [1], camera: cam(1), still: null},
    {source: 'MOTION_GRAPHIC', ref: 1, beat: 'BUILD', seconds: 2.4, caption: null, text: null, key: null, highlights: [], camera: cam(2), still: null},
    {source: 'UI_MOCKUP', ref: 2, beat: 'STEP', seconds: 2.4, caption: null, text: null, key: null, highlights: [1, 2], camera: cam(3), still: null},
    {source: 'UI_MOCKUP', ref: 3, beat: 'REVEAL', seconds: 2.4, caption: null, text: null, key: null, highlights: [1], camera: cam(0), still: null},
    {source: 'TYPE', ref: 0, beat: 'CLIMAX', seconds: 1.8, caption: null, text: [`This is ${n}.`], key: n.split(' ')[0], highlights: [], camera: cam(1), still: null},
    {source: 'MOTION_GRAPHIC', ref: 2, beat: 'CLIMAX', seconds: 2.2, caption: null, text: null, key: null, highlights: [], camera: cam(2), still: null}];
  return {treatment: {concept: `${n}: ${promise}`, family: o.fam.id, arc: 'curiosity → clarity → confidence', music: o.fam.music, signature: `${o.fam.highlight.toLowerCase().replace('_', ' ')} on every key card`}, title: n, tagline: null, cta: 'Get started', musicQuery: o.fam.music.split(',')[0],
    screens, footage: [], graphics: [{graphic: o.delivery ? 'ROUTE_MAP' : 'CHART_DRAW', title: null, words: [], value: null, series: null}, {graphic: 'LOGO_BUILD', title: n, words: [], value: null, series: null}], shots};
}

// ── From the plan to media and a concept ─────────────────────────────────────────────────────────────────────────────
export interface ScratchVersion {photos: Photo[]; footage: Clip[]; intel: Map<string, ClipIntel>; concept: Concept; reads: Read[]; clipReads: ClipRead[]; by: string; notes: string[]; plan: ScratchPlan; paidUsd: number}
export interface ScratchCtx {store: Store; projectId: string; filmId: string; purpose: Purpose; aspect: Aspect; seconds: number; kit: BrandKit; fam: StyleFamily; variant: number; profile: StoryProfile; ownerWords: string;
  ownerPhotos: Photo[]; ownerReads: Read[]; ownerClips: Clip[]; ownerClipReads: ClipRead[]; consentId: string | null; otherVersions: unknown[]; finance: boolean; steps: unknown[];
  /** Renders one mockup screen to a PNG file (the film bundle's Mockup composition); returns its path. */ renderScreen: (screen: MockScreen, theme: MockTheme, variant: number, out: string) => Promise<string>;
  work: string; signal?: AbortSignal; onStage: (s: string) => void}
export async function scratchVersion(x: ScratchCtx): Promise<ScratchVersion> {
  const notes: string[] = [], delivery = /\b(deliver|courier|order|food|ride|parcel|shipping|logistic)/i.test(`${x.ownerWords} ${x.kit.promise}`);
  // 1. The Director's treatment and shot list (else the local plan, clearly noted).
  let plan: ScratchPlan, by = 'auto plan (this PC)';
  // The mode, the preset and what can make AI shots (local engine, stock, paid models the mode allows).
  const ai = projectAi(x.store, x.projectId), preset = presetById(ai.preset) ?? presetForFamily(x.fam.id), usable = await usableModels(x.store);
  // The free engine on this PC, from the model registry (no engine is named here).
  const localModel = usable.find(u => u.model.role === 'VIDEO' && u.model.local)?.id ?? null, local = !!localModel;
  const engine = local || usable.some(u => u.model.role === 'STOCK') || (ai.mode !== 'FREE' && usable.some(u => u.model.role === 'VIDEO' && !u.model.local));
  const imageModel = ai.mode !== 'FREE' && usable.some(u => u.model.role === 'IMAGE'), presenter = usable.some(u => u.model.role === 'AVATAR' && (u.model.local ? !!aiSettings(x.store).presenter.photoAssetId : ai.mode !== 'FREE'));
  // A film resumed after a restart keeps its approved plan and cost card: the Director is not asked again, nothing is paid twice.
  const prior = filmCard(x.store, x.projectId, x.filmId, x.variant), reuse = prior && prior.status !== 'CANCELLED' && prior.plan ? ScratchPlanSchema.safeParse(prior.plan) : null;
  x.onStage('The Director writes the treatment and the shot list (from scratch) · 10 %');
  if (reuse?.success) {plan = reuse.data; by = 'the approved plan (resumed)';} else try {
    const got = await askJson(x.store, x.projectId, {schema: ScratchPlanSchema, system: SCRATCH_INSTRUCTIONS, tag: `scratch-plan-${x.variant + 1}`, consentId: null, images: [], timeoutMs: 600_000,
      request: {kind: 'PHOTO_FILM_SCRATCH_PLAN', purpose: x.purpose, aspect: x.aspect, seconds: x.seconds, styleFamily: familyBrief(x.fam), brandKit: {name: x.kit.name, placeholderName: x.kit.placeholder, primary: x.kit.primary, secondary: x.kit.secondary, promise: x.kit.promise, audience: x.kit.audience},
        finance: x.finance, versionNumber: x.variant + 1, otherVersions: x.otherVersions, ...(x.steps.length ? {ownerStory: x.steps} : {}), ...(preset ? {preset: {name: preset.label, idea: preset.idea, prompt: preset.prompt, grammar: preset.grammar}} : {})},
      data: {ownerWishes: x.ownerWords, aiSetup: await aiSetup(x.store, x.projectId), videoEngine: engine ? 'READY' : 'NOT_INSTALLED', aiMode: ai.mode, imageModel: imageModel ? 'CONNECTED' : 'NOT_CONNECTED', presenter: presenter ? 'CONNECTED' : 'NOT_CONNECTED', ownerMedia: {pictures: x.ownerReads.map(q => ({picture: q.photo, shows: q.shows, labels: q.facts.labels.slice(0, 8)})), videos: x.ownerClipReads.map(c => ({video: c.clip, shows: c.shows, seconds: Math.round(c.seconds)}))}}}, x.signal);
    plan = got.data; by = got.by;
  } catch (error) {
    if (x.signal?.aborted) throw error;
    plan = localScratchPlan({kit: x.kit, fam: x.fam, purpose: x.purpose, seconds: x.seconds, finance: x.finance, delivery});
    notes.push(`the Director's from-scratch plan could not be used (${error instanceof Error ? error.message.slice(0, 160) : 'unknown'}) — planned on this PC from your brief (auto plan)`);
  }
  plan = {...plan, title: x.kit.name, treatment: {...plan.treatment, family: x.fam.id}, screens: plan.screens.map(s => honestScreen(s, x.finance, x.ownerWords, notes))};
  // 2. The screens: rendered sharp, saved as engine-drawn pictures with their exact element boxes and an illustrative read.
  const photos: Photo[] = [], reads: Read[] = [], base = x.ownerPhotos.length;
  for (const [i, sc] of plan.screens.entries()) {
    x.onStage(`Drawing product screen ${i + 1} of ${plan.screens.length} (${sc.screen.toLowerCase().replace('_', ' ')}) · 11 %`);
    const theme = themeOf(x.kit, x.fam, x.variant), lay = layoutMock(sc, x.variant + i), file = await x.renderScreen(sc, theme, x.variant + i, join(x.work, `mock-${x.filmId}-${i}.png`));
    const prepared = await preparePhoto(x.store, file, true), byIndex = [...lay.cards].sort((a, b) => a.index - b.index), elements = byIndex.map(pc => frac(lay, pc.box)), tree = layerTree(elements);
    const p: Photo = {id: randomUUID(), projectId: x.projectId, name: `Mockup · ${x.kit.name} · ${sc.title}`.slice(0, 200), order: 1000 + i, addedAt: now(), ...prepared, elements, elementsSource: 'DETECTED', elementsVersion: ELEMENTS_VERSION,
      masks: elements.map(() => null), parents: tree.parents, depths: tree.depths, radii: byIndex.map(pc => Math.min(0.5, theme.radius / Math.max(1, Math.min(pc.box.w, pc.box.h)))), bars: byIndex.filter(pc => pc.card.kind === 'PROGRESS').map(pc => frac(lay, pc.box)), losses: [],
      mockup: {screen: sc, theme, variant: x.variant + i, filmId: x.filmId}};
    savePhoto(x.store, p); photos.push(p);
    const neutral = (c: {title: string; value?: string | null}) => !!c.value && /\d/.test(c.value) && !CLAIM_LABELS.test(c.title) && !(x.finance && (FINANCE_LABELS.test(c.title) || /%|[+−-]\s?\$/.test(c.value)));
    reads.push({photo: base + i + 1, kind: 'SCREEN', shows: `${sc.title} — ${sc.screen.toLowerCase().replace('_', ' ')} screen of ${x.kit.name} (illustrative interface)`, role: 'product screen', step: i + 1, mode: 'OTHER', stage: 'OTHER', use: 'KEY',
      facts: {labels: [sc.title, ...sc.nav, ...sc.cards.map(c => c.title), ...sc.cards.flatMap(c => (c.items ?? []).map(it => it.split('|')[0].trim()))].filter(Boolean).slice(0, 24),
        numbers: byIndex.flatMap((pc, k) => neutral(pc.card) ? [{element: k + 1, value: pc.card.value!.slice(0, 24), label: pc.card.title}] : []).slice(0, 16), rules: [], pairs: [], domain: x.profile.label.toLowerCase(), checked: {labels: [], numbers: []}}, subjects: []});
  }
  // 3. AI shots: the cost router decides per shot — reused from the mood library, the paid model (only after the
  //    owner approves the cost card in the chat), free stock or this PC, else a motion graphic. Shared with media films.
  const used = new Set(plan.shots.filter(s => s.source === 'AI_FOOTAGE').map(s => s.ref)), aspect = x.aspect === '9:16' ? '9:16' as const : x.aspect === '16:9' ? '16:9' as const : '1:1' as const;
  const extra: AiNeed[] = [
    ...plan.shots.flatMap((s, i) => s.source === 'AI_STILL' && s.still ? [{ref: `S${i + 1}`, kind: 'STILL' as const, label: `Background image: ${s.still}`.slice(0, 90), prompt: stillPrompt(s.still, x.fam, preset), seconds: s.seconds, hero: false, subject: s.still, mood: '', aspect}] : []),
    ...plan.shots.flatMap((s, i) => s.source === 'PRESENTER' && s.still ? [{ref: `P${i + 1}`, kind: 'PRESENTER' as const, label: `Presenter: “${s.still.slice(0, 60)}”`, prompt: s.still, script: s.still, seconds: Math.max(2.5, s.seconds), hero: false, subject: 'presenter', mood: '', aspect}] : []).slice(0, 1)];
  const made = await makeAiShots({...x, ownerClipCount: x.ownerClips.length}, {title: `Version ${x.variant + 1} · ${x.fam.label}`, specs: plan.footage.flatMap((spec, k) => used.has(k + 1) ? [{k, spec}] : []), extra, plan, preset, notes, brand: x.kit.name,
    reason: plan.footage.length || extra.length ? null : 'the engine draws every scene (screens, type and motion graphics)'});
  const {footage, intel, clipReads, keptFor, stillFor, presenterFor} = made, costed = made.card;
  // 4. The concept: every shot as a scene of the ordinary pipeline.
  const clean = cleanFor(x.profile), shots: ConceptShot[] = [], ownerFootage = x.ownerClips.filter(c => c.kind === 'FOOTAGE').length, deviceFamilies = ['SMOOTH_3D', 'PRECISE_MINIMAL', 'KEYNOTE_COUNTDOWN'];
  const shown = new Set<number>(), base0 = {why: '', claim: 'NONE', text: null, key: null, swap: null, stack: null, widget: null, textStyle: null, transition: null, techniques: [], footage: null, device: null, clip: null, from: null, to: null, speed: null, follow: false};
  const graphicFor = (s: ScratchPlan['shots'][number]) => {const g = plan.graphics[s.ref - 1] ?? {graphic: 'DATA_LINES' as const, title: null, words: (s.text ?? []).concat(s.caption ? [s.caption] : []).slice(0, 4), value: null, series: null}; return {graphic: g.graphic, title: g.title, words: g.words, value: g.value, series: g.series};};
  for (const [i, s] of plan.shots.entries()) {
    const id = `x${i + 1}`, tune = JSON.stringify({shotSeconds: Math.round(s.seconds * 10) / 10, maxShotSeconds: Math.max(2.8, Math.round(s.seconds * 10) / 10)}), common = {...base0, id, beat: s.beat, camera: s.camera, caption: clean(s.caption), view: {x: 0.1, y: 0.1, w: 0.8, h: 0.8}, highlights: [], tune};
    if (s.source === 'TYPE') {const lines = (s.text ?? (s.caption ? [s.caption] : [])).map(l => clean(l)).filter((l): l is string => !!l); if (lines.length) shots.push({...common, photo: 0, scene: 'TYPE', text: lines, key: clean(s.key), caption: null} as unknown as unknown as ConceptShot); continue;}
    if (s.source === 'UI_MOCKUP' && plan.screens[s.ref - 1]) {
      const n = base + s.ref, p = photos[s.ref - 1], els = p.elements ?? [], sc = plan.screens[s.ref - 1], hs = s.highlights.filter(h => h <= els.length).slice(0, 3);
      const highlights = hs.map(h => {const c = sc.cards[h - 1], r = reads[s.ref - 1], num = r.facts.numbers.find(q => q.element === h);
        return {element: h, region: null, kind: c?.kind === 'CHART' || c?.kind === 'ROUTE' ? 'CHART' : c?.kind === 'BUTTON' || c?.kind === 'TOGGLE' || c?.kind === 'TABS' ? 'GLOW' : num ? 'COUNT' : 'CARD', label: null, value: num?.value ?? null, text: c?.title ?? null, state: 'NEUTRAL', shows: c?.kind === 'CHART' ? 'CHART' : num ? 'NUMBER' : c?.kind === 'BUTTON' ? 'ACTION' : 'OTHER'};});
      const boxes = hs.map(h => els[h - 1]), x0 = Math.min(...boxes.map(b => b.x), 0.3), y0 = Math.min(...boxes.map(b => b.y), 0.3), x1 = Math.max(...boxes.map(b => b.x + b.w), 0.7), y1 = Math.max(...boxes.map(b => b.y + b.h), 0.7);
      const w = Math.min(0.62, Math.max(0.38, x1 - x0 + 0.08)), h = Math.min(0.62, Math.max(0.38, y1 - y0 + 0.08)), view = boxes.length ? {x: Math.min(1 - w, Math.max(0, (x0 + x1) / 2 - w / 2)), y: Math.min(1 - h, Math.max(0, (y0 + y1) / 2 - h / 2)), w, h} : {x: 0.1, y: 0.1, w: 0.8, h: 0.8};
      const device = !shown.has(n) && deviceFamilies.includes(x.fam.id) && x.variant % 2 === 0; shown.add(n);
      shots.push({...common, photo: n, scene: device ? 'DEVICE' : hs.length === 1 ? 'MACRO' : 'FLY', device: device ? sc.device : null, highlights, view} as unknown as unknown as ConceptShot); continue;
    }
    if (s.source === 'AI_STILL' && stillFor.has(i + 1)) {shots.push({...common, photo: 0, scene: 'AI_SCENE', footage: ownerFootage + stillFor.get(i + 1)!} as unknown as ConceptShot); continue;}
    if (s.source === 'PRESENTER') {
      if (presenterFor.has(i + 1)) {shots.push({...common, photo: 0, scene: 'AI_SCENE', footage: ownerFootage + presenterFor.get(i + 1)!, caption: clean(s.caption ?? s.still)} as unknown as ConceptShot); continue;}
      const lines = [s.caption ?? s.still].map(l => clean(l)).filter((l): l is string => !!l); if (lines.length) shots.push({...common, photo: 0, scene: 'TYPE', text: lines, key: clean(s.key), caption: null} as unknown as ConceptShot); continue;
    }
    if (s.source === 'AI_FOOTAGE' && keptFor.has(s.ref)) {shots.push({...common, photo: 0, scene: 'AI_SCENE', footage: ownerFootage + keptFor.get(s.ref)!} as unknown as unknown as ConceptShot); continue;}
    if (s.source === 'OWNER_PICTURE' && x.ownerPhotos[s.ref - 1]) {shots.push({...common, photo: s.ref, scene: 'FLY'} as unknown as unknown as ConceptShot); continue;}
    if (s.source === 'OWNER_VIDEO' && x.ownerClips[s.ref - 1]) {shots.push({...common, photo: 0, scene: 'CLIP', clip: s.ref} as unknown as unknown as ConceptShot); continue;}
    if (s.source === 'AI_STILL') notes.push(`shot ${i + 1}: the background image was not made (no image model in this mode) — drawn as a motion graphic`);
    // MOTION_GRAPHIC, an AI_STILL and an AI footage shot without a kept clip.
    shots.push({...common, photo: 0, scene: 'GRAPHIC', graphic: graphicFor(s.source === 'MOTION_GRAPHIC' ? s : {...s, ref: 0})} as unknown as ConceptShot);
  }
  const fam = x.fam, concept = {treatment: plan.treatment, concept: plan.treatment.concept.slice(0, 48), look: fam.label, logline: plan.treatment.concept.slice(0, 200),
    style: {grade: fam.grade, accent: x.kit.primary, transition: fam.pace < 0.9 ? 'WHIP' : 'FADE', letterbox: false, titleFont: 'BOLD', streaks: 'LOW', particles: 'NONE', camera: fam.pace < 0.95 ? 'BOLD' : 'CALM'},
    title: x.kit.name, tagline: clean(plan.tagline), intro: null, cta: clean(plan.cta), shape: fam.shapes[0], hook: fam.hooks[0], ending: 'TITLE_SLAM', voice: fam.voice, textStyle: fam.textStyles[0], font: fam.font, background: fam.background,
    looks: [], sound: [], techniques: [], notPlaced: [], tune: null, shots, musicQuery: plan.musicQuery || plan.treatment.music, pace: 'NORMAL', montage: []} as unknown as Concept;
  return {photos, footage, intel, concept: scratchCopy(concept, x.ownerWords, notes), reads, clipReads, by, notes, plan, paidUsd: made.paidUsd};
}
/** A cinematography prompt (the video model never gets text, UI, logos, numbers or real people; always bright). The preset fills what the Director left open. */
export function cinePrompt(f: z.infer<typeof FootageSchema>, fam: StyleFamily, preset?: Preset | null) {
  const strip = (t: string) => t.replace(NO_TEXT, '').replace(/\s{2,}/g, ' ').trim(), p = preset?.prompt;
  return [strip(f.subject), strip(f.action), (f.lens || p?.lens) && `${strip(f.lens || p!.lens)} lens`, strip(f.camera || p?.camera || ''), strip(f.lighting || p?.light || ''), p?.motion && `${p.motion} motion`, `${strip(f.mood)} mood`, `${strip(f.grade) || p?.grade || fam.grade.toLowerCase().replace('_', ' ')} colour grade`, 'bright clean exposure, cinematic, high detail, no text'].filter(Boolean).join(', ').slice(0, 590);
}
/** A background-image prompt (no text, logos or real people). */
const stillPrompt = (still: string, fam: StyleFamily, preset?: Preset | null) => [still.replace(NO_TEXT, '').trim(), preset?.prompt.light, preset?.prompt.grade ?? fam.grade.toLowerCase().replace('_', ' '), 'cinematic background, high detail, no text, no logos'].filter(Boolean).join(', ').slice(0, 590);

// ── Round 8: how each AI shot is made ────────────────────────────────────────────────────────────────────────────────
/** What making AI shots needs from a film (a from-scratch version or a film of the owner's media). */
export type ShotCtx = Pick<ScratchCtx, 'store' | 'projectId' | 'filmId' | 'aspect' | 'fam' | 'consentId' | 'work' | 'signal' | 'onStage' | 'variant'> & {/** Clips the film already has (numbering of new clips follows). */ ownerClipCount: number};
export type FootageSpec = z.infer<typeof FootageSchema>;
export interface AiShots {footage: Clip[]; intel: Map<string, ClipIntel>; clipReads: ClipRead[]; keptFor: Map<number, number>; stillFor: Map<number, number>; presenterFor: Map<number, number>; card: CostCard | null; paidUsd: number;
  /** The hybrid hero plates — photo id → {asset id, seconds} (moving backgrounds made from the real screenshot). */ plates: Map<string, {assetId: string; seconds: number}>;
  /** The brand library clips of this version — need ref → {asset id, seconds}. */ brandClips: Map<string, {assetId: string; seconds: number}>}
/**
 * Missing material for one version, through the cost router: one card (a paid total waits for the owner's Approve; a free
 * one says why in one chat line), then per shot reused → paid → free stock / this PC → (nothing kept: a motion graphic).
 * A version resumed after a restart keeps its approved card: nothing is paid twice. keptFor maps a spec's k + 1 → the
 * 1-based number of its clip among the new footage.
 */
export async function makeAiShots(x: ShotCtx, o: {title: string; specs: Array<{k: number; spec: FootageSpec}>; extra: AiNeed[]; plan: unknown; preset: Preset | null; notes: string[]; reason: string | null; brand?: string; cardNotes?: string[]; mode?: 'FREE' | 'SMART' | 'BEST'}): Promise<AiShots> {
  const notes = o.notes, usable = await usableModels(x.store), localModel = usable.find(u => u.model.role === 'VIDEO' && u.model.local)?.id ?? null, local = !!localModel;
  const footage: Clip[] = [], intel = new Map<string, ClipIntel>(), clipReads: ClipRead[] = [], keptFor = new Map<number, number>(), stillFor = new Map<number, number>(), presenterFor = new Map<number, number>();
  const aspect = x.aspect === '9:16' ? '9:16' as const : x.aspect === '16:9' ? '16:9' as const : '1:1' as const, tags = {brand: o.brand ?? x.store.project(x.projectId).title ?? '', style: x.fam.id, film: x.filmId};
  const needs: AiNeed[] = [...o.specs.map(({k, spec}) => ({ref: `F${k + 1}`, kind: 'VIDEO' as const, label: `AI shot ${k + 1}: ${spec.subject}`.slice(0, 90), prompt: cinePrompt(spec, x.fam, o.preset), seconds: spec.seconds, hero: spec.hero, subject: spec.subject, mood: spec.mood, aspect})), ...o.extra];
  const prior = filmCard(x.store, x.projectId, x.filmId, x.variant);
  let costed: CostCard | null = prior && prior.status !== 'CANCELLED' && prior.plan ? prior : await makeCard(x.store, {projectId: x.projectId, filmId: x.filmId, variant: x.variant, title: o.title, needs, tags, localVideo: local, plan: o.plan, reason: o.reason, notes: o.cardNotes, ...(o.mode ? {mode: o.mode} : {})});
  if (costed.status === 'PENDING' || costed.status === 'NEEDS_MORE') costed = await awaitCard(x.store, costed.id, x.signal, x.onStage);
  if (costed.status === 'CANCELLED') throw new AppError('FILM_COST_CANCELLED', 'You cancelled this version at its cost card — nothing was paid.', 409);
  if (costed.status === 'FREE_ONLY') {const free = await makeCard(x.store, {projectId: x.projectId, filmId: x.filmId, variant: x.variant, title: costed.title, needs, tags, localVideo: local, plan: o.plan, mode: 'FREE'}); costed.status = 'SUPERSEDED'; saveCard(x.store, costed); costed = free;}
  if (costed.status === 'APPROVED') {costed.status = 'RUNNING'; saveCard(x.store, costed);}
  const itemOf = (ref: string): CardItem | null => costed?.items.find(i => i.ref === ref) ?? null;
  const keep = async (best: Footage, subject: string, mood: string, k: number, map: Map<number, number>) => {
    const clip: Clip = {id: best.id, kind: 'FOOTAGE', assetId: best.assetId, name: best.name, seconds: best.seconds, width: best.width, height: best.height, generated: true};
    footage.push(clip); map.set(k, footage.length);
    const v = await ensureIntel(x.store, {assetId: clip.assetId, name: clip.name, seconds: clip.seconds, width: clip.width, height: clip.height}).catch(() => null); if (v?.status === 'READY') intel.set(clip.id, v);
    clipReads.push({clip: x.ownerClipCount + footage.length, shows: subject, mood: mood || 'calm', motion: 'SLOW', stage: 'OTHER', step: footage.length, use: 'SUPPORT', ranges: [{from: 0, to: clip.seconds, shows: subject.slice(0, 120), subject: null}], reference: null, id: clip.id, kind: 'FOOTAGE', seconds: clip.seconds});
  };
  const ctxAi: AiCtx = {x, notes, card: costed, aspect, tags};
  // Each paid line of the card shows what really happened — "made · $0.31" or "failed — not charged".
  const outcome = (item: CardItem | null, made: boolean, why?: string) => {
    if (!item || item.source !== 'PAID' || !costed) return;
    const id = costed.id, jobs = aiJobs(x.store, 'card_id=?', id).filter(j => j.idem.startsWith(`${id}:${item.id}:`)), charged = round(jobs.reduce((s, j) => s + spentOf(j), 0)), real = jobs.length > 0 && jobs.every(j => j.state !== 'SUCCEEDED' || j.costUsd != null);
    const money = `$${charged.toFixed(2)}${real ? '' : ' (estimate)'}`, tail = why ? ` (${why.replace(/^[^:]{0,40}:\s*/, '').slice(0, 80)})` : '';
    const c = costCard(x.store, id), it = c.items.find(i => i.id === item.id); if (!it) return;
    it.outcome = made ? `made · ${money}` : charged > 0 ? `failed — ${money} charged${tail}` : `failed — not charged${tail}`; item.outcome = it.outcome;
    saveCard(x.store, c);
  };
  for (const {k, spec} of o.specs) {
    const need = needs.find(n => n.ref === `F${k + 1}`)!, item = itemOf(need.ref);
    let best: Footage | null = null;
    try {
      if (item?.source === 'REUSED' && item.reuseId) best = await reusedShot(ctxAi, item, need);
      else if (item?.source === 'PAID') best = await paidShot(ctxAi, item, need);
      else if (item?.source === 'STOCK') best = await stockShot(ctxAi, item, need);
      const engineId = item?.localModel ?? localModel;
      if (!best && engineId && (item?.source === 'LOCAL' || item?.source !== 'GRAPHIC')) best = await localShot(x, spec, k, need.prompt, notes, engineId);
    } catch (error) {if (x.signal?.aborted) throw error; notes.push(`AI shot ${k + 1}: ${error instanceof Error ? error.message.slice(0, 160) : 'failed'}`); outcome(item, false, error instanceof Error ? error.message : undefined);}
    if (item?.source === 'PAID' && (best || !item.outcome)) outcome(item, !!best && best.generated?.device === 'cloud');
    if (!best) {if (item?.source !== 'GRAPHIC') notes.push(`AI shot ${k + 1}: swapped for a motion graphic`); continue;}
    if (item?.source !== 'REUSED') addMood(x.store, {assetId: best.assetId, projectId: x.projectId, tags: {...tags, mood: spec.mood, subject: spec.subject}, subject: spec.subject, mood: spec.mood, prompt: need.prompt, model: best.generated?.model ?? 'unknown', costUsd: best.generated?.costUsd ?? 0, seconds: best.seconds, aspect});
    await keep(best, spec.subject, spec.mood, k + 1, keptFor);
  }
  const plates = new Map<string, {assetId: string; seconds: number}>();
  for (const n of o.extra.filter(q => q.hybrid)) {
    const item = itemOf(n.ref); if (item?.source !== 'PAID' || !n.photoId) continue;
    try {const got = await paidShot(ctxAi, item, n); outcome(item, !!got); if (got) {plates.set(n.photoId, {assetId: got.assetId, seconds: got.seconds}); notes.push(`${n.label}: made (${item.steps[0]?.modelLabel ?? 'video model'}) — the real card is drawn sharp on top`);}}
    catch (error) {if (x.signal?.aborted) throw error; outcome(item, false, error instanceof Error ? error.message : undefined); notes.push(`${n.label}: ${error instanceof Error ? error.message.slice(0, 160) : 'failed'} — the engine moves the screen itself`);}
  }
  // Brand library clips (intro, logo background) — reused at $0 first, else the paid model after the card; kept in
  // the library with their tags (brand, use, mood) so every later film reuses them.
  const brandClips = new Map<string, {assetId: string; seconds: number}>();
  for (const n of o.extra.filter(q => q.kind === 'VIDEO' && !q.hybrid)) {
    const item = itemOf(n.ref); let got: Footage | null = null;
    try {if (item?.source === 'REUSED' && item.reuseId) got = await reusedShot(ctxAi, item, n); else if (item?.source === 'PAID') {got = await paidShot(ctxAi, item, n); outcome(item, !!got);}}
    catch (error) {if (x.signal?.aborted) throw error; outcome(item, false, error instanceof Error ? error.message : undefined); notes.push(`${n.label}: ${error instanceof Error ? error.message.slice(0, 160) : 'failed'} — the designed stage is used`);}
    if (!got) continue;
    brandClips.set(n.ref, {assetId: got.assetId, seconds: got.seconds});
    if (item?.source !== 'REUSED') addMood(x.store, {assetId: got.assetId, projectId: x.projectId, tags: {...tags, use: n.brandUse ?? 'brand', mood: n.mood, subject: n.subject}, subject: n.subject, mood: n.mood, prompt: n.prompt, model: got.generated?.model ?? 'unknown', costUsd: got.generated?.costUsd ?? 0, seconds: got.seconds, aspect});
    notes.push(`${n.label}: ${item?.source === 'REUSED' ? 'reused from your brand library ($0)' : 'made and kept in your brand library'}`);
  }
  for (const n of o.extra.filter(q => !q.hybrid && q.kind !== 'VIDEO')) {
    const item = itemOf(n.ref), i = Number(n.ref.slice(1));
    // The free presenter on this PC (SadTalker): no card money, so no outcome line.
    if (item?.source === 'LOCAL' && n.kind === 'PRESENTER' && item.localModel) {
      try {const got = await localPresenterShot(ctxAi, item, n); if (got) await keep(got, n.subject, '', i, presenterFor);}
      catch (error) {if (x.signal?.aborted) throw error; notes.push(`${n.label}: ${error instanceof Error ? error.message.slice(0, 160) : 'failed'} — its lines become kinetic type`);}
      continue;
    }
    if (item?.source !== 'PAID') continue;
    try {const got = n.kind === 'STILL' ? await stillShot(ctxAi, item, n) : await presenterShot(ctxAi, item, n); outcome(item, !!got); if (got) await keep(got, n.subject, '', i, n.kind === 'STILL' ? stillFor : presenterFor);}
    catch (error) {if (x.signal?.aborted) throw error; outcome(item, false, error instanceof Error ? error.message : undefined); notes.push(`${n.label}: ${error instanceof Error ? error.message.slice(0, 160) : 'failed'} — drawn without it`);}
  }
  if (costed.status !== 'AUTO_FREE') {const c = costCard(x.store, costed.id); c.status = 'DONE'; c.final = {usd: round(cardSpent(x.store, c.id)), actual: finalActual(x.store, c.id)}; saveCard(x.store, c); costed = c; notes.push(`AI cost of this version: $${c.final.usd.toFixed(2)}${c.final.actual ? '' : ' (estimate)'}`);}
  return {footage, intel, clipReads, keptFor, stillFor, presenterFor, card: costed, paidUsd: costed.final?.usd ?? 0, plates, brandClips};
}
interface AiCtx {x: ShotCtx; notes: string[]; card: CostCard | null; aspect: '16:9' | '9:16' | '1:1'; tags: Record<string, string>}
const finalActual = (store: Store, cardId: string) => {const jobs = aiJobs(store, 'card_id=?', cardId).filter(j => j.state === 'SUCCEEDED'); return jobs.length > 0 && jobs.every(j => j.costUsd != null);};
const stage = async (x: ShotCtx, ext: string) => {const dir = join(x.store.root, 'staging'); await contained(x.store.root, dir); await mkdir(dir, {recursive: true}); return join(dir, `ai-${randomUUID()}${ext}`);};
/** The local engine: 2 candidates per shot (3 for the hero), scored; re-generated once when all fail. */
async function localShot(x: ShotCtx, spec: z.infer<typeof FootageSchema>, k: number, prompt: string, notes: string[], modelId: string): Promise<Footage | null> {
  const r = await resolveModel(modelId); if (!r) return null;
  const aspect = x.aspect === '9:16' ? '9:16' as const : x.aspect === '16:9' ? '16:9' as const : '1:1' as const;
  const same = listFootage(x.store, x.projectId).find(f => f.usable && f.generated?.prompt === prompt);
  if (same) {notes.push(`AI shot ${k + 1}: reused from Media (same prompt, no new generation)`); return same;}
  for (let round = 0; round < 2; round++) {
    const n = spec.hero ? 3 : 2, cands: Footage[] = [];
    for (let c = 0; c < n; c++) {
      x.onStage(`Generating AI footage ${k + 1}: candidate ${c + 1} of ${n}${round ? ' (second try)' : ''} on this PC · 12 %`);
      try {const clip = await runLocal(modelId, r.model, {model: r.model.id, prompt, seconds: spec.seconds, aspect, seed: null}, {projectId: x.projectId, signal: x.signal, onStage: s => x.onStage(`AI footage ${k + 1}, candidate ${c + 1}: ${s}`), tags: {film: x.filmId, family: x.fam.id, shot: String(k + 1), style: x.fam.label}}) as Footage | null;
        if (clip) cands.push(clip);} catch (error) {if (x.signal?.aborted) throw error; notes.push(`AI footage ${k + 1}: a candidate failed (${error instanceof Error ? error.message.slice(0, 100) : 'unknown'})`);}
    }
    const scored = await scoreCandidates(x, cands, prompt), win = scored.filter(q => q.ok).sort((a, b) => b.score - a.score)[0];
    for (const q of scored) if (q !== win) removeFootage(x.store, x.projectId, q.clip.id);
    if (win) {notes.push(`AI footage ${k + 1}: kept the best of ${scored.length} candidate${scored.length > 1 ? 's' : ''} made on this PC (score ${Math.round(win.score)}${win.why ? `; others: ${win.why}` : ''})`); return win.clip;}
    notes.push(`AI footage ${k + 1}: ${scored.length ? `all ${scored.length} candidates failed the checks (${scored.map(q => q.why).filter(Boolean).slice(0, 2).join('; ')})` : 'no candidate was made'}${round ? '' : ' — generating once more'}`);
  }
  return null;
}
/** A shot from the mood library: $0 ("reused, $0"). */
async function reusedShot(c: AiCtx, item: CardItem, need: AiNeed): Promise<Footage | null> {
  c.x.onStage(`${need.label}: reused from your library ($0) · 12 %`);
  const {path, mood} = await reuseMood(c.x.store, item.reuseId!, c.x.projectId);
  const clip = await addGeneratedClip(c.x.store, c.x.projectId, path, `Reused · ${mood.subject}`.slice(0, 80), {tool: `Mood library (first made with ${mood.model})`, date: now().slice(0, 10), rights: 'Reused from your own earlier film — no new cost.'},
    {prompt: mood.prompt, seed: 0, model: mood.model, engine: 'mood library', device: 'reused', tookSeconds: 0, tags: {...c.tags, reused: 'true'}, costUsd: 0});
  c.notes.push(`${need.label}: reused from your library, $0 (saved $${mood.costUsd.toFixed(2)})`);
  return clip.usable ? clip : null;
}
/** Free stock footage (Pexels / Pixabay): the licence and author are recorded on the clip. */
async function stockShot(c: AiCtx, item: CardItem, need: AiNeed): Promise<Footage | null> {
  const r = await resolveModel(item.stockModel ?? ''); if (!r) return null;
  const ctx = await callContext(c.x.store, r.adapter.id, c.x.signal), query = need.subject.replace(NO_TEXT, '').trim().split(/\s+/).slice(0, 6).join(' ');
  c.x.onStage(`Finding free stock footage for “${query}” (${r.adapter.provider}) · 12 %`);
  const req = {model: r.model.id, prompt: query, aspect: need.aspect, seconds: need.seconds}, sub = await r.adapter.submit(ctx, req), res = sub.done ?? await r.adapter.poll(ctx, {providerJobId: sub.providerJobId, model: r.model.id, request: req});
  if (res.state !== 'SUCCEEDED') {c.notes.push(`${need.label}: no matching free stock clip (${r.adapter.provider})`); return null;}
  const dest = await stage(c.x, '.mp4'), file = await r.adapter.download(ctx, {providerJobId: sub.providerJobId, model: r.model.id, request: req}, res, dest);
  const credit = res.credit, clip = await addGeneratedClip(c.x.store, c.x.projectId, file.path, `Stock · ${query}`.slice(0, 80),
    {tool: `${r.adapter.provider}${credit ? ` · ${credit.author}` : ''}`, date: now().slice(0, 10), rights: `${credit?.licence ?? r.adapter.termsNote}${credit?.page ? ` · ${credit.page}` : ''}`},
    {prompt: query, seed: 0, model: r.model.id, engine: r.adapter.provider, device: 'stock', tookSeconds: 0, tags: c.tags, costUsd: 0, providerJobId: sub.providerJobId, licence: credit?.licence ?? r.adapter.termsNote});
  if (!clip.usable) {c.notes.push(`${need.label}: the stock clip showed readable text — not used`); return null;}
  c.notes.push(`${need.label}: free stock footage from ${r.adapter.provider}${credit ? ` by ${credit.author}` : ''} (licence recorded)`);
  return clip;
}
/** A finished provider result as AI footage of the project, with its full record. */
async function asFootage(c: AiCtx, need: AiNeed, step: CardItem['steps'][number], got: Awaited<ReturnType<typeof paidStep>>, name: string, device: 'cloud' | 'local' = 'cloud') {
  const r = await resolveModel(step.model);
  // The provider's file stays in staging, so a failed import is retried
  // (3 tries, a short wait between) before the shot is reported as failed.
  for (let attempt = 0; ; attempt++) {
    try {return await importPaid();}
    catch (error) {if (c.x.signal?.aborted || attempt >= 2) throw new AppError('AI_IMPORT_FAILED', `the ${device === 'local' ? '' : 'paid '}clip was made but could not be imported (${error instanceof Error ? error.message.slice(0, 120) : 'unknown'}); its file is kept in staging`, 500);
      c.notes.push(`${need.label}: importing the paid clip failed (${error instanceof Error ? error.message.slice(0, 80) : 'unknown'}) — retrying`); await new Promise(res => setTimeout(res, 1500 * (attempt + 1)));}
  }
  function importPaid() {return addGeneratedClip(c.x.store, c.x.projectId, got.path, `${name} · ${need.subject}`.slice(0, 80), {tool: step.modelLabel, date: now().slice(0, 10), rights: r?.adapter.termsNote ?? 'See the provider terms.'},
    {prompt: need.prompt, seed: got.seed ?? 0, model: step.model, engine: r?.adapter.provider ?? step.model, device, tookSeconds: 0, tags: c.tags, costUsd: round(got.costUsd), costActual: got.actual, providerJobId: got.providerJobId, resolution: step.resolution ?? null, seconds: step.seconds ?? null, licence: r?.adapter.termsNote ?? null});}
}
/** A paid video shot: a cheap first frame checked first, a draft on the cheap tier when there is one, then ONE final take
 *  (a second take only when the checks fail, and only after the owner approves the extra cost). */
async function paidShot(c: AiCtx, item: CardItem, need: AiNeed): Promise<Footage | null> {
  const x = c.x, card = c.card!, base = {cardId: card.id, projectId: x.projectId, filmId: x.filmId, itemId: item.id, signal: x.signal, onStage: x.onStage};
  let frame: string | null = need.imagePath ?? null;
  if (need.hybrid) {
    const step = item.steps.find(s => s.kind === 'FINAL')!;
    // The screenshot is padded with the brand's dark stage to a shape this model accepts (never stretched);
    // a screen that cannot fit is not sent at all (nothing is charged).
    if (frame && need.imageSize) {
      const shape = plateShape(need.imageSize.w, need.imageSize.h, need.aspect, await imageLimits(x.store, step.model));
      if (!shape.ok) throw new AppError('AI_PLATE_SKIPPED', `not sent — ${shape.why}`, 409);
      frame = await padPlate(x.store, frame, shape, need.stage ?? '#070b14', x.signal);
    }
    const got = await paidStep(x.store, {...base, step, take: 0, request: {model: step.model, prompt: need.prompt, imagePath: frame ?? undefined, aspect: need.aspect, seconds: step.seconds, resolution: step.resolution}, dest: await stage(x, '.mp4')});
    // A plate is never shown sharp (it moves behind the real card), so readable or garbled text in it is no reason to reject it.
    return asFootage(c, need, step, got, 'Hero motion');
  }
  const frameStep = item.steps.find(s => s.kind === 'FRAME'), draftStep = item.steps.find(s => s.kind === 'DRAFT'), finalStep = item.steps.find(s => s.kind === 'FINAL')!;
  if (frameStep) {
    for (let take = 0; take < 2 && !frame; take++) {
      try {
        const got = await paidStep(x.store, {...base, step: frameStep, take, request: {model: frameStep.model, prompt: `${need.prompt}, first frame of a film shot`, aspect: need.aspect, resolution: frameStep.resolution}, dest: await stage(x, '.png')});
        const verdict = await checkFrame(c, got.path, need);
        if (verdict.ok) frame = got.path; else c.notes.push(`${need.label}: first frame ${take + 1} rejected (${verdict.why})`);
      } catch (error) {if (error instanceof NotApproved) {c.notes.push(`${need.label}: another first frame was not approved`); break;} throw error;}
    }
  }
  if (draftStep) {
    const got = await paidStep(x.store, {...base, step: draftStep, take: 0, request: {model: draftStep.model, prompt: need.prompt, imagePath: frame ?? undefined, aspect: need.aspect, seconds: draftStep.seconds, resolution: draftStep.resolution}, dest: await stage(x, '.mp4')});
    const draft = await asFootage(c, need, draftStep, got, 'Draft'), [q] = await scoreCandidates(x, [draft], need.prompt);
    removeFootage(x.store, x.projectId, draft.id);
    if (!q?.ok) {c.notes.push(`${need.label}: the draft failed the checks (${q?.why || 'quality'}) — the final take was not paid; a free alternative is used`); return null;}
  }
  for (let take = 0; take < 2; take++) {
    let got; try {got = await paidStep(x.store, {...base, step: finalStep, take, request: {model: finalStep.model, prompt: need.prompt, imagePath: frame ?? undefined, aspect: need.aspect, seconds: finalStep.seconds, resolution: finalStep.resolution}, dest: await stage(x, '.mp4')});}
    catch (error) {if (error instanceof NotApproved) {c.notes.push(`${need.label}: a second take was not approved`); return null;} throw error;}
    got = await upscaled(c, item, got);
    const clip = await asFootage(c, need, finalStep, got, finalStep.modelLabel.split(' (')[0]), [q] = await scoreCandidates(x, [clip], need.prompt);
    if (q?.ok) {c.notes.push(`${need.label}: ${finalStep.modelLabel}, $${got.costUsd.toFixed(2)}${got.actual ? '' : ' (estimate)'}`); return clip;}
    c.notes.push(`${need.label}: take ${take + 1} failed the checks (${q?.why || 'quality'})`);
    if (take === 1) return clip.usable ? clip : null;
  }
  return null;
}
/** A cheaper size + the free upscale on this PC, when the card planned it (the paid file is kept when the upscale fails). */
async function upscaled<T extends {path: string}>(c: AiCtx, item: CardItem, got: T): Promise<T> {
  const step = item.steps.find(s => s.kind === 'UPSCALE'), r = step ? await resolveModel(step.model) : null; if (!step || !r) return got;
  try {return {...got, path: await runLocal(step.model, r.model, {model: r.model.id}, {projectId: c.x.projectId, signal: c.x.signal, onStage: c.x.onStage, inputPath: got.path, targetHeight: parseInt(step.resolution ?? '1080', 10)}) as string};}
  catch (error) {if (c.x.signal?.aborted) throw error; c.notes.push(`The free upscale did not work (${error instanceof Error ? error.message.slice(0, 80) : 'unknown'}) — the clip is used at the size it was made`); return got;}
}
/** The Director looks at a paid first frame before it is animated (with the owner's image consent); without consent it passes. */
async function checkFrame(c: AiCtx, path: string, need: AiNeed): Promise<{ok: boolean; why: string}> {
  if (!c.x.consentId) return {ok: true, why: ''};
  try {
    // Downscaled (≤ 768 px JPEG): the Director needs to judge the frame, not its full resolution.
    const copy = `${path}.check.jpg`, t = await tools(); await run(t.ffmpeg, ['-v', 'error', '-i', path, '-frames:v', '1', '-vf', "scale='min(768,iw)':-2", '-q:v', '4', '-y', copy], {signal: c.x.signal});
    const asset = await commitFile(c.x.store, copy, 'image/jpeg', {kind: 'AI_FRAME', projectId: c.x.projectId});
    const got = await askJson(c.x.store, c.x.projectId, {schema: z.object({ok: z.boolean(), why: z.string().trim().max(120)}).strict(), system: 'You check one AI-generated first frame before it is animated into a film shot. ok = it matches the shot, looks premium and has no artefacts (warped hands or faces, garbled text, fake logos, a recognisable real person or brand). why = the main problem, or "fine". Use no tools. Return only the JSON object.',
      tag: 'ai-frame-check', consentId: c.x.consentId, images: [{id: asset.id, sha256: asset.sha256, path: asset.path}], request: {kind: 'AI_FRAME_CHECK', shot: need.subject, prompt: need.prompt}, data: {}}, c.x.signal);
    return got.data;
  } catch (error) {if (c.x.signal?.aborted) throw error; return {ok: true, why: ''};}
}
/** A paid background image, held as a short still clip the film's camera moves over. */
async function stillShot(c: AiCtx, item: CardItem, need: AiNeed): Promise<Footage | null> {
  const step = item.steps[0], got = await paidStep(c.x.store, {cardId: c.card!.id, projectId: c.x.projectId, filmId: c.x.filmId, itemId: item.id, step, take: 0, request: {model: step.model, prompt: need.prompt, aspect: need.aspect, resolution: step.resolution}, dest: await stage(c.x, '.png'), signal: c.x.signal, onStage: c.x.onStage});
  const t = await tools(), mp4 = await stage(c.x, '.mp4');
  await run(t.ffmpeg, ['-v', 'error', '-loop', '1', '-i', got.path, '-t', String(Math.max(2, Math.ceil(need.seconds + 0.5))), '-vf', "scale='min(1920,iw)':-2,fps=30,format=yuv420p", '-c:v', 'libx264', '-crf', '18', '-preset', 'veryfast', '-y', mp4], {signal: c.x.signal});
  const clip = await asFootage(c, need, step, {...got, path: mp4}, 'Image');
  return clip.usable ? clip : null;
}
/** The free presenter on this PC: the owner's photo animated by the local engine, speaking in the narration voice. */
async function localPresenterShot(c: AiCtx, item: CardItem, need: AiNeed): Promise<Footage | null> {
  const r = await resolveModel(item.localModel!); if (!r) return null;
  const path = await runLocal(item.localModel!, r.model, {model: r.model.id, script: need.script ?? need.prompt, prompt: need.script ?? need.prompt, aspect: need.aspect}, {projectId: c.x.projectId, signal: c.x.signal, onStage: s => c.x.onStage(`${need.label}: ${s}`)}) as string;
  const step = {kind: 'PRESENTER' as const, model: item.localModel!, modelLabel: r.model.label, usd: 0, stale: false};
  const clip = await asFootage(c, need, step, {path, seed: 0, costUsd: 0, actual: true, providerJobId: 'local'} as Awaited<ReturnType<typeof paidStep>>, 'Presenter', 'local');
  c.notes.push(`${need.label}: presenter clip made on this PC from your photo (free); in the film its lines show as captions — the clip with its voice is in Media`);
  return clip.usable ? clip : (c.notes.push(`${need.label}: the presenter clip showed readable text, so it was not placed`), null);
}
/** A presenter clip from the owner's own (or a stock) avatar; its lines are also shown as captions. */
async function presenterShot(c: AiCtx, item: CardItem, need: AiNeed): Promise<Footage | null> {
  const p = aiSettings(c.x.store).presenter, m = (await resolveModel(item.steps[0].model))?.model;
  // Only presenter models driven by an avatar id need one; prompt-driven ones get the script in their prompt.
  if (!p.avatarId && !m?.inputs.includes('TEXT')) {c.notes.push(`${need.label}: no presenter avatar is chosen (Settings → AI) — shown as kinetic type, nothing paid`); return null;}
  const step = item.steps[0], got = await paidStep(c.x.store, {cardId: c.card!.id, projectId: c.x.projectId, filmId: c.x.filmId, itemId: item.id, step, take: 0, request: {model: step.model, script: need.script ?? need.prompt, prompt: need.script ?? need.prompt, avatarId: p.avatarId ?? undefined, voiceId: p.voiceId ?? undefined, aspect: need.aspect, resolution: step.resolution}, dest: await stage(c.x, '.mp4'), signal: c.x.signal, onStage: c.x.onStage});
  const clip = await asFootage(c, need, step, got, 'Presenter');
  c.notes.push(`${need.label}: presenter clip made (${step.modelLabel}); in the film its lines show as captions — the clip with its voice is in Media`);
  return clip.usable ? clip : (c.notes.push(`${need.label}: the presenter clip showed readable text, so it was not placed`), null);
}
/** Footage candidates scored: the clip intelligence, flicker, readable text (OCR) and — with consent — the Director's artefact check. */
async function scoreCandidates(x: ShotCtx, cands: Footage[], prompt: string): Promise<Array<{clip: Footage; score: number; ok: boolean; why: string}>> {
  const out: Array<{clip: Footage; score: number; ok: boolean; why: string}> = [];
  for (const c of cands) {
    const v = await ensureIntel(x.store, {assetId: c.assetId, name: c.name, seconds: c.seconds, width: c.width, height: c.height}).catch(() => null);
    const segs = v?.status === 'READY' ? v.segments : [], score = segs.length ? segs.reduce((a, g) => a + g.score, 0) / segs.length : 50, flags = [...new Set(segs.flatMap(g => g.flags))];
    const why = [!c.usable ? 'readable text or garbled letters' : null, flags.includes('frozen 1.2 s') ? 'frozen' : null, flags.some(f => f.startsWith('black')) ? 'black frames' : null, flags.includes('shaky') ? 'flicker / unstable' : null].filter(Boolean).join(', ');
    out.push({clip: c, score, ok: c.usable && score >= 60 && !flags.some(f => f.startsWith('black') || f.startsWith('burned')), why});
  }
  // The Director looks at each candidate over time for AI artefacts (warped hands / faces, melting objects, unstable geometry, fake logos).
  if (x.consentId && out.some(q => q.ok)) {
    try {
      const strips = []; for (const q of out) strips.push(await filmstrip(x.store, {id: q.clip.id, kind: 'FOOTAGE', assetId: q.clip.assetId, name: q.clip.name, seconds: q.clip.seconds, width: q.clip.width, height: q.clip.height, generated: true}, x.work, x.consentId));
      const got = await askJson(x.store, x.projectId, {schema: z.object({candidates: z.array(z.object({candidate: z.number().int().min(1), score: z.number().min(0).max(10), artefacts: z.array(z.string().trim().max(60)).max(6)}).strict())}).strict(),
        system: 'You check AI-generated video candidates for a film before one is used. Each image is a filmstrip of one candidate over time. Score each 0-10 for visual quality and list AI artefacts: warped hands or faces, melting or morphing objects, flicker, garbled text or letters, fake logos, unstable geometry, a recognisable real person or brand. Use no tools. Return only the JSON object.',
        tag: 'scratch-footage-check', consentId: x.consentId, images: strips.map(s => ({id: s.id, sha256: s.sha256, path: s.path})), request: {kind: 'PHOTO_FILM_FOOTAGE_CHECK', prompt, candidates: out.map((_, k) => ({candidate: k + 1, image: k + 1}))}, data: {}}, x.signal);
      for (const r of got.data.candidates) {const q = out[r.candidate - 1]; if (!q) continue; q.score = q.score * 0.5 + r.score * 5; if (r.score < 6 || r.artefacts.length >= 2) {q.ok = false; q.why = [q.why, ...r.artefacts].filter(Boolean).join(', ');}}
    } catch (error) {if (x.signal?.aborted) throw error;}
  }
  return out;
}
/** The time AI footage would take on this PC for a plan of n footage shots (n hero), from the engine's measured runs. */
export function footageEstimate(store: Store, shots: number, heroes = 1, seconds = 3, aspect: Aspect = '16:9') {
  const ready = videogenReady(store), size = aspect === '9:16' ? 'VERTICAL' : aspect === '16:9' ? 'WIDE' : 'SQUARE', est = generationEstimate(store, seconds, size), clips = shots * 2 + heroes;
  return {ready, clips, seconds: est.perClip * clips, measured: est.measured, text: ready ? `${shots} AI footage shot${shots === 1 ? '' : 's'} (${clips} candidates) ≈ ${Math.max(1, Math.round(est.perClip * clips / 60))} min on this PC${est.measured ? '' : ' (first estimate — the first clip measures the real speed)'}; no cost (local engine)` : 'AI footage: no engine on this PC — missing shots follow the AI setup (reused from the library, the chosen paid model after the cost card, free stock, else motion graphics)'};
}
export const scratchKey = (photos: Photo[], clips: Clip[]) => hashJson({v: 'scratch-v1', photos: photos.map(p => p.id), clips: clips.map(c => c.id)}).slice(0, 40);
