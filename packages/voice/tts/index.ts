import {ElevenLabsTTSProvider} from './elevenlabs.js';
import {OpenRouterTTSProvider} from './openrouter.js';
import {KokoroTTSProvider} from './kokoro.js';
import {retryTransient} from '../../core/retry.js';
import {type TTSProvider,type TTSProviderKind,type TTSRequest,type TTSSettings,type TTSResult} from './types.js';
export { ElevenLabsTTSProvider } from './elevenlabs.js';
export { OpenRouterTTSProvider, OPENROUTER_SPEECH_URL, OPENROUTER_MODELS_URL } from './openrouter.js';
export { loadLocalSecret } from './env.js';
export { KokoroTTSProvider, KOKORO_MODEL, kokoroVoices, kokoroInstalled } from './kokoro.js';
export * from './types.js';

/** TTS provider registry: equal peers, selected by settings. Adding a provider = adding an adapter here. */
export function ttsProviders(projectRoot:string=process.cwd()):Record<TTSProviderKind,TTSProvider>{
  return {openrouter:withTransientRetry(new OpenRouterTTSProvider(projectRoot)),elevenlabs:withTransientRetry(new ElevenLabsTTSProvider(projectRoot)),kokoro:new KokoroTTSProvider(projectRoot)};
}
/** Every speech request retries a temporary provider failure (HTTP 5xx/429, network drop) on the same provider and model. */
function withTransientRetry<P extends TTSProvider>(provider:P):P{
  const synthesize=provider.synthesize.bind(provider);
  provider.synthesize=((request:TTSRequest,signal?:AbortSignal)=>retryTransient(()=>synthesize(request,signal),{signal,onRetry:(attempt,error)=>console.warn(`[tts] ${provider.descriptor.id} temporary failure, retry ${attempt}: ${error instanceof Error?error.message.slice(0,160):String(error)}`)})) as P['synthesize'];
  return provider;
}



export function ttsRequestFromSettings(settings:TTSSettings,text:string):TTSRequest{
  return {text,model:settings.model,voice:settings.voice,responseFormat:settings.responseFormat,speed:settings.speed??undefined,options:Object.keys(settings.options).length?settings.options:undefined};
}

export type {TTSResult};
