import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {Store} from '../../packages/core/store.js';
import {ENHANCE_METHODS, ENHANCE_PRESETS, ENHANCE_VERSION, OUTPUT_LIMITS, OutputSettingsSchema, isMasterAspect, optionProblems, readOutputSettings, resolveOutput, saveOutputSettings, type OutputSettings} from '../../packages/core/output-settings.js';
import {assessResources, detectCapabilities} from '../../packages/core/output-media.js';

const uuid = z.string().uuid();
/**
 * The project's output delivery profile: exact chosen dimensions, 30 fps composition, H.264/AAC. A 16:9 output shows the
 * master composition edge to edge (no margin: the v1 2.5 % landscape safe area shrank every version to 1824 px of 1920);
 * other shapes keep the platform safe area for their letterboxed layout.
 */
export function outputProfileInput(settings: OutputSettings) {
  const out = resolveOutput(settings), master = isMasterAspect(out.width, out.height), landscape = out.width > out.height;
  return {id: `out_${out.width}x${out.height}`, label: `Project output ${out.width} × ${out.height}`, width: out.width, height: out.height, fps: 30 as const, videoCodec: 'h264' as const, audioCodec: 'aac' as const, maxDurationUs: null, maxBytes: null, safeArea: master || landscape ? {left: 0, right: 0, top: 0, bottom: 0} : {left: 0.04, right: 0.04, top: 0.1, bottom: 0.15}};
}

/**
 * Video output settings (size, shape, frame rate and motion, preview quality, enhancement and its method, encoder) and the
 * per-stage resource assessment. Choosing or saving settings never processes anything; work starts only from "Try on a
 * sample" or "Create new video version". Local only; zero AI tokens.
 */
export function registerOutput(app: FastifyInstance, store: Store, changed: () => void) {
  const state = async (projectId: string) => {
    const settings = readOutputSettings(store, projectId), resolved = resolveOutput(settings), caps = await detectCapabilities();
    const disabled = optionProblems(settings);
    if (!caps.restoration.available) disabled['method:RESTORE'] = caps.restoration.note;
    if (!caps.ffmpeg.workingHardwareEncoder) disabled['acceleration:GPU'] = 'No working hardware encoder was found on this PC.';
    if (!caps.ffmpeg.filters.minterpolate) disabled['motion:INTERPOLATE'] = 'The installed FFmpeg has no minterpolate filter.';
    return {settings, resolved, profileId: outputProfileInput(settings).id, limits: OUTPUT_LIMITS, enhancementPresets: ENHANCE_PRESETS, enhancementMethods: ENHANCE_METHODS, enhancementVersion: ENHANCE_VERSION, disabled,
      backends: {restoration: caps.restoration, hardwareEncoder: caps.ffmpeg.workingHardwareEncoder, gpu: caps.gpu.names}, jobs: []};
  };
  app.get<{Params: {id: string}}>('/api/projects/:id/output', async req => {const id = uuid.parse(req.params.id); store.project(id); return state(id);});
  /** Saving settings never starts processing. */
  app.post<{Params: {id: string}}>('/api/projects/:id/output', async req => {const id = uuid.parse(req.params.id); saveOutputSettings(store, id, req.body); changed(); return state(id);});
  app.post<{Params: {id: string}}>('/api/projects/:id/output/assess', async req => {
    const id = uuid.parse(req.params.id), body = z.object({settings: OutputSettingsSchema.optional(), purpose: z.enum(['PRODUCTION', 'RENDER', 'OUTPUT_VERSION']).optional()}).strict().parse(req.body ?? {});
    store.project(id);
    return assessResources(store, id, {settings: body.settings ?? readOutputSettings(store, id), purpose: body.purpose});
  });
}
