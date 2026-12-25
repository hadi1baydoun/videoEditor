import {useCallback,useEffect,useState} from 'react';
import type {Request} from './model';
import {ScanPlayer} from './ScanPlayer';
import {QualityResult,TreatmentSummary} from './SampleCompare';

type Artifact={assetId:string;sha256:string;width:number;height:number;fps:number};
type Stage={name:'ANALYZE'|'SOURCE'|'RENDER'|'CADENCE'|'QUALITY'|'FPS'|'ENHANCE';status:'PENDING'|'RUNNING'|'DONE'|'REUSED'|'FAILED'|'SKIPPED';detail?:string};
type JobView={id:string;status:string;stage:string|null;percent:number|null};
type Enh=null|{preset:string;denoise:boolean|string;sharpen:number;method?:string};
type Version={id:string;number:number;createdAt:string;status:'QUEUED'|'RUNNING'|'READY'|'FAILED'|'CANCELLED';stages:Stage[];final:Artifact|null;error:{code:string;message:string}|null;
 snapshot:{width:number;height:number;fps:number;enhancement:Enh;cadence?:{label:string}};approval?:{approvalId:string;sha256:string;approvedAt:string};job:JobView|null;
 quality?:Parameters<typeof QualityResult>[0]['q']|null;qualityNote?:string;treatment?:{sources:Parameters<typeof TreatmentSummary>[0]['sources']};
 properties?:{width:number;height:number;frameRate:string;frames:number;pixelFormat:string;colorSpace:string;colorRange:string;colorPrimaries:string;colorTransfer:string;bitRate:number;iccProfile:boolean;audio:{codec:string;sampleRate:number;channels:number}|null}};
type View={original:Artifact|null;versions:Version[]};
type Check={verdict:'WITHIN_BUDGET'|'DEMANDING'|'BLOCKED';reasons:string[];recommendations:string[]};
type Profile={id:string;label:string;width:number;height:number;preferred:boolean};
type Item={profileId:string;label:string;width:number;height:number;method:'APPROVED_FILE'|'FRESH_RENDER';status:'PENDING'|'RUNNING'|'READY'|'FAILED';artifact:Artifact|null;steps:string[];review:'COVERED_BY_APPROVAL'|'PENDING'|'REVIEWED';error:string|null};
type PlatformSet={id:string;createdAt:string;status:string;source:{kind:'ORIGINAL'|'OUTPUT_VERSION';number:number|null;sha256:string;width:number;height:number;fps:number;enhancement:Enh};items:Item[];job:JobView|null};
type Target={key:string;label:string;source:'ORIGINAL'|string;file:Artifact;enhancement:Enh};

const STAGE_LABEL:Record<Stage['name'],string>={ANALYZE:'Analyzing',SOURCE:'Recording',RENDER:'Rendering',CADENCE:'Frame rate',QUALITY:'Quality check',FPS:'Frame rate (v1)',ENHANCE:'Enhancing (v1)'};
const ACTIVE=new Set(['QUEUED','RUNNING']);
const enhLabel=(e:Enh)=>e?`${e.preset.toLowerCase()} ${e.method==='RESTORE'?'restoration':'enhancement'}${typeof e.denoise==='string'?(e.denoise==='OFF'?'':` · denoise ${e.denoise.toLowerCase()}`):e.denoise?' + denoise (v1)':''}`:'no enhancement';
const describe=(a:{width:number;height:number;fps:number},e:Enh)=>`${a.width} × ${a.height} · ${a.fps} fps · ${enhLabel(e)}`;
const fileName=(a:Artifact,suffix:string)=>`video-${a.width}x${a.height}-${a.fps}fps${suffix}.mp4`;

/** Approve one exact file, then choose destinations. Choosing platforms is not approval; the confirm button is. */
function ApproveFlow({target,profiles,busy,onConfirm,onClose}:{target:Target;profiles:Profile[];busy:boolean;onConfirm:(profileIds:string[],includeFile:boolean)=>void;onClose:()=>void}){
 const [picked,setPicked]=useState<Set<string>>(()=>new Set(profiles.filter(p=>p.preferred).map(p=>p.id))),[includeFile,setIncludeFile]=useState(true),[watched,setWatched]=useState(false);
 const toggle=(id:string)=>{const next=new Set(picked);if(next.has(id))next.delete(id);else next.add(id);setPicked(next);};
 return <div className="vo-approve">
  <p><strong>You are approving {target.label}</strong>: {describe(target.file,target.enhancement)} · file {target.file.sha256.slice(0,12)}…</p>
  <fieldset className="vo-destinations"><legend>Destinations (local files for you to upload — nothing is published)</legend>
   <label><input type="checkbox" checked={includeFile} onChange={e=>setIncludeFile(e.target.checked)}/> This file as approved ({target.file.width} × {target.file.height})</label>
   {profiles.map(p=><label key={p.id}><input type="checkbox" checked={picked.has(p.id)} onChange={()=>toggle(p.id)}/> {p.label} ({p.width} × {p.height}){p.width===target.file.width&&p.height===target.file.height?' — same file':' — new layout, needs your own look before download'}</label>)}
  </fieldset>
  <label className="vo-confirm"><input type="checkbox" checked={watched} onChange={e=>setWatched(e.target.checked)}/> I watched and listened to this exact version and approve it.</label>
  <div className="simple-actions"><button className="button button-primary" disabled={busy||!watched||(!includeFile&&picked.size===0)} onClick={()=>onConfirm([...picked],includeFile)}>Approve and prepare files</button><button className="text-button" onClick={onClose}>Cancel</button></div>
 </div>;
}

/**
 * Video output versions (owner, 2026-10-01): make other versions of the edit, approve one exact file, prepare platform files
 * from it, review and download — all here. No AI, no new voice, nothing published.
 */
export default function OutputVersions({projectId,request,approved,saving,savedAt,summary}:{projectId:string;request:Request;approved:{versionId:string}|null;saving:boolean;savedAt?:string;summary:string}){
 const [view,setView]=useState<View|null>(null),[sets,setSets]=useState<PlatformSet[]>([]),[profiles,setProfiles]=useState<Profile[]>([]),[check,setCheck]=useState<Check|null>(null),[busy,setBusy]=useState(''),[error,setError]=useState(''),[approving,setApproving]=useState<string|null>(null);
 const edit=approved;
 const load=useCallback(async()=>{if(!edit)return;try{const [v,p]=await Promise.all([request<View>(`/api/projects/${projectId}/output/versions?versionId=${edit.versionId}`),request<{sets:PlatformSet[]}>(`/api/projects/${projectId}/platform-outputs?versionId=${edit.versionId}`)]);setView(v);setSets(p.sets);}catch(e){setError(e instanceof Error?e.message:'Could not read the versions.');}},[edit,projectId,request]);
 useEffect(()=>{void load();void request<{profiles:Profile[]}>(`/api/projects/${projectId}/platforms`).then(r=>setProfiles(r.profiles),()=>setProfiles([]));},[load,projectId,request]);
 const running=view?.versions.find(v=>ACTIVE.has(v.status))??null,platformRunning=sets.find(s=>ACTIVE.has(s.status))??null;
 useEffect(()=>{if(!running&&!platformRunning)return;const t=setInterval(()=>void load(),1500);return()=>clearInterval(t);},[running,platformRunning,load]);
 useEffect(()=>{if(!edit||saving)return;void request<Check>(`/api/projects/${projectId}/output/versions/check`,{method:'POST',body:JSON.stringify({versionId:edit.versionId})}).then(setCheck,()=>setCheck(null));},[edit,projectId,request,saving,savedAt,!!running]);// eslint-disable-line react-hooks/exhaustive-deps
 const act=async(name:string,work:()=>Promise<unknown>)=>{setBusy(name);setError('');try{await work();}catch(e){setError(e instanceof Error?e.message:'That did not work.');}finally{setBusy('');await load();}};
 const post=(path:string,body:unknown)=>request(`/api/projects/${projectId}${path}`,{method:'POST',body:JSON.stringify(body)});
 const blockedWhy=!edit?'Available once the first preview of your edit is ready (step 4).':saving?'Saving your settings…':running?`Version ${running.number} is still being made.`:check?.verdict==='BLOCKED'?'This PC cannot make it right now (see below).':'';
 const approvedKey=(sha:string)=>sets.find(s=>s.source.sha256===sha);
 const approve=(t:Target,profileIds:string[],includeFile:boolean)=>void act('approve',async()=>{await post('/final-approval',{versionId:edit!.versionId,source:t.source,sha256:t.file.sha256,watched:true,listened:true,profileIds,includeApprovedFile:includeFile});setApproving(null);});
 const approveButton=(t:Target,ready:boolean)=>{const done=approvedKey(t.file.sha256);return <>
  {done?<p className="vo-approved">✓ Approved {new Date(done.createdAt).toLocaleString()} — files below</p>:<button className="button button-primary" disabled={!ready||!!busy||approving===t.key} onClick={()=>setApproving(t.key)}>Approve this version</button>}
  {approving===t.key&&<ApproveFlow target={t} profiles={profiles} busy={!!busy} onConfirm={(ids,inc)=>approve(t,ids,inc)} onClose={()=>setApproving(null)}/>}
 </>;};
 return <div className="vo-versions">
  <div className="vo-create">
   <button className="button button-primary vo-create-button" disabled={!!blockedWhy||!!busy} onClick={()=>void act('create',()=>post('/output/versions',{versionId:edit!.versionId,settingsSavedAt:savedAt}))}>{busy==='create'?'Starting…':'＋ Create new video version'}</button>
   <span className="field-hint">{blockedWhy||`Makes ${summary} from your edit for you to watch — your current video stays as it is. No AI, no new voice; enhancement (if chosen) runs as part of it.`}</span>
  </div>
  {edit&&check&&check.verdict!=='WITHIN_BUDGET'&&<div className={`vo-pc assess-${check.verdict==='BLOCKED'?'bad':'warn'}`}><p><strong>{check.verdict==='BLOCKED'?'Not possible on this PC right now':'Heavy for this PC — will work, slower'}</strong></p><ul>{check.reasons.map((r,i)=><li key={i}>{r}</li>)}</ul>{check.recommendations.length>0&&<p className="field-hint">Suggestion: {check.recommendations.join(' ')}</p>}</div>}
  {error&&<p className="error-text" role="alert">{error}</p>}
  {edit&&view&&<div className="vo-version-list">
   {view.original&&<article className="vo-version"><header><strong>Original</strong><span className="field-hint">{describe(view.original,null)} · the first preview</span></header>
    <video controls preload="metadata" src={`/api/assets/${view.original.assetId}`}/><a className="text-button" href={`/api/assets/${view.original.assetId}`} download={fileName(view.original,'-original')}>Download</a>
    {approveButton({key:'ORIGINAL',label:'the original',source:'ORIGINAL',file:view.original,enhancement:null},true)}</article>}
   {view.versions.map(v=>{const active=ACTIVE.has(v.status),src=v.final?`/api/assets/${v.final.assetId}`:view.original?`/api/assets/${view.original.assetId}`:null;
    const job=v.job&&active?{id:v.job.id,type:'OUTPUT_VERSION',status:v.job.status,stage:v.job.stage,percent:v.job.percent,error:null,diagnostic:null}:null;
    return <article key={v.id} className="vo-version"><header><strong>New version {v.number}</strong><span className="field-hint">{describe(v.snapshot,v.snapshot.enhancement)} · {new Date(v.createdAt).toLocaleString()}</span></header>
     {active||v.status==='READY'?<ScanPlayer src={src} job={job} stages={v.stages.map(s=>STAGE_LABEL[s.name])} label={`Making version ${v.number}`}/>:null}
     <ol className="vo-stages">{v.stages.map(s=><li key={s.name} className={`st-${s.status.toLowerCase()}`}>{STAGE_LABEL[s.name]}: {s.status==='PENDING'?'waiting':s.status==='RUNNING'?'in progress':s.status==='DONE'?'done':s.status==='REUSED'?'reused (identical result already made)':s.status==='SKIPPED'?'not needed':'failed'}{s.detail&&s.name!=='QUALITY'?<span className="field-hint"> — {s.detail}</span>:null}</li>)}</ol>
     {v.status==='READY'&&(v.quality?<QualityResult q={v.quality} against="the original at matching moments"/>:v.qualityNote?<p className="field-hint">{v.qualityNote}</p>:null)}
     {v.status==='READY'&&v.properties&&<p className="field-hint">File: {v.properties.width} × {v.properties.height} · {v.properties.frameRate.replace('/1','')} fps · {v.properties.frames} frames · {v.properties.pixelFormat} · {v.properties.colorSpace}/{v.properties.colorPrimaries}/{v.properties.colorTransfer}, {v.properties.colorRange==='tv'?'limited range':v.properties.colorRange}{v.properties.iccProfile?' · ICC profile':''} · {Math.round(v.properties.bitRate/1000).toLocaleString('en-US')} kbit/s{v.properties.audio?` · audio ${v.properties.audio.codec} ${v.properties.audio.sampleRate/1000} kHz (copied unchanged)`:''}{v.snapshot.cadence?` · ${v.snapshot.cadence.label}`:''}</p>}
     {v.treatment&&<details><summary>What was applied</summary><TreatmentSummary sources={v.treatment.sources}/></details>}
     {v.status==='READY'&&v.final&&<><a className="text-button" href={`/api/assets/${v.final.assetId}`} download={fileName(v.final,v.snapshot.enhancement?'-enhanced':'')}>Download</a>{approveButton({key:v.id,label:`version ${v.number}`,source:v.id,file:v.final,enhancement:v.snapshot.enhancement},true)}</>}
     {active&&v.job&&<button className="text-button" disabled={!!busy} onClick={()=>void act('cancel',()=>request(`/api/jobs/${v.job!.id}/cancel`,{method:'POST',body:'{}'}))}>Cancel</button>}
     {(v.status==='FAILED'||v.status==='CANCELLED')&&<p className="error-text">{v.error?.message??(v.status==='CANCELLED'?'Cancelled.':'Failed.')} <button className="text-button" disabled={!!busy||!!running} onClick={()=>void act('retry',()=>post(`/output/versions/${v.id}/retry`,{}))}>Retry</button></p>}
    </article>;})}
  </div>}
  {edit&&sets.length>0&&<div className="vo-platforms"><h3>Files for your platforms</h3>
   {sets.map(s=><article key={s.id} className="vo-platform-set">
    <header><strong>From {s.source.kind==='ORIGINAL'?'the original':`version ${s.source.number}`}</strong><span className="field-hint">{describe(s.source,s.source.enhancement)} · approved {new Date(s.createdAt).toLocaleString()} · local files only, nothing is published</span></header>
    {s.job&&ACTIVE.has(s.status)&&<div className="enhance-sample-progress"><p>{s.job.status==='QUEUED'?'Waiting for the local worker…':s.job.stage}</p><div className={`scan-bar${s.job.percent===null?' scan-bar-indeterminate':''}`}><span style={s.job.percent===null?undefined:{width:`${s.job.percent}%`}}/></div><button className="text-button" onClick={()=>void act('cancel',()=>request(`/api/jobs/${s.job!.id}/cancel`,{method:'POST',body:'{}'}))}>Cancel</button></div>}
    <ul className="vo-platform-items">{s.items.map(i=><li key={i.profileId}>
     <p><strong>{i.label}</strong> <span className="field-hint">{i.width} × {i.height} · {i.status==='READY'?'ready':i.status==='RUNNING'?'being prepared…':i.status==='FAILED'?'failed':'waiting'}{i.steps.length?` · ${i.steps.join(' → ')}`:''}</span></p>
     {i.error&&<p className="error-text">{i.error}</p>}
     {i.status==='READY'&&i.artifact&&<>
      <video controls preload="metadata" src={`/api/assets/${i.artifact.assetId}`}/>
      {i.review==='PENDING'?<button className="button button-secondary" disabled={!!busy} onClick={()=>void act('review',()=>post(`/platform-outputs/${s.id}/review`,{profileId:i.profileId,sha256:i.artifact!.sha256,watched:true}))}>I watched this file — allow download</button>
       :<a className="button button-secondary" href={`/api/assets/${i.artifact.assetId}`} download={`${i.profileId}-${i.artifact.width}x${i.artifact.height}-${i.artifact.fps}fps.mp4`}>Download</a>}
      <span className="field-hint"> {i.review==='COVERED_BY_APPROVAL'?'Same file you approved.':i.review==='REVIEWED'?'Reviewed by you.':'New layout — watch it before downloading.'}</span>
     </>}
    </li>)}</ul>
    {(s.status==='FAILED'||s.status==='CANCELLED')&&<button className="text-button" disabled={!!busy||!!platformRunning} onClick={()=>void act('retry',()=>post(`/platform-outputs/${s.id}/retry`,{}))}>Retry the unfinished files</button>}
   </article>)}
  </div>}
 </div>;
}
