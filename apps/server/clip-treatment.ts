import {randomUUID} from 'node:crypto';
import {mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import type {Store} from '../../packages/core/store.js';
import {hashJson} from '../../packages/core/store.js';
import {commitFile, contained, run, tools} from '../../packages/core/media.js';
import type {Box} from '../../packages/photofilm/types.js';
import {assetPath} from './photo-film-store.js';
import type {ClipSegment} from './clip-intel.js';

/**
 * A used video range is made once into its own clean clip, cached by its exact
 * parameters — trimmed to its strongest moment, a speed ramp (fast through the movement, slow into the payoff), light
 * stabilisation, cropped to the useful area (browser bars / taskbar out, never enlarged), graded to the film's shared target
 * (luma and colour of the stills, always bright) and lightly sharpened, encoded at CRF 14 (preset slow) — so stills and clips
 * look shot by one camera.
 */
export interface FilmGrade {luma: number; rgb: [number, number, number]}
export interface Treated {assetId: string; seconds: number; width: number; height: number; note: string}
function migrate(store: Store) {store.db.exec('CREATE TABLE IF NOT EXISTS clip_treated(key TEXT PRIMARY KEY,json TEXT NOT NULL)');}
const r3 = (v: number) => Math.round(v * 1000) / 1000;
/** The film's shared target: the stills' median brightness (kept in a bright band) and their mean colour. */
export function filmGrade(stills: Array<{luma: number; rgb?: [number, number, number] | null}>, clips: Array<{luma: number; rgb: [number, number, number]}>): FilmGrade {
  const ref = stills.length ? stills : clips, lumas = ref.map(s => s.luma).sort((a, b) => a - b), mid = lumas.length ? lumas[Math.floor(lumas.length / 2)] : 140;
  const cols = ref.map(s => s.rgb).filter((c): c is [number, number, number] => !!c), rgb = cols.length ? [0, 1, 2].map(k => cols.reduce((s, c) => s + c[k], 0) / cols.length) as [number, number, number] : [mid, mid, mid] as [number, number, number];
  return {luma: Math.max(70, Math.min(190, mid)), rgb};
}
/** The brightness gain that moves a still toward the film's target (gentle: ±12 %, never darker than the round 5 floor). */
export const stillGain = (luma: number, g: FilmGrade) => Math.max(0.95, Math.min(1.12, Math.pow(g.luma / Math.max(20, luma), 0.35)));

export async function treatClip(store: Store, o: {assetId: string; width: number; height: number; range: {from: number; to: number}; payoff: number | null; segment: Pick<ClipSegment, 'luma' | 'rgb'> | null; grade: FilmGrade | null;
  crop: Box | null; stabilise: boolean; ramp: boolean; maxWidth: number}, signal?: AbortSignal): Promise<Treated | null> {
  const from = Math.max(0, o.range.from), len = Math.max(0.5, o.range.to - from);
  // The speed ramp: through the movement at 1.35×, into the payoff at 0.7× (only when there is room for both).
  const q = o.ramp && o.payoff != null && len >= 1.4 ? Math.max(0.3, Math.min(len - 0.5, o.payoff - from - 0.25)) : null;
  // The useful area (fractions), never enlarged: the crop is shown at its own size or smaller.
  const c = o.crop ?? {x: 0, y: 0, w: 1, h: 1}, pad = o.stabilise ? 0.02 : 0, cw = Math.max(64, Math.round(o.width * c.w * (1 - 2 * pad) / 2) * 2), ch = Math.max(64, Math.round(o.height * c.h * (1 - 2 * pad) / 2) * 2);
  const cx = Math.round(o.width * (c.x + c.w * pad)), cy = Math.round(o.height * (c.y + c.h * pad)), outW = Math.min(cw, Math.round(o.maxWidth / 2) * 2), outH = Math.round(ch * outW / cw / 2) * 2;
  // The grade: a gamma toward the film's luma and a gentle per-channel balance toward the stills' colour (±10 %).
  let gamma = 1, mix = [1, 1, 1];
  if (o.grade && o.segment && o.segment.luma > 4) {
    const target = Math.max(o.grade.luma, Math.min(o.segment.luma * 1.25, 150)), want = Math.log(Math.max(0.05, target / 255)) / Math.log(Math.max(0.05, Math.min(0.97, o.segment.luma / 255)));
    gamma = Math.max(0.7, Math.min(1.45, 1 / Math.max(0.3, want)));
    const s = o.segment.rgb, sm = (s[0] + s[1] + s[2]) / 3, g = o.grade.rgb, gm = (g[0] + g[1] + g[2]) / 3;
    if (sm > 8 && gm > 8) mix = [0, 1, 2].map(k => Math.max(0.9, Math.min(1.1, (g[k] / gm) / Math.max(0.05, s[k] / sm))));
  }
  const params = {v: 1, asset: o.assetId, from: r3(from), len: r3(len), q: q && r3(q), crop: [cw, ch, cx, cy, outW], gamma: r3(gamma), mix: mix.map(r3), stab: o.stabilise};
  const key = hashJson(params).slice(0, 40); migrate(store);
  const kept = store.db.prepare('SELECT json FROM clip_treated WHERE key=?').get(key) as {json: string} | undefined; if (kept) return JSON.parse(kept.json) as Treated;
  const t = await tools(), work = join(store.root, 'staging', `treat-${randomUUID()}`); await contained(store.root, join(store.root, 'staging')); await mkdir(work, {recursive: true});
  try {
    const out = join(work, 'clip.mp4'), seconds = q != null ? q / 1.35 + (len - q) / 0.7 : len;
    const vf = ['setpts=PTS-STARTPTS', ...(o.stabilise ? ['deshake=rx=16:ry=16:edge=mirror'] : []), `crop=${cw}:${ch}:${cx}:${cy}`,
      ...(outW < cw ? [`scale=${outW}:${outH}:flags=lanczos`] : []), `eq=gamma=${gamma.toFixed(3)}`, `colorchannelmixer=rr=${mix[0].toFixed(3)}:gg=${mix[1].toFixed(3)}:bb=${mix[2].toFixed(3)}`, 'unsharp=5:5:0.5:5:5:0',
      ...(q != null ? [`setpts='if(lt(T,${q.toFixed(3)}),T/1.35,${(q / 1.35).toFixed(4)}+(T-${q.toFixed(3)})/0.7)/TB'`] : []), 'fps=30', 'format=yuv420p'].join(',');
    await run(t.ffmpeg, ['-v', 'error', '-ss', from.toFixed(3), '-t', len.toFixed(3), '-i', await assetPath(store, o.assetId), '-an', '-vf', vf, '-c:v', 'libx264', '-crf', '14', '-preset', 'slow', '-movflags', '+faststart', '-y', out], {signal, timeoutMs: 300_000});
    const a = await commitFile(store, out, 'video/mp4', {kind: 'PHOTO_FILM_CLIP', source: o.assetId, params});
    const note = [q != null ? 'speed ramp into the payoff' : null, o.stabilise ? 'stabilised' : null, o.crop ? 'cropped to the useful area' : null, Math.abs(gamma - 1) > 0.02 || mix.some(m => Math.abs(m - 1) > 0.02) ? 'graded to the film' : null].filter(Boolean).join(', ');
    const treated: Treated = {assetId: a.id, seconds: Math.round(seconds * 1000) / 1000, width: outW, height: outH, note};
    store.db.prepare('INSERT INTO clip_treated VALUES(?,?) ON CONFLICT(key) DO UPDATE SET json=excluded.json').run(key, JSON.stringify(treated));
    return treated;
  } catch {return null;} finally {await rm(work, {recursive: true, force: true}).catch(() => {});}
}
