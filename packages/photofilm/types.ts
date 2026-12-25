/**
 * Photo film (owner, 2026-10-11): a cinematic video made from still photos — trailer, product description, motivation or
 * promo. The Director looks at the photos and writes several different concepts (style, camera, words, the parts that come
 * alive); this local engine renders each one. Shared by the server planner, the Remotion composition and the web editor.
 *
 * Director engine v3: a film is a list of scenes of many kinds (fly-overs, macros, kinetic type,
 * big numbers, stacks, widgets, bridges…), every number and choice comes from the catalogue's tune (catalog.ts) and the
 * camera is driven by one rig (rig.ts).
 */
import type {FilmTune, FontId, Widget} from './catalog.js';
export const PURPOSES = ['TRAILER', 'PRODUCT', 'MOTIVATION', 'PROMO'] as const;
export type Purpose = typeof PURPOSES[number];
/** The six original camera moves (plans made before v3 use them; they are camera presets now). */
export const MOVES = ['PUSH_3D', 'ORBIT', 'PAN', 'PULL_BACK', 'RISE', 'DRIFT'] as const;
export type Move = typeof MOVES[number];
export const ASPECTS = {'16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1080, 1080], '4:5': [1080, 1350]} as const;
export type Aspect = keyof typeof ASPECTS;
export const ASPECT_IDS = Object.keys(ASPECTS) as [Aspect, ...Aspect[]];
export const GRADES = ['NEON_DARK', 'CLEAN_BRIGHT', 'WARM_GOLD', 'COLD_STEEL', 'SYNTH_PURPLE', 'NOIR', 'BLEACH_BYPASS', 'HIGH_KEY_CLEAN'] as const;
export type Grade = typeof GRADES[number];
export const TRANSITIONS = ['FLASH', 'FADE', 'LIGHT', 'WHIP', 'DIP'] as const;
export type Transition = typeof TRANSITIONS[number];
export const TITLE_FONTS = ['BOLD', 'WIDE', 'SERIF', 'LIGHT'] as const;
export const AMOUNTS = ['NONE', 'LOW', 'HIGH'] as const;
export const POP_KINDS = ['CARD', 'CHART', 'GLOW', 'COUNT'] as const;
/** How a cut enters an item: any catalogue transition id (CUT, WHIP, FLASH, GLIDE, SMASH_CUT, IRIS, LIGHT_LEAK…). */
export type ItemTransition = string;
/** A picture-to-picture cut never dissolves: the film's calm transitions become a glide, the light wipe a punch-through. */
export const shotTransition = (t: ItemTransition): ItemTransition => t === 'FADE' || t === 'DIP' ? 'GLIDE' : t === 'LIGHT' ? 'FLASH' : t;

/**
 * Trailer director archetypes: versions made together each get a different
 * one, so they differ in camera grammar, pacing, cuts and voice — not only in colour. Dutch angles, shake and the beat glitch
 * exist only when the owner asks for them (DUTCH / SHAKE / GLITCH, STRONG emphasis).
 */
export const ARCHETYPES = ['FINCHER', 'APPLE', 'KINETIC'] as const;
export type Archetype = typeof ARCHETYPES[number];
export const ARCHETYPE: Record<Archetype, {label: string; moves: Move[]; transition: ItemTransition; shotSeconds: number; popSeconds: number; maxShotSeconds: number | null;
  montage: {cuts: number; seconds: number} | null; intensity: number; perspective: number; dutch: number; shake: boolean; glitch: boolean; exploded: number; streaks: typeof AMOUNTS[number]; letterbox: boolean; voice: string; music: string}> = {
  FINCHER: {label: 'Cyberpunk precision', moves: ['PUSH_3D', 'DRIFT', 'PUSH_3D', 'PAN'], transition: 'FLASH', shotSeconds: 3.5, popSeconds: 0.67, maxShotSeconds: null, montage: {cuts: 5, seconds: 0.8},
    intensity: 0.6, perspective: 1.6, dutch: 0, shake: false, glitch: true, exploded: 1, streaks: 'LOW', letterbox: true,
    voice: 'Cold, surgical, institutional. Short hard statements, e.g. "Emotion hesitates. Code executes."', music: 'dark tense cinematic pulse bass hits'},
  APPLE: {label: 'Luxury spatial reveal', moves: ['ORBIT', 'RISE', 'PULL_BACK', 'ORBIT', 'DRIFT'], transition: 'GLIDE', shotSeconds: 3.6, popSeconds: 0.73, maxShotSeconds: null, montage: null,
    intensity: 0.75, perspective: 0.8, dutch: 0, shake: false, glitch: false, exploded: 1.9, streaks: 'LOW', letterbox: false,
    voice: 'Visionary, effortless, minimalist, e.g. "Engineered for precision. Proven before deployment."', music: 'elegant minimal electronic ambient rising'},
  KINETIC: {label: 'Kinetic pulse', moves: ['PUSH_3D', 'PAN', 'ORBIT', 'RISE', 'PAN'], transition: 'WHIP', shotSeconds: 1.3, popSeconds: 0.27, maxShotSeconds: 1.8, montage: null,
    intensity: 0.95, perspective: 0.9, dutch: 7, shake: true, glitch: false, exploded: 1.2, streaks: 'HIGH', letterbox: true,
    voice: 'Bold, urgent, commanding imperatives, e.g. "Build the rule. Prove the edge. Unleash the fleet."', music: 'driving electronic hybrid orchestral risers braams sub bass'},
};
/** The company's colours: everything in a trailer is lit and graded from these (never the photo's own tint). */
export interface Brand {primary: string; background: string; backgroundTo: string; nebula: [string, string, string]; text: string; secondary?: string}
/** Algonney's identity (default when the owner has not set brand colours): electric cyan on deep-space navy with a nebula. */
export const DEFAULT_BRAND: Brand = {primary: '#00f0ff', background: '#050b1a', backgroundTo: '#0a1128', nebula: ['#1e1b4b', '#3b0764', '#0284c7'], text: '#ffffff', secondary: '#38bdf8'};

/** The look of one concept. Each variant gets its own, so versions really differ. */
export interface FilmStyle {grade: Grade; accent: string; transition: Transition; letterbox: boolean; titleFont: typeof TITLE_FONTS[number]; streaks: typeof AMOUNTS[number]; particles: typeof AMOUNTS[number]; camera: 'CALM' | 'BOLD';
  /** Trailers: the director archetype of this version, and the brand palette it is graded in. */ archetype?: Archetype; brand?: Brand;
  /** Versions made together fly differently: a left-to-right orbital crane, or centred dives along the Z axis. */ trajectory?: 'CRANE' | 'DIVE';
  /** Musical emphasis: SUBTLE (default) = music drives lights, cards and sound only; STRONG = the
   * archetype's beat glitch and shake, only when the owner asked for them. */ emphasis?: 'SUBTLE' | 'STRONG';
  /** Number counters roll up only when on (trailers default on; "no counters" turns them off). */ counters?: boolean;
  /** v3: the display and text fonts, the default text animation, the look layers and the background of shots. */
  font?: FontId; bodyFont?: FontId; textStyle?: string; looks?: string[]; background?: string; voice?: string}
/** Everything the composition needs for one photo: the sharp image and its locally pre-blurred companions. */
export interface FilmPhoto {id: string; url: string; blurUrl: string; glowUrl: string; width: number; height: number; focusX: number; focusY: number; accent: string; luma: number;
  /** The narrowest window (fraction of the photo width) that stays sharp at the output resolution (≤ ~1.3× enlargement). */ sharpW?: number;
  /** The picture's own pixels (never the dark-theme copy) for cut-out hero cards, at full brightness. */ rawUrl?: string;
  /** The brightness gain matching this still to the film's shared grade (≈ 0.95-1.12). */ gain?: number}
export type Box = {x: number; y: number; w: number; h: number};
/**
 * A real element of the photo that comes alive (fractions of the photo): CARD lifts out as a glowing glass slab, CHART has its
 * line drawn in light with a bright head running along it (path = points inside the box, measured from the photo), GLOW
 * lights up in place (buttons, numbers, headlines), BAR fills left to right (a measured progress / equity bar).
 */
export interface FilmPop {x: number; y: number; w: number; h: number; label: string | null; kind: typeof POP_KINDS[number] | 'BAR'; path?: number[];
  /** COUNT: the number exactly as the photo shows it (it rolls up to it, then the real pixels show again), and the element's colours.
   * CHART: bg is the chart's own background, used to erase the real line ahead of the light that draws it. */
  value?: string; bg?: string; fg?: string;
  /** COUNT: where the number's own line of text sits inside the element (fractions of the element), measured from the photo. */
  line?: {x: number; y: number; w: number; h: number};
  /** CHART: the line was traced confidently, so a small light may ride on it; otherwise the real chart is only revealed. */ tip?: boolean;
  /** A small pill or button: its parent section, framed with it so it never floats alone (fractions of the photo). */ ctx?: {x: number; y: number; w: number; h: number};
  /** §14: the repaired page behind this element (asset id of a clean-plate patch), so a lifted card leaves no dark hole. */ plate?: string;
  /** Measured corner radius (fraction of the element's shorter side), so a lifted card keeps its real outline. */ radius?: number;
  /** A result / chart / number element (longer reading hold). */ result?: boolean;
  /** Living UI (§10G): the field's own words typed in (only text read from the screen), a hand-drawn annotation (on request),
   * a pulsing status dot (LIVE screens only). */ typing?: string; annotate?: boolean; statusPulse?: boolean;
  /** Layers: a photograph's subject is lifted as a cut-out through its alpha mask (asset id); depth
   * scales how far the layer rises (nesting in a screen, near / far in a photo). */ mask?: string; depth?: number;
  /** The element's own background is uniform (a cover / plate of it is
   * invisible — else only light effects are used), its text rows (fractions of the element: [top, bottom]) for a row-by-row
   * reveal, a WHOLE card (every glyph inside its edges with a margin — the only kind that may be lifted as a cut-out), a ring
   * gauge (conic sweep reveal), and the owner's / the film's climax number shown in place. */
  uniform?: boolean; rows?: Array<[number, number]>; whole?: boolean; ring?: boolean; climax?: boolean;
  /** The element re-created as a live component (see widgets/), drawn exactly over it. */ widget?: WidgetSpec | null}
/** The living widget library (one component file per type in packages/photofilm/widgets). */
export const WIDGET_TYPES = ['NUMBER', 'KPI', 'RING', 'LINE', 'AREA', 'BARS', 'TABLE', 'LIST', 'STATUS', 'BUTTON'] as const;
export type WidgetType = typeof WIDGET_TYPES[number];
/** A re-created element: its type, the verified value and label, the real chart shape / rows, and the style sampled from the
 * screenshot (element fractions for boxes; radius = share of the shorter side). */
export interface WidgetSpec {type: WidgetType; value?: string | null; label?: string | null; percent?: number | null; path?: number[]; area?: boolean; rows?: Array<[number, number]>;
  style: {bg: string; fg: string; sub?: string; line?: string | null; border?: string | null; radius: number; weight?: number; align?: 'left' | 'center' | 'right'; valueBox?: Box | null; labelBox?: Box | null}}
/**
 * Every scene has a stable id: kept through revisions, edits, the motion guard
 * and the render cache, so a targeted change replaces only its own scenes and every other scene stays exactly as it was.
 * locked: the owner (or a targeted revision) froze this scene — no revision may change it.
 */
export interface SceneBase {id?: string; locked?: boolean}
/** A crop of a real screen used by stacks, splits, bentos, morphs and exploded views. */
export interface FilmLayer {photoId: string; box: Box; label?: string | null; plate?: string}
/** tin: how the cut into this item looks (absent = the film's transition). emerge: the opening shot rises out of the dark void;
 * toVoid: the last shot pulls back through the glass into the void before the title. */
export interface FilmShot extends SceneBase {kind: 'SHOT'; photoId: string; from: number; frames: number; move: Move; caption: string | null; view: {x: number; y: number; w: number; h: number}; pops: FilmPop[]; tin?: ItemTransition; emerge?: boolean; toVoid?: boolean;
  /** Climax montage cut: a fast punch-in with a burst of light and one bold word slammed on screen. */ punch?: boolean; word?: string | null;
  /** The screen's story stage (overview, rules, verification…): scenes of one stage glide into each other. */ stage?: string;
  /** Sibling cards of the same screen floating on a mid plane around the hero (the parallax shelf). */ shelf?: Array<{x: number; y: number; w: number; h: number; plate?: string}>;
  /** v3: the scene kind drawn by the shot renderer, its camera preset, text style, caption place and tune. */
  scene?: 'FLY' | 'MACRO' | 'SCROLL' | 'CURSOR' | 'CHAIN' | 'DEVICE' | 'AI_PLATE' | 'AI_BACKDROP' | 'BUTTON' | 'MONTAGE';
  camera?: string; textStyle?: string; captionPlace?: string; tune?: FilmTune; techniques?: string[];
  /** CHAIN: a laser runs through the pops in order. CURSOR: the pop the cursor presses. CHART_CHASE on the chart pop. */
  chain?: boolean; cursor?: number | null; chase?: boolean; rack?: boolean;
  /** Draw a pointer arrow at the press (only when the owner asked for a cursor); otherwise the press is a scale + one soft ring. */
  pointer?: boolean;
  /** AI footage (asset id) behind or around the real screen; DEVICE frame. */ footage?: string | null; device?: 'LAPTOP' | 'PHONE' | null;
  /** The moving plate made from THIS screenshot by an image-to-video model (asset id) — drawn behind the engine's sharp real layer. */ aiPlate?: string | null;
  /** The part of the screen shown (photo fractions) — clear of every losing panel; the rest is the soft stage. */ clip?: Box | null;
  /** The screen is a paper / backtest screen: its own label (from the screen) for numbers. */ paperLabel?: string | null;
  /** Motion guard: this shot starts its own framing (no camera continuity from the previous shot of the same screen). */ fresh?: boolean;
  /** The shot is drawn as a CUT-OUT — the hero card's own crop (fractions of the photo) big, sharp
   * and at full brightness on its own depth plane, 1-2 sibling crops on mid planes, the full screen only as a soft, blurred,
   * darkened far background; the camera always drifts. heroW: the hero's target width (fraction of the frame width);
   * textH: the hero's tallest text line (fraction of the photo height, measured), for the readability check. */
  cutout?: {hero: Box; sibs: Box[]; heroW?: number; textH?: number | null; side?: 1 | -1;
    /** The largest enlargement allowed (layout px per source px, drift included): a small card is shown smaller, never blurred. */ maxK?: number;
    /** The hero element's own corner radius (fraction of its shorter side), so the crop and its one frame follow its outline. */ radius?: number;
    /** A sharper copy of exactly the hero box (text-safe AI upscale, else Lanczos + light sharpen) and the hero's own enlargement limit (≤ 2×, layout px per source px). */
    heroAsset?: string; heroMaxK?: number;
    /** The hero's own living-data read (uniform background colour, text rows) for its row reveal. */ live?: {bg: string; uniform: boolean; rows: Array<[number, number]>} | null;
    /** The part of the screen the soft background plane shows — clear of every losing panel. */ plane?: Box | null}}
export interface FilmCard extends SceneBase {kind: 'CARD'; from: number; frames: number; text: string; sub: string | null; style: 'INTRO' | 'TITLE' | 'CTA'; tin?: ItemTransition;
  /** v3: the logo (asset id) and its sting style, the text style and an end-card disclosure line (AI footage, owner's choice). */
  logo?: string | null; sting?: string | null; textStyle?: string; disclosure?: string | null; tune?: FilmTune;
  /** A brand clip (asset id) moving behind the card — from the brand clip library. */ footage?: string | null}
/** TYPE (§1): a full-screen kinetic phrase, 1-3 lines, ≤ 9 words; one key word lit in the brand colour. */
export interface FilmType extends SceneBase {kind: 'TYPE'; from: number; frames: number; lines: string[]; key: string | null; textStyle: string; tin?: ItemTransition; numbered?: string | null; swap?: string[]; tune?: FilmTune;
  /** The brand's intro clip (asset id) behind the hook. */ footage?: string | null}
/** NUMBER (§1): a real number from a screen, very large, with its source crop (the receipt) lifting as a glass slab. */
export interface FilmNumber extends SceneBase {kind: 'NUMBER'; from: number; frames: number; photoId: string; box: Box; value: string; label: string | null; line?: {x: number; y: number; w: number; h: number}; bg?: string; fg?: string; caption: string | null; tin?: ItemTransition; textStyle?: string; tune?: FilmTune}
/** STACK / SPLIT / BENTO / EXPLODED (§1, §10C): real crops of real screens arranged in depth, side by side or in a wall. */
export interface FilmStack extends SceneBase {kind: 'STACK'; from: number; frames: number; mode: 'STACK' | 'SPLIT' | 'BENTO' | 'EXPLODED'; layers: FilmLayer[]; light?: number; caption: string | null; tin?: ItemTransition; textStyle?: string; tune?: FilmTune}
/** WIDGET (§9): a sharp vector widget built only from a screen's exact facts, with its source crop beside it. */
export interface FilmWidget extends SceneBase {kind: 'WIDGET'; from: number; frames: number; widget: Widget; photoId: string; box: Box; caption: string | null; tin?: ItemTransition; tune?: FilmTune;
  data: {value?: string; label?: string | null; before?: string; after?: string; pairLabel?: string | null; rules?: string[][]; percent?: number | null}}
/** MORPH (§10C): the element on screen A flies into its matching element on screen B (matched by the screens' own text). */
export interface FilmMorph extends SceneBase {kind: 'MORPH'; from: number; frames: number; a: FilmLayer; b: FilmLayer; caption: string | null; tin?: ItemTransition; tune?: FilmTune}
/** BRIDGE / TUNNEL (§9): a short procedural 3D fly-through between acts, or an infinite zoom into an element. */
export interface FilmBridge extends SceneBase {kind: 'BRIDGE'; from: number; frames: number; style: 'CORRIDOR' | 'WARP' | 'TUNNEL'; photoId?: string; box?: Box; tin?: ItemTransition; tune?: FilmTune}
/** QUOTE (on request): only a quote the owner supplied, with the owner's attribution. */
export interface FilmQuote extends SceneBase {kind: 'QUOTE'; from: number; frames: number; text: string; by: string | null; tin?: ItemTransition; textStyle?: string; tune?: FilmTune}
/**
 * CLIP: a real range of a video — a recording of the project (evidence)
 * or AI footage (atmosphere only) — placed on the same timeline as the pictures: its range (seconds), speed, the part of the
 * frame kept (view) and, when a subject is followed, its tracked centre over time ([t, cx, cy] triples, seconds from the range
 * start, fractions of the frame), which the framing follows.
 */
export interface FilmClip extends SceneBase {kind: 'CLIP'; from: number; frames: number; asset: string; source: 'RECORDING' | 'FOOTAGE'; start: number; end: number; rate: number; srcW: number; srcH: number; view: Box; track: number[] | null;
  sound: boolean; caption: string | null; stage?: string; tin?: ItemTransition; textStyle?: string; tune?: FilmTune;
  /** The used segment's quality score (0-100) and its global motion per second (fractions of the frame), for motion-matched cuts. */ score?: number; motion?: {dx: number; dy: number};
  /** The project video and segment this range came from (the studio gate can swap it for a better segment). */ clipId?: string; segment?: number}
/** An engine-drawn motion graphic (from-scratch films): chart draw, route map, counter, icon grid, data lines, logo build. */
export const GRAPHIC_KINDS = ['CHART_DRAW', 'ROUTE_MAP', 'COUNTER', 'ICON_GRID', 'DATA_LINES', 'LOGO_BUILD'] as const;
export type GraphicKind = typeof GRAPHIC_KINDS[number];
export interface FilmGraphic extends SceneBase {kind: 'GRAPHIC'; from: number; frames: number; graphic: GraphicKind; title: string | null; words: string[]; value: string | null; series: number[] | null; caption: string | null; tin?: ItemTransition; textStyle?: string; tune?: FilmTune}
export type FilmItem = FilmShot | FilmCard | FilmType | FilmNumber | FilmStack | FilmWidget | FilmMorph | FilmBridge | FilmQuote | FilmClip | FilmGraphic;
/** The composition's props (without the index signature Remotion requires, so they can be picked and omitted). */
export interface FilmPropsCore {
  purpose: Purpose; width: number; height: number; fps: number; frames: number;
  photos: FilmPhoto[]; items: FilmItem[]; style: FilmStyle;
  /** Frames where a transition lands — the cuts, snapped to the music's strong beats. */
  hits: number[];
  /** How each hit looks (same order as hits); absent = the film's transition. */
  hitKinds?: Array<ItemTransition | null>;
  /** The music's strong beats (film frames): card landings, lights and sound sit on them — never the camera. */
  beats?: number[];
  music: {url: string; startSeconds: number; frames: number} | null;
  /** The music opens thin, so the sound design opens on a designed hook (riser + impact). */
  openHook?: boolean;
  /** Sound hits (impacts, whooshes, risers, UI sounds…), synthesized locally. */
  sfx?: Array<{at: number; url: string; volume: number; frames?: number}>;
  /** v3: the film-level tune, asset id → served URL (plates, logo, footage), the music's loudness per frame (0-1). */
  tune?: FilmTune; urls?: Record<string, string>; pulse?: number[];
  /** The music dips for a short break before the title (frames), and a loop ending matches the first frame. */
  musicBreak?: {at: number; frames: number} | null; loopEnd?: boolean;
  /** Techniques of this version (from the catalogue), used by the renderer for on-request looks (STRONG, DUTCH…). */
  techniques?: string[];
  /** Imported AI footage clips by asset id (their length), and the product's domain (abstract stage atmosphere). */
  footage?: Record<string, {seconds: number}>; domain?: string | null;
  /** The music builds — it starts at floor × its level and rises to full by the drop (frame). */
  musicBuild?: {to: number; floor: number} | null;
  /** The largest enlargement of a screenshot crop — layout px per source px (1.25 / output scale). */
  sharpK?: number;
}
export interface FilmProps extends FilmPropsCore, Record<string, unknown> {}
export const boxKey = (b: Box) => [b.x, b.y, b.w, b.h].map(v => Math.round(v * 10000)).join(',');

/** Built-in direction for each purpose ("backend prompt"): pacing, words and the default look. */
export const RECIPES: Record<Purpose, {pops: number; label: string; shotSeconds: number; popSeconds: number; moves: Move[]; music: string; brief: string; style: FilmStyle}> = {
  TRAILER: {pops: 4, label: 'Trailer', shotSeconds: 3.4, popSeconds: 0.8, moves: ['PUSH_3D', 'ORBIT', 'RISE', 'PAN', 'PULL_BACK', 'PUSH_3D'], music: 'epic cinematic trailer',
    brief: 'A cinematic movie-style trailer: a mysterious cold open, a short intro line, rising tension shot by shot, then the big title and a call to action. Few, powerful words; each caption at most six words; dramatic and premium.',
    style: {grade: 'NEON_DARK', accent: '#36e0ff', transition: 'FLASH', letterbox: true, titleFont: 'BOLD', streaks: 'HIGH', particles: 'LOW', camera: 'BOLD'}},
  PRODUCT: {pops: 3, label: 'Product', shotSeconds: 4.2, popSeconds: 0.8, moves: ['PUSH_3D', 'PAN', 'ORBIT', 'DRIFT', 'PUSH_3D', 'RISE'], music: 'modern corporate technology upbeat',
    brief: 'A clear product description video: what it is, then one benefit per photo in plain words, then the product name and a call to action. Each caption names what the viewer sees and why it matters, at most eight words.',
    style: {grade: 'CLEAN_BRIGHT', accent: '#2f7bff', transition: 'FADE', letterbox: false, titleFont: 'LIGHT', streaks: 'LOW', particles: 'NONE', camera: 'CALM'}},
  MOTIVATION: {pops: 1, label: 'Motivation', shotSeconds: 4.6, popSeconds: 0.8, moves: ['PULL_BACK', 'DRIFT', 'RISE', 'PULL_BACK', 'ORBIT', 'DRIFT'], music: 'inspiring motivational cinematic piano strings',
    brief: 'An inspiring motivational film: short powerful lines that build emotion photo by photo, ending with one strong message. Each caption at most seven words, direct and uplifting.',
    style: {grade: 'WARM_GOLD', accent: '#ffb347', transition: 'LIGHT', letterbox: false, titleFont: 'SERIF', streaks: 'LOW', particles: 'HIGH', camera: 'CALM'}},
  PROMO: {pops: 1, label: 'Promo', shotSeconds: 2.6, popSeconds: 0.47, moves: ['PUSH_3D', 'PAN', 'ORBIT', 'RISE', 'PUSH_3D', 'PAN'], music: 'energetic upbeat electronic',
    brief: 'An attractive, energetic promo: fast punchy cuts, bold short words that grab attention, ending with the name and a strong call to action. Each caption at most five words.',
    style: {grade: 'SYNTH_PURPLE', accent: '#ff3fd1', transition: 'WHIP', letterbox: false, titleFont: 'BOLD', streaks: 'HIGH', particles: 'LOW', camera: 'BOLD'}},
};
