import {readFile} from 'node:fs/promises';
import {ProviderError, downloadTo, jsonCall, keyCheckFrom} from '../http.js';
import type {AiAdapter, CallContext, GenRequest, PollResult} from '../types.js';

/**
 * Black Forest Labs FLUX API (docs.bfl.ai, read 2026-10-16): POST https://api.bfl.ai/v1/<model> with the `x-key` header
 * → {id, polling_url, cost (credits, 1 credit = $0.01)}; GET polling_url → status Pending / Generating / Ready / Error /
 * Request Moderated / Content Moderated, result.sample = a signed URL valid 10 minutes. GET /v1/credits = the balance.
 */
const API = 'https://api.bfl.ai/v1';
const SIZES: Record<string, [number, number]> = {'1440x816': [1440, 816], '816x1440': [816, 1440], '1024x1024': [1024, 1024], '1344x768': [1344, 768], '768x1344': [768, 1344]};
const sizeFor = (req: GenRequest): [number, number] => SIZES[req.resolution ?? ''] ?? (req.aspect === '9:16' ? [768, 1344] : req.aspect === '1:1' ? [1024, 1024] : [1344, 768]);
/** Models taking width/height; the others take aspect_ratio. */
const WH = new Set(['flux-2-pro', 'flux-2-max', 'flux-2-klein-4b', 'flux-pro-1.1']);
const headers = (ctx: CallContext) => ({'x-key': ctx.key ?? ''});
const pending = new Map<string, {url: string; cost: number | null}>();

const adapter: AiAdapter = {
  id: 'bfl', provider: 'Black Forest Labs (FLUX)', roles: ['IMAGE'],
  links: {docs: 'https://docs.bfl.ai/quick_start/generating_images', pricing: 'https://bfl.ai/pricing', terms: 'https://bfl.ai/legal/terms-of-service', keys: 'https://dashboard.bfl.ai/'},
  termsNote: 'Generated with the FLUX API (Black Forest Labs). Outputs may be used commercially under the BFL API terms — see terms.',
  key: {kind: 'API_KEY', label: 'BFL API key', hint: 'From dashboard.bfl.ai → API keys'},
  models: [
    {id: 'flux-2-max', label: 'FLUX.2 [max]', role: 'IMAGE', quality: 'PREMIUM', inputs: ['TEXT'], resolutions: ['1344x768', '768x1344', '1024x1024'], aspects: ['16:9', '9:16', '1:1']},
    {id: 'flux-2-pro', label: 'FLUX.2 [pro]', role: 'IMAGE', quality: 'PREMIUM', inputs: ['TEXT'], resolutions: ['1344x768', '768x1344', '1024x1024'], aspects: ['16:9', '9:16', '1:1']},
    {id: 'flux-2-klein-4b', label: 'FLUX.2 [klein] 4B (fast draft)', role: 'IMAGE', quality: 'BASIC', inputs: ['TEXT'], resolutions: ['1344x768', '768x1344', '1024x1024'], aspects: ['16:9', '9:16', '1:1']},
    {id: 'flux-pro-1.1-ultra', label: 'FLUX1.1 [pro] Ultra', role: 'IMAGE', quality: 'PREMIUM', inputs: ['TEXT'], resolutions: ['*'], aspects: ['16:9', '9:16', '1:1']},
    {id: 'flux-pro-1.1', label: 'FLUX1.1 [pro]', role: 'IMAGE', quality: 'GOOD', inputs: ['TEXT'], resolutions: ['1440x816', '816x1440', '1024x1024'], aspects: ['16:9', '9:16', '1:1']},
    {id: 'flux-kontext-pro', label: 'FLUX.1 Kontext [pro] (edits a reference image)', role: 'IMAGE', quality: 'GOOD', inputs: ['TEXT', 'IMAGE'], resolutions: ['*'], aspects: ['16:9', '9:16', '1:1']},
  ],
  async checkKey(ctx) {
    try {const out = await jsonCall<{credits?: number}>(ctx, `${API}/credits`, {headers: headers(ctx), timeoutMs: 15_000});
      const credits = typeof out.credits === 'number' ? out.credits : null;
      return credits !== null && credits <= 0 ? {state: 'NO_CREDIT', detail: 'The BFL account has no credits left.'} : {state: 'CONNECTED', credit: credits === null ? null : `${credits} credits ($${(credits / 100).toFixed(2)})`};}
    catch (error) {return keyCheckFrom(error);}
  },
  async submit(ctx, req) {
    if (!req.prompt) throw new ProviderError('A prompt is needed.');
    const body: Record<string, unknown> = {prompt: req.prompt, output_format: 'png', ...(req.seed != null ? {seed: req.seed} : {})};
    if (WH.has(req.model)) {const [width, height] = sizeFor(req); body.width = width; body.height = height;}
    else body.aspect_ratio = req.aspect ?? '16:9';
    if (req.imagePath) {if (req.model !== 'flux-kontext-pro') throw new ProviderError('This FLUX model is used for text-to-image only here; use FLUX.1 Kontext [pro] for a reference image.'); body.input_image = (await readFile(req.imagePath)).toString('base64');}
    const out = await jsonCall<{id: string; polling_url: string; cost?: number | null}>(ctx, `${API}/${req.model}`, {method: 'POST', headers: headers(ctx), body: JSON.stringify(body), timeoutMs: 60_000});
    if (!out.id || !out.polling_url) throw new ProviderError('BFL did not return a request id.');
    pending.set(out.id, {url: out.polling_url, cost: typeof out.cost === 'number' ? out.cost : null});
    return {providerJobId: `${out.id}|${out.polling_url}`};
  },
  async poll(ctx, job) {
    const [id, url = `${API}/get_result?id=${encodeURIComponent(job.providerJobId)}`] = job.providerJobId.split('|');
    const out = await jsonCall<{status: string; result?: {sample?: string; seed?: number} | null; progress?: number | null; cost?: number | null; details?: unknown}>(ctx, url, {headers: headers(ctx), timeoutMs: 30_000});
    const cost = typeof out.cost === 'number' ? out.cost : pending.get(id)?.cost ?? null, costUsd = cost === null ? null : Math.round(cost) / 100;
    if (out.status === 'Ready') {pending.delete(id); return {state: 'SUCCEEDED', url: out.result?.sample ?? null, mime: 'image/png', costUsd, seed: out.result?.seed ?? null};}
    if (/moderated/i.test(out.status)) return {state: 'FAILED', error: 'The image was blocked by the provider’s content filter. Rephrase the shot.', costUsd};
    if (out.status === 'Error' || out.status === 'Task not found' || out.status === 'No Card Generated') return {state: 'FAILED', error: `FLUX: ${out.status}`, costUsd};
    return {state: out.status === 'Pending' ? 'QUEUED' : 'RUNNING', progress: typeof out.progress === 'number' ? out.progress : null};
  },
  async download(ctx, _job, result: PollResult, dest) {
    if (!result.url) throw new ProviderError('FLUX returned no image.');
    return downloadTo(ctx, result.url, dest);
  },
  async cancel() {/* The BFL API has no cancel endpoint; an unfinished request simply expires. */},
};
export default adapter;
