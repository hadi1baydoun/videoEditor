import {dataUrl, downloadTo, jsonCall, keyCheckFrom, ProviderError} from '../http.js';
import type {AiAdapter, AiModel, GenRequest, PollResult} from '../types.js';

/**
 * Replicate, from replicate.com/docs/reference/http (read 2026-10-16): official models run with
 * POST https://api.replicate.com/v1/models/<owner>/<name>/predictions {input} (Bearer token) → id; GET /v1/predictions/<id>
 * → starting | processing | succeeded | failed | canceled, output (URL or URLs; downloads need the token);
 * POST /v1/predictions/<id>/cancel; GET /v1/account to check a token. Input names per model from its llms.txt schema.
 */
interface RepModel extends AiModel {path: string; input: (r: GenRequest, image: string | null) => Record<string, unknown>}
const pick = (l: number[], s: number | undefined) => l.find(v => v >= (s ?? l[0])) ?? l[l.length - 1];
const models: RepModel[] = [
  {id: 'kling-v2.5-turbo-pro', label: 'Kling 2.5 Turbo Pro (Replicate)', role: 'VIDEO', quality: 'GOOD', inputs: ['TEXT', 'IMAGE'], seconds: [5, 10], aspects: ['16:9', '9:16', '1:1'], resolutions: ['1080p'],
    path: 'kwaivgi/kling-v2.5-turbo-pro', input: (r, image) => ({prompt: r.prompt, duration: pick([5, 10], r.seconds), ...(image ? {start_image: image} : {aspect_ratio: r.aspect ?? '16:9'}), ...(r.negative ? {negative_prompt: r.negative} : {})})},
  {id: 'veo-3.1-fast', label: 'Veo 3.1 Fast (Replicate)', role: 'VIDEO', quality: 'GOOD', inputs: ['TEXT', 'IMAGE'], seconds: [4, 6, 8], aspects: ['16:9', '9:16'], resolutions: ['720p', '1080p'],
    path: 'google/veo-3.1-fast', input: (r, image) => ({prompt: r.prompt, duration: pick([4, 6, 8], r.seconds), aspect_ratio: r.aspect === '9:16' ? '9:16' : '16:9', resolution: r.resolution ?? '720p', generate_audio: false, ...(image ? {image} : {}), ...(r.negative ? {negative_prompt: r.negative} : {}), ...(r.seed != null ? {seed: r.seed} : {})})},
  {id: 'hailuo-02', label: 'Hailuo 02 (Replicate)', role: 'VIDEO', quality: 'GOOD', inputs: ['TEXT', 'IMAGE'], seconds: [6, 10], resolutions: ['512p', '768p', '1080p'],
    path: 'minimax/hailuo-02', input: (r, image) => {const d = pick([6, 10], r.seconds); return {prompt: r.prompt, duration: d, resolution: d === 10 ? '768p' : r.resolution ?? '768p', ...(image ? {first_frame_image: image} : {})};}},
  {id: 'flux-schnell', label: 'FLUX.1 schnell (Replicate)', role: 'IMAGE', quality: 'BASIC', inputs: ['TEXT'], aspects: ['16:9', '9:16', '1:1'], resolutions: ['*'],
    path: 'black-forest-labs/flux-schnell', input: r => ({prompt: r.prompt, aspect_ratio: r.aspect ?? '16:9', num_outputs: 1, output_format: 'png', ...(r.seed != null ? {seed: r.seed} : {})})},
];
const BASE = 'https://api.replicate.com/v1', auth = (key: string | null) => ({authorization: `Bearer ${key ?? ''}`});
const STATE: Record<string, PollResult['state']> = {starting: 'QUEUED', processing: 'RUNNING', succeeded: 'SUCCEEDED', failed: 'FAILED', canceled: 'CANCELLED'};
const model = (id: string) => {const m = models.find(x => x.id === id); if (!m) throw new ProviderError(`Unknown Replicate model ${id}.`); return m;};

const adapter: AiAdapter = {
  id: 'replicate', provider: 'Replicate', roles: ['VIDEO', 'IMAGE'],
  links: {docs: 'https://replicate.com/docs/reference/http', pricing: 'https://replicate.com/pricing', terms: 'https://replicate.com/terms', keys: 'https://replicate.com/account/api-tokens'},
  termsNote: 'Generated through Replicate — governed by the Replicate terms and the licence on the model\'s Replicate page; label as AI-generated.',
  key: {kind: 'API_KEY', label: 'Replicate API token', hint: 'replicate.com → Account → API tokens (set up billing first).'},
  models: models.map(({path: _p, input: _i, ...m}) => m),
  async checkKey(ctx) {
    try {const a = await jsonCall<any>(ctx, `${BASE}/account`, {headers: auth(ctx.key), timeoutMs: 20_000}); return {state: 'CONNECTED', detail: a.username ? `Account ${a.username}` : undefined};}
    catch (error) {return keyCheckFrom(error);}
  },
  async submit(ctx, req) {
    const m = model(req.model), image = req.imagePath && m.inputs.includes('IMAGE') ? await dataUrl(req.imagePath) : null;
    const out = await jsonCall<{id: string}>(ctx, `${BASE}/models/${m.path}/predictions`, {method: 'POST', headers: auth(ctx.key), body: JSON.stringify({input: m.input(req, image)}), timeoutMs: 120_000});
    return {providerJobId: out.id};
  },
  async poll(ctx, job) {
    const p = await jsonCall<any>(ctx, `${BASE}/predictions/${encodeURIComponent(job.providerJobId)}`, {headers: auth(ctx.key), timeoutMs: 30_000}), url = Array.isArray(p.output) ? p.output[0] : p.output;
    return {state: STATE[p.status] ?? 'RUNNING', url: typeof url === 'string' ? url : null, costUsd: null, error: p.status === 'failed' ? String(p.error ?? 'Replicate could not make this.') : null};
  },
  download: (ctx, _job, result, dest) => downloadTo(ctx, result.url!, dest, auth(ctx.key)),
  async cancel(ctx, job) {await ctx.http(`${BASE}/predictions/${encodeURIComponent(job.providerJobId)}/cancel`, {method: 'POST', headers: auth(ctx.key), timeoutMs: 20_000}).catch(() => {});},
};
export default adapter;
