import {randomUUID} from 'node:crypto';
import {ProviderError, dataUrl, downloadTo, jsonCall, keyCheckFrom, saveBase64} from '../http.js';
import type {AiAdapter, AiModel, CallContext, PollResult, PriceUnit, Quality} from '../types.js';

/**
 * OpenRouter — one key, many models (official docs read 2026-10-16):
 * - Video (openrouter.ai/docs/guides/overview/multimodal/video-generation): POST /api/v1/videos {model, prompt, duration,
 *   resolution, aspect_ratio, frame_images[{type:'image_url', image_url:{url}, frame_type:'first_frame'}], seed} → 202
 *   {id, polling_url, status}; GET /api/v1/videos/{id} → status pending | in_progress | completed | failed, usage.cost (USD);
 *   GET /api/v1/videos/{id}/content?index=0 with the key. Failed generations are not billed. No cancel endpoint.
 *   Models: GET /api/v1/videos/models → supported_durations / resolutions / aspect_ratios / frame_images and pricing_skus.
 * - Images (…/image-generation): POST /api/v1/images {model, prompt, resolution, aspect_ratio, n, input_references} →
 *   data[{b64_json, media_type}], usage.cost; a failed generation returns 502 and is not billed. Models:
 *   GET /api/v1/images/models; prices per model: GET /api/v1/images/models/{id}/endpoints → pricing[{billable:'output_image', unit:'image', cost_usd}].
 * - Key check: GET /api/v1/key (the key's usage and remaining limit) — never a generation.
 * Presenter models (an "avatar" model in the video list) take a prompt and reference images only — no avatar id, script or
 * voice parameter is documented — so the script is written into the prompt.
 */
const API = 'https://openrouter.ai/api/v1';
const auth = (ctx: CallContext) => ({authorization: `Bearer ${ctx.key ?? ''}`, 'x-title': 'Algonney Video Factory'});
type VideoModel = {id: string; name?: string; supported_durations?: number[] | null; supported_resolutions?: string[] | null; supported_aspect_ratios?: string[] | null; supported_frame_images?: string[] | null; pricing_skus?: Record<string, string> | null};
type ImageModel = {id: string; name?: string; architecture?: {input_modalities?: string[]}; supported_parameters?: {resolution?: {values?: string[]}; aspect_ratio?: {values?: string[]}; input_references?: {min?: number}}};
const qualityOf = (id: string): Quality => /lite|mini|fast|flash|std|turbo|klein|1\.0/i.test(id) ? 'BASIC' : /pro|max|prime|master|quality|ultra|veo-3\.1$|sora|gen-4\.5/i.test(id) ? 'PREMIUM' : 'GOOD';
const ASPECTS = new Set(['16:9', '9:16', '1:1']);
/** pricing_skus keys differ per model ("cents_per_video_output_second_720p", "duration_seconds_480p"): the per-second output price per resolution. */
function videoPrices(m: VideoModel): Array<{resolution: string; unit: PriceUnit; usd: number}> {
  const out: Array<{resolution: string; unit: PriceUnit; usd: number}> = [];
  for (const [k, v] of Object.entries(m.pricing_skus ?? {})) {
    if (!/second/i.test(k) || /input|reference|audio|image/i.test(k)) continue;
    const n = Number(v); if (!Number.isFinite(n) || n < 0) continue;
    const tag = /(\d{3,4}p|\dk)/i.exec(k)?.[1], res = tag ? (m.supported_resolutions ?? []).find(r => r.toLowerCase() === tag.toLowerCase()) ?? tag : '*';
    out.push({resolution: res, unit: 'PER_SECOND', usd: /cents/i.test(k) ? n / 100 : n});
  }
  return out;
}
async function pool<T, R>(items: T[], size: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []; let i = 0;
  await Promise.all(Array.from({length: Math.min(size, items.length)}, async () => {while (i < items.length) {const k = i++; out[k] = await fn(items[k]);}}));
  return out;
}
const adapter: AiAdapter = {
  id: 'openrouter', provider: 'OpenRouter', roles: ['VIDEO', 'IMAGE', 'AVATAR', 'VOICE'], envKey: 'OPENROUTER_API_KEY', company: {id: 'openrouter', name: 'OpenRouter'},
  links: {docs: 'https://openrouter.ai/docs/guides/overview/multimodal/video-generation', pricing: 'https://openrouter.ai/models', terms: 'https://openrouter.ai/terms', keys: 'https://openrouter.ai/settings/keys'},
  termsNote: 'Each model follows its own provider terms through OpenRouter; AI-generated content is labelled.',
  key: {kind: 'API_KEY', label: 'OpenRouter API key', hint: 'Starts with sk-or-. Create it at openrouter.ai → Settings → Keys.', pattern: '^sk-or-'},
  // The models come from OpenRouter's own lists (listModels), so new ones appear by themselves.
  models: [{id: 'voices', label: 'OpenRouter voices (narration)', role: 'VOICE', quality: 'GOOD', inputs: ['SCRIPT']}],
  async checkKey(ctx) {
    try {
      const out = await jsonCall<{data?: {limit?: number | null; limit_remaining?: number | null; usage?: number}}>(ctx, `${API}/key`, {headers: auth(ctx), timeoutMs: 15_000});
      const left = out.data?.limit_remaining;
      if (left != null && left <= 0) return {state: 'NO_CREDIT', detail: 'This key has no credit left.'};
      return {state: 'CONNECTED', credit: left != null ? `$${left.toFixed(2)} left on this key` : null};
    } catch (error) {return keyCheckFrom(error);}
  },
  async listModels(ctx) {
    const [videos, images] = await Promise.all([
      jsonCall<{data?: VideoModel[]}>(ctx, `${API}/videos/models`, {headers: auth(ctx), timeoutMs: 20_000}).catch(() => ({data: []})),
      jsonCall<{data?: ImageModel[]}>(ctx, `${API}/images/models`, {headers: auth(ctx), timeoutMs: 20_000}).catch(() => ({data: []}))]);
    const vids = (videos.data ?? []).filter(m => !/upscale|edit|aleph/i.test(m.id)), ids = new Set(vids.map(m => m.id));
    const video = vids.map(m => {
      const avatar = /avatar/i.test(m.id), base = m.id.replace(/-(lite|fast|mini|turbo|flash)$/i, '');
      return {id: m.id, label: m.name?.replace(/^[^:]+:\s*/, '') ?? m.id, role: avatar ? 'AVATAR' as const : 'VIDEO' as const, quality: avatar ? 'PREMIUM' as const : qualityOf(m.id),
        inputs: avatar ? ['TEXT' as const, 'SCRIPT' as const] : (m.supported_frame_images ?? []).includes('first_frame') ? ['TEXT' as const, 'IMAGE' as const] : ['TEXT' as const],
        seconds: m.supported_durations ?? undefined, maxSeconds: m.supported_durations?.length ? Math.max(...m.supported_durations) : undefined, resolutions: m.supported_resolutions ?? undefined,
        aspects: (m.supported_aspect_ratios ?? []).filter(a => ASPECTS.has(a)), ...(base !== m.id && ids.has(base) ? {draftOf: base} : {}), prices: videoPrices(m)};
    });
    const imgs = (images.data ?? []).filter(m => !/edit|upscale|vector|utility/i.test(m.id) && !(m.supported_parameters?.input_references?.min && m.supported_parameters.input_references.min > 0));
    const image = await pool(imgs, 6, async m => {
      const ep = await jsonCall<{endpoints?: Array<{pricing?: Array<{billable?: string; unit?: string; cost_usd?: number}>}>}>(ctx, `${API}/images/models/${m.id}/endpoints`, {headers: auth(ctx), timeoutMs: 15_000}).catch(() => null);
      const row = ep?.endpoints?.flatMap(e => e.pricing ?? []).find(p => p.billable === 'output_image' && p.unit === 'image' && typeof p.cost_usd === 'number');
      return {id: m.id, label: m.name?.replace(/^[^:]+:\s*/, '') ?? m.id, role: 'IMAGE' as const, quality: qualityOf(m.id), inputs: (m.architecture?.input_modalities ?? []).includes('image') ? ['TEXT' as const, 'IMAGE' as const] : ['TEXT' as const],
        resolutions: m.supported_parameters?.resolution?.values ?? undefined, aspects: (m.supported_parameters?.aspect_ratio?.values ?? []).filter(a => ASPECTS.has(a)), prices: row ? [{resolution: '*', unit: 'PER_IMAGE' as const, usd: row.cost_usd!}] : []} satisfies AiModel & {prices: unknown[]};
    });
    // A video model the list gives no price for is read from its own endpoint page (as images are).
    await pool(video.filter(v => !v.prices.length), 4, async v => {
      const ep = await jsonCall<{endpoints?: Array<{pricing?: Array<{billable?: string; unit?: string; cost_usd?: number; resolution?: string}>; pricing_skus?: Record<string, string> | null}>}>(ctx, `${API}/videos/models/${v.id}/endpoints`, {headers: auth(ctx), timeoutMs: 15_000}).catch(() => null);
      for (const e of ep?.endpoints ?? []) {
        for (const p of e.pricing ?? []) if (typeof p.cost_usd === 'number' && p.cost_usd >= 0 && /second/i.test(`${p.unit ?? ''} ${p.billable ?? ''}`) && !/input|reference|audio/i.test(p.billable ?? '')) v.prices.push({resolution: p.resolution ?? (/(\d{3,4}p|\dk)/i.exec(p.billable ?? '')?.[1] ?? '*'), unit: 'PER_SECOND', usd: p.cost_usd});
        if (!v.prices.length && e.pricing_skus) v.prices.push(...videoPrices({id: v.id, pricing_skus: e.pricing_skus, supported_resolutions: v.resolutions ?? null}));
      }
    });
    return [...video, ...image];
  },
  async submit(ctx, req) {
    const model = (await import('../registry.js')).modelsOf(adapter).find(m => m.id === req.model);
    if (model?.role === 'VOICE') throw new ProviderError('Narration runs through the voice engine (Settings → AI & Models → Voice).');
    if (model?.role === 'IMAGE') {
      if (!req.prompt) throw new ProviderError('A prompt is needed.');
      const out = await jsonCall<{data?: Array<{b64_json?: string; media_type?: string}>; usage?: {cost?: number}}>(ctx, `${API}/images`, {method: 'POST', headers: auth(ctx), timeoutMs: 300_000,
        body: JSON.stringify({model: req.model, prompt: req.prompt, n: 1, ...(req.aspect ? {aspect_ratio: req.aspect} : {}), ...(req.resolution ? {resolution: req.resolution} : {}), ...(req.imagePath ? {input_references: [{type: 'image_url', image_url: {url: await dataUrl(req.imagePath)}}]} : {}), ...(req.seed != null ? {seed: req.seed} : {})})});
      const img = out.data?.[0]; if (!img?.b64_json) throw new ProviderError('OpenRouter returned no image.', null, true);
      return {providerJobId: `image-${randomUUID()}`, done: {state: 'SUCCEEDED', base64: img.b64_json, mime: img.media_type ?? 'image/png', costUsd: out.usage?.cost ?? null}};
    }
    const avatar = model?.role === 'AVATAR', prompt = avatar ? `A friendly presenter speaking to the camera, clearly saying: "${req.script ?? req.prompt ?? ''}"` : req.prompt;
    if (!prompt) throw new ProviderError('A prompt is needed.');
    const secs = req.seconds && model?.seconds?.length ? [...model.seconds].sort((a, b) => a - b).find(x => x >= req.seconds!) ?? Math.max(...model.seconds) : req.seconds;
    const out = await jsonCall<{id?: string}>(ctx, `${API}/videos`, {method: 'POST', headers: auth(ctx), timeoutMs: 60_000, body: JSON.stringify({model: req.model, prompt, ...(secs ? {duration: secs} : {}), ...(req.resolution ? {resolution: req.resolution} : {}),
      ...(req.aspect ? {aspect_ratio: req.aspect} : {}), ...(req.seed != null ? {seed: req.seed} : {}), ...(req.imagePath && !avatar ? {frame_images: [{type: 'image_url', image_url: {url: await dataUrl(req.imagePath)}, frame_type: 'first_frame'}]} : {})})});
    if (!out.id) throw new ProviderError('OpenRouter did not return a job id.', null, true);
    return {providerJobId: out.id};
  },
  async poll(ctx, job): Promise<PollResult> {
    if (job.providerJobId.startsWith('image-')) return {state: 'FAILED', error: 'An image result is returned only once; make it again.', notCharged: false};
    const out = await jsonCall<{status?: string; unsigned_urls?: string[]; usage?: {cost?: number}; error?: string | {message?: string}}>(ctx, `${API}/videos/${encodeURIComponent(job.providerJobId)}`, {headers: auth(ctx), timeoutMs: 30_000});
    const st = out.status ?? 'pending', cost = out.usage?.cost ?? null;
    if (st === 'completed') return {state: 'SUCCEEDED', url: `${API}/videos/${encodeURIComponent(job.providerJobId)}/content?index=0`, mime: 'video/mp4', costUsd: cost};
    if (st === 'failed' || st === 'cancelled') return {state: st === 'failed' ? 'FAILED' : 'CANCELLED', error: typeof out.error === 'string' ? out.error : out.error?.message ?? 'The video could not be made.', notCharged: true, costUsd: 0};
    return {state: st === 'in_progress' ? 'RUNNING' : 'QUEUED'};
  },
  async download(ctx, _job, result, dest) {
    if (result.base64) return saveBase64(result.base64, dest, result.mime ?? 'image/png');
    if (!result.url) throw new ProviderError('No result to download.');
    return downloadTo(ctx, result.url, dest, auth(ctx));
  },
  // No cancel endpoint is documented.
  async cancel() {},
};
export default adapter;
