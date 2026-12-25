import {invokeNativeOpenCode,opencodeArgumentProfileHash,GLM_AGENT,GLM_ARGUMENT_PROFILE_HASH,GLM_PROVIDER_ID} from './opencode.js';
import {invokeNativeCodex,NativeTransportError,type NativeCompletion,type NativeInvocation} from './transport.js';
import {AppError} from '../core/contracts.js';
import {builtinRegistry,type ProviderDefinition} from '../providers/registry.js';

function openCodeTransport(definition:ProviderDefinition){
 const agent=definition.id==='GLM'?GLM_AGENT:`avf-${definition.id.toLowerCase()}`;
 const providerId=definition.transportProviderId??GLM_PROVIDER_ID;
 return {providerName:definition.id,providerId,agent,profileHash:definition.id==='GLM'&&providerId===GLM_PROVIDER_ID?GLM_ARGUMENT_PROFILE_HASH:opencodeArgumentProfileHash(providerId,agent)};
}

/** Routes to the transport of the provider whose live proof authorised this call. Never falls back to another provider.
 * Adding a provider means adding/configuring a registry definition with a known transport — orchestration stays unchanged. */
/** Waits before asking the same model again after a "model is at capacity" refusal. */
const CAPACITY_WAIT_MS=[15_000,45_000];
const pause=(ms:number,signal?:AbortSignal)=>new Promise<void>((done,fail)=>{if(signal?.aborted){fail(signal.reason);return;}
 const t=setTimeout(()=>{signal?.removeEventListener('abort',abort);done();},ms),abort=()=>{clearTimeout(t);fail(signal!.reason);};signal?.addEventListener('abort',abort,{once:true});});
/**
 * A "selected model is at capacity" refusal means the provider did no work on the request, so the same request is sent
 * again to the same provider and model after a short wait (twice, ~1 minute in total). Never another model or provider.
 */
export async function invokeNative(input:NativeInvocation):Promise<NativeCompletion>{
 for(let attempt=0;;attempt++){
  try{return await invokeNativeOnce(input);}
  catch(error){
   if(!(error instanceof AppError)||error.code!=='PROVIDER_CAPACITY'||input.signal?.aborted)throw error;
   if(attempt>=CAPACITY_WAIT_MS.length){const {name,model}=input.authority.capability;
    throw new NativeTransportError('PROVIDER_CAPACITY',`${name}${model?` model ${model}`:''} is at capacity at the provider right now (asked ${attempt+1} times over about a minute). Pick another model in the chat bar, or try again in a few minutes. No paid fallback was used.`,error instanceof NativeTransportError?error.mediaSent:false);}
   await pause(CAPACITY_WAIT_MS[attempt],input.signal);
  }
 }
}
async function invokeNativeOnce(input:NativeInvocation):Promise<NativeCompletion>{
 const provider=input.authority.capability.name;
 if(builtinRegistry().has(provider)){
  const definition=builtinRegistry().get(provider);
  if(definition.transport==='codex-cli')return invokeNativeCodex(input);
  if(definition.transport==='opencode')return invokeNativeOpenCode(input,openCodeTransport(definition));
 }
 throw new NativeTransportError('PROVIDER_TRANSPORT_UNAVAILABLE',`${provider} has no enabled native transport. Configure an adapter (codex-cli or opencode transport) in config/providers.json.`,false);
}
export {openCodeTransport};
