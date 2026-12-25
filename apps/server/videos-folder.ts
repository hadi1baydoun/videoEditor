/**
 * One easy place for every finished video: each finished file the app makes (auto-made drafts,
 * exported output versions, photo films, revisions, upscaled recordings, resized exports) is copied once into
 * <Desktop>\videosedited\<project title>\ with a readable name. The app's own copy stays where it is; a file the owner
 * deletes or moves from the folder is never copied back. AVF_VIDEOS_DIR overrides the folder.
 */
import type {FastifyInstance} from 'fastify';
import {spawn} from 'node:child_process';
import {copyFile, mkdir, rename, rm, stat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {z} from 'zod';
import type {Store} from '../../packages/core/store.js';
import {assetPath} from './photo-film-store.js';

export const videosFolder = () => process.env.AVF_VIDEOS_DIR ?? join(homedir(), 'Desktop', 'videosedited');

interface Finished {assetId: string; projectId: string; at: string; label: string}

const migrate = (store: Store) => store.db.exec('CREATE TABLE IF NOT EXISTS videos_folder(asset_id TEXT PRIMARY KEY,project_id TEXT NOT NULL,path TEXT NOT NULL,copied_at TEXT NOT NULL)');
const has = (store: Store, table: string) => !!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
const rows = (store: Store, table: string) => has(store, table) ? (store.db.prepare(`SELECT json FROM ${table}`).all() as Array<{json: string}>).map(r => {try {return JSON.parse(r.json) as Record<string, any>;} catch {return null;}}).filter(Boolean) as Array<Record<string, any>> : [];
/** Windows-safe file and folder names. */
const clean = (s: string, max = 80) => s.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, max) || 'video';
const stamp = (iso: string) => {const d = new Date(iso); const p = (n: number) => String(n).padStart(2, '0'); return Number.isNaN(d.getTime()) ? 'undated' : `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}`;};
const titleCase = (s: string) => s.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

/** Every finished video the app knows about, across all projects. */
export function finishedVideos(store: Store): Finished[] {
  const out: Finished[] = [];
  const add = (assetId: unknown, projectId: unknown, at: unknown, label: string) => {if (typeof assetId === 'string' && typeof projectId === 'string') out.push({assetId, projectId, at: typeof at === 'string' ? at : new Date().toISOString(), label});};
  for (const r of rows(store, 'auto_productions')) if (r.previewAssetId) add(r.previewAssetId, r.projectId, r.updatedAt ?? r.createdAt, 'Draft');
  for (const v of rows(store, 'output_versions')) if (v.status === 'READY' && v.final) add(v.final.assetId, v.projectId, v.updatedAt, `Export v${v.number ?? ''} ${v.final.width}x${v.final.height}`);
  for (const f of rows(store, 'photo_films')) if (f.status === 'READY' && f.result) add(f.result.assetId, f.projectId, f.updatedAt ?? f.createdAt, `${f.purpose ? titleCase(String(f.purpose)) : 'Film'} - ${f.plan?.title ?? 'photo film'}${f.concept ? ` (${f.concept})` : ''}`);
  for (const r of rows(store, 'video_revisions')) if (r.status === 'READY' && r.result) add(r.result.assetId, r.projectId, r.updatedAt, `Revision - ${r.target?.name ?? 'video'}`);
  for (const u of rows(store, 'recording_upscales')) if (u.status === 'READY' && u.result) add(u.result.assetId, u.projectId, u.updatedAt, `Upscaled ${u.result.width}x${u.result.height} - ${String(u.sourceName ?? 'recording').replace(/\.[^.]+$/, '')}`);
  for (const e of rows(store, 'sized_exports')) if (e.status === 'READY' && e.resultId) add(e.resultId, e.projectId, e.createdAt, `Resized ${e.width}x${e.height}`);
  return out;
}

const free = async (path: string) => {try {await stat(path); return false;} catch {return true;}};

/** Copies every finished video not copied before. Safe to call any time; one run at a time. */
let running: Promise<number> | null = null;
export function syncVideosFolder(store: Store): Promise<number> {
  running ??= (async () => {
    migrate(store);
    const done = new Set((store.db.prepare('SELECT asset_id FROM videos_folder').all() as Array<{asset_id: string}>).map(r => r.asset_id));
    const titles = new Map<string, string>(); for (const p of store.projects()) titles.set(p.id, p.title || 'Untitled project');
    let copied = 0;
    for (const v of finishedVideos(store)) {
      if (done.has(v.assetId) || !titles.has(v.projectId)) continue;
      let source: string; try {source = await assetPath(store, v.assetId);} catch {continue;}
      const dir = join(videosFolder(), clean(titles.get(v.projectId)!, 60)); await mkdir(dir, {recursive: true});
      const base = `${stamp(v.at)} ${clean(v.label, 120)}`; let target = join(dir, `${base}.mp4`);
      for (let n = 2; !(await free(target)); n++) target = join(dir, `${base} (${n}).mp4`);
      const part = `${target}.part`;
      try {await copyFile(source, part); await rename(part, target);} catch {await rm(part, {force: true}); continue;}
      store.db.prepare('INSERT OR IGNORE INTO videos_folder VALUES(?,?,?,?)').run(v.assetId, v.projectId, target, new Date().toISOString());
      done.add(v.assetId); copied++;
    }
    return copied;
  })().finally(() => {running = null;});
  return running;
}

/** The folder of one project (or the main folder), created so it always opens. */
async function folderFor(store: Store, projectId: string | null) {
  const title = projectId ? (() => {try {return store.project(projectId).title || 'Untitled project';} catch {return null;}})() : null;
  const dir = title ? join(videosFolder(), clean(title, 60)) : videosFolder(); await mkdir(dir, {recursive: true}); return dir;
}

export function registerVideosFolder(app: FastifyInstance, store: Store) {
  const query = z.object({projectId: z.string().uuid().optional()}).strict();
  app.get<{Querystring: {projectId?: string}}>('/api/videos-folder', async req => {const q = query.parse(req.query ?? {}); return {path: q.projectId ? join(videosFolder(), clean((() => {try {return store.project(q.projectId!).title || 'Untitled project';} catch {return '';}})(), 60)) : videosFolder(), root: videosFolder()};});
  /** Opens the folder in File Explorer (copies anything finished first, so it is already there). */
  app.post<{Body: {projectId?: string}}>('/api/videos-folder/open', async req => {
    const body = query.parse(req.body ?? {}); await syncVideosFolder(store).catch(() => 0);
    const dir = await folderFor(store, body.projectId ?? null);
    spawn('explorer.exe', [dir], {detached: true, stdio: 'ignore', windowsHide: false}).unref();
    return {path: dir};
  });
}
