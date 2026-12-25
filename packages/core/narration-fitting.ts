import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {Store,hashJson,now} from './store.js';
import {AppError} from './contracts.js';
import {hashFile,contained} from './media.js';
import {join} from 'node:path';
import {assertVersionTrustCurrent,getVersionCompileContext} from './trust.js';
import {assertProductionRightsCurrent} from './production.js';
import {ApprovalStore} from '../approvals/store.js';
import {productionForVersion} from '../director/records.js';
import {fitNarration,type NarrationFit} from '../timeline/fit-narration.js';
import {TimelineError} from '../timeline/compile.js';
import type {SpeechOutput} from '../../apps/server/speech.js';
import type {TtsOutput} from '../../apps/server/tts.js';

/** Measured narration from either route: ElevenLabs speech (with measured captions) or generic TTS (ffprobe-measured audio, captions APPROXIMATE_UNAVAILABLE). */
type MeasuredNarration=SpeechOutput|TtsOutput;
const isSpeech=(output:MeasuredNarration):output is SpeechOutput=>'captionTrack' in output;
const spokenText=(output:MeasuredNarration)=>isSpeech(output)?output.captionTrack.originalText:output.text??null;

const uuid=z.string().uuid(),hash=z.string().regex(/^[a-f0-9]{64}$/);
function propose(...args:Parameters<typeof fitNarration>){try{return fitNarration(...args);}catch(error){if(error instanceof TimelineError)throw new AppError(error.code,error.message,409);throw error;}}
export const PrepareNarrationFit=z.object({versionId:uuid,planHash:hash,outputId:uuid}).strict();
export const AcceptNarrationFit=z.object({proposalId:uuid,proposalHash:hash,expectedLatestVersionId:uuid,confirmedFrozenFrameContext:z.literal(true)}).strict();
export const ReuseFittedNarration=z.object({proposalId:uuid,proposalHash:hash,versionId:uuid,action:z.literal('REUSE_RETAINED_AUDIO_WITHOUT_GENERATION')}).strict();
export interface NarrationFitProposal {
  id:string;projectId:string;baseVersionId:string;basePlanHash:string;baseProductionHash:string;outputId:string;outputHash:string;
  fit:NarrationFit;contextHash:string;sourceHash:string;createdAt:string;actorKind:'OWNER'|'TEST';hash:string;
  accepted?:{versionId:string;planHash:string;productionHash:string;acceptedAt:string;confirmedFrozenFrameContext:true};
}
export function fitProposalHash(value:Omit<NarrationFitProposal,'hash'>|NarrationFitProposal){const {accepted:_accepted,...rest}=value;const {hash:_hash,...input}=rest as NarrationFitProposal;return hashJson(input);}
export function migrateNarrationFitting(store:Store){store.db.transaction(()=>{store.db.exec('CREATE TABLE IF NOT EXISTS speech_fit_proposals(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),base_version_id TEXT NOT NULL REFERENCES versions(id),json TEXT NOT NULL)');store.db.prepare('INSERT OR IGNORE INTO schema_migrations VALUES(28,?)').run(now());})();}

/** Local revision workflow; no key loading, transport, permits or provider calls. */
export class NarrationFittingService {
  constructor(readonly store:Store){migrateNarrationFitting(store);}
  state(projectId:string){this.store.project(projectId);return this.store.db.prepare('SELECT json FROM speech_fit_proposals WHERE project_id=? ORDER BY rowid DESC LIMIT 100').all(projectId).map(row=>JSON.parse(String(row.json)) as NarrationFitProposal);}
  private proposal(projectId:string,id:string){const result=this.state(projectId).find(item=>item.id===id);if(!result||fitProposalHash(result)!==result.hash)throw new AppError('NARRATION_FIT_PROPOSAL_CHANGED','Select the exact retained timing proposal.',409);return result;}
  private outputs(projectId:string):MeasuredNarration[]{const has=(name:string)=>!!this.store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name),read=(name:string)=>has(name)?this.store.db.prepare(`SELECT json FROM ${name} WHERE project_id=? ORDER BY rowid`).all(projectId).map(row=>JSON.parse(String(row.json)) as MeasuredNarration):[];return [...read('speech_outputs'),...read('tts_outputs')];}
  private durationLimit(projectId:string,versionId:string){
    let cursor=versionId;const seen=new Set<string>();
    for(let depth=0;depth<32;depth++){if(seen.has(cursor))throw new AppError('NARRATION_FIT_PROVENANCE_INVALID','Timing lineage contains a cycle.',409);seen.add(cursor);
      const native=this.store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='director_runs'").get()?this.store.db.prepare("SELECT json FROM director_runs WHERE project_id=? AND json_extract(json,'$.versionId')=? AND json_extract(json,'$.status')='VALIDATED'").get(projectId,cursor):undefined;
      if(native){const value=JSON.parse(String(native.json)),limits=[value.context?.acceptedProposal?.durationRangeUs?.max,value.context?.semanticShort?.durationLimitUs].filter((v:unknown):v is number=>Number.isSafeInteger(v)&&Number(v)>0);return Math.min(1_800_000_000,...limits);}
      const row=this.store.db.prepare('SELECT json FROM trust_versions WHERE project_id=? AND version_id=?').get(projectId,cursor),snapshot=row?JSON.parse(String(row.json)):null;if(!snapshot?.fitFrom&&!snapshot?.restoredFrom)return 1_800_000_000;cursor=String(snapshot.restoredFrom??snapshot.fitFrom);
    }throw new AppError('NARRATION_FIT_PROVENANCE_INVALID','Timing lineage exceeds its bound.',409);
  }
  private async verifyOutput(output:MeasuredNarration){
    if(!isSpeech(output)){const audio=this.store.asset(output.audioId);if(audio.sha256!==output.audioSha256||await hashFile(await contained(join(this.store.root,'assets'),audio.path))!==audio.sha256)throw new AppError('NARRATION_AUDIO_CHANGED','Retained immutable narration bytes changed.',409);return;}
    const raw=this.store.asset(output.rawAudioId),audio=this.store.asset(output.audioId);
    if(raw.sha256!==output.captionTrack.audioSha256||audio.sha256!==output.audioSha256||output.captionTrack.provenance.audioSha256!==raw.sha256||Math.abs(output.captionTrack.audioDurationUs-output.durationUs)>30_000||output.analysis.durationUs!==output.durationUs)throw new AppError('NARRATION_AUDIO_CHANGED','Retained waveform and measured alignment no longer agree.',409);
    for(const asset of [raw,audio])if(await hashFile(await contained(join(this.store.root,'assets'),asset.path))!==asset.sha256)throw new AppError('NARRATION_AUDIO_CHANGED','Retained immutable narration bytes changed.',409);
  }
  async prepare(projectId:string,input:unknown){
    const body=PrepareNarrationFit.parse(input),base=this.store.version(projectId,body.versionId),approvals=new ApprovalStore(this.store);approvals.currentVersion(projectId,base.id,body.planHash);approvals.require(projectId,base.id,'PLAN');assertVersionTrustCurrent(this.store,projectId,base.id);assertProductionRightsCurrent(this.store,projectId,base.id);
    const production=productionForVersion(this.store,projectId,base.id),output=this.outputs(projectId).find(item=>item.id===body.outputId&&item.versionId===base.id);
    if(!production||!output||output.productionHash!==hashJson(production)||!production.segments.some(s=>s.id===output.segmentId&&s.text===spokenText(output)))throw new AppError('NARRATION_FIT_SOURCE_REQUIRED','Choose exact retained measured speech for this approved version.',409);
    await this.verifyOutput(output);
    const context=getVersionCompileContext(this.store,projectId,base.id),fit=propose(base.plan,this.store.sources(projectId),production,output.segmentId,output.durationUs,context);
    if(fit.afterDurationUs>this.durationLimit(projectId,base.id))throw new AppError('NARRATION_FIT_DURATION_LIMIT','The additional hold exceeds the accepted story/short duration. Request a Director revision; retained audio will not be clipped.',409);
    const value:Omit<NarrationFitProposal,'hash'>={id:randomUUID(),projectId,baseVersionId:base.id,basePlanHash:base.hash,baseProductionHash:hashJson(production),outputId:output.id,outputHash:hashJson(output),fit,contextHash:hashJson(context),sourceHash:hashJson(this.store.sources(projectId)),createdAt:now(),actorKind:approvals.actor(projectId)};
    const record:NarrationFitProposal={...value,hash:fitProposalHash(value)};this.store.db.prepare('INSERT INTO speech_fit_proposals VALUES(?,?,?,?)').run(record.id,projectId,base.id,JSON.stringify(record));this.store.audit('NARRATION_FIT_PROPOSED',{projectId,proposalId:record.id,baseVersionId:base.id,sourceOutputId:output.id,addedFrames:fit.insertion.frames,generationRequests:0});return record;
  }
  private current(proposal:NarrationFitProposal){const base=this.store.version(proposal.projectId,proposal.baseVersionId),production=productionForVersion(this.store,proposal.projectId,base.id),output=this.outputs(proposal.projectId).find(o=>o.id===proposal.outputId);assertVersionTrustCurrent(this.store,proposal.projectId,base.id);assertProductionRightsCurrent(this.store,proposal.projectId,base.id);if(base.hash!==proposal.basePlanHash||!production||hashJson(production)!==proposal.baseProductionHash||!output||hashJson(output)!==proposal.outputHash||hashJson(getVersionCompileContext(this.store,proposal.projectId,base.id))!==proposal.contextHash||hashJson(this.store.sources(proposal.projectId))!==proposal.sourceHash)throw new AppError('NARRATION_FIT_STALE','The source, measured speech, production or trust context changed. Prepare a new fitting proposal.',409);return {base,production,output};}
  async accept(projectId:string,input:unknown){
    const body=AcceptNarrationFit.parse(input),proposal=this.proposal(projectId,body.proposalId);if(proposal.hash!==body.proposalHash)throw new AppError('NARRATION_FIT_PROPOSAL_CHANGED','Review the exact timing proposal.',409);
    if(proposal.accepted)return {proposal,version:this.store.version(projectId,proposal.accepted.versionId),generationRequests:0};
    const {base,production,output}=this.current(proposal);await this.verifyOutput(output);new ApprovalStore(this.store).currentVersion(projectId,base.id,base.hash,body.expectedLatestVersionId);if(proposal.fit.afterDurationUs>this.durationLimit(projectId,base.id))throw new AppError('NARRATION_FIT_DURATION_LIMIT','The timing revision exceeds the accepted duration limit.',409);
    const recomputed=propose(base.plan,this.store.sources(projectId),production,output.segmentId,output.durationUs,getVersionCompileContext(this.store,projectId,base.id));if(hashJson(recomputed)!==hashJson(proposal.fit))throw new AppError('NARRATION_FIT_PROPOSAL_CHANGED','The fitting compiler no longer reproduces this proposal.',409);
    return this.store.db.transaction(()=>{this.current(proposal);new ApprovalStore(this.store).currentVersion(projectId,base.id,base.hash,body.expectedLatestVersionId);const version=this.store.addVersion(projectId,proposal.fit.plan,{parentVersionId:base.id});const prior=this.store.db.prepare('SELECT json FROM trust_versions WHERE project_id=? AND version_id=?').get(projectId,base.id);if(!prior)throw new AppError('NARRATION_FIT_PROVENANCE_REQUIRED','The approved narration source has no immutable trust snapshot.',409);const snapshot=JSON.parse(String(prior.json)),productionHash=hashJson(proposal.fit.production);delete snapshot.restoredFrom;this.store.db.prepare('INSERT INTO trust_versions VALUES(?,?,?)').run(version.id,projectId,JSON.stringify({...snapshot,planHash:version.hash,productionHash,origin:'MEASURED_NARRATION_FIT',fitProposalId:proposal.id,fitFrom:base.id,createdAt:now()}));const saved:NarrationFitProposal={...proposal,accepted:{versionId:version.id,planHash:version.hash,productionHash,acceptedAt:now(),confirmedFrozenFrameContext:true}};this.store.db.prepare('UPDATE speech_fit_proposals SET json=? WHERE id=?').run(JSON.stringify(saved),proposal.id);this.store.updateProject(projectId,{state:'DRAFT',latestPreviewId:null});this.store.audit('NARRATION_FIT_DRAFT_CREATED',{projectId,proposalId:proposal.id,baseVersionId:base.id,versionId:version.id,actorKind:proposal.actorKind,planApprovalGranted:false,contentApprovalGranted:false,generationRequests:0});return {proposal:saved,version,generationRequests:0};})();
  }
  async reuse(projectId:string,input:unknown){
    const body=ReuseFittedNarration.parse(input),proposal=this.proposal(projectId,body.proposalId);if(proposal.hash!==body.proposalHash||proposal.accepted?.versionId!==body.versionId)throw new AppError('NARRATION_FIT_PROPOSAL_CHANGED','Choose the exact accepted fitting revision.',409);
    this.current(proposal);assertVersionTrustCurrent(this.store,projectId,body.versionId);assertProductionRightsCurrent(this.store,projectId,body.versionId);new ApprovalStore(this.store).require(projectId,body.versionId,'PLAN');
    const outputs=this.outputs(projectId),copies:MeasuredNarration[]=[],unfittedSegmentIds:string[]=[];
    for(const segment of proposal.fit.production.segments){const original=outputs.find(o=>o.versionId===proposal.baseVersionId&&o.productionHash===proposal.baseProductionHash&&o.segmentId===segment.id);if(!original)continue;if(spokenText(original)!==segment.text)throw new AppError('NARRATION_TEXT_CHANGED','Retained speech text does not match the revised immutable segment.',409);if(original.durationUs>segment.outputEndUs-segment.outputStartUs){unfittedSegmentIds.push(segment.id);continue;}await this.verifyOutput(original);const prior=outputs.find(o=>o.versionId===body.versionId&&o.segmentId===segment.id);if(prior){if(prior.audioSha256!==original.audioSha256||prior.requestHash!==original.requestHash)throw new AppError('NARRATION_REUSE_CONFLICT','This revision already holds different speech.',409);copies.push(prior);continue;}
      const moved={id:randomUUID(),versionId:body.versionId,productionHash:proposal.accepted.productionHash,outputStartUs:segment.outputStartUs,outputEndUs:segment.outputEndUs,createdAt:now(),timingStatus:'FIT' as const,reusedFromOutputId:original.id};copies.push(isSpeech(original)?{...original,...moved,source:'CACHE',shapingReviewed:false,listeningStatus:'PENDING'}:{...original,...moved,source:'REUSED'});
    }
    this.store.db.transaction(()=>{this.current(proposal);new ApprovalStore(this.store).require(projectId,body.versionId,'PLAN');for(const output of copies)if(!outputs.some(o=>o.id===output.id))this.store.db.prepare(`INSERT INTO ${isSpeech(output)?'speech_outputs':'tts_outputs'} VALUES(?,?,?,?,?)`).run(output.id,projectId,body.versionId,output.segmentId,JSON.stringify(output));this.store.audit('FITTED_NARRATION_REUSED',{projectId,versionId:body.versionId,proposalId:proposal.id,outputIds:copies.map(o=>o.id),generationRequests:0,newCreditsReserved:0,reviewsRequired:true});})();
    return {outputs:copies,unfittedSegmentIds,generationRequests:0,newCreditsReserved:0,reviewsRequired:true};
  }
}
