/**
 * The starter sound pack in the app: music and sound effects that scripts/fetch-sound-pack.mjs downloaded,
 * checked and licensed into assets/ are imported into the library on startup (and after each "Get more music & sounds"
 * run) with their source evidence; films use them first. Each file is kept as an app asset once (by its sha256); a music
 * track is measured like an uploaded one, so it can be chosen, trimmed to its best section and timed to the title.
 */
import type {FastifyInstance} from 'fastify';
import {spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {copyFile, readFile, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';
import type {Store} from '../../packages/core/store.js';
import {AppError} from '../../packages/core/contracts.js';
import {commitFile, contained} from '../../packages/core/media.js';
import {analyzeMusic, type MusicFeatures} from '../../packages/music/features.js';

export const MOODS = ['epic', 'motivational-tech', 'dark-cyber', 'calm-corporate', 'uplifting-electronic'] as const;
export const SFX_TYPES = ['whoosh', 'impact', 'riser', 'sub_drop', 'reverse_swell', 'soft_click', 'glass_lift', 'shimmer', 'tick'] as const;
export type Mood = typeof MOODS[number];
export type SfxType = typeof SFX_TYPES[number];
interface Entry {key: string; kind: 'music' | 'sfx'; group: string; file: string; original?: string; sha256: string; title: string; author: string; source: string; sourceUrl: string | null; mediaUrl: string | null; license: string; licenseUrl: string;
  attribution: string; attributionRequired: boolean; tags: string[]; downloadedAt: string; quality: Record<string, number>; evidence: {file?: string; sha256?: string; capturedAt: string; licenseLinks?: string[]; error?: string} | null}
/** One pack file in the app: its entry, the app asset and (music) the measured duration. */
export interface PackItem extends Entry {id: string; assetId: string | null; durationUs: number | null; hidden?: boolean; status: 'READY' | 'MEASURING' | 'FAILED'; error?: string | null}

const ROOT = process.cwd(), LICENSES = join(ROOT, 'assets', 'LICENSES.json');
const ACCEPTED = /^(CC0 1\.0|CC BY [234]\.[05]|Mixkit Sound Effects Free License|Pixabay (Content )?License)$/;
function migrate(store: Store) {store.db.exec('CREATE TABLE IF NOT EXISTS sound_pack(id TEXT PRIMARY KEY,sha256 TEXT NOT NULL UNIQUE,kind TEXT NOT NULL,grp TEXT NOT NULL,json TEXT NOT NULL)');}
const rows = (store: Store, kind?: 'music' | 'sfx') => {migrate(store); return (kind ? store.db.prepare('SELECT json FROM sound_pack WHERE kind=?').all(kind) : store.db.prepare('SELECT json FROM sound_pack').all()).map(r => JSON.parse(String((r as {json: string}).json)) as PackItem);};
const savePack = (store: Store, item: PackItem) => store.db.prepare('INSERT INTO sound_pack VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(item.id, item.sha256, item.kind, item.group, JSON.stringify(item));
export const packItem = (store: Store, id: string): PackItem | null => {migrate(store); const r = store.db.prepare('SELECT json FROM sound_pack WHERE id=?').get(id) as {json: string} | undefined; return r ? JSON.parse(r.json) : null;};
const features = (store: Store, id: string, sha: string): MusicFeatures | null => {const r = store.db.prepare('SELECT json FROM music_features WHERE track_id=? AND sha256=?').get(id, sha) as {json: string} | undefined; return r ? JSON.parse(r.json) : null;};

async function readEntries(): Promise<Entry[]> {try {return (JSON.parse(await readFile(LICENSES, 'utf8')).entries ?? []) as Entry[];} catch {return [];}}
/** A file of assets/ kept as an app asset (copied into the data folder first, then committed by hash). */
async function commitPackFile(store: Store, entry: Entry) {
  const src = join(ROOT, entry.file), staging = join(store.root, 'staging', `${randomUUID()}${entry.file.slice(entry.file.lastIndexOf('.'))}`); await contained(store.root, join(store.root, 'staging'));
  await copyFile(src, staging);
  const mime = entry.file.endsWith('.wav') ? 'audio/wav' : entry.file.endsWith('.flac') ? 'audio/flac' : 'audio/mpeg';
  return (await commitFile(store, staging, mime, {kind: entry.kind === 'music' ? 'SOUND_PACK_MUSIC' : 'SOUND_PACK_SFX', key: entry.key, license: entry.license, source: entry.sourceUrl})).id;
}
let importing: Promise<{added: number; skipped: string[]}> | null = null;
/** New files of assets/LICENSES.json into the library (licence re-checked; music measured). Safe to call any time. */
export function importPack(store: Store, changed: () => void = () => {}) {
  importing ??= (async () => {
    migrate(store); const entries = await readEntries(), current = new Map(entries.map(e => [e.key, e])), skipped: string[] = []; let added = 0;
    // Rows the pack no longer has (dropped by the script as off-theme or rebuilt) leave the library; one row per file.
    for (const i of rows(store)) if (!current.has(i.key) || (current.get(i.key)!.sha256 !== i.sha256 && rows(store).some(o => o.key === i.key && o.id !== i.id))) store.db.prepare('DELETE FROM sound_pack WHERE id=?').run(i.id);
    const known = new Map(rows(store).map(i => [i.key, i]));
    for (const e of entries) {
      if (!ACCEPTED.test(e.license)) {skipped.push(`${e.title}: licence ${e.license} is not accepted`); continue;}
      if (!existsSync(join(ROOT, e.file))) {skipped.push(`${e.title}: file missing`); continue;}
      let item = known.get(e.key);
      if (!item) {item = {...e, id: randomUUID(), assetId: null, durationUs: null, status: e.kind === 'music' ? 'MEASURING' : 'READY'}; savePack(store, item); added++;}
      // The script rebuilt this file (e.g. an audio-only copy): the new bytes replace the old asset and are measured again.
      else if (item.sha256 !== e.sha256) {item = {...item, ...e, id: item.id, hidden: item.hidden, assetId: null, durationUs: null, status: e.kind === 'music' ? 'MEASURING' : 'READY', error: null}; savePack(store, item);}
      try {
        if (!item.assetId || !(() => {try {store.asset(item.assetId!); return true;} catch {return false;}})()) {item = {...item, assetId: await commitPackFile(store, e)}; savePack(store, item);}
        if (item.kind === 'music' && item.status !== 'READY') {
          const asset = store.asset(item.assetId!), measured = features(store, item.id, asset.sha256) ?? await analyzeMusic(store, {id: asset.id, sha256: asset.sha256});
          store.db.prepare('INSERT OR REPLACE INTO music_features VALUES(?,?,?)').run(item.id, asset.sha256, JSON.stringify(measured));
          item = {...item, sha256: item.sha256, durationUs: measured.audio.durationUs, status: 'READY', error: null}; savePack(store, item);
        }
      } catch (error) {item = {...item, status: 'FAILED', error: error instanceof Error ? error.message.slice(0, 160) : 'import failed'}; savePack(store, item);}
    }
    if (added) changed();
    store.audit('SOUND_PACK_IMPORTED', {added, skipped: skipped.length});
    return {added, skipped};
  })().finally(() => {importing = null;});
  return importing;
}

// ── what films and the library use ───────────────────────────────────────────────────────────────────────────────────
/** Music of the pack ready for films (measured, not removed by the owner). */
export const packMusic = (store: Store) => rows(store, 'music').filter(i => i.status === 'READY' && i.assetId && !i.hidden);
/** The measured features of a pack track (for music fitting), or null. */
export const packFeatures = (store: Store, i: PackItem) => i.assetId ? features(store, i.id, store.asset(i.assetId).sha256) : null;
const seedPick = <T>(list: T[], seed: string) => list.length ? list[parseInt(createHash('sha256').update(seed).digest('hex').slice(0, 8), 16) % list.length] : null;
/** A sound effect of one type, chosen per film from its seed (versions differ); null when the pack has none of that type. */
export function packSfx(store: Store, type: SfxType, seed: string): {assetId: string; seconds: number; title: string; key: string} | null {
  const i = seedPick(rows(store, 'sfx').filter(x => x.group === type && x.assetId && !x.hidden && x.status === 'READY').sort((a, b) => a.key.localeCompare(b.key)), `${seed}:${type}`);
  return i ? {assetId: i.assetId!, seconds: Number(i.quality?.seconds ?? 1), title: i.title, key: i.key} : null;
}

/** Every usable sample of one type (sorted by key, so a film's seed rotates through them stably). */
export const packSfxAll = (store: Store, type: SfxType): Array<{assetId: string; seconds: number; title: string; key: string}> =>
  rows(store, 'sfx').filter(x => x.group === type && x.assetId && !x.hidden && x.status === 'READY').sort((a, b) => a.key.localeCompare(b.key)).map(i => ({assetId: i.assetId!, seconds: Number(i.quality?.seconds ?? 1), title: i.title, key: i.key}));

// ── "Get more music & sounds": the fetch script in the background, then an import ─────────────────────────────────────
type FetchState = {running: boolean; percent: number; stage: string; startedAt: string | null; finishedAt: string | null; exitCode: number | null; summary: unknown; log: string[]};
const fetchState: FetchState = {running: false, percent: 0, stage: '', startedAt: null, finishedAt: null, exitCode: null, summary: null, log: []};
export function startFetch(store: Store, changed: () => void) {
  if (fetchState.running) return fetchState;
  Object.assign(fetchState, {running: true, percent: 0, stage: 'Starting', startedAt: new Date().toISOString(), finishedAt: null, exitCode: null, summary: null, log: []});
  const child = spawn(process.execPath, [join(ROOT, 'scripts', 'fetch-sound-pack.mjs')], {cwd: ROOT, windowsHide: true});
  let buffer = '';
  const onData = (d: Buffer) => {buffer += d.toString(); const lines = buffer.split(/\r?\n/); buffer = lines.pop() ?? '';
    for (const l of lines) {const p = /^PROGRESS (\d+) (.*)$/.exec(l); if (p) {fetchState.percent = Number(p[1]); fetchState.stage = p[2]; changed();} else if (/^SUMMARY /.test(l)) {try {fetchState.summary = JSON.parse(l.slice(8));} catch {/* kept as text below */}} if (l.trim()) fetchState.log = [...fetchState.log, l].slice(-60);}};
  child.stdout.on('data', onData); child.stderr.on('data', onData);
  child.on('close', code => {fetchState.exitCode = code; fetchState.stage = code === 0 ? 'Adding the new files to your library' : `Stopped (exit ${code})`;
    void importPack(store, changed).then(r => {Object.assign(fetchState, {running: false, finishedAt: new Date().toISOString(), percent: 100, stage: code === 0 ? `Done — ${r.added} new file${r.added === 1 ? '' : 's'} in your library` : fetchState.stage}); changed();});});
  return fetchState;
}

// ── settings ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const settingsFile = (store: Store) => join(store.root, 'music-settings.json');
export async function musicSettings(store: Store): Promise<{searchOnline: boolean}> {try {return {searchOnline: false, ...JSON.parse(await readFile(settingsFile(store), 'utf8'))};} catch {return {searchOnline: false};}}

export function registerSoundPack(app: FastifyInstance, store: Store, changed: () => void, options: {autoImport: boolean}) {
  migrate(store);
  // On startup of the real app (not a test or helper instance): new files found in assets/ go into the library, in the
  // background — the app is usable at once. The timer never keeps the process alive.
  if (options.autoImport) setTimeout(() => void importPack(store, changed).catch(() => {}), 3000).unref();
  const view = (i: PackItem) => ({id: i.id, kind: i.kind, group: i.group, title: i.title, author: i.author, source: i.source, sourceUrl: i.sourceUrl, license: i.license, licenseUrl: i.licenseUrl, attribution: i.attribution, attributionRequired: i.attributionRequired,
    durationUs: i.durationUs, seconds: Number(i.quality?.seconds ?? 0), assetId: i.assetId, status: i.status, error: i.error ?? null, hidden: !!i.hidden, downloadedAt: i.downloadedAt, evidence: i.evidence?.sha256 ? {sha256: i.evidence.sha256, capturedAt: i.evidence.capturedAt, licenseLinks: i.evidence.licenseLinks ?? []} : null});
  app.get('/api/sound-pack', async () => {const all = rows(store);
    return {fetch: fetchState, settings: await musicSettings(store), music: all.filter(i => i.kind === 'music').map(view), sfx: SFX_TYPES.map(t => ({type: t, count: all.filter(i => i.kind === 'sfx' && i.group === t && !i.hidden).length, items: all.filter(i => i.kind === 'sfx' && i.group === t).map(view)}))};});
  app.post('/api/sound-pack/fetch', async () => ({fetch: startFetch(store, changed)}));
  app.post('/api/sound-pack/settings', async req => {const body = z.object({searchOnline: z.boolean()}).strict().parse(req.body); await writeFile(settingsFile(store), JSON.stringify(body)); changed(); return {settings: body};});
  app.post<{Params: {id: string}}>('/api/sound-pack/:id/hidden', async req => {const body = z.object({hidden: z.boolean()}).strict().parse(req.body), item = packItem(store, z.string().uuid().parse(req.params.id));
    if (!item) throw new AppError('NOT_FOUND', 'That pack file is not in the library.', 404); savePack(store, {...item, hidden: body.hidden}); changed(); return {ok: true};});
  app.post<{Params: {id: string}}>('/api/sound-pack/:id/analyze', async req => {const item = packItem(store, z.string().uuid().parse(req.params.id));
    if (!item || item.kind !== 'music' || !item.assetId) throw new AppError('NOT_FOUND', 'That track is not in the library.', 404);
    const asset = store.asset(item.assetId); store.db.prepare('DELETE FROM music_features WHERE track_id=?').run(item.id);
    const measured = await analyzeMusic(store, {id: asset.id, sha256: asset.sha256}); store.db.prepare('INSERT OR REPLACE INTO music_features VALUES(?,?,?)').run(item.id, asset.sha256, JSON.stringify(measured));
    savePack(store, {...item, durationUs: measured.audio.durationUs, status: 'READY', error: null}); changed(); return {durationUs: measured.audio.durationUs};});
}
