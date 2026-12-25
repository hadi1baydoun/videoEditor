import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../apps/server/app.js';
import {captureDirectorEvidence,executeCaptureSync} from '../apps/server/capture-sync.js';
import {importSource} from '../packages/core/media.js';
import {EvidenceSchema} from '../packages/director/schemas.js';
import {clickVideoUs,encode,sessionEvents} from './capture-fixture.js';

const host='127.0.0.1:4317',extensionId='c'.repeat(32),origin=`chrome-extension://${extensionId}`,id=()=>randomUUID();

test('TEST_FIXTURE paired recorder events synchronize with an imported recording and become Director evidence',{timeout:300_000},async t=>{
 const root=await mkdtemp(join(tmpdir(),'avf-capture-sync-api-'));const {app,store}=await createApp({dataRoot:root,worker:false});
 t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
 const init=await app.inject({url:'/api/session',headers:{host}});const headers={host,origin:`http://${host}`,cookie:String(init.headers['set-cookie']).split(';')[0],'x-csrf-token':init.json().csrfToken};
 const project=store.createProject({title:'Capture sync fixture',goal:'Synchronize recorder events with the recording'},'TEST_FIXTURE');
 await mkdir(join(root,'staging'),{recursive:true});const staged=join(root,'staging',`${id()}.mp4`);await encode(staged);
 const source=await importSource(store,project.id,staged,'TEST_FIXTURE capture markers.mp4');

 // Pair the extension session and deliver its events exactly as the worker does.
 const sessionId=id();const {events}=sessionEvents(sessionId);
 const code=(await app.inject({method:'POST',url:'/api/capture/pairing',headers,payload:{projectId:project.id,sessionId,extensionId}})).json().code;
 const token=(await app.inject({method:'POST',url:'/capture/v1/pair',headers:{host,origin},payload:{schemaVersion:'1.1',code,sessionId,extensionId}})).json().token;
 const ext={host,origin,authorization:`Bearer ${token}`};
 const deliver=(list:unknown[])=>app.inject({method:'POST',url:'/capture/v1/events',headers:ext,payload:{schemaVersion:'1.1',sessionId,batchId:id(),events:list,droppedEvents:0,sessionState:'STOPPED',clockSamples:[]}});
 const delivered=await deliver(events);assert.equal(delivered.statusCode,200,delivered.body);

 // Sync is a queued job keyed to the exact session/source state; executing it produces a stored record.
 const queued=await app.inject({method:'POST',url:`/api/projects/${project.id}/capture/${sessionId}/sync`,headers,payload:{sourceId:source.id}});assert.equal(queued.statusCode,200,queued.body);
 assert.equal(queued.json().job.type,'CAPTURE_SYNC');assert.equal((await app.inject({method:'POST',url:`/api/projects/${project.id}/capture/${sessionId}/sync`,headers,payload:{sourceId:source.id}})).json().job.id,queued.json().job.id);
 await executeCaptureSync(store,project.id,sessionId,source.id);
 const syncs=(await app.inject({url:`/api/projects/${project.id}/capture/syncs`,headers})).json();assert.equal(syncs.length,1);
 const record=syncs[0];assert.equal(record.result.status,'SYNCHRONIZED');assert.equal(record.result.provenance,'TEST_FIXTURE');assert.equal(record.result.markers.filter((m:{found:boolean})=>m.found).length,2);
 const click=record.evidence.find((e:{kind:string})=>e.kind==='click');assert.equal(click.confidence,'SYNCHRONIZED');assert.ok(Math.abs(click.videoUs-clickVideoUs)<=50_000);assert.equal(click.point.space,'SOURCE_PIXELS');
 const sessions=(await app.inject({url:'/api/capture/sessions',headers})).json();assert.equal(sessions.find((s:{id:string})=>s.id===sessionId).syncStatus,'SYNCHRONIZED');

 // An empty keep-alive batch does not invalidate the sync; new events do.
 assert.equal((await deliver([])).statusCode,200);assert.equal((await app.inject({url:'/api/capture/sessions',headers})).json().find((s:{id:string})=>s.id===sessionId).syncStatus,'SYNCHRONIZED');

 // Director evidence: text-only CAPTURE_EVENT items located in source time, valid against the Director schema.
 const evidence=captureDirectorEvidence(store,project.id,store.sources(project.id),96);assert.ok(evidence.length>=3);
 for(const item of evidence)assert.ok(EvidenceSchema.safeParse(item).success,JSON.stringify(item));
 const clickEvidence=evidence.find(e=>/CLICK on run/.test(e.summary))!;assert.equal(clickEvidence.kind,'CAPTURE_EVENT');assert.equal(clickEvidence.readable,false);assert.equal(clickEvidence.inspectionRecordId,null);
 assert.match(clickEvidence.summary,/test fixture.*confidence SYNCHRONIZED.*confirm the result in the following frames/);assert.ok(clickEvidence.rect&&clickEvidence.rect.w>0);
 assert.deepEqual(captureDirectorEvidence(store,project.id,store.sources(project.id),96).map(e=>e.id),evidence.map(e=>e.id),'evidence identifiers are stable across context rebuilds');
 assert.equal(captureDirectorEvidence(store,project.id,store.sources(project.id),0).length,0);
});

test('OBS control is disconnected by default, needs a linked live session and never exposes the password',async t=>{
 const root=await mkdtemp(join(tmpdir(),'avf-capture-obs-api-'));const {app}=await createApp({dataRoot:root,worker:false});
 t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
 const init=await app.inject({url:'/api/session',headers:{host}});const headers={host,origin:`http://${host}`,cookie:String(init.headers['set-cookie']).split(';')[0],'x-csrf-token':init.json().csrfToken};
 const status=(await app.inject({url:'/api/capture/obs',headers})).json();assert.equal(status.connectionStatus,'NOT_CONNECTED');assert.equal(status.linkedSessionId,null);assert.equal(status.mediaSync,'UNVERIFIED');
 assert.equal((await app.inject({method:'POST',url:'/api/capture/obs/record',headers,payload:{sessionId:id(),action:'START'}})).statusCode,404);
 assert.equal((await app.inject({method:'POST',url:'/api/capture/obs/link',headers,payload:{sessionId:id()}})).statusCode,404);
 const refused=await app.inject({method:'POST',url:'/api/capture/obs/connect',headers,payload:{endpoint:'ws://127.0.0.1:9',password:'SEED_OBS_PASSWORD'}});
 assert.equal(refused.statusCode,409);assert.equal(refused.body.includes('SEED_OBS_PASSWORD'),false);
 assert.equal((await app.inject({method:'POST',url:'/api/capture/obs/connect',headers,payload:{endpoint:'ws://example.com:4455',password:'x'}})).statusCode,409);
 // Without the app session/CSRF the routes are unreachable.
 assert.equal((await app.inject({method:'POST',url:'/api/capture/obs/connect',headers:{host},payload:{endpoint:'ws://127.0.0.1:4455',password:'x'}})).statusCode,401);
});

class FixtureObs extends EventTarget{
 sent:any[]=[];active=true;paused=false;
 constructor(){super();queueMicrotask(()=>this.emit({op:0,d:{rpcVersion:1,authentication:{salt:'TEST_FIXTURE_SALT',challenge:'TEST_FIXTURE_CHALLENGE'}}}));}
 emit(value:unknown){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(value)}));}
 send(text:string){const frame=JSON.parse(text);this.sent.push(frame);queueMicrotask(()=>{if(frame.op===1){this.emit({op:2,d:{negotiatedRpcVersion:1}});return;}const {requestType,requestId}=frame.d;let responseData:unknown={};
  if(requestType==='GetVersion')responseData={obsVersion:'32.0.1',obsWebSocketVersion:'5.6.3',rpcVersion:1,availableRequests:['GetVersion','GetRecordStatus','StartRecord','StopRecord','PauseRecord','ResumeRecord']};
  if(requestType==='GetRecordStatus')responseData={outputActive:this.active,outputPaused:this.paused,outputTimecode:'00:00:05.000',outputDuration:5000,outputPath:'SEED_PRIVATE_PATH'};
  if(requestType==='StopRecord')this.active=false;this.emit({op:7,d:{requestType,requestId,requestStatus:{result:true,code:100},responseData}});});}
 close(){this.dispatchEvent(new Event('close'));}
}
test('TEST_FIXTURE OBS observations are recorded on the controller clock for the linked session only',async t=>{
 const root=await mkdtemp(join(tmpdir(),'avf-capture-obs-link-'));let socket:FixtureObs|undefined;const {app,store}=await createApp({dataRoot:root,worker:false,obsSocketFactory:()=>(socket=new FixtureObs()) as never});
 t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
 const init=await app.inject({url:'/api/session',headers:{host}});const headers={host,origin:`http://${host}`,cookie:String(init.headers['set-cookie']).split(';')[0],'x-csrf-token':init.json().csrfToken};
 const project=store.createProject({title:'OBS link fixture',goal:'Observe OBS state'},'TEST_FIXTURE');const sessionId=id(),other=id();
 for(const s of [sessionId,other]){const code=(await app.inject({method:'POST',url:'/api/capture/pairing',headers,payload:{projectId:project.id,sessionId:s,extensionId}})).json().code;assert.equal((await app.inject({method:'POST',url:'/capture/v1/pair',headers:{host,origin},payload:{schemaVersion:'1.1',code,sessionId:s,extensionId}})).statusCode,200);}
 const token=(async()=>{const code=(await app.inject({method:'POST',url:'/api/capture/pairing',headers,payload:{projectId:project.id,sessionId,extensionId}})).json().code;return (await app.inject({method:'POST',url:'/capture/v1/pair',headers:{host,origin},payload:{schemaVersion:'1.1',code,sessionId,extensionId}})).json().token as string;})();
 const controllerClockId=(await app.inject({url:'/capture/v1/clock',headers:{host,origin,authorization:`Bearer ${await token}`}})).json().controllerClockId;
 assert.equal((await app.inject({method:'POST',url:'/api/capture/obs/link',headers,payload:{sessionId}})).statusCode,200);
 const connected=await app.inject({method:'POST',url:'/api/capture/obs/connect',headers,payload:{endpoint:'ws://127.0.0.1:4455',password:'TEST_FIXTURE_PASSWORD'}});assert.equal(connected.statusCode,200,connected.body);
 assert.equal(connected.json().recording.active,true);assert.equal(connected.body.includes('SEED_PRIVATE_PATH'),false);assert.equal(connected.body.includes('TEST_FIXTURE_PASSWORD'),false);
 assert.equal((await app.inject({method:'POST',url:'/api/capture/obs/record',headers,payload:{sessionId:other,action:'STOP'}})).statusCode,409);assert.equal(socket!.sent.some(f=>f.d?.requestType==='StopRecord'),false);
 const stopped=await app.inject({method:'POST',url:'/api/capture/obs/record',headers,payload:{sessionId,action:'STOP'}});assert.equal(stopped.statusCode,200,stopped.body);assert.equal(socket!.sent.filter(f=>f.d?.requestType==='StopRecord').length,1);
 socket!.emit({op:5,d:{eventType:'RecordStateChanged',eventData:{outputActive:false,outputState:'OBS_WEBSOCKET_OUTPUT_STOPPED',outputPath:'SEED_PRIVATE_PATH'}}});
 const sessions=(await app.inject({url:'/api/capture/sessions',headers})).json();const linked=sessions.find((s:{id:string})=>s.id===sessionId),unlinked=sessions.find((s:{id:string})=>s.id===other);
 assert.deepEqual(linked.obsObservations.map((o:{state:string;basis:string})=>`${o.basis}:${o.state}`),['RECORD_STATUS_DURATION:OBS_WEBSOCKET_OUTPUT_STARTED','OBS_EVENT:OBS_WEBSOCKET_OUTPUT_STOPPED']);
 assert.ok(linked.obsObservations.every((o:{controllerClockId:string})=>o.controllerClockId===controllerClockId));assert.ok(linked.obsObservations[0].observedControllerUs<linked.obsObservations[1].observedControllerUs);
 assert.equal(unlinked.obsObservations,undefined);assert.equal(JSON.stringify(sessions).includes('SEED_PRIVATE_PATH'),false);
});
