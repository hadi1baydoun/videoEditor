import {z} from 'zod';
import {motionConfigSchema} from './motion.js';

export const REGISTRY_VERSION = '1.1.0' as const;
const id = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const uuid = z.string().uuid();
export const timeUs = z.number().int().nonnegative().max(12 * 3600_000_000);
export const regionSchema = z.object({space: z.literal('source_normalized'), transformVersion: z.literal('1'), x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().positive().max(1), h: z.number().positive().max(1)}).strict().refine(r => r.x + r.w <= 1 && r.y + r.h <= 1, 'Region exceeds source');
const outputRect = z.object({x: z.number().min(0.02).max(0.98), y: z.number().min(0.16).max(0.95), w: z.number().min(0.05).max(0.96), h: z.number().min(0.05).max(0.79)}).strict().refine(r => r.x + r.w <= 0.98 && r.y + r.h <= 0.95, 'Panel exceeds the safe output area');
export const rateSchema = z.object({num: z.number().int().positive().max(1_000_000), den: z.number().int().positive().max(1_000_000)}).strict().refine(r => r.num / r.den >= 0.25 && r.num / r.den <= 4, 'Rate must be between one quarter and four');
export const contentSchema = z.discriminatedUnion('kind', [
  z.object({kind: z.literal('CREATIVE'), text: z.string().trim().min(1).max(180)}).strict(),
  z.object({kind: z.literal('FACT'), claimId: id}).strict(),
]);
const interval = {startUs: timeUs, endUs: timeUs.positive()};
const color = z.enum(['amber', 'blue', 'white', 'mint']);
const visual = {...interval, assetId: uuid, rect: regionSchema};
/**
 * Nothing about an effect is fixed. Every visual, text and sound effect may carry `tune` — the
 * adjustable settings the renderer reads (absent = the standard look). The owner (Inspector, on-screen), the chat and the
 * Director all set the same fields.
 */
export const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/);
/** DECELERATE = cubic-bezier(0.22, 1, 0.36, 1): a fast start that settles softly. */
export const EASINGS = ['SMOOTH', 'GENTLE', 'SNAPPY', 'LINEAR', 'BOUNCE', 'DECELERATE'] as const;
export const TEXT_MOTIONS = ['FADE', 'RISE', 'SLIDE', 'POP', 'TYPE', 'BLUR', 'NONE'] as const;
export const MARK_SHAPES = ['ROUNDED', 'BOX', 'RING', 'PILL', 'UNDERLINE', 'BRACKETS'] as const;
export const SFX_SOUNDS = ['CLICK', 'WHOOSH', 'POP', 'DING', 'RISE', 'TYPING', 'SWOOSH_DOWN', 'IMPACT'] as const;
/** How a just-loaded area builds itself in (visual.reveal): WIPE = progressive left-to-right draw with a glowing leading edge (charts), ROWS = staggered top-to-bottom bands (tables, lists, badges). */
export const REVEAL_STYLES = ['WIPE', 'ROWS'] as const;
export const tuneSchema = z.object({
  /** camera: how long the move in and back out takes, and its curve; hold false = no move back out */
  easeInMs: z.number().int().min(0).max(5000), easeOutMs: z.number().int().min(0).max(5000), easing: z.enum(EASINGS), hold: z.boolean(),
  /** camera: start from where the previous close view of this recording ended (one continuous camera, no zoom-out and cut) */
  glide: z.boolean(),
  /** marks (highlight, callout, arrow, click, spotlight) */
  shape: z.enum(MARK_SHAPES), thickness: z.number().min(1).max(14), dim: z.number().min(0).max(0.9), glow: z.number().min(0).max(1), pulse: z.boolean(), padding: z.number().min(0).max(60), size: z.number().min(0.4).max(3),
  /** colours (any hex, also #RRGGBBAA): the mark/accent, the text and the text panel */
  color: hexColor, textColor: hexColor, background: hexColor,
  /** text */
  weight: z.number().int().min(300).max(900), align: z.enum(['LEFT', 'CENTER', 'RIGHT']), enter: z.enum(TEXT_MOTIONS), exit: z.enum(TEXT_MOTIONS), animMs: z.number().int().min(0).max(3000), wordByWord: z.boolean(), radius: z.number().min(0).max(40),
  /** overall opacity, and blur strength in pixels (visual.blur) */
  opacity: z.number().min(0.05).max(1), amount: z.number().min(1).max(40),
}).partial().strict();
export type Tune = z.infer<typeof tuneSchema>;
const tune = {tune: tuneSchema.optional()};
const operation = <N extends string, S extends z.ZodType>(op: N, params: S) => z.object({id, op: z.literal(op), version: z.literal(1), dependsOn: z.array(id).max(32).default([]), params}).strict();

export const operationSchemas = {
  'source.trim': operation('source.trim', z.object({clipId: id, assetId: uuid, inUs: timeUs, outUs: timeUs.positive()}).strict()),
  'source.split': operation('source.split', z.object({inputClipId: id, atUs: timeUs.positive(), leftClipId: id, rightClipId: id}).strict()),
  'source.speed': operation('source.speed', z.object({inputClipId: id, clipId: id, rate: rateSchema}).strict()),
  'source.hold': operation('source.hold', z.object({clipId: id, assetId: uuid, atUs: timeUs, durationUs: timeUs.positive().max(60_000_000)}).strict()),
  'source.concat': operation('source.concat', z.object({clipIds: z.array(id).min(1).max(200)}).strict()),
  'visual.fit': operation('visual.fit', z.object({...interval, assetId: uuid}).strict()),
  'visual.reframe': operation('visual.reframe', z.object({...visual, ...tune}).strict()),
  'visual.zoom': operation('visual.zoom', z.object({...visual, fromScale: z.number().min(1).max(3), toScale: z.number().min(1).max(3), ...tune}).strict()),
  'visual.pan': operation('visual.pan', z.object({...interval, assetId: uuid, from: regionSchema, to: regionSchema, ...tune}).strict()),
  'visual.highlight': operation('visual.highlight', z.object({...visual, color, ...tune}).strict()),
  'visual.arrow': operation('visual.arrow', z.object({...visual, color, direction: z.enum(['left', 'right', 'up', 'down']), ...tune}).strict()),
  'visual.dim_surroundings': operation('visual.dim_surroundings', z.object({...visual, opacity: z.number().min(0.1).max(0.85), ...tune}).strict()),
  'visual.callout': operation('visual.callout', z.object({...visual, content: contentSchema, color, ...tune}).strict()),
  /** Blur the whole picture (texts stay sharp), e.g. behind the end card. */
  'visual.blur': operation('visual.blur', z.object({...interval, ...tune}).strict()),
  /** A just-loaded area of the recording builds itself in from its own pixels (no generated imagery). */
  'visual.reveal': operation('visual.reveal', z.object({...visual, style: z.enum(REVEAL_STYLES), ...tune}).strict()),
  /** A glowing signal trail from one marked element (from) to the next (rect), drawn just before the next action. */
  'visual.flow': operation('visual.flow', z.object({...visual, from: regionSchema, ...tune}).strict()),
  /** A click ring on a control (a ripple where the mouse clicks). */
  'visual.click': operation('visual.click', z.object({...visual, color, ...tune}).strict()),
  /** A short sound effect on the sound-effects track (synthesized locally, no licence needed); gainDb is its loudness. */
  'audio.sfx': operation('audio.sfx', z.object({...interval, sound: z.enum(SFX_SOUNDS), gainDb: z.number().min(-40).max(0)}).strict()),
  'text.title': operation('text.title', z.object({...interval, content: contentSchema, look: z.enum(['HERO', 'CORNER', 'LOWER_THIRD', 'GLASS', 'SUBTITLE', 'KEYWORD', 'NOTE', 'BOLD', 'MINIMAL', 'TECH']).optional(), place: z.object({x: z.number().min(0).max(1), y: z.number().min(0).max(1)}).strict().optional(), ...tune}).strict()),
  'text.chapter': operation('text.chapter', z.object({...interval, content: contentSchema, look: z.enum(['HERO', 'CORNER', 'LOWER_THIRD', 'GLASS', 'SUBTITLE', 'KEYWORD', 'NOTE', 'BOLD', 'MINIMAL', 'TECH']).optional(), place: z.object({x: z.number().min(0).max(1), y: z.number().min(0).max(1)}).strict().optional(), ...tune}).strict()),
  'text.lower_third': operation('text.lower_third', z.object({...interval, content: contentSchema, look: z.enum(['HERO', 'CORNER', 'LOWER_THIRD', 'GLASS', 'SUBTITLE', 'KEYWORD', 'NOTE', 'BOLD', 'MINIMAL', 'TECH']).optional(), place: z.object({x: z.number().min(0).max(1), y: z.number().min(0).max(1)}).strict().optional(), ...tune}).strict()),
  'text.cta': operation('text.cta', z.object({...interval, content: contentSchema, look: z.enum(['HERO', 'CORNER', 'LOWER_THIRD', 'GLASS', 'SUBTITLE', 'KEYWORD', 'NOTE', 'BOLD', 'MINIMAL', 'TECH']).optional(), place: z.object({x: z.number().min(0).max(1), y: z.number().min(0).max(1)}).strict().optional(), ...tune}).strict()),
  'layout.panel': operation('layout.panel', z.object({...interval, assetId: uuid, rect: outputRect}).strict()),
  'layout.inset': operation('layout.inset', z.object({...interval, assetId: uuid, rect: outputRect}).strict()),
  'layout.split': operation('layout.split', z.object({...interval, panels: z.array(z.object({clipId: id, rect: regionSchema, box: outputRect}).strict()).length(2)}).strict()),
  'layout.metric_card': operation('layout.metric_card', z.object({...interval, claimId: id, rect: outputRect}).strict()),
  'motion.keyframes': operation('motion.keyframes', z.object({...interval, assetId: uuid, keys: z.array(z.object({atUs: timeUs, rect: regionSchema}).strict()).min(2).max(64), ...tune}).strict()),
  'text.subtitle': operation('text.subtitle', z.object({...interval, trackId: id}).strict()),
  'chart.series': operation('chart.series', z.object({...interval, seriesId: id, style: z.enum(['line', 'bar']), rect: outputRect}).strict()),
  'chart.comparison': operation('chart.comparison', z.object({...interval, seriesIds: z.array(id).min(2).max(4), rect: outputRect}).strict()),
  'chart.annotation': operation('chart.annotation', z.object({...interval, chartOperationId: id, claimId: id, rect: outputRect}).strict()),
  'transition.cut': operation('transition.cut', z.object({afterClipId: id}).strict()),
  'transition.fade': operation('transition.fade', z.object({afterClipId: id, durationUs: timeUs.positive().max(2_000_000)}).strict()),
  'transition.slide': operation('transition.slide', z.object({afterClipId: id, durationUs: timeUs.positive().max(2_000_000), direction: z.enum(['left', 'right'])}).strict()),
  'privacy.mask': operation('privacy.mask', z.object({policyId: id}).strict()),
  'privacy.blur': operation('privacy.blur', z.object({policyId: id}).strict()),
  'privacy.track_region': operation('privacy.track_region', z.object({policyId: id, maskId: id}).strict()),
} as const;
export type OperationName = keyof typeof operationSchemas;
export type Operation = z.infer<(typeof operationSchemas)[OperationName]>;
export const operationSchema = z.union(Object.values(operationSchemas) as [(typeof operationSchemas)[OperationName], (typeof operationSchemas)[OperationName], ...(typeof operationSchemas)[OperationName][]]);
export const operationsSchema = z.array(operationSchema).max(300);
export const legacyRectSchema = z.object({x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().positive().max(1), h: z.number().positive().max(1)}).strict().refine(r => r.x + r.w <= 1 && r.y + r.h <= 1, 'Rectangle exceeds source');
/** holdUs: the frame at inUs is held still for holdUs instead of playing [inUs, outUs). */
/** enter: how a clip comes in. It never changes timing: the clip starts where it starts and
 * eases in over its first ~0.45 s (FADE from the background, SLIDE in from the side, ZOOM settling from slightly closer). */
export const ENTER_STYLES = ['FADE', 'DIP', 'SLIDE', 'WIPE', 'IRIS', 'WHIP', 'ZOOM', 'BLUR'] as const;
/** Text looks the Director chooses (the renderer draws each; absent = the default look). */
export const TITLE_LOOKS = ['HERO', 'CORNER'] as const, CAPTION_LOOKS = ['LOWER_THIRD', 'SUBTITLE', 'KEYWORD', 'NOTE'] as const;
export const segmentSchema = z.object({assetId: uuid, inUs: timeUs, outUs: timeUs.positive(), rate: z.number().min(0.25).max(4).default(1), holdUs: timeUs.positive().max(10_000_000).optional(), enter: z.enum(ENTER_STYLES).optional(), enterMs: z.number().int().min(100).max(3000).optional()}).strict().refine(s => s.outUs > s.inUs, 'Empty source interval');
// Additive minor capability extension: all existing 1.0 plans remain valid.
// The optional field is not defaulted into old persisted objects, so old hashes
// are preserved. Compilation treats an absent operations field as an empty list.
export const timelinePlanSchema = z.object({schemaVersion: z.literal('1.0'), evidenceClass: z.enum(['TEST_FIXTURE', 'REAL_OWNER_MEDIA']), projectId: uuid, title: z.string().max(160), segments: z.array(segmentSchema).min(1).max(100), highlights: z.array(z.object({...interval, rect: legacyRectSchema, color: z.enum(['amber', 'blue', 'white'])}).strict()).max(50), operations: operationsSchema.optional(), width: z.literal(1280), height: z.literal(720), fps: z.literal(30),
  /** Owner crop per recording (source fractions); replaces the automatically detected page area. */
  crop: z.array(z.object({assetId: uuid, rect: z.object({x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().gt(0).max(1), h: z.number().gt(0).max(1)}).strict()}).strict()).max(20).optional(),
  /** The motion look this version was made with (camera rig, 2.5D plane, pop-out, pacing, sound); absent = Clean 2D. */
  motion: motionConfigSchema.optional()}).strict();
export type TimelinePlan = z.infer<typeof timelinePlanSchema>;
export type Region = z.infer<typeof regionSchema>;
