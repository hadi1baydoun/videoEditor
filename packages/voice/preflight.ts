import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parseEnv} from 'node:util';
import {z} from 'zod';
import {AppError} from '../core/contracts.js';
import {hashJson} from '../core/store.js';
import type {DictionaryObservation} from './pronunciation.js';

// Secrets are loaded only into this service client, never into process.env or a
// native Director child. No key, upstream body or fetch error is returned/logged.
export async function loadVoiceKey(projectRoot: string): Promise<string | null> {
  if (process.env.ELEVENLABS_API_KEY?.trim()) return process.env.ELEVENLABS_API_KEY.trim();
  try {
    const contents = await readFile(join(projectRoot,'.env'));
    if (contents.length > 64 * 1024) throw new AppError('VOICE_CONFIG_TOO_LARGE','The local voice configuration is too large.');
    // Windows PowerShell 5.1 writes UTF-8 with BOM (Set-Content/Out-File) or
    // UTF-16LE (`>`); a BOM would otherwise corrupt the first variable name.
    const text = contents[0]===0xFF&&contents[1]===0xFE ? contents.subarray(2).toString('utf16le')
      : contents[0]===0xFE&&contents[1]===0xFF ? Buffer.from(contents.subarray(2)).swap16().toString('utf16le')
      : contents.toString('utf8').replace(/^﻿/,'');
    return parseEnv(text).ELEVENLABS_API_KEY?.trim() || null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    if (error instanceof AppError) throw error;
    throw new AppError('VOICE_CONFIG_UNREADABLE','The local voice key could not be loaded.');
  }
}

const subscriptionSchema = z.object({
  tier:z.string().max(80),status:z.string().max(80),
  character_count:z.number().int().nonnegative(),character_limit:z.number().int().nonnegative(),
  max_credit_limit_extension:z.union([z.number().nonnegative(),z.literal('unlimited')]).optional(),
  allowed_to_extend_character_limit:z.boolean().optional(),can_extend_character_limit:z.boolean().optional(),
  next_character_count_reset_unix:z.number().int().nullable().optional(),
});
const voicesSchema = z.object({voices:z.array(z.object({
  voice_id:z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),name:z.string().max(200).nullable().optional(),
  category:z.string(),available_for_tiers:z.array(z.string()).optional(),
})).max(1000),has_more:z.boolean().optional()});
const modelsSchema = z.array(z.object({
  model_id:z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),name:z.string().optional(),
  can_do_text_to_speech:z.boolean().optional(),requires_alpha_access:z.boolean().optional(),
  maximum_text_length_per_request:z.number().int().positive().optional(),
  model_rates:z.object({character_cost_multiplier:z.number().positive(),cost_discount_multiplier:z.number().positive().optional()}).optional(),
})).max(200);

export interface VoiceObservation {
  schemaVersion:'1.0'; observedAt:string; status:'ACCOUNT_READABLE_ALLOWANCE_LOCKED'|'NO_PREMADE_VOICE';
  profile:'development'; productionActive:false; generationEnabled:false;
  tier:string; accountStatus:string; characterCount:number; characterLimit:number; remainingCharacters:number;
  overages:'DISABLED'|'ENABLED'|'UNKNOWN'; nextResetUnix:number|null;
  developmentVoice:{voiceId:string;name:string;category:'premade'}|null;
  models:{modelId:string;name:string;maximumCharacters:number|null;characterCostMultiplier:number|null}[];
  voicesPartial:boolean; commercialRights:'UNVERIFIED'; allowance:null;
  accountFingerprint?:string;
}
export interface ProductionVoiceObservation {schemaVersion:'1.0';observedAt:string;voiceId:string;name:string;category:string;accountFingerprint:string;accountObservationHash:string;available:true;disableAtUnix:number|null;safety:'NONE';pricing:'STANDARD_RATE_FILTER_CONFIRMED';metadataHash:string}

export class ElevenLabsPreflight {
  #key:string; #request:typeof fetch;
  constructor(key:string,request:typeof fetch=fetch) {this.#key=key;this.#request=request;}
  private async get(path:string) {
    if(!/^\/v(?:1|2)\/(?:user(?:\/subscription)?|models|voices(?:\/[A-Za-z0-9_-]+)?|pronunciation-dictionaries\/[A-Za-z0-9_-]+)(?:\?[A-Za-z0-9_=&-]+)?$/.test(path))throw new AppError('VOICE_ENDPOINT_DENIED','Only bounded official metadata endpoints are supported.');
    let response:Response;
    try {response=await this.#request(`https://api.elevenlabs.io${path}`,{
      method:'GET',headers:{'xi-api-key':this.#key,Accept:'application/json'},
      redirect:'error',signal:AbortSignal.timeout(15_000),
    });}catch {throw new AppError('VOICE_NETWORK_FAILED','The read-only voice account check could not reach ElevenLabs.',503);}
    if (!response.ok) {
      // A valid but scope-restricted key is an owner-fixable state. Only a bounded
      // allowlisted permission identifier is surfaced; no upstream text is reflected.
      if (response.status===401||response.status===403) {
        const body=(await response.text().catch(()=>'')).slice(0,4096);let permission:string|undefined;
        try{const detail=(JSON.parse(body) as {detail?:{status?:unknown;message?:unknown}}).detail;if(detail?.status==='missing_permissions'&&typeof detail.message==='string')permission=/missing the permission ([a-z_]{1,40}) /.exec(detail.message)?.[1];}catch{/* not JSON */}
        if(permission)throw new AppError('VOICE_KEY_PERMISSION_MISSING',`The ElevenLabs key was accepted but lacks the "${permission}" permission. Enable it for this key in ElevenLabs (API keys settings). No speech was generated.`,502);
      } else await response.body?.cancel();
      throw new AppError(response.status===401||response.status===403?'VOICE_ACCESS_DENIED':response.status===429?'VOICE_RATE_LIMIT':'VOICE_SERVICE_FAILED',`The voice account check returned HTTP ${response.status}. No speech was generated.`,502);}
    if (!response.headers.get('content-type')?.includes('application/json')) {await response.body?.cancel();throw new AppError('VOICE_RESPONSE_INVALID','The voice service returned an unsupported response.',502);}
    const reader=response.body?.getReader();if(!reader)throw new AppError('VOICE_RESPONSE_INVALID','The voice response was empty.',502);
    const chunks:Uint8Array[]=[];let length=0;
    for (;;) {const chunk=await reader.read();if(chunk.done)break;length+=chunk.value.length;if(length>2_000_000){await reader.cancel();throw new AppError('VOICE_RESPONSE_TOO_LARGE','The voice service response exceeded its limit.',502);}chunks.push(chunk.value);}
    try{return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;}catch{throw new AppError('VOICE_RESPONSE_INVALID','The voice service returned invalid JSON.',502);}
  }
  async inspect():Promise<VoiceObservation> {
    // Sequential bounded read-only calls; no voice creation, sample download,
    // library acquisition, billing mutation or generation endpoint exists here.
    const subscription=subscriptionSchema.parse(await this.get('/v1/user/subscription'));
    const voices=voicesSchema.parse(await this.get('/v2/voices?page_size=100&include_custom_rates=true'));
    const models=modelsSchema.parse(await this.get('/v1/models'));
    const voice=voices.voices.filter(v=>v.category==='premade'&&(!v.available_for_tiers?.length||v.available_for_tiers.includes(subscription.tier))).sort((a,b)=>a.voice_id.localeCompare(b.voice_id))[0];
    return {schemaVersion:'1.0',observedAt:new Date().toISOString(),status:voice?'ACCOUNT_READABLE_ALLOWANCE_LOCKED':'NO_PREMADE_VOICE',profile:'development',productionActive:false,generationEnabled:false,
      tier:subscription.tier,accountStatus:subscription.status,characterCount:subscription.character_count,characterLimit:subscription.character_limit,
      remainingCharacters:Math.max(0,subscription.character_limit-subscription.character_count),
      overages:subscription.max_credit_limit_extension===0?'DISABLED':subscription.max_credit_limit_extension!==undefined?'ENABLED':subscription.allowed_to_extend_character_limit===false?'DISABLED':'UNKNOWN',
      nextResetUnix:subscription.next_character_count_reset_unix??null,
      developmentVoice:voice?{voiceId:voice.voice_id,name:voice.name??'Premade development voice',category:'premade'}:null,
      models:models.filter(m=>m.can_do_text_to_speech&&!m.requires_alpha_access).map(m=>({modelId:m.model_id,name:m.name??m.model_id,maximumCharacters:m.maximum_text_length_per_request??null,characterCostMultiplier:m.model_rates?.character_cost_multiplier??null})),
      voicesPartial:voices.has_more??false,commercialRights:'UNVERIFIED',allowance:null,
    };
  }
  async accountFingerprint(){const account=z.object({user_id:z.string().min(1).max(200)}).parse(await this.get('/v1/user'));return hashJson({provider:'ElevenLabs',accountId:account.user_id});}
  async inspectProduction(voiceId:string,account:VoiceObservation):Promise<ProductionVoiceObservation>{const id=z.string().regex(/^[A-Za-z0-9_-]{1,100}$/).parse(voiceId),fingerprint=await this.accountFingerprint(),voice=z.object({voice_id:z.literal(id),name:z.string().max(200).optional(),category:z.string().max(60),available_for_tiers:z.array(z.string()).optional(),safety_control:z.enum(['NONE','BAN','CAPTCHA','ENTERPRISE_BAN','ENTERPRISE_CAPTCHA']).nullable().optional(),sharing:z.object({disable_at_unix:z.number().int().nullable().optional(),rate:z.number().nonnegative().nullable().optional()}).nullable().optional()}).parse(await this.get(`/v1/voices/${id}`));if(voice.available_for_tiers?.length&&!voice.available_for_tiers.includes(account.tier)||voice.safety_control!=='NONE'||voice.sharing?.disable_at_unix&&voice.sharing.disable_at_unix*1000<=Date.now()+15*60_000)throw new AppError('PRODUCTION_VOICE_UNAVAILABLE','The configured voice is unavailable for this account or has an active restriction/expiry.',409);const filtered=voicesSchema.parse(await this.get(`/v2/voices?page_size=100&include_custom_rates=false&voice_ids=${id}`));if(!filtered.voices.some(v=>v.voice_id===id))throw new AppError('PRODUCTION_VOICE_RATE_UNVERIFIED','The account did not return this voice when custom-rate voices were excluded. Its credit rate is unverified; no production activation or generation is allowed.',409);return {schemaVersion:'1.0',observedAt:new Date().toISOString(),voiceId:id,name:voice.name??'Configured production voice',category:voice.category,accountFingerprint:fingerprint,accountObservationHash:hashJson(account),available:true,disableAtUnix:voice.sharing?.disable_at_unix??null,safety:'NONE',pricing:'STANDARD_RATE_FILTER_CONFIRMED',metadataHash:hashJson(voice)};}
  async inspectDictionary(dictionaryId:string):Promise<DictionaryObservation>{const id=z.string().regex(/^[A-Za-z0-9_-]{1,100}$/).parse(dictionaryId),accountFingerprint=await this.accountFingerprint(),dictionary=z.object({id:z.literal(id),latest_version_id:z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),name:z.string().max(200),permission_on_resource:z.enum(['admin','editor','commenter','viewer']),archived_time_unix:z.number().nullable().optional(),rules:z.array(z.discriminatedUnion('type',[z.object({type:z.literal('alias'),string_to_replace:z.string().min(1).max(500),alias:z.string().min(1).max(500)}),z.object({type:z.literal('phoneme'),string_to_replace:z.string().min(1).max(500),phoneme:z.string().min(1).max(500),alphabet:z.enum(['ipa','cmu'])})])).max(5000)}).parse(await this.get(`/v1/pronunciation-dictionaries/${id}`));if(dictionary.archived_time_unix)throw new AppError('PRONUNCIATION_DICTIONARY_ARCHIVED','Archived dictionaries cannot authorize a new speech request.',409);return {id,versionId:dictionary.latest_version_id,name:dictionary.name,observedAt:new Date().toISOString(),accountFingerprint,rulesHash:hashJson(dictionary.rules),ruleKinds:[...new Set(dictionary.rules.map(r=>r.type))],modelsWithPhonemes:['eleven_flash_v2','eleven_v3'],available:true};}
}
