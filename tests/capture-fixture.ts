import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {paintMarkerFrame} from '../packages/capture/marker.js';
import {CaptureEventSchema,type CaptureEvent} from '../packages/capture/contracts.js';
import {tools} from '../packages/core/media.js';

/** TEST_FIXTURE recording generator shared by capture sync tests (not itself a test file). */
const id=()=>randomUUID();
// Simulated session: page clock b(v) = 3.2 s + v*(1+40ppm); display 60 Hz, OBS capture 30 fps, 12 ms display latency.
export const W=960,H=540,FPS=30,DURATION_S=8,content={x:80,y:60,width:800,height:450},viewport={width:1600,height:900,dpr:1,visualScale:1};
export const pageUs=(videoUs:number)=>Math.round(3_200_000+videoUs*(1+40e-6));
export const markers=[{position:'start' as const,code:0xa51c,fromVideoUs:500_000},{position:'end' as const,code:0x3b7e,fromVideoUs:6_000_000}];
export const clickVideoUs=3_000_000,changeVideoUs=3_400_000;
function renderFrame(n:number){
 const frame=new Uint8Array(W*H*3),v=n*1e6/FPS;for(let p=0;p<W*H;p++){frame[p*3]=30;frame[p*3+1]=34;frame[p*3+2]=40;}
 for(let y=content.y;y<content.y+content.height;y++)for(let x=content.x;x<content.x+content.width;x++){const i=(y*W+x)*3;frame[i]=220;frame[i+1]=226;frame[i+2]=232;}
 for(let y=content.y+40;y<content.y+80;y++)for(let x=content.x+320;x<content.x+480;x++){const i=(y*W+x)*3;frame[i]=20;frame[i+1]=90;frame[i+2]=200;}
 if(v>=changeVideoUs)for(let y=content.y+140;y<content.y+420;y++)for(let x=content.x+60;x<content.x+740;x++){const i=(y*W+x)*3;frame[i]=((x>>3)+(y>>3))%2?30:200;frame[i+1]=120;frame[i+2]=60;}
 for(const m of markers){const start=pageUs(m.fromVideoUs),now=pageUs(v)-12_000;if(now<start)continue;const k=Math.floor((now-start)/16_667),elapsedMs=Math.round(k*16.667);if(elapsedMs>1500)continue;paintMarkerFrame(frame,W,content,m.code,m.position,elapsedMs,20);}
 return frame;
}
export async function encode(path:string){
 const {ffmpeg}=await tools('fixture');
 await new Promise<void>((resolve,reject)=>{const child=spawn(ffmpeg,['-hide_banner','-loglevel','error','-f','rawvideo','-pix_fmt','rgb24','-s',`${W}x${H}`,'-r',String(FPS),'-i','pipe:0','-c:v','libx264','-preset','veryfast','-crf','16','-pix_fmt','yuv420p','-y',path],{windowsHide:true,stdio:['pipe','ignore','pipe']});let err='';child.stderr.on('data',d=>{err+=d;});child.on('error',reject);child.on('close',code=>code===0?resolve():reject(new Error(err)));
  (async()=>{for(let n=0;n<FPS*DURATION_S;n++){if(!child.stdin.write(renderFrame(n)))await new Promise(r=>child.stdin.once('drain',r));}child.stdin.end();})().catch(reject);});
}
export function sessionEvents(sessionId:string){
 const pageId=id(),clockId=id(),intervalId=id();let seq=0;
 const e=(videoUs:number,extra:Record<string,unknown>)=>CaptureEventSchema.parse({schemaVersion:'1.1',sessionId,sequence:++seq,pageId,pageSequence:seq,clockId,intervalId,captureRevision:0,monotonicUs:pageUs(videoUs),sessionUs:pageUs(videoUs)-3_100_000,viewport,...extra});
 const first=(m:typeof markers[number])=>pageUs(m.fromVideoUs); // a marker's page time is its first painted animation frame
 return {clockId,events:[
  e(400_000,{kind:'state',state:'start'}),
  {...e(0,{kind:'marker',markerId:id(),code:markers[0].code,position:'start',status:'CANDIDATE_UNCONFIRMED'}),monotonicUs:first(markers[0])},
  e(clickVideoUs,{kind:'click',x:800,y:450,target:{role:'button',label:'run',rect:{x:640,y:80,width:320,height:80},limitation:'none'}}),
  e(3_100_000,{kind:'route',origin:'https://example.com',pathname:'/backtest/~'}),
  {...e(0,{kind:'marker',markerId:id(),code:markers[1].code,position:'end',status:'CANDIDATE_UNCONFIRMED'}),monotonicUs:first(markers[1])},
  e(7_700_000,{kind:'state',state:'stop'}),
 ] as CaptureEvent[]};
}

