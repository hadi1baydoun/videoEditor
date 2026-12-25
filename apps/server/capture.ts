import type { FastifyInstance,FastifyRequest,FastifyReply } from 'fastify';
import { randomBytes,randomUUID,createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { Store,now } from '../../packages/core/store.js';
import { AppError } from '../../packages/core/contracts.js';
import { CaptureBatchSchema,PairRequestSchema,CaptureSidecarSchema,MAX_SIDECAR_EVENTS,type ClockSample } from '../../packages/capture/contracts.js';
import { registerCaptureSync } from './capture-sync.js';
import type { ObsSocket } from '../../packages/capture/obs.js';

export const CAPTURE_LIMITS=Object.freeze({sessionEvents:MAX_SIDECAR_EVENTS,totalEvents:100_000,sessionBatches:2_000,totalBatches:20_000,sessions:1_000,activeTokens:64,pendingCodes:5,gapDetails:128});
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const extensionIdSchema=z.string().regex(/^[a-p]{32}$/),uuid=z.string().uuid();
type Association={sessionId:string;extensionId:string;projectId:string;expires:number};
type CaptureState={id:string;createdAt:string;state:string;extensionId?:string;scopeOrigin?:string;lastSequence:number;droppedEvents:number;syncStatus:string;clockSamples?:ClockSample[];gaps?:Array<{after:number;before:number}>;gapCount?:number;gapDetailsTruncated?:boolean;missingSequences?:number;deliveryStatus?:string;storageLimit?:string;revokedAt?:string};
type SessionRow={project_id:string;json:string};

/** Additive migration 2 adopts pre-migration capture tables without changing accepted data. */
export function migrateCapture(store:Store){
 store.db.transaction(()=>{
  if(!store.db.prepare('SELECT version FROM schema_migrations WHERE version=1').get())throw new Error('Capture migration requires base migration 1.');
  if(store.db.prepare('SELECT version FROM schema_migrations WHERE version=2').get())return;
  store.db.exec(`CREATE TABLE IF NOT EXISTS capture_sessions(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),json TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS capture_events(session_id TEXT NOT NULL REFERENCES capture_sessions(id),sequence INTEGER NOT NULL,json TEXT NOT NULL,PRIMARY KEY(session_id,sequence));
   CREATE TABLE IF NOT EXISTS capture_batches(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES capture_sessions(id),hash TEXT NOT NULL,ack TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS capture_sessions_project ON capture_sessions(project_id);
   CREATE INDEX IF NOT EXISTS capture_batches_session ON capture_batches(session_id);`);
  store.db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(2,?)').run(now());
 })();
}

export function registerCapture(app:FastifyInstance,store:Store,obsSocketFactory?:(url:string)=>ObsSocket){
 migrateCapture(store);
 const clockId=randomUUID(),codes=new Map<string,Association>(),tokens=new Map<string,Association>();
 registerCaptureSync(app,store,clockId,obsSocketFactory);
 const attempts=new Map<string,{count:number;expires:number}>();
 const row=(id:string)=>store.db.prepare('SELECT project_id,json FROM capture_sessions WHERE id=?').get(id) as SessionRow|undefined;
 const count=(table:'capture_sessions'|'capture_events'|'capture_batches',sessionId?:string)=>Number((sessionId?store.db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE session_id=?`).get(sessionId):store.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get())?.count??0);
 const sweep=()=>{const time=Date.now();for(const values of [codes,tokens,attempts])for(const [key,value]of values)if(value.expires<=time)values.delete(key);};
 const cors=(reply:FastifyReply,origin:string)=>reply.header('Access-Control-Allow-Origin',origin).header('Vary','Origin').header('Cache-Control','no-store');
 const allowedAssociation=(sessionId:string,projectId:string,extensionId:string)=>{
  const existing=row(sessionId);if(!existing)return;
  const state=JSON.parse(existing.json) as CaptureState;
  if(state.state==='REVOKED'||state.revokedAt)throw new AppError('SESSION_REVOKED','This capture session was revoked. Start a new session to pair again.',409);
  if(existing.project_id!==projectId||state.extensionId!==extensionId)throw new AppError('SESSION_CONFLICT','This capture ID belongs to another association or an imported sidecar. Start a new session.',409);
 };
 const authorize=(req:FastifyRequest,reply:FastifyReply)=>{
  sweep();const auth=req.headers.authorization;const token=typeof auth==='string'&&/^Bearer [a-f0-9]{64}$/.test(auth)?auth.slice(7):'';const session=token?tokens.get(digest(token)):undefined;
  if(!session||req.headers.origin!==`chrome-extension://${session.extensionId}`)throw new AppError('CAPTURE_UNAUTHORIZED','Pair this extension session from the local application.',401);
  const existing=row(session.sessionId);if(!existing)throw new AppError('CAPTURE_UNAUTHORIZED','The paired capture session is unavailable.',401);const state=JSON.parse(existing.json) as CaptureState;
  if(state.state==='REVOKED'||state.revokedAt||state.extensionId!==session.extensionId||existing.project_id!==session.projectId)throw new AppError('CAPTURE_UNAUTHORIZED','The capture association is no longer authorized.',401);
  cors(reply,`chrome-extension://${session.extensionId}`);return session;
 };
 const revoke=(sessionId:string)=>{
  const existing=row(sessionId);if(!existing)throw new AppError('NOT_FOUND','Capture session not found.',404);
  const state=JSON.parse(existing.json) as CaptureState;store.db.prepare('UPDATE capture_sessions SET json=? WHERE id=?').run(JSON.stringify({...state,state:'REVOKED',revokedAt:state.revokedAt??now()}),sessionId);
  for(const values of [tokens,codes])for(const [key,value]of values)if(value.sessionId===sessionId)values.delete(key);
 };
 const storageError=(sessionId:string,limit:string):never=>{
  const existing=row(sessionId);if(existing){const state=JSON.parse(existing.json);store.db.prepare('UPDATE capture_sessions SET json=? WHERE id=?').run(JSON.stringify({...state,deliveryStatus:'LIMIT_REACHED',storageLimit:limit}),sessionId);}
  throw new AppError('CAPTURE_STORAGE_LIMIT',`Capture ${limit} limit reached. Existing data is preserved; this batch was not accepted. Save the browser sidecar and review local storage.`,409);
 };
 const hasEnrolledOrigin=(origin:string)=>{
  const id=origin.slice('chrome-extension://'.length);return [...codes.values(),...tokens.values()].some(value=>value.extensionId===id);
 };

 app.post('/api/capture/pairing',async req=>{
  const body=z.object({projectId:uuid,sessionId:uuid,extensionId:extensionIdSchema}).strict().parse(req.body);store.project(body.projectId);sweep();allowedAssociation(body.sessionId,body.projectId,body.extensionId);
  if(!row(body.sessionId)&&count('capture_sessions')>=CAPTURE_LIMITS.sessions)throw new AppError('CAPTURE_STORAGE_LIMIT','Capture session limit reached. Review local storage before starting another session.',409);
  for(const [code,value]of codes)if(value.sessionId===body.sessionId)codes.delete(code);
  if(codes.size>=CAPTURE_LIMITS.pendingCodes)throw new AppError('PAIR_LIMIT','Use or wait for an existing pairing code to expire.',429);
  const code=randomBytes(6).toString('hex').toUpperCase(),expires=Date.now()+120_000;codes.set(code,{...body,expires});return {code,expiresAt:new Date(expires).toISOString()};
 });
 app.options('/capture/v1/*',async(req,reply)=>{
  sweep();const origin=req.headers.origin,path=req.url.split('?')[0];const methods:Record<string,string>={'/capture/v1/pair':'POST','/capture/v1/events':'POST','/capture/v1/clock':'GET','/capture/v1/revoke':'POST'};
  if(!origin||!/^chrome-extension:\/\/[a-p]{32}$/.test(origin)||!hasEnrolledOrigin(origin))throw new AppError('CAPTURE_ORIGIN','An explicitly enrolled extension origin is required.',403);
  const requestedHeaders=String(req.headers['access-control-request-headers']??'').toLowerCase().split(',').map(s=>s.trim()).filter(Boolean);
  if(!methods[path]||req.headers['access-control-request-method']!==methods[path]||requestedHeaders.some(h=>!['content-type','authorization'].includes(h)))throw new AppError('CAPTURE_PREFLIGHT','Unsupported capture preflight request.',403);
  cors(reply,origin).header('Access-Control-Allow-Methods',methods[path]).header('Access-Control-Allow-Headers','Content-Type,Authorization').header('Access-Control-Max-Age','60');return reply.code(204).send();
 });
 app.post('/capture/v1/pair',{bodyLimit:4096},async(req,reply)=>{
  sweep();const body=PairRequestSchema.parse(req.body),origin=req.headers.origin;
  if(origin!==`chrome-extension://${body.extensionId}`||!hasEnrolledOrigin(origin))throw new AppError('PAIRING_REJECTED','Pairing code, session or extension does not match.',403);
  const attempt=attempts.get(origin)??{count:0,expires:Date.now()+120_000};if(attempt.count>=10)throw new AppError('PAIR_RATE_LIMIT','Too many pairing attempts. Wait for the code window to expire.',429);attempt.count++;attempts.set(origin,attempt);
  const pending=codes.get(body.code);if(!pending||pending.sessionId!==body.sessionId||pending.extensionId!==body.extensionId)throw new AppError('PAIRING_REJECTED','Pairing code, session or extension does not match.',403);
  allowedAssociation(body.sessionId,pending.projectId,body.extensionId);
  if(!row(body.sessionId)&&count('capture_sessions')>=CAPTURE_LIMITS.sessions)throw new AppError('CAPTURE_STORAGE_LIMIT','Capture session limit reached. Existing data is preserved.',409);
  const previous=[...tokens.entries()].filter(([,value])=>value.sessionId===body.sessionId);
  if(tokens.size-previous.length>=CAPTURE_LIMITS.activeTokens)throw new AppError('PAIR_LIMIT','Too many active capture sessions. Revoke an unused session.',429);
  const token=randomBytes(32).toString('hex'),expires=Date.now()+8*3600_000;
  store.db.prepare('INSERT OR IGNORE INTO capture_sessions(id,project_id,json) VALUES(?,?,?)').run(body.sessionId,pending.projectId,JSON.stringify({schemaVersion:'1.0',id:body.sessionId,createdAt:now(),provenance:'BROWSER_EXTENSION',state:'PAIRED',extensionId:body.extensionId,syncStatus:'UNVERIFIED',lastSequence:0,droppedEvents:0,gaps:[],gapCount:0,missingSequences:0}));
  for(const [key]of previous)tokens.delete(key);codes.delete(body.code);attempts.delete(origin);tokens.set(digest(token),{...pending,expires});cors(reply,origin);return {sessionId:body.sessionId,token,expiresAt:new Date(expires).toISOString()};
 });
 app.post('/capture/v1/events',{bodyLimit:128*1024},async(req,reply)=>{
  const session=authorize(req,reply),batch=CaptureBatchSchema.parse(req.body);if(batch.sessionId!==session.sessionId)throw new AppError('SESSION_MISMATCH','Capture session does not match the paired token.',403);
  const hash=digest(JSON.stringify(batch));const prior=store.db.prepare('SELECT session_id,hash,ack FROM capture_batches WHERE id=?').get(batch.batchId) as {session_id:string;hash:string;ack:string}|undefined;
  if(prior){if(prior.session_id!==session.sessionId||prior.hash!==hash)throw new AppError('BATCH_CONFLICT','A batch ID cannot be reused with different contents or a different session.',409);return JSON.parse(prior.ack);}
  const existingState=JSON.parse(row(session.sessionId)!.json) as CaptureState;
  if(batch.events.length&&(batch.events.at(-1)!.sequence<existingState.lastSequence))throw new AppError('BATCH_STALE','This batch ends behind the acknowledged sequence. Reconcile the session instead of overwriting history.',409);
  if(existingState.state==='STOPPED'&&batch.sessionState!=='STOPPED')throw new AppError('SESSION_STOPPED','A stopped session cannot resume. Start a new capture session.',409);
  const additional=batch.events.filter(event=>!store.db.prepare('SELECT sequence FROM capture_events WHERE session_id=? AND sequence=?').get(session.sessionId,event.sequence)).length;
  if(count('capture_events',session.sessionId)+additional>CAPTURE_LIMITS.sessionEvents)storageError(session.sessionId,'per-session event');
  if(count('capture_events')+additional>CAPTURE_LIMITS.totalEvents)storageError(session.sessionId,'total event');
  if(count('capture_batches',session.sessionId)>=CAPTURE_LIMITS.sessionBatches)storageError(session.sessionId,'per-session batch');
  if(count('capture_batches')>=CAPTURE_LIMITS.totalBatches)storageError(session.sessionId,'total batch');
  return store.db.transaction(()=>{
   const state=JSON.parse(row(session.sessionId)!.json) as CaptureState;state.gaps??=[];state.gapCount??=state.gaps.length;state.missingSequences??=state.gaps.reduce((sum,gap)=>sum+gap.before-gap.after-1,0);
   if(state.gaps.length>CAPTURE_LIMITS.gapDetails){state.gaps=state.gaps.slice(-CAPTURE_LIMITS.gapDetails);state.gapDetailsTruncated=true;}
   for(const event of batch.events){
    const existing=store.db.prepare('SELECT json FROM capture_events WHERE session_id=? AND sequence=?').get(session.sessionId,event.sequence) as {json:string}|undefined;const json=JSON.stringify(event);
    if(existing){if(existing.json!==json)throw new AppError('SEQUENCE_CONFLICT','An event sequence cannot be overwritten.',409);continue;}
    if(event.sequence<=state.lastSequence)throw new AppError('SEQUENCE_STALE','Out-of-order events cannot be inserted behind the acknowledged sequence.',409);
    if(event.kind==='route'){if(state.scopeOrigin&&event.origin!==state.scopeOrigin)throw new AppError('CAPTURE_SCOPE','A route changed the approved session origin.',409);state.scopeOrigin=event.origin;}
    if(event.sequence>state.lastSequence+1){state.gaps.push({after:state.lastSequence,before:event.sequence});state.gapCount++;state.missingSequences+=event.sequence-state.lastSequence-1;if(state.gaps.length>CAPTURE_LIMITS.gapDetails){state.gaps.shift();state.gapDetailsTruncated=true;}}
    store.db.prepare('INSERT INTO capture_events(session_id,sequence,json) VALUES(?,?,?)').run(session.sessionId,event.sequence,json);state.lastSequence=event.sequence;
   }
   // Page/controller clock samples feed the OBS estimate; bounded and deduplicated.
   if(batch.clockSamples.length){const known=new Set((state.clockSamples??[]).map(sample=>JSON.stringify(sample)));state.clockSamples=[...(state.clockSamples??[]),...batch.clockSamples.filter(sample=>!known.has(JSON.stringify(sample)))].slice(-64);}
   state.state=batch.sessionState;state.droppedEvents=Math.max(state.droppedEvents,batch.droppedEvents);if(additional)state.syncStatus='UNVERIFIED';state.deliveryStatus='ACCEPTED';delete state.storageLimit;
   store.db.prepare('UPDATE capture_sessions SET json=? WHERE id=?').run(JSON.stringify(state),session.sessionId);
   const ack={sessionId:session.sessionId,batchId:batch.batchId,acceptedThrough:state.lastSequence};store.db.prepare('INSERT INTO capture_batches(id,session_id,hash,ack) VALUES(?,?,?,?)').run(batch.batchId,session.sessionId,hash,JSON.stringify(ack));return ack;
  })();
 });
 app.get('/capture/v1/clock',async(req,reply)=>{const session=authorize(req,reply);return {sessionId:session.sessionId,controllerClockId:clockId,controllerUs:Math.round(performance.now()*1000)};});
 app.post('/capture/v1/revoke',async(req,reply)=>{const session=authorize(req,reply);const body=z.object({sessionId:uuid}).strict().parse(req.body);if(body.sessionId!==session.sessionId)throw new AppError('SESSION_MISMATCH','Revocation must identify this paired session.',403);revoke(session.sessionId);return {revoked:true};});
 app.get('/api/capture/sessions',async()=>store.db.prepare('SELECT id,project_id,json FROM capture_sessions ORDER BY rowid DESC').all().map(r=>{const data=r as {id:string;project_id:string;json:string};return {...JSON.parse(data.json),projectId:data.project_id};}));
 app.post<{Params:{id:string}}>('/api/capture/sessions/:id/revoke',async req=>{revoke(uuid.parse(req.params.id));return {revoked:true};});
 app.post<{Params:{id:string}}>('/api/projects/:id/sidecar',{bodyLimit:4*1024*1024},async req=>{
  const id=uuid.parse(req.params.id);store.project(id);const sidecar=CaptureSidecarSchema.parse(req.body);
  if(row(sidecar.session.id))throw new AppError('SESSION_EXISTS','This capture ID already belongs to a paired, imported or revoked session.',409);
  if(count('capture_sessions')>=CAPTURE_LIMITS.sessions||count('capture_events')+sidecar.events.length>CAPTURE_LIMITS.totalEvents)throw new AppError('CAPTURE_STORAGE_LIMIT','Capture storage limit reached. No sidecar events were imported; preserve the source sidecar.',409);
  store.db.transaction(()=>{store.db.prepare('INSERT INTO capture_sessions(id,project_id,json) VALUES(?,?,?)').run(sidecar.session.id,id,JSON.stringify({...sidecar.session,syncStatus:'UNVERIFIED',lastSequence:sidecar.events.at(-1)?.sequence??0}));for(const event of sidecar.events)store.db.prepare('INSERT INTO capture_events(session_id,sequence,json) VALUES(?,?,?)').run(sidecar.session.id,event.sequence,JSON.stringify(event));})();return {sessionId:sidecar.session.id,eventCount:sidecar.events.length,syncStatus:'UNVERIFIED'};
 });
}
