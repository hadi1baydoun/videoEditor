/**
 * Re-making only the requested seconds of a video, for videos with no saved plan:
 * - each range is snapped to the original's own scene cuts when they are close (so the new part starts and ends where a scene
 *   did) and keeps the original's kind of transition at both ends (a hard cut, or a dissolve of the same length);
 * - ONE Director call plans every requested part from the original's frames (look, captions, camera) and the source pictures,
 *   in a small fixed vocabulary (one crop centred, crops side by side, a camera move over a picture, words), matching the
 *   original look; a part it cannot make is reported with its own reason;
 * - each part is drawn by the film engine and laid over the original at exactly its seconds: the original footage and sound
 *   stay everywhere else. Nothing else of the video is made again.
 */
import {join} from 'node:path';
import {z} from 'zod';
import {Store} from '../../packages/core/store.js';
import {probe, run, tools} from '../../packages/core/media.js';
import {MOVES, type Aspect, type FilmItem} from '../../packages/photofilm/types.js';
import {askJson, assetPath, type Photo} from './photo-film-store.js';
import {rangeText, type RevisionRange} from './revision.js';
import type {RebuiltPlan, VideoScene} from './video-scenes.js';

export interface SnappedPart {n: number; text: string; asked: RevisionRange; from: number; to: number; fadeIn: number; fadeOut: number; scenes: VideoScene[]; neighbours: VideoScene[]}
/** A requested range on the original's own cuts (within 0.6 s), with the original's transitions at both ends. */
export function snapPart(plan: RebuiltPlan, n: number, text: string, r: RevisionRange): SnappedPart | null {
  const s = plan.scenes, firstI = s.findIndex(x => x.to > r.from + 0.01), lastI = s.length - 1 - [...s].reverse().findIndex(x => x.from < r.to - 0.01);
  if (firstI < 0 || lastI < firstI || lastI >= s.length) return null;
  const first = s[firstI], last = s[lastI], next = s[lastI + 1];
  const from = r.from - first.from <= 0.6 ? first.from : r.from, to = last.to - r.to <= 0.6 ? last.to : Math.min(r.to, plan.seconds);
  const fadeIn = from === first.from ? first.cutIn === 'FADE' ? Math.min(1, first.fade) : 0 : 0.25, fadeOut = to === last.to ? next?.cutIn === 'FADE' ? Math.min(1, next.fade) : 0 : 0.25;
  return {n, text, asked: r, from, to, fadeIn, fadeOut, scenes: s.slice(firstI, lastI + 1), neighbours: [s[firstI - 1], next].filter((x): x is VideoScene => !!x)};
}

const Box = z.object({x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0.02).max(1), h: z.number().min(0.02).max(1)}).strict();
const Beat = z.object({kind: z.enum(['FOCUS', 'SPLIT', 'SHOT', 'TYPE']), seconds: z.number().min(0.3).max(30), transitionIn: z.enum(['CUT', 'FADE', 'SLIDE', 'WHIP', 'GLIDE', 'DIP']).nullable(),
  layers: z.array(z.object({picture: z.number().int().min(1), box: Box}).strict()).max(4), caption: z.string().max(90).nullable(), lines: z.array(z.string().max(70)).max(3), move: z.enum(MOVES).nullable()}).strict();
const Part = z.object({n: z.number().int(), possible: z.boolean(), reason: z.string().max(400), background: z.string().regex(/^#[0-9a-fA-F]{6}$/), accent: z.string().regex(/^#[0-9a-fA-F]{6}$/), beats: z.array(Beat).max(10), done: z.string().max(300)}).strict();
const SegmentSchema = z.object({parts: z.array(Part).max(12)}).strict();
type PartPlan = z.infer<typeof Part>;
const SYSTEM = `You re-make short parts of an existing video. Only the parts listed change; the rest of the video is kept as it is and is not yours to change.
For each part, write the beats that replace exactly that part, so it does what the owner asked (their words, binding) and otherwise looks like the original around it:
- the same caption words (unless the owner asked to change them), the same case and the same caption place;
- "background" = the original part's background colour (from its frames), "accent" = its highlight colour; the same darkness and grade;
- the same camera feel as the original scenes (the given camera moves), the same pace.
Beat kinds (boxes are fractions of a source picture: x, y, w, h):
- FOCUS: ONE crop (layers[0]) shown centred and fully visible — e.g. one card at a time;
- SPLIT: 2-3 crops side by side on one line, at the same angle and height, with clear space between — e.g. boxes that form a chain;
- SHOT: the camera moves (move) over one picture region (layers[0].box = the region seen);
- TYPE: full-screen words (lines, at most 9 words in total).
Use only the source pictures given (their numbers) and crops of them; crop tightly around the element asked about (a card, a box, a number) with a small margin, never cutting text.
"seconds" of all beats of a part add up to the part's seconds exactly. transitionIn: how the beat starts (the first beat: null — the splice keeps the original transition).
Set possible=false only when the pictures do not contain what the part needs; then "reason" says exactly what is missing. "done" says in one plain sentence what the new part does.`;

/** One Director call for every part: the plan of each, or why it cannot be made. */
export async function planParts(store: Store, projectId: string, consentId: string, plan: RebuiltPlan, parts: SnappedPart[], pictures: Photo[], signal?: AbortSignal): Promise<Map<number, PartPlan>> {
  const images: Array<{id: string; sha256: string; path: string}> = [], order: Array<{image: number; shows: string}> = [];
  const add = async (assetId: string, shows: string) => {if (images.length >= 26) return; const a = store.asset(assetId); images.push({id: a.id, sha256: a.sha256, path: await assetPath(store, assetId)}); order.push({image: images.length, shows});};
  // The source pictures first (at most 10), then each part's frames (its own scenes, then one frame of each neighbour).
  for (const [i, p] of pictures.slice(0, 10).entries()) await add(p.assetId, `source picture ${i + 1}: ${p.name}`);
  for (const p of parts) for (const s of [...p.scenes, ...p.neighbours]) {const r = s.read; if (!r) continue; const inPart = p.scenes.includes(s);
    for (const [k, id] of r.frames.entries()) if (inPart ? true : k === 1) await add(id, `part ${p.n}: ${inPart ? 'original' : 'neighbouring'} scene ${s.n} at ${r.seconds[k].toFixed(1)} s`);}
  const sceneData = (s: VideoScene) => ({scene: s.n, from: s.from, to: s.to, cutIn: s.cutIn, caption: s.read?.caption ?? null, captionPlace: s.read?.captionPlace ?? null, upperCase: s.read?.upper ?? null, background: s.read?.bg ?? null, brightness: s.read?.luma ?? null, cameraMove: s.read?.move ?? null,
    picture: s.read?.picture ? pictures.findIndex(p => p.id === s.read!.picture!.photoId) + 1 || null : null});
  const got = await askJson(store, projectId, {schema: SegmentSchema, system: SYSTEM, tag: 'revision-parts', consentId, images, timeoutMs: 900_000,
    request: {kind: 'VIDEO_PART_REMAKE', parts: parts.map(p => ({n: p.n, ownerWords: p.text, seconds: Math.round((p.to - p.from) * 100) / 100, at: rangeText({from: p.from, to: p.to}), scenes: p.scenes.map(sceneData), around: p.neighbours.map(sceneData)})),
      video: {width: plan.width, height: plan.height, seconds: plan.seconds}, imagesInOrder: order},
    data: {pictures: pictures.slice(0, 10).map((p, i) => ({picture: i + 1, name: p.name, width: p.width, height: p.height}))}}, signal);
  return new Map(got.data.parts.map(p => [p.n, p]));
}

/** A part's beats as film scenes (photo ids, crops, captions), fitted to the part's exact length. */
export function partScenes(p: PartPlan, part: SnappedPart, pictures: Photo[], fps: number): {scenes: FilmItem[]; problem: string | null} {
  const total = Math.max(1, Math.round((part.to - part.from) * fps)), sum = p.beats.reduce((n, b) => n + b.seconds, 0) || 1, scenes: FilmItem[] = [];
  let left = total;
  for (const [i, b] of p.beats.entries()) {
    const frames = i === p.beats.length - 1 ? Math.max(2, left) : Math.max(2, Math.round(b.seconds / sum * total)); left -= frames;
    const layers = b.layers.map(l => ({photoId: pictures[l.picture - 1]?.id, box: {x: Math.min(l.box.x, 0.98), y: Math.min(l.box.y, 0.98), w: Math.min(l.box.w, 1 - Math.min(l.box.x, 0.98)), h: Math.min(l.box.h, 1 - Math.min(l.box.y, 0.98))}})).filter((l): l is {photoId: string; box: {x: number; y: number; w: number; h: number}} => !!l.photoId);
    const base = {id: `r${part.n}-${i + 1}`, from: 0, frames, ...(i && b.transitionIn ? {tin: b.transitionIn} : {})};
    if (b.kind === 'TYPE') {if (!b.lines.length) return {scenes: [], problem: `beat ${i + 1} has no words`}; scenes.push({...base, kind: 'TYPE', lines: b.lines, key: null, textStyle: 'ARRIVE'} as FilmItem); continue;}
    if (!layers.length) return {scenes: [], problem: `beat ${i + 1} names no source picture`};
    if (b.kind === 'SHOT') scenes.push({...base, kind: 'SHOT', photoId: layers[0].photoId, move: b.move ?? 'DRIFT', caption: b.caption, view: layers[0].box, pops: []} as FilmItem);
    else scenes.push({...base, kind: 'STACK', mode: 'SPLIT', layers: b.kind === 'FOCUS' ? layers.slice(0, 1) : layers.slice(0, 3), caption: b.caption} as FilmItem);
  }
  return {scenes, problem: scenes.length ? null : 'no beats'};
}
export const aspectOf = (w: number, h: number): Aspect => {const r = w / h; return r > 1.4 ? '16:9' : r < 0.65 ? '9:16' : r < 0.9 ? '4:5' : '1:1';};

/**
 * The parts laid over the original at their exact seconds (each stretched to its length, scaled to the original's size and
 * frame rate, faded in / out where the original had a dissolve); the original sound is kept as it is.
 */
export async function spliceParts(input: string, parts: Array<{file: string; from: number; to: number; fadeIn: number; fadeOut: number}>, size: {width: number; height: number; fps: number}, out: string, signal?: AbortSignal) {
  const t = await tools(), args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', input], chains: string[] = [];
  let last = '0:v';
  for (const [i, p] of parts.entries()) {
    args.push('-i', p.file);
    const got = (await probe(p.file, signal)).durationUs / 1e6, len = p.to - p.from, k = len / Math.max(0.05, got);
    const fades = [p.fadeIn > 0 ? `fade=t=in:st=${p.from.toFixed(3)}:d=${p.fadeIn.toFixed(3)}:alpha=1` : '', p.fadeOut > 0 ? `fade=t=out:st=${(p.to - p.fadeOut).toFixed(3)}:d=${p.fadeOut.toFixed(3)}:alpha=1` : ''].filter(Boolean);
    chains.push(`[${i + 1}:v]scale=${size.width}:${size.height}:flags=lanczos,setsar=1,setpts=(PTS-STARTPTS)*${k.toFixed(6)},fps=${size.fps.toFixed(3)},setpts=PTS+${p.from.toFixed(3)}/TB,format=yuva420p${fades.length ? `,${fades.join(',')}` : ''}[s${i}]`);
    chains.push(`[${last}][s${i}]overlay=eof_action=pass:enable='between(t,${p.from.toFixed(3)},${p.to.toFixed(3)})'[b${i}]`);
    last = `b${i}`;
  }
  args.push('-filter_complex', chains.join(';'), '-map', `[${last}]`, '-map', '0:a?', '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', out);
  await run(t.ffmpeg, args, {signal, timeoutMs: 60 * 60_000});
}
export const partsDir = (root: string, id: string) => join(root, 'cache', `revision-${id}`);
