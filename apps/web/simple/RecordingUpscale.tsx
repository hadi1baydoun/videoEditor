import {useCallback,useEffect,useRef,useState} from 'react';
import type {Request} from './model';

type Method='AI'|'FAST';
type Recording={id:string;name:string;width:number;height:number;durationUs:number;ready:boolean;playbackId:string|null;aiScale:number};
type Item={id:string;sourceId:string;sourceName:string;createdAt:string;from:{width:number;height:number};to:{width:number;height:number};method:Method;used?:Method;note?:string;aiScale?:number;startedAt?:string;enhancement:{preset:string;denoise:string;sharpen:number};status:'QUEUED'|'RUNNING'|'READY'|'FAILED'|'CANCELLED';jobId:string|null;percent:number|null;stage:string|null;result:{assetId:string;width:number;height:number;bytes:number}|null;error:string|null};
type View={recordings:Recording[];target:{width:number;height:number;problems:string[];enhancement:string};ai:{available:boolean;note:string;gpu:string};items:Item[]};
const ACTIVE=new Set(['QUEUED','RUNNING']);
const mb=(b:number)=>`${Math.round(b/1024**2).toLocaleString('en-US')} MB`;
const span=(s:number)=>s<60?`${Math.max(0,Math.round(s))} s`:s<3600?`${Math.floor(s/60)} min ${Math.round(s%60)} s`:`${Math.floor(s/3600)} h ${Math.round(s/60%60)} min`;

/** Live progress of one upscale: stage, bar, elapsed time and a remaining-time estimate from the measured pace so far. */
function Progress({item,onCancel,busy}:{item:Item;onCancel:()=>void;busy:boolean}){
 const [,tick]=useState(0);useEffect(()=>{const t=setInterval(()=>tick(n=>n+1),1000);return()=>clearInterval(t);},[]);
 const pct=item.percent??0,elapsed=item.startedAt?(Date.now()-Date.parse(item.startedAt))/1000:0,left=pct>=2&&elapsed>5?elapsed*(100-pct)/pct:null;
 const text=item.status==='QUEUED'?'Waiting to start…':(item.stage??'Starting…').replace(/ ?· ?\d{1,3} ?%/,'');
 return <div className="vo-up-progress" role="status" aria-live="polite">
  <div className="vo-up-line"><span className="simple-spinner" aria-hidden/><span>{text}</span><b>{item.status==='QUEUED'?'':`${pct} %`}</b></div>
  {item.status==='QUEUED'?<progress/>:<progress value={pct} max={100}/>}
  <div className="vo-up-line"><small className="field-hint">{item.startedAt?`${span(elapsed)} elapsed`:''}{left!==null?` · about ${span(left)} left`:item.status==='RUNNING'?' · estimating time left…':''}</small><span/>{item.jobId&&<button className="text-button" disabled={busy} onClick={onCancel}>Cancel</button>}</div>
 </div>;
}

const SPOTS:Array<[string,string,string]>=[['Center','-75%','-75%'],['Top left','0%','0%'],['Top right','-150%','0%'],['Bottom left','0%','-150%'],['Bottom right','-150%','-150%']];
/** Before/after at 2.5× zoom on the same spot, played in sync, so the extra detail (or its absence) is plain to see. */
function Compare({before,after,aspect}:{before:string;after:string;aspect:number}){
 const a=useRef<HTMLVideoElement>(null),b=useRef<HTMLVideoElement>(null),[spot,setSpot]=useState(0),[playing,setPlaying]=useState(false);
 const toggle=()=>{const x=a.current,y=b.current;if(!x||!y)return;if(playing){x.pause();y.pause();setPlaying(false);}else{y.currentTime=x.currentTime;void x.play();void y.play();setPlaying(true);}};
 useEffect(()=>{const x=a.current,y=b.current;if(!x||!y)return;const sync=()=>{if(Math.abs(y.currentTime-x.currentTime)>0.15)y.currentTime=x.currentTime;};x.addEventListener('timeupdate',sync);return()=>x.removeEventListener('timeupdate',sync);},[]);
 const style={'--zx':SPOTS[spot][1],'--zy':SPOTS[spot][2],aspectRatio:String(aspect)} as React.CSSProperties;
 return <div><div className="vo-up-compare">
   <figure><figcaption>Before (your recording, zoomed 2.5×)</figcaption><div className="vo-up-zoom" style={style}><video ref={a} src={before} muted playsInline preload="auto"/></div></figure>
   <figure><figcaption>After (upscaled, same spot)</figcaption><div className="vo-up-zoom" style={style}><video ref={b} src={after} muted playsInline preload="auto"/></div></figure>
  </div>
  <div className="vo-up-tools"><button className="button" onClick={toggle}>{playing?'Pause both':'Play both'}</button>
   <div className="chip-group" role="radiogroup" aria-label="Zoom spot">{SPOTS.map(([name],i)=><button key={name} type="button" className="chip" role="radio" aria-checked={spot===i} onClick={()=>setSpot(i)}>{name}</button>)}</div></div></div>;
}

/**
 * Upscale a recording (owner, 2026-10-11): available straight after upload — no edit or draft needed. Uses the size chosen
 * above. AI = real super-resolution (Real-ESRGAN, local); Fast = Lanczos enlargement with the chosen enhancement.
 */
export default function RecordingUpscale({projectId,request,saving}:{projectId:string;request:Request;saving:boolean}){
 const [view,setView]=useState<View|null>(null),[busy,setBusy]=useState(''),[error,setError]=useState(''),[method,setMethod]=useState<Method>('AI');
 const load=useCallback(async()=>{try{setView(await request<View>(`/api/projects/${projectId}/recording-upscales`));}catch(e){setError(e instanceof Error?e.message:'Could not read the recordings.');}},[projectId,request]);
 useEffect(()=>{void load();},[load,saving]);
 const running=view?.items.find(i=>ACTIVE.has(i.status))??null,waiting=view?.recordings.some(r=>!r.ready);
 useEffect(()=>{if(!running&&!waiting)return;const t=setInterval(()=>void load(),1500);return()=>clearInterval(t);},[running,waiting,load]);
 const act=async(name:string,work:()=>Promise<unknown>)=>{setBusy(name);setError('');try{await work();}catch(e){setError(e instanceof Error?e.message:'That did not work.');}finally{setBusy('');await load();}};
 if(!view)return null;
 const {target,ai}=view,useAi=method==='AI'&&ai.available,blockedWhy=saving?'Saving your settings…':target.problems.length?target.problems.join(' '):running?'A recording is already being upscaled.':'';
 return <div className="vo-versions vo-upscale">
  <h3>Upscale a recording</h3>
  <p className="field-hint">Works right after upload, no edit needed. Makes a new file at <strong>{target.width} × {target.height}</strong> (the resolution chosen above). Your original recording is not changed.</p>
  <div className="vo-inline">Method <div className="chip-group" role="radiogroup" aria-label="Upscale method">
   <button type="button" className="chip" role="radio" aria-checked={method==='AI'} disabled={!ai.available} title={ai.available?'':ai.note} onClick={()=>setMethod('AI')}>AI super-resolution</button>
   <button type="button" className="chip" role="radio" aria-checked={method==='FAST'} onClick={()=>setMethod('FAST')}>Fast</button>
  </div></div>
  <p className="field-hint">{useAi?<>Real-ESRGAN runs on this PC ({ai.gpu}), nothing is uploaded. It rebuilds sharp edges and text, so the picture has <strong>real extra detail</strong>, not just bigger pixels. It is slow: each changed frame takes about 1–3 s (still screens are done once). Three frames are checked first; if letters or numbers would change, it uses Fast instead and tells you.</>:<>Lanczos enlargement{target.enhancement!=='OFF'?` with ${target.enhancement.toLowerCase()} enhancement`:''}: quick, the file is truly {target.width} × {target.height}, but no new detail is added.</>}</p>
  {view.recordings.length===0?<p className="field-hint">Upload a recording first.</p>:<ul className="vo-upscale-list">
   {view.recordings.map(r=><li key={r.id} className="vo-create"><span><strong>{r.name}</strong> <span className="field-hint">{r.width} × {r.height} · {Math.round(r.durationUs/1e6)} s{useAi&&r.ready?(r.aiScale?` · AI ${r.aiScale}×`:' · already this size or larger'):''}</span></span>
    <button className="button button-primary" disabled={!!blockedWhy||!!busy||!r.ready} title={!r.ready?'Still being prepared…':blockedWhy} onClick={()=>void act('up:'+r.id,()=>request(`/api/projects/${projectId}/recording-upscales`,{method:'POST',body:JSON.stringify({sourceId:r.id,method:useAi?'AI':'FAST'})}))}>{busy==='up:'+r.id?'Starting…':!r.ready?'Preparing…':`Upscale to ${target.width} × ${target.height}`}</button></li>)}
  </ul>}
  {blockedWhy&&view.recordings.length>0&&<p className="field-hint">{blockedWhy}</p>}
  {error&&<p className="error-text" role="alert">{error}</p>}
  {view.items.length>0&&<div className="vo-version-list">{view.items.map(i=><article key={i.id} className="vo-version">
   <header><strong>{i.sourceName}</strong><span className="field-hint">{i.from.width} × {i.from.height} → {i.to.width} × {i.to.height} · {(i.used??i.method)==='AI'?`AI super-resolution${i.aiScale?` ${i.aiScale}×`:''}`:'fast'} · {new Date(i.createdAt).toLocaleString()}</span></header>
   {ACTIVE.has(i.status)&&<Progress item={i} busy={!!busy} onCancel={()=>void act('cancel',()=>i.status==='QUEUED'?request(`/api/projects/${projectId}/recording-upscales/${i.id}/cancel`,{method:'POST',body:'{}'}):request(`/api/jobs/${i.jobId}/cancel`,{method:'POST',body:'{}'}))}/>}
   {i.note&&<p className="field-hint">{i.note}</p>}
   {i.status==='READY'&&i.result&&<><video controls preload="metadata" src={`/api/assets/${i.result.assetId}`}/>
    {(()=>{const src=view.recordings.find(r=>r.id===i.sourceId)?.playbackId;return src?<Compare before={`/api/assets/${src}`} after={`/api/assets/${i.result.assetId}`} aspect={i.result.width/i.result.height}/>:null;})()}<a className="text-button" href={`/api/assets/${i.result.assetId}`} download={`${i.sourceName.replace(/\.[^.]+$/,'')}-${i.result.width}x${i.result.height}${i.used==='AI'?'-ai':''}.mp4`}>Download ({mb(i.result.bytes)})</a></>}
   {(i.status==='FAILED'||i.status==='CANCELLED')&&<p className="error-text">{i.status==='CANCELLED'?'Cancelled.':`Failed: ${i.error??'unknown error'}`}</p>}
  </article>)}</div>}
 </div>;
}
