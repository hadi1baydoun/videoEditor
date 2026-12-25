import {compileSceneInserts,type SceneVersion} from '../scenes/timeline.js';
import {z} from 'zod';
import {Store,hashJson} from '../core/store.js';
import {AppError,editPlan} from '../core/contracts.js';
import {ProductionSchema,type Production,type MusicCue} from './schemas.js';
import {fitNarration} from '../timeline/fit-narration.js';
import type {NarrationFitProposal} from '../core/narration-fitting.js';

export interface TrustedNarration {voiceId:string|null;segments:{id:string;text:string;claimIds:string[];outputStartUs:number;outputEndUs:number}[];musicCandidateId:string|null;musicCues?:MusicCue[];proposalHash:string}
/** Unique licensed tracks a production plays: sectional cue tracks in first-use order, else the single whole-video bed. Every one needs current rights. */
export const productionMusicTrackIds=(production:{musicCandidateId:string|null;musicCues?:{musicCandidateId:string}[]}):string[]=>production.musicCues?.length?[...new Set(production.musicCues.map(c=>c.musicCandidateId))]:production.musicCandidateId?[production.musicCandidateId]:[];
/** Absent when empty so productions recorded before sectional cues keep their exact hash. */
const cues=(value:{musicCues?:MusicCue[]})=>value.musicCues?.length?{musicCues:structuredClone(value.musicCues)}:{};
const trusted=(production:Production):TrustedNarration=>({voiceId:production.voiceId,segments:structuredClone(production.segments),musicCandidateId:production.musicCandidateId,...cues(production),proposalHash:hashJson(production)});
/** ADR-031: a version the owner edited on the timeline; narration keeps its parent's exact lines (only timing changes), music its licensed tracks. */
/** baseVersionId null: a draft cut by hand from the recordings (music only, never narration). */
export interface OwnerEditRecord {/** Narration lines written by the owner (or the chat on the owner's order): creative text, no claims. */ownerLines?:string[];baseVersionId:string|null;baseHash:string|null;planHash:string;production:Production|null;productionHash:string|null;notes:string[];createdAt:string}
export const ownerEditHash=(r:OwnerEditRecord)=>hashJson({baseVersionId:r.baseVersionId,baseHash:r.baseHash,planHash:r.planHash,productionHash:r.productionHash});
function sameScript(parent:TrustedNarration|null,next:Production,ownerVoice=false){
 if(!parent)return next.segments.length===0&&(next.voiceId===null||ownerVoice);
 if(next.segments.length&&next.voiceId!==parent.voiceId)return false;
 const lines=new Map(parent.segments.map(l=>[l.id,l]));
 const linesOk=next.segments.every(l=>{const p=lines.get(l.id);return !!p&&p.text===l.text&&JSON.stringify(p.claimIds)===JSON.stringify(l.claimIds)&&p.outputEndUs-p.outputStartUs===l.outputEndUs-l.outputStartUs;});
 const parentCues=new Map((parent.musicCues??[]).map(c=>[c.id,c]));
 const cuesOk=(next.musicCues??[]).every(c=>{const p=parentCues.get(c.id);return !p||p.musicCandidateId===c.musicCandidateId;});// owner cues may be new; timing, volume and fades are the owner's
 return linesOk&&cuesOk;
}
/** Backend-only native lineage, exact restores and explicitly reviewed local timing revisions. */
export function trustedNarrationForVersion(store:Store,projectId:string,versionId:string):TrustedNarration|null{
 z.string().uuid().parse(projectId);z.string().uuid().parse(versionId);
 const has=(name:string)=>Boolean(store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name));
 const seen=new Set<string>();
 const resolve=(id:string):TrustedNarration|null=>{
  if(seen.has(id))throw new AppError('NARRATION_RESTORE_CYCLE','Narration provenance contains a cycle.',409);if(seen.size>=32)throw new AppError('NARRATION_RESTORE_LIMIT','Narration provenance exceeds its bounded chain.',409);seen.add(id);
  const version=store.version(projectId,id),row=has('trust_versions')?store.db.prepare('SELECT json FROM trust_versions WHERE project_id=? AND version_id=?').get(projectId,id):undefined,snapshot=row?JSON.parse(String(row.json)):null;
  if(snapshot?.ownerEditHash){
   // ADR-031 owner timeline edit: the parent's exact script lines (same ids, text, claims and spoken length), only re-timed.
   const saved=has('owner_edits')?store.db.prepare('SELECT json FROM owner_edits WHERE project_id=? AND version_id=?').get(projectId,id):undefined;
   if(!saved)throw new AppError('OWNER_EDIT_PROVENANCE','The edited version lost its edit record.',409);
   const record=JSON.parse(String(saved.json)) as OwnerEditRecord,base=record.baseVersionId?store.version(projectId,record.baseVersionId):null;
   if(ownerEditHash(record)!==snapshot.ownerEditHash||record.planHash!==version.hash||snapshot.planHash!==version.hash||(base?base.hash!==record.baseHash:record.baseHash!==null)||record.productionHash!==snapshot.productionHash)throw new AppError('OWNER_EDIT_PROVENANCE','The edited version or its base changed.',409);
   if(!record.production)return null;
   const production=ProductionSchema.parse(record.production);
   if(hashJson(production)!==record.productionHash)throw new AppError('OWNER_EDIT_PROVENANCE','The edited production changed.',409);
   // Music added by the owner is checked for current rights when it is mixed; narration only ever comes from the Director.
   const own=new Set(record.ownerLines??[]),ownerLine=(l:{id:string;claimIds:string[]})=>own.has(l.id)&&l.claimIds.length===0;
   if(!record.baseVersionId){if(!production.segments.every(ownerLine))throw new AppError('OWNER_EDIT_PROVENANCE','A hand-made draft carries only the owner\'s own narration lines.',409);return trusted(production);}
   const parent=resolve(record.baseVersionId);
   if(!sameScript(parent,{...production,segments:production.segments.filter(l=>!ownerLine(l))},production.segments.some(ownerLine)))throw new AppError('OWNER_EDIT_PROVENANCE','Edited narration must keep the exact validated script lines.',409);
   return trusted(production);
  }
  if(snapshot?.fitProposalId&&!snapshot?.restoredFrom){
   const saved=has('speech_fit_proposals')?store.db.prepare('SELECT json FROM speech_fit_proposals WHERE project_id=? AND id=?').get(projectId,snapshot.fitProposalId):undefined,fit=saved?JSON.parse(String(saved.json)) as NarrationFitProposal:null;
   if(!fit||!fit.accepted||fit.accepted.versionId!==id||fit.accepted.planHash!==version.hash||fit.accepted.confirmedFrozenFrameContext!==true||fit.actorKind!==(store.project(projectId).evidenceClass==='TEST_FIXTURE'?'TEST':'OWNER'))throw new AppError('NARRATION_FIT_PROVENANCE_INVALID','Fitted narration needs its exact confirmed timing proposal.',409);
   const {hash,accepted,...payload}=fit;if(hashJson(payload)!==hash||snapshot.planHash!==version.hash||snapshot.productionHash!==accepted.productionHash||snapshot.fitFrom!==fit.baseVersionId)throw new AppError('NARRATION_FIT_PROVENANCE_INVALID','Fitted narration proposal or trust snapshot changed.',409);
   const base=store.version(projectId,fit.baseVersionId),prior=resolve(fit.baseVersionId);if(!prior||base.hash!==fit.basePlanHash||prior.proposalHash!==fit.baseProductionHash)throw new AppError('NARRATION_FIT_PROVENANCE_INVALID','The timing revision lost its original native script lineage.',409);
   const production:Production={narrationMode:prior.voiceId===null?'NO_NARRATION':'NARRATED',voiceId:prior.voiceId,segments:prior.segments,musicCandidateId:prior.musicCandidateId,...cues(prior)};
   const recomputed=fitNarration(base.plan,store.sources(projectId),production,fit.fit.segmentId,fit.fit.measuredDurationUs,snapshot.context??{});
   if(hashJson(recomputed)!==hashJson(fit.fit)||hashJson(editPlan.parse(recomputed.plan))!==version.hash||hashJson(recomputed.production)!==accepted.productionHash)throw new AppError('NARRATION_FIT_PROVENANCE_INVALID','The explicit timing revision no longer reproduces its exact plan and unchanged script.',409);
   return trusted(ProductionSchema.parse(recomputed.production));
  }
  if(snapshot?.sceneContentHash&&has('scene_versions')){
   const saved=store.db.prepare('SELECT json FROM scene_versions WHERE project_id=? AND version_id=?').get(projectId,id);
   if(!saved)throw new AppError('SCENE_NARRATION_PROVENANCE','Created-scene narration lineage is missing.',409);
   const record=JSON.parse(String(saved.json)) as SceneVersion,base=store.version(projectId,record.baseVersionId),parent=resolve(record.baseVersionId);
   if(record.contentHash!==snapshot.sceneContentHash||hashJson({baseVersionId:record.baseVersionId,baseHash:base.hash,inserts:record.inserts})!==record.contentHash)throw new AppError('SCENE_NARRATION_PROVENANCE','Created-scene content changed.',409);
   for(const insert of record.inserts)if(store.asset(insert.assetId).sha256!==insert.assetSha256)throw new AppError('SCENE_ASSET_CHANGED','An inserted asset changed.',409);
   const production:Production|null=parent?{narrationMode:parent.voiceId===null?'NO_NARRATION':'NARRATED',voiceId:parent.voiceId,segments:parent.segments,musicCandidateId:parent.musicCandidateId,...cues(parent)}:null;
   const recomputed=compileSceneInserts(store,projectId,base.plan,production,record.inserts,snapshot.context??{});
   if(hashJson(editPlan.parse(recomputed.timeline))!==version.hash||(recomputed.production?hashJson(recomputed.production):null)!==record.productionHash||record.productionHash!==snapshot.productionHash)throw new AppError('SCENE_NARRATION_PROVENANCE','The created-scene timeline or narration cannot be reproduced.',409);
   return recomputed.production?trusted(ProductionSchema.parse(recomputed.production)):null;
  }
  const native=has('director_runs')?store.db.prepare("SELECT json FROM director_runs WHERE project_id=? AND json_extract(json,'$.versionId')=? AND json_extract(json,'$.status')='VALIDATED'").get(projectId,id):undefined;
  if(native){const record=JSON.parse(String(native.json));if(!record.production)return null;const production=ProductionSchema.parse(record.production),proposalHash=hashJson(production);if(record.productionHash!==proposalHash||record.result?.status!=='VALIDATED'||record.result?.mediaSent!==true||!record.result?.completion?.submission||hashJson(editPlan.parse(record.result.validation.corePlan))!==version.hash||!snapshot||snapshot.productionHash!==proposalHash||snapshot.planHash!==version.hash)throw new AppError('NARRATION_PROVENANCE_INVALID','Narration is not bound to the exact validated native version.',409);return trusted(production);}
  if(snapshot?.restoredFrom){const parent=z.string().uuid().parse(snapshot.restoredFrom);if(store.version(projectId,parent).hash!==version.hash)throw new AppError('NARRATION_RESTORE_CHANGED','Restored narration requires the identical immutable plan.',409);const restored=resolve(parent);if(restored&&(snapshot.productionHash!==restored.proposalHash||snapshot.planHash!==version.hash))throw new AppError('NARRATION_PROVENANCE_INVALID','Restored narration does not bind the exact script and plan.',409);return restored;}
  return null;
 };
 return resolve(versionId);
}
export function productionForVersion(store:Store,projectId:string,versionId:string):Production|null{const narration=trustedNarrationForVersion(store,projectId,versionId);return narration?{narrationMode:narration.voiceId===null?'NO_NARRATION':'NARRATED',voiceId:narration.voiceId,segments:narration.segments,musicCandidateId:narration.musicCandidateId,...cues(narration)}:null;}
