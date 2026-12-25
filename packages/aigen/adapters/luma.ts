import {downloadTo, jsonCall, keyCheckFrom, ProviderError} from '../http.js';
import type {AiAdapter, AiModel} from '../types.js';

/**
 * Luma AI, from docs.agents.lumalabs.ai (read 2026-10-16): base https://agents.lumalabs.ai/v1, Bearer key,
 * POST /generations {model:'ray-3.2', type:'video', prompt, aspect_ratio, video:{resolution, duration:'5s'}}; GET
 * /generations/{id} until state completed | failed; output[0].url. A start image must be an image reference the docs do not
 * specify for local files (the older Dream Machine API took public URLs only), so image-to-video is not offered here.
 * Billed per 5-second block (pricing page: Ray3.2 5 s = $0.15 / $0.30 / $1.20 at 540p / 720p / 1080p).
 */
const BASE = 'https://agents.lumalabs.ai/v1', auth = (key: string | null) => ({authorization: `Bearer ${key ?? ''}`});
const models: AiModel[] = [
  {id: 'ray-3.2', label: 'Luma Ray3.2', role: 'VIDEO', quality: 'PREMIUM', inputs: ['TEXT'], seconds: [5, 10], resolutions: ['540p', '720p', '1080p'], aspects: ['16:9', '9:16', '1:1']},
  {id: 'ray-3.2-image', label: 'Luma Ray3.2 (from a first frame)', role: 'VIDEO', quality: 'PREMIUM', inputs: ['IMAGE'], available: false, reason: 'Not confirmed in the provider\'s public API docs (a local first frame cannot be sent; Luma takes hosted image references).'},
];
const adapter: AiAdapter = {
  id: 'luma', provider: 'Luma AI', roles: ['VIDEO'],
  links: {docs: 'https://docs.agents.lumalabs.ai/', pricing: 'https://lumalabs.ai/api/pricing', terms: 'https://lumalabs.ai/legal/tos', keys: 'https://lumalabs.ai/api/keys'},
  termsNote: 'Generated with Luma Ray through the Luma API — governed by the Luma API terms of service; label as AI-generated.',
  key: {kind: 'API_KEY', label: 'Luma API key', hint: 'lumalabs.ai → API → keys (add credits first).'},
  models,
  async checkKey(ctx) {
    // No account endpoint is documented: reading a generation id that cannot exist is free — 404 means the key was accepted.
    try {await jsonCall(ctx, `${BASE}/generations/00000000-0000-0000-0000-000000000000`, {headers: auth(ctx.key), timeoutMs: 20_000}); return {state: 'CONNECTED'};}
    catch (error) {if (error instanceof ProviderError && (error.status === 404 || error.status === 400 || error.status === 422)) return {state: 'CONNECTED'}; return keyCheckFrom(error);}
  },
  async submit(ctx, req) {
    if (req.imagePath || req.model !== 'ray-3.2') throw new ProviderError('Luma image-to-video from a local first frame is not available through its public API.');
    const body = {model: 'ray-3.2', type: 'video', prompt: req.prompt ?? '', aspect_ratio: req.aspect ?? '16:9', video: {resolution: req.resolution ?? '720p', duration: (req.seconds ?? 5) > 5 ? '10s' : '5s'}};
    const out = await jsonCall<{id: string}>(ctx, `${BASE}/generations`, {method: 'POST', headers: auth(ctx.key), body: JSON.stringify(body), timeoutMs: 60_000});
    return {providerJobId: out.id};
  },
  async poll(ctx, job) {
    const g = await jsonCall<any>(ctx, `${BASE}/generations/${encodeURIComponent(job.providerJobId)}`, {headers: auth(ctx.key), timeoutMs: 30_000});
    if (g.state === 'completed') return {state: 'SUCCEEDED', url: g.output?.[0]?.url ?? g.assets?.video ?? null, mime: 'video/mp4', costUsd: null};
    if (g.state === 'failed') return {state: 'FAILED', error: String(g.failure_reason ?? 'Luma could not make this clip.')};
    return {state: g.state === 'queued' ? 'QUEUED' : 'RUNNING'};
  },
  download: (ctx, _job, result, dest) => downloadTo(ctx, result.url!, dest),
  async cancel() {/* No cancel endpoint is documented for the Luma Agents API. */},
};
export default adapter;
