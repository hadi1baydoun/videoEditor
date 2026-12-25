import {roleAssignments} from './director.js';
import {compileTimeline} from '../../packages/timeline/compile.js';
import {MASTER_PROFILE} from '../../packages/renderer/render.js';
import {generatedSource,sceneRecords,queueScene,sceneSettings,patchScene} from '../../packages/scenes/store.js';
import {assembleSceneVersion} from '../../packages/scenes/timeline.js';
import type {FastifyInstance} from 'fastify';
import type {ExplanationCoverage} from '../../packages/timeline/edit-compiler.js';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {Store,now,hashJson} from '../../packages/core/store.js';
import {AppError} from '../../packages/core/contracts.js';
import {ensureVisualAnalysis,tools} from '../../packages/core/media.js';
import {motionSettingsSchema} from '../../packages/timeline/motion.js';
import {TrustStore,assertVersionTrustCurrent,getCompileContext} from '../../packages/core/trust.js';
import {ApprovalStore} from '../../packages/approvals/store.js';
import {QaService} from '../../packages/qa/service.js';
import {TargetPlatformSchema,ContentKindSchema} from '../../packages/director/schemas.js';
import {manifestSampleRequests,MAX_EVIDENCE_FRAMES,MAX_PLANNING_FRAMES} from '../../packages/understanding/scenes.js';
import {providerNameSchema} from '../../packages/providers/registry.js';
import {trustedNarrationForVersion,productionMusicTrackIds} from '../../packages/director/records.js';
import {prepareRecord,dispatchPrepared,readDirectorRun,MAX_V2_MUSIC_POOL,projectDirectorPolicy,setProjectReasoningEffort} from './director.js';
import {NativeAuthorityStore} from '../../packages/providers/authority.js';
import {builtinRegistry} from '../../packages/providers/registry.js';
import {listDirectorModels} from '../../packages/providers/models.js';
import {REASONING_EFFORTS,TRANSPORT_EFFORTS,nearestEffort} from '../../packages/director/transport.js';
import {readWorkspacePolicy,updateWorkspacePolicy,rememberProvider,ownerRecordingsEnabled,noMaskingEnabled,providerRemembered,OWNER_RECORDINGS_STATEMENT} from '../../packages/core/workspace-policy.js';
import {deriveSimpleState} from './auto-state.js';
import {sourceSceneManifest} from './director-v2.js';
import {queueProductionAudio} from './production-audio.js';
import {TtsService} from './tts.js';
import {listApprovedMusic,autoMusicPool,isMusicTrack,ensurePicked,pickStatus,eligibleMusic} from './music.js';

/**
 * Automatic production (ADR-029): Upload → one preprocessing pass → owner consent → "Produce preview" →
 * one Director planning call (V2 creative plan) → deterministic compile → narration → multi-track music → render →
 * automated QA → preview. The owner's single explicit "Produce preview" action is recorded as a standing PREVIEW
 * authorization (render permission only). Content approval stays explicit after watching; nothing is ever published.
 */
const uuid=z.string().uuid();
export type AutoStageName='INGEST'|'EVIDENCE'|'MUSIC_POOL'|'DIRECTOR'|'COMPILE'|'TTS'|'MUSIC'|'RENDER'|'QA';
export interface AutoStage{stage:AutoStageName;status:'RUNNING'|'DONE'|'FAILED'|'SKIPPED';startedAt:string|null;endedAt:string|null;durationMs:number|null;detail:string;jobIds?:string[];jobWallTimeMs?:number|null;progress?:number}
export interface AutoError{stage:string;field:string;cause:string;message:string;suggestion:string}
export interface AutoRun{id:string;projectId:string;createdAt:string;updatedAt:string;status:'RUNNING'|'WAITING_OWNER'|'PREVIEW_READY'|'FAILED'|'CANCELLED';/** Runs made before multi-recording projects have no collection or original-sound choice. */input:Omit<z.infer<typeof ProduceInput>,'collection'|'originalAudio'>&Partial<Pick<z.infer<typeof ProduceInput>,'collection'|'originalAudio'>>;authorization:{actorKind:'OWNER'|'TEST';authorizedAt:string;scope:'PREVIEW_RENDER_AND_CONFIGURED_TTS_ONLY';permitsPublishing:false;delegatedAgent:string|null};stages:AutoStage[];counters:{directorRequests:number;directorCalls:number;semanticRepairCalls:number;evidenceExtensions:number;evidencePackages:number;compileAttempts:number;deterministicCorrections:number;deterministicRetries:number};directorCalls:Array<{runId:string;provider:string;model?:string|null;effort?:string|null;call:number;reason:string;durationMs:number|null;issueCodes?:string[]}>;directorRunIds:string[];versionId:string|null;previewAssetId:string|null;qaReportId:string|null;qa:{status:'PASS'|'FAIL'|'WARNING'|'NEEDS_REVIEW';failures:Array<{id:string;label:string;detail:string}>;/** Report 2026-10-13 #9: known content faults (wrong or unconfirmed target, stale mark, missing coverage); the preview stays reviewable, never certified. */review?:string[];warnings:number;/** Measured on the final encoded preview (QA audio checks). */audio?:QaAudio|null;/** Low-motion spans explained by narration, the closing or an approved hold (not counted as warnings). */explainedStill?:number}|null;compile:{corrections:Array<{code:string;path:string;detail:string}>;invariants:unknown;explanations?:ExplanationCoverage|null;outputDurationUs:number;operationCount:number}|null;evidenceExtension:{sceneIds:string[];reason:string}|null;error:AutoError|null;
 /** ADR-030: "Request changes" child runs reuse the parent's evidence, sharing grants and unchanged narration. */
 parentRunId?:string|null;revision?:{feedback:string;priorPlanRunId:string}|null;reused?:string[];approvedAt?:string|null;
 /** ADR-031: a draft the owner edited on the timeline (no Director call); what moved with the edit. */
 ownerEdit?:{notes:string[]}|null;
 /** ADR-031 plan first: stop after planning so the owner reviews (and may edit) the plan before voice, music and render. */
 planOnly?:boolean;planReview?:{readyAt:string}|null;
 /** Nothing is rendered until the owner says so. A production stops before RENDER with voice
  * and music ready (renderReview) so the edit can be watched and changed in the live edit; renderApprovedFor names the one
  * version the owner approved for rendering (a new edit is a new version and waits again). */
 renderReview?:{readyAt:string}|null;renderApprovedFor?:string|null;
 /** Set by the owner's "Try again" after a render/QA failure: the same run continues at RENDER from its saved version,
  * measured narration and mix — no Director call, no new TTS, no new mix. Cleared once the resume begins. "AUDIO" (a
  * failure at TTS/MUSIC, or an interruption after the plan was compiled) reuses the plan and redoes only the missing audio. */
 resumeFrom?:'AUDIO'|'RENDER'|null;resumes?:number;
 /** Failures that were followed by an automatic retry or a resume; `error` is only ever the current attempt's. */
 earlierFailures?:EarlierFailure[];
 /** Provider usage for this run as reported by the provider CLI. Never a money figure unless one is known. */
 cost?:RunCost|null;
 /** Review information: how much of each recording the edit shows (computed when read). */
 sourceUsage?:Array<{sourceId:string;label:string;durationUs:number;shownUs:number;coveredUs:number;segments:number;note:string|null}>|null}
export interface EarlierFailure{at:string;stage:string;cause:string;message:string;jobIds:string[];resolvedBy:'AUTOMATIC_RETRY'|'RESUME'}
export interface QaAudio{integratedLufs:number|null;truePeakDbtp:number|null;loudnessRangeLu:number|null;samplePeakDbfs:number|null}
/** Billing is described, not guessed: subscription CLIs consume plan quota (no per-call charge is observable); an API
 * estimate is given only from a published price the app records, and an actual charge only from a provider receipt. */
export interface RunCost{director:{provider:string;model:string|null;calls:number;images:number;inputTokens:number|null;outputTokens:number|null;cachedInputTokens:number|null;billing:'SUBSCRIPTION_QUOTA';estimatedApiUsd:null;actualChargeUsd:null;note:string}|null;narration:{generated:number;reused:number;note:string}|null;music:{tracks:number;reused:number;added:number;note:string}|null}
const ProduceInput=z.object({provider:providerNameSchema,packageIds:z.array(uuid).min(1).max(4),/** The recordings in the owner's order with their names (frozen per run; owner words, not evidence). */collection:z.array(z.object({sourceId:uuid,label:z.string().max(60).nullable(),description:z.string().max(300).nullable()}).strict()).max(4).default([]),/** OFF: narration/music only; UNDER_NARRATION: the recordings' own sound, quieter under narration; FULL: their own sound (no narration). */originalAudio:z.enum(['OFF','UNDER_NARRATION','FULL']).default('OFF'),musicTrackIds:z.array(uuid).max(MAX_V2_MUSIC_POOL).default([]),narrationMode:z.enum(['NO_NARRATION','NARRATED']).default('NARRATED'),targetPlatforms:z.array(TargetPlatformSchema).min(1).max(5).default(['YOUTUBE']),contentType:ContentKindSchema.default('TUTORIAL'),audience:z.string().trim().max(500).default('General viewers'),/** Owner direction for this video (data for the Director, never approval). */direction:z.string().trim().max(20000).nullable().default(null),/** "Pick for me": the app prepares free music before planning and hands the Director the pool. */musicMode:z.enum(['AUTO','CHOSEN','NONE']).default('CHOSEN'),/** Exact model and effort the owner saw at Produce (ADR-030); recorded, never inferred. */model:z.string().trim().min(1).max(200).nullable().default(null),effort:z.enum(REASONING_EFFORTS).nullable().default(null),authorizePreview:z.literal(true)}).strict();
/** Simple-mode style & preferences, saved per project so the choice survives reloads. "AUTO" music hands the Director the whole licensed pool. */
export const StyleInput=z.object({contentType:ContentKindSchema,targetPlatforms:z.array(TargetPlatformSchema).min(1).max(5),narrationMode:z.enum(['NO_NARRATION','NARRATED']),originalAudio:z.enum(['OFF','UNDER_NARRATION','FULL']).default('OFF'),music:z.object({mode:z.enum(['AUTO','CHOSEN','NONE']),trackIds:z.array(uuid).max(MAX_V2_MUSIC_POOL).default([])}).strict(),direction:z.string().trim().max(20000).nullable().default(null),audience:z.string().trim().min(1).max(500).default('General viewers'),provider:providerNameSchema,effort:z.enum(REASONING_EFFORTS).nullable().default(null),confirmed:z.boolean().default(true),
 /** The motion look (Clean 2D, Luxury 2.5D, Hybrid, with the owner's changes); absent = Clean 2D. */
 motion:motionSettingsSchema.optional()}).strict();
export type Style=z.infer<typeof StyleInput>&{savedAt:string};
function migrate(store:Store){store.db.exec('CREATE TABLE IF NOT EXISTS auto_productions(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS auto_evidence(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS auto_style(project_id TEXT PRIMARY KEY REFERENCES projects(id),json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS auto_collection(project_id TEXT PRIMARY KEY REFERENCES projects(id),json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS version_source_audio(version_id TEXT PRIMARY KEY,json TEXT NOT NULL)');}
export const readStyle=(store:Store,projectId:string)=>{const row=store.db.prepare('SELECT json FROM auto_style WHERE project_id=?').get(projectId);return row?JSON.parse(String(row.json)) as Style:null;};
const runs=(store:Store,projectId:string)=>store.db.prepare('SELECT json FROM auto_productions WHERE project_id=? ORDER BY rowid DESC LIMIT 20').all(projectId).map(row=>JSON.parse(String(row.json)) as AutoRun);
const readRun=(store:Store,projectId:string,id:string)=>{const row=store.db.prepare('SELECT json FROM auto_productions WHERE id=? AND project_id=?').get(id,projectId);if(!row)throw new AppError('AUTO_RUN_MISSING','Automatic production run not found.',404);return JSON.parse(String(row.json)) as AutoRun;};
const saveRun=(store:Store,run:AutoRun)=>{const value={...run,updatedAt:now()};store.db.prepare('INSERT INTO auto_productions VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(value.id,value.projectId,JSON.stringify(value));return value;};
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const jobWallMs=(store:Store,jobId:string)=>{const row=store.db.prepare("SELECT json FROM job_measurements WHERE job_id=? ORDER BY rowid DESC LIMIT 1").get(jobId);return row?Number(JSON.parse(String(row.json)).wallTimeMs)||null:null;};
class StageFailure extends Error{constructor(public detail:AutoError){super(detail.message);}}
/** Same inputs → the same job (a finished one is reused); a failed or cancelled job is redone under a fresh key. */
function freshKey(store:Store,key:string){for(let n=0;n<50;n++){const candidate=n?`${key}:again${n}`:key,row=store.db.prepare('SELECT json FROM jobs WHERE task_key=?').get(candidate);if(!row||!['FAILED','CANCELLED'].includes(String(JSON.parse(String(row.json)).status)))return candidate;}throw new AppError('RETRY_LIMIT','This step already failed many times with the same inputs; inspect its diagnostics.',409);}
/** Integrated loudness, true peak and loudness range measured on the final encoded preview. */
function qaAudio(checks:Array<{id:string;measured?:unknown}>):QaAudio{const m=(id:string)=>(checks.find(c=>c.id===id)?.measured??{}) as Record<string,unknown>,n=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:null;return {integratedLufs:n(m('audio-loudness').integratedLufs),truePeakDbtp:n(m('audio-peak').truePeakDbtp),loudnessRangeLu:n(m('audio-loudness').loudnessRangeLu),samplePeakDbfs:n(m('audio-peak').samplePeakDbfs)};}
const RESUME_FROM:Record<string,'AUDIO'|'RENDER'>={COMPILE:'AUDIO',TTS:'AUDIO',MUSIC:'AUDIO',RENDER:'RENDER',QA:'RENDER'};
const active=new Map<string,AbortController>();

type AutoEvidenceRecord={id:string;jobId:string;packageId:string|null;policyId:string;sourceId?:string;budget?:number;frames:number;manifestHash:string;extension:boolean;visualAnalysisMs:number;createdAt:string};
const evidenceRecords=(store:Store,projectId:string)=>store.db.prepare('SELECT json FROM auto_evidence WHERE project_id=? ORDER BY rowid DESC LIMIT 60').all(projectId).map(row=>JSON.parse(String(row.json)) as AutoEvidenceRecord);
const finished=(status:string)=>['SUCCEEDED','FAILED','CANCELLED'].includes(status.toUpperCase());
/** Links a finished preprocessing job to the package it produced (the newest package of its privacy policy). */
function resolveEvidence(store:Store,projectId:string,record:AutoEvidenceRecord){
 if(record.packageId)return record;const job=store.job(record.jobId);if(job.status!=='SUCCEEDED')return record;
 const pack=new TrustStore(store).state(projectId).packages.filter(p=>p.policyId===record.policyId).sort((a,b)=>b.createdAt.localeCompare(a.createdAt))[0];
 if(!pack)return record;const value={...record,packageId:pack.id};store.db.prepare('UPDATE auto_evidence SET json=? WHERE id=?').run(JSON.stringify(value),record.id);return value;
}
/** Frame times for the single bounded evidence extension: the prior package's frames plus three per named scene, merged into ONE package of at most `maxFrames`. */
function extensionTimes(prior:{images:{sourceTimeUs:number|null}[]},manifest:ReturnType<typeof sourceSceneManifest>,sceneIds:string[],durationUs:number,maxFrames=MAX_EVIDENCE_FRAMES){
 const times=new Set(prior.images.map(i=>i.sourceTimeUs).filter((t):t is number=>t!==null));
 for(const id of sceneIds){const scene=manifest.scenes.find(s=>s.id===id);if(!scene)throw new AppError('UNKNOWN_SCENE',`Scene ${id} does not exist.`);for(const f of [0.25,0.5,0.75])times.add(Math.min(durationUs-40_000,Math.round(scene.startUs+(scene.endUs-scene.startUs)*f)));}
 const sorted=[...times].sort((a,b)=>a-b);while(sorted.length>maxFrames){let best=1;for(let i=1;i<sorted.length-1;i++)if(sorted[i+1]-sorted[i-1]<sorted[best+1]-sorted[best-1])best=i;sorted.splice(best,1);}return sorted;
}

// ── Multi-recording collection (owner, 2026-10-01) ─────────────────────────────────────────────────────────────────────────
/** The Director accepts at most four evidence sets and 48 frames per request: up to four recordings per production, each
 * with an equal share of the frames (24, 24, 16, 12). Nothing is silently dropped: a fifth recording cannot be included. */
export const MAX_RECORDINGS=4,DIRECTOR_FRAME_LIMIT=48;
export const frameBudget=(included:number)=>Math.max(8,Math.min(MAX_PLANNING_FRAMES,Math.floor(DIRECTOR_FRAME_LIMIT/Math.max(1,included))));
export interface CollectionItem{sourceId:string;label:string|null;description:string|null;included:boolean}
const CollectionInput=z.object({items:z.array(z.object({sourceId:uuid,label:z.string().trim().max(60).nullable().default(null),description:z.string().trim().max(300).nullable().default(null),included:z.boolean()}).strict()).max(50)}).strict();
/** The saved order, names and inclusion of the project's recordings. New imports join at the end (included while there is
 * room); recordings removed from the project drop out. Excluding never deletes the original or touches earlier versions. */
export function readCollection(store:Store,projectId:string):CollectionItem[]{
 migrate(store);const row=store.db.prepare('SELECT json FROM auto_collection WHERE project_id=?').get(projectId),saved=row?(JSON.parse(String(row.json)) as {items:CollectionItem[]}).items:[];
 const sources=store.sources(projectId).filter(s=>!generatedSource(store,s.id)),ids=new Set(sources.map(s=>s.id)),items=saved.filter(i=>ids.has(i.sourceId));
 for(const s of sources)if(!items.some(i=>i.sourceId===s.id))items.push({sourceId:s.id,label:null,description:null,included:items.filter(i=>i.included).length<MAX_RECORDINGS});
 return items;
}
function saveCollection(store:Store,projectId:string,value:unknown){
 const body=CollectionInput.parse(value),sources=store.sources(projectId).filter(s=>!generatedSource(store,s.id)),ids=new Set(sources.map(s=>s.id));
 if(body.items.length!==sources.length||body.items.some(i=>!ids.has(i.sourceId))||new Set(body.items.map(i=>i.sourceId)).size!==body.items.length)throw new AppError('COLLECTION_MISMATCH','The list of recordings changed; reload and try again.',409);
 const included=body.items.filter(i=>i.included).length;
 if(included>MAX_RECORDINGS)throw new AppError('TOO_MANY_RECORDINGS',`At most ${MAX_RECORDINGS} recordings can go into one video (the Director sees at most ${DIRECTOR_FRAME_LIMIT} frames per plan). Exclude one; it is kept in the project.`,409);
 if(!included&&sources.length)throw new AppError('NO_RECORDING_INCLUDED','Include at least one recording.',409);
 store.db.prepare('INSERT INTO auto_collection VALUES(?,?) ON CONFLICT(project_id) DO UPDATE SET json=excluded.json').run(projectId,JSON.stringify({items:body.items,savedAt:now()}));
 store.audit('AUTO_COLLECTION_SAVED',{projectId,order:body.items.map(i=>i.sourceId),included,labels:body.items.map(i=>i.label)});
}
export const includedSources=(store:Store,projectId:string)=>{const sources=store.sources(projectId);return readCollection(store,projectId).filter(i=>i.included).map(i=>({item:i,source:sources.find(s=>s.id===i.sourceId)!})).filter(x=>x.source);};
/** The newest automatic frame package of a source that fits the current per-recording frame budget, if any. */
function readyPackage(store:Store,projectId:string,sourceId:string,budget:number){
 const trust=new TrustStore(store),policy=trust.currentPolicy(projectId,sourceId);if(!policy)return null;
 const auto=new Set(evidenceRecords(store,projectId).map(r=>resolveEvidence(store,projectId,r)).filter(r=>r.policyId===policy.id&&r.packageId).map(r=>r.packageId!));
 return trust.state(projectId).packages.filter(p=>p.policyId===policy.id&&auto.has(p.id)&&p.images.filter(i=>i.kind!=='CONTACT_SHEET').length<=budget).sort((a,b)=>b.createdAt.localeCompare(a.createdAt))[0]??null;
}
/** The owner's order, names and descriptions for the Director: owner words about each part, never evidence of its content. */
function collectionNote(collection:Array<{label:string|null;description:string|null}>,originalAudio:string){
 const lines:string[]=[];
 if(collection.length>1){
  lines.push(`This video combines ${collection.length} recordings, given as Source 1…${collection.length} in the owner's order; scene ids S1xx belong to Source 1, S2xx to Source 2, and so on. The names and descriptions below are the owner's words, not evidence: describe only what the frames show.`);
  collection.forEach((c,i)=>lines.push(`Source ${i+1}${c.label?` "${c.label}"`:''}${c.description?`: ${c.description}`:''}`));
  lines.push('Plan one coherent story across them in this order unless the owner asks otherwise, cut dead time, repetition and mistakes, keep the context a viewer needs, join the parts with a purposeful sentence or caption, keep real failures and limitations, and say plainly when something between two recordings is not shown rather than inventing it. When a requested change names a part (for example "part two" or its name), change only that source\'s scenes.');
 }
 if(originalAudio!=='OFF')lines.push(originalAudio==='FULL'?'The recordings\' own sound is kept for scenes at normal speed (no narration). Keep scenes with speech at normal speed.':'The recordings\' own sound plays quietly under the narration at normal speed; leave room for important spoken moments.');
 return lines.join('\n');
}
const directorFeedback=(run:AutoRun)=>{const note=collectionNote(run.input.collection??[],run.input.originalAudio??'OFF'),owner=run.revision?.feedback??run.input.direction??null;const text=[note,owner].filter(Boolean).join('\n\n');return text?text.slice(0,20000):null;};
/** Saved once per version when its plan is compiled (immutable): whether the recordings' own sound is mixed in. */
function saveVersionAudio(store:Store,versionId:string,mode:string){store.db.prepare('INSERT OR IGNORE INTO version_source_audio VALUES(?,?)').run(versionId,JSON.stringify({mode,savedAt:now()}));}
/** One local preprocessing pass — screen analysis, deterministic scene manifest and one evidence package (≤ the frame budget). Nothing is sent. */
async function prepareEvidence(store:Store,projectId:string,body:{sourceId:string;extendPackageId?:string;sceneIds?:string[];maxFrames?:number}){
 migrate(store);const source=store.sources(projectId).find(s=>s.id===body.sourceId);if(!source)throw new AppError('MISSING_SOURCE','Choose a source from this project.');
 const trust=new TrustStore(store),policy=trust.currentPolicy(projectId,source.id);if(!policy)throw new AppError('PRIVACY_POLICY_MISSING','Confirm the privacy review first (no masks is a valid choice).',409);trust.requireCurrentPolicy(projectId,policy.id);
 await tools('evidence');const started=Date.now();await ensureVisualAnalysis(store,projectId);const visualAnalysisMs=Date.now()-started;
 const manifest=sourceSceneManifest(store,source),budget=body.maxFrames??MAX_PLANNING_FRAMES;let requests=manifestSampleRequests(manifest,budget);
 if(body.extendPackageId){const prior=trust.package(projectId,body.extendPackageId);if(prior.sourceId!==source.id)throw new AppError('EVIDENCE_SOURCE_MISMATCH','Extend a package of this source.');requests=extensionTimes(prior,manifest,body.sceneIds??[],source.durationUs,body.maxFrames??MAX_EVIDENCE_FRAMES).map(timeUs=>({timeUs}));}
 const job=store.enqueue(projectId,'REVIEWED_EVIDENCE',{policyId:policy.id,requests},`${projectId}:reviewed:auto:${manifest.hash}:${policy.id}:${JSON.stringify(requests.map(r=>r.timeUs))}`);
 const record={id:randomUUID(),jobId:job.id,packageId:null,policyId:policy.id,sourceId:source.id,budget,frames:requests.length,manifestHash:manifest.hash,scenes:manifest.scenes.length,focusTargets:manifest.focusTargets.length,extension:!!body.extendPackageId,visualAnalysisMs,createdAt:now()};
 store.db.prepare('INSERT INTO auto_evidence VALUES(?,?,?)').run(record.id,projectId,JSON.stringify(record));store.audit('AUTO_EVIDENCE_PREPARED',{projectId,sourceId:source.id,jobId:job.id,frames:requests.length,budget,scenes:manifest.scenes.length,extension:!!body.extendPackageId,mediaSent:false});return {job,record};
}
/**
 * Simple mode (ADR-030): apply the workspace policies the owner already decided, then start the local frame preparation —
 * for every included recording independently, each within its share of the Director's frame limit. Idempotent and automatic
 * (called by the Simple view, not a click). A rights record the owner changed or revoked, or any existing privacy review, is
 * never overridden; TEST_FIXTURE projects never receive owner decisions. A recording whose preparation failed is retried only
 * when `retry` names it (or is true), so a failing file never loops.
 */
export async function advanceSetup(store:Store,projectId:string,options:{prepare?:typeof prepareEvidence;retry?:boolean|string}={}){
 migrate(store);const project=store.project(projectId);if(project.evidenceClass!=='REAL_OWNER_MEDIA')return;
 const included=includedSources(store,projectId),budget=frameBudget(included.length),trust=new TrustStore(store),policy=readWorkspacePolicy(store);
 for(const {source} of included){
  const rightsForSource=()=>trust.state(projectId).rights.filter(r=>r.sourceId===source.id&&r.sourceSha256===source.sha256);
  if(!rightsForSource().length&&ownerRecordingsEnabled(policy)){trust.recordRights(projectId,{sourceId:source.id,sourceSha256:source.sha256,permitted:true,statement:`${OWNER_RECORDINGS_STATEMENT} (workspace policy ${policy.ownerRecordings!.id})`,confirmed:true});store.audit('SOURCE_RIGHTS_FROM_WORKSPACE_POLICY',{projectId,sourceId:source.id,policyId:policy.ownerRecordings!.id});}
  if(!rightsForSource()[0]?.permitted)continue;
  if(!trust.currentPolicy(projectId,source.id)&&noMaskingEnabled(policy)){trust.approvePolicy(projectId,{sourceId:source.id,sourceSha256:source.sha256,expectedVersion:0,masks:[],confirmed:true});store.audit('WORKSPACE_DEFAULT_NO_MASKING',{projectId,sourceId:source.id,masks:0});}
  const privacy=trust.currentPolicy(projectId,source.id);if(!privacy)continue;
  if(readyPackage(store,projectId,source.id,budget))continue;
  const records=evidenceRecords(store,projectId).map(r=>resolveEvidence(store,projectId,r)).filter(r=>r.policyId===privacy.id&&!r.extension);
  if(records.some(r=>!finished(store.job(r.jobId).status)))continue;
  const latest=records[0],failedBefore=!!latest&&!latest.packageId&&store.job(latest.jobId).status!=='SUCCEEDED';
  if(failedBefore&&options.retry!==true&&options.retry!==source.id)continue;
  await (options.prepare??prepareEvidence)(store,projectId,{sourceId:source.id,maxFrames:budget});
 }
}

/**
 * Frame preparation in the background (a new recording stayed "preparing" forever). The web
 * client used to start it only after rights were recorded, while rights are recorded by this very step — a deadlock.
 * Now the server starts it itself as soon as a recording is in, never inside a web request (the screen analysis decodes
 * the whole recording), at most once at a time per project, and remembers why it failed so it is not retried in a loop.
 */
const settingUp=new Map<string,Promise<void>>(),setupErrors=new Map<string,{message:string;at:number}>();
export function kickSetup(store:Store,projectId:string,changed:()=>void,retry?:boolean|string){
 if(settingUp.has(projectId))return;
 const last=setupErrors.get(projectId);if(last&&!retry&&Date.now()-last.at<60_000)return;
 if(retry)setupErrors.delete(projectId);
 const work=advanceSetup(store,projectId,{retry}).then(()=>{setupErrors.delete(projectId);},error=>{const message=error instanceof Error?error.message:String(error);setupErrors.set(projectId,{message,at:Date.now()});try{store.audit('AUTO_SETUP_FAILED',{projectId,message:message.slice(0,300)});}catch{/* the store closed (app shutdown) while setup ran */}})
  .finally(()=>{settingUp.delete(projectId);changed();});
 settingUp.set(projectId,work);changed();
}
/** True when a recording still needs its frames and nothing is preparing them yet. */
function setupNeeded(store:Store,projectId:string){
 try{if(store.project(projectId).evidenceClass!=='REAL_OWNER_MEDIA'||settingUp.has(projectId))return false;
  const s=setupState(store,projectId);if(s.importJob||['PRODUCING','NEEDS_RIGHTS','NEEDS_PRIVACY_REVIEW'].includes(s.simpleState))return false;
  return (s.recordings??[]).some(r=>r.included&&!r.frames.ready&&!r.frames.preparing&&!r.frames.failed);}catch{return false;}
}

/** Runs finished before these fields existed (e.g. Test8) show the preview's measured audio and the Director usage the
 * stored records already hold. Read-only: nothing stored is changed. */
function withDerivedReport(store:Store,projectId:string,run:AutoRun):AutoRun{
 let value=run;
 if(value.qa&&!value.qa.audio&&value.qaReportId){const report=new QaService(store).reports(projectId).find(r=>r.id===value.qaReportId);if(report)value={...value,qa:{...value.qa,audio:qaAudio(report.checks)}};}
 if(!value.cost&&value.directorRunIds.length){try{const record=readDirectorRun(store,projectId,value.directorRunIds.at(-1)!),usage=(record.result as {completion?:{usage?:{inputTokens?:number|null;outputTokens?:number|null;cachedInputTokens?:number|null}}}|null)?.completion?.usage;
  if(usage)value={...value,cost:{director:{provider:record.input.provider,model:value.input.model??null,calls:record.cacheParentRunId?0:record.checkpoint?.callsUsed??0,images:record.context?.evidence?.filter((e:{kind:string})=>e.kind==='IMAGE').length??0,inputTokens:usage.inputTokens??null,outputTokens:usage.outputTokens??null,cachedInputTokens:usage.cachedInputTokens??null,billing:'SUBSCRIPTION_QUOTA',estimatedApiUsd:null,actualChargeUsd:null,note:'Counts against the provider subscription quota. No per-call charge is reported by the CLI, so no money figure is shown; token counts are the provider\'s own report.'},narration:null,music:null}};}catch{/* record unavailable */}}
 return value;
}
/** Director scene id → (recording index, that recording's own scene id). With several recordings the ids are S<n><nn>. */
function splitSceneId(id:string,count:number){if(count<=1)return {index:0,sceneId:id};const m=/^S(\d)(\d{2})$/.exec(id);if(!m)throw new AppError('UNKNOWN_SCENE',`Scene ${id} does not belong to a recording of this production.`);return {index:Number(m[1])-1,sceneId:`S${m[2]}`};}
/** How much of each recording the edit shows (review information): significant omissions are named, never hidden. */
function sourceUsage(store:Store,projectId:string,run:AutoRun){
 if(!run.versionId)return null;let plan:{segments:Array<{assetId:string;inUs:number;outUs:number;rate:number;holdUs?:number}>};try{plan=store.version(projectId,run.versionId).plan;}catch{return null;}
 const sources=store.sources(projectId),ids=(run.input.collection??[]).length?(run.input.collection??[]).map(c=>c.sourceId):[...new Set(plan.segments.map(s=>s.assetId))];
 return ids.map((id,i)=>{const segs=plan.segments.filter(s=>s.assetId===id),src=sources.find(s=>s.id===id),covered=segs.reduce((n,s)=>n+(s.outUs-s.inUs),0),shown=segs.reduce((n,s)=>n+(s.holdUs??(s.outUs-s.inUs)/s.rate),0);
  return {sourceId:id,label:run.input.collection?.[i]?.label??src?.name??`Recording ${i+1}`,durationUs:src?.durationUs??0,shownUs:Math.round(shown),coveredUs:covered,segments:segs.length,note:!segs.length?'Not used in this edit.':src&&covered<src.durationUs*0.15?`Only about ${Math.max(1,Math.round(covered/src.durationUs*100))} % of this recording appears.`:null};});
}
/** The setup state for the Upload → Style → Produce → Watch flow (read-only), for every recording of the project. */
function setupState(store:Store,projectId:string){
 migrate(store);const project=store.project(projectId),trust=new TrustStore(store),state=trust.state(projectId),workspace=readWorkspacePolicy(store),owner=project.evidenceClass==='REAL_OWNER_MEDIA';
 const collection=readCollection(store,projectId),allSources=store.sources(projectId),included=collection.filter(i=>i.included),budget=frameBudget(included.length);
 const autoPackages=evidenceRecords(store,projectId).map(r=>resolveEvidence(store,projectId,r));
 const jobs=store.jobs(projectId);
 const recordings=collection.map((item,order)=>{
  const source=allSources.find(s=>s.id===item.sourceId)!,policy=trust.currentPolicy(projectId,source.id),rights=state.rights.find(r=>r.sourceId===source.id&&r.sourceSha256===source.sha256&&r.permitted)??null;
  const ready=item.included?readyPackage(store,projectId,source.id,budget):null,records=policy?autoPackages.filter(r=>r.policyId===policy.id&&!r.extension):[],pending=records.filter(r=>!r.packageId).map(r=>store.job(r.jobId)),running=pending.find(j=>!finished(j.status))??null;
  const latest=records[0],failed=!ready&&!running&&latest&&!latest.packageId&&store.job(latest.jobId).status!=='SUCCEEDED'?(store.job(latest.jobId).error??store.job(latest.jobId).status):null;
  return {id:source.id,order,name:source.name,label:item.label,description:item.description,included:item.included,durationUs:source.durationUs,width:source.width,height:source.height,sha256:source.sha256,thumbnailAssetId:source.thumbnailIds?.[0]??null,hasAudio:!!source.normalization?.manifest.proxy.hasAudio,
   rights:!!rights,privacy:!!policy,frames:{ready:!!ready,packageId:ready?.id??null,count:ready?ready.images.filter(i=>i.kind!=='CONTACT_SHEET').length:0,budget,preparing:!!running||(!ready&&item.included&&settingUp.has(projectId)),progress:running?.progress??null,failed:failed??(!ready&&item.included&&!running&&!settingUp.has(projectId)?setupErrors.get(projectId)?.message??null:null)}};});
 const inc=recordings.filter(r=>r.included),first=inc[0]??null,source=first?allSources.find(s=>s.id===first.id)!:null;
 const imports=jobs.filter(j=>j.type==='IMPORT').map(j=>({id:j.id,name:String((j.payload as {name?:string}).name??'recording'),status:j.status,stage:j.stage,progress:j.progress,error:j.error,diagnostic:(j as {diagnostic?:string|null}).diagnostic??null}));
 const activeImports=imports.filter(j=>!finished(j.status)),failedImports=imports.filter(j=>/FAILED/i.test(j.status)&&!allSources.some(s=>s.name===j.name)&&!activeImports.some(a=>a.name===j.name)).filter((j,i,a)=>a.findIndex(x=>x.name===j.name)===i).slice(0,6);
 const importJob=activeImports[0]??null,importing=activeImports.length>0;
 const policies=new Set(inc.map(r=>trust.currentPolicy(projectId,r.id)?.id).filter(Boolean));
 const packages=state.packages.filter(p=>policies.has(p.policyId)).map(p=>({id:p.id,sourceId:p.sourceId,hash:p.hash,createdAt:p.createdAt,frames:p.images.filter(i=>i.kind!=='CONTACT_SHEET').map(i=>({id:i.id,assetId:i.assetId,sourceTimeUs:i.sourceTimeUs,sha256:p.manifest.artifacts.find(a=>a.id===i.id)?.sha256??null})),shared:state.egress.filter(e=>e.packageId===p.id&&e.packageHash===p.hash&&!e.revokedAt).map(e=>({provider:e.provider,includeObservations:!!e.includeObservations})),auto:autoPackages.some(a=>a.packageId===p.id)}));
 const failedRec=inc.find(r=>r.frames.failed);
 const frames={ready:inc.length>0&&inc.every(r=>r.frames.ready),preparing:inc.some(r=>r.frames.preparing),failed:failedRec?`${failedRec.label??failedRec.name}: ${failedRec.frames.failed}`:null,progress:inc.filter(r=>r.frames.preparing).map(r=>r.frames.progress).find(p=>p!==null)??null,readyCount:inc.filter(r=>r.frames.ready).length,total:inc.length};
 // A running stage carries its job's progress (0–1) so the screen can show how far rendering is.
 const stageProgress=(r:AutoRun):AutoRun=>r.status!=='RUNNING'?r:{...r,stages:r.stages.map(st=>{if(st.status!=='RUNNING'||!(st as {jobIds?:string[]}).jobIds?.length)return st;try{const p=store.job((st as {jobIds:string[]}).jobIds.at(-1)!).progress;return typeof p==='number'?{...st,progress:p}:st;}catch{return st;}})};
 const allRuns=runs(store,projectId).map(r=>withDerivedReport(store,projectId,r)).map((r):AutoRun=>({...stageProgress(r),sourceUsage:sourceUsage(store,projectId,r)})),run=allRuns[0]??null,style=readStyle(store,projectId);
 // "GLM needs N more frames": the exact count the one-click extension would add (computed, not estimated), across recordings.
 let extension:{extraFrames:number;sceneCount:number;reason:string}|null=null;
 if(run?.status==='WAITING_OWNER'&&run.evidenceExtension){const sceneCount=run.evidenceExtension.sceneIds.length,reason=run.evidenceExtension.reason;try{const plan=extensionPlan(store,projectId,run);extension={extraFrames:plan.reduce((n,p)=>n+p.extraFrames,0),sceneCount,reason};}catch{extension={extraFrames:0,sceneCount,reason};}}
 const simpleState=deriveSimpleState({importing:importing&&!inc.length,hasSource:inc.length>0,rights:inc.length>0&&inc.every(r=>r.rights),privacy:inc.length>0&&inc.every(r=>r.privacy),ownerRecordingsPolicy:owner&&ownerRecordingsEnabled(workspace),noMaskingPolicy:owner&&noMaskingEnabled(workspace),sensitiveFindings:0,styleConfirmed:!!style?.confirmed,run:run?{status:run.status,approved:!!run.approvedAt,planReview:!!run.planReview,renderReview:!!run.renderReview}:null});
 const firstRights=source?state.rights.find(r=>r.sourceId===source.id&&r.sourceSha256===source.sha256&&r.permitted)??null:null,firstPolicy=source?trust.currentPolicy(projectId,source.id):null;
 return {projectId,projectTitle:project.title,evidenceClass:project.evidenceClass,simpleState,workspacePolicy:workspace,style,importJob:importJob?{status:importJob.status,stage:importJob.stage,progress:importJob.progress,error:importJob.error}:null,imports:{active:activeImports,failed:failedImports},
  recordings,limits:{maxRecordings:MAX_RECORDINGS,frameLimit:DIRECTOR_FRAME_LIMIT,frameBudget:budget},frames,extension,
  source:source?{id:source.id,name:source.name,durationUs:source.durationUs,sha256:source.sha256,width:source.width,height:source.height}:null,rights:firstRights?{id:firstRights.id,statement:firstRights.statement}:null,privacy:firstPolicy?{id:firstPolicy.id,version:firstPolicy.version,masks:firstPolicy.masks.length}:null,packages,evidenceRequests:autoPackages,music:listApprovedMusic(store,projectId),runs:allRuns};
}
export type AutoSetup=ReturnType<typeof setupState>;
/** The bounded extension for a waiting run: per recording, its scenes the Director named and the frames that would be added. */
function extensionPlan(store:Store,projectId:string,run:AutoRun){
 const trust=new TrustStore(store),packs=run.input.packageIds.map(id=>trust.package(projectId,id)),count=packs.length,sceneIds=run.evidenceExtension?.sceneIds??[];
 const bySource=new Map<number,string[]>();for(const id of sceneIds){const s=splitSceneId(id,count);if(s.index<0||s.index>=count)throw new AppError('UNKNOWN_SCENE',`Scene ${id} does not belong to a recording of this production.`);bySource.set(s.index,[...(bySource.get(s.index)??[]),s.sceneId]);}
 const current=packs.reduce((n,p)=>n+p.images.filter(i=>i.kind!=='CONTACT_SHEET').length,0),room=Math.max(0,DIRECTOR_FRAME_LIMIT-current),share=Math.floor(room/Math.max(1,bySource.size));
 return [...bySource.entries()].map(([index,ids])=>{const pack=packs[index],source=store.sources(projectId).find(s=>s.id===pack.sourceId);if(!source)throw new AppError('MISSING_SOURCE','The recording for these frames is missing.',409);const have=pack.images.filter(i=>i.kind!=='CONTACT_SHEET').length,max=Math.min(MAX_EVIDENCE_FRAMES,have+share),times=extensionTimes(pack,sourceSceneManifest(store,source),ids,source.durationUs,max);return {index,pack,source,sceneIds:ids,maxFrames:max,extraFrames:Math.max(0,times.length-have)};});
}

/** Cancelling a run also stops the job it waits on (a cancelled run's Director job must not keep running and fail later). */
const jobCancellers=new WeakMap<Store,(jobId:string)=>void>();
async function waitForJob(store:Store,jobId:string,signal:AbortSignal,timeoutMs=90*60_000){
 const started=Date.now();for(;;){const job=store.job(jobId);if(['SUCCEEDED','FAILED','CANCELLED'].includes(job.status))return job;if(signal.aborted){try{jobCancellers.get(store)?.(jobId);}catch{/* already finished */}throw new StageFailure({stage:'CANCELLED',field:'run',cause:'CANCELLED',message:'The automatic production was cancelled.',suggestion:'Start a new automatic production when ready.'});}if(Date.now()-started>timeoutMs)throw new StageFailure({stage:job.type,field:`job ${job.id}`,cause:'JOB_TIMEOUT',message:`${job.type} did not finish within ${Math.round(timeoutMs/60000)} minutes (status ${job.status}, stage "${job.stage}").`,suggestion:'Check Production activity and the job measurements for a stalled worker.'});await sleep(500);}
}

async function orchestrate(store:Store,runId:string,projectId:string,changed:()=>void,signal:AbortSignal){
 let run=readRun(store,projectId,runId);
 const update=(patch:Partial<AutoRun>)=>{run=saveRun(store,{...run,...patch});changed();return run;};
 const begin=(stage:AutoStageName,detail:string):AutoStage=>{const value:AutoStage={stage,status:'RUNNING',startedAt:now(),endedAt:null,durationMs:null,detail};update({stages:[...run.stages.filter(s=>s.stage!==stage),value]});return value;};
 const end=(value:AutoStage,status:AutoStage['status'],detail:string,extra:Partial<AutoStage>={})=>{const endedAt=now();update({stages:run.stages.map(s=>s.stage===value.stage?{...s,...extra,status,endedAt,durationMs:Date.parse(endedAt)-Date.parse(value.startedAt!),detail}:s)});};
 // The voice is checked before the Director plans, so a retired voice model can never stop a run halfway (2026-10-11).
 if(run.input.narrationMode==='NARRATED'){const switched=await new TtsService(store,ttsRootFor(store)).ensureVoiceAvailable(signal);if(switched)store.audit('AUTO_VOICE_REPLACED',{projectId,runId,from:switched.from,to:switched.to});}
 const jobStage=async(stage:AutoStageName,detail:string,enqueue:(attempt:number)=>{id:string},retryable=true)=>{
  const value=begin(stage,detail),jobIds:string[]=[];
  for(let attempt=0;attempt<2;attempt++){const job=enqueue(attempt);jobIds.push(job.id);
   // The running stage names its job at once, so its live progress (render %,
   // voice, music) reaches the screen while it works — not only after it ended.
   update({stages:run.stages.map(s=>s.stage===stage&&s.status==='RUNNING'?{...s,jobIds:[...jobIds]}:s)});changed();const done=await waitForJob(store,job.id,signal);
   if(done.status==='SUCCEEDED'){end(value,'DONE',detail,{jobIds,jobWallTimeMs:jobIds.reduce((n,id)=>n+(jobWallMs(store,id)??0),0)});return done;}
   // One retry for a transient media failure only. Policy, rights, approval and deterministic input-validation failures
   // (timeline fit, layout, mismatched assets) would fail identically, so they never retry.
   const policy=/APPROVAL|RIGHTS|PROVENANCE|STALE|PRIVACY|REQUIRED|INVALID|OVERFLOW|MISMATCH|AMBIGUOUS|CANCELLED|^QA_/.test(done.error??'');
   if(attempt===0&&retryable&&!policy&&done.status==='FAILED'){update({counters:{...run.counters,deterministicRetries:run.counters.deterministicRetries+1},earlierFailures:[...(run.earlierFailures??[]),{at:now(),stage,cause:done.error??done.status,message:`${done.type} ${done.status}${done.diagnostic?`: ${done.diagnostic}`:''}`.slice(0,600),jobIds:[done.id],resolvedBy:'AUTOMATIC_RETRY'}]});continue;}
   end(value,'FAILED',`${done.type} ${done.status} (${done.error??'no error code'}); the cause is in the error below`,{jobIds});
   throw new StageFailure({stage,field:`job ${done.id} (${done.type})`,cause:done.error??done.status,message:done.diagnostic?`${done.type} ${done.status} (${done.error??'no error code'}): ${done.diagnostic}`:`${done.type} ended ${done.status} with ${done.error??'no error code'} at stage "${done.stage}".`,suggestion:stage==='RENDER'?'Press Try again: rendering resumes from the saved plan, voice and music mix (no new Director call). If it fails the same way, the exact cause is in Technical details.':stage==='MUSIC'?'Press Try again: the saved plan and voice are reused and only the music mix runs again. If it fails the same way, check the music rights and measured tracks.':'Inspect the job diagnostics for this stage.'});}
  throw new Error('unreachable');
 };
 try{
  let versionId:string,production:ReturnType<typeof trustedNarrationForVersion>,directorCompileTimings:{compileMs:number;narrationMeasureMs:number}|null=null;const approvals=new ApprovalStore(store);
  const resume=run.resumeFrom&&run.versionId?run.resumeFrom:null;
  if(resume){versionId=run.versionId!;update({resumeFrom:null});}
  else{
  // ── Music pool ("Pick for me"): free/open instrumental tracks prepared locally so the Director can choose sections ──
  if(run.input.musicMode==='AUTO'&&!run.stages.some(s=>s.stage==='MUSIC_POOL'&&(s.status==='DONE'||s.status==='SKIPPED'))){
   const poolStage=begin('MUSIC_POOL','Preparing music the Director can choose from');
   try{const out=await autoMusicPool(store,projectId,run.input.contentType,signal,detail=>{run=saveRun(store,{...run,stages:run.stages.map(s=>s.stage==='MUSIC_POOL'?{...s,detail}:s)});changed();});
    const ids=out.pool.map(t=>t.id).slice(0,MAX_V2_MUSIC_POOL);update({input:{...run.input,musicTrackIds:ids}});
    end(poolStage,out.pool.length?'DONE':'SKIPPED',out.skipped==='COMMERCIAL_MODE'?'Commercial mode: only rights-reviewed music is used':out.pool.length?`${out.pool.length} track(s) available: ${out.pool.length-out.added} reused already checked, ${out.added} new free track(s) prepared${out.searchReused?' (music search reused)':''}`:'No suitable free music was found; the video will have no music');update({cost:{director:null,narration:null,...run.cost,music:{tracks:out.pool.length,reused:out.pool.length-out.added,added:out.added,note:'Free/open-licensed tracks; no charge. License records kept per track.'}}});}
   catch(error){if(signal.aborted)throw error;end(poolStage,'SKIPPED',`Music search failed (${error instanceof AppError?error.code:'network'}); continuing without new music`);}
  }
  // ── Director: one semantic planning request (at most one bounded semantic repair inside it) ──
  const directorStage=begin('DIRECTOR',`Director Plan V2 with ${run.input.provider}`);
  const prepared=await prepareRecord(store,projectId,{mode:'PLAN',provider:run.input.provider,packageIds:run.input.packageIds,musicTrackIds:run.input.musicTrackIds,narrationMode:run.input.narrationMode,targetPlatforms:run.input.targetPlatforms,contentType:run.input.contentType,audience:run.input.audience,feedback:directorFeedback(run),planFormat:'V2',evidenceExtensionsUsed:run.counters.evidenceExtensions>0?1:0,autoProductionId:run.id,priorPlanRunId:run.revision?.priorPlanRunId??null});
  update({directorRunIds:[...run.directorRunIds,prepared.id],counters:{...run.counters,directorRequests:run.counters.directorRequests+1}});
  if(prepared.status==='BLOCKED'||!prepared.requestHash){end(directorStage,'FAILED',prepared.error?.message??'Preparation blocked');throw new StageFailure({stage:'DIRECTOR_PREPARE',field:prepared.error?.code??'context',cause:prepared.error?.code??'DIRECTOR_PREPARATION_BLOCKED',message:prepared.error?.message??'The Director request could not be prepared.',suggestion:prepared.error?.code==='EGRESS_PRIVACY_PENDING'?'Share the evidence frames with this provider first (step 3).':prepared.error?.code==='SOURCE_RIGHTS_REQUIRED'?'Record source rights first (step 2).':'Resolve the named context problem; no provider call was made.'});}
  let directorRecord=prepared.status==='VALIDATED'?readDirectorRun(store,projectId,prepared.id):null;
  if(!directorRecord){const dispatched=await dispatchPrepared(store,projectId,prepared.id,prepared.requestHash,changed);if(!dispatched.job){const blocked=readDirectorRun(store,projectId,prepared.id);end(directorStage,'FAILED',blocked.error?.message??'Provider blocked');throw new StageFailure({stage:'DIRECTOR',field:'provider',cause:blocked.error?.code??'PROVIDER_BLOCKED',message:blocked.error?.message??'The provider is not eligible.',suggestion:'Run the provider live proof in Settings → Providers & readiness, then start again.'});}
   await waitForJob(store,dispatched.job.id,signal);directorRecord=readDirectorRun(store,projectId,prepared.id);}
  const checkpoint=directorRecord.checkpoint,log=(checkpoint?.callLog??[]).map(entry=>({runId:directorRecord!.id,provider:directorRecord!.input.provider,model:run.input.model??null,effort:run.input.effort??null,...entry}));
  update({directorCalls:[...run.directorCalls,...log],counters:{...run.counters,directorCalls:run.counters.directorCalls+(directorRecord.cacheParentRunId?0:checkpoint?.callsUsed??0),semanticRepairCalls:run.counters.semanticRepairCalls+log.filter(l=>l.reason==='SEMANTIC_REPAIR').length}});
  if(directorRecord.status!=='VALIDATED'){const result=directorRecord.result as {issues?:{code:string;path:string;message?:string}[];responseExcerpt?:string}|null;end(directorStage,'FAILED',directorRecord.error?.message??directorRecord.status);const issue=result?.issues?.[0];throw new StageFailure({stage:'DIRECTOR',field:issue?`${issue.path||'response'} (${issue.code})`:directorRecord.error?.code??directorRecord.status,cause:directorRecord.error?.code??directorRecord.status,message:`${directorRecord.error?.message??'The Director request did not validate.'}${issue?.message?` First issue: ${issue.message}`:''}`,suggestion:directorRecord.status==='PAUSED_QUOTA'?'Wait for the subscription quota reset or switch to another enabled provider.':result?.responseExcerpt?`The bounded rejected response is stored on Director run ${directorRecord.id}.`:'Inspect the Director run record.'});}
  const response=directorRecord.response;
  if(response?.type==='EVIDENCE_EXTENSION'){end(directorStage,'DONE',`Evidence extension requested for ${response.sceneIds.join(', ')}`);if(run.counters.evidenceExtensions>=1)throw new StageFailure({stage:'DIRECTOR',field:'type',cause:'EVIDENCE_EXTENSION_LIMIT',message:'A second evidence extension was requested.',suggestion:'The validator should refuse this; plan with the extended evidence.'});update({status:'WAITING_OWNER',evidenceExtension:{sceneIds:response.sceneIds,reason:response.reason}});return;}
  end(directorStage,'DONE',`${response?.type} validated; ${checkpoint?.callsUsed??0} provider call(s)${directorRecord.cacheParentRunId?' (reused validated response, no call)':''}`);
  {const calls=directorRecord.cacheParentRunId?[]:log,sum=(key:'inputTokens'|'outputTokens'|'cachedInputTokens')=>{const values=calls.map(c=>c.usage?.[key]);return values.length&&values.every(v=>typeof v==='number')?(values as number[]).reduce((a,b)=>a+b,0):null;};
   const fallback=(directorRecord.result as {completion?:{usage?:Record<string,number|null>}}|null)?.completion?.usage??null,single=calls.length===1&&!calls[0].usage&&fallback;
   update({cost:{narration:null,music:null,...run.cost,director:{provider:directorRecord.input.provider,model:run.input.model??null,calls:calls.length,images:calls.reduce((n,c)=>n+(c.images??0),0),inputTokens:single?fallback.inputTokens??null:sum('inputTokens'),outputTokens:single?fallback.outputTokens??null:sum('outputTokens'),cachedInputTokens:single?fallback.cachedInputTokens??null:sum('cachedInputTokens'),billing:'SUBSCRIPTION_QUOTA',estimatedApiUsd:null,actualChargeUsd:null,note:directorRecord.cacheParentRunId?'Reused a validated plan: no provider call, no quota used.':'Counts against the provider subscription quota. No per-call charge is reported by the CLI, so no money figure is shown; token counts are the provider\'s own report.'}}});}
  // ── Deterministic compile (already executed inside the Director job with measured narration; zero AI calls) ──
  const report=directorRecord.compileReport as {explanations?:ExplanationCoverage;corrections:Array<{code:string;path:string;detail:string}>;invariants:unknown;outputDurationUs:number;operationCount:number;compileAttempts:number;timings?:{compileMs:number;narrationMeasureMs:number}}|undefined;
  if(!directorRecord.versionId||!report)throw new StageFailure({stage:'COMPILE',field:'versionId',cause:'VERSION_MISSING',message:'The validated creative plan produced no version.',suggestion:'Inspect the Director run record and compile report.'});
  directorCompileTimings=report.timings??null;const compileStage=begin('COMPILE','Deterministic edit compiler');
  update({versionId:directorRecord.versionId,compile:{corrections:report.corrections,invariants:report.invariants,outputDurationUs:report.outputDurationUs,operationCount:report.operationCount,explanations:report.explanations??null},counters:{...run.counters,compileAttempts:run.counters.compileAttempts+report.compileAttempts,deterministicCorrections:run.counters.deterministicCorrections+report.corrections.length}});
  end(compileStage,'DONE',`${report.operationCount} operations, ${(report.outputDurationUs/1e6).toFixed(1)} s, ${report.corrections.length} deterministic corrections, ${report.compileAttempts} compile attempt(s), zero AI calls`,{durationMs:report.timings?.compileMs??null});
  versionId=directorRecord.versionId;
  if(sceneSettings(store,projectId).enabled){
   const sceneRunId=directorRecord.cacheParentRunId??directorRecord.id;const pending=sceneRecords(store,projectId).filter(r=>r.runId===sceneRunId);
   if(run.input.narrationMode==='NARRATED'&&directorRecord.context?.voiceId&&pending.some(s=>s.plan.narration)&&sceneSettings(store,projectId).allowMediaEgress){
    const measured=await new TtsService(store,ttsRootFor(store)).measureForPlanning(projectId,directorRecord.context.voiceId,pending.flatMap(s=>s.plan.narration?[s.plan.narration]:[]),signal);
    for(const scene of pending){const duration=scene.plan.narration?measured[scene.plan.narration]:0;if(duration>scene.plan.durationSeconds*1e6-300_000){const seconds=Math.ceil((duration+500_000)/1e6*30)/30;if(seconds>10){patchScene(store,projectId,scene.id,{status:'UNRESOLVED',error:'SCENE_NARRATION_EXCEEDS_SHOT_LIMIT',decision:'REMOVE'});continue;}const plan={...scene.plan,durationSeconds:seconds};patchScene(store,projectId,scene.id,{plan,cacheKey:hashJson({originalKey:scene.cacheKey,plan,measuredNarrationUs:duration})});}}
   }
   for(const scene of pending){if(sceneRecords(store,projectId).find(s=>s.id===scene.id)?.decision==='REMOVE')continue;if(!sceneSettings(store,projectId).enabled)break;const job=queueScene(store,scene);if(job){changed();await waitForJob(store,job.id,signal);}}
   if(pending.length&&sceneRecords(store,projectId).some(r=>r.runId===sceneRunId&&r.status==='ACCEPTED'&&r.decision==='KEEP')){
    const assembled=assembleSceneVersion(store,projectId,versionId,sceneRunId);versionId=assembled.id;update({versionId,compile:{...run.compile!,outputDurationUs:compileTimeline(assembled.plan,store.sources(projectId),getCompileContext(store,projectId)).durationUs}});
   }
  }
  saveVersionAudio(store,versionId,run.input.originalAudio??'OFF');
  approvals.approveStandingPreview(projectId,versionId,{autoProductionId:run.id,authorizedAt:run.authorization.authorizedAt});
  if(run.planOnly){update({status:'WAITING_OWNER',planOnly:false,planReview:{readyAt:now()}});return;}
  }
  production=trustedNarrationForVersion(store,projectId,versionId);
  if(resume!=='RENDER'){
  // ── Narration: reuse the audio measured for the compile (no second provider call) ──
  if(production?.segments.length){const tts=begin('TTS',`${production.segments.length} narration segments`);const out=await new TtsService(store,ttsRootFor(store)).generateAll(projectId,{versionId,action:'GENERATE_TTS_NARRATION_ALL'},signal);if(out.requiresTimingRevision.length){end(tts,'FAILED','Narration longer than its window');throw new StageFailure({stage:'TTS',field:`production.segments ${out.requiresTimingRevision.join(', ')}`,cause:'NARRATION_WINDOW',message:'Measured narration exceeds its compiled window.',suggestion:'Edit-compiler defect: windows must be built from the measured durations (check the TTS planning cache request hash).'});}end(tts,'DONE',`${out.generated} generated, ${out.reused} reused from the compile measurement`,{durationMs:Date.parse(now())-Date.parse(tts.startedAt!)+(resume?0:(directorCompileTimings?.narrationMeasureMs??0))});update({cost:{director:null,music:null,...run.cost,narration:{generated:out.generated,reused:out.reused,note:'Configured TTS voice; reused lines are not synthesized again. Charges, if any, are billed by the TTS provider.'}}});}
  else update({stages:[...run.stages.filter(s=>s.stage!=='TTS'),{stage:'TTS',status:'SKIPPED',startedAt:null,endedAt:null,durationMs:0,detail:'Silent plan'}]});
  // ── Multi-track music mix ──
  if(production&&productionMusicTrackIds(production).length)await jobStage('MUSIC',`${production.musicCues?.length??1} music cue(s) from ${productionMusicTrackIds(production).length} licensed track(s)`,()=>queueProductionAudio(store,projectId,versionId,key=>freshKey(store,key)),false);
  else update({stages:[...run.stages.filter(s=>s.stage!=='MUSIC'),{stage:'MUSIC',status:'SKIPPED',startedAt:null,endedAt:null,durationMs:0,detail:'No licensed music selected'}]});
  }
  // ── Render: only the version the owner approved ──
  if(run.renderApprovedFor!==versionId){update({status:'WAITING_OWNER',renderReview:{readyAt:now()}});store.audit('AUTO_WAITING_FOR_RENDER_APPROVAL',{projectId,autoProductionId:run.id,versionId});return;}
  await jobStage('RENDER','Draft preview render',attempt=>{const version=store.version(projectId,versionId);assertVersionTrustCurrent(store,projectId,versionId);approvals.require(projectId,versionId,'PLAN');store.audit('OWNER_STANDING_PREVIEW_RENDER',{actorKind:run.authorization.actorKind,versionId,planHash:version.hash,autoProductionId:run.id,attempt});// The key carries the current mix, so a remade mix (Try again after an audio failure) renders again instead of
   // reusing the render of the old mix, which the checks then reject as STALE_PRODUCTION. The mastering profile is in the key too: a
   // corrected final sound step renders again instead of reusing a preview the peak check already rejected.
   const mixRow=store.db.prepare('SELECT json FROM production_audio WHERE version_id=?').get(versionId) as {json:string}|undefined,mixSha=mixRow?String(JSON.parse(mixRow.json).sha256??'').slice(0,16):'';
   return store.enqueue(projectId,'RENDER',{versionId},freshKey(store,`${projectId}:render:${versionId}:${version.hash}${mixSha?`:mix${mixSha}`:''}:${MASTER_PROFILE}`));});
  const version=store.version(projectId,versionId);update({previewAssetId:version.previewId??null});
  // ── Automated QA ──
  const qa=new QaService(store);let qaReportId:string|null=null;
  await jobStage('QA','Local media QA',()=>{const queued=qa.queue(projectId,{versionId,planHash:version.hash});qaReportId=queued.report.id;return queued.job;});
  const qaReport=qa.reports(projectId).find(r=>r.id===qaReportId)!,failures=qaReport.checks.filter(c=>c.status==='FAIL'||c.status==='BLOCKED'),warnings=qaReport.checks.filter(c=>c.status==='WARNING').length,audio=qaAudio(qaReport.checks),explainedStill=qaReport.checks.filter(c=>c.id.startsWith('static-')&&c.status==='PASS').length;
  run=saveRun(store,{...run,stages:run.stages.map(s=>s.stage==='QA'?{...s,detail:`Local media QA · final preview ${audio.integratedLufs??'—'} LUFS integrated, ${audio.truePeakDbtp??'—'} dBTP true peak${audio.loudnessRangeLu!==null?`, ${audio.loudnessRangeLu} LU range`:''}`}:s)});
  store.audit('AUTO_PRODUCTION_QA_AUDIO',{projectId,autoProductionId:run.id,versionId,previewAssetId:version.previewId,qaReportId,...audio});
  const extra:Array<{id:string;label:string;detail:string}>=[];
  if(production?.segments.length&&!qaReport.checks.some(c=>c.id==='audio-presence'&&c.status==='PASS'))extra.push({id:'auto-narration-audio',label:'Narration audio',detail:'The plan has narration but the rendered file has no passing audio stream.'});
  const dark=qaReport.checks.filter(c=>c.id.startsWith('black-')).reduce((n,c)=>n+Math.max(0,(c.endUs??0)-(c.timeUs??0)),0);if(dark>qaReport.durationUs*0.5)extra.push({id:'auto-black-output',label:'Mostly dark output',detail:`${(dark/1e6).toFixed(1)} s of ${(qaReport.durationUs/1e6).toFixed(1)} s is dark.`});
  const all=[...failures.map(c=>({id:c.id,label:c.label,detail:c.detail})),...extra];
  // Report 2026-10-13 #9: technical and content quality are separate. Content faults the compiler or the local edit checks know
  // about (an unconfirmed target, a mark that outlives its action, a step the recording never shows) make the preview
  // "needs review" with the exact items, instead of a plain pass.
  const contentChecks=['edit-target-alignment','edit-stale-marks','edit-overlay-places'],review=[...(run.compile?.explanations?.reviewItems??[]),...qaReport.checks.filter(c=>contentChecks.includes(c.id)&&c.status==='WARNING').map(c=>`${c.label}: ${c.detail}`)].slice(0,20);
  update({qaReportId,qa:{status:all.length?'FAIL':review.length?'NEEDS_REVIEW':warnings?'WARNING':'PASS',failures:all,warnings,audio,explainedStill,review}});
  if(all.length)throw new StageFailure({stage:'QA',field:all[0].id,cause:'QA_FAILED',message:`${all[0].label}: ${all[0].detail}`,suggestion:'Open the QA report for the exact measurement; the preview is kept for inspection but not ready for approval.'});
  update({status:'PREVIEW_READY',error:null});
  store.audit('AUTO_PRODUCTION_PREVIEW_READY',{projectId,autoProductionId:run.id,versionId,previewAssetId:version.previewId,directorCalls:run.counters.directorCalls,integratedLufs:audio.integratedLufs,truePeakDbtp:audio.truePeakDbtp,permitsPublishing:false});
 }catch(error){
  const detail:AutoError=error instanceof StageFailure?error.detail:{stage:run.stages.find(s=>s.status==='RUNNING')?.stage??'AUTO',field:error instanceof AppError?error.code:'exception',cause:error instanceof AppError?error.code:'UNEXPECTED',message:error instanceof Error?error.message.slice(0,600):String(error),suggestion:'This is an unexpected application error; the full stack is in the controller log.'};
  if(!(error instanceof StageFailure)&&!(error instanceof AppError))console.error('[auto-production]',error);
  update({status:detail.cause==='CANCELLED'?'CANCELLED':'FAILED',error:detail,stages:run.stages.map(s=>s.status==='RUNNING'?{...s,status:'FAILED',endedAt:now(),durationMs:Date.now()-Date.parse(s.startedAt!),detail:`Stopped (${detail.cause}); the cause is in the error below`}:s)});
 }finally{active.delete(runId);}
}
const ttsRoots=new WeakMap<Store,string>();export const ttsRootFor=(store:Store)=>ttsRoots.get(store)??process.cwd();

/** Director hook: narration measured for an auto production the owner explicitly started (never for other runs). */
export function autoNarrationMeasurer(store:Store,secretsRoot?:string){
 return async(projectId:string,autoProductionId:string,texts:string[],voiceId:string,signal?:AbortSignal)=>{migrate(store);const run=readRun(store,projectId,autoProductionId);if(run.status==='CANCELLED')throw new AppError('CANCELLED','The automatic production this plan belongs to was cancelled; narration was not measured.',409);if(run.status!=='RUNNING'||run.authorization.scope!=='PREVIEW_RENDER_AND_CONFIGURED_TTS_ONLY')throw new AppError('AUTO_AUTHORIZATION_REQUIRED','Narration is measured only for a running automatic production the owner started.',409);const started=Date.now(),tts=new TtsService(store,secretsRoot??process.cwd()),durationsUs=await tts.measureForPlanning(projectId,voiceId,texts,signal),speechRuns=await tts.speechRunsForPlanning(projectId,voiceId,texts,signal);narrationMeasureMs.set(autoProductionId,Date.now()-started);return {durationsUs,speechRuns};};
}
export const narrationMeasureMs=new Map<string,number>();

/** Creates and starts one automatic production run (the owner's explicit Produce action authorizes preview render + configured TTS only). */
function createRun(store:Store,projectId:string,input:AutoRun['input'],agent:string|null,changed:()=>void,extra:Partial<AutoRun>={},stagesOverride?:AutoStage[]){
 migrate(store);if(runs(store,projectId).some(r=>r.status==='RUNNING'))throw new AppError('AUTO_ALREADY_RUNNING','An automatic production is already running for this project.',409);
  const project=store.project(projectId);
  const importJob=store.jobs(projectId).find(j=>j.type==='IMPORT'&&j.status==='SUCCEEDED'),evidence=store.db.prepare('SELECT json FROM auto_evidence WHERE project_id=? ORDER BY rowid DESC').all(projectId).map(row=>JSON.parse(String(row.json)) as {jobId:string;visualAnalysisMs:number;packageId:string|null;extension:boolean;createdAt:string});
  const used=evidence.filter(e=>!e.packageId||input.packageIds.includes(e.packageId)),evidenceJobs=used.map(e=>e.jobId);
  const at=now(),stages:AutoStage[]=[
   {stage:'INGEST',status:importJob?'DONE':'SKIPPED',startedAt:null,endedAt:null,durationMs:importJob?jobWallMs(store,importJob.id):null,detail:importJob?'Source import (measured import job)':'Source was imported before measurements existed',jobIds:importJob?[importJob.id]:[]},
   {stage:'EVIDENCE',status:used.length?'DONE':'SKIPPED',startedAt:null,endedAt:null,durationMs:used.length?used.reduce((n,e)=>n+e.visualAnalysisMs+(jobWallMs(store,e.jobId)??0),0):null,detail:used.length?`${used.length} preprocessing pass(es): screen analysis + one sanitized frame package`:'Evidence prepared outside the automatic flow',jobIds:evidenceJobs}];
  const run:AutoRun={...{parentRunId:null,revision:null,reused:[],approvedAt:null},id:randomUUID(),projectId,createdAt:at,updatedAt:at,status:'RUNNING',input,authorization:{actorKind:project.evidenceClass==='TEST_FIXTURE'?'TEST':'OWNER',authorizedAt:at,scope:'PREVIEW_RENDER_AND_CONFIGURED_TTS_ONLY',permitsPublishing:false,delegatedAgent:agent},stages:stagesOverride??stages,counters:{directorRequests:0,directorCalls:0,semanticRepairCalls:0,evidenceExtensions:used.filter(e=>e.extension).length,evidencePackages:input.packageIds.length,compileAttempts:0,deterministicCorrections:0,deterministicRetries:0},directorCalls:[],directorRunIds:[],versionId:null,previewAssetId:null,qaReportId:null,qa:null,compile:null,evidenceExtension:null,error:null};
  Object.assign(run,extra);saveRun(store,run);store.audit('AUTO_PRODUCTION_AUTHORIZED',{projectId,autoProductionId:run.id,provider:input.provider,model:input.model,effort:input.effort,parentRunId:run.parentRunId??null,scope:run.authorization.scope,permitsPublishing:false,delegatedAgent:agent});
  const controller=new AbortController();active.set(run.id,controller);void orchestrate(store,run.id,projectId,changed,controller.signal);changed();return run;
}
/** Where a stopped run can continue from its saved version: audio for a failure after compile, rendering for render/QA. */
export function resumeStage(run:Pick<AutoRun,'status'|'versionId'|'error'|'stages'>):'AUDIO'|'RENDER'|null{
 if(run.status!=='FAILED'||!run.versionId||!run.error)return null;
 if(run.error.cause==='INTERRUPTED'){const done=(stage:string)=>run.stages.some(s=>s.stage===stage&&(s.status==='DONE'||s.status==='SKIPPED'));return done('MUSIC')&&done('TTS')?'RENDER':done('COMPILE')?'AUDIO':null;}
 // A QA failure of the audio (true peak, loudness) is fixed by mixing again, not by rendering the same mix again.
 if(run.error.stage==='QA'&&/^audio/.test(run.error.field??''))return 'AUDIO';
 return RESUME_FROM[run.error.stage]??null;
}
const agentOf=(headers:Record<string,unknown>)=>typeof headers['x-avf-agent']==='string'?headers['x-avf-agent'].slice(0,80):null;

export function registerAutoProduction(app:FastifyInstance,store:Store,changed:()=>void,options:{secretsRoot?:string;cancelJob?:(jobId:string)=>void}={}){
 if(options.cancelJob)jobCancellers.set(store,options.cancelJob);
 migrate(store);if(options.secretsRoot)ttsRoots.set(store,options.secretsRoot);
 // Runs never resume silently after a restart: a provider request may have been sent.
 for(const project of store.projects())for(const run of runs(store,project.id))if(run.status==='RUNNING')saveRun(store,{...run,status:'FAILED',stages:run.stages.map(st=>st.status==='RUNNING'?{...st,status:'FAILED',detail:'Stopped: the application closed during this step'}:st),error:{stage:run.stages.find(s=>s.status==='RUNNING')?.stage??'AUTO',field:'controller',cause:'INTERRUPTED',message:'The application stopped during this automatic production.',suggestion:'Press Try again: a compiled plan, recorded voice and finished mix are reused and only the unfinished steps run; before the plan exists, a validated Director response is reused without a new call.'}});
 app.get<{Params:{id:string}}>('/api/projects/:id/auto',async req=>{const projectId=uuid.parse(req.params.id);if(setupNeeded(store,projectId))kickSetup(store,projectId,changed);return setupState(store,projectId);});
 /** Step: one preprocessing pass — screen analysis, deterministic scene manifest and one evidence package (≤ 48 frames). */
 app.post<{Params:{id:string}}>('/api/projects/:id/auto/evidence',async req=>{const projectId=uuid.parse(req.params.id),body=z.object({sourceId:uuid,extendPackageId:uuid.optional(),sceneIds:z.array(z.string().regex(/^S\d{2,3}$/)).max(6).optional()}).strict().parse(req.body);const out=await prepareEvidence(store,projectId,body);changed();return out;});
 /** Step: the owner's guided consent — share exactly these reviewed frames (and optionally their notes) with the provider. */
 app.post<{Params:{id:string}}>('/api/projects/:id/auto/share',async req=>{const projectId=uuid.parse(req.params.id),body=z.object({packageId:uuid,provider:providerNameSchema,reviewedArtifactHashes:z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).max(256),includeObservations:z.boolean().default(false),confirmed:z.literal(true)}).strict().parse(req.body),pack=new TrustStore(store).package(projectId,body.packageId);const grant=new TrustStore(store).approveEgress(projectId,{packageId:pack.id,packageHash:pack.hash,provider:body.provider,reviewedArtifactHashes:body.reviewedArtifactHashes,includeObservations:body.includeObservations,confirmed:true});changed();return grant;});
 /** Step: "Produce preview". The owner's one explicit action; runs to a watchable preview or one precise error. */
 app.post<{Params:{id:string}}>('/api/projects/:id/auto/produce',async req=>{const projectId=uuid.parse(req.params.id),input=ProduceInput.parse(req.body);return createRun(store,projectId,input,agentOf(req.headers),changed);});
 /** After an evidence extension: continue with the merged package (counts as the single extension round). */
 app.post<{Params:{id:string;runId:string}}>('/api/projects/:id/auto/:runId/continue',async req=>{const projectId=uuid.parse(req.params.id),prior=readRun(store,projectId,uuid.parse(req.params.runId)),body=z.object({packageIds:z.array(uuid).min(1).max(4)}).strict().parse(req.body);if(prior.status!=='WAITING_OWNER')throw new AppError('AUTO_NOT_WAITING','This run is not waiting for evidence.',409);const run=saveRun(store,{...prior,status:'RUNNING',input:{...prior.input,packageIds:body.packageIds},evidenceExtension:null,counters:{...prior.counters,evidenceExtensions:prior.counters.evidenceExtensions+1,evidencePackages:body.packageIds.length}});const controller=new AbortController();active.set(run.id,controller);void orchestrate(store,run.id,projectId,changed,controller.signal);changed();return run;});
 /** "Try again" after a render or QA failure: resume the same run at RENDER from its saved version, measured narration
  * and completed mix. No Director call, TTS or mix is repeated; publishing stays owner-only. */
 /** Plan first → go ahead: voice, music, render and checks for the reviewed plan (no new Director call). */
 /** The owner approves rendering the edit they watched: voice and music are already made. */
 app.post<{Params:{id:string;runId:string}}>('/api/projects/:id/auto/:runId/render',async req=>{
  const projectId=uuid.parse(req.params.id);migrate(store);let prior=readRun(store,projectId,uuid.parse(req.params.runId));
  // The screen can name an edit that a save has just replaced: the newest edit is what the owner
  // means. If it is waiting, it is rendered; if it is still being made (or already rendering), that is not an error.
  const newest=runs(store,projectId)[0];
  if(!(prior.status==='WAITING_OWNER'&&prior.renderReview)&&newest&&newest.id!==prior.id){
   if(newest.status==='WAITING_OWNER'&&newest.renderReview)prior=newest;else if(newest.status==='RUNNING')return newest;}
  if(prior.status==='RUNNING'&&prior.renderApprovedFor&&prior.renderApprovedFor===prior.versionId)return prior;
  const runId=prior.id;
  if(prior.status!=='WAITING_OWNER'||!prior.renderReview||!prior.versionId||active.has(runId))throw new AppError('AUTO_NOT_WAITING_FOR_RENDER','This edit is not waiting to be rendered.',409);
  if(runs(store,projectId).some(r=>r.status==='RUNNING'))throw new AppError('AUTO_ALREADY_RUNNING','Wait for the current production to finish.',409);
  store.audit('OWNER_RENDER_APPROVED',{projectId,autoProductionId:runId,versionId:prior.versionId,actorKind:'OWNER'});
  const run=saveRun(store,{...prior,status:'RUNNING',resumeFrom:'RENDER',renderReview:null,renderApprovedFor:prior.versionId});const controller=new AbortController();active.set(run.id,controller);void orchestrate(store,run.id,projectId,changed,controller.signal);changed();return run;
 });
 app.post<{Params:{id:string;runId:string}}>('/api/projects/:id/auto/:runId/go',async req=>{
  const projectId=uuid.parse(req.params.id),runId=uuid.parse(req.params.runId);z.object({}).strict().parse(req.body??{});const prior=readRun(store,projectId,runId);
  if(prior.status!=='WAITING_OWNER'||!prior.planReview||!prior.versionId||active.has(runId))throw new AppError('AUTO_NOT_PLANNED','This production is not waiting for plan review.',409);
  const run=saveRun(store,{...prior,status:'RUNNING',resumeFrom:'AUDIO',planReview:null});const controller=new AbortController();active.set(run.id,controller);void orchestrate(store,run.id,projectId,changed,controller.signal);changed();return run;
 });
 app.post<{Params:{id:string;runId:string}}>('/api/projects/:id/auto/:runId/resume',async req=>{const projectId=uuid.parse(req.params.id),runId=uuid.parse(req.params.runId);z.object({}).strict().parse(req.body??{});const prior=readRun(store,projectId,runId);
  const from=resumeStage(prior);
  if(prior.status!=='FAILED'||!prior.versionId||!from||active.has(runId))throw new AppError('AUTO_NOT_RESUMABLE','Only a run that stopped after its plan was compiled can resume from its saved version.',409);
  if(prior.versionId!==store.versions(projectId)[0]?.id)throw new AppError('AUTO_NOT_RESUMABLE','A newer version exists; start a new production instead.',409);
  const earlier:EarlierFailure={at:prior.updatedAt,stage:prior.error!.stage,cause:prior.error!.cause,message:prior.error!.message.slice(0,600),jobIds:prior.stages.find(s=>s.stage===prior.error!.stage)?.jobIds??[],resolvedBy:'RESUME'};
  const run=saveRun(store,{...prior,status:'RUNNING',error:null,resumeFrom:from,resumes:(prior.resumes??0)+1,earlierFailures:[...(prior.earlierFailures??[]),earlier],previewAssetId:null,qa:null,qaReportId:null});
  store.audit('AUTO_PRODUCTION_RESUMED',{projectId,autoProductionId:run.id,versionId:run.versionId,fromStage:from,failedStage:prior.error?.stage??null,failedCause:prior.error?.cause??null,permitsPublishing:false});
  const controller=new AbortController();active.set(run.id,controller);void orchestrate(store,run.id,projectId,changed,controller.signal);changed();return run;});
 app.post<{Params:{id:string;runId:string}}>('/api/projects/:id/auto/:runId/cancel',async req=>{const projectId=uuid.parse(req.params.id),runId=uuid.parse(req.params.runId);readRun(store,projectId,runId);active.get(runId)?.abort();return {status:'CANCELLING'};});
 /** Watch → Approve: the owner listened to and watched the exact preview; records the mix review and content approval. Never publishes. */
 app.post<{Params:{id:string;runId:string}}>('/api/projects/:id/auto/:runId/approve',async req=>{
  const projectId=uuid.parse(req.params.id),run=readRun(store,projectId,uuid.parse(req.params.runId)),body=z.object({assetHash:z.string().regex(/^[a-f0-9]{64}$/),watched:z.literal(true),listened:z.literal(true)}).strict().parse(req.body);
  if(run.status!=='PREVIEW_READY'||!run.versionId||!run.previewAssetId)throw new AppError('PREVIEW_REQUIRED','Only a ready preview can be approved.',409);
  if(store.project(projectId).evidenceClass!=='REAL_OWNER_MEDIA')throw new AppError('OWNER_REVIEW_REQUIRED','Content approval records a real owner review.',403);
  const asset=store.asset(run.previewAssetId);if(asset.sha256!==body.assetHash)throw new AppError('STALE_RENDER','Approve the exact preview you watched.',409);
  const mix=store.db.prepare('SELECT json FROM production_audio WHERE project_id=? AND version_id=?').get(projectId,run.versionId);
  if(mix){const value=JSON.parse(String(mix.json));if(value.listeningStatus!=='REVIEWED'){value.listeningStatus='REVIEWED';value.review={id:randomUUID(),audioSha256:value.sha256,createdAt:now(),actorKind:'OWNER',listened:true};store.db.prepare('UPDATE production_audio SET json=? WHERE project_id=? AND version_id=?').run(JSON.stringify(value),projectId,run.versionId);store.audit('OWNER_MIX_REVIEW',{projectId,versionId:run.versionId,audioSha256:value.sha256,reviewId:value.review.id,via:'AUTO_PREVIEW_WATCH'});}}
  const approvals=new ApprovalStore(store),version=store.version(projectId,run.versionId);
  const record=approvals.approve(projectId,{scope:'CONTENT',action:'APPROVE_EXACT_RENDER',versionId:version.id,planHash:version.hash,expectedLatestVersionId:store.versions(projectId)[0].id,expectedRevision:approvals.revision(projectId),requestId:randomUUID(),assetId:asset.id,assetHash:asset.sha256});
  saveRun(store,{...readRun(store,projectId,run.id),approvedAt:now()});
  changed();return {approval:record,published:false};
 });
 // ── Simple mode (ADR-030) ────────────────────────────────────────────────────────────────────────────────────────────
 app.get('/api/workspace/policy',async()=>readWorkspacePolicy(store));
 app.post('/api/workspace/policy',async req=>{const value=updateWorkspacePolicy(store,req.body);changed();return value;});
 /** Automatic (not a click): applies the workspace policies the owner already decided and starts local frame preparation.
  * `retry` (true or one recording id) prepares again a recording whose preparation failed. */
 app.post<{Params:{id:string}}>('/api/projects/:id/auto/prepare',async req=>{const projectId=uuid.parse(req.params.id),body=z.object({retry:z.union([z.boolean(),uuid]).optional()}).strict().parse(req.body??{});kickSetup(store,projectId,changed,body.retry??undefined);return setupState(store,projectId);});
 /** Order, names, descriptions and inclusion of the project's recordings. Applies to new productions only (runs freeze theirs). */
 app.post<{Params:{id:string}}>('/api/projects/:id/auto/collection',async req=>{const projectId=uuid.parse(req.params.id);migrate(store);store.project(projectId);saveCollection(store,projectId,req.body);kickSetup(store,projectId,changed);return setupState(store,projectId);});
 /** Delete a video / recording from the project. It leaves the project's Media, the Director's
  * media and every later edit; the file itself stays in the app's store while another project or a finished version uses it. */
 app.post<{Params:{id:string;sourceId:string}}>('/api/projects/:id/sources/:sourceId/remove',async req=>{const projectId=uuid.parse(req.params.id),sourceId=uuid.parse(req.params.sourceId);migrate(store);store.project(projectId);
  if(!store.sources(projectId).some(s=>s.id===sourceId))throw new AppError('SOURCE_NOT_FOUND','That video is not in this project.',404);
  if(store.jobs(projectId).some(j=>['RUNNING','QUEUED'].includes(j.status)&&['IMPORT','ANALYZE','REVIEWED_EVIDENCE','RENDER','DIRECTOR','QA','PRODUCTION_AUDIO','TTS'].includes(j.type)))throw new AppError('SOURCE_BUSY','This project is working on its videos right now. Wait until it finishes, then delete.',409);
  store.db.transaction(()=>{store.db.prepare('DELETE FROM project_sources WHERE project_id=? AND asset_id=?').run(projectId,sourceId);store.updateProject(projectId,{sourceCount:store.sources(projectId).length});})();
  store.audit('SOURCE_REMOVED',{projectId,sourceId});kickSetup(store,projectId,changed);changed();return setupState(store,projectId);});
 /** Manual source-rights confirmation, shown only while the workspace policy is off; covers every included recording. */
 app.post<{Params:{id:string}}>('/api/projects/:id/auto/rights',async req=>{
  const projectId=uuid.parse(req.params.id),body=z.object({confirmed:z.literal(true),rememberForWorkspace:z.boolean().default(false)}).strict().parse(req.body),included=includedSources(store,projectId);
  if(!included.length)throw new AppError('MISSING_SOURCE','Upload a recording first.',409);
  if(store.project(projectId).evidenceClass!=='REAL_OWNER_MEDIA')throw new AppError('OWNER_REVIEW_REQUIRED','Source rights for test media are recorded in the fixture lab.',403);
  const trust=new TrustStore(store);
  for(const {source} of included)if(!trust.state(projectId).rights.some(r=>r.sourceId===source.id&&r.sourceSha256===source.sha256&&r.permitted))trust.recordRights(projectId,{sourceId:source.id,sourceSha256:source.sha256,permitted:true,statement:OWNER_RECORDINGS_STATEMENT,confirmed:true});
  if(body.rememberForWorkspace)updateWorkspacePolicy(store,{ownerRecordings:true,confirmed:true});
  kickSetup(store,projectId,changed);return setupState(store,projectId);
 });
 /** Style & preferences (saved per project; data for the Director, never an approval). */
 app.post<{Params:{id:string}}>('/api/projects/:id/auto/style',async req=>{
  const projectId=uuid.parse(req.params.id),body=StyleInput.parse(req.body);migrate(store);store.project(projectId);
  const pool=new Set(listApprovedMusic(store,projectId).map(m=>m.id));if(body.music.mode==='CHOSEN'&&(!body.music.trackIds.length||body.music.trackIds.some(id=>!pool.has(id)&&pickStatus(store,projectId,id).status!=='PREPARING')))throw new AppError('MUSIC_NOT_LICENSED','Choose tracks from this project\'s licensed music.',409);
  const value:Style={...body,savedAt:now()};store.db.prepare('INSERT INTO auto_style VALUES(?,?) ON CONFLICT(project_id) DO UPDATE SET json=excluded.json').run(projectId,JSON.stringify(value));changed();return value;
 });
 /** Director choices for Simple mode: the exact model each enabled provider will use (its current live proof), proven models and honoured effort levels. */
 app.get<{Params:{id:string}}>('/api/projects/:id/auto/providers',async req=>{
  const projectId=uuid.parse(req.params.id);store.project(projectId);const native=new NativeAuthorityStore(store),policy=projectDirectorPolicy(store,projectId),workspace=readWorkspacePolicy(store),proofs=native.liveProofs();
  const providers=await Promise.all(builtinRegistry().providers.filter(p=>p.capabilities.vision&&p.capabilities.structuredOutput&&policy.enabledProviders.includes(p.id)).map(async p=>{
   const capability=(await native.authority(p.id).catch(()=>null))?.capability??null;
   return {id:p.id,label:p.label,activeModel:capability?.model??null,lastModel:native.lastModel(p.id),provenModels:[...new Set(proofs.filter(x=>x.provider===p.id&&x.status==='PASSED'&&x.model).map(x=>x.model as string))],efforts:[...(TRANSPORT_EFFORTS[p.transport]??[])],remembered:workspace.rememberedProviders.some(r=>r.provider===p.id&&r.model===(capability?.model??null))};}));
  // Settings → AI & Models → Who does each job: the default Director when this project has not chosen its own.
  const job=roleAssignments(store).director??null;
  return {providers,reasoningEffort:policy.reasoningEffort,defaultProvider:job?.providerId??null,defaultModel:job?.model??null};
 });
 /** The models a Director provider's own CLI lists as eligible (read-only local listing; picking one still needs its live test). */
 app.get<{Params:{provider:string};Querystring:{refresh?:string}}>('/api/providers/:provider/models',async req=>{const definition=builtinRegistry().providers.find(p=>p.id===providerNameSchema.parse(req.params.provider));if(!definition)throw new AppError('UNKNOWN_PROVIDER','This provider is not registered.',404);return listDirectorModels(definition,store.root,req.query.refresh==='1');});
 /**
  * "Produce video": the owner's one action. Records the sharing authorization for exactly the prepared frames with the chosen
  * provider (the sentence next to the button states it), applies the chosen effort, then starts the run. No separate consent page.
  */
 app.post<{Params:{id:string}}>('/api/projects/:id/auto/start',async req=>{
  const projectId=uuid.parse(req.params.id),body=z.object({confirmedSharing:z.literal(true),rememberProvider:z.boolean().default(false),planOnly:z.boolean().default(false),direction:z.string().trim().max(20000).optional()}).strict().parse(req.body);migrate(store);
  const style=readStyle(store,projectId);if(!style?.confirmed)throw new AppError('STYLE_REQUIRED','Choose the style for this video first.',409);
  if(runs(store,projectId).some(r=>r.status==='RUNNING'))throw new AppError('AUTO_ALREADY_RUNNING','A production is already running for this project.',409);
  // Every included recording, in the owner's order, with its prepared frames (each within its share of the frame limit).
  const included=includedSources(store,projectId),budget=frameBudget(included.length);
  if(!included.length)throw new AppError('MISSING_SOURCE','Upload a recording first.',409);
  if(included.length>MAX_RECORDINGS)throw new AppError('TOO_MANY_RECORDINGS',`At most ${MAX_RECORDINGS} recordings can go into one video; exclude one.`,409);
  const packs=included.map(({item,source},i)=>{const pack=readyPackage(store,projectId,source.id,budget);if(!pack)throw new AppError('FRAMES_NOT_READY',`Recording ${i+1} (${item.label??source.name}) is still being prepared. Produce becomes available when every included recording is ready.`,409);return pack;});
  const policy=projectDirectorPolicy(store,projectId);if(!policy.enabledProviders.includes(style.provider))throw new AppError('PROVIDER_DISABLED',`${style.provider} is not enabled for this project (Settings › Providers).`,409);
  const registryEntry=builtinRegistry().providers.find(p=>p.id===style.provider),model=(await new NativeAuthorityStore(store).authority(style.provider).catch(()=>null))?.capability.model??null;
  // The nearest effort the exact model accepts (its own catalog) is applied.
  const listed=registryEntry?(await listDirectorModels(registryEntry,store.root).catch(()=>null))?.models.find(m=>m.id===model):undefined,efforts:readonly string[]=listed?.efforts.length?listed.efforts:registryEntry?TRANSPORT_EFFORTS[registryEntry.transport]??[]:[],effort=nearestEffort(style.effort,efforts);
  const trust=new TrustStore(store);
  for(const pack of packs){trust.approveEgress(projectId,{packageId:pack.id,packageHash:pack.hash,provider:style.provider,reviewedArtifactHashes:[...new Set(pack.manifest.artifacts.map(a=>a.sha256))],includeObservations:false,confirmed:true});
   store.audit('AUTO_PRODUCE_SHARING_AUTHORIZED',{projectId,packageId:pack.id,sourceId:pack.sourceId,provider:style.provider,model,frames:pack.images.filter(i=>i.kind!=='CONTACT_SHEET').length,via:'PRODUCE_VIDEO_BUTTON',remembered:body.rememberProvider,mediaSent:false});}
  if(body.rememberProvider)rememberProvider(store,style.provider,model);
  setProjectReasoningEffort(store,projectId,effort);
  if(style.music.mode==='CHOSEN')for(const id of style.music.trackIds)await ensurePicked(store,projectId,id).catch(()=>{/* not usable: the plan runs without it */});
  const pool=listApprovedMusic(store,projectId).map(m=>m.id),musicTrackIds=style.music.mode==='AUTO'?eligibleMusic(store,projectId,pool.filter(id=>isMusicTrack(store,id)),style.contentType).slice(0,MAX_V2_MUSIC_POOL):style.music.mode==='CHOSEN'?style.music.trackIds.filter(id=>pool.includes(id)):[];
  // The collection (order, owner names) is frozen in the run: later changes affect new productions only.
  const input=ProduceInput.parse({provider:style.provider,packageIds:packs.map(p=>p.id),collection:included.map(({item})=>({sourceId:item.sourceId,label:item.label,description:item.description})),originalAudio:style.originalAudio??'OFF',musicTrackIds,musicMode:style.music.mode,narrationMode:style.narrationMode,targetPlatforms:style.targetPlatforms,contentType:style.contentType,audience:style.audience,direction:style.direction,model,effort,authorizePreview:true});
  return createRun(store,projectId,body.direction?{...input,direction:[input.direction?.slice(0,Math.max(0,19990-body.direction.length)),body.direction].filter(Boolean).join('\n\n').slice(0,20000)}:input,agentOf(req.headers),changed,body.planOnly?{planOnly:true}:{});
 });
 /** "GLM needs N more frames — Continue?": one click prepares them (per recording the Director named), authorizes exactly the new packages and continues the same run. */
 app.post<{Params:{id:string;runId:string}}>('/api/projects/:id/auto/:runId/extend',async req=>{
  const projectId=uuid.parse(req.params.id),prior=readRun(store,projectId,uuid.parse(req.params.runId));z.object({confirmedSharing:z.literal(true)}).strict().parse(req.body);
  if(prior.status!=='WAITING_OWNER'||!prior.evidenceExtension)throw new AppError('AUTO_NOT_WAITING','This production is not waiting for more frames.',409);
  const plan=extensionPlan(store,projectId,prior),sceneIds=prior.evidenceExtension.sceneIds;
  const jobs:Array<{index:number;jobId:string}>=[];for(const p of plan){const {job}=await prepareEvidence(store,projectId,{sourceId:p.source.id,extendPackageId:p.pack.id,sceneIds:p.sceneIds,maxFrames:p.maxFrames});jobs.push({index:p.index,jobId:job.id});}
  const at=now();let run=saveRun(store,{...prior,status:'RUNNING',error:null,stages:[...prior.stages.filter(s=>s.stage!=='EVIDENCE'),{stage:'EVIDENCE',status:'RUNNING',startedAt:at,endedAt:null,durationMs:null,detail:`Preparing more frames for ${sceneIds.length} scene(s)`,jobIds:jobs.map(j=>j.jobId)}]});
  const controller=new AbortController();active.set(run.id,controller);changed();
  void (async()=>{
   try{
    const packageIds=[...prior.input.packageIds],trust=new TrustStore(store);
    for(const {index,jobId} of jobs){
     const done=await waitForJob(store,jobId,controller.signal);if(done.status!=='SUCCEEDED')throw new StageFailure({stage:'EVIDENCE',field:`job ${done.id}`,cause:done.error??done.status,message:`Preparing the extra frames ended ${done.status}.`,suggestion:'Try Continue again; the earlier frames are unchanged.'});
     const record=evidenceRecords(store,projectId).find(r=>r.jobId===jobId),resolved=record?resolveEvidence(store,projectId,record):null;if(!resolved?.packageId)throw new StageFailure({stage:'EVIDENCE',field:'package',cause:'PACKAGE_MISSING',message:'The extra frames were prepared but no frame set was recorded.',suggestion:'Try Continue again.'});
     const pack=trust.package(projectId,resolved.packageId);
     trust.approveEgress(projectId,{packageId:pack.id,packageHash:pack.hash,provider:prior.input.provider,reviewedArtifactHashes:[...new Set(pack.manifest.artifacts.map(a=>a.sha256))],includeObservations:false,confirmed:true});
     store.audit('AUTO_EXTENSION_SHARING_AUTHORIZED',{projectId,autoProductionId:prior.id,packageId:pack.id,sourceId:pack.sourceId,provider:prior.input.provider,sceneIds,via:'CONTINUE_BUTTON',mediaSent:false});
     packageIds[index]=pack.id;
    }
    run=readRun(store,projectId,prior.id);const ended=now();
    saveRun(store,{...run,input:{...run.input,packageIds},evidenceExtension:null,counters:{...run.counters,evidenceExtensions:run.counters.evidenceExtensions+1,evidencePackages:packageIds.length},stages:run.stages.map(s=>s.stage==='EVIDENCE'?{...s,status:'DONE',endedAt:ended,durationMs:Date.parse(ended)-Date.parse(at),detail:`Extra frames prepared and shared for ${sceneIds.length} scene(s)`}:s)});changed();
    await orchestrate(store,prior.id,projectId,changed,controller.signal);
   }catch(error){
    active.delete(prior.id);const detail:AutoError=error instanceof StageFailure?error.detail:{stage:'EVIDENCE',field:'exception',cause:error instanceof AppError?error.code:'UNEXPECTED',message:error instanceof Error?error.message.slice(0,600):String(error),suggestion:'Try Continue again.'};
    const latest=readRun(store,projectId,prior.id);saveRun(store,{...latest,status:detail.cause==='CANCELLED'?'CANCELLED':'FAILED',error:detail,stages:latest.stages.map(s=>s.status==='RUNNING'?{...s,status:'FAILED',endedAt:now(),detail:detail.message.slice(0,300)}:s)});changed();
   }
  })();
  return run;
 });
 /**
  * "Request changes": a child run that keeps the frames, the sharing grant, the scene analysis and the music pool, and
  * sends the Director the plan the owner watched plus the requested change. Unchanged narration lines are reused by
  * exact-text cache; music placement, render and checks rerun because they depend on the new timeline.
  */
 app.post<{Params:{id:string;runId:string}}>('/api/projects/:id/auto/:runId/revise',async req=>{
  const projectId=uuid.parse(req.params.id),prior=readRun(store,projectId,uuid.parse(req.params.runId)),body=z.object({feedback:z.string().trim().min(3).max(20000)}).strict().parse(req.body);
  if(prior.status!=='PREVIEW_READY'||!prior.versionId)throw new AppError('PREVIEW_REQUIRED','Changes can be requested on a finished preview.',409);
  const priorPlanRunId=[...prior.directorRunIds].reverse().find(id=>{try{const r=readDirectorRun(store,projectId,id);return r.status==='VALIDATED'&&r.response?.type==='CREATIVE_PLAN';}catch{return false;}});
  if(!priorPlanRunId)throw new AppError('PRIOR_PLAN_INVALID','The plan behind this preview is not available for revision.',409);
  const frames=prior.input.packageIds.reduce((n,id)=>n+new TrustStore(store).package(projectId,id).images.filter(i=>i.kind!=='CONTACT_SHEET').length,0),recordings=prior.input.packageIds.length;
  const stages:AutoStage[]=[...prior.stages.filter(s=>s.stage==='INGEST'),{stage:'EVIDENCE',status:'DONE',startedAt:null,endedAt:null,durationMs:0,detail:`Reused from the previous version: the same ${frames} frames${recordings>1?` of ${recordings} recordings`:''}, no new sharing`,jobIds:[]}];
  const reused=['Recording analysis and scenes',`${frames} prepared frames`,`Frame sharing with ${prior.input.provider}`,'Licensed music pool'];
  return createRun(store,projectId,{...prior.input},agentOf(req.headers),changed,{parentRunId:prior.id,revision:{feedback:body.feedback,priorPlanRunId},reused,counters:{...prior.counters,directorRequests:0,directorCalls:0,semanticRepairCalls:0,compileAttempts:0,deterministicCorrections:0,deterministicRetries:0}},stages);
 });
}

/** The run that made a version's preview (newest first), for edits based on that version. */
/** The latest productions in one line each (for the chat's memory of what happened). */
export function recentRunsSummary(store:Store,projectId:string){migrate(store);return runs(store,projectId).slice(0,5).map(r=>({at:r.updatedAt,status:r.status,director:r.input.provider,model:r.input.model??null,stoppedAt:r.error?.stage??null,error:r.error?`${r.error.cause}: ${r.error.message}`.slice(0,300):null,draftReady:!!r.previewAssetId}));}
export function runForVersion(store:Store,projectId:string,versionId:string){migrate(store);return runs(store,projectId).find(r=>r.versionId===versionId)??null;}
/** A newly saved edit replaces the one waiting for render approval (that one is kept as cancelled, nothing is lost). */
function supersedeWaiting(store:Store,projectId:string){migrate(store);for(const r of runs(store,projectId))if(r.status==='WAITING_OWNER'&&(r.renderReview||r.planReview))saveRun(store,{...r,status:'CANCELLED',renderReview:null,planReview:null});}
export function productionRunning(store:Store,projectId:string){migrate(store);return runs(store,projectId).some(r=>r.status==='RUNNING');}
/** A project cut entirely by hand has no earlier production: export needs no style or Director settings, so a plain silent template stands in. */
function blankManualTemplate(store:Store,projectId:string):AutoRun{
 const at=now(),project=store.project(projectId),style=readStyle(store,projectId);
 return {id:randomUUID(),projectId,createdAt:at,updatedAt:at,status:'CANCELLED',input:{provider:style?.provider??('opencode' as never),packageIds:[],collection:[],originalAudio:'FULL',musicTrackIds:[],narrationMode:'NO_NARRATION',targetPlatforms:['YOUTUBE'],contentType:'TUTORIAL',audience:'General viewers',direction:null,musicMode:'NONE',model:null,effort:null,authorizePreview:true},authorization:{actorKind:project.evidenceClass==='TEST_FIXTURE'?'TEST':'OWNER',authorizedAt:at,scope:'PREVIEW_RENDER_AND_CONFIGURED_TTS_ONLY',permitsPublishing:false,delegatedAgent:null},stages:[],counters:{directorRequests:0,directorCalls:0,semanticRepairCalls:0,evidenceExtensions:0,evidencePackages:0,compileAttempts:0,deterministicCorrections:0,deterministicRetries:0},directorCalls:[],directorRunIds:[],versionId:null,previewAssetId:null,qaReportId:null,qa:null,compile:null,evidenceExtension:null,error:null};
}
/** ADR-031: a draft cut by hand from the recordings (no draft yet): silent unless the owner adds narration later; render and checks only. */
export function startManualRun(store:Store,projectId:string,versionId:string,notes:string[],changed:()=>void,sourceAudio?:'OFF'|'UNDER_NARRATION'|'FULL'){
 migrate(store);supersedeWaiting(store,projectId);const template=runs(store,projectId)[0]??blankManualTemplate(store,projectId);
 const at=now(),run:AutoRun={...template,id:randomUUID(),createdAt:at,updatedAt:at,parentRunId:null,status:'RUNNING',versionId,previewAssetId:null,qaReportId:null,qa:null,approvedAt:null,error:null,resumeFrom:'AUDIO',revision:null,ownerEdit:{notes},renderApprovedFor:null,renderReview:null,directorRunIds:[],directorCalls:[],compile:null,sourceUsage:undefined,earlierFailures:[],resumes:0,authorization:{...template.authorization,authorizedAt:at},stages:template.stages.filter(s=>s.stage==='INGEST')};
 saveVersionAudio(store,versionId,sourceAudio??(run.input.originalAudio==='OFF'||!run.input.originalAudio?'FULL':run.input.originalAudio));saveRun(store,run);new ApprovalStore(store).approveStandingPreview(projectId,versionId,{autoProductionId:run.id,authorizedAt:at});
 const controller=new AbortController();active.set(run.id,controller);void orchestrate(store,run.id,projectId,changed,controller.signal);changed();return run;
}
/** ADR-031: an owner-edited version becomes a new draft — voice (exact-text cache), music, render and checks; no Director call. */
export function startOwnerEditRun(store:Store,projectId:string,baseVersionId:string,versionId:string,notes:string[],changed:()=>void,sourceAudio?:'OFF'|'UNDER_NARRATION'|'FULL'){
 supersedeWaiting(store,projectId);
 const prior=runForVersion(store,projectId,baseVersionId);if(!prior)throw new AppError('EDIT_BASE_RUN_MISSING','Edit a draft made in this workspace.',409);
 const at=now(),run:AutoRun={...prior,id:randomUUID(),createdAt:at,updatedAt:at,parentRunId:prior.id,status:'RUNNING',versionId,previewAssetId:null,qaReportId:null,qa:null,approvedAt:null,error:null,resumeFrom:'AUDIO',revision:null,ownerEdit:{notes},renderApprovedFor:null,renderReview:null,authorization:{...prior.authorization,authorizedAt:at},stages:prior.stages.filter(s=>!['TTS','MUSIC','RENDER','QA'].includes(s.stage))};
 // The owner's sound choice (recordings' own sound off / under narration / full) stays with the drafts made from this one.
 if(sourceAudio)run.input={...run.input,originalAudio:sourceAudio};
 saveVersionAudio(store,versionId,run.input.originalAudio??'OFF');saveRun(store,run);new ApprovalStore(store).approveStandingPreview(projectId,versionId,{autoProductionId:run.id,authorizedAt:at});
 const controller=new AbortController();active.set(run.id,controller);void orchestrate(store,run.id,projectId,changed,controller.signal);changed();return run;
}
/** Owner scene controls make a new preview run; final content approval is never carried forward. */
export async function rebuildScenePreview(store:Store,projectId:string,sceneRunId:string,changed:()=>void){
 const prior=runs(store,projectId).find(r=>r.directorRunIds.includes(sceneRunId)||r.directorRunIds.some(id=>{try{return readDirectorRun(store,projectId,id).cacheParentRunId===sceneRunId;}catch{return false;}}));
 if(!prior)throw new AppError('SCENE_PREVIEW_WORKFLOW_MISSING','Produce a draft through the workspace before changing inserts.',409);
 if(runs(store,projectId).some(r=>r.status==='RUNNING'))throw new AppError('SCENE_DRAFT_BUSY','Wait for the current draft production.',409);
 const scene=sceneRecords(store,projectId).find(r=>r.runId===sceneRunId);if(!scene)throw new AppError('SCENE_PLAN_MISSING','No scene plan belongs to this draft.');
 const version=assembleSceneVersion(store,projectId,scene.baseVersionId,sceneRunId),at=now(),run:AutoRun={...prior,id:randomUUID(),createdAt:at,updatedAt:at,parentRunId:prior.id,status:'RUNNING',versionId:version.id,previewAssetId:null,qaReportId:null,qa:null,approvedAt:null,error:null,resumeFrom:'AUDIO',authorization:{...prior.authorization,authorizedAt:at},stages:prior.stages.filter(s=>!['TTS','MUSIC','RENDER','QA'].includes(s.stage))};
 saveVersionAudio(store,version.id,run.input.originalAudio??'OFF');saveRun(store,run);new ApprovalStore(store).approveStandingPreview(projectId,version.id,{autoProductionId:run.id,authorizedAt:at});
 const controller=new AbortController();active.set(run.id,controller);void orchestrate(store,run.id,projectId,changed,controller.signal);changed();return run;
}
