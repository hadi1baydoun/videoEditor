import {z} from 'zod';
import {cpus, freemem} from 'node:os';
import type {Store} from './store.js';
import {AppError} from './contracts.js';

/**
 * Project "Video output" settings. The composition keeps its semantic 1280×720 canvas (layout,
 * text sizes and the compiler's geometry are defined on it); the actual pixel size of the draft preview and of the final
 * export follows these settings instead of a fixed render multiplier. Stored per project, read by production and delivery.
 * This module has no media imports so the render/playback paths can read it without import cycles.
 */
export const OUTPUT_PRESETS = {'720p': 720, '1080p': 1080, '1440p': 1440, '2160p': 2160} as const;
export const OUTPUT_ASPECTS = {'16:9': [16, 9], '9:16': [9, 16], '1:1': [1, 1], '4:5': [4, 5]} as const;
/** Bounds of the existing delivery profile contract (even, 240–3840 per side) and a 4K-UHD pixel budget. */
export const OUTPUT_LIMITS = {min: 240, max: 3840, maxPixels: 3840 * 2160, fps: 30} as const;
/** Final-file frame rates. The edit is composed at 30 fps; other rates convert the finished render (frames dropped or
 * repeated; synthesized only with the explicit, checked motion-interpolation option). */
export const OUTPUT_FPS = [24, 25, 30, 50, 60] as const;
/**
 * Enhancement presets for screen recordings (2026-10-01, v2). Measured on the owner's tutorial footage: the v1 Strong chain
 * (hqdn3d + unsharp 5×5 0.90 on luma and chroma) pushed 18–33 % of edge pixels outside their original range (halos), clipped
 * 9.5 % of stroke pixels to pure black/white and raised flat-area noise 1.5×. v2 uses contrast-adaptive sharpening on luma only
 * (FFmpeg `cas`: it limits each pixel to its local min/max, so strokes do not ring and colored text keeps its color), a
 * bounded strength that the sample analysis lowers further — or skips — per source, and no denoising unless noise is measured.
 */
export const ENHANCE_PRESETS = {
  OFF: {denoise: 'OFF', sharpen: 0, label: 'Off', detail: 'The recording is used exactly as rendered.'},
  GENTLE: {denoise: 'AUTO', sharpen: 0.35, label: 'Gentle', detail: 'Light contrast-adaptive sharpening of the recorded screen (brightness only, not captions or graphics). Denoise only if noise is measured.'},
  STRONG: {denoise: 'AUTO', sharpen: 0.6, label: 'Strong', detail: 'Stronger contrast-adaptive sharpening of the recorded screen, lowered automatically where it would cause halos. Denoise only if noise is measured.'},
} as const;
export const ENHANCE_VERSION = 'enhance-v2-screen-cas';
export const ENHANCE_METHODS = {FINISH: 'Finishing (sharpening, optional denoise) — fast, conservative', RESTORE: 'Learned restoration (Real-ESRGAN, local) — slow; used only where it keeps text and numbers intact'} as const;

const enhancementSchema = z.object({
  preset: z.enum(['OFF', 'GENTLE', 'STRONG']).default('OFF'),
  /** v1 stored a boolean; true now means "Auto" (only with measured noise), false "Off". */
  denoise: z.union([z.enum(['AUTO', 'OFF', 'ON']), z.boolean()]).default('AUTO').transform(v => v === true ? 'AUTO' as const : v === false ? 'OFF' as const : v),
  /** Upper bound of the contrast-adaptive sharpening strength (0–1); the analysis may use less or none. */
  sharpen: z.number().min(0).max(1.5).default(0).transform(v => Math.min(1, v)),
  method: z.enum(['FINISH', 'RESTORE']).default('FINISH'),
}).strict();
export const OutputSettingsSchema = z.object({
  preset: z.enum(['720p', '1080p', '1440p', '2160p', 'CUSTOM']).default('1080p'),
  aspect: z.enum(['16:9', '9:16', '1:1', '4:5']).default('16:9'),
  customWidth: z.number().int().min(OUTPUT_LIMITS.min).max(OUTPUT_LIMITS.max).optional(),
  customHeight: z.number().int().min(OUTPUT_LIMITS.min).max(OUTPUT_LIMITS.max).optional(),
  /** STANDARD: the draft preview is rendered at most 1080 lines high (faster review); FULL: at the output resolution. */
  previewQuality: z.enum(['STANDARD', 'FULL']).default('STANDARD'),
  fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(50), z.literal(60)]).default(30),
  /** Above 30 fps: REPEAT shows each frame twice (no new motion); INTERPOLATE synthesizes in-between frames (checked). */
  motion: z.enum(['REPEAT', 'INTERPOLATE']).default('REPEAT'),
  /** CPU: libx264 with a bounded thread count. GPU: the detected hardware H.264 encoder for the final encode (if it works). */
  acceleration: z.enum(['CPU', 'GPU']).default('CPU'),
  enhancement: enhancementSchema.default({preset: 'OFF', denoise: 'AUTO', sharpen: 0, method: 'FINISH'}),
  /** Frames rendered at the same time (Chrome tabs). AUTO picks it from this PC's cores and free memory at the render size. */
  renderThreads: z.union([z.literal('AUTO'), z.number().int().min(1).max(16)]).default('AUTO'),
}).strict();
export type OutputSettings = z.infer<typeof OutputSettingsSchema> & {savedAt?: string};
/**
 * Exports used 2 tabs on a 20-thread PC (23 % CPU). AUTO: 40 % of the logical cores, at most as
 * many tabs as fit in free memory beyond a 3 GiB reserve (one tab ≈ 300 MiB + 16 frame buffers at the render size), 1–8.
 */
export function renderConcurrency(settings: Pick<OutputSettings, 'renderThreads'> | null | undefined, width: number, height: number) {
  if (typeof settings?.renderThreads === 'number') return settings.renderThreads;
  const MiB = 1024 * 1024, perTab = 300 * MiB + width * height * 4 * 16, spare = freemem() - 3072 * MiB - 700 * MiB;
  return Math.max(1, Math.min(8, Math.floor(cpus().length * 0.4), Math.floor(spare / perTab)));
}
export const DEFAULT_OUTPUT: OutputSettings = OutputSettingsSchema.parse({});
/** Settings saved by v1 had unsharp amounts (0.45 / 0.9); v2 strengths have another meaning, so they restart from the preset. */
function upgrade(value: Record<string, unknown>) {
  const e = value.enhancement as Record<string, unknown> | undefined;
  if (e && !('method' in e)) {const preset = (e.preset as keyof typeof ENHANCE_PRESETS) ?? 'OFF'; value.enhancement = {preset, denoise: e.denoise === true ? 'AUTO' : 'OFF', sharpen: ENHANCE_PRESETS[preset]?.sharpen ?? 0, method: 'FINISH'};}
  return value;
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
/** What happens to the 30 fps edit's frames in the final file, in plain words and as a stable label. */
export function cadenceOf(fps: number, motion: 'REPEAT' | 'INTERPOLATE') {
  if (fps === 30) return {method: 'NATIVE' as const, label: 'Native 30 fps: every frame is a frame of the edit.'};
  if (fps < 30) return {method: 'DROP' as const, label: `${fps} fps: about ${Math.round((1 - fps / 30) * 100)} % of the frames are dropped (no motion is invented).`};
  if (motion === 'INTERPOLATE') return {method: 'INTERPOLATE' as const, label: `${fps} fps by motion interpolation: in-between frames are synthesized and checked for warped text; cuts are not blended.`};
  return {method: 'REPEAT' as const, label: `${fps} fps by frame repetition: each frame of the 30 fps edit is shown ${fps === 60 ? 'twice' : `about ${(fps / 30).toFixed(2)} times`}. Motion is unchanged; it does not look smoother.`};
}
export interface ResolvedOutput {
  width: number; height: number; fps: 24 | 25 | 30 | 50 | 60; aspect: string; orientation: 'LANDSCAPE' | 'PORTRAIT' | 'SQUARE'; label: string;
  /** Draft preview (the production render): always the 16:9 composition, scaled. */
  preview: {width: number; height: number; scale: number};
  /** True when the output keeps the master's 16:9 framing (same content size, no added margins). */
  masterGeometry: boolean;
  cadence: ReturnType<typeof cadenceOf>;
  pixelsVs1080p: number; problems: string[];
}
export function resolveOutput(value: OutputSettings): ResolvedOutput {
  const problems: string[] = [];
  let width: number, height: number;
  if (value.preset === 'CUSTOM') {
    width = value.customWidth ?? 1920; height = value.customHeight ?? 1080;
    if (width % 2 || height % 2) problems.push('Custom width and height must both be even numbers.');
  } else {
    const short = OUTPUT_PRESETS[value.preset], [a, b] = OUTPUT_ASPECTS[value.aspect];
    if (a >= b) {height = short; width = even(short * a / b);} else {width = short; height = even(short * b / a);}
  }
  if (width < OUTPUT_LIMITS.min || height < OUTPUT_LIMITS.min || width > OUTPUT_LIMITS.max || height > OUTPUT_LIMITS.max) problems.push(`Each side must be between ${OUTPUT_LIMITS.min} and ${OUTPUT_LIMITS.max} pixels (this setting is ${width} × ${height}).`);
  if (width * height > OUTPUT_LIMITS.maxPixels) problems.push(`At most ${OUTPUT_LIMITS.maxPixels.toLocaleString('en-US')} pixels per frame (4K UHD) are supported; ${width} × ${height} is ${(width * height).toLocaleString('en-US')}.`);
  const fps = value.fps ?? 30, motion = value.motion ?? 'REPEAT';
  if (motion === 'INTERPOLATE' && fps <= 30) problems.push('Motion interpolation only applies when raising the frame rate (50 or 60 fps).');
  if (value.enhancement.method === 'RESTORE' && value.enhancement.preset === 'OFF') problems.push('Learned restoration is part of enhancement: choose Gentle or Strong, or set the method back to Finishing.');
  const orientation = width > height ? 'LANDSCAPE' as const : width < height ? 'PORTRAIT' as const : 'SQUARE' as const;
  // The preview is the 16:9 master composition: its height follows the output's shorter side (a multiple of 36 so 16:9 stays
  // whole pixels), capped at 1080 lines for STANDARD preview quality and at 2160 overall.
  const shortSide = Math.min(Math.max(360, Math.min(width, height)), 2160), cap = value.previewQuality === 'FULL' ? 2160 : 1080;
  const previewHeight = Math.max(360, Math.floor(Math.min(shortSide, cap) / 36) * 36), previewWidth = previewHeight * 16 / 9;
  return {width, height, fps, aspect: value.preset === 'CUSTOM' ? `${width}:${height}` : value.aspect, orientation, label: `${width} × ${height}`, preview: {width: previewWidth, height: previewHeight, scale: previewHeight / 720}, masterGeometry: isMasterAspect(width, height), cadence: cadenceOf(fps, motion), pixelsVs1080p: Math.round(width * height / (1920 * 1080) * 100) / 100, problems};
}
/** 16:9 within one pixel: the master composition fills the frame exactly. */
export const isMasterAspect = (width: number, height: number) => Math.abs(width * 9 - height * 16) <= 16;
/** Every chip choice that would be refused, with the reason, so the page can disable it instead of failing on save. */
export function optionProblems(value: OutputSettings) {
  const test = (patch: Partial<OutputSettings>) => resolveOutput({...value, ...patch, enhancement: {...value.enhancement, ...(patch.enhancement ?? {})}}).problems.join(' ');
  const out: Record<string, string> = {};
  for (const preset of Object.keys(OUTPUT_PRESETS) as Array<keyof typeof OUTPUT_PRESETS>) {const p = test({preset}); if (p) out[`preset:${preset}`] = p;}
  if (value.preset !== 'CUSTOM') for (const aspect of Object.keys(OUTPUT_ASPECTS) as Array<keyof typeof OUTPUT_ASPECTS>) {const p = test({aspect}); if (p) out[`aspect:${aspect}`] = p;}
  for (const fps of OUTPUT_FPS) {const p = test({fps}); if (p) out[`fps:${fps}`] = p;}
  for (const motion of ['REPEAT', 'INTERPOLATE'] as const) {const p = test({motion}); if (p) out[`motion:${motion}`] = p;}
  for (const method of ['FINISH', 'RESTORE'] as const) {const p = test({enhancement: {...value.enhancement, method}}); if (p) out[`method:${method}`] = p;}
  out['method:RESTORE'] = 'Learned restoration (AI) is switched off: it redraws pixels and can change letters and numbers. Enhancement uses finishing filters on the recording itself.';
  return out;
}

function migrate(store: Store) {
  store.db.exec(`CREATE TABLE IF NOT EXISTS project_output_settings(project_id TEXT PRIMARY KEY,json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS enhanced_media(key TEXT PRIMARY KEY,project_id TEXT NOT NULL,json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS resource_calibrations(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,created_at TEXT NOT NULL,json TEXT NOT NULL);`);
}
/**
 * Until the owner saves Video output, a project keeps its recordings' resolution (high resolution,
 * not a downscale): the largest preset not above the sharpest recording's short side, previewed at that size.
 */
function recordingDefault(store: Store, projectId: string): OutputSettings {
  const short = Math.max(0, ...store.sources(projectId).map(source => Math.min(source.width, source.height)));
  const preset = short ? (['2160p', '1440p', '1080p', '720p'] as const).find(p => OUTPUT_PRESETS[p] <= short) ?? '720p' : DEFAULT_OUTPUT.preset;
  return {...DEFAULT_OUTPUT, preset, previewQuality: 'FULL'};
}
export function readOutputSettings(store: Store, projectId: string): OutputSettings {
  migrate(store);
  const row = store.db.prepare('SELECT json FROM project_output_settings WHERE project_id=?').get(projectId) as {json: string} | undefined;
  if (!row) return recordingDefault(store, projectId);
  // savedAt is stored beside the settings; the strict schema validates only the settings. v1 records are upgraded on read.
  try {const {savedAt, ...value} = JSON.parse(row.json) as Record<string, unknown>; return {...OutputSettingsSchema.parse(upgrade(value)), ...(typeof savedAt === 'string' ? {savedAt} : {})};} catch {return {...DEFAULT_OUTPUT};}
}
export function saveOutputSettings(store: Store, projectId: string, value: unknown): OutputSettings {
  migrate(store); store.project(projectId);
  const parsed = OutputSettingsSchema.parse(value), resolved = resolveOutput(parsed);
  if (resolved.problems.length) throw new AppError('OUTPUT_DIMENSIONS_UNSUPPORTED', resolved.problems.join(' '), 400);
  const saved = {...parsed, savedAt: new Date().toISOString()};
  store.db.prepare('INSERT INTO project_output_settings VALUES(?,?) ON CONFLICT(project_id) DO UPDATE SET json=excluded.json').run(projectId, JSON.stringify(saved));
  store.audit('PROJECT_OUTPUT_SETTINGS_SAVED', {projectId, width: resolved.width, height: resolved.height, fps: resolved.fps, motion: parsed.motion, acceleration: parsed.acceleration, previewQuality: parsed.previewQuality, enhancement: parsed.enhancement, enhancementVersion: ENHANCE_VERSION});
  return saved;
}
export function enhancementParams(value: OutputSettings) {
  const e = value.enhancement;
  // No generative redraw anywhere — learned restoration (Real-ESRGAN) re-invents
  // pixels and can change letters and numbers, so every enhancement is the finishing filter on the recording's own pixels.
  return e.preset === 'OFF' ? null : {preset: e.preset as 'GENTLE' | 'STRONG', denoise: e.denoise, sharpen: Math.round(e.sharpen * 100) / 100, method: 'FINISH' as 'FINISH' | 'RESTORE', version: ENHANCE_VERSION};
}
export type EnhancementParams = NonNullable<ReturnType<typeof enhancementParams>>;
export interface EnhancedRecord {fps?: number; sample?: unknown; versionId?: string; exportId?: string; jobId?: string; technicalReview?: 'PENDING' | 'REVIEWED'; key: string; projectId: string; kind: 'SOURCE' | 'OUTPUT' | 'PREVIEW_PAIR' | 'FINAL' | 'SAMPLE' | 'FPS' | 'SOURCE_VARIANT' | 'CADENCE'; subjectId: string; basisSha256: string; assetId: string; sha256: string; width: number; height: number; params: unknown; createdAt: string; beforeAssetId?: string; frames?: number; elapsedMs?: number; detail?: Record<string, unknown>}
export function readEnhanced(store: Store, key: string): EnhancedRecord | null {migrate(store); const row = store.db.prepare('SELECT json FROM enhanced_media WHERE key=?').get(key) as {json: string} | undefined; return row ? JSON.parse(row.json) as EnhancedRecord : null;}
export function saveEnhanced(store: Store, record: EnhancedRecord) {migrate(store); store.db.prepare('INSERT INTO enhanced_media VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET json=excluded.json').run(record.key, record.projectId, JSON.stringify(record));}
/** Measured processing rates per stage, keyed by what determines them (stage, size, settings, engine); used for time estimates. */
export interface StageCalibration {stage: 'RENDER' | 'SOURCE' | 'RESTORE' | 'CADENCE'; key: string; measuredAt: string; secondsPerUnit: number; unit: 'OUTPUT_SECOND' | 'SOURCE_SECOND' | 'FRAME'; peakMemoryBytes: number | null; sample: string}
export function saveCalibration(store: Store, projectId: string, id: string, value: StageCalibration) {migrate(store); store.db.prepare('INSERT INTO resource_calibrations VALUES(?,?,?,?)').run(id, projectId, new Date().toISOString(), JSON.stringify(value));}
export function calibrationFor(store: Store, projectId: string, stage: StageCalibration['stage'], key: string): StageCalibration | null {
  migrate(store);
  for (const row of store.db.prepare('SELECT json FROM resource_calibrations WHERE project_id=? ORDER BY created_at DESC LIMIT 200').all(projectId) as Array<{json: string}>) {const c = JSON.parse(row.json) as StageCalibration; if (c.stage === stage && c.key === key) return c;}
  return null;
}
