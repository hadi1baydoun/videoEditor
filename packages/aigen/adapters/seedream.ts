import {ProviderError, dataUrl, jsonCall, keyCheckFrom, saveBase64} from '../http.js';
import type {AiAdapter, CallContext, GenRequest} from '../types.js';

/**
 * ByteDance Seedream through BytePlus ModelArk (docs.byteplus.com/en/docs/ModelArk/1541523, read 2026-10-16):
 * POST https://ark.ap-southeast.bytepluses.com/api/v3/images/generations, `Authorization: Bearer <API key>`, synchronous —
 * {model, prompt, image?, size ('2K' or 'WxH' inside the model's pixel range), response_format 'b64_json', watermark}
 * → data[].b64_json, usage.generated_images. Images blocked by moderation are not billed (Model Billing page).
 */
const API = 'https://ark.ap-southeast.bytepluses.com/api/v3/images/generations';
/** WxH inside the documented ranges of 4.0 (≥ 921,600 px), 4.5 and 5.0 lite (≥ 3,686,400 px). */
const WXH: Record<string, string> = {'16:9': '2560x1440', '9:16': '1440x2560', '1:1': '2048x2048'};
const auth = (ctx: CallContext) => ({authorization: `Bearer ${ctx.key ?? ''}`});
const sizeFor = (req: GenRequest) => req.model.startsWith('dola-') ? '2K' : req.resolution && /^\d+x\d+$|^[1-4]K$/.test(req.resolution) ? req.resolution : WXH[req.aspect ?? '16:9'];

const adapter: AiAdapter = {
  id: 'seedream', provider: 'BytePlus ModelArk (Seedream)', roles: ['IMAGE'], keyId: 'byteplus', company: {id: 'byteplus', name: 'BytePlus ModelArk'},
  links: {docs: 'https://docs.byteplus.com/en/docs/ModelArk/1541523', pricing: 'https://docs.byteplus.com/en/docs/ModelArk/model-pricing', terms: 'https://docs.byteplus.com/en/docs/legal/docs-terms-of-service', keys: 'https://console.byteplus.com/ark/apiKey'},
  termsNote: 'Generated with ByteDance Seedream on BytePlus ModelArk. Use is governed by the BytePlus service terms — see terms.',
  key: {kind: 'API_KEY', label: 'ModelArk API key', hint: 'BytePlus console → ModelArk → API keys (activate the Seedream models first)'},
  models: [
    {id: 'dola-seedream-5-0-pro-260628', label: 'Seedream 5.0 pro', role: 'IMAGE', quality: 'PREMIUM', inputs: ['TEXT', 'IMAGE'], resolutions: ['2K'], aspects: ['1:1']},
    {id: 'seedream-4-5-251128', label: 'Seedream 4.5', role: 'IMAGE', quality: 'PREMIUM', inputs: ['TEXT', 'IMAGE'], resolutions: ['2560x1440', '1440x2560', '2048x2048'], aspects: ['16:9', '9:16', '1:1']},
    {id: 'seedream-5-0-260128', label: 'Seedream 5.0 lite', role: 'IMAGE', quality: 'GOOD', inputs: ['TEXT', 'IMAGE'], resolutions: ['2560x1440', '1440x2560', '2048x2048'], aspects: ['16:9', '9:16', '1:1']},
    {id: 'seedream-4-0-250828', label: 'Seedream 4.0', role: 'IMAGE', quality: 'GOOD', inputs: ['TEXT', 'IMAGE'], resolutions: ['2560x1440', '1440x2560', '2048x2048'], aspects: ['16:9', '9:16', '1:1']},
  ],
  async checkKey(ctx) {
    // ModelArk documents no free account endpoint for API keys: an empty request is refused before any generation —
    // 401/403 = the key is wrong, a 400 parameter error = the key was accepted. Nothing is generated or billed.
    try {await jsonCall(ctx, API, {method: 'POST', headers: auth(ctx), body: JSON.stringify({model: 'seedream-4-0-250828'}), timeoutMs: 15_000}); return {state: 'CONNECTED'};}
    catch (error) {
      if (error instanceof ProviderError && error.status === 400) return {state: 'CONNECTED', detail: 'Key accepted (checked with an empty request — nothing generated).'};
      return keyCheckFrom(error);
    }
  },
  async submit(ctx, req) {
    if (!req.prompt) throw new ProviderError('A prompt is needed.');
    const body = {model: req.model, prompt: req.prompt, size: sizeFor(req), response_format: 'b64_json', watermark: false, sequential_image_generation: 'disabled', ...(req.imagePath ? {image: await dataUrl(req.imagePath)} : {})};
    const out = await jsonCall<{created?: number; data?: Array<{b64_json?: string; url?: string; error?: {message?: string}}>; usage?: {generated_images?: number}}>(ctx, API, {method: 'POST', headers: auth(ctx), body: JSON.stringify(body), timeoutMs: 300_000});
    const first = out.data?.[0], id = `seedream-${out.created ?? Date.now()}`;
    if (!first?.b64_json && !first?.url) return {providerJobId: id, done: {state: 'FAILED', error: first?.error?.message ?? 'Seedream returned no image.', notCharged: !out.usage?.generated_images}};
    return {providerJobId: id, done: {state: 'SUCCEEDED', base64: first.b64_json ?? null, url: first.url ?? null, mime: 'image/png'}};
  },
  async poll() {throw new ProviderError('Seedream answers synchronously; there is nothing to poll.');},
  async download(_ctx, _job, result, dest) {
    if (result.base64) return saveBase64(result.base64, dest, result.mime ?? 'image/png');
    throw new ProviderError('Seedream returned no image.');
  },
  async cancel() {},
};
export default adapter;
