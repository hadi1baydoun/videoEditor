import {dataUrl, downloadTo, jsonCall, keyCheckFrom, ProviderError} from '../http.js';
import type {AiAdapter, AiModel, GenRequest} from '../types.js';

/**
 * fal.ai — one key, many hosted models, through the queue API (fal.ai/docs/model-apis/model-endpoints/queue,
 * read 2026-10-16): POST https://queue.fal.run/<endpoint> with `Authorization: Key <key>` → request_id; GET
 * …/<app>/requests/<id>/status → IN_QUEUE | IN_PROGRESS | COMPLETED; GET …/<app>/requests/<id> → the model's output;
 * PUT …/requests/<id>/cancel. <app> is the endpoint's owner/name (its first two path parts), as fal's own client uses.
 * Each model's input fields come from its fal API page; file inputs take data URIs.
 */
interface FalModel extends AiModel {t2v?: string; i2v?: string; body: (r: GenRequest, image: string | null) => Record<string, unknown>}
const pick = (l: number[], s: number | undefined) => l.find(v => v >= (s ?? l[0])) ?? l[l.length - 1];
const IMG = {'16:9': 'landscape_16_9', '9:16': 'portrait_16_9', '1:1': 'square_hd'} as const;
const models: FalModel[] = [
  {id: 'kling-3.0-pro', label: 'Kling 3.0 Pro (fal)', role: 'VIDEO', quality: 'PREMIUM', inputs: ['TEXT'], seconds: [3, 4, 5, 6, 8, 10, 12, 15], aspects: ['16:9', '9:16', '1:1'], resolutions: ['1080p'],
    t2v: 'fal-ai/kling-video/v3/pro/text-to-video', body: r => ({prompt: r.prompt, duration: String(pick([3, 4, 5, 6, 8, 10, 12, 15], r.seconds)), aspect_ratio: r.aspect ?? '16:9', generate_audio: false, ...(r.negative ? {negative_prompt: r.negative} : {})})},
  {id: 'kling-2.5-turbo-pro', label: 'Kling 2.5 Turbo Pro (fal)', role: 'VIDEO', quality: 'GOOD', inputs: ['IMAGE'], seconds: [5, 10], resolutions: ['1080p'],
    i2v: 'fal-ai/kling-video/v2.5-turbo/pro/image-to-video', body: (r, image) => ({prompt: r.prompt, image_url: image, duration: String(pick([5, 10], r.seconds)), ...(r.negative ? {negative_prompt: r.negative} : {})})},
  {id: 'veo-3.1-fast', label: 'Veo 3.1 Fast (fal)', role: 'VIDEO', quality: 'GOOD', inputs: ['TEXT'], seconds: [4, 6, 8], aspects: ['16:9', '9:16'], resolutions: ['720p', '1080p'],
    t2v: 'fal-ai/veo3.1/fast', body: r => ({prompt: r.prompt, aspect_ratio: r.aspect === '9:16' ? '9:16' : '16:9', duration: `${pick([4, 6, 8], r.seconds)}s`, resolution: r.resolution ?? '720p', generate_audio: false, ...(r.negative ? {negative_prompt: r.negative} : {}), ...(r.seed != null ? {seed: r.seed} : {})})},
  {id: 'seedance-2.0', label: 'Seedance 2.0 (fal)', role: 'VIDEO', quality: 'PREMIUM', inputs: ['IMAGE'], seconds: [4, 5, 6, 8, 10, 12, 15], aspects: ['16:9', '9:16', '1:1'], resolutions: ['480p', '720p', '1080p'],
    i2v: 'bytedance/seedance-2.0/image-to-video', body: (r, image) => ({prompt: r.prompt, image_url: image, duration: pick([4, 5, 6, 8, 10, 12, 15], r.seconds), resolution: r.resolution ?? '720p', aspect_ratio: r.aspect ?? 'auto', generate_audio: false})},
  {id: 'h3-max', label: 'MiniMax H3 Max (fal)', role: 'VIDEO', quality: 'GOOD', inputs: ['TEXT', 'IMAGE'], seconds: [3, 4, 5, 6, 8, 10], resolutions: ['480P', '768P', '1080P'],
    t2v: 'minimax/h3-max/text-to-video', i2v: 'minimax/h3-max/image-to-video', body: (r, image) => ({prompt: r.prompt, ...(image ? {image_url: image} : {}), duration: r.seconds ?? 5, resolution: r.resolution ?? '768P', prompt_expansion_mode: 'balanced', ...(r.seed != null ? {seed: r.seed} : {})})},
  {id: 'h3-max-turbo', label: 'MiniMax H3 Max Turbo (fal)', role: 'VIDEO', quality: 'BASIC', inputs: ['TEXT', 'IMAGE'], seconds: [3, 4, 5, 6, 8, 10], resolutions: ['480P', '768P', '1080P'], draftOf: 'h3-max',
    t2v: 'minimax/h3-max-turbo/text-to-video', i2v: 'minimax/h3-max-turbo/image-to-video', body: (r, image) => ({prompt: r.prompt, ...(image ? {image_url: image} : {}), duration: r.seconds ?? 5, resolution: r.resolution ?? '768P', prompt_expansion_mode: 'balanced', ...(r.seed != null ? {seed: r.seed} : {})})},
  {id: 'wan-2.2', label: 'Wan 2.2 (fal)', role: 'VIDEO', quality: 'BASIC', inputs: ['TEXT'], seconds: [2, 3, 4, 5, 6, 8, 10], aspects: ['16:9', '9:16', '1:1'], resolutions: ['480p', '580p', '720p'],
    t2v: 'fal-ai/wan/v2.2-a14b/text-to-video', body: r => ({prompt: r.prompt, num_frames: Math.min(161, Math.max(17, Math.round((r.seconds ?? 5) * 16) + 1)), frames_per_second: 16, resolution: r.resolution ?? '720p', aspect_ratio: r.aspect ?? '16:9', ...(r.seed != null ? {seed: r.seed} : {})})},
  {id: 'ltx-2-fast', label: 'LTX-2 Fast (fal)', role: 'VIDEO', quality: 'BASIC', inputs: ['TEXT'], seconds: [6, 8, 10], resolutions: ['1080p'],
    t2v: 'fal-ai/ltx-2/text-to-video/fast', body: r => ({prompt: r.prompt, duration: pick([6, 8, 10], r.seconds), resolution: '1080p', fps: 25, generate_audio: false})},
  {id: 'flux-schnell', label: 'FLUX.1 schnell (fal)', role: 'IMAGE', quality: 'BASIC', inputs: ['TEXT'], aspects: ['16:9', '9:16', '1:1'], resolutions: ['*'],
    t2v: 'fal-ai/flux/schnell', body: r => ({prompt: r.prompt, image_size: IMG[r.aspect ?? '16:9'], num_images: 1, ...(r.seed != null ? {seed: r.seed} : {})})},
];
const head = (key: string | null) => ({authorization: `Key ${key ?? ''}`});
const endpoint = (m: FalModel, r: GenRequest) => (r.imagePath ? m.i2v : m.t2v) ?? m.t2v ?? m.i2v!;
const app = (ep: string) => ep.split('/').slice(0, 2).join('/');
const model = (id: string) => {const m = models.find(x => x.id === id); if (!m) throw new ProviderError(`Unknown fal model ${id}.`); return m;};

const adapter: AiAdapter = {
  id: 'fal', provider: 'fal.ai', roles: ['VIDEO', 'IMAGE'],
  links: {docs: 'https://fal.ai/docs/model-apis/model-endpoints/queue', pricing: 'https://fal.ai/pricing', terms: 'https://fal.ai/terms', keys: 'https://fal.ai/dashboard/keys'},
  termsNote: 'Generated through fal.ai — governed by the fal.ai terms and the licence of the hosted model (see its fal model page); label as AI-generated.',
  key: {kind: 'API_KEY', label: 'fal.ai key', hint: 'fal.ai dashboard → Keys (add credits under Billing).'},
  models: models.map(({t2v: _t, i2v: _i, body: _b, ...m}) => m),
  async checkKey(ctx) {
    // Reading the status of a request id that cannot exist is free: 404 = the key was accepted.
    try {await jsonCall(ctx, 'https://queue.fal.run/fal-ai/flux/requests/00000000-0000-0000-0000-000000000000/status', {headers: head(ctx.key), timeoutMs: 20_000}); return {state: 'CONNECTED'};}
    catch (error) {if (error instanceof ProviderError && (error.status === 404 || error.status === 400 || error.status === 422)) return {state: 'CONNECTED'}; return keyCheckFrom(error);}
  },
  async submit(ctx, req) {
    const m = model(req.model), ep = endpoint(m, req), image = req.imagePath && m.i2v ? await dataUrl(req.imagePath) : null;
    const out = await jsonCall<{request_id: string}>(ctx, `https://queue.fal.run/${ep}`, {method: 'POST', headers: head(ctx.key), body: JSON.stringify(m.body(req, image)), timeoutMs: 120_000});
    return {providerJobId: out.request_id};
  },
  async poll(ctx, job) {
    const base = `https://queue.fal.run/${app(endpoint(model(job.model), job.request))}/requests/${encodeURIComponent(job.providerJobId)}`;
    const s = await jsonCall<any>(ctx, `${base}/status`, {headers: head(ctx.key), timeoutMs: 30_000});
    if (s.status === 'IN_QUEUE') return {state: 'QUEUED'};
    if (s.status === 'IN_PROGRESS') return {state: 'RUNNING'};
    try {
      const r = await jsonCall<any>(ctx, base, {headers: head(ctx.key), timeoutMs: 30_000}), file = r.video ?? r.images?.[0];
      return file?.url ? {state: 'SUCCEEDED', url: file.url, mime: file.content_type ?? null, seed: r.seed ?? null, costUsd: null} : {state: 'FAILED', error: 'fal.ai returned no file.'};
    } catch (error) {return {state: 'FAILED', error: error instanceof Error ? error.message : 'fal.ai could not make this.'};}
  },
  download: (ctx, _job, result, dest) => downloadTo(ctx, result.url!, dest),
  async cancel(ctx, job) {await ctx.http(`https://queue.fal.run/${app(endpoint(model(job.model), job.request))}/requests/${encodeURIComponent(job.providerJobId)}/cancel`, {method: 'PUT', headers: head(ctx.key), timeoutMs: 20_000}).catch(() => {});},
};
export default adapter;
