/**
 * Director engine v3: ONE source of truth for every technique
 * the photo-film engine can use and for every adjustable number.
 *
 * - The technique catalogue drives the Director's schema enums, the compact catalogue text in the film Director's and the
 *   chat's instructions, the pre-flight style/story options and the coverage report ("Used / Not possible (why)").
 *   Adding a technique later = one entry here + its renderer piece; both Directors see it automatically.
 * - `DEFAULT_TUNE` holds every default number and choice of the engine (
 *   nothing hard-coded). `FilmTune` overrides it per film and per scene; the owner (scene editor), the chat (tuneFilm,
 *   filmMusic, export) and the Director (the plan) all write the same keys with the same ranges (`cleanTune`).
 * - Rules are not settings and cannot be tuned away: the data / grounding rule, no result or number openings, consent before
 *   images leave the PC, no fake AI-footage claims, subscription-only providers, no default blur.
 *
 * This file is plain TypeScript (no zod, no React) so the server planner, the Remotion bundle and the web editor share it.
 */
import type {Archetype, Purpose} from './types.js';
import {FAMILY_IDS, HIGHLIGHT_STYLES} from './families.js';

// ── The tune: every adjustable value, with its range and default ─────────────────────────────────────────────────────
type NumSpec = {kind: 'num'; min: number; max: number; def: number; group: TuneGroup; label: string};
type EnumSpec = {kind: 'enum'; values: readonly string[]; def: string; group: TuneGroup; label: string};
type BoolSpec = {kind: 'bool'; def: boolean; group: TuneGroup; label: string};
type HexSpec = {kind: 'hex'; def: string; group: TuneGroup; label: string};
export type TuneGroup = 'camera' | 'type' | 'look' | 'count' | 'sound' | 'pace' | 'layers' | 'music' | 'output' | 'footage' | 'rules';
const num = (group: TuneGroup, label: string, min: number, max: number, def: number): NumSpec => ({kind: 'num', min, max, def, group, label});
const pick = <T extends string>(group: TuneGroup, label: string, values: readonly T[], def: T): EnumSpec => ({kind: 'enum', values, def, group, label});
const bool = (group: TuneGroup, label: string, def: boolean): BoolSpec => ({kind: 'bool', def, group, label});

export const EASINGS = ['SMOOTH', 'GENTLE', 'SNAPPY', 'LINEAR', 'SPRING'] as const;
export const CAPTION_PLACES = ['AUTO', 'BOTTOM_CENTER', 'BOTTOM_LEFT', 'TOP_CENTER', 'BESIDE'] as const;
export const BACKGROUNDS = ['AUTO', 'NEBULA', 'WORLD_STAGE', 'AURORA', 'GRID', 'FROSTED'] as const;
export const ENERGIES = ['AUTO', 'CALM', 'STEADY', 'BUILDING', 'DRIVING', 'EPIC'] as const;
export type Energy = Exclude<typeof ENERGIES[number], 'AUTO'>;
export const RESOLUTIONS = ['1080', '1440', '2160'] as const;
export const FPS_CHOICES = ['24', '30', '60'] as const;
export const FONT_IDS = ['AUTO', 'BAHNSCHRIFT', 'INTER', 'SPACE_GROTESK', 'SORA', 'ARCHIVO', 'ARCHIVO_BLACK', 'BEBAS_NEUE', 'MANROPE', 'PLAYFAIR', 'JETBRAINS_MONO', 'GEORGIA'] as const;
export type FontId = Exclude<typeof FONT_IDS[number], 'AUTO'>;
export const GRADE_IDS = ['AUTO', 'NEON_DARK', 'CLEAN_BRIGHT', 'WARM_GOLD', 'COLD_STEEL', 'SYNTH_PURPLE', 'NOIR', 'BLEACH_BYPASS', 'HIGH_KEY_CLEAN'] as const;

export const TUNE_SPEC = {
  // Camera (§15): one smooth path per shot, still while reading, zoom in one direction only.
  cameraSpeed: num('camera', 'Camera speed', 0.5, 2, 1),
  cameraIntensity: num('camera', 'Camera angle strength', 0, 1.5, 1),
  zoomMax: num('camera', 'Largest zoom on a screen (× its full width)', 1, 4, 2.6),
  // A screenshot is never framed whole — the camera always sits at least zoomFloor × in, reads
  // at holdZoom × or closer, and the active card fills cardFill of the frame width.
  zoomFloor: num('camera', 'Smallest zoom on a screen, ever (× its full width)', 1, 2.5, 1.35),
  holdZoom: num('camera', 'Smallest zoom while reading (× its full width)', 1, 3, 1.6),
  cardFill: num('camera', 'Active card width (of the frame)', 0.45, 0.75, 0.6),
  chaseZoom: num('camera', 'Chart chase zoom (× the screen width)', 1.4, 4, 2.2),
  chaseBackZoom: num('camera', 'Chart chase pull-back zoom', 1, 3, 1.5),
  pushAmount: num('camera', 'How far a push travels', 1, 1.8, 1.28),
  holdSeconds: num('camera', 'Reading hold per element (s)', 0.8, 5, 1.7),
  resultHoldSeconds: num('camera', 'Reading hold on results, charts and numbers (s)', 1.5, 6, 2.8),
  easing: pick('camera', 'Camera easing', EASINGS, 'SMOOTH'),
  perspective: num('camera', 'Lens perspective', 0.4, 2.5, 1),
  dofBand: num('camera', 'Depth-of-field band', 0.3, 2.5, 1),
  readingStill: bool('camera', 'Camera still while reading', true),
  maxCameraSpeed: num('camera', 'Fastest camera move (frame widths / s)', 0.2, 4, 1.4),
  guardReversal: num('camera', 'Motion guard: zoom reversal tolerance', 0, 0.05, 0.004),
  guardJump: num('camera', 'Motion guard: largest frame-to-frame jump', 0.005, 0.2, 0.05),
  guardHold: num('camera', 'Motion guard: largest movement per frame while text is read (frame widths)', 0.0002, 0.01, 0.0012),
  minElementWidth: num('camera', 'Smallest element width in a shot (of the frame)', 0.15, 0.7, 0.35),
  macroElementWidth: num('camera', 'Element width in a MACRO (of the frame)', 0.3, 0.95, 0.65),
  continuity: bool('camera', 'A cut to the same screen continues the move', true),
  moveSeconds: num('camera', 'Camera move length (s)', 0.3, 3, 1.1),
  overshoot: num('camera', 'Overshoot on presses and spring text (never the camera)', 0, 0.06, 0.06),
  // Type (§1, §10F, §12, §13).
  typeScale: num('type', 'Text size', 0.6, 1.6, 1),
  typeStyle: pick('type', 'Text animation', ['AUTO', 'ARRIVE', 'SLAM', 'STAGGER_CHAR', 'STAGGER_WORD', 'STAGGER_LINE', 'STAGGER_CENTER', 'STAGGER_RANDOM', 'MASK_REVEAL', 'SPLIT_LINE', 'TYPEWRITER', 'SCRAMBLE', 'BLUR_IN', 'TRACKING_EXPAND', 'KINETIC_STACK', 'HIGHLIGHT_SWEEP', 'UNDERLINE_DRAW', 'OUTLINE_TO_FILL', 'FLIP_3D', 'WAVE', 'SPRING_POP', 'WORD_SWAP', 'GRADIENT_SHIMMER', 'HERO_WORD', 'NEON_FLICKER'], 'AUTO'),
  font: pick('type', 'Font', FONT_IDS, 'AUTO'),
  captionPlace: pick('type', 'Caption place', CAPTION_PLACES, 'AUTO'),
  captionIn: num('type', 'Caption in after the cut (s)', 0.05, 1, 0.15),
  captionOut: num('type', 'Caption gone before the cut (s)', 0.05, 1, 0.2),
  staggerMs: num('type', 'Stagger per letter / word (ms)', 10, 160, 45),
  // Look (§7, §10H).
  glow: num('look', 'Glow', 0, 1, 0.65),
  bloom: num('look', 'Bloom', 0, 1, 0.28),
  haze: num('look', 'Haze', 0, 1, 0.3),
  grain: num('look', 'Film grain', 0, 1, 0.12),
  flare: num('look', 'Lens flare', 0, 1, 0.5),
  halation: num('look', 'Halation', 0, 1, 0.2),
  vignette: num('look', 'Vignette', 0, 1, 0.5),
  fibres: num('look', 'Light fibres', 0, 1, 1),
  particles: num('look', 'Particles', 0, 1, 0.5),
  pulse: num('look', 'Music pulse on lights (never the camera)', 0, 0.15, 0.1),
  motionBlur: num('look', 'Motion blur on fast moves', 0, 1, 0.5),
  chromatic: num('look', 'Chromatic edges on fast moves', 0, 1, 0.3),
  sheen: num('look', 'Glass sheen', 0, 1, 1),
  reflection: num('look', 'Floor / slab reflection', 0, 0.5, 0.18),
  darkLift: num('look', 'Exposure lift of dark screens behind raised cards', 1, 1.4, 1.15),
  brightDim: num('look', 'Dimming of bright screens behind raised cards', 0, 0.9, 0.75),
  baseBlur: num('look', 'Blur of bright screens behind raised cards (px)', 0, 6, 3.5),
  grade: pick('look', 'Colour grade', GRADE_IDS, 'AUTO'),
  accent: {kind: 'hex', def: 'AUTO', group: 'look', label: 'Accent colour'} as HexSpec,
  letterbox: pick('look', 'Cinema bars', ['AUTO', 'ON', 'OFF'], 'AUTO'),
  background: pick('look', 'Background', BACKGROUNDS, 'AUTO'),
  // Counting (§7E).
  counters: pick('count', 'Number count-ups', ['AUTO', 'ON', 'OFF'], 'AUTO'),
  countSeconds: num('count', 'Count-up length (s)', 0.5, 4, 1.8),
  countFrom: num('count', 'Count-up starts at (of the value)', 0, 0.95, 0.65),
  transitionScale: num('count', 'Transition length', 0.25, 3, 1),
  // Sound (§7F, §10I).
  sfxVolume: num('sound', 'Sound effects volume', 0, 1.5, 1),
  musicVolume: num('sound', 'Music volume', 0, 1.2, 0.9),
  duck: num('sound', 'Music ducking under hits', 0, 0.8, 0.25),
  // Pace (§10J).
  pace: num('pace', 'Pace (lower = faster)', 0.6, 1.6, 1),
  shotSeconds: num('pace', 'Shot length (0 = style default)', 0, 8, 0),
  maxShotSeconds: num('pace', 'Longest screen shot (s)', 2, 8, 4.2),
  filmMinSeconds: num('pace', 'Shortest trailer (s)', 10, 60, 28),
  filmMaxSeconds: num('pace', 'Longest trailer (s)', 15, 120, 42),
  introSeconds: num('pace', 'Intro card (s)', 1, 5, 2.1),
  titleSeconds: num('pace', 'Title card (s)', 1, 6, 2.2),
  ctaSeconds: num('pace', 'Call-to-action card (s)', 1, 6, 2.2),
  typeSeconds: num('pace', 'Kinetic type scene (s)', 0.8, 5, 1.8),
  numberSeconds: num('pace', 'Big number scene (s)', 1.5, 6, 3),
  montageSeconds: num('pace', 'Montage cut (s)', 0.4, 2, 0.8),
  bridgeSeconds: num('pace', 'Bridge (s)', 0.6, 2, 1),
  // Layers (§14).
  liftDepth: num('layers', 'Lift height of cards', 0.3, 2, 1),
  liftSeconds: num('layers', 'Lift time (s)', 0.1, 1.5, 0.4),
  chainStagger: num('layers', 'Chain: time between boxes lighting up (s)', 0.1, 1, 0.3),
  liftEasing: pick('layers', 'Lift curve', ['EASE_OUT', 'CRITICAL', 'LINEAR', 'SPRING'], 'EASE_OUT'),
  plates: bool('layers', 'Repair the page behind lifted cards', true),
  shelfDepth: num('layers', 'Shelf card depth', 0, 3, 1),
  breathe: num('layers', 'Ambient float of raised cards', 0, 1, 0.5),
  // Cut-out hero cards, continuous drift, the music's build.
  recipe: bool('pace', 'Trailer recipe: cut-out cards, fixed rhythm, owner lines verbatim', true),
  heroWidth: num('layers', 'Cut-out hero card width (of the frame)', 0.45, 0.7, 0.62),
  cutDrift: num('camera', 'Cut-out drift across a shot (scale)', 0.04, 0.08, 0.07),
  // The film's highlight style (AUTO = the style family's; numbers pulse, small values are magnified) and its style family.
  highlight: pick('layers', 'Highlight style', ['AUTO', ...HIGHLIGHT_STYLES], 'AUTO'),
  family: pick('look', 'Style family', ['AUTO', ...FAMILY_IDS], 'AUTO'),
  exposure: num('look', 'Extra exposure of the real screens (the self-check raises it when a film is too dark)', 1, 1.4, 1),
  // Per-scene light of the hero / focused element, and of the screen
  // plane around it (the plane is darkened, the hero lifted). Scene keys, so a brightness repair re-renders only its own scenes.
  // The scene's living data (focus, counts, reveals) starts this much later, into a still part.
  liveDelay: num('pace', 'Living data start delay in a scene (s; the self-check moves it into a still moment)', 0, 1.5, 0),
  heroGain: num('look', 'Hero light: the focused card or element (1 = as the screenshot; the self-check raises it per scene)', 1, 2, 1),
  planeLight: num('look', 'Light of the screen plane around the hero (the self-check lowers it for contrast)', 0.4, 1.2, 1),
  // A whole-film grade applied AFTER rendering (a fast pass on the finished parts — no scene is drawn again).
  postGain: num('look', 'Whole-film brightness, applied after rendering (1 = as rendered)', 1, 1.6, 1),
  postBlack: num('look', 'Whole-film black level lift, applied after rendering (0 = as rendered)', 0, 0.15, 0),
  // The designed brand background is lifted to a lit stage (never a murky void) with soft light behind the hero.
  // A deep navy / black stage with brand neon accents — the hero carries the light, not the fog.
  // A lit brand stage again; the hero is separated by depth of field and light, never by darkness.
  backdropLift: num('look', 'Background light (the lit brand stage behind the screens and cards)', 0, 1, 0.62),
  // The build starts ≥ 6 dB under the drop (0.45 ≈ −6.9 dB) so the energy rises into the climax / title.
  musicFloor: num('music', 'Music level at the start of the build (of full)', 0.3, 1, 0.45),
  // Music (§16).
  energy: pick('music', 'Music energy', ENERGIES, 'AUTO'),
  musicStart: num('music', 'Music section start (s, -1 = auto)', -1, 600, -1),
  fadeIn: num('music', 'Music fade in (s)', 0, 4, 0.67),
  fadeOut: num('music', 'Music fade out (s)', 0, 6, 1.5),
  musicBreak: num('music', 'Silence before the title (s)', 0, 1.2, 0.5),
  // Output (§16).
  resolution: pick('output', 'Resolution', RESOLUTIONS, '1080'),
  fps: pick('output', 'Frames per second', FPS_CHOICES, '30'),
  codec: pick('output', 'Codec', ['H264', 'H265'], 'H264'),
  crf: num('output', 'Quality (CRF, lower = better)', 10, 30, 15),
  preset: pick('output', 'Encoder preset', ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'], 'slow'),
  frameFormat: pick('output', 'Frame format', ['JPEG', 'PNG'], 'PNG'),
  jpegQuality: num('output', 'JPEG frame quality', 60, 100, 92),
  maxTextQuality: bool('output', 'Maximum text quality', false),
  // AI footage (§17).
  footageBlend: num('footage', 'AI footage blend', 0, 1, 0.85),
  footageGrade: num('footage', 'AI footage brand grade', 0, 1, 0.7),
  footageSpeed: num('footage', 'AI footage speed', 0.25, 1, 0.5),
  footageDisclosure: bool('footage', 'AI footage disclosure line on the end card', false),
  finePrint: bool('footage', 'Fine print on the end card when the film shows backtest / paper trading results', true),
} as const;
export type TuneKey = keyof typeof TUNE_SPEC;
export type TuneValue = number | string | boolean;
/** Overrides of the defaults, film level or per scene. Every key is optional. */
export type FilmTune = Partial<Record<TuneKey, TuneValue>>;
type Resolved = {[K in TuneKey]: (typeof TUNE_SPEC)[K] extends NumSpec ? number : (typeof TUNE_SPEC)[K] extends BoolSpec ? boolean : string};
export type Tune = Resolved;
export const TUNE_KEYS = Object.keys(TUNE_SPEC) as TuneKey[];
/** Every default of the engine in one object. */
export const DEFAULT_TUNE: Tune = Object.fromEntries(TUNE_KEYS.map(k => [k, TUNE_SPEC[k].def])) as Tune;

/** One value checked against its range ("no counters" → OFF, "24 fps" → '24', numbers clamped); null when not valid. */
export function cleanValue(key: TuneKey, value: unknown): TuneValue | null {
  const spec = TUNE_SPEC[key] as NumSpec | EnumSpec | BoolSpec | HexSpec;
  if (spec.kind === 'num') {const n = typeof value === 'string' ? Number(value) : value; return typeof n === 'number' && Number.isFinite(n) ? Math.min(spec.max, Math.max(spec.min, n)) : null;}
  if (spec.kind === 'bool') return typeof value === 'boolean' ? value : value === 'true' || value === 'ON' ? true : value === 'false' || value === 'OFF' ? false : null;
  if (spec.kind === 'hex') {const v = String(value ?? '').trim(); return /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : v.toUpperCase() === 'AUTO' ? 'AUTO' : null;}
  const v = String(value ?? '').trim(), found = spec.values.find(x => x.toUpperCase() === v.toUpperCase() || x === v.replace(/\s*fps$/i, '').replace(/p$/i, ''));
  return found ?? (key === 'resolution' && /4k/i.test(v) ? '2160' : key === 'resolution' && /2k|1440/i.test(v) ? '1440' : null);
}
/** A tune object from untrusted input (chat, scene editor, Director): unknown keys and invalid values are dropped. */
export function cleanTune(raw: unknown): FilmTune {
  if (!raw || typeof raw !== 'object') return {};
  const out: FilmTune = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (k in TUNE_SPEC) {const c = cleanValue(k as TuneKey, v); if (c !== null) out[k as TuneKey] = c;}
  return out;
}
/** Defaults ← film tune ← scene tune (later layers win). */
export function resolveTune(...layers: Array<FilmTune | null | undefined>): Tune {
  const out = {...DEFAULT_TUNE} as Record<string, TuneValue>;
  for (const layer of layers) if (layer) for (const [k, v] of Object.entries(layer)) if (k in TUNE_SPEC && v !== undefined && v !== null) {const c = cleanValue(k as TuneKey, v); if (c !== null) out[k] = c;}
  return out as Tune;
}
/** What the tune changes, in words (version cards and chat replies). */
export const describeTune = (t: FilmTune) => Object.entries(t).map(([k, v]) => `${TUNE_SPEC[k as TuneKey]?.label ?? k}: ${v}`).join(' · ');

// ── Camera presets (§8, §10D): lens, depth of field, speed ramp, direction ───────────────────────────────────────────
/** A camera pose: degrees; tz in frame widths; dx/dy in fractions of the framed window (lateral / vertical offsets). */
export type Pose = {rx: number; ry: number; rz: number; tz: number; dx: number; dy: number};
/** IN = the zoom only moves in, OUT = only out, FLAT = constant scale (lateral / vertical / angle moves). */
export type ZoomDirection = 'IN' | 'OUT' | 'FLAT';
export type Ramp = 'SMOOTH' | 'RAMP' | 'FAST_START' | 'LINEAR' | 'SLOW_START';
export interface CameraPreset {from: Pose; to: Pose; dir: ZoomDirection; lens: number; dof: number; ramp: Ramp; push?: number; fast?: boolean; perspectiveTo?: number}
const pose = (rx: number, ry: number, rz: number, tz: number, dx = 0, dy = 0): Pose => ({rx, ry, rz, tz, dx, dy});
export const CAMERA_PRESETS: Record<string, CameraPreset> = {
  PUSH_3D: {from: pose(38, 10, -12, -0.04, 0.06, 0.04), to: pose(30, 4, -8, 0.02), dir: 'IN', lens: 35, dof: 1, ramp: 'SMOOTH'},
  ORBIT: {from: pose(30, -26, 5, 0, 0.08), to: pose(30, 18, -8, 0.02), dir: 'IN', lens: 50, dof: 1, ramp: 'SMOOTH', push: 1.08},
  PAN: {from: pose(34, 6, -10, 0, 0.22, 0.02), to: pose(30, 2, -8, 0), dir: 'FLAT', lens: 50, dof: 1, ramp: 'SMOOTH'},
  PULL_BACK: {from: pose(22, -4, -4, 0), to: pose(32, -10, -9, -0.04, 0.04), dir: 'OUT', lens: 35, dof: 1, ramp: 'SLOW_START'},
  RISE: {from: pose(56, 6, -6, 0, 0, 0.24), to: pose(30, 6, -9, 0.02), dir: 'IN', lens: 35, dof: 1, ramp: 'SMOOTH'},
  DRIFT: {from: pose(24, 0, -5, 0, 0.04), to: pose(26, -4, -6, 0.02), dir: 'IN', lens: 50, dof: 1, ramp: 'LINEAR', push: 1.06},
  DOLLY_IN: {from: pose(26, 0, -4, 0), to: pose(24, 0, -4, 0.03), dir: 'IN', lens: 50, dof: 0.9, ramp: 'SMOOTH', push: 1.32},
  DOLLY_OUT: {from: pose(24, 0, -4, 0.03), to: pose(26, 0, -4, 0), dir: 'OUT', lens: 50, dof: 0.9, ramp: 'SMOOTH', push: 1.32},
  CRANE_UP: {from: pose(20, -4, -4, 0, 0, 0.12), to: pose(46, 2, -6, 0), dir: 'OUT', lens: 24, dof: 1.2, ramp: 'RAMP', push: 1.2},
  CRANE_DOWN: {from: pose(52, 2, -6, 0, 0, -0.12), to: pose(24, -2, -4, 0.02), dir: 'IN', lens: 24, dof: 1.2, ramp: 'RAMP', push: 1.22},
  BOOM: {from: pose(30, 0, -6, 0, 0, 0.28), to: pose(30, 0, -6, 0), dir: 'FLAT', lens: 35, dof: 1, ramp: 'SMOOTH'},
  PEDESTAL: {from: pose(26, 0, -4, 0, 0, -0.26), to: pose(26, 0, -4, 0), dir: 'FLAT', lens: 50, dof: 1, ramp: 'SMOOTH'},
  TILT: {from: pose(44, 0, -6, 0), to: pose(22, 0, -5, 0), dir: 'FLAT', lens: 50, dof: 1, ramp: 'SMOOTH'},
  TRUCK: {from: pose(28, 8, -6, 0, 0.3), to: pose(28, 2, -6, 0), dir: 'FLAT', lens: 50, dof: 1, ramp: 'SMOOTH'},
  TRACK_REVEAL: {from: pose(26, 14, -5, 0, 0.45), to: pose(26, 2, -5, 0), dir: 'FLAT', lens: 50, dof: 0.85, ramp: 'RAMP'},
  ARC: {from: pose(30, -30, 4, 0, 0.06), to: pose(28, 22, -8, 0.01), dir: 'IN', lens: 35, dof: 1, ramp: 'SMOOTH', push: 1.1},
  BULLET_ORBIT: {from: pose(30, -38, 2, 0), to: pose(30, 34, -6, 0), dir: 'FLAT', lens: 50, dof: 0.9, ramp: 'LINEAR'},
  DOLLY_ZOOM: {from: pose(26, 0, -4, 0), to: pose(26, 0, -4, 0), dir: 'FLAT', lens: 24, dof: 1, ramp: 'SMOOTH', perspectiveTo: 2.6},
  FPV_SWEEP: {from: pose(62, 10, -8, 0, 0.3, 0.2), to: pose(30, 2, -6, 0.02), dir: 'IN', lens: 24, dof: 1.2, ramp: 'FAST_START', push: 1.4, fast: true},
  WHIP_PAN: {from: pose(28, 20, -6, 0, 0.7), to: pose(28, 2, -6, 0), dir: 'FLAT', lens: 35, dof: 1, ramp: 'FAST_START', fast: true},
  CRASH_ZOOM: {from: pose(30, 4, -6, 0), to: pose(28, 2, -6, 0.04), dir: 'IN', lens: 35, dof: 1, ramp: 'FAST_START', push: 1.8, fast: true},
  RACK_FOCUS: {from: pose(28, 0, -5, 0), to: pose(28, 0, -5, 0), dir: 'FLAT', lens: 85, dof: 0.6, ramp: 'SMOOTH'},
  PARALLAX_25D: {from: pose(30, 10, -6, 0, 0.12), to: pose(30, -4, -6, 0, -0.02), dir: 'FLAT', lens: 35, dof: 1, ramp: 'LINEAR'},
  STATIC_HOLD: {from: pose(24, 0, -4, 0), to: pose(24, 0, -4, 0), dir: 'FLAT', lens: 50, dof: 1, ramp: 'LINEAR'},
  CHART_CHASE: {from: pose(30, 6, -6, 0), to: pose(38, 2, -6, 0), dir: 'OUT', lens: 35, dof: 1, ramp: 'SMOOTH'},
  SCROLL: {from: pose(18, 0, -2, 0), to: pose(18, 0, -2, 0), dir: 'FLAT', lens: 50, dof: 1.2, ramp: 'LINEAR'},
  DUTCH: {from: pose(30, 6, -16, 0, 0.06), to: pose(28, 2, -14, 0.02), dir: 'IN', lens: 35, dof: 1, ramp: 'SMOOTH', push: 1.15},
  SHAKE: {from: pose(30, 4, -8, 0), to: pose(28, 2, -8, 0.02), dir: 'IN', lens: 35, dof: 1, ramp: 'SMOOTH', push: 1.1},
};
export const CAMERA_IDS = Object.keys(CAMERA_PRESETS);

// ── Transitions (§10E): seconds of overlap; never a dissolve between two pictures ────────────────────────────────────
export const TRANSITION_SECONDS: Record<string, number> = {
  CUT: 0, WHIP: 0.133, FLASH: 0.2, LIGHT: 0.2, GLIDE: 0.267, FADE: 0.467, DIP: 0.467, PUNCH: 0.2,
  SMASH_CUT: 0, MATCH_CUT: 0.2, MORPH_CUT: 0.4, LIGHT_LEAK: 0.4, FLARE_WIPE: 0.3, LUMA_WIPE: 0.4, IRIS: 0.35, SLIDE: 0.3, CLOCK_WIPE: 0.4, BLUR_ZOOM: 0.3, FLASH_FRAME: 0.1, J_CUT: 0, L_CUT: 0, GLITCH: 0.2,
  // A whip travelling left-to-right (the incoming picture follows content that moves right).
  WHIP_L: 0.133,
};
export const TRANSITION_IDS = Object.keys(TRANSITION_SECONDS);

// ── Look: grades (§10H) ─────────────────────────────────────────────────────────────────────────────────────────────
export const GRADE_FILTERS: Record<string, {filter: string; dark: boolean; bg: string; haze: string; text: string; sub: string}> = {
  NEON_DARK: {bg: '#03070c', haze: '#062033', text: '#ecfbff', sub: '#a9c4cf', filter: 'contrast(1.1) saturate(1.18) brightness(1.04)', dark: true},
  CLEAN_BRIGHT: {bg: '#e8edf3', haze: '#ffffff', text: '#0d1520', sub: '#4a5868', filter: 'contrast(1.04) saturate(1.05) brightness(1.06)', dark: false},
  WARM_GOLD: {bg: '#0b0603', haze: '#3a2208', text: '#fff4e6', sub: '#e0c3a0', filter: 'contrast(1.08) saturate(1.1) sepia(0.12) brightness(1.04)', dark: true},
  COLD_STEEL: {bg: '#05080d', haze: '#16222f', text: '#eef3f8', sub: '#9aaab9', filter: 'contrast(1.14) saturate(0.85) brightness(1.03)', dark: true},
  SYNTH_PURPLE: {bg: '#07020f', haze: '#2a0a3d', text: '#fff0fb', sub: '#d2b4e6', filter: 'contrast(1.1) saturate(1.2) brightness(1.04)', dark: true},
  NOIR: {bg: '#000000', haze: '#1a1a1a', text: '#ffffff', sub: '#b8b8b8', filter: 'grayscale(0.55) contrast(1.25) brightness(1.02)', dark: true},
  BLEACH_BYPASS: {bg: '#050607', haze: '#151a1f', text: '#f2f4f5', sub: '#a3abb2', filter: 'saturate(0.55) contrast(1.32) brightness(1.02)', dark: true},
  HIGH_KEY_CLEAN: {bg: '#f3f6fa', haze: '#ffffff', text: '#0b1320', sub: '#56657a', filter: 'contrast(1.02) saturate(1.02) brightness(1.08)', dark: false},
};

// ── Fonts (§12): bundled open-licence (OFL 1.1) faces, loaded locally ─────────────────────────────────────────────────
export const FONT_FAMILIES: Record<FontId, {family: string; weight: number; upper: boolean; track: number; italic?: boolean}> = {
  BAHNSCHRIFT: {family: 'Bahnschrift, "Segoe UI", Arial, sans-serif', weight: 800, upper: true, track: 0.12},
  INTER: {family: '"AVF Inter", Inter, "Segoe UI", sans-serif', weight: 700, upper: false, track: 0.01},
  SPACE_GROTESK: {family: '"AVF Space Grotesk", "Segoe UI", sans-serif', weight: 700, upper: true, track: 0.06},
  SORA: {family: '"AVF Sora", "Segoe UI", sans-serif', weight: 700, upper: false, track: 0.02},
  ARCHIVO: {family: '"AVF Archivo", "Segoe UI", sans-serif', weight: 700, upper: true, track: 0.08},
  ARCHIVO_BLACK: {family: '"AVF Archivo Black", "Segoe UI", sans-serif', weight: 400, upper: true, track: 0.04},
  BEBAS_NEUE: {family: '"AVF Bebas Neue", Impact, sans-serif', weight: 400, upper: true, track: 0.06},
  MANROPE: {family: '"AVF Manrope", "Segoe UI", sans-serif', weight: 700, upper: false, track: 0.02},
  PLAYFAIR: {family: '"AVF Playfair Display", Georgia, serif', weight: 700, upper: false, track: 0.01, italic: true},
  JETBRAINS_MONO: {family: '"AVF JetBrains Mono", Consolas, monospace', weight: 700, upper: true, track: 0.04},
  GEORGIA: {family: 'Georgia, "Times New Roman", serif', weight: 600, upper: false, track: 0.06, italic: true},
};
/** Font pairings per archetype and voice: [display, text]. */
export const FONT_PAIRS: Record<string, [FontId, FontId]> = {
  FINCHER: ['SPACE_GROTESK', 'JETBRAINS_MONO'], APPLE: ['SORA', 'INTER'], KINETIC: ['BEBAS_NEUE', 'INTER'],
  LINEAR_PLAIN: ['INTER', 'INTER'], DOCUMENTARY_HONEST: ['MANROPE', 'INTER'], PLAYFUL: ['SORA', 'MANROPE'], LUXURY_MINIMAL: ['PLAYFAIR', 'INTER'],
  FINCHER_COLD: ['SPACE_GROTESK', 'JETBRAINS_MONO'], APPLE_RESTRAINT: ['SORA', 'INTER'], KINETIC_IMPERATIVE: ['ARCHIVO_BLACK', 'INTER'],
  BOLD: ['ARCHIVO_BLACK', 'INTER'], WIDE: ['SPACE_GROTESK', 'INTER'], SERIF: ['PLAYFAIR', 'INTER'], LIGHT: ['SORA', 'INTER'],
};

// ── Music energy (§16): the listen() weights come from here ──────────────────────────────────────────────────────────
export const ENERGY_WEIGHTS: Record<Energy, {mean: number; build: number; tail: number; density: number; densityNorm: number; flat: number; silence: number; words: string}> = {
  CALM: {mean: 0.2, build: 0.1, tail: 0.05, density: 0.05, densityNorm: 1.5, flat: 0.35, silence: 0.4, words: 'calm ambient soft piano'},
  STEADY: {mean: 0.45, build: 0, tail: 0.1, density: 0.3, densityNorm: 2, flat: 0.1, silence: 0.7, words: 'steady modern corporate'},
  BUILDING: {mean: 0.35, build: 0.45, tail: 0.2, density: 0.15, densityNorm: 2, flat: 0, silence: 0.7, words: 'building cinematic rising'},
  DRIVING: {mean: 0.5, build: 0.1, tail: 0.1, density: 0.35, densityNorm: 2.5, flat: 0, silence: 0.7, words: 'driving energetic electronic'},
  EPIC: {mean: 0.4, build: 0.45, tail: 0.3, density: 0.2, densityNorm: 2, flat: 0, silence: 0.8, words: 'epic hybrid trailer braams'},
};

// ── The technique catalogue (§10) ──────────────────────────────────────────────────────────────────────────────────
export type Family = 'SHAPE' | 'HOOK' | 'SCENE' | 'CAMERA' | 'TRANSITION' | 'TEXT' | 'LIVING' | 'LOOK' | 'SOUND' | 'PACING' | 'ENDING' | 'FORMAT' | 'VOICE';
export type Status = 'READY' | 'NEW' | 'ON_REQUEST';
/** What a technique needs before it can be placed honestly (otherwise it is "not possible", with this reason). */
export type Need = 'PAIRS' | 'NUMBERS' | 'RULES' | 'CHART' | 'ACTION' | 'QUOTE' | 'FOOTAGE' | 'TALL_PHOTO' | 'TWO_SCREENS' | 'STRONG' | 'KINETIC' | 'OLD_WAY' | 'VOICE_PROVIDER' | 'LOGO' | 'CLIPS';
export interface Technique {id: string; family: Family; label: string; does: string; when: string; status: Status; synonyms: string[]; archetypes?: Archetype[]; purposes?: Purpose[]; tune?: TuneKey[]; needs?: Need[]}
const T = (id: string, family: Family, status: Status, label: string, does: string, when: string, synonyms: string[] = [], extra: Partial<Technique> = {}): Technique => ({id, family, status, label, does, when, synonyms, ...extra});

export const CATALOG: Technique[] = [
  // A. Story shapes.
  T('TRAILER_5', 'SHAPE', 'READY', 'Five-act trailer', 'Cold open → act 1 intro → act 2 escalation → act 3 climax → title → button beat.', 'Default trailer arc.', ['trailer arc', 'five act', 'cold open', 'derek lieu']),
  T('PROBLEM_SOLUTION', 'SHAPE', 'NEW', 'Problem → solution (PAS)', 'Type hook on the pain → agitate → product → proof → CTA (≈0-5 / 5-18 / 18-25 / 25-30 s).', 'Products that remove a pain; needs the owner\'s or the screens\' own words for the problem.', ['pas', 'problem agitate solution', 'problem solution', 'pain point']),
  T('AIDA', 'SHAPE', 'NEW', 'AIDA', 'Attention → interest (what it is) → desire (proof) → action.', 'Ads and promos.', ['aida', 'attention interest desire action']),
  T('BEFORE_AFTER_BRIDGE', 'SHAPE', 'NEW', 'Before → after → bridge (BAB)', 'The before state → the after state → the product is the bridge.', 'Only with real before/after screens (facts.pairs).', ['bab', 'before after bridge', 'before and after'], {needs: ['PAIRS']}),
  T('PRODUCT_DEMO', 'SHAPE', 'NEW', 'Product demo', 'Feature hook → walkthrough in order of use → what makes it different → proof + CTA.', 'Explainers and product films.', ['demo', 'walkthrough', 'explainer', 'how it works']),
  T('NARRATIVE_CONTRACT', 'SHAPE', 'NEW', 'Narrative contract (Linear-style)', 'User action → product change → outcome; every scene advances one; no intro card; payoff then end card.', 'Calm, product-first launch films.', ['linear style', 'linear', 'action change outcome']),
  T('MANIFESTO', 'SHAPE', 'NEW', 'Manifesto', 'Alternating full-screen type slams and macros.', 'Bold brand statements.', ['manifesto', 'statement film']),
  T('COUNTDOWN', 'SHAPE', 'NEW', 'Countdown', 'Three numbered steps with numbered type cards.', 'Step-by-step flows.', ['3 steps', 'three steps', 'step by step', 'countdown']),
  T('ONE_TAKE', 'SHAPE', 'NEW', 'One take', 'A continuous fly-through with stacks and morphs, no hard cuts (Apple feel).', 'Premium, calm reveals.', ['one take', 'oner', 'continuous shot', 'single take', 'apple style', 'apple-style reveal']),
  T('PROOF_EARLY', 'SHAPE', 'NEW', 'Proof early', 'Capability hook → 1-2 fast build scenes → the strongest proof at ~6 s → deploy → CTA (never a number opening).', 'When the proof is the strongest asset.', ['proof first', 'proof early', 'results early']),
  T('FEATURE_MONTAGE', 'SHAPE', 'NEW', 'Feature montage', 'Rapid feature macros on the beat, a type title per feature, no narration (Figma Config style).', 'Many features, short film.', ['feature montage', 'figma style', 'features reel']),
  T('INTEGRATION_CHAIN', 'SHAPE', 'NEW', 'Integration chain', '"X informs Y, which powers Z": linked screens joined by morphs.', 'Screens that feed each other.', ['integration', 'x informs y', 'chain of screens']),
  T('OLD_VS_NEW', 'SHAPE', 'NEW', 'Old way vs new way', 'A named old way (owner\'s words only) vs the product screens; never invented competitor claims.', 'Only when the owner names the old way.', ['old vs new', 'old way new way', 'versus'], {needs: ['OLD_WAY']}),
  T('TEASER', 'SHAPE', 'NEW', 'Teaser', 'Mystery: few reveals, questions left open, title + CTA.', 'Pre-launch.', ['teaser', 'mystery', 'coming soon']),
  // B. Hooks (never a result, number or profit hook).
  T('CAPABILITY_LINE', 'HOOK', 'NEW', 'Capability line', 'Opens on a full-screen type line saying what the product does.', 'Clear products.', ['capability', 'what it does']),
  T('QUESTION', 'HOOK', 'NEW', 'Question', 'Opens on a type question to the viewer.', 'Curiosity.', ['question hook', 'ask a question']),
  T('PATTERN_INTERRUPT', 'HOOK', 'NEW', 'Pattern interrupt', 'Opens on a MACRO of the most striking non-result element with a slam word.', 'Scroll-stopping social cuts.', ['pattern interrupt', 'scroll stopper']),
  T('EMERGE', 'HOOK', 'READY', 'Emerge from the void', 'The first screen rises out of the dark void.', 'Cinematic openings.', ['emerge', 'rise from darkness']),
  T('MYSTERY_REVEAL', 'HOOK', 'NEW', 'Mystery reveal', 'Light reveals one detail at a time.', 'Teasers.', ['mystery reveal', 'reveal slowly']),
  T('PROBLEM_LINE', 'HOOK', 'NEW', 'Problem line', 'Opens on a type line naming the pain (owner\'s or screens\' words).', 'PAS films.', ['problem hook', 'pain hook']),
  T('COUNTDOWN_OPEN', 'HOOK', 'NEW', 'Countdown open', 'Opens on a numbered step card.', 'Countdown films.', ['countdown open', 'step one']),
  T('TITLE_FIRST', 'HOOK', 'NEW', 'Title first', 'The brand title lands before 5 s (social).', 'Social cut-downs.', ['title first', 'brand first', 'logo first']),
  // C. Scene kinds.
  T('FLY', 'SCENE', 'READY', 'Fly-over', 'The camera flies close over the real screen; its elements come alive.', 'Any screen.', ['fly', 'fly over', 'flyover']),
  T('MONTAGE', 'SCENE', 'READY', 'Montage punch', 'Rapid punch-ins with one bold word each, on the climax.', 'Trailer climax.', ['montage', 'punch cuts', 'rapid cuts']),
  T('TITLE_CARD', 'SCENE', 'READY', 'Title / intro / CTA cards', 'Text cards in the brand void.', 'Every film.', ['title card', 'intro card', 'end card']),
  T('MACRO', 'SCENE', 'NEW', 'Macro', 'One element made large and readable (up to the sharp limit), slow push, the screen around it stays.', 'Key numbers, rules, buttons.', ['macro', 'close up', 'extreme close-up', 'zoom in on']),
  T('TYPE', 'SCENE', 'NEW', 'Kinetic type', 'A full-screen phrase (1-3 lines, ≤ 9 words); the brand colour lights one key word.', 'Lines between moments.', ['kinetic type', 'kinetic typography', 'big text', 'type slam', 'text scene']),
  T('NUMBER', 'SCENE', 'NEW', 'Big number', 'A real number from a screen, very large, with its source crop (receipt) as a glass slab; counts up when counters are on.', 'Proof / climax only, never the opening.', ['big number', 'number moment', 'hero number', 'stat'], {needs: ['NUMBERS']}),
  T('STACK', 'SCENE', 'NEW', 'Stack', '2-3 real crops from different screens fly in and stack in depth on the beat (rule → result → deploy).', 'Causal chains.', ['stack', 'card stack', 'stacked cards']),
  T('CHAIN', 'SCENE', 'NEW', 'Chain laser', 'A bright laser travels box 1 → 2 → 3 through rule pills; each border lights as it is reached.', 'Rules and steps.', ['chain', 'laser', 'connect the rules', 'wired']),
  T('WIDGET', 'SCENE', 'NEW', 'Grounded widget', 'A sharp vector widget (ring gauge, before/after bars, rule pills, sharp metric tile) built only from the screen\'s exact facts, its source crop beside it.', 'Numbers and rules that need to read crisply.', ['widget', 'infographic', 'animated chart']),
  T('CURSOR', 'SCENE', 'NEW', 'Cursor press', 'A glowing cursor glides to the real button and presses it (anticipation, overshoot, ripple) on the beat.', 'Action beats (Deploy, Run, Edit…).', ['cursor', 'click', 'button press', 'screen studio', 'mouse'], {needs: ['ACTION']}),
  T('BRIDGE', 'SCENE', 'NEW', 'Bridge', 'A 0.8-1.2 s procedural 3D fly-through (fibre corridor, light-streak warp) between acts.', 'Act changes.', ['bridge', 'warp', 'hyperspace', 'fly through']),
  T('TUNNEL', 'SCENE', 'NEW', 'Tunnel zoom', 'An infinite zoom into an element that becomes the next screen.', 'Linked screens.', ['tunnel', 'infinite zoom', 'zoom through']),
  T('SPLIT', 'SCENE', 'NEW', 'Split screen', '2-3 panels side by side (two steps, or before/after).', 'Comparisons.', ['split screen', 'side by side']),
  T('BENTO', 'SCENE', 'NEW', 'Bento wall', 'A bento wall of real crops staggering in; one lights up.', 'Feature overviews.', ['bento', 'grid of features', 'bento grid']),
  T('MORPH', 'SCENE', 'NEW', 'Shared-element morph', 'An element on screen A flies into its matching element on screen B (matched by its text).', 'Integration chains.', ['magic move', 'shared element', 'morph']),
  T('SCROLL', 'SCENE', 'NEW', 'Page scroll', 'A tall screenshot scrolled like a page.', 'Tall pages.', ['scroll', 'page scroll'], {needs: ['TALL_PHOTO']}),
  T('EXPLODED', 'SCENE', 'NEW', 'Exploded layers', 'The screen\'s elements separate into an isometric layer stack.', 'Showing structure.', ['exploded view', 'exploded', 'iso stack', 'layers']),
  T('DEVICE', 'SCENE', 'NEW', 'Device frame', 'The screen inside a locally drawn laptop or phone frame.', 'Product context.', ['device', 'laptop', 'phone mockup', 'mockup']),
  T('LOGO', 'SCENE', 'NEW', 'Logo sting', 'The brand logo (or wordmark) lands with the title.', 'End cards.', ['logo', 'logo reveal', 'logo sting']),
  T('BUTTON', 'SCENE', 'NEW', 'Button beat', 'A short final beat after the title.', 'Trailers.', ['button beat', 'post title beat', 'stinger shot']),
  T('QUOTE', 'SCENE', 'ON_REQUEST', 'Quote', 'A quote the owner supplies, with their attribution.', 'Only with the owner\'s own quote.', ['quote', 'testimonial', 'customer quote'], {needs: ['QUOTE']}),
  T('AI_BACKDROP', 'SCENE', 'ON_REQUEST', 'AI footage backdrop', 'An AI clip (imported or generated), looped, slowed and brand-graded behind the real screen.', 'Only with usable AI footage.', ['ai background', 'ai backdrop', 'generated background'], {needs: ['FOOTAGE']}),
  T('AI_SCENE', 'SCENE', 'ON_REQUEST', 'AI footage scene', 'A 0.8-3 s atmosphere scene from AI footage (imported or generated) between acts.', 'Only with usable AI footage.', ['ai scene', 'ai footage', 'generated scene'], {needs: ['FOOTAGE']}),
  T('GRAPHIC', 'SCENE', 'NEW', 'Motion graphic', 'An engine-drawn motion graphic on a bright board: a chart drawing in, a route on a city map, a counter, an icon grid, data lines or a logo build, in the brand colours.', 'From-scratch films; explaining an idea without pictures.', ['motion graphic', 'infographic', 'animated chart', 'route map', 'icon grid', 'logo build']),
  T('CLIP', 'SCENE', 'NEW', 'Video clip', 'A real range of a project video (a recording, or AI footage) on the same timeline as the pictures: its range, speed, framing, and a followed subject kept centred.', 'Projects with videos.', ['video clip', 'clip', 'recording', 'footage range', 'live action'], {needs: ['CLIPS']}),
  T('AI_PLATE', 'SCENE', 'ON_REQUEST', 'AI footage plate', 'The real screen floats in an AI environment (imported or generated) with perspective and light wrap.', 'Only with usable AI footage.', ['ai plate', 'ai environment'], {needs: ['FOOTAGE']}),
  // D. Camera presets.
  ...([['PUSH_3D', 'Push 3D', 'READY'], ['ORBIT', 'Orbit', 'READY'], ['PAN', 'Pan', 'READY'], ['PULL_BACK', 'Pull back', 'READY'], ['RISE', 'Rise', 'READY'], ['DRIFT', 'Drift', 'READY']] as const)
    .map(([id, label, status]) => T(id, 'CAMERA', status, label, `Camera preset ${label.toLowerCase()} (lens ${CAMERA_PRESETS[id].lens} mm, zoom ${CAMERA_PRESETS[id].dir.toLowerCase()} only).`, 'Any shot.', [label.toLowerCase()])),
  T('DOLLY_IN', 'CAMERA', 'NEW', 'Dolly in', 'A straight push toward the subject.', 'Reveals, focus.', ['dolly in', 'push in']),
  T('DOLLY_OUT', 'CAMERA', 'NEW', 'Dolly out', 'A straight pull away from the subject.', 'Endings, context.', ['dolly out', 'pull out']),
  T('CRANE_UP', 'CAMERA', 'NEW', 'Crane up', 'The camera rises and looks down, revealing more.', 'Reveals.', ['crane up', 'jib up']),
  T('CRANE_DOWN', 'CAMERA', 'NEW', 'Crane down', 'The camera descends onto the subject.', 'Arrivals.', ['crane down', 'jib down']),
  T('BOOM', 'CAMERA', 'NEW', 'Boom', 'A vertical lift at constant framing.', 'Tall layouts.', ['boom']),
  T('PEDESTAL', 'CAMERA', 'NEW', 'Pedestal', 'A vertical move without tilt.', 'Columns of content.', ['pedestal']),
  T('TILT', 'CAMERA', 'NEW', 'Tilt', 'The camera tilts from steep to frontal.', 'Readable arrivals.', ['tilt']),
  T('TRUCK', 'CAMERA', 'NEW', 'Truck', 'A lateral track at constant scale.', 'Rows of cards.', ['truck', 'lateral track', 'tracking shot', 'tracking']),
  T('TRACK_REVEAL', 'CAMERA', 'NEW', 'Track reveal', 'A lateral track that uncovers the hero.', 'Reveals.', ['track reveal', 'reveal track']),
  T('ARC', 'CAMERA', 'NEW', 'Arc', 'The camera arcs around the screen while pushing gently.', 'Premium moves.', ['arc', 'arc shot']),
  T('BULLET_ORBIT', 'CAMERA', 'NEW', 'Bullet-time orbit', 'An arc around a raised slab at constant scale.', 'Hero cards.', ['bullet time', 'bullet orbit', '360']),
  T('DOLLY_ZOOM', 'CAMERA', 'NEW', 'Dolly zoom', 'Vertigo: the perspective widens while the subject keeps its size.', 'A dramatic moment.', ['dolly zoom', 'vertigo', 'vertigo zoom', 'zolly', 'hitchcock zoom']),
  T('FPV_SWEEP', 'CAMERA', 'NEW', 'FPV sweep', 'A low, fast drone-like glide (motion blur on the move only).', 'Energy.', ['fpv', 'drone', 'sweep']),
  T('WHIP_PAN', 'CAMERA', 'NEW', 'Whip pan', 'A very fast lateral move that lands still.', 'Energy cuts.', ['whip pan camera']),
  T('CRASH_ZOOM', 'CAMERA', 'NEW', 'Crash zoom', 'A fast push (montage only).', 'Montage punches.', ['crash zoom', 'snap zoom']),
  T('RACK_FOCUS', 'CAMERA', 'NEW', 'Rack focus', 'Focus moves from element A to element B while the camera holds.', 'Two related elements.', ['rack focus', 'focus pull', 'pull focus']),
  T('PARALLAX_25D', 'CAMERA', 'NEW', '2.5D parallax', 'Layers at different depths slide past each other.', 'Layered screens.', ['parallax', '2.5d', '2.5 d']),
  T('STATIC_HOLD', 'CAMERA', 'NEW', 'Static hold', 'A locked frame for reading.', 'Dense text.', ['static', 'locked off', 'hold still']),
  T('CHART_CHASE', 'CAMERA', 'NEW', 'Chart chase', 'Close follow of the light drawing the real line, then a crane back to the full chart.', 'Charts with a measured line.', ['chart chase', 'follow the line', 'chart follow'], {needs: ['CHART']}),
  T('DUTCH', 'CAMERA', 'ON_REQUEST', 'Dutch angle', 'A tilted horizon (kinetic style only).', 'Only when asked.', ['dutch', 'dutch angle', 'canted'], {needs: ['KINETIC']}),
  T('SHAKE', 'CAMERA', 'ON_REQUEST', 'Camera shake', 'A shake on impacts (only with STRONG emphasis).', 'Only when asked.', ['shake', 'camera shake'], {needs: ['STRONG']}),
  // E. Transitions.
  T('CUT', 'TRANSITION', 'READY', 'Hard cut', 'A hard cut on the beat.', 'Any.', ['cut', 'hard cut']),
  T('WHIP', 'TRANSITION', 'READY', 'Whip', 'A whip pan with motion blur.', 'Energy.', ['whip', 'whip transition']),
  T('FLASH', 'TRANSITION', 'READY', 'Zoom-through', 'A punch-through zoom with a soft light bloom.', 'Reveals.', ['zoom through', 'punch through', 'flash']),
  T('GLIDE', 'TRANSITION', 'READY', 'Glide', 'A speed-ramped lateral glide.', 'Same stage.', ['glide']),
  T('PUNCH', 'TRANSITION', 'READY', 'Punch', 'A fast punch-in cut.', 'Montage.', ['punch']),
  T('DIP', 'TRANSITION', 'READY', 'Dip', 'Out to the void and back (text cards only).', 'Calm films.', ['dip', 'dip to black']),
  T('SMASH_CUT', 'TRANSITION', 'NEW', 'Smash cut', 'A silence → loud hit.', 'Shocks.', ['smash cut']),
  T('MATCH_CUT', 'TRANSITION', 'NEW', 'Match cut', 'The same shape or position across two screens.', 'Linked screens.', ['match cut']),
  T('MORPH_CUT', 'TRANSITION', 'NEW', 'Morph cut', 'A shared element carries over to the next screen.', 'Integration.', ['morph cut', 'morph transition']),
  T('LIGHT_LEAK', 'TRANSITION', 'NEW', 'Light leak', 'A warm brand light leak sweeps over the cut (no WebGL).', 'Warm, premium.', ['light leak', 'leak']),
  T('FLARE_WIPE', 'TRANSITION', 'NEW', 'Flare wipe', 'An anamorphic flare wipes the next screen in.', 'Cinematic.', ['flare wipe', 'lens flare transition']),
  T('LUMA_WIPE', 'TRANSITION', 'NEW', 'Luma wipe', 'The next screen appears through a soft luminance pattern.', 'Elegant.', ['luma wipe', 'luma fade']),
  T('IRIS', 'TRANSITION', 'NEW', 'Iris / shape mask', 'A circle or shape opens onto the next screen.', 'Focus.', ['iris', 'shape mask', 'circle wipe']),
  T('SLIDE', 'TRANSITION', 'NEW', 'Slide / push', 'The next screen pushes the last one out.', 'Sequences.', ['slide', 'push transition']),
  T('CLOCK_WIPE', 'TRANSITION', 'NEW', 'Clock wipe', 'A radial sweep reveals the next screen.', 'Countdowns.', ['clock wipe', 'radial wipe']),
  T('BLUR_ZOOM', 'TRANSITION', 'NEW', 'Blur zoom', 'A zoom with a short blur ramp.', 'Energy.', ['blur zoom', 'zoom blur']),
  T('FLASH_FRAME', 'TRANSITION', 'NEW', 'Flash frame', 'A short white frame at ≤ 15 % (owner cap).', 'Hits.', ['flash frame', 'white flash']),
  T('J_CUT', 'TRANSITION', 'NEW', 'J-cut', 'The next music phrase starts before the picture.', 'Smooth audio lead-ins.', ['j cut', 'j-cut']),
  T('L_CUT', 'TRANSITION', 'NEW', 'L-cut', 'The sound continues after the picture changes.', 'Smooth audio tails.', ['l cut', 'l-cut']),
  T('GLITCH', 'TRANSITION', 'ON_REQUEST', 'Glitch', 'An RGB split cut (only with STRONG emphasis).', 'Only when asked.', ['glitch', 'rgb split'], {needs: ['STRONG']}),
  // F. Type styles.
  T('ARRIVE', 'TEXT', 'READY', 'Arrive', 'Blur and wide tracking settle into place.', 'Titles.', ['arrive', 'title settle']),
  T('SLAM', 'TEXT', 'NEW', 'Slam', 'Words slam in with an impact.', 'Bold lines.', ['slam', 'impact text']),
  T('STAGGER_CHAR', 'TEXT', 'NEW', 'Stagger by letter', 'Letters arrive one after another.', 'Short words.', ['stagger letters', 'letter by letter']),
  T('STAGGER_WORD', 'TEXT', 'NEW', 'Stagger by word', 'Words arrive one after another.', 'Lines.', ['word by word', 'stagger words']),
  T('STAGGER_LINE', 'TEXT', 'NEW', 'Stagger by line', 'Lines arrive one after another.', 'Two-line statements.', ['line by line']),
  T('STAGGER_CENTER', 'TEXT', 'NEW', 'Centre-out stagger', 'Letters arrive from the centre outwards.', 'Titles.', ['center out', 'centre out']),
  T('STAGGER_RANDOM', 'TEXT', 'NEW', 'Random stagger', 'Letters arrive in random order.', 'Tech looks.', ['random stagger']),
  T('MASK_REVEAL', 'TEXT', 'NEW', 'Mask reveal', 'Each line rises out of a mask.', 'Clean, premium.', ['mask reveal', 'reveal text']),
  T('SPLIT_LINE', 'TEXT', 'NEW', 'Split line', 'The line splits open from the middle.', 'Statements.', ['split text', 'split line']),
  T('TYPEWRITER', 'TEXT', 'NEW', 'Typewriter', 'Letters type out with a caret.', 'Tech, terminals.', ['typewriter', 'typing text', 'typewriter title']),
  T('SCRAMBLE', 'TEXT', 'NEW', 'Scramble / decode', 'Characters cycle, then settle (tech look).', 'Tech, data.', ['scramble', 'decode', 'decrypt', 'matrix text']),
  T('BLUR_IN', 'TEXT', 'NEW', 'Blur in', 'Text sharpens from a blur.', 'Calm films.', ['blur in']),
  T('TRACKING_EXPAND', 'TEXT', 'NEW', 'Tracking expand', 'The letter-spacing breathes open.', 'Luxury.', ['tracking expand', 'letter spacing']),
  T('KINETIC_STACK', 'TEXT', 'NEW', 'Kinetic stack', 'Words stack and push up.', 'Energetic lines.', ['kinetic stack', 'stacking words']),
  T('HIGHLIGHT_SWEEP', 'TEXT', 'NEW', 'Highlight sweep', 'A marker sweeps behind the key word.', 'Emphasis.', ['highlight', 'marker']),
  T('UNDERLINE_DRAW', 'TEXT', 'NEW', 'Underline draw', 'An underline draws under the key word.', 'Emphasis.', ['underline']),
  T('OUTLINE_TO_FILL', 'TEXT', 'NEW', 'Outline to fill', 'Outlined letters fill with colour.', 'Titles.', ['outline', 'outline fill']),
  T('FLIP_3D', 'TEXT', 'NEW', '3D flip', 'Words flip in like doors.', 'Energetic.', ['flip', '3d flip', 'doors']),
  T('WAVE', 'TEXT', 'NEW', 'Wave', 'Letters ride in on a wave.', 'Playful.', ['wave text']),
  T('SPRING_POP', 'TEXT', 'NEW', 'Spring pop', 'Words pop with a small overshoot (≤ 6 %).', 'Playful.', ['spring', 'pop text', 'bounce text']),
  T('WORD_SWAP', 'TEXT', 'NEW', 'Word swap', 'The key word rotates through the given words.', 'Lists of benefits.', ['word swap', 'rotating word']),
  T('GRADIENT_SHIMMER', 'TEXT', 'NEW', 'Gradient shimmer', 'A brand gradient shimmers across the letters.', 'Titles.', ['shimmer', 'gradient text']),
  T('HERO_WORD', 'TEXT', 'NEW', 'Hero word', 'One giant word as an object.', 'Manifestos.', ['hero word', 'giant word']),
  T('NEON_FLICKER', 'TEXT', 'ON_REQUEST', 'Neon flicker', 'A neon sign switching on (no strobing).', 'Only when asked.', ['neon', 'flicker']),
  // G. Living UI.
  T('GLASS_LIFT', 'LIVING', 'READY', 'Glass slab lift', 'A real card lifts out as a glass slab.', 'Cards.', ['glass', 'lift', 'glass slab', 'holographic card']),
  T('GLOW_UP', 'LIVING', 'READY', 'Glow', 'Buttons and pills light up in place.', 'Buttons.', ['glow']),
  T('COUNT', 'LIVING', 'READY', 'Count-up', 'A real number counts up to its exact value (counters on).', 'Numbers.', ['count up', 'counter', 'rolling numbers'], {needs: ['NUMBERS']}),
  T('CHART_DRAW', 'LIVING', 'READY', 'Chart draw', 'The real chart line is revealed behind a small light.', 'Charts.', ['chart draw', 'line draw'], {needs: ['CHART']}),
  T('FIBRES', 'LIVING', 'READY', 'Light fibres', 'Light cables carry pulses into the element coming alive.', 'Non-chart shots.', ['fibres', 'fibers', 'light streaks', 'energy lines']),
  T('SHELF', 'LIVING', 'READY', 'Shelf cards', 'Sibling cards float on a mid plane.', 'Rich screens.', ['shelf', 'floating cards']),
  T('BAR_FILL', 'LIVING', 'NEW', 'Progress bars fill', 'Measured progress / equity bars fill left to right with a glowing edge.', 'Bars.', ['progress bar', 'bars fill']),
  T('AREA_FILL', 'LIVING', 'NEW', 'Chart area fill', 'A brand-tint area grows under the revealed real line (never without a measured line).', 'Charts.', ['area fill', 'chart fill'], {needs: ['CHART']}),
  T('RING_GAUGE', 'LIVING', 'NEW', 'Ring gauge', 'An SVG arc sweeps to the exact value with a centre count-up.', 'Percent-like values.', ['ring', 'gauge', 'radial'], {needs: ['NUMBERS']}),
  T('BEFORE_AFTER', 'LIVING', 'NEW', 'Before / after', 'The exact before figures morph into the after figures with true-proportion bars.', 'Real pairs only.', ['before after widget', 'comparison bars'], {needs: ['PAIRS']}),
  T('RULE_PILLS', 'LIVING', 'NEW', 'Assembling rule pills', 'Crisp pills from the screen\'s exact rules snap together, then the chain laser runs.', 'Rules.', ['rule pills', 'pills'], {needs: ['RULES']}),
  T('SHARP_TILE', 'LIVING', 'NEW', 'Sharp metric tile', 'A vector rebuild of a KPI card when the crop would blur past the sharp limit.', 'Small KPI cards.', ['sharp tile', 'kpi tile', 'metric tile'], {needs: ['NUMBERS']}),
  T('CURSOR_PRESS', 'LIVING', 'NEW', 'Cursor + press + ripple', 'Cursor glide, press and ripple on the real button.', 'Action beats.', ['press', 'ripple'], {needs: ['ACTION']}),
  T('MOTION_CUE', 'LIVING', 'NEW', 'Motion cue', 'A 0.5 s motion cue on each key feature.', 'Features.', ['motion cue']),
  T('BREATHING_UI', 'LIVING', 'NEW', 'Breathing UI', 'Raised layers float gently (never the camera).', 'Holds.', ['breathing', 'alive ui', 'living ui', '4d ui']),
  T('TYPING_FIELD', 'LIVING', 'NEW', 'Typing into a field', 'Text from the screen types into its field.', 'Inputs.', ['typing into', 'type in field']),
  T('STATUS_PULSE', 'LIVING', 'NEW', 'Status dot pulse', 'A status dot pulses (LIVE screens only).', 'Live screens.', ['status dot', 'live dot']),
  T('HAND_DRAWN', 'LIVING', 'ON_REQUEST', 'Hand-drawn annotation', 'A stroke-drawn circle or arrow at 12 fps steps.', 'Only when asked.', ['hand drawn', 'annotation', 'scribble', 'circle it']),
  // H. Look.
  ...(['NEON_DARK', 'CLEAN_BRIGHT', 'WARM_GOLD', 'COLD_STEEL', 'SYNTH_PURPLE', 'NOIR'] as const).map(id => T(id, 'LOOK', 'READY', `${id.replace('_', ' ').toLowerCase()} grade`, 'A colour grade.', 'Any.', [id.replace('_', ' ').toLowerCase()])),
  T('BLEACH_BYPASS', 'LOOK', 'NEW', 'Bleach bypass', 'Desaturated, high contrast (the Fincher look).', 'Cold, precise films.', ['bleach bypass', 'fincher look', 'desaturated']),
  T('HIGH_KEY_CLEAN', 'LOOK', 'NEW', 'High-key clean', 'Bright and clean for light UIs and product films.', 'Light products.', ['high key', 'bright clean', 'white look']),
  T('ANAMORPHIC_FLARE', 'LOOK', 'NEW', 'Anamorphic flare', 'A subtle horizontal flare on light hits.', 'Cinematic.', ['anamorphic', 'lens flare', 'flare']),
  T('BLOOM', 'LOOK', 'READY', 'Bloom', 'Bright UI blooms softly.', 'Dark UIs.', ['bloom']),
  T('HAZE', 'LOOK', 'NEW', 'Haze / volumetric beams', 'Soft haze and light beams in the void behind the plane.', 'Atmosphere.', ['haze', 'fog', 'volumetric', 'god rays', 'light beams']),
  T('FILM_GRAIN', 'LOOK', 'NEW', 'Film grain', 'A subtle grain tile.', 'Cinematic.', ['grain', 'film grain']),
  T('HALATION', 'LOOK', 'NEW', 'Halation', 'A warm glow on bright edges.', 'Filmic.', ['halation']),
  T('VIGNETTE', 'LOOK', 'READY', 'Vignette', 'Darkened corners.', 'Any.', ['vignette']),
  T('MOTION_BLUR', 'LOOK', 'NEW', 'Motion blur on fast moves', 'Motion blur only on whip / FPV / crash moves, never on reading holds.', 'Fast moves.', ['motion blur']),
  T('CHROMATIC', 'LOOK', 'NEW', 'Chromatic edges', 'Chromatic aberration at the frame edges on fast moves only.', 'Fast moves.', ['chromatic aberration', 'chromatic']),
  T('LETTERBOX', 'LOOK', 'READY', 'Letterbox', 'Cinema bars (2.39:1).', 'Cinematic.', ['letterbox', 'cinema bars', 'black bars']),
  T('NEBULA', 'LOOK', 'READY', 'Nebula void', 'Slow nebula clouds and star dust.', 'Title and type cards.', ['nebula', 'space', 'stars']),
  T('WORLD_STAGE', 'LOOK', 'NEW', 'World stage', 'A reflective obsidian floor with a faint grid, depth fog and abstract domain atmosphere.', 'Shots.', ['floor', 'reflective floor', 'stage', 'world stage']),
  T('AURORA', 'LOOK', 'NEW', 'Aurora gradient', 'A slow mesh / aurora gradient in brand colours.', 'Calm films.', ['aurora', 'mesh gradient', 'gradient background']),
  T('PERSPECTIVE_GRID', 'LOOK', 'NEW', 'Perspective grid', 'A brand-tint perspective grid.', 'Tech looks.', ['grid', 'tron grid', 'perspective grid']),
  T('FROSTED_GLASS', 'LOOK', 'NEW', 'Frosted glass', 'Frosted glass with grain (tactile materiality).', 'Premium.', ['frosted', 'frosted glass', 'glassmorphism']),
  // I. Sound.
  T('MUSIC_SNAP', 'SOUND', 'READY', 'Cuts on the music', 'Cuts snap to the music\'s hit points.', 'Always.', ['on the beat', 'beat sync']),
  T('RISER', 'SOUND', 'NEW', 'Riser', 'A riser timed so its peak lands exactly on the hit.', 'Builds.', ['riser', 'build up', 'rise']),
  T('SUCKBACK', 'SOUND', 'NEW', 'Suckback', 'A reverse swell into a cut.', 'Big cuts.', ['suckback', 'reverse swell', 'reverse cymbal']),
  T('WHOOSH', 'SOUND', 'READY', 'Whoosh', 'Whooshes on whips and lifts.', 'Moves.', ['whoosh', 'swoosh']),
  T('IMPACT', 'SOUND', 'READY', 'Impact', 'Layered impact (transient + body + sub) on hits.', 'Hits.', ['impact', 'hit', 'boom']),
  T('SUB_DROP', 'SOUND', 'NEW', 'Sub drop', 'A sub-bass drop under hits.', 'Hits.', ['sub drop', 'bass drop']),
  T('BRAAM', 'SOUND', 'NEW', 'Braam', 'A braam on the title or climax.', 'Trailers.', ['braam', 'inception horn']),
  T('DRONE_BED', 'SOUND', 'NEW', 'Drone bed', 'A tension drone under act 1.', 'Trailers.', ['drone', 'tension bed']),
  T('MUSIC_BREAK', 'SOUND', 'NEW', 'Silence before the drop', 'A 0.3-0.8 s music break before the title.', 'Trailers.', ['silence before', 'music break', 'drop silence', 'dead air']),
  T('STINGER', 'SOUND', 'NEW', 'Stinger', 'A stinger on the button beat.', 'Endings.', ['stinger']),
  T('RING_OUT', 'SOUND', 'NEW', 'Ring-out', 'A reverb tail at the end.', 'Endings.', ['ring out', 'reverb tail']),
  T('UI_SOUNDS', 'SOUND', 'NEW', 'UI sounds', 'Clicks on presses, glass-lift whoosh, chain pulse, soft count ticks, chart shimmer.', 'Living UI.', ['ui sounds', 'clicks', 'sound design']),
  T('LOUDNESS', 'SOUND', 'READY', 'Loudness normalisation', 'Loudness to -14 LUFS.', 'Always.', ['loudness']),
  T('VOICE_OVER', 'SOUND', 'ON_REQUEST', 'Voice-over', 'A voice-over through the configured TTS provider (default none).', 'Only when asked.', ['voice over', 'voiceover', 'narration', 'vo'], {needs: ['VOICE_PROVIDER']}),
  // J. Pacing.
  T('METRIC_MONTAGE', 'PACING', 'NEW', 'Metric montage', 'Equal cuts on the beats.', 'Montages.', ['metric montage', 'equal cuts']),
  T('ACCELERATING_CUTS', 'PACING', 'NEW', 'Accelerating cuts', 'Cuts get faster toward the climax.', 'Trailers.', ['accelerating', 'faster and faster']),
  T('LINE_MOMENT', 'PACING', 'NEW', 'Line — moment', 'Alternating type lines and visual moments.', 'Manifestos.', ['line moment', 'alternate text']),
  T('ONE_MOTION', 'PACING', 'READY', 'One motion at a time', 'The camera holds while an element animates, and vice versa.', 'Always.', ['one motion']),
  T('NEW_EVERY_3S', 'PACING', 'NEW', 'Something new every 2-3 s', 'A new visual event every 2-3 s.', 'Social.', ['keep it moving']),
  T('READING_HOLDS', 'PACING', 'READY', 'Reading holds', 'Holds ≥ 1.7 s; results ≥ 2.8 s.', 'Always.', ['reading time']),
  // K. Endings.
  T('TITLE_SLAM', 'ENDING', 'READY', 'Title slam', 'The title lands like an impact.', 'Trailers.', ['title slam']),
  T('LIGHT_SWEEP', 'ENDING', 'NEW', 'Logo light sweep', 'A light sweeps across the logo.', 'Logo stings.', ['light sweep', 'logo shine']),
  T('LINE_DRAW', 'ENDING', 'NEW', 'Logo line draw', 'The logo outline draws itself.', 'Logo stings.', ['line draw logo', 'outline logo']),
  T('PARTICLE_ASSEMBLE', 'ENDING', 'NEW', 'Particle assemble', 'Particles assemble into the logo.', 'Logo stings.', ['particles logo', 'particle assemble']),
  T('GLASS_EXTRUDE', 'ENDING', 'NEW', 'Glass extrude', 'The logo extrudes as a glass slab.', 'Logo stings.', ['glass logo', 'extrude']),
  T('GLITCH_EXTRUDE', 'ENDING', 'ON_REQUEST', 'Glitch extrude', 'A glitch extrusion logo reveal (only with STRONG).', 'Only when asked.', ['glitch logo'], {needs: ['STRONG']}),
  T('CTA_CARD', 'ENDING', 'READY', 'CTA end card', 'The call to action (a URL only from the owner\'s words).', 'Every film.', ['cta', 'call to action', 'end card']),
  T('LOOP_END', 'ENDING', 'NEW', 'Loop end', 'The last frame matches the first (social loops).', 'Social.', ['loop', 'seamless loop']),
  // L. Formats and output.
  T('ASPECT_4_5', 'FORMAT', 'NEW', '4:5 feed', '1080×1350 for Instagram / Facebook feeds.', 'Feeds.', ['4:5', 'instagram feed', 'portrait feed']),
  T('ASPECT_9_16', 'FORMAT', 'READY', '9:16 vertical', 'Vertical with TikTok / Reels / Shorts safe zones.', 'Social.', ['vertical', 'tiktok', 'reels', 'shorts', '9:16']),
  T('ASPECT_1_1', 'FORMAT', 'READY', '1:1 square', 'Square.', 'Feeds.', ['square', '1:1']),
  T('CUTDOWN', 'FORMAT', 'NEW', 'Cut-down', 'A 6 / 15 / 30 s version from the stored plan (keeps hook, strongest proof, end card).', 'Social.', ['cutdown', 'cut down', '15 second', '6 second', 'bumper', 'shorter version']),
  T('EXPORT_4K', 'FORMAT', 'NEW', '4K export', 'Sharp 2160p with native-resolution text.', 'Delivery.', ['4k', '2160', 'uhd']),
  T('POSTER_FRAME', 'FORMAT', 'NEW', 'Poster frame', 'A thumbnail from the strongest settled frame.', 'Every version.', ['thumbnail', 'poster']),
  T('SAFE_ZONES', 'FORMAT', 'NEW', 'Safe zones', 'Captions, CTA and logo kept clear of the app buttons in 9:16.', 'Vertical.', ['safe zone', 'safe area']),
  // M. Copy voices.
  T('FINCHER_COLD', 'VOICE', 'READY', 'Fincher cold', 'Cold, surgical, institutional statements.', 'Precision trailers.', ['cold', 'surgical'], {archetypes: ['FINCHER']}),
  T('APPLE_RESTRAINT', 'VOICE', 'READY', 'Apple restraint', 'Visionary, effortless, minimal.', 'Premium.', ['restraint', 'minimal copy'], {archetypes: ['APPLE']}),
  T('KINETIC_IMPERATIVE', 'VOICE', 'READY', 'Kinetic imperative', 'Bold, urgent imperatives.', 'Energy.', ['imperative', 'urgent'], {archetypes: ['KINETIC']}),
  T('LINEAR_PLAIN', 'VOICE', 'NEW', 'Linear plain', 'Product-first plain statements, no VO.', 'Calm launches.', ['plain', 'product first']),
  T('DOCUMENTARY_HONEST', 'VOICE', 'NEW', 'Documentary honest', 'Grounded, honest short lines.', 'Trust.', ['documentary', 'honest']),
  T('PLAYFUL', 'VOICE', 'NEW', 'Playful', 'Light, witty lines.', 'Consumer apps.', ['playful', 'fun', 'witty']),
  T('LUXURY_MINIMAL', 'VOICE', 'NEW', 'Luxury minimal', 'Few, elegant words.', 'Premium.', ['luxury', 'elegant']),
];
export const TECHNIQUE = new Map(CATALOG.map(t => [t.id, t]));
export const TECHNIQUE_IDS = CATALOG.map(t => t.id) as [string, ...string[]];
const ofFamily = (f: Family) => CATALOG.filter(t => t.family === f).map(t => t.id) as [string, ...string[]];
export const SHAPES = ofFamily('SHAPE'), HOOKS = ofFamily('HOOK'), SCENE_KINDS = ofFamily('SCENE').filter(k => k !== 'TITLE_CARD') as [string, ...string[]], CAMERAS = ofFamily('CAMERA'),
  TRANSITIONS_V3 = ofFamily('TRANSITION'), TEXT_STYLES = ofFamily('TEXT'), LOOKS = ofFamily('LOOK'), SOUNDS = ofFamily('SOUND'), ENDINGS = ofFamily('ENDING'), VOICES = ofFamily('VOICE');
export const WIDGETS = ['RING_GAUGE', 'BEFORE_AFTER', 'RULE_PILLS', 'SHARP_TILE'] as const;
export type Widget = typeof WIDGETS[number];
/** Scene kinds that show a real screen as evidence (they follow the causal order); the others are text / atmosphere. */
export const EVIDENCE_SCENES = new Set(['CLIP', 'FLY', 'MACRO', 'NUMBER', 'STACK', 'CHAIN', 'WIDGET', 'CURSOR', 'SPLIT', 'BENTO', 'MORPH', 'SCROLL', 'EXPLODED', 'DEVICE', 'TUNNEL', 'AI_PLATE', 'AI_BACKDROP']);

/** What the chat says when asked for something the engine deliberately does not do. */
export const NOT_ADOPTED: Array<{what: string; why: string}> = [
  {what: 'Redrawing the product UI with a generative model', why: 'the product always stays its real pixels; AI footage is used only for backgrounds and extra scenes'},
  {what: 'Stock footage', why: 'not part of this engine'},
  {what: 'Fake UI or invented numbers', why: 'every word and number comes from your screenshots or your own words'},
  {what: 'Fake testimonials or social proof', why: 'only a quote you supply, with your attribution'},
  {what: 'Automatic blur', why: 'never blurred by default — only when you ask per video'},
  {what: 'Default shake, glitch or flash', why: 'no vibration or flashing unless you ask for STRONG emphasis'},
  {what: 'Fonts or effects fetched from the network while rendering', why: 'everything renders locally'},
  {what: 'Snorricam', why: 'it needs a person on camera'},
];

// ── Story shapes: how each one is assembled ─────────────────────────────────────────────────────────────────────────
export interface ShapeRule {hooks: string[]; intro: boolean; montage: boolean; button: boolean; accelerate: boolean; maxBuildBeforeProof?: number; alternateType?: boolean; numberedType?: boolean; transitions?: string[]; brief: string}
export const SHAPE_RULES: Record<string, ShapeRule> = {
  TRAILER_5: {hooks: ['EMERGE', 'CAPABILITY_LINE', 'MYSTERY_REVEAL', 'PATTERN_INTERRUPT'], intro: true, montage: true, button: true, accelerate: true, brief: 'cold open, act 1 intro, act 2 escalation, act 3 climax montage, title, then a short button beat'},
  PROBLEM_SOLUTION: {hooks: ['PROBLEM_LINE', 'QUESTION'], intro: false, montage: false, button: false, accelerate: false, brief: 'TYPE hook on the pain (owner\'s / screens\' words) → agitate in 1-2 lines → the product screens → proof → CTA'},
  AIDA: {hooks: ['PATTERN_INTERRUPT', 'QUESTION', 'CAPABILITY_LINE'], intro: false, montage: false, button: false, accelerate: false, brief: 'attention → interest (what it is) → desire (proof) → action'},
  BEFORE_AFTER_BRIDGE: {hooks: ['QUESTION', 'CAPABILITY_LINE'], intro: false, montage: false, button: false, accelerate: false, brief: 'before → after (real pairs only) → the product as the bridge'},
  PRODUCT_DEMO: {hooks: ['CAPABILITY_LINE', 'TITLE_FIRST'], intro: false, montage: false, button: false, accelerate: false, brief: 'feature hook → walkthrough in the order of use → the difference → proof + CTA'},
  NARRATIVE_CONTRACT: {hooks: ['CAPABILITY_LINE', 'EMERGE'], intro: false, montage: false, button: false, accelerate: false, transitions: ['GLIDE', 'MORPH_CUT', 'MATCH_CUT'], brief: 'user action → product change → outcome; every scene advances one; no intro card'},
  MANIFESTO: {hooks: ['CAPABILITY_LINE', 'PATTERN_INTERRUPT'], intro: false, montage: false, button: false, accelerate: true, alternateType: true, brief: 'alternate TYPE slams and MACRO scenes'},
  COUNTDOWN: {hooks: ['COUNTDOWN_OPEN'], intro: false, montage: false, button: false, accelerate: false, numberedType: true, brief: 'three numbered steps, each a numbered TYPE card then its screen'},
  ONE_TAKE: {hooks: ['EMERGE', 'MYSTERY_REVEAL'], intro: false, montage: false, button: false, accelerate: false, transitions: ['GLIDE', 'MORPH_CUT', 'MATCH_CUT'], brief: 'one continuous fly-through with stacks and morphs, no hard cuts'},
  PROOF_EARLY: {hooks: ['CAPABILITY_LINE', 'EMERGE'], intro: false, montage: false, button: true, accelerate: false, maxBuildBeforeProof: 2, brief: 'capability hook → 1-2 fast build scenes → the strongest proof at ~6 s → deploy → CTA'},
  FEATURE_MONTAGE: {hooks: ['PATTERN_INTERRUPT', 'TITLE_FIRST'], intro: false, montage: true, button: false, accelerate: true, brief: 'rapid feature MACROs on the beat, one TYPE title per feature, no narration'},
  INTEGRATION_CHAIN: {hooks: ['CAPABILITY_LINE'], intro: false, montage: false, button: false, accelerate: false, transitions: ['MORPH_CUT', 'MATCH_CUT', 'GLIDE'], brief: 'X informs Y which powers Z: linked screens joined by MORPH'},
  OLD_VS_NEW: {hooks: ['PROBLEM_LINE', 'QUESTION'], intro: false, montage: false, button: false, accelerate: false, brief: 'the old way in the owner\'s words only → the product screens'},
  TEASER: {hooks: ['MYSTERY_REVEAL', 'EMERGE', 'QUESTION'], intro: false, montage: false, button: true, accelerate: false, brief: 'few reveals, questions left open, title + CTA'},
};
/** Each archetype's own scene mix and camera set (versions differ in structure, not only colour). */
export const ARCHETYPE_MIX: Record<Archetype, {scenes: string[]; cameras: string[]; textStyles: string[]; transitions: string[]; looks: string[]; voice: string}> = {
  FINCHER: {scenes: ['MACRO', 'TYPE', 'FLY', 'CHAIN', 'NUMBER', 'TUNNEL'], cameras: ['DOLLY_IN', 'PUSH_3D', 'RACK_FOCUS', 'CRANE_DOWN', 'STATIC_HOLD', 'TRACK_REVEAL'], textStyles: ['SLAM', 'SCRAMBLE', 'TYPEWRITER', 'MASK_REVEAL'], transitions: ['FLASH', 'SMASH_CUT', 'CUT', 'FLARE_WIPE'], looks: ['BLEACH_BYPASS', 'HAZE', 'FILM_GRAIN', 'ANAMORPHIC_FLARE'], voice: 'FINCHER_COLD'},
  APPLE: {scenes: ['FLY', 'STACK', 'MORPH', 'EXPLODED', 'DEVICE', 'BENTO'], cameras: ['ORBIT', 'ARC', 'CRANE_UP', 'TRUCK', 'BULLET_ORBIT', 'DOLLY_OUT'], textStyles: ['MASK_REVEAL', 'BLUR_IN', 'TRACKING_EXPAND', 'GRADIENT_SHIMMER'], transitions: ['GLIDE', 'MORPH_CUT', 'MATCH_CUT', 'LUMA_WIPE'], looks: ['WORLD_STAGE', 'BLOOM', 'AURORA'], voice: 'APPLE_RESTRAINT'},
  KINETIC: {scenes: ['NUMBER', 'TYPE', 'MACRO', 'CURSOR', 'SPLIT', 'BRIDGE'], cameras: ['FPV_SWEEP', 'WHIP_PAN', 'PUSH_3D', 'TRUCK', 'CRANE_DOWN', 'PARALLAX_25D'], textStyles: ['SLAM', 'KINETIC_STACK', 'STAGGER_CHAR', 'FLIP_3D', 'SPRING_POP'], transitions: ['WHIP', 'SLIDE', 'BLUR_ZOOM', 'IRIS'], looks: ['PERSPECTIVE_GRID', 'MOTION_BLUR', 'ANAMORPHIC_FLARE'], voice: 'KINETIC_IMPERATIVE'},
};
/**
 * Template combinations: shape × hook × archetype × camera set × type style × look. Each version of a batch draws a different
 * one (replaces the old colour-only inspirations).
 */
export function combinations(count: number, archetypes: Archetype[] | null, seed: number, avoidShapes: string[] = []): Array<{shape: string; hook: string; cameras: string[]; textStyle: string; transitions: string[]; look: string; voice: string}> {
  const rnd = (k: number) => {const x = Math.sin(seed * 9301 + k * 49297) * 233280; return x - Math.floor(x);};
  const shapes = [...SHAPES].filter(s => !avoidShapes.includes(s)).sort((a, b) => rnd(a.length * 7 + a.charCodeAt(0)) - rnd(b.length * 7 + b.charCodeAt(0)));
  const pool = shapes.length ? shapes : [...SHAPES];
  return Array.from({length: count}, (_, i) => {
    const arch = archetypes?.[i], mix = arch ? ARCHETYPE_MIX[arch] : ARCHETYPE_MIX[(['APPLE', 'FINCHER', 'KINETIC'] as const)[i % 3]];
    const shape = pool[i % pool.length], rule = SHAPE_RULES[shape], hook = rule.hooks[Math.floor(rnd(i + 11) * rule.hooks.length) % rule.hooks.length];
    const rot = (list: string[], k: number) => list.map((_, j) => list[(j + k) % list.length]);
    return {shape, hook, cameras: rot(mix.cameras, i).slice(0, 4), textStyle: mix.textStyles[(i + Math.floor(rnd(i + 3) * 4)) % mix.textStyles.length], transitions: rule.transitions ?? rot(mix.transitions, i).slice(0, 3), look: mix.looks[i % mix.looks.length], voice: mix.voice};
  });
}

/**
 * Ids the engine no longer makes.
 * They stay in the catalogue so older plans still read, but they are never requested, offered or placed.
 */
export const RETIRED = new Set(['DRONE_BED', 'BRAAM', 'RING_OUT', 'STINGER']);
/** Words that negate what follows within 4 words ("no cursor arrow", "never copy button labels", "بدون موسيقى"). */
const NEGATION = new Set(['no', 'not', 'never', 'without', "don't", 'dont', 'do not', 'avoid', 'remove', 'stop', 'nothing', 'none', 'لا', 'بدون', 'بلا', 'ما', 'مافي', 'ليس']);
/**
 * The owner's words mapped to catalogue ids, negation-aware. A synonym with a negation up to 4 words before it
 * ("No cursor arrow", "no neon glow", "No narration") is FORBIDDEN, not wanted; a forbidden id always wins over a wanted one.
 * Retired ids are never returned. (Any language the chat already translated; English synonyms here as a fallback.)
 */
export function matchBrief(text: string | null | undefined): {wanted: string[]; forbidden: string[]} {
  const words = (text ?? '').toLowerCase().replace(/[’']/g, "'").replace(/\bdo not\b/g, "don't").replace(/[^\p{L}\p{N}:.+'-]+/gu, ' ').split(' ').filter(Boolean);
  const wanted = new Set<string>(), forbidden = new Set<string>();
  // Sentence breaks end a negation's reach ("No cursor. Show the press" — "press" is wanted).
  const raw = (text ?? '').toLowerCase().replace(/[’']/g, "'").replace(/\bdo not\b/g, "don't"), breaks: number[] = []; {let n = 0; for (const part of raw.split(/(?<=[.!?;:])\s|\n/)) {n += part.replace(/[^\p{L}\p{N}:.+'-]+/gu, ' ').split(' ').filter(Boolean).length; breaks.push(n);}}
  const sentenceStart = (i: number) => {let s = 0; for (const b of breaks) {if (b > i) break; s = b;} return s;};
  const bare = (w: string) => w.replace(/[.:,]+$/, '');
  const find = (phrase: string[]) => {const out: number[] = []; for (let i = 0; i + phrase.length <= words.length; i++) if (phrase.every((w, j) => bare(words[i + j]) === w)) out.push(i); return out;};
  const hits: Array<{id: string; at: number}> = [];
  for (const tech of CATALOG) {
    if (RETIRED.has(tech.id)) continue;
    for (const s of [...(tech.id.includes('_') ? [tech.id.toLowerCase().replace(/_/g, ' ')] : []), ...tech.synonyms.map(x => x.toLowerCase())]) if (s.length >= 3) for (const at of find(s.split(/\s+/))) hits.push({id: tech.id, at});
  }
  // A negation covers the FIRST term matched after it (within 4 words, same sentence) and terms joined to it by "or" / "nor"
  // ("no shake or glitch"); a later term it only describes stays wanted ("no neon glow" forbids neon, not glow).
  const starts = [...new Set(hits.map(h => h.at))].sort((a, b) => a - b), negatedAt = new Set<number>();
  words.forEach((w, n) => {if (!NEGATION.has(bare(w))) return;
    let last = -1; for (const at of starts) {if (at <= n || at > n + 4 || sentenceStart(at) > n) continue; if (last < 0 || ['or', 'nor', ','].includes(bare(words[at - 1])) || words[at - 1].endsWith(',')) {negatedAt.add(at); last = at;} else break;}});
  for (const h of hits) (negatedAt.has(h.at) ? forbidden : wanted).add(h.id);
  for (const id of forbidden) wanted.delete(id);
  return {wanted: [...wanted], forbidden: [...forbidden]};
}
/** The owner's words mapped to the catalogue ids they ask for (negated ones excluded — see matchBrief). */
export const matchTechniques = (text: string | null | undefined): string[] => matchBrief(text).wanted;
/** Validated technique ids (unknown and retired ones dropped). */
export const knownTechniques = (ids: unknown): string[] => Array.isArray(ids) ? [...new Set(ids.map(String).map(s => s.trim().toUpperCase().replace(/[\s-]+/g, '_')).filter(id => TECHNIQUE.has(id) && !RETIRED.has(id)))] : [];
/** Requested ids the engine cannot make any more (retired) or does not know: dropped with a note. */
export const droppedTechniques = (ids: unknown): string[] => Array.isArray(ids) ? [...new Set(ids.map(String).map(s => s.trim().toUpperCase().replace(/[\s-]+/g, '_')).filter(id => !TECHNIQUE.has(id) || RETIRED.has(id)))] : [];
/**
 * At most `n` requested ids go to the Director, ranked by the brief — ids in the owner's own words first, then
 * the ones that shape the picture (scenes, living UI, text, cameras, hooks, endings), then the rest; techniques the engine
 * applies on its own every time (cuts on the music, loudness, reading holds, safe zones…) are never spent on the list.
 */
export function rankRequested(ids: string[], ownerWords: string | null | undefined, n = 12): {sent: string[]; held: string[]} {
  const own = new Set(matchTechniques(ownerWords)), visual = new Set<Family>(['SHAPE', 'HOOK', 'SCENE', 'LIVING', 'TEXT', 'CAMERA', 'ENDING', 'TRANSITION']);
  const scored = [...new Set(ids)].filter(id => TECHNIQUE.has(id) && !RETIRED.has(id)).map((id, i) => {const t = TECHNIQUE.get(id)!; const always = t.status === 'READY' && /^always\.?$/i.test(t.when.trim());
    return {id, i, score: (own.has(id) ? 4 : 0) + (visual.has(t.family) ? 2 : 0) + (t.family === 'LOOK' ? 1 : 0) - (always ? 10 : 0)};}).sort((a, b) => b.score - a.score || a.i - b.i);
  const sent = scored.filter(x => x.score > -5).slice(0, n).map(x => x.id);
  return {sent, held: scored.map(x => x.id).filter(id => !sent.includes(id))};
}

/**
 * The compact catalogue text both Directors read. `forChat` adds the tune keys and the not-adopted list, so the chat can
 * answer "what can you do / what styles are there?" and map any request to ids.
 */
export function catalogText(forChat = false, compact = false): string {
  const families: Array<[Family, string]> = [['SHAPE', 'Story shapes (shape)'], ['HOOK', 'Hooks, first ≤ 3 s (hook) — never a result, number or profit hook'], ['SCENE', 'Scene kinds (scene)'], ['CAMERA', 'Camera presets (camera) — one smooth path per shot, zoom in ONE direction, still while reading, never on the beat'],
    ['TRANSITION', 'Transitions (transition) — never a dissolve between two pictures'], ['TEXT', 'Type styles (textStyle) — ≤ 9 words on screen'], ['LIVING', 'Living UI (techniques)'], ['LOOK', 'Look (look / techniques)'], ['SOUND', 'Sound (sound / techniques)'], ['PACING', 'Pacing (techniques)'], ['ENDING', 'Endings (ending)'], ['FORMAT', 'Formats'], ['VOICE', 'Copy voices (voice)']];
  const lines = families.map(([f, title]) => `${title}: ${CATALOG.filter(t => t.family === f && !RETIRED.has(t.id)).map(t => `${t.id}${t.status === 'ON_REQUEST' ? '*' : ''}${compact ? '' : ` = ${forChat ? t.label : t.does}`}${t.needs?.length && !compact ? ` [needs ${t.needs.join('+').toLowerCase()}]` : ''}`).join('; ')}.`);
  lines.push('* = only when the owner asks for it by name.');
  if (forChat) {
    lines.push(`Adjustable settings (tune keys and ranges): ${TUNE_KEYS.map(k => {const s = TUNE_SPEC[k] as NumSpec | EnumSpec | BoolSpec | HexSpec; return `${k} ${s.kind === 'num' ? `${s.min}-${s.max}` : s.kind === 'enum' ? s.values.slice(0, 8).join('|') + (s.values.length > 8 ? '|…' : '') : s.kind === 'bool' ? 'true|false' : '#rrggbb'}`;}).join('; ')}.`);
    lines.push(`Not adopted (say why when asked): ${NOT_ADOPTED.map(n => `${n.what} — ${n.why}`).join('; ')}.`);
  }
  return lines.join('\n');
}
