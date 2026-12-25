import {ProviderError, downloadTo, jsonCall, keyCheckFrom} from '../http.js';
import type {AiAdapter, CallContext, GenRequest, PollResult} from '../types.js';

/**
 * Free stock footage from Pixabay (pixabay.com/api/docs, read 2026-10-16): GET https://pixabay.com/api/videos/?key&q&
 * video_type&per_page (3-200)&safesearch → hits[] {id, pageURL, user, duration, videos {large, medium, small, tiny:
 * {url, width, height}}}. Free; 100 requests / 60 s; results should be cached 24 h. Licence recorded with every clip.
 */
const API = 'https://pixabay.com/api/videos/';
export const PIXABAY_LICENCE = 'Pixabay Content License — free for commercial use';
type Hit = {id: number; pageURL: string; user?: string; duration?: number; videos?: Record<'large' | 'medium' | 'small' | 'tiny', {url?: string; width?: number; height?: number} | undefined>};
const cache = new Map<string, {at: number; hits: Hit[]}>();

function pick(hits: Hit[], req: GenRequest) {
  const fits = (w: number, h: number) => req.aspect === '9:16' ? h > w : req.aspect === '1:1' ? Math.abs(w - h) < 0.2 * w : w > h;
  const long = hits.filter(h => !req.seconds || (h.duration ?? 0) >= req.seconds);
  for (const hit of long.length ? long : hits) for (const size of ['medium', 'large', 'small'] as const) {
    const f = hit.videos?.[size]; if (f?.url && f.width && f.height && fits(f.width, f.height) && Math.min(f.width, f.height) >= 720) return {hit, url: f.url};
  }
  return null;
}

const adapter: AiAdapter = {
  id: 'pixabay', provider: 'Pixabay (free stock video)', roles: ['STOCK'], free: true,
  links: {docs: 'https://pixabay.com/api/docs/', pricing: 'https://pixabay.com/api/docs/', terms: 'https://pixabay.com/service/license-summary/', keys: 'https://pixabay.com/api/docs/#api_key'},
  termsNote: PIXABAY_LICENCE,
  key: {kind: 'API_KEY', label: 'Pixabay API key', hint: 'Free: sign in at pixabay.com, the key is shown on the API docs page'},
  models: [{id: 'pixabay-video', label: 'Pixabay stock video (free)', role: 'STOCK', quality: 'GOOD', inputs: ['QUERY'], aspects: ['16:9', '9:16', '1:1']}],
  async checkKey(ctx: CallContext) {
    try {await jsonCall(ctx, `${API}?${new URLSearchParams({key: ctx.key ?? '', q: 'sky', per_page: '3'})}`, {timeoutMs: 15_000}); return {state: 'CONNECTED'};}
    catch (error) {
      // Pixabay answers a wrong key with HTTP 400 "[ERROR 400] Invalid or missing API key".
      if (error instanceof ProviderError && error.status === 400 && /key/i.test(error.message)) return {state: 'INVALID_KEY', detail: 'Pixabay did not accept this key.'};
      return keyCheckFrom(error);
    }
  },
  async submit(ctx, req) {
    if (!req.prompt?.trim()) throw new ProviderError('A search query is needed.');
    const q = req.prompt.trim().slice(0, 100), kept = cache.get(q);
    let hits = kept && Date.now() - kept.at < 24 * 3600_000 ? kept.hits : null;
    if (!hits) {hits = (await jsonCall<{hits?: Hit[]}>(ctx, `${API}?${new URLSearchParams({key: ctx.key ?? '', q, video_type: 'film', per_page: '20', safesearch: 'true'})}`, {timeoutMs: 20_000})).hits ?? []; cache.set(q, {at: Date.now(), hits});}
    const best = pick(hits, req);
    if (!best) return {providerJobId: `pixabay-none-${Date.now()}`, done: {state: 'FAILED', error: 'No matching Pixabay clip was found.', notCharged: true}};
    return {providerJobId: `pixabay-${best.hit.id}`, done: {state: 'SUCCEEDED', url: best.url, mime: 'video/mp4', costUsd: 0,
      credit: {author: best.hit.user ?? 'Pixabay contributor', page: best.hit.pageURL, licence: PIXABAY_LICENCE}}};
  },
  async poll() {throw new ProviderError('Pixabay search answers at once; there is nothing to poll.');},
  async download(ctx, _job, result: PollResult, dest) {
    if (!result.url) throw new ProviderError('No clip to download.');
    return downloadTo(ctx, result.url, dest);
  },
  async cancel() {},
};
export default adapter;
