import {ProviderError, downloadTo, jsonCall, keyCheckFrom} from '../http.js';
import type {AiAdapter, CallContext, GenRequest, PollResult} from '../types.js';

/**
 * Free stock footage from Pexels (pexels.com/api/documentation, read 2026-10-16): GET https://api.pexels.com/v1/videos/search
 * ?query&orientation&size&per_page with `Authorization: <key>` → videos[] {url, user {name, url}, duration, video_files[]
 * {quality, file_type, width, height, link}}. Free; 200 requests / hour. Licence recorded with every clip.
 */
const API = 'https://api.pexels.com/v1/videos/search';
export const PEXELS_LICENCE = 'Pexels License — free for commercial use, no attribution required';
const orientation = (aspect?: GenRequest['aspect']) => aspect === '9:16' ? 'portrait' : aspect === '1:1' ? 'square' : 'landscape';
type Video = {id: number; url: string; duration?: number; user?: {name?: string; url?: string}; video_files?: Array<{quality?: string; file_type?: string; width?: number; height?: number; link?: string}>};

/** The best mp4 of one search: an HD file in the asked orientation, at least as long as the shot, closest to 1080 lines. */
export function bestFile(videos: Video[], req: GenRequest) {
  const want = orientation(req.aspect), long = videos.filter(v => !req.seconds || (v.duration ?? 0) >= req.seconds);
  for (const v of long.length ? long : videos) {
    const files = (v.video_files ?? []).filter(f => f.link && f.file_type === 'video/mp4' && (f.width ?? 0) > 0 && (f.height ?? 0) > 0)
      .filter(f => want === 'portrait' ? f.height! > f.width! : want === 'square' ? Math.abs(f.width! - f.height!) < 0.2 * f.width! : f.width! > f.height!)
      .filter(f => Math.min(f.width!, f.height!) >= 720).sort((a, b) => Math.abs(Math.min(a.width!, a.height!) - 1080) - Math.abs(Math.min(b.width!, b.height!) - 1080));
    if (files[0]) return {video: v, file: files[0]};
  }
  return null;
}

const adapter: AiAdapter = {
  id: 'pexels', provider: 'Pexels (free stock video)', roles: ['STOCK'], free: true,
  links: {docs: 'https://www.pexels.com/api/documentation/', pricing: 'https://www.pexels.com/api/', terms: 'https://www.pexels.com/license/', keys: 'https://www.pexels.com/api/new/'},
  termsNote: PEXELS_LICENCE,
  key: {kind: 'API_KEY', label: 'Pexels API key', hint: 'Free at pexels.com/api'},
  models: [{id: 'pexels-video', label: 'Pexels stock video (free)', role: 'STOCK', quality: 'GOOD', inputs: ['QUERY'], aspects: ['16:9', '9:16', '1:1']}],
  async checkKey(ctx: CallContext) {
    try {await jsonCall(ctx, `${API}?query=sky&per_page=1`, {headers: {authorization: ctx.key ?? ''}, timeoutMs: 15_000}); return {state: 'CONNECTED'};}
    catch (error) {return keyCheckFrom(error);}
  },
  async submit(ctx, req) {
    if (!req.prompt?.trim()) throw new ProviderError('A search query is needed.');
    const q = new URLSearchParams({query: req.prompt.trim().slice(0, 100), orientation: orientation(req.aspect), size: 'medium', per_page: '15'});
    const out = await jsonCall<{videos?: Video[]}>(ctx, `${API}?${q}`, {headers: {authorization: ctx.key ?? ''}, timeoutMs: 20_000});
    const best = bestFile(out.videos ?? [], req);
    if (!best) return {providerJobId: `pexels-none-${Date.now()}`, done: {state: 'FAILED', error: 'No matching Pexels clip was found.', notCharged: true}};
    return {providerJobId: `pexels-${best.video.id}`, done: {state: 'SUCCEEDED', url: best.file.link!, mime: 'video/mp4', costUsd: 0,
      credit: {author: best.video.user?.name ?? 'Pexels contributor', page: best.video.url, licence: PEXELS_LICENCE}}};
  },
  async poll() {throw new ProviderError('Pexels search answers at once; there is nothing to poll.');},
  async download(ctx, _job, result: PollResult, dest) {
    if (!result.url) throw new ProviderError('No clip to download.');
    return downloadTo(ctx, result.url, dest);
  },
  async cancel() {},
};
export default adapter;
