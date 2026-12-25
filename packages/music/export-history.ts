import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {AppError} from '../core/contracts.js';
import {Store, hashJson} from '../core/store.js';

const uuid = z.string().uuid(), hash = z.string().regex(/^[a-f0-9]{64}$/);
export const musicExportReference = z.object({trackId: uuid, assetId: uuid, sourceSha256: hash, rightsId: z.union([uuid, z.literal('INFORMATIONAL_DEV_MODE')]), rightsHash: hash, actorKind: z.enum(['OWNER', 'TEST'])}).strict();
export type MusicExportReference = z.infer<typeof musicExportReference>;
const completedSchema = z.object({id: uuid, projectId: uuid, versionId: uuid, planHash: hash, manifestHash: hash, completedAt: z.string().datetime(), status: z.literal('SUCCEEDED'), evidenceClass: z.enum(['TEST_FIXTURE', 'REAL_OWNER_MEDIA']), music: z.array(musicExportReference).max(16)}).strict();
export type CompletedMusicExport = z.infer<typeof completedSchema>;
export interface MusicExportUse {id: string; trackId: string; exportId: string; projectId: string; versionId: string; planHash: string; exportSha256: string; exportHashKind: 'PACKAGE_MANIFEST'; sourceSha256: string; sourceAssetId: string; rightsId: string; rightsHash: string; rights: Record<string, unknown>; actorKind: 'OWNER' | 'TEST'; evidenceClass: 'REAL_OWNER_MEDIA' | 'TEST_FIXTURE'; usedAt: string}
const exists = (store: Store, table: string) => Boolean(store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table));
const parse = (row: unknown) => row ? JSON.parse(String((row as {json: string}).json)) as Record<string, unknown> : null;
export function ensureMusicExportHistory(store: Store) {store.db.exec('CREATE TABLE IF NOT EXISTS music_export_uses(id TEXT PRIMARY KEY,track_id TEXT NOT NULL,export_sha256 TEXT NOT NULL,version_id TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(track_id,export_sha256,version_id))');}
function item(store: Store, trackId: string) {
  const local = exists(store, 'music_local') ? parse(store.db.prepare('SELECT json FROM music_local WHERE id=?').get(trackId)) : null;
  const catalog = !local && exists(store, 'music_catalog') ? parse(store.db.prepare('SELECT json FROM music_catalog WHERE id=?').get(trackId)) : null;
  return {value: local ?? catalog, local: Boolean(local)};
}
function rightsCandidates(store: Store, trackId: string) {
  const track = item(store, trackId), candidates: Record<string, unknown>[] = [];
  if (track.value?.rights && typeof track.value.rights === 'object') candidates.push(track.value.rights as Record<string, unknown>);
  if (exists(store, 'music_rights')) for (const row of store.db.prepare('SELECT json FROM music_rights WHERE candidate_id=?').all(trackId)) {const value = parse(row); if (value) candidates.push(value);}
  if (exists(store, 'music_history')) for (const row of store.db.prepare("SELECT json FROM music_history WHERE track_id=? AND kind='LOCAL_RIGHTS_RECORDED'").all(trackId)) {const value = parse(row); if (value) candidates.push(value);}
  // Portable restores already retain historical use snapshots, including rights.
  if (exists(store, 'music_export_uses')) for (const row of store.db.prepare('SELECT json FROM music_export_uses WHERE track_id=?').all(trackId)) {const value = parse(row); if (value?.rights && typeof value.rights === 'object') candidates.push(value.rights as Record<string, unknown>);}
  return {track, candidates};
}
function rightsFor(store: Store, projectId: string, reference: MusicExportReference): Record<string, unknown> {
  const {track, candidates} = rightsCandidates(store, reference.trackId);
  if (track.local && track.value?.projectId !== projectId) throw new AppError('MUSIC_EXPORT_RIGHTS_MISMATCH', 'The local track belongs to another project.');
  const rights = candidates.find(value => value.id === reference.rightsId && hashJson(value) === reference.rightsHash);
  if (!rights || rights.actorKind !== reference.actorKind || rights.projectId !== undefined && rights.projectId !== projectId || rights.assetSha256 !== undefined && rights.assetSha256 !== reference.sourceSha256 || rights.commercial !== true || rights.synchronization !== true || rights.crossPlatform !== true || rights.restrictions !== undefined && rights.restrictions !== 'NONE') throw new AppError('MUSIC_EXPORT_RIGHTS_MISMATCH', 'The package music does not match its exact preserved rights snapshot.');
  const asset = store.asset(reference.assetId); if (asset.sha256 !== reference.sourceSha256) throw new AppError('MUSIC_EXPORT_RIGHTS_MISMATCH', 'The package music source identity changed.');
  return rights;
}
/** Capture only a current server-resolved approved track. No route accepts this proof. */
export function captureMusicExportReference(store: Store, projectId: string, value: {trackId: string; assetId: string; sha256: string; rightsId: string | null}): MusicExportReference {
  const track = item(store, uuid.parse(value.trackId));
  const actorKind = store.project(projectId).evidenceClass === 'TEST_FIXTURE' ? 'TEST' : 'OWNER';
  // development_personal: external music without a confirmed rights record is recorded as a clearly-labelled informational use, never as rights proof.
  if (value.rightsId === null) {
    const mode = (store.project(projectId) as {operatingMode?: string}).operatingMode === 'commercial_publish' ? 'commercial_publish' : 'development_personal';
    if (mode !== 'development_personal') throw new AppError('MUSIC_EXPORT_RIGHTS_MISMATCH', 'Commercial publishing requires a confirmed music rights record.');
    const snapshot = {id: 'INFORMATIONAL_DEV_MODE', status: 'INFORMATIONAL_DEV_MODE', note: 'External license review pending; informational in development mode.', title: track.value?.title ?? null, sourceUrl: track.value?.sourceUrl ?? null, licenseUrl: track.value?.licenseUrl ?? null, actorKind};
    if (track.value?.sha256 !== value.sha256 || track.value.assetId !== value.assetId) throw new AppError('MUSIC_EXPORT_RIGHTS_MISMATCH', 'Current music bytes must match the approved production.');
    return musicExportReference.parse({trackId: value.trackId, assetId: value.assetId, sourceSha256: value.sha256, rightsId: 'INFORMATIONAL_DEV_MODE', rightsHash: hashJson(snapshot), actorKind});
  }
  const rights = track.value?.rights as Record<string, unknown> | null;
  if (!rights || rights.id !== value.rightsId || rights.actorKind !== actorKind || track.value?.sha256 !== value.sha256 || track.value.assetId !== value.assetId) throw new AppError('MUSIC_EXPORT_RIGHTS_MISMATCH', 'Current music bytes and rights must match the approved production.');
  if (!Number.isFinite(Date.parse(String(rights.approvedAt))) || Date.parse(String(rights.approvedAt)) > Date.now() || rights.expiresAt != null && (!Number.isFinite(Date.parse(String(rights.expiresAt))) || Date.parse(String(rights.expiresAt)) <= Date.now())) throw new AppError('MUSIC_EXPORT_RIGHTS_MISMATCH', 'Current music permission is expired or has no valid approval date.');
  const reference = musicExportReference.parse({trackId: value.trackId, assetId: value.assetId, sourceSha256: value.sha256, rightsId: value.rightsId, rightsHash: hashJson(rights), actorKind});
  rightsFor(store, projectId, reference); return reference;
}
/** Legacy packages carry a verified music-attribution rights ID rather than the
 * newer rights hash. Resolve that ID only from preserved server records. */
export function historicalMusicExportReference(store: Store, projectId: string, value: {trackId: string; sha256: string; rightsId: string}): MusicExportReference {
  uuid.parse(value.trackId); uuid.parse(value.rightsId); hash.parse(value.sha256);
  const {candidates} = rightsCandidates(store, value.trackId), matches = candidates.filter(candidate => candidate.id === value.rightsId), hashes = new Set(matches.map(candidate => hashJson(candidate)));
  const asset = store.db.prepare('SELECT id FROM assets WHERE sha256=?').get(value.sha256), rights = matches[0];
  if (!rights || hashes.size !== 1 || !asset) throw new AppError('MUSIC_EXPORT_RIGHTS_MISMATCH', 'The historical package needs its exact preserved music bytes and rights record.');
  const reference = musicExportReference.parse({trackId: value.trackId, assetId: String(asset.id), sourceSha256: value.sha256, rightsId: value.rightsId, rightsHash: hashJson(rights), actorKind: rights.actorKind});
  rightsFor(store, projectId, reference); return reference;
}
/** Internal synchronous commit hook. Caller inserts delivery_exports in the same
 * transaction, only after a verified complete staging folder was atomically renamed. */
export function commitMusicExportUses(store: Store, input: unknown) {
  const receipt = completedSchema.parse(input), actor = receipt.evidenceClass === 'TEST_FIXTURE' ? 'TEST' : 'OWNER';
  const completed = exists(store, 'delivery_exports') ? parse(store.db.prepare('SELECT json FROM delivery_exports WHERE id=?').get(receipt.id)) : null;
  if (!completed || completed.manifestHash !== receipt.manifestHash || completed.projectId !== receipt.projectId || completed.versionId !== receipt.versionId || completed.createdAt !== receipt.completedAt || completed.evidenceClass !== receipt.evidenceClass || completed.status !== (actor === 'TEST' ? 'LOCAL_FIXTURE_PACKAGE_READY' : 'LOCAL_OWNER_PACKAGE_READY') || store.project(receipt.projectId).evidenceClass !== receipt.evidenceClass || store.version(receipt.projectId, receipt.versionId).hash !== receipt.planHash || Date.parse(receipt.completedAt) > Date.now() || new Set(receipt.music.map(ref => ref.trackId)).size !== receipt.music.length) throw new AppError('MUSIC_EXPORT_UNVERIFIED', 'Only an exact persisted completed package can advance music-use history.');
  let recorded = 0;
  for (const reference of receipt.music) {
    if (reference.actorKind !== actor) throw new AppError('MUSIC_EXPORT_RIGHTS_MISMATCH', 'Fixture and owner music-use actors cannot be mixed.');
    const informational = reference.rightsId === 'INFORMATIONAL_DEV_MODE';
    const rights = informational ? {id: 'INFORMATIONAL_DEV_MODE', status: 'INFORMATIONAL_DEV_MODE', approvedAt: receipt.completedAt, expiresAt: null, actorKind: reference.actorKind} : rightsFor(store, receipt.projectId, reference);
    const approvedAt = Date.parse(String(rights.approvedAt)), expiresAt = rights.expiresAt == null ? Infinity : Date.parse(String(rights.expiresAt));
    if (!informational && (!Number.isFinite(approvedAt) || approvedAt > Date.parse(receipt.completedAt) || Number.isNaN(expiresAt) || expiresAt <= Date.parse(receipt.completedAt))) throw new AppError('MUSIC_EXPORT_RIGHTS_MISMATCH', 'Music permission was not valid when this package completed.');
    const prior = parse(store.db.prepare('SELECT json FROM music_export_uses WHERE track_id=? AND export_sha256=? AND version_id=?').get(reference.trackId, receipt.manifestHash, receipt.versionId));
    const value: MusicExportUse = {id: prior ? String(prior.id) : randomUUID(), trackId: reference.trackId, exportId: receipt.id, projectId: receipt.projectId, versionId: receipt.versionId, planHash: receipt.planHash, exportSha256: receipt.manifestHash, exportHashKind: 'PACKAGE_MANIFEST', sourceSha256: reference.sourceSha256, sourceAssetId: reference.assetId, rightsId: reference.rightsId, rightsHash: reference.rightsHash, rights: structuredClone(rights), actorKind: actor, evidenceClass: receipt.evidenceClass, usedAt: receipt.completedAt};
    if (prior) {if (hashJson(prior) !== hashJson(value)) throw new AppError('MUSIC_EXPORT_CONFLICT', 'Existing music-use history conflicts with this immutable package.'); continue;}
    store.db.prepare('INSERT INTO music_export_uses VALUES(?,?,?,?,?)').run(value.id, value.trackId, value.exportSha256, value.versionId, JSON.stringify(value)); recorded++;
  }
  return {recorded};
}
/** Trusted resolver/reconciliation entry point; never accepts a client completion assertion. */
export async function recordMusicExport(store: Store, exportId: string, loadCompleted: (id: string) => Promise<CompletedMusicExport>) {const receipt = await loadCompleted(uuid.parse(exportId)); if (receipt.id !== exportId) throw new AppError('MUSIC_EXPORT_UNVERIFIED', 'The verified package identity differs.'); ensureMusicExportHistory(store); return store.db.transaction(() => commitMusicExportUses(store, receipt))();}
