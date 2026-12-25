import {useEffect,useRef,useState} from 'react';
import {stageViews,type AutoRun,type Request} from '../simple/model';

type Fps=24|25|30|50|60;
type Settings={preset:'720p'|'1080p'|'1440p'|'2160p'|'CUSTOM';aspect:'16:9'|'9:16'|'1:1'|'4:5';customWidth?:number;customHeight?:number;previewQuality:'STANDARD'|'FULL';fps:Fps;motion:'REPEAT'|'INTERPOLATE';acceleration:'CPU'|'GPU';enhancement:{preset:'OFF'|'GENTLE'|'STRONG';denoise:'AUTO'|'OFF'|'ON';sharpen:number;method:'FINISH'|'RESTORE'};renderThreads?:'AUTO'|number;savedAt?:string};
type OutputState={settings:Settings;resolved:{width:number;height:number;fps:number};enhancementPresets:Record<string,{denoise:Settings['enhancement']['denoise'];sharpen:number}>;disabled:Record<string,string>;backends:{hardwareEncoder:string|null}};
type Artifact={assetId:string;width:number;height:number;fps:number};
type Version={id:string;number:number;status:'QUEUED'|'RUNNING'|'READY'|'FAILED'|'CANCELLED';stages:{name:string;status:string}[];final:Artifact|null;error:{message:string}|null;snapshot:{width:number;height:number;fps:number;enhancement:null|{preset:string}};job:{id:string;stage:string|null;percent:number|null}|null};
type Phase='settings'|'working'|'done'|'failed';

const SIZES:[Settings['preset'],string][]=[['720p','720p HD'],['1080p','1080p Full HD'],['1440p','1440p 2K'],['2160p','4K']];
const SHAPES:[Settings['aspect'],string][]=[['16:9','Landscape 16:9'],['9:16','Vertical 9:16'],['1:1','Square 1:1'],['4:5','Portrait 4:5']];
const FPS:[Fps,string][]=[[24,'24'],[25,'25'],[30,'30'],[50,'50'],[60,'60']];
const SHORT={'720p':720,'1080p':1080,'1440p':1440,'2160p':2160} as const,RATIO={'16:9':[16,9],'9:16':[9,16],'1:1':[1,1],'4:5':[4,5]} as const;
const even=(n:number)=>Math.max(2,Math.round(n/2)*2);
/** Final size and the size the edit is rendered at (the 16:9 preview: output's short side, ≤1080 lines unless FULL). */
const resolveDraft=(s:Settings)=>{const {w,h}=sizeOf(s),short=Math.min(Math.max(360,Math.min(w,h)),2160),ph=Math.max(360,Math.floor(Math.min(short,s.previewQuality==='FULL'?2160:1080)/36)*36);return {w,h,pw:ph*16/9,ph};};
const sizeOf=(s:Settings)=>{if(s.preset==='CUSTOM')return {w:s.customWidth??1920,h:s.customHeight??1080};const short=SHORT[s.preset],[a,b]=RATIO[s.aspect];return a>=b?{w:even(short*a/b),h:short}:{w:short,h:even(short*b/a)};};
const ACTIVE=new Set(['QUEUED','RUNNING']);
/** Share of the time each step takes. */
const EDIT_WEIGHT:Record<string,number>={Planning:2.5,Building:2.5,Voice:2.5,Music:2.5,Rendering:85,Checking:5};
const OUT_WEIGHT:Record<string,number>={ANALYZE:3,SOURCE:12,RENDER:75,CADENCE:8,QUALITY:5};
const weighted=(items:{w:number;done:boolean;p:number|null}[])=>{const total=items.reduce((n,i)=>n+i.w,0)||1;return items.reduce((n,i)=>n+(i.done?i.w:i.w*(i.p??0)),0)/total;};
const THREADS:['AUTO'|number,string][]=[['AUTO','Auto'],[2,'2'],[4,'4'],[6,'6'],[8,'8'],[12,'12']];
const clock=(s:number)=>s<60?`${Math.max(1,Math.round(s))} s`:`${Math.floor(s/60)} min ${String(Math.round(s%60)).padStart(2,'0')} s`;

/**
 * Export: one box in the middle of the screen over a blurred background. It shows the output
 * settings (resolution, shape, frame rate, encoder, enhancement) already set to what is saved — pressing Export without
 * changing anything uses them. Then it does every remaining step (saves edits, makes the voice and music, renders the edit,
 * makes the file at the chosen size) and shows how much is done and how much is left, and finally downloads the file.
 */
export function ExportDialog({projectId,request,simpleState,latest,finished,dirty,saveEdits,goAhead,renderNow,lastError,problems,onShow,onRemove,onHide,visible,onWorking}:{projectId:string;request:Request;simpleState:string;latest:AutoRun|null;finished:AutoRun|null;dirty:boolean;saveEdits:()=>Promise<{ok:boolean;error?:string}>;goAhead:()=>Promise<boolean>;renderNow:()=>Promise<boolean>;lastError:()=>string;problems:{id:string;message:string;label:string}[];onShow:(id:string)=>void;onRemove:(id:string)=>void;onHide:()=>void;visible:boolean;onWorking:(percent:number|null)=>void}){
 const [state,setState]=useState<OutputState|null>(null),[draft,setDraft]=useState<Settings|null>(null),[phase,setPhase]=useState<Phase>('settings'),[error,setError]=useState('');
 const [step,setStep]=useState('Starting…'),[percent,setPercent]=useState(0),[file,setFile]=useState<Artifact|null>(null);
 const [jobPct,setJobPct]=useState<number|null>(null),[left,setLeft]=useState<string>(''),began=useRef(0),samples=useRef<[number,number][]>([]),offline=useRef(0),stopped=useRef(false),retried=useRef(0),editShare=useRef(0.5),stepAt=useRef(0),[late,setLate]=useState(false),needsEdit=useRef(false),did=useRef(new Set<string>()),versionFor=useRef<string|null>(null),outputId=useRef<string|null>(null),downloaded=useRef(false),inFlight=useRef(false),[settled,setSettled]=useState(0),link=useRef<HTMLAnchorElement>(null);
 useEffect(()=>{if(!visible||phase!=='settings')return;setError('');void request<OutputState>(`/api/projects/${projectId}/output`).then(s=>{setState(s);setDraft(pending&&s.settings.previewQuality==='STANDARD'&&Math.min(s.resolved.width,s.resolved.height)>1080?{...s.settings,previewQuality:'FULL'}:s.settings);},e=>setError(e instanceof Error?e.message:'The output settings could not be read.'));},[visible,phase,projectId,request]);
 useEffect(()=>{onWorking(phase==='working'?percent:null);},[phase,percent]);// eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{if(!visible)return;const key=(e:KeyboardEvent)=>{if(e.key==='Escape')onHide();};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);},[visible,onHide]);

 const fail=(message:string)=>{setPhase('failed');setError(message);};
 /** Moves the bar forward only, and estimates the time left from the last 90 s of progress. */
 const advance=(value:number)=>{const next=Math.min(99,Math.round(value));setPercent(p=>Math.max(p,next));const t=Date.now();samples.current=[...samples.current.filter(([at])=>t-at<90_000),[t,value]];
  const [t0,p0]=samples.current[0]!,rate=(value-p0)/((t-t0)/1000);setLeft(rate>0&&t-t0>15_000?`about ${clock((100-value)/rate)} left`:'');};
 /** Export with these settings: saved first (only when changed), then the steps run. */
 const start=async()=>{if(!draft||!state)return;setError('');
  try{if(JSON.stringify({...draft,savedAt:undefined})!==JSON.stringify({...state.settings,savedAt:undefined})){const {savedAt:_s,...body}=draft;const saved=await request<OutputState>(`/api/projects/${projectId}/output`,{method:'POST',body:JSON.stringify(body)});setState(saved);}
   // The edit's share of the bar: almost all of it when Export will reuse that render, else by the pixels each render makes.
   {const r=resolveDraft(draft),reuse=draft.previewQuality==='FULL'&&draft.aspect==='16:9'&&draft.enhancement.preset==='OFF'&&r.pw===r.w&&r.ph===r.h;editShare.current=reuse?0.95:r.pw*r.ph/(r.pw*r.ph+r.w*r.h*1.3);}
   needsEdit.current=pending;did.current.clear();inFlight.current=false;versionFor.current=null;outputId.current=null;downloaded.current=false;stopped.current=false;retried.current=0;offline.current=0;began.current=Date.now();samples.current=[];setLeft('');setFile(null);setPercent(0);setStep('Starting…');setPhase('working');}
  catch(e){setError(e instanceof Error?e.message:'The settings could not be saved.');}};

 // The running job's own progress (render %, voice, music), read from the project's job list while the edit is being made.
 useEffect(()=>{if(phase!=='working'||simpleState!=='PRODUCING'){setJobPct(null);return;}let stop=false;
  const tick=()=>void request<{jobs:{status:string;progress:number|null}[]}>(`/api/projects/${projectId}`).then(r=>{if(!stop){const j=r.jobs.find(x=>x.status==='RUNNING'&&typeof x.progress==='number');setJobPct(j?j.progress:null);}}).catch(()=>{});
  tick();const t=setInterval(tick,2000);return()=>{stop=true;clearInterval(t);};},[phase,simpleState,projectId,request]);
 // The edit's own steps: unsaved changes, a waiting plan, an edit waiting to render (each done once per run and state).
 useEffect(()=>{if(phase!=='working'||versionFor.current)return;
  // One step at a time: while a step runs (and the state it changes is read again) nothing else is started from old state.
  if(inFlight.current)return;
  const once=(k:string,what:string,work:()=>Promise<boolean|{ok:boolean;error?:string}>)=>{if(did.current.has(k))return;did.current.add(k);stepAt.current=Date.now();inFlight.current=true;
   void work().finally(()=>{inFlight.current=false;setSettled(n=>n+1);}).then(r=>{const ok=typeof r==='boolean'?r:r.ok;if(!ok)fail(`${what} did not work: ${(typeof r==='object'&&r.error)||lastError()||'no reason was given'}`);},e=>fail(`${what} did not work: ${e instanceof Error?e.message:'unknown error'}`));};
  const scale=needsEdit.current?editShare.current:0;
  if(dirty){setStep('Saving your changes…');once(`save:${latest?.id}`,'Saving your changes',saveEdits);return;}
  if(simpleState==='PLAN_READY'){setStep('Making the voice and music…');once(`go:${latest?.id}`,'Continuing the plan',goAhead);return;}
  if(simpleState==='RENDER_READY'){setStep('Starting the render…');once(`render:${latest?.id}`,'Starting the render',renderNow);return;}
  if(simpleState==='PRODUCING'&&latest){const v=stageViews(latest),doneN=v.filter(x=>x.status==='done'||x.status==='skipped').length,cur=v.find(x=>x.status==='running'),p=cur?.progress??jobPct;
   setStep(`${cur?.label??'Working'}${p!=null?` ${Math.round(p*100)} %`:''}`);void doneN;advance(100*scale*weighted(v.map(x=>({w:EDIT_WEIGHT[x.label]??2.5,done:x.status==='done'||x.status==='skipped',p:x===cur?p:null}))));return;}
  if((simpleState==='PREVIEW_READY'||simpleState==='APPROVED')&&latest?.versionId&&latest.previewAssetId){versionFor.current=latest.versionId;return;}
  // A step this export started stopped: say so. Otherwise (nothing new waiting) the finished draft is exported.
  if(simpleState==='FAILED'&&needsEdit.current){fail(latest?.error?.message??'The video stopped. The chat says why.');return;}
  if(finished?.versionId){versionFor.current=finished.versionId;return;}
  fail('There is no finished video to export yet. Tell the chat what to make first.');
 },[phase,simpleState,latest,dirty,jobPct,settled]);// eslint-disable-line react-hooks/exhaustive-deps

 // The file at the chosen size: an identical finished one is reused, else one output version is made and followed.
 useEffect(()=>{if(phase!=='working')return;let stop=false;const base=needsEdit.current?50:0,span=100-base;
  const tick=async()=>{const versionId=versionFor.current;if(!versionId||stop)return;
   try{offline.current=0;const view=await request<{original:Artifact|null;versions:Version[]}>(`/api/projects/${projectId}/output/versions?versionId=${versionId}`),out=state?.resolved;
    let v=outputId.current?view.versions.find(x=>x.id===outputId.current):undefined;
    if(!v&&!outputId.current){
     const same=out&&view.versions.find(x=>x.status==='READY'&&x.final&&x.snapshot.width===out.width&&x.snapshot.height===out.height&&x.snapshot.fps===out.fps&&(x.snapshot.enhancement?.preset??'OFF')===(draft?.enhancement.preset??'OFF'));
     if(same){outputId.current=same.id;v=same;}
     else{const busy=view.versions.find(x=>ACTIVE.has(x.status));if(busy){outputId.current=busy.id;v=busy;}
      else{setStep('Starting the export…');const made=await request<{created:string}>(`/api/projects/${projectId}/output/versions`,{method:'POST',body:JSON.stringify({versionId,settingsSavedAt:state?.settings.savedAt})});outputId.current=made.created;return;}}}
    if(!v)return;
    if(v.status==='READY'&&v.final){setPercent(100);setLeft('');setFile(v.final);setPhase('done');return;}
    // Stopped by an app restart (not by Stop the export): it continues from the finished stages, twice at most.
    if(v.status==='CANCELLED'&&!stopped.current&&retried.current<2){retried.current++;setStep('The export was interrupted — continuing where it stopped…');await request(`/api/projects/${projectId}/output/versions/${v.id}/retry`,{method:'POST',body:'{}'});return;}
    if(v.status==='FAILED'||v.status==='CANCELLED'){fail(v.error?.message??'The export stopped.');return;}
    const cur=v.stages.find(s=>s.status==='RUNNING'),p=(v.job?.percent??0)/100;
    setStep(`${v.job?.stage??(v.status==='QUEUED'?'Waiting for the local worker…':`Making the ${v.snapshot.width} × ${v.snapshot.height} file`)}`);advance(base+span*weighted(v.stages.map(s=>({w:OUT_WEIGHT[s.name]??5,done:['DONE','REUSED','SKIPPED'].includes(s.status),p:s===cur?p:null}))));}
   // A short outage (the app restarting, a busy moment) is waited out for a minute before it counts as a failure.
   catch(e){offline.current++;if(offline.current<40){setStep('Reconnecting to the app…');return;}fail(e instanceof Error?e.message:'The export could not continue.');}};
  void tick();const timer=setInterval(()=>void tick(),1500);return()=>{stop=true;clearInterval(timer);};
 },[phase,simpleState,latest?.versionId]);// eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{setLate(false);if(phase!=='working')return;const t=setTimeout(()=>setLate(true),45_000);return()=>clearTimeout(t);},[phase,percent,step]);
 // The finished file downloads once by itself; the button stays for another copy.
 useEffect(()=>{if(phase==='done'&&file&&!downloaded.current){downloaded.current=true;setTimeout(()=>{const a=document.createElement('a');a.href=`/api/assets/${file.assetId}`;a.download=`video-${file.width}x${file.height}-${file.fps}fps.mp4`;document.body.appendChild(a);a.click();a.remove();},300);}},[phase,file]);

 const cancel=async()=>{stopped.current=true;const id=outputId.current;if(id){try{const versionId=versionFor.current;const view=versionId?await request<{versions:Version[]}>(`/api/projects/${projectId}/output/versions?versionId=${versionId}`):null;const job=view?.versions.find(v=>v.id===id)?.job;if(job)await request(`/api/jobs/${job.id}/cancel`,{method:'POST',body:'{}'});}catch{/* the export may already be finished */}}setPhase('settings');onHide();};
 const pending=dirty||['PLAN_READY','RENDER_READY','PRODUCING'].includes(simpleState);
 if(!visible)return null;
 const size=draft?sizeOf(draft):null,disabled=state?.disabled??{},why=(k:string)=>disabled[k];
 const chips=<T extends string|number>(label:string,value:T,options:[T,string][],pick:(v:T)=>void,prefix:string)=><div className="chip-group" role="radiogroup" aria-label={label}>{options.map(([k,name])=><button type="button" key={String(k)} className="chip" role="radio" aria-checked={value===k} disabled={!!why(`${prefix}:${k}`)&&value!==k} title={why(`${prefix}:${k}`)} onClick={()=>pick(k)}>{name}</button>)}</div>;
 const set=(patch:Partial<Settings>)=>setDraft(d=>{if(!d)return d;const next={...d,...patch};if(next.fps<=30&&next.motion==='INTERPOLATE')next.motion='REPEAT';return next;});
 const enh=(preset:Settings['enhancement']['preset'])=>{if(!draft||!state)return;const p=state.enhancementPresets[preset];set({enhancement:{preset,denoise:p?.denoise??'AUTO',sharpen:p?.sharpen??0,method:'FINISH'}});};
 return <div className="xp-backdrop" role="presentation" onPointerDown={e=>{if(e.target===e.currentTarget&&phase!=='working')onHide();}}>
  <div className="xp-box" role="dialog" aria-modal="true" aria-labelledby="xp-title">
   <header className="xp-head"><h2 id="xp-title">{phase==='done'?'Your video is ready':phase==='working'?'Exporting your video':'Export video'}</h2><button type="button" className="xp-close" aria-label="Close" onClick={onHide}>✕</button></header>
   {phase==='settings'&&<>
    {!draft||!state?<p className="field-hint">{error||'Loading the output settings…'}</p>:<>
     <p className="xp-summary">Final file <strong>{size!.w} × {size!.h} · {draft.fps} fps</strong> <span className="field-hint">— press Export to use these, or change them first.</span></p>
     <p className="field-hint">{dirty?'Your unsaved changes are saved, then the edit is rendered and exported.':simpleState==='PLAN_READY'?'The plan is finished first (voice, music), then rendered and exported.':simpleState==='RENDER_READY'?'Your current edit is rendered first, then exported.':simpleState==='PRODUCING'?'The video being made now is exported when it is finished.':finished?'Your finished video is exported.':'There is no finished video yet — tell the chat what to make first.'}</p>
     <div className="xp-row"><span>Resolution</span>{chips('Resolution',draft.preset==='CUSTOM'?'1080p':draft.preset,SIZES,preset=>set({preset}),'preset')}</div>
     <div className="xp-row"><span>Shape</span>{chips('Shape',draft.aspect,SHAPES,aspect=>set({aspect}),'aspect')}</div>
     <div className="xp-row"><span>Frame rate</span>{chips('Frame rate',draft.fps,FPS,fps=>set({fps}),'fps')}</div>
     <div className="xp-row"><span>Sharpen</span>{chips('Enhancement',draft.enhancement.preset,[['OFF','Off'],['GENTLE','Gentle'],['STRONG','Strong']],enh,'enhancement')}</div>
     {pending&&Math.min(size!.w,size!.h)>1080&&<div className="xp-row"><span>Render</span>{chips('Render',draft.previewQuality,[['FULL','Once, at the final size (faster)'],['STANDARD','Preview first at 1080p, then again']],previewQuality=>set({previewQuality}),'previewQuality')}</div>}
     <div className="xp-row"><span>Speed</span>{chips('Frames rendered at the same time',draft.renderThreads??'AUTO',THREADS,renderThreads=>set({renderThreads}),'threads')}</div>
     <div className="xp-row"><span>Encoder</span>{chips('Encoder',draft.acceleration,[['CPU','CPU'],['GPU',`GPU${state.backends.hardwareEncoder?` (${state.backends.hardwareEncoder})`:''}`]],acceleration=>set({acceleration}),'acceleration')}</div>
     <p className="field-hint">Speed is how many frames are rendered at the same time. Auto fits this PC's cores and free memory; more is faster but uses more memory.</p>
     {draft.aspect!=='16:9'&&<p className="field-hint">Another shape places your 16:9 edit inside it with margins; nothing is cropped.</p>}
     {dirty&&problems.length>0&&<div className="xp-problems" role="alert"><strong>Fix {problems.length===1?'this':'these'} first — the video cannot be made with {problems.length===1?'it':'them'}:</strong><ul>{problems.map(p=><li key={p.id}><span>{p.label}: {p.message}</span> <button type="button" className="ed-link" onClick={()=>{onShow(p.id);onHide();}}>Show</button><button type="button" className="ed-link" onClick={()=>onRemove(p.id)}>Remove</button></li>)}</ul></div>}
     {error&&<p className="error-text" role="alert">{error}</p>}
     <div className="xp-actions"><button type="button" className="button button-primary" disabled={dirty&&problems.length>0} onClick={()=>void start()}>⤓ Export</button><button type="button" className="text-button" onClick={onHide}>Cancel</button></div>
     <p className="field-hint">More options (custom size, motion, preview quality) are in Output.</p>
    </>}
   </>}
   {phase==='working'&&<div className="xp-progress">
    <div className="xp-percent"><strong>{percent} %</strong><span>{clock((Date.now()-began.current)/1000)} so far{left?` · ${left}`:''}</span></div>
    <div className="scan-bar xp-bar"><span style={{width:`${percent}%`}}/></div>
    <p className="field-hint">{step}</p>
    {late&&<p className="field-hint">No progress for 45 s. {simpleState==='PRODUCING'?'This step is still running on this PC.':'If nothing changes, stop the export and look at the chat for the reason.'}</p>}
    <div className="xp-actions"><button type="button" className="button button-secondary" onClick={onHide}>Hide — keep exporting</button><button type="button" className="text-button" onClick={()=>void cancel()}>Stop the export</button></div>
   </div>}
   {phase==='done'&&file&&<div className="xp-progress">
    <div className="xp-percent"><strong>100 %</strong><span>{file.width} × {file.height} · {file.fps} fps</span></div>
    <div className="scan-bar xp-bar"><span style={{width:'100%'}}/></div>
    <p>The download started. If it did not, press Download.</p>
    <div className="xp-actions"><a ref={link} className="button button-primary" href={`/api/assets/${file.assetId}`} download={`video-${file.width}x${file.height}-${file.fps}fps.mp4`}>⤓ Download</a><button type="button" className="text-button" onClick={()=>{setPhase('settings');}}>Export another size</button><button type="button" className="text-button" onClick={()=>{setPhase('settings');onHide();}}>Close</button></div>
   </div>}
   {phase==='failed'&&<div className="xp-progress"><p className="error-text" role="alert">{error}</p><div className="xp-actions"><button type="button" className="button button-primary" onClick={()=>setPhase('settings')}>Try again</button><button type="button" className="text-button" onClick={()=>{setPhase('settings');onHide();}}>Close</button></div></div>}
  </div>
 </div>;
}
