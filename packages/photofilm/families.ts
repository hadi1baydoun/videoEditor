/**
 * The STYLE FAMILY library. A family is a whole film grammar — its camera set,
 * pacing, typography, transition set, highlight style, music mood and (always bright) colour treatment. The Director writes a
 * treatment inside one family; versions of one request each get a different family (unless the owner fixed one), so they differ
 * in camera, rhythm, type, cuts, highlights and music — not only in colour. Universal: nothing here names a product or brand.
 */
import type {Archetype, Grade} from './types.js';

export const HIGHLIGHT_STYLES = ['LIFT', 'FOCUS_PULL', 'LIGHT_SWEEP', 'EDGE_TRACE', 'NUMBER_PULSE', 'MAGNIFY'] as const;
export type HighlightStyle = typeof HIGHLIGHT_STYLES[number];
export const FAMILY_IDS = ['PRECISE_MINIMAL', 'SPORT_MOTIVATION', 'MYSTERY_REVEAL', 'SMOOTH_3D', 'KEYNOTE_COUNTDOWN', 'KINETIC_TYPE', 'DOCUMENTARY_PROOF', 'HIGH_ENERGY_HYPE'] as const;
/** Each style family's logo sting (every sting also settles from scale + blur, blooms and gathers light). */
export const FAMILY_STING: Record<typeof FAMILY_IDS[number], string> = {PRECISE_MINIMAL: 'LINE_DRAW', SPORT_MOTIVATION: 'PARTICLE_ASSEMBLE', MYSTERY_REVEAL: 'LIGHT_SWEEP', SMOOTH_3D: 'GLASS_EXTRUDE', KEYNOTE_COUNTDOWN: 'LINE_DRAW', KINETIC_TYPE: 'PARTICLE_ASSEMBLE', DOCUMENTARY_PROOF: 'LIGHT_SWEEP', HIGH_ENERGY_HYPE: 'PARTICLE_ASSEMBLE'};
export type FamilyId = typeof FAMILY_IDS[number];
export interface StyleFamily {
  id: FamilyId; label: string; idea: string;
  /** The engine grammar the family maps to (camera rig limits, letterbox, shake) and the combo the Director starts from. */
  archetype: Archetype; cameras: string[]; transitions: string[]; textStyles: string[]; hooks: string[]; shapes: string[]; voice: string; look: string;
  /** Pace multiplier of shot lengths (lower = faster) and the typical shot length (s). */ pace: number; shotSeconds: number;
  highlight: HighlightStyle; font: string; bodyFont: string; grade: Grade; background: 'NEBULA' | 'WORLD_STAGE' | 'AURORA' | 'GRID' | 'FROSTED';
  music: string; energy: 'CALM' | 'STEADY' | 'BUILDING' | 'DRIVING' | 'EPIC';
  /** Words in the owner's request that pick this family. */ words: RegExp;
}
export const FAMILIES: Record<FamilyId, StyleFamily> = {
  PRECISE_MINIMAL: {id: 'PRECISE_MINIMAL', label: 'Precise minimal product reveal', idea: 'Calm, exact, lots of air: one element at a time traced and lifted, white space, restrained type.',
    archetype: 'APPLE', cameras: ['DOLLY_IN', 'TRUCK', 'CRANE_UP', 'STATIC_HOLD'], transitions: ['GLIDE', 'MATCH_CUT', 'LUMA_WIPE'], textStyles: ['MASK_REVEAL', 'TRACKING_EXPAND', 'BLUR_IN'], hooks: ['EMERGE', 'TITLE_FIRST'], shapes: ['PRODUCT_DEMO', 'ONE_TAKE'], voice: 'APPLE_RESTRAINT', look: 'HIGH_KEY_CLEAN',
    pace: 1.1, shotSeconds: 2.6, highlight: 'EDGE_TRACE', font: 'MANROPE', bodyFont: 'INTER', grade: 'HIGH_KEY_CLEAN', background: 'FROSTED', music: 'minimal elegant electronic ambient pulse, soft piano, clean rise', energy: 'STEADY', words: /\b(minimal|clean|precise|apple|elegant|simple)\b/i},
  SPORT_MOTIVATION: {id: 'SPORT_MOTIVATION', label: 'Bold sport-style motivational', idea: 'Athletic energy: hard cuts on drums, huge words, the product as the training ground for a win.',
    archetype: 'KINETIC', cameras: ['FPV_SWEEP', 'CRASH_ZOOM', 'TRUCK', 'CRANE_DOWN'], transitions: ['SMASH_CUT', 'WHIP', 'FLASH_FRAME'], textStyles: ['SLAM', 'KINETIC_STACK', 'HERO_WORD'], hooks: ['PATTERN_INTERRUPT', 'PROBLEM_LINE'], shapes: ['MANIFESTO', 'PROBLEM_SOLUTION'], voice: 'KINETIC_IMPERATIVE', look: 'BLOOM',
    pace: 0.82, shotSeconds: 1.8, highlight: 'LIFT', font: 'BEBAS_NEUE', bodyFont: 'INTER', grade: 'WARM_GOLD', background: 'WORLD_STAGE', music: 'epic sport anthem drums stomps claps rising brass', energy: 'DRIVING', words: /\b(sport|athlet|nike|motivat|champion|grind|hustle)\w*/i},
  MYSTERY_REVEAL: {id: 'MYSTERY_REVEAL', label: 'Mystery teaser → big reveal', idea: 'Fragments first — details, half-seen numbers, a question — then everything resolves in one bright reveal.',
    archetype: 'FINCHER', cameras: ['RACK_FOCUS', 'DOLLY_IN', 'TRACK_REVEAL', 'STATIC_HOLD'], transitions: ['LIGHT_LEAK', 'FLARE_WIPE', 'CUT'], textStyles: ['SCRAMBLE', 'TYPEWRITER', 'MASK_REVEAL'], hooks: ['MYSTERY_REVEAL', 'QUESTION'], shapes: ['TEASER', 'NARRATIVE_CONTRACT'], voice: 'FINCHER_COLD', look: 'ANAMORPHIC_FLARE',
    pace: 1, shotSeconds: 2.3, highlight: 'FOCUS_PULL', font: 'SPACE_GROTESK', bodyFont: 'INTER', grade: 'COLD_STEEL', background: 'AURORA', music: 'mysterious cinematic pulse ticking build to a bright reveal hit', energy: 'BUILDING', words: /\b(myster|teaser|tease|reveal|secret|coming soon)\w*/i},
  SMOOTH_3D: {id: 'SMOOTH_3D', label: 'Smooth 3D product film', idea: 'One continuous floating camera through layered glass cards; parallax, depth and soft light.',
    archetype: 'APPLE', cameras: ['ORBIT', 'ARC', 'BULLET_ORBIT', 'DOLLY_OUT'], transitions: ['GLIDE', 'MORPH_CUT', 'BLUR_ZOOM'], textStyles: ['BLUR_IN', 'GRADIENT_SHIMMER', 'STAGGER_WORD'], hooks: ['EMERGE', 'CAPABILITY_LINE'], shapes: ['ONE_TAKE', 'FEATURE_MONTAGE'], voice: 'LUXURY_MINIMAL', look: 'BLOOM',
    pace: 1.05, shotSeconds: 2.5, highlight: 'LIFT', font: 'SORA', bodyFont: 'INTER', grade: 'CLEAN_BRIGHT', background: 'WORLD_STAGE', music: 'smooth modern electronic, airy pads, steady groove, uplifting', energy: 'STEADY', words: /\b(3d|smooth|float|glass|depth|spatial)\b/i},
  KEYNOTE_COUNTDOWN: {id: 'KEYNOTE_COUNTDOWN', label: 'Keynote countdown', idea: 'A stage-show list: numbered beats ("01 … 04") each landing one capability, building to the launch.',
    archetype: 'APPLE', cameras: ['PEDESTAL', 'DOLLY_IN', 'TRUCK', 'CRANE_UP'], transitions: ['CLOCK_WIPE', 'SLIDE', 'GLIDE'], textStyles: ['STAGGER_CENTER', 'TRACKING_EXPAND', 'UNDERLINE_DRAW'], hooks: ['COUNTDOWN_OPEN', 'TITLE_FIRST'], shapes: ['COUNTDOWN', 'FEATURE_MONTAGE'], voice: 'APPLE_RESTRAINT', look: 'HIGH_KEY_CLEAN',
    pace: 0.95, shotSeconds: 2.2, highlight: 'NUMBER_PULSE', font: 'ARCHIVO', bodyFont: 'INTER', grade: 'HIGH_KEY_CLEAN', background: 'GRID', music: 'keynote launch electronic, confident beat, bright synths, countdown build', energy: 'BUILDING', words: /\b(keynote|countdown|launch event|top \d|numbered|\d+ (things|reasons|features))\b/i},
  KINETIC_TYPE: {id: 'KINETIC_TYPE', label: 'Kinetic typography', idea: 'Words lead: the copy moves on every beat and the screens answer each line as proof.',
    archetype: 'KINETIC', cameras: ['WHIP_PAN', 'PUSH_3D', 'TRUCK', 'DOLLY_IN'], transitions: ['SLIDE', 'WHIP', 'PUNCH'], textStyles: ['KINETIC_STACK', 'STAGGER_CHAR', 'WORD_SWAP', 'SPRING_POP'], hooks: ['CAPABILITY_LINE', 'PATTERN_INTERRUPT'], shapes: ['MANIFESTO', 'AIDA'], voice: 'KINETIC_IMPERATIVE', look: 'HIGH_KEY_CLEAN',
    pace: 0.88, shotSeconds: 1.9, highlight: 'LIGHT_SWEEP', font: 'ARCHIVO_BLACK', bodyFont: 'INTER', grade: 'SYNTH_PURPLE', background: 'GRID', music: 'punchy modern electronic pop, tight drums, rhythmic stabs', energy: 'DRIVING', words: /\b(kinetic|typograph|text[- ]led|words?)\b/i},
  DOCUMENTARY_PROOF: {id: 'DOCUMENTARY_PROOF', label: 'Documentary proof', idea: 'Honest and grounded: real screens shown plainly, magnified details, the proof speaks for itself.',
    archetype: 'FINCHER', cameras: ['DOLLY_IN', 'TILT', 'TRACK_REVEAL', 'STATIC_HOLD'], transitions: ['CUT', 'J_CUT', 'MATCH_CUT'], textStyles: ['TYPEWRITER', 'STAGGER_LINE', 'ARRIVE'], hooks: ['PROBLEM_LINE', 'QUESTION'], shapes: ['PROOF_EARLY', 'BEFORE_AFTER_BRIDGE'], voice: 'DOCUMENTARY_HONEST', look: 'FILM_GRAIN',
    pace: 1.12, shotSeconds: 2.7, highlight: 'MAGNIFY', font: 'INTER', bodyFont: 'INTER', grade: 'CLEAN_BRIGHT', background: 'FROSTED', music: 'documentary underscore, warm piano, light strings, honest and hopeful', energy: 'CALM', words: /\b(documentar|honest|proof|real story|explain)\w*/i},
  HIGH_ENERGY_HYPE: {id: 'HIGH_ENERGY_HYPE', label: 'High-energy hype', idea: 'Fast, loud, fun: montage bursts, punch-ins and flashes on every hit, a huge drop into the title.',
    archetype: 'KINETIC', cameras: ['CRASH_ZOOM', 'WHIP_PAN', 'FPV_SWEEP', 'BULLET_ORBIT'], transitions: ['FLASH', 'GLITCH', 'WHIP', 'BLUR_ZOOM'], textStyles: ['SLAM', 'SPRING_POP', 'HERO_WORD'], hooks: ['PATTERN_INTERRUPT', 'TITLE_FIRST'], shapes: ['FEATURE_MONTAGE', 'AIDA'], voice: 'PLAYFUL', look: 'BLOOM',
    pace: 0.78, shotSeconds: 1.7, highlight: 'NUMBER_PULSE', font: 'BEBAS_NEUE', bodyFont: 'SPACE_GROTESK', grade: 'SYNTH_PURPLE', background: 'AURORA', music: 'high energy hype trap edm drop, heavy bass hits, risers', energy: 'EPIC', words: /\b(hype|energetic|high[- ]energy|fast|loud|tiktok|viral)\b/i},
};
/** The family the owner's words fix (null when they fixed none). */
export function familyFromWords(text: string | null | undefined): FamilyId | null {
  const t = text ?? '';
  for (const id of FAMILY_IDS) if (FAMILIES[id].words.test(t) || t.toUpperCase().includes(id)) return id;
  return null;
}
/**
 * Families for n versions: the owner's fixed family for all, else a different family per version, avoiding the families of the
 * project's recent films first, ordered so the first fits the purpose. Deterministic per seed.
 */
export function assignFamilies(n: number, fixed: FamilyId | null, recent: string[], purpose: string, seed = 0): FamilyId[] {
  if (fixed) return Array.from({length: n}, () => fixed);
  const fit: Record<string, FamilyId[]> = {TRAILER: ['MYSTERY_REVEAL', 'SMOOTH_3D', 'HIGH_ENERGY_HYPE', 'KINETIC_TYPE'], PROMO: ['HIGH_ENERGY_HYPE', 'KINETIC_TYPE', 'SPORT_MOTIVATION', 'SMOOTH_3D'], MOTIVATION: ['SPORT_MOTIVATION', 'KINETIC_TYPE', 'DOCUMENTARY_PROOF', 'MYSTERY_REVEAL'], PRODUCT: ['PRECISE_MINIMAL', 'KEYNOTE_COUNTDOWN', 'SMOOTH_3D', 'DOCUMENTARY_PROOF']};
  const first = fit[purpose] ?? [], rest = FAMILY_IDS.filter(f => !first.includes(f)), rot = (a: FamilyId[]) => a.map((_, j) => a[(j + seed) % a.length]);
  const pool = [...rot(first), ...rot(rest)], fresh = pool.filter(f => !recent.includes(f)), order = [...fresh, ...pool.filter(f => recent.includes(f))];
  return Array.from({length: n}, (_, i) => order[i % order.length]);
}
/** What the Director reads about a family (its grammar, in words and catalogue ids). */
export const familyBrief = (f: StyleFamily) => ({family: f.id, label: f.label, idea: f.idea, cameraSet: f.cameras, transitionSet: f.transitions, textStyles: f.textStyles, hooks: f.hooks, shapes: f.shapes, voice: f.voice,
  typicalShotSeconds: f.shotSeconds, highlightStyle: f.highlight, typography: `${f.font} display + ${f.bodyFont} text`, musicMood: f.music, colour: `${f.grade} — always bright, clean exposure`});
