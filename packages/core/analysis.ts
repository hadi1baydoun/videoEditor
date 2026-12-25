import { copyFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store, now } from './store.js';
import { AppError } from './contracts.js';
import { contained, tools, commitFile } from './media.js';
import { analyzeLocalCandidates, cleanupEvidenceFolder, createMediaRunner, extractEvidence } from '../understanding/extract.js';
import { overviewSamples, type EvidenceManifest, type Candidate } from '../understanding/logic.js';
import {inspectEvidenceSource} from '../understanding/native-frames.js';

export interface LocalAnalysis {
  id: string; sourceId: string; status: 'LOCAL_ONLY'; createdAt: string;
  manifest: EvidenceManifest;
  candidates: { candidates: Candidate[]; semanticUnderstanding: false };
  images: {id: string; kind: string; assetId: string; sourceTimeUs: number | null; width: number; height: number}[];
}

function attempts(store: Store) {
  store.db.exec('CREATE TABLE IF NOT EXISTS analysis_attempts(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,source_id TEXT NOT NULL,state TEXT NOT NULL,folder_id TEXT,asset_ids TEXT NOT NULL,updated_at TEXT NOT NULL)');
  store.db.prepare('INSERT OR IGNORE INTO schema_migrations VALUES(7,?)').run(now());
}

/** Called before starting workers; never deletes content-addressed originals or derivatives. */
export async function recoverAnalysisAttempts(store: Store) {
  attempts(store);
  const rows=store.db.prepare("SELECT id,folder_id FROM analysis_attempts WHERE state IN ('RUNNING','CLEANUP_REQUIRED') LIMIT 100").all() as {id:string;folder_id:string|null}[];
  for(const row of rows) {
    try { if(row.folder_id) await cleanupEvidenceFolder(store.root,row.folder_id); store.db.prepare("UPDATE analysis_attempts SET state='INTERRUPTED',updated_at=? WHERE id=?").run(now(),row.id); }
    catch { store.db.prepare("UPDATE analysis_attempts SET state='CLEANUP_REQUIRED',updated_at=? WHERE id=?").run(now(),row.id); store.audit('ANALYSIS_CLEANUP_REQUIRED',{attemptId:row.id}); }
  }
}

export async function analyzeSource(store: Store, projectId: string, sourceId: string, signal?: AbortSignal, onStage?: (stage: string) => void) {
  const source = store.sources(projectId).find(item => item.id === sourceId);
  if (!source) throw new AppError('MISSING_SOURCE', 'Choose an imported source from this project.');
  const existing = store.analyses(projectId).find(item => item.sourceId === sourceId && item.manifest.source.timing?.basis === 'NATIVE_DECODED_FRAME_INVENTORY');
  if (existing) return existing;
  const original = store.asset(sourceId);
  const path = await contained(join(store.root, 'assets'), original.path);
  onStage?.('Reading source timing and stream information');
  const executables = await tools('evidence');
  const runner = createMediaRunner(executables, Math.min(30 * 60_000, Math.max(120_000, source.durationUs / 1e6 * 3000)));
  const nativeSource=await inspectEvidenceSource({managedRoot:store.root,source:{id:sourceId,sha256:original.sha256,path,evidenceClass:store.project(projectId).evidenceClass},executables,runner,signal,expected:{durationUs:source.durationUs,width:source.width,height:source.height,firstPts:source.normalization?.manifest.source.firstPts,timebase:source.normalization?.manifest.source.timebase}});
  const description=nativeSource.source;
  attempts(store);
  const attemptId=randomUUID(); let folderId:string|null=null; let staging:string|null=null; let success=false;
  const retainedAssets:string[]=[];
  store.db.prepare('INSERT INTO analysis_attempts VALUES(?,?,?,?,?,?,?)').run(attemptId,projectId,sourceId,'RUNNING',null,'[]',now());
  try {
  onStage?.('Finding local scene, stillness and audio candidates');
  const detected = await analyzeLocalCandidates({managedRoot: store.root, source: description, executables, signal, runner});
  onStage?.('Extracting local frames and contact sheets');
  const extracted = await extractEvidence({
    managedRoot: store.root, source: description, nativeSource, executables, signal, runner,
    privacy: {id: `local-${original.sha256}`, version: 1, sourceSha256: original.sha256,
      actorKind: 'LOCAL_SYSTEM', approvalId: null, masks: [], reviewRequired: true},
    mode: 'LOCAL_PREVIEW', requests: overviewSamples(description.durationUs, 12),
    onDirectory: id=>{folderId=id;store.db.prepare('UPDATE analysis_attempts SET folder_id=?,updated_at=? WHERE id=?').run(id,now(),attemptId);},
  });
  const images: LocalAnalysis['images'] = [];
  for (const image of extracted.manifest.artifacts) {
    if (signal?.aborted) throw new AppError('CANCELLED', 'Local evidence extraction cancelled.');
    staging = join(store.root, 'staging', `${randomUUID()}.png`);
    await contained(store.root, join(store.root, 'staging'));
    await copyFile(extracted.artifactPaths[image.id], staging);
    const asset = await commitFile(store, staging, 'image/png', {kind: 'local-evidence', sourceId, artifactId: image.id, privacyApproval: 'PENDING'});
    staging=null;retainedAssets.push(asset.id);
    store.db.prepare('UPDATE analysis_attempts SET asset_ids=?,updated_at=? WHERE id=?').run(JSON.stringify(retainedAssets),now(),attemptId);
    if (asset.sha256 !== image.sha256) throw new AppError('EVIDENCE_HASH_MISMATCH', 'The extracted image failed its integrity check.');
    images.push({id: image.id, kind: image.kind, assetId: asset.id, sourceTimeUs: image.sourceTimeUs, width: image.width, height: image.height});
    onStage?.(`Stored local evidence image ${images.length} of ${extracted.manifest.artifacts.length}`);
  }
  if(signal?.aborted)throw new AppError('CANCELLED','Local evidence extraction cancelled.');
  const result: LocalAnalysis = {
    id: extracted.manifest.id, sourceId, status: 'LOCAL_ONLY', createdAt: now(),
    manifest: extracted.manifest, candidates: {candidates: detected.candidates, semanticUnderstanding: false}, images,
  };
  // Legacy local samples used arbitrary seeks/container duration. Preserve their
  // immutable image assets, but replace the current local analysis atomically.
  const prior=store.analyses(projectId).find(item=>item.sourceId===sourceId);
  if(prior){store.db.prepare('UPDATE analyses SET id=?,json=? WHERE project_id=? AND source_id=?').run(result.id,JSON.stringify(result),projectId,sourceId);store.audit('LOCAL_ANALYSIS_TIMING_REBUILT',{projectId,sourceId,priorAnalysisId:prior.id,analysisId:result.id});}
  else store.addAnalysis(projectId, result);
  store.audit('LOCAL_ANALYSIS_COMPLETE', {projectId, sourceId, analysisId: result.id, imageCount: images.length, externalDelivery: false});
  success=true;
  return result;
  } finally {
    let cleanupRequired=false;
    try {if(staging){await contained(join(store.root,'staging'),staging);await rm(staging);}}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')cleanupRequired=true;}
    try {if(folderId)await cleanupEvidenceFolder(store.root,folderId);}catch{cleanupRequired=true;}
    store.db.prepare('UPDATE analysis_attempts SET state=?,updated_at=? WHERE id=?').run(cleanupRequired?'CLEANUP_REQUIRED':success?'COMPLETED':signal?.aborted?'CANCELLED':'FAILED',now(),attemptId);
    if(cleanupRequired)store.audit('ANALYSIS_CLEANUP_REQUIRED',{attemptId});
  }
}
