import {z} from 'zod';

// Kept here (not imported from schemas.ts, which imports this module): the camera curves and a hex colour.
const EASINGS = ['SMOOTH', 'GENTLE', 'SNAPPY', 'LINEAR', 'BOUNCE', 'DECELERATE'] as const;
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);

/**
 * Motion look: one configuration object per project/style
 * preset that the edit compiler (pacing, camera, sound) and the renderer (2.5D plane, pop-out, flow lines, reveals) read.
 * Nothing in it names a timestamp, coordinate or text: every rule applies to any screen recording.
 *
 * Fixed rules that hold in every preset: close-ups only crop and scale the recording's own pixels (no generative redraw),
 * consecutive close views glide from one element to the next instead of zooming out and cutting, no dissolve rides through
 * a scroll, captions live inside their step, and text never covers the brand logo or the explained control.
 */
export const MOTION_PRESETS = ['CLEAN_2D', 'LUXURY_25D', 'HYBRID'] as const;
export type MotionPreset = typeof MOTION_PRESETS[number];
export const MOTION_PRESET_LABELS: Record<MotionPreset, string> = {CLEAN_2D: 'Clean 2D walkthrough', LUXURY_25D: 'Luxury 2.5D trailer', HYBRID: 'Hybrid'};

const brandColors = z.object({primary: hexColor, secondary: hexColor, text: hexColor, background: hexColor}).partial().strict();
const cameraConfig = z.object({
  /** Readable close-view scale range during interactions (1.5 = 150 %). */
  minScale: z.number().min(1).max(3), maxScale: z.number().min(1).max(3),
  easingCurve: z.enum(EASINGS),
  /** Two close views of one recording closer than this glide from one element to the next (no zoom-out and cut). */
  glideGapMs: z.number().int().min(0).max(8000),
  enable3DTilt: z.boolean(),
  /** pitch = rotateX (0–18°), yaw = rotateY (−12–12°), drift = slow orbit over a clip (0–4°). */
  tiltAngles: z.object({pitch: z.number().min(0).max(18), yaw: z.number().min(-12).max(12), drift: z.number().min(0).max(4)}).strict(),
  perspectivePx: z.number().int().min(600).max(4000),
  /** Depth-of-field blur at the plane's edges (0 = none, 1 = strong). */
  edgeBlur: z.number().min(0).max(1),
}).strict();
const spotlightConfig = z.object({
  /** Highlighted element lifts off the page (Z axis) as a card with a glass border in the brand colour. */
  enableZPopout: z.boolean(),
  backdropDimOpacity: z.number().min(0).max(0.8),
  backdropBlurPx: z.number().min(0).max(10),
  popScale: z.number().min(1).max(1.25),
  borderGlowIntensity: z.number().min(0).max(1),
  /** Animated glowing path from one marked element to the next before the action. */
  enableFlowLines: z.boolean(),
  /** A page that has just loaded builds itself in (progressive wipe for charts, staggered rows for tables). */
  enableRevealHooks: z.boolean(),
}).strict();
const pacingConfig = z.object({
  /** Blank loading frames and idle waits longer than this are cut down. */
  maxIdleGapMs: z.number().int().min(500).max(10000),
  /** Speed of kept interaction footage (typing, dropdowns, menus): 1 = real time, below 1 = slower to read, above = brisker. */
  dropdownSpeedMultiplier: z.number().min(0.5).max(2),
  hideSpeedBadges: z.boolean(),
}).strict();
const audioConfig = z.object({
  /** Background music level (1 = as mixed, 0.5 ≈ −6 dB). Music is always ducked under narration and faded out at the end. */
  bgmVolume: z.number().min(0.05).max(1),
  /** Event-driven sound: whoosh on fast camera moves, click on presses, impact on major transitions, riser into the end card. */
  enableAutoSFX: z.boolean(),
}).strict();

export const motionConfigSchema = z.object({
  preset: z.enum(MOTION_PRESETS),
  brandColors: brandColors.optional(),
  cameraConfig, spotlightConfig, pacingConfig, audioConfig,
}).strict();
export type MotionConfig = z.infer<typeof motionConfigSchema>;

/** What the owner saves: a preset plus any settings changed from it. */
export const motionSettingsSchema = z.object({
  preset: z.enum(MOTION_PRESETS),
  brandColors: brandColors.optional(),
  cameraConfig: cameraConfig.partial().extend({tiltAngles: cameraConfig.shape.tiltAngles.partial().optional()}).optional(),
  spotlightConfig: spotlightConfig.partial().optional(),
  pacingConfig: pacingConfig.partial().optional(),
  audioConfig: audioConfig.partial().optional(),
}).strict();
export type MotionSettings = z.infer<typeof motionSettingsSchema>;

const PRESETS: Record<MotionPreset, Omit<MotionConfig, 'preset' | 'brandColors'>> = {
  CLEAN_2D: {
    cameraConfig: {minScale: 1.5, maxScale: 2, easingCurve: 'SMOOTH', glideGapMs: 2500, enable3DTilt: false, tiltAngles: {pitch: 0, yaw: 0, drift: 0}, perspectivePx: 1200, edgeBlur: 0},
    spotlightConfig: {enableZPopout: false, backdropDimOpacity: 0.14, backdropBlurPx: 0, popScale: 1, borderGlowIntensity: 0.33, enableFlowLines: false, enableRevealHooks: false},
    pacingConfig: {maxIdleGapMs: 1500, dropdownSpeedMultiplier: 1, hideSpeedBadges: true},
    audioConfig: {bgmVolume: 1, enableAutoSFX: false},
  },
  LUXURY_25D: {
    cameraConfig: {minScale: 1.6, maxScale: 2, easingCurve: 'SMOOTH', glideGapMs: 3500, enable3DTilt: true, tiltAngles: {pitch: 10, yaw: -8, drift: 3}, perspectivePx: 1200, edgeBlur: 0.55},
    spotlightConfig: {enableZPopout: true, backdropDimOpacity: 0.45, backdropBlurPx: 3, popScale: 1.15, borderGlowIntensity: 0.8, enableFlowLines: true, enableRevealHooks: true},
    pacingConfig: {maxIdleGapMs: 1200, dropdownSpeedMultiplier: 1, hideSpeedBadges: true},
    audioConfig: {bgmVolume: 1, enableAutoSFX: true},
  },
  HYBRID: {
    cameraConfig: {minScale: 1.5, maxScale: 2, easingCurve: 'SMOOTH', glideGapMs: 3000, enable3DTilt: true, tiltAngles: {pitch: 5, yaw: -5, drift: 2}, perspectivePx: 1400, edgeBlur: 0.25},
    spotlightConfig: {enableZPopout: true, backdropDimOpacity: 0.32, backdropBlurPx: 1.5, popScale: 1.1, borderGlowIntensity: 0.55, enableFlowLines: true, enableRevealHooks: true},
    pacingConfig: {maxIdleGapMs: 1500, dropdownSpeedMultiplier: 1, hideSpeedBadges: true},
    audioConfig: {bgmVolume: 1, enableAutoSFX: true},
  },
};

/** The full configuration: the preset's values, then the owner's changes. Absent settings = the Clean 2D walkthrough. */
export function resolveMotion(settings?: MotionSettings | MotionConfig | null): MotionConfig {
  const preset = settings?.preset && (MOTION_PRESETS as readonly string[]).includes(settings.preset) ? settings.preset : 'CLEAN_2D', base = PRESETS[preset];
  const camera = {...base.cameraConfig, ...settings?.cameraConfig, tiltAngles: {...base.cameraConfig.tiltAngles, ...settings?.cameraConfig?.tiltAngles}};
  if (camera.maxScale < camera.minScale) camera.maxScale = camera.minScale;
  return motionConfigSchema.parse({
    preset, ...(settings?.brandColors && Object.keys(settings.brandColors).length ? {brandColors: settings.brandColors} : {}),
    cameraConfig: camera,
    spotlightConfig: {...base.spotlightConfig, ...settings?.spotlightConfig},
    pacingConfig: {...base.pacingConfig, ...settings?.pacingConfig},
    audioConfig: {...base.audioConfig, ...settings?.audioConfig},
  });
}
export const presetDefaults = (preset: MotionPreset) => resolveMotion({preset});
