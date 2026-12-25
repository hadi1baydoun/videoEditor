import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {nativeStatus,REASONING_EFFORTS,type ReasoningEffort} from '../director/transport.js';
import {selectVisionModel} from './collector.js';
import {parseCodexModels,MODEL_CATALOG_OUTPUT_LIMIT} from './codex-collector.js';
import {resolveNativeExecutable,scrubProviderEnvironment} from './status.js';
import {isTransportModel} from '../director/opencode.js';
import type {ProviderDefinition} from './registry.js';

/** usable=false: listed by the provider but not able to run the Director (it must see the frames, at no metered cost). */
/** efforts: the reasoning-effort levels this exact model accepts (from the provider's own catalog); defaultEffort: its default. */
export interface DirectorModel{id:string;label:string;usable:boolean;reason:string|null;efforts:ReasoningEffort[];defaultEffort:string|null}
const known=(levels:string[])=>levels.filter((l):l is ReasoningEffort=>(REASONING_EFFORTS as readonly string[]).includes(l));
export interface DirectorModelList{provider:string;models:DirectorModel[];listedAt:string;error:string|null}
const cache=new Map<string,{at:number;value:DirectorModelList}>(),TTL_MS=10*60_000;

/**
 * Every model a provider's own CLI lists (read-only local listing; no model request, no credentials read), each marked
 * usable or not for the Director. OpenCode: usable = image input at zero cost on the configured Coding Plan provider (the
 * live-proof filter). Codex: the listed image-capable models from `codex debug models`. Cached for ten minutes.
 */
export async function listDirectorModels(definition:ProviderDefinition,dataRoot:string,refresh=false):Promise<DirectorModelList>{
 const hit=cache.get(definition.id);if(hit&&!refresh&&Date.now()-hit.at<TTL_MS)return hit.value;
 const value=await list(definition,dataRoot);if(!value.error)cache.set(definition.id,{at:Date.now(),value});return value;
}
async function list(definition:ProviderDefinition,dataRoot:string):Promise<DirectorModelList>{
 const done=(models:DirectorModel[],error:string|null=null)=>({provider:definition.id,models,listedAt:new Date().toISOString(),error});
 const env=scrubProviderEnvironment(process.env),executable=await resolveNativeExecutable(definition.id,env).catch(()=>null);
 if(!executable)return done([],`${definition.id} is not installed on this computer.`);
 await mkdir(join(dataRoot,'provider-models'),{recursive:true});const folder=await mkdtemp(join(dataRoot,'provider-models','list-'));
 try{
  if(definition.transport==='opencode'&&definition.transportProviderId){
   const xdg=join(folder,'xdg-config');await mkdir(xdg);
   const {models}=await selectVisionModel(executable,{...env,XDG_CONFIG_HOME:xdg},folder,undefined,definition.transportProviderId);
   return done(models.filter(m=>isTransportModel(definition.transportProviderId!,m.id)).map(m=>({id:m.id,label:m.id.slice(definition.transportProviderId!.length+1),usable:m.image&&(m.costFree||definition.billing==='PAY_PER_USE'),reason:!m.image?'cannot see images':!m.costFree&&definition.billing!=='PAY_PER_USE'?'metered cost':null,efforts:known(m.efforts),defaultEffort:null})).sort((a,b)=>Number(b.usable)-Number(a.usable)));
  }
  if(definition.transport==='codex-cli'){const catalog=await nativeStatus(executable,['debug','models'],folder,env,MODEL_CATALOG_OUTPUT_LIMIT);return done(parseCodexModels(catalog.stdout).map(m=>({...m,efforts:known(m.efforts),usable:true,reason:null})));}
  return done([],`Model listing is not available for ${definition.id}.`);
 }catch(error){return done([],error instanceof Error?error.message.slice(0,300):'Listing models failed.');}
 finally{await rm(folder,{recursive:true,force:true}).catch(()=>{});}
}
