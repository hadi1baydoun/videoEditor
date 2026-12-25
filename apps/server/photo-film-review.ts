import {spawn} from 'node:child_process';
import {mkdir, readdir, rename} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import type {Store} from '../../packages/core/store.js';
import {commitFile, run, tools} from '../../packages/core/media.js';
import {serveRenderAssets} from '../../packages/core/render-server.js';
import {resolveTune, type FilmTune} from '../../packages/photofilm/catalog.js';
import {readingSeconds} from '../../packages/photofilm/rules.js';
import type {MotionIssue} from '../../packages/photofilm/motion.js';
import type {Rig} from '../../packages/photofilm/rig.js';
import {defaultIn, transitionFrames} from '../../packages/photofilm/transitions.js';
import type {FilmItem, FilmProps} from '../../packages/photofilm/types.js';
import {patchSchema} from './photo-film-plan.js';
import type {StoryProfile} from './photo-film-story.js';
import {filmAudio, postGradeFilter} from './photo-film-render.js';
import {readingDeficits} from './photo-film-selfcheck.js';
import type {FilmQuality} from './photo-film-store.js';
import type {FilmBrief} from './photo-film-media.js';

/**
 * The quality review loop. Before a version is called ready:
 * 1. A moving review preview is rendered — the film at 6 frames per second, small, WITH its music and sound — and kept as a
 *    video the owner can watch.
 * 2. Local checks measure what can be measured: the combined motion guard, reading time of every caption and type line,
 *    black frames, silences and loudness of the sound, cuts against the music's strong beats, the brief's required content
 *    and target length.
 * 3. The Director (with the owner's consent) sees the preview as per-scene strips of frames in time order with the camera
 *    curves, plus the sound graph with cuts, beats and silences, and the local faults; it lists faults by scene id and
 *    returns a targeted patch for them (never touching the locked or untouched scenes).
 * 4. The patch is applied, the film rebuilt and the preview rendered and checked AGAIN; only a version whose last check has
 *    no major fault is "reviewed and passed" — otherwise it is ready with its remaining faults listed, never hidden.
 * Then every version gets a quality score (local measures, and with several versions the Director's comparative ranking),
 * so the best one is recommended — different is not the same as better.
 * What the PC measures (brightness, reading time, hero
 * size, stillness, losses in frame, logo / end card, music build, camera peak, sharpness) is repaired by code and re-measured
 * here — never asked of the Director, which judges only story, copy and creativity, and from round 2 sees only the scenes that
 * changed. A round that repeats the previous round's faults, or does not raise the score, ends the loop (the best round is
 * kept); a fault seen twice and still there is listed under the film as "could not fix: <reason>".
 */
export interface ReviewFault {scene: number | null; id: string | null; kind: string; severity: 'MAJOR' | 'MINOR'; problem: string; source: 'LOCAL' | 'DIRECTOR'}
export interface Unfixed {scene: number | null; id: string | null; kind: string; problem: string; reason: string}
export interface ReviewReport {status: 'PASSED' | 'ISSUES' | 'NOT_REVIEWED'; rounds: number; faults: ReviewFault[]; fixed: string[]; director: string | null; note: string; previewAssetId: string | null; sheetIds: string[];
  /** Faults reported in two rounds and still there after their repair, with why ("could not fix: <reason>"). */ unfixed?: Unfixed[]}
export interface Preview {assetId: string; frames: Array<{frame: number; path: string}>; audio: string | null; seconds: number; envelope: number[]; silences: Array<[number, number]>; loudness: number | null; black: Array<[number, number]>}

/** A sound's loudness, 20 values per second (RMS of 8 kHz mono). */
export async function envelope(ffmpeg: string, path: string, startSeconds: number, seconds: number) {
  const pcm = await new Promise<Buffer>((done, fail) => {const child = spawn(ffmpeg, ['-v', 'error', '-ss', startSeconds.toFixed(3), '-i', path, '-t', seconds.toFixed(3), '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1'], {windowsHide: true}), parts: Buffer[] = []; child.stdout.on('data', c => parts.push(c)); child.on('error', fail); child.on('close', code => code === 0 ? done(Buffer.concat(parts)) : fail(new Error('decode')));});
  const hop = 400, out: number[] = []; for (let i = 0; i + hop * 2 <= pcm.length; i += hop * 2) {let s = 0; for (let j = 0; j < hop; j++) {const v = pcm.readInt16LE(i + j * 2) / 32768; s += v * v;} out.push(Math.sqrt(s / hop));}
  return out;
}
const pairsOf = (text: string, a: RegExp, b: RegExp): Array<[number, number]> => {const s = [...text.matchAll(a)].map(m => Number(m[1])), e = [...text.matchAll(b)].map(m => Number(m[1])); return s.map((x, i) => [x, e[i] ?? x] as [number, number]);};

/** Renders the moving review preview (6 fps, small, with the film's sound) and measures its pictures and sound. */
export async function renderPreview(store: Store, x: {serveUrl: string; inputProps: FilmProps; browserExecutable: string | null; chromiumOptions: Record<string, unknown>; work: string; tabs: number; signal?: AbortSignal; onProgress: (p: number) => void}): Promise<Preview> {
  const {renderFrames, selectComposition, makeCancelSignal} = await import('@remotion/renderer'), t = await tools(), p = x.inputProps, every = Math.max(1, Math.round(p.fps / 6));
  const dir = join(x.work, `preview-${Date.now()}`); await mkdir(dir, {recursive: true});
  const composition = await selectComposition({serveUrl: x.serveUrl, id: 'PhotoFilm', inputProps: p, browserExecutable: x.browserExecutable, chromiumOptions: x.chromiumOptions});
  const wanted = Array.from({length: Math.ceil(p.frames / every)}, (_, k) => k * every), cancel = makeCancelSignal(); x.signal?.addEventListener('abort', () => cancel.cancel(), {once: true});
  await renderFrames({serveUrl: x.serveUrl, composition, inputProps: p, frames: wanted, outputDir: dir, imageFormat: 'jpeg', jpegQuality: 80, scale: Math.min(1, 640 / p.width), concurrency: x.tabs, browserExecutable: x.browserExecutable, chromiumOptions: x.chromiumOptions, muted: true, cancelSignal: cancel.cancelSignal,
    onStart: () => {}, onFrameUpdate: done => x.onProgress(done / wanted.length), timeoutInMilliseconds: 180_000});
  // The frames in film order, renamed into one sequence for the video.
  const files = (await readdir(dir)).filter(f => /\.jpe?g$/i.test(f)).map(f => ({f, n: Number(/(\d+)\.\w+$/.exec(f)?.[1] ?? -1)})).filter(q => q.n >= 0).sort((a, b) => a.n - b.n);
  // Files are named by film frame (or, in some renderer versions, by their index among the rendered frames).
  const frames: Preview['frames'] = [], byIndex = files.length > 1 && files[files.length - 1].n < (wanted[wanted.length - 1] ?? 0) * 0.6;
  for (const [k, q] of files.entries()) {const to = join(dir, `seq-${String(k).padStart(5, '0')}.jpg`); await rename(join(dir, q.f), to); frames.push({frame: byIndex ? wanted[k] ?? q.n : q.n, path: to});}
  // The whole-film grade (postGain / postBlack) is applied after the render — the preview gets it too, so the
  // brightness measured here is the brightness of the finished film.
  const post = postGradeFilter(p.tune as Record<string, unknown> | undefined);
  const audio = p.music || p.sfx?.length ? await filmAudio({store, serveUrl: x.serveUrl, composition, inputProps: p, browserExecutable: x.browserExecutable, signal: x.signal}) : null, out = join(dir, 'preview.mp4'), seconds = p.frames / p.fps;
  await run(t.ffmpeg, ['-v', 'error', '-framerate', String(p.fps / every), '-i', join(dir, 'seq-%05d.jpg'), ...(audio ? ['-i', audio] : []), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-vf', `${post ? `${post},` : ''}scale=trunc(iw/2)*2:trunc(ih/2)*2`, '-crf', '26', '-preset', 'veryfast', ...(audio ? ['-c:a', 'aac', '-b:a', '128k', '-shortest'] : []), '-movflags', '+faststart', '-y', out], {signal: x.signal, timeoutMs: 600_000});
  // Measured before it is committed (committing moves the file into the asset store).
  const measured = await measure(out, audio, seconds, x.signal), asset = await commitFile(store, out, 'video/mp4', {kind: 'PHOTO_FILM_REVIEW_PREVIEW', frames: p.frames, fps: p.fps});
  return {assetId: asset.id, frames, audio, seconds, ...measured};
}
/** What a film's pictures and sound measure: black stretches, loudness, silences and the loudness curve (review and final checks). */
export async function measure(video: string, audio: string | null, seconds: number, signal?: AbortSignal) {
  const t = await tools();
  const black = pairsOf((await run(t.ffmpeg, ['-v', 'info', '-hide_banner', '-i', video, '-vf', 'blackdetect=d=0.4:pix_th=0.03:pic_th=0.98', '-an', '-f', 'null', '-'], {signal, timeoutMs: 600_000})).stderr, /black_start:([\d.]+)/g, /black_end:([\d.]+)/g);
  let loudness: number | null = null, silences: Array<[number, number]> = [], env: number[] = [];
  if (audio) {
    const r = (await run(t.ffmpeg, ['-v', 'info', '-hide_banner', '-i', audio, '-af', 'ebur128=framelog=quiet,silencedetect=noise=-45dB:d=1.2', '-f', 'null', '-'], {signal, timeoutMs: 300_000})).stderr;
    const m = /I:\s+(-?[\d.]+) LUFS/.exec(r.slice(r.lastIndexOf('Summary'))); loudness = m ? Number(m[1]) : null;
    silences = pairsOf(r, /silence_start: (-?[\d.]+)/g, /silence_end: ([\d.]+)/g).map(([a, b]) => [Math.max(0, a), Math.min(seconds, b)] as [number, number]);
    const e = await envelope(t.ffmpeg, audio, 0, seconds), max = Math.max(1e-4, ...e); env = e.filter((_, k) => k % 2 === 0).map(v => Math.round(v / max * 100) / 100);
  }
  return {black, loudness, silences, envelope: env};
}

const wordsIn = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;
const sceneAt = (p: FilmProps, frame: number) => {let best = -1; p.items.forEach((it, i) => {if (it.from <= frame && frame < it.from + it.frames) best = i;}); return best;};
/** What the film shows in words (captions, type, cards, numbers and what each shown picture holds), for the brief's coverage. */
function filmText(p: FilmProps, pictureText: (photoId: string) => string) {
  const parts: string[] = [];
  for (const it of p.items) {
    if ('caption' in it && it.caption) parts.push(it.caption);
    if (it.kind === 'TYPE') parts.push(...it.lines); if (it.kind === 'CARD') parts.push(it.text, it.sub ?? ''); if (it.kind === 'NUMBER') parts.push(it.value, it.label ?? '');
    if (it.kind === 'SHOT' || it.kind === 'NUMBER' || it.kind === 'WIDGET') parts.push(pictureText(it.photoId));
    if (it.kind === 'STACK') for (const l of it.layers) parts.push(pictureText(l.photoId));
    if (it.kind === 'MORPH') parts.push(pictureText(it.a.photoId), pictureText(it.b.photoId));
  }
  return parts.join(' ').toLowerCase();
}
/** The pictures a film shows (shots, numbers, widgets, stacks, morphs, tunnels). */
/** A logo or an end card is a part of the film, not words on screen — checked on the film's structure. */
const LOGO_WORD = /\blogos?\b/i, END_WORD = /\b(end|closing|final|ending)[\s-]*(card|screen|frame|slate)s?\b|\boutro\b/i;
export const isStructural = (r: string) => LOGO_WORD.test(r) || END_WORD.test(r);
export const wantsLogo = (r: string) => LOGO_WORD.test(r);
function structuralMissing(p: FilmProps, r: string) {
  const last = p.items[p.items.length - 1], logoOk = !LOGO_WORD.test(r) || p.items.some(it => it.kind === 'CARD' && !!it.logo), endOk = !END_WORD.test(r) || (last?.kind === 'CARD' && last.style !== 'INTRO');
  return !(logoOk && endOk);
}
const picturesShown = (p: FilmProps) => new Set(p.items.flatMap(it => it.kind === 'SHOT' || it.kind === 'NUMBER' || it.kind === 'WIDGET' ? [it.photoId] : it.kind === 'STACK' ? it.layers.map(l => l.photoId) : it.kind === 'MORPH' ? [it.a.photoId, it.b.photoId] : it.kind === 'BRIDGE' && it.photoId ? [it.photoId] : []));
/**
 * The brief's required items not visible in the film: "all the pictures" means every picture appears in a scene; any other
 * item needs ≥ 60 % of its words in what the film shows (its words, and what each shown picture holds).
 */
export function missingRequired(p: FilmProps, brief: FilmBrief | null, pictureText: (photoId: string) => string) {
  if (!brief?.required.length) return [];
  const text = filmText(p, pictureText), shown = picturesShown(p), everyPicture = p.photos.every(ph => shown.has(ph.id));
  return brief.required.filter(r => {
    if (/\b(all|every|each)\b.*\b(screens?|screenshots?|pictures?|photos?|images?|sources?)\b/i.test(r)) return !everyPicture;
    if (isStructural(r)) return structuralMissing(p, r);
    const w = r.toLowerCase().match(/\p{L}{3,}|\p{N}+/gu) ?? []; return w.length > 0 && w.filter(x => text.includes(x)).length / w.length < 0.6;});
}
/** Everything the review can measure on this PC, as faults by scene. */
export function localChecks(p: FilmProps, x: {issues: MotionIssue[]; preview: Preview; brief: FilmBrief | null; pictureText: (photoId: string) => string}): ReviewFault[] {
  const out: ReviewFault[] = [], fps = p.fps, tune = resolveTune(p.tune), label = (i: number) => ({scene: i + 1, id: p.items[i]?.id ?? null});
  for (const q of x.issues) out.push({...label(q.item), kind: `MOTION_${q.kind}`, severity: 'MAJOR', problem: `motion: ${q.kind.toLowerCase().replace(/_/g, ' ')} (${q.value.toFixed(4)})`, source: 'LOCAL'});
  // Reading time: a caption or a type line stays max(1.8 s, 0.3 s per word + 0.8 s) after the cuts and fades.
  p.items.forEach((it, i) => {
    const t = resolveTune(p.tune, it.tune), next = p.items[i + 1], tin = i ? transitionFrames(defaultIn(it, p.style), fps, t.transitionScale) : 0, tout = next ? transitionFrames(defaultIn(next, p.style), fps, t.transitionScale) : 0;
    const text = it.kind === 'TYPE' ? it.lines.join(' ') : 'caption' in it && it.caption ? it.caption : null; if (!text) return;
    const shown = (it.frames - tin - tout - Math.round((it.kind === 'TYPE' ? 0 : t.captionIn + t.captionOut) * fps)) / fps, need = readingSeconds(text);
    if (shown + 0.05 < need) out.push({...label(i), kind: 'TEXT_TOO_SHORT', severity: 'MAJOR', problem: `"${text}" is on screen ${shown.toFixed(1)} s; it needs ${need.toFixed(1)} s to be read`, source: 'LOCAL'});
  });
  for (const [a, b] of x.preview.black) out.push({...label(sceneAt(p, Math.round(a * fps))), kind: 'BLACK_FRAMES', severity: 'MAJOR', problem: `black picture from ${a.toFixed(1)} s to ${b.toFixed(1)} s`, source: 'LOCAL'});
  if (x.preview.audio) {
    const brk = p.musicBreak ? [p.musicBreak.at / fps - 0.3, (p.musicBreak.at + p.musicBreak.frames) / fps + 0.3] : null;
    for (const [a, b] of x.preview.silences) {if (brk && a >= brk[0] && b <= brk[1]) continue; if (b - a < 1.2 || a > x.preview.seconds - 1) continue; out.push({...label(sceneAt(p, Math.round(a * fps))), kind: 'SILENCE', severity: b - a > 3 ? 'MAJOR' : 'MINOR', problem: `the sound is silent from ${a.toFixed(1)} s to ${b.toFixed(1)} s`, source: 'LOCAL'});}
    if (x.preview.loudness !== null && x.preview.loudness < -32) out.push({scene: null, id: null, kind: 'QUIET_SOUND', severity: 'MAJOR', problem: `the music is nearly silent (${x.preview.loudness} LUFS before loudness normalisation)`, source: 'LOCAL'});
  } else if (p.music === null) out.push({scene: null, id: null, kind: 'NO_MUSIC', severity: 'MINOR', problem: 'the film has no music', source: 'LOCAL'});
  // Hard cuts against the music's strong beats.
  const beats = p.beats ?? [], cuts = p.items.slice(1).filter(it => !transitionFrames(defaultIn(it, p.style), fps, tune.transitionScale)).map(it => it.from);
  if (beats.length >= 4 && cuts.length >= 3) {const on = cuts.filter(c => beats.some(b => Math.abs(b - c) <= Math.round(0.12 * fps))).length; if (on / cuts.length < 0.4) out.push({scene: null, id: null, kind: 'OFF_BEAT', severity: 'MINOR', problem: `only ${on} of ${cuts.length} hard cuts land on a strong beat`, source: 'LOCAL'});}
  for (const r of missingRequired(p, x.brief, x.pictureText)) out.push({scene: null, id: null, kind: 'REQUIRED_MISSING', severity: 'MAJOR', problem: `required content not shown: ${r}`, source: 'LOCAL'});
  if (x.brief?.seconds) {const s = p.frames / fps, off = Math.abs(s - x.brief.seconds) / x.brief.seconds; if (off > 0.3) out.push({scene: null, id: null, kind: 'LENGTH', severity: 'MINOR', problem: `the film runs ${s.toFixed(0)} s; the brief asked for about ${x.brief.seconds} s`, source: 'LOCAL'});}
  return out;
}
/**
 * Local repairs that need no Director: every caption / type line shorter than its reading time gets the missing time plus a
 * margin. Round 9: the margin covers the beat snap of the assembly (a cut may land up to 0.4 s earlier on a strong beat) — with
 * the old 0.1 s the same line came back too short every round. Deficits are measured on the film as it is now (after a patch).
 */
export function localFixes(scenes: FilmItem[], props: FilmProps, planFps: number): {fixed: string[]; missed: string[]} {
  const fixed: string[] = [], missed: string[] = [];
  for (const d of readingDeficits(props)) {
    const id = props.items[d.index]?.id, it = id ? scenes.find(s => s.id === id) : undefined;
    if (!it) {missed.push(id ?? `#${d.index + 1}`); continue;}
    it.frames += Math.ceil((d.missing + 0.45) * planFps); fixed.push(`scene ${d.index + 1}: lengthened by ${(d.missing + 0.45).toFixed(1)} s so "${d.text.slice(0, 40)}" can be read`);
  }
  return {fixed, missed};
}

// ── Round 9: measured faults and their deterministic repairs ────────────────────────────────────────────────────────
/** The brightness a film must reach on average outside its text cards (the studio's bar 7 of its brightness score). */
export const BRIGHT_TARGET = 72; // The average frame must reach ≥ 70 / 255
/** The hero region's light and its contrast against the frame (0-255). */
const HERO_TARGET = 150, HERO_CONTRAST = 30;
/** A fault's identity across rounds (same kind on the same scene = the same fault). */
export const faultKey = (f: Pick<ReviewFault, 'kind' | 'id' | 'scene'>) => `${f.kind}@${f.id ?? f.scene ?? ''}`;
/** Everything the preview's measures (filmQuality) and the camera rigs show, as faults by scene — repaired on this PC. */
export function measuredFaults(p: FilmProps, q: FilmQuality | null, x: {rigs: Map<number, Rig>; losses: Array<{index: number; id: string | null; seconds: number; count: number}>}): ReviewFault[] {
  const out: ReviewFault[] = [], fps = p.fps, at = (sec: number) => {const i = sceneAt(p, Math.round(sec * fps)); return {scene: i >= 0 ? i + 1 : null, id: i >= 0 ? p.items[i].id ?? null : null};};
  const add = (where: {scene: number | null; id: string | null}, kind: string, severity: 'MAJOR' | 'MINOR', problem: string) => {if (!out.some(f => faultKey(f) === faultKey({kind, ...where}))) out.push({...where, kind, severity, problem, source: 'LOCAL'});};
  const span = (w: {from: number; to: number}) => `${w.from.toFixed(1)}-${w.to.toFixed(1)} s`;
  if (q) {
    // With heroes measured, the light is judged on the hero and its contrast — a deep navy stage is
    // the look, not a fault; the average frame brightness decides only when no hero was measured (and then only when muddy).
    // A hero is judged against its OWN screenshot (a dark UI card is dark by design): darker than the source is a
    // per-scene fault (HERO_DARKER below); the film-level fault is only a hero that does not stand out from the plane.
    if (q.heroLuma != null && (q.heroContrast ?? 99) < HERO_CONTRAST) add({scene: null, id: null}, 'DIM_FILM', (q.heroContrast ?? 99) < 15 ? 'MAJOR' : 'MINOR', `the hero does not stand out: contrast ${q.heroContrast ?? '?'} against the frame (target ≥ ${HERO_CONTRAST}; hero brightness ${q.heroLuma} / 255)`);
    else if (q.averageLuma != null && q.averageLuma > 0 && q.averageLuma < 45) add({scene: null, id: null}, 'DIM_FILM', 'MAJOR', `the film is muddy: average brightness ${q.averageLuma} / 255`);
    for (const w of q.dimWindows ?? []) add(at((w.from + w.to) / 2), 'DIM_SCENE', 'MAJOR', `too dark (brightness under 45) at ${span(w)}`);
    for (const w of q.emptyWindows ?? []) add(at((w.from + w.to) / 2), 'EMPTY_FRAME', 'MAJOR', `only background on screen at ${span(w)} (longer than 0.3 s)`);
    for (const h of q.heroDarker ?? []) {const n = Number(/scene (\d+)/.exec(h)?.[1] ?? 0), m = /hero (\d+) vs screenshot (\d+)/.exec(h); if (n) add({scene: n, id: p.items[n - 1]?.id ?? null}, 'HERO_DARKER', m && Number(m[1]) < Number(m[2]) * 0.8 ? 'MAJOR' : 'MINOR', `the hero is darker than the screenshot (${h.replace(/^scene \d+:\s*/, '')})`);}
    for (const w of q.darkWindows) add(at((w.from + w.to) / 2), 'NEAR_BLACK', 'MAJOR', `mostly black frame at ${span(w)}`);
    for (const w of [...q.stillWindows, ...q.frozen]) add(at((w.from + w.to) / 2), 'STILL', 'MAJOR', `the picture stands still at ${span(w)}`);
    if (q.maxUpscale != null && q.maxUpscale > 1.26) add({scene: null, id: null}, 'OVER_ZOOM', 'MAJOR', `a crop is enlarged ${q.maxUpscale}× (soft); the limit is 1.25×`);
    if (q.smallestText != null && q.smallestText < 0.022) add({scene: null, id: null}, 'HERO_TEXT_SMALL', 'MAJOR', `the smallest hero text is ${(q.smallestText * 100).toFixed(1)} % of the frame height (needs ≥ 2.2 %)`);
    for (const line of q.ownerLines.missing) add({scene: null, id: `line:${line.slice(0, 24)}`}, 'OWNER_LINE_MISSING', 'MAJOR', `your line "${line}" is not on screen word for word`);
    if (q.energyRise != null && q.energyRise < 6) add({scene: null, id: null}, 'MUSIC_BUILD', 'MINOR', `the music rises ${q.energyRise} dB into the drop (needs ≥ 6 dB)`);
  }
  for (const h of x.losses) add({scene: h.index + 1, id: h.id}, 'LOSS_IN_FRAME', 'MAJOR', `${h.count} losing figure${h.count > 1 ? 's' : ''} on screen from ${h.seconds} s`);
  for (const [i, rig] of x.rigs) {const it = p.items[i]; if (!it || rig.fast) continue; const max = resolveTune(p.tune, it.tune).maxCameraSpeed;
    if (rig.report.peakSpeed > max * 1.05) add({scene: i + 1, id: it.id ?? null}, 'CAMERA_PEAK', 'MINOR', `the camera peaks at ${rig.report.peakSpeed.toFixed(2)} frame widths / s (limit ${max})`);}
  return out;
}
const num = (v: unknown, d: number) => {const n = Number(v); return v != null && Number.isFinite(n) ? n : d;};
/**
 * The brightness repair. The whole film first: postGain (the post-render grade, re-renders nothing) is set so the
 * measured average reaches the target, postBlack lifts murky blacks; only when the gain is at its limit does the film's
 * exposure rise (that re-renders the screens). Dark windows / heroes darker than their screenshot raise their own scene.
 */
export function brightnessRepair(tune: FilmTune, scenes: FilmItem[], faults: ReviewFault[], q: FilmQuality | null): {tune: FilmTune; fixed: string[]; unfixable: Map<string, string>} {
  const next: FilmTune = {...tune}, fixed: string[] = [], unfixable = new Map<string, string>();
  const film = faults.find(f => f.kind === 'DIM_FILM'), heroLed = q?.heroLuma != null, luma = heroLed ? q!.heroLuma! * BRIGHT_TARGET / HERO_TARGET : q?.averageLuma ?? null;
  // A hero that does not stand out gets a
  // darker plane around it in every cut-out / focus scene (planeLight) and a little more of its own light (heroGain).
  // The plane is never darkened. A dim film is lifted by the whole-film grade (a post-pass: no part is drawn again);
  // a hero that does not stand out gets more of its own light only in the scenes measured dim (per-scene keys).
  if (film && heroLed && (q?.averageLuma ?? 0) >= BRIGHT_TARGET) {
    let n = 0;
    for (const f0 of faults.filter(q2 => q2.kind === 'DIM_SCENE')) {const s = f0.id ? scenes.find(q2 => q2.id === f0.id) : undefined; if (!s || s.kind !== 'SHOT') continue; const hg = num(s.tune?.heroGain, 1); if (hg >= 1.99) continue; s.tune = {...(s.tune ?? {}), heroGain: Math.min(2, Math.round(hg * 1.12 * 100) / 100)}; n++;}
    if (n) fixed.push(`the heroes of ${n} dim scene${n > 1 ? 's' : ''} carry more light (only those scenes re-render)`); else unfixable.set(faultKey(film), 'no dim scene to lift the hero in');
  }
  else if (film && (q?.averageLuma ?? luma) != null) {
    const lum = q?.averageLuma ?? luma!, gain = num(tune.postGain, 1), want = Math.min(1.6, gain * BRIGHT_TARGET / Math.max(10, lum) * 1.03);
    if (want > gain + 0.01) {next.postGain = Math.round(want * 1000) / 1000; fixed.push(`the whole film brightened (grade ×${gain.toFixed(2)} → ×${want.toFixed(2)}, no re-render)`);}
    else unfixable.set(faultKey(film), 'the whole-film grade is at its limit (×1.6): the darkness comes from the chosen look — pick a brighter colour grade in Tune');
    if ((q?.nearBlackAvg ?? 0) > 0.35 && num(tune.postBlack, 0) < 0.08) {next.postBlack = Math.min(0.08, num(tune.postBlack, 0) + 0.04); fixed.push('murky blacks lifted (black level +0.04)');}
  }
  for (const f of faults.filter(q2 => q2.kind === 'DIM_SCENE' || q2.kind === 'HERO_DARKER')) {
    const s = f.id ? scenes.find(q2 => q2.id === f.id) : undefined;
    if (!s) {unfixable.set(faultKey(f), 'it falls on a part of the film the plan does not hold as a scene (a card or a transition)'); continue;}
    // A hero darker than its screenshot gets exactly the light it misses (+12 %) as its OWN gain (scene key).
    const m = f.kind === 'HERO_DARKER' ? /hero (\d+) vs screenshot (\d+)/.exec(f.problem) : null;
    if (m) {const hg = num(s.tune?.heroGain, 1), want = Math.min(2, Math.round(hg * Math.max(1.08, Number(m[2]) / Math.max(1, Number(m[1])) * 1.12) * 100) / 100);
      if (want <= hg + 0.01) {unfixable.set(faultKey(f), `scene ${f.scene}: the hero is at its brightest (×2) already`); continue;}
      s.tune = {...(s.tune ?? {}), heroGain: want}; fixed.push(`scene ${f.scene}: the hero lifted to its screenshot's light (×${hg.toFixed(2)} → ×${want.toFixed(2)})`); continue;}
    const ex = num(s.tune?.exposure, 1);
    if (ex >= 1.39) {unfixable.set(faultKey(f), `scene ${f.scene} is at its brightest exposure (1.4) already`); continue;}
    s.tune = {...(s.tune ?? {}), exposure: Math.min(1.4, ex + 0.15), darkLift: Math.min(1.4, num(s.tune?.darkLift, 1.15) + 0.1), vignette: 0}; fixed.push(`scene ${f.scene}: brightened (exposure ${ex.toFixed(2)} → ${Math.min(1.4, ex + 0.15).toFixed(2)})`);
  }
  return {tune: next, fixed, unfixable};
}
/** A camera that peaks over its speed limit moves slower and zooms less in that scene (the rig is rebuilt from it). */
export function cameraRepair(scenes: FilmItem[], faults: ReviewFault[], filmTune: FilmTune): {fixed: string[]; unfixable: Map<string, string>} {
  const fixed: string[] = [], unfixable = new Map<string, string>();
  for (const f of faults.filter(q => q.kind === 'CAMERA_PEAK')) {
    const s = f.id ? scenes.find(q => q.id === f.id) : undefined, t = resolveTune(filmTune, s?.tune);
    if (!s) {unfixable.set(faultKey(f), 'the scene is not in the plan'); continue;}
    if (t.cameraSpeed <= 0.51 && t.zoomMax <= t.zoomFloor + 0.11) {unfixable.set(faultKey(f), `scene ${f.scene}'s camera is at its slowest and closest already — shorten its move in the scene editor`); continue;}
    s.tune = {...(s.tune ?? {}), cameraSpeed: Math.max(0.5, Math.round(t.cameraSpeed * 0.75 * 100) / 100), zoomMax: Math.max(t.zoomFloor + 0.1, Math.round(t.zoomMax * 0.88 * 100) / 100), pushAmount: Math.max(1, Math.round((t.pushAmount - 0.1) * 100) / 100)};
    fixed.push(`scene ${f.scene}: calmer camera (speed ×${t.cameraSpeed.toFixed(2)} → ×${Number(s.tune.cameraSpeed).toFixed(2)}, zoom ≤ ${Number(s.tune.zoomMax).toFixed(2)}×)`);
  }
  return {fixed, unfixable};
}
/** A music build under 6 dB: the build starts lower (musicFloor) by the dB it misses. */
export function musicBuildRepair(tune: FilmTune, faults: ReviewFault[], q: FilmQuality | null, buildOn: boolean): {tune: FilmTune; fixed: string[]; unfixable: Map<string, string>} {
  const f = faults.find(x => x.kind === 'MUSIC_BUILD'), unfixable = new Map<string, string>(); if (!f || q?.energyRise == null) return {tune, fixed: [], unfixable};
  if (!buildOn) {unfixable.set(faultKey(f), 'the music build is applied only with the trailer recipe on (Tune → Trailer recipe)'); return {tune, fixed: [], unfixable};}
  const floor = resolveTune(tune).musicFloor, want = Math.max(0.3, Math.round(floor * 10 ** ((q.energyRise - 6.5) / 20) * 100) / 100);
  if (want >= floor - 0.01) {unfixable.set(faultKey(f), 'the build already starts at its lowest level — the track has no rise at its drop; pick another track or section in the Music tab'); return {tune, fixed: [], unfixable};}
  return {tune: {...tune, musicFloor: want}, fixed: [`the music builds from a lower start (${Math.round(floor * 100)} % → ${Math.round(want * 100)} % of full) into the drop`], unfixable};
}
/** Words the Director may use for things the PC measures — such remarks are left to the measures. */
const MEASURED_TALK = /\b(too dark|dark(er)? (scenes?|frames?|pictures?|images?|screens?|film)|dim|murky|under-?exposed|brightness|exposure|too short to read|reading time|not enough time to read|too fast to read|over-?zoom(ed|s)?|zoom(s|ed)? (in )?too (far|much|close)|camera peak|upscal\w*|pixelat\w*|blurr?y|frozen|static frame|silen\w*|too quiet|loudness|off the beat|logo|end ?card|end screen|black frames?|text (is )?too small|small text|red figures?|losing figures?|music build)\b/i;
export const measurable = (problem: string) => MEASURED_TALK.test(problem);

// ── The Director's critique of the preview ──────────────────────────────────────────────────────────────────────────
// The Director judges only what the measures cannot (story, copy, creativity); everything measured is repaired and
// re-measured on this PC, so it is neither sent nor asked for (three rounds of "too dark" changed nothing and cost money).
export const CRITIC_RUBRIC = `REVIEW (this answer reviews a rendered preview and returns a targeted PATCH): the attached sheets were rendered on this PC from the moving preview of the plan in request.revise.plan. Each sheet shows scenes as strips of frames in time order, labelled with their scene id, with the camera's zoom curve; in round 1 the last sheet is the sound over the whole film. From round 2 on only the scenes that changed are attached (request.changedScenes) — judge those; the others were judged before.
MEASURED ON THIS PC (do not report, do not patch for them — request.measuredLocally lists them): brightness and exposure, black frames, reading time of every line, hero text size, sharpness / zoom enlargement, camera speed and pumping, stillness, losing figures in frame, the logo and the end card, the music build, silences, loudness, beat sync and the film's length. They are repaired and re-measured by code.
Judge strictly against the brief (request.brief) and this rubric, then list every fault by scene id (faults) and return the patch that fixes them (only the faulted scenes; request.revise.changeable lists what may change). verdict READY only when nothing important in the rubric is wrong. Rubric:
- the opening: weak, generic, a payoff or an empty state; the story does not read on mute; the order or logic of the story;
- the copy: dead, generic or repeated captions, a line that does not fit its picture, the wrong audience or tone;
- the creative choices: a scene type or camera idea that does not serve its picture, an element lit that is decorative, a cut-out with a wrong edge, scenes that do not feel like one film;
- the brief: a required item not shown (request.briefNotShown lists what the words on screen miss), a preserved item changed.
Keep the data rule: never invent words or numbers.`;
export const reviewSchema = (p: StoryProfile) => z.object({verdict: z.enum(['READY', 'FIX']), faults: z.array(z.object({id: z.string().trim().max(12), severity: z.enum(['MAJOR', 'MINOR']), problem: z.string().trim().max(200)}).strict()).max(16), patch: patchSchema(p)}).strict();

/** The review sheets from a preview: per-scene strips (6 frames in time order) with camera curves, and the sound graph. */
export async function reviewSheets(store: Store, x: {serveUrl: string; browserExecutable: string | null; chromiumOptions: Record<string, unknown>; work: string; props: FilmProps; rigs: Map<number, Rig>; preview: Preview; title: string; only?: Set<string> | null}) {
  const {renderStill, selectComposition} = await import('@remotion/renderer'), p = x.props, fps = p.fps, ids: string[] = [];
  const pick = (a: number, b: number, n: number) => {const inside = x.preview.frames.filter(q => q.frame >= a && q.frame < b); if (inside.length <= n) return inside; return Array.from({length: n}, (_, k) => inside[Math.round(k * (inside.length - 1) / (n - 1))]);};
  const strips = p.items.map((it, i) => ({it, i, frames: pick(it.from, it.from + it.frames, 6)})).filter(s => s.frames.length && (!x.only || x.only.has(s.it.id ?? '')));
  // From round 2 on only the changed scenes are sheeted (the sound is measured locally and not sent again).
  if (!strips.length) return [];
  const paths = [...new Set(strips.flatMap(s => s.frames.map(f => f.path)))];
  for (const path of paths) ids.push((await commitFile(store, path, 'image/jpeg', {kind: 'PHOTO_FILM_REVIEW_FRAME'})).id);
  const served = await serveRenderAssets(store, ids), url = (path: string) => served.urls[ids[paths.indexOf(path)]];
  const sheets: Array<{assetId: string; sha256: string; path: string}> = [];
  try {
    const name = (it: FilmItem) => it.kind === 'SHOT' ? (it.scene ?? 'FLY').toLowerCase() : it.kind === 'CARD' ? `${it.style.toLowerCase()} card` : it.kind.toLowerCase();
    const perSheet = 9, groups = Array.from({length: Math.ceil(strips.length / perSheet)}, (_, g) => strips.slice(g * perSheet, (g + 1) * perSheet));
    const inputs = groups.map((g, k) => ({title: x.only ? `${x.title} — changed scenes ${g.map(s => s.it.id ?? `#${s.i + 1}`).join(', ')} (frames in time order)` : `${x.title} — scenes ${k * perSheet + 1}-${k * perSheet + g.length} (frames in time order)`, width: 1600, height: 60 + g.length * 120, frames: [], audio: null,
      strips: g.map(s => {const rig = x.rigs.get(s.i); return {label: `${s.it.id ?? `#${s.i + 1}`} · ${name(s.it)} · ${(s.it.from / fps).toFixed(1)}-${((s.it.from + s.it.frames) / fps).toFixed(1)} s`, urls: s.frames.map(f => url(f.path)), scale: rig?.report.scale ?? [], direction: rig?.dir ?? 'FLAT', fixes: rig?.report.fixes ?? []};})}));
    if (!x.only) inputs.push({title: `${x.title} — the sound`, width: 1600, height: 260, frames: [], strips: [], audio: {seconds: x.preview.seconds, envelope: x.preview.envelope, cuts: p.items.slice(1).map(it => it.from / fps), beats: (p.beats ?? []).map(b => b / fps), silences: x.preview.silences}} as never);
    for (const [k, input] of inputs.entries()) {
      const output = join(x.work, `review-sheet-${Date.now()}-${k}.png`), comp = await selectComposition({serveUrl: x.serveUrl, id: 'ReviewSheet', inputProps: input, browserExecutable: x.browserExecutable, chromiumOptions: x.chromiumOptions});
      await renderStill({serveUrl: x.serveUrl, composition: comp, inputProps: input, frame: 0, output, imageFormat: 'png', browserExecutable: x.browserExecutable, chromiumOptions: x.chromiumOptions, overwrite: true, timeoutInMilliseconds: 120_000});
      const a = await commitFile(store, output, 'image/png', {kind: 'PHOTO_FILM_REVIEW_SHEET', sheet: k + 1}); sheets.push({assetId: a.id, sha256: a.sha256, path: a.path});
    }
  } finally {await served.close();}
  return sheets;
}

/** What a fault is about, shared by the review's measures and the self-check of the finished film. */
const FAMILY: Record<string, string> = {TEXT_TOO_SHORT: 'READING', CHECK_READING: 'READING', REQUIRED_MISSING: 'REQUIRED', CHECK_REQUIRED: 'REQUIRED', LENGTH: 'LENGTH', CHECK_LENGTH: 'LENGTH',
  DIM_FILM: 'BRIGHT', DIM_SCENE: 'BRIGHT', HERO_DARKER: 'BRIGHT', CHECK_BRIGHT: 'BRIGHT', NEAR_BLACK: 'DARK', CHECK_DARK: 'DARK', STILL: 'STILL', CHECK_STILL: 'STILL', OVER_ZOOM: 'SHARP', CHECK_SHARP: 'SHARP',
  HERO_TEXT_SMALL: 'TEXT_SIZE', CHECK_TEXT_SIZE: 'TEXT_SIZE', OWNER_LINE_MISSING: 'OWNER_LINES', CHECK_OWNER_LINES: 'OWNER_LINES', LOSS_IN_FRAME: 'LOSSES', CHECK_LOSSES: 'LOSSES', MUSIC_BUILD: 'BUILD', CHECK_BUILD: 'BUILD'};
export const familyOf = (kind: string) => FAMILY[kind] ?? kind;
/** The "could not fix" lines that still hold on the finished film (a fault the final self-check repaired leaves the list). */
export const stillUnfixed = (unfixed: Unfixed[] | undefined, final: ReviewFault[]) => (unfixed ?? []).filter(u => u.kind === 'DIRECTOR' || u.kind === 'CAMERA_PEAK' || final.some(f => familyOf(f.kind) === familyOf(u.kind)));

// ── Choosing the best version ───────────────────────────────────────────────────────────────────────────────────────
export interface Quality {score: number; parts: Record<string, number>; director?: {score: number; reason: string} | null}
/** A version's measured quality (0-100): faults left, motion, brief coverage and length, beat sync, music fit, sharpness. */
export function scoreVersion(x: {faults: ReviewFault[]; props: FilmProps; brief: FilmBrief | null; missing: number; musicScore: number | null; limited: number}): Quality {
  // One fault counts once — a self-check line that repeats a review measure of the same thing (CHECK_READING and
  // TEXT_TOO_SHORT, CHECK_REQUIRED and REQUIRED_MISSING …) was counted twice and drove the score to 0.
  const faults = x.faults.filter(f => !f.kind.startsWith('CHECK_') || !x.faults.some(o => !o.kind.startsWith('CHECK_') && familyOf(o.kind) === familyOf(f.kind)));
  const fps = x.props.fps, major = faults.filter(f => f.severity === 'MAJOR').length, minor = faults.length - major, parts: Record<string, number> = {};
  parts.faults = -(12 * major + 4 * minor);
  if (x.brief?.required.length) parts.coverage = Math.round(15 * (1 - x.missing / x.brief.required.length)) - 15;
  if (x.brief?.seconds) parts.length = -Math.round(Math.min(15, Math.abs(x.props.frames / fps - x.brief.seconds) / x.brief.seconds * 30));
  const beats = x.props.beats ?? [], cuts = x.props.items.slice(1).map(it => it.from);
  if (beats.length >= 4 && cuts.length) parts.beats = Math.round((cuts.filter(c => beats.some(b => Math.abs(b - c) <= Math.round(0.12 * fps))).length / cuts.length - 0.5) * 10);
  if (x.musicScore !== null) parts.music = Math.round(Math.max(-5, Math.min(5, x.musicScore * 5)));
  if (x.limited) parts.sharpness = -3 * x.limited;
  return {score: Math.max(0, Math.min(100, 100 + Object.values(parts).reduce((a, b) => a + b, 0))), parts};
}
export const RankSchema = z.object({ranking: z.array(z.object({version: z.number().int().min(1), score: z.number().min(0).max(100), reason: z.string().trim().max(200)}).strict()).min(1).max(5)}).strict();
export const RANK_INSTRUCTIONS = `You compare finished versions of one film for the owner. Each attached sheet shows one version's scenes as strips of frames in time order (request.versions says which sheet is which, with each version's measured score and remaining faults). Judge which version best serves the brief (request.brief): the clearest story that reads on mute, the strongest opening, readable text, premium motion and look, and the required content shown. Different is not better. Return a score 0-100 and one short reason for every version. Use no tools. Return only the JSON object.`;
