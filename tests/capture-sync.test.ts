import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {decodeMarkerFrame,markerBits,paintMarkerFrame,MARKER_POSITIONS} from '../packages/capture/marker.js';
import {type CaptureEvent,type ClockSample} from '../packages/capture/contracts.js';
import {buildEventEvidence,describeEvidence,detectMarkers,markerSearchWindows,obsEstimator,solveSync,type MarkerObservation} from '../packages/capture/sync.js';
import {analyzeSourceVisual,firstTargetChangeUs,detailChangeFraction} from '../packages/ingest/visual-analysis.js';
import {tools} from '../packages/core/media.js';
import {W,H,FPS,DURATION_S,clickVideoUs,changeVideoUs,encode,sessionEvents} from './capture-fixture.js';
// @ts-expect-error Raw MV3 JavaScript is intentionally shipped without a bundler.
import * as protocol from '../apps/recorder-extension/protocol.js';

const id=()=>randomUUID();
const body=(fn:Function)=>{const s=fn.toString();return s.slice(s.indexOf('{')).replace(/\s+/g,'');};

test('TEST_FIXTURE marker encoding is identical in the TypeScript detector, extension protocol and serialized recorder',async()=>{
 for(let i=0;i<500;i++){const code=Math.floor(Math.random()*65536),position=i%5,elapsed=Math.floor(Math.random()*9000);assert.deepEqual(protocol.markerBits(code,position,elapsed),markerBits(code,position,elapsed));}
 const recorder=(await readFile(new URL('../apps/recorder-extension/recorder.js',import.meta.url),'utf8')).replace(/\s+/g,'');
 assert.ok(recorder.includes(`functionmarkerBits(code,position,elapsedMs)${body(protocol.markerBits)}`),'recorder.js markerBits must match protocol.js verbatim');
 assert.deepEqual(protocol.MARKER_POSITIONS,[...MARKER_POSITIONS]);
});

test('TEST_FIXTURE marker decoder recovers code, position, elapsed time and the letterboxed viewport; rejects corruption',()=>{
 const width=1280,height=720;
 for(const [rect,corner] of [[{x:0,y:0,width:1280,height:720},40],[{x:140,y:90,width:1000,height:560},25],[{x:333,y:17,width:611,height:655},12]] as const){
  const frame=new Uint8Array(width*height*3).fill(90);const code=Math.floor(Math.random()*65536);
  paintMarkerFrame(frame,width,rect,code,'resume',1234,corner);const reading=decodeMarkerFrame(frame,width,height);
  assert.ok(reading);assert.equal(reading.code,code);assert.equal(reading.position,'resume');assert.equal(reading.elapsedMs,1234);assert.deepEqual(reading.rect,rect);assert.equal(reading.residualPixels,0);
 }
 assert.equal(decodeMarkerFrame(new Uint8Array(width*height*3).fill(90),width,height),null);
 const frame=new Uint8Array(width*height*3);paintMarkerFrame(frame,width,{x:0,y:0,width,height},4242,'start',10,40);
 // Flip one payload cell: the CRC must reject it rather than decode a wrong time.
 const x=Math.round(width*(0.2+0.03*5)+width*0.015),y=Math.round(height*0.46);const i=(y*width+x)*3;const v=frame[i]?0:255;for(let dy=-8;dy<8;dy++)for(let dx=-8;dx<8;dx++){const j=((y+dy)*width+x+dx)*3;frame[j]=frame[j+1]=frame[j+2]=v;}
 assert.equal(decodeMarkerFrame(frame,width,height),null);
 // Missing corner (cropped capture) is refused.
 const cropped=new Uint8Array(width*height*3);paintMarkerFrame(cropped,width,{x:0,y:0,width,height},1,'end',0,40);for(let yy=0;yy<60;yy++)for(let xx=width-60;xx<width;xx++){const j=(yy*width+xx)*3;cropped[j]=cropped[j+1]=cropped[j+2]=0;}
 assert.equal(decodeMarkerFrame(cropped,width,height),null);
});

test('TEST_FIXTURE end-to-end: markers found in an encoded video synchronize clicks to frames and video pixels',{timeout:240_000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-capture-sync-'));
 try{
  const path=join(root,'session.mp4');await encode(path);const {ffmpeg}=await tools('fixture');const sessionId=id(),sourceId=id();const {events}=sessionEvents(sessionId);
  const durationUs=DURATION_S*1e6;const windows=markerSearchWindows(events,durationUs,obsEstimator([],[]));
  const detected=await detectMarkers({ffmpeg,path,firstPtsUs:0,sourceWidth:W,sourceHeight:H,durationUs,windows});
  assert.equal(detected.observations.length,2);assert.ok(detected.observations.every(o=>o.fullResolution&&o.samples.length>=30));
  const result=solveSync({sessionId,sourceId,events,clockSamples:[],obs:[],durationUs,sourceWidth:W,sourceHeight:H,frameIntervalUs:1e6/FPS,observations:detected.observations,scan:{windows:detected.windows,scannedUs:detected.scannedUs,decodedFrames:detected.decodedFrames},provenance:'TEST_FIXTURE'});
  assert.equal(result.status,'SYNCHRONIZED',JSON.stringify(result.intervals));assert.equal(result.clockMaps.length,1);assert.ok(result.clockMaps[0].uncertaintyUs<=34_000);assert.ok(Math.abs(result.clockMaps[0].rate-1/(1+40e-6))<2e-4);
  assert.equal(result.spatialMaps.length,1);const r=result.spatialMaps[0].contentRect;assert.ok(Math.abs(r.x-80)<=1&&Math.abs(r.y-60)<=1&&Math.abs(r.width-800)<=2&&Math.abs(r.height-450)<=2,JSON.stringify(r));
  const visual=await analyzeSourceVisual(ffmpeg,{path,sha256:'0'.repeat(64),width:W,height:H,durationUs});
  const probe=(rect:{x:number;y:number;w:number;h:number}|null,fromUs:number,toUs:number)=>{const full={x:0,y:0,w:1,h:1};const t=firstTargetChangeUs(visual,rect??full,fromUs,toUs);if(t!==null)return t;return rect&&detailChangeFraction(visual,rect,fromUs,toUs)>=0.5?toUs:null;};
  const evidence=buildEventEvidence({result,events,clockSamples:[],obs:[],durationUs,sourceWidth:W,sourceHeight:H,outcomeProbe:probe,allowFixture:true});
  const click=evidence.find(e=>e.kind==='click')!;assert.equal(click.confidence,'SYNCHRONIZED');
  // First video frame able to show the click is within one capture frame plus display latency of the true time.
  assert.ok(Math.abs(click.videoUs!-clickVideoUs)<=50_000,`click at ${click.videoUs}`);
  assert.deepEqual(click.point?.space,'SOURCE_PIXELS');assert.ok(Math.abs(click.point!.x-480)<=2&&Math.abs(click.point!.y-285)<=2,JSON.stringify(click.point));
  assert.equal(click.outcome.status,'VISIBLE_CHANGE_AFTER_CLICK');assert.ok(click.outcome.changeAtUs!>=clickVideoUs&&click.outcome.changeAtUs!<=changeVideoUs+600_000);
  assert.match(describeEvidence(click),/CLICK on run \(button\) at x48\d y28\d \(video px\); confidence SYNCHRONIZED\..*confirm the result in the following frames/);
  assert.ok(evidence.every(e=>e.kind!=='marker'));
 }finally{await rm(root,{recursive:true,force:true});}
});

const obsOf=(sessionId:string)=>{const {clockId,events}=sessionEvents(sessionId);return {clockId,events};};
const observation=(code:number,position:'start'|'end',fromVideoUs:number,latencyUs=15_000):MarkerObservation=>({code,position,samples:Array.from({length:40},(_,k)=>({elapsedMs:Math.round(k*33.3),videoUs:fromVideoUs+Math.round(k*33_300)+latencyUs})),rect:{x:80,y:60,width:800,height:450},residualPixels:1,fullResolution:true});

test('TEST_FIXTURE fallbacks stay labelled: one marker is approximate, OBS-only is estimated, nothing is unsynchronized',()=>{
 const sessionId=id();const {clockId,events}=obsOf(sessionId);const common={sessionId,sourceId:id(),events,durationUs:8e6,sourceWidth:W,sourceHeight:H,frameIntervalUs:33_333,scan:null,provenance:'TEST_FIXTURE' as const};
 const start=events.find(e=>e.kind==='marker'&&e.position==='start') as Extract<CaptureEvent,{kind:'marker'}>;
 const one=solveSync({...common,clockSamples:[],obs:[],observations:[observation(start.code,'start',500_000)]});
 assert.equal(one.status,'PARTIAL');assert.equal(one.intervals[0].status,'APPROXIMATE');assert.match(one.intervals[0].reason,/drift is unmeasured/);
 const click=buildEventEvidence({result:one,events,clockSamples:[],obs:[],durationUs:8e6,sourceWidth:W,sourceHeight:H,allowFixture:true}).find(e=>e.kind==='click')!;assert.equal(click.confidence,'APPROXIMATE');assert.ok(click.uncertaintyUs!>=16_000);assert.equal(click.outcome.status,'NOT_CHECKED');
 // Controller samples + observed OBS start at controller time 10 s (page is 3.2 s ahead of video; controller = page + 6.8 s).
 const controllerClockId=id(),pageId=events[0].pageId;const samples:ClockSample[]=[{pageId,clockId,controllerClockId,sentUs:4_000_000,receivedUs:4_004_000,controllerUs:10_802_000}];
 const obs=[{state:'OBS_WEBSOCKET_OUTPUT_STARTED',controllerClockId,observedControllerUs:10_000_000}];
 const estimated=solveSync({...common,clockSamples:samples,obs,observations:[]});assert.equal(estimated.status,'ESTIMATED');
 const est=buildEventEvidence({result:estimated,events,clockSamples:samples,obs,durationUs:8e6,sourceWidth:W,sourceHeight:H}).find(e=>e.kind==='click')!;
 assert.equal(est.confidence,'ESTIMATED');assert.ok(Math.abs(est.videoUs!-clickVideoUs)<=5_000,String(est.videoUs));assert.ok(est.uncertaintyUs!>=300_000);assert.equal(est.point?.space,'VIEWPORT_CSS_UNCALIBRATED');
 // OBS paused before the click: the click is not in the video.
 const paused=[...obs,{state:'OBS_WEBSOCKET_OUTPUT_PAUSED',controllerClockId,observedControllerUs:12_000_000}];
 assert.equal(buildEventEvidence({result:solveSync({...common,clockSamples:samples,obs:paused,observations:[]}),events,clockSamples:samples,obs:paused,durationUs:8e6,sourceWidth:W,sourceHeight:H}).find(e=>e.kind==='click')!.confidence,'NOT_IN_VIDEO');
 const none=solveSync({...common,clockSamples:[],obs:[],observations:[]});assert.equal(none.status,'UNSYNCHRONIZED');assert.ok(none.limitations.some(l=>/not found/.test(l)));
 assert.equal(buildEventEvidence({result:none,events,clockSamples:[],obs:[],durationUs:8e6,sourceWidth:W,sourceHeight:H}).find(e=>e.kind==='click')!.videoUs,null);
});

test('TEST_FIXTURE markers that disagree (OBS paused inside an interval) never produce a synchronized clock map; fixtures need explicit opt-in',()=>{
 const sessionId=id();const {events}=obsOf(sessionId);const [s,e]=events.filter(x=>x.kind==='marker') as Extract<CaptureEvent,{kind:'marker'}>[];
 const common={sessionId,sourceId:id(),events,clockSamples:[],obs:[],durationUs:8e6,sourceWidth:W,sourceHeight:H,frameIntervalUs:33_333,scan:null,provenance:'TEST_FIXTURE' as const};
 const skewed=solveSync({...common,observations:[observation(s.code,'start',500_000),observation(e.code,'end',6_000_000-2_000_000)]});
 assert.equal(skewed.clockMaps.length,0);assert.equal(skewed.intervals[0].status,'APPROXIMATE');assert.match(skewed.intervals[0].reason,/disagree/);
 const good=solveSync({...common,observations:[observation(s.code,'start',500_000),observation(e.code,'end',6_000_000)]});assert.equal(good.status,'SYNCHRONIZED');
 // Without allowFixture a TEST_FIXTURE map cannot authorize exact timing or coordinates.
 const strict=buildEventEvidence({result:good,events,clockSamples:[],obs:[],durationUs:8e6,sourceWidth:W,sourceHeight:H}).find(x=>x.kind==='click')!;
 assert.notEqual(strict.confidence,'SYNCHRONIZED');assert.equal(strict.point?.space,'VIEWPORT_CSS_UNCALIBRATED');
});
