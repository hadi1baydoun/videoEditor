import {dataUrl, downloadTo, jsonCall, keyCheckFrom} from '../http.js';
import type {AiAdapter, AiModel, PollResult} from '../types.js';

/**
 * ByteDance Seedance through BytePlus ModelArk. Wire format from the official ByteDance Ark SDK
 * (volcengine-python-sdk, resources/content_generation/tasks.py + types): POST/GET/DELETE {base}/contents/generations/tasks,
 * Bearer API key, body {model, content:[{type:'text'},{type:'image_url',image_url:{url},role:'first_frame'}], ratio,
 * duration, resolution, seed, watermark}; status queued|running|succeeded|failed|cancelled, video at content.video_url.
 * Billing is per output token (≈ width × height × fps × seconds / 1024); the price table holds per-second estimates.
 */
const BASE = 'https://ark.ap-southeast.bytepluses.com/api/v3', auth = (key: string | null) => ({authorization: `Bearer ${key ?? ''}`});
const sizes = ['480p', '720p', '1080p'], aspects = ['16:9', '9:16', '1:1'];
const models: AiModel[] = [
  {id: 'dreamina-seedance-2-5-260628', label: 'Seedance 2.5', role: 'VIDEO', quality: 'PREMIUM', inputs: ['TEXT', 'IMAGE'], seconds: [4, 5, 6, 8, 10, 12, 15], resolutions: sizes, aspects},
  {id: 'dreamina-seedance-2-0-260128', label: 'Seedance 2.0', role: 'VIDEO', quality: 'PREMIUM', inputs: ['TEXT', 'IMAGE'], seconds: [4, 5, 6, 8, 10, 12, 15], resolutions: sizes, aspects},
  {id: 'dreamina-seedance-2-0-fast-260128', label: 'Seedance 2.0 Fast', role: 'VIDEO', quality: 'GOOD', inputs: ['TEXT', 'IMAGE'], seconds: [4, 5, 6, 8, 10, 12, 15], resolutions: ['480p', '720p'], aspects, draftOf: 'dreamina-seedance-2-0-260128'},
  {id: 'seedance-1-0-pro-fast-251015', label: 'Seedance 1.0 Pro Fast', role: 'VIDEO', quality: 'BASIC', inputs: ['TEXT', 'IMAGE'], seconds: [2, 3, 4, 5, 6, 8, 10, 12], resolutions: sizes, aspects},
];
const STATE: Record<string, PollResult['state']> = {queued: 'QUEUED', running: 'RUNNING', succeeded: 'SUCCEEDED', failed: 'FAILED', cancelled: 'CANCELLED', expired: 'FAILED'};

const adapter: AiAdapter = {
  id: 'seedance', provider: 'ByteDance Seedance (BytePlus ModelArk)', roles: ['VIDEO'], keyId: 'byteplus', company: {id: 'byteplus', name: 'BytePlus ModelArk'},
  links: {docs: 'https://docs.byteplus.com/en/docs/ModelArk/1520757', pricing: 'https://docs.byteplus.com/en/docs/ModelArk/1544106', terms: 'https://www.byteplus.com/en/legal/terms-of-service', keys: 'https://console.byteplus.com/ark/region:ark+ap-southeast-1/apiKey'},
  termsNote: 'Generated with ByteDance Seedance on BytePlus ModelArk — use is governed by the BytePlus terms of service and ModelArk service terms; label as AI-generated.',
  key: {kind: 'API_KEY', label: 'ModelArk API key', hint: 'BytePlus console → ModelArk → API keys (region ap-southeast). Activate the Seedance models you want first.'},
  models,
  async checkKey(ctx) {
    // Listing tasks is a free metadata call; it never starts a generation.
    try {await jsonCall(ctx, `${BASE}/contents/generations/tasks?page_num=1&page_size=1`, {headers: auth(ctx.key), timeoutMs: 20_000}); return {state: 'CONNECTED'};}
    catch (error) {return keyCheckFrom(error);}
  },
  async submit(ctx, req) {
    const content: unknown[] = [{type: 'text', text: req.prompt ?? ''}];
    if (req.imagePath) content.push({type: 'image_url', image_url: {url: await dataUrl(req.imagePath)}, role: 'first_frame'});
    const body = {model: req.model, content, ...(req.imagePath ? {} : {ratio: req.aspect ?? '16:9'}), duration: Math.round(req.seconds ?? 5), resolution: req.resolution ?? '720p', watermark: false, ...(req.seed != null ? {seed: req.seed} : {})};
    const out = await jsonCall<{id: string}>(ctx, `${BASE}/contents/generations/tasks`, {method: 'POST', headers: auth(ctx.key), body: JSON.stringify(body), timeoutMs: 60_000});
    return {providerJobId: out.id};
  },
  async poll(ctx, job) {
    const t = await jsonCall<any>(ctx, `${BASE}/contents/generations/tasks/${encodeURIComponent(job.providerJobId)}`, {headers: auth(ctx.key), timeoutMs: 30_000});
    return {state: STATE[t.status] ?? 'RUNNING', url: t.content?.video_url ?? null, mime: 'video/mp4', seed: t.seed ?? null, costUsd: null, error: t.error?.message ?? null};
  },
  download: (ctx, _job, result, dest) => downloadTo(ctx, result.url!, dest),
  async cancel(ctx, job) {await jsonCall(ctx, `${BASE}/contents/generations/tasks/${encodeURIComponent(job.providerJobId)}`, {method: 'DELETE', headers: auth(ctx.key), timeoutMs: 20_000}).catch(() => {});},
};
export default adapter;
