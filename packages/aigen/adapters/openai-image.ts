import {readFile} from 'node:fs/promises';
import {basename} from 'node:path';
import {ProviderError, jsonCall, keyCheckFrom, mimeOf, providerMessage, saveBase64, scrub} from '../http.js';
import type {AiAdapter, CallContext} from '../types.js';

/**
 * OpenAI GPT Image through the Images API (developers.openai.com/api/docs/guides/image-generation, read 2026-10-16):
 * POST /v1/images/generations {model, prompt, size, quality, output_format, n} — or POST /v1/images/edits (multipart,
 * `image` = the reference picture) — synchronous, data[0].b64_json. `Authorization: Bearer <key>`. GET /v1/models checks a key.
 * Model ids here carry the quality ('gpt-image-2-high' = model gpt-image-2, quality high) so each has its own price row.
 */
const API = 'https://api.openai.com/v1';
const SIZE: Record<string, string> = {'16:9': '1536x1024', '9:16': '1024x1536', '1:1': '1024x1024'};
const split = (id: string) => {const m = /^(.*)-(low|medium|high)$/.exec(id); if (!m) throw new ProviderError(`Unknown GPT Image model ${id}.`); return {model: m[1], quality: m[2]};};
const auth = (ctx: CallContext) => ({authorization: `Bearer ${ctx.key ?? ''}`});
const sizes = ['1536x1024', '1024x1536', '1024x1024'], aspects = ['16:9', '9:16', '1:1'];

const adapter: AiAdapter = {
  id: 'openai-image', provider: 'OpenAI (GPT Image)', roles: ['IMAGE'], company: {id: 'openai', name: 'OpenAI'},
  links: {docs: 'https://developers.openai.com/api/docs/guides/image-generation', pricing: 'https://developers.openai.com/api/docs/pricing', terms: 'https://openai.com/policies/terms-of-use/', keys: 'https://platform.openai.com/api-keys'},
  termsNote: 'Generated with OpenAI GPT Image. Under the OpenAI terms you own the output; usage policies apply — see terms.',
  key: {kind: 'API_KEY', label: 'OpenAI API key', hint: 'platform.openai.com → API keys (GPT Image may need a verified organization)', pattern: '^sk-'},
  models: [
    {id: 'gpt-image-2-high', label: 'GPT Image 2 · high', role: 'IMAGE', quality: 'PREMIUM', inputs: ['TEXT', 'IMAGE'], resolutions: sizes, aspects},
    {id: 'gpt-image-2-medium', label: 'GPT Image 2 · medium', role: 'IMAGE', quality: 'GOOD', inputs: ['TEXT', 'IMAGE'], resolutions: sizes, aspects},
    {id: 'gpt-image-2-low', label: 'GPT Image 2 · low (draft)', role: 'IMAGE', quality: 'BASIC', inputs: ['TEXT', 'IMAGE'], resolutions: sizes, aspects},
    {id: 'gpt-image-1.5-high', label: 'GPT Image 1.5 · high', role: 'IMAGE', quality: 'PREMIUM', inputs: ['TEXT', 'IMAGE'], resolutions: sizes, aspects},
    {id: 'gpt-image-1-mini-medium', label: 'GPT Image 1 Mini · medium', role: 'IMAGE', quality: 'BASIC', inputs: ['TEXT', 'IMAGE'], resolutions: sizes, aspects},
    {id: 'gpt-image-1-mini-low', label: 'GPT Image 1 Mini · low (draft)', role: 'IMAGE', quality: 'BASIC', inputs: ['TEXT', 'IMAGE'], resolutions: sizes, aspects},
  ],
  async checkKey(ctx) {
    try {await jsonCall(ctx, `${API}/models`, {headers: auth(ctx), timeoutMs: 15_000}); return {state: 'CONNECTED'};}
    catch (error) {
      const check = keyCheckFrom(error);
      return error instanceof ProviderError && error.status === 429 ? {state: 'NO_CREDIT', detail: error.message} : check;
    }
  },
  /** GET /v1/models lists the account's models: any GPT Image model not known here is added (high / medium / low); its price is added by the owner. */
  async listModels(ctx) {
    const out = await jsonCall<{data?: Array<{id: string}>}>(ctx, `${API}/models`, {headers: auth(ctx), timeoutMs: 15_000});
    const known = new Set(adapter.models.map(m => split(m.id).model));
    return (out.data ?? []).map(m => m.id).filter(id => /^gpt-image/.test(id) && !known.has(id) && !/\d{4}-\d{2}-\d{2}$/.test(id)).slice(0, 8)
      .flatMap(id => (['high', 'medium', 'low'] as const).map(q => ({id: `${id}-${q}`, label: `${id} · ${q}`, role: 'IMAGE' as const, quality: q === 'high' ? 'PREMIUM' as const : q === 'medium' ? 'GOOD' as const : 'BASIC' as const, inputs: ['TEXT' as const, 'IMAGE' as const], resolutions: sizes, aspects})));
  },
  async submit(ctx, req) {
    if (!req.prompt) throw new ProviderError('A prompt is needed.');
    const {model, quality} = split(req.model), size = req.resolution && sizes.includes(req.resolution) ? req.resolution : SIZE[req.aspect ?? '16:9'];
    let out: {created?: number; data?: Array<{b64_json?: string}>};
    if (req.imagePath) {
      const form = new FormData(); const bytes = await readFile(req.imagePath);
      form.append('model', model); form.append('prompt', req.prompt); form.append('size', size); form.append('quality', quality); form.append('output_format', 'png');
      form.append('image', new Blob([bytes], {type: mimeOf(req.imagePath)}), basename(req.imagePath));
      const response = await ctx.http(`${API}/images/edits`, {method: 'POST', headers: auth(ctx), body: form, timeoutMs: 300_000}), text = await response.text();
      let body: any = null; try {body = JSON.parse(text);} catch {body = null;}
      if (!response.ok) throw new ProviderError(scrub(ctx, providerMessage(body) ?? `${response.status}`), response.status);
      out = body ?? {};
    } else out = await jsonCall(ctx, `${API}/images/generations`, {method: 'POST', headers: auth(ctx), body: JSON.stringify({model, prompt: req.prompt, size, quality, n: 1, output_format: 'png'}), timeoutMs: 300_000});
    const b64 = out.data?.[0]?.b64_json, id = `openai-${out.created ?? Date.now()}`;
    return {providerJobId: id, done: b64 ? {state: 'SUCCEEDED', base64: b64, mime: 'image/png'} : {state: 'FAILED', error: 'OpenAI returned no image.'}};
  },
  async poll() {throw new ProviderError('GPT Image answers synchronously; there is nothing to poll.');},
  async download(_ctx, _job, result, dest) {
    if (!result.base64) throw new ProviderError('OpenAI returned no image.');
    return saveBase64(result.base64, dest, 'image/png');
  },
  async cancel() {},
};
export default adapter;
