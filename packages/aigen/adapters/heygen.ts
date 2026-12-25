import {ProviderError, downloadTo, jsonCall, keyCheckFrom} from '../http.js';
import type {AiAdapter, CallContext} from '../types.js';

/**
 * HeyGen presenter videos, API v3 (developers.heygen.com, read 2026-10-16 — v1/v2 end on 31 Oct 2026): POST /v3/videos
 * {type:'avatar', avatar_id, script, voice_id, resolution, aspect_ratio} with `x-api-key` and an Idempotency-Key →
 * data.video_id; GET /v3/videos/{id} → data.status pending | processing | completed | failed, data.video_url, duration;
 * GET /v3/avatars/looks?ownership=private|public, GET /v3/voices?type=private|public; GET /v3/users/me = the balance.
 * Only the owner's own (private) avatars and voices or HeyGen's stock (public) ones are offered — never a real person's likeness.
 */
const API = 'https://api.heygen.com/v3';
const auth = (ctx: CallContext) => ({'x-api-key': ctx.key ?? ''});
type Entry = {id: string; name: string; own: boolean};
async function pages(ctx: CallContext, path: string, pick: (item: any) => {id: string; name: string} | null, own: boolean, max = 3): Promise<Entry[]> {
  const out: Entry[] = []; let token: string | null = null;
  for (let i = 0; i < max; i++) {
    const page: {data?: unknown[]; has_more?: boolean; next_token?: string | null} = await jsonCall(ctx, `${API}${path}${token ? `&token=${encodeURIComponent(token)}` : ''}`, {headers: auth(ctx), timeoutMs: 20_000});
    for (const item of page.data ?? []) {const e = pick(item); if (e) out.push({...e, own});}
    if (!page.has_more || !page.next_token) break; token = page.next_token;
  }
  return out;
}

const adapter: AiAdapter & {listAvatars(ctx: CallContext): Promise<Entry[]>; listVoices(ctx: CallContext): Promise<Entry[]>} = {
  id: 'heygen', provider: 'HeyGen', roles: ['AVATAR'],
  links: {docs: 'https://developers.heygen.com/reference/create-video', pricing: 'https://platform.heygen.com/pricing', terms: 'https://www.heygen.com/terms', keys: 'https://app.heygen.com/settings?nav=API'},
  termsNote: 'Presenter made with HeyGen from the owner’s own or HeyGen stock avatar and voice. Use is governed by the HeyGen terms — see terms.',
  key: {kind: 'API_KEY', label: 'HeyGen API key', hint: 'HeyGen → Settings → API (the API wallet is separate from the app plan)'},
  models: [
    {id: 'avatar-iv', label: 'HeyGen Avatar IV presenter', role: 'AVATAR', quality: 'PREMIUM', inputs: ['SCRIPT'], seconds: [5, 10, 15, 20, 30], resolutions: ['720p', '1080p'], aspects: ['16:9', '9:16', '1:1']},
    {id: 'avatar-iii', label: 'HeyGen Avatar III presenter', role: 'AVATAR', quality: 'GOOD', inputs: ['SCRIPT'], seconds: [5, 10, 15, 20, 30], resolutions: ['720p', '1080p'], aspects: ['16:9', '9:16', '1:1']},
  ],
  async checkKey(ctx) {
    try {
      const me = (await jsonCall<{data?: any}>(ctx, `${API}/users/me`, {headers: auth(ctx), timeoutMs: 15_000})).data ?? {};
      const credit = me.billing_type === 'wallet' ? me.wallet?.remaining_balance : me.billing_type === 'usage_based' ? me.usage_based?.remaining_credits : me.subscription?.credits?.premium_credits?.remaining;
      const unit = me.billing_type === 'wallet' ? (me.wallet?.currency === 'usd' ? 'USD' : 'credits') : 'credits';
      if (typeof credit === 'number' && credit <= 0) return {state: 'NO_CREDIT', detail: 'The HeyGen API balance is empty.'};
      return {state: 'CONNECTED', credit: typeof credit === 'number' ? `${credit} ${unit}` : null};
    } catch (error) {return keyCheckFrom(error);}
  },
  async submit(ctx, req) {
    if (!req.avatarId) throw new ProviderError('Choose one of your own avatars or a HeyGen stock avatar.');
    if (!req.script?.trim()) throw new ProviderError('A presenter script is needed.');
    const body = {type: 'avatar', avatar_id: req.avatarId, script: req.script.trim(), ...(req.voiceId ? {voice_id: req.voiceId} : {}), resolution: req.resolution === '720p' ? '720p' : '1080p', aspect_ratio: req.aspect ?? '16:9', output_format: 'mp4',
      engine: {type: req.model === 'avatar-iii' ? 'avatar_iii' : 'avatar_iv'}};
    // The same request replayed within 24 h returns the same video (HeyGen Idempotency-Key) — a retry never pays twice.
    const key = `avf-${Buffer.from(JSON.stringify(body)).toString('base64url').slice(0, 40)}-${body.script.length}`;
    const out = await jsonCall<{data?: {video_id?: string}}>(ctx, `${API}/videos`, {method: 'POST', headers: {...auth(ctx), 'idempotency-key': key}, body: JSON.stringify(body), timeoutMs: 60_000});
    if (!out.data?.video_id) throw new ProviderError('HeyGen did not return a video id.');
    return {providerJobId: out.data.video_id};
  },
  async poll(ctx, job) {
    const v = (await jsonCall<{data?: {status?: string; video_url?: string | null; failure_message?: string; duration?: number | null}}>(ctx, `${API}/videos/${encodeURIComponent(job.providerJobId)}`, {headers: auth(ctx), timeoutMs: 30_000})).data ?? {};
    if (v.status === 'completed') return {state: 'SUCCEEDED', url: v.video_url ?? null, mime: 'video/mp4'};
    if (v.status === 'failed') return {state: 'FAILED', error: v.failure_message ?? 'HeyGen could not make the video.'};
    return {state: v.status === 'processing' ? 'RUNNING' : 'QUEUED'};
  },
  async download(ctx, _job, result, dest) {
    if (!result.url) throw new ProviderError('HeyGen returned no video link.');
    return downloadTo(ctx, result.url, dest);
  },
  async cancel() {/* HeyGen documents no cancel endpoint for /v3/videos. */},
  async listAvatars(ctx) {
    const pick = (a: any) => a?.id ? {id: String(a.id), name: String(a.name ?? a.id)} : null;
    return [...await pages(ctx, '/avatars/looks?ownership=private&limit=50', pick, true), ...await pages(ctx, '/avatars/looks?ownership=public&limit=50', pick, false, 2)];
  },
  async listVoices(ctx) {
    const pick = (v: any) => v?.voice_id ? {id: String(v.voice_id), name: `${v.name ?? v.voice_id}${v.language ? ` · ${v.language}` : ''}`} : null;
    return [...await pages(ctx, '/voices?type=private&limit=100', pick, true), ...await pages(ctx, '/voices?type=public&limit=100', pick, false, 2)];
  },
};
export default adapter;
