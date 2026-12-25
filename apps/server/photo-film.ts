import type {FastifyInstance} from 'fastify';
import {randomUUID} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {extname, join, resolve} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {z} from 'zod';
import {AppError, projectGoal, type Job} from '../../packages/core/contracts.js';
import {Store, hashJson, now} from '../../packages/core/store.js';
import {commitFile, contained, run, tools, writableDirectory} from '../../packages/core/media.js';
import {serveRenderAssets} from '../../packages/core/render-server.js';
import {managedBundleDirectory, findBrowser} from '../../packages/renderer/render.js';
import {currentBrand} from '../../packages/core/brand.js';
import {findMusic, listApprovedMusic, musicPlanningMetadata, ownerMusic, resolveApprovedMusic} from './music.js';
import {SFX_SECONDS, ensureSfx} from '../../packages/core/sfx.js';
import {MOODS, musicSettings, packItem, packMusic, packSfxAll, type Mood, type SfxType} from './sound-pack.js';
import {assignSamples, moodFit, moodOfWords, musicScore, ownerMusicWords, sampleAllowed, titleFit, weightOf} from './photo-film-sound.js';
import {lossesOnScreen, readingDeficits, selfCheck, selfCheckFaults} from './photo-film-selfcheck.js';
import {briefOrder, fallbackConcept} from './photo-film-fallback.js';
import {ARCHETYPE, ARCHETYPES, ASPECTS, ASPECT_IDS, PURPOSES, RECIPES, type Archetype, type Aspect, type Box, type FilmItem, type FilmPhoto, type FilmProps, type FilmShot, type FilmStyle, type Purpose, type Transition} from '../../packages/photofilm/types.js';
import {ARCHETYPE_MIX, ENERGY_WEIGHTS, RETIRED, SHAPE_RULES, TECHNIQUE, TECHNIQUE_IDS, cleanTune, combinations, describeTune, droppedTechniques, knownTechniques, matchBrief, matchTechniques, rankRequested, resolveTune, type Energy, type FilmTune, type Tune} from '../../packages/photofilm/catalog.js';
import {planRigs} from '../../packages/photofilm/rig-plan.js';
import type {Rig} from '../../packages/photofilm/rig.js';
import {FINE_PRINT, destinationOf, fallingPair, isInternalName, norm, rankNumber, readingSeconds, scrubInternalText} from '../../packages/photofilm/rules.js';
import {LOGO_ADVICE, logoForFilm} from './photo-film-logo.js';
import {composeFilm, type Composed} from '../../packages/photofilm/motion.js';
import {applyFamily, groundShots, paperCopy, stripForbidden} from './photo-film-plan.js';
import {guardPlan, itemResults, openScenes, specOf, unrequestedChanges} from './photo-film-revision.js';
import {allowsOf, rangeText, type RevisionItem, type RevisionRange} from './revision.js';
import {registerVideoRevisions} from './video-revision.js';
import {registerSizedExports} from './export-size.js';
/** Per version, how many highlights were placed and how many the OCR check dropped (for the studio gate). */
const highlightChecks = new Map<string, {highlights: number; dropped: number}>();
import {applyPatch, conceptSchema, cutdown, differences, enforceStory, fingerprint, isEvidence, lintPlan, needsMissing, normalizeConcept, overlapText, patchInstructions, patchSchema, planInstructions, revisionScope, similarity, usedIds, tuneText, type Concept, type ConceptShot, type Fingerprint, type Read} from './photo-film-plan.js';
import {cleanFor, profileOf, type StoryProfile} from './photo-film-story.js';
import {analyzeMedia, briefForDirector, locateValue, mediaKey, ocrBoxes, planSheets, planViews, projectClips, readAnalysis, readBrief, saveAnalysis, type Clip, type FilmBrief, type MediaAnalysis, type Seen} from './photo-film-media.js';
import {ensureElements} from './photo-film-layers.js';
import {buildScenes, clearOfLosses, closeOn, enlargeHero, liveRead, numberLine, ensureExposed, ensureHd, shownOf, ensurePlates, lookFrom, numberInFacts, preparePhoto, semanticLosses, sharpWOf, darkFor, sourceOf, textRows, wantsLosses, type BuildCtx} from './photo-film-scenes.js';
import {RECIPE_VOICE, applyRecipe, climaxCandidates, infoValue, mapSteps, missingOwnerLines, parseSteps, valuesIn, wantsCautious, type OwnerStep, type Proof} from './photo-film-recipe.js';
import {averageShot, energyRise, measureFilm, regionLuma, textSpans, type FilmMeasures} from './photo-film-measure.js';
import {raw} from './photo-film-layers.js';
import {MAX_ENLARGED, MAX_UPSCALE, cutoutLayout, fitCrop, heroTextHeight} from '../../packages/photofilm/cutout.js';
import {digitsOf, holdsDigits, sameNumber} from '../../packages/core/ocr.js';
import {AnswersSchema, ARCHETYPE_GRAMMAR, TRAILER_ARC, brandOf, currentPreflight, dismissPreflight, preflightById, publicPreflight, startFilms, startPreflight, warmingOf, withOverride} from './photo-film-preflight.js';
import {CRITIC_RUBRIC, RANK_INSTRUCTIONS, RankSchema, BRIGHT_TARGET, brightnessRepair, cameraRepair, envelope, faultKey, isStructural, localChecks, localFixes, measurable, measure, measuredFaults, missingRequired, musicBuildRepair, renderPreview, reviewSchema, reviewSheets, scoreVersion, stillUnfixed, wantsLogo, type Preview, type Quality, type ReviewFault, type ReviewReport} from './photo-film-review.js';
import {pruneChunks, renderFilmChunked, suggestedTabs} from './photo-film-render.js';
import {FAMILIES, FAMILY_STING, assignFamilies, familyBrief, familyFromWords, type FamilyId, type StyleFamily} from '../../packages/photofilm/families.js';
import {GOOD_SEGMENT, ensureIntel, setStructure, type ClipIntel} from './clip-intel.js';
import {filmGrade, stillGain, treatClip, type FilmGrade} from './clip-treatment.js';
import {cohesion, stillTone} from './photo-film-cohesion.js';
import {snapHighlights} from './photo-film-snap.js';
import {makeAiShots, scratchCopy, scratchKey, scratchVersion, type BrandKit} from './scratch.js';
import {presetById, presetForFamily} from '../../packages/aigen/presets.js';
import {layoutMock, type MockScreen, type MockTheme} from '../../packages/photofilm/mockup-layout.js';
import {STUDIO_BAR, studioReview, type StudioReview} from './photo-film-studio.js';
import {listFootage, publicFootage, registerFootage} from './photo-film-footage.js';
import {registerVideoGen} from './videogen.js';
import {registerTalkingHead} from './talking-head.js';
import {aiSetup, projectAi, registerAiModels, saveProjectAi} from './ai-models.js';
import {directorScope} from './director-usage.js';
import {registerAiChoices} from './ai-choices.js';
import {registerAiPage} from './ai-page.js';
import {filmCard, registerCostCards, type AiNeed} from './ai-cost.js';
import {imageLimits, plateShape} from './ai-plate-fit.js';
import {registerAiClip} from './ai-clip.js';
import {registerUpscaleEngine} from './ai-upscale.js';
import {ACTIVE, askJson, assetPath, connectedDirector, films, freshPhoto, patchFilm, photos, readFilm, saveFilm, savePhoto, migratePhotos, type FilmQuality, type Photo, type PhotoFilmRecord, type RenderPlan} from './photo-film-store.js';

/**
 * Photo films:
 * upload pictures (and videos) to Media, ask the chat for a film. The media are READ first (every picture and clip, in
 * batches, facts checked locally, subjects cut out) and the owner's setup answers become a saved BRIEF. The Director then
 * authors a scene list per version from the film's story profile — so versions differ in structure — and every version goes
 * through the combined motion guard and the review loop (a moving preview with sound, local checks, the Director's critique
 * and a targeted patch, checked again) before its final render; each version is scored and the best one recommended.
 * Versions can be revised precisely (a patch on scene ids; locked and untouched scenes keep their exact frames and reuse
 * their rendered parts), re-tuned, cut down, re-scored or exported in 4K from the stored plan without asking the Director.
 * No Director connected → no new plan (a plan made without seeing the media was not good enough).
 */
/** Job states in which no worker is making the film (PAUSED = the app closed mid-way; startup recovery pauses running jobs). */
const STOPPED = new Set(['CANCELLED', 'FAILED', 'FAILED_RETRYABLE', 'SUCCEEDED', 'PAUSED', 'INTERRUPTED']);
/** A film still marked active whose job has stopped (or vanished) is shown as stopped, never as running. */
function settleFilms(store: Store, projectId: string) {
  const jobs = new Map(store.jobs(projectId).map(j => [j.id, j]));
  for (const f of films(store, projectId)) {
    if (!ACTIVE.has(f.status)) continue;
    const job = f.jobId ? jobs.get(f.jobId) ?? null : null;
    if (job && !STOPPED.has(job.status)) continue;
    saveFilm(store, {...f, status: job?.status === 'CANCELLED' ? 'CANCELLED' : 'FAILED', error: job?.status === 'PAUSED' || job?.status === 'INTERRUPTED' ? 'Stopped when the app closed. Resume the job to finish the unfinished versions.' : f.error ?? job?.error ?? 'Stopped.'});
  }
}
const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.bmp'];
/** The owner's own words for a film or a revision: as long as the chat accepts (a full scene-by-scene brief is never refused). */
const OWNER_WORDS = 20000;
const PLACEHOLDER = /^(trailer|project|untitled|test|video|new project|film|real|my project|promo|product|your story)[\s_-]*\d*$/i;
const musicWords = (q: string) => q.normalize('NFKC').replace(/[^A-Za-z0-9 -]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ').filter(w => w.length > 1).slice(0, 7).join(' ');
/** Versions made together get different archetypes, in turn (stable per version, so a resumed batch keeps its look). */
const archetypeOf = (film: PhotoFilmRecord): Archetype => film.archetype ?? ARCHETYPES[(film.variant ?? 0) % ARCHETYPES.length];
/** A compact fingerprint list for the Director's avoid list. */
const avoidOf = (prints: Fingerprint[]) => prints.slice(0, 12).map(f => ({opening: f.opening, hook: f.hook, shape: f.shape, sequence: f.sequence.slice(0, 12), kinds: f.kinds.slice(0, 12), captions: f.captions.slice(0, 8), cameras: f.cameras.slice(0, 6), transitions: f.transitions.slice(0, 6), textStyles: f.textStyles.slice(0, 4)}));

// ── Music: a free track for the mood and energy, a strong section, its beats and its loudness per frame ─────────────
const MUSIC_GENRE: Record<Purpose, string> = {TRAILER: 'epic cinematic trailer', PRODUCT: 'modern corporate technology', MOTIVATION: 'inspiring cinematic uplifting', PROMO: 'energetic upbeat electronic'};
/** Each purpose's default energy (the owner's choice replaces it). */
const DEFAULT_ENERGY: Record<Purpose, Energy> = {TRAILER: 'EPIC', PRODUCT: 'STEADY', MOTIVATION: 'BUILDING', PROMO: 'DRIVING'};
/**
 * Listens to a track (energy every 50 ms) and finds the best section for the film with the energy's weights (§16): mean
 * energy, build, tail, beat density, flatness and a silence penalty. Returns the start, the score and the strong beats.
 */
async function listen(ffmpeg: string, path: string, total: number, seconds: number, energy: Energy, fixedStart: number | null = null) {
  const env = await envelope(ffmpeg, path, 0, Math.min(total, 240)), max = Math.max(...env, 1e-4), n = env.length, win = Math.min(n, Math.round(seconds * 20)), w = ENERGY_WEIGHTS[energy];
  const flux = env.map((v, i) => Math.max(0, v - (env[i - 1] ?? v))), fm = flux.reduce((a, v) => a + v, 0) / Math.max(1, n), fsd = Math.sqrt(flux.reduce((a, v) => a + (v - fm) ** 2, 0) / Math.max(1, n));
  const peaks: number[] = []; for (let i = 1; i < n - 1; i++) if (flux[i] > fm + fsd * 1.2 && flux[i] >= flux[i - 1] && flux[i] >= flux[i + 1] && (!peaks.length || i - peaks.at(-1)! > 5)) peaks.push(i);
  const avg = (a: number, b: number) => {let t = 0; for (let i = a; i < b; i++) t += env[i]; return t / Math.max(1, b - a) / max;};
  const score = (i0: number) => {const i1 = i0 + win, mean = avg(i0, i1), head = avg(i0, i0 + Math.round(win * 0.2)), tail = avg(i1 - Math.round(win * 0.25), i1), build = tail - head;
    let quiet = 0; for (let i = i0; i < i1; i++) if (env[i] < max * 0.08) quiet++;
    const silence = quiet / Math.max(1, win), density = peaks.filter(p => p >= i0 && p < i1).length / seconds;
    return w.mean * mean + w.build * Math.max(0, build) + w.tail * tail + w.density * Math.min(1, density / w.densityNorm) + w.flat * (1 - Math.abs(build)) - w.silence * silence;};
  let best = {start: 0, score: -Infinity};
  if (fixedStart !== null) best = {start: Math.max(0, Math.min(fixedStart, Math.max(0, n / 20 - seconds))), score: score(Math.round(Math.max(0, Math.min(fixedStart * 20, n - win))))};
  else for (let i0 = 0; i0 + win <= n; i0 += 10) {const s = score(i0); if (s > best.score) best = {start: i0 / 20, score: s};}
  if (total < seconds * 0.9) best.score -= 0.3;
  const beats = peaks.map(p => p / 20 - best.start).filter(b => b >= 0 && b <= seconds);
  // Every accent of the section and the strongest accents of the whole track (absolute seconds), for the title hit.
  return {...best, beats, total: n / 20, peaks: peaks.map(p => p / 20), hits: [...peaks].sort((a, b) => flux[b] - flux[a]).slice(0, 16).map(p => p / 20), env};
}
type Picked = {trackId: string; assetId: string; title: string; creator: string; attribution: string; start: number; beats: number[]; score?: number;
  /** The track's length and its accents (absolute seconds): every flux peak, and the strongest ones (for the title hit). */ total: number; peaks: number[]; hits: number[];
  /** Where it came from (owner upload, starter pack + mood, online search) and its licence. */ source: string; mood: string | null; license: string | null;
  /** Why it won (mood fit, listening, title-hit fit, the runner-up). */ why?: string;
  /** The track's loudness (20 values per second, absolute) and the energy rise of the chosen window into the drop (dB). */ env?: number[]; rise?: number | null;
  /** The chosen window opens thin (its first 3 s carry < 40 % of the track's peak energy) — the film then opens on a designed hook (riser + impact). */ thinIntro?: boolean};
/** How much of the track's peak energy the first 3 s of a window carry (0-1). */
const introStrength = (env: number[] | undefined, start: number) => {if (!env?.length) return 1; const max = Math.max(...env, 1e-4), i0 = Math.max(0, Math.round(start * 20)), part = env.slice(i0, i0 + 60); return part.length ? part.reduce((a, v) => a + v, 0) / part.length / max : 1;};
/** The starter-pack moods a film's music query and energy point to, best first (every mood stays a fallback). */
const MOOD_WORDS: Array<[Mood, RegExp]> = [['dark-cyber', /\b(dark|cyber|tension|tense|mysterious|ominous|noir|thriller|suspense)/i], ['epic', /\b(epic|trailer|cinematic|action|heroic|orchestral|powerful|intense|braam)/i],
  ['calm-corporate', /\b(calm|corporate|soft|ambient|gentle|relax|piano|minimal|warm)/i], ['uplifting-electronic', /\b(uplift|electronic|happy|bright|upbeat|pop|positive|synth)/i], ['motivational-tech', /\b(motivat|inspir|tech|technolog|modern|driving|progress|future)/i]];
const ENERGY_MOOD: Record<Energy, Mood[]> = {EPIC: ['epic'], DRIVING: ['motivational-tech', 'uplifting-electronic'], BUILDING: ['motivational-tech', 'epic'], STEADY: ['calm-corporate', 'motivational-tech'], CALM: ['calm-corporate']};
export function moodsFor(query: string, energy: Energy): Mood[] {
  const scored = MOOD_WORDS.map(([m, re]) => ({m, n: (query.match(new RegExp(re.source, 'gi')) ?? []).length + (ENERGY_MOOD[energy]?.includes(m) ? 0.5 : 0)})).filter(x => x.n > 0).sort((a, b) => b.n - a.n).map(x => x.m);
  return [...new Set([...scored, ...MOODS])];
}
/** Only the moods the brief's words (and the energy) really point to, best first (no fallbacks appended). */
export function wantedMoods(query: string, energy: Energy): Mood[] {
  return MOOD_WORDS.map(([m, re]) => ({m, n: (query.match(new RegExp(re.source, 'gi')) ?? []).length + (ENERGY_MOOD[energy]?.includes(m) ? 0.5 : 0)})).filter(x => x.n > 0).sort((a, b) => b.n - a.n).map(x => x.m);
}
/**
 * The film's music. Every candidate — the owner's uploads, the starter pack's
 * tracks of the moods the brief asks for, and online results only when the owner switched "Search online music" on — is
 * listened to and scored TOGETHER on mood fit + its best section's listening score + how well a strong hit can land on the
 * title; an upload gets a small bonus, never an automatic win (it is forced only when the owner names it). Never a track
 * already used by another version of the request. The winner carries why it won.
 */
async function musicFor(store: Store, projectId: string, purpose: Purpose, query: string, seconds: number, avoid: Set<string>, signal?: AbortSignal, energy: Energy = DEFAULT_ENERGY[purpose], fixedStart: number | null = null, titleSec: number | null = null, climaxSec: number | null = null): Promise<Picked | null> {
  const words = `${query} ${MUSIC_GENRE[purpose]}`.toLowerCase(), t = await tools(), wanted = wantedMoods(words, energy);
  type Cand = {id: string; source: string; mood: string | null; upload: boolean};
  const cands: Cand[] = ownerMusic(store).filter(m => m.status === 'READY' && !avoid.has(m.id)).map(m => ({id: m.id, source: 'your upload', mood: moodOfWords(`${m.title} ${(m.tags ?? []).join(' ')}`.toLowerCase(), wanted, MOOD_WORDS), upload: true}));
  // The pack's tracks of the wanted moods (the two best moods; others only when those have none).
  const pack = packMusic(store).filter(m => !avoid.has(m.id)), fitting = pack.filter(p => moodFit(p.group, wanted) >= 0.7);
  const near = pack.filter(p => moodFit(p.group, wanted) >= 0.4);
  cands.push(...(fitting.length ? fitting : near.length ? near : pack).slice(0, 8).map(p => ({id: p.id, source: 'starter pack', mood: p.group, upload: false})));
  if ((await musicSettings(store)).searchOnline) {
    const found = await findMusic(store, projectId, query, signal, undefined, {limit: 3}).catch(error => {store.audit('PHOTO_FILM_MUSIC_SEARCH_SKIPPED', {projectId, reason: error instanceof AppError ? error.code : 'UNEXPECTED'}); return [];});
    cands.push(...found.filter(f => f.assetId && !avoid.has(f.id)).map(f => ({id: f.id, source: 'online search (Openverse)', mood: null, upload: false})));
  }
  const scored: Array<Picked & {total2: number; fit: number; tf: number; heardScore: number}> = [];
  for (const c of cands) {
    if (signal?.aborted) throw new AppError('CANCELLED', 'Cancelled.');
    try {const r = resolveApprovedMusic(store, projectId, c.id), meta = musicPlanningMetadata(store, projectId, c.id), heard = await listen(t.ffmpeg, await assetPath(store, r.assetId), r.durationUs / 1e6, seconds, energy, fixedStart);
      // A window whose energy does not rise ≥ 6 dB into the drop is flat — it loses against one that builds.
      const aligned = titleSec != null && climaxSec != null && fixedStart == null ? alignToTitle(heard as unknown as Picked, titleSec, seconds, climaxSec) : null, rise = aligned?.rise ?? null;
      const fit = moodFit(c.mood, wanted), tf = titleFit(heard.hits, heard.total, titleSec, seconds), thin = introStrength(heard.env, aligned?.start ?? heard.start) < 0.4, total2 = musicScore({moodFit: fit, listen: heard.score, titleFit: tf, upload: c.upload}) - (rise != null && rise < 6 ? 0.3 : 0) - (thin ? 0.15 : 0);
      scored.push({trackId: c.id, assetId: r.assetId, title: r.title, creator: r.creator, attribution: r.attribution, ...heard, rise, source: c.source, mood: c.mood, license: meta.license, total2, fit, tf, heardScore: heard.score});}
    catch {/* not measured yet or unreadable: the next one */}
  }
  scored.sort((a, b) => b.total2 - a.total2);
  const pick = scored[0]; if (!pick) return null;
  const r2 = (v: number) => Math.round(v * 100) / 100, runner = scored[1];
  pick.why = `${pick.source}${pick.mood ? `, mood ${pick.mood}` : ''} · mood fit ${r2(pick.fit)} (the brief asks ${wanted.slice(0, 2).join(' / ') || 'any mood'}) · listening ${r2(pick.heardScore)} · title-hit fit ${r2(pick.tf)}${pick.rise != null ? ` · build into the drop ${pick.rise >= 0 ? '+' : ''}${pick.rise} dB` : ''} · total ${r2(pick.total2)}${runner ? ` — ahead of "${runner.title}" (${runner.source}, ${r2(runner.total2)})` : ''}; ${scored.length} track${scored.length === 1 ? '' : 's'} compared`;
  pick.score = pick.heardScore;
  store.audit('PHOTO_FILM_MUSIC_CHOSEN', {projectId, trackId: pick.trackId, source: pick.source, mood: pick.mood, score: r2(pick.total2), compared: scored.length, start: pick.start, energy});
  return pick;
}
/** One chosen track (by id) at its best section for this energy, or at the owner's start. Waits for a just-uploaded track's analysis. */
async function musicTrack(store: Store, projectId: string, trackId: string, seconds: number, energy: Energy, fixedStart: number | null, signal?: AbortSignal): Promise<Picked> {
  let resolved: ReturnType<typeof resolveApprovedMusic> | null = null;
  for (let i = 0; i < 60 && !resolved; i++) {try {resolved = resolveApprovedMusic(store, projectId, trackId);} catch (error) {if (!(error instanceof AppError) || error.code !== 'MUSIC_MEASUREMENT_REQUIRED' || signal?.aborted) throw error; await new Promise(r => setTimeout(r, 2000));}}
  if (!resolved) throw new AppError('MUSIC_NOT_READY', 'The chosen music is still being measured. Try again in a minute.', 409);
  const t = await tools(), heard = await listen(t.ffmpeg, await assetPath(store, resolved.assetId), resolved.durationUs / 1e6, seconds, energy, fixedStart), pack = packItem(store, trackId);
  return {trackId, assetId: resolved.assetId, title: resolved.title, creator: resolved.creator, attribution: resolved.attribution, ...heard, source: pack ? 'starter pack' : 'chosen track', mood: pack?.group ?? null, license: musicPlanningMetadata(store, projectId, trackId).license, why: 'chosen by you (by name or in the Music row)'};
}
/**
 * Trailer fit: the music section is moved so one of the track's strongest hits lands on the TITLE card
 * (within ±0.25 s once the cuts re-snap to the new beats). Returns the new start, beats and the measured offset.
 */
function alignToTitle(m: Picked, titleSec: number, seconds: number, climaxSec: number | null = null): {start: number; beats: number[]; rise: number | null} | null {
  // Every strong hit (then every accent) that can land on the title is a window; with a climax, a window whose
  // energy rises ≥ 6 dB from its opening to the drop (the climax) wins over a flat one.
  const riseOf = (start: number) => climaxSec != null && m.env?.length ? energyRise(m.env.slice(Math.max(0, Math.round(start * 20))), climaxSec) : null;
  const options = [...m.hits.map((h, rank) => ({start: h - titleSec, rank})), ...m.peaks.map(h => ({start: h - titleSec, rank: 20}))].filter(o => o.start >= 0 && o.start + seconds <= m.total + 1.5).map(o => ({...o, rise: riseOf(o.start)}));
  if (!options.length) return null;
  const flat = (o: {rise: number | null}) => climaxSec != null && (o.rise == null || o.rise < 6) ? 1 : 0;
  // Among windows that all fail the 6 dB rise, the one that rises most wins (then the biggest hit).
  const best = options.sort((a, b) => flat(a) - flat(b) || (flat(a) ? (b.rise ?? -99) - (a.rise ?? -99) : 0) || (a.rank + Math.abs(a.start - m.start) / 20) - (b.rank + Math.abs(b.start - m.start) / 20))[0];
  return {start: Math.round(best.start * 100) / 100, beats: m.peaks.map(p => p - best.start).filter(b => b >= 0 && b <= seconds), rise: best.rise};
}
/** The track's strong hits in film time (seconds), for the title lock. */
const hitsOf = (m: Picked | null | undefined) => m ? m.hits.map(h => Math.round((h - m.start) * 1000) / 1000).filter(h => h >= 0) : undefined;
const titleHitOffset = (m: Picked, titleSec: number) => {const at = m.start + titleSec, near = m.hits.reduce((b, h) => Math.abs(h - at) < Math.abs(b - at) ? h : b, Infinity); return Number.isFinite(near) ? Math.round((near - at) * 1000) : null;};
/** A finished film's integrated loudness (LUFS) and true peak (dBTP), measured with EBU R128. */
async function loudnessOf(file: string, signal?: AbortSignal) {
  const t = await tools(), {stderr} = await run(t.ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-map', '0:a:0', '-af', 'ebur128=peak=true', '-f', 'null', '-'], {signal}), tail = stderr.slice(stderr.lastIndexOf('Summary:'));
  const num = (re: RegExp) => {const m = re.exec(tail); return m ? Number(m[1]) : null;};
  return {integratedLufs: num(/I:\s+(-?[\d.]+) LUFS/), truePeakDbtp: num(/Peak:\s+(-?[\d.]+) dBFS/), lra: num(/LRA:\s+(-?[\d.]+) LU/)};
}
/**
 * Two-pass loudness normalisation to −14 LUFS with a true-peak ceiling (linear, so the music keeps
 * its dynamics), then measured; when the true peak still sits above −1.5 dBTP (the AAC encode can add a few tenths), the
 * gain is lowered by the excess and the file made again from the same source — at most three passes.
 */
async function master(input: string, out: string, signal?: AbortSignal) {
  const t = await tools(), encode = (af: string) => run(t.ffmpeg, ['-v', 'error', '-i', input, '-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy', '-af', af, '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-y', out], {signal});
  let measured: Record<string, string> | null = null;
  try {const e = (await run(t.ffmpeg, ['-hide_banner', '-nostats', '-i', input, '-map', '0:a:0', '-af', 'loudnorm=I=-14:TP=-2:LRA=11:print_format=json', '-f', 'null', '-'], {signal})).stderr; measured = JSON.parse(e.slice(e.lastIndexOf('{'), e.lastIndexOf('}') + 1));} catch {/* one dynamic pass below */}
  const ok = measured && [measured.input_i, measured.input_tp, measured.input_lra, measured.input_thresh].every(v => Number.isFinite(Number(v)));
  // Linear loudnorm lowers its gain when the peaks would pass the ceiling, so
  // the film can stay under target. Each pass now measures the result and corrects BOTH: the gap to −14 LUFS is added as
  // gain, and a true-peak-safe limiter holds the ceiling — at most four passes, the last audio step of the film.
  let trim = 0, limit = false, loudness: Awaited<ReturnType<typeof loudnessOf>> | null = null;
  for (let pass = 0; pass < 4; pass++) {
    const norm2 = ok ? `loudnorm=I=-14:TP=-2:LRA=11:measured_I=${measured!.input_i}:measured_TP=${measured!.input_tp}:measured_LRA=${measured!.input_lra}:measured_thresh=${measured!.input_thresh}:offset=${measured!.target_offset}:linear=true` : 'loudnorm=I=-14:TP=-2:LRA=11';
    await encode(`${norm2}${trim ? `,volume=${trim.toFixed(2)}dB` : ''},aresample=48000${limit ? ',alimiter=limit=0.76:attack=4:release=60:level=0' : ''}`);
    loudness = await loudnessOf(out, signal).catch(() => null);
    const tp = loudness?.truePeakDbtp, lufs = loudness?.integratedLufs;
    const loudOk = lufs == null || Math.abs(lufs + 14) <= 0.6, peakOk = tp == null || tp <= -1.5;
    if (loudOk && peakOk) break;
    if (!loudOk) {trim += -14 - lufs!; if (trim > 0) limit = true;}
    if (!peakOk) {if (limit) trim -= tp! + 1.65; limit = true;}
  }
  return {path: out, loudness};
}
/** A stored plan with the owner's forbidden ids enforced (no pointer / press, no forbidden text style). */
function enforceForbidden(scenes: FilmItem[], forbidden: Set<string>): FilmItem[] {
  if (!forbidden.size) return scenes;
  const noPress = forbidden.has('CURSOR_PRESS'), noPointer = noPress || forbidden.has('CURSOR');
  return scenes.map(it => {
    const out = {...it} as FilmItem & {textStyle?: string};
    if (out.kind === 'SHOT') {if (noPointer && out.pointer) delete out.pointer; if (noPress && out.cursor != null) delete out.cursor; if (out.scene && forbidden.has(out.scene)) out.scene = 'FLY';}
    if (out.textStyle && forbidden.has(out.textStyle)) out.textStyle = 'ARRIVE';
    if (out.tin && forbidden.has(out.tin)) delete out.tin;
    return out;
  });
}
/**
 * The self-check's one automatic fix pass on the stored plan — words get their reading time, forbidden ids and
 * leaked file names / addresses are removed, a framing that holds a losing figure is moved off it, a weak NUMBER scene
 * leaves. Returns what was changed (empty = nothing could be fixed here).
 */
function selfFix(plan: RenderPlan, ids: string[], forbidden: Set<string>, props: FilmProps, list: Photo[], outW: number, measureLosses?: (plan: RenderPlan) => Map<string, number>, quality?: FilmQuality | null): string[] {
  const done: string[] = [], fps = props.fps;
  // An owner line missing or reworded goes back on screen verbatim (a caption-less screen shot, else a type beat
  // before the title); a still or dark window gets a stronger drift and a bigger hero card; small hero text a bigger card.
  const at = (t: number) => props.items.find(it => t * fps >= it.from && t * fps < it.from + it.frames), sceneOf = (it: FilmItem | undefined) => it?.id ? plan.scenes.find(q => q.id === it.id) : undefined;
  if (ids.includes('OWNER_LINES') && quality) for (const line of quality.ownerLines.missing) {
    const free = plan.scenes.find(q => q.kind === 'SHOT' && !q.caption) as (FilmItem & {caption?: string | null}) | undefined;
    if (free) {free.caption = line; done.push(`your line "${line}" put back on scene ${free.id ?? ''}`);}
    else {plan.scenes.push({kind: 'TYPE', id: `line-${plan.scenes.length}`, from: 0, frames: Math.ceil((readingSeconds(line) + 0.45) * fps), lines: [line], key: null, textStyle: 'ARRIVE'}); done.push(`your line "${line}" added as a type beat`);}
  }
  if ((ids.includes('STILL') || ids.includes('DARK')) && quality) {
    const touched = new Set<FilmItem>();
    for (const w of [...quality.stillWindows, ...quality.frozen, ...quality.darkWindows]) {
      const it = at((w.from + w.to) / 2), s = sceneOf(it); if (!s || !it || touched.has(s)) continue; touched.add(s);
      // A still hold at the END of a scene is trimmed away (the scene keeps ≥ 1.4 s); elsewhere living-data motion
      // is added — the element focus comes later (into the still part) and the scene keeps drifting.
      const r0 = w.from * fps - it.from, r1 = w.to * fps - it.from, cut = Math.min(Math.round(r1 - r0 + 0.15 * fps), it.frames - Math.round(1.4 * fps));
      if (!quality.darkWindows.includes(w) && r1 >= it.frames - 0.6 * fps && r0 > it.frames * 0.4 && cut > 2) {s.frames = Math.max(Math.round(1.4 * fps), s.frames - cut); done.push(`scene ${s.id ?? ''}: its still end (${w.from.toFixed(1)}-${w.to.toFixed(1)} s) trimmed by ${(cut / fps).toFixed(1)} s`); continue;}
      if (s.kind === 'SHOT' && s.pops.length) s.tune = {...(s.tune ?? {}), liveDelay: Math.min(0.9, Math.max(0.2, r0 / fps * 0.6))};
      s.tune = {...(s.tune ?? {}), cutDrift: 0.08};
      if (s.kind === 'SHOT' && s.cutout) s.cutout = {...s.cutout, heroW: 0.8};
      else if (s.kind === 'SHOT') s.camera = 'DOLLY_IN';
      done.push(`scene ${s.id ?? ''}: kept moving${s.kind === 'SHOT' && s.cutout ? ' with a bigger card' : ''} (${w.from.toFixed(1)}-${w.to.toFixed(1)} s was ${quality.darkWindows.includes(w) ? 'too dark' : 'still'})`);
    }
  }
  // Brighten: the real screens get +15 % exposure and no vignette; sharpen: every crop gets the sharpness limit again.
  if (ids.includes('BRIGHT') || ids.includes('DARK')) {{// Only the scenes measured dim are changed (the other parts are reused).
    const dim = new Set(props.items.filter((it, i) => it.id && (quality?.sceneLuma?.[i] ?? 999) < 45).map(it => it.id!));
    plan.scenes = plan.scenes.map(s => !s.id || !dim.has(s.id) ? s : s.kind === 'SHOT' ? {...s, tune: {...(s.tune ?? {}), heroGain: Math.min(2, Number(s.tune?.heroGain ?? 1) * 1.12), exposure: Math.min(1.4, Number(s.tune?.exposure ?? 1) + 0.1), vignette: 0}} as FilmItem : {...s, tune: {...(s.tune ?? {}), exposure: Math.min(1.4, Number(s.tune?.exposure ?? 1) + 0.15), vignette: 0}} as FilmItem);
    done.push(dim.size ? `${dim.size} dim scene${dim.size > 1 ? 's' : ''} brightened (only they re-render)` : 'no single scene was dim');}}
  if (ids.includes('SHARP')) {const scale = outW / props.width; for (const s of plan.scenes) if (s.kind === 'SHOT' && s.cutout) s.cutout = {...s.cutout, maxK: MAX_UPSCALE / scale / 1.08}; done.push(`every crop held to ${MAX_UPSCALE}× its source pixels`);}
  if (ids.includes('TEXT_SIZE')) for (const s of plan.scenes) if (s.kind === 'SHOT' && s.cutout && (s.cutout.heroW ?? 0.72) < 0.8) {s.cutout = {...s.cutout, heroW: 0.8}; done.push(`scene ${s.id ?? ''}: hero card enlarged to 80 % of the frame width`);}
  if (ids.includes('READING')) for (const d of readingDeficits(props)) {const sc = plan.scenes.find(s => s.id && s.id === props.items[d.index]?.id); if (sc) {sc.frames += Math.ceil((d.missing + 0.15) * fps); done.push(`"${d.text}" lengthened by ${(d.missing + 0.15).toFixed(1)} s`);}}
  if (ids.includes('FORBIDDEN') || ids.includes('POINTER')) {plan.scenes = enforceForbidden(plan.scenes, forbidden); plan.techniques = plan.techniques.filter(id => !forbidden.has(id)); if (plan.style.textStyle && forbidden.has(plan.style.textStyle)) plan.style = {...plan.style, textStyle: 'ARRIVE'}; done.push('forbidden ids removed from the plan');}
  if (ids.includes('LEAK')) for (const s of plan.scenes) {const it = s as FilmItem & {caption?: string | null}; if (it.caption && (/\.(jpe?g|png|webp|bmp|mp4|mov)\b/i.test(it.caption) || (destinationOf(it.caption) && destinationOf(it.caption) !== plan.destination))) {done.push(`caption "${it.caption}" removed (file name or address)`); it.caption = null;}}
  // Red / losing figures the camera really shows: each such shot tries the tightest still framing on its hero alone (no wide
  // start, the card as large as the sharpness allows); the change is kept only where it shows FEWER red figures (measured).
  if (ids.includes('LOSSES') && measureLosses) {
    const before = measureLosses(plan);
    for (const [id, n] of before) {
      const s = plan.scenes.find(q => q.id === id); if (!s || s.kind !== 'SHOT') continue;
      const p = list.find(q => q.id === s.photoId), zoom = p ? Math.min(3.2, 1 / Math.max(0.05, sharpWOf(p, outW))) : 2.6;
      const tried: FilmItem = {...s, camera: 'STATIC_HOLD', pops: s.pops.filter(q => q.kind !== 'BAR').slice(0, 1), tune: {...(s.tune ?? {}), cardFill: 0.75, zoomMax: zoom, holdZoom: Math.min(3, zoom)}};
      const trial = {...plan, scenes: plan.scenes.map(q => q === s ? tried : q)}, after = measureLosses(trial).get(id) ?? 0;
      if (after < n) {plan.scenes = trial.scenes; done.push(`scene ${id}: held close on its hero card — red figures on screen ${n} → ${after}`);}
    }
  }
  if (ids.includes('NUMBER')) {const before = plan.scenes.length; plan.scenes = plan.scenes.filter(s => s.kind !== 'NUMBER' || rankNumberOf(s) >= 40); if (plan.scenes.length < before) done.push('a number scene showing a count / loss was left out');}
  return done;
}
/**
 * The studio gate's ONE automatic fix pass on a stored plan — what the scores and the Director's fixes ask for:
 * brighten / sharpen / add motion (the self-check's fixes), swap a weak video segment for the next clean one (or give its time
 * to the scene before), re-snap every highlight, re-grade scenes darker than the film's median toward it (never darker), re-time
 * over-long shots to the template's 2.8 s, and rewrite a weak caption (never the owner's own lines). Returns what changed.
 */
async function studioFix(x: Ctx | null, plan: RenderPlan, review: StudioReview, props: FilmProps, quality: FilmQuality | null, list: Photo[], outW: number, forbidden: Set<string>, v?: {tune: FilmTune}): Promise<string[]> {
  const ids = new Set<string>(), done: string[] = [], below = new Set(review.below), fps = props.fps;
  const sceneAt = (n: number) => {const it = props.items[n - 1]; return it?.id ? plan.scenes.find(q => q.id === it.id) : undefined;};
  // A dark film is brightened by the whole-film grade (postGain / postBlack: no scene re-renders), not +15 % exposure
  // on every screen (which re-rendered all chunks); exposure rises only when the grade is at its limit.
  const dark = below.has('brightness') || review.fixes.some(f => f.action === 'BRIGHTEN');
  if (dark && v && quality?.averageLuma != null) {const r = brightnessRepair(v.tune, plan.scenes, [{scene: null, id: null, kind: 'DIM_FILM', severity: 'MAJOR', problem: 'dark', source: 'LOCAL'}], {...quality, averageLuma: Math.min(quality.averageLuma, BRIGHT_TARGET - 1)}); v.tune = r.tune; done.push(...r.fixed);}
  else if (below.has('brightness')) ids.add('BRIGHT');
  if (below.has('sharpness')) {ids.add('SHARP'); ids.add('TEXT_SIZE');}
  if (below.has('motion')) ids.add('STILL');
  for (const f of review.fixes) {if (f.action === 'BRIGHTEN' && !(v && quality?.averageLuma != null)) ids.add('BRIGHT'); if (f.action === 'SHARPEN') ids.add('SHARP'); if (f.action === 'ADD_MOTION') ids.add('STILL');}
  if (ids.size) done.push(...selfFix(plan, [...ids], forbidden, props, list, outW, undefined, quality));
  if (ids.has('STILL') && !(quality?.stillWindows.length || quality?.frozen.length)) {for (const s of plan.scenes) if (s.kind === 'SHOT' || s.kind === 'CLIP') s.tune = {...(s.tune ?? {}), cutDrift: 0.08}; done.push('every picture scene drifts more');}
  // Weak video segments: the next clean segment of the same video (same length), else the scene's time goes to the one before.
  for (const f of review.fixes.filter(q => q.action === 'SWAP_SEGMENT' || q.action === 'USE_STILL')) {
    const s = sceneAt(f.scene); if (!s || s.kind !== 'CLIP') continue;
    const v = s.clipId ? x?.intel.get(s.clipId) : undefined, clip = s.clipId ? x?.clips.find(c => c.id === s.clipId) : undefined;
    const used = new Set(plan.scenes.flatMap(q => q.kind === 'CLIP' && q.clipId === s.clipId && q.segment ? [q.segment] : [])), alt = v?.segments.filter(g => g.usable && !used.has(g.n)).sort((a, b) => b.score - a.score)[0];
    const treated = alt && clip && x ? await treatClip(x.store, {assetId: clip.assetId, width: clip.width, height: clip.height, range: {from: alt.best.from, to: Math.min(alt.to, alt.best.from + Math.max(0.8, s.frames / fps * 1.1))}, payoff: alt.payoff, segment: alt, grade: x.grade, crop: x.crops.get(clip.id) ?? null, stabilise: alt.flags.includes('shaky'), ramp: true, maxWidth: Math.max(1280, outW)}).catch(() => null) : null;
    if (treated && alt && f.action === 'SWAP_SEGMENT') {Object.assign(s, {asset: treated.assetId, start: 0, end: treated.seconds, rate: 1, srcW: treated.width, srcH: treated.height, view: {x: 0, y: 0, w: 1, h: 1}, track: null, segment: alt.n, score: alt.score, motion: alt.motion}); done.push(`scene ${f.scene}: swapped for a better segment of ${clip!.name} (${alt.from.toFixed(1)}–${alt.to.toFixed(1)} s, score ${alt.score})`);}
    else {const i = plan.scenes.indexOf(s), prev = plan.scenes[i - 1]; if (prev && prev.kind !== 'CARD') {prev.frames += s.frames; plan.scenes.splice(i, 1); done.push(`scene ${f.scene}: the weak clip left; its time went to the scene before`);}}
  }
  if (below.has('highlightAccuracy') || review.fixes.some(f => f.action === 'RESNAP')) {plan.scenes = await snapHighlights(x?.store ?? (null as never), plan.scenes, list, done, 24).catch(() => plan.scenes);}
  // Cohesion: scenes clearly darker than the film's median are lifted toward it (exposure, never darker).
  if ((below.has('cohesion') || review.fixes.some(f => f.action === 'REGRADE')) && quality?.sceneLuma) {
    const lit = quality.sceneLuma.filter((v): v is number => v != null).sort((a, b) => a - b), mid = lit[Math.floor(lit.length / 2)] ?? 0; let n = 0;
    quality.sceneLuma.forEach((l, i) => {if (l == null || !mid || l >= mid * 0.85) return; const s = sceneAt(i + 1); if (!s || s.kind === 'CARD' || s.kind === 'TYPE') return; s.tune = {...(s.tune ?? {}), exposure: Math.min(1.4, Math.max(Number(s.tune?.exposure ?? 1), mid / Math.max(1, l)))}; n++;});
    if (n) done.push(`${n} scene${n > 1 ? 's' : ''} re-graded toward the film's shared brightness`);
  }
  if (below.has('storyClarity') || review.fixes.some(f => f.action === 'RETIME')) {let n = 0; for (const s of plan.scenes) if ((s.kind === 'SHOT' || s.kind === 'CLIP' || s.kind === 'STACK') && s.frames > 3.2 * fps && s.id !== plan.climaxId) {s.frames = Math.round(2.8 * fps); n++;} if (n) done.push(`${n} over-long shot${n > 1 ? 's' : ''} re-timed to 2.8 s`);}
  const clean = x ? cleanFor(x.profile) : (t: string | null | undefined) => t?.trim() || null, own = new Set((plan.ownerLines ?? []).map(l => l.toLowerCase()));
  for (const f of review.fixes.filter(q => q.action === 'RECAPTION' && q.caption)) {
    const s = sceneAt(f.scene), line = clean(f.caption); if (!s || !line) continue;
    if (s.kind === 'TYPE') {if (s.lines.some(l => own.has(l.toLowerCase()))) continue; s.lines = [line];}
    else if ('caption' in s) {const it = s as FilmItem & {caption: string | null}; if (it.caption && own.has(it.caption.toLowerCase())) continue; it.caption = line;} else continue;
    done.push(`scene ${f.scene}: new line "${line}"`);
  }
  return done;
}
/**
 * What a finished film measures — on the rendered file (motion and near-black at 10 fps outside the text cards,
 * the mix's energy rise into the drop) and on its plan (average shot, the smallest hero text on screen, owner lines used, red
 * figures inside a crop or a framing).
 */
async function filmQuality(o: {store: Store; props: FilmProps; file: string; plan: RenderPlan; list: Photo[]; rigs: Map<number, Rig>; lra: number | null; drop: number | null; signal?: AbortSignal; rate?: number}): Promise<FilmQuality> {
  const t = await tools(), p = o.props, m: FilmMeasures = await measureFilm(t.ffmpeg, o.file, textSpans(p), o.signal, o.rate);
  let rise: number | null = null;
  if (o.drop != null) try {rise = energyRise(await envelope(t.ffmpeg, o.file, 0, m.seconds), o.drop);} catch {/* no sound */}
  const heights: number[] = [];
  for (const it of p.items) if (it.kind === 'SHOT' && it.cutout) {const ph = p.photos.find(q => q.id === it.photoId); if (!ph) continue;
    const h = heroTextHeight(cutoutLayout(p.width, p.height, ph.width, ph.height, it.cutout, !!it.caption), it.cutout.textH, ph.height, p.height); if (h != null) heights.push(h);}
  const lines = o.plan.ownerLines ?? [], missing = missingOwnerLines(lines, p.items);
  const red = lossesOnScreen(p, o.rigs, id => o.list.find(q => q.id === id)?.losses ?? []).reduce((n, h) => n + h.count, 0);
  // Every cut-out hero, mid-shot, is at least as bright as the same region of the owner's screenshot; the largest
  // enlargement of any crop (hero, sibling, number receipt) in output pixels per source pixel.
  const heroDarker: string[] = [], heroLumas: Array<{hero: number; around: number}> = [], ups: number[] = [], scale = MAX_UPSCALE / (p.sharpK ?? MAX_UPSCALE);
  for (const [i, it] of p.items.entries()) {
    const ph = 'photoId' in it ? p.photos.find(q => q.id === (it as {photoId: string}).photoId) : undefined, src = ph ? o.list.find(q => q.id === ph.id) : undefined; if (!ph || !src) continue;
    if (it.kind === 'SHOT' && it.cutout) {
      const lay = cutoutLayout(p.width, p.height, ph.width, ph.height, it.cutout, !!it.caption), drift = resolveTune(p.tune, it.tune).cutDrift;
      // A hero with its own sharper copy (text-safe upscale, or Lanczos + sharpen) may be shown up to 2× — measured
      // against that allowance, so the review does not keep "fixing" a hero that is sharp by design.
      ups.push(lay.hero.k * scale * (1 + drift) * (it.cutout.heroAsset ? 1.25 / 2 : 1), ...lay.sibs.map(sb => sb.k * scale * 1.04));
      const fr = m.frames?.[Math.min((m.frames?.length ?? 1) - 1, Math.round((it.from + it.frames * 0.55) / p.fps * 10))];
      if (fr) {const pad = 0.15, r = {x: (lay.hero.x + lay.hero.w * pad) / p.width, y: (lay.hero.y + lay.hero.h * pad) / p.height, w: lay.hero.w * (1 - 2 * pad) / p.width, h: lay.hero.h * (1 - 2 * pad) / p.height};
        const b = it.cutout.hero, srcLuma = await raw(t.ffmpeg, await assetPath(o.store, src.assetId), `crop=${Math.max(8, Math.round(b.w * (1 - 2 * pad) * src.width))}:${Math.max(8, Math.round(b.h * (1 - 2 * pad) * src.height))}:${Math.round((b.x + b.w * pad) * src.width)}:${Math.round((b.y + b.h * pad) * src.height)},scale=32:32:flags=area,format=gray`, 32 * 32, 'gray').then(px => px.reduce((a, v) => a + v, 0) / px.length).catch(() => null);
        const shown = regionLuma(fr, r); if (srcLuma != null && shown < srcLuma * 0.95 - 1) heroDarker.push(`scene ${i + 1}: hero ${Math.round(shown)} vs screenshot ${Math.round(srcLuma)}`);
        // The hero's own light and its contrast against the whole frame ("dark but clear" is measured here).
        heroLumas.push({hero: shown, around: regionLuma(fr, {x: 0, y: 0, w: 1, h: 1})});}
    }
    if (it.kind === 'NUMBER') {const zone = {w: p.width * 0.88, h: p.height * 0.9}, f = fitCrop(ph.width, ph.height, it.box, zone.w * 0.38, zone.h * 0.6, p.sharpK); ups.push(f.k * scale * 1.08);}
  }
  return {stillSeconds: m.stillSeconds, stillWindows: m.still, frozen: m.frozen, nearBlackAvg: m.nearBlackAvg, darkWindows: m.dark, averageShot: averageShot(p), smallestText: heights.length ? Math.round(Math.min(...heights) * 10000) / 10000 : null,
    lra: o.lra, energyRise: rise, ownerLines: {used: lines.length - missing.length, total: lines.length, missing}, redFigures: red, motionGraph: m.motion,
    averageLuma: m.averageLuma, dimWindows: m.dim, emptyWindows: m.empty ?? [], heroDarker, heroLuma: heroLumas.length ? Math.round(Math.min(...heroLumas.map(h => h.hero))) : null, heroContrast: heroLumas.length ? Math.round(Math.min(...heroLumas.map(h => h.hero - h.around))) : null, maxUpscale: ups.length ? Math.round(Math.max(...ups) * 100) / 100 : null,
    // Each picture / clip scene's mean luma on the finished file (text cards are not sources).
    sceneLuma: p.items.map(it => {if (it.kind === 'TYPE' || it.kind === 'CARD' || it.kind === 'QUOTE' || it.kind === 'BRIDGE') return null; const k = (o.rate ?? 10) / p.fps, a = Math.round(it.from * k), b = Math.max(a + 1, Math.round((it.from + it.frames) * k)), v = m.luma.slice(a, b); return v.length ? Math.round(v.reduce((x, y) => x + y, 0) / v.length) : null;})};
}
const rankNumberOf = (s: FilmItem) => s.kind === 'NUMBER' ? rankNumber(s.value, s.label) : 100;
/** The build's starting level — low enough that the chosen window plus the build rises ≥ 6.5 dB into the drop (never above the tune's floor). */
export const buildFloor = (floor: number, rise: number | null | undefined) => Math.min(floor, Math.max(0.3, Math.pow(10, -(6.5 - Math.max(0, rise ?? 0)) / 20)));
/** The music's loudness per film frame (0-1) — lights breathe with it, the camera never does. */
async function pulseOf(store: Store, music: {assetId: string; start: number}, frames: number, fps: number) {
  try {const t = await tools(), env = await envelope(t.ffmpeg, await assetPath(store, music.assetId), music.start, frames / fps + 0.5), max = Math.max(...env, 1e-4);
    return Array.from({length: frames}, (_, f) => Math.round(Math.min(1, (env[Math.min(env.length - 1, Math.floor(f / fps * 20))] ?? 0) / max) * 100) / 100);} catch {return [];}
}

// ── Render ────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The engine is bundled once per engine version (every file of the photo-film package is part of its identity). */
const bundles = new Map<string, Promise<string>>();
async function filmBundle(store: Store) {
  const directory = resolve('packages/photofilm'), files = (await readdir(directory)).filter(n => /\.(tsx?|d\.ts)$/.test(n)).sort(), identity = hashJson(await Promise.all(files.map(async n => `${n}:${await readFile(join(directory, n), 'utf8')}`)));
  let ready = bundles.get(identity);
  if (!ready) {ready = (async () => {
    const {bundle} = await import('@remotion/bundler'), out = await managedBundleDirectory(store.root, 'photo-film', identity, `process-${process.pid}`);
    const serveUrl = await bundle({entryPoint: join(directory, 'index.tsx'), publicDir: null, outDir: out, webpackOverride: c => ({...c, resolve: {...c.resolve, extensionAlias: {...c.resolve?.extensionAlias, '.js': ['.js', '.ts', '.tsx']}}})});
    const html = join(serveUrl, 'index.html'), content = await readFile(html, 'utf8');
    if (!content.includes('Content-Security-Policy')) await writeFile(html, content.replace(/<head(?:\s[^>]*)?>/i, h => `${h}<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http://127.0.0.1:*; media-src http://127.0.0.1:* blob:; connect-src 'self' http://127.0.0.1:*; font-src 'self' data:; object-src 'none'; base-uri 'none'">`));
    return serveUrl;})(); bundles.set(identity, ready); ready.catch(() => bundles.delete(identity));}
  return ready;
}
/** Each render starts on the graphics card (ANGLE); a failure switches only that render to software (photo-film-render.ts). */
const gpuForRender = () => true;
/** One engine-drawn product screen rendered as a sharp PNG (2-3× its layout size) with the film bundle. */
async function renderScreen(store: Store, screen: MockScreen, theme: MockTheme, variant: number, out: string) {
  const {renderStill, selectComposition} = await import('@remotion/renderer'), serveUrl = await filmBundle(store), browserExecutable = (await findBrowser()) ?? null, l = layoutMock(screen, variant), inputProps = {screen, theme, variant};
  const composition = await selectComposition({serveUrl, id: 'Mockup', inputProps, browserExecutable});
  await renderStill({serveUrl, composition, inputProps, frame: 0, output: out, imageFormat: 'png', scale: l.scale, browserExecutable, overwrite: true, timeoutInMilliseconds: 120_000});
  return out;
}
/** FilmPhoto entries for planning (rigs) and rendering. */
const filmPhotos = (list: Photo[], purpose: Purpose, outputW: number, urls?: Record<string, string>, fit?: Record<string, string>) => list.map((p): FilmPhoto => {const dk = darkFor(p), sharp = fit?.[p.id] ?? shownOf(p), soft = dk?.blur ?? p.blurId, bloom = dk?.glow ?? p.glowId; void purpose;
  // Cut-out hero cards show the picture's own pixels (never the dark-theme copy).
  const own = sharp;
  return {id: p.id, url: urls?.[sharp] ?? '', blurUrl: urls?.[soft] ?? '', glowUrl: urls?.[bloom] ?? '', width: p.width, height: p.height, focusX: p.focusX, focusY: p.focusY, accent: p.accent, luma: dk ? 40 : p.luma, sharpW: sharpWOf(p, outputW), rawUrl: urls?.[own] ?? '', ...(p.gain ? {gain: p.gain} : {})};});
const photoAssets = (list: Photo[], purpose: Purpose, fit?: Record<string, string>) => list.flatMap(p => {void purpose; return [fit?.[p.id] ?? shownOf(p), p.blurId, p.glowId];});
/** Every asset id a film's items reference (plates, subject masks, logo, footage, video clips). */
const itemAssets = (items: FilmItem[]) => {const ids = new Set<string>(); for (const it of items) {if (it.kind === 'SHOT') {for (const q of it.pops) {if (q.plate) ids.add(q.plate); if (q.mask) ids.add(q.mask);} for (const b of it.shelf ?? []) if (b.plate) ids.add(b.plate); if (it.footage) ids.add(it.footage); if (it.cutout?.heroAsset) ids.add(it.cutout.heroAsset); if (it.aiPlate) ids.add(it.aiPlate);} if (it.kind === 'CARD' && it.logo) ids.add(it.logo); if ((it.kind === 'CARD' || it.kind === 'TYPE') && it.footage) ids.add(it.footage); if (it.kind === 'CLIP') ids.add(it.asset);} return [...ids];};
/**
 * Film sound design: real recorded samples from the starter pack first (assets/sfx, chosen per film from its
 * seed so versions differ), else only the noise-based recipes (whoosh, press, glass lift, shimmer) — never the tonal sine
 * recipes (drone, braam, ring-out, rise, riser, ding, stinger, click, pop, typing, chain pulse). Fewer sounds: at most one
 * accent per 1.2 s (the title's impact + sub drop + riser count as one), whooshes only on moving transitions, an impact and
 * a sub drop on the title, a riser into the title only when a riser sample exists, no drone bed and no ring-out.
 */
const FILM_SOUND: Record<string, {pack: SfxType; noise?: string}> = {WHOOSH: {pack: 'whoosh', noise: 'WHOOSH'}, IMPACT: {pack: 'impact'}, SUB_DROP: {pack: 'sub_drop'}, RISER: {pack: 'riser'}, SUCKBACK: {pack: 'reverse_swell'},
  GLASS_LIFT: {pack: 'glass_lift', noise: 'GLASS_LIFT'}, SHIMMER: {pack: 'shimmer', noise: 'SHIMMER'}, PRESS: {pack: 'soft_click', noise: 'PRESS'}, TICK: {pack: 'tick'}};
/** Requested ids the engine applies by itself (looks from lookFrom, always-on rules) — counted as used when requested. */
const LOCAL_APPLIED = new Set(['FILM_GRAIN', 'HAZE', 'ANAMORPHIC_FLARE', 'HALATION', 'BLOOM', 'VIGNETTE', 'MOTION_BLUR', 'CHROMATIC', 'LETTERBOX', 'BREATHING_UI', 'MUSIC_BREAK', 'EXPORT_4K', 'WORLD_STAGE', 'AURORA', 'PERSPECTIVE_GRID', 'FROSTED_GLASS', 'NEBULA', 'MUSIC_SNAP', 'LOUDNESS', 'READING_HOLDS', 'SAFE_ZONES', 'ONE_MOTION']);
const MOVING = new Set(['WHIP', 'SLIDE', 'BLUR_ZOOM', 'PUNCH', 'FLASH', 'MORPH_CUT', 'LIGHT_LEAK', 'MATCH_CUT', 'GLIDE', 'FLARE_WIPE']);
/** The catalogue technique each film sound belongs to (an owner's "no whoosh" / "no UI sounds" forbids it). */
const SOUND_TECHNIQUE: Record<string, string> = {WHOOSH: 'WHOOSH', IMPACT: 'IMPACT', SUB_DROP: 'SUB_DROP', RISER: 'RISER', SUCKBACK: 'SUCKBACK', GLASS_LIFT: 'UI_SOUNDS', SHIMMER: 'UI_SOUNDS', PRESS: 'UI_SOUNDS', TICK: 'UI_SOUNDS'};
type FilmSound = {sound: string; assetId: string; seconds: number; source: string; key: string};
/**
 * The film's sounds that can really be played: every allowed pack sample of each kind (ticks: single short
 * ticks only), else its noise recipe, else none. Which sample plays where is decided by assignSamples (rotation, weight).
 */
async function filmSounds(store: Store, signal?: AbortSignal): Promise<Record<string, FilmSound[]>> {
  const out: Record<string, FilmSound[]> = {}, noise: string[] = [];
  for (const [sound, map] of Object.entries(FILM_SOUND)) {const list = packSfxAll(store, map.pack).filter(s => sampleAllowed(map.pack, s)); if (list.length) out[sound] = list.map(s => ({sound, assetId: s.assetId, seconds: s.seconds, source: `${s.title} (sound pack)`, key: s.key})); else if (map.noise) noise.push(map.noise);}
  if (noise.length) {const made = await ensureSfx(store, noise, signal); for (const [sound, map] of Object.entries(FILM_SOUND)) if (!out[sound] && map.noise && made[map.noise]) out[sound] = [{sound, assetId: made[map.noise], seconds: SFX_SECONDS[map.noise] ?? 0.6, source: 'noise recipe', key: `noise:${map.noise}`}];}
  return out;
}
type SoundWish = {at: number; sound: string; volume: number; hit: boolean; endAt?: number};
function soundPlan(props: FilmProps, purpose: Purpose, ids: Set<string>, can: Record<string, FilmSound[]>, forbidden: Set<string> = new Set()): SoundWish[] {
  const fps = props.fps, rigs = planRigs(props), cinematic = purpose === 'TRAILER' || purpose === 'PROMO', k = cinematic ? 1 : 0.6, tune = resolveTune(props.tune), s = (sec: number) => Math.round(sec * fps), len = (sound: string) => can[sound]?.[0]?.seconds ?? 0.6;
  // Each wish has a priority; the title's sounds share one group (they play together). Hits (title, climax) take heavy samples.
  const wish: Array<SoundWish & {priority: number; group?: string}> = [];
  const add = (at: number, sound: string, volume: number, priority: number, group?: string, hit = false, endAt?: number) => {if (can[sound]?.length && !forbidden.has(SOUND_TECHNIQUE[sound] ?? sound) && at >= 0 && at < props.frames) wish.push({at: Math.round(at), sound, volume: volume * k, priority, group, hit, ...(endAt != null ? {endAt: Math.round(endAt)} : {})});};
  // A window that opens thin gets a designed hook — a riser into an impact on the first cut after 1.5 s (≤ 3.5 s),
  // so the film never starts on a weak intro.
  if (props.openHook) {
    const cut = props.items.find(q => q.from >= s(1.5))?.from ?? s(2.5), at = Math.min(s(3.5), Math.max(cut, can.RISER?.length ? s(len('RISER')) : 0));
    add(at, 'IMPACT', 0.75, 7, 'hook', true); add(at, 'SUB_DROP', 0.45, 7, 'hook', true); if (can.RISER?.length) add(at - s(len('RISER')), 'RISER', 0.4, 7, 'hook', false, at);
  }
  props.items.forEach((item, i) => {
    const rig = rigs.get(i);
    if (i && item.tin && MOVING.has(item.tin)) add(item.from - 3, 'WHOOSH', 0.45, 3);
    if (i && item.tin === 'SMASH_CUT') add(item.from - s(len('SUCKBACK')), 'SUCKBACK', 0.4, 2, undefined, false, item.from);
    if (item.kind === 'SHOT') {
      if (item.punch || item.scene === 'BUTTON') add(item.from, 'IMPACT', 0.6, 4, undefined, true);
      if (rig) {const first = item.pops.findIndex(q => q.kind === 'CARD'), l = first >= 0 ? rig.lifts[first] : undefined; if (l && l.start < item.frames) add(item.from + l.start, 'GLASS_LIFT', 0.3, 1);
        if (item.cursor != null && rig.lifts[item.cursor]) add(item.from + rig.lifts[item.cursor].start + rig.lifts[item.cursor].rise, 'PRESS', 0.55, 3);
        if (rig.reveal) add(item.from + rig.reveal.start, 'SHIMMER', 0.3, 1);
        item.pops.forEach((q, j) => {const lj = rig.lifts[j]; if (q.kind === 'COUNT' && props.style.counters && lj) add(item.from + lj.start + s(tune.countSeconds), 'TICK', 0.25, 1);});}
    }
    // The climax number lands with a heavy hit (impact + sub) and a riser leads into it (the drop).
    // The climax is shown IN PLACE (a shot on its real element) or, only when it cannot be, full screen.
    if ((item.kind === 'NUMBER' || item.kind === 'SHOT') && item.id === 'climax') {add(item.from + s(0.3), 'IMPACT', 0.8, 8, 'climax', true); add(item.from + s(0.3), 'SUB_DROP', 0.5, 8, 'climax', true); if (can.RISER?.length) add(item.from - s(len('RISER')), 'RISER', 0.42, 8, 'climax', false, item.from);}
    else if (item.kind === 'NUMBER' || (item.kind === 'SHOT' && item.id?.startsWith('stack-'))) add(item.from + s(0.35), 'SUB_DROP', 0.45, 4, undefined, true);
    if (item.kind === 'CARD' && item.style === 'TITLE') {add(item.from, 'IMPACT', 0.9, 9, 'title', true); add(item.from, 'SUB_DROP', 0.55, 9, 'title', true);
      const peak = item.from - (props.musicBreak?.frames ?? 0); if ((cinematic || ids.has('RISER')) && can.RISER?.length) add(peak - s(len('RISER')), 'RISER', 0.45, 9, 'title', false, peak);}
  });
  // At most one accent per 1.2 s: the strongest wishes first; the title group always plays together.
  const gap = s(1.2), kept: typeof wish = [], point = (q: SoundWish) => q.endAt ?? q.at;
  for (const w of [...wish].sort((a, b) => b.priority - a.priority || a.at - b.at)) if (!kept.some(q => !(w.group && q.group === w.group) && Math.abs(point(q) - point(w)) < gap)) kept.push(w);
  return kept.sort((a, b) => a.at - b.at).map(({at, sound, volume, hit, endAt}) => ({at, sound, volume, hit, ...(endAt != null ? {endAt} : {})}));
}
/**
 * Lighter tabs: every browser tab decodes each photo it shows at full size, and the 2x sharpened
 * copies are up to ~5,200 px wide. Each photo now gets a copy only as large as this film really shows it — the widest the
 * camera ever draws it (from the planned rigs) or a crop of it (numbers, stacks, widgets, tunnels) at the output size, at 1:1
 * pixels — made once with a high-quality (lanczos) downscale and kept. Sharpness is unchanged (never below 1:1), memory drops.
 */
async function fitSources(store: Store, list: Photo[], purpose: Purpose, props: FilmProps, scale: number, signal?: AbortSignal): Promise<Record<string, string>> {
  const need = new Map<string, number>(), outW = props.width * scale, bump = (id: string, px: number) => need.set(id, Math.max(need.get(id) ?? 0, px));
  const rigs = planRigs(props);
  props.items.forEach((it, i) => {
    if (it.kind === 'SHOT' && it.cutout) {bump(it.photoId, outW * 0.82 * 1.2 / Math.max(0.03, it.cutout.hero.w)); return;}
    if (it.kind === 'SHOT') {const rig = rigs.get(i); if (!rig) {bump(it.photoId, Infinity); return;} let maxS = 0; for (let f = 0; f < it.frames; f += 2) maxS = Math.max(maxS, rig.camera(f).S); bump(it.photoId, rig.cw * maxS * 1.35 * scale);
    }
    else if (it.kind === 'NUMBER' || it.kind === 'WIDGET') bump(it.photoId, outW * 0.85 / Math.max(0.02, it.box.w));
    else if (it.kind === 'STACK') for (const l of it.layers) bump(l.photoId, outW * 0.9 / Math.max(0.02, l.box.w));
    else if (it.kind === 'MORPH') {bump(it.a.photoId, outW * 1.1); bump(it.b.photoId, outW * 1.1);}
    else if (it.kind === 'BRIDGE' && it.photoId && it.box) bump(it.photoId, outW * 2.2 / Math.max(0.03, it.box.w));
  });
  const out: Record<string, string> = {}, t = await tools();
  for (const p of list) {
    const want = need.get(p.id); if (want === undefined || !Number.isFinite(want)) continue;
    const src = sourceOf(p, purpose), width = Math.min(src.w, Math.ceil(want / 128) * 128); if (width >= src.w * 0.87) continue;
    const key = `${src.assetId}:${width}`, fresh = freshPhoto(store, p), kept = fresh.fits?.[key];
    if (kept) {try {store.asset(kept); out[p.id] = kept; continue;} catch {/* made again below */}}
    if (signal?.aborted) throw new AppError('CANCELLED', 'Cancelled.');
    const dir = join(store.root, 'staging', `fit-${randomUUID()}`); await contained(store.root, join(store.root, 'staging')); await mkdir(dir, {recursive: true});
    try {
      const file = join(dir, 'fit.png');
      await run(t.ffmpeg, ['-v', 'error', '-i', await assetPath(store, src.assetId), '-frames:v', '1', '-vf', `scale=${width}:-2:flags=lanczos,format=rgb24`, '-y', file], {signal});
      const a = await commitFile(store, file, 'image/png', {kind: 'PHOTO_FIT', photoId: p.id, from: src.assetId, width});
      const latest = freshPhoto(store, fresh); savePhoto(store, {...latest, fits: {...(latest.fits ?? {}), [key]: a.id}});
      out[p.id] = a.id;
    } catch (error) {if (signal?.aborted) throw error;} finally {await rm(dir, {recursive: true, force: true}).catch(() => {});}
  }
  return out;
}
/**
 * A film's props with everything it draws served to the renderer: the pictures (at their fitted size), plates, masks, clips,
 * the music and the local sound design. The review preview and the final render share it.
 */
async function servedProps(store: Store, props: FilmProps, list: Photo[], music: {assetId: string; start: number} | null, ids: Set<string>, scale: number, fit?: Record<string, string>, signal?: AbortSignal, forbidden: Set<string> = new Set()) {
  // The film's own seed (its plan) rotates its samples, so versions of one request sound different (a file never
  // plays twice in a row, at most twice per film; title and climax hits are never short light hits).
  const seed = parseInt(hashJson({title: props.title, items: props.items.map(i => `${i.kind}:${i.id ?? ''}:${i.frames}`)}).slice(0, 8), 16), can = await filmSounds(store, signal);
  const base: FilmProps = {...props, music: null}, assigned = assignSamples(soundPlan(base, props.purpose, ids, can, forbidden), can, seed).flatMap(({wish, sample}) => {
    if (!sample) return [];
    const w = wish as SoundWish, at = w.endAt != null ? w.endAt - Math.round(sample.seconds * props.fps) : w.at;
    return at >= 0 ? [{at, sound: w.sound, volume: w.volume, sample}] : [];});
  const extra = itemAssets([...props.items]), assets = await serveRenderAssets(store, [...photoAssets(list, props.purpose, fit), ...extra, ...(music ? [music.assetId] : []), ...new Set(assigned.map(a => a.sample.assetId))]);
  const inputProps: FilmProps = {...base, photos: filmPhotos(list, props.purpose, props.width * scale, assets.urls, fit), urls: Object.fromEntries(extra.map(id => [id, assets.urls[id]])),
    music: music ? {url: assets.urls[music.assetId], startSeconds: music.start, frames: props.frames} : null, sfx: assigned.map(a => ({at: a.at, url: assets.urls[a.sample.assetId], volume: a.volume, frames: Math.ceil(a.sample.seconds * props.fps) + 2}))};
  const sounds = assigned.map(a => ({seconds: Math.round(a.at / props.fps * 100) / 100, sound: a.sound, source: a.sample.source, key: a.sample.key, weight: weightOf(a.sample.seconds)}));
  return {inputProps, sounds, hasAudio: !!music || assigned.length > 0, close: () => assets.close()};
}
async function renderFilm(store: Store, props: FilmProps, list: Photo[], music: {assetId: string; start: number} | null, output: string, signal: AbortSignal | undefined, onProgress: (p: number) => void, opts: {tune: Tune; scale: number; ids: Set<string>; fit?: Record<string, string>; onNote?: (text: string) => void; forbidden?: Set<string>}) {
  const {selectComposition} = await import('@remotion/renderer'), serveUrl = await filmBundle(store), served = await servedProps(store, props, list, music, opts.ids, opts.scale, opts.fit, signal, opts.forbidden), inputProps = served.inputProps;
  const browserExecutable = (await findBrowser()) ?? null, t = opts.tune, png = t.maxTextQuality || t.frameFormat === 'PNG', h265 = t.codec === 'H265', useGpu = gpuForRender();
  try {
    const chromiumOptions = useGpu ? {gl: 'angle' as const} : {};
    const composition = await selectComposition({serveUrl, id: 'PhotoFilm', inputProps, browserExecutable, chromiumOptions});
    // Clear text (§16): the composition keeps its layout size and is drawn natively at the output size (scale), frames
    // pass as PNG for maximum text quality; colour stays bt709 yuv420p. Rendered in kept chunks with measured memory.
    const encode = {codec: h265 ? 'h265' as const : 'h264' as const, crf: Math.round(t.crf), preset: t.preset, imageFormat: png ? 'png' as const : 'jpeg' as const, jpegQuality: Math.round(t.jpegQuality)};
    const outW = Math.round(props.width * opts.scale), outH = Math.round(props.height * opts.scale);
    const result = await renderFilmChunked({store, serveUrl, composition, inputProps, browserExecutable, gpu: useGpu, output, outW, outH, scale: opts.scale, encode, hasAudio: served.hasAudio, signal, onProgress, onNote: opts.onNote});
    store.audit('PHOTO_FILM_RENDERED_IN_CHUNKS', {chunks: result.chunks, reused: result.reused, tabs: result.tabs, perTabMiB: result.perTabMiB, outW, outH});
    return {chunks: result.chunks, reused: result.reused, sounds: served.sounds};
  } finally {await served.close();}
}
/** A poster frame (thumbnail) from the strongest settled frame of the version. */
async function posterFrame(store: Store, work: string, props: FilmProps, list: Photo[], name: string) {
  try {
    const {renderStill, selectComposition} = await import('@remotion/renderer'), serveUrl = await filmBundle(store), extra = itemAssets(props.items), assets = await serveRenderAssets(store, [...photoAssets(list, props.purpose), ...extra]);
    try {
      const inputProps: FilmProps = {...props, photos: filmPhotos(list, props.purpose, props.width, assets.urls), urls: Object.fromEntries(extra.map(id => [id, assets.urls[id]])), music: null, sfx: []};
      const strongest = props.items.find(i => i.kind === 'NUMBER') ?? props.items.find(i => i.kind === 'SHOT' && i.pops.some(q => q.result || q.kind === 'COUNT' || q.kind === 'CHART')) ?? props.items.find(i => i.kind === 'SHOT') ?? props.items[0];
      const frame = strongest ? Math.min(props.frames - 1, Math.round(strongest.from + strongest.frames * 0.75)) : 0, out = join(work, `${name}-poster.jpg`), browserExecutable = await findBrowser();
      const composition = await selectComposition({serveUrl, id: 'PhotoFilm', inputProps, browserExecutable});
      await renderStill({serveUrl, composition, inputProps, frame, output: out, imageFormat: 'jpeg', jpegQuality: 88, scale: Math.min(1, 960 / props.width), browserExecutable, overwrite: true, timeoutInMilliseconds: 120_000});
      return (await commitFile(store, out, 'image/jpeg', {kind: 'PHOTO_FILM_POSTER'})).id;
    } finally {await assets.close();}
  } catch {return null;}
}

/** Output size for a resolution choice: every aspect keeps its layout size and renders at a scale (16:9 → 3840×2160 at 2160). */
const outputOf = (aspect: Aspect, resolution: string) => {const [W, H] = ASPECTS[aspect], short = Math.min(W, H), scale = Math.max(1, Number(resolution) / short); return {W, H, scale: Math.round(scale * 1000) / 1000, outW: Math.round(W * scale), outH: Math.round(H * scale)};};

/**
 * The guarded film of a version's stored render plan (the final render, the review, re-renders and the preview use it): the
 * scenes at the chosen frame rate, the shape's order and cuts, the film-level tune, then the combined motion guard.
 */
export function composeFromPlan(plan: RenderPlan, purpose: Purpose, aspect: Aspect, tune: Tune, filmTune: FilmTune, beats: number[], photos: FilmPhoto[], extra: {titleSeconds?: number; ctaSeconds?: number; titleHits?: number[]} = {}): Composed {
  const [W, H] = ASPECTS[aspect], fps = Number(tune.fps) || 30, k = fps / (plan.fps || 30);
  // File names and ids are never on-screen text (titles, captions, labels, cards) — removed here, for every film.
  const scenes = scrubInternalText(plan.scenes.flatMap(s => upgradeItem({...s, frames: Math.max(2, Math.round(s.frames * k))}, plan, tune))), button = plan.button ? {...plan.button, frames: Math.max(2, Math.round(plan.button.frames * k))} as FilmItem : null;
  const cards = {...(extra.titleSeconds ? {titleSeconds: extra.titleSeconds} : {}), ...(extra.ctaSeconds ? {ctaSeconds: extra.ctaSeconds} : {})}, t2 = resolveTune(filmTune, cards);
  const copy = (t: string | null) => t && isInternalName(t) ? null : t, title = copy(plan.title) ?? copy(plan.tagline) ?? '';
  return composeFilm({purpose, fps, tune: t2, scenes, arch: plan.arch, beats, transition: plan.transition, title, tagline: copy(plan.tagline), intro: copy(plan.intro), cta: copy(plan.cta), destination: plan.destination, shape: plan.shape, hook: plan.hook, logo: plan.logo, sting: plan.sting, disclosure: plan.disclosure, finePrint: plan.finePrint ?? null, titleHits: extra.titleHits, cardFootage: plan.cardFootage ?? null, titleStyle: plan.titleStyle, button, loop: plan.loop},
    {purpose, width: W, height: H, fps, photos, style: plan.style, tune: {...filmTune, ...cards}, techniques: plan.techniques, footage: plan.footage, domain: plan.domain, music: null, sfx: [], urls: {}, sharpK: MAX_UPSCALE});
}
/**
 * A re-made part of an existing video: only the given scenes, drawn by the film engine with no
 * title, intro or end card and no music, in the original's background and accent colours, at the size and frame rate
 * closest to the original's (the splice matches them exactly). Returns the rendered file's frames and fps.
 */
export async function renderSegment(store: Store, o: {list: Photo[]; scenes: FilmItem[]; aspect: Aspect; short: number; fps: number; bg: string; accent: string; out: string; signal?: AbortSignal; onProgress: (p: number) => void}) {
  const fps = [24, 30, 60].reduce((b, f) => Math.abs(f - o.fps) < Math.abs(b - o.fps) ? f : b, 30), resolution = o.short > 1440 ? '2160' : o.short > 1080 ? '1440' : '1080';
  const filmTune = cleanTune({resolution, fps: String(fps), maxTextQuality: true, counters: 'OFF'}), tune = resolveTune(filmTune), {scale, outW} = outputOf(o.aspect, resolution);
  const base = RECIPES.PROMO.style, style: FilmStyle = {...base, accent: o.accent, brand: {primary: o.accent, background: o.bg, backgroundTo: o.bg, nebula: [o.bg, o.bg, o.accent], text: '#ffffff'}};
  const plan: RenderPlan = {scenes: o.scenes, style, title: '', tagline: null, intro: null, cta: null, destination: null, shape: null, hook: null, logo: null, sting: null, titleStyle: null, button: null, loop: false, techniques: [], fps, domain: null, arch: null, transition: base.transition, musicQuery: '', footage: {}, disclosure: null};
  const list = o.list.map(p => freshPhoto(store, p)), composed = composeFromPlan(plan, 'PROMO', o.aspect, tune, filmTune, [], filmPhotos(list, 'PROMO', outW));
  const fit = await fitSources(store, list, 'PROMO', composed.props, scale, o.signal);
  await renderFilm(store, composed.props, list, null, o.out, o.signal, o.onProgress, {tune, scale, ids: new Set(), fit});
  return {frames: composed.props.frames, fps: composed.props.fps};
}
/** The on-screen timeline of a composed film: each item's id, kind, seconds and words (for revisions by time range). */
export function timesOf(props: FilmProps): NonNullable<PhotoFilmRecord['sceneTimes']> {
  const words = (it: Record<string, unknown>) => {const parts = [it.text, it.caption, it.value, it.label, ...(Array.isArray(it.lines) ? it.lines : [])].filter((x): x is string => typeof x === 'string' && !!x.trim()); return parts.length ? parts.join(' / ').slice(0, 240) : null;};
  return props.items.map((it, i) => {const o = it as unknown as Record<string, unknown> & {kind: string; from: number; frames: number; id?: string; style?: string};
    return {id: o.id ?? (o.kind === 'CARD' ? `card-${o.style ?? i}` : `${o.kind.toLowerCase()}-${i}`), kind: o.kind, from: Math.round(o.from / props.fps * 1000) / 1000, to: Math.round((o.from + o.frames) / props.fps * 1000) / 1000, words: words(o)};});
}
/** A finished film's scene timeline: the one measured at its render, else composed again from its stored plan (older films). */
export function filmTimes(store: Store, f: PhotoFilmRecord): {times: NonNullable<PhotoFilmRecord['sceneTimes']>; fps: number} | null {
  if (!f.renderPlan) return null;
  const fps = Number(resolveTune(f.tune).fps) || f.renderPlan.fps || 30;
  if (f.sceneTimes?.length) return {times: f.sceneTimes, fps};
  try {const list = f.photoIds.map(pid => photos(store, f.projectId).find(p => p.id === pid)).filter((p): p is Photo => !!p), tune = resolveTune(f.tune);
    const c = composeFromPlan(f.renderPlan, f.purpose, f.aspect, tune, f.tune ?? {}, [], filmPhotos(list, f.purpose, ASPECTS[f.aspect][0])).props; return {times: timesOf(c), fps: c.fps};} catch {return null;}
}
/** A scene as an older build stored it: an AI footage scene, from before video clips existed. */
type LegacyFootageItem = {kind: 'FOOTAGE'; id?: string; from: number; frames: number; footage?: string; caption?: string | null; tin?: string};
const isLegacyFootage = (s: FilmItem | LegacyFootageItem): s is LegacyFootageItem => s.kind === 'FOOTAGE';
/** A stored scene as the item it is now (a legacy AI footage scene becomes a clip). */
function upgradeItem(s: FilmItem | LegacyFootageItem, plan: RenderPlan, tune: Tune): FilmItem[] {
  if (!isLegacyFootage(s)) return [s];
  const old = s; if (!old.footage) return []; // a footage scene without its clip draws nothing (as before)
  return [{kind: 'CLIP', id: s.id, from: s.from, frames: s.frames, asset: old.footage, source: 'FOOTAGE', start: 0, end: plan.footage[old.footage]?.seconds ?? 3, rate: tune.footageSpeed, srcW: 1920, srcH: 1080, view: {x: 0, y: 0, w: 1, h: 1}, track: null, sound: false, caption: old.caption ?? null, ...(s.tin ? {tin: s.tin} : {})}];
}
/** The pictures limited by their own resolution at this output (the camera zooms less there, so the text stays sharp). */
function limitedScreens(plan: RenderPlan, list: Photo[], outW: number, tune: Tune) {
  const out: number[] = [];
  for (const it of plan.scenes) if (it.kind === 'SHOT' && it.pops.length) {const i = list.findIndex(p => p.id === it.photoId); if (i < 0) continue; const p = list[i], need = Math.min(...it.pops.map(q => q.w)) / (it.scene === 'MACRO' ? tune.macroElementWidth : tune.minElementWidth);
    if (sharpWOf(p, outW) > need * 1.05 && !out.includes(i + 1)) out.push(i + 1);}
  return out;
}

// ── Planning, review and render of the versions ──────────────────────────────────────────────────────────────────────
/** What the Director reads about the media in every plan, patch and review (pictures, their reads and facts, the videos). */
function mediaData(list: Photo[], analysis: MediaAnalysis, clips: Clip[], intel?: Map<string, ClipIntel>) {
  return {photos: list.map((p, i) => {const q = analysis.reads.find(r => r.photo === i + 1); return {photo: i + 1, id: p.id, kind: q?.kind ?? 'SCREEN', elements: (p.elements ?? []).map((e, n) => ({element: n + 1, x: e.x, y: e.y, w: e.w, h: e.h, ...(p.elementsSource === 'SUBJECTS' ? {subject: q?.subjects[n]?.label ?? null, cutOut: !!p.masks?.[n]} : {})})),
      bars: (p.bars ?? []).length, fileName: p.name.slice(0, 120), width: p.width, height: p.height, tall: p.height / p.width > 1.3, brightness: p.luma < 70 ? 'dark' : p.luma > 170 ? 'bright' : 'medium', mainColour: p.accent};}),
    photoReads: analysis.reads, clips: clips.map((c, i) => {const v = intel?.get(c.id); return {clip: i + 1, kind: c.kind, name: c.name.slice(0, 80), seconds: Math.round(c.seconds * 10) / 10,
      // Only the clean segments (score ≥ 70) may be used; an already-edited video is a reference (its structure is inspiration, never material).
      ...(v ? {goodSegments: v.segments.filter(g => g.usable).slice(0, 12).map(g => ({from: g.from, to: g.to, score: g.score, best: g.best, action: g.action, text: g.text.slice(0, 80)})), alreadyEdited: v.edited, ...(v.edited ? {referenceStructure: v.structure, rule: 'a reference: use only its clean segments; never its captions, titles or music'} : {})} : {})};}), clipReads: analysis.clips.map(({id: _i, ...r}) => r),
    footage: clips.filter(c => c.kind === 'FOOTAGE').map((c, i) => ({footage: i + 1, name: c.name.slice(0, 80), seconds: c.seconds}))};
}
interface Ctx {store: Store; first: PhotoFilmRecord; list: Photo[]; analysis: MediaAnalysis; clips: Clip[]; brief: FilmBrief | null; profile: StoryProfile; readMap: Map<number, Read>; seen: Seen;
  avoid: Fingerprint[]; titles: string[]; W: number; H: number; destination: string | null; brandLogo: string | null; logoNote?: string | null; openings: Set<string>; signal?: AbortSignal; onStage: (s: string) => void;
  /** Ids the owner's words forbid; the picture order the brief states; whether the film shows paper / backtest results. */ forbidden: Set<string>; ownerOrder: number[]; paper: boolean;
  /** The owner's numbered story mapped to the pictures, and whether the film's voice must be confident (trailer / promo / motivation). */ steps: OwnerStep[]; motivational: boolean;
  /** Each video's intelligence, its useful area, the film's shared grade and each version's style family. */ intel: Map<string, ClipIntel>; crops: Map<string, {x: number; y: number; w: number; h: number}>; grade: FilmGrade | null; families: Map<string, FamilyId>;
  /** A from-scratch version (its brand kit; finance products get the finance honesty rules). */ scratch?: {kit: BrandKit; finance: boolean} | null;
  /** This version's hybrid hero plates — photo id → the moving plate made from that real screenshot. */ plates?: Map<string, {assetId: string; seconds: number}>}
type Asked = {concept: Concept; by: string; repairs: string[]; auto?: boolean};
/** Catalogue ids this film can never use (the owner forbade them, or they need media the film does not have). */
function planSkips(x: Ctx, setup: Awaited<ReturnType<typeof aiSetup>>): Set<string> {
  const skip = new Set<string>(x.forbidden), words = [x.first.instruction ?? '', ...(x.brief?.ownerWords ?? [])].join('\n');
  if (!x.clips.length) skip.add('CLIP');
  if (!/["“”«»„]/.test(words)) skip.add('QUOTE');
  if (!x.list.some(p => p.height > p.width * 1.8)) skip.add('SCROLL');
  const footage = x.clips.some(c => c.kind === 'FOOTAGE') || setup.canPay.includes('video') || /stock|engine on this PC/.test(setup.missingMaterial);
  if (!footage) for (const id of ['AI_BACKDROP', 'AI_SCENE', 'AI_PLATE']) skip.add(id);
  return skip;
}
/** The plan's one labelled contact sheet (made once per film's pictures), when every picture has its read. */
const sheets = new WeakMap<object, Promise<Array<{id: string; sha256: string; path: string}> | null>>();
function sheetOf(x: Ctx) {
  if (!x.first.consentId || x.list.length < 2 || x.analysis.reads.length < x.list.length) return Promise.resolve(null);
  let got = sheets.get(x.seen); if (!got) {got = (async () => {const dir = join(x.store.root, 'cache', `sheet-${randomUUID()}`); await mkdir(dir, {recursive: true}); try {return await planSheets(x.store, x.list, dir, x.first.consentId!);} catch {return null;} finally {await rm(dir, {recursive: true, force: true}).catch(() => {});}})(); sheets.set(x.seen, got);}
  return got;
}
const AI_FOOTAGE_SCENES = new Set(['AI_SCENE', 'AI_BACKDROP', 'AI_PLATE']);
/**
 * Missing material in a film of the owner's media: the plan's aiShots that a scene places go through the cost
 * router — reused, the chosen paid model after the owner's cost card, free stock, this PC — and join this version's clips.
 * A shot that is not made is left out (a backdrop flies over its picture instead). A version with nothing paid says why
 * in one chat line (its free card). Returns the version's own context and the plan with the new footage numbers.
 */
async function fillGaps(x: Ctx, film: PhotoFilmRecord, variant: number, concept: Concept, work: string): Promise<{x: Ctx; concept: Concept; notes: string[]}> {
  const {store, first} = x, notes: string[] = [], before = x.clips.filter(c => c.kind === 'FOOTAGE').length, specs = (concept.aiShots ?? []).slice(0, 4);
  const placed = new Set(concept.shots.filter(s => AI_FOOTAGE_SCENES.has(s.scene) && s.footage && s.footage > before).map(s => s.footage! - before));
  const use = specs.flatMap((spec, k) => placed.has(k + 1) ? [{k, spec}] : []), famId = x.families.get(film.id) ?? 'SMOOTH_3D', fam = FAMILIES[famId];
  const ai = projectAi(store, first.projectId), preset = presetById(ai.preset) ?? presetForFamily(famId);
  // Hero plates and brand clips are planned AFTER the plan is final (finalClips).
  const hybrid: AiNeed[] = [], cardNotes: string[] = [], freeOnly = NO_PAID.test(film.instruction ?? '');
  const made = await makeAiShots({store, projectId: first.projectId, filmId: film.id, aspect: first.aspect, fam, consentId: first.consentId ?? null, work, signal: x.signal, onStage: x.onStage, variant, ownerClipCount: x.clips.length},
    {title: `Version ${variant + 1}`, specs: use, extra: hybrid, plan: concept, preset, notes, cardNotes, ...(freeOnly ? {mode: 'FREE' as const} : {}), reason: use.length || hybrid.length ? null : specs.length ? 'the plan placed none of its AI shots' : 'your pictures cover every scene'});
  const shots = concept.shots.flatMap(s => {
    if (!AI_FOOTAGE_SCENES.has(s.scene) || !s.footage || s.footage <= before) return [s];
    const n = made.keptFor.get(s.footage - before); if (n) return [{...s, footage: before + n}];
    return s.scene === 'AI_SCENE' ? [] : [{...s, scene: 'FLY' as ConceptShot['scene'], footage: null}];
  });
  if (!made.footage.length && !made.plates.size) return {x, concept: {...concept, shots}, notes};
  const vx: Ctx = {...x, clips: [...x.clips, ...made.footage], intel: new Map([...x.intel, ...made.intel]), analysis: {...x.analysis, clips: [...x.analysis.clips, ...made.clipReads]}, plates: made.plates};
  return {x: vx, concept: {...concept, shots}, notes};
}
/** The owner's "no paid video" (or "free only") for one request: nothing is paid for that film. */
const NO_PAID = /\b(no|without|don'?t use|skip)\s+(paid|ai)\s+(video|clips?|footage|shots?|motion)\b|\bfree only\b|\bno paid\b/i;
/**
 * Once the version's plan is FINAL:
 * - hero plates only for pictures the final plan shows in a plain fly-over (never under a cut-out's blur), and there the plate
 *   is the picture on screen for its first 2 s, before the screen's data comes alive — never a hidden background;
 * - the BRAND CLIP LIBRARY: an intro clip (behind the opening line) and a logo background (behind the title and the call to
 *   action), made once per brand on the owner's approval and kept in the mood library with their tags; every later film
 *   reuses them first at $0 ("reused"). A new one is made only when the library holds none or the owner asks for a new one.
 * - "no paid video" (or Free mode) for the request: nothing here.
 */
async function finalClips(x: Ctx, film: PhotoFilmRecord, variant: number, v: Version, work: string) {
  const {store, first} = x, ai = projectAi(store, first.projectId), wish = film.instruction ?? '';
  if (ai.mode === 'FREE' || NO_PAID.test(wish) || x.scratch) return;
  const fps = v.plan.fps || 30, famId = x.families.get(film.id) ?? 'SMOOTH_3D', fam = FAMILIES[famId], preset = presetById(ai.preset) ?? presetForFamily(famId);
  const b = brandOf(store, first.projectId), accent = first.brandOverride?.primary ?? b.primary, aspect = first.aspect === '9:16' ? '9:16' as const : first.aspect === '16:9' ? '16:9' as const : '1:1' as const;
  const limits = await imageLimits(store, ai.models.VIDEO ?? null), cardNotes: string[] = [], needs: AiNeed[] = [];
  const shots = v.plan.scenes.filter((s): s is FilmShot => s.kind === 'SHOT' && !s.cutout && s.scene !== 'MONTAGE' && s.pops.some(q => q.widget));
  const ranked = shots.map(s => {const k = x.list.findIndex(p => p.id === s.photoId), p = x.list[k]; return {s, p, k, info: p ? Math.max(0, ...s.pops.map(q => infoValue(q, {...p, numberBoxes: [], chartBoxes: p.bars ?? []}))) : 0};})
    .filter(r => !!r.p && !r.p.mockup).sort((m, n) => n.info - m.info);
  const chosen: typeof ranked = [];
  for (const r of ranked) {
    if (chosen.length >= (ai.mode === 'BEST' ? 4 : 3) || chosen.some(c => c.p.id === r.p.id)) continue;
    const fit = plateShape(r.p.width, r.p.height, first.aspect, limits); if (!fit.ok) {cardNotes.push(`Hero motion for picture ${r.k + 1} is not planned: ${fit.why} (nothing is charged for it).`); continue;}
    chosen.push(r);
  }
  for (const r of chosen) needs.push({ref: `H${r.k + 1}`, kind: 'VIDEO', hybrid: true, photoId: r.p.id, imagePath: await assetPath(store, r.p.assetId), imageSize: {w: r.p.width, h: r.p.height}, stage: b.background, label: `Hero motion: picture ${r.k + 1} (on screen 2 s, then its data comes alive)`, seconds: 4, hero: true, subject: 'the product interface', mood: 'cinematic', aspect,
    prompt: `Slow cinematic dolly and gentle orbit over this exact interface as a tilted 3D surface, shallow depth of field, thin light streams in the brand colour ${accent} flowing along the panel edges into the main card, a soft glow on it, deep navy and black surroundings, smooth premium motion. Keep the layout as it is; do not add or change any text, logos or numbers.`});
  const fresh = /\bnew\s+(brand\s+)?(intro|clips?|backgrounds?|logo background|video)\b/i.test(wish);
  const brandPrompt = (use: string) => `Abstract cinematic ${use} for a brand film: slow flowing light ribbons and soft particles in ${b.primary}${b.secondary ? ` and ${b.secondary}` : ''} on a deep ${b.background} stage, gentle camera drift, shallow depth of field, premium and clean. No text, no letters, no logos, no numbers, no people.`;
  const uses = [...(v.plan.scenes[0]?.kind === 'TYPE' ? [{ref: 'B1', use: 'intro', label: 'Brand intro clip (behind the opening line)'}] : []), {ref: 'B2', use: 'logo background', label: 'Brand logo background (behind the title and the call to action)'}];
  for (const u of uses) needs.push({ref: u.ref, kind: 'VIDEO', label: u.label, prompt: brandPrompt(u.use), seconds: 4, hero: true, subject: `brand ${u.use}`, mood: 'cinematic', aspect, fresh, brandUse: u.use});
  if (!needs.length) return;
  const made = await makeAiShots({store, projectId: first.projectId, filmId: film.id, aspect: first.aspect, fam, consentId: first.consentId ?? null, work, signal: x.signal, onStage: x.onStage, variant: variant + 100, ownerClipCount: x.clips.length},
    {title: `Version ${variant + 1} · hero motion and brand clips`, specs: [], extra: needs, plan: {scenes: v.plan.scenes.length}, preset, notes: [], cardNotes, reason: null});
  const scenes = v.plan.scenes.map(s => {if (s.kind !== 'SHOT' || !chosen.some(c => c.s === s)) return s; const pl = made.plates.get(s.photoId); if (!pl) return s;
    return {...s, aiPlate: pl.assetId, frames: Math.max(s.frames, Math.round(3.6 * fps)), tune: {...(s.tune ?? {}), liveDelay: Math.max(Number(s.tune?.liveDelay ?? 0), 2)}} as FilmItem;});
  const intro = made.brandClips.get('B1') ?? null, logo = made.brandClips.get('B2') ?? null, extra = [...made.plates.values(), ...(intro ? [intro] : []), ...(logo ? [logo] : [])];
  v.plan = {...v.plan, scenes, cardFootage: {intro: intro?.assetId ?? null, logo: logo?.assetId ?? null}, footage: {...v.plan.footage, ...Object.fromEntries(extra.map(q => [q.assetId, {seconds: q.seconds}]))}};
  patchFilm(store, film.id, {renderPlan: v.plan});
}
/**
 * One plan from the Director: one version (shape, scenes) for this archetype and combination, from the brief and the reads.
 * a film always gets made: the answer is read leniently (trims noted); one repair names the exact issues;
 * then ONE compact retry (6 techniques, the short catalogue); then the LOCAL auto plan from the brief and the analysis.
 */
async function askPlan(x: Ctx, o: {archetype: Archetype | null; combo: ReturnType<typeof combinations>[number]; requested: string[]; extra: Record<string, unknown>; tag: string; ladder?: boolean; family?: FamilyId | null}): Promise<Asked> {
  const {store, first} = x, pops = RECIPES[first.purpose].pops, project = store.project(first.projectId), setup = await aiSetup(store, first.projectId), skip = planSkips(x, setup), sheet = await sheetOf(x);
  const ask = (compact: boolean) => askJson(store, first.projectId, {schema: z.object({variants: z.array(conceptSchema(x.profile)).min(1).max(1)}).strict(), system: planInstructions(x.profile, compact, skip), tag: compact ? `${o.tag}-compact` : o.tag, consentId: first.consentId ?? null, images: sheet ?? x.seen.map(s => s.asset),
    request: {kind: 'PHOTO_FILM_CONCEPTS_V4', ...(sheet ? {pictures: `${sheet.length === 1 ? 'ONE attached image: a contact sheet' : `${sheet.length} attached contact sheets`} of every picture — each tile is titled "Picture N" (N = the photo number) with its elements outlined and numbered as in photoReads.`} : {}), purpose: first.purpose, direction: `${RECIPES[first.purpose].brief} Bring up to ${pops} element${pops > 1 ? 's' : ''} of a picture to life per fly-over.`, versions: 1, combos: [o.combo], creativeSeed: randomUUID(),
      avoid: compact ? [] : avoidOf(x.avoid), avoidTitles: x.titles.slice(0, 12), requestedTechniques: o.requested.slice(0, compact ? 6 : 12).map(id => ({id, label: TECHNIQUE.get(id)?.label ?? id})), forbiddenTechniques: [...x.forbidden].map(id => ({id, label: TECHNIQUE.get(id)?.label ?? id, rule: 'never use'})), brandLogo: !!x.brandLogo, brief: x.brief ? briefForDirector(x.brief) : {seconds: null},
      ...(x.steps.length ? {ownerStory: {rule: 'The owner\'s story, in this order. Their lines are used VERBATIM on their steps (the engine places them); write copy only for steps without lines, in a confident, energetic voice.', steps: x.steps.map(s => ({step: s.n, name: s.name, kind: s.kind, picture: s.picture, climax: s.climax, ownerLines: s.lines}))}} : {}),
      ...(o.family ? {styleFamily: familyBrief(FAMILIES[o.family]), treatmentRule: 'Write the TREATMENT first (concept, family = styleFamily.family, emotional arc, music direction, ONE signature move), then plan every scene to follow it: the family\'s camera set, transitions, type styles, highlight style, pacing and music mood. The owner\'s story order and copy lines still win.'} : {}),
      ...(o.archetype ? {trailerArc: TRAILER_ARC, archetypes: [{variant: 1, name: ARCHETYPE[o.archetype].label, grammar: ARCHETYPE_GRAMMAR[o.archetype], copyVoice: x.motivational && !wantsCautious(first.instruction) ? RECIPE_VOICE : ARCHETYPE[o.archetype].voice, cameraSet: ARCHETYPE_MIX[o.archetype].cameras, sceneMix: ARCHETYPE_MIX[o.archetype].scenes}]} : {}), ...(compact ? {compact: 'Keep the answer short: 6-10 scenes, short words, only the fields of the schema.'} : {}), ...o.extra},
    data: {projectTitle: project.title, goal: projectGoal(project), ownerWishes: first.instruction, aiSetup: setup, ...mediaData(x.list, x.analysis, x.clips, x.intel)},
    repair: 'Your previous answer did not match the required JSON schema (exactly 1 variant, every field present, catalogue ids exactly as listed). Return only that JSON object.'}, x.signal);
  const done = (got: Awaited<ReturnType<typeof ask>>, extra: string[] = []): Asked => ({concept: normalizeConcept(got.data.variants[0]), by: got.by, repairs: [...extra, ...got.repairs.map(r => `Director answer: ${r}`)]});
  if (o.ladder === false) return done(await ask(false));
  let first0: unknown = null;
  try {return done(await ask(false));} catch (error) {if (x.signal?.aborted) throw error; first0 = error;}
  const why = (e: unknown) => e instanceof Error ? e.message.slice(0, 220) : 'unknown error';
  x.onStage('The plan did not fit its form — asking the Director once more with a shorter request · 12 %');
  store.audit('PHOTO_FILM_PLAN_COMPACT_RETRY', {projectId: first.projectId, tag: o.tag, reason: why(first0)});
  try {return done(await ask(true), [`the first plan could not be used (${why(first0)}); a compact retry was asked`]);}
  catch (error) {
    if (x.signal?.aborted) throw error;
    // The local auto plan: the brief's story and the analysis — clearly marked, never a silent stand-in.
    x.onStage('Planning on this PC from your brief (auto plan) · 13 %');
    const accent = first.brandOverride?.primary ?? brandOf(store, first.projectId).primary;
    const title = x.brief?.preserve.find(p => /\b(name|title|brand)\b/i.test(p))?.replace(/\b(name|title|brand|logo)\b/gi, '').trim() || project.title;
    const made = fallbackConcept({pictures: x.list, reads: x.analysis.reads, brief: x.brief, profile: x.profile, arch: o.archetype, title, ownerWords: [first.instruction ?? '', ...(x.brief?.ownerWords ?? [])].join('\n'), accent, musicQuery: ownerMusicWords(first.instruction) || (o.archetype ? ARCHETYPE[o.archetype].music : RECIPES[first.purpose].music)});
    store.audit('PHOTO_FILM_AUTO_PLAN', {projectId: first.projectId, filmTag: o.tag, reasons: [why(first0), why(error)]});
    return {concept: made.concept, by: 'auto plan (this PC)', auto: true, repairs: [`the Director's plan could not be used after one repair and a compact retry (${why(error)}): the film was planned on this PC from your brief — an "auto plan"`, ...made.notes]};
  }
}
/**
 * Every concept the Director returns (plan, review patch, revision) is made safe the same way — forbidden ids
 * out, scenes moved to the picture that really holds their numbers, and no "live / real money / guaranteed" on paper results.
 */
function safeConcept(x: Ctx, c: Concept, notes: string[]): Concept {
  let out = stripForbidden(c, x.forbidden, notes);
  // Retired ids (the engine no longer makes them) leave too, so they are never reported as used.
  const retired = usedIds(out).filter(id => RETIRED.has(id)); if (retired.length) {out = stripForbidden(out, RETIRED, []); notes.push(`removed from the Director's plan — the engine no longer makes ${retired.join(', ')}`);}
  out = groundShots(out, x.readMap, photo => x.list[photo - 1]?.elements ?? [], notes);
  // A from-scratch film states no figures or claims the owner did not give (every plan, patch and revision).
  if (x.scratch) out = scratchCopy(out, [x.first.instruction ?? '', ...(x.brief?.ownerWords ?? [])].join('\n'), notes);
  return x.paper ? paperCopy(out, notes) : out;
}
/** The recipe runs for trailers, promos and motivational films (the tune can switch it off). */
const recipeOn = (purpose: Purpose, tune: Tune) => tune.recipe && purpose !== 'PRODUCT';
/** The length the recipe's rhythm is made for: the brief's range ("30-35 second") midpoint, else its seconds, inside the tune's limits. */
export function targetSeconds(instruction: string | null | undefined, briefSeconds: number | null | undefined, tune: Tune) {
  const m = /(\d{1,3})\s*(?:-|–|to)\s*(\d{1,3})\s*(?:s\b|sec|second)/i.exec(instruction ?? ''), T = m ? (Number(m[1]) + Number(m[2])) / 2 : briefSeconds ?? (tune.filmMinSeconds + tune.filmMaxSeconds) / 2;
  return Math.min(tune.filmMaxSeconds, Math.max(tune.filmMinSeconds, T));
}
const boxesOverlap = (a: {x: number; y: number; w: number; h: number}, b: {x: number; y: number; w: number; h: number}) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** The largest part of a box that holds no losing figure (cut beside / above / below each one); null when under 30 % is left. */
export function trimAway(box: {x: number; y: number; w: number; h: number}, losses: Array<{x: number; y: number; w: number; h: number}>) {
  let b = {...box};
  for (let pass = 0; pass < 6; pass++) {
    const l = losses.find(q => boxesOverlap(b, q)); if (!l) break;
    const parts = [{...b, w: l.x - b.x}, {...b, x: l.x + l.w, w: b.x + b.w - l.x - l.w}, {...b, h: l.y - b.y}, {...b, y: l.y + l.h, h: b.y + b.h - l.y - l.h}].filter(q => q.w > 0.01 && q.h > 0.01);
    if (!parts.length) return null; b = parts.sort((m, n) => n.w * n.h - m.w * m.h)[0];
  }
  return !losses.some(q => boxesOverlap(b, q)) && b.w * b.h >= box.w * box.h * 0.3 ? b : null;
}
const STATUS_LABEL =/^(completed?|finished|done|status|running|ready|success(ful)?|ok)$/i;
/**
 * The climax numbers of a picture — the owner's named values first, then the strongest; the top one
 * must rank ≥ 90. Each value is verified: OCR-checked in the analysis, else re-read once on a 3× crop of its element, else
 * found by reading every element at 3× (its smallest element that holds the digits becomes the receipt). A value OCR cannot
 * check here (no OCR) is used only when the analysis read it on its own element. Never a crop that touches a losing figure.
 */
const figureCache = new WeakMap<Ctx, Map<number, Array<{x: number; y: number; w: number; h: number}>>>();
/**
 * The losing FIGURES of a picture. The pixel detector marks red / orange areas; each one is read with OCR (padded,
 * 4×). A mark whose words hold no digit, or only values the owner named in the brief, is not a losing figure (a coloured arc
 * behind a gain, a value the owner asked to show); a mark OCR cannot read stays a loss (never assumed safe).
 */
async function figureLosses(x: Ctx, pic: number) {
  let cache = figureCache.get(x); if (!cache) {cache = new Map(); figureCache.set(x, cache);}
  const kept = cache.get(pic); if (kept) return kept;
  const p = x.list[pic - 1], losses = p?.losses ?? []; if (!p || !losses.length) {cache.set(pic, losses); return losses;}
  const owner = new Set(x.steps.flatMap(s => s.numbers).map(v => digitsOf(v)).filter(d => d.length >= 2));
  const read = await ocrBoxes(x.store, p, losses.map(l => ({x: Math.max(0, l.x - l.w * 0.3), y: Math.max(0, l.y - l.h * 0.3), w: Math.min(1, l.w * 1.6), h: Math.min(1, l.h * 1.6)})), 4);
  // A red mark whose words read as a loss (a red BEFORE header, "down", "declined") stays a loss without digits too.
  const out = losses.filter((_, i) => {const t = read?.[i] ?? ''; if (!t.trim()) return true; if (/\b(before|loss(es)?|lost|losing|down|declin\w*|drop(ped)?|fell|negative|worse)\b/i.test(t) || fallingPair(t)) return true; const vals = (t.match(/[+\-−]?[$€£]?\d[\d,.]*%?/g) ?? []).map(v => digitsOf(v)).filter(d => d.length >= 2); return vals.length > 0 && !vals.every(d => [...owner].some(o => holdsDigits(o, d) || holdsDigits(d, o)));});
  cache.set(pic, out); return out;
}
async function climaxProofs(x: Ctx, step: OwnerStep | null, pic: number): Promise<Proof[]> {
  const p = x.list[pic - 1], read = x.readMap.get(pic); if (!p || !read) return [];
  // A proof crop never shows a losing figure — the red marks OCR keeps and the elements whose text reads as a loss.
  const wish = x.first.instruction, els = p.elements ?? [], losses = [...await figureLosses(x, pic), ...(wantsLosses(wish) ? [] : await semanticLosses(x.store, p, read.facts, wish).catch(() => []))], out: Proof[] = [];
  let texts: string[] | null | undefined;
  const subject = step ? /^([^:]{3,40}):/.exec(step.text)?.[1]?.trim() ?? null : null;
  for (const c of climaxCandidates(step, read).slice(0, 8)) {
    if (out.length >= 3) break;
    if (!out.length && c.rank < 90 && !c.owner) continue;
    let box = c.element > 0 ? els[c.element - 1] : undefined, how = c.verified ? 'verified by OCR' : '';
    if (!how || !box) {
      texts ??= await ocrBoxes(x.store, p, els, 3);
      const holding = texts ? els.map((b, i) => ({b, ok: holdsDigits(texts![i], c.value)})).filter(h => h.ok && !losses.some(l => boxesOverlap(h.b, l))).sort((m, n) => m.b.w * m.b.h - n.b.w * n.b.h) : [];
      if (box && holding.some(h => h.b === box)) how ||= 're-read on a 3× crop';
      else if (holding[0]) {box = holding[0].b; how ||= c.element > 0 ? 'found in another element on a 3× re-read' : 'found and re-read on a 3× crop';}
      else if (!texts && box && c.element > 0) how = 'from the verified analysis of its element (OCR not available here)';
      else if (texts) {const at = await locateValue(x.store, p, c.value); if (at) {box = at; how ||= 'found on the screen by a tiled 3× OCR read';}}
    }
    // A receipt next to a losing figure (a red "before" box beside the gain) is trimmed away from it — cropping, never masking —
    // and kept only when OCR still reads the value in the trimmed crop.
    if (box && how && losses.some(l => boxesOverlap(box!, l))) {
      const trimmed = trimAway(box, losses), read = trimmed ? await ocrBoxes(x.store, p, [trimmed], 3) : null;
      if (trimmed && read && holdsDigits(read[0], c.value)) {box = trimmed; how += ', trimmed clear of a losing figure';} else box = undefined;
    }
    if (!box || !how || losses.some(l => boxesOverlap(box!, l)) || out.some(o => digitsOf(o.value) === digitsOf(c.value))) continue;
    const label = c.label && !STATUS_LABEL.test(c.label.trim()) ? c.label : subject;
    out.push({value: moneyFormat(c.value), label, box, rank: c.rank, how, picture: pic, owner: c.owner});
  }
  return out;
}
/** Money with its sign first — "$+557.94" → "+$557.94", "$-3" → "−$3" (the value itself is never changed). */
export const moneyFormat = (v: string) => v.replace(/^([$€£¥])\s*([+\-−])\s*/, (_m, c: string, s: string) => `${s === '-' ? '−' : s}${c}`);
/** A plan through the trailer recipe (owner lines verbatim, cut-out cards, the climax numbers, the rhythm). */
async function withRecipe(x: Ctx, plan: RenderPlan, filmTune: FilmTune, film: PhotoFilmRecord): Promise<{plan: RenderPlan; filmTune: FilmTune; notes: string[]}> {
  const tune = resolveTune(filmTune, film.tune ?? {});
  if (!recipeOn(x.first.purpose, tune)) return {plan, filmTune, notes: []};
  const wish = film.instruction ?? '', T = targetSeconds(wish, x.brief?.seconds, tune), climax = x.steps.find(s => s.climax && s.picture) ?? null;
  let proofs: Proof[] = [];
  if (x.scratch) proofs = []; // Illustrative mockup numbers are never a climax proof
  else if (climax) proofs = await climaxProofs(x, climax, climax.picture!);
  // A number the owner names in the brief or the chat ("+108.1% as the big climax") is the climax
  // when it is verified on a screen — ranking decides only when the owner named none (or none of theirs is on a screen).
  if (!x.scratch && !proofs.some(q => q.owner)) {
    const named = valuesIn([wish, ...(x.brief?.ownerWords ?? [])].join('\n')).filter(v => /[%$€£¥+\-−]/.test(v));
    for (const [pic, r] of x.readMap) {
      if (!named.length || !r.facts.numbers.some(n => named.some(v => sameNumber(v, n.value)))) continue;
      const got = await climaxProofs(x, {n: 0, name: '', text: '', kind: 'PICTURE', lines: [], numbers: named, picture: pic, climax: true}, pic);
      if (got[0]?.owner) {proofs = got; break;}
    }
  }
  // The owner's number is on a screen but no read holds it (e.g. inside a ring) — a tiled OCR search finds it.
  if (!x.scratch && !proofs.some(q => q.owner)) {
    const named = valuesIn([wish, ...(x.brief?.ownerWords ?? [])].join('\n')).filter(v => /[%$€£¥+\-−]/.test(v)).slice(0, 2);
    search: for (const v of named) for (const [k, p] of x.list.entries()) {
      if (p.mockup) continue; const box = await locateValue(x.store, p, v).catch(() => null); if (!box) continue;
      const losses = await figureLosses(x, k + 1); if (losses.some(l => boxesOverlap(box, l))) continue;
      const el = (p.elements ?? []).filter(o => o.x <= box.x + 0.005 && o.y <= box.y + 0.005 && o.x + o.w >= box.x + box.w - 0.005 && o.y + o.h >= box.y + box.h - 0.005 && o.w * o.h <= 0.25).sort((m, n) => m.w * m.h - n.w * n.h)[0];
      proofs = [{value: moneyFormat(v.replace(/\s+/g, '')), label: null, box: el ?? box, rank: 100, how: 'your number, found on the screen by a tiled OCR read', picture: k + 1, owner: true}, ...proofs.filter(q => !sameNumber(q.value, v))];
      break search;
    }
  }
  if (!proofs.length && !climax && !x.scratch) {const best = [...x.readMap.values()].map(r => ({r, top: Math.max(-1, ...r.facts.numbers.map(n => rankNumber(n.value, n.label)))})).sort((a, b) => b.top - a.top)[0]; if (best && best.top >= 90) proofs = await climaxProofs(x, null, best.r.photo);}
  const out = outputOf(x.first.aspect, String(tune.resolution)), outW = out.W, maxK = MAX_UPSCALE / out.scale / (1 + tune.cutDrift);
  x.onStage('Reading the red marks on your screenshots (only real losing figures are kept out) · 16 %');
  // The red marks OCR keeps plus every element whose own text reads as a loss.
  const pictures: Array<Photo & {numberBoxes?: Box[]; chartBoxes?: Box[]}> = []; for (const [k, p] of x.list.entries()) {const read = x.readMap.get(k + 1), els = p.elements ?? [];
    pictures.push({...p, losses: [...await figureLosses(x, k + 1), ...(wantsLosses(wish) ? [] : await semanticLosses(x.store, p, read?.facts, wish).catch(() => []))],
      // Where the read numbers sit and the screen's charts / bars.
      numberBoxes: (read?.facts.numbers ?? []).map(n => n.element > 0 ? els[n.element - 1] : undefined).filter((b): b is Box => !!b), chartBoxes: p.bars ?? []});}
  // A hero too small for 45 % of the frame within the 1.25× rule gets a sharper copy of its crop and may grow to 2×.
  const enlargedK = MAX_ENLARGED / out.scale / (1 + tune.cutDrift), enlarge = async (pic: number, box: Box) => {const p = x.list[pic - 1]; return p && !p.mockup ? enlargeHero(x.store, p, box, x.signal) : null;};
  // Each proof's own value line, its plate colour and whether that plate would be invisible.
  for (const q of proofs) {const p = q.picture ? x.list[q.picture - 1] : undefined; if (!p || q.line) continue; const at = await numberLine(x.store, p, q.box).catch(() => null); if (at) Object.assign(q, {line: at.line, bg: at.bg, fg: at.fg, uniform: at.uniform}); else {const lr = await liveRead(x.store, p, q.box).catch(() => null); if (lr) q.bg = lr.bg;}}
  const r = await applyRecipe(plan.scenes, {fps: plan.fps, tune, T, W: outW, photoIds: x.list.map(p => p.id), pictures, reads: x.analysis.reads, steps: x.steps, cautious: wantsCautious(wish), motivational: x.motivational, proofs, maxK, H: out.H, enlargedK, enlarge,
    textHeight: async (pic, box) => {const p = x.list[pic - 1]; const rows = p ? await textRows(x.store, p, box).catch(() => null) : null; return rows ? rows.tallest : null;},
    liveRead: async (pic, box) => {const p = x.list[pic - 1]; return p && !p.mockup ? liveRead(x.store, p, box).catch(() => null) : null;}}, {intro: plan.intro, title: plan.title, tagline: plan.tagline, cta: plan.cta});
  const requestedBars = (film.requested ?? []).includes('LETTERBOX') || /\b(letterbox|cinema bars|black bars)\b/i.test(wish);
  // The confident voice: a cold archetype voice leaves the film's style (its display font stays the same).
  const style = {...plan.style, letterbox: requestedBars, ...(x.motivational && plan.style.voice === 'FINCHER_COLD' && !wantsCautious(wish) ? {voice: 'KINETIC_IMPERATIVE', font: plan.style.font ?? 'SPACE_GROTESK'} : {})};
  const merged: FilmTune = {...filmTune, ...r.filmTune, ...(requestedBars ? {letterbox: 'ON'} : {}), ...(film.tune ?? {})};
  // Every number shown keeps its sign first ("+$557.94", never "$+557.94").
  const scenes = r.scenes.map(it => it.kind === 'NUMBER' ? {...it, value: moneyFormat(it.value)} : it.kind === 'SHOT' && x.plates?.has(it.photoId) ? {...it, aiPlate: x.plates.get(it.photoId)!.assetId} : it);
  return {plan: {...plan, scenes, intro: r.intro, title: r.title ?? plan.title, tagline: r.tagline, cta: r.cta, style, ownerLines: r.ownerLines, climaxId: r.climaxId, recipeSeconds: T}, filmTune: merged, notes: [`trailer recipe: ${Math.round(T * 10) / 10} s target · ${r.ownerLines.length} owner line${r.ownerLines.length === 1 ? '' : 's'} used verbatim`, ...r.notes]};
}
interface Version {film: PhotoFilmRecord; plan: RenderPlan; concept: Concept | null; build: BuildCtx | null; tune: FilmTune; ids: Set<string>}
/** A version's plan from a concept: the story rules, the repairs, the look, the scenes against the real pixels, the coverage. */
async function prepareVersion(x: Ctx, film: PhotoFilmRecord, raw: Concept, by: string | null, retry: ((extra: Record<string, unknown>, tag: string) => Promise<Concept>) | null, asked?: {repairs: string[]; auto?: boolean}): Promise<Version> {
  const {store, first, list, profile, readMap} = x, clean = cleanFor(profile);
  // Forbidden ids never count as requested; at most 12 requested ids are the Director's to place (ranked by the brief).
  const arch = first.purpose === 'TRAILER' ? archetypeOf(film) : null, A = arch ? ARCHETYPE[arch] : null, requestedHere = [...new Set([...(film.requested ?? []), ...matchTechniques(film.instruction)])].filter(id => !x.forbidden.has(id));
  const {sent, held} = rankRequested(requestedHere, film.instruction, 12), pre: string[] = [...(asked?.repairs ?? [])];
  // Whatever the Director returned: forbidden ids out, and backtest / paper results never called live (each change noted).
  const safe = (c: Concept) => {const notes: string[] = [], out = safeConcept(x, c, notes); for (const n of notes) if (!pre.includes(n)) pre.push(n); return out;};
  const lintOf = (c: Concept) => lintPlan(c, {arch, portrait: x.H > x.W, requested: sent, profile, reads: readMap, ownerOrder: x.ownerOrder});
  let c1 = enforceStory(safe(raw), list.length, first.purpose, profile, readMap, x.ownerOrder), lint = lintOf(c1);
  // lintPlan (§3): repairs before render; a requested technique the plan misses gets one repair ask.
  if (lint.missing.length && retry) {
    x.onStage(`Placing the techniques you asked for (${lint.missing.join(', ')}) · 14 %`);
    try {const again = await retry({previousPlan: raw, coverage: {missing: lint.missing.map(id => ({id, label: TECHNIQUE.get(id)?.label})), rule: 'Keep the plan and place every missing id where it fits; whatever you cannot place is reported automatically.'}}, 'coverage');
      c1 = enforceStory(safe(again), list.length, first.purpose, profile, readMap, x.ownerOrder); lint = lintOf(c1);} catch (error) {if (x.signal?.aborted) throw error;}
  }
  let c0 = lint.concept;
  // A version never opens on the same picture as an earlier one of the batch when another valid opening exists.
  const openKey = (s: ConceptShot | undefined) => s ? `${s.scene}:${s.scene === 'CLIP' ? `c${s.clip}` : s.photo}` : '';
  if (x.openings.has(openKey(c0.shots[0]))) {const alt = c0.shots.findIndex((q, j) => j > 0 && !x.openings.has(openKey(q)) && (q.scene === 'TYPE' || isEvidence(q) && !q.highlights.some(h => h.kind === 'COUNT' || h.shows === 'RESULT') && (!readMap.get(q.photo)?.stage || profile.open.includes(readMap.get(q.photo)!.stage)))); if (alt > 0) c0 = {...c0, shots: [{...c0.shots[alt], beat: 'HOOK'}, ...c0.shots.filter((_, j) => j !== alt)]};}
  x.openings.add(openKey(c0.shots[0]));
  // Neon type only when the owner asked for it.
  const noNeon = <T extends string | null | undefined>(t: T): T => (t === 'NEON_FLICKER' && !requestedHere.includes('NEON_FLICKER') ? 'SLAM' : t) as T;
  let c: Concept = {...c0, textStyle: noNeon(c0.textStyle), shots: c0.shots.map(s => ({...s, textStyle: noNeon(s.textStyle)})), cta: film.cta ?? c0.cta, title: PLACEHOLDER.test(c0.title.trim()) ? (clean(first.instruction?.split(/[,.\n]/)[0]) ?? 'Coming soon') : c0.title, musicQuery: musicWords(c0.musicQuery) || RECIPES[first.purpose].music};
  // The version's style family shapes the plan (cameras, transitions, type, music mood) — the owner's requests win.
  const famId = x.families.get(film.id) ?? (film.family && film.family in FAMILIES ? film.family as FamilyId : null), fam = famId ? FAMILIES[famId] : null;
  if (fam) c = applyFamily(c, fam, new Set(requestedHere));
  const ids = new Set([...usedIds(c), ...requestedHere]), look = lookFrom(new Set([...usedIds(c), ...requestedHere]), {...cleanTune(tuneText(c.tune)), ...(film.tune ?? {})});
  const strong = look.strong || /\b(shake|glitch|strong beats?|beat flash(es)?|hard hits?)\b/i.test(film.instruction ?? '');
  const filmTune: FilmTune = fam ? {highlight: fam.highlight, family: fam.id, pace: fam.pace, ...look.tune} : look.tune, tune = resolveTune(filmTune), wish = film.instruction ?? '';
  const counters = tune.counters === 'ON' || (tune.counters !== 'OFF' && (first.purpose === 'TRAILER' ? !/\b(no|without|static|disable)\s+(the\s+)?(count[- ]?ups?|counters?|rolling numbers)\b/i.test(wish) : /\b(count[- ]?ups?|counters?|rolling numbers|animate (the )?numbers)\b/i.test(wish)));
  const brand = first.purpose === 'TRAILER' ? brandOf(store, first.projectId) : null, fb = brand ? withOverride(brand, film.brandOverride) : null, darkPhotos = list.reduce((n, p) => n + p.luma, 0) / Math.max(1, list.length) < 120;
  const style: FilmStyle = A && fb ? {...c.style, grade: (look.grade as FilmStyle['grade']) ?? fam?.grade ?? 'NEON_DARK', accent: fb.primary, transition: (A.transition === 'GLIDE' || A.transition === 'CUT' ? 'FADE' : A.transition) as Transition, letterbox: A.letterbox, streaks: A.streaks, particles: 'NONE', camera: 'BOLD', archetype: arch!, brand: fb}
    : {...c.style, grade: (look.grade as FilmStyle['grade']) ?? fam?.grade ?? (darkPhotos && c.style.grade === 'CLEAN_BRIGHT' ? 'COLD_STEEL' : c.style.grade), accent: c.style.accent.toLowerCase()};
  const variants = film.variants ?? 1, trajectory = variants > 1 ? (['CRANE', 'DIVE', null] as const)[(film.variant ?? 0) % 3] : null;
  if (trajectory) style.trajectory = trajectory;
  Object.assign(style, {emphasis: strong ? 'STRONG' : 'SUBTLE', counters, textStyle: c.textStyle, voice: c.voice, background: look.background ?? fam?.background ?? c.background, ...(c.font ? {font: c.font} : {})});
  if (look.grade && style.brand) filmTune.grade = look.grade;
  // No letterbox unless the owner asks for it (a Director's choice alone never adds bars).
  if (!requestedHere.includes('LETTERBOX') && !/\b(letterbox|cinema bars|black bars)\b/i.test(wish)) {style.letterbox = false; filmTune.letterbox = 'OFF';}
  const outputW = outputOf(first.aspect, String(tune.resolution)).outW;
  let build: BuildCtx = {purpose: first.purpose, c, list, outputW, arch, variant: film.variant ?? 0, variants, reads: readMap, tune, counters, instruction: wish, requested: new Set(requestedHere), fps: Number(tune.fps) || 30, strong, profile, clips: x.clips, clipReads: x.analysis.clips, fitToLength: !!x.brief, forbidden: x.forbidden, intel: x.intel, crops: x.crops, grade: x.grade};
  let built = await buildScenes(store, build);
  // Words that only repeat a screen label are sent back ONCE to be rewritten as trailer copy (the rest of the
  // plan is kept); whatever is still a label after that is left out of the second build, with a note.
  if (built.copied.length) {
    const rule = 'These lines only repeat a UI label of the screens. Keep the plan exactly as it is and rewrite only these lines (captions, TYPE text, montage words, button words) as your own trailer copy — a verb, a benefit or an emotion — stating no fact that is not in the media.';
    if (retry) {
      x.onStage('Rewriting copied screen labels as trailer copy · 15 %');
      try {const again = await retry({previousPlan: c, rewrite: built.copied, rule}, 'copy');
        const lint2 = lintOf(enforceStory(safe(again), list.length, first.purpose, profile, readMap, x.ownerOrder));
        c = {...c, shots: lint2.concept.shots.map(s => ({...s, textStyle: noNeon(s.textStyle)})), montage: again.montage, tagline: again.tagline ?? c.tagline, intro: again.intro ?? c.intro};
        lint.notes.push(`${built.copied.length} copied screen label${built.copied.length === 1 ? '' : 's'} sent back for rewriting: ${built.copied.map(t => `"${t}"`).join(', ')}`);} catch (error) {if (x.signal?.aborted) throw error;}
    }
    build = {...build, c, dropCopied: true}; built = await buildScenes(store, build);
  }
  if (!built.scenes.length) throw new AppError('FILM_PLAN_EMPTY', 'The Director returned no usable scenes for this version.');
  // Every highlight snapped to its element's true edges (OCR-verified), then one film: roles alternate, no two weak
  // sources in a row, motion-matched cuts between stills and clips.
  x.onStage('Snapping every highlight to its element and matching stills with clips · 15 %');
  {const extra: string[] = [], before = built.scenes.reduce((n, it) => n + (it.kind === 'SHOT' ? it.pops.length : 0), 0);
    built.scenes = cohesion(await snapHighlights(store, built.scenes, list, extra), list, outputW, extra);
    const after = built.scenes.reduce((n, it) => n + (it.kind === 'SHOT' ? it.pops.length : 0), 0); highlightChecks.set(film.id, {highlights: before, dropped: Math.max(0, before - after)});
    built.notes.push(...extra);}
  await ensurePlates(store, [...built.scenes, ...(built.button ? [built.button] : [])], list, first.purpose, tune, x.signal, x.onStage);
  // Coverage: what was requested, what was used and what was not possible (with why) — nothing is silently dropped.
  const reads = x.analysis.reads, usedHere = usedIds(c);
  const have = {PAIRS: reads.some(q => q.facts.pairs.length), NUMBERS: reads.some(q => q.facts.numbers.length), RULES: reads.some(q => q.facts.rules.length), CHART: built.scenes.some(it => it.kind === 'SHOT' && it.pops.some(q => q.kind === 'CHART' && q.tip)), ACTION: true,
    QUOTE: built.scenes.some(it => it.kind === 'QUOTE'), FOOTAGE: x.clips.some(q => q.kind === 'FOOTAGE'), TALL_PHOTO: list.some(p => p.height / p.width > 1.3), TWO_SCREENS: list.length > 1, STRONG: strong, KINETIC: arch === 'KINETIC', OLD_WAY: /\b(old way|used to|before (this|now)|instead of)\b/i.test(wish), VOICE_PROVIDER: false, LOGO: !!x.brandLogo, CLIPS: x.clips.some(q => q.kind === 'RECORDING')};
  for (const id of [...built.used, ...usedHere]) ids.add(id);
  const notPlaced = [...c.notPlaced, ...built.notPlaced];
  // NotPlaced is filled here, locally — whatever was requested and not used, with why (the engine's own looks
  // and always-on rules count as used; ids beyond the 12 sent are "not requested of the Director").
  for (const id of requestedHere) if (LOCAL_APPLIED.has(id)) built.used.add(id);
  for (const id of requestedHere) if (!built.used.has(id) && !usedHere.includes(id) && !notPlaced.some(n => n.id === id)) notPlaced.push({id, reason: needsMissing(id, have) ?? (held.includes(id) ? 'not requested of the Director (only the 12 most important requests are sent)' : asked?.auto ? 'not placed by the auto plan' : 'the Director did not place it in this version')});
  for (const id of film.dropped ?? []) if (!notPlaced.some(n => n.id === id)) notPlaced.push({id, reason: 'the engine no longer makes this'});
  const usedList = [...new Set([...built.used, ...usedHere])].filter(id => TECHNIQUE.has(id) && !RETIRED.has(id) && !x.forbidden.has(id) && !notPlaced.some(n => n.id === id && !built.used.has(id)));
  const plan0: RenderPlan = {scenes: built.scenes, style, title: clean(c.title) ?? 'Coming soon', tagline: clean(c.tagline), intro: clean(c.intro), cta: clean(c.cta), destination: x.destination, shape: c.shape, hook: c.hook, logo: x.brandLogo, sting: look.sting ?? (c.ending && ['LIGHT_SWEEP', 'LINE_DRAW', 'PARTICLE_ASSEMBLE', 'GLASS_EXTRUDE'].includes(c.ending) ? c.ending : x.brandLogo ? (famId ? FAMILY_STING[famId] : 'LIGHT_SWEEP') : null),
    titleStyle: look.titleStyle ?? (c.ending === 'TITLE_SLAM' ? 'SLAM' : null), button: built.button, loop: look.loop || c.ending === 'LOOP_END', techniques: usedList, fps: Number(tune.fps) || 30, domain: reads.find(q => q.facts.domain)?.facts.domain ?? null, arch, transition: style.transition,
    finePrint: x.scratch ? (x.scratch.finance ? 'Illustrative interface. Not financial advice.' : 'Illustrative interface.') : x.paper && profile.type === 'FINANCE' && tune.finePrint ? FINE_PRINT : null,
    musicQuery: c.musicQuery, footage: Object.fromEntries([...x.clips.filter(q => q.kind === 'FOOTAGE').map(f => [f.assetId, {seconds: f.seconds}] as const), ...[...(x.plates?.values() ?? [])].map(q => [q.assetId, {seconds: q.seconds}] as const)]), disclosure: built.footageUsed.length && (tune.footageDisclosure || x.clips.some(q => q.generated && built.footageUsed.includes(q.name))) ? 'Background footage: AI-generated' : null, contentType: profile.type};
  // The trailer recipe (owner lines verbatim, cut-out cards, the climax numbers, the template's rhythm).
  x.onStage('Applying the trailer recipe: your lines, cut-out cards, the big number and the rhythm · 16 %');
  const recipe = await withRecipe(x, plan0, filmTune, film), plan = recipe.plan;
  patchFilm(store, film.id, {family: famId, treatment: c.treatment ? {...c.treatment, family: famId ?? c.treatment.family} : null, plannedBy: asked?.auto ? 'LOCAL' : 'DIRECTOR', directorConcept: c, director: by ?? film.director ?? null, forbidden: [...x.forbidden], photosSeen: x.seen.length, concept: c.concept, look: `${A ? `${A.label} · ` : ''}${profile.label} · ${TECHNIQUE.get(c.shape)?.label ?? c.shape} · ${c.look}`.slice(0, 240),
    plan: {title: c.title, tagline: c.tagline, intro: c.intro, cta: c.cta, captions: c.shots.map(s => clean(s.caption)), moves: c.shots.map(s => s.camera), musicQuery: c.musicQuery, style, logline: c.logline, flow: c.shots.map(s => ({photo: s.photo, beat: s.beat, why: s.why, scene: s.scene})), reads, shape: c.shape, hook: c.hook},
    renderPlan: plan, fingerprint: fingerprint(c, arch, famId), tune: recipe.filmTune, requested: requestedHere, techniques: {requested: requestedHere, used: usedList, notPlaced}, notes: [...built.notes.slice(0, 1), ...pre, ...(held.length ? [`${held.length} requested technique${held.length === 1 ? '' : 's'} not sent to the Director (only the 12 most important are): ${held.join(', ')}`] : []), ...(x.logoNote ? [x.logoNote] : []), ...recipe.notes, ...lint.notes, ...built.notes.slice(1)].slice(0, 44),
    footageNote: requestedHere.some(id => id.startsWith('AI_')) || built.footageUsed.length ? (built.footageUsed.length ? `AI footage: ${built.footageUsed.join(', ')}` : 'AI footage: not available (no usable clips imported or generated in Media → AI footage)') : null});
  return {film: readFilm(store, film.id), plan, concept: c, build, tune: recipe.filmTune, ids};
}
/**
 * A changed concept built against the base plan: only the changed scenes are built new; every other scene keeps its exact
 * item (and frames) from the base. With keepTiming, the new part is fitted to the length of the part it replaces, so the rest
 * of the film keeps its timing and its rendered chunks are reused.
 */
async function rebuildPatched(store: Store, build: BuildCtx, base: RenderPlan, next: Concept, changed: Set<string>, keepTiming: boolean, signal: AbortSignal | undefined, onStage: (s: string) => void) {
  const built = await buildScenes(store, {...build, c: next}), old = new Map(base.scenes.map(s => [s.id, s]));
  const scenes = built.scenes.map(it => !changed.has(it.id ?? '') && old.has(it.id) ? old.get(it.id)! : it), fresh = scenes.filter(it => changed.has(it.id ?? ''));
  if (keepTiming && fresh.length) {
    const removed = base.scenes.filter(s => changed.has(`-${s.id}`)).reduce((n, s) => n + s.frames, 0), made = fresh.reduce((n, s) => n + s.frames, 0);
    if (removed > 0 && made > 0) {const k = Math.max(0.6, Math.min(1.6, removed / made)); let left = removed; fresh.forEach((it, i) => {it.frames = i === fresh.length - 1 ? Math.max(2, left) : Math.max(2, Math.round(it.frames * k)); left -= it.frames;});}
  }
  await ensurePlates(store, fresh, build.list, build.purpose, build.tune, signal, onStage);
  return {plan: {...base, scenes}, notes: built.notes};
}
/** What a scene shows (not its timing or tune): a scene whose content changed is shown to the Director again. */
const contentOf = (s: FilmItem) => JSON.stringify({kind: s.kind, photo: (s as {photoId?: string}).photoId ?? null, caption: 'caption' in s ? (s as {caption?: string | null}).caption ?? null : null, lines: s.kind === 'TYPE' ? s.lines : null, scene: s.kind === 'SHOT' ? s.scene ?? null : null, camera: s.kind === 'SHOT' ? s.camera ?? null : null, pops: s.kind === 'SHOT' ? s.pops.length : null});
/**
 * The deterministic repairs of the measured faults of one review round, on the version's plan and tune (no Director).
 * Each fault kind has its repair: reading time → the scene is lengthened; dark → the whole-film grade, else exposure, and the
 * dark scenes themselves; camera peak → a calmer, less zoomed camera; music build → a lower build start; still / near-black,
 * small hero text, over-zoom, missing owner lines and losing figures → the self-check's repairs; logo / end card → the plan's
 * ending. Returns what changed, what each fault was tried with and why a fault cannot be repaired here.
 */
/** Words in a Director remark that mean a figure falls or is a loss. */
const DROP_WORDS = /\b(drop(s|ped|ping)?|fall(s|ing|en)?|declin\w*|goes down|went down|going down|decreas\w*|loss(es)?|losing|negative|red (number|figure|value|chart|line))\b/i;
function reviewRepairs(x: Ctx, v: Version, faults: ReviewFault[], props: FilmProps, rigs: Map<number, Rig>, quality: FilmQuality | null, checkList: Photo[], buildOn: boolean): {fixed: string[]; tried: Map<string, string>; unfixable: Map<string, string>} {
  const fixed: string[] = [], tried = new Map<string, string>(), unfixable = new Map<string, string>(), plan = v.plan, [W] = ASPECTS[x.first.aspect], outW = outputOf(x.first.aspect, String(resolveTune(v.tune).resolution)).outW;
  const note = (kinds: string[], what: string[], none: string) => {for (const f of faults.filter(q => kinds.includes(q.kind))) {if (what.length) tried.set(faultKey(f), what.join('; ').slice(0, 200)); else unfixable.set(faultKey(f), none);}};
  const merge = (m: Map<string, string>) => {for (const [k, r] of m) unfixable.set(k, r);};
  // Reading time (measured again on the film as it is now).
  if (faults.some(f => f.kind === 'TEXT_TOO_SHORT')) {const r = localFixes(plan.scenes, props, plan.fps || props.fps); fixed.push(...r.fixed); note(['TEXT_TOO_SHORT'], r.fixed, `the line sits on a part the plan does not hold as a scene (${r.missed.join(', ') || 'a card'}) — lengthen it in the scene editor`);}
  // Brightness: the post-render grade first (no re-render), then exposure; the dark scenes themselves.
  {const r = brightnessRepair(v.tune, plan.scenes, faults, quality); v.tune = r.tune; fixed.push(...r.fixed); merge(r.unfixable); note(['DIM_FILM', 'DIM_SCENE', 'HERO_DARKER'].filter(k => faults.some(f => f.kind === k && !r.unfixable.has(faultKey(f)))), r.fixed, 'no brightness change was possible');}
  {const r = cameraRepair(plan.scenes, faults, v.tune); fixed.push(...r.fixed); merge(r.unfixable); for (const f of faults.filter(q => q.kind === 'CAMERA_PEAK' && !r.unfixable.has(faultKey(q)))) tried.set(faultKey(f), 'a slower camera with less zoom');}
  // A scene showing only background for > 0.3 s gets faster transitions in and out (its own and
  // the next scene's), so the picture is on screen sooner and stays until the cut.
  for (const f of faults.filter(q => q.kind === 'EMPTY_FRAME')) {
    const i = plan.scenes.findIndex(s => s.id === f.id), at = i >= 0 ? i : f.scene ? f.scene - 1 : -1;
    const hit = [plan.scenes[at], plan.scenes[at + 1]].filter((s): s is NonNullable<typeof s> => !!s);
    if (!hit.length) {unfixable.set(faultKey(f), 'the empty moment is not inside a scene the plan holds'); continue;}
    // An empty moment at a scene's end is trimmed away; at its start the scene cuts straight in; in the middle its
    // living data starts earlier (the focus lands on the empty moment). Faster transitions stay as the last part of the fix.
    const fps0 = props.fps, item = props.items.find(q => q.id === hit[0].id), win = (quality?.emptyWindows ?? []).find(w0 => item && w0.from * fps0 < item.from + item.frames && w0.to * fps0 > item.from);
    let how = 'faster transitions around the empty moment';
    if (item && win) {const r0 = win.from * fps0 - item.from, r1 = win.to * fps0 - item.from, cut = Math.min(Math.round(r1 - r0 + 0.15 * fps0), item.frames - Math.round(1.4 * fps0));
      if (r1 >= item.frames - 0.6 * fps0 && cut > 2) {hit[0].frames = Math.max(Math.round(1.4 * fps0), hit[0].frames - cut); how = `its empty end trimmed by ${(cut / fps0).toFixed(1)} s`;}
      else if (r0 < 0.6 * fps0) {(hit[0] as {tin?: string}).tin = 'CUT'; how = 'it cuts straight in (no slow transition through the background)';}
      else if (hit[0].kind === 'SHOT') {hit[0].tune = {...(hit[0].tune ?? {}), liveDelay: Math.max(0.15, r0 / fps0 * 0.5)}; how = 'its living data starts on the empty moment';}}
    for (const s of hit) s.tune = {...(s.tune ?? {}), transitionScale: Math.min(0.6, Number(s.tune?.transitionScale ?? 1))};
    fixed.push(`scene ${hit[0].id}: ${how}`); tried.set(faultKey(f), how);
  }
  {const r = musicBuildRepair(v.tune, faults, quality, buildOn); v.tune = r.tune; fixed.push(...r.fixed); merge(r.unfixable); if (r.fixed.length) note(['MUSIC_BUILD'], r.fixed, '');}
  // A Director fault saying a scene shows a drop or a loss feeds the local losses repair — a number / widget / stack
  // scene showing it is removed; any other scene is re-framed by the losses repair below.
  let dropSeen = false;
  for (const f of faults.filter(q => q.kind === 'DIRECTOR' && DROP_WORDS.test(q.problem))) {
    const sc = plan.scenes.find(s => s.id === f.id) ?? (f.scene ? plan.scenes[f.scene - 1] : undefined);
    if (sc && (sc.kind === 'NUMBER' || sc.kind === 'WIDGET' || sc.kind === 'STACK') && plan.scenes.length > 4) {plan.scenes = plan.scenes.filter(s => s !== sc); fixed.push(`scene ${sc.id}: removed — the review saw a falling or losing figure in it`); tried.set(faultKey(f), 'the scene showing the drop was removed');}
    else dropSeen = true;
  }
  // The self-check's own repairs, per measured kind.
  const ids = new Set<string>(), has = (k: string) => faults.some(f => f.kind === k);
  if (dropSeen) ids.add('LOSSES');
  if (has('STILL') || has('NEAR_BLACK')) ids.add('STILL'); if (has('HERO_TEXT_SMALL')) ids.add('TEXT_SIZE'); if (has('OVER_ZOOM')) ids.add('SHARP'); if (has('OWNER_LINE_MISSING')) ids.add('OWNER_LINES'); if (has('LOSS_IN_FRAME')) ids.add('LOSSES');
  if (ids.size) {
    const measureLosses = (pl: RenderPlan) => {const c = composeFromPlan({...pl, scenes: enforceForbidden(pl.scenes, x.forbidden)}, x.first.purpose, x.first.aspect, resolveTune(v.tune), v.tune, [], filmPhotos(x.list, x.first.purpose, W)); return new Map(lossesOnScreen(c.props, c.rigs, id => checkList.find(p => p.id === id)?.losses ?? []).filter(h => h.id).map(h => [h.id!, h.count]));};
    const done = selfFix(plan, [...ids], x.forbidden, props, x.list, outW, measureLosses, quality);
    // Over-zoom on a plain screen shot: its zoom is capped at what its own pixels hold sharp.
    if (ids.has('SHARP')) for (const s of plan.scenes) if (s.kind === 'SHOT' && !s.cutout) {const p = x.list.find(q => q.id === s.photoId); if (!p) continue; const cap = Math.round(Math.max(1, 1 / Math.max(0.05, sharpWOf(p, outW))) * 100) / 100, cur = resolveTune(v.tune, s.tune).zoomMax; if (cap < cur - 0.01) {s.tune = {...(s.tune ?? {}), zoomMax: cap, holdZoom: Math.min(cap, resolveTune(v.tune, s.tune).holdZoom)}; done.push(`scene ${s.id ?? ''}: zoom capped at ${cap}× (its sharpness limit)`);}}
    fixed.push(...done);
    const by: Record<string, string[]> = {STILL: ['STILL', 'NEAR_BLACK'], TEXT_SIZE: ['HERO_TEXT_SMALL'], SHARP: ['OVER_ZOOM'], OWNER_LINES: ['OWNER_LINE_MISSING'], LOSSES: ['LOSS_IN_FRAME']};
    for (const id of ids) note(by[id], done, id === 'LOSSES' ? 'no framing of that picture keeps the losing figure out — crop it out of the picture, or mark it as wanted' : 'the self-check repair found nothing more to change');
  }
  // The brief's logo / end card: the plan's ending, never new words.
  for (const f of faults.filter(q => q.kind === 'REQUIRED_MISSING')) {
    const r = f.problem.replace(/^required content not shown:\s*/, ''); if (!isStructural(r)) continue;
    const what: string[] = [];
    if (wantsLogo(r) && !plan.logo) {if (x.brandLogo) {plan.logo = x.brandLogo; plan.sting = plan.sting ?? 'LIGHT_SWEEP'; what.push('the brand logo put on the title card');} else {unfixable.set(faultKey(f), `there is no usable logo in Brand settings, so the name is drawn as text — ${x.logoNote ?? 'add a logo there'}`); continue;}}
    const last = props.items[props.items.length - 1];
    if (/\b(end|closing|final|ending)[\s-]*(card|screen|frame|slate)s?\b|\boutro\b/i.test(r) && !(last?.kind === 'CARD' && last.style !== 'INTRO')) {
      if (plan.hook === 'TITLE_FIRST') {plan.hook = null; what.push('the title card moved to the end of the film');}
      else {unfixable.set(faultKey(f), plan.cta ? 'the call to action repeats the title or the opening line, so the assembly drops it — give it its own words' : 'the film has no call-to-action line to end on — write one in the film\'s text (the Director never invents copy)'); continue;}
    }
    if (what.length) {fixed.push(...what); tried.set(faultKey(f), what.join('; '));}
  }
  for (const f of faults) if (f.source === 'LOCAL' && !tried.has(faultKey(f)) && !unfixable.has(faultKey(f)) && ['BLACK_FRAMES', 'SILENCE', 'QUIET_SOUND', 'NO_MUSIC', 'OFF_BEAT', 'LENGTH'].includes(f.kind)) unfixable.set(faultKey(f), f.kind === 'LENGTH' ? 'the length follows the reading time of the lines and the recipe\'s rhythm — change the target length in the brief' : f.kind === 'NO_MUSIC' || f.kind === 'QUIET_SOUND' || f.kind === 'SILENCE' ? 'the sound comes from the chosen track — pick another track or section in the Music tab' : 'no automatic repair exists for this measure');
  return {fixed, tried, unfixable};
}
/**
 * The review loop of one version (see photo-film-review.ts): preview → measures → local repairs (+ the Director on story and
 * copy) → checked again. Round 9: measured faults are repaired by code and re-measured; the Director sees only the scenes that
 * changed from round 2 on; a round repeating the last one's faults, or not raising the score, stops the loop and the best
 * round is kept; a fault seen twice and still there is stored as "could not fix: <reason>".
 */
async function reviewVersion(x: Ctx, v: Version, music: Picked | null, work: string, step: (p: number, text: string) => void): Promise<ReviewReport> {
  const {store, first, list} = x, report: ReviewReport = {status: 'NOT_REVIEWED', rounds: 0, faults: [], fixed: [], director: null, note: '', previewAssetId: null, sheetIds: [], unfixed: []};
  const serveUrl = await filmBundle(store), browserExecutable = (await findBrowser()) ?? null, chromiumOptions = gpuForRender() ? {gl: 'angle'} : {}, consent = v.film.consentId && v.film.showPhotos !== false ? v.film.consentId : null;
  const pictureText = pictureTextOf(list, x.analysis.reads), [W, H] = ASPECTS[first.aspect];
  // Losing figures are measured in the review too (the list with each picture's real losses).
  const checkList: Photo[] = []; for (const [k, p] of list.entries()) checkList.push({...p, losses: await figureLosses(x, k + 1)});
  const seen = new Map<string, number>(), tried = new Map<string, string>(), unfixable = new Map<string, string>(), notes: string[] = [];
  let prevSig: string | null = null, prevScore = -1, lastScore = -1, changedForDirector: Set<string> | null = null, directorFaults: ReviewFault[] = [];
  let best: {plan: RenderPlan; tune: FilmTune; concept: Concept | null; faults: ReviewFault[]; score: number; previewAssetId: string | null; sheetIds: string[]; rounds: number} | null = null;
  for (let round = 1; round <= 3; round++) {
    step(0, `review ${round}: rendering a moving preview with sound`);
    const t = resolveTune(v.tune), composed = composeFromPlan(v.plan, first.purpose, first.aspect, t, v.tune, music?.beats ?? [], filmPhotos(list, first.purpose, W));
    const drop = composed.props.items.find(q => q.id === v.plan.climaxId && (q.kind === 'NUMBER' || q.kind === 'SHOT')) ?? composed.props.items.find(q => q.kind === 'CARD' && q.style === 'TITLE'), buildOn = recipeOn(first.purpose, t);
    // The preview is the film the final render makes (its music build and sharpness limit too), so it measures the same.
    const props: FilmProps = {...composed.props, pulse: music ? await pulseOf(store, music, composed.props.frames, composed.props.fps) : [], musicBuild: music && drop && buildOn ? {to: drop.from, floor: t.musicFloor} : null, sharpK: MAX_UPSCALE / outputOf(first.aspect, String(t.resolution)).scale};
    const served = await servedProps(store, props, list, music, v.ids, 1, undefined, x.signal, x.forbidden);
    // The Director looks again only at scenes whose content changed (none changed → no call this round).
    const askDirector = !!consent && !!v.concept && (round === 1 || !!changedForDirector?.size);
    let preview: Preview, sheets: Awaited<ReturnType<typeof reviewSheets>> = [];
    try {
      preview = await renderPreview(store, {serveUrl, inputProps: served.inputProps, browserExecutable, chromiumOptions, work, tabs: suggestedTabs(store, W, H), signal: x.signal, onProgress: p => step(p * 0.6, `review ${round}: preview ${Math.round(p * 100)} %`)});
      if (askDirector) {step(0.65, `review ${round}: making the review sheets${round > 1 ? ' of the changed scenes' : ''}`); sheets = await reviewSheets(store, {serveUrl, browserExecutable, chromiumOptions, work, props: served.inputProps, rigs: composed.rigs, preview, title: v.plan.title, only: round > 1 ? changedForDirector : null});}
    } finally {await served.close();}
    Object.assign(report, {rounds: round, previewAssetId: preview.assetId, sheetIds: sheets.length ? sheets.map(s => s.assetId) : report.sheetIds});
    step(0.68, `review ${round}: measuring brightness, motion, text and sound`);
    const local = localChecks(props, {issues: composed.issues, preview, brief: x.brief, pictureText});
    const measured = await assetPath(store, preview.assetId).then(file => filmQuality({store, props, file, plan: v.plan, list: checkList, rigs: composed.rigs, lra: null, drop: drop ? drop.from / props.fps : null, signal: x.signal, rate: 6})).catch(() => null);
    const losses = lossesOnScreen(props, composed.rigs, id => checkList.find(p => p.id === id)?.losses ?? []);
    const localAll = [...local, ...measuredFaults(props, measured, {rigs: composed.rigs, losses})];
    const sceneOf = (id: string) => {const i = props.items.findIndex(it => it.id === id); return i >= 0 ? i + 1 : null;};
    let critique: z.infer<ReturnType<typeof reviewSchema>> | null = null;
    if (askDirector && sheets.length && v.concept) {
      step(0.75, `review ${round}: the Director reviews the story and the copy`);
      try {
        // Only what the measures cannot judge is asked — no measured faults or numbers are sent.
        const briefNotShown = local.filter(f => f.kind === 'REQUIRED_MISSING' && !isStructural(f.problem.replace(/^required content not shown:\s*/, ''))).map(f => f.problem.replace(/^required content not shown:\s*/, ''));
        const got = await askJson(store, first.projectId, {schema: reviewSchema(x.profile), system: `${patchInstructions(x.profile)}\n\n${CRITIC_RUBRIC}`, tag: `review-${round}`, consentId: consent!, images: sheets.map((s, k) => ({id: `review-${v.film.id}-${round}-${k}`, sha256: s.sha256, path: s.path})),
          request: {kind: 'PHOTO_FILM_REVIEW', round, brief: x.brief ? briefForDirector(x.brief) : null, revise: {plan: v.concept, feedback: null, changeable: v.concept.shots.map(s => s.id).filter(id => !!id && !(v.film.locked ?? []).includes(id)), sectionSeconds: null},
            measuredLocally: 'brightness, exposure, black frames, reading time, hero text size, sharpness and zoom, camera speed, stillness, losing figures, logo and end card, music build, silences, loudness, beat sync, length — repaired and re-measured on this PC; do not report them',
            briefNotShown, changedScenes: round > 1 ? [...changedForDirector ?? []] : null, earlierFaults: round > 1 ? directorFaults.map(f => ({scene: f.id, problem: f.problem})) : null,
            sceneTimes: props.items.map(it => ({id: it.id ?? null, kind: it.kind, from: Math.round(it.from / props.fps * 10) / 10, to: Math.round((it.from + it.frames) / props.fps * 10) / 10}))},
          data: {ownerWishes: v.film.instruction, ...mediaData(list, x.analysis, x.clips, x.intel)}}, x.signal);
        critique = got.data; report.director = got.by;
      } catch (error) {if (x.signal?.aborted) throw error; notes.push(`The Director's critique could not run in round ${round} (${error instanceof Error ? error.message.slice(0, 140) : 'unknown'}); the checks on this PC still ran.`);}
    } else if (!consent && round === 1) notes.push('Checked on this PC only: showing the preview to the Director needs your consent for this film.');
    if (critique) {
      // Remarks about measured things are left to the measures (they are repaired and re-measured here).
      const told = critique.faults.map((f): ReviewFault => ({scene: sceneOf(f.id), id: f.id, kind: 'DIRECTOR', severity: f.severity, problem: f.problem, source: 'DIRECTOR'})), kept = told.filter(f => !measurable(f.problem));
      if (kept.length < told.length) notes.push(`${told.length - kept.length} of the Director's remarks were about measured things (brightness, reading time, zoom …) — the measures decide those.`);
      // From round 2 on the Director judged only the changed scenes: its earlier faults on the other scenes still stand.
      directorFaults = round > 1 ? [...directorFaults.filter(f => !f.id || !changedForDirector?.has(f.id)), ...kept] : kept;
    }
    report.faults = [...localAll, ...directorFaults.filter(f => !f.id || sceneOf(f.id) != null).map(f => ({...f, scene: f.id ? sceneOf(f.id) : f.scene}))];
    for (const f of report.faults) seen.set(faultKey(f), (seen.get(faultKey(f)) ?? 0) + 1);
    const score = scoreVersion({faults: report.faults, props, brief: x.brief, missing: missingRequired(props, x.brief, pictureText).length, musicScore: music?.score ?? null, limited: 0}).score;
    lastScore = score;
    if (!best || score > best.score) best = {plan: structuredClone(v.plan), tune: {...v.tune}, concept: v.concept, faults: report.faults, score, previewAssetId: report.previewAssetId, sheetIds: report.sheetIds, rounds: round};
    const majors = report.faults.filter(f => f.severity === 'MAJOR').length, sig = [...new Set(report.faults.map(faultKey))].sort().join('|');
    if (!majors && (!critique || critique.verdict === 'READY')) {report.status = 'PASSED'; break;}
    // Stop when nothing moves — the same faults as the round before, or no better score.
    if (round > 1 && (sig === prevSig || score <= prevScore)) {report.status = majors ? 'ISSUES' : 'PASSED'; notes.push(sig === prevSig ? `Round ${round} found the same faults as round ${round - 1} — the review stopped instead of repeating itself.` : `Round ${round} did not raise the score (${prevScore} → ${score}) — the review stopped and kept the best round.`); break;}
    if (round === 3) {report.status = 'ISSUES'; break;}
    prevSig = sig; prevScore = score;
    const before = new Map(v.plan.scenes.map(s => [s.id ?? '', contentOf(s)])), changedIds = new Set<string>();
    let changed = false;
    // The Director's patch first (rebuild + recipe), then the measured repairs on the film it made (by scene id).
    if (critique?.patch.changes.length && v.concept && v.build) {
      const applied = applyPatch(v.concept, critique.patch, new Set(v.film.locked ?? []));
      report.fixed.push(...applied.notes);
      if (applied.changed.size) {
        step(0.85, `review ${round}: rebuilding the scenes the review changed`);
        // The patch is made safe like a plan (grounded on the right pictures, forbidden ids out), and a patch that
        // would leave more of the brief's required content unseen is not applied (the version keeps its previous plan).
        const safeNotes: string[] = [], next = safeConcept(x, applied.concept, safeNotes);
        const rebuilt = await rebuildPatched(store, v.build, v.plan, next, applied.changed, false, x.signal, x.onStage);
        const missBefore = missingRequired(props, x.brief, pictureText).length, missAfter = missingRequired(composeFromPlan(rebuilt.plan, first.purpose, first.aspect, t, v.tune, music?.beats ?? [], filmPhotos(list, first.purpose, W)).props, x.brief, pictureText).length;
        if (missAfter > missBefore) report.fixed.push(`round ${round}: the Director's patch would have left ${missAfter - missBefore} required item${missAfter - missBefore > 1 ? 's' : ''} unseen — not applied`);
        else {
          // The patched plan goes through the recipe again (owner lines, cut-outs, climax and rhythm stay).
          const again = await withRecipe(x, rebuilt.plan, v.tune, v.film);
          v.plan = again.plan; v.tune = again.filmTune; v.concept = next; changed = true; for (const id of applied.changed) if (!id.startsWith('-')) changedIds.add(id); report.fixed.push(...safeNotes, `round ${round}: ${critique.patch.reason || 'the faulted scenes were changed'}`);}
      }
    }
    // The measured faults, repaired by code on the plan / tune as they are now.
    const tuneBefore = JSON.stringify(v.tune), framesBefore = JSON.stringify(v.plan.scenes.map(s => [s.id, s.frames, s.tune ?? null])), endBefore = JSON.stringify([v.plan.logo, v.plan.hook]);
    const nowProps = changed ? composeFromPlan(v.plan, first.purpose, first.aspect, resolveTune(v.tune), v.tune, music?.beats ?? [], filmPhotos(list, first.purpose, W)).props : props;
    const r = reviewRepairs(x, v, localAll, nowProps, composed.rigs, measured, checkList, buildOn);
    for (const [k, why] of r.tried) tried.set(k, why); for (const [k, why] of r.unfixable) unfixable.set(k, why);
    report.fixed.push(...r.fixed.map(f => `round ${round}: ${f}`));
    if (r.fixed.length || JSON.stringify(v.tune) !== tuneBefore || JSON.stringify(v.plan.scenes.map(s => [s.id, s.frames, s.tune ?? null])) !== framesBefore || JSON.stringify([v.plan.logo, v.plan.hook]) !== endBefore) changed = true;
    for (const s of v.plan.scenes) if (s.id && before.get(s.id) !== contentOf(s)) changedIds.add(s.id);
    changedForDirector = changedIds;
    if (!changed) {report.status = majors ? 'ISSUES' : 'PASSED'; notes.push(`Round ${round}: nothing more could be changed automatically.`); break;}
  }
  // The best round is the one kept (a later round that made things worse is undone).
  if (best && best.score > lastScore) {
    v.plan = best.plan; v.tune = best.tune; v.concept = best.concept; Object.assign(report, {faults: best.faults, previewAssetId: best.previewAssetId, sheetIds: best.sheetIds}); report.status = best.faults.some(f => f.severity === 'MAJOR') ? 'ISSUES' : report.status;
    notes.push(`The plan of round ${best.rounds} was kept (it scored best, ${best.score}).`);
  }
  // A fault seen in two rounds and still there — or one no repair can reach — is listed with its reason.
  report.unfixed = report.faults.filter(f => (seen.get(faultKey(f)) ?? 0) >= 2 || unfixable.has(faultKey(f))).map(f => {const k = faultKey(f);
    return {scene: f.scene, id: f.id, kind: f.kind, problem: f.problem, reason: unfixable.get(k) ?? (tried.get(k) ? `still measured after the repair (${tried.get(k)})` : f.source === 'DIRECTOR' ? 'the Director\'s patch did not resolve it' : 'no automatic repair exists for this measure')};});
  report.note = notes.join(' ').slice(0, 900);
  if (report.status === 'PASSED' && !report.director && !report.note) report.note = 'Checked on this PC (the Director did not review this preview).';
  patchFilm(store, v.film.id, {renderPlan: v.plan, tune: v.tune, ...(v.concept ? {directorConcept: v.concept, fingerprint: fingerprint(v.concept, v.plan.arch)} : {}), reviewReport: report});
  return report;
}
/**
 * The owner's brief wins over an automatic exclusion (Director review 2026-10-15: the brief required all nine screenshots
 * while two were marked SKIP as empty states, so every review patch restored them and the story rules removed them again).
 * A picture the brief's required items name — or all pictures, when they say all — is kept (it still never opens the film).
 */
function briefReads(reads: Read[], brief: FilmBrief | null): Read[] {
  if (!brief?.required.length) return reads;
  const all = brief.required.some(r => /\b(all|every|each)\b.*\b(screens?|screenshots?|pictures?|photos?|images?|sources?)\b/i.test(r)), words = (t: string) => new Set(t.toLowerCase().match(/\p{L}{4,}/gu) ?? []);
  return reads.map(q => {if (q.use !== 'SKIP') return q; const own = words([q.shows, q.role, ...q.facts.labels].join(' '));
    return all || brief.required.some(r => [...words(r)].filter(x => own.has(x)).length >= 2) ? {...q, use: 'SUPPORT' as const} : q;});
}
/** What each picture holds in words (its read: what it shows, its labels, its subjects), for the brief's coverage check. */
// A shown picture's verified numbers (and their labels) count too — "+$100.00 Net profit" is on screen when its picture is.
const pictureTextOf = (list: Photo[], reads: Read[]) => (photoId: string) => {const q = reads.find(r => r.photo === list.findIndex(p => p.id === photoId) + 1); return q ? [q.shows, ...q.facts.labels, ...q.facts.numbers.flatMap((n, i) => q.facts.checked?.numbers[i] === false ? [] : [n.value, n.label]), ...q.subjects.map(s => s.label)].join(' ') : '';};

/** Worker: the request's media analysis and brief → plans (or patches) → for each version: music → review loop → render → checks → score. */
export async function executePhotoFilm(store: Store, job: Job, signal?: AbortSignal, onStage: (s: string) => void = () => {}) {
  const payload = z.object({batchId: z.string().uuid().optional(), filmId: z.string().uuid().optional()}).strict().parse(job.payload);
  const batch = payload.batchId ? films(store, job.projectId).filter(f => f.batchId === payload.batchId).sort((a, b) => (a.variant ?? 0) - (b.variant ?? 0)) : [readFilm(store, payload.filmId!)];
  if (!batch.length || batch.some(f => f.projectId !== job.projectId)) throw new AppError('FILM_MISMATCH', 'This job belongs to another project.', 409);
  const first = batch[0], work = join(store.root, 'cache', `film-${randomUUID()}`), startedAt = now();
  directorScope.enterWith({batchId: first.batchId ?? first.id, preflightId: first.preflightId ?? null}); // Usage per film
  const todo = batch.filter(f => !(f.status === 'READY' && f.result));
  if (!todo.length) {onStage('Complete · 100 %'); return;}
  todo.forEach((f, i) => patchFilm(store, f.id, i === 0 ? {status: 'RUNNING', error: null, startedAt} : {status: 'QUEUED', error: null}));
  // A media failure says which tool failed and what it printed (its last lines), so the cause is visible on the version.
  const why = (error: unknown) => {if (!(error instanceof Error)) return String(error); const m = error as Error & {operation?: string; stderrTail?: string}; return `${m.message}${m.stderrTail ? ` (${m.operation ?? 'tool'}: ${m.stderrTail})` : ''}`.slice(0, 900);};
  const fail = (error: unknown, ids: string[]) => {for (const id of ids) patchFilm(store, id, {status: signal?.aborted ? 'CANCELLED' : 'FAILED', error: signal?.aborted ? 'Cancelled.' : why(error)});};
  let remaining = todo.map(f => f.id);
  try {
    await writableDirectory(store, work);
    const warm = warmingOf(first.projectId); if (warm) {onStage('Finishing the photo sharpening started during the setup questions · 4 %'); await warm;}
    const wanted = first.photoIds.map(pid => photos(store, first.projectId).find(p => p.id === pid)).filter((p): p is Photo => !!p), clips = projectClips(store, first.projectId);
    // A from-scratch brief needs no media (the Director makes every shot); otherwise media are needed.
    const brief0 = readBrief(store, first.briefId), scratchOn = !!brief0?.scratch && todo.some(f => !f.reviseOf && f.mode !== 'RERENDER' && !f.directorConcept);
    if (!wanted.length && !clips.length && !scratchOn) throw new AppError('FILM_NO_PHOTOS', 'Add pictures (or videos) in Media first.', 409);
    const rerender = todo.every(f => f.mode === 'RERENDER' && f.renderPlan);
    // Online music is searched ahead only when the owner switched "Search online music" on — with the owner's
    // own music words (the archetype's words only when they wrote none).
    if (!rerender) {if ((await musicSettings(store)).searchOnline) for (const q of new Set(todo.map(f => ownerMusicWords(f.instruction) || (first.purpose === 'TRAILER' ? ARCHETYPE[archetypeOf(f)].music : RECIPES[first.purpose].music)))) void findMusic(store, first.projectId, q, signal, undefined, {limit: 2}).catch(() => {});
      onStage('Checking the AI Director · 2 %'); await connectedDirector(store, first.projectId);}
    await ensureHd(store, wanted, work, signal, onStage);
    onStage('Finding the parts of your pictures · 6 %'); await ensureElements(store, wanted);
    let list = wanted.map(p => freshPhoto(store, p));
    // Every film shows each screenshot auto-exposed (never a darker dark-theme copy).
    await ensureExposed(store, list, work, signal, onStage); list = list.map(p => freshPhoto(store, p));
    // Every video's intelligence (shots, scores, best moments, edited or not — analysed once and cached) and its
    // useful area (browser bars and taskbar out).
    const intel = new Map<string, ClipIntel>();
    for (const [k, c] of clips.entries()) {onStage(`Analysing video ${k + 1} of ${clips.length}: shots, quality and best moments · 7 %`); const v = await ensureIntel(store, {assetId: c.assetId, name: c.name, seconds: c.seconds, width: c.width, height: c.height}, signal).catch(() => null); if (v?.status === 'READY') intel.set(c.id, v);}
    const crops = new Map<string, {x: number; y: number; w: number; h: number}>();
    for (const src of store.sources(first.projectId)) {const vis = store.visualAnalysis(src.sha256); if (clips.some(q => q.id === src.id) && vis && (vis.content.w < 0.99 || vis.content.h < 0.99) && vis.content.w > 0.3 && vis.content.h > 0.3) crops.set(src.id, vis.content);}
    const brief = readBrief(store, first.briefId), wish = first.instruction ?? '';
    // The end-card logo without its own background box (a transparent copy, or the wordmark with advice to the owner).
    const logo = await logoForFilm(store, currentBrand(store).logoAssetId, signal).catch(() => ({assetId: null, note: `The logo could not be read, so the name is drawn as text. ${LOGO_ADVICE}`})), brandLogo = logo.assetId;
    // The address under the call to action: a real domain from the owner's words — never a file name (a
    // screenshot name "132721.JPG" was printed under the CTA). The brand settings have no website field.
    const destination = destinationOf(wish, [...list.map(p => p.name), ...clips.map(c => c.name)]);
    const prepared: Array<Version | {film: PhotoFilmRecord; error: unknown}> = [];
    // The media analysis of the request (made while the setup questions were prepared), reused; made now when missing.
    let analysis: MediaAnalysis | null = readAnalysis(store, first.analysisKey ?? mediaKey(list, clips));
    if (!analysis && !rerender && !list.length && !clips.length) analysis = {key: 'scratch-empty', contentType: brief0?.contentType ?? 'OTHER', summary: '', reads: [], clips: [], by: '', at: now(), batches: 0, images: 0, checks: {ocr: false, labels: {verified: 0, total: 0}, numbers: {verified: 0, rejected: 0, total: 0}}, notes: []};
    if (!analysis && !rerender) {
      if (!first.consentId || first.showPhotos === false) throw new AppError('FILM_IMAGE_CONSENT', 'The Director has to see your media to plan the film. Allow showing the media for this film.', 409);
      analysis = await analyzeMedia(store, first.projectId, list, clips, first.consentId, signal, s => onStage(`${s} · 8 %`), intel); list = list.map(p => freshPhoto(store, p));
    }
    // The shared grade — the stills' brightness and colour are the target; each still gets a gentle gain
    // toward it and each clip is graded to it when it is treated.
    const tones = new Map<string, {luma: number; rgb: [number, number, number]}>(); for (const p of list) tones.set(p.id, await stillTone(store, p));
    const grade: FilmGrade | null = list.length || intel.size ? filmGrade([...tones.values()], [...intel.values()].map(v => ({luma: v.luma, rgb: v.rgb}))) : null;
    if (grade) list = list.map(p => ({...p, gain: Math.round(stillGain(tones.get(p.id)?.luma ?? p.luma, grade) * 1000) / 1000}));
    if (analysis) analysis = {...analysis, reads: briefReads(analysis.reads, brief)};
    const profile = profileOf(brief?.contentType ?? analysis?.contentType ?? todo[0].renderPlan?.contentType);
    const readMap = new Map((analysis?.reads ?? []).map(q => [q.photo, q]));
    const [W, H] = ASPECTS[first.aspect];
    let ctx: Ctx | null = null;
    // Each from-scratch version has its own media (its screens and footage) and so its own context.
    const versionCtx = new Map<string, Ctx>(), madePhotos: Photo[] = [];
    const ctxOf = (id: string) => versionCtx.get(id) ?? ctx;
    if (rerender) for (const film of todo) prepared.push({film, plan: film.renderPlan!, concept: film.directorConcept ? normalizeConcept(film.directorConcept) : null, build: null, tune: film.tune ?? {}, ids: new Set(film.techniques?.used ?? [])});
    else {
      const a = analysis!, seen = first.consentId ? await planViews(store, list, work, first.consentId) : [];
      const earlier = films(store, first.projectId).filter(f => f.status === 'READY' && f.mode !== 'RERENDER' && (f.batchId !== first.batchId || !todo.includes(f))).slice(0, 12);
      const avoid = earlier.flatMap(f => f.fingerprint ? [f.fingerprint] : f.directorConcept ? [fingerprint(normalizeConcept(f.directorConcept), f.archetype ?? null)] : []), titles = earlier.flatMap(f => [f.concept, f.plan?.title].filter((q): q is string => !!q));
      // What the owner's words forbid (saved on the film, and read again from its words), the picture order the
      // brief states, and whether the film shows backtest / paper results (finance copy safety).
      const forbidden = new Set([...todo.flatMap(f => f.forbidden ?? []), ...matchBrief(wish).forbidden]), ownerOrder = briefOrder(brief?.story.order, list.length);
      const paper = a.reads.some(q => q.mode === 'PAPER' || q.facts.labels.some(l => /backtest|paper trad|simulat|demo/i.test(l))) || /\b(paper|backtest(ed|ing)?|simulated)\b/i.test(wish);
      // The owner's numbered story (each step's lines and picture) and the confident voice of trailers / promos / motivation.
      const steps = mapSteps(parseSteps(wish), a.reads, list.length, ownerOrder, brief?.required ?? []), motivational = first.purpose !== 'PRODUCT';
      // The owner's numbered story is the order (the setup step's summary only when the brief has no numbered story).
      const stepOrder = steps.filter(q => q.kind === 'PICTURE' && q.picture).map(q => q.picture!);
      ctx = {store, first, list, analysis: a, clips, brief, profile, readMap, seen, avoid, titles, W, H, destination, brandLogo, logoNote: logo.note, openings: new Set(), signal, onStage, forbidden, ownerOrder: stepOrder.length >= 2 ? stepOrder : ownerOrder, paper, steps, motivational, intel, crops, grade, families: new Map(),
        // A from-scratch request keeps its honesty rules in revisions too (no invented figures or claims, the illustrative fine print).
        scratch: brief0?.scratch ? {kit: brief0.scratch.kit, finance: profile.type === 'FINANCE' || /\b(trad(e|ing|er)|invest\w*|crypto|forex|stocks?|portfolio|brokerage|fintech)\b/i.test(`${wish} ${brief0.scratch.promise}`)} : null};
      if (ctx.scratch) ctx.forbidden = new Set([...ctx.forbidden, 'NUMBER', 'WIDGET']);
      // At most 12 requested ids go to the Director, ranked by the brief; the rest are reported as held back.
      const x = ctx, all = [...new Set([...(first.requested ?? []), ...matchTechniques(wish)])].filter(id => !forbidden.has(id)), {sent: requested} = rankRequested(all, wish, 12);
      const fresh = todo.filter(f => !f.reviseOf), revisions = todo.filter(f => f.reviseOf);
      // Targeted revisions: a patch on the parent's scene ids — the rest of the film stays exactly as it was.
      for (const film of revisions) {
        try {
          const parent = readFilm(store, film.reviseOf!), base = parent.renderPlan, patchable = !!base && !!parent.directorConcept && base.scenes.every(s => !!s.id);
          // A revision of named seconds never becomes a new plan: without scene ids it stops and says why.
          if (!patchable && film.revision) throw new AppError('REVISION_NOT_PATCHABLE', 'This film was made before its scenes had ids, so only the named part cannot be rebuilt without changing the rest.', 409);
          if (!patchable) {onStage('This version was made before scene ids existed: the Director plans it again with your notes · 12 %');
            const got = await askPlan(x, {archetype: first.purpose === 'TRAILER' ? archetypeOf(film) : null, combo: combinations(1, null, Date.now() % 1000)[0], requested, extra: {revise: {previousPlan: parent.directorConcept, ownerFeedback: film.feedback ?? '', rule: 'Keep what the owner praised, change what they criticised.'}}, tag: 'revise-full'});
            prepared.push(await prepareVersion(x, film, got.concept, got.by, null, got)); continue;}
          // A revision of named time ranges opens exactly the scenes in those ranges (kept in their timing).
          const concept0 = normalizeConcept(parent.directorConcept), locked = new Set(film.locked ?? parent.locked ?? []), fps = base!.fps || 30;
          const scope = film.revision ? {open: new Set(film.revision.open.filter(id => concept0.shots.some(s => s.id === id))), part: 'MIDDLE'} : revisionScope(concept0, film.feedback ?? '', locked);
          if (film.revision && !scope.open.size) for (const id of film.revision.open) scope.open.add(id);
          const sectionSeconds = Math.round(base!.scenes.filter(s => scope.open.has(s.id ?? '')).reduce((n, s) => n + s.frames, 0) / fps * 10) / 10;
          onStage(`The Director is revising the ${scope.part === 'ALL' ? 'version' : scope.part.toLowerCase()} with your notes (the rest stays exactly as it is) · 12 %`);
          const project = store.project(first.projectId);
          const got = await askJson(store, first.projectId, {schema: patchSchema(profile), system: patchInstructions(profile), tag: 'revise-patch', consentId: first.consentId ?? null, images: seen.map(s => s.asset),
            request: {kind: 'PHOTO_FILM_PATCH', purpose: first.purpose, brief: brief ? briefForDirector(brief) : null, revise: {plan: concept0, feedback: film.feedback ?? '', part: scope.part, changeable: [...scope.open], sectionSeconds}},
            data: {projectTitle: project.title, ownerWishes: film.instruction, ...mediaData(list, a, clips)}}, signal);
          const lockedAll = new Set(concept0.shots.map(s => s.id!).filter(id => !scope.open.has(id))), applied = applyPatch(concept0, got.data, lockedAll), safeNotes: string[] = [];
          applied.concept = safeConcept(x, applied.concept, safeNotes); applied.notes.push(...safeNotes);
          const t = resolveTune(parent.tune ?? {}, film.tune ?? {}), outputW = outputOf(first.aspect, String(t.resolution)).outW;
          const build: BuildCtx = {purpose: first.purpose, c: applied.concept, list, outputW, arch: base!.arch, variant: 0, variants: 1, reads: readMap, tune: t, counters: !!base!.style.counters, instruction: film.instruction ?? '', requested: new Set(film.requested ?? []), fps, strong: base!.style.emphasis === 'STRONG', profile, clips, clipReads: a.clips, fitToLength: !!brief, intel, crops, grade};
          // The opening or the middle keeps its length (what follows keeps its timing and reuses its rendered parts); the ending may grow.
          const rebuilt = await rebuildPatched(store, build, base!, applied.concept, applied.changed, scope.part === 'OPENING' || scope.part === 'MIDDLE', signal, onStage), f = got.data.film, clean = cleanFor(profile);
          const plan0: RenderPlan = {...rebuilt.plan, title: clean(f.title) ?? base!.title, tagline: f.tagline ? clean(f.tagline) : base!.tagline, cta: f.cta ? clean(f.cta) : base!.cta, musicQuery: f.musicQuery ? musicWords(f.musicQuery) : base!.musicQuery};
          // A revision changes only the opened scenes — the guard puts everything else back exactly.
          const guarded = film.revision ? guardPlan(base!, plan0, scope.open, film.revision.items) : null, plan = guarded?.plan ?? plan0;
          if (guarded && film.revision) patchFilm(store, film.id, {revision: {...film.revision, guard: guarded.restored}});
          patchFilm(store, film.id, {plannedBy: 'DIRECTOR', director: got.by, directorConcept: applied.concept, renderPlan: plan, fingerprint: fingerprint(applied.concept, base!.arch), concept: parent.concept, look: parent.look, plan: parent.plan, techniques: parent.techniques, photosSeen: seen.length,
            notes: [`revised the ${scope.part.toLowerCase()}: ${got.data.reason}`, ...applied.notes, ...rebuilt.notes].slice(0, 30), musicPick: f.musicQuery && !film.revision ? null : parent.music?.trackId ? {trackId: parent.music.trackId, start: parent.music.start ?? null} : null, tune: {...(parent.tune ?? {}), ...(film.tune ?? {})}});
          prepared.push({film: readFilm(store, film.id), plan, concept: applied.concept, build, tune: {...(parent.tune ?? {}), ...(film.tune ?? {})}, ids: new Set(parent.techniques?.used ?? [])});
        } catch (error) {if (signal?.aborted) throw error; prepared.push({film, error});}
      }
      // New plans: one version per request (each sees the versions already planned), then the variety check.
      const archetypes: Archetype[] | null = first.purpose === 'TRAILER' ? fresh.map(archetypeOf) : null, combos = combinations(Math.max(1, fresh.length), archetypes, Date.now() % 100_000, avoid.slice(0, 3).map(f => f.shape));
      if (combos[0] && first.preferShape) combos[0].shape = first.preferShape;
      if (combos[0] && first.preferHook) combos[0].hook = first.preferHook;
      // Each version gets a different style family (unless the owner fixed one), avoiding the
      // families of the project's recent films; the family's grammar becomes the combination the Director starts from.
      const fixedFamily = familyFromWords(wish) ?? (typeof first.tune?.family === 'string' && first.tune.family in FAMILIES ? first.tune.family as FamilyId : null);
      const familyList = assignFamilies(fresh.length, fixedFamily, earlier.map(f => f.family ?? '').filter(Boolean), first.purpose, Date.now() % 7);
      fresh.forEach((f, i) => {
        const id = (f.family && f.family in FAMILIES ? f.family as FamilyId : null) ?? familyList[i], fam = FAMILIES[id]; x.families.set(f.id, id);
        if (first.purpose === 'TRAILER' && !f.archetype && !f.directorConcept) {f.archetype = fam.archetype; if (archetypes) archetypes[i] = fam.archetype;}
        patchFilm(store, f.id, {family: id, ...(f.archetype ? {archetype: f.archetype} : {})});
        const cb = combos[i % combos.length]; if (!cb || (i === 0 && (first.preferShape || first.preferHook))) return;
        const shape = fam.shapes[(fixedFamily ? i : 0) % fam.shapes.length] ?? cb.shape, rule = SHAPE_RULES[shape];
        combos[i % combos.length] = {...cb, shape, hook: fam.hooks.find(h => rule?.hooks.includes(h)) ?? rule?.hooks[0] ?? cb.hook, cameras: fam.cameras, textStyle: fam.textStyles[i % fam.textStyles.length], transitions: fam.transitions, look: fam.look, voice: fam.voice};
      });
      const asked = new Map<string, Asked>(), prints: Fingerprint[] = [];
      const scratchFilms = new Set(scratchOn ? fresh.filter(f => !f.directorConcept).map(f => f.id) : []);
      for (const [i, f] of fresh.entries()) {
        if (scratchFilms.has(f.id)) continue;
        if (f.directorConcept) {asked.set(f.id, {concept: normalizeConcept(f.directorConcept), by: f.director ?? '', repairs: [], auto: f.plannedBy === 'LOCAL'}); continue;}
        onStage(`The Director is inventing version ${i + 1} of ${fresh.length} from your brief · 12 %`);
        const arch = archetypes?.[i] ?? null, others = [...asked.values()].map(q => fingerprint(q.concept, null, q.concept.treatment?.family ?? null));
        let got = await askPlan(x, {archetype: arch, combo: combos[i % combos.length], requested, extra: {versionNumber: i + 1, ofVersions: fresh.length, otherVersions: avoidOf(others)}, tag: i ? `plan-${i + 1}` : 'plan', family: x.families.get(f.id) ?? null});
        // Variety (§3): a version more than half the same as an earlier film is asked for once more; fewer than 3 structural
        // differences from the versions before it are repaired locally.
        let fp = fingerprint(got.concept, arch, x.families.get(f.id) ?? null);
        const worst = [...avoid, ...prints].map(o => ({o, s: similarity(fp, o)})).sort((m, n) => n.s - m.s)[0];
        if (worst && worst.s > 0.4 && !got.auto) {
          onStage(`Version ${i + 1} looked too much like an earlier film — asking the Director for a different one · 13 %`);
          try {got = await askPlan(x, {archetype: arch, combo: combos[i % combos.length], requested, extra: {tooSimilar: {overlap: overlapText(fp, worst.o), rule: 'Make this version structurally different (it shares more than 40 % with another): another opening and hook, another picture:element sequence, another order of the free beats, other scene kinds, transitions and captions.'}}, tag: 'variety', ladder: false, family: x.families.get(f.id) ?? null}); fp = fingerprint(got.concept, arch, x.families.get(f.id) ?? null);
            store.audit('PHOTO_FILM_VARIETY_REASK', {projectId: first.projectId, filmId: f.id, similarity: Math.round(worst.s * 100) / 100});} catch (error) {if (signal?.aborted) throw error;}
        }
        for (const o of prints) if (differences(fp, o) < 3) {const cb = combos[i % combos.length]; got = {...got, concept: {...got.concept, shape: cb.shape as Concept['shape'], hook: cb.hook as Concept['hook'], textStyle: cb.textStyle as Concept['textStyle']}}; fp = fingerprint(got.concept, arch, x.families.get(f.id) ?? null); break;}
        prints.push(fp); asked.set(f.id, got);
      }
      onStage(`Preparing ${fresh.length > 1 ? `${fresh.length} versions` : 'the version'}: scenes and the parts that come alive · 15 %`);
      const scratchPrints: Fingerprint[] = [];
      for (const [i, film] of fresh.entries()) {
        if (scratchFilms.has(film.id)) {
          // The treatment and shot list, the engine-drawn screens, the AI footage, then the ordinary pipeline.
          try {
            const famId = x.families.get(film.id) ?? 'SMOOTH_3D', kit = brief0!.scratch!.kit, finance = profile.type === 'FINANCE' || /\b(trad(e|ing|er)|invest\w*|crypto|forex|stocks?|portfolio|brokerage|fintech)\b/i.test(`${wish} ${kit.promise}`);
            const make = (others: unknown[]) => scratchVersion({store, projectId: first.projectId, filmId: film.id, purpose: first.purpose, aspect: first.aspect, seconds: brief0!.seconds, kit, fam: FAMILIES[famId], variant: i, profile, ownerWords: wish,
              ownerPhotos: list, ownerReads: a.reads, ownerClips: clips, ownerClipReads: a.clips, consentId: first.consentId ?? null, otherVersions: others, finance, steps: x.steps.map(q => ({step: q.n, name: q.name, kind: q.kind, ownerLines: q.lines})),
              renderScreen: (screen, theme, variant, out) => renderScreen(store, screen, theme, variant, out), work, signal, onStage});
            let sv = await make(avoidOf(scratchPrints)), fp = fingerprint(sv.concept, archetypes?.[i] ?? null, famId);
            // The diversity check: more than 40 % shared with another version → planned once more (its screens re-drawn).
            const worst = [...avoid, ...scratchPrints].map(o => ({o, s: similarity(fp, o)})).sort((m, n) => n.s - m.s)[0];
            // Never re-planned once money was spent on it (the approved shots are kept).
            if (worst && worst.s > 0.4 && !sv.by.startsWith('auto') && !sv.paidUsd) {
              onStage(`Version ${i + 1} looked too much like another — the Director plans it again · 13 %`);
              const again = await make([...avoidOf(scratchPrints), {tooSimilar: overlapText(fp, worst.o), rule: 'Make this version structurally different (another hook and opening shot, another order of the free beats, other screens arrangement, footage, transitions and type).'}]).catch(() => null);
              if (again) {migratePhotos(store); for (const q of sv.photos) store.db.prepare('DELETE FROM project_photos WHERE id=?').run(q.id); sv = again; fp = fingerprint(sv.concept, archetypes?.[i] ?? null, famId);}
            }
            scratchPrints.push(fp); madePhotos.push(...sv.photos);
            {const c = filmCard(store, first.projectId, film.id, i); if (c?.final) patchFilm(store, film.id, {aiCost: c.final});}
            const vlist = [...list, ...sv.photos], vclips = [...clips, ...sv.footage];
            const va: MediaAnalysis = {...a, key: scratchKey(vlist, vclips), reads: [...a.reads, ...sv.reads], clips: [...a.clips, ...sv.clipReads], summary: `Made from scratch: ${kit.name}${kit.promise ? ` — ${kit.promise}` : ''}`, notes: [...a.notes, ...sv.notes]};
            saveAnalysis(store, first.projectId, va);
            // One shared grade across the drawn screens, the AI footage and the owner's media (the screens are the reference).
            const vtones = [...tones.values()]; for (const q of sv.photos) vtones.push(await stillTone(store, q));
            const vintel = new Map([...x.intel, ...sv.intel]), vgrade = filmGrade(vtones, [...vintel.values()].map(v => ({luma: v.luma, rgb: v.rgb})));
            const vx: Ctx = {...x, list: vlist, clips: vclips, analysis: va, readMap: new Map(va.reads.map(q => [q.photo, q])), intel: vintel, grade: vgrade, ownerOrder: [], forbidden: new Set([...x.forbidden, 'NUMBER', 'WIDGET']), scratch: {kit, finance}};
            versionCtx.set(film.id, vx); film.photoIds = vlist.map(q => q.id); patchFilm(store, film.id, {photoIds: film.photoIds, analysisKey: va.key});
            prepared.push(await prepareVersion(vx, film, sv.concept, sv.by, null, {repairs: sv.notes, auto: sv.by.startsWith('auto')}));
          } catch (error) {if (signal?.aborted) throw error; prepared.push({film, error});}
          continue;
        }
        try {const got = asked.get(film.id)!, arch = archetypes?.[i] ?? null;
          // The plan's missing shots through the cost router (the version gets its own clips when some are made).
          const gap = await fillGaps(x, film, i, got.concept, work); if (gap.x !== x) versionCtx.set(film.id, gap.x);
          // An auto plan is not sent back to the Director (it already failed to plan); its repairs are noted on the version.
          const ver = await prepareVersion(gap.x, film, gap.concept, got.by || null, got.auto ? null : (extra, tag) => askPlan(gap.x, {archetype: arch, combo: combos[i % combos.length], requested, extra, tag, ladder: false, family: x.families.get(film.id) ?? null}).then(r => r.concept), {auto: got.auto, repairs: [...got.repairs, ...gap.notes]});
          // The paid plates and brand clips of the FINAL plan (only what is seen; the brand library first).
          await finalClips(gap.x, film, i, ver, work); prepared.push(ver);
          {const c1 = filmCard(store, first.projectId, film.id, i), c2 = filmCard(store, first.projectId, film.id, i + 100), fin = [c1?.final, c2?.final].filter((q): q is {usd: number; actual: boolean} => !!q);
            if (fin.length) patchFilm(store, film.id, {aiCost: {usd: Math.round(fin.reduce((n, q) => n + q.usd, 0) * 100) / 100, actual: fin.every(q => q.actual)}});}}
        catch (error) {if (signal?.aborted) throw error; prepared.push({film, error});}
      }
    }
    // The screens drawn for from-scratch versions join the film's pictures (rendering, checks, poster).
    if (madePhotos.length) list = [...list, ...madePhotos.map(p => freshPhoto(store, p))];
    const prepareSeconds = Math.round((Date.now() - Date.parse(startedAt)) / 1000);
    // Music one version after another (no two versions share a track), found while the previous version renders.
    const usedMusic = new Set<string>(batch.filter(f => !todo.includes(f)).map(f => f.music?.trackId).filter((q): q is string => !!q));
    // A version's first choice also avoids the tracks of the project's recent films (a different track every film).
    const recentTracks = films(store, first.projectId).filter(f => f.status === 'READY' && f.batchId !== first.batchId && f.music?.trackId).slice(0, 8).map(f => f.music!.trackId!);
    // The tracks of the project's last 3 finished films are never chosen again by the
    // engine (only the owner's own pick can repeat one); only when nothing else can be heard at all is that rule relaxed.
    const lastThree = new Set(recentTracks.slice(0, 3));
    let chain: Promise<unknown> = Promise.resolve();
    // The music query is the owner's own music words first (brief, chat, setup answers), then the Director's
    // query; the archetype's words only when there are none. The title's time lets the title hit count in the choice.
    const musicWanted: string[][] = [];
    const musicDone: Array<Promise<{music: Picked | null; seconds: number}>> = prepared.map((r, idx) => {
      const task = chain.then(async () => {const began = Date.now(); if ('error' in r) return {music: null, seconds: 0};
        const fam = r.film.family && r.film.family in FAMILIES ? FAMILIES[r.film.family as FamilyId] : null, t = resolveTune(r.tune), energy = (t.energy !== 'AUTO' ? t.energy : r.film.musicPick?.energy ?? fam?.energy ?? DEFAULT_ENERGY[first.purpose]) as Energy, fixed = r.film.musicPick?.start ?? (t.musicStart >= 0 ? t.musicStart : null);
        const c0 = composeFromPlan(r.plan, first.purpose, first.aspect, t, r.tune, [], filmPhotos(list, first.purpose, W)).props, seconds = c0.frames / c0.fps, card = c0.items.find(q => q.kind === 'CARD' && q.style === 'TITLE'), titleSec = card ? card.from / c0.fps : null, climaxItem = c0.items.find(q => q.id === r.plan.climaxId && (q.kind === 'NUMBER' || q.kind === 'SHOT')), climaxSec = climaxItem ? climaxItem.from / c0.fps : titleSec;
        const own = ownerMusicWords(r.film.instruction), query = r.film.musicPick?.query ? musicWords(r.film.musicPick.query) : `${own ? `${own} ` : ''}${musicWords(`${r.plan.musicQuery} ${own ? '' : fam?.music ?? ''}`)}${r.film.musicPick?.energy ? ` ${ENERGY_WEIGHTS[energy].words}` : ''}`;
        musicWanted[idx] = wantedMoods(`${query} ${MUSIC_GENRE[first.purpose]}`.toLowerCase(), energy);
        let m: Picked | null = null;
        try {
          if (r.film.musicPick?.trackId) m = await musicTrack(store, first.projectId, r.film.musicPick.trackId, seconds, energy, fixed, signal);
          else if (r.film.mode === 'RERENDER' && !r.film.musicPick && r.film.music?.trackId) m = await musicTrack(store, first.projectId, r.film.music.trackId, seconds, energy, fixed ?? r.film.music.start ?? null, signal).catch(() => null);
          if (!m) m = await musicFor(store, first.projectId, first.purpose, query, seconds, new Set([...usedMusic, ...recentTracks]), signal, energy, fixed, titleSec, climaxSec);
          if (!m) m = await musicFor(store, first.projectId, first.purpose, query, seconds, new Set([...usedMusic, ...lastThree]), signal, energy, fixed, titleSec, climaxSec);
        } catch (error) {if (signal?.aborted) throw error;}
        if (!m) try {m = await musicFor(store, first.projectId, first.purpose, own || (r.plan.arch ? ARCHETYPE[r.plan.arch].music : RECIPES[first.purpose].music), seconds, new Set([...usedMusic, ...lastThree]), signal, energy, fixed, titleSec, climaxSec);} catch (error) {if (signal?.aborted) throw error;}
        if (!m) try {m = await musicFor(store, first.projectId, first.purpose, own || RECIPES[first.purpose].music, seconds, usedMusic, signal, energy, fixed, titleSec, climaxSec); if (m) m.why = `${m.why ?? ''} · every other track was used in the last 3 films`;} catch (error) {if (signal?.aborted) throw error;}
        if (m) usedMusic.add(m.trackId); return {music: m, seconds: Math.round((Date.now() - began) / 1000)};});
      chain = task.catch(() => {}); return task;});
    musicDone.forEach(p => p.catch(() => {}));
    for (const [i, r] of prepared.entries()) {
      const film = r.film;
      if ('error' in r) {fail(r.error, [film.id]); remaining = remaining.filter(id => id !== film.id); continue;}
      const label = `Version ${(film.variant ?? i) + 1} of ${batch.length} · ${film.concept ?? 'film'}`, versionStart = Date.now();
      if (i > 0) patchFilm(store, film.id, {status: 'RUNNING', startedAt: now()});
      const step = (p: number, text: string) => onStage(`${label} · ${text} · ${Math.min(99, Math.round(p * 100))} %`);
      try {
        step(0, 'choosing the music that fits');
        const {music, seconds: musicSeconds} = await musicDone[i], musicWait = Math.round((Date.now() - versionStart) / 1000);
        // Trailer fit: one of the track's strongest hits lands on the title card (twice: the cuts re-snap to
        // the moved beats). Films without a title card keep the best section.
        let titleHitMs: number | null = null;
        const titleAt = (beats: number[]) => {const t0 = resolveTune(r.tune), c = composeFromPlan(r.plan, first.purpose, first.aspect, t0, r.tune, beats, filmPhotos(list, first.purpose, W), {titleHits: hitsOf(music)}).props, it = c.items.find(x => x.kind === 'CARD' && x.style === 'TITLE'), cl = c.items.find(x => x.id === r.plan.climaxId && (x.kind === 'NUMBER' || x.kind === 'SHOT')); return it ? {sec: it.from / c.fps, seconds: c.frames / c.fps, climax: cl ? cl.from / c.fps : it.from / c.fps} : null;};
        /** After EVERY retime (review, self-check, studio fix) the title is re-snapped to the nearest strong hit (±250 ms). */
        const resnapTitle = (force = false) => {
          if (!music || r.film.musicPick?.start) return;
          for (let pass = 0; pass < 2; pass++) {const at = titleAt(music.beats); if (!at) break; const off = titleHitOffset(music, at.sec); if (!force && off != null && Math.abs(off) <= 250) break; const moved = alignToTitle(music, at.sec, at.seconds, at.climax); if (moved) Object.assign(music, moved); else break; force = false;}
          const at = titleAt(music.beats); titleHitMs = at ? titleHitOffset(music, at.sec) : null; music.thinIntro = introStrength(music.env, music.start) < 0.4;
          const kept = readFilm(store, film.id).music; if (kept) patchFilm(store, film.id, {music: {...kept, start: music.start, titleHitMs, rise: music.rise ?? null}});
        };
        if (music && !r.film.musicPick?.start) {resnapTitle(true);}
        if (music) music.thinIntro = introStrength(music.env, music.start) < 0.4;
        // Never silent without telling: the film view offers the Music tab when no track was found.
        patchFilm(store, film.id, {music: music ? {title: music.title, creator: music.creator, attribution: music.attribution, trackId: music.trackId, assetId: music.assetId, start: music.start, score: music.score ?? null, source: music.source, mood: music.mood, license: music.license, titleHitMs, why: music.why ?? null, rise: music.rise ?? null} : null,
          note: music ? '' : 'No music found — add a track in the Music tab (or get the starter pack there), then re-score this version.', noMusic: !music});
        // The version's fingerprint carries its track (the diversity check compares tracks too).
        {const fp = readFilm(store, film.id).fingerprint; if (fp && music) patchFilm(store, film.id, {fingerprint: {...fp, track: music.trackId}});}
        // The review loop (with the music) before the final render: preview, checks, critique, patch, checked again.
        const reviewStart = Date.now();
        const vctx = ctxOf(film.id), review = film.review !== false && film.mode !== 'RERENDER' && vctx ? await reviewVersion(vctx, r, music, work, (p, text) => step(p * 0.3, text)) : null;
        const reviewSeconds = Math.round((Date.now() - reviewStart) / 1000);
        const tune = resolveTune(r.tune), cut = (film.change ?? '').startsWith('cutdown:') ? Number(film.change!.split(':')[1]) : null, {scale, outW, outH} = outputOf(first.aspect, String(tune.resolution));
        // What the owner's words forbid is enforced again at render (a stored or edited plan included).
        const forbiddenHere = new Set([...(readFilm(store, film.id).forbidden ?? []), ...(ctx?.forbidden ?? [])]);
        const renderStart = Date.now();
        // The checks count real losing figures (red marks that hold a figure the owner did not ask for).
        const checkList: Photo[] = []; for (const p of list) {const k = vctx ? vctx.list.findIndex(q => q.id === p.id) : -1; checkList.push(vctx && k >= 0 ? {...p, losses: await figureLosses(vctx, k + 1)} : p);}
        /** One render of the plan: the guarded film, the pictures at their shown size, the render, the mastering and the measures. */
        const renderOnce = async (pass: number) => {
          resnapTitle();
          // The combined motion guard (§15): camera, transitions, raised layers and cuts checked together; fixes are listed on the version.
          const composed = composeFromPlan({...r.plan, scenes: enforceForbidden(r.plan.scenes, forbiddenHere)}, first.purpose, first.aspect, tune, r.tune, music?.beats ?? [], filmPhotos(list, first.purpose, outW), {...(cut ? {titleSeconds: cut <= 8 ? 1.6 : cut <= 16 ? 1.9 : undefined, ctaSeconds: cut <= 8 ? 1.3 : cut <= 16 ? 1.6 : undefined} : {}), titleHits: hitsOf(music)});
          // The music builds from its floor to full level at the drop (the climax, else the title).
          const drop = composed.props.items.find(q => q.id === r.plan.climaxId && (q.kind === 'NUMBER' || q.kind === 'SHOT')) ?? composed.props.items.find(q => q.kind === 'CARD' && q.style === 'TITLE');
          const props: FilmProps = {...composed.props, openHook: !!music?.thinIntro, pulse: music ? await pulseOf(store, music, composed.props.frames, composed.props.fps) : [], musicBuild: music && drop && recipeOn(first.purpose, tune) ? {to: drop.from, floor: buildFloor(tune.musicFloor, music.rise)} : null, sharpK: MAX_UPSCALE / scale}, limited = limitedScreens(r.plan, list, outW, tune);
          patchFilm(store, film.id, {limited: limited.length ? `Picture${limited.length > 1 ? 's' : ''} ${limited.join(', ')} ${limited.length > 1 ? 'are' : 'is'} limited by ${limited.length > 1 ? 'their' : 'its'} own resolution at ${outW} px wide: the camera zooms less there so the text stays sharp.` : null, motion: composed.report, sceneTimes: timesOf(props)});
          const output = join(work, `film-${i}-${pass}.mp4`), again = pass ? ' (after the self-check fix)' : '';
          let shown = -1, note = '';
          step(0.31, `preparing the pictures at the size the film shows them${again}`);
          const fit = await fitSources(store, list, first.purpose, props, scale, signal);
          const rendered = await renderFilm(store, props, list, music, output, signal, p => {const pct = Math.floor(p * 100); if (pct > shown) {shown = pct; step(0.32 + p * 0.6, `rendering ${pct} %${scale > 1 ? ` at ${outW}×${outH}` : ''}${again}${note ? ` (${note})` : ''}`);}}, {tune, scale, ids: r.ids, fit, forbidden: forbiddenHere, onNote: text => {note = text; step(0.32 + shown / 100 * 0.6, `rendering ${shown} % (${text})`);}});
          let finalPath = output, loudness: Awaited<ReturnType<typeof loudnessOf>> | null = null;
          if (music || rendered.sounds.length) {step(0.93, `balancing the sound${again}`); const mastered = await master(output, join(work, `film-${i}-${pass}-loud.mp4`), signal); finalPath = mastered.path; loudness = mastered.loudness;}
          // The final check of the finished file (black frames, sound) and the version's measured quality.
          step(0.95, `checking the finished film${again}`);
          const seconds = props.frames / props.fps, measured = await measure(finalPath, music ? finalPath : null, seconds, signal);
          const faults = localChecks(props, {issues: composed.issues, preview: {assetId: '', frames: [], audio: music ? finalPath : null, seconds, ...measured, loudness: null}, brief, pictureText: pictureTextOf(list, analysis?.reads ?? film.plan?.reads ?? [])});
          step(0.96, `measuring the finished film (motion, brightness, text size, sound)${again}`);
          const quality = await filmQuality({store, props, file: finalPath, plan: r.plan, list: checkList, rigs: composed.rigs, lra: loudness?.lra ?? null, drop: drop ? drop.from / props.fps : null, signal}).catch(() => null);
          return {composed, props, limited, rendered, finalPath, loudness, seconds, faults, quality};
        };
        // The built-in self-check of the finished film; a MAJOR failure gets ONE automatic fix pass, then the result is reported.
        const checkOf = (o: Awaited<ReturnType<typeof renderOnce>>) => selfCheck({props: o.props, seconds: o.seconds, order: ctx?.ownerOrder.length ? ctx.ownerOrder : briefOrder(brief?.story.order, list.length), photoIds: list.map(p => p.id), minSeconds: brief ? tune.filmMinSeconds : null, maxSeconds: brief ? tune.filmMaxSeconds : null,
          forbidden: forbiddenHere, used: readFilm(store, film.id).techniques?.used ?? [], pictures: new Map(checkList.map((p, k) => [p.id, {labels: (analysis?.reads ?? film.plan?.reads ?? []).find(q => q.photo === k + 1)?.facts.labels ?? [], losses: p.losses ?? [], minW: sharpWOf(p, outW)}])),
          destination: r.plan.destination, title: r.plan.title, cta: r.plan.cta, music: music ? {mood: music.mood, wanted: musicWanted[i] ?? [], titleHitMs, upload: music.source === 'your upload'} : null, sounds: o.rendered.sounds, loudness: o.loudness, rigs: o.composed.rigs, quality: o.quality, missing: missingRequired(o.props, brief, pictureTextOf(list, analysis?.reads ?? film.plan?.reads ?? []))});
        let out = await renderOnce(0), check = checkOf(out);
        // A revision changes nothing the owner did not name: no automatic self-fix or studio pass (they re-time, re-word and re-grade).
        const revising = !!readFilm(store, film.id).revision;
        const fixable = revising ? [] : check.items.filter(q => q.status === 'FAIL' && q.severity === 'MAJOR' && ['READING', 'FORBIDDEN', 'POINTER', 'LEAK', 'LOSSES', 'NUMBER', 'OWNER_LINES', 'STILL', 'DARK', 'TEXT_SIZE', 'BRIGHT', 'SHARP'].includes(q.id));
        if (fixable.length) {
          const measureLosses = (plan: RenderPlan) => {const c = composeFromPlan({...plan, scenes: enforceForbidden(plan.scenes, forbiddenHere)}, first.purpose, first.aspect, tune, r.tune, music?.beats ?? [], filmPhotos(list, first.purpose, outW)); return new Map(lossesOnScreen(c.props, c.rigs, id => checkList.find(p => p.id === id)?.losses ?? []).filter(h => h.id).map(h => [h.id!, h.count]));};
          const fixed = selfFix(r.plan, fixable.map(q => q.id), forbiddenHere, out.props, list, outW, measureLosses, out.quality);
          if (fixed.length) {step(0.3, 'the self-check found a fault — fixing it and rendering once more'); out = await renderOnce(1); check = {...checkOf(out), fixed};}
        }
        // "would a top studio ship this?" — the rubric on the finished film (contact sheet + measurements); any score
        // below the bar gets ONE automatic fix pass (swap a weak segment, re-snap, re-grade, re-time, brighten, sharpen, motion, copy).
        let studio: StudioReview | null = null;
        if (!revising) try {
          step(0.97, 'the studio check: would a top studio ship this?');
          const me = readFilm(store, film.id), mine = me.fingerprint, others = films(store, first.projectId).filter(f => f.id !== film.id && !!f.fingerprint && (f.batchId === film.batchId || f.status === 'READY')).slice(0, 8);
          const sim = mine && others.length ? Math.max(...others.map(f => similarity(mine, f.fingerprint!))) : null, hc = highlightChecks.get(film.id) ?? {highlights: 0, dropped: 0};
          const gate = (o2: typeof out, pass: 'FIRST' | 'AFTER_FIX', reuse: StudioReview | null = null) => studioReview(store, {projectId: first.projectId, file: o2.finalPath, props: o2.props, quality: o2.quality, consentId: film.mode !== 'RERENDER' && film.consentId && film.showPhotos !== false ? film.consentId : null,
            others: others.map(f => `${f.family ?? f.concept ?? 'film'} · opens ${f.fingerprint?.opening ?? '?'} · ${f.music?.title ?? 'no track'}`), family: me.family ?? null, treatment: me.treatment ?? null, similarity: sim, highlightsDropped: hc.dropped, highlights: hc.highlights, pass, signal, reuse});
          studio = await gate(out, 'FIRST');
          if (studio.verdict === 'FIX') {
            const applied = await studioFix(vctx, r.plan, studio, out.props, out.quality, list, outW, forbiddenHere, r);
            if (applied.length) {
              step(0.3, `the studio check scored ${studio.below.map(d => `${d} ${studio!.scores[d]}`).join(', ')} (bar ${STUDIO_BAR}) — fixing and rendering once more`);
              out = await renderOnce(2); check = {...checkOf(out), fixed: check.fixed};
              // The Director is asked again only when the fix changed what it judges (copy, segments, timing);
              // a fix of measured things is re-measured on this PC and its first judgement stands.
              const creative = applied.some(a => /new line|swapped|weak clip left|re-timed/.test(a));
              const after = await gate(out, 'AFTER_FIX', creative ? null : studio); studio = {...after, applied, before: studio.scores, fixes: studio.fixes};
              patchFilm(store, film.id, {renderPlan: r.plan, tune: r.tune});
            } else studio = {...studio, applied: ['no automatic fix applied to these scores']};
          }
        } catch (error) {if (signal?.aborted) throw error; studio = null;}
        patchFilm(store, film.id, {studio});
        const {composed, props, limited, rendered, finalPath, seconds} = out;
        // The sound of the finished film, kept on the version: every effect with its time and source, and the measured loudness.
        patchFilm(store, film.id, {sounds: rendered.sounds, loudness: out.loudness, selfCheck: check, measures: out.quality, ...(check.fixed.length ? {renderPlan: r.plan} : {})});
        const finalFaults = [...out.faults, ...selfCheckFaults(check).filter(f => !out.faults.some(o => o.problem === f.problem))];
        void composed;
        // A "could not fix" line stays only while the finished film still fails that measure.
        const report: ReviewReport = review ? {...review, faults: [...review.faults.filter(f => f.source === 'DIRECTOR'), ...finalFaults], unfixed: stillUnfixed(review.unfixed, [...review.faults.filter(f => f.source === 'DIRECTOR'), ...finalFaults]), status: finalFaults.some(f => f.severity === 'MAJOR') || review.status === 'ISSUES' ? 'ISSUES' : review.status}
          : {status: finalFaults.some(f => f.severity === 'MAJOR') ? 'ISSUES' : 'PASSED', rounds: 0, faults: finalFaults, fixed: [], director: null, note: film.mode === 'RERENDER' ? 'A local re-render of a reviewed plan: the finished film was checked on this PC.' : 'Review switched off for this version: the finished film was checked on this PC.', previewAssetId: null, sheetIds: []};
        const quality = scoreVersion({faults: report.faults, props, brief, missing: missingRequired(props, brief, pictureTextOf(list, analysis?.reads ?? [])).length, musicScore: music?.score ?? null, limited: limited.length});
        step(0.97, 'saving a poster frame');
        const posterId = await posterFrame(store, work, props, list, `v${i}`);
        void pruneChunks(store);
        const committed = await commitFile(store, finalPath, 'video/mp4', {kind: 'PHOTO_FILM', projectId: first.projectId, filmId: film.id, batchId: film.batchId ?? null, concept: film.concept, purpose: first.purpose, width: outW, height: outH, frames: props.frames, fps: props.fps, music: music ? {assetId: music.assetId, start: music.start} : null});
        patchFilm(store, film.id, {status: 'READY', result: {assetId: committed.id, width: outW, height: outH, bytes: committed.size, seconds: Math.round(seconds * 10) / 10}, posterId, reviewReport: report, quality, reuse: rendered,
          timings: {prepare: i === 0 ? prepareSeconds : 0, music: i === 0 ? musicSeconds : musicWait, review: reviewSeconds, render: Math.round((Date.now() - renderStart) / 1000), total: Math.round((Date.now() - (i === 0 ? Date.parse(startedAt) : versionStart)) / 1000)}});
        // A revision reports each request (done only when this render carries it) and every change nobody asked for.
        {const done = readFilm(store, film.id), parentPlan = done.reviseOf ? readFilm(store, done.reviseOf).renderPlan : null;
          if (done.revision && parentPlan) {const after = specOf(done, timesOf(props), props.fps), items = done.revision.items;
            const results = itemResults({items, spec: done.revision.spec, base: parentPlan, plan: r.plan, open: new Set(done.revision.open), resolution: {asked: items.find(q => q.resolution)?.resolution ?? null, width: outW, height: outH}, labelFree: true});
            patchFilm(store, film.id, {revision: {...done.revision, results, unrequested: unrequestedChanges(done.revision.spec, after, done.revision.ranges, allowsOf(items))}});}}
        store.audit('PHOTO_FILM_READY', {projectId: first.projectId, filmId: film.id, batchId: film.batchId ?? null, concept: film.concept, purpose: first.purpose, photos: list.length, sha256: committed.sha256, mode: film.mode ?? 'PLAN', review: report.status, score: quality.score});
      } catch (error) {if (signal?.aborted) throw error; fail(error, [film.id]);}
      remaining = remaining.filter(id => id !== film.id);
    }
    if (first.batchId) await recommend(store, first, brief, signal, onStage);
    onStage('Complete · 100 %');
  } catch (error) {fail(error, remaining); throw error;}
  finally {
    await rm(work, {recursive: true, force: true}).catch(() => {});
    // A film made for a video revision hands back to that revision (the splice into the owner's video, or its report).
    for (const f of batch) {try {const now1 = readFilm(store, f.id); if (now1.revision?.videoRevisionId && !ACTIVE.has(now1.status)) (await import('./video-revision.js')).filmSettled(store, now1);} catch {/* the revision reports it on its next look */}}
  }
}
/**
 * Choosing the best result: with several finished versions in a batch, the measured scores are combined with the Director's
 * comparative ranking (each version's review strips, the brief) and the best version is marked Recommended. The owner chooses.
 */
async function recommend(store: Store, first: PhotoFilmRecord, brief: FilmBrief | null, signal: AbortSignal | undefined, onStage: (s: string) => void) {
  const done = films(store, first.projectId).filter(f => f.batchId === first.batchId && f.status === 'READY' && f.result && f.quality).sort((a, b) => (a.variant ?? 0) - (b.variant ?? 0));
  if (done.length < 2) return;
  const sheets = done.map(f => f.reviewReport?.sheetIds[0] ?? null);
  let ranked: z.infer<typeof RankSchema> | null = null;
  if (first.consentId && sheets.every(Boolean)) {
    onStage('The Director compares the versions · 99 %');
    try {ranked = (await askJson(store, first.projectId, {schema: RankSchema, system: RANK_INSTRUCTIONS, tag: 'rank', consentId: first.consentId, images: done.map((f, k) => {const a = store.asset(sheets[k]!); return {id: `rank-${f.id}`, sha256: a.sha256, path: a.path};}),
      request: {kind: 'PHOTO_FILM_RANK', brief: brief ? briefForDirector(brief) : null, versions: done.map((f, k) => ({version: k + 1, sheet: k + 1, concept: f.concept, seconds: f.result!.seconds, measuredScore: f.quality!.score, majorFaults: (f.reviewReport?.faults ?? []).filter(q => q.severity === 'MAJOR').map(q => q.problem).slice(0, 6)}))}, data: {}}, signal)).data;}
    catch (error) {if (signal?.aborted) throw error; store.audit('PHOTO_FILM_RANK_SKIPPED', {projectId: first.projectId, batchId: first.batchId, reason: error instanceof AppError ? error.code : 'UNEXPECTED'});}
  }
  const scored = done.map((f, k) => {const d = ranked?.ranking.find(q => q.version === k + 1) ?? null; return {f, d, score: Math.round(d ? 0.6 * f.quality!.score + 0.4 * d.score : f.quality!.score)};});
  const best = scored.reduce((m, q) => q.score > m.score ? q : m, scored[0]);
  for (const q of scored) patchFilm(store, q.f.id, {quality: {...q.f.quality!, score: q.score, director: q.d ? {score: q.d.score, reason: q.d.reason} : null} satisfies Quality, recommended: q === best});
}

/** Worker: puts a finished film into the project's videos, so it can be edited on the timeline like a recording. */
export async function executePhotoFilmAdd(store: Store, job: Job, signal?: AbortSignal, onStage: (s: string) => void = () => {}) {
  const id = z.object({filmId: z.string().uuid()}).strict().parse(job.payload).filmId, film = readFilm(store, id);
  if (!film.result) throw new AppError('FILM_NOT_READY', 'The film is not finished yet.', 409);
  const {normalizeStoredSource} = await import('../../packages/core/import-source.js');
  const name = `${RECIPES[film.purpose].label} — ${film.plan?.title ?? 'photo film'}${film.concept ? ` (${film.concept})` : ''}.mp4`.slice(0, 200);
  const source = await normalizeStoredSource(store, film.projectId, film.result.assetId, name, signal, onStage);
  patchFilm(store, id, {addedSourceId: source.id});
}

/**
 * Starts a revision of a finished version (the revise button, the chat's reviseFilm, and every revision of an existing video):
 * the Director patches only the part the owner's words are about; locked and untouched scenes stay exactly as they were. With
 * `revision` the scenes it may change are exactly the ones in the named ranges, the setup questions
 * and the review loop are not run, and the version reports each request and anything that changed unasked.
 */
export async function startFilmRevision(store: Store, parent: PhotoFilmRecord, body: {feedback: string; techniques?: string[]; review?: boolean; tune?: Record<string, unknown>; locked?: string[] | null; revision?: PhotoFilmRecord['revision']}, changed: () => void): Promise<PhotoFilmRecord> {
  const projectId = parent.projectId; settleFilms(store, projectId);
  if (films(store, projectId).some(f => ACTIVE.has(f.status))) throw new AppError('FILM_RUNNING', 'Films are already being made. Wait for them or cancel first.', 409);
  await connectedDirector(store, projectId);
  const id = randomUUID(), batchId = randomUUID(), consentId = parent.showPhotos !== false ? `owner-photo-film-consent:${batchId}` : null;
  if (consentId) store.audit('PHOTO_FILM_IMAGE_CONSENT', {projectId, batchId, consentId, photos: parent.photoIds.length, scope: 'DIRECTOR_REVISION_AND_REVIEW', grantedBy: 'OWNER_REVISE_FILM_ACTION'});
  const requested = [...new Set([...knownTechniques(body.techniques ?? []), ...matchTechniques(body.feedback), ...(parent.requested ?? [])])], rev = body.revision ?? null;
  const rec: PhotoFilmRecord = {id, projectId, batchId, variant: 0, variants: 1, preflightId: parent.preflightId, briefId: parent.briefId ?? null, analysisKey: parent.analysisKey ?? null, archetype: parent.archetype ?? archetypeOf(parent), brandOverride: parent.brandOverride ?? null, cta: parent.cta ?? null, showPhotos: parent.showPhotos, consentId, purpose: parent.purpose, aspect: parent.aspect,
    instruction: [parent.instruction, `Revision notes (the owner's own words, binding): ${body.feedback}`].filter(Boolean).join('\n').slice(0, OWNER_WORDS * 2), photoIds: parent.photoIds, createdAt: now(), updatedAt: now(), status: 'QUEUED', jobId: null, error: null, result: null,
    mode: 'PLAN', reviseOf: parent.id, parentId: parent.id, feedback: body.feedback, review: rev ? false : body.review ?? true, requested, tune: {...(parent.tune ?? {}), ...cleanTune(body.tune ?? {})},
    change: rev ? `revision: ${rev.ranges.map(rangeText).join(', ') || 'named parts'}` : 'revised', locked: rev ? [] : body.locked ?? parent.locked ?? [], revision: rev, sceneTimes: null};
  saveFilm(store, rec);
  const job = store.enqueue(projectId, 'PHOTO_FILM', {batchId}, `${projectId}:photo-film:${batchId}`); patchFilm(store, id, {jobId: job.id});
  store.audit('PHOTO_FILM_REVISE', {projectId, filmId: id, parentId: parent.id, review: rec.review, locked: rec.locked?.length ?? 0, revision: !!rev}); changed();
  return readFilm(store, id);
}
/**
 * The concrete plan of a revision of a finished film, before anything renders: each RANGE item mapped to the scenes on screen
 * in those seconds (the film's measured timeline), the locked spec of everything else, and the Director's binding brief. An
 * item that maps to nothing is reported NOT_DONE with the reason (the owner is asked), never swapped for another change.
 */
export function planFilmRevision(store: Store, parent: PhotoFilmRecord, items: RevisionItem[], ranges?: Map<number, RevisionRange[]>): {revision: NonNullable<PhotoFilmRecord['revision']>; feedback: string; problems: string[]} | null {
  const t = filmTimes(store, parent); if (!t || !parent.renderPlan || !parent.result) return null;
  const spec = specOf(parent, t.times, t.fps), lines: string[] = [], problems: string[] = [], open = new Set<string>(), all: RevisionRange[] = [];
  const results: NonNullable<NonNullable<PhotoFilmRecord['revision']>['results']> = [];
  for (const item of items) {
    const r = ranges?.get(item.n) ?? item.ranges;
    if (item.kind !== 'RANGE') {
      results.push({n: item.n, text: item.text, kind: item.kind, ranges: [], status: 'PLANNED', reason: item.kind === 'GLOBAL' ? 'it names no part of the video' : null,
        change: item.kind === 'REMOVE_LABEL' ? 'no corner label on the final render' : item.kind === 'QUALITY' ? `render at ${item.resolution === '2160' ? '4K' : `${item.resolution ?? 'the highest '}p`} with the sharpest text` : 'needs a time range'});
      if (item.kind === 'GLOBAL') problems.push(`${item.n}: it names no part of the video — which seconds is it about?`);
      continue;
    }
    const ids = openScenes(spec, r, parent.renderPlan);
    if (!ids.length) {results.push({n: item.n, text: item.text, kind: item.kind, ranges: r, status: 'NOT_DONE', change: `${r.map(rangeText).join(', ')}: no scene there`, reason: 'the film has no scene in those seconds'}); problems.push(`${item.n}: no scene of the film is at ${r.map(rangeText).join(', ')}`); continue;}
    ids.forEach(id => open.add(id)); all.push(...r);
    results.push({n: item.n, text: item.text, kind: item.kind, ranges: r, status: 'PLANNED', change: `rebuild ${r.map(rangeText).join(', ')} (scenes ${ids.join(', ')})`, reason: null});
    lines.push(`${item.n}. ${r.map(rangeText).join(', ')} — change ONLY scenes ${ids.join(', ')}: ${item.text.replace(/\s+/g, ' ').slice(0, 900)}`);
  }
  const feedback = ['REVISION of the existing film — not a new film. Change only the scenes named below; every other scene, the order, each scene\'s length, the captions\' words, the font, the colours, the music and the end card stay exactly as they are. Each changed part keeps its original length.', ...lines].join('\n').slice(0, OWNER_WORDS);
  return {revision: {items, open: [...open], spec, ranges: all, results}, feedback, problems};
}
export function registerPhotoFilms(app: FastifyInstance, store: Store, changed: () => void) {
  const uuid = z.string().uuid();
  registerFootage(app, store, changed);
  registerVideoGen(app, store, changed);
  registerAiModels(app, store, changed);
  registerAiPage(app, store, changed);
  registerCostCards(app, store, changed);
  registerAiClip(app, store, changed);
  registerUpscaleEngine(store);
  registerTalkingHead(app, store, changed);
  registerVideoRevisions(app, store, changed);
  registerSizedExports(app, store, changed);
  registerAiChoices(app, store);
  const publicFilm = (f: PhotoFilmRecord) => {const {renderPlan: _p, directorConcept: _d, fingerprint: _f, ...rest} = f;
    return {...rest, scenes: f.renderPlan?.scenes.length ?? null, shape: f.renderPlan?.shape ?? f.plan?.shape ?? null, hook: f.renderPlan?.hook ?? f.plan?.hook ?? null, contentType: f.renderPlan?.contentType ?? null, tuneText: f.tune && Object.keys(f.tune).length ? describeTune(f.tune) : null};};
  const view = (projectId: string) => {
    const jobs = new Map(store.jobs(projectId).filter(j => j.type === 'PHOTO_FILM' || j.type === 'PHOTO_FILM_ADD').map(j => [j.id, j]));
    settleFilms(store, projectId);
    const batchStart = new Map<string, string>(); for (const f of films(store, projectId)) if (f.jobId && f.startedAt && (!batchStart.has(f.jobId) || f.startedAt < batchStart.get(f.jobId)!)) batchStart.set(f.jobId, f.startedAt);
    // Non-destructive versioning: every finished render stays in the project — a new request, a revision, a re-tune, a
    // cut-down, new music or another format is appended as a new version, newest first; nothing is replaced or deleted.
    const versions = films(store, projectId).filter(f => f.status === 'READY' && f.result).map(f => ({versionId: f.id, batchId: f.batchId ?? null, timestamp: f.updatedAt, styleName: f.concept ?? f.plan?.title ?? RECIPES[f.purpose].label,
      title: f.plan?.title ?? null, aspectRatio: f.aspect, purpose: f.purpose, seconds: f.result!.seconds, videoUrl: `/api/assets/${f.result!.assetId}`, posterUrl: f.posterId ? `/api/assets/${f.posterId}` : null, change: f.change ?? null, width: f.result!.width, height: f.result!.height, score: f.quality?.score ?? null, recommended: !!f.recommended}));
    // Clips being generated on this PC (Media → AI footage), with their progress.
    const generating = store.jobs(projectId).filter(j => j.type === 'VIDEOGEN' && !STOPPED.has(j.status)).map(j => ({id: j.id, stage: j.stage, prompt: String((j.payload as {prompt?: string}).prompt ?? '').slice(0, 120)}));
    return {versions, generating, preflight: publicPreflight(currentPreflight(store, projectId)), footage: listFootage(store, projectId).map(publicFootage),
      photos: photos(store, projectId).filter(p => !p.revisionFrame).map(p => ({id: p.id, name: p.name, assetId: p.assetId, thumbId: p.thumbId, width: p.width, height: p.height, accent: p.accent})),
      films: films(store, projectId).map(f => {
        const job = f.jobId ? jobs.get(f.jobId) ?? null : null;
        const raw0 = ACTIVE.has(f.status) ? job?.stage ?? null : null, mine = raw0 && /^Version (\d+) of/.exec(raw0), forMe = f.status === 'RUNNING' && (!mine || Number(mine[1]) === (f.variant ?? 0) + 1);
        const stage = !raw0 ? null : forMe ? raw0 : f.status === 'QUEUED' && job && ACTIVE.has(job.status) ? `Waiting in line — starts when ${mine ? `version ${mine[1]}` : 'the planning'} is done` : null;
        const m = /(\d{1,3}) ?%\s*$/.exec(raw0 ?? ''), add = f.addJobId ? jobs.get(f.addJobId) ?? null : null;
        // A version stopped by low memory or an app close keeps its plan and finished render parts: it can be resumed.
        const resumable = !ACTIVE.has(f.status) && f.status !== 'READY' && !!f.jobId && jobs.get(f.jobId)?.status === 'PAUSED';
        return {...publicFilm(f), ...(resumable ? {error: 'Paused (low memory or the app closed). Press Resume — it continues from the parts already rendered, with no new AI call.'} : {}), resumable, percent: forMe && m ? Math.min(100, Number(m[1])) : null, stage, batchStage: raw0, jobStartedAt: job && ACTIVE.has(f.status) ? (batchStart.get(f.jobId ?? '') ?? null) : null, adding: add ? ACTIVE.has(add.status) ? 'RUNNING' : add.status === 'SUCCEEDED' ? 'DONE' : 'FAILED' : null};
      })};
  };
  /** "latest" → the newest finished version; else the given id (of this project). */
  const target = (projectId: string, filmId: string) => {
    if (filmId === 'latest') {const f = films(store, projectId).find(x => x.status === 'READY' && x.result); if (!f) throw new AppError('FILM_NOT_READY', 'There is no finished version yet.', 409); return f;}
    const f = readFilm(store, uuid.parse(filmId)); if (f.projectId !== projectId) throw new AppError('FILM_NOT_FOUND', 'That film does not exist.', 404); return f;
  };
  const busy = (projectId: string) => {settleFilms(store, projectId); if (films(store, projectId).some(f => ACTIVE.has(f.status))) throw new AppError('FILM_RUNNING', 'Films are already being made. Wait for them or cancel first.', 409);};
  /** Appends a new version made from a stored plan (no Director call) and starts it. */
  const spawn = (parent: PhotoFilmRecord, patch: Partial<PhotoFilmRecord>, change: string) => {
    if (!parent.renderPlan) throw new AppError('FILM_PLAN_MISSING', 'This version was made before plans were stored, so it cannot be re-rendered locally. Ask the chat to revise it instead.', 409);
    const id = randomUUID(), batchId = randomUUID();
    const rec: PhotoFilmRecord = {...parent, id, batchId, variant: 0, variants: 1, chosen: false, status: 'QUEUED', jobId: null, error: null, result: null, addedSourceId: null, addJobId: null, createdAt: now(), updatedAt: now(), startedAt: undefined, timings: undefined, posterId: null,
      mode: 'RERENDER', parentId: parent.id, reviseOf: null, feedback: null, change, musicPick: null, reviewReport: null, quality: null, recommended: false, reuse: null, ...patch};
    saveFilm(store, rec);
    const job = store.enqueue(parent.projectId, 'PHOTO_FILM', {filmId: id}, `${parent.projectId}:photo-film-rerender:${id}`);
    patchFilm(store, id, {jobId: job.id}); store.audit('PHOTO_FILM_RERENDER', {projectId: parent.projectId, filmId: id, parentId: parent.id, change}); changed();
    return readFilm(store, id);
  };
  app.get<{Params: {id: string}}>('/api/projects/:id/photos', async req => {const projectId = uuid.parse(req.params.id); store.project(projectId); return view(projectId);});
  app.post<{Params: {id: string}}>('/api/projects/:id/photos', async req => {
    const projectId = uuid.parse(req.params.id); store.project(projectId);
    // As many pictures as needed, and large files (a 20,000 px PNG can be several hundred MB).
    const file = await req.file({limits: {fileSize: 2 * 1024 * 1024 * 1024}}); if (!file) throw new AppError('FILE_REQUIRED', 'Choose an image.');
    const ext = extname(file.filename).toLowerCase(); if (!IMAGE_EXT.includes(ext)) {file.file.resume(); throw new AppError('UNSUPPORTED_FORMAT', 'Choose PNG, JPG, WebP or BMP images.');}
    await contained(store.root, join(store.root, 'staging')); const path = join(store.root, 'staging', `${randomUUID()}${ext}`);
    try {
      await pipeline(file.file, createWriteStream(path, {flags: 'wx'}));
      if (file.file.truncated) throw new AppError('PHOTO_TOO_LARGE', 'Images can be up to 2 GB.', 413);
      const prepared = await preparePhoto(store, path, ext === '.png' || ext === '.bmp' || ext === '.webp');
      const order = (photos(store, projectId).at(-1)?.order ?? 0) + 1;
      savePhoto(store, {id: randomUUID(), projectId, name: file.filename.slice(0, 200), order, addedAt: now(), ...prepared});
      store.audit('PHOTO_ADDED', {projectId, assetId: prepared.assetId}); changed(); return view(projectId);
    } finally {await rm(path, {force: true}).catch(() => {});}
  });
  app.post<{Params: {id: string}}>('/api/projects/:id/photos/order', async req => {
    const projectId = uuid.parse(req.params.id), {ids} = z.object({ids: z.array(uuid).max(40)}).strict().parse(req.body), list = photos(store, projectId);
    ids.forEach((pid, i) => {const p = list.find(x => x.id === pid); if (p) savePhoto(store, {...p, order: i + 1});}); changed(); return view(projectId);
  });
  app.post<{Params: {id: string; photoId: string}}>('/api/projects/:id/photos/:photoId/remove', async req => {
    const projectId = uuid.parse(req.params.id), photoId = uuid.parse(req.params.photoId); migratePhotos(store);
    store.db.prepare('DELETE FROM project_photos WHERE id=? AND project_id=?').run(photoId, projectId); changed(); return view(projectId);
  });
  // Step 1 of a film: the media are read and the setup questions prepared (in the background). Nothing is rendered here.
  const PreflightBody = z.object({purpose: z.enum(PURPOSES), aspect: z.enum(ASPECT_IDS).default('16:9'), instruction: z.string().trim().max(OWNER_WORDS).nullable().default(null), showPhotos: z.boolean().default(true),
    techniques: z.array(z.string().max(40)).max(TECHNIQUE_IDS.length).default([]), review: z.boolean().default(true), tune: z.record(z.string(), z.unknown()).default({}), auto: z.boolean().default(false)}).strict();
  app.post<{Params: {id: string}}>('/api/projects/:id/photo-films/preflight', async req => {
    const projectId = uuid.parse(req.params.id), raw0 = PreflightBody.parse(req.body);
    store.project(projectId); busy(projectId);
    // The chat's structured list first; the owner's words only ADD ids, and an id their words negate ("no cursor
    // arrow") is forbidden — it wins over every list. Retired or unknown ids are dropped with a note.
    const words = matchBrief(raw0.instruction), forbidden = words.forbidden, techniques = [...new Set([...knownTechniques(raw0.techniques), ...words.wanted])].filter(id => !forbidden.includes(id));
    const pre = await startPreflight(store, projectId, {...raw0, techniques, forbidden, dropped: droppedTechniques(raw0.techniques), tune: cleanTune(raw0.tune)}, changed); changed();
    return {...view(projectId), preflight: publicPreflight(pre)};
  });
  app.post<{Params: {id: string; preId: string}}>('/api/projects/:id/photo-films/preflight/:preId/dismiss', async req => {
    const projectId = uuid.parse(req.params.id); dismissPreflight(store, projectId, uuid.parse(req.params.preId)); changed(); return view(projectId);
  });
  // Step 2: rendering is unlocked only by the owner's answers to an open gate, or by "Decide for me" (one version).
  app.post<{Params: {id: string}}>('/api/projects/:id/photo-films', async req => {
    const projectId = uuid.parse(req.params.id), input = AnswersSchema.parse(req.body), pre = preflightById(store, projectId, input.preflightId);
    if (!pre) throw new AppError('FILM_PREFLIGHT_REQUIRED', 'Answer the setup questions first (or choose Decide for me) — ask in the chat to make the film again if they are gone.', 409);
    busy(projectId); await connectedDirector(store, projectId);
    // The resolution picked on the choices card is used by this project's cost cards (remembered until changed).
    if (input.choices?.resolution) saveProjectAi(store, projectId, {...projectAi(store, projectId), resolution: input.choices.resolution});
    const created = startFilms(store, pre, input); changed();
    return {...view(projectId), created};
  });
  // Revise a version (precise revisions): the Director patches only the part the owner's words are about; locked and untouched
  // scenes stay exactly as they were (and reuse their rendered parts). The brief and the media reading are reused.
  app.post<{Params: {id: string; filmId: string}}>('/api/projects/:id/photo-films/:filmId/revise', async req => {
    const projectId = uuid.parse(req.params.id), parent = target(projectId, req.params.filmId), body = z.object({feedback: z.string().trim().min(1).max(OWNER_WORDS), techniques: z.array(z.string().max(40)).max(TECHNIQUE_IDS.length).default([]), review: z.boolean().default(true), tune: z.record(z.string(), z.unknown()).default({}), locked: z.array(z.string().max(12)).max(60).nullable().default(null)}).strict().parse(req.body);
    busy(projectId);
    const rec = await startFilmRevision(store, parent, body, changed);
    return {...view(projectId), created: rec.id};
  });
  // The product name swapped in one click (a from-scratch film's placeholder, or any name): the engine-drawn screens
  // are re-drawn with the new name and the film is re-rendered locally from its stored plan — no Director call, nothing replanned.
  app.post<{Params: {id: string; filmId: string}}>('/api/projects/:id/photo-films/:filmId/rename', async req => {
    const projectId = uuid.parse(req.params.id), parent = target(projectId, req.params.filmId), {name} = z.object({name: z.string().trim().min(1).max(30)}).strict().parse(req.body);
    busy(projectId);
    if (!parent.renderPlan) throw new AppError('FILM_PLAN_MISSING', 'This version cannot be re-rendered locally.', 409);
    const old = parent.renderPlan.title, all = photos(store, projectId), work = join(store.root, 'cache', `rename-${randomUUID()}`), swap = new Map<string, string>();
    if (!old || old === name) throw new AppError('FILM_RENAME_SAME', 'That is already the name in this film.', 409);
    await writableDirectory(store, work);
    try {
      for (const pid of parent.photoIds) {
        const p = all.find(q => q.id === pid); if (!p?.mockup) continue;
        const theme = {...p.mockup.theme, name}, screen = JSON.parse(JSON.stringify(p.mockup.screen).split(old).join(name)) as MockScreen;
        const file = await renderScreen(store, screen, theme, p.mockup.variant, join(work, `${p.id}.png`)), prepared = await preparePhoto(store, file, true), id = randomUUID();
        savePhoto(store, {...p, ...prepared, id, name: p.name.split(old).join(name), mockup: {...p.mockup, screen, theme}, exposed: null, hdId: null, plates: {}, fits: {}}); swap.set(p.id, id);
      }
    } finally {await rm(work, {recursive: true, force: true}).catch(() => {});}
    const swapText = (t: string) => {let out = t.split(old).join(name); for (const [a, b] of swap) out = out.split(a).join(b); return out;};
    const made = spawn(parent, {photoIds: parent.photoIds.map(id => swap.get(id) ?? id), renderPlan: JSON.parse(swapText(JSON.stringify(parent.renderPlan))) as RenderPlan, directorConcept: parent.directorConcept ? JSON.parse(swapText(JSON.stringify(parent.directorConcept))) : parent.directorConcept,
      plan: parent.plan ? {...parent.plan, title: name} : parent.plan}, `rename:${name}`);
    store.audit('PHOTO_FILM_RENAMED', {projectId, filmId: made.id, parentId: parent.id, screens: swap.size});
    return {...view(projectId), created: made.id};
  });
  // Locked scenes (the scene editor's locks): no revision or review patch may change them.
  app.post<{Params: {id: string; filmId: string}}>('/api/projects/:id/photo-films/:filmId/locks', async req => {
    const projectId = uuid.parse(req.params.id), film = target(projectId, req.params.filmId), {ids} = z.object({ids: z.array(z.string().max(12)).max(60)}).strict().parse(req.body);
    const known = new Set((film.renderPlan?.scenes ?? []).map(s => s.id).filter(Boolean));
    patchFilm(store, film.id, {locked: ids.filter(i => known.has(i))}); changed(); return view(projectId);
  });
  // Tune a version (§11): new settings, re-rendered locally from the stored plan (no Director call).
  app.post<{Params: {id: string; filmId: string}}>('/api/projects/:id/photo-films/:filmId/tune', async req => {
    const projectId = uuid.parse(req.params.id), parent = target(projectId, req.params.filmId), body = z.object({settings: z.record(z.string(), z.unknown())}).strict().parse(req.body), settings = cleanTune(body.settings);
    if (!Object.keys(settings).length) throw new AppError('FILM_TUNE_EMPTY', 'None of those settings could be read. Name a setting from the list (for example cameraSpeed, typeScale, glow, counters).', 400);
    busy(projectId); const rec = spawn(parent, {tune: {...(parent.tune ?? {}), ...settings}}, `tuned: ${describeTune(settings)}`.slice(0, 300));
    return {...view(projectId), created: rec.id};
  });
  // A cut-down (§13): 6 / 15 / 30 s (or another format) from the stored plan — keeps the hook, the strongest payoff and the end card.
  app.post<{Params: {id: string; filmId: string}}>('/api/projects/:id/photo-films/:filmId/cutdown', async req => {
    const projectId = uuid.parse(req.params.id), parent = target(projectId, req.params.filmId), body = z.object({seconds: z.number().min(4).max(120), aspect: z.enum(ASPECT_IDS).nullable().default(null)}).strict().parse(req.body);
    if (!parent.renderPlan) throw new AppError('FILM_PLAN_MISSING', 'This version was made before plans were stored; ask the chat to revise it instead.', 409);
    busy(projectId);
    const tune = resolveTune(parent.tune), cut = cutdown(parent.renderPlan.scenes, body.seconds, parent.renderPlan.fps, {title: tune.titleSeconds, cta: tune.ctaSeconds}, profileOf(parent.renderPlan.contentType).payoff);
    const rec = spawn(parent, {renderPlan: {...parent.renderPlan, scenes: cut.scenes, button: body.seconds <= 16 ? null : parent.renderPlan.button, intro: body.seconds <= 16 ? null : parent.renderPlan.intro}, aspect: body.aspect ?? parent.aspect, tune: {...(parent.tune ?? {}), titleSeconds: cut.titleSeconds, ctaSeconds: cut.ctaSeconds}}, `cutdown:${body.seconds}${body.aspect ? `:${body.aspect}` : ''}`);
    return {...view(projectId), created: rec.id};
  });
  // Music (§16): replace it (search words, a track id, or the owner's upload) and set its energy and section; local re-render.
  app.post<{Params: {id: string; filmId: string}}>('/api/projects/:id/photo-films/:filmId/music', async req => {
    const projectId = uuid.parse(req.params.id), parent = target(projectId, req.params.filmId), body = z.object({query: z.string().trim().max(200).nullable().default(null), trackId: uuid.nullable().default(null), energy: z.enum(['CALM', 'STEADY', 'BUILDING', 'DRIVING', 'EPIC']).nullable().default(null), start: z.number().min(0).max(600).nullable().default(null)}).strict().parse(req.body);
    busy(projectId);
    // The chat can name a library track ("use Outfoxing the Fox"); a mood word in the query picks that pack mood.
    const named = !body.trackId && body.query ? [...packMusic(store), ...ownerMusic(store).filter(m => m.status === 'READY')].find(m => {const a = norm(m.title), b = norm(body.query); return a.length > 2 && (b.includes(a) || a.includes(b));}) : undefined;
    if (named) {body.trackId = named.id; body.query = null;}
    const rec = spawn(parent, {musicPick: {...body, query: body.query ?? (body.trackId || body.start != null ? null : parent.renderPlan?.musicQuery ?? null)}, tune: {...(parent.tune ?? {}), ...(body.energy ? {energy: body.energy} : {}), ...(body.start != null ? {musicStart: body.start} : {})}},
      `music: ${body.trackId ? 'chosen track' : body.query ?? ''}${body.energy ? ` · ${body.energy.toLowerCase()}` : ''}${body.start != null ? ` · from ${body.start}s` : ''}`.trim());
    return {...view(projectId), created: rec.id};
  });
  // Export (§16): sharp 1080p / 1440p / 4K (and fps, codec, frame format) from the stored plan; an estimate is returned.
  app.post<{Params: {id: string; filmId: string}}>('/api/projects/:id/photo-films/:filmId/export', async req => {
    const projectId = uuid.parse(req.params.id), parent = target(projectId, req.params.filmId), body = z.object({resolution: z.enum(['1080', '1440', '2160']), maxTextQuality: z.boolean().default(false), fps: z.enum(['24', '30', '60']).nullable().default(null), codec: z.enum(['H264', 'H265']).nullable().default(null)}).strict().parse(req.body);
    busy(projectId);
    const k = (Number(body.resolution) / 1080) ** 2 * (body.fps ? Number(body.fps) / Number(resolveTune(parent.tune).fps) : 1) * (body.maxTextQuality ? 1.25 : 1), estimate = parent.timings?.render ? Math.round(parent.timings.render * k) : null;
    const rec = spawn(parent, {tune: {...(parent.tune ?? {}), resolution: body.resolution, maxTextQuality: body.maxTextQuality, ...(body.fps ? {fps: body.fps} : {}), ...(body.codec ? {codec: body.codec} : {})}, estimateSeconds: estimate}, `export ${body.resolution === '2160' ? '4K' : `${body.resolution}p`}${body.maxTextQuality ? ' · max text quality' : ''}${body.fps ? ` · ${body.fps} fps` : ''}`);
    return {...view(projectId), created: rec.id, estimateSeconds: estimate};
  });
  // The scene editor (§11): the owner's own edits (order, kind, words, camera, transition, length) re-rendered locally.
  app.post<{Params: {id: string; filmId: string}}>('/api/projects/:id/photo-films/:filmId/edit', async req => {
    const projectId = uuid.parse(req.params.id), parent = target(projectId, req.params.filmId), body = z.object({scenes: z.array(z.record(z.string(), z.unknown())).min(1).max(60), tune: z.record(z.string(), z.unknown()).default({}), title: z.string().trim().max(60).nullable().default(null), cta: z.string().trim().max(60).nullable().default(null)}).strict().parse(req.body);
    if (!parent.renderPlan) throw new AppError('FILM_PLAN_MISSING', 'This version was made before plans were stored, so it cannot be edited here.', 409);
    busy(projectId);
    const ids = new Set(parent.photoIds), clipAssets = new Set([...projectClips(store, projectId).map(c => c.assetId), ...parent.renderPlan.scenes.flatMap(q => q.kind === 'CLIP' ? [q.asset] : [])]), facts = new Map((parent.plan?.reads ?? []).map(q => [parent.photoIds[q.photo - 1], q.facts])), fps = parent.renderPlan.fps, kinds = new Set(['SHOT', 'TYPE', 'NUMBER', 'STACK', 'WIDGET', 'MORPH', 'BRIDGE', 'QUOTE', 'CLIP']);
    const okBox = (b: unknown) => {const q = b as {x: number; y: number; w: number; h: number} | undefined; return !!q && [q.x, q.y, q.w, q.h].every(v => typeof v === 'number' && v >= 0 && v <= 1);};
    const scenes = body.scenes.map((raw1, i) => {
      const s = raw1 as unknown as FilmItem & Record<string, unknown>;
      if (!kinds.has(String(s.kind))) throw new AppError('FILM_EDIT_INVALID', `Scene ${i + 1} has an unknown kind.`, 400);
      if ('photoId' in s && s.photoId && !ids.has(String(s.photoId))) throw new AppError('FILM_EDIT_INVALID', `Scene ${i + 1} uses a photo of another film.`, 400);
      const frames = Math.round(Math.max(0.4, Math.min(20, Number((s as {seconds?: number}).seconds ?? s.frames / fps))) * fps);
      if (s.kind === 'TYPE') {const lines = (s.lines ?? []).map(l => String(l).trim()).filter(Boolean); let budget = 9; const out: string[] = []; for (const l of lines) {const w = l.split(/\s+/).slice(0, budget); budget -= w.length; if (w.length) out.push(w.join(' '));} if (!out.length) throw new AppError('FILM_EDIT_INVALID', `Scene ${i + 1}: type needs words.`, 400); return {...s, lines: out.slice(0, 3), frames};}
      if (s.kind === 'NUMBER') {const f = facts.get(s.photoId); if (!numberInFacts(String(s.value ?? ''), f)) throw new AppError('FILM_EDIT_INVALID', `Scene ${i + 1}: a number can only use a value read from that screen (${(f?.numbers ?? []).map(n => n.value).join(', ') || 'none found'}).`, 400); if (!okBox(s.box)) throw new AppError('FILM_EDIT_INVALID', `Scene ${i + 1}: bad box.`, 400); return {...s, frames};}
      if (s.kind === 'CLIP' && (!clipAssets.has(String(s.asset)) || !okBox(s.view))) throw new AppError('FILM_EDIT_INVALID', `Scene ${i + 1}: that video is not in this project.`, 400);
      if (s.kind === 'SHOT' && !okBox(s.view)) throw new AppError('FILM_EDIT_INVALID', `Scene ${i + 1}: bad view.`, 400);
      return {...s, frames, ...(s.kind === 'SHOT' ? {caption: typeof s.caption === 'string' ? s.caption.slice(0, 64) : null} : {})};
    }).map(s => {const {seconds: _s, ...rest} = s as FilmItem & {seconds?: number}; return rest as FilmItem;});
    const rec = spawn(parent, {renderPlan: {...parent.renderPlan, scenes, ...(body.title ? {title: body.title} : {}), ...(body.cta ? {cta: body.cta} : {})}, tune: {...(parent.tune ?? {}), ...cleanTune(body.tune)}}, 'edited in the scene editor');
    return {...view(projectId), created: rec.id};
  });
  // The live preview (§11, §15): the version's props for the browser player — no render needed.
  app.get<{Params: {id: string; filmId: string}}>('/api/projects/:id/photo-films/:filmId/preview', async req => {
    const projectId = uuid.parse(req.params.id), f = target(projectId, req.params.filmId); if (!f.renderPlan) throw new AppError('FILM_PLAN_MISSING', 'This version has no stored plan.', 409);
    const list = f.photoIds.map(pid => photos(store, projectId).find(p => p.id === pid)).filter((p): p is Photo => !!p), tune = resolveTune(f.tune);
    const urls: Record<string, string> = {}; for (const id of [...photoAssets(list, f.purpose), ...itemAssets([...f.renderPlan.scenes, ...(f.renderPlan.button ? [f.renderPlan.button] : [])])]) urls[id] = `/api/assets/${id}`;
    return {plan: {...f.renderPlan, scenes: f.renderPlan.scenes.flatMap(s => upgradeItem(s, f.renderPlan!, tune))}, purpose: f.purpose, aspect: f.aspect, tune: f.tune ?? {}, defaults: tune, photos: filmPhotos(list, f.purpose, ASPECTS[f.aspect][0], urls), urls, locked: f.locked ?? [],
      music: f.music?.assetId ? {url: `/api/assets/${f.music.assetId}`, startSeconds: f.music.start ?? 0, title: f.music.title} : null, facts: (f.plan?.reads ?? []).map(q => ({photoId: f.photoIds[q.photo - 1], numbers: q.facts?.numbers.map(n => n.value) ?? []})),
      techniques: f.techniques ?? null, photoNames: list.map(p => ({id: p.id, name: p.name, thumbId: p.thumbId}))};
  });
  // Music options for the Music row: fitting tracks ranked by listening (the owner previews and picks one).
  app.get<{Params: {id: string; filmId: string}; Querystring: {energy?: string}}>('/api/projects/:id/photo-films/:filmId/music-options', async req => {
    const projectId = uuid.parse(req.params.id), f = target(projectId, req.params.filmId), energy = (['CALM', 'STEADY', 'BUILDING', 'DRIVING', 'EPIC'].includes(String(req.query.energy)) ? req.query.energy : DEFAULT_ENERGY[f.purpose]) as Energy, seconds = f.result?.seconds ?? 30, t = await tools();
    const out: Array<{trackId: string; title: string; creator: string; assetId: string; score: number; start: number; current: boolean}> = [];
    for (const m of listApprovedMusic(store, projectId).slice(0, 24)) {try {const r = resolveApprovedMusic(store, projectId, m.id), heard = await listen(t.ffmpeg, await assetPath(store, r.assetId), r.durationUs / 1e6, seconds, energy);
      out.push({trackId: m.id, title: r.title, creator: r.creator, assetId: r.assetId, score: Math.round(heard.score * 1000) / 1000, start: heard.start, current: f.music?.trackId === m.id});} catch {/* not ready */}}
    return {energy, tracks: out.sort((a, b) => b.score - a.score).slice(0, 12)};
  });
  app.post<{Params: {id: string; filmId: string}}>('/api/projects/:id/photo-films/:filmId/choose', async req => {
    const projectId = uuid.parse(req.params.id), film = readFilm(store, uuid.parse(req.params.filmId));
    if (film.projectId !== projectId || !film.result) throw new AppError('FILM_NOT_READY', 'Choose a finished version.', 409);
    for (const f of films(store, projectId).filter(x => x.batchId && x.batchId === film.batchId)) patchFilm(store, f.id, {chosen: f.id === film.id});
    if (!film.batchId) patchFilm(store, film.id, {chosen: true});
    store.audit('PHOTO_FILM_CHOSEN', {projectId, filmId: film.id, batchId: film.batchId ?? null}); changed(); return view(projectId);
  });
  app.post<{Params: {id: string; filmId: string}}>('/api/projects/:id/photo-films/:filmId/add', async req => {
    const projectId = uuid.parse(req.params.id), film = readFilm(store, uuid.parse(req.params.filmId));
    if (film.projectId !== projectId || !film.result) throw new AppError('FILM_NOT_READY', 'The film is not finished yet.', 409);
    const job = store.enqueue(projectId, 'PHOTO_FILM_ADD', {filmId: film.id}, `${projectId}:photo-film-add:${film.id}:${randomUUID()}`);
    patchFilm(store, film.id, {addJobId: job.id}); changed(); return view(projectId);
  });
  app.post<{Params: {id: string; filmId: string}}>('/api/projects/:id/photo-films/:filmId/cancel', async req => {
    const projectId = uuid.parse(req.params.id), film = readFilm(store, uuid.parse(req.params.filmId));
    if (film.projectId !== projectId) throw new AppError('FILM_NOT_FOUND', 'That film does not exist.', 404);
    if (film.jobId) {const job = store.job(film.jobId); if (job.status === 'QUEUED') {store.updateJob(job.id, {status: 'CANCELLED', stage: 'Cancelled'}); for (const f of films(store, projectId).filter(x => x.jobId === film.jobId)) patchFilm(store, f.id, {status: 'CANCELLED', error: 'Cancelled before it started.'});}}
    changed(); return view(projectId);
  });
}

/** The finished versions of a project, compact, for the chat (it revises, locks, tunes, cuts down, re-scores or exports by id). */
export function filmsForChat(store: Store, projectId: string) {
  try {return films(store, projectId).filter(f => f.status === 'READY' && f.result).slice(0, 12).map((f, i) => ({id: f.id, label: `${i === 0 ? 'latest · ' : ''}${f.concept ?? f.plan?.title ?? 'film'}`, purpose: f.purpose, aspect: f.aspect, seconds: f.result!.seconds, shape: f.renderPlan?.shape ?? null, contentType: f.renderPlan?.contentType ?? null, change: f.change ?? null,
    score: f.quality?.score ?? null, recommended: !!f.recommended, review: f.reviewReport ? {status: f.reviewReport.status, majorFaults: f.reviewReport.faults.filter(q => q.severity === 'MAJOR').map(q => q.problem).slice(0, 4), couldNotFix: (f.reviewReport.unfixed ?? []).map(u => `${u.problem} — could not fix: ${u.reason}`).slice(0, 4)} : null,
    scenes: (f.renderPlan?.scenes ?? []).slice(0, 24).map((s, k) => ({n: k + 1, id: s.id ?? null, kind: s.kind, words: s.kind === 'TYPE' ? s.lines.join(' ') : 'caption' in s ? s.caption : null})), locked: f.locked ?? [],
    techniques: f.techniques ? {used: f.techniques.used.slice(0, 20), notPlaced: f.techniques.notPlaced.slice(0, 8)} : null, tune: f.tune && Object.keys(f.tune).length ? f.tune : null, music: f.music?.title ?? null, storedPlan: !!f.renderPlan}));} catch {return [];}
}
