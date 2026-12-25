import {createHash} from 'node:crypto';
import type {Store} from '../../core/store.js';
import {localSecretPresent} from './env.js';
import {ttsProviders} from './index.js';
import {ttsSettingsSchema,type TTSProviderKind,type TTSSettings} from './types.js';

/** Generic TTS planning voice (ADR-028). The Director binds narration to a stable, secret-free voice
 * identity derived from the saved TTS settings: `<provider>:<model>:<voice>` (bounded to the 128-char
 * voiceId contract; longer identities use a deterministic hash form). It never sends speech. */
const PROVIDER_KINDS:readonly TTSProviderKind[]=['openrouter','elevenlabs','kokoro'];
export interface GenericPlanningVoice {voiceId:string;name:string;profile:'development';provider:TTSProviderKind;model:string;voice:string;generic:true}
function table(store:Store){return !!store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='service_settings'").get();}
/** Saved TTS settings, or null when the owner never saved any (defaults still apply to the TTS workspace). */
export function savedTtsSettings(store:Store):TTSSettings|null{if(!table(store))return null;const row=store.db.prepare("SELECT json FROM service_settings WHERE key='tts.settings'").get();return row?ttsSettingsSchema.parse(JSON.parse(String(row.json))):null;}
export function currentTtsSettings(store:Store):TTSSettings{return savedTtsSettings(store)??ttsSettingsSchema.parse({});}
export function ttsPlanningVoiceId(settings:Pick<TTSSettings,'provider'|'model'|'voice'>){const plain=`${settings.provider}:${settings.model}:${settings.voice}`;return plain.length<=128?plain:`${settings.provider}:sha256:${createHash('sha256').update(JSON.stringify({model:settings.model,voice:settings.voice})).digest('hex')}`;}
/** Generic voices carry a registered TTS provider prefix; ElevenLabs premade/production voice ids never contain ':'. */
export function genericTtsProvider(voiceId:string|null|undefined):TTSProviderKind|null{const prefix=voiceId?.split(':',1)[0];return voiceId?.includes(':')&&PROVIDER_KINDS.includes(prefix as TTSProviderKind)?prefix as TTSProviderKind:null;}
export function isGenericTtsVoiceId(voiceId:string|null|undefined){return genericTtsProvider(voiceId)!==null;}
/** Read-only: the configured TTS provider/model/voice when its owner-managed key is present locally. */
export function genericPlanningVoice(settings:TTSSettings,projectRoot:string=process.cwd()):GenericPlanningVoice|null{
 const provider=ttsProviders(projectRoot)[settings.provider];if(!provider||!(provider.descriptor.keyEnv?localSecretPresent(provider.descriptor.keyEnv,projectRoot):provider.localReady?.()??false))return null;
 return {voiceId:ttsPlanningVoiceId(settings),name:`${provider.descriptor.label} · ${settings.voice}`,profile:'development',provider:settings.provider,model:settings.model,voice:settings.voice,generic:true};
}
