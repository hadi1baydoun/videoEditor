import {useEffect,useState} from 'react';
import type {Request} from '../simple/model';
import {VideosFolder} from '../VideosFolder';

type ExportedFile={id:string;number:number;versionId:string;assetId:string;width:number;height:number;fps:number;bytes:number;enhancement:string;madeAt:string};
type Draft={id:string;label:string;assetId:string};
type FilmFile={id:string;label:string;detail:string;url:string};
const mb=(n:number)=>n>=1024**3?`${(n/1024**3).toFixed(2)} GB`:`${Math.max(0.1,n/1024**2).toFixed(1)} MB`;
const when=(iso:string)=>{const d=new Date(iso);return Number.isNaN(d.getTime())?'':d.toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});};

/**
 * Download: lists every finished file of this project — the exported files (read from the server,
 * newest first), the films made from pictures and the finished drafts — each with its own Download button. Nothing is made
 * here; the header shows it only when there is at least one file.
 */
export function DownloadDialog({projectId,projectTitle,request,drafts,films,visible,onHide}:{projectId:string;projectTitle:string;request:Request;drafts:Draft[];films:FilmFile[];visible:boolean;onHide:()=>void}){
 const [files,setFiles]=useState<ExportedFile[]|null>(null),[error,setError]=useState('');
 useEffect(()=>{if(!visible)return;setError('');setFiles(null);void request<{files:ExportedFile[]}>(`/api/projects/${projectId}/downloads`).then(r=>setFiles(r.files),e=>setError(e instanceof Error?e.message:'The list of files could not be read.'));},[visible,projectId,request]);
 useEffect(()=>{if(!visible)return;const key=(e:KeyboardEvent)=>{if(e.key==='Escape')onHide();};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);},[visible,onHide]);
 if(!visible)return null;
 const base=projectTitle.replace(/[^\p{L}\p{N}]+/gu,'-').replace(/^-|-$/g,'')||'video';
 return <div className="xp-backdrop" role="presentation" onPointerDown={e=>{if(e.target===e.currentTarget)onHide();}}>
  <div className="xp-box" role="dialog" aria-modal="true" aria-labelledby="dl-title">
   <header className="xp-head"><h2 id="dl-title">Download</h2><button type="button" className="xp-close" aria-label="Close" onClick={onHide}>✕</button></header>
   {error?<p className="error-text" role="alert">{error}</p>:!files?<p className="field-hint">Loading…</p>:files.length>0&&<><h3 className="dl-heading">Exported files</h3>
    <ul className="dl-list">{files.map(f=><li key={f.id} className="dl-row"><div><strong>{f.width} × {f.height} · {f.fps} fps</strong>{f.enhancement!=='OFF'&&<span className="field-hint"> · sharpen {f.enhancement.toLowerCase()}</span>}<br/><span className="field-hint">{mb(f.bytes)} · {when(f.madeAt)}</span></div><a className="button button-primary" href={`/api/assets/${f.assetId}`} download={`${base}-${f.width}x${f.height}-${f.fps}fps.mp4`}>⤓ Download</a></li>)}</ul></>}
   {films.length>0&&<><h3 className="dl-heading">Films</h3>
    <ul className="dl-list">{films.map(f=><li key={f.id} className="dl-row"><div><strong>{f.label}</strong><br/><span className="field-hint">{f.detail}</span></div><a className="button button-primary" href={f.url} download={`${base}-${f.label.replace(/[^\p{L}\p{N}]+/gu,'-').toLowerCase()}.mp4`}>⤓ Download</a></li>)}</ul></>}
   {drafts.length>0&&<><h3 className="dl-heading">Drafts</h3>
    <ul className="dl-list">{drafts.map(d=><li key={d.id} className="dl-row"><div><strong>{d.label}</strong><br/><span className="field-hint">Preview render of the edit</span></div><a className="button button-secondary" href={`/api/assets/${d.assetId}`} download={`${base}-${d.label.replace(/\s+/g,'-').toLowerCase()}.mp4`}>⤓ Download</a></li>)}</ul></>}
   <PlatformFit request={request} sizes={(files??[]).map(f=>({label:`${f.width} × ${f.height}`,width:f.width,height:f.height,bytes:f.bytes}))}/>
   <VideosFolder request={request} projectId={projectId}/>
   <div className="xp-actions"><button type="button" className="text-button" onClick={onHide}>Close</button></div>
  </div>
 </div>;
}

type Check={sourceUrl:string;checkedAt:string;scope:string;summary:string;maxDurationUs?:number;maxBytes?:number;reviewBy?:string};
type Profile={id:string;label:string;width:number;height:number;maxDurationUs:number|null;maxBytes:number|null;profileHash:string;checks:Check[]};
type Scope='PUBLIC_GUIDANCE'|'PUBLIC_LIMIT'|'UNAVAILABLE'|'CONFLICTING_GUIDANCE';
/**
 * Platform fit: each delivery profile (YouTube, Shorts, TikTok, Instagram…) with its frame size and limits, and
 * whether each exported file matches its shape and size. The owner can record the official page they checked for a platform
 * (source URL, date, what it says) — the app never claims a platform limit it has not been shown.
 */
function PlatformFit({request,sizes}:{request:Request;sizes:Array<{label:string;width:number;height:number;bytes:number}>}){
 const [profiles,setProfiles]=useState<Profile[]|null>(null),[open,setOpen]=useState<string|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [form,setForm]=useState<{sourceUrl:string;scope:Scope;summary:string}>({sourceUrl:'',scope:'PUBLIC_GUIDANCE',summary:''});
 const load=()=>request<{profiles:Profile[]}>('/api/delivery/profiles').then(r=>setProfiles(r.profiles),()=>setProfiles([]));
 useEffect(()=>{void load();},[]);// eslint-disable-line react-hooks/exhaustive-deps
 if(!profiles?.length)return null;
 const fits=(p:Profile,f:{width:number;height:number;bytes:number})=>Math.abs(p.width/p.height-f.width/f.height)<0.02&&(!p.maxBytes||f.bytes<=p.maxBytes);
 const record=async(p:Profile)=>{setBusy(true);setError('');
  const today=new Date().toISOString().slice(0,10),reviewBy=new Date(Date.now()+300*86400_000).toISOString().slice(0,10);
  try{await request(`/api/delivery/profiles/${p.id}/checks`,{method:'POST',body:JSON.stringify({expectedProfileHash:p.profileHash,sourceUrl:form.sourceUrl.trim(),checkedAt:today,reviewBy,scope:form.scope,summary:form.summary.trim(),maxDurationUs:null,maxBytes:null,confirmsPublicSourceReviewed:true,action:'RECORD_PUBLIC_PROFILE_CHECK'})});
   setOpen(null);setForm({sourceUrl:'',scope:'PUBLIC_GUIDANCE',summary:''});await load();}
  catch(e){setError(e instanceof Error?e.message:'The check could not be recorded.');}finally{setBusy(false);}};
 const limits=(p:Profile)=>`${p.width} × ${p.height}${p.maxDurationUs?` · up to ${Math.round(p.maxDurationUs/1e6)} s`:''}${p.maxBytes?` · up to ${mb(p.maxBytes)}`:''}`;
 const status=(p:Profile)=>`${sizes.length?sizes.map(f=>`${f.label}: ${fits(p,f)?'fits':'other shape or too large'}`).join(' · '):'Export a file to see whether it fits.'}${p.checks.length?` · official page checked ${p.checks[p.checks.length-1].checkedAt}`:' · no official page recorded yet'}`;
 return <details className="chat-more dl-platforms"><summary>Platform fit ({profiles.length} platforms)</summary>
  {error&&<p className="error-text" role="alert">{error}</p>}
  <ul className="dl-list">{profiles.map(p=><li key={p.id} className="dl-row"><div><strong>{p.label}</strong> <span className="field-hint">{limits(p)}</span><br/><span className="field-hint">{status(p)}</span>
   {open===p.id&&<div className="dl-check">
    <label>Official page (https)<input value={form.sourceUrl} onChange={e=>setForm({...form,sourceUrl:e.target.value})} placeholder="https://support.google.com/…"/></label>
    <label>It gives<select value={form.scope} onChange={e=>setForm({...form,scope:e.target.value as Scope})}><option value="PUBLIC_GUIDANCE">guidance</option><option value="PUBLIC_LIMIT">a limit</option><option value="UNAVAILABLE">nothing usable</option><option value="CONFLICTING_GUIDANCE">conflicting guidance</option></select></label>
    <label>What it says<textarea rows={2} maxLength={1500} value={form.summary} onChange={e=>setForm({...form,summary:e.target.value})}/></label>
    <button type="button" className="button button-secondary button-small" disabled={busy||form.summary.trim().length<10||!form.sourceUrl.trim().startsWith('https://')} onClick={()=>void record(p)}>{busy?'Saving…':'Record this check'}</button></div>}
  </div><button type="button" className="ed-link" onClick={()=>setOpen(open===p.id?null:p.id)}>{open===p.id?'Cancel':'Record check'}</button></li>)}</ul>
 </details>;
}
