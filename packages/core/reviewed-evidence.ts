import {recordChunkPackage} from '../understanding/chunks.js';
import {randomUUID} from 'node:crypto';
import {copyFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {Store,now} from './store.js';
import {AppError} from './contracts.js';
import {contained,hashFile,tools,commitFile} from './media.js';
import {TrustStore,EvidenceRequest,type ReviewedPackage} from './trust.js';
import {extractEvidence,cleanupEvidenceFolder,createMediaRunner} from '../understanding/extract.js';
import {overviewSamples} from '../understanding/logic.js';
import {inspectEvidenceSource} from '../understanding/native-frames.js';

export async function buildReviewedEvidence(store:Store,projectId:string,input:unknown,signal?:AbortSignal,onStage?:(stage:string)=>void){
  const body=EvidenceRequest.parse(input),trust=new TrustStore(store),policy=trust.requireCurrentPolicy(projectId,body.policyId),source=store.sources(projectId).find(s=>s.id===policy.sourceId)!;
  const asset=store.asset(source.id),path=await contained(join(store.root,'assets'),asset.path);if(await hashFile(path)!==source.sha256)throw new AppError('SOURCE_HASH_MISMATCH','The original source changed.');
  const native=await tools('evidence'),runner=createMediaRunner(native,Math.min(30*60_000,Math.max(120_000,source.durationUs/1e6*3000)));
  const nativeSource=await inspectEvidenceSource({managedRoot:store.root,source:{id:source.id,sha256:source.sha256,path,evidenceClass:store.project(projectId).evidenceClass},executables:native,runner,signal,expected:{durationUs:source.durationUs,width:source.width,height:source.height,firstPts:source.normalization?.manifest.source.firstPts,timebase:source.normalization?.manifest.source.timebase}});
  const description=nativeSource.source;
  const attemptId=randomUUID();let folder:string|null=null,staging:string|null=null,state='FAILED';const retained:string[]=[];
  store.db.prepare('INSERT INTO trust_extractions VALUES(?,?,?,?,?,?)').run(attemptId,projectId,null,'RUNNING','[]',now());
  try{
    onStage?.('Applying approved privacy masks before image extraction');
    const extracted=await extractEvidence({managedRoot:store.root,source:description,nativeSource,runner,executables:native,privacy:policy,mode:'APPROVED',requests:body.requests??overviewSamples(description.durationUs,12),signal,onDirectory:id=>{folder=id;store.db.prepare('UPDATE trust_extractions SET folder_id=?,updated_at=? WHERE id=?').run(id,now(),attemptId);}});
    const images:ReviewedPackage['images']=[];
    for(const artifact of extracted.manifest.artifacts){if(signal?.aborted)throw new AppError('CANCELLED','Evidence preparation cancelled.');onStage?.(`Storing sanitized image ${images.length+1} of ${extracted.manifest.artifacts.length}`);staging=join(store.root,'staging',`${randomUUID()}.png`);await contained(store.root,join(store.root,'staging'));await copyFile(extracted.artifactPaths[artifact.id],staging);const saved=await commitFile(store,staging,'image/png',{kind:'privacy-reviewed-evidence',sourceId:source.id,policyId:policy.id,policyHash:policy.hash,artifactId:artifact.id});staging=null;retained.push(saved.id);store.db.prepare('UPDATE trust_extractions SET assets_json=?,updated_at=? WHERE id=?').run(JSON.stringify(retained),now(),attemptId);if(saved.sha256!==artifact.sha256)throw new AppError('EVIDENCE_HASH_MISMATCH','The sanitized image failed its integrity check.');images.push({id:artifact.id,assetId:saved.id,kind:artifact.kind,sourceTimeUs:artifact.sourceTimeUs,width:artifact.width,height:artifact.height});}
    if(signal?.aborted)throw new AppError('CANCELLED','Evidence preparation cancelled.');
    const result=trust.savePackage({id:extracted.manifest.id,projectId,sourceId:source.id,policyId:policy.id,createdAt:now(),manifest:extracted.manifest,images});recordChunkPackage(store,projectId,body,result);state='COMPLETED';store.audit('SANITIZED_EVIDENCE_PREPARED',{projectId,packageId:result.id,policyId:policy.id,artifactCount:images.length,mediaSent:false});return result;
  }finally{
    try{if(staging){await contained(join(store.root,'staging'),staging);await rm(staging);}if(folder)await cleanupEvidenceFolder(store.root,folder);}catch{state='CLEANUP_REQUIRED';}
    store.db.prepare('UPDATE trust_extractions SET state=?,updated_at=? WHERE id=?').run(signal?.aborted&&state!=='CLEANUP_REQUIRED'?'CANCELLED':state,now(),attemptId);
  }
}
export async function recoverReviewedEvidence(store:Store){new TrustStore(store);for(const row of store.db.prepare("SELECT id,folder_id FROM trust_extractions WHERE state IN ('RUNNING','CLEANUP_REQUIRED') LIMIT 100").all()){try{if(row.folder_id)await cleanupEvidenceFolder(store.root,String(row.folder_id));store.db.prepare("UPDATE trust_extractions SET state='INTERRUPTED',updated_at=? WHERE id=?").run(now(),row.id);}catch{store.audit('EVIDENCE_CLEANUP_REQUIRED',{attemptId:row.id});}}}
