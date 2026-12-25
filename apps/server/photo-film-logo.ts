/**
 * The logo on the end card: a logo file without transparency drew its own grey / white box behind the name.
 * A logo with alpha is used as it is; one without alpha whose four corners share one colour gets a cached transparent copy
 * (ffmpeg colorkey with that corner colour); otherwise the wordmark text is drawn instead and the owner is told why.
 */
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {Store} from '../../packages/core/store.js';
import {commitFile, run, tools, writableDirectory} from '../../packages/core/media.js';
import {assetPath} from './photo-film-store.js';

export const LOGO_ADVICE = 'Upload a transparent PNG logo for the best ending.';
type Cached = {assetId: string | null; note: string | null};
const cacheFile = (store: Store) => join(store.root, 'logo-alpha.json');
async function readCache(store: Store): Promise<Record<string, Cached>> {try {return JSON.parse(await readFile(cacheFile(store), 'utf8'));} catch {return {};}}

export async function logoForFilm(store: Store, logoId: string | null, signal?: AbortSignal): Promise<Cached> {
  if (!logoId) return {assetId: null, note: null};
  const cache = await readCache(store); if (cache[logoId]) return cache[logoId];
  const t = await tools(), src = await assetPath(store, logoId);
  const pix = (await run(t.ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=pix_fmt', '-of', 'csv=p=0', src], {signal})).stdout.trim();
  let out: Cached;
  if (/^(rgba|bgra|argb|abgr|ya8|ya16|yuva|rgba64|bgra64|gbrap|pal8)/.test(pix)) out = {assetId: logoId, note: null};
  else {
    const dir = await writableDirectory(store, join(store.root, 'cache', 'logo-alpha')), corners = join(dir, `${logoId}.rgb`);
    await run(t.ffmpeg, ['-v', 'error', '-y', '-i', src, '-filter_complex', '[0:v]format=rgb24,split=4[a][b][c][d];[a]crop=1:1:0:0[a1];[b]crop=1:1:iw-1:0[b1];[c]crop=1:1:0:ih-1[c1];[d]crop=1:1:iw-1:ih-1[d1];[a1][b1][c1][d1]hstack=4', '-frames:v', '1', '-f', 'rawvideo', corners], {signal});
    const px = await readFile(corners), rgb = [0, 1, 2, 3].map(i => [px[i * 3], px[i * 3 + 1], px[i * 3 + 2]]);
    const one = px.length >= 12 && rgb.every(c => c.every((v, k) => Math.abs(v - rgb[0][k]) <= 24));
    if (!one) out = {assetId: null, note: `The logo has a background of several colours, so the name is drawn as text instead. ${LOGO_ADVICE}`};
    else {
      const hex = rgb[0].map(v => v.toString(16).padStart(2, '0')).join(''), file = join(dir, `${logoId}.png`);
      await run(t.ffmpeg, ['-v', 'error', '-y', '-i', src, '-vf', `format=rgba,colorkey=0x${hex}:0.12:0.06`, '-frames:v', '1', file], {signal});
      out = {assetId: (await commitFile(store, file, 'image/png', {kind: 'LOGO_TRANSPARENT', from: logoId})).id, note: `The logo had a solid background; a transparent copy was made for the end card. ${LOGO_ADVICE}`};
    }
  }
  await writeFile(cacheFile(store), JSON.stringify({...cache, [logoId]: out}, null, 2), 'utf8');
  return out;
}
