import {dataUrl, downloadTo, jsonCall, keyCheckFrom} from '../http.js';
import type {AiAdapter, AiModel, PollResult} from '../types.js';

/**
 * Runway API, from docs.dev.runwayml.com and the official @runwayml/sdk types (read 2026-10-16):
 * base https://api.dev.runwayml.com/v1, `Authorization: Bearer`, `X-Runway-Version: 2024-11-06`; POST /image_to_video
 * {model, promptImage (URL or data URI), promptText, ratio, duration, seed} or /text_to_video; GET /tasks/{id} → PENDING |
 * THROTTLED | RUNNING | SUCCEEDED | FAILED | CANCELLED, output[0], cost.credits ($0.01 per credit); DELETE /tasks/{id}.
 */
const BASE = 'https://api.dev.runwayml.com/v1', head = (key: string | null) => ({authorization: `Bearer ${key ?? ''}`, 'X-Runway-Version': '2024-11-06'});
const RATIO: Record<string, Record<string, string>> = {
  'gen4.5': {'16:9': '1280:720', '9:16': '720:1280', '1:1': '960:960'}, gen4_turbo: {'16:9': '1280:720', '9:16': '720:1280', '1:1': '960:960'},
  'veo3.1': {'16:9': '1280:720', '9:16': '720:1280'}, 'veo3.1_fast': {'16:9': '1280:720', '9:16': '720:1280'},
};
const models: AiModel[] = [
  {id: 'gen4.5', label: 'Runway Gen-4.5', role: 'VIDEO', quality: 'PREMIUM', inputs: ['TEXT', 'IMAGE'], seconds: [2, 3, 4, 5, 6, 8, 10], resolutions: ['720p'], aspects: ['16:9', '9:16', '1:1']},
  {id: 'gen4_turbo', label: 'Runway Gen-4 Turbo', role: 'VIDEO', quality: 'GOOD', inputs: ['IMAGE'], seconds: [5, 10], resolutions: ['720p'], aspects: ['16:9', '9:16', '1:1'], draftOf: 'gen4.5'},
  {id: 'veo3.1', label: 'Veo 3.1 (via Runway)', role: 'VIDEO', quality: 'PREMIUM', inputs: ['TEXT', 'IMAGE'], seconds: [4, 6, 8], resolutions: ['720p'], aspects: ['16:9', '9:16']},
  {id: 'veo3.1_fast', label: 'Veo 3.1 Fast (via Runway)', role: 'VIDEO', quality: 'GOOD', inputs: ['TEXT', 'IMAGE'], seconds: [4, 6, 8], resolutions: ['720p'], aspects: ['16:9', '9:16'], draftOf: 'veo3.1'},
];
const STATE: Record<string, PollResult['state']> = {PENDING: 'QUEUED', THROTTLED: 'QUEUED', RUNNING: 'RUNNING', SUCCEEDED: 'SUCCEEDED', FAILED: 'FAILED', CANCELLED: 'CANCELLED'};
const pick = (list: number[] | undefined, s: number | undefined) => {const l = list ?? [5]; return l.find(v => v >= (s ?? 5)) ?? l[l.length - 1];};

const adapter: AiAdapter = {
  id: 'runway', provider: 'Runway', roles: ['VIDEO'],
  links: {docs: 'https://docs.dev.runwayml.com/', pricing: 'https://docs.dev.runwayml.com/guides/pricing/', terms: 'https://runwayml.com/terms-of-use', keys: 'https://dev.runwayml.com/'},
  termsNote: 'Generated with Runway through its developer API — governed by the Runway terms of use and API terms; label as AI-generated.',
  key: {kind: 'API_KEY', label: 'Runway API secret', hint: 'dev.runwayml.com → your organization → API keys. Buy credits there first.'},
  models,
  async checkKey(ctx) {
    try {
      const org = await jsonCall<any>(ctx, `${BASE}/organization`, {headers: head(ctx.key), timeoutMs: 20_000}), credits = typeof org.creditBalance === 'number' ? org.creditBalance : null;
      return credits === 0 ? {state: 'NO_CREDIT', detail: 'The Runway organization has 0 credits.'} : {state: 'CONNECTED', credit: credits != null ? `${credits} credits ($${(credits / 100).toFixed(2)})` : null};
    } catch (error) {return keyCheckFrom(error);}
  },
  async submit(ctx, req) {
    const m = models.find(x => x.id === req.model), ratio = RATIO[req.model]?.[req.aspect ?? '16:9'] ?? '1280:720';
    const body = {model: req.model, promptText: req.prompt ?? '', ratio, duration: pick(m?.seconds, req.seconds), ...(req.imagePath ? {promptImage: await dataUrl(req.imagePath)} : {}), ...(req.seed != null ? {seed: req.seed} : {})};
    const out = await jsonCall<{id: string}>(ctx, `${BASE}/${req.imagePath ? 'image_to_video' : 'text_to_video'}`, {method: 'POST', headers: head(ctx.key), body: JSON.stringify(body), timeoutMs: 60_000});
    return {providerJobId: out.id};
  },
  async poll(ctx, job) {
    const t = await jsonCall<any>(ctx, `${BASE}/tasks/${encodeURIComponent(job.providerJobId)}`, {headers: head(ctx.key), timeoutMs: 30_000}), state = STATE[t.status] ?? 'RUNNING';
    const credits = typeof t.cost?.credits === 'number' ? t.cost.credits : null;
    return {state, progress: typeof t.progress === 'number' ? t.progress : null, url: t.output?.[0] ?? null, mime: 'video/mp4', costUsd: credits != null ? credits / 100 : null,
      notCharged: state === 'FAILED' && credits === 0, error: state === 'FAILED' ? String(t.failure ?? 'Runway could not make this clip.') : null};
  },
  download: (ctx, _job, result, dest) => downloadTo(ctx, result.url!, dest),
  async cancel(ctx, job) {await ctx.http(`${BASE}/tasks/${encodeURIComponent(job.providerJobId)}`, {method: 'DELETE', headers: head(ctx.key), timeoutMs: 20_000}).catch(() => {});},
};
export default adapter;
