import {useCallback,useEffect,useRef,useState} from 'react';
import type {Request} from '../simple/model';
import type {Film} from './usePhotoFilms';

/**
 * Revisions of an existing video and the progress notes of all background work.
 * - A revision shows under the viewer with its live step, each request marked done / not done (with the reason), anything
 *   that changed without being asked, and its video to play and download — no need to download to see it.
 * - While a film or a revision is being made, the chat gets one short note at each important step (planning, rendering,
 *   halfway, checking, a quality fix, done or stopped) — never a line per percent.
 */
export type ItemResult={n:number;text:string;kind:string;status:'PLANNED'|'DONE'|'NOT_DONE';change:string;reason:string|null};
export type Revision={id:string;createdAt:string;updatedAt:string;status:'WAITING_FILM'|'RENDERING'|'READY'|'NEEDS_OWNER'|'FAILED';stage:string|null;error:string|null;
 target:{kind:string;name:string;seconds:number;width:number;height:number};origin:{kind:string;title?:string};results:ItemResult[];unrequested:string[]|null;
 result:{assetId:string;width:number;height:number;seconds:number;bytes:number}|null;progress:string|null;videoUrl:string|null};
const ACTIVE=new Set(['WAITING_FILM','RENDERING']);

export function useRevisions(projectId:string,request:Request){
 const [list,setList]=useState<Revision[]>([]);
 const load=useCallback(async()=>{try{setList((await request<{revisions:Revision[]}>(`/api/projects/${projectId}/revisions`)).revisions);}catch{/* shown again on the next look */}},[projectId,request]);
 useEffect(()=>{void load();const again=()=>void load();window.addEventListener('avf-work-refresh',again);window.addEventListener('avf-photos-refresh',again);return()=>{window.removeEventListener('avf-work-refresh',again);window.removeEventListener('avf-photos-refresh',again);};},[load]);
 const running=list.some(r=>ACTIVE.has(r.status));
 useEffect(()=>{const t=setInterval(()=>void load(),running?2000:10000);return()=>clearInterval(t);},[running,load]);
 return {list,reload:load};
}

const mark=(s:ItemResult['status'])=>s==='DONE'?'✓':s==='NOT_DONE'?'✗':'…';
/** One request list: each item with its status and, when not done, why. */
export function Checklist({results,unrequested}:{results:ItemResult[];unrequested:string[]|null}){
 return <ul className="rev-check">{results.map(r=><li key={r.n} className={`rev-${r.status.toLowerCase()}`}><b>{mark(r.status)} {r.n}.</b> {r.change}{r.reason&&<small> — {r.reason}</small>}</li>)}
  {unrequested&&<li className={unrequested.length?'rev-not_done':'rev-done'}>{unrequested.length?<><b>Changed without being asked:</b> {unrequested.join('; ')}</>:<>Nothing else changed.</>}</li>}</ul>;
}
const stateText=(r:Revision)=>r.status==='READY'?'Ready':r.status==='FAILED'?'Stopped':r.status==='NEEDS_OWNER'?'Waiting for your answer in the chat':r.progress??r.stage??'Working…';

/** The revisions under the viewer (newest first): play one in the viewer, download it, read its checklist. */
export function RevisionStrip({list,playing,onPlay,projectId,request}:{list:Revision[];playing:string|null;onPlay:(id:string|null)=>void;projectId:string;request:Request}){
 if(!list.length)return null;
 return <div className="rev-strip">{list.slice(0,4).map(r=><article key={r.id} className={`rev-card${playing===r.id?' rev-on':''}`}>
  <header><b>Revision of “{r.target.name}”</b><small>{new Date(r.createdAt).toLocaleString()}</small></header>
  <p className={`rev-state rev-${r.status.toLowerCase()}`}>{ACTIVE.has(r.status)&&<span className="simple-spinner" aria-hidden/>}{stateText(r)}{r.error&&<> — {r.error}</>}</p>
  <Checklist results={r.results} unrequested={r.status==='READY'?r.unrequested??[]:null}/>
  {r.videoUrl&&<div className="rev-actions"><button type="button" className="button button-secondary" onClick={()=>onPlay(playing===r.id?null:r.id)}>{playing===r.id?'Showing in the viewer':'▶ Play in the viewer'}</button>
   {r.result&&<ExportPicker projectId={projectId} request={request} assetId={r.result.assetId} name={`${r.target.name.replace(/\.[a-z0-9]+$/i,'')}-revised`}/>}<small>{r.result?`${r.result.width}×${r.result.height} · ${r.result.seconds} s · ${(r.result.bytes/1e6).toFixed(1)} MB`:''}</small></div>}
 </article>)}</div>;
}
export function RevisionScreen({rev}:{rev:Revision}){
 return <div className="fs-screen"><video key={rev.id} src={rev.videoUrl!} controls playsInline preload="auto" className="fs-video"/><span className="fs-screen-label">Revision of {rev.target.name}</span></div>;
}

/** The step a work stage is at (one note per step, never per percent). */
function phaseOf(stage:string):[string,string]|null{
 const s=stage.toLowerCase(),size=/at (\d{3,4}×\d{3,4})/.exec(stage)?.[1],pct=Number(/rendering (\d{1,3}) ?%/.exec(s)?.[1]??NaN);
 if(/studio check scored|self-check found/.test(s))return ['fix',`The quality check found something to improve${/scored ([^—]+)—/.exec(stage)?.[1]?` (${/scored ([^—]+)—/.exec(stage)![1].trim()})`:''}: fixing it and rendering once more.`];
 if(Number.isFinite(pct))return pct>=50?['render-half','Rendering is halfway.']:['render',`Rendering the video${size?` at ${size}`:''}.`];
 if(/balancing the sound|checking the finished|measuring the finished|studio check/.test(s))return ['check','Checking the finished video: motion, brightness, text size and sound.'];
 if(/saving a poster/.test(s))return null;
 if(/choosing the music/.test(s))return ['music','Fitting the music.'];
 if(/director is revising|rebuilding|revising the/.test(s))return ['plan','The Director is rebuilding only the parts you named; the rest stays locked.'];
 if(/director is (inventing|looking|planning)|review \d|the director reviews/.test(s))return ['plan','The Director is planning the scenes.'];
 if(/sharpening|finding the parts|analysing|preparing|checking the ai director|reading|repairing the page/.test(s))return ['prepare','Preparing your pictures and videos.'];
 if(/rendering .* again|matching the original/.test(s))return ['render','Rendering the video again with the fix in place.'];
 return null;
}
/**
 * Progress notes in the chat: films and revisions are followed while they work; each reaches the chat once per step, then
 * once when done (where to see it) or stopped (why). Old finished work is never announced again.
 */
export function useWorkNotes(projectId:string,request:Request,say:(text:string)=>void){
 const seen=useRef(new Map<string,string>()),notes=useRef(new Set<string>()),first=useRef(true),[active,setActive]=useState(false),sayRef=useRef(say);sayRef.current=say;
 useEffect(()=>{seen.current=new Map();notes.current=new Set();first.current=true;},[projectId]);
 const look=useCallback(async()=>{
  const [films,revs]=await Promise.all([request<{films:Film[]}>(`/api/projects/${projectId}/photos`).then(o=>o.films).catch(()=>null),request<{revisions:Revision[]}>(`/api/projects/${projectId}/revisions`).then(o=>o.revisions).catch(()=>null)]);
  if(!films||!revs)return;
  const tell=(key:string,text:string)=>{if(notes.current.has(key))return;notes.current.add(key);if(!first.current||!key.endsWith(':done'))sayRef.current(text);};
  for(const f of films){
   const was=seen.current.get(f.id);seen.current.set(f.id,f.status);
   if(f.status==='RUNNING'||f.status==='QUEUED'){const p=f.stage?phaseOf(f.stage):null;if(p)tell(`${f.id}:${p[0]}`,`${f.concept?`“${f.concept}”: `:''}${p[1]}`);continue;}
   if(first.current||!was||was===f.status)continue;
   const rev=(f as Film&{revision?:{results?:ItemResult[];unrequested?:string[]}}).revision,done=rev?.results?.filter(r=>r.status==='DONE').length??0,total=rev?.results?.length??0;
   if(f.status==='READY')tell(`${f.id}:done`,`Done: “${f.concept??'the film'}” is ready. It is playing under the viewer now, and Download at the top saves it.${total?` ${done} of ${total} requests done; the version card lists each one${rev?.unrequested?.length?` and what changed without being asked (${rev.unrequested.length})`:''}.`:''}`);
   else if(f.status==='FAILED')tell(`${f.id}:done`,`Stopped: “${f.concept??'the film'}” could not be finished. ${f.error??''}`.trim());
  }
  for(const r of revs){
   const was=seen.current.get(r.id);seen.current.set(r.id,r.status);
   if(r.status==='RENDERING'||r.status==='WAITING_FILM'){const p=r.progress?phaseOf(r.progress):null;if(!p&&r.status==='WAITING_FILM')continue;tell(`${r.id}:${p?.[0]??'render'}`,p?.[1]??`Rendering “${r.origin.title??r.target.name}” again with the fix in place.`);continue;}
   if(first.current||!was||was===r.status)continue;
   const done=r.results.filter(x=>x.status==='DONE').length;
   if(r.status==='READY')tell(`${r.id}:done`,`Done: the revised “${r.target.name}” is ready under the viewer (Play, or Download). ${done} of ${r.results.length} requests done${r.results.some(x=>x.status==='NOT_DONE')?`; not done: ${r.results.filter(x=>x.status==='NOT_DONE').map(x=>`${x.n} (${x.reason??'see the card'})`).join(', ')}`:''}. ${r.unrequested?.length?`Changed without being asked: ${r.unrequested.join('; ')}.`:'Nothing else changed.'}`);
   else if(r.status==='FAILED')tell(`${r.id}:done`,`Stopped: the revision of “${r.target.name}” could not be finished. ${r.error??''}`.trim());
  }
  first.current=false;
  setActive(films.some(f=>f.status==='RUNNING'||f.status==='QUEUED')||revs.some(r=>ACTIVE.has(r.status)));
 },[projectId,request]);
 useEffect(()=>{void look();const again=()=>void look();window.addEventListener('avf-work-refresh',again);return()=>window.removeEventListener('avf-work-refresh',again);},[look]);
 useEffect(()=>{const t=setInterval(()=>void look(),active?2500:8000);return()=>clearInterval(t);},[active,look]);
}

/**
 * Export: the resolution is chosen here, not by the Director. The options come from the video's real
 * native size — native, plus the standard sizes below and above it (above = "upscaled"); only the chosen size is made, now.
 */
type Size={short:number;width:number;height:number;native:boolean;upscaled:boolean};
export function ExportPicker({projectId,request,assetId,name}:{projectId:string;request:Request;assetId:string;name:string}){
 const [open,setOpen]=useState(false),[sizes,setSizes]=useState<Size[]|null>(null),[state,setState]=useState<string|null>(null);
 const fetchFile=(url:string,label:string)=>{const a=document.createElement('a');a.href=url;a.download=`${name.replace(/\.[a-z0-9]+$/i,'')}-${label}.mp4`;document.body.appendChild(a);a.click();a.remove();};
 const toggle=async()=>{setOpen(!open);if(!sizes)try{setSizes((await request<{sizes:Size[]}>(`/api/exports/sizes/${assetId}`)).sizes);}catch(e){setState(e instanceof Error?e.message:'The sizes could not be read.');}};
 const pick=async(s:Size)=>{setOpen(false);const label=`${s.short}p`;setState(`Exporting ${label}…`);
  try{let out=await request<{status:string;url:string|null;id?:string;stage?:string|null;error?:string|null}>('/api/exports',{method:'POST',body:JSON.stringify({projectId,assetId,short:s.short})});
   while(out.status==='RUNNING'&&out.id){await new Promise(r=>setTimeout(r,2000));out=await request(`/api/exports/${out.id}`);setState(`Exporting ${label}… ${out.stage?.replace(/ · \d+ %$/,'')??''}`);}
   if(out.status==='READY'&&out.url){fetchFile(out.url,label);setState(`${label} downloaded`);}else setState(out.error??'The export stopped.');}
  catch(e){setState(e instanceof Error?e.message:'The export stopped.');}};
 return <span className="xp-picker"><button type="button" className="button button-secondary" onClick={()=>void toggle()}>⤓ Export</button>
  {open&&<span className="xp-menu" role="menu">{sizes?sizes.map(s=><button key={s.short} type="button" role="menuitem" onClick={()=>void pick(s)}>{s.short>=2160?'4K':`${s.short}p`} <small>{s.width}×{s.height}{s.native?' · native':''}{s.upscaled?' · upscaled':''}</small></button>):<small>Reading the sizes…</small>}</span>}
  {state&&<small className="xp-state">{state}</small>}</span>;
}
