import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';
import {AppError} from '../core/contracts.js';
import {hashJson,type Store} from '../core/store.js';
import type {VoiceObservation,ProductionVoiceObservation} from './preflight.js';
import {currentTtsSettings,genericPlanningVoice,savedTtsSettings} from './tts/planning.js';

export interface VoiceAuthorization {id:string;voiceId:string;modelId:string;profile?:'development'|'production';rightsStatement:string;rightsEvidenceUrl:string;observedTier:string;createdAt:string;revokedAt:string|null;accountFingerprint?:string;productionObservationHash?:string;productionMetadataHash?:string;action?:'ACTIVATE_EXACT_PRODUCTION_VOICE'}
export function configuredProductionVoice(){try{return z.object({voice:z.object({production:z.object({voiceId:z.string().regex(/^[A-Za-z0-9_-]{1,100}$/)})})}).parse(JSON.parse(readFileSync(join(process.cwd(),'config','defaults.json'),'utf8'))).voice.production.voiceId;}catch{throw new AppError('VOICE_PROFILE_UNSUPPORTED','The configured production voice identifier is invalid.',409);}}
export function assertProductionActivation(authorization:VoiceAuthorization|null|undefined,production:ProductionVoiceObservation|null|undefined,account:VoiceObservation,voiceId:string,at=Date.now()){
 if(!authorization||authorization.profile!=='production'||authorization.action!=='ACTIVATE_EXACT_PRODUCTION_VOICE'||authorization.revokedAt||authorization.voiceId!==voiceId||!production||production.voiceId!==voiceId||authorization.accountFingerprint!==production.accountFingerprint||authorization.accountFingerprint!==account.accountFingerprint||authorization.productionMetadataHash!==production.metadataHash||authorization.observedTier!==account.tier)throw new AppError('VOICE_PRODUCTION_INACTIVE','The exact production voice, account and rights require explicit current owner activation.',409);
 const age=at-Date.parse(production.observedAt);if(!Number.isFinite(age)||age< -60_000||age>900_000||production.accountObservationHash!==hashJson(account)||production.available!==true||production.safety!=='NONE'||production.pricing!=='STANDARD_RATE_FILTER_CONFIRMED'||production.disableAtUnix!==null&&production.disableAtUnix*1000<=at+900_000)throw new AppError('PRODUCTION_VOICE_PREFLIGHT_REQUIRED','Refresh the exact production voice availability and standard-rate account observation before sending speech.',409);
 return {voiceId:production.voiceId,name:production.name,profile:'production' as const};
}
/** Read-only planning selection; it never activates a voice or authorizes a send. */
export function selectedPlanningVoice(store:Store,observation:VoiceObservation|null){
 if(!observation)return null;const table=store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='service_settings'").get(),read=(key:string)=>{const row=table?store.db.prepare('SELECT json FROM service_settings WHERE key=?').get(key):null;return row?JSON.parse(String(row.json)):null;},authorization=read('voice.owner.authorization') as VoiceAuthorization|null;
 if(authorization?.profile==='production'){try{return assertProductionActivation(authorization,read('voice.production.preflight'),observation,configuredProductionVoice());}catch{return null;}}
 return observation.developmentVoice?.category==='premade'?{...observation.developmentVoice,profile:'development' as const}:null;
}
/** Director planning voice (ADR-028): an explicitly saved non-ElevenLabs TTS selection is the owner's current choice;
 * otherwise an ElevenLabs activation/premade observation keeps its existing behaviour; otherwise the (default or saved)
 * generic TTS provider when its local key is present. Read-only; never sends speech or authorizes spend. */
export function resolvePlanningVoice(store:Store,observation:VoiceObservation|null,projectRoot:string=process.cwd()){
 const saved=savedTtsSettings(store);if(saved&&saved.provider!=='elevenlabs')return genericPlanningVoice(saved,projectRoot);
 return selectedPlanningVoice(store,observation)??genericPlanningVoice(saved??currentTtsSettings(store),projectRoot);
}
