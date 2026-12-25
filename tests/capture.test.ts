import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {CaptureBatchSchema,CaptureEventSchema,CaptureSidecarSchema} from '../packages/capture/contracts.js';
import {sanitizeLabel,sanitizeLocation,loopbackBase} from '../packages/capture/sanitize.js';
import {estimateControllerOffset,mapEventToSource,mapRectToSource} from '../packages/capture/calibration.js';
import {ObsBridge,obsAuthentication,obsLoopbackUrl} from '../packages/capture/obs.js';
// @ts-expect-error Raw MV3 JavaScript is intentionally shipped without a bundler.
import * as protocol from '../apps/recorder-extension/protocol.js';

const id=()=>randomUUID();
const viewport={width:1000,height:600,dpr:2,visualScale:1};
const sessionId=id(),pageId=id(),clockId=id(),intervalId=id();
const raw=(pageSequence=1,extra:Record<string,unknown>={})=>({schemaVersion:'1.1',sessionId,pageId,pageSequence,clockId,intervalId,captureRevision:0,monotonicUs:pageSequence*1000,sessionUs:pageSequence*1000,viewport,kind:'resize',...extra});
const message=(events:unknown[],dropped=0)=>({type:'EVENTS',sessionId,pageId,clockId,events,dropped});
function state(){const s=protocol.newState('https://example.com');s.session.id=sessionId;s.session.state='RECORDING';return s;}
test('capture privacy: seeded labels, credentials and variable route IDs never survive sanitization',()=>{
 const location='https://example.com/projects/alice%40private.test/results/12345?token=SEED_TOKEN#password=SEED_PASSWORD';
 assert.deepEqual(sanitizeLocation(location),{origin:'https://example.com',pathname:'/projects/~/results/~'});
 assert.equal(sanitizeLabel('Run SEED_TOKEN'), 'unknown');assert.equal(sanitizeLabel('alice@example.com'),'unknown');assert.equal(sanitizeLabel('RUN'),'run');
 for(const input of [location,'https://example.com/a/b/c/%73ecret','https://username:password@example.com/x','file:///private','javascript:alert(1)'])assert.deepEqual(protocol.sanitizeLocation(input),sanitizeLocation(input));
 for(const input of ['Run SEED_TOKEN','search','token=abc','12345',null])assert.equal(protocol.sanitizeLabel(input),sanitizeLabel(input));
 assert.equal(loopbackBase('http://127.0.0.1:4317/'),'http://127.0.0.1:4317');for(const value of ['http://localhost:4317','https://127.0.0.1:4317','http://127.0.0.1:4317/token','http://example.com','http://user:pw@127.0.0.1:4317'])assert.throws(()=>loopbackBase(value));
});
test('capture boundary rejects unknown fields, secrets, malformed IDs and unknown versions',()=>{
 const event=protocol.normalizeEvent(raw(),sessionId,1);assert.equal(CaptureEventSchema.safeParse(event).success,true);
 for(const extra of [{typedValue:'SEED_PASSWORD'},{schemaVersion:'2.0'},{pageId:'untrusted'},{kind:'route',origin:'https://example.com',pathname:'/secret-token'},{kind:'route',origin:'https://example.com',pathname:'/?token=SEED_TOKEN'},{monotonicUs:Infinity}]){
  assert.throws(()=>protocol.normalizeEvent(raw(1,extra),sessionId,1));assert.equal(CaptureEventSchema.safeParse({...raw(1,extra),sequence:1}).success,false);
 }
 const click=raw(2,{kind:'click',x:10,y:12,target:{role:'control',label:'control',rect:null,limitation:'sensitive-element'}});assert.ok(CaptureEventSchema.safeParse(protocol.normalizeEvent(click,sessionId,2)).success);
 assert.throws(()=>protocol.normalizeEvent({...click,target:{role:'control',label:'control',rect:null,limitation:'sensitive-element',value:'SEED_PASSWORD'}},sessionId,2));
 assert.equal(CaptureBatchSchema.safeParse({schemaVersion:'1.1',sessionId:id(),batchId:id(),events:[event],droppedEvents:0,sessionState:'RECORDING',clockSamples:[]}).success,false);
 assert.equal(CaptureBatchSchema.safeParse({schemaVersion:'1.1',sessionId,batchId:id(),events:[event],droppedEvents:0,sessionState:'RECORDING',clockSamples:[]}).success,true);
 assert.equal(CaptureEventSchema.safeParse({...event,schemaVersion:'1.0'}).success,false);
});
test('a start marker stamped with an earlier Chrome frame time is accepted; other backwards events are not',()=>{
 const marker=(n:number,us:number)=>raw(n,{kind:'marker',markerId:id(),code:1,position:'start',status:'CANDIDATE_UNCONFIRMED',monotonicUs:us});
 const s=state();protocol.appendPageBatch(s,message([raw(1,{kind:'state',state:'start',monotonicUs:50_000}),raw(2,{monotonicUs:51_000}),marker(3,46_000),raw(4,{monotonicUs:52_000})]));assert.equal(s.events.length,4);assert.equal(s.events[2].monotonicUs,46_000);
 assert.throws(()=>protocol.appendPageBatch(state(),message([raw(1,{monotonicUs:50_000}),raw(2,{monotonicUs:46_000})])),/backwards/);
 assert.throws(()=>protocol.appendPageBatch(state(),message([raw(1,{monotonicUs:500_000}),marker(2,46_000)])),/backwards/);
});
test('durable bounded queue survives worker recreation and deduplicates retransmission',()=>{
 let s=state();protocol.appendPageBatch(s,message([raw(1),raw(2)]));s=JSON.parse(JSON.stringify(s));protocol.appendPageBatch(s,message([raw(1),raw(2)]));assert.equal(s.events.length,2);assert.equal(s.nextSequence,3);
 protocol.appendPageBatch(s,message([raw(5)],2));assert.equal(s.session.droppedEvents,2);assert.equal(s.events[2].sequence,3);
 const snapshot=JSON.stringify(s);assert.throws(()=>protocol.appendPageBatch(s,message([raw(6,{clockId:id()})])));assert.equal(JSON.stringify(s),snapshot);
 for(let i=6;i<=5010;i++)protocol.appendPageBatch(s,message([raw(i)],2));assert.equal(s.events.length,5000);assert.ok(s.session.droppedEvents>2);assert.ok(s.session.limitations.includes('queue-loss'));assert.ok(CaptureSidecarSchema.safeParse(protocol.exportSidecar(s)).success);
});
test('batch identity remains stable through retry; wrong acknowledgement cannot discard events',()=>{
 let s=state();protocol.appendPageBatch(s,message([raw(1),raw(2)]));const batch=protocol.nextNetworkBatch(s);s=JSON.parse(JSON.stringify(s));assert.deepEqual(protocol.nextNetworkBatch(s),batch);
 for(const ack of [{sessionId:id(),batchId:batch.batchId,acceptedThrough:2},{sessionId,batchId:id(),acceptedThrough:2},{sessionId,batchId:batch.batchId,acceptedThrough:99}])assert.throws(()=>protocol.acceptAcknowledgement(s,ack));
 assert.equal(s.deliveredThrough,0);protocol.acceptAcknowledgement(s,{sessionId,batchId:batch.batchId,acceptedThrough:2});assert.equal(s.deliveredThrough,2);assert.equal(s.events.length,2);assert.equal(s.networkBatch,null);
 s.pairing={token:'SEED_PRIVATE_TOKEN',base:'http://127.0.0.1:4317'};s.error='SEED_PRIVATE_ERROR';assert.equal(JSON.stringify(protocol.exportSidecar(s)).includes('SEED_'),false);
});
test('controller clock samples retain uncertainty and never imply media alignment',()=>{
 const controllerClockId=id();const sample={pageId,clockId,controllerClockId,sentUs:1000,receivedUs:9000,controllerUs:15000};
 assert.deepEqual(estimateControllerOffset([sample]),{offsetUs:10000,uncertaintyUs:4000,status:'CONTROLLER_ONLY_NOT_MEDIA'});
 assert.throws(()=>estimateControllerOffset([sample,{...sample,clockId:id()}]));assert.throws(()=>estimateControllerOffset([{...sample,receivedUs:0}]));assert.throws(()=>estimateControllerOffset([]));
});
test('media clock rejects pause/resume, reload, session mismatch and excessive uncertainty',()=>{
 const map={schemaVersion:'1.0',id:id(),sessionId,sourceId:id(),clockId,intervalId,createdAt:new Date().toISOString(),provenance:'VERIFIED_MEDIA_MARKERS',fromUs:1000,toUs:1_000_000,sourceStartUs:5_000_000,rate:1.0001,uncertaintyUs:20_000,endpointDriftUs:1000,markerEvidenceIds:[id(),id()]};
 const event={sessionId,clockId,intervalId,monotonicUs:101000};assert.equal(mapEventToSource(map,event),5100010);
 for(const e of [{...event,intervalId:id()},{...event,clockId:id()},{...event,sessionId:id()},{...event,monotonicUs:map.toUs}])assert.throws(()=>mapEventToSource(map,e));
 for(const m of [{...map,uncertaintyUs:100001},{...map,endpointDriftUs:150001},{...map,provenance:'TEST_FIXTURE'}])assert.throws(()=>mapEventToSource(m,event));
});
test('measured geometry handles letterbox/scale and declines resized, DPR, moved or paused capture',()=>{
 const map={schemaVersion:'1.0',id:id(),sessionId,sourceId:id(),clockId,intervalId,captureRevision:0,createdAt:new Date().toISOString(),provenance:'VERIFIED_MEDIA_MARKERS',viewport,fromUs:0,toUs:1_000_000,sourceWidth:1920,sourceHeight:1080,contentRect:{x:100,y:60,width:1500,height:900},residualPixels:1,markerEvidenceIds:[id(),id(),id()]};
 const event={sessionId,clockId,intervalId,captureRevision:0,monotonicUs:10000,viewport,rect:{x:100,y:100,width:200,height:100}};
 assert.deepEqual(mapRectToSource(map,event),{x:250,y:210,width:300,height:150});
 for(const e of [{...event,viewport:{...viewport,width:1200}},{...event,viewport:{...viewport,dpr:1}},{...event,viewport:{...viewport,visualScale:1.1}},{...event,captureRevision:1},{...event,intervalId:id()},{...event,rect:{x:950,y:0,width:100,height:10}}])assert.throws(()=>mapRectToSource(map,e));
 assert.throws(()=>mapRectToSource({...map,residualPixels:3},event));assert.throws(()=>mapRectToSource({...map,contentRect:{x:1800,y:0,width:1500,height:900}},event));
});
test('extension manifest has selected-tab injection only and no broad website or sensitive permissions',async()=>{
 const manifest=JSON.parse(await readFile(new URL('../apps/recorder-extension/manifest.json',import.meta.url),'utf8'));
 assert.equal(manifest.manifest_version,3);assert.deepEqual(manifest.permissions,['activeTab','scripting','storage','alarms']);assert.deepEqual(manifest.host_permissions,['http://127.0.0.1/*']);assert.equal(manifest.content_scripts,undefined);assert.equal(manifest.externally_connectable,undefined);
});
test('actual recorder function captures clicks without values and stops collection while paused',async()=>{
 class Element{
  tagName='BUTTON';style:{cssText?:string;background?:string}={};attrs:Record<string,string>={};textContent='';children:Element[]=[];onclick:unknown;shadowRoot=null;
  setAttribute(k:string,v:string){this.attrs[k]=v;}getAttribute(k:string){return this.attrs[k]??null;}attachShadow(){return new Element();}append(...items:Element[]){this.children.push(...items);}remove(){}closest(){return this.tagName==='INPUT'?this:null;}getBoundingClientRect(){return {x:10,y:10,width:100,height:30};}get value(){throw new Error('Typed values must never be accessed.');}
 }
 const handlers=new Map<string,Function>();let command:Function|undefined,clock=10;const batches:any[]=[];
 const document={documentElement:new Element(),visibilityState:'visible',createElement:()=>new Element(),addEventListener:(type:string,fn:Function)=>handlers.set(type,fn),removeEventListener:(type:string)=>handlers.delete(type)};
 const window:any={addEventListener:document.addEventListener,removeEventListener:document.removeEventListener};window.top=window;
 const chrome={runtime:{onMessage:{addListener:(fn:Function)=>{command=fn;},removeListener:()=>{}},sendMessage:async(message:any)=>{batches.push(structuredClone(message));return {ok:true,through:message.events.at(-1).pageSequence,droppedEvents:0,state:'RECORDING'};}}};
 const context=vm.createContext({crypto:{randomUUID:id,getRandomValues:(a:Uint16Array)=>{a[0]=0x1234;return a;}},window,document,Element,location:{origin:'https://example.com',pathname:'/projects/PRIVATE_ACCOUNT'},chrome,performance:{now:()=>++clock,timeOrigin:1_700_000_000_000},requestAnimationFrame:(fn:Function)=>setImmediate(()=>fn(clock+=100)),innerWidth:1000,innerHeight:600,devicePixelRatio:2,visualViewport:{scale:1,addEventListener:()=>{},removeEventListener:()=>{}},screenX:0,screenY:0,scrollX:0,scrollY:0,setInterval:()=>1,clearInterval:()=>{},setTimeout:()=>1});
 const source=await readFile(new URL('../apps/recorder-extension/recorder.js',import.meta.url),'utf8');vm.runInContext(source.replace('export function installRecorder','function installRecorder')+`;installRecorder(${JSON.stringify({sessionId,scopeOrigin:'https://example.com'})});`,context);
 await new Promise(resolve=>setImmediate(resolve));const target=new Element();target.tagName='INPUT';target.attrs['aria-label']='password SEED_PASSWORD';handlers.get('click')!({isTrusted:true,composedPath:()=>[],target,clientX:30,clientY:35});await new Promise(resolve=>setImmediate(resolve));
 const events=batches.flatMap(b=>b.events);assert.ok(events.some(e=>e.kind==='click'&&e.target.label==='control'&&e.target.limitation==='sensitive-element'));assert.equal(JSON.stringify(events).includes('PRIVATE_ACCOUNT'),false);assert.equal(JSON.stringify(events).includes('SEED_PASSWORD'),false);for(const e of events)assert.ok(CaptureEventSchema.safeParse({...e,sequence:e.pageSequence}).success);
 await new Promise<void>(resolve=>command!({type:'CONTROL',sessionId,state:'PAUSED'},{},()=>resolve()));const clicks=batches.flatMap(b=>b.events).filter(e=>e.kind==='click').length;handlers.get('click')!({isTrusted:true,composedPath:()=>[],target,clientX:30,clientY:35});await new Promise(resolve=>setImmediate(resolve));assert.equal(batches.flatMap(b=>b.events).filter(e=>e.kind==='click').length,clicks);
 // Session clock and visible calibration markers: start on first recording, pause before pausing, each with a machine-readable code.
 const all=batches.flatMap(b=>b.events);const markers=all.filter(e=>e.kind==='marker');
 assert.deepEqual(markers.map(m=>m.position),['start','pause']);assert.ok(markers.every(m=>m.code===0x1234&&m.status==='CANDIDATE_UNCONFIRMED'));
 assert.ok(all.every(e=>Number.isSafeInteger(e.sessionUs)&&e.sessionUs>=0));const pauseState=all.findIndex(e=>e.kind==='state'&&e.state==='pause');assert.ok(pauseState>all.findIndex(e=>e.kind==='marker'&&e.position==='pause'),'the pause marker is painted while still recording');
});
test('actual worker enforces popup/tab/origin/session authority and never acknowledges a failed durable save',async()=>{
 const extensionId='a'.repeat(32),tab={id:7,url:'https://example.com/dashboard'},local:Record<string,any>={},session:Record<string,any>={};let listener:Function|undefined,failSave=false,injections=0;
 const event=()=>({addListener:()=>{}});const storage=(data:Record<string,any>)=>({setAccessLevel:async()=>{},get:async(key:string)=>({[key]:structuredClone(data[key])}),set:async(value:Record<string,any>)=>{if(failSave)throw new Error('Fixture storage failure');Object.assign(data,structuredClone(value));},remove:async(key:string)=>{delete data[key];}});
 const chrome={runtime:{id:extensionId,getURL:(path:string)=>`chrome-extension://${extensionId}/${path}`,onMessage:{addListener:(fn:Function)=>{listener=fn;}},onStartup:event()},storage:{local:storage(local),session:storage(session)},action:{setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{},setTitle:async()=>{}},tabs:{query:async()=>[tab],sendMessage:async()=>({ok:true}),onRemoved:event(),onUpdated:event(),onActivated:event()},scripting:{executeScript:async()=>{injections++;}},alarms:{create:()=>{},onAlarm:event()}};
 const source=(await readFile(new URL('../apps/recorder-extension/background.js',import.meta.url),'utf8')).replace(/^import .*;\r?\n/gm,'');const context=vm.createContext({...protocol,chrome,installRecorder:()=>{},URL,AbortSignal,Date,crypto:{randomUUID:id},structuredClone,fetch:()=>{throw new Error('Unexpected network call in unpaired fixture');}});vm.runInContext(source,context);
 const send=(message:any,sender:any)=>new Promise<any>(resolve=>listener!(message,sender,resolve));const popup={id:extensionId,url:`chrome-extension://${extensionId}/popup.html`},content={id:extensionId,tab:{id:7},frameId:0,url:tab.url};
 assert.equal((await send({type:'START'},content)).ok,false);const started=await send({type:'START',savedPrevious:false},popup);assert.equal(started.ok,true);assert.equal(started.session.state,'RECORDING');assert.equal(injections,1);
 const sessionId=started.session.id,events=[{...raw(),sessionId}],batch={...message(events),sessionId};
 for(const sender of [{...content,tab:{id:8}},{...content,frameId:1},{...content,url:'https://foreign.example/dashboard'},{...content,id:'b'.repeat(32)}])assert.equal((await send(batch,sender)).ok,false);
 const accepted=await send(batch,content);assert.equal(accepted.ok,true);assert.equal(local.capture.events.length,1);
 failSave=true;assert.equal((await send({...batch,events:[{...raw(2),sessionId}]},content)).ok,false);failSave=false;assert.equal(local.capture.events.length,1);
 assert.equal((await send({type:'PAIR',base:'http://127.0.0.1:4317',code:'123456'},content)).ok,false);
 const paused=await send({type:'CONTROL',state:'PAUSED'},popup);assert.equal(paused.session.state,'PAUSED');assert.equal((await send({...batch,events:[{...raw(2),sessionId}]},content)).ok,false);
 const exported=await send({type:'EXPORT'},popup);assert.ok(CaptureSidecarSchema.safeParse(exported.sidecar).success);assert.equal(exported.sidecar.events.length,1);
});
class FixtureObsSocket extends EventTarget{
 sent:any[]=[];active=false;paused=false;dropControlResponse=false;closed=false;
 constructor(authenticated=true){super();queueMicrotask(()=>this.emit({op:0,d:{rpcVersion:1,...(authenticated?{authentication:{salt:'TEST_FIXTURE_SALT',challenge:'TEST_FIXTURE_CHALLENGE'}}:{})}}));}
 emit(value:unknown){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(value)}));}
 send(text:string){const frame=JSON.parse(text);this.sent.push(frame);queueMicrotask(()=>{
  if(frame.op===1){this.emit({op:2,d:{negotiatedRpcVersion:1}});return;}
  const {requestType,requestId}=frame.d;let responseData:unknown={};
  if(requestType==='GetVersion')responseData={obsVersion:'32.0.1',obsWebSocketVersion:'5.6.3',rpcVersion:1,availableRequests:['GetVersion','GetRecordStatus','StartRecord','StopRecord','PauseRecord','ResumeRecord']};
  if(requestType==='GetRecordStatus')responseData={outputActive:this.active,outputPaused:this.paused,outputTimecode:'00:00:01.000',outputDuration:1000,outputPath:'SEED_PRIVATE_PATH'};
  if(requestType==='StartRecord')this.active=true;if(requestType==='StopRecord')this.active=false;if(requestType==='PauseRecord')this.paused=true;if(requestType==='ResumeRecord')this.paused=false;
  if(this.dropControlResponse&&['StartRecord','StopRecord','PauseRecord','ResumeRecord'].includes(requestType))return;
  this.emit({op:7,d:{requestType,requestId,requestStatus:{result:true,code:100},responseData}});
 });}
 close(){if(!this.closed){this.closed=true;this.dispatchEvent(new Event('close'));}}
}
test('OBS is disconnected by default and refuses non-loopback or unauthenticated servers',async()=>{
 // Expected fixture vector independently computed using .NET SHA256, not the implementation.
 assert.equal(obsAuthentication('TEST_FIXTURE_PASSWORD','TEST_FIXTURE_SALT','TEST_FIXTURE_CHALLENGE'),'HeIrt7XB6gmbPO3R2HCk6QzSNRr3XE5L9sjbUmwpQic=');
 for(const url of ['ws://example.com:4455','ws://localhost:4455','ws://127.0.0.1:4455/secret','ws://user:password@127.0.0.1:4455'])assert.throws(()=>obsLoopbackUrl(url));
 const socket=new FixtureObsSocket(false),bridge=new ObsBridge({socketFactory:()=>socket});assert.equal(bridge.connectionStatus,'NOT_CONNECTED');await assert.rejects(bridge.connect('ws://127.0.0.1:4455','TEST_FIXTURE_PASSWORD'));assert.equal(bridge.connectionStatus,'NOT_CONNECTED');assert.equal(socket.sent.length,0);assert.equal(socket.closed,true);
});
test('OBS status is measured and sanitized; recording control requires explicit approval',async()=>{
 const socket=new FixtureObsSocket(),observations:any[]=[],bridge=new ObsBridge({socketFactory:()=>socket,onObservation:e=>observations.push(e)});
 const status=await bridge.connect('ws://127.0.0.1:4455','TEST_FIXTURE_PASSWORD');assert.equal(status.connectionStatus,'CONNECTED');assert.equal(status.mediaSync,'UNVERIFIED');assert.equal(status.durationUs,1_000_000);assert.equal(JSON.stringify(status).includes('SEED_PRIVATE_PATH'),false);assert.ok(status.receivedControllerUs>=status.sentControllerUs);
 await assert.rejects(bridge.control('START',id()),/authorization/);assert.equal(socket.sent.some(f=>f.d.requestType==='StartRecord'),false);
 socket.emit({op:5,d:{eventType:'RecordStateChanged',eventData:{outputActive:true,outputState:'OBS_WEBSOCKET_OUTPUT_STARTED',outputPath:'SEED_PRIVATE_PATH'}}});assert.equal(observations[0].kind,'RECORD_STATE');assert.equal(JSON.stringify(observations).includes('SEED_PRIVATE_PATH'),false);
 socket.emit({op:5,d:{eventType:'CurrentSceneCollectionChanging',eventData:{sceneCollectionName:'SEED_PRIVATE_SCENE'}}});await assert.rejects(bridge.getRecordStatus(),/changing scene collection/);assert.equal(observations[1].kind,'CALIBRATION_INVALIDATED');bridge.disconnect();assert.equal(bridge.connectionStatus,'NOT_CONNECTED');
});
test('OBS allowlisted control does not retry an unknown result or change unrelated settings',async()=>{
 const socket=new FixtureObsSocket();const approved=id();const bridge=new ObsBridge({socketFactory:()=>socket,timeoutMs:30,authorizeControl:r=>r.sessionId===approved});
 await bridge.connect('ws://127.0.0.1:4455','TEST_FIXTURE_PASSWORD');await assert.rejects(bridge.control('START',id()),/authorization/);const started=await bridge.control('START',approved);assert.equal(started.active,true);
 const paused=await bridge.control('PAUSE',approved);assert.equal(paused.paused,true);socket.dropControlResponse=true;await assert.rejects(bridge.control('RESUME',approved),/timed out/);assert.equal(socket.sent.filter(f=>f.d.requestType==='ResumeRecord').length,1);
 assert.ok(socket.sent.every(f=>f.op===1||['GetVersion','GetRecordStatus','StartRecord','PauseRecord','ResumeRecord'].includes(f.d.requestType)));bridge.disconnect();
});
