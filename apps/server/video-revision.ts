/**
 * Revisions of an existing VIDEO. The owner gives a finished video and names parts to fix; only
 * those parts change, each request on its own, by the cheapest method that works:
 * - FILM_PATCH: the video is a film of this app with its saved plan (or an edit whose part plays such a film): only the scenes
 *   in the named seconds are rebuilt and the film (or the edit, with the rebuilt film in place) is rendered again;
 * - SEGMENT: no saved plan (an old film, a hand-cut edit, an outside upload): the plan is rebuilt from the video itself (free
 *   scene-cut detection, frames read only around the named seconds), only those seconds are re-made from the matching source
 *   media in the original look, and spliced in at the same timings — the original footage and sound everywhere else;
 * - CLEAN_RENDER: our own corner label: the saved edit is rendered again as a final export (which never carries it);
 * - PATCH_LABEL: a label burned into the pixels: found locally and patched over (no video is made again).
 * One blocked item never stops the others: every item runs on its own and the owner gets a new version with whatever could be
 * done; each item is reported done or not done with ITS OWN reason, and anything that changed without being asked is listed.
 * Resolution is never part of the work: the owner picks it at Export.
 */
import type {FastifyInstance} from 'fastify';
import {randomUUID} from 'node:crypto';
import {rm} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import {AppError, compilePlan, type Job} from '../../packages/core/contracts.js';
import {Store, now} from '../../packages/core/store.js';
import {commitFile, probe, run, tools, writableDirectory} from '../../packages/core/media.js';
import {getVersionBrand, setCornerBadge} from '../../packages/core/brand.js';
import {getVersionCompileContext} from '../../packages/core/trust.js';
import {getApprovedProduction} from '../../packages/core/production.js';
import {applyApprovedProduction} from '../../packages/timeline/production.js';
import {getRenderPlaybackMaps} from '../../packages/core/playback.js';
import {serveRenderAssets} from '../../packages/core/render-server.js';
import {assetPath, films, photos, readFilm, savePhoto, type Photo, type PhotoFilmRecord} from './photo-film-store.js';
import {checklistText, rangeText, type ItemResult, type RevisionItem, type RevisionRange} from './revision.js';
import {findBurnedLabel, patchLabel, rebuildPlan} from './video-scenes.js';
import {aspectOf, partScenes, planParts, snapPart, spliceParts, type SnappedPart} from './video-segment.js';

type Origin = {kind: 'FILM'; filmId: string} | {kind: 'EDIT'; projectId: string; versionId: string; title: string} | {kind: 'NONE'};
type Method = 'FILM_PATCH' | 'SEGMENT' | 'CLEAN_RENDER' | 'PATCH_LABEL' | 'NONE';
export interface VideoRevision {
  id: string; projectId: string; createdAt: string; updatedAt: string; message: string;
  status: 'WAITING_FILM' | 'RENDERING' | 'READY' | 'NEEDS_OWNER' | 'FAILED'; stage: string | null; error: string | null;
  target: {kind: 'FILM' | 'VIDEO'; id: string; name: string; seconds: number; width: number; height: number; assetId: string | null};
  origin: Origin; items: RevisionItem[]; results: ItemResult[]; unrequested: string[] | null;
  /** How each item is made, the source pictures the re-made parts may use, the film revised for it (FILM_PATCH) and the
   * source of the edit it replaces, and the job that renders the result. */
  methods?: Record<number, Method>; pictures?: Array<{projectId: string; photoId: string}>;
  filmRevisionId: string | null; filmSourceId: string | null; jobId: string | null;
  result: {assetId: string; width: number; height: number; seconds: number; bytes: number} | null;
}
const migrate = (store: Store) => store.db.exec('CREATE TABLE IF NOT EXISTS video_revisions(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,json TEXT NOT NULL)');
const save = (store: Store, r: VideoRevision) => {migrate(store); r.updatedAt = now(); store.db.prepare('INSERT INTO video_revisions(id,project_id,json) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(r.id, r.projectId, JSON.stringify(r)); return r;};
const read = (store: Store, id: string): VideoRevision => {migrate(store); const row = store.db.prepare('SELECT json FROM video_revisions WHERE id=?').get(id) as {json: string} | undefined; if (!row) throw new AppError('REVISION_NOT_FOUND', 'That revision does not exist.', 404); return JSON.parse(row.json);};
const patch = (store: Store, id: string, p: Partial<VideoRevision>) => save(store, {...read(store, id), ...p});
export const revisions = (store: Store, projectId: string): VideoRevision[] => {migrate(store); return (store.db.prepare('SELECT json FROM video_revisions WHERE project_id=? ORDER BY rowid DESC').all(projectId) as {json: string}[]).map(r => JSON.parse(r.json));};

/** The finished video a request is about: a video the owner uploaded, unless the words name a film or a version of one
 * (an uploaded video is the owner's own choice; films are what the app made). */
export function revisionTarget(store: Store, projectId: string, message = ''): {kind: 'FILM'; film: PhotoFilmRecord} | {kind: 'VIDEO'; id: string; assetId: string; name: string; seconds: number; width: number; height: number} | null {
  const film = films(store, projectId).find(f => f.status === 'READY' && f.result) ?? null;
  const videos = store.sources(projectId).filter(s => !s.generatedScene && s.playbackId && s.durationUs > 500_000), video = videos.at(-1) ?? null;
  if (!film && !video) return null;
  const v = video ? {kind: 'VIDEO' as const, id: video.id, assetId: video.id, name: video.name, seconds: Math.round(video.durationUs / 1e5) / 10, width: video.width, height: video.height} : null;
  if (!film) return v; if (!v) return {kind: 'FILM', film};
  const named = films(store, projectId).find(f => f.status === 'READY' && f.result && f.concept && message.toLowerCase().includes(f.concept.toLowerCase()));
  if (named) return {kind: 'FILM', film: named};
  return /\b(version|the film|this film|that film|latest film)\b/i.test(message) || film.addedSourceId === video!.id ? {kind: 'FILM', film} : v;
}
/** Where a video file was made: a film of this app, the export of an edit of this app, or elsewhere. */
export function originOf(store: Store, assetId: string): Origin {
  for (const p of store.projects()) for (const f of films(store, p.id)) if (f.result?.assetId === assetId) return {kind: 'FILM', filmId: f.id};
  const like = `%${assetId}%`;
  for (const t of ['delivery_previews', 'delivery_exports', 'output_versions']) {
    try {const row = store.db.prepare(`SELECT project_id,version_id FROM ${t} WHERE json LIKE ? LIMIT 1`).get(like) as {project_id: string; version_id: string} | undefined;
      if (row) return {kind: 'EDIT', projectId: row.project_id, versionId: row.version_id, title: store.project(row.project_id).title};} catch {/* table not made yet */}
  }
  try {const row = store.db.prepare('SELECT project_id,id FROM versions WHERE json LIKE ? LIMIT 1').get(`%"previewId":"${assetId}"%`) as {project_id: string; id: string} | undefined;
    if (row) return {kind: 'EDIT', projectId: row.project_id, versionId: row.id, title: store.project(row.project_id).title};} catch {/* no versions */}
  return {kind: 'NONE'};
}
/** The film a source of an edit project came from (its file is a film's result, or a film added to that project). */
function filmOfSource(store: Store, sourceId: string): PhotoFilmRecord | null {
  for (const p of store.projects()) for (const f of films(store, p.id)) if (f.status === 'READY' && (f.result?.assetId === sourceId || f.addedSourceId === sourceId)) return f;
  return null;
}
function compiledEdit(store: Store, projectId: string, versionId: string) {
  const version = store.version(projectId, versionId), sources = store.sources(projectId), context = getVersionCompileContext(store, projectId, versionId);
  return {version, sources, context, compiled: applyApprovedProduction(compilePlan(version.plan, sources, context), getApprovedProduction(store, projectId, versionId), sources, context)};
}
/** An edit's output seconds → the source seconds under them (one source, played forward), or why not. */
function mapToSource(clips: ReturnType<typeof compiledEdit>['compiled']['map'], fps: number, r: RevisionRange): {sourceId: string; ranges: RevisionRange[]} | {why: string} {
  const hit = clips.filter(c => c.outputEndFrame / fps > r.from && c.outputStartFrame / fps < r.to);
  if (!hit.length) return {why: 'no picture is there in the edit'};
  const ids = new Set(hit.map(c => c.assetId)); if (ids.size > 1) return {why: 'that part mixes two different sources in the edit'};
  if (hit.some(c => c.kind !== 'VIDEO')) return {why: 'that part is a held still frame in the edit'};
  const ranges = hit.map(c => {const a = Math.max(r.from, c.outputStartFrame / fps), b = Math.min(r.to, c.outputEndFrame / fps), at = (t: number) => c.inUs / 1e6 + (t - c.outputStartFrame / fps) * c.rate;
    return {from: Math.max(0, at(a)), to: at(b)};});
  return {sourceId: hit[0].assetId, ranges};
}
const where = (rs: RevisionRange[]) => rs.map(rangeText).join(', ');
const SEGMENT_CHANGE = (rs: RevisionRange[]) => `re-make ${where(rs)} from the source pictures in the original look, then put it back at the same seconds`;

/**
 * Starts a revision for the owner's message (the chat calls this before any AI is asked). Every item is planned on its own;
 * the reply lists each one, what cannot be done with its own reason, and asks only what the owner must answer.
 */
export async function startVideoRevision(store: Store, projectId: string, message: string, all: RevisionItem[], changed: () => void): Promise<{revision: VideoRevision | null; reply: string}> {
  const {planFilmRevision, startFilmRevision} = await import('./photo-film.js');
  const target = revisionTarget(store, projectId, message); if (!target) return {revision: null, reply: 'There is no finished video in this project to revise yet.'};
  // Resolution is chosen at Export, never in the Director's work.
  const items = all.filter(i => i.kind !== 'QUALITY'), exportNote = all.length !== items.length || /\b(4k|2160p?|1440p?|1080p?|720p|resolution)\b/i.test(message) ? 'Pick the resolution when you press Export.' : null;
  const id = randomUUID(), at = now();
  const t = target.kind === 'FILM' ? {kind: 'FILM' as const, id: target.film.id, name: target.film.concept ?? target.film.plan?.title ?? 'film', seconds: target.film.result!.seconds, width: target.film.result!.width, height: target.film.result!.height, assetId: target.film.result!.assetId}
    : {kind: 'VIDEO' as const, id: target.id, name: target.name, seconds: target.seconds, width: target.width, height: target.height, assetId: target.assetId};
  const origin: Origin = target.kind === 'FILM' ? {kind: 'FILM', filmId: target.film.id} : originOf(store, target.assetId);
  const results = new Map<number, ItemResult>(), methods: Record<number, Method> = {}, asks: string[] = [];
  const set = (i: RevisionItem, m: Method, status: ItemResult['status'], change: string, reason: string | null = null, ranges = i.ranges) => {methods[i.n] = m; results.set(i.n, {n: i.n, text: i.text, kind: i.kind, ranges, status, change, reason});};
  // The source pictures a re-made part may use: this project's, and those of the film(s) the video came from.
  const pictures = new Map<string, {projectId: string; photoId: string}>(), addFilm = (f: PhotoFilmRecord | null) => {for (const pid of f?.photoIds ?? []) pictures.set(pid, {projectId: f!.projectId, photoId: pid});};
  for (const p of photos(store, projectId)) if (!p.revisionFrame) pictures.set(p.id, {projectId, photoId: p.id});
  const originFilm = origin.kind === 'FILM' ? readFilm(store, origin.filmId) : null; addFilm(originFilm);
  let edit: ReturnType<typeof compiledEdit> | null = null, editProblem: string | null = null;
  if (origin.kind === 'EDIT') {try {edit = compiledEdit(store, origin.projectId, origin.versionId); for (const s of edit.sources) addFilm(filmOfSource(store, s.id));} catch (error) {editProblem = error instanceof Error ? error.message.slice(0, 160) : 'unknown';}}
  const patchable = (f: PhotoFilmRecord | null) => !!f?.renderPlan && !!f.directorConcept && f.renderPlan.scenes.every(s => !!s.id);

  // Each item on its own.
  const filmItems: RevisionItem[] = [], filmRanges = new Map<number, RevisionRange[]>(); let patchFilm: PhotoFilmRecord | null = null, patchSource: string | null = null;
  for (const item of items) {
    if (item.kind === 'GLOBAL') {set(item, 'NONE', 'NOT_DONE', 'not placed', 'it names no part of the video'); asks.push(`${item.n}: which seconds is it about?`); continue;}
    if (item.kind === 'REMOVE_LABEL') {
      if (origin.kind === 'EDIT' && edit) set(item, 'CLEAN_RENDER', 'PLANNED', `render "${origin.title}" again as a final export, which never carries the corner label`);
      else if (origin.kind === 'FILM') set(item, 'NONE', 'DONE', 'films made in this app never carry the corner label, so there is none to remove');
      else set(item, 'PATCH_LABEL', 'PLANNED', 'find the label burned into a corner and patch it on this PC');
      continue;
    }
    const past = item.ranges.filter(r => r.from >= t.seconds - 0.05), inside = item.ranges.filter(r => r.from < t.seconds - 0.05).map(r => ({from: r.from, to: Math.min(r.to, t.seconds)}));
    if (!inside.length) {set(item, 'NONE', 'NOT_DONE', `${where(item.ranges)}: not changed`, `the video is only ${t.seconds.toFixed(1)} s long`); asks.push(`${item.n}: the video is ${t.seconds.toFixed(1)} s long — which seconds did you mean?`); continue;}
    // A precise patch when the part plays a film with its saved plan (one film per revision).
    let film: PhotoFilmRecord | null = null, src: string | null = null, mapped: RevisionRange[] = inside;
    if (origin.kind === 'FILM' && patchable(originFilm)) film = originFilm;
    else if (origin.kind === 'EDIT' && edit) {const parts = inside.map(r => mapToSource(edit!.compiled.map, edit!.compiled.plan.fps, r)), ok = parts.every(p => 'sourceId' in p) ? parts as Array<{sourceId: string; ranges: RevisionRange[]}> : null;
      const f = ok && new Set(ok.map(p => p.sourceId)).size === 1 ? filmOfSource(store, ok[0].sourceId) : null; if (f && patchable(f)) {film = f; src = ok![0].sourceId; mapped = ok!.flatMap(p => p.ranges);}}
    if (film && (!patchFilm || patchFilm.id === film.id)) {patchFilm = film; patchSource = src; filmItems.push(item); filmRanges.set(item.n, mapped);
      set(item, 'FILM_PATCH', 'PLANNED', origin.kind === 'EDIT' ? `rebuild ${where(mapped)} of the film "${film.concept ?? 'film'}" from its saved plan, then render "${(origin as {title: string}).title}" again with it` : `rebuild ${where(inside)} from the film's saved plan`, null, inside);}
    else set(item, 'SEGMENT', 'PLANNED', SEGMENT_CHANGE(inside), null, inside);
    if (past.length) asks.push(`${item.n}: ${where(past)} is past the end of the video (${t.seconds.toFixed(1)} s); I used the part inside it.`);
  }
  // The precise film patch (falls back to re-making the part when the film has no scene there or cannot start).
  let filmRevisionId: string | null = null;
  if (patchFilm && filmItems.length) {
    const plan = planFilmRevision(store, patchFilm, filmItems, filmRanges);
    const placed = new Set(plan ? plan.revision.results?.filter(x => x.status === 'PLANNED').map(x => x.n) ?? [] : []);
    for (const item of filmItems) if (!placed.has(item.n)) set(item, 'SEGMENT', 'PLANNED', SEGMENT_CHANGE(results.get(item.n)!.ranges), null, results.get(item.n)!.ranges);
    if (plan && placed.size) {
      try {const f2 = await startFilmRevision(store, patchFilm, {feedback: plan.feedback, revision: {...plan.revision, items: filmItems.filter(i => placed.has(i.n)), videoRevisionId: id}}, changed); filmRevisionId = f2.id;}
      catch {for (const item of filmItems) if (placed.has(item.n)) set(item, 'SEGMENT', 'PLANNED', SEGMENT_CHANGE(results.get(item.n)!.ranges), null, results.get(item.n)!.ranges);}
    }
  }
  const list = items.map(i => results.get(i.n)!), work = list.some(x => x.status === 'PLANNED' && methods[x.n] !== 'FILM_PATCH');
  const base: VideoRevision = {id, projectId, createdAt: at, updatedAt: at, message: message.slice(0, 20000), status: 'NEEDS_OWNER', stage: null, error: editProblem, target: t, origin, items, results: list, unrequested: null, methods, pictures: [...pictures.values()],
    filmRevisionId, filmSourceId: patchSource, jobId: null, result: null};
  // The film version itself is the result when only the film of this project is patched; any other work renders here.
  if (filmRevisionId) {base.status = 'WAITING_FILM'; base.stage = 'The Director is rebuilding only the named scenes from the saved plan';}
  else if (work) {base.status = 'RENDERING'; base.stage = 'Starting';}
  save(store, base);
  if (!filmRevisionId && work) {const job = store.enqueue(projectId, 'VIDEO_REVISION', {revisionId: id}, `${projectId}:video-revision:${id}`); patch(store, id, {jobId: job.id});}
  if (items.some(i => i.kind === 'REMOVE_LABEL')) setCornerBadge(store, 'OFF');
  changed(); store.audit('VIDEO_REVISION_STARTED', {projectId, revisionId: id, target: t.kind, origin: origin.kind, items: items.length, methods});
  const started = list.some(x => x.status === 'PLANNED'), lines = [`This is a revision of "${t.name}" (${t.seconds.toFixed(1)} s, ${t.width}×${t.height}), not a new video. Everything you did not name stays locked: the length, the scenes and their timing, the captions, the font, the colours, the music and the end card.`, '', checklistText(list, null)];
  if (started) lines.push('', `Working on it now. I'll note each step here; the result appears under the viewer with each request marked done or not done.`);
  else lines.push('', `Nothing could start: ${list.filter(x => x.reason).map(x => `${x.n} — ${x.reason}`).join('; ') || 'no request names a part of the video'}.`);
  if (asks.length) lines.push(...asks);
  if (exportNote) lines.push(exportNote);
  return {revision: read(store, id), reply: lines.join('\n')};
}

/** A film made for a revision is finished (or stopped): the revision mirrors it, renders its result, or re-makes the parts. */
export function filmSettled(store: Store, film: PhotoFilmRecord) {
  const id = film.revision?.videoRevisionId; if (!id) return;
  let r: VideoRevision; try {r = read(store, id);} catch {return;}
  if (r.status !== 'WAITING_FILM' || r.filmRevisionId !== film.id) return;
  const others = r.results.some(x => x.status === 'PLANNED' && r.methods?.[x.n] !== 'FILM_PATCH');
  if (r.origin.kind === 'FILM' && film.status === 'READY' && film.result && !others) {
    const fr = film.revision?.results ?? [], mine = r.results.map(x => {const f = fr.find(q => q.n === x.n); return f ? {...f, text: x.text, ranges: x.ranges} : x;});
    patch(store, id, {status: 'READY', stage: null, results: mine, unrequested: film.revision?.unrequested ?? [], result: {assetId: film.result.assetId, width: film.result.width, height: film.result.height, seconds: film.result.seconds, bytes: film.result.bytes}});
    return;
  }
  // Everything else (the edit rendered again, parts re-made, a failed patch re-made from the video) runs in the revision job.
  const job = store.enqueue(r.projectId, 'VIDEO_REVISION', {revisionId: id}, `${r.projectId}:video-revision:${id}:${film.id}`);
  patch(store, id, {status: 'RENDERING', stage: 'Rendering the result', jobId: job.id});
}

/** The revised film converted to the format of the old film's playback copy (frame rate, size, length), so it maps 1:1. */
async function asPlayback(store: Store, film: PhotoFilmRecord, oldProxyId: string, work: string, signal?: AbortSignal) {
  const t = await tools(), old = await probe(await assetPath(store, oldProxyId), signal), v = (old.raw.streams as Array<{codec_type: string; r_frame_rate?: string}>).find(s => s.codec_type === 'video');
  const [n, d] = String(v?.r_frame_rate ?? '30/1').split('/').map(Number), fps = n && d ? n / d : 30, seconds = old.durationUs / 1e6, out = join(work, 'revised-playback.mp4');
  await run(t.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', await assetPath(store, film.result!.assetId), '-vf', `scale=${old.width}:${old.height}:flags=lanczos,fps=${fps},tpad=stop_mode=clone:stop_duration=2`, '-af', 'apad',
    '-t', seconds.toFixed(3), '-c:v', 'libx264', '-preset', 'medium', '-crf', '12', '-pix_fmt', 'yuv420p', '-r', String(fps), '-c:a', 'aac', '-b:a', '320k', '-movflags', '+faststart', out], {signal, timeoutMs: 60 * 60_000});
  return commitFile(store, out, 'video/mp4', {kind: 'REVISION_PLAYBACK', filmId: film.id});
}
/** A saved edit rendered again as a final export (never the corner label), with optional sources swapped for new files. */
async function renderEdit(store: Store, projectId: string, versionId: string, outputPath: string, swap: Record<string, string>, signal: AbortSignal | undefined, onProgress: (p: number) => void) {
  const {sources, context, compiled} = compiledEdit(store, projectId, versionId);
  const {readOutputSettings, resolveOutput, renderConcurrency} = await import('../../packages/core/output-settings.js'), settings = readOutputSettings(store, projectId), output = resolveOutput(settings);
  const playback = await getRenderPlaybackMaps(store, projectId, compiled), brand = getVersionBrand(store, projectId, versionId);
  const sounds = compiled.effects.filter(e => e.operation.op === 'audio.sfx').map(e => (e.operation.params as {sound: string}).sound), sfxAssets = sounds.length ? await (await import('../../packages/core/sfx.js')).ensureSfx(store, sounds, signal) : {};
  const server = await serveRenderAssets(store, [...new Set([...compiled.usedAssetIds, ...compiled.audioTracks.map(x => x.assetId), ...(brand?.logoAssetId ? [brand.logoAssetId] : []), ...Object.values(sfxAssets)])], {...playback.aliases, ...swap});
  try {const {renderComposition} = await import('../../packages/renderer/render.js');
    await renderComposition({renderScale: output.preview.scale, sourceVariants: playback.variants, plan: compiled.plan, map: compiled.map, durationInFrames: compiled.durationInFrames, assetUrls: server.urls, sourceMetadata: sources, compileContext: context, approvedProduction: getApprovedProduction(store, projectId, versionId), playbackMaps: playback.playbackMaps, brand, managedRoot: store.root,
      concurrency: renderConcurrency(settings, output.preview.width, output.preview.height), encode: 'FINAL', sfxAssets, onProgress, assetSizes: Object.fromEntries(sources.map(s => [s.id, {width: s.width, height: s.height}])), outputPath, signal});
  } finally {await server.close();}
}
const reasonOf = (error: unknown) => error instanceof Error ? error.message.replace(/\s+/g, ' ').slice(0, 300) : 'it stopped';

/** The render of a revision (worker job): every planned item on its own, then the new version checked against the original. */
export async function executeVideoRevision(store: Store, job: Job, signal?: AbortSignal, onStage: (s: string) => void = () => {}) {
  const {revisionId} = z.object({revisionId: z.string().uuid()}).strict().parse(job.payload), r = read(store, revisionId);
  const work = join(store.root, 'cache', `revision-${r.id}`); await writableDirectory(store, work);
  const step = (text: string, p: number) => {onStage(`${text} · ${Math.round(p * 100)} %`); patch(store, r.id, {stage: text});};
  const results = new Map(r.results.map(x => [x.n, {...x}])), methods = {...(r.methods ?? {})}, done = (n: number, change: string) => {const x = results.get(n)!; x.status = 'DONE'; x.change = change; x.reason = null;}, notDone = (n: number, reason: string) => {const x = results.get(n)!; x.status = 'NOT_DONE'; x.reason = reason;};
  const planned = (m: Method) => [...results.values()].filter(x => x.status === 'PLANNED' && methods[x.n] === m);
  const originalId = r.target.assetId!, original = await assetPath(store, originalId), unrequested: string[] = [];
  let current = original, k = 0;
  const next = () => join(work, `step-${++k}.mp4`);
  try {
    // 1. A precise film patch that did not finish is re-made from the video instead (the item still gets done).
    const film = r.filmRevisionId ? readFilm(store, r.filmRevisionId) : null, filmOk = !!film?.result && film.status === 'READY';
    for (const x of planned('FILM_PATCH')) if (!filmOk) {methods[x.n] = 'SEGMENT'; x.change = SEGMENT_CHANGE(x.ranges);}
    // 1b. A film of this app patched from its saved plan: the patched film (same timing) is the base the other items work on.
    if (r.origin.kind === 'FILM' && filmOk && planned('FILM_PATCH').length) {
      current = await assetPath(store, film!.result!.assetId); const fr = film!.revision?.results ?? [];
      for (const x of planned('FILM_PATCH')) {const f = fr.find(q => q.n === x.n); if (f?.status === 'DONE') done(x.n, `${where(x.ranges)} rebuilt from the saved plan; everything else kept`); else {methods[x.n] = 'SEGMENT'; x.change = SEGMENT_CHANGE(x.ranges);}}
      for (const u of film!.revision?.unrequested ?? []) unrequested.push(u);
    }
    // 2. The saved edit rendered again (with the rebuilt film in place, and as a final export: no corner label).
    if (r.origin.kind === 'EDIT' && (planned('CLEAN_RENDER').length || (filmOk && planned('FILM_PATCH').length))) {
      const ids = [...planned('CLEAN_RENDER'), ...(filmOk ? planned('FILM_PATCH') : [])].map(x => x.n);
      try {
        const swap: Record<string, string> = {};
        if (filmOk && r.filmSourceId && planned('FILM_PATCH').length) {step('Preparing the rebuilt film for the edit', 0.05); const old = store.sources(r.origin.projectId).find(s => s.id === r.filmSourceId);
          if (!old?.playbackId) throw new AppError('REVISION_SOURCE', 'the film in that edit has no playback copy'); swap[r.filmSourceId] = (await asPlayback(store, film!, old.playbackId, work, signal)).id;}
        const title = r.origin.title, out = next(); step(`Rendering "${title}" again`, 0.1);
        await renderEdit(store, r.origin.projectId, r.origin.versionId, out, swap, signal, p => onStage(`Rendering "${title}" again ${Math.round(p * 100)} % · ${Math.round(10 + p * 40)} %`));
        const got = await probe(out, signal); current = out;
        if (got.width !== r.target.width || got.height !== r.target.height) {const sized = next(), t = await tools();
          await run(t.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', out, '-vf', `scale=${r.target.width}:${r.target.height}:flags=lanczos`, '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', sized], {signal, timeoutMs: 60 * 60_000}); current = sized;}
        const fr = film?.revision?.results ?? [];
        for (const n of ids) {const x = results.get(n)!;
          if (methods[n] === 'CLEAN_RENDER') done(n, `"${title}" rendered again as a final export: no corner label anywhere`);
          else {const f = fr.find(q => q.n === n); if (f?.status === 'DONE') done(n, `${where(x.ranges)} rebuilt from the saved plan; the rest of the edit kept`); else {methods[n] = 'SEGMENT'; x.change = SEGMENT_CHANGE(x.ranges);}}}
        for (const u of film?.revision?.unrequested ?? []) unrequested.push(`in the film: ${u}`);
      } catch (error) {if (signal?.aborted) throw error;
        for (const n of ids) {if (methods[n] === 'FILM_PATCH') {methods[n] = 'SEGMENT'; results.get(n)!.change = SEGMENT_CHANGE(results.get(n)!.ranges);} else {methods[n] = 'PATCH_LABEL'; results.get(n)!.change = `the edit could not be rendered again (${reasonOf(error)}), so the label is patched on this PC instead`;}}}
    }
    // 3. Parts re-made from the video's rebuilt plan and spliced in at the same seconds.
    const seg = planned('SEGMENT');
    if (seg.length) {
      try {
        const pics: Photo[] = []; for (const q of r.pictures ?? []) {const p = photos(store, q.projectId).find(x => x.id === q.photoId); if (p) pics.push(p);}
        step('Reading the video around the named seconds (scenes, captions, colours, camera)', 0.5);
        let plan = await rebuildPlan(store, originalId, seg.flatMap(x => x.ranges), pics, signal, s => step(s, 0.52));
        const parts: SnappedPart[] = [];
        for (const x of seg) {const p = snapPart(plan, x.n, x.text, {from: Math.min(...x.ranges.map(q => q.from)), to: Math.max(...x.ranges.map(q => q.to))}); if (p) parts.push(p); else notDone(x.n, 'no scene was found at those seconds');}
        // No source picture matches: the video's own stills of those scenes are the pictures (outside uploads).
        let pool = pics;
        if (parts.length && !parts.some(p => p.scenes.some(s => s.read?.picture))) {
          const {preparePhoto} = await import('./photo-film-scenes.js'); pool = [];
          for (const s of [...new Map(parts.flatMap(p => [...p.scenes, ...p.neighbours]).map(s => [s.n, s])).values()]) {const id = s.read?.frames[1]; if (!id) continue;
            const prepared = await preparePhoto(store, await assetPath(store, id), true), photo: Photo = {id: randomUUID(), projectId: r.projectId, name: `${r.target.name} at ${s.read!.seconds[1].toFixed(1)} s`, order: 100000 + s.n, addedAt: now(), ...prepared, revisionFrame: {assetId: id, second: s.read!.seconds[1]}};
            savePhoto(store, photo); pool.push(photo);}
          plan = await rebuildPlan(store, originalId, [], pool, signal);
        }
        if (parts.length) {
          const consentId = `owner-revision-consent:${r.id}`; store.audit('REVISION_IMAGE_CONSENT', {projectId: r.projectId, revisionId: r.id, consentId, scope: 'DIRECTOR_REVISION_PARTS', grantedBy: 'OWNER_REVISION_REQUEST'});
          step(`The Director is planning the ${parts.length > 1 ? `${parts.length} parts` : 'part'} you named`, 0.56);
          const plans = await planParts(store, r.projectId, consentId, plan, parts, pool, signal), made: Array<{file: string; from: number; to: number; fadeIn: number; fadeOut: number; n: number; done: string}> = [];
          const {renderSegment} = await import('./photo-film.js'), aspect = aspectOf(plan.width, plan.height);
          for (const [i, part] of parts.entries()) {
            try {
              const pp = plans.get(part.n);
              if (!pp) {notDone(part.n, 'the Director returned no plan for this part'); continue;}
              if (!pp.possible) {notDone(part.n, pp.reason || 'the source pictures do not show what this part needs'); continue;}
              const {scenes, problem} = partScenes(pp, part, pool, Math.round(plan.fps));
              if (problem) {notDone(part.n, `the plan for this part was not usable (${problem})`); continue;}
              const out = join(work, `part-${part.n}.mp4`);
              step(`Rendering part ${i + 1} of ${parts.length} (${rangeText({from: part.from, to: part.to})})`, 0.6 + 0.25 * i / parts.length);
              await renderSegment(store, {list: pool, scenes, aspect, short: Math.min(plan.width, plan.height), fps: plan.fps, bg: pp.background, accent: pp.accent, out, signal, onProgress: p => onStage(`Rendering part ${i + 1} of ${parts.length} ${Math.round(p * 100)} % · ${Math.round(60 + 25 * (i + p) / parts.length)} %`)});
              made.push({file: out, from: part.from, to: part.to, fadeIn: part.fadeIn, fadeOut: part.fadeOut, n: part.n, done: pp.done});
            } catch (error) {if (signal?.aborted) throw error; notDone(part.n, `this part could not be rendered: ${reasonOf(error)}`);}
          }
          if (made.length) {
            step('Putting the new parts into the video at the same seconds', 0.87); const out = next();
            await spliceParts(current, made, {width: r.target.width, height: r.target.height, fps: plan.fps}, out, signal); current = out;
            for (const m of made) {const asked = results.get(m.n)!.ranges, snapped = asked.length && (Math.abs(asked[0].from - m.from) > 0.05 || Math.abs(asked.at(-1)!.to - m.to) > 0.05);
              done(m.n, `${where(asked)} re-made: ${m.done}${snapped ? ` (replaced ${rangeText({from: m.from, to: m.to})}, on the original's own scene cuts)` : ''}; everything around it is the original footage`);}
          }
        }
      } catch (error) {if (signal?.aborted) throw error; for (const x of planned('SEGMENT')) notDone(x.n, `re-making it stopped: ${reasonOf(error)}`);}
    }
    // 4. A label burned into the pixels, patched locally.
    for (const x of planned('PATCH_LABEL')) {
      try {step('Looking for a label burned into a corner', 0.9); const box = await findBurnedLabel(store, originalId, signal);
        if (!box) {notDone(x.n, 'no label stays in a corner of this video while the picture changes, so nothing was patched — tell me where it is'); continue;}
        const out = next(); await patchLabel(current, box, out, signal); current = out;
        done(x.n, `label patched at ${box.x},${box.y} (${box.w}×${box.h} px) on this PC; the rest of the picture is untouched`);
      } catch (error) {if (signal?.aborted) throw error; notDone(x.n, `the label could not be patched: ${reasonOf(error)}`);}
    }
    // 5. The new version (whatever could be done), checked against the original.
    const list = r.items.map(i => results.get(i.n)!).filter(Boolean);
    for (const x of list) if (x.status === 'PLANNED') notDone(x.n, 'it was not reached');
    if (current === original) {patch(store, r.id, {status: 'NEEDS_OWNER', stage: null, error: 'Nothing could be changed, so there is no new version.', results: list, methods}); onStage('Complete · 100 %'); return;}
    step('Checking it against the original', 0.95);
    const got = await probe(current, signal), seconds = got.durationUs / 1e6;
    if (Math.abs(seconds - r.target.seconds) > 0.1) unrequested.push(`length ${r.target.seconds.toFixed(1)} s → ${seconds.toFixed(1)} s`);
    if (got.width !== r.target.width || got.height !== r.target.height) unrequested.push(`size ${r.target.width}×${r.target.height} → ${got.width}×${got.height}`);
    const asset = await commitFile(store, current, 'video/mp4', {kind: 'VIDEO_REVISION', projectId: r.projectId, revisionId: r.id});
    patch(store, r.id, {status: 'READY', stage: null, error: null, results: list, methods, unrequested, result: {assetId: asset.id, width: got.width, height: got.height, seconds: Math.round(seconds * 10) / 10, bytes: asset.size}});
    store.audit('VIDEO_REVISION_READY', {projectId: r.projectId, revisionId: r.id, done: list.filter(x => x.status === 'DONE').length, notDone: list.filter(x => x.status === 'NOT_DONE').length, unrequested: unrequested.length});
    onStage('Complete · 100 %');
  } catch (error) {
    if (!signal?.aborted) patch(store, r.id, {status: 'FAILED', stage: null, error: reasonOf(error), methods, results: r.items.map(i => {const x = results.get(i.n)!; return x.status === 'PLANNED' ? {...x, status: 'NOT_DONE' as const, reason: 'the revision stopped before it was reached'} : x;})});
    throw error;
  } finally {await rm(work, {recursive: true, force: true}).catch(() => {});}
}

export function registerVideoRevisions(app: FastifyInstance, store: Store, changed: () => void) {
  const uuid = z.string().uuid();
  app.get<{Params: {id: string}}>('/api/projects/:id/revisions', async req => {const projectId = uuid.parse(req.params.id); store.project(projectId);
    // A revision whose film is still being made shows that film's progress.
    return {revisions: revisions(store, projectId).slice(0, 20).map(r => {const film = r.filmRevisionId && r.status === 'WAITING_FILM' ? (() => {try {return readFilm(store, r.filmRevisionId!);} catch {return null;}})() : null;
      const job = film?.jobId ? (() => {try {return store.job(film.jobId!);} catch {return null;}})() : r.jobId && r.status === 'RENDERING' ? (() => {try {return store.job(r.jobId!);} catch {return null;}})() : null;
      return {...r, progress: job && (job.status === 'RUNNING' || job.status === 'QUEUED') ? job.stage : null, videoUrl: r.result ? `/api/assets/${r.result.assetId}` : null, checklist: checklistText(r.results, r.status === 'READY' ? r.unrequested ?? [] : null)};})};});
  app.post<{Params: {id: string}}>('/api/projects/:id/revisions', async req => {
    const projectId = uuid.parse(req.params.id), {message} = z.object({message: z.string().trim().min(1).max(20000)}).strict().parse(req.body); store.project(projectId);
    const {parseItems} = await import('./revision.js'); return startVideoRevision(store, projectId, message, parseItems(message), changed);
  });
}
