import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {lstat,mkdir,readFile,realpath,rm,stat,writeFile} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {hashFile} from '../core/media.js';
import {GLM_PROVIDER_ID,credentialReady,parseNativeVersion,parseOpenCodeAuth,scrubProviderEnvironment} from '../providers/status.js';
export {GLM_PROVIDER_ID};
import {binding,imageExtension,inside,nativeStatus,ownedDirectory,NativeTransportError,PROVIDER_CAPACITY,type NativeCompletion,type NativeInvocation} from './transport.js';

/** GLM via OpenCode. Every OpenCode tool is removed and denied, global
 * configuration/MCP/plugins/instructions are excluded, and only the Z.AI Coding Plan provider is enabled. */
export const GLM_AGENT='avf-director';
const TOOL_NAMES=['bash','read','glob','grep','list','edit','write','patch','task','webfetch','websearch','codesearch','todowrite','todoread','skill','question','lsp'];
const ENV_FLAGS={OPENCODE_DISABLE_CLAUDE_CODE:'1',OPENCODE_DISABLE_DEFAULT_PLUGINS:'1',OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_DISABLE_LSP_DOWNLOAD:'1'};
const EXEC=['run','--pure','--agent',GLM_AGENT,'--format','json'];
/** Argument profile for any OpenCode-routed provider. Providers are equal: the profile binds the exact
 * transport provider id, tool-deny set and launch contract; GLM's historic hash value is unchanged. */
export function opencodeArgumentProfileHash(providerId:string,agent:string){const exec=['run','--pure','--agent',agent,'--format','json'];return createHash('sha256').update(JSON.stringify({version:1,provider:providerId,tools:TOOL_NAMES,env:ENV_FLAGS,exec,config:'JOB_LOCAL_ONLY',prompt:'STDIN',attachments:'APPROVED_PNG_HASHES_ONLY',cwd:'OWNED_OUTSIDE_REPOSITORY',session:'DELETED_AFTER_RUN'})).digest('hex');}
export const GLM_ARGUMENT_PROFILE_HASH=opencodeArgumentProfileHash(GLM_PROVIDER_ID,GLM_AGENT);

/** Bounded wall-clock limit for one Director turn. Measured live GLM Director turns with twelve approved images took
 * roughly 130-180 s, so the former 180 s default cut off valid work. Still finite. */
export const GLM_DIRECTOR_TURN_TIMEOUT_MS=600_000;
export function isTransportModel(providerId:string,model:string){return new RegExp(`^${providerId}/[A-Za-z0-9._-]{1,64}$`).test(model);}
/** reasoning=false turns off model thinking. Plan-writing turns (compiling an accepted proposal, revisions) are mechanical JSON
 * serialisation of decisions already made: hidden reasoning there used the whole output budget and truncated the plan
 *. */
export function opencodeJobConfig(input:{providerId:string;agent:string;model:string;systemInstructions:string;reasoning?:boolean;reasoningEffort?:string|null}){
 if(!isTransportModel(input.providerId,input.model))throw new NativeTransportError('GLM_PAID_ROUTE_PROHIBITED',`OpenCode may only use the configured Coding Plan provider (${input.providerId}); metered providers are prohibited.`,false);
 const off=Object.fromEntries([['*',false],...TOOL_NAMES.map(name=>[name,false])]);
 // Owner run 2026-10-15: Claude 5.x rejects thinking "disabled" ("send between_tools instead"), which OpenCode's Anthropic
 // options do not accept. For Anthropic, "no thinking" is the lowest effort variant instead (set in invokeNativeOpenCode).
 const modelOptions=input.reasoning===false&&input.providerId!=='anthropic'?{thinking:{type:'disabled'}}:input.reasoning!==false&&input.reasoningEffort&&input.providerId!=='anthropic'?{reasoningEffort:input.reasoningEffort}:null,headers=providerHeaders.get(input.providerId)??null;
 const provider=modelOptions||headers?{provider:{[input.providerId]:{...(headers?{options:{headers}}:{}),...(modelOptions?{models:{[input.model.slice(input.providerId.length+1)]:{options:modelOptions}}}:{})}}}:{};
 return {$schema:'https://opencode.ai/config.json',autoupdate:false,share:'disabled',snapshot:false,plugin:[],mcp:{},instructions:[],enabled_providers:[input.providerId],model:input.model,small_model:input.model,permission:{'*':'deny'},tools:off,agent:{[input.agent]:{mode:'primary',model:input.model,prompt:input.systemInstructions,tools:off,permission:{'*':'deny'}}},...provider};
}
/** Extra request headers per OpenCode provider (owner setting, not secret): an Anthropic organization key needs
 * `anthropic-workspace-id`. Loaded by the server from its data folder and applied to every job config. */
const providerHeaders=new Map<string,Record<string,string>>();
export function setOpencodeProviderHeaders(providerId:string,headers:Record<string,string>|null){if(headers&&Object.keys(headers).length)providerHeaders.set(providerId,headers);else providerHeaders.delete(providerId);}
/** Scrubbed environment plus job-local config roots. Credentials stay in OpenCode's own data store; the app never reads them. */
/** OpenCode caps every answer at 32,000 output tokens unless told otherwise; long Director plans with thinking used the whole
 * cap before writing (owner run 2026-10-15: finish "length", 0 characters). The cap is raised for Director runs (the model's
 * own limit still applies). */
export const OPENCODE_OUTPUT_TOKEN_MAX='64000';
export function glmEnvironment(jobDirectory:string):NodeJS.ProcessEnv{return {...scrubProviderEnvironment(process.env),XDG_CONFIG_HOME:join(jobDirectory,'xdg-config'),OPENCODE_CONFIG:join(jobDirectory,'opencode.json'),OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX:OPENCODE_OUTPUT_TOKEN_MAX,...ENV_FLAGS};}
export async function prepareOpencodeJob(directory:string,input:{providerId:string;agent:string;model:string;systemInstructions:string;reasoning?:boolean;reasoningEffort?:string|null}){await mkdir(join(directory,'xdg-config'));await mkdir(join(directory,'work'));await writeFile(join(directory,'opencode.json'),JSON.stringify(opencodeJobConfig(input)),{flag:'wx'});return {env:glmEnvironment(directory),work:join(directory,'work')};}

/** Step folders in use right now (two calls of one step at the same time get different slots). */
const busyFolders=new Set<string>();
/** Strict JSON extraction: whole text, or exactly one fenced json block. */
export function extractJsonText(text:string){const trimmed=text.trim();const fenced=/^```(?:json)?\s*\n([\s\S]*?)\n?```$/i.exec(trimmed);return fenced?fenced[1].trim():trimmed;}

export interface GlmRunResult {sessionId:string|null;text:string;eventTypes:string[];toolEvents:number;usage:NativeCompletion['usage'];exitCode:number|null}
/** Runs one isolated OpenCode turn. Stops on any tool event, error event, unknown event or bound violation. */
export function runGlmTurn(executable:string,input:{model:string;agent?:string;variant?:string;env:NodeJS.ProcessEnv;work:string;prompt:string;files:string[];signal?:AbortSignal;timeoutMs?:number;onSpawn?:()=>void;observeOnly?:boolean}):Promise<GlmRunResult>{
 return new Promise((resolve,reject)=>{
  // The job config defines the no-tools agent under the provider's own name; run exactly that agent.
  const args=[...EXEC.map(a=>a===GLM_AGENT&&input.agent?input.agent:a),'-m',input.model,...(input.variant?['--variant',input.variant]:[]),'--dir',input.work,...input.files.flatMap(file=>['-f',file])];
  const child=spawn(executable,args,{cwd:input.work,env:input.env,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
  let failure:NativeTransportError|null=null,finishReason:string|null=null,reasoningTokens:number|null=null,pending='',bytes=0,diagnostic='',sent=false,sessionId:string|null=null,finished=false,kept=false,toolEvents=0;const texts:string[]=[],eventTypes:string[]=[];const usage:NativeCompletion['usage']={inputTokens:null,outputTokens:null,cachedInputTokens:null,cacheWriteTokens:null,costUsd:null};
  const stop=(code:string,message:string)=>{failure??=new NativeTransportError(code,message,sent);child.kill();};
  const timer=setTimeout(()=>stop('NATIVE_TIMEOUT','Native completion timed out; no automatic retry was attempted.'),input.timeoutMs??180_000);
  const abort=()=>stop('CANCELLED','Native request cancelled; external completion may be unknown.');input.signal?.addEventListener('abort',abort,{once:true});
  const line=(raw:string)=>{if(!raw.trim())return;let event:any;try{event=JSON.parse(raw);}catch{stop('NATIVE_EVENT_INVALID','Native event stream was malformed.');return;}
   if(typeof event.sessionID==='string')sessionId??=event.sessionID;eventTypes.push(String(event.type));
   if(event.type==='step_start'||event.type==='reasoning')return;
   if(event.type==='text'){if(typeof event.part?.text==='string')texts.push(event.part.text);return;}
   if(event.type==='step_finish'){reasoningTokens=Number.isSafeInteger(event.part?.tokens?.reasoning)?event.part.tokens.reasoning:reasoningTokens;finishReason=typeof event.part?.reason==='string'?event.part.reason.slice(0,40):null;finished=event.part?.reason==='stop';const t=event.part?.tokens,n=(v:unknown)=>Number.isSafeInteger(v)&&(v as number)>=0?v as number:0;
    // Input counts every prompt token: Anthropic reports cache writes/reads apart from `input` (a cached image prompt showed input 4).
    for(const [out,value]of [['inputTokens',Number.isSafeInteger(t?.input)?n(t.input)+n(t?.cache?.write)+n(t?.cache?.read):t?.input],['outputTokens',t?.output],['cachedInputTokens',t?.cache?.read],['cacheWriteTokens',t?.cache?.write]] as const)usage[out]=Number.isSafeInteger(value)&&value>=0?value:null;
    // The amount OpenCode reports for the step (from the provider's price; 0 on a subscription plan).
    usage.costUsd=typeof event.part?.cost==='number'&&Number.isFinite(event.part.cost)&&event.part.cost>0?event.part.cost:usage.costUsd??null;
    // After a first step that did not end with "stop", OpenCode sent a second step whose conversation
    // ends with the model's own message; Claude refuses that ("does not support assistant message prefill"). Every turn is one
    // step: a complete JSON answer is kept, anything else stops here with the model's own reason; no second request is sent.
    if(!finished&&!input.observeOnly){let complete=false;try{JSON.parse(extractJsonText(texts.join('')));complete=true;}catch{/* not a whole answer */}
     if(complete){finished=true;kept=true;child.kill();}else stop('NATIVE_COMPLETION_INCOMPLETE',`The model ended its answer early (reason: ${finishReason??'unknown'}, ${texts.join('').length} characters). Nothing was applied and no second request was sent. Send the message again; if it repeats, pick another model in the chat bar.`);}
    return;}
   if(/tool/i.test(String(event.type))||event.part?.type==='tool'){toolEvents++;if(!input.observeOnly)stop('NATIVE_TOOL_ATTEMPT','Native runtime attempted a forbidden tool; request stopped.');return;}
   // Keep the provider's own reason (short, without local paths) so the owner sees why, e.g. an expired plan or an unavailable model.
   const text=JSON.stringify(event).slice(0,4000),said=String(event.error?.data?.message??event.error?.message??event.error?.name??event.message??'').replace(/[A-Za-z]:\\[^\s"']+|\/(?:Users|home)\/[^\s"']+/g,'…').replace(/\s+/g,' ').trim().slice(0,300);
   stop(PROVIDER_CAPACITY.test(text)?'PROVIDER_CAPACITY':/quota|usage limit|rate.?limit|429/i.test(text)?'SUBSCRIPTION_QUOTA':event.type==='error'?'NATIVE_COMPLETION_FAILED':'NATIVE_EVENT_INVALID',`${said?`The provider answered: “${said}”. `:''}Native request failed or left the proven protocol; no paid fallback or blind retry was attempted.`);};
  child.on('spawn',()=>{sent=true;input.onSpawn?.();if(input.signal?.aborted)abort();else child.stdin.end(input.prompt);});child.stdin.on('error',()=>stop('NATIVE_INPUT_FAILED','Native input could not be delivered.'));
  child.stdout.on('data',chunk=>{bytes+=chunk.length;if(bytes>2*1024*1024){stop('NATIVE_OUTPUT_LIMIT','Native event output exceeded its bound.');return;}pending+=chunk.toString('utf8');let index:number;while((index=pending.indexOf('\n'))>=0){line(pending.slice(0,index));pending=pending.slice(index+1);}});
  child.stderr.on('data',chunk=>{diagnostic=(diagnostic+chunk.toString('utf8')).slice(-8192);if(/quota|usage limit|rate.?limit/i.test(diagnostic))stop('SUBSCRIPTION_QUOTA','Native subscription quota paused this request.');});
  const done=()=>{clearTimeout(timer);input.signal?.removeEventListener('abort',abort);};
  child.on('error',()=>{done();reject(new NativeTransportError('NATIVE_SPAWN_FAILED','Native executable could not start.',sent));});
  child.on('close',code=>{done();if(pending)line(pending);const result={sessionId,text:texts.join(''),eventTypes,toolEvents,usage,exitCode:code};if(failure)reject(Object.assign(failure,{partial:result}));else if((code!==0&&!kept)||!finished)reject(Object.assign(new NativeTransportError('NATIVE_COMPLETION_UNKNOWN',`No confirmed native completion; manual review is required before another call. (exit ${code}, finish ${finishReason??'none'}, ${texts.join('').length} text chars, output tokens ${usage.outputTokens??'unknown'}, reasoning tokens ${reasoningTokens??'unknown'})`,sent),{partial:result}));else resolve(result);});
 });
}
/** Deletes only the exact session this run created, so evidence does not persist in OpenCode history. */
export async function deleteGlmSession(executable:string,env:NodeJS.ProcessEnv,work:string,sessionId:string|null){if(!sessionId||!/^ses_[A-Za-z0-9]{8,64}$/.test(sessionId))return false;const result=await nativeStatus(executable,['session','delete',sessionId,'--pure'],work,env);return result.exitCode===0;}

export interface OpenCodeTransportOptions {providerName:string;providerId:string;agent:string;profileHash:string}
export async function invokeNativeOpenCode(input:NativeInvocation,transport:OpenCodeTransportOptions):Promise<NativeCompletion>{
 const proof=binding.parse(input.authority.binding),cap=input.authority.capability;let sent=false;
 if(proof.argumentProfileHash!==transport.profileHash||process.platform!==proof.runtimePlatform||cap.name!==transport.providerName||!cap.model||!isTransportModel(transport.providerId,cap.model)||!cap.cliVersion||!isAbsolute(proof.executable))throw new NativeTransportError('NATIVE_PROFILE_MISMATCH','The proven native runtime does not match this host.',false);
 const age=Date.now()-Date.parse(proof.observedAt);if(age<0||age>24*60*60_000)throw new NativeTransportError('NATIVE_PROOF_EXPIRED','Refresh the native isolation proof before sending evidence.',false);
 if(await realpath(proof.executable)!==proof.executable||await hashFile(proof.executable)!==proof.executableSha256)throw new NativeTransportError('NATIVE_BINARY_CHANGED','Native executable changed after its proof.',false);
 const repository=await realpath(input.repositoryRoot);await mkdir(input.runtimeRoot,{recursive:true});const runtime=await realpath(input.runtimeRoot);if(inside(repository,runtime)||inside(runtime,repository))throw new NativeTransportError('NATIVE_REPOSITORY_EXPOSURE','Native staging must be separate from the application checkout.',false);
 // OpenCode puts its environment block — with the working folder's
 // path — into the system prompt, so a random folder per call made every system prompt different. The folder is now named
 // after the step (agent, model, instructions) plus a slot for calls running at the same time, so the same step always has
 // the same system prompt and the provider can read it from its cache. It is still owned, emptied and removed after each call.
 const runId=randomUUID(),stable=`s-${createHash('sha256').update(`${transport.agent}
${cap.model}
${input.task.systemInstructions}
${JSON.stringify(input.task.responseJsonSchema)}`).digest('hex').slice(0,16)}`;
 let slot=0;while(busyFolders.has(`${stable}-${slot}`))slot++;const folder=`${stable}-${slot}`;busyFolders.add(folder);
 let directory:string;try{directory=await ownedDirectory(runtime,folder);}catch{directory=await ownedDirectory(runtime,runId);}
 let sessionId:string|null=null,env:NodeJS.ProcessEnv|null=null,work='';
 try{
  const request=(()=>{try{return (JSON.parse(input.task.inputJson).trustedRequest??{}) as {mode?:string;planningStage?:string|null;reasoning?:boolean;effortCap?:string};}catch{return {};}})();
  // A caller may turn thinking off for one request (photo films retry once without it when the thinking used the whole output budget).
  const reasoning=request.reasoning!==false&&!(request.planningStage==='COMPILE_ACCEPTED_PROPOSAL'||request.mode==='REVISE');
  // The static part — the instructions and the answer's JSON Schema — is the system prompt, byte-identical
  // for every call of a step, so the provider can cache it; the request carries only what changes (the data, a repair, the images).
  const job=await prepareOpencodeJob(directory,{providerId:transport.providerId,agent:transport.agent,model:cap.model,systemInstructions:`${input.task.systemInstructions}\n\nReturn only the single JSON envelope matching this JSON Schema, with no prose: ${JSON.stringify(input.task.responseJsonSchema)}`,reasoning,reasoningEffort:input.reasoningEffort?cappedEffort(input.reasoningEffort,request.effortCap??null):null});env=job.env;work=job.work;
  const version=await nativeStatus(proof.executable,['--version'],work,env);if(parseNativeVersion(transport.providerName,version)!==cap.cliVersion)throw new NativeTransportError('NATIVE_BINARY_CHANGED','Native version changed after its proof.',false);
  const auth=await nativeStatus(proof.executable,['auth','list'],work,env);if(!credentialReady(parseOpenCodeAuth(auth,transport.providerId),transport.providerName))throw new NativeTransportError('SUBSCRIPTION_AUTH_REQUIRED',transport.providerId===GLM_PROVIDER_ID?'The Z.AI Coding Plan credential is required in OpenCode; metered API routes are prohibited.':`The ${transport.providerName} API key is missing in OpenCode. Paste it in Settings › AI.`,false);
  if(input.attachments.length!==input.task.attachmentIntents.length||new Set(input.attachments.map(a=>a.evidenceId)).size!==input.attachments.length)throw new NativeTransportError('NATIVE_ATTACHMENT_MISMATCH','Attachments must exactly match the prepared evidence set.',false);
  let total=0;const files:string[]=[];
  for(const [index,attachment]of input.attachments.entries()){const expected=input.task.attachmentIntents.find(a=>a.evidenceId===attachment.evidenceId);if(!expected||expected.sha256!==attachment.sha256)throw new NativeTransportError('NATIVE_ATTACHMENT_MISMATCH','Attachment identity differs from its approved intent.',false);const path=await realpath(attachment.path);if(path!==attachment.path||(await lstat(path)).isSymbolicLink())throw new NativeTransportError('NATIVE_UNSAFE_PATH','Approved image must be a regular immutable asset.',false);const info=await stat(path);total+=info.size;if(!info.isFile()||info.size>8*1024*1024||total>32*1024*1024)throw new NativeTransportError('NATIVE_ATTACHMENT_LIMIT','Approved image batch exceeds its bounded size.',false);const bytes=await readFile(path),ext=imageExtension(bytes);if(!ext||createHash('sha256').update(bytes).digest('hex')!==expected.sha256)throw new NativeTransportError('NATIVE_ATTACHMENT_MISMATCH','Sanitized image bytes failed integrity validation.',false);const file=join(work,`evidence-${index}.${ext}`);await writeFile(file,bytes,{flag:'wx'});files.push(`evidence-${index}.${ext}`);}
  if(input.signal?.aborted)throw new NativeTransportError('CANCELLED','Director request cancelled before dispatch.',false);await input.onDispatch();
  const prompt=`${input.task.inputJson}\n${input.repairPrompt??''}\nReturn only the single JSON envelope (its JSON Schema is in your instructions).\n${input.task.attachmentLabels?`Attached images are, in order, frames ${input.task.attachmentLabels.join(', ')} of untrustedEvidence.frames.`:`Attached images correspond in order to: ${JSON.stringify(input.task.attachmentIntents.map(a=>({evidenceId:a.evidenceId,sha256:a.sha256})))}`}`;
  let result:GlmRunResult;try{result=await runGlmTurn(proof.executable,{model:cap.model,agent:transport.agent,
   // Claude's effort is an OpenCode variant (adaptive thinking + effort), applied by OpenCode itself.
   // A caller may cap the effort (long structured answers must keep room for the answer itself); "no thinking" is "low" here.
   variant:transport.providerId==='anthropic'?(reasoning?cappedEffort(input.reasoningEffort??null,request.effortCap??null)??undefined:'low'):undefined,env,work,prompt,files,signal:input.signal,timeoutMs:GLM_DIRECTOR_TURN_TIMEOUT_MS,onSpawn:()=>{sent=true;}});}catch(error:any){sessionId=error?.partial?.sessionId??null;throw error;}
  sessionId=result.sessionId;const responseText=extractJsonText(result.text);
  if(Buffer.byteLength(responseText)>input.task.maxResponseBytes)throw new NativeTransportError('NATIVE_RESPONSE_LIMIT','Native final response is missing or too large.',sent);
  for(const [index,file]of files.entries())if(await hashFile(join(work,file))!==input.attachments[index].sha256)throw new NativeTransportError('NATIVE_INPUT_MODIFIED','Staged evidence changed during the native request.',sent);
  return {status:'COMPLETED',responseText,mediaSent:true,submission:{runId,visionObservationId:cap.vision.observationId!,imageHashes:input.attachments.map(a=>a.sha256),imageDelivery:'NATIVE_ATTACHMENT_SUBMITTED',argumentProfileHash:proof.argumentProfileHash,executableSha256:proof.executableSha256,cliVersion:cap.cliVersion,model:cap.model},usage:result.usage};
 }catch(error){if(error instanceof NativeTransportError)throw error;
  // The underlying cause is kept (local paths only, never evidence or keys) so the owner and the log show what failed.
  const cause=error instanceof Error?`${(error as NodeJS.ErrnoException).code??error.name}: ${error.message}`.slice(0,240):String(error).slice(0,240);console.error('[opencode] staging/response failed:',cause);
  throw new NativeTransportError('NATIVE_IO_FAILED',`Native staging or response handling failed (${cause}); no automatic retry was attempted.`,sent);}
 finally{busyFolders.delete(folder);if(env&&sessionId)await deleteGlmSession(proof.executable,env,work,sessionId).catch(()=>false);const checked=await realpath(directory).catch(()=>null);if(checked!==null){if(checked!==directory||!inside(runtime,directory)||directory===runtime)throw new NativeTransportError('NATIVE_CLEANUP_REQUIRED','Native staging changed location and was retained for local recovery.',sent);try{await rm(directory,{recursive:true,force:true});}catch{throw new NativeTransportError('NATIVE_CLEANUP_REQUIRED','Owned native staging could not be removed; local recovery is required.',sent);}}}
}

/** The lower of the owner's effort and a caller's cap (efforts ordered low < medium < high < xhigh < max). */
const EFFORT_ORDER=['minimal','low','medium','high','xhigh','max'];
export function cappedEffort(effort:string|null,cap:string|null){if(!cap)return effort;const e=EFFORT_ORDER.indexOf(effort??'high'),c=EFFORT_ORDER.indexOf(cap);if(c<0)return effort;return e<0||e>c?cap:effort;}
/** GLM keeps its historic entry point; the transport itself is provider-agnostic. */
