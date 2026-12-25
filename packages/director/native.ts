import {z} from 'zod';
/** A rejected answer (bounded to 256 KiB), kept only in the local database so validation failures can be diagnosed. */
const excerpt=(text:string)=>text.length<=256*1024?text:text.slice(0,200*1024)+" … "+text.slice(-50*1024);
import {credentialReady,discoverProviders,type ProviderStatus,type ProviderName} from '../providers/status.js';
import {prepareTask} from './runtime.js';
import {parseContext} from './validate.js';
import {validate,nextRepair,type ValidationResult} from './validate.js';
import {newCheckpoint,reserveCall,recordNativeFailure,type RunCheckpoint} from './runtime.js';
import {NativeTransportError,type ReasoningEffort,type NativeExecutionAuthority,type NativeAttachment,type NativeCompletion} from './transport.js';
import {invokeNative} from './invoke.js';
import {builtinRegistry} from '../providers/registry.js';
import type {CompileContext} from '../timeline/types.js';

const proof=z.object({status:z.enum(['PASSED','NOT_RUN','BLOCKED','FAILED']),evidenceClass:z.enum(['LIVE_PROVIDER','TEST_FIXTURE']).nullable(),observationId:z.string().uuid().nullable(),cliVersion:z.string().nullable(),model:z.string().nullable()}).strict();
/** Any registry provider id: Codex, Claude, GLM and every configured adapter are equal peers here. */
const providerName=z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
export const CapabilitySchema=z.object({name:providerName,cliVersion:z.string().nullable(),model:z.string().nullable(),authMode:z.enum(['SUBSCRIPTION','API_KEY','UNKNOWN','LOGGED_OUT']),policyStatus:z.enum(['PERMITTED','REVIEW_REQUIRED','BLOCKED']),ownerEnabled:z.boolean(),billingConfirmed:z.boolean(),isolation:proof,vision:proof,structuredOutput:proof,quota:z.object({status:z.enum(['UNKNOWN','AVAILABLE','PAUSED_QUOTA']),resetAt:z.string().datetime().nullable()}).strict()}).strict();
export type Capability=z.infer<typeof CapabilitySchema>;
const missingProof=(status:'NOT_RUN'|'BLOCKED')=>({status,evidenceClass:null,observationId:null,cliVersion:null,model:null});
export function readinessFromNativeStatus(status:ProviderStatus,owner:{enabled:boolean;billingConfirmed:boolean}):Capability{return {name:status.name,cliVersion:status.cliVersion,model:null,authMode:status.authMode,policyStatus:status.policyStatus,ownerEnabled:owner.enabled,billingConfirmed:owner.billingConfirmed,isolation:missingProof('BLOCKED'),vision:missingProof('NOT_RUN'),structuredOutput:missingProof('NOT_RUN'),quota:{status:'UNKNOWN',resetAt:null}};}
export function evaluateProvider(input:unknown){
 const parsed=CapabilitySchema.safeParse(input);if(!parsed.success)return {eligible:false,blockers:['CAPABILITY_RECORD_INVALID']};const c=parsed.data,blockers:string[]=[];
 if(!c.ownerEnabled)blockers.push('OWNER_DISABLED');if(!c.cliVersion)blockers.push('NATIVE_CLI_UNVERIFIED');if(!credentialReady(c.authMode,c.name))blockers.push(c.authMode==='API_KEY'?'PAID_API_PROHIBITED':'SUBSCRIPTION_AUTH_REQUIRED');if(c.policyStatus!=='PERMITTED')blockers.push('PROVIDER_POLICY_UNRESOLVED');if(!c.billingConfirmed)blockers.push('SUBSCRIPTION_BILLING_UNCONFIRMED');if(!c.model)blockers.push('MODEL_UNVERIFIED');
 for(const [name,p]of [['ISOLATION',c.isolation],['VISION',c.vision],['STRUCTURED_OUTPUT',c.structuredOutput]]as const)if(p.status!=='PASSED'||p.evidenceClass!=='LIVE_PROVIDER'||!p.observationId||p.cliVersion!==c.cliVersion||p.model!==c.model)blockers.push(`${name}_LIVE_PROOF_REQUIRED`);
 if(c.quota.status==='PAUSED_QUOTA')blockers.push('SUBSCRIPTION_QUOTA');return {eligible:blockers.length===0,blockers};
}
export function selectEligibleProvider(inputs:unknown[],preferred:string,ownerAllowsSwitch:boolean){
 const parsed=inputs.map(input=>CapabilitySchema.safeParse(input));if(parsed.some(p=>!p.success))return {status:'BLOCKED' as const,code:'CAPABILITY_RECORD_INVALID'};const providers=parsed.map(p=>p.data!);if(new Set(providers.map(p=>p.name)).size!==providers.length)return {status:'BLOCKED' as const,code:'DUPLICATE_PROVIDER_ACCOUNT_ROUTE'};
 const primary=providers.find(p=>p.name===preferred);if(primary&&evaluateProvider(primary).eligible)return {status:'SELECTED' as const,provider:primary.name,switched:false};if(!ownerAllowsSwitch)return {status:'BLOCKED' as const,code:primary?.quota.status==='PAUSED_QUOTA'?'SUBSCRIPTION_QUOTA':'PREFERRED_PROVIDER_INELIGIBLE'};
 const alternative=providers.find(p=>p.name!==preferred&&evaluateProvider(p).eligible);return alternative?{status:'SELECTED' as const,provider:alternative.name,switched:true}:{status:'BLOCKED' as const,code:'NO_OWNER_ENABLED_ELIGIBLE_PROVIDER'};
}
export interface NativeAdapterOptions {
 runtimeRoot:string;repositoryRoot:string;
 authority:()=>Promise<NativeExecutionAuthority|null>;
 resolveAttachment:(evidenceId:string,sha256:string)=>Promise<NativeAttachment>;
 compileContext?:CompileContext;
 initialCheckpoint?:RunCheckpoint;
 onDispatch?:(checkpoint:RunCheckpoint)=>Promise<void>|void;
 onCheckpoint?:(checkpoint:RunCheckpoint)=>Promise<void>|void;
 reasoningEffort?:ReasoningEffort|null;
}
export type DirectorRunResult=
 |{status:'BLOCKED'|'PAUSED_QUOTA'|'FAILED'|'CANCELLED';code:string;blockers:string[];issues?:{code:string;path:string;message?:string}[];responseExcerpt?:string;message:string;mediaSent:boolean;preparedTaskKey?:string;checkpoint?:RunCheckpoint}
 |{status:'VALIDATED';validation:Extract<ValidationResult,{ok:true}>;completion:NativeCompletion;checkpoint:RunCheckpoint;mediaSent:true;preparedTaskKey:string};
/** Default deployment has no native authority. Absence is a real B001 gate, never fabricated readiness. */
export class NativeDirectorAdapter{
 #status:ProviderStatus|null=null;#active:{requestId:string;controller:AbortController}|null=null;#checkpoint:RunCheckpoint|null=null;
 constructor(readonly name:string,private readonly owner:{enabled:boolean;billingConfirmed:boolean},private readonly discovery:()=>Promise<ProviderStatus[]>=()=>discoverProviders(),private readonly options?:NativeAdapterOptions){}
 async discover(){const providers=await this.discovery();this.#status=providers.find(p=>p.name===this.name)??null;return this.#status;}
 authStatus(){return this.#status?.authMode??'UNKNOWN';}
 policyStatus(){return this.#status?.policyStatus??'REVIEW_REQUIRED';}
 async probeCapabilities(){const authority=await this.options?.authority();if(authority){const eligibility=evaluateProvider(authority.capability);return {status:eligibility.eligible?'ELIGIBLE' as const:'BLOCKED' as const,code:eligibility.eligible?'FRESH_NATIVE_CHECK_REQUIRED':'NATIVE_CAPABILITY_UNPROVEN',vision:authority.capability.vision.status,structuredOutput:authority.capability.structuredOutput.status,message:'Stored native observations require fresh executable and subscription checks before dispatch.',blockers:eligibility.blockers};}return {status:'BLOCKED' as const,code:'B001_RUNTIME_ISOLATION',vision:'NOT_RUN',structuredOutput:'NOT_RUN',message:'No approved native runtime profile currently proves tool/code denial. No generation or capability test was sent.'};}
 prepare(context:unknown){return prepareTask(context);}
 async #run(mode:'PLAN'|'REVISE'|'REVIEW',contextInput:unknown,signal?:AbortSignal):Promise<DirectorRunResult>{
  const blocked=(code:string,blockers=[code],message='No native request was made.'):DirectorRunResult=>({status:'BLOCKED',code,blockers,message,mediaSent:false});
  let context;try{context=parseContext(contextInput);}catch{return blocked('INVALID_CONTEXT');}if(context.mode!==mode)return blocked('REQUEST_MODE');if(this.#active)return blocked('NATIVE_BUSY');
  const prepared=prepareTask(context);if(prepared.status==='BLOCKED')return blocked(prepared.code,[prepared.code],prepared.message);
  try{await this.discover();}catch{return blocked('NATIVE_DISCOVERY_FAILED');}
  const authority=await this.options?.authority();if(!authority||!this.options){const blockers=this.#status?evaluateProvider(readinessFromNativeStatus(this.#status,this.owner)).blockers:['NATIVE_CLI_UNVERIFIED'];return {...blocked('B001_RUNTIME_ISOLATION',[...new Set(['B001_RUNTIME_ISOLATION',...blockers])],this.#status?.blocker),preparedTaskKey:prepared.task.cacheKey};}
  const capability=CapabilitySchema.parse(authority.capability),eligibility=evaluateProvider(capability);if(!eligibility.eligible)return blocked('NATIVE_CAPABILITY_UNPROVEN',eligibility.blockers);
  // A discovery that came back incomplete (a native status command failed or timed out) is retried once before blocking.
  if(!this.#status?.cliVersion||!credentialReady(this.#status.authMode,this.name)){try{await this.discover();}catch{/* checked below */}}
  {const st=this.#status,why=[!this.owner.enabled&&'provider not enabled for this project',!this.owner.billingConfirmed&&'billing not confirmed',capability.name!==this.name&&`test is for ${capability.name}`,!st&&'provider not found on this computer',st&&st.cliVersion!==capability.cliVersion&&`tool version ${st.cliVersion??'unreadable'} differs from the tested ${capability.cliVersion}`,st&&!credentialReady(st.authMode,this.name)&&`credential check returned ${st.authMode}`,st&&st.policyStatus!=='PERMITTED'&&'provider policy not permitted'].filter(Boolean);
   if(why.length)return blocked('NATIVE_CAPABILITY_CHANGED',['NATIVE_CAPABILITY_CHANGED'],`No native request was made: ${why.join('; ')}.`);}
  // Only providers whose registry transport has an implemented, proof-bound native invocation dispatch. Others stay blocked until an adapter lands.
  if(!builtinRegistry().hasLiveTransport(this.name))return blocked('NATIVE_TRANSPORT_UNAVAILABLE');
  const controller=new AbortController(),abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();this.#active={requestId:context.requestId,controller};let checkpoint=this.options.initialCheckpoint??newCheckpoint(context),repairs=checkpoint.repairsUsed??0,repairPrompt:string|undefined,mediaSent=false,repairedIssues:{code:string;path:string;message?:string}[]|undefined,lastRejected:string|undefined;
  if(checkpoint.requestId!==context.requestId||checkpoint.state!=='PREPARED_LOCAL'||checkpoint.maxCalls!==context.limits.maxCalls){this.#active=null;signal?.removeEventListener('abort',abort);return blocked('INVALID_CHECKPOINT');}
  try{
   const attachments=await Promise.all(prepared.task.attachmentIntents.map(item=>this.options!.resolveAttachment(item.evidenceId,item.sha256)));
   for(;;){checkpoint=reserveCall(checkpoint);this.#checkpoint=checkpoint;if(checkpoint.state!=='RUNNING')return {status:'BLOCKED',code:'CALL_LIMIT',blockers:['CALL_LIMIT'],...(repairedIssues?{issues:repairedIssues}:{}),...(lastRejected?{responseExcerpt:excerpt(lastRejected)}:{}),message:'The bounded request call limit was reached.',mediaSent,checkpoint};
    const started=Date.now(),entry={call:checkpoint.callsUsed,reason:repairPrompt?'SEMANTIC_REPAIR' as const:'PLAN' as const,startedAt:new Date(started).toISOString(),durationMs:null as number|null,images:attachments.length,usage:null as {inputTokens:number|null;outputTokens:number|null;cachedInputTokens:number|null}|null,...(repairPrompt&&repairedIssues?{issueCodes:[...new Set(repairedIssues.map(i=>i.code))].slice(0,12)}:{})};checkpoint={...checkpoint,callLog:[...(checkpoint.callLog??[]),entry].slice(-8)};
    const completion=await invokeNative({reasoningEffort:this.options.reasoningEffort??null,task:prepared.task,authority,runtimeRoot:this.options.runtimeRoot,repositoryRoot:this.options.repositoryRoot,attachments,signal:controller.signal,repairPrompt,onDispatch:async()=>{await this.options!.onDispatch?.(checkpoint);}});mediaSent=true;entry.durationMs=Date.now()-started;entry.usage=completion.usage??null;checkpoint={...checkpoint,callLog:[...(checkpoint.callLog??[]).slice(0,-1),entry]};await this.options.onCheckpoint?.(checkpoint);
    const validation=validate(context,completion.responseText,this.options.compileContext,{strictBudgets:repairs===0});if(validation.ok){this.#checkpoint=checkpoint;return {status:'VALIDATED',validation,completion,checkpoint,mediaSent:true,preparedTaskKey:prepared.task.cacheKey};}
    const repair=nextRepair(validation,{attempts:repairs});if(repair.status!=='REPAIR_REQUIRED')return {status:'FAILED',code:'DIRECTOR_INVALID_OUTPUT',blockers:validation.issues.map(issue=>issue.code),issues:validation.issues.map(({code,path,message})=>({code,path,message:String(message??'').slice(0,300)})),responseExcerpt:excerpt(completion.responseText),message:validation.ok===false&&validation.compileError?`Deterministic compile failed at ${validation.compileError.stage} (${validation.compileError.field}): ${validation.compileError.message} Suggested fix: ${validation.compileError.suggestion}`:'Native output failed schema, evidence or fact validation. It was not applied.',mediaSent,checkpoint};lastRejected=completion.responseText;repairs=repair.attempts;repairPrompt=`${repair.prompt}
Your previous rejected response follows. Correct it in place (keep everything that was valid) instead of rebuilding; some transports (Codex exec) are stateless between calls:
${completion.responseText.slice(0,prepared.task.maxResponseBytes)}`;repairedIssues=validation.issues.map(({code,path,message})=>({code,path,message:String(message??'').slice(0,300)}));checkpoint={...checkpoint,repairsUsed:repairs,lastRepairIssues:repairedIssues.slice(0,12),state:'PREPARED_LOCAL'};await this.options.onCheckpoint?.(checkpoint);
   }
  }catch(error){const code=error instanceof NativeTransportError?error.code:'NATIVE_REQUEST_FAILED';mediaSent ||= error instanceof NativeTransportError&&error.mediaSent;checkpoint=recordNativeFailure(checkpoint,{kind:code==='SUBSCRIPTION_QUOTA'?'QUOTA':code==='NATIVE_TIMEOUT'?'TIMEOUT':code==='SUBSCRIPTION_AUTH_REQUIRED'?'AUTH':'ISOLATION'});this.#checkpoint=checkpoint;await this.options.onCheckpoint?.(checkpoint);return {status:code==='SUBSCRIPTION_QUOTA'?'PAUSED_QUOTA':code==='CANCELLED'?'CANCELLED':'FAILED',code,blockers:[code],...(repairedIssues?{issues:repairedIssues}:{}),...(lastRejected?{responseExcerpt:excerpt(lastRejected)}:{}),message:error instanceof NativeTransportError?error.message:'Native execution failed before a validated response was available.',mediaSent,checkpoint};
  }finally{signal?.removeEventListener('abort',abort);this.#active=null;}
 }
 plan(context:unknown,signal?:AbortSignal){return this.#run('PLAN',context,signal);}
 revise(context:unknown,signal?:AbortSignal){return this.#run('REVISE',context,signal);}
 review(context:unknown,signal?:AbortSignal){return this.#run('REVIEW',context,signal);}
 cancel(runId:string){z.string().uuid().parse(runId);if(this.#active?.requestId===runId){this.#active.controller.abort();return {runId,status:'CANCELLING' as const,ownedProcessStopped:false};}return {runId,status:'NOT_RUNNING' as const,ownedProcessStopped:false};}
 usageObservation(){return {status:this.#checkpoint?.state==='PAUSED_QUOTA'?'PAUSED_QUOTA' as const:'UNKNOWN' as const,remaining:null,resetAt:this.#checkpoint?.quotaResetAt??null,source:'NATIVE_RUN_OBSERVATION' as const};}
}
