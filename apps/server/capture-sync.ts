import type { FastifyInstance } from 'fastify';
import { createHash,randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Store,now } from '../../packages/core/store.js';
import { AppError } from '../../packages/core/contracts.js';
import { ensureVisualAnalysis,run,tools } from '../../packages/core/media.js';
import { CaptureEventSchema,ClockSampleSchema,type CaptureEvent,type ClockSample } from '../../packages/capture/contracts.js';
import { ObsBridge,type ObsAction,type ObsSocket } from '../../packages/capture/obs.js';
import { buildEventEvidence,describeEvidence,detectMarkers,followUpWindows,markerSearchWindows,obsEstimator,solveSync,type EventEvidence,type MarkerObservation,type ObsObservation,type SyncResult } from '../../packages/capture/sync.js';
import { DETAIL_CHANGE_FRACTION,detailChangeFraction,firstTargetChangeUs } from '../../packages/ingest/visual-analysis.js';
import type { RequestContext } from '../../packages/director/schemas.js';

/**
 * Joins a recorder session to a finished recording: visible markers -> time/space maps -> per-event evidence.
 * A synchronized click is evidence that a click happened at that frame, never that its action succeeded.
 */
export type CaptureSyncRecord={id:string;sessionId:string;projectId:string;sourceId:string;sourceSha256:string;createdAt:string;lastSequence:number;result:SyncResult;evidence:EventEvidence[]};
const uuid=z.string().uuid(),MAX_OBSERVATIONS=128;

export function migrateCaptureSync(store:Store){
 store.db.transaction(()=>{
  if(store.db.prepare('SELECT version FROM schema_migrations WHERE version=31').get())return;
  store.db.exec(`CREATE TABLE IF NOT EXISTS capture_sync(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES capture_sessions(id),project_id TEXT NOT NULL REFERENCES projects(id),source_id TEXT NOT NULL,created_at TEXT NOT NULL,json TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS capture_sync_project ON capture_sync(project_id,created_at);`);
  store.db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(31,?)').run(now());
 })();
}

type SessionJson={state?:string;clockSamples?:unknown[];obsObservations?:ObsObservation[];lastSequence?:number;[key:string]:unknown};
function session(store:Store,sessionId:string,projectId?:string){
 const row=store.db.prepare('SELECT project_id,json FROM capture_sessions WHERE id=?').get(sessionId) as {project_id:string;json:string}|undefined;
 if(!row||(projectId&&row.project_id!==projectId))throw new AppError('NOT_FOUND','Capture session not found in this project.',404);
 return {projectId:row.project_id,json:JSON.parse(row.json) as SessionJson};
}
function updateSession(store:Store,sessionId:string,change:(json:SessionJson)=>SessionJson){
 store.db.transaction(()=>{const current=session(store,sessionId);store.db.prepare('UPDATE capture_sessions SET json=? WHERE id=?').run(JSON.stringify(change(current.json)),sessionId);})();
}
function sessionEvents(store:Store,sessionId:string):CaptureEvent[]{
 const rows=store.db.prepare('SELECT json FROM capture_events WHERE session_id=? ORDER BY sequence').all(sessionId) as {json:string}[];
 const events=rows.map(r=>CaptureEventSchema.safeParse(JSON.parse(r.json)));
 if(events.some(e=>!e.success))throw new AppError('CAPTURE_FORMAT','This session was recorded with an older recorder format that has no session clock or marker codes. Record a new session with the current extension.',409);
 return events.map(e=>e.data!);
}
const samplesOf=(json:SessionJson):ClockSample[]=>(json.clockSamples??[]).flatMap(s=>{const p=ClockSampleSchema.safeParse(s);return p.success?[p.data]:[];});

async function sourceTiming(store:Store,projectId:string,sourceId:string,signal?:AbortSignal){
 const source=store.sources(projectId).find(s=>s.id===sourceId);if(!source)throw new AppError('NOT_FOUND','Source not found in this project.',404);
 const path=store.asset(sourceId).path,t=await tools();
 const probe=JSON.parse((await run(t.ffprobe,['-v','error','-select_streams','v:0','-show_entries','stream=start_time,avg_frame_rate,r_frame_rate','-of','json',path],{signal})).stdout).streams?.[0]??{};
 const rate=(value:unknown)=>{const [n,d]=String(value??'').split('/').map(Number);return n>0&&d>0?n/d:0;};const fps=rate(probe.avg_frame_rate)||rate(probe.r_frame_rate)||30;
 // Source time zero is the first decoded video frame (native inventory when analysed), matching the rest of the pipeline.
 const analysed=store.analyses(projectId).find(a=>a.sourceId===sourceId&&a.manifest.source.sha256===source.sha256)?.manifest.source as {startTimeUs?:number}|undefined;
 const firstPtsUs=Number.isFinite(analysed?.startTimeUs)?analysed!.startTimeUs!:Math.max(0,Math.round(Number(probe.start_time??0)*1e6));
 return {source,path,ffmpeg:t.ffmpeg,firstPtsUs,frameIntervalUs:Math.round(1e6/fps)};
}

export async function executeCaptureSync(store:Store,projectId:string,sessionId:string,sourceId:string,signal?:AbortSignal,stage?:(s:string)=>void){
 const project=store.project(projectId),{json}=session(store,sessionId,projectId),events=sessionEvents(store,sessionId);
 if(!events.length)throw new AppError('CAPTURE_EMPTY','This capture session has no events to synchronize.',409);
 const clockSamples=samplesOf(json),obs=json.obsObservations??[],fixture=project.evidenceClass==='TEST_FIXTURE';
 const timing=await sourceTiming(store,projectId,sourceId,signal),{source}=timing;
 const media={ffmpeg:timing.ffmpeg,path:timing.path,firstPtsUs:timing.firstPtsUs,sourceWidth:source.width,sourceHeight:source.height,durationUs:source.durationUs,signal};
 stage?.('Searching the recording for calibration markers');
 const windows=markerSearchWindows(events,source.durationUs,obsEstimator(clockSamples,obs));
 const first=await detectMarkers({...media,windows});let observations:MarkerObservation[]=first.observations,scan={windows:first.windows,scannedUs:first.scannedUs,decodedFrames:first.decodedFrames};
 const more=followUpWindows(events,observations,source.durationUs,first.windows);
 if(more.length){stage?.('Looking for the remaining markers');const second=await detectMarkers({...media,windows:more});observations=[...observations,...second.observations.filter(o=>!observations.some(x=>x.code===o.code&&x.position===o.position))];scan={windows:[...scan.windows,...second.windows],scannedUs:scan.scannedUs+second.scannedUs,decodedFrames:scan.decodedFrames+second.decodedFrames};}
 stage?.('Solving the time and position mapping');
 const result=solveSync({sessionId,sourceId,events,clockSamples,obs,durationUs:source.durationUs,sourceWidth:source.width,sourceHeight:source.height,frameIntervalUs:timing.frameIntervalUs,observations,scan,provenance:fixture?'TEST_FIXTURE':'VERIFIED_MEDIA_MARKERS'});
 stage?.('Checking what changed after each click');
 try{await ensureVisualAnalysis(store,projectId,signal);}catch{/* Outcome checks are reported as NOT_CHECKED. */}
 const visual=store.visualAnalysis(source.sha256);
 const outcomeProbe=visual?(rect:{x:number;y:number;w:number;h:number}|null,fromUs:number,toUs:number)=>{const t=firstTargetChangeUs(visual,rect??visual.content,fromUs,toUs);if(t!==null)return t;return rect&&detailChangeFraction(visual,rect,fromUs,toUs)>=DETAIL_CHANGE_FRACTION?toUs:null;}:undefined;
 const evidence=buildEventEvidence({result,events,clockSamples,obs,durationUs:source.durationUs,sourceWidth:source.width,sourceHeight:source.height,outcomeProbe,allowFixture:fixture});
 const record:CaptureSyncRecord={id:randomUUID(),sessionId,projectId,sourceId,sourceSha256:source.sha256,createdAt:now(),lastSequence:events.at(-1)!.sequence,result,evidence};
 store.db.transaction(()=>{
  store.db.prepare('INSERT INTO capture_sync(id,session_id,project_id,source_id,created_at,json) VALUES(?,?,?,?,?,?)').run(record.id,sessionId,projectId,sourceId,record.createdAt,JSON.stringify(record));
  const current=session(store,sessionId).json;store.db.prepare('UPDATE capture_sessions SET json=? WHERE id=?').run(JSON.stringify({...current,syncStatus:result.status,sourceId,syncId:record.id,syncedThrough:record.lastSequence}),sessionId);
 })();
 store.audit('CAPTURE_SYNC_COMPLETE',{projectId,sessionId,sourceId,syncId:record.id,status:result.status,markersFound:result.markers.filter(m=>m.found).length,markers:result.markers.length,evidenceClass:project.evidenceClass});
 return record;
}

export function captureSyncs(store:Store,projectId:string):CaptureSyncRecord[]{
 return (store.db.prepare('SELECT json FROM capture_sync WHERE project_id=? ORDER BY created_at DESC,rowid DESC').all(projectId) as {json:string}[]).map(r=>JSON.parse(r.json));
}
/** Latest record per session/source whose source bytes are unchanged. */
function currentSyncs(store:Store,projectId:string,sources:{id:string;sha256:string}[]){
 const seen=new Set<string>();return captureSyncs(store,projectId).filter(r=>{const k=`${r.sessionId}:${r.sourceId}`;if(seen.has(k))return false;seen.add(k);return sources.some(s=>s.id===r.sourceId&&s.sha256===r.sourceSha256);});
}
const stableUuid=(value:string)=>{const h=createHash('sha256').update(value).digest('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;};

/** CAPTURE_EVENT evidence for the Director: text only, sanitized at capture, located in source time. */
export function captureDirectorEvidence(store:Store,projectId:string,sources:{id:string;sha256:string;durationUs:number;width:number;height:number}[],limit:number):RequestContext['evidence']{
 if(limit<=0)return [];
 const useful=new Set(['click','route','state','visibility']),out:RequestContext['evidence']=[];
 for(const record of currentSyncs(store,projectId,sources)){
  const source=sources.find(s=>s.id===record.sourceId)!;
  for(const e of record.evidence){
   if(!useful.has(e.kind)||e.videoUs===null||e.videoUs>=source.durationUs||!['SYNCHRONIZED','APPROXIMATE','ESTIMATED'].includes(e.confidence))continue;
   const endUs=Math.min(source.durationUs,Math.max(e.videoUs+1,e.outcome.verifyWindowUs?.endUs??0));
   const rect=e.rect?.space==='SOURCE_PIXELS'?{x:Math.max(0,Math.min(1,e.rect.x/source.width)),y:Math.max(0,Math.min(1,e.rect.y/source.height)),w:Math.max(0.001,Math.min(1,e.rect.width/source.width)),h:Math.max(0.001,Math.min(1,e.rect.height/source.height))}:null;
   const summary=`Recorder event (${record.result.provenance==='TEST_FIXTURE'?'test fixture':'owner capture'}): ${describeEvidence(e)}`;
   out.push({id:stableUuid(`${record.id}:${e.sequence}`),sourceId:source.id,sourceSha256:source.sha256,artifactSha256:createHash('sha256').update(JSON.stringify({syncId:record.id,event:e})).digest('hex'),kind:'CAPTURE_EVENT',startUs:e.videoUs,endUs,rect,summary,readable:false,inspectionRecordId:null,privacyApprovalId:null,egressApprovalId:null});
  }
 }
 return out.sort((a,b)=>a.startUs-b.startUs).slice(0,limit);
}

/** OBS WebSocket bridge owned by the controller. Observations are timed on the same clock as /capture/v1/clock. */
class ObsController{
 bridge:ObsBridge;linked:string|null=null;#approved=new Set<string>();
 constructor(private store:Store,private controllerClockId:string,socketFactory?:(url:string)=>ObsSocket){
  this.bridge=new ObsBridge({socketFactory,authorizeControl:({sessionId,action})=>this.#approved.delete(`${sessionId}:${action}`),onObservation:event=>{if(event.kind==='RECORD_STATE')this.#record({state:event.state,controllerClockId,observedControllerUs:event.observedControllerUs,basis:'OBS_EVENT'});else this.#record({state:'CALIBRATION_INVALIDATED',controllerClockId,observedControllerUs:event.observedControllerUs,basis:'OBS_EVENT'});}});
 }
 #record(observation:ObsObservation,sessionId=this.linked){if(!sessionId)return;try{updateSession(this.store,sessionId,json=>({...json,obsObservations:[...(json.obsObservations??[]),observation].slice(-MAX_OBSERVATIONS)}));}catch{/* A removed session receives nothing. */}}
 /** OBS already recording when linked: its reported duration dates the start on the controller clock. */
 async snapshot(){
  if(this.bridge.connectionStatus!=='CONNECTED')return null;const status=await this.bridge.getRecordStatus();
  if(this.linked&&status.active&&!status.paused)this.#record({state:'OBS_WEBSOCKET_OUTPUT_STARTED',controllerClockId:this.controllerClockId,observedControllerUs:Math.round((status.sentControllerUs+status.receivedControllerUs)/2)-status.durationUs,basis:'RECORD_STATUS_DURATION'});
  return status;
 }
 async control(action:ObsAction,sessionId:string){const key=`${sessionId}:${action}`;this.#approved.add(key);try{return await this.bridge.control(action,sessionId);}finally{this.#approved.delete(key);}}
}

export function registerCaptureSync(app:FastifyInstance,store:Store,controllerClockId:string,obsSocketFactory?:(url:string)=>ObsSocket){
 migrateCaptureSync(store);
 const obs=new ObsController(store,controllerClockId,obsSocketFactory);app.addHook('onClose',async()=>obs.bridge.disconnect());
 const view=(status:Awaited<ReturnType<ObsController['snapshot']>>=null)=>({connectionStatus:obs.bridge.connectionStatus,linkedSessionId:obs.linked,recording:status?{active:status.active,paused:status.paused,timecode:status.timecode,obsVersion:status.obsVersion,webSocketVersion:status.webSocketVersion}:null,mediaSync:'UNVERIFIED' as const});
 const linkable=(sessionId:string)=>{const {json}=session(store,sessionId);if(json.state==='REVOKED')throw new AppError('SESSION_REVOKED','This capture session was revoked.',409);};
 app.get('/api/capture/obs',async()=>{let status=null;try{if(obs.bridge.connectionStatus==='CONNECTED')status=await obs.bridge.getRecordStatus();}catch{/* Reported as disconnected fields only. */}return view(status);});
 app.post('/api/capture/obs/connect',{bodyLimit:8192},async req=>{
  const body=z.object({endpoint:z.string().max(200),password:z.string().min(1).max(4096)}).strict().parse(req.body);
  try{await obs.bridge.connect(body.endpoint,body.password);}catch{throw new AppError('OBS_CONNECT_FAILED','Could not connect to OBS. Check that OBS is open, its WebSocket server is enabled on 127.0.0.1 with authentication, and the password is correct.',409);}
  return view(await obs.snapshot());
 });
 app.post('/api/capture/obs/disconnect',async()=>{obs.bridge.disconnect();return view();});
 app.post('/api/capture/obs/link',async req=>{const body=z.object({sessionId:uuid.nullable()}).strict().parse(req.body);if(body.sessionId)linkable(body.sessionId);obs.linked=body.sessionId;return view(await obs.snapshot().catch(()=>null));});
 app.post('/api/capture/obs/record',async req=>{
  const body=z.object({sessionId:uuid,action:z.enum(['START','STOP','PAUSE','RESUME'])}).strict().parse(req.body);linkable(body.sessionId);
  if(obs.linked!==body.sessionId)throw new AppError('OBS_NOT_LINKED','Link this capture session to OBS before controlling the recording.',409);
  try{return view(await obs.control(body.action,body.sessionId));}catch(error){throw new AppError('OBS_CONTROL_FAILED',error instanceof Error?error.message:'OBS did not accept the recording control.',409);}
 });
 app.post<{Params:{id:string;sessionId:string}}>('/api/projects/:id/capture/:sessionId/sync',async req=>{
  const projectId=uuid.parse(req.params.id),sessionId=uuid.parse(req.params.sessionId),{sourceId}=z.object({sourceId:uuid}).strict().parse(req.body);
  const {json}=session(store,sessionId,projectId);const events=sessionEvents(store,sessionId);if(!events.length)throw new AppError('CAPTURE_EMPTY','This capture session has no events yet.',409);
  const source=store.sources(projectId).find(s=>s.id===sourceId);if(!source)throw new AppError('NOT_FOUND','Source not found in this project.',404);
  const key=`${projectId}:capture-sync:${sessionId}:${sourceId}:${source.sha256}:${events.at(-1)!.sequence}:${(json.obsObservations??[]).length}:${(json.clockSamples??[]).length}:v1`;
  return {job:store.enqueue(projectId,'CAPTURE_SYNC',{sessionId,sourceId},key)};
 });
 app.get<{Params:{id:string}}>('/api/projects/:id/capture/syncs',async req=>{const projectId=uuid.parse(req.params.id);store.project(projectId);return captureSyncs(store,projectId).slice(0,20);});
}
