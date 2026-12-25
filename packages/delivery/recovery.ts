import {access} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {AppError} from '../core/contracts.js';
import {contained} from '../core/media.js';
import {now, hashJson} from '../core/store.js';
import type {Store} from '../core/store.js';
import type {ExportRecord} from './contracts.js';
import type {DeliveryService} from './service.js';
import {hasActivePackage, verifyExportRecord} from './package.js';
import {commitMusicExportUses, recordMusicExport, type MusicExportReference} from '../music/export-history.js';

export interface ExportAttempt {id: string; projectId: string; versionId: string; requestHash: string; stagingRelativePath: string; finalRelativePath: string; state: 'BUILDING' | 'PREPARED' | 'COMMITTED' | 'ABORTED' | 'NEEDS_REVIEW'; record: ExportRecord | null; recordHash: string | null; createdAt: string; updatedAt: string; error: string | null}
const uuid = z.string().uuid(), hash = z.string().regex(/^[a-f0-9]{64}$/);
export function exportAttempts(store: Store, projectId?: string): ExportAttempt[] {return (projectId ? store.db.prepare('SELECT json FROM delivery_export_attempts WHERE project_id=? ORDER BY rowid').all(projectId) : store.db.prepare('SELECT json FROM delivery_export_attempts ORDER BY rowid').all()).map(row => JSON.parse((row as {json: string}).json));}
function validate(attempt: ExportAttempt) {
  uuid.parse(attempt.id); uuid.parse(attempt.projectId); uuid.parse(attempt.versionId); hash.parse(attempt.requestHash);
  if (attempt.stagingRelativePath !== `staging/export-${attempt.id}` || attempt.finalRelativePath !== `exports/${attempt.projectId}/${attempt.versionId}/${attempt.id}`) throw new AppError('EXPORT_JOURNAL_CORRUPT', 'Export attempt paths differ from their exact immutable identity.');
  if (attempt.record && (attempt.record.id !== attempt.id || attempt.record.projectId !== attempt.projectId || attempt.record.versionId !== attempt.versionId || attempt.record.relativePath !== attempt.finalRelativePath || attempt.record.requestHash !== attempt.requestHash || hashJson(attempt.record) !== attempt.recordHash)) throw new AppError('EXPORT_JOURNAL_CORRUPT', 'The prepared record differs from its saved export attempt.');
}
export function beginExportAttempt(store: Store, value: Pick<ExportAttempt, 'id' | 'projectId' | 'versionId' | 'requestHash'>): ExportAttempt {
  const attempt: ExportAttempt = {...value, stagingRelativePath: `staging/export-${value.id}`, finalRelativePath: `exports/${value.projectId}/${value.versionId}/${value.id}`, state: 'BUILDING', record: null, recordHash: null, createdAt: now(), updatedAt: now(), error: null}; validate(attempt);
  store.db.prepare('INSERT INTO delivery_export_attempts VALUES(?,?,?,?,?)').run(attempt.id, attempt.projectId, attempt.versionId, attempt.requestHash, JSON.stringify(attempt)); return attempt;
}
export function updateExportAttempt(store: Store, attempt: ExportAttempt, patch: Partial<Pick<ExportAttempt, 'state' | 'record' | 'recordHash' | 'error'>>) {
  const value = {...attempt, ...patch, updatedAt: now()}; validate(value); store.db.prepare('UPDATE delivery_export_attempts SET json=? WHERE id=?').run(JSON.stringify(value), value.id); return value;
}
export function commitExportAttempt(store: Store, attempt: ExportAttempt, verified: {planHash: string; music: MusicExportReference[]}) {
  validate(attempt); const record = attempt.record;
  if (!record || !['PREPARED', 'COMMITTED'].includes(attempt.state)) throw new AppError('EXPORT_JOURNAL_CORRUPT', 'Only a complete prepared package can be committed.');
  store.db.transaction(() => {
    const prior = store.db.prepare('SELECT json FROM delivery_exports WHERE id=? OR (project_id=? AND request_hash=?)').get(record.id, record.projectId, record.requestHash) as {json: string} | undefined;
    if (prior && hashJson(JSON.parse(prior.json)) !== attempt.recordHash) throw new AppError('EXPORT_COMMIT_CONFLICT', 'Another immutable export already owns this request. The preserved package needs review.');
    if (!prior) store.db.prepare('INSERT INTO delivery_exports VALUES(?,?,?,?,?)').run(record.id, record.projectId, record.versionId, record.requestHash, JSON.stringify(record));
    commitMusicExportUses(store,{id:record.id,projectId:record.projectId,versionId:record.versionId,planHash:verified.planHash,manifestHash:record.manifestHash,completedAt:record.createdAt,status:'SUCCEEDED',evidenceClass:record.evidenceClass,music:verified.music});
    updateExportAttempt(store, attempt, {state: 'COMMITTED', error: null});
  })(); return record;
}
async function exists(file: string) {try {await access(file); return true;} catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error;}}

/** Run once before workers start. Never remove files or publish unrenamed staging. */
export async function reconcileDeliveryExports(service: DeliveryService, projectId?: string) {
  if (hasActivePackage(service.store.root)) throw new AppError('EXPORT_RECOVERY_BUSY', 'Wait for this application-owned export to stop before reconciling attempts.', 409);
  const results: Array<{attemptId: string; status: ExportAttempt['state']; exportId?: string; error?: string}> = [];
  for (const attempt of exportAttempts(service.store, projectId).filter(a => ['BUILDING', 'PREPARED'].includes(a.state))) {
    try {
      validate(attempt); const finalPath = path.join(service.store.root, attempt.finalRelativePath);
      if (!await exists(finalPath)) {updateExportAttempt(service.store, attempt, {state: 'ABORTED', error: 'INTERRUPTED_BEFORE_ATOMIC_PUBLICATION'}); results.push({attemptId: attempt.id, status: 'ABORTED', error: 'INTERRUPTED_BEFORE_ATOMIC_PUBLICATION'}); continue;}
      if (attempt.state !== 'PREPARED' || !attempt.record) throw new AppError('EXPORT_JOURNAL_CORRUPT', 'A published directory lacks a prepared immutable record.');
      await contained(path.join(service.store.root, 'exports'), finalPath); const verified=await verifyExportRecord(service, attempt.record); commitExportAttempt(service.store, attempt, verified);
      service.store.audit('LOCAL_EXPORT_RECOVERED', {id: attempt.id, projectId: attempt.projectId, manifestHash: attempt.record.manifestHash}); results.push({attemptId: attempt.id, status: 'COMMITTED', exportId: attempt.id});
    } catch (error) {
      const code = error instanceof AppError ? error.code : 'EXPORT_RECOVERY_FAILED';
      // Even a malformed journal gets an explicit unresolved state; no file is removed.
      const failed = {...attempt, state: 'NEEDS_REVIEW' as const, error: code, updatedAt: now()}; service.store.db.prepare('UPDATE delivery_export_attempts SET json=? WHERE id=?').run(JSON.stringify(failed), attempt.id);
      service.store.audit('LOCAL_EXPORT_RECOVERY_BLOCKED', {attemptId: attempt.id, code}); results.push({attemptId: attempt.id, status: 'NEEDS_REVIEW', error: code});
    }
  }
  // Older completed packages, or restored catalogs, may lack the derived use row.
  // Re-read their sealed historical manifests; today's rights state is not replayed.
  const records = projectId ? service.listExports(projectId) : service.store.projects().flatMap(project=>service.listExports(project.id));
  for(const record of records)try{const verified=await verifyExportRecord(service,record),value=await recordMusicExport(service.store,record.id,async()=>({id:record.id,projectId:record.projectId,versionId:record.versionId,planHash:verified.planHash,manifestHash:record.manifestHash,completedAt:record.createdAt,status:'SUCCEEDED',evidenceClass:record.evidenceClass,music:verified.music}));if(value.recorded){service.store.audit('MUSIC_EXPORT_HISTORY_RECOVERED',{exportId:record.id,recorded:value.recorded});if(!results.some(result=>result.exportId===record.id))results.push({attemptId:record.id,status:'COMMITTED',exportId:record.id});}}catch(error){const code=error instanceof AppError?error.code:'EXPORT_RECOVERY_FAILED';service.store.audit('MUSIC_EXPORT_HISTORY_BLOCKED',{exportId:record.id,code});if(!results.some(result=>result.exportId===record.id))results.push({attemptId:record.id,status:'NEEDS_REVIEW',exportId:record.id,error:code});}
  return results;
}
