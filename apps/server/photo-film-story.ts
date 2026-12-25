/**
 * Universal storytelling: the planner used to know one story only — a trading product's rules →
 * verification → results → deployment — and one set of forbidden words (profits, win rates). Every kind of film now has its
 * own story profile: its stages in story order, which stages may open a film, which are the payoff (never the opening, the
 * strongest moments of a cut-down), how strictly scenes follow the order, what a caption's claim needs on screen, and which
 * words may never appear. The content type comes from the media analysis (the Director reads all the media) and the owner can
 * change it in the brief. Shared by the analysis, the planner (schemas and instructions), the scene builder and cut-downs.
 */
export const CONTENT_TYPES = ['SOFTWARE', 'FINANCE', 'TUTORIAL', 'PRODUCT_LAUNCH', 'RESTAURANT', 'FASHION', 'DOCUMENTARY', 'REAL_ESTATE', 'EVENT', 'PERSONAL', 'OTHER'] as const;
export type ContentType = typeof CONTENT_TYPES[number];
/** What a highlighted element shows (screens: rules, results, buttons…; photos: a subject). */
export const SHOWS = ['RULES', 'RESULT', 'CHART', 'NUMBER', 'ACTION', 'STATUS', 'EXECUTION', 'NAME', 'SUBJECT', 'OTHER'] as const;
export type Shows = typeof SHOWS[number];
export interface StoryProfile {
  type: ContentType; label: string;
  /** The stages in story order ('OTHER' is always allowed and sits in the middle). */ stages: readonly string[];
  /** Stages a film may open on. */ open: readonly string[];
  /** The payoff: never the opening; longer holds, bars fill, the strongest moment of a cut-down. */ payoff: readonly string[];
  /** CAUSAL: stage order, then the real step order · STEPS / CHRONOLOGICAL: the step (time) order · FREE: the Director's order. */ order: 'CAUSAL' | 'STEPS' | 'CHRONOLOGICAL' | 'FREE';
  /** What a claim needs from the highlighted elements (else the scene's own stage must be the claim). Extra claims are not stages. */ claims: Record<string, readonly Shows[]>;
  /** Words never shown on screen for this kind of film (with the generic ones). */ forbidden: RegExp | null;
  /** The Director's guidance for this kind of film. */ brief: string;
  /** Music direction words for this kind of film. */ music: string;
}
/** Unverifiable or unsafe claims, for every kind of film. */
const GENERIC = /\b(guarantee[ds]?|risk[- ]free|100 ?% (safe|sure|guaranteed)|miracle|cures?|world'?s best|number one|#1)\b/i;
const P = (p: Omit<StoryProfile, 'stages'> & {stages: string[]}): StoryProfile => ({...p, stages: [...p.stages]});
export const PROFILES: Record<ContentType, StoryProfile> = {
  SOFTWARE: P({type: 'SOFTWARE', label: 'Software product', stages: ['OVERVIEW', 'SETUP', 'FEATURE', 'WORKFLOW', 'RESULT', 'INTEGRATION'], open: ['OVERVIEW', 'SETUP', 'FEATURE'], payoff: ['RESULT'], order: 'CAUSAL',
    claims: {SETUP: ['ACTION', 'RULES'], WORKFLOW: ['ACTION', 'STATUS', 'EXECUTION'], RESULT: ['RESULT', 'CHART', 'NUMBER']}, forbidden: null,
    brief: 'Screens of an app or website. Show what it is, how it is set up and used (the real order of use), then what it produces. A result is never shown before the step that produced it.', music: 'modern technology cinematic'}),
  FINANCE: P({type: 'FINANCE', label: 'Trading / finance product', stages: ['OVERVIEW', 'RULES', 'VERIFICATION', 'RESULTS', 'DEPLOYMENT', 'MONITORING'], open: ['OVERVIEW', 'RULES'], payoff: ['VERIFICATION', 'RESULTS', 'MONITORING'], order: 'CAUSAL',
    claims: {RULES: ['RULES'], VERIFICATION: ['RESULT', 'CHART', 'NUMBER'], RESULTS: ['RESULT', 'CHART', 'NUMBER'], DEPLOYMENT: ['ACTION', 'STATUS', 'EXECUTION'], EXECUTION: ['EXECUTION'], MONITORING: ['STATUS', 'CHART', 'NUMBER', 'EXECUTION'], GROWTH: []},
    forbidden: /%|\b(profit|profits|profitable|win rate|returns?|roi|get rich|passive income)\b/i,
    brief: 'Screens of a trading or finance product. Cause and effect: overview → rules → verification → results → deployment → monitoring. Never call a paper / simulated / backtest screen live or real money; no profits, returns, win rates or percentages in any text you write; GROWTH only over a clearly rising measured chart.', music: 'dark tense cinematic pulse'}),
  TUTORIAL: P({type: 'TUTORIAL', label: 'Tutorial / how-to', stages: ['GOAL', 'PREPARE', 'STEP', 'CHECK', 'RESULT', 'NEXT'], open: ['GOAL', 'PREPARE', 'RESULT'], payoff: ['RESULT'], order: 'STEPS',
    claims: {STEP: ['ACTION', 'RULES', 'OTHER'], CHECK: ['STATUS', 'RESULT'], RESULT: ['RESULT', 'SUBJECT', 'NUMBER']}, forbidden: null,
    brief: 'A how-to. The steps play in their real order (step numbers from the media); each step names one action in plain words. It may open on the finished result as a promise ("this is what you will make"), then go back to step one.', music: 'light warm acoustic upbeat'}),
  PRODUCT_LAUNCH: P({type: 'PRODUCT_LAUNCH', label: 'Product launch', stages: ['TEASE', 'REVEAL', 'DETAIL', 'IN_USE', 'BENEFIT', 'AVAILABILITY'], open: ['TEASE', 'DETAIL'], payoff: ['REVEAL', 'AVAILABILITY'], order: 'FREE',
    claims: {REVEAL: ['SUBJECT', 'NAME'], DETAIL: ['SUBJECT', 'OTHER'], IN_USE: ['ACTION', 'SUBJECT'], BENEFIT: ['SUBJECT', 'RESULT', 'ACTION']}, forbidden: /\b(cheapest|lowest price|free forever)\b/i,
    brief: 'A launch. Tease with details and light before the full reveal; then the product in use and why it matters; end on where to get it. No prices or availability you did not read in the media or the owner\'s words.', music: 'epic modern launch build drop'}),
  RESTAURANT: P({type: 'RESTAURANT', label: 'Restaurant / food', stages: ['ATMOSPHERE', 'PLACE', 'CRAFT', 'DISH', 'PEOPLE', 'INVITATION'], open: ['ATMOSPHERE', 'PLACE', 'CRAFT'], payoff: ['DISH'], order: 'FREE',
    claims: {DISH: ['SUBJECT'], CRAFT: ['SUBJECT', 'ACTION'], PEOPLE: ['SUBJECT']}, forbidden: /\b(healthiest|healthy|cures?|best in (the )?(town|city|country|world))\b/i,
    brief: 'A restaurant or food film. Mood first (the place, light, the kitchen at work), then the dishes as heroes in close macro, the people, and an invitation. Sensory, short words; never health claims or "best in town".', music: 'warm soulful jazz lounge'}),
  FASHION: P({type: 'FASHION', label: 'Fashion / style', stages: ['MOOD', 'LOOK', 'DETAIL', 'MOVEMENT', 'COLLECTION'], open: ['MOOD', 'DETAIL'], payoff: ['COLLECTION', 'LOOK'], order: 'FREE',
    claims: {LOOK: ['SUBJECT'], DETAIL: ['SUBJECT', 'OTHER'], COLLECTION: ['SUBJECT', 'NAME']}, forbidden: null,
    brief: 'A fashion film. Mood and texture first (fabric, detail macros), then the looks as heroes with confident rhythm, ending on the collection name. Minimal words, editorial type.', music: 'stylish minimal electronic runway'}),
  DOCUMENTARY: P({type: 'DOCUMENTARY', label: 'Documentary / story', stages: ['SETTING', 'SUBJECT', 'CONTEXT', 'TENSION', 'TURN', 'RESOLUTION'], open: ['SETTING', 'SUBJECT'], payoff: ['RESOLUTION', 'TURN'], order: 'CHRONOLOGICAL',
    claims: {SUBJECT: ['SUBJECT', 'NAME'], CONTEXT: ['OTHER', 'SUBJECT', 'NUMBER'], RESOLUTION: ['SUBJECT', 'RESULT']}, forbidden: null,
    brief: 'A documentary. Honest and chronological (step = time order): where we are, who it is about, the context, the tension, the turn, the resolution. Plain factual words only from the media or the owner; no invented quotes.', music: 'emotional documentary piano strings'}),
  REAL_ESTATE: P({type: 'REAL_ESTATE', label: 'Real estate / place', stages: ['EXTERIOR', 'ARRIVAL', 'LIVING', 'DETAIL', 'VIEW', 'LOCATION'], open: ['EXTERIOR', 'ARRIVAL', 'VIEW'], payoff: ['VIEW'], order: 'CAUSAL',
    claims: {LIVING: ['SUBJECT'], DETAIL: ['SUBJECT', 'OTHER'], VIEW: ['SUBJECT']}, forbidden: /\b(cheapest|bargain|investment return|appreciat\w+)\b/i,
    brief: 'A walkthrough of a place in the order a visitor experiences it: outside, arrival, the living spaces, the details, the view, the location. Calm gliding camera; no prices or investment claims.', music: 'elegant ambient piano uplifting'}),
  EVENT: P({type: 'EVENT', label: 'Event', stages: ['ANTICIPATION', 'ARRIVAL', 'MOMENT', 'PEOPLE', 'HIGHLIGHT', 'AFTER'], open: ['ANTICIPATION', 'ARRIVAL'], payoff: ['HIGHLIGHT'], order: 'CHRONOLOGICAL',
    claims: {MOMENT: ['SUBJECT'], PEOPLE: ['SUBJECT'], HIGHLIGHT: ['SUBJECT', 'ACTION']}, forbidden: null,
    brief: 'An event recap in time order: the build-up, arrival, the moments and people, the highlight, the afterglow. Energetic cuts on the music, short words.', music: 'energetic festival anthem'}),
  PERSONAL: P({type: 'PERSONAL', label: 'Personal / memories', stages: ['BEGINNING', 'MOMENTS', 'MILESTONE', 'TOGETHER', 'NOW'], open: ['BEGINNING'], payoff: ['MILESTONE', 'NOW'], order: 'CHRONOLOGICAL',
    claims: {MILESTONE: ['SUBJECT', 'NAME'], TOGETHER: ['SUBJECT']}, forbidden: null,
    brief: 'Personal memories in time order, warm and unhurried. Words only from the owner; never invent names, dates or feelings.', music: 'warm nostalgic acoustic piano'}),
  OTHER: P({type: 'OTHER', label: 'Other', stages: ['OPEN', 'CONTEXT', 'DETAIL', 'PEAK', 'CLOSE'], open: ['OPEN', 'CONTEXT', 'DETAIL'], payoff: ['PEAK'], order: 'FREE',
    claims: {PEAK: ['SUBJECT', 'RESULT', 'NUMBER', 'CHART']}, forbidden: null,
    brief: 'Find the clearest story in the media: an opening that says what this is, context, details, a peak, a close.', music: 'cinematic inspiring'}),
};
export const profileOf = (type: string | null | undefined): StoryProfile => PROFILES[(CONTENT_TYPES as readonly string[]).includes(type ?? '') ? type as ContentType : 'OTHER'];
/** What a caption may claim: a stage, an extra claim of the profile, or NONE. */
export const claimsOf = (p: StoryProfile) => [...new Set([...p.stages, ...Object.keys(p.claims), 'NONE'])] as [string, ...string[]];
/** A stage read by the Director, made safe for this profile (an unknown stage is OTHER). */
export const stageIn = (p: StoryProfile, stage: string | null | undefined) => stage && p.stages.includes(stage) ? stage : 'OTHER';
/** The position of a stage in the story (OTHER sits in the middle). */
export const stageRank = (p: StoryProfile, stage: string | null | undefined) => {const i = stage ? p.stages.indexOf(stage) : -1; return i >= 0 ? i : (p.stages.length - 1) / 2;};
/** Is a claim proven by what the scene shows? (its own stage, or a highlighted element that shows what the claim needs) */
export function supports(p: StoryProfile, claim: string | null | undefined, e: {shows: Array<Shows | undefined>; stage?: string; rising: boolean}) {
  const c = claim ?? 'NONE'; if (c === 'NONE') return true;
  if (c === 'GROWTH') return e.rising;
  if (e.stage === c) return true;
  const need = p.claims[c]; return !!need?.length && e.shows.some(x => !!x && need.includes(x));
}
/** Words shown in a film: trimmed, and never a forbidden claim of this kind of film. */
export const cleanFor = (p: StoryProfile) => (s: string | null | undefined) => {const v = (s ?? '').replace(/\s+/g, ' ').trim(); return v && !GENERIC.test(v) && !p.forbidden?.test(v) ? v : null;};
/** The profiles in a compact text for the Director (analysis and planning). */
export const profilesText = () => CONTENT_TYPES.map(t => {const p = PROFILES[t]; return `${t} (${p.label}): stages ${p.stages.join(' → ')}; opens on ${p.open.join('/')}; payoff ${p.payoff.join('/') || 'none'}.`;}).join('\n');
