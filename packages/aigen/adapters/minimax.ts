import {dataUrl, downloadTo, jsonCall} from '../http.js';
import type {AiAdapter, AiModel, CallContext, KeyCheck} from '../types.js';

/**
 * MiniMax Hailuo video, from platform.minimax.io/docs (read 2026-10-16). Hailuo models: POST
 * https://api.minimax.io/v1/video_generation {model, prompt, first_frame_image (URL or data URL), duration, resolution} →
 * task_id; GET /v1/query/video_generation?task_id= → Preparing | Queueing | Processing | Success | Fail with file_id; GET
 * /v1/files/retrieve?file_id= → file.download_url. H3 models (v2): POST /v2/video_generation {model, content:[{type:'text'}],
 * duration, resolution, ratio}; GET /v2/query/video_generation/{task_id} → status, content.url (first frames are hosted URLs
 * only in the docs, so H3 is text-to-video here). Errors come as HTTP 200 with base_resp.status_code (1004 / 2049 bad key,
 * 1008 no balance).
 */
const BASE = 'https://api.minimax.io', auth = (key: string | null) => ({authorization: `Bearer ${key ?? ''}`});
const models: AiModel[] = [
  {id: 'MiniMax-Hailuo-2.3', label: 'Hailuo 2.3', role: 'VIDEO', quality: 'PREMIUM', inputs: ['TEXT', 'IMAGE'], seconds: [6, 10], resolutions: ['768P', '1080P'], aspects: ['16:9']},
  {id: 'MiniMax-Hailuo-2.3-Fast', label: 'Hailuo 2.3 Fast', role: 'VIDEO', quality: 'GOOD', inputs: ['IMAGE'], seconds: [6, 10], resolutions: ['768P', '1080P'], aspects: ['16:9', '9:16', '1:1'], draftOf: 'MiniMax-Hailuo-2.3'},
  {id: 'MiniMax-Hailuo-02', label: 'Hailuo 02', role: 'VIDEO', quality: 'GOOD', inputs: ['TEXT', 'IMAGE'], seconds: [6, 10], resolutions: ['512P', '768P', '1080P'], aspects: ['16:9']},
  {id: 'MiniMax-H3', label: 'MiniMax H3', role: 'VIDEO', quality: 'PREMIUM', inputs: ['TEXT'], seconds: [4, 5, 6, 8, 10, 12, 15], resolutions: ['768P', '2K'], aspects: ['16:9', '9:16', '1:1']},
  {id: 'MiniMax-H3-Max', label: 'MiniMax H3 Max', role: 'VIDEO', quality: 'GOOD', inputs: ['TEXT'], seconds: [5, 6, 8, 10, 12, 15], resolutions: ['480P', '768P'], aspects: ['16:9', '9:16', '1:1']},
];
const v2 = (model: string) => model.startsWith('MiniMax-H3');
const fail = (r: any) => r?.base_resp && r.base_resp.status_code !== 0 ? String(r.base_resp.status_msg ?? `MiniMax error ${r.base_resp.status_code}`) : null;
async function call(ctx: CallContext, url: string, init: RequestInit & {timeoutMs?: number} = {}) {
  const r = await jsonCall<any>(ctx, url, {...init, headers: {...auth(ctx.key), ...(init.headers ?? {})}}), msg = fail(r);
  if (msg) throw Object.assign(new Error(msg), {code: r.base_resp.status_code});
  return r;
}
const seconds = (model: string, s: number | undefined) => {const l = models.find(m => m.id === model)?.seconds ?? [6]; return l.find(v => v >= (s ?? 6)) ?? l[l.length - 1];};

const adapter: AiAdapter = {
  id: 'minimax', provider: 'MiniMax Hailuo', roles: ['VIDEO'], company: {id: 'minimax', name: 'MiniMax'},
  links: {docs: 'https://platform.minimax.io/docs/guides/video-generation', pricing: 'https://platform.minimax.io/docs/pricing/overview', terms: 'https://platform.minimax.io/docs/terms-of-service', keys: 'https://platform.minimax.io/user-center/basic-information/interface-key'},
  termsNote: 'Generated with MiniMax Hailuo through the MiniMax API — governed by the MiniMax platform terms; label as AI-generated.',
  key: {kind: 'API_KEY', label: 'MiniMax API key', hint: 'platform.minimax.io → Account → API keys (pay-as-you-go balance).'},
  models,
  async checkKey(ctx): Promise<KeyCheck> {
    // Querying a task id that cannot exist is free: a key error comes back as base_resp 1004 / 2049.
    try {await call(ctx, `${BASE}/v1/query/video_generation?task_id=0`, {timeoutMs: 20_000}); return {state: 'CONNECTED'};}
    catch (error: any) {
      if (error?.code === 1004 || error?.code === 2049) return {state: 'INVALID_KEY', detail: error.message};
      if (error?.code === 1008) return {state: 'NO_CREDIT', detail: error.message};
      if (typeof error?.code === 'number') return {state: 'CONNECTED', detail: 'Key accepted.'};
      return {state: error?.status === 401 ? 'INVALID_KEY' : 'UNREACHABLE', detail: error instanceof Error ? error.message : 'MiniMax could not be reached.'};
    }
  },
  async submit(ctx, req) {
    const duration = seconds(req.model, req.seconds);
    if (v2(req.model)) {
      const out = await call(ctx, `${BASE}/v2/video_generation`, {method: 'POST', body: JSON.stringify({model: req.model, content: [{type: 'text', text: req.prompt ?? ''}], duration, resolution: req.resolution ?? '768P', ratio: req.aspect ?? '16:9'}), timeoutMs: 60_000});
      return {providerJobId: String(out.task_id)};
    }
    const body = {model: req.model, prompt: req.prompt ?? '', duration, resolution: duration === 10 ? '768P' : req.resolution ?? '768P', ...(req.imagePath ? {first_frame_image: await dataUrl(req.imagePath)} : {})};
    const out = await call(ctx, `${BASE}/v1/video_generation`, {method: 'POST', body: JSON.stringify(body), timeoutMs: 60_000});
    return {providerJobId: String(out.task_id)};
  },
  async poll(ctx, job) {
    if (v2(job.model)) {
      const t = await call(ctx, `${BASE}/v2/query/video_generation/${encodeURIComponent(job.providerJobId)}`, {timeoutMs: 30_000}), s = String(t.status ?? '').toLowerCase();
      return s === 'succeeded' ? {state: 'SUCCEEDED', url: t.content?.url ?? null, mime: 'video/mp4'} : s === 'failed' ? {state: 'FAILED', error: 'MiniMax could not make this clip.'} : s === 'cancelled' ? {state: 'CANCELLED'} : {state: 'RUNNING'};
    }
    const t = await call(ctx, `${BASE}/v1/query/video_generation?task_id=${encodeURIComponent(job.providerJobId)}`, {timeoutMs: 30_000});
    if (t.status === 'Fail') return {state: 'FAILED', error: 'MiniMax could not make this clip.'};
    if (t.status !== 'Success') return {state: t.status === 'Processing' ? 'RUNNING' : 'QUEUED'};
    const f = await call(ctx, `${BASE}/v1/files/retrieve?file_id=${encodeURIComponent(String(t.file_id))}`, {timeoutMs: 30_000});
    return {state: 'SUCCEEDED', url: f.file?.download_url ?? null, mime: 'video/mp4'};
  },
  download: (ctx, _job, result, dest) => downloadTo(ctx, result.url!, dest),
  async cancel() {/* The MiniMax video API documents no cancel endpoint. */},
};
export default adapter;
