import type {Store} from '../../packages/core/store.js';
import {tools} from '../../packages/core/media.js';
import type {FilmClip, FilmItem} from '../../packages/photofilm/types.js';
import {raw} from './photo-film-layers.js';
import {assetPath, type Photo} from './photo-film-store.js';
import {shownOf} from './photo-film-scenes.js';

/**
 * After the scenes are built:
 * - the shared grade's input: every still's measured brightness and colour (the copy the film shows);
 * - motion-matched cuts: at every cut between a still and a clip the transition follows the clip's own movement (content moving
 *   right → the incoming picture whips in left-to-right; moving left → right-to-left; a vertical scroll or a push → a matched
 *   zoom cut; a calm clip → a glide), so direction and speed carry across the cut;
 * - roles alternate: a clip is the moving proof, a still the precise detail — never two weak sources in a row and never three
 *   clips in a row (a weak one moves behind the next strong scene, or leaves when the film has enough without it).
 */
const tones = new Map<string, {luma: number; rgb: [number, number, number]}>();
/** A still's brightness (0-255) and mean colour, measured on the copy the film shows (cached per asset). */
export async function stillTone(store: Store, p: Photo): Promise<{luma: number; rgb: [number, number, number]}> {
  const id = shownOf(p), known = tones.get(id); if (known) return known;
  try {
    const t = await tools(), px = await raw(t.ffmpeg, await assetPath(store, id), 'scale=32:18:flags=area', 32 * 18 * 3, 'rgb24');
    let r = 0, g = 0, b = 0; for (let i = 0; i < 32 * 18; i++) {r += px[i * 3]; g += px[i * 3 + 1]; b += px[i * 3 + 2];}
    const n = 32 * 18, out = {luma: Math.round((0.2126 * r + 0.7152 * g + 0.0722 * b) / n), rgb: [r / n, g / n, b / n].map(Math.round) as [number, number, number]};
    tones.set(id, out); return out;
  } catch {return {luma: p.luma, rgb: [p.luma, p.luma, p.luma]};}
}
const isStill = (it: FilmItem) => it.kind === 'SHOT' || it.kind === 'NUMBER' || it.kind === 'STACK' || it.kind === 'WIDGET' || it.kind === 'MORPH';
const isClip = (it: FilmItem): it is FilmClip => it.kind === 'CLIP';
/** The cut that carries a clip's movement across (null = keep the planned one). */
function matchedCut(c: FilmClip): string {
  const m = c.motion; if (!m) return 'GLIDE';
  const ax = Math.abs(m.dx), ay = Math.abs(m.dy);
  if (ax >= 0.04 && ax >= ay) return m.dx > 0 ? 'WHIP_L' : 'WHIP';
  if (ay >= 0.04) return 'MATCH_CUT';
  return ax + ay > 0.015 ? 'GLIDE' : 'MATCH_CUT';
}
/** A scene is weak when it is a clip under 80 or a still whose picture is small for the output (it cannot be shown close). */
export function weakness(it: FilmItem, list: Photo[], outW: number): boolean {
  if (isClip(it)) return it.source === 'RECORDING' && (it.score ?? 100) < 80;
  if (it.kind === 'SHOT') {const p = list.find(q => q.id === it.photoId); return !!p && p.width < outW * 0.6;}
  return false;
}
export function cohesion(items: FilmItem[], list: Photo[], outW: number, notes: string[]): FilmItem[] {
  let out = [...items];
  const evidence = (it: FilmItem) => isStill(it) || (isClip(it) && it.source === 'RECORDING');
  // Never two weak sources in a row; never three clips in a row.
  for (let pass = 0; pass < 2; pass++) for (let i = 1; i < out.length; i++) {
    const prev = out[i - 1], cur = out[i];
    const twoWeak = evidence(prev) && evidence(cur) && weakness(prev, list, outW) && weakness(cur, list, outW), threeClips = i >= 2 && isClip(out[i - 2]) && isClip(prev) && isClip(cur);
    if (!twoWeak && !threeClips) continue;
    // Only clips move (the pictures keep the owner's and the story's order).
    const at = isClip(cur) ? i : isClip(prev) ? i - 1 : -1; if (at < 0) continue;
    const j = out.findIndex((q, k) => k > i && evidence(q) && !weakness(q, list, outW) && !isClip(q));
    if (j > i) {const [m] = out.splice(at, 1); out.splice(j, 0, m); notes.push(`a clip moved behind a stronger still (${twoWeak ? 'no two weak sources in a row' : 'no three clips in a row'})`);}
    else if (twoWeak && out.filter(evidence).length > 4) {out.splice(at, 1); i--; notes.push('a weak clip left out (two weak sources would have followed each other)');}
  }
  // Motion-matched cuts between stills and clips.
  out = out.map((it, i) => {
    const prev = out[i - 1]; if (!prev) return it;
    if (isClip(it) && isStill(prev)) return {...it, tin: matchedCut(it)};
    if (isStill(it) && isClip(prev)) return {...it, tin: matchedCut(prev)};
    return it;
  });
  return out;
}
