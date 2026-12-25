import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {createApp} from '../apps/server/app.js';
import {Store} from '../packages/core/store.js';
import {CAPTURE_LIMITS,migrateCapture} from '../apps/server/capture.js';

const host='127.0.0.1:4317',extensionId='a'.repeat(32),otherExtension='b'.repeat(32),origin=`chrome-extension://${extensionId}`,id=()=>randomUUID();
const pageId=id(),clockId=id(),intervalId=id();
const event=(sessionId:string,sequence:number,extra:Record<string,unknown>={})=>({schemaVersion:'1.1',sessionId,sequence,pageId,pageSequence:sequence,clockId,intervalId,captureRevision:0,monotonicUs:sequence*1000,sessionUs:sequence*1000,viewport:{width:1000,height:600,dpr:2,visualScale:1},kind:'resize',...extra});
const batch=(sessionId:string,events:unknown[]=[],extra:Record<string,unknown>={})=>({schemaVersion:'1.1',sessionId,batchId:id(),events,droppedEvents:0,sessionState:'RECORDING',clockSamples:[],...extra});
function sidecar(sessionId:string){return {schemaVersion:'1.1',session:{schemaVersion:'1.1',id:sessionId,createdAt:new Date().toISOString(),provenance:'BROWSER_EXTENSION',scopeOrigin:'https://example.com',tabPseudonym:id(),sourceId:null,state:'STOPPED',syncStatus:'UNVERIFIED',clockSamples:[],droppedEvents:0,limitations:['top-frame-only','no-video-captured','clock-unverified','coordinates-uncalibrated']},events:[event(sessionId,1)]};}
async function removeFixture(root:string){assert.equal(dirname(resolve(root)),resolve(tmpdir()));assert.ok(basename(root).startsWith('avf-capture-api-'));await rm(root,{recursive:true,force:true});}
async function fixture(t:TestContext){
 const root=await mkdtemp(join(tmpdir(),'avf-capture-api-'));let current=await createApp({dataRoot:root,worker:false});let appHeaders:Record<string,string>={};
 const refresh=async()=>{const init=await current.app.inject({url:'/api/session',headers:{host}});appHeaders={host,origin:`http://${host}`,cookie:String(init.headers['set-cookie']).split(';')[0],'x-csrf-token':init.json().csrfToken};};await refresh();
 const project=current.store.createProject({title:'Capture API fixture',goal:'Verify capture transport and persisted safety'},'TEST_FIXTURE');
 t.after(async()=>{await current.app.close();await removeFixture(root);});
 return {get app(){return current.app;},get store(){return current.store;},get headers(){return appHeaders;},root,projectId:project.id,
  async restart(){await current.app.close();current=await createApp({dataRoot:root,worker:false});await refresh();},
  async issue(sessionId:string,ext=extensionId,projectId=project.id){const response=await current.app.inject({method:'POST',url:'/api/capture/pairing',headers:appHeaders,payload:{sessionId,extensionId:ext,projectId}});assert.equal(response.statusCode,200,response.body);return response.json().code as string;},
  async pair(sessionId:string,ext=extensionId){const code=await this.issue(sessionId,ext);const response=await current.app.inject({method:'POST',url:'/capture/v1/pair',headers:{host,origin:`chrome-extension://${ext}`},payload:{schemaVersion:'1.1',sessionId,extensionId:ext,code}});assert.equal(response.statusCode,200,response.body);return {host,origin:`chrome-extension://${ext}`,authorization:`Bearer ${response.json().token}`};}
 };
}
test('capture migration 2 is additive, recorded once and adopts existing capture data',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-capture-api-'));let store:Store|undefined=new Store(root);
 try{const project=store.createProject({title:'Legacy fixture',goal:'Preserve accepted capture'});const sessionId=id(),json=JSON.stringify({id:sessionId,state:'REVOKED',lastSequence:1});
  store.db.exec('CREATE TABLE capture_sessions(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),json TEXT NOT NULL);CREATE TABLE capture_events(session_id TEXT REFERENCES capture_sessions(id),sequence INTEGER,json TEXT NOT NULL,PRIMARY KEY(session_id,sequence));CREATE TABLE capture_batches(id TEXT PRIMARY KEY,session_id TEXT REFERENCES capture_sessions(id),hash TEXT NOT NULL,ack TEXT NOT NULL);');
  store.db.prepare('INSERT INTO capture_sessions VALUES(?,?,?)').run(sessionId,project.id,json);store.db.prepare('INSERT INTO capture_events VALUES(?,?,?)').run(sessionId,1,JSON.stringify(event(sessionId,1)));migrateCapture(store);migrateCapture(store);
  assert.deepEqual(store.db.prepare('SELECT version FROM schema_migrations WHERE version IN(1,2) ORDER BY version').all().map(r=>r.version),[1,2]);assert.equal(store.db.prepare('SELECT json FROM capture_sessions WHERE id=?').get(sessionId)?.json,json);store.close();store=new Store(root);migrateCapture(store);assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM capture_events').get()?.count,1);assert.deepEqual(store.db.prepare('PRAGMA foreign_key_check').all(),[]);
 }finally{store?.close();await removeFixture(root);}
});
test('pairing needs app CSRF and exact enrolled extension origin; code is one-use',async t=>{
 const f=await fixture(t),sessionId=id(),pairPayload={schemaVersion:'1.1',sessionId,extensionId,code:'000000000000'};
 assert.equal((await f.app.inject({method:'POST',url:'/api/capture/pairing',headers:{host,cookie:f.headers.cookie},payload:{projectId:f.projectId,sessionId,extensionId}})).statusCode,403);
 const preflight={host,origin,'access-control-request-method':'POST','access-control-request-headers':'content-type'};
 assert.equal((await f.app.inject({method:'OPTIONS',url:'/capture/v1/pair',headers:preflight})).statusCode,403);
 pairPayload.code=await f.issue(sessionId);
 const allowed=await f.app.inject({method:'OPTIONS',url:'/capture/v1/pair',headers:preflight});assert.equal(allowed.statusCode,204);assert.equal(allowed.headers['access-control-allow-origin'],origin);
 for(const badOrigin of ['https://evil.example',`${origin}/`,`chrome-extension://${otherExtension}`])assert.equal((await f.app.inject({method:'OPTIONS',url:'/capture/v1/pair',headers:{...preflight,origin:badOrigin}})).statusCode,403);
 assert.equal((await f.app.inject({method:'OPTIONS',url:'/capture/v1/pair',headers:{...preflight,'access-control-request-headers':'content-type,x-untrusted'}})).statusCode,403);
 for(const headers of [{host},{host,origin:'https://evil.example'},{host,origin:`chrome-extension://${otherExtension}`},{host:'evil.example',origin}])assert.equal((await f.app.inject({method:'POST',url:'/capture/v1/pair',headers,payload:pairPayload})).statusCode,403);
 assert.equal((await f.app.inject({method:'POST',url:'/capture/v1/pair',headers:{host,origin},payload:{...pairPayload,sessionId:id()}})).statusCode,403);
 const paired=await f.app.inject({method:'POST',url:'/capture/v1/pair',headers:{host,origin},payload:pairPayload});assert.equal(paired.statusCode,200);assert.equal(paired.headers['cache-control'],'no-store');const auth={host,origin,authorization:`Bearer ${paired.json().token}`};
 assert.equal((await f.app.inject({method:'POST',url:'/capture/v1/pair',headers:{host,origin},payload:pairPayload})).statusCode,403);
 assert.equal((await f.app.inject({url:'/capture/v1/clock',headers:{host,origin}})).statusCode,401);assert.equal((await f.app.inject({url:'/capture/v1/clock',headers:{...auth,origin:`chrome-extension://${otherExtension}`}})).statusCode,401);
 const clock=await f.app.inject({url:'/capture/v1/clock',headers:auth});assert.equal(clock.statusCode,200);assert.equal(clock.json().sessionId,sessionId);assert.ok(Number.isSafeInteger(clock.json().controllerUs));
});
test('batches are idempotent and immutable; schema, session, scope and partial-transaction conflicts reject',async t=>{
 const f=await fixture(t),sessionId=id(),auth=await f.pair(sessionId);const first=batch(sessionId,[event(sessionId,1,{kind:'route',origin:'https://example.com',pathname:'/dashboard'})]);
 const send=(payload:unknown,headers=auth)=>f.app.inject({method:'POST',url:'/capture/v1/events',headers,payload:payload as object});
 const accepted=await send(first);assert.equal(accepted.statusCode,200);assert.deepEqual((await send(first)).json(),accepted.json());assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM capture_events').get()?.n,1);
 const changed=await send({...first,droppedEvents:1});assert.equal(changed.statusCode,409);assert.equal(changed.json().error.code,'BATCH_CONFLICT');
 assert.equal((await send(batch(sessionId,[event(sessionId,1,{kind:'click',x:1,y:1,target:{role:'unknown',label:'unknown',rect:null,limitation:'unknown-target'}})]))).json().error.code,'SEQUENCE_CONFLICT');
 const partial=await send(batch(sessionId,[event(sessionId,2),event(sessionId,3,{kind:'route',origin:'https://foreign.example',pathname:'/dashboard'})]));assert.equal(partial.json().error.code,'CAPTURE_SCOPE');assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM capture_events').get()?.n,1);
 assert.equal((await send(batch(sessionId,[event(sessionId,2,{typedValue:'TEST_FIXTURE_SECRET'})]))).statusCode,400);assert.equal((await send(batch(sessionId,[event(sessionId,3),event(sessionId,2)]))).statusCode,400);
 assert.equal((await send({...batch(sessionId),sessionId:id()})).statusCode,403);
 assert.equal((await send({...batch(sessionId),padding:'x'.repeat(129*1024)})).statusCode,413);
 const secondId=id(),otherAuth=await f.pair(secondId);const collision=await send({...batch(secondId),batchId:first.batchId},otherAuth);assert.equal(collision.statusCode,409);assert.equal(collision.json().error.code,'BATCH_CONFLICT');
 assert.equal((await send(batch(sessionId,[event(sessionId,2)]))).statusCode,200);assert.equal((await send(batch(sessionId,first.events))).json().error.code,'BATCH_STALE');
 assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM capture_batches').get()?.n,2);
});
test('pairing codes expire and repeated wrong codes are bounded; expired tokens lose access',async t=>{
 const f=await fixture(t),sessionId=id();t.mock.timers.enable({apis:['Date'],now:Date.now()});const expired=await f.issue(sessionId);t.mock.timers.tick(120001);
 assert.equal((await f.app.inject({method:'POST',url:'/capture/v1/pair',headers:{host,origin},payload:{schemaVersion:'1.1',sessionId,extensionId,code:expired}})).statusCode,403);
 const code=await f.issue(sessionId);for(let attempt=0;attempt<10;attempt++)assert.equal((await f.app.inject({method:'POST',url:'/capture/v1/pair',headers:{host,origin},payload:{schemaVersion:'1.1',sessionId,extensionId,code:'000000000000'}})).statusCode,403);
 const limited=await f.app.inject({method:'POST',url:'/capture/v1/pair',headers:{host,origin},payload:{schemaVersion:'1.1',sessionId,extensionId,code}});assert.equal(limited.statusCode,429);assert.equal(limited.json().error.code,'PAIR_RATE_LIMIT');
 t.mock.timers.tick(120001);const auth=await f.pair(sessionId);t.mock.timers.tick(8*3600_000+1);assert.equal((await f.app.inject({url:'/capture/v1/clock',headers:auth})).statusCode,401);
});
test('sequence gaps remain explicit and bounded, and a stopped session cannot resume',async t=>{
 const f=await fixture(t),sessionId=id(),auth=await f.pair(sessionId),events=Array.from({length:CAPTURE_LIMITS.gapDetails+3},(_,i)=>event(sessionId,(i+1)*2));
 for(let offset=0;offset<events.length;offset+=100){const response=await f.app.inject({method:'POST',url:'/capture/v1/events',headers:auth,payload:batch(sessionId,events.slice(offset,offset+100),{droppedEvents:7})});assert.equal(response.statusCode,200,response.body);}
 const state=JSON.parse(String(f.store.db.prepare('SELECT json FROM capture_sessions WHERE id=?').get(sessionId)?.json));assert.equal(state.gaps.length,CAPTURE_LIMITS.gapDetails);assert.equal(state.gapCount,events.length);assert.equal(state.missingSequences,events.length);assert.equal(state.gapDetailsTruncated,true);assert.equal(state.droppedEvents,7);assert.equal(state.syncStatus,'UNVERIFIED');assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM capture_events').get()?.n,events.length);
 assert.equal((await f.app.inject({method:'POST',url:'/capture/v1/events',headers:auth,payload:batch(sessionId,[],{sessionState:'STOPPED'})})).statusCode,200);
 const resume=await f.app.inject({method:'POST',url:'/capture/v1/events',headers:auth,payload:batch(sessionId)});assert.equal(resume.statusCode,409);assert.equal(resume.json().error.code,'SESSION_STOPPED');
});
test('re-pair rotates tokens; both revoke routes invalidate pending codes and revocation survives restart',async t=>{
 const f=await fixture(t),sessionId=id(),oldAuth=await f.pair(sessionId),auth=await f.pair(sessionId);assert.equal((await f.app.inject({url:'/capture/v1/clock',headers:oldAuth})).statusCode,401);
 const pendingCode=await f.issue(sessionId);assert.equal((await f.app.inject({method:'POST',url:'/capture/v1/revoke',headers:auth,payload:{sessionId:id()}})).statusCode,403);
 assert.equal((await f.app.inject({method:'POST',url:'/capture/v1/revoke',headers:auth,payload:{sessionId}})).statusCode,200);assert.equal((await f.app.inject({url:'/capture/v1/clock',headers:auth})).statusCode,401);
 assert.equal((await f.app.inject({method:'POST',url:'/capture/v1/pair',headers:{host,origin},payload:{schemaVersion:'1.1',sessionId,extensionId,code:pendingCode}})).statusCode,403);
 for(let restart=0;restart<2;restart++){if(restart)await f.restart();const response=await f.app.inject({method:'POST',url:'/api/capture/pairing',headers:f.headers,payload:{sessionId,extensionId,projectId:f.projectId}});assert.equal(response.statusCode,409);assert.equal(response.json().error.code,'SESSION_REVOKED');}
 const secondId=id(),secondAuth=await f.pair(secondId);assert.equal((await f.app.inject({method:'POST',url:`/api/capture/sessions/${secondId}/revoke`,headers:f.headers,payload:{}})).statusCode,200);assert.equal((await f.app.inject({url:'/capture/v1/clock',headers:secondAuth})).statusCode,401);const listed=await f.app.inject({url:'/api/capture/sessions',headers:f.headers});assert.equal(JSON.stringify(listed.json()).includes(auth.authorization.slice(7)),false);assert.ok(listed.json().every((s:any)=>s.state==='REVOKED'));
});
test('imported sidecars cannot overwrite paired/revoked sessions or be silently enrolled elsewhere',async t=>{
 const f=await fixture(t),sessionId=id(),pairedId=id();await f.pair(pairedId);const other=f.store.createProject({title:'Other fixture',goal:'Association conflict'},'TEST_FIXTURE');
 const importSidecar=(value:unknown,projectId=f.projectId)=>f.app.inject({method:'POST',url:`/api/projects/${projectId}/sidecar`,headers:f.headers,payload:value as object});
 const imported=await importSidecar(sidecar(sessionId));assert.equal(imported.statusCode,200);assert.equal(imported.json().syncStatus,'UNVERIFIED');assert.equal((await importSidecar(sidecar(sessionId))).statusCode,409);assert.equal((await importSidecar(sidecar(sessionId),other.id)).statusCode,409);assert.equal((await importSidecar(sidecar(pairedId))).statusCode,409);
 for(const [sid,projectId,ext]of [[sessionId,f.projectId,extensionId],[pairedId,other.id,extensionId],[pairedId,f.projectId,otherExtension]]){const response=await f.app.inject({method:'POST',url:'/api/capture/pairing',headers:f.headers,payload:{sessionId:sid,projectId,extensionId:ext}});assert.equal(response.statusCode,409);assert.equal(response.json().error.code,'SESSION_CONFLICT');}
 await f.app.inject({method:'POST',url:`/api/capture/sessions/${pairedId}/revoke`,headers:f.headers,payload:{}});assert.equal((await importSidecar(sidecar(pairedId))).statusCode,409);assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM capture_events').get()?.n,1);
});
test('per-session event and batch limits preserve accepted data and permit exact receipt replay',async t=>{
 const f=await fixture(t),sessionId=id(),auth=await f.pair(sessionId),first=batch(sessionId,[event(sessionId,1)]);const accepted=await f.app.inject({method:'POST',url:'/capture/v1/events',headers:auth,payload:first});assert.equal(accepted.statusCode,200);
 f.store.db.transaction(()=>{const statement=f.store.db.prepare('INSERT INTO capture_events VALUES(?,?,?)');for(let n=2;n<=CAPTURE_LIMITS.sessionEvents;n++)statement.run(sessionId,n,JSON.stringify(event(sessionId,n)));const saved=JSON.parse(String(f.store.db.prepare('SELECT json FROM capture_sessions WHERE id=?').get(sessionId)?.json));saved.lastSequence=CAPTURE_LIMITS.sessionEvents;f.store.db.prepare('UPDATE capture_sessions SET json=? WHERE id=?').run(JSON.stringify(saved),sessionId);})();
 const overflow=await f.app.inject({method:'POST',url:'/capture/v1/events',headers:auth,payload:batch(sessionId,[event(sessionId,CAPTURE_LIMITS.sessionEvents+1)])});assert.equal(overflow.statusCode,409);assert.equal(overflow.json().error.code,'CAPTURE_STORAGE_LIMIT');assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM capture_events').get()?.n,CAPTURE_LIMITS.sessionEvents);assert.equal(JSON.parse(String(f.store.db.prepare('SELECT json FROM capture_sessions WHERE id=?').get(sessionId)?.json)).deliveryStatus,'LIMIT_REACHED');assert.deepEqual((await f.app.inject({method:'POST',url:'/capture/v1/events',headers:auth,payload:first})).json(),accepted.json());
 f.store.db.transaction(()=>{const insert=f.store.db.prepare('INSERT INTO capture_batches VALUES(?,?,?,?)');for(let n=1;n<CAPTURE_LIMITS.sessionBatches;n++)insert.run(id(),sessionId,'FIXTURE_HASH','{}');})();
 const batchOverflow=await f.app.inject({method:'POST',url:'/capture/v1/events',headers:auth,payload:batch(sessionId)});assert.equal(batchOverflow.statusCode,409);assert.equal(batchOverflow.json().error.code,'CAPTURE_STORAGE_LIMIT');assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM capture_batches').get()?.n,CAPTURE_LIMITS.sessionBatches);
});
test('global event and batch limits reject across sessions and sidecar import is atomic',async t=>{
 const f=await fixture(t),filled=id(),sessionId=id();await f.pair(filled);const auth=await f.pair(sessionId);
 // Compact TEST_FIXTURE occupancy rows exercise aggregate limits without generating browser activity.
 f.store.db.prepare('WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<?) INSERT INTO capture_events(session_id,sequence,json) SELECT ?,x,? FROM n').run(CAPTURE_LIMITS.totalEvents,filled,'{}');
 const overflow=await f.app.inject({method:'POST',url:'/capture/v1/events',headers:auth,payload:batch(sessionId,[event(sessionId,1)])});assert.equal(overflow.statusCode,409);assert.match(overflow.json().error.message,/total event/);
 const importedId=id(),sidecarResponse=await f.app.inject({method:'POST',url:`/api/projects/${f.projectId}/sidecar`,headers:f.headers,payload:sidecar(importedId)});assert.equal(sidecarResponse.statusCode,409);assert.equal(f.store.db.prepare('SELECT id FROM capture_sessions WHERE id=?').get(importedId),undefined);
 f.store.db.prepare("WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<?) INSERT INTO capture_batches(id,session_id,hash,ack) SELECT 'fixture-'||x,?,?,? FROM n").run(CAPTURE_LIMITS.totalBatches,filled,'FIXTURE_HASH','{}');
 const batchOverflow=await f.app.inject({method:'POST',url:'/capture/v1/events',headers:auth,payload:batch(sessionId)});assert.equal(batchOverflow.statusCode,409);assert.match(batchOverflow.json().error.message,/total batch/);assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM capture_events').get()?.n,CAPTURE_LIMITS.totalEvents);assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM capture_batches').get()?.n,CAPTURE_LIMITS.totalBatches);
});
