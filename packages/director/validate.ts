import {createHash} from 'node:crypto';
import {compilePlan,editPlan,type EditPlan,type Source} from '../core/contracts.js';
import {validateNumericClaim} from '../understanding/logic.js';
import {ContextSchema,ResponseSchema,PROPOSAL_CARD_CONTRACT,MUSIC_CUE_LIMITS,type RequestContext,type DirectorResponse,type Operation,type MusicCue} from './schemas.js';
import type {CompileContext} from '../timeline/types.js';
import {checkCreativePlan,type V2Issue} from './plan-v2.js';
import {compileCreativePlan,EditCompileError,type EditCompilerReport,type ProductionOut} from '../timeline/edit-compiler.js';

export interface ValidationIssue {code:string;path:string;message:string}
export type ValidationResult={ok:true;response:DirectorResponse;corePlan:EditPlan|null;requiresOwnerReview:true;scope:'STRUCTURE_REFERENCES_AND_RECORDED_FACT_CONSISTENCY';/** Director Plan V2: production and diagnostics built by the deterministic edit compiler. */production?:ProductionOut;compileReport?:EditCompilerReport;semanticNotes?:V2Issue[]}|{ok:false;issues:ValidationIssue[];repairable:boolean;/** Deterministic compile failure: never sent back to a Director. */compileError?:{stage:string;field:string;cause:string;message:string;suggestion:string}};
/** Options for deterministic V2 compilation: measured narration durations keyed by the exact spoken text. */
export interface ValidateOptions{narrationUs?:Record<string,number>;/** Measured speech runs of each narration text's retained audio (local silence detection). */narrationRuns?:Record<string,Array<{startUs:number;endUs:number}>>;/** First Director answer only: time-budget overruns are repairable (fatal); later they are compiler notes. */strictBudgets?:boolean}
class Invalid extends Error{constructor(public code:string,public path:string,message:string){super(message);}}
/** All presentation problems at once, so one repair call can fix every one of them. */
class InvalidMany extends Error{constructor(public issues:Invalid[]){super(issues.map(i=>i.message).join(' '));}}
function reject(code:string,path:string,message:string):never{throw new Invalid(code,path,message);}
const sec=(us:number)=>`${(us/1e6).toFixed(2)} s`;
const musicCleared=(context:Pick<RequestContext,'musicCandidates'|'policyMode'>,id:string)=>context.musicCandidates.find(m=>m.id===id&&(m.rightsStatus==='VERIFIED'||m.rightsStatus==='INFORMATIONAL'&&(context.policyMode??'development_personal')==='development_personal'));
/** Every problem with sectional music cues at once: supplied rights-cleared tracks only, inside the output clock, inside the measured track from its offset, and at most a bounded two-track crossfade where cues meet. */
export function musicCueIssues(context:Pick<RequestContext,'musicCandidates'|'policyMode'>,selection:{musicCandidateId:string|null;musicCues?:MusicCue[]},path:string,outputDurationUs:number|null):ValidationIssue[]{
 const cues=selection.musicCues??[],issues:ValidationIssue[]=[],add=(code:string,at:string,message:string)=>{if(issues.length<20)issues.push({code,path:at,message});};if(!cues.length)return issues;
 if(selection.musicCandidateId)add('MUSIC_SELECTION_CONFLICT',path,'Choose either one whole-video bed in musicCandidateId or sectional musicCues (with musicCandidateId null), never both.');
 if(new Set(cues.map(c=>c.id)).size!==cues.length)add('MUSIC_CUE_DUPLICATE',path,'Each music cue needs a unique id.');
 for(const [i,cue]of cues.entries()){const at=`${path}.${i}`,length=cue.outputEndUs-cue.outputStartUs,music=musicCleared(context,cue.musicCandidateId);
  if(!music){add('MUSIC_RIGHTS',`${at}.musicCandidateId`,`Music cue ${i+1} must use one of the supplied rights-cleared musicCandidates ids.`);continue;}
  if(length<MUSIC_CUE_LIMITS.minCueUs){add('MUSIC_CUE_WINDOW',at,`Music cue ${i+1} must end after it starts and last at least ${sec(MUSIC_CUE_LIMITS.minCueUs)} (it runs ${sec(cue.outputStartUs)}–${sec(cue.outputEndUs)}).`);continue;}
  if(outputDurationUs!==null&&cue.outputEndUs>outputDurationUs)add('MUSIC_CUE_OUTSIDE_OUTPUT',at,`Music cue ${i+1} ends at ${sec(cue.outputEndUs)} but the output is ${sec(outputDurationUs)} long; end it at or before ${outputDurationUs} µs.`);
  if(cue.fadeInUs+cue.fadeOutUs>length)add('MUSIC_CUE_FADE',at,`Music cue ${i+1} fades (${sec(cue.fadeInUs)} in + ${sec(cue.fadeOutUs)} out) exceed its ${sec(length)} length.`);
  if(music.durationUs===undefined)add('MUSIC_CUE_TRACK_UNMEASURED',at,`Music cue ${i+1} uses a track without a measured duration; use musicCandidateId for a whole-video bed instead.`);
  else if(cue.sourceOffsetUs+length>music.durationUs)add('MUSIC_CUE_EXCEEDS_TRACK',at,`Music cue ${i+1} needs ${sec(length)} of track audio from offset ${sec(cue.sourceOffsetUs)}, but the track is ${sec(music.durationUs)} long (at most ${sec(Math.max(0,music.durationUs-cue.sourceOffsetUs))} from that offset). Shorten the cue, lower sourceOffsetUs or split it into another cue; music never loops.`);}
 const sorted=cues.map((cue,index)=>({cue,index})).sort((a,b)=>a.cue.outputStartUs-b.cue.outputStartUs||a.cue.outputEndUs-b.cue.outputEndUs);let prev:{cue:MusicCue;index:number}|null=null;
 for(const next of sorted){if(prev&&next.cue.outputStartUs<prev.cue.outputEndUs){const overlap=prev.cue.outputEndUs-next.cue.outputStartUs,at=`${path}.${next.index}`;
  if(next.cue.outputEndUs<=prev.cue.outputEndUs)add('MUSIC_CUE_OVERLAP',at,`Music cue ${next.index+1} lies entirely inside cue ${prev.index+1}; cues may only meet with a short crossfade.`);
  else if(overlap>MUSIC_CUE_LIMITS.maxCrossfadeUs)add('MUSIC_CUE_OVERLAP',at,`Music cues ${prev.index+1} and ${next.index+1} overlap by ${sec(overlap)}; a crossfade may overlap at most ${sec(MUSIC_CUE_LIMITS.maxCrossfadeUs)}.`);
  else if(overlap>prev.cue.fadeOutUs||overlap>next.cue.fadeInUs)add('MUSIC_CUE_CROSSFADE',at,`Music cues ${prev.index+1} and ${next.index+1} overlap by ${sec(overlap)}: the outgoing fadeOutUs and incoming fadeInUs must each be at least the overlap.`);}
  if(!prev||next.cue.outputEndUs>prev.cue.outputEndUs)prev=next;}
 return issues;
}
function rejectAll(issues:ValidationIssue[]){if(issues.length)throw new InvalidMany(issues.map(i=>new Invalid(i.code,i.path,i.message)));}
export const planHash=(plan:unknown)=>createHash('sha256').update(JSON.stringify(editPlan.parse(plan))).digest('hex');
export function parseContext(value:unknown):RequestContext{
 const context=ContextSchema.parse(value);
 if(context.chunk){const c=context.chunk;if(context.mode!=='PLAN'||context.planningStage!=='SUMMARIZE_CHUNK'||context.acceptedProposal||context.semanticShort||c.coreStartUs>=c.coreEndUs||c.windowStartUs>c.coreStartUs||c.windowEndUs<c.coreEndUs||!context.sources.some(s=>s.id===c.sourceId&&s.sha256===c.sourceSha256&&s.durationUs>=c.windowEndUs)||c.evidenceIds.some(id=>!context.evidence.some(e=>e.id===id&&e.kind==='IMAGE'&&e.sourceId===c.sourceId))||context.evidence.filter(e=>e.kind==='IMAGE').some(e=>!c.evidenceIds.includes(e.id)))throw new Error('Chunk requests need an exact source, bounded chronological window and only their submitted image package.');}
 else if(context.planningStage==='SUMMARIZE_CHUNK')throw new Error('A chunk task requires its actual immutable manifest.');
 if(context.semanticShort){const selection=context.semanticShort;if(context.mode!=='PLAN'||new Set(selection.concept.sourceIds).size!==selection.concept.sourceIds.length||selection.concept.sourceIds.some(id=>!context.sources.some(source=>source.id===id))||selection.concept.evidenceIds.some(id=>!context.evidence.some(evidence=>evidence.id===id&&selection.concept.sourceIds.includes(evidence.sourceId))))throw new Error('A semantic short must refer to actual selected sources and evidence.');}
 if(context.planningStage==='COMPILE_ACCEPTED_PROPOSAL'&&!context.acceptedProposal)throw new Error('An exact selected proposal is required.');
 for(const comment of context.reviewComments??[]){if(!context.baseVersion||comment.versionId!==context.baseVersion.id||comment.versionHash!==context.baseVersion.hash||comment.sources.some(s=>!context.sources.some(source=>source.id===s.sourceId&&s.timeUs<source.durationUs)))throw new Error('Timed feedback must match the exact base version and available sources.');}
 for(const values of [context.sources,context.evidence,context.numericFacts,context.observations,context.musicCandidates,context.costEstimates])if(new Set(values.map(v=>v.id)).size!==values.length)throw new Error('Context identifiers must be unique.');
 for(const evidence of context.evidence){const source=context.sources.find(s=>s.id===evidence.sourceId);if(!source||source.sha256!==evidence.sourceSha256||evidence.endUs<=evidence.startUs||evidence.endUs>source.durationUs)throw new Error('Evidence source identity or range is invalid.');}
 for(const fact of context.numericFacts){const evidence=context.evidence.find(e=>e.id===fact.id)||context.evidence.find(e=>e.artifactSha256===fact.artifactSha256&&e.sourceSha256===fact.sourceSha256&&e.inspectionRecordId===fact.inspectionRecordId);if(!evidence||fact.sourceSha256!==evidence.sourceSha256||fact.artifactSha256!==evidence.artifactSha256||fact.evidenceClass!==context.evidenceClass||fact.inspectionRecordId!==evidence.inspectionRecordId||({IMAGE_OBSERVATION:'IMAGE',STRUCTURED_RESULT:'STRUCTURED_RESULT',CAPTURE_EVENT:'CAPTURE_EVENT'}[fact.kind])!==evidence.kind)throw new Error('Fact evidence provenance is invalid.');}
 for(const observation of context.observations){const evidence=context.evidence.find(e=>e.id===observation.evidenceId);if(!evidence||evidence.inspectionRecordId!==observation.inspectionRecordId||({VISUAL_OBSERVATION:'IMAGE',STRUCTURED_RESULT:'STRUCTURED_RESULT',CAPTURE_EVENT:'CAPTURE_EVENT'}[observation.kind])!==evidence.kind)throw new Error('Observation evidence provenance is invalid.');}
 for(const entries of [context.functionData?.claims??[],context.functionData?.series??[]]){if(new Set(entries.map(entry=>entry.id)).size!==entries.length)throw new Error('Function data identifiers must be unique.');for(const entry of entries)if(new Set(entry.factIds).size!==entry.factIds.length||entry.factIds.some(id=>!context.numericFacts.some(fact=>fact.id===id)))throw new Error('Function data must refer only to supplied authorized facts.');}
 if(context.baseVersion){if(context.baseVersion.plan.projectId!==context.projectId||context.baseVersion.plan.evidenceClass!==context.evidenceClass||planHash(context.baseVersion.plan)!==context.baseVersion.hash)throw new Error('Base version identity, hash or supported rate is invalid.');for(const segment of context.baseVersion.plan.segments)sourceRange(context,segment.assetId,segment.inUs,segment.outUs,'baseVersion');}
 if(context.renderedReview){const r=context.renderedReview,render=context.sources.find(s=>s.id===r.renderSourceId),images=context.evidence.filter(e=>e.kind==='IMAGE');if(context.mode!=='REVIEW'||!context.baseVersion||context.baseVersion.id!==r.versionId||context.baseVersion.hash!==r.versionHash||!render||render.sha256!==r.renderSha256||context.baseVersion.plan.segments.some(segment=>segment.assetId===r.renderSourceId)||context.chunk||context.semanticShort||context.acceptedProposal||new Set(r.frameEvidenceIds).size!==r.frameEvidenceIds.length||images.length!==r.frameEvidenceIds.length||images.some(e=>e.sourceId!==r.renderSourceId||!r.frameEvidenceIds.includes(e.id)))throw new Error('A rendered-output review needs its exact version, render hash and only its extracted rendered frames.');}
 if(context.mode!=='PLAN'&&!context.baseVersion)throw new Error('Revision/review requires the exact base version.');return context;
}
function asSources(context:RequestContext):Source[]{return context.sources.map(s=>({...s,mime:'application/octet-stream',playbackId:null,thumbnailIds:[]}));}
/** Complete proposal-card fields that are safely derivable from saved trusted inputs: the requested platforms from the
 * creative context and an empty optional short-concepts list (both permitted by the schema). Treatment notes are creative
 * content and stay required; nothing else is filled, clamped or dropped here. */
function normalizeProposalCard(context:RequestContext,response:Extract<DirectorResponse,{type:'PROPOSAL'}>){
 if(!response.targetPlatforms&&context.creativeContext?.targetPlatforms.length)response.targetPlatforms=[...context.creativeContext.targetPlatforms];
 if(response.shortConcepts===undefined)response.shortConcepts=[];
}
/** Maximum distance a story-beat boundary may move to include the model's own cited evidence points. */
export const STORY_BEAT_ALIGNMENT_TOLERANCE_US=2_500_000;
/** Deterministic alignment of a story beat with the model's own citations. Every image is one sampled frame point, so a
 * beat must contain a cited point. When all cited points lie on the beat's source and only a boundary slip (within the
 * bounded tolerance) kept the interval from containing one, the nearest boundary moves minimally, clamped to the source.
 * Mixed-source citations, no same-source citations or larger slips are never corrected; they fail with the exact nearest
 * inspected points so the model repairs the range or requests more evidence. */
function alignStoryBeatToCitedEvidence(context:RequestContext,beat:{sourceId:string;inUs:number;outUs:number;evidenceIds:string[]}){
 const cited=beat.evidenceIds.map(id=>context.evidence.find(e=>e.id===id)).filter((e):e is NonNullable<typeof e>=>!!e);
 if(!cited.length||cited.some(e=>e.sourceId!==beat.sourceId))return;
 const source=context.sources.find(s=>s.id===beat.sourceId);if(!source)return;
 if(cited.some(e=>e.endUs>beat.inUs&&e.startUs<beat.outUs))return;
 const nearest=cited.reduce((best,e)=>Math.abs(e.startUs-beat.inUs)<Math.abs(e.startUs-best)?e.startUs:best,cited[0].startUs);
 const distance=nearest<beat.inUs?beat.inUs-nearest:nearest-beat.outUs;
 if(distance>STORY_BEAT_ALIGNMENT_TOLERANCE_US)return;
 if(nearest<beat.inUs)beat.inUs=Math.max(0,nearest);else beat.outUs=Math.min(source.durationUs,nearest+1);
}
function sourceRange(context:RequestContext,id:string,start:number,end:number,path:string){const source=context.sources.find(s=>s.id===id);if(!source)reject('UNKNOWN_SOURCE',path,'A referenced source does not exist in this project.');if(end<=start||end>source.durationUs)reject('SOURCE_RANGE',path,'A source interval must be nonempty and within the actual source duration.');return source;}
function evidenceRefs(context:RequestContext,ids:string[],path:string,inspected=false){
 if(new Set(ids).size!==ids.length)reject('DUPLICATE_EVIDENCE',path,'Evidence references must be unique.');
 return ids.map(id=>{const evidence=context.evidence.find(e=>e.id===id);if(!evidence)reject('UNKNOWN_EVIDENCE',path,'A referenced evidence item does not exist.');if(inspected&&(!evidence.readable||!evidence.inspectionRecordId))reject('UNINSPECTED_EVIDENCE',path,'Readable inspected evidence is required.');return evidence;});
}
const prohibitedClaim=/\b(?:guaranteed?\s+(?:(?:future|positive)\s+)?(?:profits?|returns?)|risk[- ]free|no\s+risk|always\s+wins?|100\s*%\s*(?:accurate|accuracy)|verified\s+99\s*%)/i;
const numericText=/[0-9\u0660-\u0669\u06f0-\u06f9%]/;
function draftText(text:string,path:string,knownFacts:string[]=[]){if(prohibitedClaim.test(text))reject('PROHIBITED_CLAIM',path,'Guaranteed performance or risk-free claims are prohibited.');if((numericText.test(text)||/\b(?:profitability|outperform|win rate|accuracy|returns? of|doubled? (?:money|capital))\b/i.test(text))&&!knownFacts.includes(text))reject('UNSUPPORTED_DRAFT_FACT',path,'Draft creative text cannot introduce unreferenced numerical or performance claims.');}
function validateClaims(context:RequestContext,response:DirectorResponse){
 if(!('claims'in response))return;
 if(new Set(response.claims.map(c=>c.id)).size!==response.claims.length)reject('DUPLICATE_CLAIM','claims','Claim IDs must be unique.');
 for(const [index,claim]of response.claims.entries()){
  const path=`claims.${index}`,evidence=claim.kind==='NUMERIC'?claim.evidenceIds.map(id=>{const fact=context.numericFacts.find(f=>f.id===id);const image=fact?context.evidence.find(e=>e.artifactSha256===fact.artifactSha256&&e.sourceSha256===fact.sourceSha256&&e.inspectionRecordId===fact.inspectionRecordId):null;if(!image||!image.readable||!image.inspectionRecordId)reject('UNKNOWN_EVIDENCE',path,'Numerical claims require a recorded fact and its inspected evidence.');return image;}):evidenceRefs(context,claim.evidenceIds,path,true);if(prohibitedClaim.test(claim.text))reject('PROHIBITED_CLAIM',path,'Guaranteed performance or risk-free claims are prohibited.');
  if(claim.kind==='NUMERIC'){
   if(claim.evidenceClass!==context.evidenceClass)reject('EVIDENCE_CLASS_MISMATCH',path,'A fixture claim cannot be used as real owner evidence.');
   if(evidence.some(e=>e.kind==='CAPTURE_EVENT'))reject('CLICK_IS_NOT_OUTCOME',path,'A capture event cannot establish a result metric.');
   const result=validateNumericClaim(claim,context.numericFacts);if(result.status!=='SUPPORTED_BY_RECORDED_FACTS')reject('FACT_CONSISTENCY',path,`Recorded fact validation failed: ${result.reasons.join(', ')}.`);
  }else{
   const fact=context.observations.find(f=>f.id===claim.observationId);if(!fact||fact.status!=='VERIFIED'||!fact.inspectionRecordId||fact.text!==claim.text||claim.evidenceIds.length!==1||fact.evidenceId!==claim.evidenceIds[0])reject('OBSERVATION_MISMATCH',path,'Observation claims must exactly match an inspected verified ledger statement.');
   if(context.observations.some(other=>other.evidenceId===fact.evidenceId&&other.status==='CONTRADICTORY'))reject('CONTRADICTORY_EVIDENCE',path,'A contradictory observation requires resolution before making this claim.');
  }
 }
}
function validateTrim(context:RequestContext,operation:Extract<Operation,{op:'source.trim'}>,path:string){
 const p=operation.params;sourceRange(context,p.assetId,p.inUs,p.outUs,path);const evidence=evidenceRefs(context,operation.evidenceIds,path,true);
 if(!evidence.some(e=>e.kind==='IMAGE'))reject('VISUAL_EVIDENCE_REQUIRED',path,'Source selection requires an actual inspected image, not only structured data.');if(evidence.some(e=>e.sourceId!==p.assetId||e.endUs<=p.inUs||e.startUs>=p.outUs))reject('EVIDENCE_RANGE_MISMATCH',path,'Trim evidence must overlap the referenced source interval.');
}
function validateHighlight(context:RequestContext,operation:Extract<Operation,{op:'visual.highlight'}>,plan:EditPlan,path:string){
 const compiled=compilePlan(plan,asSources(context)),p=operation.params,evidence=evidenceRefs(context,operation.evidenceIds,path,true);
 const segment=compiled.map.find(s=>p.startUs>=Math.round(s.outputStartFrame/plan.fps*1e6)&&p.endUs<=Math.round(s.outputEndFrame/plan.fps*1e6));if(!segment)reject('HIGHLIGHT_MAPPING',path,'A highlight must stay in one mapped source segment.');
 const start=segment.inUs+p.startUs-Math.round(segment.outputStartFrame/plan.fps*1e6),end=segment.inUs+p.endUs-Math.round(segment.outputStartFrame/plan.fps*1e6);
 if(evidence.some(e=>e.kind!=='IMAGE'||e.sourceId!==segment.assetId||e.startUs>start||e.endUs<end||!e.rect||p.rect.x<e.rect.x||p.rect.y<e.rect.y||p.rect.x+p.rect.w>e.rect.x+e.rect.w||p.rect.y+p.rect.h>e.rect.y+e.rect.h))reject('HIGHLIGHT_EVIDENCE',path,'Highlight coordinates and duration need inspected image-region evidence covering the mapped interval. A sampled point is not interval verification.');
}
function compileOperations(context:RequestContext,title:string,operations:Operation[]){
 const trims=operations.filter((op):op is Extract<Operation,{op:'source.trim'}>=>op.op==='source.trim'),highlights=operations.filter((op):op is Extract<Operation,{op:'visual.highlight'}>=>op.op==='visual.highlight');
 for(const [i,op]of trims.entries())validateTrim(context,op,`operations.${i}`);
 const plan=compilePlan({schemaVersion:'1.0',projectId:context.projectId,evidenceClass:context.evidenceClass,title,segments:trims.map(op=>({...op.params,rate:1})),highlights:highlights.map(op=>op.params),width:1280,height:720,fps:30},asSources(context)).plan;
 for(const [i,op]of highlights.entries())validateHighlight(context,op,plan,`highlights.${i}`);return plan;
}
function validateTimeline(context:RequestContext,planInput:EditPlan,operationEvidence:Record<string,string[]>|undefined,compileContext?:CompileContext){autoCorrectTimeline(context,planInput);
 if(planInput.projectId!==context.projectId||planInput.evidenceClass!==context.evidenceClass)reject('PROJECT_MISMATCH','timeline','Timeline must belong to the trusted project and evidence class.');
 for(const [index,segment]of planInput.segments.entries()){sourceRange(context,segment.assetId,segment.inUs,segment.outUs,`timeline.segments.${index}`);if(!segmentSeen(context,segment)){const seen=context.evidence.filter(e=>e.kind==='IMAGE'&&e.sourceId===segment.assetId&&e.readable&&e.inspectionRecordId).map(e=>e.startUs).sort((a,b)=>Math.abs(a-segment.inUs)-Math.abs(b-segment.inUs)).slice(0,4).sort((a,b)=>a-b);reject('MISSING_EVIDENCE',`timeline.segments.${index}`,`Source selections require overlapping inspected evidence; no inspected frame lies in ${(segment.inUs/1e6).toFixed(1)}–${(segment.outUs/1e6).toFixed(1)} s. Nearest inspected frames (exact inUs/outUs values): ${seen.map(t=>`${t} µs`).join(', ')||'none'}. Extend the segment to include one or merge it with a neighbour.`);}}
 const operations=planInput.operations??[];if(operationEvidence)fillOperationEvidence(context,planInput,operationEvidence);if(operations.length&&(!operationEvidence||Object.keys(operationEvidence).length!==operations.length))reject('MISSING_EVIDENCE','operationEvidence','Every executable operation requires explicit recorded evidence references.');
 for(const operation of operations){const ids=operationEvidence?.[operation.id];if(!ids)reject('MISSING_EVIDENCE',`operationEvidence.${operation.id}`,'Operation evidence is missing.');const refs=evidenceRefs(context,ids,`operationEvidence.${operation.id}`,true),assetId='assetId'in operation.params?operation.params.assetId:null;if(assetId&&refs.some(e=>e.sourceId!==assetId))reject('EVIDENCE_RANGE_MISMATCH',`operationEvidence.${operation.id}`,'Operation evidence belongs to a different source.');if('content'in operation.params&&operation.params.content.kind==='CREATIVE')draftText(operation.params.content.text,`timeline.operations.${operation.id}.content`);}
 if(operationEvidence&&Object.keys(operationEvidence).some(id=>!operations.some(op=>op.id===id)))reject('UNKNOWN_OPERATION_EVIDENCE','operationEvidence','Evidence cannot refer to an absent operation.');
 const compiled=compilePlan(planInput,asSources(context),compileContext),budget=planOperationBudget(compiled.durationUs);if(operations.length>budget)reject('PLAN_TOO_LARGE','timeline.operations',`Use at most ${budget} timeline operations for this ${Math.round(compiled.durationUs/1e6)} s output (one per 2.5 s, minimum 12); merge or drop minor overlays.`);checkPresentation(context,planInput,compiled);return compiled.plan;
}
export const MAX_TARGET={w:0.45,h:0.2},MAX_CONCURRENT_OVERLAYS=2,MAX_STATIC_OUTPUT_US=5_000_000,MAX_BLANK_OUTPUT_US=1_000_000;
/** Presentation rules measured on the first real review; they apply to every provider's plan. */
function checkPresentation(context:RequestContext,planInput:EditPlan,compiled:ReturnType<typeof compilePlan>){
 const found:Invalid[]=[],flag=(code:string,path:string,message:string)=>{if(found.length<20)found.push(new Invalid(code,path,message));};
 const operations=planInput.operations??[];
 for(const operation of operations)if((operation.op==='visual.highlight'||operation.op==='visual.callout')&&(operation.params.rect.w>MAX_TARGET.w||operation.params.rect.h>MAX_TARGET.h))flag('TARGET_TOO_BROAD',`timeline.operations.${operation.id}`,`Point at the single control being explained: a highlight or callout target is at most ${MAX_TARGET.w*100}% wide and ${MAX_TARGET.h*100}% tall.`);
 // Overlays the local screen analysis would drop (empty space, outside the page, or about to change) are removed by the
 // compiler and recorded in visualAdjustments. They are not rejected: one mis-aimed overlay must not cost a repair call or
 // fail an otherwise valid plan (first real run 2, 2026-09-28).
 const overlays=compiled.effects.filter(e=>['visual.highlight','visual.callout','visual.arrow','visual.dim_surroundings'].includes(e.operation.op));
 for(const effect of overlays)if(overlays.filter(other=>other.startFrame<=effect.startFrame&&other.endFrame>effect.startFrame).length>MAX_CONCURRENT_OVERLAYS)flag('COMPETING_OVERLAYS',`timeline.operations.${effect.operation.id}`,`At most ${MAX_CONCURRENT_OVERLAYS} highlights/callouts may be visible together; show one idea at a time.`);
 if(context.planningStage==='COMPILE_ACCEPTED_PROPOSAL'){
  const texts=operations.filter(op=>op.op.startsWith('text.')&&op.op!=='text.subtitle')as Array<{op:string;params:{startUs:number;endUs:number}}>;
  if(!texts.some(op=>op.op==='text.title'&&op.params.startUs<=1_000_000))flag('OPENING_CONTEXT_REQUIRED','timeline.operations','Open with a text.title in the first second stating what the viewer will achieve.');
  if(!texts.some(op=>['text.cta','text.lower_third','text.chapter','text.title'].includes(op.op)&&op.params.endUs>=compiled.durationUs-500_000))flag('CLOSING_REQUIRED','timeline.operations','End with a short recap or next step (text.cta, text.lower_third or text.chapter) that stays until the final frame.');
 }
 for(const [index,segment]of planInput.segments.entries()){const screen=context.sources.find(s=>s.id===segment.assetId)?.screen;if(!screen)continue;
  const overlap=(i:{startUs:number;endUs:number})=>Math.max(0,Math.min(segment.outUs,i.endUs)-Math.max(segment.inUs,i.startUs))/segment.rate;
  for(const blank of screen.blankIntervalsUs)if(segment.rate<3&&overlap(blank)>MAX_BLANK_OUTPUT_US)flag('BLANK_FOOTAGE',`timeline.segments.${index}`,`Source ${Math.round(blank.startUs/1e5)/10}–${Math.round(blank.endUs/1e5)/10} s is a loading or empty screen: cut it or play it at 3× or faster.`);
  for(const still of screen.staticIntervalsUs)if(segment.rate<1.5&&overlap(still)-overlayCoverUs(planInput,index,still)>MAX_STATIC_OUTPUT_US)flag('PACING_TOO_SLOW',`timeline.segments.${index}`,`Source ${Math.round(still.startUs/1e5)/10}–${Math.round(still.endUs/1e5)/10} s does not change: keep at most ${MAX_STATIC_OUTPUT_US/1e6} s of it at normal speed (trim it or speed it up).`);
 }

 if(found.length)throw new InvalidMany(found);
}
/** Bounded plan size for every provider: large plans time out and are hard to review. */
export const planOperationBudget=(durationUs:number)=>Math.max(12,Math.ceil(durationUs/2_500_000));
const cueTracks=(cues?:MusicCue[])=>JSON.stringify([...new Set((cues??[]).map(c=>c.musicCandidateId))].sort());
function checkResponse(context:RequestContext,response:DirectorResponse,compileContext?:CompileContext):EditPlan|null{
 // The accepted proposal fixes title, voice and music exactly; copy them rather than spend a repair call on a paraphrase.
 // An empty cue list means no cues; drop it so the recorded production hash is identical to one without the field.
 if((response.type==='PROPOSAL')&&!response.musicCues?.length)delete response.musicCues;if((response.type==='EDIT_PLAN'||response.type==='REVISION_PATCH')&&response.production&&!response.production.musicCues?.length)delete response.production.musicCues;
 if(context.acceptedProposal&&response.type==='EDIT_PLAN'){const selected=context.acceptedProposal;response.title=selected.title;if(response.timeline)response.timeline.title=selected.title;if(response.production){response.production.voiceId=selected.voiceId;response.production.musicCandidateId=selected.musicCandidateId;if(!selected.musicCues?.length)delete response.production.musicCues;else if(!response.production.musicCues?.length)response.production.musicCues=structuredClone(selected.musicCues);}}
 if(response.projectId!==context.projectId||response.requestId!==context.requestId)reject('REQUEST_MISMATCH','','Response belongs to another project or request.');
 const allowed=context.planningStage==='SUMMARIZE_CHUNK'?['NEED_EVIDENCE','NEED_OWNER_INPUT','CHUNK_SUMMARY']:context.mode==='PLAN'?['NEED_EVIDENCE','NEED_OWNER_INPUT','PROPOSAL','EDIT_PLAN']:context.mode==='REVISE'?['NEED_EVIDENCE','NEED_OWNER_INPUT','REVISION_PATCH']:['NEED_EVIDENCE','NEED_OWNER_INPUT','REVIEW'];
 if(!allowed.includes(response.type))reject('RESPONSE_MODE','','This response type is not permitted for the requested task.');validateClaims(context,response);
 if(context.planningStage==='PROPOSE'&&response.type==='EDIT_PLAN')reject('PROPOSAL_SELECTION_REQUIRED','type','Return a proposal for owner selection before compiling its exact script into a plan.');
 if(context.planningStage==='COMPILE_ACCEPTED_PROPOSAL'&&response.type==='PROPOSAL')reject('ACCEPTED_PROPOSAL_COMPILE_REQUIRED','type','Compile the selected exact proposal, or ask for missing evidence or a material unresolved answer.');
 if(response.type==='EDIT_PLAN'&&context.acceptedProposal){const selected=context.acceptedProposal,production=response.production;if(response.title!==selected.title||!production||production.voiceId!==selected.voiceId||production.musicCandidateId!==selected.musicCandidateId||cueTracks(production.musicCues)!==cueTracks(selected.musicCues)||production.segments.length!==selected.narration.length||production.segments.some((segment,index)=>segment.text!==selected.narration[index].text||JSON.stringify(segment.claimIds)!==JSON.stringify(selected.narration[index].claimId?[selected.narration[index].claimId]:[])))reject('ACCEPTED_PROPOSAL_CHANGED','production','The executable plan must preserve the selected exact title, narration, voice and music. Request a new proposal to change them.');for(const claim of selected.claims)if(!response.claims.some(item=>JSON.stringify(item)===JSON.stringify(claim)))reject('ACCEPTED_PROPOSAL_CHANGED','claims','Selected factual claims must remain exact.');}
 if('production'in response&&response.production){const production=response.production;if(production.narrationMode!==context.narrationMode||production.voiceId!==context.voiceId)reject('VOICE_SUBSTITUTION','production','Keep the exact configured narration mode and voice.');if(new Set(production.segments.map(s=>s.id)).size!==production.segments.length)reject('DUPLICATE_SEGMENT','production.segments','Narration segment identifiers must be unique.');for(const segment of production.segments){if(segment.claimIds.length){if(segment.claimIds.length!==1||!response.claims.some(claim=>claim.id===segment.claimIds[0]&&claim.text===segment.text))reject('SCRIPT_CLAIM_MISMATCH','production.segments','Factual narration must exactly match one validated claim.');}else draftText(segment.text,'production.segments');}if(production.musicCandidateId&&!context.musicCandidates.some(m=>m.id===production.musicCandidateId&&(m.rightsStatus==='VERIFIED'||m.rightsStatus==='INFORMATIONAL'&&(context.policyMode??'development_personal')==='development_personal')))reject('MUSIC_RIGHTS','production.musicCandidateId','Only a trusted rights-cleared music record may be selected.');}
 if(response.type==='EDIT_PLAN'&&context.narrationMode==='NARRATED'&&!response.production)reject('NARRATION_REQUIRED','production','A narrated plan must include explicit script segments bound to the resulting version.');
 if(response.type==='REVISION_PATCH'&&context.narrationMode==='NARRATED'&&!response.production&&!context.baseProduction)reject('NARRATION_REQUIRED','production','The revision needs an explicit approved script or its immutable base production.');
 if(response.type==='CHUNK_SUMMARY'){
  const chunk=context.chunk;if(!chunk||response.chunkId!==chunk.id||response.chunkHash!==chunk.hash)reject('CHUNK_IDENTITY','chunkId','Summary must identify the exact requested immutable chunk.');
  const ids=response.inspections.map(i=>i.evidenceId);if(new Set(ids).size!==ids.length||ids.some(id=>!chunk.evidenceIds.includes(id)))reject('CHUNK_INSPECTION','inspections','Only unique actually submitted image IDs may be reported as inspected.');
  for(const inspection of response.inspections){evidenceRefs(context,[inspection.evidenceId],'inspections');if(prohibitedClaim.test(inspection.description))reject('PROHIBITED_CLAIM','inspections','Unsupported performance guarantees cannot enter summaries.');}
  for(const observation of response.observations){const evidence=evidenceRefs(context,observation.evidenceIds,'observations');if(evidence.some(e=>e.kind!=='IMAGE'||e.sourceId!==chunk.sourceId||!ids.includes(e.id))||!evidence.some(e=>e.startUs===observation.sourceTimeUs))reject('CHUNK_OBSERVATION_PROVENANCE','observations','Each observation must cite a reported image inspection at its exact decoded source timestamp.');if(observation.interpretation==='OBSERVED'&&observation.evidenceIds.some(id=>!response.inspections.find(i=>i.evidenceId===id)?.readable))reject('CHUNK_UNREADABLE','observations','Unreadable frames cannot support an observed statement.');if(prohibitedClaim.test(observation.text))reject('PROHIBITED_CLAIM','observations','Unsupported performance guarantees cannot enter summaries.');}
  return null;
 }
 if(response.type==='NEED_EVIDENCE'){
  if(response.requests.length>context.limits.maxEvidenceRequests||response.requests.reduce((n,r)=>n+r.maxFrames,0)>context.limits.maxFrames)reject('EVIDENCE_BUDGET','requests','Requested extraction exceeds the remaining frame or request budget.');
  for(const [i,r]of response.requests.entries()){sourceRange(context,r.sourceId,r.inUs,r.outUs,`requests.${i}`);if(r.cropEvidenceId){const [crop]=evidenceRefs(context,[r.cropEvidenceId],`requests.${i}`);if(crop.sourceId!==r.sourceId||!crop.rect)reject('CROP_REFERENCE',`requests.${i}`,'Crop evidence must name a known region on the requested source.');}}return null;
 }
 if(response.type==='NEED_OWNER_INPUT'){
  for(const q of response.questions){if(q.proposedDefaultIndex!==null&&q.proposedDefaultIndex>=q.alternatives.length)reject('QUESTION_DEFAULT','questions','A proposed default must identify an offered alternative.');if(/\b(?:api[ -]?key|pay.as.you.go|top.up|which voice|choose (?:a |the )?voice|which operating system|require (?:a |one )?reference video)\b/i.test(q.question))reject('SETTLED_POLICY','questions','Do not reopen settled voice, platform, subscription or reference-video decisions.');}return null;
 }
 if(response.type==='PROPOSAL'){
  normalizeProposalCard(context,response);
  if(context.planningStage==='PROPOSE'&&!response.treatmentNotes)reject('PROPOSAL_CARD_INCOMPLETE','treatmentNotes',`treatmentNotes is required for a proposal: ${PROPOSAL_CARD_CONTRACT.treatmentNotes.rule}. targetPlatforms and shortConcepts are completed from the request when omitted; ${PROPOSAL_CARD_CONTRACT.shortConcepts.rule}.`);
  const knownTexts=response.claims.map(c=>c.text);for(const note of response.treatmentNotes??[])draftText(note,'treatmentNotes',knownTexts);for(const short of response.shortConcepts??[]){draftText(short.title,'shortConcepts.title',knownTexts);draftText(short.purpose,'shortConcepts.purpose',knownTexts);const items=evidenceRefs(context,short.evidenceIds,'shortConcepts',true);if(short.sourceIds.some(id=>!context.sources.some(s=>s.id===id))||items.some(item=>!short.sourceIds.includes(item.sourceId)))reject('UNKNOWN_SOURCE','shortConcepts','Short concepts require actual source-backed evidence.');}if(response.targetPlatforms?.some(platform=>context.creativeContext&&!context.creativeContext.targetPlatforms.includes(platform)))reject('TARGET_PLATFORM_MISMATCH','targetPlatforms','Use only the requested target platforms.');if(response.alternativeMusicCandidateId&&(!context.musicCandidates.some(item=>item.id===response.alternativeMusicCandidateId)||response.alternativeMusicCandidateId===response.musicCandidateId))reject('MUSIC_RIGHTS','alternativeMusicCandidateId','An alternative must be a distinct supplied rights-cleared candidate.');
  const texts=response.claims.map(c=>c.text);draftText(response.title,'title',texts);
  for(const [index,line]of [response.hook,...response.narration].entries()){if(line.kind==='FACT'){const claim=response.claims.find(c=>c.id===line.claimId);if(!claim||claim.text!==line.text)reject('SCRIPT_CLAIM_MISMATCH',`narration.${index}`,'Factual script text must match its validated claim exactly.');}else draftText(line.text,`narration.${index}`);}
  for(const [i,beat]of response.storyBeats.entries()){alignStoryBeatToCitedEvidence(context,beat);sourceRange(context,beat.sourceId,beat.inUs,beat.outUs,`storyBeats.${i}`);const items=evidenceRefs(context,beat.evidenceIds,`storyBeats.${i}`,true);if(items.some(e=>e.sourceId!==beat.sourceId||e.endUs<=beat.inUs||e.startUs>=beat.outUs)){const nearest=inspectedFrames(context,beat.sourceId).map(e=>e.startUs).sort((a,b)=>Math.abs(a-beat.inUs)-Math.abs(b-beat.inUs)).slice(0,4).sort((a,b)=>a-b);reject('EVIDENCE_RANGE_MISMATCH',`storyBeats.${i}`,`Story evidence does not overlap this source range. Every cited image is one sampled frame point (its startUs), so the beat interval ${(beat.inUs/1e6).toFixed(2)}–${(beat.outUs/1e6).toFixed(2)} s must contain at least one cited point on the same source. Nearest inspected frame times on this source: ${nearest.map(t=>`${t} µs`).join(', ')||'none'}. Align the beat to its cited evidence, cite evidence inside the beat, or return NEED_EVIDENCE for the unsampled moment.`);}draftText(beat.description,`storyBeats.${i}`,texts);}
  if(context.narrationMode==='NO_NARRATION'&&response.narration.length)reject('NARRATION_DISABLED','narration','The trusted request is explicitly silent.');if(response.voiceId!==context.voiceId)reject('VOICE_SUBSTITUTION','voiceId','Keep the configured owner-selected voice.');
  if(response.musicCandidateId){const music=context.musicCandidates.find(m=>m.id===response.musicCandidateId);if(!music||!(music.rightsStatus==='VERIFIED'||music.rightsStatus==='INFORMATIONAL'&&(context.policyMode??'development_personal')==='development_personal'))reject('MUSIC_RIGHTS','musicCandidateId','Music must reference an existing rights-cleared candidate.');}
  rejectAll(musicCueIssues(context,response,'musicCues',response.durationRangeUs.max));
  const cost=response.estimatedCost,estimate=context.costEstimates.find(e=>e.id===cost.estimateId);if(cost.estimateId===null?cost.amountMicrousd!==null:!estimate||cost.amountMicrousd!==estimate.amountMicrousd)reject('COST_ESTIMATE','estimatedCost','Use an existing labelled estimate or report unknown cost; unknown is not zero.');if(estimate)evidenceRefs(context,estimate.basisEvidenceIds,'estimatedCost',true);
  if(response.durationRangeUs.min<=0||response.durationRangeUs.max<response.durationRangeUs.min||response.durationRangeUs.max>30*60*1e6)reject('DURATION_ESTIMATE','durationRangeUs','Draft duration range must be positive, ordered and within the supported limit.');return null;
 }
 if(response.type==='EDIT_PLAN'){draftText(response.title,'title',response.claims.map(c=>c.text));if(response.timeline){if(response.timeline.title!==response.title)reject('TITLE_MISMATCH','timeline.title','Timeline title must match its response envelope.');return validateTimeline(context,response.timeline,response.operationEvidence??=(response.timeline.operations?.length?{}:undefined),compileContext);}if(context.planningStage==='COMPILE_ACCEPTED_PROPOSAL')reject('TIMELINE_REQUIRED','operations','Compile an accepted proposal as a complete timeline (segments plus timeline.operations) with operationEvidence; the legacy operations list is not accepted here.');if(response.operationEvidence)reject('UNEXPECTED_EVIDENCE_MAP','operationEvidence','Legacy operations carry their own evidence references.');return compileOperations(context,response.title,response.operations!);}
 if(response.type==='REVISION_PATCH'){
  const base=context.baseVersion;if(!base||response.baseVersionId!==base.id||response.baseVersionHash!==base.hash)reject('STALE_VERSION','baseVersionHash','A revision must target this exact immutable version.');
  if(new Set(response.invalidates).size!==4)reject('APPROVAL_INVALIDATION','invalidates','Changed drafts invalidate plan/content approvals and preview/export artifacts.');
  const replacements=response.changes.filter(change=>change.kind==='REPLACE_TIMELINE');if(replacements.length){if(response.changes.length!==1)reject('DUPLICATE_CHANGE','changes','A complete timeline replacement cannot be mixed with granular changes.');draftText(replacements[0].timeline.title,'changes.timeline.title',response.claims.map(c=>c.text));return validateTimeline(context,replacements[0].timeline,replacements[0].operationEvidence,compileContext);}
  const plan=structuredClone(base.plan),seen=new Set<string>();let changedTrim=false;const highlights:Array<Extract<Operation,{op:'visual.highlight'}>>=[];
  for(const [i,change]of response.changes.entries()){
   if(change.kind==='REPLACE_TIMELINE')continue;
   const key=change.kind==='SET_TITLE'?'title':`${change.kind}:${change.index}`;if(seen.has(key))reject('DUPLICATE_CHANGE',`changes.${i}`,'A patch must not change the same target twice.');seen.add(key);
   if(change.kind==='SET_TITLE'){draftText(change.title,`changes.${i}`,response.claims.map(c=>c.text));plan.title=change.title;}
   else if(change.kind==='REPLACE_TRIM'){if(change.index>=plan.segments.length)reject('PATCH_TARGET',`changes.${i}`,'Trim index does not exist.');validateTrim(context,change.operation,`changes.${i}`);plan.segments[change.index]={...change.operation.params,rate:1};changedTrim=true;}
   else{if(change.index>=plan.highlights.length)reject('PATCH_TARGET',`changes.${i}`,'Highlight index does not exist.');plan.highlights[change.index]=change.operation.params;highlights.push(change.operation);}
  }
  if(changedTrim&&highlights.length!==plan.highlights.length)reject('RECALIBRATE_HIGHLIGHTS','changes','After source edits, every retained highlight must be revalidated against the new source mapping.');const compiled=compilePlan(plan,asSources(context),compileContext).plan;for(const [i,op]of highlights.entries())validateHighlight(context,op,compiled,`highlights.${i}`);return compiled;
 }
 if(response.type!=='REVIEW')reject('RESPONSE_MODE','type','This response type is not permitted for the requested task.');
 const base=context.baseVersion;if(!base||response.versionId!==base.id||response.versionHash!==base.hash)reject('STALE_VERSION','versionHash','Review must identify the exact rendered version.');
 if(response.inspections){const ids=response.inspections.map(i=>i.evidenceId);if(new Set(ids).size!==ids.length)reject('REVIEW_INSPECTION','inspections','Report each attached image at most once.');for(const inspection of response.inspections){const [item]=evidenceRefs(context,[inspection.evidenceId],'inspections');if(item.kind!=='IMAGE')reject('REVIEW_INSPECTION','inspections','Only attached images can be reported as inspected.');if(prohibitedClaim.test(inspection.description))reject('PROHIBITED_CLAIM','inspections','Unsupported performance guarantees cannot enter reviews.');}}
 const rendered=context.renderedReview;if(rendered){const ids=(response.inspections??[]).map(i=>i.evidenceId);if(ids.length!==rendered.frameEvidenceIds.length||rendered.frameEvidenceIds.some(id=>!ids.includes(id)))reject('RENDERED_INSPECTION_REQUIRED','inspections','Report one inspection (readable flag and description) for every attached rendered frame, and no other image.');for(const [i,finding]of response.findings.entries()){if(finding.evidenceIds.some(id=>!rendered.frameEvidenceIds.includes(id))||finding.sourceId!==null&&finding.sourceId!==rendered.renderSourceId)reject('REVIEW_REFERENCE',`findings.${i}`,'Rendered-output findings must cite the attached rendered frames on the render clock.');if(prohibitedClaim.test(finding.message))reject('PROHIBITED_CLAIM',`findings.${i}`,'Unsupported performance guarantees cannot enter reviews.');}}
 for(const [i,finding]of response.findings.entries()){const items=evidenceRefs(context,finding.evidenceIds,`findings.${i}`);if(finding.sourceId!==null){const source=context.sources.find(s=>s.id===finding.sourceId);if(!source||items.some(e=>e.sourceId!==source.id)||finding.timeUs===null||finding.timeUs>=source.durationUs)reject('REVIEW_REFERENCE',`findings.${i}`,'Review source/time must match its actual evidence.');}else if(finding.timeUs!==null)reject('REVIEW_REFERENCE',`findings.${i}`,'A source timestamp requires a source identifier.');}return null;
}
function validateSemanticShort(context:RequestContext,response:DirectorResponse,corePlan:EditPlan|null,compileContext?:CompileContext){
 const selection=context.semanticShort;if(!selection||!['PROPOSAL','EDIT_PLAN'].includes(response.type))return;if(response.type!=='PROPOSAL'&&response.type!=='EDIT_PLAN')return;
 for(const required of selection.requiredClaims)if(!response.claims.some(claim=>JSON.stringify(claim)===JSON.stringify(required)))reject('SHORT_REQUIRED_CLAIM','claims','A semantic short must preserve the exact originating factual claims, including their context and risk evidence.');
 if(response.type==='PROPOSAL'){if(response.durationRangeUs.max>selection.durationLimitUs)reject('SHORT_DURATION_LIMIT','durationRangeUs','The short exceeds its explicitly selected duration ceiling.');if(response.storyBeats.some(beat=>!selection.concept.sourceIds.includes(beat.sourceId)))reject('SHORT_SOURCE_SUBSTITUTION','storyBeats','Use only the sources in the selected short concept.');for(const note of selection.requiredContextNotes)if(!response.uncertainties.includes(note))reject('SHORT_CONTEXT_OMITTED','uncertainties','Retain the originating uncertainty and context notes for owner review.');return;}
 if(!corePlan)return;const compiled=compilePlan(corePlan,asSources(context),compileContext);if(compiled.durationUs>selection.durationLimitUs)reject('SHORT_DURATION_LIMIT','timeline','The executable short exceeds its selected duration ceiling.');if(compiled.map.some(clip=>!selection.concept.sourceIds.includes(clip.assetId))||(corePlan.operations??[]).some(operation=>'assetId'in operation.params&&!selection.concept.sourceIds.includes(operation.params.assetId)))reject('SHORT_SOURCE_SUBSTITUTION','timeline','A short cannot silently substitute a source outside its selected concept.');
 const displayed=new Set<string>();for(const operation of corePlan.operations??[]){if('claimId'in operation.params)displayed.add(operation.params.claimId);if('content'in operation.params&&operation.params.content.kind==='FACT')displayed.add(operation.params.content.claimId);}
 for(const required of selection.requiredClaims){const narrated=response.production?.segments.some(segment=>segment.text===required.text&&segment.claimIds.includes(required.id)),onScreen=displayed.has(required.id)||(compileContext?.claims??[]).some(trusted=>displayed.has(trusted.claim.id)&&trusted.claim.text===required.text&&JSON.stringify([...trusted.claim.evidenceIds].sort())===JSON.stringify([...required.evidenceIds].sort()));if(!narrated&&!onScreen)reject('SHORT_CLAIM_NOT_PRESENTED','production','Every required originating fact must appear in the short narration or an exact approved factual visual; carrying an unused claim in JSON is insufficient.');}
}
/** Deterministic boundary; it does not read pixels, execute plans or grant owner approval. */
export function validate(requestContext:unknown,responseInput:unknown,compileContext?:CompileContext,options:ValidateOptions={}):ValidationResult{autoSavedUs=0;
 let context:RequestContext;try{context=parseContext(requestContext);}catch{return {ok:false,repairable:false,issues:[{code:'INVALID_CONTEXT',path:'context',message:'Trusted request context, source identity or version provenance is invalid.'}]};}
 try{const encoded=typeof responseInput==='string'?responseInput:JSON.stringify(responseInput);if(!encoded||Buffer.byteLength(encoded)>context.limits.maxResponseBytes)return {ok:false,repairable:false,issues:[{code:'RESPONSE_LIMIT',path:'',message:'Response exceeds its bounded size.'}]};const raw=normalizeCosmetics(typeof responseInput==='string'?JSON.parse(responseInput):responseInput),parsed=ResponseSchema.safeParse(raw);if(!parsed.success)return {ok:false,repairable:true,issues:parsed.error.issues.slice(0,10).map(issue=>({code:'RESPONSE_SCHEMA',path:issue.path.join('.'),message:`Response does not match the strict schema: ${schemaIssueDetail(issue as SchemaIssue,raw).slice(0,400)}`}))};if(context.planning||parsed.data.type==='CREATIVE_PLAN'||parsed.data.type==='EVIDENCE_EXTENSION')return validateV2(context,parsed.data,compileContext,options);const corePlan=checkResponse(context,parsed.data,compileContext);validateSemanticShort(context,parsed.data,corePlan,compileContext);if(corePlan&&context.acceptedProposal){const duration=compilePlan(corePlan,asSources(context),compileContext).durationUs,range=context.acceptedProposal.durationRangeUs;if(duration+Math.max(autoSavedUs,staticSpeedupUs(context,corePlan))<range.min||duration>range.max)reject('ACCEPTED_PROPOSAL_DURATION','timeline','The compiled duration must stay in the selected proposal range.');}const production=parsed.data.type==='EDIT_PLAN'||parsed.data.type==='REVISION_PATCH'?parsed.data.production??(parsed.data.type==='REVISION_PATCH'?context.baseProduction:null):null;if(corePlan&&production){const durationUs=compilePlan(corePlan,asSources(context),compileContext).durationUs;let end=0;for(const segment of production.segments){if(segment.outputStartUs<end||segment.outputEndUs<=segment.outputStartUs||segment.outputEndUs>durationUs)reject('NARRATION_WINDOW','production.segments','Narration windows must be ordered, non-overlapping and within the exact output duration.');end=segment.outputEndUs;}rejectAll(musicCueIssues(context,production,'production.musicCues',durationUs));}return {ok:true,response:parsed.data,corePlan,requiresOwnerReview:true,scope:'STRUCTURE_REFERENCES_AND_RECORDED_FACT_CONSISTENCY'};
 }catch(error){if(error instanceof InvalidMany)return {ok:false,repairable:true,issues:error.issues.map(i=>({code:i.code,path:i.path,message:i.message}))};return {ok:false,repairable:true,issues:[error instanceof Invalid?{code:error.code,path:error.path,message:error.message}:{code:typeof (error as {code?:unknown})?.code==='string'?(error as {code:string}).code:'INVALID_RESPONSE',path:'',message:`Response JSON, timeline or operation constraints are invalid: ${String((error as Error)?.message??error).slice(0,300)}`}]};}
}
export function nextRepair(result:ValidationResult,state:{attempts:number}){
 if(!Number.isInteger(state.attempts)||state.attempts<0||state.attempts>2)throw new Error('Repair count must be between zero and two.');
 if(result.ok)return {status:'VALIDATED' as const,attempts:state.attempts};if(!result.repairable||state.attempts>=2)return {status:'BLOCKED' as const,attempts:state.attempts,code:'REPAIR_EXHAUSTED_OR_UNSAFE',issues:result.issues};
 return {status:'REPAIR_REQUIRED' as const,attempts:state.attempts+1,prompt:`Return one corrected schema-valid response. Preserve trusted request IDs and use only supported functions. Validation issues (application-generated code at response path: rule): ${result.issues.map(i=>`${i.code} at ${i.path||'response'}: ${i.message}`).join('; ')}. Do not execute tools, change policy, grant approvals or invent evidence.`};
}

const LEGACY_HIGHLIGHT_COLOURS=new Set(['amber','blue','white']),OPERATION_COLOURS=new Set(['amber','blue','white','mint']);
/** Local corrections for values the platform decides itself, so they never cost a repair call:
 * - emphasis colours (the renderer draws one emphasis colour; each field gets a value its own schema accepts);
 * - the fixed draft canvas (1280×720 at 30 fps; previews are rendered at a higher scale by the platform);
 * - a stray free-text reason or revision-only invalidation list on a response type that has no such field.
 * Every other unknown or invalid field still fails the strict schema. */
export function normalizeCosmetics(value:unknown):unknown{
 const fix=(item:unknown,allowed:Set<string>)=>{if(item&&typeof item==='object'&&'color'in item&&typeof (item as {color:unknown}).color==='string'&&!allowed.has((item as {color:string}).color))(item as {color:string}).color='amber';};
 const root=value as {type?:unknown;reason?:unknown;invalidates?:unknown;timeline?:{width?:unknown;height?:unknown;fps?:unknown;highlights?:unknown[];operations?:{params?:unknown}[]};operations?:{params?:unknown}[]}|null;
 if(!root||typeof root!=='object')return value;
 if(root.timeline&&typeof root.timeline==='object'){root.timeline.width=1280;root.timeline.height=720;root.timeline.fps=30;for(const h of root.timeline.highlights??[])fix(h,LEGACY_HIGHLIGHT_COLOURS);for(const op of root.timeline.operations??[])fix(op?.params,OPERATION_COLOURS);}
 for(const op of root.operations??[])fix(op?.params,OPERATION_COLOURS);
 if(['EDIT_PLAN','PROPOSAL','CHUNK_SUMMARY'].includes(String(root.type))){
  if(typeof root.reason==='string'&&root.reason.length<=2000)delete root.reason;
  const inv=root.invalidates;if(Array.isArray(inv)&&inv.length<=4&&inv.every(v=>['PLAN_APPROVAL','CONTENT_APPROVAL','PREVIEW','EXPORTS'].includes(String(v))))delete root.invalidates;
 }
 return value;
}
type SchemaIssue={code?:string;message:string;path:PropertyKey[];errors?:unknown};
/** Readable detail for a schema issue: union failures carry their real reasons one level down, and naming the operation
 * the answer attempted lets the Director (and a reviewer) fix the right field. */
export function schemaIssueDetail(issue:SchemaIssue,root:unknown):string{
 let at:unknown=root,op='',rest:PropertyKey[]=[];for(const [index,key]of issue.path.entries()){at=at&&typeof at==='object'?(at as Record<PropertyKey,unknown>)[key]:undefined;if(at&&typeof at==='object'&&typeof (at as {op?:unknown}).op==='string'){op=(at as {op:string}).op;rest=issue.path.slice(index+1);}}
 if(op)op=`${op}${rest.length?' → '+rest.map(String).join('.'):''}: `;
 if(issue.code==='invalid_union'&&Array.isArray(issue.errors)){
  const options=(issue.errors as SchemaIssue[][]).filter(list=>Array.isArray(list)&&list.length);
  const matching=options.filter(list=>!list.some(i=>i.path.length===1&&String(i.path[0])==='op'));
  const closest=[...(matching.length?matching:options)].sort((x,y)=>x.length-y.length)[0];
  if(closest)return `${op}${closest.slice(0,4).map(i=>`${i.path.map(String).join('.')||'(value)'}: ${i.message}`).join('; ')}`;
 }
 return `${op}${issue.message}`;
}

/** A sampled frame within a quarter second of a segment edge shows the same screen; beyond that the segment must contain one. */
export const SEGMENT_EVIDENCE_TOLERANCE_US=250_000;

const inspectedFrames=(context:RequestContext,assetId:string)=>context.evidence.filter(e=>e.kind==='IMAGE'&&e.sourceId===assetId&&e.readable&&e.inspectionRecordId);
/** Screen-change transitions shorter than this may fall outside every inspected screen. */
export const UNSEEN_TRANSITION_ALLOWANCE_US=600_000;
/** A segment is seen when it contains an inspected frame, or when it lies on screens an inspected frame shows: each frame
 * represents its unchanged screen, from the last scene change at or before it to the next one (local screen analysis).
 * At most a short transition may fall outside those screens. Without screen analysis only the first test applies. */
export function segmentSeen(context:RequestContext,segment:{assetId:string;inUs:number;outUs:number}){
 const frames=inspectedFrames(context,segment.assetId),tol=SEGMENT_EVIDENCE_TOLERANCE_US;
 if(frames.some(e=>e.endUs>segment.inUs-tol&&e.startUs<segment.outUs+tol))return true;
 const changes=context.sources.find(s=>s.id===segment.assetId)?.screen?.sceneChangesUs;if(!changes?.length)return false;
 const spans=frames.map(e=>({lo:Math.max(0,...changes.filter(c=>c<=e.startUs))-tol,hi:Math.min(Number.MAX_SAFE_INTEGER,...changes.filter(c=>c>e.startUs))+tol})).sort((a,b)=>a.lo-b.lo);
 let covered=0,cursor=segment.inUs;for(const span of spans){const lo=Math.max(cursor,span.lo),hi=Math.min(segment.outUs,span.hi);if(hi>lo){covered+=hi-lo;cursor=hi;}}
 return segment.outUs-segment.inUs-covered<=UNSEEN_TRANSITION_ALLOWANCE_US;
}
/** Operation evidence is provenance the platform can derive itself: the inspected frames on screen during the operation.
 * Missing or unknown references are filled deterministically (recorded in the stored plan); valid references are kept. */
export function fillOperationEvidence(context:RequestContext,plan:EditPlan,evidence:Record<string,string[]>){
 const known=new Set(context.evidence.filter(e=>e.readable&&e.inspectionRecordId).map(e=>e.id)),operations=plan.operations??[];
 let outputUs=0;const map=plan.segments.map(seg=>{const start=outputUs;outputUs+=(seg.outUs-seg.inUs)/seg.rate;return {...seg,start,end:outputUs};});
 for(const op of operations){
  if((evidence[op.id]??[]).length&&evidence[op.id].every(id=>known.has(id)))continue;
  const p=op.params as {startUs?:number;endUs?:number;assetId?:string},startUs=p.startUs??0,endUs=p.endUs??startUs+1;
  const hits=map.filter(m=>m.end>startUs&&m.start<endUs&&(!p.assetId||m.assetId===p.assetId));
  const ids=new Set<string>();for(const m of hits){const from=m.inUs+(Math.max(startUs,m.start)-m.start)*m.rate,to=m.inUs+(Math.min(endUs,m.end)-m.start)*m.rate,frames=inspectedFrames(context,m.assetId);
   const inside=frames.filter(e=>e.startUs<to&&e.endUs>from);const pick=inside.length?inside:[...frames].sort((a,b)=>Math.abs(a.startUs-from)-Math.abs(b.startUs-from)).slice(0,1);for(const e of pick.slice(0,3))ids.add(e.id);}
  if(ids.size)evidence[op.id]=[...ids];
 }
 for(const id of Object.keys(evidence))if(!operations.some(op=>op.id===id))delete evidence[id];
}

const outputLengthUs=(plan:EditPlan)=>plan.segments.reduce((sum,seg)=>sum+(seg.outUs-seg.inUs)/seg.rate,0);
/** Deterministic corrections applied before validation, so mechanical slips never cost a repair call (recorded in the plan):
 * - overlays that run past the last frame end at the last frame; overlays starting after it are removed;
 * - an unchanging stretch (staticIntervalsUs) longer than MAX_STATIC_OUTPUT_US at under 1.5x is split out and sped up
 *   (up to 4x), only when no overlay covers that segment, no clip-referencing source/transition operation exists and the
 *   result stays inside the accepted proposal's duration range. Later overlays shift earlier by the time saved. */
/** Output time removed by automatic pacing in the current validation; the accepted proposal's minimum length is its
 * estimate, and pacing (a platform quality rule) may shorten a plan below it. Reset for every validation. */
let autoSavedUs=0;
export function autoCorrectTimeline(context:RequestContext,plan:EditPlan){
 stripRedundantSourceGraph(plan);
 {// Overlays and text do not depend on one another (only a chart annotation needs its chart, and source operations their
  // inputs); such declarations only risk cycles, so they are cleared. A highlight or callout wider than MAX_TARGET is removed
  // rather than failing the plan: it cannot point at a single control.
  const all=(plan.operations??[]) as Array<{id:string;op:string;dependsOn?:string[];params:Record<string,unknown>}>,kind=new Map(all.map(op=>[op.id,op.op]));
  plan.operations=all.filter(op=>!((op.op==='visual.highlight'||op.op==='visual.callout')&&typeof op.params.rect==='object'&&op.params.rect!==null&&(((op.params.rect as {w:number}).w>MAX_TARGET.w)||((op.params.rect as {h:number}).h>MAX_TARGET.h))))
   .map(op=>op.op==='chart.annotation'||op.op.startsWith('source.')||!op.dependsOn?.length?op:{...op,dependsOn:op.dependsOn.filter(d=>String(kind.get(d)??'').startsWith('source.'))}) as EditPlan['operations'];}
 const ops=(plan.operations??[]) as Array<{id:string;op:string;params:Record<string,unknown>}>;
 const timed=(op:{params:Record<string,unknown>})=>typeof op.params.startUs==='number'&&typeof op.params.endUs==='number';
 if(ops.every(op=>!op.op.startsWith('source.')&&!op.op.startsWith('transition.'))){
  for(let pass=0,changed=true;changed&&pass<6;pass++){changed=false;
  for(let index=plan.segments.length-1;index>=0;index--){
   const seg=plan.segments[index],still=context.sources.find(x=>x.id===seg.assetId)?.screen?.staticIntervalsUs??[];if(seg.rate>=1.5)continue;
   const start=plan.segments.slice(0,index).reduce((sum,x)=>sum+(x.outUs-x.inUs)/x.rate,0),end=start+(seg.outUs-seg.inUs)/seg.rate;
   // Source time covered by overlays on this segment keeps normal speed (viewers need time to read them).
   const toSource=(t:number)=>seg.inUs+(t-start)*seg.rate,covered=ops.filter(op=>timed(op)&&(op.params.endUs as number)>start&&(op.params.startUs as number)<end).map(op=>({lo:toSource(Math.max(start,op.params.startUs as number)),hi:toSource(Math.min(end,op.params.endUs as number))})).sort((x,y)=>x.lo-y.lo);
   const gaps:{lo:number;hi:number}[]=[];for(const i of still){let lo=Math.max(seg.inUs,i.startUs);const hi=Math.min(seg.outUs,i.endUs);for(const c of covered){if(c.hi<=lo||c.lo>=hi)continue;if(c.lo>lo)gaps.push({lo,hi:c.lo});lo=Math.max(lo,c.hi);}if(hi>lo)gaps.push({lo,hi});}
   const run=gaps.filter(g=>(g.hi-g.lo)/seg.rate>=1_500_000).sort((x,y)=>(y.hi-y.lo)-(x.hi-x.lo))[0];if(!run)continue;
   const rate=Math.min(4,Math.max(2,Math.ceil((run.hi-run.lo)/(MAX_STATIC_OUTPUT_US*0.8))));
   // Absorb leftovers under half a second into the sped-up part: tiny clips can round to zero output frames.
   if(run.lo-seg.inUs<500_000)run.lo=seg.inUs;if(seg.outUs-run.hi<500_000)run.hi=seg.outUs;
   const saved=(run.hi-run.lo)/seg.rate-(run.hi-run.lo)/rate,cut=start+(run.hi-seg.inUs)/seg.rate;autoSavedUs+=saved;
   const parts=[{...seg,outUs:run.lo},{...seg,inUs:run.lo,outUs:run.hi,rate},{...seg,inUs:run.hi}].filter(p=>(p.outUs-p.inUs)/p.rate>=100_000);
   plan.segments.splice(index,1,...parts);changed=true;
   for(const op of ops)if(timed(op)&&(op.params.startUs as number)>=cut-1){op.params.startUs=Math.round((op.params.startUs as number)-saved);op.params.endUs=Math.round((op.params.endUs as number)-saved);}
   for(const h of plan.highlights)if(h.startUs>=cut-1){h.startUs=Math.round(h.startUs-saved);h.endUs=Math.round(h.endUs-saved);}
  }}
 }
 const total=Math.floor(outputLengthUs(plan));
 // One text item at a time in the lower lane: an earlier item ends where the next begins (dropped if under a second remains).
 {const lane=((plan.operations??[]) as Array<{id:string;op:string;params:Record<string,unknown>}>).filter(op=>['text.chapter','text.lower_third','text.cta'].includes(op.op)&&typeof op.params.startUs==='number').sort((x,y)=>(x.params.startUs as number)-(y.params.startUs as number));
  const drop=new Set<string>();for(let i=0;i+1<lane.length;i++){const cur=lane[i],next=lane[i+1];if((cur.params.endUs as number)>(next.params.startUs as number)){if((next.params.startUs as number)-(cur.params.startUs as number)>=1_000_000)cur.params.endUs=next.params.startUs;else drop.add(cur.id);}}
  if(drop.size)plan.operations=(plan.operations??[]).filter(op=>!drop.has(op.id));}
 plan.operations=((plan.operations??[]) as typeof ops).filter(op=>!timed(op)||(op.params.startUs as number)<total-33_334) as EditPlan['operations'];
 for(const op of plan.operations as typeof ops)if(timed(op)&&(op.params.endUs as number)>total)op.params.endUs=total;
 plan.highlights=plan.highlights.filter(h=>h.startUs<total-33_334).map(h=>h.endUs>total?{...h,endUs:total}:h);
}

/** Output time within a static interval of segment index during which an overlay is shown (reading time, not dead time). */
function overlayCoverUs(plan:EditPlan,index:number,still:{startUs:number;endUs:number}){
 const seg=plan.segments[index],start=plan.segments.slice(0,index).reduce((sum,x)=>sum+(x.outUs-x.inUs)/x.rate,0);
 const lo=start+(Math.max(seg.inUs,still.startUs)-seg.inUs)/seg.rate,hi=start+(Math.min(seg.outUs,still.endUs)-seg.inUs)/seg.rate;if(hi<=lo)return 0;
 const spans=((plan.operations??[]) as Array<{params:Record<string,unknown>}>).filter(op=>typeof op.params.startUs==='number'&&typeof op.params.endUs==='number').map(op=>({a:Math.max(lo,op.params.startUs as number),b:Math.min(hi,op.params.endUs as number)})).filter(x=>x.b>x.a).sort((x,y)=>x.a-y.a);
 let covered=0,cursor=lo;for(const x of spans){const a=Math.max(cursor,x.a);if(x.b>a){covered+=x.b-a;cursor=x.b;}}return covered;
}

/** A source graph that only re-states the segments (one source.trim per segment, same asset and range, joined in order by
 * a single source.concat, nothing else depending on them) carries no extra meaning. It is removed so the plan stays small
 * and automatic pacing can work on the segments. Any graph that differs in any way is kept unchanged. */
export function stripRedundantSourceGraph(plan:EditPlan){
 const ops=(plan.operations??[]) as Array<{id:string;op:string;dependsOn?:string[];params:Record<string,unknown>}>;
 const source=ops.filter(op=>op.op.startsWith('source.'));if(!source.length)return false;
 const trims=source.filter(op=>op.op==='source.trim'),concats=source.filter(op=>op.op==='source.concat');
 if(concats.length!==1||trims.length+1!==source.length||trims.length!==plan.segments.length)return false;
 const order=concats[0].params.clipIds as string[];if(order.length!==trims.length)return false;
 const byClip=new Map(trims.map(t=>[t.params.clipId as string,t]));
 const same=order.every((clip,i)=>{const t=byClip.get(clip),seg=plan.segments[i];return t&&seg&&t.params.assetId===seg.assetId&&t.params.inUs===seg.inUs&&t.params.outUs===seg.outUs&&(seg.rate??1)===1;});
 const ids=new Set(source.map(op=>op.id));if(!same)return false;
 // Dependencies on the redundant graph only say "after the clips exist", which the segments already guarantee.
 plan.operations=ops.filter(op=>!ids.has(op.id)).map(op=>op.dependsOn?.some(d=>ids.has(d))?{...op,dependsOn:op.dependsOn.filter(d=>!ids.has(d))}:op) as EditPlan['operations'];return true;
}

/** Output time saved by playing unchanging screens faster than normal speed. Derived from the plan itself, so a second
 * validation of an already paced plan credits the same shortening as the first (pacing may go below the proposal's
 * estimated minimum length). */
export function staticSpeedupUs(context:RequestContext,plan:EditPlan){
 let saved=0;for(const seg of plan.segments){if(seg.rate<=1)continue;const still=context.sources.find(x=>x.id===seg.assetId)?.screen?.staticIntervalsUs??[];
  for(const i of still){const overlap=Math.max(0,Math.min(seg.outUs,i.endUs)-Math.max(seg.inUs,i.startUs));saved+=overlap-overlap/seg.rate;}}
 return saved;
}

/** Director Plan V2: semantic id checks (the only repairable issues), then deterministic compilation (zero AI calls). */
function validateV2(context:RequestContext,response:DirectorResponse,compileContext:CompileContext|undefined,options:ValidateOptions):ValidationResult{
 const planning=context.planning;if(!planning||context.mode!=='PLAN')return {ok:false,repairable:false,issues:[{code:'RESPONSE_MODE',path:'type',message:'Director Plan V2 responses need a V2 planning request.'}]};
 if(response.projectId!==context.projectId||response.requestId!==context.requestId)return {ok:false,repairable:true,issues:[{code:'REQUEST_MISMATCH',path:'',message:'Echo the trusted requestId and projectId.'}]};
 if(response.type==='EVIDENCE_EXTENSION'){const known=new Set(planning.scenes.map(s=>s.id)),unknown=response.sceneIds.filter(id=>!known.has(id));if(planning.evidenceExtensionsUsed>=planning.maxEvidenceExtensions)return {ok:false,repairable:true,issues:[{code:'EVIDENCE_EXTENSION_USED',path:'type',message:'The one evidence extension was already used; return a CREATIVE_PLAN with the frames you have.'}]};if(unknown.length)return {ok:false,repairable:true,issues:[{code:'UNKNOWN_SCENE',path:'sceneIds',message:`Unknown scenes ${unknown.join(', ')}.`}]};return {ok:true,response,corePlan:null,requiresOwnerReview:true,scope:'STRUCTURE_REFERENCES_AND_RECORDED_FACT_CONSISTENCY'};}
 if(response.type!=='CREATIVE_PLAN')return {ok:false,repairable:true,issues:[{code:'RESPONSE_MODE',path:'type',message:'Return a CREATIVE_PLAN (or one EVIDENCE_EXTENSION).'}]};
 const issues=checkCreativePlan(context,planning,response,{strictBudgets:options.strictBudgets}),fatal=issues.filter(i=>i.fatal);if(fatal.length)return {ok:false,repairable:true,issues:fatal.map(({code,path,message})=>({code,path,message}))};
 const music=context.musicCandidates.filter(m=>musicCleared(context,m.id)).map(m=>({id:m.id,durationUs:m.durationUs}));
 try{const out=compileCreativePlan({projectId:context.projectId,evidenceClass:context.evidenceClass,plan:response,manifest:planning,sources:asSources(context),compileContext,narration:{mode:context.narrationMode,voiceId:context.voiceId,measuredUs:options.narrationUs,speechRuns:options.narrationRuns},music,checkMusic:(cues,durationUs)=>musicCueIssues(context,{musicCandidateId:null,musicCues:cues},'production.musicCues',durationUs)});
  const corePlan=compilePlan(out.timeline,asSources(context),compileContext).plan;return {ok:true,response,corePlan,production:out.production,compileReport:out.report,semanticNotes:issues,requiresOwnerReview:true,scope:'STRUCTURE_REFERENCES_AND_RECORDED_FACT_CONSISTENCY'};}
 catch(error){if(error instanceof EditCompileError)return {ok:false,repairable:false,issues:[{code:error.causeCode,path:error.field,message:error.message}],compileError:{stage:error.stage,field:error.field,cause:error.causeCode,message:error.message,suggestion:error.suggestion}};return {ok:false,repairable:false,issues:[{code:typeof (error as {code?:unknown})?.code==='string'?String((error as {code:string}).code):'COMPILE_FAILED',path:'timeline',message:`Deterministic compile failed: ${String((error as Error)?.message??error).slice(0,400)}`}],compileError:{stage:'COMPILE',field:'timeline',cause:'COMPILE_FAILED',message:String((error as Error)?.message??error).slice(0,400),suggestion:'Edit-compiler defect: reproduce with the stored creative plan and add a construction rule in packages/timeline/edit-compiler.ts.'}};}
}
