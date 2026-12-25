import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import type {Store} from '../../packages/core/store.js';
import {listFootage} from './photo-film-footage.js';
import {films, photos} from './photo-film-store.js';
import {intelStatus, readIntel, startMissing, type IntelClip} from './clip-intel.js';

/**
 * Every picture and video of a project, wherever it was added — the editor's Videos list
 * (recordings, imports, chat uploads), the Media pictures, AI footage (imported or generated on this PC) and films added back
 * to the project — read LIVE from the stores on every call (never a snapshot), with each video's length, kind and analysis
 * status. The chat Director and the film planner both read this list; a video not analysed yet starts its analysis here.
 */
export interface LibraryVideo {n: number; id: string; assetId: string | null; name: string; seconds: number; width: number; height: number;
  origin: 'EDITOR_VIDEOS' | 'AI_FOOTAGE' | 'AI_GENERATED' | 'FILM_EXPORT'; ready: boolean; usable: boolean; reason: string | null;
  analysis: 'READY' | 'ANALYSING' | 'NOT_ANALYSED' | 'FAILED' | 'IMPORTING'; edited: boolean; usableSeconds: number | null; segments: number | null; good: number | null; summary: string | null; structure: string | null}
export interface LibraryPicture {n: number; id: string; name: string; width: number; height: number}
export interface MediaLibrary {pictures: LibraryPicture[]; videos: LibraryVideo[]; counts: {pictures: number; videos: number; analysing: number; notAnalysed: number}}

export function mediaLibrary(store: Store, projectId: string): MediaLibrary {
  // Engine-drawn screens of from-scratch films are the films' own material, not the owner's media.
  const pictures = photos(store, projectId).filter(p => !p.mockup && !p.revisionFrame).map((p, i) => ({n: i + 1, id: p.id, name: p.name, width: p.width, height: p.height}));
  const added = new Set(films(store, projectId).map(f => f.addedSourceId).filter((x): x is string => !!x)), videos: LibraryVideo[] = [];
  const push = (v: Omit<LibraryVideo, 'n' | 'analysis' | 'edited' | 'usableSeconds' | 'segments' | 'good' | 'summary' | 'structure'>) => {
    const intel = v.assetId ? readIntel(store, v.assetId) : null, status = !v.ready || !v.assetId ? 'IMPORTING' : intelStatus(store, v.assetId);
    videos.push({...v, n: videos.length + 1, analysis: status, edited: !!intel?.edited, usableSeconds: intel?.status === 'READY' ? intel.usableSeconds : null, segments: intel?.status === 'READY' ? intel.segments.length : null,
      good: intel?.status === 'READY' ? intel.segments.filter(s => s.usable).length : null, summary: intel?.summary ?? null, structure: intel?.structure ?? null});
  };
  for (const s of store.sources(projectId)) {
    if (s.generatedScene) continue; // scenes the app drew itself are not media
    push({id: s.id, assetId: s.playbackId, name: s.name, seconds: Math.round(s.durationUs / 1e5) / 10, width: s.width, height: s.height, origin: added.has(s.id) ? 'FILM_EXPORT' : 'EDITOR_VIDEOS', ready: !!s.playbackId, usable: !!s.playbackId && s.durationUs > 500_000, reason: s.playbackId ? null : 'still importing'});
  }
  for (const f of listFootage(store, projectId)) push({id: f.id, assetId: f.assetId, name: f.name, seconds: f.seconds, width: f.width, height: f.height, origin: f.generated ? 'AI_GENERATED' : 'AI_FOOTAGE', ready: true, usable: f.usable, reason: f.reason});
  return {pictures, videos, counts: {pictures: pictures.length, videos: videos.length, analysing: videos.filter(v => v.analysis === 'ANALYSING').length, notAnalysed: videos.filter(v => v.analysis === 'NOT_ANALYSED').length}};
}
/** The videos whose analysis can run now (imported, playable). */
export const analysableVideos = (lib: MediaLibrary): IntelClip[] => lib.videos.filter(v => v.ready && v.assetId && v.seconds >= 0.5).map(v => ({assetId: v.assetId!, name: v.name, seconds: v.seconds, width: v.width, height: v.height}));
/** Starts the analysis of every video of the project that has none yet; returns the live library (with the new statuses). */
export function analyseLibrary(store: Store, projectId: string): MediaLibrary {
  const lib = mediaLibrary(store, projectId);
  return startMissing(store, analysableVideos(lib)) ? mediaLibrary(store, projectId) : lib;
}
/** The library as the chat Director reads it (short, live). */
export function libraryForChat(lib: MediaLibrary) {
  return {pictures: lib.pictures.map(p => ({picture: p.n, name: p.name.slice(0, 80)})),
    videos: lib.videos.map(v => ({video: v.n, name: v.name.slice(0, 80), seconds: v.seconds, where: v.origin === 'EDITOR_VIDEOS' ? 'editor Videos list' : v.origin === 'FILM_EXPORT' ? 'a finished film added to the project' : v.origin === 'AI_GENERATED' ? 'AI footage made on this PC' : 'Media → AI footage',
      analysis: v.analysis, usable: v.usable, ...(v.reason ? {why: v.reason} : {}), ...(v.summary ? {summary: v.summary} : {}), ...(v.edited ? {alreadyEdited: true, structure: v.structure} : {})}))};
}

export function registerMediaLibrary(app: FastifyInstance, store: Store) {
  const uuid = z.string().uuid();
  app.get<{Params: {id: string}}>('/api/projects/:id/media-library', async req => {const projectId = uuid.parse(req.params.id); store.project(projectId); return analyseLibrary(store, projectId);});
  // Every video is analysed once, soon after it arrives (whichever way it was added): a light sweep of the recent projects.
  const sweep = () => {try {for (const p of store.projects().slice(0, 30)) analyseLibrary(store, p.id);} catch {/* the sweep retries on its next tick */}};
  const timer = setInterval(sweep, 60_000); timer.unref?.(); setTimeout(sweep, 15_000).unref?.();
}
