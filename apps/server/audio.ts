import type {FastifyInstance} from 'fastify';
import {randomUUID,createHash} from 'node:crypto';
import {copyFile,mkdir,rm,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {z} from 'zod';
import {AppError,type Job} from '../../packages/core/contracts.js';
import {Store,now} from '../../packages/core/store.js';
import {commitFile,contained,diskCheck,hashFile,run,tools} from '../../packages/core/media.js';
import {AudioError,LocalAudioProcessor,segmentMeasuredAlignment,translateCueGroups,exportSrt,exportVtt,type AudioAsset,type AudioAnalysis,type AudioCommand,type CaptionTrack} from '../../packages/audio/index.js';

const uuid=z.string().uuid(),empty=z.object({}).strict();
const recipe='synthetic-audio-v1';
export interface FixtureAudioReport {
  schemaVersion:'1.0';evidenceClass:'TEST_FIXTURE';recipe:string;completedAt:string;ffmpegVersion:string;
  narrationInputId:string;musicInputId:string;normalizedNarrationId:string;fadedMusicId:string;mixId:string;
  input:AudioAnalysis;normalized:AudioAnalysis;fadedMusic:AudioAnalysis;mix:AudioAnalysis;musicGainDb:number|null;
  artifacts:{id:string;sha256:string;kind:string;mime:string}[];commands:AudioCommand[];
  captions:{language:'en'|'ar'|'fr'|'es';srtId:string;vttId:string;cueCount:number;direction:'ltr'|'rtl'}[];
  captionTimingScope:'SYNTHETIC_CONTRACT_ONLY_NOT_SPEECH_ALIGNMENT';voiceProvider:'NOT_CALLED';spend:0;
  listeningStatus:'PENDING';arabicShapingStatus:'NOT_VERIFIED';translationReview:'PENDING';realVoiceStatus:'NOT_VERIFIED';
}
export interface AudioRunPublic {
  schemaVersion:'1.0';id:string;projectId:string;jobId:string;recipe:string;evidenceClass:'TEST_FIXTURE';createdAt:string;
  startedAt:string|null;completedAt:string|null;status:Job['status'];stage:string;error:{code:string;message:string}|null;result:FixtureAudioReport|null;
  retainedAssets:{id:string;sha256:string;kind:string}[];cleanupStatus:'NOT_STARTED'|'PENDING'|'COMPLETE';
}
interface AudioRunRecord extends AudioRunPublic {workDirectory:string|null;artifactIntents:{sha256:string;kind:string}[]}
export interface AudioWorkspaceState {enabled:boolean;blocker:string|null;runs:AudioRunPublic[]}
export function migrateAudio(store:Store){store.db.transaction(()=>{store.db.exec('CREATE TABLE IF NOT EXISTS audio_runs(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),job_id TEXT NOT NULL UNIQUE REFERENCES jobs(id),recipe TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(project_id,recipe)); CREATE INDEX IF NOT EXISTS audio_runs_project ON audio_runs(project_id)');store.db.prepare('INSERT OR IGNORE INTO schema_migrations VALUES(6,?)').run(now());})();}
function getRun(store:Store,projectId:string):AudioRunRecord|null{
  const row=store.db.prepare('SELECT json FROM audio_runs WHERE project_id=? AND recipe=?').get(projectId,recipe);if(!row)return null;
  const saved=JSON.parse(String(row.json)) as AudioRunRecord;
  if(saved.artifactIntents!==undefined&&saved.retainedAssets!==undefined&&saved.workDirectory!==undefined&&saved.cleanupStatus!==undefined)return saved;
  // Older successful runs predate the cleanup journal. Preserve their result and
  // recover only asset references whose IDs and hashes still match the database.
  // An unknown historical cleanup state must never become a claimed cleanup pass.
  const retainedAssets=saved.retainedAssets??(saved.result?.artifacts??[]).filter(item=>Boolean(store.db.prepare('SELECT id FROM assets WHERE id=? AND sha256=?').get(item.id,item.sha256))).map(({id,sha256,kind})=>({id,sha256,kind}));
  return saveRun(store,{...saved,retainedAssets,artifactIntents:saved.artifactIntents??[],workDirectory:saved.workDirectory??null,cleanupStatus:saved.cleanupStatus??'NOT_STARTED'});
}
function saveRun(store:Store,value:AudioRunRecord){store.db.prepare('UPDATE audio_runs SET json=? WHERE id=?').run(JSON.stringify(value),value.id);return value;}
function reconcileAssets(store:Store,value:AudioRunRecord){let next=value;for(const intent of value.artifactIntents){const asset=store.db.prepare('SELECT id,sha256 FROM assets WHERE sha256=?').get(intent.sha256);if(asset&&!next.retainedAssets.some(item=>item.id===asset.id))next={...next,retainedAssets:[...next.retainedAssets,{id:String(asset.id),sha256:String(asset.sha256),kind:intent.kind}]};}return next===value?value:saveRun(store,next);}
function synchronize(store:Store,value:AudioRunRecord):AudioRunRecord {
  value=reconcileAssets(store,value);
  const job=store.job(value.jobId);
  // The durable job wins after queued cancellation, process interruption or retry.
  // A successfully persisted result may briefly precede the worker's final success write.
  if(value.status==='SUCCEEDED'&&job.status==='RUNNING')return value;
  if(job.status===value.status)return value;
  if(job.status==='SUCCEEDED'&&!value.result)return saveRun(store,{...value,status:'FAILED',stage:'Audio result missing',error:{code:'AUDIO_RESULT_MISSING',message:'The worker has no persisted audio result. Review diagnostics before retrying.'}});
  const stopped=['FAILED','CANCELLED','PAUSED'].includes(job.status);
  return saveRun(store,{...value,status:job.status,stage:job.stage,error:stopped?{code:job.error??'AUDIO_JOB_STOPPED',message:job.status==='PAUSED'?'Audio work was interrupted. Resume the local job to retry.':job.status==='CANCELLED'?'Audio test cancelled.':value.error?.message??'The local audio job failed. Inspect its diagnostic code.'}:null,completedAt:stopped?now():value.completedAt});
}
function publicRun(value:AudioRunRecord):AudioRunPublic{const {workDirectory,artifactIntents,...visible}=value;return {...visible,result:value.status==='SUCCEEDED'?value.result:null};}
function fixtureProject(store:Store,projectId:string){const project=store.project(projectId);if(project.evidenceClass!=='TEST_FIXTURE')throw new AppError('AUDIO_FIXTURE_ONLY','Audio tests can run only in a labelled synthetic project. Real audio requires persisted rights and approval integration.',403);return project;}
export function registerAudio(app:FastifyInstance,store:Store,changed:()=>void){
  migrateAudio(store);
  app.get<{Params:{id:string}}>('/api/projects/:id/audio',async req=>{const projectId=uuid.parse(req.params.id),project=store.project(projectId),value=getRun(store,projectId);return {enabled:project.evidenceClass==='TEST_FIXTURE',blocker:project.evidenceClass==='TEST_FIXTURE'?null:'Real audio processing is unavailable until asset-specific rights and approvals are integrated.',runs:value?[publicRun(synchronize(store,value))]:[]} satisfies AudioWorkspaceState;});
  app.post<{Params:{id:string}}>('/api/projects/:id/audio/fixture',async req=>{
    const projectId=uuid.parse(req.params.id);empty.parse(req.body);fixtureProject(store,projectId);
    const result=store.db.transaction(()=>{
      const prior=getRun(store,projectId);if(prior){const value=synchronize(store,prior);return {run:publicRun(value),job:store.job(value.jobId)};}
      const runId=randomUUID(),job=store.enqueue(projectId,'AUDIO_FIXTURE',{runId,recipe},`${projectId}:audio:${recipe}`);
      const value:AudioRunRecord={schemaVersion:'1.0',id:runId,projectId,jobId:job.id,recipe,evidenceClass:'TEST_FIXTURE',createdAt:now(),startedAt:null,completedAt:null,status:'QUEUED',stage:'Queued for local audio test',error:null,result:null,retainedAssets:[],cleanupStatus:'NOT_STARTED',workDirectory:null,artifactIntents:[]};
      store.db.prepare('INSERT INTO audio_runs VALUES(?,?,?,?,?)').run(value.id,projectId,job.id,recipe,JSON.stringify(value));store.audit('AUDIO_FIXTURE_QUEUED',{projectId,runId,jobId:job.id,actorKind:'TEST',evidenceClass:'TEST_FIXTURE'});return {run:publicRun(value),job};
    })();changed();return result;
  });
}

/** Invoked only by the durable local worker after claiming AUDIO_FIXTURE. */
export async function executeAudioFixture(store:Store,projectId:string,signal?:AbortSignal,onStage?:(stage:string)=>void):Promise<FixtureAudioReport>{
  migrateAudio(store);fixtureProject(store,projectId);let value=getRun(store,projectId);if(!value)throw new AppError('AUDIO_RUN_MISSING','Queue the audio test before executing it.',409);
  const job=store.job(value.jobId);if(job.type!=='AUDIO_FIXTURE'||job.projectId!==projectId||job.status!=='RUNNING'||job.payload.runId!==value.id||job.payload.recipe!==recipe)throw new AppError('AUDIO_JOB_NOT_CLAIMED','The audio test requires its matching claimed durable job.',409);
  const check=()=>{if(signal?.aborted)throw new AppError('CANCELLED','Audio test cancelled.');};
  const stage=(text:string)=>{check();value=saveRun(store,{...value!,status:'RUNNING',stage:text,error:null,result:null});onStage?.(text);};
  const cleanWork=async()=>{if(!value!.workDirectory)return;const cache=await contained(store.root,join(store.root,'cache'));let verified:string;try{verified=await contained(cache,value!.workDirectory);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT'){value=saveRun(store,{...value!,workDirectory:null,cleanupStatus:'COMPLETE'});return;}throw error;}if(verified!==value!.workDirectory||dirname(verified)!==cache||!/^audio-run-[a-f0-9-]+$/u.test(verified.slice(cache.length+1)))throw new AppError('AUDIO_CLEANUP_UNSAFE','The saved audio work directory is outside its owned run location.',409);await rm(verified,{recursive:true,force:false});value=saveRun(store,{...value!,workDirectory:null,cleanupStatus:'COMPLETE'});};
  const commit=async(file:string,mime:string,meta:Record<string,unknown>)=>{check();const sha256=await hashFile(file),kind=String(meta.kind);if(!value!.artifactIntents.some(item=>item.sha256===sha256))value=saveRun(store,{...value!,artifactIntents:[...value!.artifactIntents,{sha256,kind}]});const asset=await commitFile(store,file,mime,meta);value=reconcileAssets(store,value!);check();return asset;};
  value=saveRun(store,{...value,status:'RUNNING',startedAt:now(),completedAt:null,error:null,result:null});
  try{
    stage('Checking local audio tools');await cleanWork();const native=await tools('fixture');await diskCheck(store.root,50*1024*1024);const cache=await contained(store.root,join(store.root,'cache')),workDirectory=join(cache,`audio-run-${randomUUID()}`);value=saveRun(store,{...value,workDirectory,cleanupStatus:'PENDING'});await mkdir(workDirectory);for(const part of ['assets','cache','staging'])await mkdir(join(workDirectory,part));const processor=await LocalAudioProcessor.create(workDirectory),staging=join(workDirectory,'staging');
    const stageAsset=async(asset:{id:string;sha256:string;path:string})=>{const source=await contained(join(store.root,'assets'),asset.path);if(await hashFile(source)!==asset.sha256)throw new AppError('AUDIO_HASH_MISMATCH','A committed fixture input changed before processing.');const folder=join(workDirectory,'assets',asset.sha256.slice(0,2));await mkdir(folder,{recursive:true});await copyFile(source,join(folder,asset.sha256));};
    const generated:AudioCommand[]=[];
    const generate=async(kind:'NARRATION'|'MUSIC')=>{
      check();const file=join(staging,`${randomUUID()}.wav`),narration=kind==='NARRATION';
      const args=['-nostdin','-hide_banner','-loglevel','error','-f','lavfi','-i',narration?'sine=frequency=220:sample_rate=48000:duration=12':'sine=frequency=880:sample_rate=48000:duration=12','-filter_threads','2','-af',narration?"volume='if(lt(mod(t,3),2),0.65,0)':eval=frame,afade=t=in:d=0.02,afade=t=out:st=11.98:d=0.02":'volume=0.7','-t','12','-ar','48000','-ac','1','-c:a','pcm_s16le','-map_metadata','-1','-f','wav','-n',file];
      const startedAt=now(),started=Date.now();await run(native.ffmpeg,args,{signal,timeoutMs:30_000,cwd:store.root});check();generated.push({tool:'ffmpeg',operation:`GENERATE_${kind}_TEST_TONES`,arguments:args.map(arg=>arg.replaceAll(store.root,'<MANAGED_ROOT>')),startedAt,durationMs:Date.now()-started,exitCode:0,argumentSha256:createHash('sha256').update(JSON.stringify(args)).digest('hex')});
      return commit(file,'audio/wav',{kind:'SYNTHETIC_AUDIO_FIXTURE',role:kind,recipe,evidenceClass:'TEST_FIXTURE',spokenContent:false});
    };
    const assetReference=(asset:{id:string;sha256:string},role:AudioAsset['role']):AudioAsset=>({id:asset.id,sha256:asset.sha256,role,authorization:{kind:'TEST_FIXTURE'}});
    stage('Generating local test tones');const narration=await generate('NARRATION'),music=await generate('MUSIC');await stageAsset(narration);await stageAsset(music);
    stage('Measuring synthetic narration');const input=await processor.analyze(assetReference(narration,'NARRATION'),signal);
    stage('Normalizing measured narration tones');const normalized=await processor.normalize(assetReference(narration,'NARRATION'),{},signal);check();const normalizedAsset=await commit(normalized.outputPath,'audio/wav',{kind:'AUDIO_FIXTURE_NORMALIZED',evidenceClass:'TEST_FIXTURE',sourceHashes:normalized.sourceHashes,analysis:normalized.analysis});await stageAsset(normalizedAsset);
    stage('Fading the synthetic music bed');const faded=await processor.fade(assetReference(music,'MUSIC'),{fadeInUs:300_000,fadeOutUs:800_000},signal);check();const fadedAsset=await commit(faded.outputPath,'audio/wav',{kind:'AUDIO_FIXTURE_FADED',evidenceClass:'TEST_FIXTURE',sourceHashes:faded.sourceHashes,analysis:faded.analysis});await stageAsset(fadedAsset);
    stage('Ducking and measuring the final test mix');const mixed=await processor.mix(assetReference(normalizedAsset,'NARRATION'),assetReference(fadedAsset,'MUSIC'),{musicFadeInUs:0,musicFadeOutUs:0},signal);check();const mixedAsset=await commit(mixed.outputPath,'audio/wav',{kind:'AUDIO_FIXTURE_MIX',evidenceClass:'TEST_FIXTURE',sourceHashes:mixed.sourceHashes,analysis:mixed.analysis});
    stage('Writing clearly labelled caption fixtures');
    // These contract-test timings do not describe spoken words: the audio is tones.
    const text='Profit is 10.',characters=Array.from(text);const caption=segmentMeasuredAlignment({schemaVersion:'1.0',audioId:normalizedAsset.id,audioSha256:normalizedAsset.sha256,audioDurationUs:normalized.analysis.durationUs,language:'en',originalText:text,normalizedText:text,displayText:text,alignment:{characters,characterStartTimesSeconds:characters.map((_,i)=>i*.14),characterEndTimesSeconds:characters.map((_,i)=>(i+1)*.14)},provenance:{kind:'TEST_FIXTURE',receiptId:`fixture-${value.id}`,audioSha256:normalizedAsset.sha256,measuredAt:now()}});
    const captions:FixtureAudioReport['captions']=[],captionArtifacts:FixtureAudioReport['artifacts']=[];
    for(const [language,display] of [['en','Profit is 10.'],['ar','الربح 10.'],['fr','Gain de 10.'],['es','Ganancia 10.']] as const){
      const track:CaptionTrack=language==='en'?caption:translateCueGroups(caption,{language,receiptId:`fixture-${value.id}-${language}`,approvalId:null,cues:[{groupId:caption.cues[0].groupId,text:display}]});
      const save=async(format:'srt'|'vtt')=>{check();const path=join(staging,`${randomUUID()}.${format}`);await writeFile(path,format==='srt'?exportSrt(track):exportVtt(track),{flag:'wx'});check();const asset=await commit(path,format==='srt'?'application/x-subrip':'text/vtt; charset=utf-8',{kind:'CAPTION_CONTRACT_FIXTURE',evidenceClass:'TEST_FIXTURE',language,captionTimingScope:'SYNTHETIC_CONTRACT_ONLY_NOT_SPEECH_ALIGNMENT',track});captionArtifacts.push({id:asset.id,sha256:asset.sha256,kind:`${language.toUpperCase()}_${format.toUpperCase()}_FIXTURE`,mime:asset.mime});return asset.id;};
      captions.push({language,srtId:await save('srt'),vttId:await save('vtt'),cueCount:track.cues.length,direction:track.direction});
    }
    const report:FixtureAudioReport={schemaVersion:'1.0',evidenceClass:'TEST_FIXTURE',recipe,completedAt:now(),ffmpegVersion:native.version,narrationInputId:narration.id,musicInputId:music.id,normalizedNarrationId:normalizedAsset.id,fadedMusicId:fadedAsset.id,mixId:mixedAsset.id,input,normalized:normalized.analysis,fadedMusic:faded.analysis,mix:mixed.analysis,musicGainDb:mixed.musicGainDb??null,artifacts:[...[narration,music,normalizedAsset,fadedAsset,mixedAsset].map((asset,i)=>({id:asset.id,sha256:asset.sha256,kind:['NARRATION_TONES','MUSIC_TONES','NORMALIZED_TONES','FADED_MUSIC','DUCKED_MIX'][i],mime:asset.mime})),...captionArtifacts],commands:[...generated,...input.commands,...normalized.commands,...faded.commands,...mixed.commands],captions,captionTimingScope:'SYNTHETIC_CONTRACT_ONLY_NOT_SPEECH_ALIGNMENT',voiceProvider:'NOT_CALLED',spend:0,listeningStatus:'PENDING',arabicShapingStatus:'NOT_VERIFIED',translationReview:'PENDING',realVoiceStatus:'NOT_VERIFIED'};
    check();for(const asset of value.retainedAssets)if(await hashFile(store.asset(asset.id).path)!==asset.sha256)throw new AppError('AUDIO_HASH_MISMATCH','A committed fixture asset changed during processing.');value=saveRun(store,{...value,status:'SUCCEEDED',stage:'Synthetic audio checks complete',completedAt:report.completedAt,error:null,result:report});store.audit('AUDIO_FIXTURE_COMPLETED',{projectId,runId:value.id,jobId:job.id,evidenceClass:'TEST_FIXTURE',mixSha256:mixedAsset.sha256,voiceProvider:'NOT_CALLED'});return report;
  }catch(error){const cancelled=signal?.aborted||(error instanceof AudioError||error instanceof AppError)&&error.code==='CANCELLED',code=cancelled?'CANCELLED':error instanceof AudioError||error instanceof AppError?error.code:'AUDIO_FIXTURE_FAILED';const message=cancelled?'Audio test cancelled.':error instanceof AudioError||error instanceof AppError?error.message:'The local audio test failed. No successful output is claimed.';value=saveRun(store,{...value,status:cancelled?'CANCELLED':'FAILED',stage:cancelled?'Audio test cancelled':'Audio test failed',completedAt:now(),error:{code,message},result:null});store.audit('AUDIO_FIXTURE_STOPPED',{projectId,runId:value.id,jobId:job.id,code});throw new AppError(code,message,500);
  }finally{value=reconcileAssets(store,value);try{await cleanWork();}catch{value=saveRun(store,{...value,cleanupStatus:'PENDING'});store.audit('AUDIO_CLEANUP_REQUIRED',{projectId,runId:value.id,code:'OWNED_AUDIO_RUN_RETAINED'});}}
}
