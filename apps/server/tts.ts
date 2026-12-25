import {MODEL_DEFAULT_VOICE} from '../../packages/voice/tts/openrouter.js';
import type {FastifyInstance} from 'fastify';
import {randomUUID} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import {Store,now} from '../../packages/core/store.js';
import {AppError} from '../../packages/core/contracts.js';
import {commitFile,contained,hashFile,run,tools} from '../../packages/core/media.js';
import {assertVersionTrustCurrent} from '../../packages/core/trust.js';
import {ApprovalStore} from '../../packages/approvals/store.js';
import {trustedNarrationForVersion} from '../../packages/director/records.js';
import {KOKORO_MODEL,ttsProviders,ttsRequestFromSettings,ttsRequestHash,ttsSettingsSchema,ttsTestInput,type TTSProvider,type TTSProviderKind,type TTSRequest,type TTSSettings} from '../../packages/voice/tts/index.js';
import {currentTtsSettings,genericPlanningVoice,genericTtsProvider,savedTtsSettings,ttsPlanningVoiceId} from '../../packages/voice/tts/planning.js';

const uuid=z.string().uuid(),hash=z.string().regex(/^[a-f0-9]{64}$/);
/** Generic TTS narration output. Same narration-source contract the production mix consumes:
 * segmentId + productionHash + measured audio bytes; provider provenance is preserved for reuse. */
export interface TtsOutput {id:string;projectId:string;versionId:string;segmentId:string;productionHash:string;requestHash:string;provider:TTSProviderKind;model:string;voice:string;responseFormat:string;speed:number|undefined;generationId:string|null;characters:number;generatedAt:string;audioId:string;audioSha256:string;durationUs:number;outputStartUs:number;outputEndUs:number;timingStatus:'FIT'|'REQUIRES_TIMING_REVISION';captionStatus:'APPROXIMATE_UNAVAILABLE';createdAt:string;source:'GENERATED'|'REUSED';/** Exact approved segment text (absent on records created before ADR-028). */text?:string;voiceId?:string;reusedFromOutputId?:string}
function migrate(store:Store){store.db.transaction(()=>{store.db.exec('CREATE TABLE IF NOT EXISTS service_settings(key TEXT PRIMARY KEY,json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS tts_outputs(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),version_id TEXT NOT NULL REFERENCES versions(id),segment_id TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(version_id,segment_id)); CREATE TABLE IF NOT EXISTS tts_planning_audio(request_hash TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),json TEXT NOT NULL)');store.db.prepare('INSERT OR IGNORE INTO schema_migrations VALUES(32,?)').run(now());})();}
const readSettings=(store:Store):TTSSettings=>currentTtsSettings(store);
const writeSettings=(store:Store,settings:TTSSettings)=>{store.db.prepare("INSERT INTO service_settings VALUES('tts.settings',?) ON CONFLICT(key) DO UPDATE SET json=excluded.json").run(JSON.stringify(settings));return settings;};
export function ttsOutputs(store:Store,projectId:string):TtsOutput[]{migrate(store);return store.db.prepare('SELECT json FROM tts_outputs WHERE project_id=? ORDER BY rowid').all(projectId).map(row=>JSON.parse(String(row.json)) as TtsOutput);}

/** Local decode validation: one real audio stream, bounded duration. Provider bytes are never trusted blind. */
async function validateTtsAudio(store:Store,path:string,signal?:AbortSignal):Promise<number>{
  const native=await tools(),format=['-protocol_whitelist','file,pipe','-format_whitelist','mp3,wav,opus,aac,flac,ogg'];
  const metadata=JSON.parse((await run(native.ffprobe,['-v','error',...format,'-show_streams','-show_format','-of','json',path],{signal,timeoutMs:30000})).stdout);
  const stream=metadata.streams?.[0],duration=Number(metadata.format?.duration);
  if(metadata.streams?.length!==1||stream?.codec_type!=='audio'||![1,2].includes(stream.channels)||!Number.isFinite(duration)||duration<=0||duration>1800)throw new AppError('TTS_AUDIO_INVALID','Generated audio failed local validation (expected one bounded audio stream).',502);
  return Math.round(duration*1e6);
}

/** Persist provider audio as an immutable asset and record full provenance. */
async function commitSynthesis(store:Store,projectId:string,request:TTSRequest,result:{audio:Buffer;contentType:string;metadata:{provider:TTSProviderKind;model:string;voice:string;responseFormat:string;speed:number|undefined;generationId:string|null;characters:number;generatedAt:string;requestHash:string}}):Promise<{assetId:string;sha256:string;durationUs:number}>{
  await contained(store.root,join(store.root,'staging'));
  const path=join(store.root,'staging',`${randomUUID()}.tts`);
  try{
    await writeFile(path,result.audio,{flag:'wx'});
    const durationUs=await validateTtsAudio(store,path);
    const mime=result.contentType.split(';')[0]||'audio/mpeg';
    const asset=await commitFile(store,path,mime,{kind:'GENERATED_TTS_NARRATION',provider:result.metadata.provider,model:result.metadata.model,voice:result.metadata.voice,generationId:result.metadata.generationId,characters:result.metadata.characters,requestHash:result.metadata.requestHash,projectId});
    return {assetId:asset.id,sha256:asset.sha256,durationUs};
  }finally{try{await contained(join(store.root,'staging'),path);}catch{/* staging cleanup is best-effort */}}
}

export class TtsService{
  constructor(readonly store:Store,private readonly projectRoot:string=process.cwd(),private readonly registry:(root:string)=>Record<TTSProviderKind,TTSProvider>=ttsProviders){migrate(store);}
  private provider(id:TTSProviderKind){const provider=this.registry(this.projectRoot)[id];if(!provider)throw new AppError('TTS_PROVIDER_UNKNOWN',`Unknown TTS provider '${id}'.`,400);return provider;}
  settings(){return readSettings(this.store);}
  /**
   * Before a production: make sure the configured OpenRouter speech model still exists (OpenRouter
   * retired deepgram/flux-tts:free and a run failed after the Director had planned). A retired model is replaced by a
   * speech model OpenRouter serves today at no cost — never a paid one — keeping the voice when the new model has it.
   * If OpenRouter cannot be reached, nothing changes here (the request itself reports any problem).
   */
  async ensureVoiceAvailable(signal?:AbortSignal):Promise<{from:string;to:string}|null>{
    const settings=this.settings();if(settings.provider!=='openrouter')return null;
    const provider=this.provider('openrouter') as unknown as {listSpeechModels?:(signal?:AbortSignal)=>Promise<{id:string;name:string|null;free:boolean;voices:string[]|null}[]>};
    if(!provider.listSpeechModels)return null;
    let models;try{models=await provider.listSpeechModels(signal);}catch{return null;}
    if(!models.length||models.some(m=>m.id===settings.model))return null;
    // A voice the owner chose in Settings is locked — nothing switches it; the owner picks a new one.
    if(savedTtsSettings(this.store))throw new AppError('TTS_MODEL_RETIRED',`OpenRouter no longer offers your chosen voice model ${settings.model}. Choose a new voice in Settings › Voice & brand, then try again.`,409);
    const free=models.filter(m=>m.free),pick=free.find(m=>m.voices?.includes(settings.voice))??free[0];
    if(!pick)throw new AppError('TTS_MODEL_RETIRED',`OpenRouter no longer offers the voice model ${settings.model}, and no free voice is available right now. Choose a voice in Settings › Voice & brand, then try again.`,409);
    const voice=pick.voices?.includes(settings.voice)?settings.voice:pick.voices?.[0]??MODEL_DEFAULT_VOICE;
    const next=ttsSettingsSchema.parse({...settings,model:pick.id,voice});writeSettings(this.store,next);
    this.store.audit('TTS_MODEL_RETIRED_REPLACED',{from:`${settings.model}:${settings.voice}`,to:`${next.model}:${next.voice}`,free:true});
    return {from:settings.model,to:pick.name??pick.id};
  }
  /** Every OpenRouter speech model with its named voices (public list, no key needed), free models first. */
  async voices(signal?:AbortSignal){
    const provider=this.provider('openrouter') as unknown as {listSpeechModels?:(signal?:AbortSignal)=>Promise<{id:string;name:string|null;free:boolean;voices:string[]|null}[]>};
    if(!provider.listSpeechModels)return {models:[]};
    const models=await provider.listSpeechModels(signal);
    return {models:models.sort((a,b)=>Number(b.free)-Number(a.free)||a.id.localeCompare(b.id))};
  }
  /** Owner replaces the OpenRouter key: written to the local .env (other lines kept); never returned to the browser. */
  async saveKey(value:unknown){
    const key=z.object({key:z.string().trim().min(10).max(400).regex(/^[!-~]+$/,'The key has unexpected characters.')}).strict().parse(value).key,name='OPENROUTER_API_KEY',path=join(this.projectRoot,'.env');
    let text='';try{text=(await readFile(path,'utf8')).replace(/^﻿/,'');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    const lines=text.split(/\r?\n/),line=`${name}=${key}`,at=lines.findIndex(l=>/^\s*(export\s+)?OPENROUTER_API_KEY\s*=/.test(l));
    if(at>=0)lines[at]=line;else{if(lines.length&&lines.at(-1)==='')lines.pop();lines.push(line,'');}
    await writeFile(path,lines.join('\n'),'utf8');process.env[name]=key;
    this.store.audit('TTS_KEY_REPLACED',{provider:'openrouter'});
    return {keyPresent:true};
  }
  saveSettings(value:unknown){const settings=ttsSettingsSchema.parse(value);writeSettings(this.store,settings);this.store.audit('TTS_SETTINGS_SAVED',{provider:settings.provider,model:settings.model,voice:settings.voice});return settings;}
  async state(){const settings=this.settings(),providers=this.registry(this.projectRoot);return {settings,planningVoiceId:ttsPlanningVoiceId(settings),directorNarrationReady:!!genericPlanningVoice(settings,this.projectRoot),providers:await Promise.all(Object.values(providers).map(async provider=>({...provider.descriptor,keyPresent:!!(await provider.apiKey())})))};}
  async listModels(providerId:string,signal?:AbortSignal){const provider=this.provider(providerId as TTSProviderKind);if(!provider.listModels)throw new AppError('TTS_DISCOVERY_UNAVAILABLE','This provider does not support model discovery; configure the model manually.',404);return {models:await provider.listModels(signal)};}
  /** Test Voice: text → provider → audio file → validate → provenance. No pipeline state changes. */
  async test(input:unknown){const body=ttsTestInput.parse(input),settings=this.settings(),merged=ttsSettingsSchema.parse({...settings,...(body.settings??{})}),provider=this.provider(merged.provider);
    const request=ttsRequestFromSettings(merged,body.text),result=await provider.synthesize(request);
    const committed=await commitSynthesis(this.store,'00000000-0000-0000-0000-000000000000',request,result);
    this.store.audit('TTS_TEST_VOICE',{provider:merged.provider,model:merged.model,voice:merged.voice,characters:result.metadata.characters,audioSha256:committed.sha256,durationUs:committed.durationUs});
    return {audioId:committed.assetId,audioSha256:committed.sha256,durationUs:committed.durationUs,metadata:result.metadata};}
  outputs(projectId:string){return ttsOutputs(this.store,projectId);}
  async localVoices(){const provider=this.provider('kokoro');return {installed:provider.localReady?.()??false,voices:provider.listVoices?await provider.listVoices(KOKORO_MODEL):[]};}
  /** The approved script is bound to one generic voice identity; the current settings must still select exactly it. */
  private approvedSettings(voiceId:string|null){
    const settings=this.settings();if(!voiceId)throw new AppError('APPROVED_SCRIPT_REQUIRED','This approved version is silent; there is no narration to synthesize.',409);
    if(!genericTtsProvider(voiceId))throw new AppError('VOICE_CHANGED','This approved script uses an ElevenLabs activation voice; generate it in the Speech workspace.',409);
    if(ttsPlanningVoiceId(settings)!==voiceId)throw new AppError('TTS_VOICE_CHANGED',`The approved script was planned for voice ${voiceId}; the current TTS settings select ${ttsPlanningVoiceId(settings)}. Restore those TTS settings or request a new plan.`,409);
    return settings;
  }
  /** Narration generation for an approved immutable segment: text → TTS provider → validated audio (ffprobe-measured) → immutable asset + provenance → ready for the mix.
   * Identical requests (same provider request hash) reuse the verified retained audio without any provider call. */
  async generate(projectId:string,input:unknown,signal?:AbortSignal){
    const body=z.object({versionId:uuid,segmentId:uuid,action:z.literal('GENERATE_TTS_NARRATION')}).strict().parse(input);
    const project=this.store.project(projectId);assertVersionTrustCurrent(this.store,projectId,body.versionId);
    new ApprovalStore(this.store).require(projectId,body.versionId,'PLAN');
    const production=trustedNarrationForVersion(this.store,projectId,body.versionId);
    const segment=production?.segments.find(item=>item.id===body.segmentId);
    if(!production||!segment)throw new AppError('APPROVED_SCRIPT_REQUIRED','Select a narration segment from the immutable approved Director version.',409);
    const outputs=this.outputs(projectId),prior=outputs.find(item=>item.versionId===body.versionId&&item.segmentId===body.segmentId);
    if(prior){if(prior.productionHash!==production.proposalHash)throw new AppError('STALE_TTS_OUTPUT','This version already retains TTS audio for another production. Create a revision first.',409);return {...prior,source:'REUSED' as const};}
    const settings=this.approvedSettings(production.voiceId),request=ttsRequestFromSettings(settings,segment.text),requestHash=ttsRequestHash(request),base={id:randomUUID(),projectId,versionId:body.versionId,segmentId:segment.id,productionHash:production.proposalHash,requestHash,provider:settings.provider,model:settings.model,voice:settings.voice,responseFormat:settings.responseFormat,speed:settings.speed??undefined,outputStartUs:segment.outputStartUs,outputEndUs:segment.outputEndUs,captionStatus:'APPROXIMATE_UNAVAILABLE' as const,createdAt:now(),text:segment.text,voiceId:production.voiceId!};
    const timing=(durationUs:number)=>durationUs>segment.outputEndUs-segment.outputStartUs?'REQUIRES_TIMING_REVISION' as const:'FIT' as const;
    let output:TtsOutput|null=null;
    for(const cached of outputs.filter(item=>item.requestHash===requestHash)){try{const asset=this.store.asset(cached.audioId);if(asset.sha256===cached.audioSha256&&await hashFile(await contained(join(this.store.root,'assets'),asset.path))===cached.audioSha256){output={...base,generationId:cached.generationId,characters:cached.characters,generatedAt:cached.generatedAt,audioId:cached.audioId,audioSha256:cached.audioSha256,durationUs:cached.durationUs,timingStatus:timing(cached.durationUs),source:'REUSED',reusedFromOutputId:cached.id};break;}}catch{/* unverifiable cache entries are never reused */}}
    if(!output){const planned=await this.planningAudio(requestHash);if(planned)output={...base,generationId:planned.generationId,characters:planned.characters,generatedAt:planned.generatedAt,audioId:planned.audioId,audioSha256:planned.audioSha256,durationUs:planned.durationUs,timingStatus:timing(planned.durationUs),source:'REUSED'};}
    if(!output){
      const result=await this.provider(settings.provider).synthesize(request,signal);
      const committed=await commitSynthesis(this.store,projectId,request,result);
      output={...base,requestHash:result.metadata.requestHash,generationId:result.metadata.generationId,characters:result.metadata.characters,generatedAt:result.metadata.generatedAt,audioId:committed.assetId,audioSha256:committed.sha256,durationUs:committed.durationUs,timingStatus:timing(committed.durationUs),source:'GENERATED'};
    }
    if(project.evidenceClass==='REAL_OWNER_MEDIA')this.store.audit('TTS_NARRATION_GENERATED',{projectId,versionId:body.versionId,segmentId:segment.id,provider:settings.provider,model:settings.model,characters:output.characters,audioSha256:output.audioSha256,source:output.source});
    this.store.db.prepare('INSERT INTO tts_outputs VALUES(?,?,?,?,?)').run(output.id,projectId,body.versionId,segment.id,JSON.stringify(output));
    return output;
  }
  /** Director Plan V2 (ADR-029): measure narration before the final deterministic compile. Each exact text is synthesized
   * once with the configured generic TTS voice (or reused by request hash) and retained; generate() later reuses the same
   * verified audio for the approved version, so no second provider call happens. Callers own the authorization check. */
  async measureForPlanning(projectId:string,voiceId:string,texts:string[],signal?:AbortSignal):Promise<Record<string,number>>{
    this.store.project(projectId);const settings=this.approvedSettings(voiceId),out:Record<string,number>={};
    for(const text of [...new Set(texts)]){if(signal?.aborted)throw new AppError('CANCELLED','Narration measurement cancelled.');const request=ttsRequestFromSettings(settings,text),requestHash=ttsRequestHash(request),cached=await this.planningAudio(requestHash);
      if(cached){out[text]=cached.durationUs;continue;}
      const result=await this.provider(settings.provider).synthesize(request,signal),committed=await commitSynthesis(this.store,projectId,request,result);
      const record={requestHash:result.metadata.requestHash,planningRequestHash:requestHash,provider:settings.provider,model:settings.model,voice:settings.voice,responseFormat:settings.responseFormat,speed:settings.speed??undefined,generationId:result.metadata.generationId,characters:result.metadata.characters,generatedAt:result.metadata.generatedAt,audioId:committed.assetId,audioSha256:committed.sha256,durationUs:committed.durationUs,text,voiceId};
      this.store.db.prepare('INSERT OR REPLACE INTO tts_planning_audio VALUES(?,?,?)').run(requestHash,projectId,JSON.stringify(record));this.store.audit('TTS_PLANNING_NARRATION_MEASURED',{projectId,provider:settings.provider,model:settings.model,characters:record.characters,audioSha256:record.audioSha256,durationUs:record.durationUs});out[text]=committed.durationUs;}
    return out;
  }
  /**
   * Measured speech timing for planning narration (report 2026-10-13 #6): one local ffmpeg silence-detection pass over the
   * retained audio of each exact text gives where the voice is actually speaking. The compiler matches these speech runs to
   * the sentence's phrases (split at punctuation) to place cues on measured times. No provider call; texts without retained
   * audio are left out (their cues stay on the approximate word estimate, and are reported as such).
   */
  async speechRunsForPlanning(projectId:string,voiceId:string,texts:string[],signal?:AbortSignal):Promise<Record<string,Array<{startUs:number;endUs:number}>>>{
    this.store.project(projectId);const settings=this.approvedSettings(voiceId),out:Record<string,Array<{startUs:number;endUs:number}>>={},t=await tools();
    for(const text of [...new Set(texts)]){if(signal?.aborted)throw new AppError('CANCELLED','Narration timing cancelled.');
      const requestHash=ttsRequestHash(ttsRequestFromSettings(settings,text)),row=this.store.db.prepare('SELECT json FROM tts_planning_audio WHERE request_hash=?').get(requestHash);if(!row)continue;
      const value=JSON.parse(String(row.json)) as {audioId:string;audioSha256:string;durationUs:number;speechRuns?:Array<{startUs:number;endUs:number}>};
      if(value.speechRuns){out[text]=value.speechRuns;continue;}
      try{const path=await contained(join(this.store.root,'assets'),this.store.asset(value.audioId).path);
        const {stderr}=await run(t.ffmpeg,['-hide_banner','-nostdin','-i',path,'-af','silencedetect=noise=-38dB:d=0.12','-f','null','-'],{signal,timeoutMs:60_000});
        const runs:Array<{startUs:number;endUs:number}>=[];let cursor=0;
        for(const m of stderr.matchAll(/silence_(start|end): ([\d.]+)/g)){const us=Math.round(Number(m[2])*1e6);if(m[1]==='start'){if(us-cursor>=60_000)runs.push({startUs:cursor,endUs:us});}else cursor=us;}
        if(value.durationUs-cursor>=60_000&&!runs.some(r=>r.startUs===cursor))runs.push({startUs:cursor,endUs:value.durationUs});
        out[text]=runs;this.store.db.prepare('UPDATE tts_planning_audio SET json=? WHERE request_hash=?').run(JSON.stringify({...value,speechRuns:runs}),requestHash);
      }catch(error){if(signal?.aborted)throw error;/* timing stays approximate for this line */}
    }
    return out;
  }
  /** Verified retained planning audio for one provider request hash, or null. */
  private async planningAudio(requestHash:string){const row=this.store.db.prepare('SELECT json FROM tts_planning_audio WHERE request_hash=?').get(requestHash);if(!row)return null;const value=JSON.parse(String(row.json)) as {audioId:string;audioSha256:string;durationUs:number;generationId:string|null;characters:number;generatedAt:string};try{const asset=this.store.asset(value.audioId);if(asset.sha256===value.audioSha256&&await hashFile(await contained(join(this.store.root,'assets'),asset.path))===value.audioSha256)return value;}catch{/* unverifiable planning audio is never reused */}return null;}
  /** Every segment of the approved version, in script order; stops at the first provider failure (already-retained segments stay). */
  async generateAll(projectId:string,input:unknown,signal?:AbortSignal){
    const body=z.object({versionId:uuid,action:z.literal('GENERATE_TTS_NARRATION_ALL')}).strict().parse(input);
    const production=trustedNarrationForVersion(this.store,projectId,body.versionId);if(!production?.segments.length)throw new AppError('APPROVED_SCRIPT_REQUIRED','This approved version has no narration segments.',409);this.approvedSettings(production.voiceId);
    const outputs:TtsOutput[]=[];for(const segment of production.segments){if(signal?.aborted)throw new AppError('CANCELLED','Narration generation cancelled.');outputs.push(await this.generate(projectId,{versionId:body.versionId,segmentId:segment.id,action:'GENERATE_TTS_NARRATION'},signal));}
    return {versionId:body.versionId,productionHash:production.proposalHash,outputs,generated:outputs.filter(o=>o.source==='GENERATED').length,reused:outputs.filter(o=>o.source==='REUSED').length,requiresTimingRevision:outputs.filter(o=>o.timingStatus==='REQUIRES_TIMING_REVISION').map(o=>o.segmentId),captionStatus:'APPROXIMATE_UNAVAILABLE' as const};
  }
}

export function registerTts(app:FastifyInstance,store:Store,changed:()=>void,projectRoot:string=process.cwd()){
  const service=new TtsService(store,projectRoot);
  app.get('/api/tts',async()=>service.state());
  app.post('/api/tts/settings',async req=>{const result=service.saveSettings(req.body);changed();return result;});
  app.get('/api/tts/voices',async()=>service.voices());
  /** The free local voice (Kokoro): installed or not, and its voices. */
  app.get('/api/tts/local-voices',async()=>service.localVoices());
  app.post('/api/tts/key',async req=>{const result=await service.saveKey(req.body);changed();return result;});
  app.get<{Querystring:{provider?:string}}>('/api/tts/models',async req=>service.listModels(z.string().trim().min(1).max(40).parse(req.query.provider??'openrouter')));
  app.post('/api/tts/test',async req=>{const result=await service.test(req.body);changed();return result;});
  app.get<{Params:{id:string}}>('/api/projects/:id/tts',async req=>({outputs:service.outputs(uuid.parse(req.params.id))}));
  app.post<{Params:{id:string}}>('/api/projects/:id/tts/generate',async req=>{const result=await service.generate(uuid.parse(req.params.id),req.body);changed();return result;});
  app.post<{Params:{id:string}}>('/api/projects/:id/tts/generate-all',async req=>{try{return await service.generateAll(uuid.parse(req.params.id),req.body);}finally{changed();}});
  return service;
}
