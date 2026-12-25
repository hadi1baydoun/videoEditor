import {randomUUID} from 'node:crypto';
import {mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import type {Store} from '../../packages/core/store.js';
import {commitFile, contained, run, tools} from '../../packages/core/media.js';
import type {FilmProps} from '../../packages/photofilm/types.js';
import {askJson, type FilmQuality} from './photo-film-store.js';

/**
 * After the render, the Director looks at a contact sheet of the finished film
 * together with the Round 5 measurements and scores it with a professional rubric — brightness, sharpness, highlight accuracy,
 * motion, story clarity, copy energy, cohesion between sources and variety against the other versions (0-10 each). The
 * measured dimensions are also scored on this PC (they count even without the Director). Any score below the bar → one
 * automatic fix pass (swap a weak segment for a better one or a still, re-snap highlights, re-grade, re-time cuts, brighten,
 * sharpen, add motion, rewrite a weak caption); the scores are then shown under the film.
 */
export const STUDIO_DIMS = ['brightness', 'sharpness', 'highlightAccuracy', 'motion', 'storyClarity', 'copyEnergy', 'cohesion', 'variety'] as const;
export type StudioDim = typeof STUDIO_DIMS[number];
export const STUDIO_BAR = 7;
export const STUDIO_ACTIONS = ['BRIGHTEN', 'SHARPEN', 'SWAP_SEGMENT', 'USE_STILL', 'RESNAP', 'REGRADE', 'RETIME', 'RECAPTION', 'ADD_MOTION'] as const;
export type StudioAction = typeof STUDIO_ACTIONS[number];
const score = z.number().min(0).max(10);
export const StudioSchema = z.object({
  scores: z.object(Object.fromEntries(STUDIO_DIMS.map(d => [d, score])) as Record<StudioDim, typeof score>).strict(),
  verdict: z.enum(['SHIP', 'FIX']),
  fixes: z.array(z.object({dimension: z.enum(STUDIO_DIMS), scene: z.number().int().min(0).max(80), action: z.enum(STUDIO_ACTIONS), caption: z.string().trim().max(64).nullable(), why: z.string().trim().max(160)}).strict()).max(8),
  note: z.string().trim().max(300),
}).strict();
export type StudioAnswer = z.infer<typeof StudioSchema>;
export interface StudioFix {dimension: StudioDim; scene: number; action: StudioAction; caption: string | null; why: string}
export interface StudioReview {bar: number; scores: Record<StudioDim, number>; measured: Partial<Record<StudioDim, number>>; director: Partial<Record<StudioDim, number>> | null; by: string | null;
  verdict: 'SHIP' | 'FIX'; below: StudioDim[]; fixes: StudioFix[]; applied: string[]; note: string; pass: 'FIRST' | 'AFTER_FIX'; before?: Record<StudioDim, number> | null}
const STUDIO_RUBRIC = `You are the head of a top post-production studio deciding whether this film can ship. You get a contact sheet of the FINISHED film (frames in order, each stamped with its time) and the measured numbers of the file. Score each dimension 0-10 (7 = shippable at a top studio, 9-10 = award level):
- brightness: dark but clear — a deep navy / black stage with the key element bright and in strong contrast (measured on the hero: luma ≥ 150 and ≥ 50 above its surroundings), never murky or dim.
- sharpness: every text and number crisp (measured: largestCropUpscale ≤ 1.25, smallest hero text ≥ 2.2 % of the height).
- highlightAccuracy: every highlight sits exactly on its element's edges, one focus at a time, modern (no thick boxes, no offset outlines, no glow over text).
- motion: always alive (never still), smooth, motion matched across cuts.
- storyClarity: a viewer follows the logic on mute — hook, build, proof, payoff, title, call to action.
- copyEnergy: confident, short, memorable lines; no dead or generic copy.
- cohesion: stills, clips, type and graphics look made by ONE camera and ONE designer (same grade, frame, typography, music).
- variety: clearly different from the other versions listed (style family, opening, track, transitions).
verdict SHIP when every score is ≥ 7, else FIX. fixes: at most 8, for the dimensions below 7 — scene = the scene number on the contact sheet's scene list (0 = whole film), action one of ${STUDIO_ACTIONS.join(', ')} (SWAP_SEGMENT / USE_STILL for a weak video segment, RESNAP for a misplaced highlight, REGRADE for a scene that does not match the others, RETIME for pacing, RECAPTION with "caption" = the new line (never for the owner's own lines), BRIGHTEN, SHARPEN, ADD_MOTION). note: one sentence. Use no tools. Return only the JSON object.`;

/** A 4×4 contact sheet of the finished film (16 frames across its length, each with its time). */
async function contactSheet(store: Store, file: string, seconds: number, consentId: string) {
  const t = await tools(), work = join(store.root, 'staging', `sheet-${randomUUID()}`); await contained(store.root, join(store.root, 'staging')); await mkdir(work, {recursive: true});
  try {
    const out = join(work, 'sheet.png');
    await run(t.ffmpeg, ['-v', 'error', '-i', file, '-vf', `fps=${(16 / Math.max(1, seconds)).toFixed(5)},scale=480:-2,drawtext=fontfile='C\\:/Windows/Fonts/arialbd.ttf':text='%{pts\\:flt}s':x=6:y=6:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=3,tile=4x4:padding=4:color=black`, '-frames:v', '1', '-y', out]);
    const a = await commitFile(store, out, 'image/png', {kind: 'PHOTO_FILM_STUDIO_SHEET', consentId}); return {id: a.id, sha256: a.sha256, path: a.path};
  } finally {await rm(work, {recursive: true, force: true}).catch(() => {});}
}
const c10 = (v: number) => Math.round(Math.max(0, Math.min(10, v)) * 10) / 10;
/** The dimensions measured on this PC (from the Round 5 measures of the finished file, the highlight checks and the variety). */
export function measuredScores(q: FilmQuality | null, o: {similarity: number | null; highlightsDropped: number; highlights: number}): Partial<Record<StudioDim, number>> {
  const out: Partial<Record<StudioDim, number>> = {};
  if (q) {
    // The hero's light and contrast decide when heroes were measured; the frame average otherwise.
    if (q.heroLuma != null) out.brightness = c10(7 + Math.min(3, ((q.heroContrast ?? 30) - 30) / 10) - Math.max(0, (30 - (q.heroContrast ?? 30)) / 6) - 1.5 * (q.heroDarker?.length ?? 0)); // The hero against its own screenshot and the plane
    else if (q.averageLuma != null) out.brightness = c10((q.averageLuma - 30) / 6 - 2 * (q.dimWindows?.length ?? 0) - 2 * (q.heroDarker?.length ?? 0));
    out.sharpness = c10(10 - Math.max(0, ((q.maxUpscale ?? 1) - 1.25) * 20) - (q.smallestText != null && q.smallestText < 0.022 ? 3 : 0));
    out.motion = c10(10 - q.stillSeconds * 2 - q.frozen.length * 2 - q.darkWindows.length);
    const lit = (q.sceneLuma ?? []).filter((v): v is number => v != null);
    if (lit.length >= 3) {const mean = lit.reduce((a, v) => a + v, 0) / lit.length, sd = Math.sqrt(lit.reduce((a, v) => a + (v - mean) ** 2, 0) / lit.length); out.cohesion = c10(10 - Math.max(0, sd - 12) / 6);}
  }
  if (o.similarity != null) out.variety = c10(10 - Math.max(0, o.similarity - 0.2) * 14);
  if (o.highlights) out.highlightAccuracy = c10(10 - o.highlightsDropped / o.highlights * 10);
  return out;
}
/** The gate: the Director's rubric on the contact sheet (with consent) combined with the measured scores. */
export async function studioReview(store: Store, o: {projectId: string; file: string; props: FilmProps; quality: FilmQuality | null; consentId: string | null; others: string[]; family: string | null; treatment: unknown;
  similarity: number | null; highlightsDropped: number; highlights: number; pass: 'FIRST' | 'AFTER_FIX'; signal?: AbortSignal;
  /** The first gate's answer, reused after a fix that changed only measured things (no second Director call). */ reuse?: StudioReview | null}): Promise<StudioReview> {
  const measured = measuredScores(o.quality, o), seconds = o.props.frames / o.props.fps;
  let answer: StudioAnswer | null = null, by: string | null = null, note = '';
  if (o.reuse?.director) {
    // After a fix of measured dimensions only, the measures are taken again and the Director's earlier judgement of
    // story, copy and look stands — showing it the same film again cost a call and changed nothing.
    answer = {scores: {...Object.fromEntries(STUDIO_DIMS.map(d => [d, 7])), ...o.reuse.director} as StudioAnswer['scores'], verdict: o.reuse.verdict, fixes: [], note: o.reuse.note}; by = o.reuse.by;
    note = `Re-measured on this PC after the fix; the Director's judgement of story, copy and look is from the first check. ${o.reuse.note}`.slice(0, 300);
  } else if (o.consentId) {
    try {
      const sheet = await contactSheet(store, o.file, seconds, o.consentId);
      const got = await askJson(store, o.projectId, {schema: StudioSchema, system: STUDIO_RUBRIC, tag: `studio-${o.pass === 'FIRST' ? 1 : 2}`, consentId: o.consentId, images: [sheet],
        request: {kind: 'PHOTO_FILM_STUDIO_GATE', measuredLocally: {dimensions: Object.keys(measured), rule: 'these dimensions are scored on this PC from the measurements (request.measuredScores) and repaired by code; your scores for them are not used — give fixes only for the other dimensions'}, seconds: Math.round(seconds * 10) / 10, styleFamily: o.family, treatment: o.treatment, otherVersions: o.others.slice(0, 6), measuredScores: measured, measures: o.quality ? {averageLuma: o.quality.averageLuma, dimWindows: o.quality.dimWindows, largestCropUpscale: o.quality.maxUpscale, smallestHeroText: o.quality.smallestText, stillSeconds: o.quality.stillSeconds, averageShot: o.quality.averageShot, energyRise: o.quality.energyRise, ownerLines: o.quality.ownerLines, sceneLuma: o.quality.sceneLuma} : null,
          scenes: o.props.items.map((it, i) => ({scene: i + 1, id: it.id ?? null, kind: it.kind, from: Math.round(it.from / o.props.fps * 10) / 10, to: Math.round((it.from + it.frames) / o.props.fps * 10) / 10, caption: 'caption' in it ? (it as {caption?: string | null}).caption ?? null : it.kind === 'TYPE' ? it.lines.join(' / ') : null}))}, data: {}}, o.signal);
      answer = got.data; by = got.by; note = got.data.note;
    } catch (error) {if (o.signal?.aborted) throw error; note = `The Director's studio review could not run (${error instanceof Error ? error.message.slice(0, 120) : 'unknown'}); the measured scores decide.`;}
  } else note = 'Scored on this PC from the measurements (showing the film to the Director needs your consent).';
  // A measured dimension is decided by its measure alone (the Director judges what the measures cannot).
  const scores = Object.fromEntries(STUDIO_DIMS.map(d => {const a = answer?.scores[d], m = measured[d]; return [d, c10(m ?? a ?? 7)];})) as Record<StudioDim, number>;
  const below = STUDIO_DIMS.filter(d => scores[d] < STUDIO_BAR);
  return {bar: STUDIO_BAR, scores, measured, director: answer ? {...answer.scores} : null, by, verdict: below.length ? 'FIX' : 'SHIP', below, fixes: (answer?.fixes ?? []).filter(f => below.includes(f.dimension)), applied: [], note, pass: o.pass};
}
