import {createHash} from 'node:crypto';
import {z} from 'zod';

/**
 * Generic TTS architecture. No provider is mandatory: the pipeline is
 * text → selected TTS provider → audio file → validate audio → provenance → continue.
 * Provider differences stay inside adapters.
 */
export type TTSProviderKind='openrouter'|'elevenlabs'|'kokoro';

export interface TTSProviderDescriptor {id:TTSProviderKind;label:string;keyEnv:string;supportsSpeed:boolean;supportsVoice:boolean;defaultModel:string|null;notes:string}

export interface TTSRequest {
  text:string;
  model:string;
  voice:string;
  /** Container requested from the provider (mp3/wav/…). */
  responseFormat:string;
  speed?:number;
  /** Provider-specific extra options passed through verbatim (bounded). */
  options?:Record<string,string|number|boolean>;
}

export interface TTSSynthesisMetadata {
  provider:TTSProviderKind;
  model:string;
  voice:string;
  responseFormat:string;
  speed:number|undefined;
  /** Provider generation/request id when returned (header or body). */
  generationId:string|null;
  characters:number;
  generatedAt:string;
  /** Exact canonical request (without secrets) for provenance/reuse. */
  requestHash:string;
}

export interface TTSResult {audio:Buffer;contentType:string;metadata:TTSSynthesisMetadata}

export interface TTSProvider {
  readonly descriptor:TTSProviderDescriptor;
  /** Test/build credentials from the owner-managed local environment; never sent to the browser. */
  apiKey():Promise<string|null>;
  synthesize(request:TTSRequest,signal?:AbortSignal):Promise<TTSResult>;
  /** Best-effort model discovery; manual model entry always remains possible. */
  listModels?(signal?:AbortSignal):Promise<{id:string;name:string|null;audioOutput:boolean}[]>;
  /** Best-effort voice discovery for a model. */
  listVoices?(model:string,signal?:AbortSignal):Promise<{id:string;name:string|null}[]>;
  /** Local providers (no key): whether the engine is installed on this PC. */
  localReady?():boolean;
}

/** The default Kokoro voice: Fenrir, American English, male. */
export const DEFAULT_LOCAL_VOICE='am_fenrir';
export const ttsSettingsSchema=z.object({
  // The default narration voice is Kokoro "Fenrir" (American English, male) — free, on this PC,
  // no key and no daily limit. OpenRouter / ElevenLabs remain one click away in Settings → AI → Voice.
  provider:z.enum(['openrouter','elevenlabs','kokoro']).default('kokoro'),
  model:z.string().trim().min(1).max(200).default('kokoro-82m'),
  voice:z.string().trim().min(1).max(200).default(DEFAULT_LOCAL_VOICE),
  responseFormat:z.enum(['mp3','wav','opus','aac','flac','pcm']).default('wav'),
  speed:z.number().min(0.25).max(4).nullable().default(null),
  options:z.record(z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),z.union([z.string().max(500),z.number(),z.boolean()])).default({})
}).strict();
export type TTSSettings=z.infer<typeof ttsSettingsSchema>;
export const ttsTestInput=z.object({text:z.string().trim().min(1).max(600).default('This is a short voice test from Algonney Video Factory.'),settings:ttsSettingsSchema.partial().optional()}).strict();

/** Canonical, secret-free request fingerprint for reuse and provenance. */
export function ttsRequestHash(request:TTSRequest):string{
  return createHash('sha256').update(JSON.stringify({providerRequest:{model:request.model,voice:request.voice,responseFormat:request.responseFormat,speed:request.speed??1,options:request.options??{},text:request.text}})).digest('hex');
}
