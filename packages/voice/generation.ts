import {createHash,randomUUID} from 'node:crypto';
import {lstat,mkdir,open,readFile,realpath,rename,rm,stat,writeFile} from 'node:fs/promises';
import {join,relative,isAbsolute,sep} from 'node:path';
import {z} from 'zod';
import {AppError} from '../core/contracts.js';
import {diskCheck,hashFile,run,tools} from '../core/media.js';
import type {CreditLedger} from '../approvals/ledger.js';
import type {CreditReservation} from '../approvals/contracts.js';
import type {VoiceObservation,ProductionVoiceObservation} from './preflight.js';
import {assertProductionActivation,type VoiceAuthorization} from './activation.js';
import {verifyDictionarySelection,type DictionaryObservation} from './pronunciation.js';

// Official contract checked 2026-09-26:
// https://elevenlabs.io/docs/api-reference/text-to-speech/convert-with-timestamps
// https://elevenlabs.io/docs/api-reference/introduction (character-cost/request-id)
// No production voice, paid allowance, rights or network authorization is created here.
const identifier=z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),uuid=z.string().uuid(),hash=z.string().regex(/^[a-f0-9]{64}$/);
const script=z.string().min(1).max(4000).refine(s=>s.trim().length>0&&!/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(s),'Speech text contains unsupported control characters.');
export const SpeechSettings=z.object({stability:z.number().min(0).max(1),similarityBoost:z.number().min(0).max(1),style:z.number().min(0).max(1),useSpeakerBoost:z.boolean(),speed:z.number().min(.7).max(1.2)}).strict();
export const SpeechSegmentRequest=z.object({
  schemaVersion:z.literal('1.0'),projectId:uuid,versionId:uuid,planHash:hash,planApprovalId:uuid,permitId:uuid,operationId:uuid,segmentId:uuid,
  profile:z.enum(['development','production']),originalText:script,normalizedText:script,voiceId:identifier,modelId:identifier,settings:SpeechSettings,
  pronunciationVersion:identifier,dictionaries:z.array(z.object({id:identifier,versionId:identifier}).strict()).max(3),
  textNormalization:z.enum(['auto','on','off']),reservedCredits:z.number().int().positive().max(1_000_000_000),retryOf:uuid.optional(),
}).strict();
export type SpeechSegmentRequest=z.infer<typeof SpeechSegmentRequest>;
export interface SpeechAuthorization {
  actorKind:'OWNER'|'TEST';projectId:string;versionId:string;planHash:string;planApprovalId:string;requestHash:string;
  commercialRightsId:string;egressConsentId:string;inactiveProductionVoiceId:string;observation:VoiceObservation;productionAuthorization?:VoiceAuthorization;productionObservation?:ProductionVoiceObservation|null;dictionaryObservations?:DictionaryObservation[];
}
export interface ProviderCharacterAlignment {characters:string[];character_start_times_seconds:number[];character_end_times_seconds:number[]}
const Alignment=z.object({characters:z.array(z.string().refine(s=>Array.from(s).length===1)).min(1).max(20_000),character_start_times_seconds:z.array(z.number().finite().nonnegative()).max(20_000),character_end_times_seconds:z.array(z.number().finite().nonnegative()).max(20_000)});
export interface SpeechArtifact {id:string;sha256:string;bytes:number;durationUs:number;sampleRate:number;channels:number;mime:'audio/mpeg'}
export interface SpeechGenerationRecord {
  schemaVersion:'1.0';id:string;cacheKey:string;createdAt:string;updatedAt:string;state:CreditReservation['state'];
  evidenceClass:'DEV_VOICE'|'PRODUCTION_VOICE'|'TEST_FIXTURE';profile:'development'|'production';reservationId:string;operationId:string;requestHash:string;
  request:ReturnType<typeof speechContract>;originalText:string;artifact:SpeechArtifact|null;
  providerRequestId:string|null;actualCredits:number|null;receiptHash:string|null;normalizedSpokenText:string|null;
  alignment:ProviderCharacterAlignment|null;normalizedAlignment:ProviderCharacterAlignment|null;
  timingStatus:'PENDING'|'PROVIDER_ALIGNMENT_AVAILABLE'|'BLOCKED_MISSING_ALIGNMENT'|'BLOCKED_INVALID_ALIGNMENT';
  errorCode:string|null;commercialRightsId:string;egressConsentId:string;
  recovery?:{kind:'PROVIDER_HISTORY';historyItemId:string;checkedAt:string;historyReceiptHash:string};
}
export interface SpeechGenerationResult {source:'CACHE'|'GENERATED';segment:{id:string;originalText:string;normalizedText:string};record:SpeechGenerationRecord}
export interface SpeechCache {
  read(key:string):Promise<SpeechGenerationRecord|null>;write(record:SpeechGenerationRecord):Promise<void>;
  acquire(key:string):Promise<()=>Promise<void>>;storeAudio(bytes:Buffer,signal?:AbortSignal):Promise<SpeechArtifact>;
  verifyAudio(artifact:SpeechArtifact):Promise<void>;
}
export type SpeechLedger=Pick<CreditLedger,'prepare'|'markSent'|'markUnknown'|'failBeforeSend'|'settle'|'reservation'>;
export interface SpeechGeneratorOptions {
  cache:SpeechCache;ledger:SpeechLedger;
  /** Backend resolver must read exact persisted approval, rights and egress records. Never return client assertions. */
  authorize:(request:SpeechSegmentRequest,requestHash:string)=>Promise<SpeechAuthorization>;
  loadKey:()=>Promise<string|null>;clock?:()=>Date;
  /** Recheck account binding with the very key used for POST; called only before a new send. */
  verifyAccountBeforeSend?:(key:string,request:SpeechSegmentRequest,authorization:SpeechAuthorization)=>Promise<void>;
  /** Unit-test transport only. Its presence forces TEST_FIXTURE and requires a TEST actor. Never expose through HTTP. */
  testTransport?:typeof fetch;
}
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function parse<T>(schema:z.ZodType<T>,value:unknown):T{const result=schema.safeParse(value);if(!result.success)throw new AppError('VOICE_REQUEST_INVALID','Speech request does not match the bounded generation contract.');return result.data;}
/** The approval hash binds precisely the text and parameters sent externally. Visual edits are absent. */
export function speechContract(value:SpeechSegmentRequest){return {generationVersion:'elevenlabs-timestamps-v1',profile:value.profile,text:value.normalizedText,voiceId:value.voiceId,modelId:value.modelId,settings:{stability:value.settings.stability,similarityBoost:value.settings.similarityBoost,style:value.settings.style,useSpeakerBoost:value.settings.useSpeakerBoost,speed:value.settings.speed},pronunciationVersion:value.pronunciationVersion,dictionaries:value.dictionaries.map(d=>({id:d.id,versionId:d.versionId})),textNormalization:value.textNormalization,outputFormat:'mp3_44100_128' as const};}
export function speechRequestHash(value:unknown){return digest(speechContract(parse(SpeechSegmentRequest,value)));}
export const speechCacheKey=speechRequestHash;
const StoredContract=z.object({generationVersion:z.literal('elevenlabs-timestamps-v1'),profile:z.enum(['development','production']),text:script,voiceId:identifier,modelId:identifier,settings:SpeechSettings,pronunciationVersion:identifier,dictionaries:SpeechSegmentRequest.shape.dictionaries,textNormalization:SpeechSegmentRequest.shape.textNormalization,outputFormat:z.literal('mp3_44100_128')}).strict();
const ArtifactSchema=z.object({id:uuid,sha256:hash,bytes:z.number().int().min(12).max(8*1024*1024),durationUs:z.number().int().positive().max(600_000_000),sampleRate:z.number().int().min(8000).max(48000),channels:z.number().int().min(1).max(2),mime:z.literal('audio/mpeg')}).strict();
const RecordSchema=z.object({schemaVersion:z.literal('1.0'),id:uuid,cacheKey:hash,createdAt:z.string().datetime(),updatedAt:z.string().datetime(),state:z.enum(['PREPARED','SENT','SUCCEEDED','FAILED','UNKNOWN']),evidenceClass:z.enum(['DEV_VOICE','PRODUCTION_VOICE','TEST_FIXTURE']),profile:z.enum(['development','production']),reservationId:uuid,operationId:uuid,requestHash:hash,request:StoredContract,originalText:script,artifact:ArtifactSchema.nullable(),providerRequestId:z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/).nullable(),actualCredits:z.number().int().nonnegative().max(1_000_000_000).nullable(),receiptHash:hash.nullable(),normalizedSpokenText:z.string().max(20_000).nullable(),alignment:Alignment.nullable(),normalizedAlignment:Alignment.nullable(),timingStatus:z.enum(['PENDING','PROVIDER_ALIGNMENT_AVAILABLE','BLOCKED_MISSING_ALIGNMENT','BLOCKED_INVALID_ALIGNMENT']),errorCode:z.string().regex(/^[A-Z0-9_]{1,150}$/).nullable(),commercialRightsId:z.string().min(1).max(256),egressConsentId:z.string().min(1).max(256),recovery:z.object({kind:z.literal('PROVIDER_HISTORY'),historyItemId:identifier,checkedAt:z.string().datetime(),historyReceiptHash:hash}).strict().optional()}).strict();
export function validatedAlignment(value:unknown,durationUs:number,expectedText?:string):ProviderCharacterAlignment|null {
  const parsed=Alignment.safeParse(value);if(!parsed.success)return null;const a=parsed.data,n=a.characters.length;if(n!==a.character_start_times_seconds.length||n!==a.character_end_times_seconds.length||expectedText!==undefined&&a.characters.join('')!==expectedText)return null;
  for(let i=0;i<n;i++){const start=Math.round(a.character_start_times_seconds[i]*1e6),end=Math.round(a.character_end_times_seconds[i]*1e6);if(start>end||end>durationUs||!/\s/u.test(a.characters[i])&&start===end||i>0&&(start<Math.round(a.character_start_times_seconds[i-1]*1e6)||end<Math.round(a.character_end_times_seconds[i-1]*1e6)))return null;}return a;
}
const safeHeader=(value:string|null)=>value&&/^[A-Za-z0-9_.:-]{1,200}$/u.test(value)?value:null;
function actualUsage(value:string|null){if(value===null||!/^\d{1,10}$/u.test(value))return null;const n=Number(value);return Number.isSafeInteger(n)&&n<=1_000_000_000?n:null;}
async function bodyJson(response:Response):Promise<Record<string,unknown>> {
  if(!response.headers.get('content-type')?.toLowerCase().includes('application/json'))throw new AppError('VOICE_RESPONSE_INVALID','Speech service returned an unsupported response.',502);
  const reader=response.body?.getReader();if(!reader)throw new AppError('VOICE_RESPONSE_INVALID','Speech service returned an empty response.',502);
  const chunks:Uint8Array[]=[];let length=0;try{for(;;){const chunk=await reader.read();if(chunk.done)break;length+=chunk.value.length;if(length>12*1024*1024){await reader.cancel();throw new AppError('VOICE_RESPONSE_TOO_LARGE','Speech response exceeded the bounded size.',502);}chunks.push(chunk.value);}}finally{reader.releaseLock();}
  try{const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!value||typeof value!=='object'||Array.isArray(value))throw new Error();return value;}catch{throw new AppError('VOICE_RESPONSE_INVALID','Speech service returned invalid JSON.',502);}
}
function audioBytes(value:unknown){if(typeof value!=='string'||value.length===0||value.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/u.test(value))throw new AppError('VOICE_AUDIO_INVALID','Speech response contains invalid encoded audio.',502);const bytes=Buffer.from(value,'base64');if(bytes.length<12||bytes.length>8*1024*1024||bytes.toString('base64')!==value||!(bytes.toString('ascii',0,3)==='ID3'||bytes[0]===255&&(bytes[1]&224)===224))throw new AppError('VOICE_AUDIO_INVALID','Speech response is not a bounded MP3 asset.',502);return bytes;}

/** Repair only a cache/ledger crash gap. This never loads a key, sends, settles or releases allowance. */
export async function recoverSettledSpeech(options:{cache:SpeechCache;ledger:SpeechLedger;requestHash:string;projectId:string;actorKind:'OWNER'|'TEST';clock?:()=>Date}){
 hash.parse(options.requestHash);uuid.parse(options.projectId);const record=await options.cache.read(options.requestHash);if(!record)return {status:'UNRESOLVED' as const,code:'VOICE_CACHE_RECORD_MISSING',record:null};const receipt=options.ledger.reservation(record.reservationId);
 if(record.cacheKey!==options.requestHash||record.requestHash!==options.requestHash||digest(record.request)!==options.requestHash||receipt.projectId!==options.projectId||receipt.requestHash!==options.requestHash||receipt.operationId!==record.operationId||receipt.actorKind!==options.actorKind||record.evidenceClass!==(options.actorKind==='TEST'?'TEST_FIXTURE':record.profile==='production'?'PRODUCTION_VOICE':'DEV_VOICE'))throw new AppError('VOICE_CACHE_RECEIPT_MISMATCH','Retained speech does not match this trusted request and actor.',409);
 if(receipt.state!=='SUCCEEDED')return {status:'UNRESOLVED' as const,code:receipt.state==='PREPARED'?'VOICE_UNSENT_REQUEST_REVIEW_REQUIRED':'VOICE_PROVIDER_RECEIPT_REQUIRED',record};
 if(!record.artifact||record.receiptHash!==receipt.receiptHash||record.providerRequestId!==receipt.providerRequestId||record.actualCredits!==receipt.actualCredits||!record.receiptHash||!record.providerRequestId||record.actualCredits===null)throw new AppError('VOICE_CACHE_RECEIPT_MISMATCH','Settled usage has no matching retained audio and receipt. Do not regenerate.',409);await options.cache.verifyAudio(record.artifact);const recovered={...record,state:'SUCCEEDED' as const,errorCode:null,updatedAt:(options.clock?.()??new Date()).toISOString()};if(record.state!=='SUCCEEDED'||record.errorCode)await options.cache.write(recovered);return {status:'RECOVERED' as const,code:'VOICE_RETAINED_AUDIO_RECOVERED',record:recovered};
}

export class SegmentedSpeechGenerator {
  #options:SpeechGeneratorOptions;
  constructor(options:SpeechGeneratorOptions){this.#options=options;}
  private now(){return (this.#options.clock?.()??new Date()).toISOString();}
  private context(request:SpeechSegmentRequest,key:string,context:SpeechAuthorization){
    if(context.projectId!==request.projectId||context.versionId!==request.versionId||context.planHash!==request.planHash||context.planApprovalId!==request.planApprovalId||context.requestHash!==key)throw new AppError('VOICE_APPROVAL_MISMATCH','The persisted approval does not cover this exact speech request.',409);
    if(!context.commercialRightsId||!context.egressConsentId)throw new AppError('VOICE_RIGHTS_CONSENT_REQUIRED','Recorded commercial rights and approved-script egress consent are required.',409);
    if(this.#options.testTransport?context.actorKind!=='TEST':context.actorKind!=='OWNER')throw new AppError('VOICE_ACTOR_TRANSPORT_MISMATCH','Test approvals cannot send live speech requests, and a test transport cannot produce owner evidence.',409);
    if(request.profile==='production'){if(request.voiceId!==context.inactiveProductionVoiceId)throw new AppError('PRODUCTION_VOICE_ID_MISMATCH','Only the explicitly configured production voice may be activated.',409);assertProductionActivation(context.productionAuthorization,context.productionObservation,context.observation,request.voiceId,Date.parse(this.now()));}else if(request.voiceId===context.inactiveProductionVoiceId)throw new AppError('VOICE_PRODUCTION_INACTIVE','The selected production voice is inactive during development.',409);
  }
  private eligibility(request:SpeechSegmentRequest,context:SpeechAuthorization){
    const p=context.observation,age=Date.parse(this.now())-Date.parse(p.observedAt);
    if(!Number.isFinite(age)||age< -60_000||age>15*60_000)throw new AppError('VOICE_PREFLIGHT_STALE','Run a fresh read-only account check before speech generation.',409);
    if(p.schemaVersion!=='1.0'||p.profile!=='development'||p.productionActive!==false||request.profile==='development'&&(p.status!=='ACCOUNT_READABLE_ALLOWANCE_LOCKED'||p.developmentVoice?.category!=='premade'||p.developmentVoice.voiceId!==request.voiceId))throw new AppError('VOICE_NOT_VERIFIED','The requested voice is not the actual account-selected premade development voice.',409);
    if(p.overages!=='DISABLED')throw new AppError('VOICE_OVERAGES_UNVERIFIED','Paid overages must be confirmed disabled before generation.',409);
    if(!this.#options.testTransport&&(p.tier==='free'||p.accountStatus!=='active'))throw new AppError('VOICE_ACCOUNT_RIGHTS_REQUIRED','Active commercially eligible account rights must be verified before live speech.',409);
    if(request.dictionaries.length)verifyDictionarySelection(request.dictionaries,context.dictionaryObservations??[],p.accountFingerprint??'',request.modelId,Date.parse(this.now()));
    const model=p.models.find(m=>m.modelId===request.modelId);if(!model||model.maximumCharacters===null||model.characterCostMultiplier===null)throw new AppError('VOICE_MODEL_PRICING_UNVERIFIED','Choose an observed supported model with a known character limit and cost multiplier.',409);
    // UTF-16 length is conservative for supplementary Unicode code points; this
    // remains an estimate, never substituted for the service's actual usage.
    if(request.normalizedText.length>model.maximumCharacters)throw new AppError('VOICE_SEGMENT_TOO_LONG','The coherent segment exceeds the observed model limit. Split and reapprove it.',409);
    const estimatedCredits=Math.ceil(request.normalizedText.length*model.characterCostMultiplier);if(!Number.isSafeInteger(estimatedCredits)||estimatedCredits<=0||estimatedCredits>request.reservedCredits||request.reservedCredits>p.remainingCharacters)throw new AppError('VOICE_ESTIMATE_EXCEEDS_ALLOWANCE','The speech estimate/reservation exceeds the approved bound or observed remaining balance.',409);return estimatedCredits;
  }
  private async checkedCache(record:SpeechGenerationRecord){
    if(record.evidenceClass!==(this.#options.testTransport?'TEST_FIXTURE':record.profile==='production'?'PRODUCTION_VOICE':'DEV_VOICE'))throw new AppError('VOICE_CACHE_PROVENANCE_MISMATCH','Synthetic speech protocol records cannot serve as generated voice evidence.',409);
    const receipt=this.#options.ledger.reservation(record.reservationId);
    if(receipt.state!=='SUCCEEDED'||receipt.requestHash!==record.requestHash||receipt.receiptHash!==record.receiptHash||receipt.providerRequestId!==record.providerRequestId||receipt.actualCredits!==record.actualCredits||receipt.actorKind!==(this.#options.testTransport?'TEST':'OWNER'))throw new AppError('VOICE_CACHE_RECEIPT_MISMATCH','The cached audio does not match a settled durable usage receipt. Reconcile it before reuse.',409);
    if(!record.artifact)throw new AppError('VOICE_CACHE_CORRUPT','The settled speech record has no audio artifact.');await this.#options.cache.verifyAudio(record.artifact);
  }
  private async restoreSettled(record:SpeechGenerationRecord|null){if(!record||record.state==='SUCCEEDED')return record;const receipt=this.#options.ledger.reservation(record.reservationId);if(receipt.state!=='SUCCEEDED')return record;const result=await recoverSettledSpeech({cache:this.#options.cache,ledger:this.#options.ledger,requestHash:record.requestHash,projectId:receipt.projectId,actorKind:this.#options.testTransport?'TEST':'OWNER',clock:this.#options.clock});return result.record;}
  async generate(value:unknown,signal?:AbortSignal):Promise<SpeechGenerationResult> {
    const request=parse(SpeechSegmentRequest,value),key=speechRequestHash(request),context=await this.#options.authorize(request,key);this.context(request,key,context);
    const segment={id:request.segmentId,originalText:request.originalText,normalizedText:request.normalizedText};
    const cached=await this.restoreSettled(await this.#options.cache.read(key));if(cached?.state==='SUCCEEDED'){await this.checkedCache(cached);return {source:'CACHE',segment,record:cached};}
    if(cached&&cached.state!=='FAILED')throw new AppError('VOICE_RECONCILIATION_REQUIRED','A prepared, sent or uncertain speech request already exists. Reconcile it; do not send again.',409);
    if(cached&&request.retryOf!==cached.reservationId)throw new AppError('VOICE_EXPLICIT_RETRY_REQUIRED','Retry must explicitly reference the known failed reservation.',409);
    const release=await this.#options.cache.acquire(key);let record:SpeechGenerationRecord|null=null,reservation:CreditReservation|null=null,sent=false;
    try{
      const current=await this.restoreSettled(await this.#options.cache.read(key));if(current?.state==='SUCCEEDED'){await this.checkedCache(current);return {source:'CACHE',segment,record:current};}
      if(current&&current.state!=='FAILED')throw new AppError('VOICE_RECONCILIATION_REQUIRED','Another request is prepared, sent or unresolved.',409);
      const estimatedCredits=this.eligibility(request,context),keyValue=await this.#options.loadKey();if(!keyValue||!keyValue.trim()||keyValue.length>4096||/[\r\n]/u.test(keyValue))throw new AppError('VOICE_NOT_CONFIGURED','A local voice API key is required. No speech request was sent.',409);
      if(signal?.aborted)throw new AppError('CANCELLED','Speech generation cancelled before send.');
      if((request.profile==='production'||request.dictionaries.length)&&!this.#options.testTransport&&!this.#options.verifyAccountBeforeSend)throw new AppError('VOICE_ACCOUNT_VERIFIER_REQUIRED','Production voices and dictionaries require a trusted account recheck before a new send.',409);
      await this.#options.verifyAccountBeforeSend?.(keyValue,request,context);
      const renewed=await this.#options.authorize(request,key);this.context(request,key,renewed);this.eligibility(request,renewed);if(renewed.commercialRightsId!==context.commercialRightsId||renewed.egressConsentId!==context.egressConsentId)throw new AppError('VOICE_APPROVAL_CHANGED','Speech authority changed during preparation. Review it again before sending.',409);
      reservation=this.#options.ledger.prepare(request.projectId,{permitId:request.permitId,operationId:request.operationId,requestHash:key,estimatedCredits,reservedCredits:request.reservedCredits,...(request.retryOf?{retryOf:request.retryOf}:{})});
      if(reservation.state!=='PREPARED'||reservation.actorKind!==context.actorKind||reservation.versionId!==request.versionId||reservation.planHash!==request.planHash)throw new AppError('VOICE_RESERVATION_NOT_PREPARED','This exact speech request does not have a matching unsent reservation.',409);
      record={schemaVersion:'1.0',id:randomUUID(),cacheKey:key,createdAt:this.now(),updatedAt:this.now(),state:'PREPARED',evidenceClass:this.#options.testTransport?'TEST_FIXTURE':request.profile==='production'?'PRODUCTION_VOICE':'DEV_VOICE',profile:request.profile,reservationId:reservation.id,operationId:request.operationId,requestHash:key,request:speechContract(request),originalText:request.originalText,artifact:null,providerRequestId:null,actualCredits:null,receiptHash:null,normalizedSpokenText:null,alignment:null,normalizedAlignment:null,timingStatus:'PENDING',errorCode:null,commercialRightsId:context.commercialRightsId,egressConsentId:context.egressConsentId};await this.#options.cache.write(record);
      if(signal?.aborted)throw new AppError('CANCELLED','Speech generation cancelled before send.');
      reservation=this.#options.ledger.markSent(reservation.id,reservation.revision);sent=true;record={...record,state:'SENT',updatedAt:this.now()};await this.#options.cache.write(record);
      const body={text:request.normalizedText,model_id:request.modelId,voice_settings:{stability:request.settings.stability,similarity_boost:request.settings.similarityBoost,style:request.settings.style,use_speaker_boost:request.settings.useSpeakerBoost,speed:request.settings.speed},pronunciation_dictionary_locators:request.dictionaries.map(d=>({pronunciation_dictionary_id:d.id,version_id:d.versionId})),apply_text_normalization:request.textNormalization};
      const timeout=AbortSignal.timeout(60_000),response=await (this.#options.testTransport??fetch)(`https://api.elevenlabs.io/v1/text-to-speech/${request.voiceId}/with-timestamps?output_format=mp3_44100_128`,{method:'POST',headers:{'xi-api-key':keyValue,Accept:'application/json','Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout});
      record={...record,providerRequestId:safeHeader(response.headers.get('request-id')),actualCredits:actualUsage(response.headers.get('character-cost'))};await this.#options.cache.write(record);
      if(!response.ok){await response.body?.cancel();throw new AppError('VOICE_SERVICE_RESPONSE_FAILED',`Speech service returned HTTP ${response.status}; charging needs reconciliation.`,502);}
      const result=await bodyJson(response),bytes=audioBytes(result.audio_base64),artifact=await this.#options.cache.storeAudio(bytes,signal);
      const alignment=validatedAlignment(result.alignment,artifact.durationUs,request.normalizedText),normalizedAlignment=validatedAlignment(result.normalized_alignment,artifact.durationUs);
      const missing=result.alignment==null||result.normalized_alignment==null,timingStatus=missing?'BLOCKED_MISSING_ALIGNMENT':!alignment||!normalizedAlignment?'BLOCKED_INVALID_ALIGNMENT':'PROVIDER_ALIGNMENT_AVAILABLE';
      const receiptHash=digest({provider:'ELEVENLABS',providerRequestId:record.providerRequestId,actualCredits:record.actualCredits,audioSha256:artifact.sha256,bodySha256:digest(result)});
      record={...record,artifact,alignment,normalizedAlignment,normalizedSpokenText:normalizedAlignment?.characters.join('')??null,timingStatus,receiptHash,updatedAt:this.now()};await this.#options.cache.write(record);
      if(record.actualCredits===null||record.providerRequestId===null)throw new AppError('VOICE_USAGE_RECEIPT_MISSING','Audio was saved, but actual usage/request identity is missing. The full reservation remains held.',409);
      this.#options.ledger.settle(record.reservationId,{outcome:'SUCCEEDED',actualCredits:record.actualCredits,providerRequestId:record.providerRequestId,receiptHash});record={...record,state:'SUCCEEDED',errorCode:null,updatedAt:this.now()};await this.#options.cache.write(record);return {source:'GENERATED',segment,record};
    }catch(error){
      if(reservation&&record){const code=error instanceof AppError?error.code:sent?'VOICE_COMPLETION_UNKNOWN':'VOICE_LOCAL_PREPARATION_FAILED';let state:CreditReservation['state']=sent?'UNKNOWN':'FAILED';try{const settled=this.#options.ledger.reservation(reservation.id);if(settled.state==='SUCCEEDED')state='SUCCEEDED';else if(sent)this.#options.ledger.markUnknown(reservation.id);else this.#options.ledger.failBeforeSend(reservation.id);}catch{/* Never convert an uncertain charge to free allowance. */}
        record={...record,state,errorCode:code,updatedAt:this.now()};try{await this.#options.cache.write(record);}catch{/* The durable reservation still prevents a second send. */}
        if(sent)throw new AppError('VOICE_RECONCILIATION_REQUIRED',state==='SUCCEEDED'?'Provider usage settled, but local result persistence needs recovery. Do not regenerate.':'Speech may have completed or charged. Reconcile the retained request before any retry.',409);
      }
      if(error instanceof AppError)throw error;throw new AppError('VOICE_LOCAL_PREPARATION_FAILED','Speech preparation failed before a request could be confirmed.',500);
    }finally{await release();}
  }
}

const inside=(root:string,target:string)=>{const rel=relative(root,target);return rel!==''&&rel!=='..'&&!rel.startsWith(`..${sep}`)&&!isAbsolute(rel);};
async function directory(parent:string,name:string){const target=join(parent,name);try{if((await lstat(target)).isSymbolicLink())throw new AppError('VOICE_CACHE_UNSAFE','Speech cache cannot use linked directories.');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}await mkdir(target).catch(error=>{if(error.code!=='EEXIST')throw error;});const real=await realpath(target);if(!inside(parent,real))throw new AppError('VOICE_CACHE_UNSAFE','Speech cache escaped its managed root.');return real;}
/** Durable local cache. No original input media is read and no secret is persisted. */
export class ManagedSpeechCache implements SpeechCache {
  private constructor(private root:string,private native:{ffmpeg:string;ffprobe:string}){}
  static async create(managedRoot:string){const root=await realpath(managedRoot),cache=await directory(root,'cache'),folder=await directory(cache,'speech-generation');return new ManagedSpeechCache(folder,await tools());}
  private filename(key:string,suffix:string){hash.parse(key);return join(this.root,`${key}.${suffix}`);}
  async read(key:string){const file=this.filename(key,'json');try{const info=await lstat(file);if(!info.isFile()||info.isSymbolicLink()||info.size>2*1024*1024)throw new AppError('VOICE_CACHE_CORRUPT','Speech cache record is invalid.');const value=RecordSchema.parse(JSON.parse(await readFile(file,'utf8'))) as SpeechGenerationRecord;if(value.cacheKey!==key||value.requestHash!==key||digest(value.request)!==key||value.state==='SUCCEEDED'&&(!value.artifact||value.actualCredits===null||!value.providerRequestId||!value.receiptHash)||value.timingStatus==='PROVIDER_ALIGNMENT_AVAILABLE'&&(!value.artifact||!validatedAlignment(value.alignment,value.artifact.durationUs,value.request.text)||!validatedAlignment(value.normalizedAlignment,value.artifact.durationUs)||value.normalizedSpokenText!==value.normalizedAlignment?.characters.join('')))throw new AppError('VOICE_CACHE_CORRUPT','Speech cache identity, receipt or timing is inconsistent.');return value;}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;if(error instanceof AppError)throw error;throw new AppError('VOICE_CACHE_CORRUPT','Speech cache record cannot be read.');}}
  async write(record:SpeechGenerationRecord){const target=this.filename(record.cacheKey,'json'),partial=join(this.root,`${record.cacheKey}.${randomUUID()}.partial.json`);try{const existing=await lstat(target);if(existing.isSymbolicLink()||!existing.isFile())throw new AppError('VOICE_CACHE_UNSAFE','Speech cache record cannot be a link.');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}const file=await open(partial,'wx');try{await file.writeFile(JSON.stringify(record));await file.sync();}finally{await file.close();}await rename(partial,target);}
  async acquire(key:string){await diskCheck(this.root,20*1024*1024);const path=this.filename(key,'lock'),token=randomUUID();let handle;try{handle=await open(path,'wx');await handle.writeFile(token);await handle.sync();}catch(error){await handle?.close();if((error as NodeJS.ErrnoException).code==='EEXIST')throw new AppError('VOICE_CACHE_BUSY_OR_INTERRUPTED','This segment is already active or interrupted. Inspect its reservation before retrying.',409);throw error;}await handle.close();return async()=>{try{if(await readFile(path,'utf8')===token)await rm(path);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}};}
  async verifyAudio(artifact:SpeechArtifact){const file=this.filename(artifact.sha256,'mp3'),info=await lstat(file);if(!info.isFile()||info.isSymbolicLink()||info.size!==artifact.bytes||await hashFile(file)!==artifact.sha256)throw new AppError('VOICE_CACHE_CORRUPT','Cached speech audio failed its integrity check.');}
  async audioPath(artifact:SpeechArtifact){await this.verifyAudio(artifact);return this.filename(artifact.sha256,'mp3');}
  async storeAudio(bytes:Buffer,signal?:AbortSignal):Promise<SpeechArtifact>{
    if(bytes.length<12||bytes.length>8*1024*1024)throw new AppError('VOICE_AUDIO_INVALID','Generated audio exceeds the bounded segment size.');
    const sha256=createHash('sha256').update(bytes).digest('hex'),file=this.filename(sha256,'mp3'),partial=join(this.root,`${sha256}.${randomUUID()}.partial.mp3`);await writeFile(partial,bytes,{flag:'wx'});
    try{const result=await run(this.native.ffprobe,['-v','error','-protocol_whitelist','file,pipe','-format_whitelist','mp3','-show_entries','stream=codec_type,codec_name,sample_rate,channels:format=duration','-of','json',partial],{signal,timeoutMs:20_000});const value=JSON.parse(result.stdout),stream=value.streams?.[0],duration=Number(value.format?.duration);if(value.streams?.length!==1||stream.codec_type!=='audio'||stream.codec_name!=='mp3'||!Number.isFinite(duration)||duration<=0||duration>600||![1,2].includes(stream.channels))throw new AppError('VOICE_AUDIO_INVALID','Generated audio does not contain one bounded MP3 speech stream.');await run(this.native.ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-xerror','-protocol_whitelist','file,pipe','-format_whitelist','mp3','-i',partial,'-map','0:a:0','-t','600','-f','null','-'],{signal,timeoutMs:60_000});
      try{await this.verifyAudio({id:'verification',sha256,bytes:bytes.length,durationUs:Math.round(duration*1e6),sampleRate:Number(stream.sample_rate),channels:stream.channels,mime:'audio/mpeg'});await rm(partial);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;await rename(partial,file);}
      return {id:randomUUID(),sha256,bytes:bytes.length,durationUs:Math.round(duration*1e6),sampleRate:Number(stream.sample_rate),channels:stream.channels,mime:'audio/mpeg'};
    }catch(error){await rm(partial,{force:true});if(error instanceof AppError)throw error;throw new AppError('VOICE_AUDIO_INVALID','Received audio could not be decoded and measured locally.');}
  }
}
