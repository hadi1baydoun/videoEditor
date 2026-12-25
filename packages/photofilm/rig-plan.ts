/**
 * Plans the camera of every shot of a film once (§15): each shot gets one rig, and a cut to the same screen continues from
 * where the previous shot's camera ended. Used by the composition, the web preview and the server (motion guard report and
 * the review's camera graph). No React here.
 */
import {resolveTune, type Tune} from './catalog.js';
import {makeRig, type Rig, type RigEnd, type RigInput} from './rig.js';
import {ARCHETYPE, type FilmPhoto, type FilmPop, type FilmProps, type FilmShot} from './types.js';
import {barsOf, safeZone} from './shared.js';

/** How far each kind of element rises out of the picture (px at 1080p, before the tune's lift depth), × its layer depth. */
export const popDepth = (pop: FilmPop, px: number) => (pop.kind === 'CHART' || pop.kind === 'BAR' ? 0 : pop.kind === 'CARD' ? px * 75 : px * (pop.w * pop.h > 0.02 ? 70 : 100)) * (pop.depth ?? 1);
/**
 * Where captions sit in a shot: the tune, else the shot, else the archetype's habit, else bottom-centre. 
 * captions over a screen live only in the bottom caption band (never over the top of UI headers or raised cards), so a
 * TOP_CENTER or BESIDE wish lands in the band too.
 */
export function captionPlaceOf(p: FilmProps, shot: FilmShot, tune: Tune): 'BOTTOM_CENTER' | 'BOTTOM_LEFT' {
  const want = tune.captionPlace !== 'AUTO' ? tune.captionPlace : shot.captionPlace ?? (p.style.archetype === 'FINCHER' || p.purpose === 'PRODUCT' ? 'BOTTOM_LEFT' : 'BOTTOM_CENTER');
  return want === 'BOTTOM_LEFT' ? 'BOTTOM_LEFT' : 'BOTTOM_CENTER';
}
/** The part of the frame the camera frames the subject into: clear of the letterbox, the caption and the 9:16 app buttons. */
export function framingArea(p: FilmProps, shot: FilmShot, tune: Tune) {
  const W = p.width, H = p.height, bars = barsOf(p, tune), words = !!shot.caption || !!shot.word, place = captionPlaceOf(p, shot, tune), vh = H - 2 * bars;
  void place;
  if (H > W) {const z = safeZone(W, H, bars), cap = words ? H * 0.11 : 0; return {x0: z.left, x1: W - z.right, y0: z.top, y1: H - z.bottom - cap};}
  if (!words) return {x0: W * 0.08, x1: W * 0.92, y0: bars + vh * 0.07, y1: bars + vh * 0.9};
  return {x0: W * 0.08, x1: W * 0.92, y0: bars + vh * 0.06, y1: bars + vh * 0.74};
}
export function rigInput(p: FilmProps, shot: FilmShot, photo: FilmPhoto, index: number, prev: RigEnd | null): RigInput {
  const tune = resolveTune(p.tune, shot.tune), arch = p.style.archetype ? ARCHETYPE[p.style.archetype] : null, px = p.width / 1920, n = shot.pops?.length ?? 0;
  const techniques = new Set([...(p.techniques ?? []), ...(shot.techniques ?? [])]);
  const preset = shot.camera ?? (shot.punch ? 'CRASH_ZOOM' : shot.move);
  const dutch = techniques.has('DUTCH') && p.style.archetype === 'KINETIC' ? (arch?.dutch ?? 7) * (index % 2 ? -1 : 1) : 0;
  return {W: p.width, H: p.height, fps: p.fps, frames: shot.frames, photo: {id: photo.id, width: photo.width, height: photo.height, sharpW: photo.sharpW}, view: shot.view,
    pops: (shot.pops ?? []).map(q => ({box: {x: q.x, y: q.y, w: q.w, h: q.h}, ctx: q.ctx, depth: popDepth(q, px) * tune.liftDepth, result: !!q.result || q.kind === 'CHART' || q.kind === 'COUNT', chart: q.kind === 'CHART' ? (q.path && q.path.length >= 4 && q.tip ? q.path : null) : undefined})),
    preset, mode: shot.scene === 'MACRO' ? 'MACRO' : shot.scene === 'SCROLL' ? 'SCROLL' : 'FLY', tune, safe: framingArea(p, shot, tune), loose: !n,
    intensity: (arch ? arch.intensity : p.style.camera === 'CALM' ? 0.55 : 0.82), perspective: arch?.perspective ?? 1, trajectory: p.style.trajectory ?? null, dutch,
    emerge: shot.emerge, toVoid: shot.toVoid, chase: shot.chase ? (shot.pops ?? []).findIndex(q => q.kind === 'CHART' && !!q.path && q.path.length >= 4 && !!q.tip) : null, rack: !!shot.rack || shot.camera === 'RACK_FOCUS', prev, continuity: tune.continuity,
    stagger: shot.chain ? Math.max(1, Math.round(tune.chainStagger * p.fps)) : undefined};
}
/** One rig per shot, in film order, with continuity between consecutive shots of the same screen. */
export function planRigs(p: FilmProps): Map<number, Rig> {
  const photos = new Map(p.photos.map(x => [x.id, x])), out = new Map<number, Rig>();
  let prev: RigEnd | null = null;
  p.items.forEach((item, i) => {
    if (item.kind !== 'SHOT') {prev = null; return;}
    const photo = photos.get(item.photoId); if (!photo) {prev = null; return;}
    const chase = item.chase && (item.pops ?? []).findIndex(q => q.kind === 'CHART' && !!q.path && q.path.length >= 4 && !!q.tip) < 0 ? {...item, chase: false} : item;
    const rig = makeRig(rigInput(p, chase, photo, i, prev && prev.photoId === item.photoId && item.tin !== 'SMASH_CUT' && !item.fresh ? prev : null));
    out.set(i, rig); prev = rig.end;
  });
  return out;
}
