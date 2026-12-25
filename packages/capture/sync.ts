import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {ClockMapSchema,SpatialMapSchema,estimateControllerOffset,mapEventToSource,mapRectToSource,type ClockMap,type SpatialMap} from './calibration.js';
import type {CaptureEvent,ClockSample,CssRect} from './contracts.js';
import {decodeMarkerFrame,type MarkerFrameReading,type MarkerPosition} from './marker.js';

/**
 * Browser timestamp -> controller clock -> OBS recording observation -> visible marker verification -> video time.
 *
 * Markers are the only source of SYNCHRONIZED timing. Controller clock samples plus an observed OBS start give an
 * ESTIMATED time (used to aim the marker search and as a labelled fallback). Nothing here claims an action succeeded.
 */
export const SYNC_LIMITS=Object.freeze({
 edgeScanUs:120_000_000, predictedMarginUs:6_000_000, scanWidth:640, maxScanUs:20*60_000_000,
 /** Engineering allowance for OBS event delivery/encoder start latency; not a vendor figure. */
 obsObservationAllowanceUs:300_000,
 /** Clock drift assumed per microsecond of distance from a single marker when drift was not measured. */
 unmeasuredDriftPerUs:200e-6,
 maxRateError:0.002, synchronizedUncertaintyUs:100_000, synchronizedDriftUs:150_000,
 clickOutcomeWindowUs:4_000_000,
});

export type Window={startUs:number;endUs:number};
export type ScanFrame={videoUs:number;reading:MarkerFrameReading};
export type MarkerObservation={code:number;position:MarkerPosition;samples:{elapsedMs:number;videoUs:number}[];rect:CssRect;residualPixels:number;fullResolution:boolean};
export type ObsObservation={state:string;controllerClockId:string;observedControllerUs:number;basis?:'OBS_EVENT'|'RECORD_STATUS_DURATION'};
export type Confidence='SYNCHRONIZED'|'APPROXIMATE'|'ESTIMATED'|'UNSYNCHRONIZED'|'NOT_IN_VIDEO';

// ---------------------------------------------------------------- media scanning

const median=(values:number[])=>{const s=[...values].sort((a,b)=>a-b);return s.length%2?s[(s.length-1)/2]:(s[s.length/2-1]+s[s.length/2])/2;};
export function mergeWindows(windows:Window[],durationUs:number):Window[]{
 const clamped=windows.map(w=>({startUs:Math.max(0,Math.floor(w.startUs)),endUs:Math.min(durationUs,Math.ceil(w.endUs))})).filter(w=>w.endUs>w.startUs).sort((a,b)=>a.startUs-b.startUs);
 const out:Window[]=[];for(const w of clamped){const last=out.at(-1);if(last&&w.startUs<=last.endUs)last.endUs=Math.max(last.endUs,w.endUs);else out.push({...w});}return out;
}

/** Decodes the windows with FFmpeg (absolute timestamps kept) and reads every frame for a marker. */
export async function scanMarkerWindows(options:{ffmpeg:string;path:string;firstPtsUs:number;sourceWidth:number;sourceHeight:number;windows:Window[];scanWidth?:number;signal?:AbortSignal;timeoutMs?:number}):Promise<{frames:ScanFrame[];decodedFrames:number}>{
 const width=Math.min(options.sourceWidth,Math.max(64,options.scanWidth??SYNC_LIMITS.scanWidth)),height=Math.max(2,Math.round(options.sourceHeight*width/options.sourceWidth/2)*2),scale=options.sourceWidth/width,frameBytes=width*height*3;
 const frames:ScanFrame[]=[];let decodedFrames=0;
 for(const window of options.windows){
  const args=['-hide_banner','-nostdin','-loglevel','info','-ss',((options.firstPtsUs+window.startUs)/1e6).toFixed(6),'-t',((window.endUs-window.startUs)/1e6).toFixed(6),'-copyts','-i',options.path,'-map','0:v:0','-an','-sn','-vf',`scale=${width}:${height}:flags=area,format=rgb24,showinfo`,'-fps_mode','passthrough','-f','rawvideo','pipe:1'];
  const readings=new Map<number,MarkerFrameReading>(),pts:number[]=[];
  await new Promise<void>((resolve,reject)=>{
   const child=spawn(options.ffmpeg,args,{windowsHide:true,stdio:['ignore','pipe','pipe']});let pending:Buffer=Buffer.alloc(0),index=0,stderrTail='',line='',settled=false;
   const kill=()=>{if(!child.killed)child.kill();};const timer=setTimeout(()=>{kill();done(new Error('Marker scan exceeded its time limit.'));},options.timeoutMs??10*60_000);
   const done=(error?:Error)=>{if(settled)return;settled=true;clearTimeout(timer);options.signal?.removeEventListener('abort',abort);if(error)reject(error);else resolve();};
   const abort=()=>{kill();done(new Error('Marker scan cancelled.'));};options.signal?.addEventListener('abort',abort,{once:true});if(options.signal?.aborted)abort();
   child.stdout.on('data',(chunk:Buffer)=>{pending=pending.length?Buffer.concat([pending,chunk]):chunk;while(pending.length>=frameBytes){const reading=decodeMarkerFrame(new Uint8Array(pending.buffer,pending.byteOffset,frameBytes),width,height);if(reading)readings.set(index,reading);index++;pending=pending.subarray(frameBytes);}});
   child.stderr.on('data',(chunk:Buffer)=>{const text=line+chunk.toString();const lines=text.split(/\r?\n/);line=lines.pop()??'';for(const l of lines){const m=/\bn:\s*\d+\s+pts:\s*-?\d+\s+pts_time:(-?[\d.]+)/.exec(l);if(m)pts.push(Math.round(Number(m[1])*1e6));else stderrTail=(stderrTail+l+'\n').slice(-1000);}});
   child.on('error',error=>done(error));
   child.on('close',code=>{decodedFrames+=index;if(code!==0)done(new Error(`Marker scan decode failed (exit ${code}).`));else if(pts.length<index)done(new Error('Frame timestamps were not reported for every decoded frame.'));else done();});
  });
  for(const [i,reading] of readings){const r=reading.rect;frames.push({videoUs:pts[i]-options.firstPtsUs,reading:{...reading,rect:{x:r.x*scale,y:r.y*scale,width:r.width*scale,height:r.height*scale},residualPixels:reading.residualPixels*scale}});}
 }
 return {frames,decodedFrames};
}

/** Groups marker frames by code/position; each distinct elapsed value keeps its first (earliest displayed) frame. */
export function groupMarkerFrames(frames:ScanFrame[],fullResolution:boolean):MarkerObservation[]{
 const groups=new Map<string,ScanFrame[]>();for(const f of frames){const key=`${f.reading.code}:${f.reading.position}`;groups.set(key,[...(groups.get(key)??[]),f]);}
 return [...groups.values()].map(list=>{
  const first=new Map<number,number>();for(const f of list.sort((a,b)=>a.videoUs-b.videoUs))if(!first.has(f.reading.elapsedMs))first.set(f.reading.elapsedMs,f.videoUs);
  const best=list.reduce((a,b)=>a.reading.residualPixels<=b.reading.residualPixels?a:b);
  return {code:list[0].reading.code,position:list[0].reading.position,samples:[...first].map(([elapsedMs,videoUs])=>({elapsedMs,videoUs})).sort((a,b)=>a.elapsedMs-b.elapsedMs),rect:best.reading.rect,residualPixels:best.reading.residualPixels,fullResolution};
 });
}

/** Two passes: coarse downscaled scan of the search windows, then full-resolution re-read around each found marker. */
export async function detectMarkers(options:{ffmpeg:string;path:string;firstPtsUs:number;sourceWidth:number;sourceHeight:number;durationUs:number;windows:Window[];signal?:AbortSignal}){
 const windows=mergeWindows(options.windows,options.durationUs);const scannedUs=windows.reduce((s,w)=>s+w.endUs-w.startUs,0);
 if(scannedUs>SYNC_LIMITS.maxScanUs)throw new Error('Marker search windows exceed the bounded scan limit.');
 const coarse=await scanMarkerWindows({...options,windows});const found=groupMarkerFrames(coarse.frames,false);
 const refined:MarkerObservation[]=[];let decodedFrames=coarse.decodedFrames;
 for(const marker of found){
  const span={startUs:marker.samples[0].videoUs-200_000,endUs:marker.samples.at(-1)!.videoUs+200_000};
  try{const full=await scanMarkerWindows({...options,windows:mergeWindows([span],options.durationUs),scanWidth:options.sourceWidth});decodedFrames+=full.decodedFrames;const exact=groupMarkerFrames(full.frames,true).find(m=>m.code===marker.code&&m.position===marker.position);refined.push(exact??marker);}
  catch{refined.push(marker);}
 }
 return {observations:refined,windows,scannedUs,decodedFrames};
}

// ---------------------------------------------------------------- solving

type MarkerEvent=Extract<CaptureEvent,{kind:'marker'}>;
export type MarkerResult={markerId:string;code:number;position:MarkerPosition;clockId:string;intervalId:string;sessionUs:number;found:boolean;videoUs:number|null;offsetUs:number|null;uncertaintyUs:number|null;samples:number;residualPixels:number|null;rect:CssRect|null;estimateErrorUs:number|null};
export type IntervalResult={clockId:string;intervalId:string;status:Exclude<Confidence,'NOT_IN_VIDEO'>;markerIds:string[];offsetUs:number|null;rate:number|null;uncertaintyUs:number|null;driftUs:number|null;reason:string};
export type SyncResult={schemaVersion:'1.0';id:string;sessionId:string;sourceId:string;createdAt:string;provenance:'VERIFIED_MEDIA_MARKERS'|'TEST_FIXTURE';status:'SYNCHRONIZED'|'PARTIAL'|'ESTIMATED'|'UNSYNCHRONIZED';markers:MarkerResult[];intervals:IntervalResult[];clockMaps:ClockMap[];spatialMaps:SpatialMap[];scan:{windows:Window[];scannedUs:number;decodedFrames:number}|null;limitations:string[]};
export type SyncInput={sessionId:string;sourceId:string;events:CaptureEvent[];clockSamples:ClockSample[];obs:ObsObservation[];durationUs:number;sourceWidth:number;sourceHeight:number;frameIntervalUs:number;observations:MarkerObservation[];scan:SyncResult['scan'];provenance?:'VERIFIED_MEDIA_MARKERS'|'TEST_FIXTURE';now?:string};

/** Page clock -> estimated video time through controller samples and the observed OBS start/pause/resume. */
export function obsEstimator(clockSamples:ClockSample[],obs:ObsObservation[]){
 // A controller restart changes its clock; only samples sharing a controller clock with OBS observations are usable.
 const observed=new Set(obs.map(o=>o.controllerClockId)),offsets=new Map<string,{offsetUs:number;uncertaintyUs:number;controllerClockId:string}>();
 const groups=new Map<string,ClockSample[]>();for(const s of clockSamples)if(observed.has(s.controllerClockId)){const k=`${s.clockId}:${s.pageId}:${s.controllerClockId}`;groups.set(k,[...(groups.get(k)??[]),s]);}
 for(const samples of groups.values()){try{const o={...estimateControllerOffset(samples),controllerClockId:samples[0].controllerClockId};const prior=offsets.get(samples[0].clockId);if(!prior||o.uncertaintyUs<prior.uncertaintyUs)offsets.set(samples[0].clockId,o);}catch{/* Inconsistent samples cannot estimate. */}}
 return (clockId:string,monotonicUs:number):{videoUs:number;uncertaintyUs:number}|'NOT_IN_VIDEO'|null=>{
  const o=offsets.get(clockId);if(!o)return null;const events=obs.filter(e=>e.controllerClockId===o.controllerClockId).sort((a,b)=>a.observedControllerUs-b.observedControllerUs);
  const controllerUs=monotonicUs+o.offsetUs;let startedAt:number|null=null,pausedTotal=0,pausedAt:number|null=null;
  for(const e of events){if(e.observedControllerUs>controllerUs)break;if(e.state==='OBS_WEBSOCKET_OUTPUT_STARTED'){startedAt=e.observedControllerUs;pausedTotal=0;pausedAt=null;}else if(e.state==='OBS_WEBSOCKET_OUTPUT_PAUSED'&&startedAt!==null)pausedAt=e.observedControllerUs;else if(e.state==='OBS_WEBSOCKET_OUTPUT_RESUMED'&&pausedAt!==null){pausedTotal+=e.observedControllerUs-pausedAt;pausedAt=null;}else if(['OBS_WEBSOCKET_OUTPUT_STOPPED','OBS_WEBSOCKET_OUTPUT_STOPPING'].includes(e.state)){startedAt=null;}}
  if(startedAt===null){return events.some(e=>e.state==='OBS_WEBSOCKET_OUTPUT_STARTED')?'NOT_IN_VIDEO':null;}
  if(pausedAt!==null)return 'NOT_IN_VIDEO';
  return {videoUs:controllerUs-startedAt-pausedTotal,uncertaintyUs:o.uncertaintyUs+SYNC_LIMITS.obsObservationAllowanceUs};
 };
}

/** Where to look for markers: predicted positions when an estimate exists, else the first/last edge of the video. */
export function markerSearchWindows(events:CaptureEvent[],durationUs:number,estimate:ReturnType<typeof obsEstimator>):Window[]{
 const windows:Window[]=[];let unknown=false;
 for(const m of events.filter((e):e is MarkerEvent=>e.kind==='marker')){const p=estimate(m.clockId,m.monotonicUs);if(p&&p!=='NOT_IN_VIDEO')windows.push({startUs:p.videoUs-SYNC_LIMITS.predictedMarginUs,endUs:p.videoUs+SYNC_LIMITS.predictedMarginUs+2_000_000});else unknown=true;}
 if(unknown||!windows.length)windows.push({startUs:0,endUs:SYNC_LIMITS.edgeScanUs},{startUs:durationUs-SYNC_LIMITS.edgeScanUs,endUs:durationUs});
 return mergeWindows(windows,durationUs);
}
/** Second-pass windows for markers still missing, predicted from found markers through the shared session clock. */
export function followUpWindows(events:CaptureEvent[],observations:MarkerObservation[],durationUs:number,searched:Window[]):Window[]{
 const markers=events.filter((e):e is MarkerEvent=>e.kind==='marker');const found=markers.map(m=>({m,o:observations.find(o=>o.code===m.code&&o.position===m.position)})).filter(x=>x.o);
 if(!found.length)return [];const out:Window[]=[];
 for(const m of markers){if(found.some(f=>f.m.markerId===m.markerId))continue;const near=found.reduce((a,b)=>Math.abs(a.m.sessionUs-m.sessionUs)<=Math.abs(b.m.sessionUs-m.sessionUs)?a:b);const v=near.o!.samples[0].videoUs+(m.sessionUs-near.m.sessionUs);
  const w={startUs:v-SYNC_LIMITS.predictedMarginUs,endUs:v+SYNC_LIMITS.predictedMarginUs+2_000_000};if(!searched.some(s=>s.startUs<=w.startUs&&s.endUs>=w.endUs))out.push(w);}
 return mergeWindows(out,durationUs);
}

export function solveSync(input:SyncInput):SyncResult{
 const provenance=input.provenance??'VERIFIED_MEDIA_MARKERS',createdAt=input.now??new Date().toISOString(),limitations:string[]=[];
 const estimate=obsEstimator(input.clockSamples,input.obs);
 const markers:MarkerResult[]=input.events.filter((e):e is MarkerEvent=>e.kind==='marker').map(m=>{
  const o=input.observations.find(x=>x.code===m.code&&x.position===m.position);const est=estimate(m.clockId,m.monotonicUs);
  const base={markerId:m.markerId,code:m.code,position:m.position,clockId:m.clockId,intervalId:m.intervalId,sessionUs:m.sessionUs};
  if(!o||o.samples.length<3)return {...base,found:false,videoUs:null,offsetUs:null,uncertaintyUs:null,samples:o?.samples.length??0,residualPixels:null,rect:null,estimateErrorUs:null};
  const offsets=o.samples.map(s=>s.videoUs-(m.monotonicUs+s.elapsedMs*1000));const offsetUs=Math.round(median(offsets));
  const uncertaintyUs=Math.ceil(Math.max(input.frameIntervalUs/2,(Math.max(...offsets)-Math.min(...offsets))/2));const videoUs=m.monotonicUs+offsetUs;
  return {...base,found:true,videoUs,offsetUs,uncertaintyUs,samples:o.samples.length,residualPixels:o.fullResolution?o.residualPixels:null,rect:o.rect,estimateErrorUs:est&&est!=='NOT_IN_VIDEO'?Math.round(est.videoUs-videoUs):null};
 });
 const keys=new Map<string,{clockId:string;intervalId:string;events:CaptureEvent[]}>();
 for(const e of input.events){const k=`${e.clockId}:${e.intervalId}`;if(!keys.has(k))keys.set(k,{clockId:e.clockId,intervalId:e.intervalId,events:[]});keys.get(k)!.events.push(e);}
 const intervals:IntervalResult[]=[],clockMaps:ClockMap[]=[],spatialMaps:SpatialMap[]=[];
 for(const {clockId,intervalId,events} of keys.values()){
  const found=markers.filter(m=>m.found&&m.clockId===clockId&&m.intervalId===intervalId).map(m=>({m,e:events.find(e=>e.kind==='marker'&&e.markerId===m.markerId) as MarkerEvent})).sort((a,b)=>a.e.monotonicUs-b.e.monotonicUs);
  const base={clockId,intervalId,markerIds:found.map(f=>f.m.markerId)};
  if(found.length>=2){
   const a=found[0],b=found.at(-1)!;const span=b.e.monotonicUs-a.e.monotonicUs;const rate=span>0?1+(b.m.offsetUs!-a.m.offsetUs!)/span:1;const driftUs=Math.abs(b.m.offsetUs!-a.m.offsetUs!),uncertaintyUs=Math.max(a.m.uncertaintyUs!,b.m.uncertaintyUs!);
   if(span<=0||Math.abs(rate-1)>SYNC_LIMITS.maxRateError){intervals.push({...base,status:'APPROXIMATE',offsetUs:a.m.offsetUs,rate:null,uncertaintyUs:driftUs,driftUs,reason:`Visible markers disagree by ${Math.round(driftUs/1000)} ms: the recording was probably paused, trimmed or restarted inside this interval. Each event uses its nearest marker.`});}
   else{
    const firstUs=Math.min(...events.map(e=>e.monotonicUs)),lastUs=Math.max(...events.map(e=>e.monotonicUs));
    let fromUs=Math.min(firstUs,a.e.monotonicUs);const vA=a.e.monotonicUs+a.m.offsetUs!;if(vA-(a.e.monotonicUs-fromUs)*rate<0)fromUs=a.e.monotonicUs-Math.floor(vA/rate);
    const toUs=Math.max(lastUs,b.e.monotonicUs)+1;const status=uncertaintyUs<=SYNC_LIMITS.synchronizedUncertaintyUs&&driftUs<=SYNC_LIMITS.synchronizedDriftUs?'SYNCHRONIZED':'APPROXIMATE';
    clockMaps.push(ClockMapSchema.parse({schemaVersion:'1.0',id:randomUUID(),sessionId:input.sessionId,sourceId:input.sourceId,clockId,intervalId,createdAt,provenance,fromUs,toUs,sourceStartUs:Math.max(0,Math.round(vA-(a.e.monotonicUs-fromUs)*rate)),rate,uncertaintyUs,endpointDriftUs:driftUs,markerEvidenceIds:[a.m.markerId,b.m.markerId]}));
    intervals.push({...base,status,offsetUs:a.m.offsetUs,rate,uncertaintyUs,driftUs,reason:status==='SYNCHRONIZED'?`Two visible markers matched the recording (±${Math.round(uncertaintyUs/1000)} ms, drift ${Math.round(driftUs/1000)} ms).`:'Markers matched but uncertainty or drift exceeds the exact-timing limits.'});
   }
  }else if(found.length===1)intervals.push({...base,status:'APPROXIMATE',offsetUs:found[0].m.offsetUs,rate:null,uncertaintyUs:found[0].m.uncertaintyUs,driftUs:null,reason:'Only one visible marker was found for this interval, so clock drift is unmeasured.'});
  else{const probe=events.map(e=>estimate(clockId,e.monotonicUs)).find(p=>p&&p!=='NOT_IN_VIDEO');intervals.push(probe&&probe!=='NOT_IN_VIDEO'?{...base,status:'ESTIMATED',offsetUs:null,rate:null,uncertaintyUs:probe.uncertaintyUs,driftUs:null,reason:'No visible marker found; times are estimated from controller clock samples and the observed OBS start. Not frame-verified.'}:{...base,status:'UNSYNCHRONIZED',offsetUs:null,rate:null,uncertaintyUs:null,driftUs:null,reason:'No visible marker and no OBS/controller observation for this interval.'});}
  // Spatial: one full-resolution marker per capture revision; its four corners are the viewport inside the frame.
  for(const f of found){const o=f.m;if(o.rect===null||o.residualPixels===null)continue;const rev=f.e.captureRevision;if(spatialMaps.some(s=>s.clockId===clockId&&s.intervalId===intervalId&&s.captureRevision===rev))continue;
   const same=events.filter(e=>e.captureRevision===rev);const rect={x:Math.max(0,o.rect.x),y:Math.max(0,o.rect.y),width:Math.min(o.rect.width,input.sourceWidth-Math.max(0,o.rect.x)),height:Math.min(o.rect.height,input.sourceHeight-Math.max(0,o.rect.y))};
   const parsed=SpatialMapSchema.safeParse({schemaVersion:'1.0',id:randomUUID(),sessionId:input.sessionId,sourceId:input.sourceId,clockId,intervalId,captureRevision:rev,createdAt,provenance,viewport:f.e.viewport,fromUs:Math.min(...same.map(e=>e.monotonicUs)),toUs:Math.max(...same.map(e=>e.monotonicUs))+1,sourceWidth:input.sourceWidth,sourceHeight:input.sourceHeight,contentRect:rect,residualPixels:o.residualPixels,markerEvidenceIds:[o.markerId]});
   if(parsed.success)spatialMaps.push(parsed.data);}
 }
 const withEvents=intervals.filter(i=>keys.get(`${i.clockId}:${i.intervalId}`)!.events.some(e=>e.kind!=='marker'));
 const status=withEvents.length&&withEvents.every(i=>i.status==='SYNCHRONIZED')?'SYNCHRONIZED':withEvents.some(i=>i.status==='SYNCHRONIZED'||i.status==='APPROXIMATE')?'PARTIAL':withEvents.some(i=>i.status==='ESTIMATED')?'ESTIMATED':'UNSYNCHRONIZED';
 if(!markers.length)limitations.push('The sidecar contains no calibration markers.');
 if(markers.some(m=>!m.found))limitations.push(`${markers.filter(m=>!m.found).length} of ${markers.length} markers were not found in the video (not recorded, covered, cropped or outside the searched windows).`);
 if(!spatialMaps.length)limitations.push('No full-resolution marker geometry: click coordinates stay in browser viewport pixels.');
 if(!input.obs.length)limitations.push('No OBS recording observation was recorded for this session.');
 return {schemaVersion:'1.0',id:randomUUID(),sessionId:input.sessionId,sourceId:input.sourceId,createdAt,provenance,status,markers,intervals,clockMaps,spatialMaps,scan:input.scan,limitations};
}

// ---------------------------------------------------------------- evidence

export type OutcomeProbe=(rect:{x:number;y:number;w:number;h:number}|null,fromUs:number,toUs:number)=>number|null;
export type EventEvidence={sequence:number;kind:CaptureEvent['kind'];sessionUs:number;videoUs:number|null;confidence:Confidence;uncertaintyUs:number|null;
 target:{role:string;label:string;limitation:string}|null;point:{x:number;y:number;space:'SOURCE_PIXELS'|'VIEWPORT_CSS_UNCALIBRATED'}|null;rect:{x:number;y:number;width:number;height:number;space:'SOURCE_PIXELS'|'VIEWPORT_CSS_UNCALIBRATED'}|null;
 detail:string;outcome:{status:'NOT_APPLICABLE'|'VISIBLE_CHANGE_AFTER_CLICK'|'NO_VISIBLE_CHANGE_DETECTED'|'NOT_CHECKED';changeAtUs:number|null;verifyWindowUs:Window|null;note:string};suggestedFrameTimesUs:number[]};

export function eventTime(result:SyncResult,event:CaptureEvent,allowFixture=false,estimate?:ReturnType<typeof obsEstimator>):{videoUs:number|null;confidence:Confidence;uncertaintyUs:number|null}{
 const interval=result.intervals.find(i=>i.clockId===event.clockId&&i.intervalId===event.intervalId);if(!interval)return {videoUs:null,confidence:'UNSYNCHRONIZED',uncertaintyUs:null};
 const inVideo=(v:number,u:number|null,confidence:Confidence)=>v<0?{videoUs:null,confidence:'NOT_IN_VIDEO' as Confidence,uncertaintyUs:null}:{videoUs:Math.round(v),confidence,uncertaintyUs:u};
 const map=result.clockMaps.find(m=>m.clockId===event.clockId&&m.intervalId===event.intervalId);
 if(map){try{return {videoUs:mapEventToSource(map,event,allowFixture),confidence:'SYNCHRONIZED',uncertaintyUs:map.uncertaintyUs};}catch{if(event.monotonicUs<map.fromUs)return {videoUs:null,confidence:'NOT_IN_VIDEO',uncertaintyUs:null};const v=map.sourceStartUs+(event.monotonicUs-map.fromUs)*map.rate;return inVideo(v,map.uncertaintyUs+map.endpointDriftUs,'APPROXIMATE');}}
 if(interval.status==='APPROXIMATE'){const near=result.markers.filter(m=>m.found&&interval.markerIds.includes(m.markerId));if(!near.length)return {videoUs:null,confidence:'UNSYNCHRONIZED',uncertaintyUs:null};
  const markerEvents=near.map(m=>({m,distance:Math.abs(m.sessionUs-event.sessionUs)})).sort((a,b)=>a.distance-b.distance)[0];const offset=markerEvents.m.offsetUs!;return inVideo(event.monotonicUs+offset,Math.ceil(markerEvents.m.uncertaintyUs!+(interval.driftUs??0)+markerEvents.distance*SYNC_LIMITS.unmeasuredDriftPerUs),'APPROXIMATE');}
 if(interval.status==='ESTIMATED'&&estimate){const p=estimate(event.clockId,event.monotonicUs);if(p==='NOT_IN_VIDEO')return {videoUs:null,confidence:'NOT_IN_VIDEO',uncertaintyUs:null};if(p)return inVideo(p.videoUs,p.uncertaintyUs,'ESTIMATED');}
 return {videoUs:null,confidence:'UNSYNCHRONIZED',uncertaintyUs:null};
}

export function buildEventEvidence(input:{result:SyncResult;events:CaptureEvent[];clockSamples:ClockSample[];obs:ObsObservation[];durationUs:number;sourceWidth:number;sourceHeight:number;outcomeProbe?:OutcomeProbe;allowFixture?:boolean;limit?:number}):EventEvidence[]{
 const estimate=obsEstimator(input.clockSamples,input.obs);const out:EventEvidence[]=[];
 for(const event of input.events){
  if(event.kind==='marker')continue;
  let {videoUs,confidence,uncertaintyUs}=eventTime(input.result,event,input.allowFixture,estimate);if(videoUs!==null&&videoUs>input.durationUs){videoUs=null;confidence='NOT_IN_VIDEO';uncertaintyUs=null;}
  const spatial=input.result.spatialMaps.find(m=>m.clockId===event.clockId&&m.intervalId===event.intervalId&&m.captureRevision===event.captureRevision);
  const toSource=(r:CssRect)=>{if(!spatial)return null;try{return mapRectToSource(spatial,{...event,rect:r},input.allowFixture);}catch{return null;}};
  let target=null,point=null,rect=null,detail:string=event.kind;
  if(event.kind==='click'){
   target={role:event.target.role,label:event.target.label,limitation:event.target.limitation};
   const p=toSource({x:Math.min(event.x,event.viewport.width-1),y:Math.min(event.y,event.viewport.height-1),width:1,height:1});point=p?{x:Math.round(p.x),y:Math.round(p.y),space:'SOURCE_PIXELS' as const}:{x:Math.round(event.x),y:Math.round(event.y),space:'VIEWPORT_CSS_UNCALIBRATED' as const};
   if(event.target.rect){const inside={x:Math.max(0,event.target.rect.x),y:Math.max(0,event.target.rect.y),width:0,height:0};inside.width=Math.min(event.target.rect.x+event.target.rect.width,event.viewport.width)-inside.x;inside.height=Math.min(event.target.rect.y+event.target.rect.height,event.viewport.height)-inside.y;
    const r=inside.width>0&&inside.height>0?toSource(inside):null;rect=r?{x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height),space:'SOURCE_PIXELS' as const}:{x:Math.round(event.target.rect.x),y:Math.round(event.target.rect.y),width:Math.round(event.target.rect.width),height:Math.round(event.target.rect.height),space:'VIEWPORT_CSS_UNCALIBRATED' as const};}
   detail=`CLICK on ${event.target.label} (${event.target.role})${event.target.limitation!=='none'?`, limitation ${event.target.limitation}`:''}`;
  }else if(event.kind==='route')detail=`ROUTE ${event.pathname}`;else if(event.kind==='scroll')detail=`SCROLL to ${Math.round(event.x)},${Math.round(event.y)}`;else if(event.kind==='state')detail=`CAPTURE ${event.state.toUpperCase()}`;else if(event.kind==='visibility')detail=`TAB ${event.state.toUpperCase()}`;else if(event.kind==='focus')detail=event.focused?'WINDOW FOCUSED':'WINDOW BLURRED';else if(event.kind==='resize')detail=`VIEWPORT ${event.viewport.width}x${event.viewport.height} @${event.viewport.dpr}x`;
  let outcome:EventEvidence['outcome']={status:'NOT_APPLICABLE',changeAtUs:null,verifyWindowUs:null,note:''};const suggested:number[]=[];
  if(event.kind==='click'){
   if(videoUs===null)outcome={status:'NOT_CHECKED',changeAtUs:null,verifyWindowUs:null,note:'No video time for this click; its outcome cannot be located.'};
   else{const window={startUs:videoUs,endUs:Math.min(input.durationUs,videoUs+SYNC_LIMITS.clickOutcomeWindowUs)};const norm=rect?.space==='SOURCE_PIXELS'?{x:rect.x/input.sourceWidth,y:rect.y/input.sourceHeight,w:rect.width/input.sourceWidth,h:rect.height/input.sourceHeight}:null;
    const change=input.outcomeProbe?input.outcomeProbe(norm,window.startUs,window.endUs):undefined;
    outcome=change===undefined?{status:'NOT_CHECKED',changeAtUs:null,verifyWindowUs:window,note:'No local screen analysis available. Inspect the frames after the click.'}:change===null?{status:'NO_VISIBLE_CHANGE_DETECTED',changeAtUs:null,verifyWindowUs:window,note:'No screen change detected after the click. It may have failed, been slow, or changed something too small to detect: inspect the frames.'}:{status:'VISIBLE_CHANGE_AFTER_CLICK',changeAtUs:Math.max(videoUs,Math.round(change)),verifyWindowUs:window,note:'The screen changed after the click. A change is not proof the action succeeded: inspect the frames to confirm the intended result appeared.'};
    for(const t of [videoUs-300_000,videoUs+500_000,videoUs+1_500_000,outcome.changeAtUs!==null?outcome.changeAtUs+300_000:videoUs+3_000_000])if(t>=0&&t<input.durationUs&&!suggested.includes(t))suggested.push(Math.round(t));}
  }
  out.push({sequence:event.sequence,kind:event.kind,sessionUs:event.sessionUs,videoUs,confidence,uncertaintyUs,target,point,rect,detail,outcome,suggestedFrameTimesUs:suggested});
 }
 const limit=input.limit??2000;return out.length>limit?out.slice(0,limit):out;
}

/** One line per event, the form given to the Director. */
export function describeEvidence(e:EventEvidence){
 const at=e.videoUs===null?'video time unknown':`video ${(e.videoUs/1e6).toFixed(2)}s${e.uncertaintyUs!==null?` ±${Math.round(e.uncertaintyUs/1000)}ms`:''}`;
 const where=e.point?` at x${e.point.x} y${e.point.y}${e.point.space==='SOURCE_PIXELS'?' (video px)':' (browser px, uncalibrated)'}`:'';
 const outcome=e.kind==='click'?` Outcome: ${e.outcome.status.replaceAll('_',' ').toLowerCase()}. A click proves only that the user clicked; confirm the result in the following frames.`:'';
 return `${at}; session ${(e.sessionUs/1e6).toFixed(3)}s; ${e.detail}${where}; confidence ${e.confidence}.${outcome}`.slice(0,2000);
}
