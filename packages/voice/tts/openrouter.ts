import {AppError} from '../../core/contracts.js';
import {loadLocalSecret} from './env.js';
import {ttsRequestHash,type TTSProvider,type TTSProviderDescriptor,type TTSRequest,type TTSResult} from './types.js';

/** OpenRouter TTS adapter — the primary speech route.
 * POST https://openrouter.ai/api/v1/audio/speech with the owner-managed OPENROUTER_API_KEY.
 * Model and voice are configuration, never hardcoded policy. */
export const OPENROUTER_SPEECH_URL='https://openrouter.ai/api/v1/audio/speech';
export const OPENROUTER_MODELS_URL='https://openrouter.ai/api/v1/models';
/** OpenRouter lists speech models separately from chat models. */
export const OPENROUTER_SPEECH_MODELS_URL='https://openrouter.ai/api/v1/models?output_modalities=speech';
/** A voice setting that sends no voice name: some speech models (e.g. Fish Audio) speak in their own default voice only. */
export const MODEL_DEFAULT_VOICE='model-default';
const MAX_AUDIO_BYTES=32*1024*1024,MAX_BODY_CHARS=20000;

export type FetchLike=(url:string,init:{method:string;headers:Record<string,string>;body?:string;signal?:AbortSignal})=>Promise<{status:number;headers:Record<string,string|string[]|undefined>;body:Buffer}>;

export class OpenRouterTTSProvider implements TTSProvider {
  readonly descriptor:TTSProviderDescriptor={id:'openrouter',label:'OpenRouter TTS',keyEnv:'OPENROUTER_API_KEY',supportsSpeed:true,supportsVoice:true,defaultModel:null,notes:'Any OpenRouter speech model (model and voice are configured, not hardcoded).'};
  constructor(private readonly projectRoot:string,private readonly fetcher:FetchLike=openRouterFetch){}
  async apiKey(){return loadLocalSecret('OPENROUTER_API_KEY',this.projectRoot);}
  async synthesize(request:TTSRequest,signal?:AbortSignal):Promise<TTSResult>{
    const key=await this.apiKey();
    if(!key)throw new AppError('TTS_KEY_MISSING',`Add OPENROUTER_API_KEY to the owner-managed local .env file. No key is sent to the browser.`,409);
    if(!request.text.trim())throw new AppError('TTS_TEXT_LIMIT','Speech text is empty.',409);
    if(request.text.length>MAX_BODY_CHARS)throw new AppError('TTS_TEXT_LIMIT','The narration segment exceeds the bounded request size; split it.',409);
    const body:{model:string;input:string;voice?:string;response_format:string;speed?:number;[extra:string]:unknown}={model:request.model,input:request.text,...(request.voice&&request.voice!==MODEL_DEFAULT_VOICE?{voice:request.voice}:{}),response_format:request.responseFormat,...(request.speed!=null?{speed:request.speed}:{}),...(request.options??{})};
    const response=await this.fetcher(OPENROUTER_SPEECH_URL,{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify(body),signal});
    if(response.status!==200){
      const detail=response.body.subarray(0,400).toString('utf8').replace(/\s+/g,' ').trim();
      if(response.status===429&&/per-day|daily/i.test(detail)){
        const reset=Number(/"X-RateLimit-Reset"\s*:\s*"?(\d{10,13})/.exec(detail)?.[1]),limit=/"X-RateLimit-Limit"\s*:\s*"?(\d+)/.exec(detail)?.[1];
        const at=Number.isFinite(reset)&&reset>0?new Date(reset<1e12?reset*1000:reset):null;
        throw new AppError('TTS_DAILY_LIMIT',`OpenRouter's free voice limit for today${limit?` (${limit} requests)`:''} is used up${at?`; it resets ${at.toLocaleString(undefined,{weekday:'short',hour:'2-digit',minute:'2-digit'})}`:''}. Each narration line is one request. Add credits on openrouter.ai (raises the free limit to 1000 a day), wait for the reset, or choose “No voice” in Style. OpenRouter said: ${detail.slice(0,200)}`,429);
      }
      throw new AppError(response.status===401?'TTS_KEY_REJECTED':response.status===402?'TTS_PAYMENT_REQUIRED':response.status===429?'TTS_RATE_LIMITED':'TTS_PROVIDER_FAILED',`OpenRouter speech request failed (HTTP ${response.status}). ${detail}`,502);
    }
    if(!response.body.length||response.body.length>MAX_AUDIO_BYTES)throw new AppError('TTS_AUDIO_INVALID','OpenRouter returned an empty or oversized audio body.',502);
    const contentType=headerValue(response.headers,'content-type')??'application/octet-stream';
    if(!/^audio\//i.test(contentType)&&!/^application\/octet-stream$/i.test(contentType))throw new AppError('TTS_AUDIO_INVALID',`OpenRouter did not return audio (content-type ${contentType}).`,502);
    return {audio:response.body,contentType,metadata:{provider:'openrouter',model:request.model,voice:request.voice,responseFormat:request.responseFormat,speed:request.speed,generationId:headerValue(response.headers,'x-request-id')??headerValue(response.headers,'openrouter-request-id')??null,characters:request.text.length,generatedAt:new Date().toISOString(),requestHash:ttsRequestHash(request)}};
  }
  /** The speech models OpenRouter serves today, with whether each costs nothing and its voices (public list, no key needed). */
  async listSpeechModels(signal?:AbortSignal):Promise<{id:string;name:string|null;free:boolean;voices:string[]|null}[]>{
    const response=await this.fetcher(OPENROUTER_SPEECH_MODELS_URL,{method:'GET',headers:{},signal});
    if(response.status!==200)throw new AppError('TTS_MODELS_UNAVAILABLE',`OpenRouter speech model list failed (HTTP ${response.status}).`,502);
    const parsed=JSON.parse(response.body.toString('utf8')) as {data?:{id:string;name?:string;pricing?:Record<string,string>;supported_voices?:string[]|null}[]};
    return (parsed.data??[]).map(m=>({id:m.id,name:m.name??null,free:Object.values(m.pricing??{}).every(v=>Number(v)===0)&&Object.keys(m.pricing??{}).length>0,voices:Array.isArray(m.supported_voices)?m.supported_voices:null}));
  }
  async listModels(signal?:AbortSignal){
    const key=await this.apiKey();
    if(!key)throw new AppError('TTS_KEY_MISSING','Add OPENROUTER_API_KEY to discover speech models, or configure the model manually.',409);
    const response=await this.fetcher(OPENROUTER_MODELS_URL,{method:'GET',headers:{Authorization:`Bearer ${key}`},signal});
    if(response.status!==200)throw new AppError('TTS_MODELS_UNAVAILABLE',`OpenRouter model discovery failed (HTTP ${response.status}). Configure the model manually.`,502);
    let parsed:{data?:{id:string;name?:string;architecture?:{output_modality?:string|null}}[]}|null=null;
    try{parsed=JSON.parse(response.body.toString('utf8'));}catch{throw new AppError('TTS_MODELS_UNAVAILABLE','OpenRouter model discovery returned invalid JSON.',502);}
    return ((parsed?.data)??[]).map(model=>({id:model.id,name:model.name??null,audioOutput:(model.architecture?.output_modality??'').toLowerCase().includes('audio')||/\b(tts|speech|voice|audio)\b/i.test(model.id)})).slice(0,400);
  }
}

export function headerValue(headers:Record<string,string|string[]|undefined>,name:string):string|null{const value=headers[name]??headers[name.toLowerCase()];if(Array.isArray(value))return value[0]??null;return value??null;}

export async function openRouterFetch(url:string,init:{method:string;headers:Record<string,string>;body?:string;signal?:AbortSignal}):Promise<{status:number;headers:Record<string,string|string[]|undefined>;body:Buffer}>{
  const response=await fetch(url,{method:init.method,headers:init.headers,body:init.body,signal:init.signal});
  const chunks:Buffer[]=[];let bytes=0;const reader=response.body?.getReader();
  if(reader){for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>MAX_AUDIO_BYTES){reader.cancel().catch(()=>{});throw new AppError('TTS_AUDIO_INVALID','Provider audio exceeds the bounded size.',502);}chunks.push(Buffer.from(value));}}
  return {status:response.status,headers:Object.fromEntries(response.headers.entries()),body:Buffer.concat(chunks)};
}
