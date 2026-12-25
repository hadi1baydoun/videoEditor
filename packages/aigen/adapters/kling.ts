import {createHmac} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {downloadTo, jsonCall, keyCheckFrom} from '../http.js';
import type {AiAdapter, AiModel, CallContext, PollResult} from '../types.js';

/**
 * Kling AI, from the official docs at kling.ai/document-api (read 2026-10-16):
 * base https://api-singapore.klingai.com; `Authorization: Bearer <API key>` (or, for older Access Key + Secret Key pairs pasted
 * as "access:secret", a HS256 JWT {iss: ak, exp: now+1800, nbf: now-5}); POST /text-to-video/<model> {prompt, settings} and
 * /image-to-video/<model> {contents:[{type:'prompt',text},{type:'first_frame',url}], settings}; answer data.id; status by
 * GET /tasks?task_ids=<id> → data[0].status submitted|processing|succeeded|failed, outputs[type=video].url, billing[].amount.
 */
const BASE = 'https://api-singapore.klingai.com';
const b64u = (v: string | Buffer) => Buffer.from(v).toString('base64url');
function bearer(ctx: CallContext) {
  const key = ctx.key ?? '', [ak, sk] = key.includes(':') ? key.split(':', 2) : [key, ctx.secret ?? ''];
  if (!sk) return {authorization: `Bearer ${key}`};
  const t = Math.floor(Date.now() / 1000), head = b64u(JSON.stringify({alg: 'HS256', typ: 'JWT'})), body = b64u(JSON.stringify({iss: ak, exp: t + 1800, nbf: t - 5}));
  return {authorization: `Bearer ${head}.${body}.${createHmac('sha256', sk).update(`${head}.${body}`).digest('base64url')}`};
}
const range = (a: number, b: number) => Array.from({length: b - a + 1}, (_, i) => a + i);
const models: AiModel[] = [
  {id: 'kling-3.0', label: 'Kling 3.0', role: 'VIDEO', quality: 'PREMIUM', inputs: ['TEXT', 'IMAGE'], seconds: range(3, 15), resolutions: ['720p', '1080p', '4k'], aspects: ['16:9', '9:16', '1:1']},
  {id: 'kling-3.0-turbo', label: 'Kling 3.0 Turbo', role: 'VIDEO', quality: 'GOOD', inputs: ['TEXT', 'IMAGE'], seconds: range(3, 15), resolutions: ['720p', '1080p'], aspects: ['16:9', '9:16', '1:1'], draftOf: 'kling-3.0'},
  {id: 'kling-2.5-turbo', label: 'Kling 2.5 Turbo', role: 'VIDEO', quality: 'GOOD', inputs: ['TEXT', 'IMAGE'], seconds: [5, 10], resolutions: ['720p', '1080p'], aspects: ['16:9', '9:16', '1:1']},
];
const STATE: Record<string, PollResult['state']> = {submitted: 'QUEUED', processing: 'RUNNING', succeeded: 'SUCCEEDED', failed: 'FAILED'};
const clampSeconds = (model: string, s: number | undefined) => {const m = models.find(x => x.id === model)?.seconds ?? [5]; return m.find(v => v >= (s ?? 5)) ?? m[m.length - 1];};

const adapter: AiAdapter = {
  id: 'kling', provider: 'Kling AI', roles: ['VIDEO'],
  links: {docs: 'https://kling.ai/document-api/api/get-started/authentication', pricing: 'https://kling.ai/document-api/pricing/base/video', terms: 'https://kling.ai/document-api/protocols/paidServiceProtocol', keys: 'https://kling.ai/dev/api-key'},
  termsNote: 'Generated with Kling AI through its paid API — governed by the Kling AI API service terms; label as AI-generated.',
  key: {kind: 'API_KEY', label: 'Kling API key', hint: 'Kling developer console → API keys. An older Access Key + Secret Key pair can be pasted as access:secret.'},
  models,
  async checkKey(ctx) {
    // Account usage is free to call (≤ 1 QPS) and never generates anything.
    try {
      const end = Date.now(), out = await jsonCall<any>(ctx, `${BASE}/account/costs?start_time=${end - 30 * 86_400_000}&end_time=${end}`, {headers: bearer(ctx), timeoutMs: 20_000});
      if (out.code && out.code !== 0) return {state: 'INVALID_KEY', detail: String(out.message ?? 'Kling refused the key.')};
      const packs = (out.data?.resource_pack_subscribe_infos ?? []) as Array<{status: string; remaining_quantity: number; resource_pack_name: string}>, live = packs.filter(p => p.status === 'online');
      return {state: 'CONNECTED', credit: live.length ? live.map(p => `${p.resource_pack_name}: ${p.remaining_quantity} left`).join(' · ') : null};
    } catch (error) {return keyCheckFrom(error);}
  },
  async submit(ctx, req) {
    const settings = {duration: clampSeconds(req.model, req.seconds), resolution: req.resolution ?? '720p'};
    const body = req.imagePath
      ? {contents: [{type: 'prompt', text: req.prompt ?? ''}, {type: 'first_frame', url: (await readFile(req.imagePath)).toString('base64')}], settings}
      : {prompt: req.prompt ?? '', settings: {...settings, aspect_ratio: req.aspect ?? '16:9'}};
    const out = await jsonCall<any>(ctx, `${BASE}/${req.imagePath ? 'image-to-video' : 'text-to-video'}/${req.model}`, {method: 'POST', headers: bearer(ctx), body: JSON.stringify(body), timeoutMs: 60_000});
    if (!out.data?.id) throw new Error(String(out.message ?? 'Kling did not accept the request.'));
    return {providerJobId: String(out.data.id)};
  },
  async poll(ctx, job) {
    const out = await jsonCall<any>(ctx, `${BASE}/tasks?task_ids=${encodeURIComponent(job.providerJobId)}`, {headers: bearer(ctx), timeoutMs: 30_000}), t = (out.data ?? [])[0];
    if (!t) return {state: 'QUEUED'};
    const video = (t.outputs ?? []).find((o: any) => o.type === 'video'), usd = (t.billing ?? []).filter((b: any) => b.currency === 'USD' && b.charge_type === 'cash').reduce((a: number, b: any) => a + Number(b.amount ?? 0), 0);
    return {state: STATE[t.status] ?? 'RUNNING', url: video?.url ?? null, mime: 'video/mp4', costUsd: usd > 0 ? usd : null, error: t.status === 'failed' ? String(t.status_msg ?? t.message ?? 'Kling could not make this clip.') : null};
  },
  download: (ctx, _job, result, dest) => downloadTo(ctx, result.url!, dest),
  async cancel() {/* The Kling API has no cancel endpoint. */},
};
export default adapter;
