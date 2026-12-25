import type {AutoSetup,AutoRun,Style} from '../../server/auto-production';
import {SIMPLE_STAGES,type SimpleState} from '../../server/auto-state';
export type {AutoSetup,AutoRun,Style,SimpleState};
export type Request=<T>(path:string,init?:RequestInit)=>Promise<T>;
export interface DirectorChoice{id:string;label:string;activeModel:string|null;/** Model of the latest passed test, also after it expired. */lastModel?:string|null;provenModels:string[];efforts:string[];remembered:boolean}
export interface DirectorModelList{provider:string;models:{id:string;label:string;usable:boolean;reason:string|null;efforts:string[];defaultEffort:string|null}[];listedAt:string;error:string|null}
export interface DirectorChoices{providers:DirectorChoice[];reasoningEffort:string|null;defaultProvider?:string|null;defaultModel?:string|null}

/** Which of the four Simple cards is open for a state (1 Upload · 2 Style · 3 Produce · 4 Watch & approve). */
export function activeCard(state:SimpleState):1|2|3|4{
 if(['NEEDS_UPLOAD','PREPARING','NEEDS_RIGHTS','NEEDS_PRIVACY_REVIEW'].includes(state))return 1;
 if(state==='READY_FOR_STYLE')return 2;
 if(['READY_TO_PRODUCE','PRODUCING','NEEDS_MORE_EVIDENCE','FAILED'].includes(state))return 3;
 return 4;
}
export type StageView={label:string;status:'done'|'running'|'failed'|'skipped'|'waiting';progress?:number|null};
/** The six owner-facing stages. Preparing extra frames during a run counts as Planning. */
export function stageViews(run:Pick<AutoRun,'stages'>):StageView[]{
 const byName=new Map(run.stages.map(s=>[s.stage,s]));
 return SIMPLE_STAGES.map(([stage,label])=>{
  const value=byName.get(stage),extra=stage==='DIRECTOR'&&(byName.get('EVIDENCE')?.status==='RUNNING'||byName.get('MUSIC_POOL')?.status==='RUNNING');
  const status:StageView['status']=extra?'running':!value?'waiting':value.status==='DONE'?'done':value.status==='RUNNING'?'running':value.status==='FAILED'?'failed':'skipped';
  return {label,status,progress:status==='running'?value?.progress??null:null};
 });
}
export const CONTENT_TYPES=[['TUTORIAL','Tutorial'],['INTRODUCTION','Introduction'],['STRATEGY_DEMO','Strategy demo'],['OTHER','Other']] as const;
export const PLATFORMS=[['YOUTUBE','YouTube'],['FACEBOOK','Facebook'],['INSTAGRAM','Instagram'],['TIKTOK','TikTok'],['X','X']] as const;
/** Effort labels. GLM (OpenCode) honours only thinking on/off, so its "low" is shown as what it really does. */
const EFFORT_NAMES:Record<string,string>={low:'Low',medium:'Medium',high:'High',xhigh:'Extra high',max:'Maximum'};
/** Effort names; the default option names the model's own default level when its catalog reports one. */
/** Every effort level, in order; any can be picked and a model runs the nearest one it supports. */
export const ALL_EFFORTS=['low','medium','high','xhigh','max'] as const;
export function nearestEffort(chosen:string|null,supported:readonly string[]):string|null{if(!chosen||!supported.length)return null;if(supported.includes(chosen))return chosen;const i=ALL_EFFORTS.indexOf(chosen as never);let best:string|null=null,d=99;for(const s of supported){const j=ALL_EFFORTS.indexOf(s as never);if(j<0)continue;const x=Math.abs(j-i)+(j<i?0.5:0);if(x<d){d=x;best=s;}}return best;}
/** The Director and effort the owner used last, for projects without a saved style (kept in this browser). */
export const LAST_DIRECTOR_KEY='avf.lastDirector';
export function lastDirector():{provider?:string;effort?:string|null}{try{return JSON.parse(localStorage.getItem(LAST_DIRECTOR_KEY)??'{}');}catch{return {};}}
export const effortLabel=(effort:string|null,modelDefault?:string|null)=>effort===null?`Model default${modelDefault?` (${EFFORT_NAMES[modelDefault]??modelDefault})`:''}`:EFFORT_NAMES[effort]??effort;
export const clock=(us:number|null|undefined)=>{if(us==null)return '—';const s=Math.round(us/1e6);return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;};
/** Durations: rounded to whole seconds before splitting, so 299 674 ms reads "5 min" (never "4 min 60 s"). */
export const elapsed=(ms:number|null|undefined)=>{if(ms==null||!Number.isFinite(ms))return '—';if(ms<1000)return `${Math.round(ms)} ms`;if(ms<60_000)return `${(ms/1000).toFixed(1)} s`;const total=Math.round(ms/1000),h=Math.floor(total/3600),m=Math.floor(total%3600/60),s=total%60;return h?`${h} h${m?` ${m} min`:''}`:`${m} min${s?` ${s} s`:''}`;};
/**
 * Processing time (sum of this run's measured stages), waiting/recovery time (the rest of the wall clock: waiting
 * for the owner, a failure left standing before "Try again", queueing) and total elapsed time from Produce to now/finish.
 * Upload and frame preparation happened before Produce and are reported separately.
 */
export function runTiming(run:Pick<AutoRun,'createdAt'|'updatedAt'|'status'|'stages'>,nowMs=Date.now()){
 const endMs=run.status==='RUNNING'?nowMs:Date.parse(run.updatedAt),totalMs=Math.max(0,endMs-Date.parse(run.createdAt));
 const activeMs=run.stages.filter(s=>s.startedAt).reduce((n,s)=>n+(s.durationMs??(s.status==='RUNNING'?Math.max(0,nowMs-Date.parse(s.startedAt!)):0)),0);
 const beforeMs=run.stages.filter(s=>!s.startedAt&&['INGEST','EVIDENCE'].includes(s.stage)).reduce((n,s)=>n+(s.durationMs??0),0);
 return {activeMs:Math.min(activeMs,totalMs),waitingMs:Math.max(0,totalMs-activeMs),totalMs,beforeMs};
}
/** Where "Try again" continues from the saved version (mirrors the server's resumeStage). */
export function resumeFrom(run:Pick<AutoRun,'status'|'versionId'|'error'|'stages'>):'AUDIO'|'RENDER'|null{
 if(run.status!=='FAILED'||!run.versionId||!run.error)return null;
 if(run.error.cause==='INTERRUPTED'){const done=(stage:string)=>run.stages.some(s=>s.stage===stage&&(s.status==='DONE'||s.status==='SKIPPED'));return done('MUSIC')&&done('TTS')?'RENDER':done('COMPILE')?'AUDIO':null;}
 return ({COMPILE:'AUDIO',TTS:'AUDIO',MUSIC:'AUDIO',RENDER:'RENDER',QA:'RENDER'} as Record<string,'AUDIO'|'RENDER'>)[run.error.stage]??null;
}
/** One plain sentence for a stopped production; the raw stage/field/cause stay in Technical details. */
/** Where a stop came from, in the owner's words, plus the exact technical facts (every stop is
 * explained in the chat — voice service, music, Director AI, renderer, checks, or a bug in the app itself). */
export interface FailureInfo{runId:string;source:string;kind:'VOICE'|'MUSIC'|'DIRECTOR'|'RENDER'|'CHECKS'|'PREPARE'|'APP_BUG'|'APP';headline:string;suggestion:string;code:string;stage:string;message:string;at:string}
export function failureInfo(run:AutoRun):FailureInfo|null{
 const e=run.error;if(!e||run.status!=='FAILED')return null;const text=`${e.cause} ${e.message}`,{headline,suggestion}=plainFailure(run);
 const kind:FailureInfo['kind']=/TypeError|ReferenceError|RangeError|SyntaxError|Cannot read propert|is not a function|is not defined|undefined is not|ZodError|INTERNAL|UNEXPECTED/.test(text)&&!/^TTS_|^MUSIC_/.test(e.cause)?'APP_BUG'
  :/^TTS_|speech request|voice/i.test(text)?'VOICE':/^MUSIC_/.test(e.cause)||e.stage==='MUSIC'||e.stage==='MUSIC_POOL'?'MUSIC'
  :/NATIVE_|PROOF|AUTH|QUOTA|PROVIDER|SUBSCRIPTION|DIRECTOR|CHAT_|CAPACITY|VALIDATION|SCHEMA|RESPONSE_INVALID/.test(e.cause)||/^DIRECTOR/.test(e.stage)?'DIRECTOR'
  :e.stage==='RENDER'?'RENDER':e.stage==='QA'?'CHECKS':['INGEST','EVIDENCE'].includes(e.stage)?'PREPARE':'APP';
 const source={VOICE:'Voice service (text to speech)',MUSIC:'Music source',DIRECTOR:`Director AI (${run.input.provider}${run.input.model?` · ${run.input.model}`:''})`,RENDER:'Video renderer (this app)',CHECKS:'Automatic checks (this app)',PREPARE:'Recording preparation (this app)',APP_BUG:'A bug in this app',APP:'This app'}[kind];
 return {runId:run.id,source,kind,headline,suggestion,code:e.cause,stage:e.stage,message:e.message,at:run.updatedAt};
}
export function plainFailure(run:AutoRun):{headline:string;suggestion:string}{
 const e=run.error,stage=e?.stage??'';
 if(!e)return {headline:'The production stopped.',suggestion:'Try again.'};
 if(e.cause==='CANCELLED')return {headline:'You cancelled this production.',suggestion:'Press Produce video when you are ready.'};
 if(e.cause==='PAUSED_QUOTA'||/QUOTA/.test(e.cause))return {headline:`${run.input.provider} has reached its usage limit for now.`,suggestion:'Wait for the limit to reset, or choose another Director in the style options.'};
 if(/TIMEOUT/.test(e.cause))return {headline:`${run.input.provider} took too long to plan and was stopped${run.input.effort?` (effort ${run.input.effort})`:''}.`,suggestion:run.input.effort&&/high|max/.test(run.input.effort)?'Try again, or choose a lower effort in the style (Medium usually plans in one to two minutes).':'Try again; if it happens again, choose a lower effort or another Director.'};
 // The voice service (OpenRouter TTS) is not the Director: say so, with its own answer. Temporary outages were already retried.
 if(e.cause==='TTS_DAILY_LIMIT')return {headline:'The free voice service has used up today’s limit.',suggestion:e.message};
 if(/^TTS_/.test(e.cause))return {headline:e.cause==='TTS_KEY_REJECTED'?'The voice service rejected its key.':e.cause==='TTS_PAYMENT_REQUIRED'?'The voice service needs credit.':'The voice service did not answer, even after waiting and retrying.',suggestion:`${e.message} Press Try again; the Director's plan is kept, so it is not asked again.`};
 if(/PROOF|AUTH|PROVIDER_BLOCKED|NATIVE_/.test(e.cause))return {headline:`${run.input.provider} is not connected right now.`,suggestion:`${e.message&&e.message!=='No native request was made.'?`${e.message} `:''}Reconnect it (Settings › AI), then try again.`};
 if(stage==='RENDER'&&/FIT_REQUIRED|OVERFLOW|AMBIGUOUS|INVALID_CAPTION/.test(e.cause))return {headline:'The voice or music did not line up with the video timeline, so the preview was not rendered.',suggestion:'Try again — the plan, recorded voice and music mix are reused; only the render runs. The exact cause is in Technical details.'};
 if(e.cause==='INTERRUPTED')return {headline:'The app was closed while this video was being made.',suggestion:resumeFrom(run)?'Try again — the saved plan, voice and music are reused; only the unfinished steps run.':'Try again — the plan the Director already made is reused.'};
 const where=/DIRECTOR/.test(stage)?'while planning':stage==='TTS'?'while recording the voice':stage==='MUSIC'?'while mixing the music':stage==='RENDER'?'while rendering':stage==='QA'?'during the automatic checks':stage==='EVIDENCE'?'while preparing the extra frames':'';
 return {headline:`The production stopped ${where}.`.replace(' .','.'),suggestion:/Inspect the Director run record/.test(e.suggestion??'')&&e.message?e.message:e.suggestion};
}
