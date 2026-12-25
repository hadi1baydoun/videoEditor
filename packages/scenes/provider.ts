import {readFileSync} from 'node:fs';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';
import {AppError} from '../core/contracts.js';
import {loadLocalSecret,localSecretPresent} from '../voice/tts/env.js';
import {publicGet} from '../music/network.js';
import {updateSceneSpend} from './store.js';
import type {Store} from '../core/store.js';

/** Only image-to-video models, no LLM or text-to-image billing route. Owner pins the model and its bounded inputs. */
export const VideoConfigSchema=z.object({provider:z.literal('replicate'),model:z.literal('bytedance/seedance-1-pro'),version:z.string().regex(/^[a-f0-9]{64}$/),imageInput:z.string().regex(/^[a-z_]{1,40}$/),promptInput:z.string().regex(/^[a-z_]{1,40}$/).default('prompt'),lastFrameInput:z.string().regex(/^[a-z_]{1,40}$/).nullable().default(null),durationInput:z.string().regex(/^[a-z_]{1,40}$/).nullable().default(null),maxChargeMicrousd:z.number().int().positive().max(1_000_000_000),rightsConfirmed:z.literal(true),input:z.record(z.string(),z.union([z.string().max(300),z.number(),z.boolean()])).default({})}).strict();
export type VideoConfig=z.infer<typeof VideoConfigSchema>;
export function videoConfig(root=process.cwd()):VideoConfig|null{try{return VideoConfigSchema.parse(JSON.parse(readFileSync(join(root,'config','scene-generation.json'),'utf8')));}catch(e){return null;}}
export function videoCapability(root=process.cwd()){const config=videoConfig(root);return {configured:!!config&&localSecretPresent('REPLICATE_API_TOKEN',root),provider:config?.provider??null,model:config?.model??null,version:config?.version??null,maxChargeMicrousd:config?.maxChargeMicrousd??null,boundaryFrames:!!config?.lastFrameInput,detail:config&&localSecretPresent('REPLICATE_API_TOKEN',root)?'Reference-guided AI footage is configured. Each request reserves its configured maximum charge; actual invoice cost remains unknown.':'AI footage is unavailable. Configure an image-to-video model and REPLICATE_API_TOKEN. Branded graphics remain available.'};}
const Prediction=z.object({id:z.string().regex(/^[a-z0-9]{8,80}$/),status:z.enum(['starting','processing','succeeded','failed','canceled']),output:z.unknown().optional(),metrics:z.unknown().optional()});
async function request(token:string,path:string,body?:unknown,signal?:AbortSignal){const response=await fetch(`https://api.replicate.com/v1/${path}`,{method:body===undefined?'GET':'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json','Cancel-After':'10m'},body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(30_000)]):AbortSignal.timeout(30_000)});if(!response.ok)throw new AppError('SCENE_PROVIDER_REQUEST_FAILED',`Image-to-video provider returned HTTP ${response.status}. No automatic paid retry.`,502);const raw=await response.text();if(raw.length>1_000_000)throw new AppError('SCENE_PROVIDER_OUTPUT_LIMIT','Provider metadata exceeds its limit.');return Prediction.parse(JSON.parse(raw));}
async function imageData(store:Store,id:string){const asset=store.asset(id);if(asset.mime!=='image/png'||asset.size>8*1024*1024)throw new AppError('SCENE_REFERENCE_INVALID','A bounded sanitized PNG reference is required.');const {contained,hashFile}=await import('../core/media.js');await contained(join(store.root,'assets'),asset.path);if(await hashFile(asset.path)!==asset.sha256)throw new AppError('SCENE_REFERENCE_CHANGED','The scene reference changed.');return `data:image/png;base64,${(await readFile(asset.path)).toString('base64')}`;}
export async function generateFootage(store:Store,input:{config:VideoConfig;reservationId:string;referenceId:string;boundaryId?:string;prompt:string;duration:number;output:string;root:string;signal?:AbortSignal;predictionId?:string;beforeDispatch:()=>void;onPrediction:(id:string)=>void}){
 const token=await loadLocalSecret('REPLICATE_API_TOKEN',input.root);if(!token)throw new AppError('SCENE_PROVIDER_UNCONFIGURED','Add the image-to-video token locally.');const c=input.config;
 if(!input.predictionId){const check=await fetch(`https://api.replicate.com/v1/models/${c.model}/versions/${c.version}`,{headers:{Authorization:`Bearer ${token}`},redirect:'error',signal:input.signal?AbortSignal.any([input.signal,AbortSignal.timeout(30_000)]):AbortSignal.timeout(30_000)});if(!check.ok)throw new AppError('SCENE_MODEL_PIN_UNVERIFIED','The configured version is not verified as belonging to the supported image-to-video model.');const metadata=await check.json() as {id?:string;openapi_schema?:{components?:{schemas?:{Input?:{properties?:Record<string,unknown>}}}}};const fields=metadata.openapi_schema?.components?.schemas?.Input?.properties??{};if(metadata.id!==c.version||![c.imageInput,c.promptInput,...(c.lastFrameInput?[c.lastFrameInput]:[]),...(c.durationInput?[c.durationInput]:[])].every(k=>k in fields))throw new AppError('SCENE_MODEL_CAPABILITY_UNVERIFIED','Configured reference/prompt/duration/boundary fields do not match the pinned video model.');}
 const params={...c.input,[c.promptInput]:input.prompt,[c.imageInput]:await imageData(store,input.referenceId),...(c.durationInput?{[c.durationInput]:input.duration<=5?5:10}:{}),...(input.boundaryId&&c.lastFrameInput?{[c.lastFrameInput]:await imageData(store,input.boundaryId)}:{})};
 let predictionId=input.predictionId,completed=false;
 try{
  if(!predictionId){input.beforeDispatch();updateSceneSpend(store,input.reservationId,'UNKNOWN',{dispatchStarted:true,provider:c.provider,model:c.model,version:c.version});const p=await request(token,'predictions',{version:c.version,input:params},input.signal);predictionId=p.id;input.onPrediction(p.id);updateSceneSpend(store,input.reservationId,'RESERVED',{predictionId:p.id});}
  const started=Date.now();let p;
  for(;;){p=await request(token,`predictions/${predictionId}`,undefined,input.signal);if(['succeeded','failed','canceled'].includes(p.status))break;if(Date.now()-started>11*60_000)throw new AppError('SCENE_PROVIDER_TIMEOUT','The provider request timed out; reconcile this request before retrying.');await delay(2000,undefined,{signal:input.signal});}
  completed=true;updateSceneSpend(store,input.reservationId,'COMMITTED',{predictionId,status:p.status,metrics:p.metrics??null,actualCostMicrousd:null});
  if(p.status!=='succeeded')throw new AppError('SCENE_PROVIDER_FAILED','The provider did not produce a successful candidate. Its charge ceiling is retained.');
  const url=typeof p.output==='string'?p.output:Array.isArray(p.output)&&p.output.length===1&&typeof p.output[0]==='string'?p.output[0]:null;if(!url)throw new AppError('SCENE_PROVIDER_MALFORMED','Provider output contains no single video asset.');
  const parsed=new URL(url);if(!/^(?:[a-z0-9-]+\.)*replicate\.delivery$/.test(parsed.hostname))throw new AppError('SCENE_PROVIDER_URL_DENIED','The provider output is not hosted by the approved media delivery service.');
  const media=await publicGet(url,[parsed.hostname],200*1024*1024,input.signal,{totalTimeoutMs:5*60_000});await writeFile(input.output,media.body,{flag:'wx'});return {predictionId,provider:c.provider,model:c.model,version:c.version,metrics:p.metrics??null,actualCostMicrousd:null,reservedCeilingMicrousd:c.maxChargeMicrousd};
 }catch(e){if(!completed){updateSceneSpend(store,input.reservationId,'UNKNOWN',{predictionId:predictionId??null,reason:input.signal?.aborted?'CANCELLATION_REQUESTED':'RECONCILIATION_REQUIRED'});if(predictionId&&input.signal?.aborted)try{const result=await request(token,`predictions/${predictionId}/cancel`,{});if(['canceled','failed','succeeded'].includes(result.status))updateSceneSpend(store,input.reservationId,'COMMITTED',{predictionId,status:result.status,actualCostMicrousd:null});}catch{/* Keep the reservation: cancellation is not proof of no charge. */}}throw e;}
}

/** Read-only reconciliation of a known remote request. Unknown dispatches without an id retain their reservation. */
export async function refreshSceneRequests(store:Store,projectId:string,root:string){
 const token=await loadLocalSecret('REPLICATE_API_TOKEN',root);if(!token)throw new AppError('SCENE_PROVIDER_UNCONFIGURED','Add the provider token locally to refresh existing request status.');
 const {sceneSpend}=await import('./store.js');
 for(const r of sceneSpend(store,projectId).records.filter(r=>['RESERVED','UNKNOWN'].includes(String(r.state))&&r.predictionId)){
  const result=await request(token,`predictions/${String(r.predictionId)}`);if(['succeeded','failed','canceled'].includes(result.status))updateSceneSpend(store,String(r.id),'COMMITTED',{status:result.status,metrics:result.metrics??null,actualCostMicrousd:null});
 }
 return sceneSpend(store,projectId);
}
