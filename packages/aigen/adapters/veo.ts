import {readFile} from 'node:fs/promises';
import {downloadTo, jsonCall, keyCheckFrom, mimeOf} from '../http.js';
import type {AiAdapter, AiModel} from '../types.js';

/**
 * Google Veo through the Gemini API, from ai.google.dev/gemini-api/docs/veo (read 2026-10-16):
 * POST {base}/models/<model>:predictLongRunning with `x-goog-api-key`, body {instances:[{prompt, image:{inlineData:{mimeType,
 * data}}}], parameters:{aspectRatio, resolution, durationSeconds}}; poll GET {base}/<operation name> until done; video at
 * response.generateVideoResponse.generatedSamples[0].video.uri (download with the key header). 1080p and 4k need 8 s.
 */
const BASE = 'https://generativelanguage.googleapis.com/v1beta', head = (key: string | null) => ({'x-goog-api-key': key ?? ''});
const models: AiModel[] = [
  {id: 'veo-3.1-generate-preview', label: 'Veo 3.1', role: 'VIDEO', quality: 'PREMIUM', inputs: ['TEXT', 'IMAGE'], seconds: [4, 6, 8], resolutions: ['720p', '1080p', '4k'], aspects: ['16:9', '9:16']},
  {id: 'veo-3.1-fast-generate-preview', label: 'Veo 3.1 Fast', role: 'VIDEO', quality: 'GOOD', inputs: ['TEXT', 'IMAGE'], seconds: [4, 6, 8], resolutions: ['720p', '1080p', '4k'], aspects: ['16:9', '9:16'], draftOf: 'veo-3.1-generate-preview'},
  {id: 'veo-3.1-lite-generate-preview', label: 'Veo 3.1 Lite', role: 'VIDEO', quality: 'BASIC', inputs: ['TEXT', 'IMAGE'], seconds: [4, 6, 8], resolutions: ['720p', '1080p'], aspects: ['16:9', '9:16']},
];
const adapter: AiAdapter = {
  id: 'veo', provider: 'Google Veo (Gemini API)', roles: ['VIDEO'], company: {id: 'google', name: 'Google (Gemini API)'},
  links: {docs: 'https://ai.google.dev/gemini-api/docs/veo', pricing: 'https://ai.google.dev/gemini-api/docs/pricing', terms: 'https://ai.google.dev/gemini-api/terms', keys: 'https://aistudio.google.com/apikey'},
  termsNote: 'Generated with Google Veo through the Gemini API (paid tier) — governed by the Gemini API Additional Terms; videos carry Google\'s SynthID watermark; label as AI-generated.',
  key: {kind: 'API_KEY', label: 'Gemini API key', hint: 'Google AI Studio → Get API key. Veo needs a billing-enabled (paid tier) project.'},
  models,
  async checkKey(ctx) {
    // Reading the model's metadata is free and never generates.
    try {await jsonCall(ctx, `${BASE}/models/veo-3.1-fast-generate-preview`, {headers: head(ctx.key), timeoutMs: 20_000}); return {state: 'CONNECTED', detail: 'Veo needs a paid-tier (billing-enabled) project.'};}
    catch (error) {const c = keyCheckFrom(error); return c.state === 'UNREACHABLE' && /API key/i.test(c.detail) ? {state: 'INVALID_KEY', detail: c.detail} : c;}
  },
  async submit(ctx, req) {
    const res = req.resolution ?? '720p', seconds = res === '720p' ? ([4, 6, 8].find(s => s >= (req.seconds ?? 4)) ?? 8) : 8;
    const instance: Record<string, unknown> = {prompt: req.prompt ?? ''};
    if (req.imagePath) instance.image = {inlineData: {mimeType: mimeOf(req.imagePath), data: (await readFile(req.imagePath)).toString('base64')}};
    const parameters = {aspectRatio: req.aspect === '9:16' ? '9:16' : '16:9', resolution: res, durationSeconds: String(seconds), ...(req.negative ? {negativePrompt: req.negative} : {}), ...(req.seed != null ? {seed: req.seed} : {})};
    const out = await jsonCall<{name: string}>(ctx, `${BASE}/models/${req.model}:predictLongRunning`, {method: 'POST', headers: head(ctx.key), body: JSON.stringify({instances: [instance], parameters}), timeoutMs: 60_000});
    return {providerJobId: out.name};
  },
  async poll(ctx, job) {
    const op = await jsonCall<any>(ctx, `${BASE}/${job.providerJobId}`, {headers: head(ctx.key), timeoutMs: 30_000});
    if (!op.done) return {state: 'RUNNING'};
    if (op.error) return {state: 'FAILED', error: String(op.error.message ?? 'Veo could not make this clip.')};
    const r = op.response?.generateVideoResponse, uri = r?.generatedSamples?.[0]?.video?.uri ?? null;
    return uri ? {state: 'SUCCEEDED', url: uri, mime: 'video/mp4', costUsd: null} : {state: 'FAILED', error: r?.raiMediaFilteredReasons?.[0] ?? 'Veo returned no video (the request may have been filtered).'};
  },
  download: (ctx, _job, result, dest) => downloadTo(ctx, result.url!, dest, head(ctx.key)),
  async cancel() {/* Gemini API video operations have no documented cancel. */},
};
export default adapter;
