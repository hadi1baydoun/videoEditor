import {registerMissingScenes} from './missing-scenes.js';
import {registerProjectCards} from './project-cards.js';
import {registerWorkflows} from './workflows.js';
import {buildIdentity} from '../../packages/core/build.js';
import {registerQa} from './qa.js';
import {scenarioCatalogue,scenarioSchema,scenarioDefinition} from '../../packages/fixtures/catalog.js';
import {recoverScenarioFixtures} from '../../packages/core/scenario-fixtures.js';
import {DeliveryService} from '../../packages/delivery/service.js';
import {registerNative} from './native.js';
import {registerTts} from './tts.js';
import {OperatingModeSchema,modeGates,projectOperatingMode,setProjectOperatingMode} from '../../packages/core/policy.js';
import {registerBrief} from './brief.js';
import {recoverQaAttempts} from '../../packages/qa/service.js';
import {registerBrand} from './brand.js';
import {currentBrand} from '../../packages/core/brand.js';
import {recoverImportAttempts} from '../../packages/core/import-source.js';
import {recoverAudioWork} from '../../packages/core/audio-work.js';
import { registerVoice } from './voice.js';
import {registerDirector} from './director.js';
import {registerAutoProduction,autoNarrationMeasurer} from './auto-production.js';
import {registerSpeech} from './speech.js';
import {registerProductionAudio,recoverProductionAudio} from './production-audio.js';
import {registerOperations} from './operations.js';
import { registerAudio } from './audio.js';
import { registerMusic,listApprovedMusic } from './music.js';
import {registerSoundPack} from './sound-pack.js';
import { registerApprovals } from './approvals.js';
import {registerTrust} from './trust.js';
import {registerDelivery} from './delivery.js';
import {registerOutput} from './output.js';
import {registerVideosFolder,syncVideosFolder} from './videos-folder.js';
import {registerOutputVersions} from './output-versions.js';
import {registerRecordingUpscale} from './recording-upscale.js';
import {registerPhotoFilms} from './photo-film.js';
import {registerPlatformOutputs} from './platform-outputs.js';
import {registerEnhanceSample} from './enhance-sample.js';
import {registerLearning} from './learning.js';
import {bindFixtureVersionTrust,assertVersionTrustCurrent,TrustStore} from '../../packages/core/trust.js';
import {recoverReviewedEvidence} from '../../packages/core/reviewed-evidence.js';
import { registerReview } from './review.js';
import { registerCapture } from './capture.js';
import type { ObsSocket } from '../../packages/capture/obs.js';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { randomBytes,randomUUID,timingSafeEqual } from 'node:crypto';
import { createReadStream,createWriteStream } from 'node:fs';
import { access,readFile,stat,rm } from 'node:fs/promises';
import { join,extname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import type { ServerResponse } from 'node:http';
import { registerEditor } from './editor.js';
import { registerChat } from './chat.js';
import {registerMediaLibrary} from './media-library.js';
import { registerProviderConnect } from './provider-connect.js';
import { AppError, projectInput } from '../../packages/core/contracts.js';
import { Store } from '../../packages/core/store.js';
import { Worker,contained,tools,diskUsage } from '../../packages/core/media.js';
import { lockController } from '../../packages/core/lock.js';
import { controllerIdentity } from '../../packages/core/identity.js';
import { recoverAnalysisAttempts } from '../../packages/core/analysis.js';
import {fixturePlan,fixtureStyles} from '../../packages/core/fixtures.js';
import {operationRegistry} from '../../packages/timeline/registry.js';
import { discoverProviders } from '../../packages/providers/status.js';
import { ZodError,z } from 'zod';

const uuid=z.string().uuid();
const safeEqual=(a:string,b:string)=>a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
export async function createApp(options:{dataRoot:string;port?:number;worker?:boolean;webRoot?:string;obsSocketFactory?:(url:string)=>ObsSocket;/** Folder holding the owner-managed .env for TTS keys (defaults to cwd). */secretsRoot?:string;/** The process's own bounded stop (main.ts); without it a shutdown request only closes the server. */onShutdown?:(reason:string)=>void}){
 const release=options.worker!==false?await lockController(options.dataRoot):async()=>{};let store:Store;try{store=new Store(options.dataRoot);}catch(error){await release();throw error;}const app=Fastify({logger:false,bodyLimit:1024*1024,requestTimeout:60*60_000});const port=options.port??4317;const sessions=new Map<string,{csrf:string;expires:number}>();const subscribers=new Set<ServerResponse>();
 // Every finished video is also copied to one easy folder (videos-folder.ts), a few seconds after anything changes.
 let videosTimer:NodeJS.Timeout|null=null,closed=false;const queueVideos=()=>{if(options.worker===false||closed||videosTimer)return;videosTimer=setTimeout(()=>{videosTimer=null;if(!closed)void syncVideosFolder(store).catch(()=>0);},3000);videosTimer.unref();};
 const changed=()=>{for(const client of subscribers)client.write(`data: ${JSON.stringify({type:'changed'})}\n\n`);queueVideos();};const worker=new Worker(store,changed);queueVideos();
 app.addHook('onRequest',async(req,reply)=>{
  const host=req.headers.host;const allowed=new Set([`127.0.0.1:${port}`,`localhost:${port}`]);if(!host||!allowed.has(host))throw new AppError('INVALID_HOST','Only the local application host is allowed.',403);
  const capturePath=req.url.startsWith('/capture/v1/');const origin=req.headers.origin;if(!capturePath && origin && ![`http://127.0.0.1:${port}`,`http://localhost:${port}`].includes(origin))throw new AppError('FOREIGN_ORIGIN','This request did not come from the local application.',403);
  if(!capturePath&&req.headers['sec-fetch-site']==='cross-site')throw new AppError('CROSS_SITE','Cross-site requests are not allowed.',403);
  reply.header('X-Content-Type-Options','nosniff').header('Referrer-Policy','no-referrer').header('X-Frame-Options','DENY').header('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if(req.url.startsWith('/api/')){reply.header('Cache-Control','no-store');if(['/api/session','/api/health'].includes(req.url.split('?')[0]))return;const cookie=req.headers.cookie?.split(';').map(s=>s.trim()).find(s=>s.startsWith('avf_session='))?.slice(12);const session=cookie?sessions.get(cookie):undefined;if(!session||session.expires<Date.now())throw new AppError('UNAUTHORIZED','Open the local app to start an authorized session.',401);if(!['GET','HEAD'].includes(req.method)){const token=req.headers['x-csrf-token'];if(typeof token!=='string'||!safeEqual(token,session.csrf))throw new AppError('CSRF_REQUIRED','Refresh the local app session and try again.',403);
   // An assistant acting on the owner's instruction identifies itself, so the audit trail separates delegated actions from clicks by the owner.
   const agent=req.headers['x-avf-agent'];if(typeof agent==='string'&&agent.trim())store.audit('DELEGATED_AGENT_ACTION',{agent:agent.trim().slice(0,80),method:req.method,route:req.url.split('?')[0].slice(0,300)});}}
 });
 app.setErrorHandler((e,req,reply)=>{const validation=e instanceof ZodError;const status=e instanceof AppError?e.status:validation?400:(typeof e==='object'&&e!==null&&'statusCode' in e&&typeof e.statusCode==='number'?e.statusCode:500);const badBody=!validation&&!(e instanceof AppError)&&status===400&&typeof e==='object'&&e!==null&&'code' in e&&typeof e.code==='string'&&e.code.startsWith('FST_ERR_CTP_');if(status>=500)console.error(`[${req.method} ${req.url.split('?')[0]}]`,e);reply.code(status).send({error:{code:e instanceof AppError?e.code:validation?'VALIDATION_ERROR':badBody?'INVALID_REQUEST_BODY':status===413?'UPLOAD_TOO_LARGE':'REQUEST_FAILED',message:e instanceof AppError?e.message:validation?`Request does not match the supported contract: ${e.issues.slice(0,5).map(issue=>{const expected=(issue as {expected?:unknown}).expected;return `${issue.path.length?issue.path.join('.'):'(root)'} — ${issue.message}${expected!==undefined?` (expected ${String(expected)})`:''}`;}).join('; ')}.`:badBody?'The request body is not valid UTF-8 JSON.':status===413?'The upload exceeds the size limit.':'The request could not be completed. Check diagnostics.'}});});
 await app.register(multipart,{limits:{fileSize:8*1024*1024*1024,files:1,fields:3,parts:4}});
 const identity=controllerIdentity(store.root,process.cwd()),build=await buildIdentity();
 app.get('/api/health',async()=>({application:'AlgonneyVideoFactory',build,identity}));
 registerWorkflows(app);
 app.get('/api/session',async(req,reply)=>{for(const [key,v]of sessions)if(v.expires<Date.now())sessions.delete(key);const existingToken=req.headers.cookie?.split(';').map(s=>s.trim()).find(s=>s.startsWith('avf_session='))?.slice(12);const existing=existingToken?sessions.get(existingToken):undefined;if(existing)return {csrfToken:existing.csrf};if(sessions.size>=100){/* At the cap the oldest session is retired, so neither the owner's page nor the launcher's graceful restart is ever locked out. */const oldest=[...sessions.entries()].sort((x,y)=>x[1].expires-y[1].expires)[0];if(oldest)sessions.delete(oldest[0]);}const token=randomBytes(32).toString('hex'),csrf=randomBytes(32).toString('hex');sessions.set(token,{csrf,expires:Date.now()+16*3600_000});reply.header('Set-Cookie',`avf_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=57600`);return {csrfToken:csrf};});
 registerBrand(app,store,changed);registerBrief(app,store,changed);registerCapture(app,store,options.obsSocketFactory);
 registerReview(app,store,changed);registerEditor(app,store,changed);registerChat(app,store);registerMediaLibrary(app,store);registerProviderConnect(app,store,changed);
 registerAudio(app,store,changed);
 registerMusic(app,store,changed);registerSoundPack(app,store,changed,{autoImport:options.worker!==false});
 registerTrust(app,store,changed);registerQa(app,store,changed);
 registerDelivery(app,store,changed);registerOutput(app,store,changed);registerOutputVersions(app,store,changed);registerRecordingUpscale(app,store,changed);registerPhotoFilms(app,store,changed);registerPlatformOutputs(app,store,changed);registerEnhanceSample(app,store,changed);
 const learningServices=registerLearning(app,store,changed);
 const {approvals}=registerApprovals(app,store,changed);
 registerMissingScenes(app,store,changed,{root:options.secretsRoot??process.cwd(),cancel:id=>worker.cancel(id)});const nativeAuthority=registerNative(app,store,changed);const voiceService=registerVoice(app,store);registerDirector(app,store,changed,{readVoice:voiceService.read,ttsRoot:options.secretsRoot,authority:provider=>nativeAuthority.authority(provider),measureNarration:autoNarrationMeasurer(store,options.secretsRoot)});registerAutoProduction(app,store,changed,{secretsRoot:options.secretsRoot,cancelJob:id=>worker.cancel(id)});const speechService=registerSpeech(app,store,changed);registerTts(app,store,changed,options.secretsRoot);registerProductionAudio(app,store,changed);const operations=registerOperations(app,store,changed,{build});worker.operations=operations;operations.markWorkerHooksInstalled();
 app.get('/api/projects',async()=>store.projects());
 registerProjectCards(app,store);registerVideosFolder(app,store);
 app.get<{Params:{id:string}}>('/api/projects/:id/benchmarks',async req=>worker.measurements.list(uuid.parse(req.params.id)));
 app.get<{Params:{id:string}}>('/api/projects/:id/mode',async req=>{const mode=projectOperatingMode(store,uuid.parse(req.params.id));return {mode,gates:modeGates(mode)};});
 app.post<{Params:{id:string}}>('/api/projects/:id/mode',async req=>{const id=uuid.parse(req.params.id),body=z.object({mode:OperatingModeSchema,action:z.literal('SET_PROJECT_OPERATING_MODE')}).strict().parse(req.body);setProjectOperatingMode(store,id,body.mode);store.audit('PROJECT_MODE_SET',{projectId:id,mode:body.mode});changed();return {mode:body.mode,gates:modeGates(body.mode)};});
 app.post<{Params:{id:string}}>('/api/projects/:id/normalize',async req=>{const id=uuid.parse(req.params.id),body=z.object({sourceId:uuid}).strict().parse(req.body);if(!store.sources(id).some(s=>s.id===body.sourceId))throw new AppError('MISSING_SOURCE','Choose a source from this project.');const job=store.enqueue(id,'NORMALIZE_SOURCE',{sourceId:body.sourceId},`${id}:normalize:${body.sourceId}:v2`);changed();return {job};});
 app.get('/api/functions',async()=>operationRegistry());
 app.post('/api/system/shutdown',async(req,reply)=>{reply.send({status:'STOPPING'});setTimeout(()=>{if(options.onShutdown)options.onShutdown('shutdown request');else void app.close();},100);});
 app.post('/api/projects',async req=>{const project=store.createProject(req.body);changed();return project;});
 app.delete<{Params:{id:string}}>('/api/projects/:id',async req=>{store.deleteProject(uuid.parse(req.params.id));changed();return {deleted:true};});
 app.get<{Params:{id:string}}>('/api/projects/:id',async req=>{const id=uuid.parse(req.params.id);return {project:store.project(id),sources:store.sources(id),jobs:store.jobs(id).map(({payload,...job})=>job),versions:store.versions(id),evidence:store.evidence(id),analyses:store.analyses(id)};});
 /** Owner edits the project name or goal at any time (ADR-031); the next Director plan uses the new goal, existing versions keep theirs. */
 app.patch<{Params:{id:string}}>('/api/projects/:id',async req=>{const id=uuid.parse(req.params.id),body=projectInput.partial().refine(v=>v.title!==undefined||v.goal!==undefined,'Change the name or the goal.').parse(req.body);store.project(id);const project=store.updateProject(id,body);store.audit('PROJECT_DETAILS_UPDATED',{projectId:id,fields:Object.keys(body)});changed();return project;});
 app.post<{Params:{id:string}}>('/api/projects/:id/analyze',async req=>{const id=uuid.parse(req.params.id);const body=z.object({sourceId:uuid}).strict().parse(req.body);const source=store.sources(id).find(s=>s.id===body.sourceId);if(!source)throw new AppError('MISSING_SOURCE','Choose an imported source from this project.');await tools('evidence');const job=store.enqueue(id,'ANALYZE',{sourceId:source.id},`${id}:analyze:${source.sha256}:v1`);changed();return {job};});
 app.get('/api/fixtures/scenarios',async()=>scenarioCatalogue().map(s=>({id:s.id,label:s.label,purpose:s.purpose,durationUs:s.clips.reduce((total,c)=>total+c.scenes.reduce((sum,scene)=>sum+scene.durationUs,0),0),clips:s.clips.length,expectedRejection:s.clips.some(c=>c.expected==='REJECT')})));
 app.post('/api/fixtures/scenarios',async req=>{const body=z.object({scenarioId:scenarioSchema}).strict().parse(req.body),definition=scenarioDefinition(body.scenarioId);await tools('fixture');const project=store.createProject({title:'Synthetic sample · '+definition.label,goal:definition.purpose},'TEST_FIXTURE'),job=store.enqueue(project.id,'SCENARIO_FIXTURE',body,project.id+':scenario:'+body.scenarioId);changed();return {project,job};});
 app.post('/api/fixtures',async()=>{await tools('fixture');const project=store.createProject({title:'Studio test • synthetic footage',goal:'Verify local import, source timing, visual emphasis and draft rendering.'},'TEST_FIXTURE');const job=store.enqueue(project.id,'FIXTURE',{},`${project.id}:fixture`);changed();return {project,job};});
 let uploadActive=false;
 app.post<{Params:{id:string}}>('/api/projects/:id/import',async req=>{
  const id=uuid.parse(req.params.id);
  if(store.project(id).evidenceClass==='TEST_FIXTURE')throw new AppError('FIXTURE_IMPORT_DENIED','Create a separate owner-media project to import recordings.',403);
  await tools();
  const file=await req.file();if(!file)throw new AppError('FILE_REQUIRED','Choose a completed video file.');
  const ext=extname(file.filename).toLowerCase();
  if(!['.mp4','.mkv','.mov','.webm'].includes(ext)){file.file.resume();throw new AppError('UNSUPPORTED_FORMAT','Choose MP4, MKV, MOV or WebM.');}
  if(uploadActive){file.file.resume();throw new AppError('UPLOAD_BUSY','Finish the current recording upload before starting another.',409);}uploadActive=true;
  const path=join(store.root,'staging',`${randomUUID()}${ext}`);let bytes=0,accepted=false,writeBudget=0;
  try{
   const contentLength=Number(req.headers['content-length']),windowBytes=16*1024*1024;
   await operations.preflight({estimatedBytes:Number.isSafeInteger(contentLength)&&contentLength>0?Math.min(contentLength,8*1024**3):windowBytes});await contained(store.root,join(store.root,'staging'));
   const limit=new Transform({transform(chunk,encoding,callback){bytes+=chunk.length;if(bytes>8*1024**3){callback(new AppError('UPLOAD_TOO_LARGE','Maximum import size is 8 GB.',413));return;}writeBudget-=chunk.length;if(writeBudget>=0){callback(null,chunk);return;}void operations.preflight({estimatedBytes:windowBytes+chunk.length}).then(()=>{writeBudget=windowBytes;callback(null,chunk);},error=>callback(error instanceof Error?error:new AppError('UPLOAD_RESERVE_FAILED','Working space could not be checked.')));}});
   await pipeline(file.file,limit,createWriteStream(path,{flags:'wx'}));
   if(file.file.truncated)throw new AppError('UPLOAD_TOO_LARGE','The recording exceeds the upload limit.',413);
   const job=store.db.transaction(()=>{const value=store.enqueue(id,'IMPORT',{path,name:file.filename.slice(0,240),previousProjectState:store.project(id).state},`${id}:import:${randomUUID()}`);store.updateProject(id,{state:'INGESTING'});return value;})();
   accepted=true;changed();return {job};
  }catch(error){
   if(!accepted){try{await contained(join(store.root,'staging'),path);await rm(path);}catch(cleanup){if((cleanup as NodeJS.ErrnoException).code!=='ENOENT')store.audit('UPLOAD_CLEANUP_REQUIRED',{code:'STAGED_UPLOAD_RETAINED'});}}
   if(error instanceof AppError)throw error;
   throw new AppError('UPLOAD_INCOMPLETE','The recording upload was interrupted or malformed. Choose the completed file again.',400);
  }finally{uploadActive=false;}
 });
 app.post<{Params:{id:string}}>('/api/projects/:id/fixture-plan',async req=>{const id=uuid.parse(req.params.id),p=store.project(id);if(p.evidenceClass!=='TEST_FIXTURE')throw new AppError('FIXTURE_ONLY','Synthetic plans are only available in explicitly labelled fixture projects.',403);const source=store.sources(id)[0];if(!source)throw new AppError('SOURCE_REQUIRED','Wait for the fixture import to complete.');const body=z.object({style:z.enum(fixtureStyles).default('basic')}).strict().parse(req.body);const version=store.addVersion(id,fixturePlan(id,source,body.style,store.sources(id)));bindFixtureVersionTrust(store,id,version.id);store.updateProject(id,{state:'PROPOSAL_READY'});changed();return version;});
 app.post<{Params:{id:string}}>('/api/projects/:id/render',async req=>{const id=uuid.parse(req.params.id),p=store.project(id);const body=z.object({versionId:uuid}).strict().parse(req.body);const version=store.version(id,body.versionId);assertVersionTrustCurrent(store,id,version.id);approvals.require(id,version.id,'PLAN');store.audit(p.evidenceClass==='TEST_FIXTURE'?'TEST_ACTOR_RENDER':'OWNER_APPROVED_RENDER',{actorKind:p.evidenceClass==='TEST_FIXTURE'?'TEST':'OWNER',versionId:version.id,planHash:version.hash});const job=store.enqueue(id,'RENDER',{versionId:version.id},`${id}:render:${version.id}:${version.hash}`);changed();return {job};});
 app.post<{Params:{id:string}}>('/api/jobs/:id/cancel',async req=>{worker.cancel(uuid.parse(req.params.id));return {job:store.job(req.params.id)};});
 app.post<{Params:{id:string}}>('/api/jobs/:id/resume',async req=>{worker.resume(uuid.parse(req.params.id));return {job:store.job(req.params.id)};});
 app.get<{Params:{id:string}}>('/api/assets/:id',async(req,reply)=>{const a=store.asset(uuid.parse(req.params.id));const path=await contained(join(store.root,'assets'),a.path);const size=(await stat(path)).size;reply.type(a.mime).header('Accept-Ranges','bytes').header('Cache-Control','private, max-age=3600');const range=req.headers.range;if(range){const match=/^bytes=(\d*)-(\d*)$/.exec(range);if(!match||(!match[1]&&!match[2]))return reply.code(416).header('Content-Range',`bytes */${size}`).send();let start=match[1]?Number(match[1]):Math.max(0,size-Number(match[2]));let end=match[1]?(match[2]?Number(match[2]):size-1):size-1;if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=size||end<start)return reply.code(416).header('Content-Range',`bytes */${size}`).send();end=Math.min(end,size-1);return reply.code(206).header('Content-Range',`bytes ${start}-${end}/${size}`).header('Content-Length',end-start+1).send(createReadStream(path,{start,end}));}return reply.header('Content-Length',size).send(createReadStream(path));});
 app.get('/api/events',async(req,reply)=>{reply.hijack();reply.raw.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store',Connection:'keep-alive','X-Content-Type-Options':'nosniff'});reply.raw.write(': connected\n\n');subscribers.add(reply.raw);const interval=setInterval(()=>reply.raw.write(': keepalive\n\n'),15000);req.raw.on('close',()=>{clearInterval(interval);subscribers.delete(reply.raw);});});
 let providerCache:Awaited<ReturnType<typeof discoverProviders>>|null=null;let providerFlight:Promise<Awaited<ReturnType<typeof discoverProviders>>>|null=null;const getProviders=async(refresh=false)=>{if(providerCache&&!refresh)return providerCache;if(!providerFlight)providerFlight=discoverProviders({dataRoot:store.root}).then(value=>{providerCache=value;return value;}).finally(()=>{providerFlight=null;});return providerFlight;};
 const readiness=async()=>{
  let media='BLOCKED',detail='FFmpeg is not configured. Run setup.cmd again.';try{const native=await tools();media=native.capabilities?.fixture&&native.capabilities?.evidence?'TOOLS_VERIFIED':'PARTIAL';detail=`FFmpeg ${native.version}. Import ${native.capabilities?.ingest?'available':'unverified'}; local evidence ${native.capabilities?.evidence?'available':'unavailable'}. Each output still needs its own QA.`;}catch{/* Report unavailable tools without a success marker. */}
  const directorProof=await nativeAuthority.authority();const providers=await getProviders(),defaults=JSON.parse(await readFile(join(process.cwd(),'config','defaults.json'),'utf8')),brand=currentBrand(store),projects=store.projects().filter(p=>p.evidenceClass==='REAL_OWNER_MEDIA'),trust=new TrustStore(store),grants=projects.reduce((n,p)=>n+(['Codex','Claude','GLM'] as const).reduce((sum,provider)=>sum+trust.directorEvidence(p.id,provider).packages.length,0),0),music=projects.reduce((n,p)=>n+listApprovedMusic(store,p.id).length,0),youtube=learningServices.youtube.status();let voiceProfile='development',productionVoiceStatus='INACTIVE',voiceStatus='LOCKED',voiceDetail='Run the read-only account check, confirm rights and set a bounded monthly allowance.';try{const configured=speechService.eligibility();voiceProfile=configured.voice.profile;productionVoiceStatus=voiceProfile==='production'?'OWNER_ACTIVATED_PERMIT_REQUIRED':'INACTIVE';voiceStatus='CONFIGURED_PERMIT_REQUIRED';voiceDetail=`${voiceProfile==='production'?'Production':'Development'} voice ${configured.voice.name}; each exact approved segment still requires its credit permit.`;}catch(error){if(error instanceof AppError)voiceDetail=error.message;}
  return {build,items:[{id:'renderer',label:'Local renderer',status:media,detail},{id:'director',label:'Visual Director',status:directorProof?'LIVE_PROOF_CURRENT':'BLOCKED',detail:directorProof?'Current native isolation, image and schema observations match the installed executable. Each request still needs consent and fresh subscription checks.':nativeAuthority.state().detail},{id:'privacy',label:'Evidence privacy',status:grants?'EXPLICIT_GRANTS_RECORDED':'LOCAL_ONLY',detail:grants?`${grants} current named-provider grants recorded. Each send rechecks exact sanitized hashes and current privacy; a grant is not proof of delivery.`:'Raw recordings stay local. Review sanitized images in the project before granting a named provider access.'},{id:'voice',label:'Narration',status:voiceStatus,detail:voiceDetail},{id:'brand',label:'Brand assets',status:brand.status,detail:brand.status==='OWNER_APPROVED'?`Reviewed brand profile ${brand.id.slice(0,8)}; ${brand.enabled?'enabled for new versions':'presentation disabled'}.`:'Draft wordmark is provisional. Review brand presentation in Settings.'},{id:'music',label:'Licensed music',status:music?'RIGHTS_RECORDED':'NO_CLEARED_SELECTION',detail:music?`${music} project music selections have current rights records and measured audio. Export rechecks exact bytes and attribution.`:'Discover or import music in a project, record permission and measure the exact file before selecting it.'},{id:'analytics',label:'YouTube analytics',status:youtube.status,detail:youtube.detail}],providers,voice:{profile:voiceProfile,productionVoiceId:defaults.voice.production.voiceId,status:productionVoiceStatus}};
 };
 app.get('/api/readiness',readiness);
 app.post('/api/providers/probe',async()=>{await getProviders(true);return readiness();});
 app.get('/api/diagnostics',async()=>{
  // Diagnostics page: each job carries its project title, evidence class and latest measured timing so the page can group,
  // filter test fixtures and collapse repeats without extra requests.
  const projects=new Map(store.projects().map(p=>[p.id,p])),timing=new Map<string,{startedAt?:string;finishedAt?:string;wallTimeMs?:number}>();
  try{for(const row of store.db.prepare('SELECT job_id,json FROM job_measurements ORDER BY attempt').all() as Array<{job_id:string;json:string}>){const m=JSON.parse(row.json);timing.set(row.job_id,{startedAt:m.startedAt,finishedAt:m.finishedAt,wallTimeMs:m.wallTimeMs});}}catch{/* Timing is optional. */}
  return {jobs:store.jobs().map(({payload,...job})=>({...job,projectTitle:projects.get(job.projectId)?.title??null,evidenceClass:projects.get(job.projectId)?.evidenceClass??null,...timing.get(job.id)})),storage:{bytes:await diskUsage(store.root)},dataRoot:store.root,build,checks:(await readiness()).items};});
 const webRoot=options.webRoot??join(process.cwd(),'dist','web');try{await access(join(webRoot,'index.html'));await app.register(fastifyStatic,{root:webRoot,index:'index.html',dotfiles:'deny'});}catch{app.get('/',async(req,reply)=>reply.type('text/plain').send('Build the application with npm run build, then restart.'));}
 app.addHook('preClose',async()=>{for(const client of subscribers)client.end();await worker.stop();});
 app.addHook('onClose',async()=>{closed=true;if(videosTimer)clearTimeout(videosTimer);store.close();await release();});
 if(options.worker!==false)app.addHook('onListen',async()=>{await recoverImportAttempts(store);await recoverScenarioFixtures(store);await recoverAnalysisAttempts(store);await recoverReviewedEvidence(store);await recoverProductionAudio(store);await recoverAudioWork(store);await recoverQaAttempts(store);await new DeliveryService(store).reconcileExports();worker.start();});return {app,store,worker};
}






