import {LocalAudioProcessor,type AudioAnalysis} from '../audio/processor.js';
import {Store} from '../core/store.js';
import {contained,hashFile,run,tools} from '../core/media.js';
import {join} from 'node:path';
import {AppError} from '../core/contracts.js';

export interface MusicFeatures {schemaVersion:'1.0';sourceSha256:string;measuredAt:string;audio:AudioAnalysis;energy:{startUs:number;rmsDbfs:number|null}[];tempo:{bpm:number|null;confidence:'LOW'|'UNAVAILABLE';basis:string};listeningStatus:'PENDING'}
export function parseEnergy(text:string,stepUs:number,maxPoints:number){
 const values:{startUs:number;rmsDbfs:number|null}[]=[];let time:number|null=null;
 for(const line of text.split(/\r?\n/)){
  const frame=/pts_time:([-+\d.eE]+)/.exec(line);if(frame){time=Number(frame[1]);continue;}
  const level=/lavfi\.astats\.Overall\.RMS_level=(-?inf|[-+\d.eE]+)/i.exec(line);if(level&&time!==null){const number=Number(level[1]);if(!Number.isFinite(time)||time<0)throw new AppError('MUSIC_FEATURE_INVALID','Audio feature clock is invalid.');values.push({startUs:Math.round(time*1e6),rmsDbfs:Number.isFinite(number)?number:null});time=null;}
 }
 if(!Number.isSafeInteger(stepUs)||stepUs<=0||!Number.isSafeInteger(maxPoints)||maxPoints<1||!values.length||values[0].startUs!==0||values.length>maxPoints||values.some((point,index)=>point.rmsDbfs!==null&&(!Number.isFinite(point.rmsDbfs)||point.rmsDbfs>12)||index>0&&(point.startUs<=values[index-1].startUs||Math.abs(point.startUs-values[index-1].startUs-stepUs)>stepUs*.05)))throw new AppError('MUSIC_FEATURE_INVALID','Audio energy samples are missing, excessive or have inconsistent timing.');return values;
}
export function estimateTempo(samples:{rmsDbfs:number|null}[],hz=50):MusicFeatures['tempo']{
 if(!Number.isSafeInteger(hz)||hz<1||hz>100||samples.length>120*hz+1||samples.some(point=>point.rmsDbfs!==null&&!Number.isFinite(point.rmsDbfs)))throw new AppError('MUSIC_FEATURE_INVALID','Tempo input exceeds the supported measured window.');
 const finite=samples.flatMap(point=>point.rmsDbfs===null?[]:[point.rmsDbfs]);
 if(finite.length<hz*8||Math.max(...finite)-Math.min(...finite)<3)return {bpm:null,confidence:'UNAVAILABLE',basis:'Insufficient rhythmic variation; no tempo inferred.'};
 const energy=samples.map(point=>point.rmsDbfs===null?0:Math.pow(10,point.rmsDbfs/20));const onset=energy.map((value,index)=>Math.max(0,value-(energy[index-1]??value)));let total=0;for(const value of onset)total+=value*value;
 if(total<1e-8)return {bpm:null,confidence:'UNAVAILABLE',basis:'No usable onset energy.'};
 let best=0,lag=0;for(let offset=Math.ceil(hz*60/200);offset<=Math.floor(hz*60/40);offset++){let sum=0;for(let index=offset;index<onset.length;index++)sum+=onset[index]*onset[index-offset];const score=sum/total;if(score>best){best=score;lag=offset;}}
 return best<.25?{bpm:null,confidence:'UNAVAILABLE',basis:'No consistent periodic onset pattern.'}:{bpm:Math.round(600*hz/lag)/10,confidence:'LOW',basis:'Local onset autocorrelation on at most the first 120 seconds; half/double tempo ambiguity remains.'};
}
/**
 * Energy windows use a sample-count clock (asetpts=N/SR/TB) after resampling: real 44.1 kHz Vorbis/MP3 frames carry
 * resampler PTS jitter that is not a timing fact. atrim bounds the window sample-exactly so tracks longer than the
 * measured window never yield a trailing partial frame at the window boundary.
 */
export async function analyzeMusic(store:Store,asset:{id:string;sha256:string},signal?:AbortSignal):Promise<MusicFeatures>{
 const record=store.asset(asset.id);if(record.sha256!==asset.sha256)throw new AppError('MUSIC_HASH_MISMATCH','Music identity changed.');const path=await contained(join(store.root,'assets'),record.path);
 const processor=await LocalAudioProcessor.create(store.root);const audio=await processor.analyzeLocal({id:asset.id,sha256:asset.sha256},signal);const native=await tools();
 const measure=async(samples:number,durationSec=1800)=>{const args=['-hide_banner','-nostdin','-loglevel','error','-threads','2','-protocol_whitelist','file,pipe','-format_whitelist','wav,mp3,ogg,flac','-i',path,'-t',String(durationSec),'-map','0:a:0','-vn','-sn','-dn','-filter_threads','2','-af',`aresample=48000,atrim=end_sample=${durationSec*48000},aformat=channel_layouts=mono,asetnsamples=n=${samples}:p=0,asetpts=N/SR/TB,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-`,'-f','null','-'];return run(native.ffmpeg,args,{signal,timeoutMs:120000});};
 const energy=parseEnergy((await measure(48000)).stdout,1e6,1801);const fine=parseEnergy((await measure(960,120)).stdout,20000,6001);
 if(energy.at(-1)!.startUs>=audio.durationUs||fine.at(-1)!.startUs>=Math.min(audio.durationUs,120e6))throw new AppError('MUSIC_FEATURE_INVALID','Energy samples exceed the measured audio duration.');
 if(await hashFile(path)!==asset.sha256)throw new AppError('MUSIC_HASH_MISMATCH','Music changed during analysis.');
 return {schemaVersion:'1.0',sourceSha256:asset.sha256,measuredAt:new Date().toISOString(),audio,energy,tempo:estimateTempo(fine),listeningStatus:'PENDING'};
}
