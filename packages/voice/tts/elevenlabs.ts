import {AppError} from '../../core/contracts.js';
import {loadLocalSecret} from './env.js';
import {ttsRequestHash,type TTSProvider,type TTSProviderDescriptor,type TTSRequest,type TTSResult} from './types.js';

/** Optional ElevenLabs adapter. The project no longer depends on it: OpenRouter TTS is the
 * primary route and ElevenLabs blocks nothing. Voice/model/rights/account checks for the
 * metered ElevenLabs workflow stay in the existing Speech workspace. */
export class ElevenLabsTTSProvider implements TTSProvider {
  readonly descriptor:TTSProviderDescriptor={id:'elevenlabs',label:'ElevenLabs (optional)',keyEnv:'ELEVENLABS_API_KEY',supportsSpeed:true,supportsVoice:true,defaultModel:'eleven_multilingual_v2',notes:'Optional adapter for the existing ElevenLabs account; never required.'};
  constructor(private readonly projectRoot:string=process.cwd(),private readonly fetcher:(url:string,init:RequestInit)=>Promise<Response>=fetch){}
  async apiKey(){return loadLocalSecret('ELEVENLABS_API_KEY',this.projectRoot);}
  async synthesize(request:TTSRequest,signal?:AbortSignal):Promise<TTSResult>{
    const key=await this.apiKey();
    if(!key)throw new AppError('TTS_KEY_MISSING','Add ELEVENLABS_API_KEY to the local .env file to use the optional ElevenLabs adapter, or switch TTS provider to OpenRouter.',409);
    const response=await this.fetcher(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(request.voice)}`,{method:'POST',headers:{'xi-api-key':key,'Content-Type':'application/json',Accept:`audio/${request.responseFormat}`},body:JSON.stringify({text:request.text,model_id:request.model,...(request.speed!=null?{speed:request.speed}:{}),...(request.options??{})}),signal});
    if(!response.ok){const detail=(await response.text()).slice(0,300);throw new AppError(response.status===401?'TTS_KEY_REJECTED':'TTS_PROVIDER_FAILED',`ElevenLabs speech request failed (HTTP ${response.status}). ${detail}`,502);}
    const audio=Buffer.from(await response.arrayBuffer());
    if(!audio.length)throw new AppError('TTS_AUDIO_INVALID','ElevenLabs returned no audio.',502);
    return {audio,contentType:response.headers.get('content-type')??'audio/mpeg',metadata:{provider:'elevenlabs',model:request.model,voice:request.voice,responseFormat:request.responseFormat,speed:request.speed,generationId:response.headers.get('request-id')??null,characters:request.text.length,generatedAt:new Date().toISOString(),requestHash:ttsRequestHash(request)}};
  }
}
