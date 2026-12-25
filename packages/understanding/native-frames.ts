import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {realpath,stat} from 'node:fs/promises';
import path from 'node:path';
import {StringDecoder} from 'node:string_decoder';
import {MAX_FRAMES,inspectStreams,inventoryFrames,parseFrameLine,roundedUs,type DecodedFrame,type FrameInventory,type StreamInventory} from '../ingest/model.js';
import {EvidenceError,validateSource,type SourceDescription} from './logic.js';
import type {CommandEvidence,Executables,MediaRunner} from './extract.js';

export interface NativeEvidenceSource {source:SourceDescription;inventory:FrameInventory;commands:CommandEvidence[]}
const inside=(root:string,target:string)=>{const relative=path.relative(root,target);return relative!==''&&relative!=='..'&&!relative.startsWith(`..${path.sep}`)&&!path.isAbsolute(relative);};
async function hash(file:string,signal?:AbortSignal){const value=createHash('sha256');for await(const chunk of createReadStream(file)){if(signal?.aborted)throw new EvidenceError('CANCELLED','Frame inventory cancelled.');value.update(chunk);}return value.digest('hex');}

/** Stream the native inventory, bounded by frame count, bytes, line size and time. */
async function decodedFrames(file:string,exe:string,stream:StreamInventory,signal?:AbortSignal,timeoutMs=30*60_000){
  if(signal?.aborted)throw new EvidenceError('CANCELLED','Frame inventory cancelled.');
  const args=['-v','error','-protocol_whitelist','file,pipe','-select_streams',String(stream.videoIndex),'-show_frames','-show_entries','frame=best_effort_timestamp,duration,pkt_duration','-of','compact=p=0:nk=0',file];
  const env:NodeJS.ProcessEnv={};for(const key of ['SystemRoot','WINDIR','PATH','TEMP','TMP'])if(process.env[key])env[key]=process.env[key];
  const startedAtUtc=new Date().toISOString(),started=Date.now(),frames:DecodedFrame[]=[],digest=createHash('sha256'),decoder=new StringDecoder('utf8');
  const child=spawn(exe,args,{shell:false,windowsHide:true,env,stdio:['ignore','pipe','pipe']});let pending='',bytes=0,stderr='',failure:Error|null=null;
  const stop=(error:Error)=>{failure??=error;child.kill();},abort=()=>stop(new EvidenceError('CANCELLED','Frame inventory cancelled.'));
  const line=(value:string)=>{const frame=parseFrameLine(value);if(frame){frames.push(frame);if(frames.length>MAX_FRAMES)throw new EvidenceError('FRAME_LIMIT','The decoded frame inventory exceeded its bound.');}};
  child.stdout.on('data',(chunk:Buffer)=>{if(failure)return;try{bytes+=chunk.length;if(bytes>192*1024*1024)throw new EvidenceError('FRAME_LIMIT','The native inventory exceeded its byte bound.');digest.update(chunk);pending+=decoder.write(chunk);let split:number;while((split=pending.indexOf('\n'))!==-1){line(pending.slice(0,split).replace(/\r$/,''));pending=pending.slice(split+1);}if(pending.length>8192)throw new EvidenceError('FRAME_LIMIT','A native inventory line exceeded its bound.');}catch(error){stop(error as Error);}});
  child.stderr.on('data',(chunk:Buffer)=>{stderr+=chunk.toString();if(stderr.length>80_000)stop(new EvidenceError('OUTPUT_LIMIT','Native frame diagnostics exceeded their bound.'));});
  signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();const timer=setTimeout(()=>stop(new EvidenceError('PROCESS_TIMEOUT','Bounded frame inventory timed out.')),timeoutMs);
  try{await new Promise<void>((resolve,reject)=>{child.once('error',reject);child.once('close',code=>{if(failure)reject(failure);else if(code!==0)reject(new EvidenceError('FRAME_INVENTORY_FAILED',`Native frame inventory exited ${code}.`));else resolve();});});pending+=decoder.end();if(pending.trim())line(pending.replace(/\r$/,''));
    return {inventory:inventoryFrames(frames,stream),sha256:digest.digest('hex'),evidence:{tool:'ffprobe' as const,arguments:args,startedAtUtc,durationMs:Date.now()-started,exitCode:0}};
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}

/** Source time zero is the first decoded video PTS, never container start/duration. */
export async function inspectEvidenceSource(options:{managedRoot:string;source:Pick<SourceDescription,'id'|'sha256'|'path'|'evidenceClass'>;executables:Executables;runner:MediaRunner;signal?:AbortSignal;expected?:{durationUs:number;width:number;height:number;firstPts?:string;timebase?:{num:number;den:number}}}):Promise<NativeEvidenceSource>{
  const root=await realpath(options.managedRoot),assets=await realpath(path.join(root,'assets')),file=await realpath(options.source.path);
  if(!inside(root,assets)||!inside(assets,file)||!(await stat(file)).isFile())throw new EvidenceError('UNSAFE_SOURCE_PATH','Evidence source must be inside the managed immutable assets root.');
  if(await hash(file,options.signal)!==options.source.sha256)throw new EvidenceError('SOURCE_HASH_MISMATCH','Source changed before frame inventory.');
  const probed=await options.runner('ffprobe',['-v','error','-protocol_whitelist','file,pipe','-show_streams','-show_format','-of','json',file],options.signal),stream=inspectStreams(JSON.parse(probed.stdout));
  const decoded=await decodedFrames(file,options.executables.ffprobe,stream,options.signal),inventory=decoded.inventory,expected=options.expected;
  if(expected&&(expected.durationUs!==inventory.durationUs||expected.width!==stream.width||expected.height!==stream.height||(expected.firstPts!==undefined&&expected.firstPts!==inventory.firstPts)||(expected.timebase!==undefined&&(expected.timebase.num!==stream.timebase.num||expected.timebase.den!==stream.timebase.den))))throw new EvidenceError('SOURCE_TIMING_MISMATCH','Decoded evidence timing or dimensions differ from the imported immutable source map. Re-import or repair its normalization before sampling.');
  const fps=stream.averageFrameRate??stream.nominalFrameRate??{num:inventory.frames.length*1_000_000,den:inventory.durationUs};
  const source=validateSource({...options.source,path:file,durationUs:inventory.durationUs,startTimeUs:roundedUs(inventory.firstPts,inventory.timebase),width:stream.width,height:stream.height,timebase:stream.timebase,fps,hasAudio:stream.audio!==null,timing:{basis:'NATIVE_DECODED_FRAME_INVENTORY',firstPts:inventory.firstPts,endPts:inventory.endPts,frameCount:inventory.frames.length,inventorySha256:decoded.sha256,durationBasis:inventory.durationBasis,variableFrameRate:inventory.variableFrameRate,frameRateBasis:stream.averageFrameRate?'STREAM_AVERAGE':stream.nominalFrameRate?'STREAM_NOMINAL':'FRAME_COUNT_OVER_DURATION'}});
  if(await hash(file,options.signal)!==source.sha256)throw new EvidenceError('SOURCE_HASH_MISMATCH','Source changed during frame inventory.');
  return {source,inventory,commands:[probed.evidence,decoded.evidence]};
}

/** Select the decoded frame displayed at a half-open relative source timestamp. */
export function displayedFrame(inventory:FrameInventory,timeUs:number){
  if(!Number.isSafeInteger(timeUs)||timeUs<0||timeUs>=inventory.durationUs)throw new EvidenceError('INVALID_TIME','The sample must lie within the half-open decoded source interval.');
  const start=(index:number)=>roundedUs(BigInt(inventory.frames[index].pts)-BigInt(inventory.firstPts),inventory.timebase);
  let low=0,high=inventory.frames.length;while(low+1<high){const middle=Math.floor((low+high)/2);if(start(middle)<=timeUs)low=middle;else high=middle;}
  const endUs=roundedUs(BigInt(inventory.frames[low+1]?.pts??inventory.endPts)-BigInt(inventory.firstPts),inventory.timebase),startUs=start(low);
  if(startUs>timeUs||endUs<=timeUs)throw new EvidenceError('TIMESTAMP_UNVERIFIED','No decoded frame interval covers the requested source time.');
  return {index:low,pts:inventory.frames[low].pts,startUs,endUs};
}
