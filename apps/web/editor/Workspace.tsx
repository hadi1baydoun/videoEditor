import {useCallback,useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {ExportDialog} from './ExportDialog';
import {DownloadDialog} from './DownloadDialog';
import MissingScenes from '../MissingScenes';
import VideoOutput from '../simple/VideoOutput';
import {DropZone,ModelChoice,StyleBody,UploadBody,defaultStyle,styleSummary,uploadSummary,type StyleDraft} from '../simple/Cards';
import {ALL_EFFORTS,effortLabel,nearestEffort,resumeFrom,stageViews,type AutoRun,type Request} from '../simple/model';
import {useProduction,type Production} from './useProduction';
import {EditorArea,Inspector} from './EditorArea';
import {useEditor} from './useEditor';
import {createClock,type Player} from './Viewer';
import {AiChat} from './AiChat';
import {PhotoFilms,FilmVersions} from './PhotoFilms';
import {FilmScreen,FilmStrip} from './FilmStudio';
import {RevisionScreen,RevisionStrip,useRevisions} from './Revisions';
import {usePhotoFilms,type PhotoFilmsState} from './usePhotoFilms';
import {Splitter,usePanelSize} from './Splitter';
import {MakingOf,planSteps,useShow} from './Show';
import {MusicLibrary} from './MusicLibrary';

type SectionId='goal'|'recordings'|'style'|'director'|'output'|'extras';
type Status='ok'|'needs'|'busy'|'none';
export interface WorkspaceProject {id:string;title:string;goal:string}
export interface WorkspaceSource {id:string;name:string;playbackId?:string|null}

/**
 * The editor workspace (ADR-031). Centre: viewer and timeline. Right: the chat, Media, and one Settings tab that holds the
 * project's setup (Director, style, goal, output, extras) as folding sections (fewer, quieter
 * tabs). Versions and Inspector appear only when there is something to show. Top: one context button.
 */
export default function Workspace({project,sources,request,menu,onBack,onChanged,onSidecar,sidecarBusy}:{project:WorkspaceProject;sources:WorkspaceSource[];request:Request;menu:ReactNode;onBack:()=>void;onChanged:()=>void;onSidecar:(file:File|undefined)=>void;sidecarBusy:boolean}){
 const prod=useProduction(project.id,request,onChanged),{setup,choices,busy,error,actions}=prod;
 // The open side tab is remembered on this computer, so a reload comes back to the same place.
 const kept=(()=>{try{return JSON.parse(localStorage.getItem(`avf-tab-${project.id}`)??'null') as {tab:'ai'|'inspector'|'section'|'versions';section:SectionId|null}|null;}catch{return null;}})();
 const [section,setSection]=useState<SectionId|null>(kept?.section??null),[tab,setTab]=useState<'ai'|'inspector'|'section'|'versions'>(kept?.tab??'ai'),[runId,setRunId]=useState<string|null>(null);
 useEffect(()=>{try{localStorage.setItem(`avf-tab-${project.id}`,JSON.stringify({tab,section}));}catch{/* per-viewer convenience */}},[project.id,tab,section]);
 const [rightOpen,setRightOpen]=useState(true),[output,setOutput]=useState<string|null>(null);
 const loadOutput=useCallback(async()=>{try{const o=await request<{resolved?:{label:string;fps:number}}>(`/api/projects/${project.id}/output`);setOutput(o.resolved?`${o.resolved.label} · ${o.resolved.fps} fps`:null);}catch{setOutput(null);}},[project.id,request]);
 useEffect(()=>{void loadOutput();},[loadOutput]);
 const open=(id:SectionId)=>{setSection(id);setTab('section');setRightOpen(true);};
 // Photos and photo films: one shared state for the Media panel and the viewer; adding photos opens Media.
 const pf=usePhotoFilms(project.id,request),[filmId,setFilmId]=useState<string|null>(null);
 // Revisions of an existing video show under the viewer when done (play there, or download).
 const rv=useRevisions(project.id,request),[revPick,setRevPick]=useState<string|null|'none'>(null);
 useEffect(()=>{const go=()=>open('recordings');window.addEventListener('avf-open-photos',go);return()=>window.removeEventListener('avf-open-photos',go);});
 const clock=useMemo(createClock,[]),playerRef=useRef<Player|null>(null),show=useShow(playerRef),dirtyRef=useRef(false);
 const [rightW,setRightW,resetRightW]=usePanelSize('right',420);
 // A plan waiting for review opens on the timeline too (no picture rendered yet).
 // A plan, or a finished edit waiting for the owner's OK to render, opens on the timeline (nothing rendered yet).
 const planRun=(setup?.runs[0]?.planReview||setup?.runs[0]?.renderReview)&&setup.runs[0].versionId?setup.runs[0]:null;
 // While the AI makes a video, its plan opens on the timeline as soon as it exists, so the owner watches it take shape.
 const liveRun=setup?.simpleState==='PRODUCING'&&setup.runs[0]?.versionId&&!dirtyRef.current?setup.runs[0]:null;
 const pickedRun=setup?.runs.find(r=>r.id===runId)??liveRun??planRun??setup?.runs.find(r=>r.previewAssetId)??null;
 const editor=useEditor(project.id,pickedRun?.versionId&&(pickedRun.previewAssetId||pickedRun.planReview||pickedRun.renderReview||pickedRun===liveRun)?pickedRun.versionId:null,request,()=>{setRunId(null);setTab('ai');void prod.refresh();onChanged();});
 dirtyRef.current=editor.dirty;
 // A new plan on the timeline (while producing, or ready for review) is first shown as a short montage, once.
 const revealed=useRef<string|null>(null),planVersion=editor.data?.version?.id??null,reviewing=!!(liveRun||planRun)&&planVersion===(liveRun??planRun)?.versionId;
 useEffect(()=>{if(!reviewing||!planVersion||!editor.derived||revealed.current===planVersion)return;revealed.current=planVersion;void show.play(planSteps(editor));},[reviewing,planVersion,editor.derived]);// eslint-disable-line react-hooks/exhaustive-deps
 // Voice, music and checks land in the same version as the production goes on: refresh the lanes at each stage.
 const stageSig=liveRun?liveRun.stages.map(s=>`${s.stage}:${s.status}`).join(','):'';
 useEffect(()=>{if(stageSig&&planVersion===liveRun?.versionId)editor.reload();},[stageSig]);// eslint-disable-line react-hooks/exhaustive-deps
 // Export is the only button. Pressed while the edit still needs a step (unsaved changes, a plan, an
 // edit waiting to render), it does that step and keeps going until the finished video opens in Output.
 // Export opens one box in the middle (settings, then progress in %); it can be hidden while it works.
 const [exportOpen,setExportOpen]=useState(false),[exportPct,setExportPct]=useState<number|null>(null),[downloadOpen,setDownloadOpen]=useState(false);
 // Download appears only when there is a file to download: the exported files are counted here.
 const [exported,setExported]=useState(0);
 useEffect(()=>{let live=true;void request<{files:unknown[]}>(`/api/projects/${project.id}/downloads`).then(r=>{if(live)setExported(r.files.length);},()=>{});return()=>{live=false;};},[project.id,request,exportPct===null,setup?.simpleState]);
 if(!setup)return <div className="ed-loading"><p className="field-hint">{error||'Opening the editor…'}</p></div>;
 if(!setup.simpleState||!setup.frames)return <div className="ed-loading"><p className="simple-failure" role="alert">The running app server is older than this screen. Restart the app and reload the page.</p></div>;

 const runs=setup.runs,latest=runs[0]??null,selected=runs.find(r=>r.id===runId)??runs.find(r=>r.previewAssetId)??null;
 // The Director the chat bar uses (the saved Style, else the owner's last choice) — the same one the chat and the films use.
 const director=choices?.providers.find(p=>p.id===defaultStyle(setup,choices).provider)??choices?.providers[0]??null;
 const recordings=setup.recordings??[],included=recordings.filter(r=>r.included),firstSource=sources.find(s=>s.id===included[0]?.id)??sources[0]??null;
 // While an edit waits for review, the viewer plays that edit live, never an older rendered draft.
 const draftSrc=selected?.previewAssetId&&!(planRun&&!runId)?`/api/assets/${selected.previewAssetId}`:null,recordingSrc=firstSource?.playbackId?`/api/assets/${firstSource.playbackId}`:prod.localPreview?.url??null;
 // While a recording imports, say what is happening on the picture itself.
 const importing=setup.importJob&&setup.importJob.status!=='SUCCEEDED'?setup.importJob:null,active=setup.imports?.active??[],uploadingNow=prod.uploads.find(u=>u.state==='uploading');
 const importLine=uploadingNow?`Uploading ${uploadingNow.name}…`:importing||active.length?`Preparing ${active[0]?.name??'your recording'} — ${importing?.stage??'checking the file'}${importing?.progress!=null?` · ${Math.round(importing.progress*100)} %`:''}`:!firstSource?.playbackId&&prod.localPreview?'Waiting for the import to start…':null;
 const photoMode=!recordings.length&&!!((pf.view?.photos.length??0)||(pf.view?.films.length??0));
 // Films and revisions show under the viewer in any project without its own edit (not only a project of pictures).
 const filmCount=pf.view?.films.length??0,filmMode=photoMode||(!runs.length&&(filmCount>0||rv.list.length>0));
 const newestFilm=pf.view?.films.find(f=>f.status==='READY'&&f.result)??null,readyRev=rv.list.find(r=>r.status==='READY'&&r.videoUrl)??null,workingRev=rv.list.find(r=>r.status==='WAITING_FILM'||r.status==='RENDERING')??null;
 const shownRev=revPick==='none'?null:revPick?rv.list.find(r=>r.id===revPick&&r.videoUrl)??null:readyRev&&(!newestFilm||readyRev.updatedAt>((newestFilm as {updatedAt?:string}).updatedAt??newestFilm.createdAt))?readyRev:null;
 const revWait=!filmCount&&!shownRev&&workingRev?<div className="fs-screen fs-screen-busy"><div><h3>Revising “{workingRev.target.name}”</h3><p>{workingRev.progress??workingRev.stage??'Working…'}</p></div></div>:null;
 const finished=runs.filter(x=>x.previewAssetId),draftLabel=selected?`Draft ${finished.length-finished.indexOf(selected)}`:'';
 const hasDraft=runs.some(r=>r.previewAssetId),finishedCount=runs.filter(r=>r.previewAssetId).length,downloads=finishedCount+exported+(pf.view?.versions?.length??0)+rv.list.filter(r=>r.videoUrl).length;

 const status:Record<SectionId,Status>={
  goal:'ok',
  recordings:!recordings.length||setup.simpleState==='NEEDS_RIGHTS'||setup.frames.failed?'needs':setup.simpleState==='PREPARING'||!setup.frames.ready?'busy':'ok',
  style:setup.style?'ok':'none',
  director:director?.activeModel?'ok':'needs',
  output:'ok',
  extras:'none',
 };
 const summaries:Record<SectionId,string>={
  goal:project.goal||'Not set yet — optional',
  recordings:uploadSummary(setup)??'No recording yet',
  style:styleSummary(setup.style,setup)??'Not chosen yet — a tutorial for YouTube is used',
  director:director?`${director.label.split(' · ')[0]} · ${director.activeModel??'not connected'}${setup.style?.effort?` · ${effortLabel(setup.style.effort)}`:''}`:'Loading…',
  output:output??'…',
  extras:'Event sidecar · missing scenes',
 };
 const titles:Record<SectionId,string>={goal:'Goal',recordings:'Recordings',style:'Style',director:'Director',output:'Output',extras:'Extras'};

 /** What the top of the screen needs: a step the owner must do first, else the one Export button (the chat does the rest). */
 const goAheadRef={current:null as null|(()=>Promise<boolean>)};
 const context=(():{label:string;run:()=>void;disabled?:boolean;hint?:ReactNode;secondary?:ReactNode}=>{
  const s=setup.simpleState;
  if(!recordings.length&&!photoMode)return {label:'Add a recording',run:()=>open('recordings')};
  if(s==='NEEDS_RIGHTS'||s==='NEEDS_PRIVACY_REVIEW')return {label:'Confirm your recordings',run:()=>open('recordings')};
  const ready=s==='PREVIEW_READY'||s==='APPROVED'||runs.some(r=>r.previewAssetId&&r.status==='PREVIEW_READY'),canStep=editor.dirty||s==='PLAN_READY'||s==='RENDER_READY';
  const working=s==='PRODUCING'&&latest?(()=>{const v=stageViews(latest),cur=v.find(x=>x.status==='running');return `${cur?.label??'Working'}${cur?.progress!=null?` ${Math.round(cur.progress*100)} %`:'…'}`;})():null;
  const hint=exportPct!=null?<span className="ed-hint">Exporting — {exportPct} % done, {100-exportPct} % left</span>:working?<span className="ed-hint">{working}</span>:null;
  return {label:exportPct!=null?`Exporting ${exportPct} %`:'⤓ Export',run:()=>setExportOpen(true),disabled:exportPct==null&&((!ready&&!canStep&&!working)||!!busy),hint};
 })();

 /** Plan first: the Director plans and the production stops for review; Go ahead continues (with the owner's timeline edits, if any). */
 const makePlan=async(direction?:string|null)=>{if(!setup.style&&!prod.styleSaved())await actions.saveStyle({...defaultStyle(setup,choices),confirmed:true});await prod.act('produce',()=>request(`/api/projects/${project.id}/auto/start`,{method:'POST',body:JSON.stringify({confirmedSharing:true,rememberProvider:false,...(direction?{direction}:{})})}));};
 /** The owner's OK to render the edit they watched. Unsaved changes are saved first: that makes their voice and music, and the new edit waits again. */
 // A save replaces the edit that was waiting (the server cancels it and starts the new one): the state is read again
 // before anything else runs, so no step acts on the replaced edit.
 const saveFresh=async()=>{const out=await editor.actions.save();await prod.refresh();return out;};
 const renderNow=async():Promise<boolean>=>{if(!latest)return false;if(editor.dirty){return (await saveFresh()).ok;}return prod.act('render',()=>request(`/api/projects/${project.id}/auto/${latest.id}/render`,{method:'POST',body:'{}'}));};
 const goAhead=async():Promise<boolean>=>{if(!latest)return false;if(editor.dirty&&editor.data?.version?.id===latest.versionId){return (await saveFresh()).ok;}return prod.act('go',()=>request(`/api/projects/${project.id}/auto/${latest.id}/go`,{method:'POST',body:'{}'}));};
 goAheadRef.current=goAhead;
 const makeVideo=async(direction?:string|null)=>{const last=latest&&latest.status==='FAILED'&&resumeFrom(latest)?latest:null;if(last&&!direction){await actions.resume(last);return;}await makePlan(direction);};
 // Export: one owner click carries the edit through its remaining steps, then opens Output with the finished video.
 type TabId='chat'|'recordings'|'settings'|'versions'|'inspector';
 // Chat and Media first; everything else of the setup lives in Settings. Versions only once a draft exists (films have their
 // own gallery under the viewer); Inspector only for recordings, where there is a timeline to edit.
 const showVersions=finishedCount>0||(!photoMode&&runs.length>0)||(!filmMode&&(filmCount>0||rv.list.length>0)),showInspector=!photoMode;
 const tabs:[TabId,string,Status][]=[['chat','Chat','none'],['recordings','Media',status.recordings],['settings','Settings',status.director==='needs'?'needs':'none'],
  ...(showVersions?[['versions',`Versions${finishedCount?` · ${finishedCount}`:''}`,'none'] as [TabId,string,Status]]:[]),...(showInspector?[['inspector','Inspector','none'] as [TabId,string,Status]]:[])];
 const wanted:TabId=tab==='ai'?'chat':tab==='inspector'?'inspector':tab==='versions'?'versions':section==='recordings'?'recordings':section?'settings':'chat';
 const current:TabId=tabs.some(t=>t[0]===wanted)?wanted:'chat';
 const pick=(id:TabId)=>{if(id==='chat')setTab('ai');else if(id==='inspector')setTab('inspector');else if(id==='versions')setTab('versions');else if(id==='recordings')open('recordings');else {setTab('section');if(!section||section==='recordings')setSection(null);}setRightOpen(true);};
 return <div className={`ed-root ed-root-2${rightOpen?'':' ed-right-closed'}`} style={{['--right-w' as string]:`${rightW}px`}}>
  <header className="ed-top">
   <div className="ed-top-left"><button className="ed-link" onClick={onBack}>‹ Projects</button><h1 title={project.title}>{project.title}</h1></div>
   <div className="ed-top-main">
    {/* A project of pictures has no edit to export (each film has its own export); a recording project shows Export when there is an edit. */}
    {!photoMode&&<button className="button button-primary ed-context" disabled={context.disabled} onClick={context.run}>{setup.simpleState==='PRODUCING'?<span className="simple-spinner" aria-hidden/>:null}{context.label}</button>}
    {downloads>0&&<button type="button" className="button button-secondary ed-context" onClick={()=>setDownloadOpen(true)}>⤓ Download<span className="ed-count">{downloads}</span></button>}
    {context.hint}{context.secondary}</div>
   <div className="ed-top-right">{menu}</div>
  </header>
  <ExportDialog visible={exportOpen} onHide={()=>setExportOpen(false)} onWorking={setExportPct} projectId={project.id} request={request} simpleState={setup.simpleState} latest={latest} finished={selected?.previewAssetId&&selected.status==='PREVIEW_READY'?selected:runs.find(r=>r.previewAssetId&&r.status==='PREVIEW_READY')??null} dirty={editor.dirty} saveEdits={saveFresh} goAhead={goAhead} renderNow={renderNow} lastError={prod.lastError} problems={(editor.derived?.problems??[]).map(p=>{const e=editor.derived!.effects.find(x=>x.id===p.id);return {id:p.id,message:p.message,label:e?`${e.label}${e.text?` “${e.text.slice(0,70)}”`:''}`:'An effect'};})} onShow={id=>{editor.setSelection({kind:'effect',id});setTab('inspector');setRightOpen(true);}} onRemove={id=>editor.actions.removeEffect(id)}/>
  <DownloadDialog visible={downloadOpen} onHide={()=>setDownloadOpen(false)} projectId={project.id} projectTitle={project.title} request={request} drafts={finished.map((r,i)=>({id:r.id,label:`Draft ${finished.length-i}`,assetId:r.previewAssetId!}))}
   films={[...rv.list.filter(r=>r.videoUrl&&r.result).map(r=>({id:r.id,label:`Revision of ${r.target.name}`,detail:`${r.result!.width}×${r.result!.height} · ${r.result!.seconds} s`,url:r.videoUrl!})),...(pf.view?.versions??[]).map(v=>({id:v.versionId,label:v.styleName,detail:`${v.aspectRatio} · ${v.seconds} s${v.width&&v.height?` · ${v.width}×${v.height}`:''}${v.change?` · ${v.change}`:''}`,url:v.videoUrl}))]}/>

  <EditorArea show={show} reveal={reviewing&&show.active} rendering={setup.simpleState==='PRODUCING'&&!!latest?.stages.some(s=>s.stage==='RENDER'&&s.status==='RUNNING')}
   making={setup.simpleState==='PRODUCING'&&latest&&!show.active?<MakingOf run={latest} planShown={!!liveRun&&planVersion===liveRun.versionId} frames={setup.packages.filter(p=>included.some(r=>r.frames.packageId===p.id)).flatMap(p=>p.frames).map(f=>`/api/assets/${f.assetId}`)}/>:null}
   editor={editor} clock={clock} onPlayer={p=>{playerRef.current=p;}} draftSrc={draftSrc} draftLabel={draftLabel} recordingSrc={recordingSrc} onInspect={()=>{setTab('inspector');setRightOpen(true);}}
   studio={filmMode?{screen:shownRev?<RevisionScreen rev={shownRev}/>:revWait??<FilmScreen pf={pf} selectedId={filmId}/>,bottom:<><RevisionStrip list={rv.list} playing={shownRev?.id??null} onPlay={id=>setRevPick(id??'none')} projectId={project.id} request={request}/>{filmCount>0||!rv.list.length?<FilmStrip pf={pf} selectedId={filmId} onSelect={id=>{setFilmId(id);setRevPick('none');}} request={request} projectId={project.id}/>:null}</>}:null}
   bin={{videos:recordings.map(r=>({id:r.id,name:r.label??r.name,durationUs:r.durationUs,thumb:r.thumbnailAssetId?`/api/assets/${r.thumbnailAssetId}`:null,ready:!!sources.find(x=>x.id===r.id)?.playbackId})),onUpload:actions.uploadFiles,onFind:async query=>{try{await request(`/api/projects/${project.id}/music/find`,{method:'POST',body:JSON.stringify({query})});await editor.loadTracks();return null;}catch(e){return e instanceof Error?e.message:'The music search did not work.';}},library:<MusicLibrary projectId={project.id} request={request} editor={editor}/>}}
   empty={<DropZone busy={!!busy} drag={false} setDrag={()=>{}} onFiles={actions.uploadFiles} more={false}/>} status={importLine}
   notice={<p className="field-hint">{recordings.length?'Opening the timeline…':'Drop a recording on the picture to start.'}</p>}/>

  <aside className="ed-right" aria-label="Chat and project">
   {rightOpen&&<Splitter axis="x" label="Chat panel width" min={280} max={()=>Math.max(320,window.innerWidth*0.6)} measure={m=>window.innerWidth-m.clientX} onSize={setRightW} onReset={resetRightW}/>}
   <button className="ed-fold ed-fold-right" onClick={()=>setRightOpen(!rightOpen)} aria-label={rightOpen?'Fold the side panel':'Open the side panel'}>{rightOpen?'›':'‹'}</button>
   <nav className="ed-tabs ed-tabs-2" role="tablist" aria-label="Project sections">
    {tabs.map(([id,label,st])=><button key={id} role="tab" aria-selected={current===id} className="ed-tab" onClick={()=>pick(id)} title={id==='chat'?'Talk to the AI':id==='settings'?'Director, style, goal, output and extras':id==='recordings'?summaries.recordings:label}>{label}{st==='needs'&&<span className="ed-tab-dot" aria-label="needs you"/>}{st==='busy'&&<span className="simple-spinner ed-tab-spin" aria-hidden/>}</button>)}
   </nav>
   <div className="ed-panel">
    {error&&<p className="error-text" role="alert">{error}</p>}
    {current==='chat'?<AiChat show={show} onRender={renderNow} onMake={makeVideo} onPlan={makePlan} onGo={goAhead} projectId={project.id} request={request} prod={prod} director={director} run={latest} selected={selected} runs={runs} editor={editor} clock={clock} player={playerRef} onPick={id=>setRunId(id)} onOpenDirector={()=>open('director')}/>
     :current==='inspector'?<Inspector editor={editor}/>
     :current==='versions'?<><Versions runs={runs} selected={selected} onPick={r=>{if(r.id!==selected?.id&&editor.dirty&&!window.confirm('Discard your unsaved edit and open this draft?'))return;setRunId(r.id);}}/>{!photoMode&&<FilmVersions pf={pf}/>}{!filmMode&&<RevisionStrip list={rv.list} playing={null} onPlay={()=>{}} projectId={project.id} request={request}/>}</>
     :current==='recordings'?<SectionForm id="recordings" prod={prod} project={project} request={request} hasDraft={hasDraft} onChanged={()=>{onChanged();void loadOutput();}} onSidecar={onSidecar} sidecarBusy={sidecarBusy} selected={selected} pf={pf}/>
     :<div className="ed-settings">{(['director','style','goal','output','extras'] as SectionId[]).map(id=><details key={id} open={section===id} onToggle={e=>{const now=(e.currentTarget as HTMLDetailsElement).open;if(now&&section!==id)setSection(id);else if(!now&&section===id)setSection(null);}}>
       <summary><b>{id==='extras'?'More':titles[id]}</b><small>{summaries[id]}</small><StatusMark status={status[id]==='ok'?'none':status[id]}/></summary>
       {section===id&&<div className="ed-settings-body"><SectionForm id={id} prod={prod} project={project} request={request} hasDraft={hasDraft} onChanged={()=>{onChanged();void loadOutput();}} onSidecar={onSidecar} sidecarBusy={sidecarBusy} selected={selected} pf={pf}/></div>}
      </details>)}</div>}
   </div>
  </aside>
 </div>;
}

function StatusMark({status}:{status:Status}){
 if(status==='none')return null;
 return <span className={`ed-dot ed-dot-${status}`} role="img" aria-label={status==='ok'?'ready':status==='needs'?'needs you':'working'}>{status==='ok'?'✓':''}</span>;
}

function Versions({runs,selected,onPick}:{runs:AutoRun[];selected:AutoRun|null;onPick:(r:AutoRun)=>void}){
 const [open,setOpen]=useState(true);
 return <div className="ed-versions"><button className="ed-versions-head" onClick={()=>setOpen(!open)} aria-expanded={open}>Versions <span>{open?'▾':'▸'}</span></button>
  {open&&(runs.length?<ol>{runs.map((r,i)=><li key={r.id}><button className={`ed-version${selected?.id===r.id?' ed-version-on':''}`} disabled={!r.previewAssetId} onClick={()=>onPick(r)}>
   <strong>{r.previewAssetId?`Draft ${runs.filter(x=>x.previewAssetId).length-runs.filter(x=>x.previewAssetId).indexOf(r)}`:r.status==='RUNNING'?'In progress':'Attempt'}{r.ownerEdit?' · by hand':''}</strong><span>{r.approvedAt?'approved':r.status==='PREVIEW_READY'?'ready':r.status==='RUNNING'?'in progress':r.status==='FAILED'?'stopped':r.status==='CANCELLED'?'cancelled':'waiting'} · {r.createdAt.slice(11,16)}</span>
   {r.revision&&<em>“{r.revision.feedback.slice(0,60)}”</em>}
  </button></li>)}</ol>:<p className="field-hint">Drafts appear here. Every draft is kept.</p>)}
 </div>;
}

function SectionForm({id,prod,project,request,hasDraft,onChanged,onSidecar,sidecarBusy,selected,pf}:{pf:PhotoFilmsState;id:SectionId;prod:Production;project:WorkspaceProject;request:Request;hasDraft:boolean;onChanged:()=>void;onSidecar:(file:File|undefined)=>void;sidecarBusy:boolean;selected:AutoRun|null}){
 const {setup,choices,models,loadModels,busy,uploads,actions}=prod;
 if(!setup)return null;
 const replanNote=hasDraft?<p className="ed-note">Changes here apply to the next draft. Use <strong>Re-plan with AI</strong> at the top to make one; the current draft stays in Versions.</p>:null;
 if(id==='goal')return <GoalForm project={project} request={request} onSaved={onChanged} note={replanNote}/>;
 // Media: only the place to add recordings, videos and pictures. Making videos (trailers from
 // the pictures included) is asked for in the chat.
 if(id==='recordings')return <><UploadBody setup={setup} busy={!!busy} uploads={uploads} onFiles={actions.uploadFiles} onCollection={items=>void actions.saveCollection(items)} onRetry={sourceId=>void actions.retryPrepare(sourceId)} onRemove={sourceId=>void actions.removeSource(sourceId)} onRights={remember=>void actions.confirmRights(remember)}/><section className="ed-photos-section" aria-label="Pictures"><PhotoFilms pf={pf}/></section></>;
 if(id==='style')return <>{replanNote}<StyleBody key={setup.style?.savedAt??'new'} setup={setup} choices={choices} models={models} busy={!!busy} hideDirector projectId={project.id} request={request} onSave={style=>void actions.saveStyle(style)} onProve={(p,m)=>void actions.prove(p,m)} onLoadModels={loadModels}/></>;
 if(id==='director')return <DirectorForm prod={prod} note={replanNote}/>;
 if(id==='output')return <VideoOutput projectId={project.id} request={request} approved={selected?.versionId&&selected.previewAssetId&&selected.status==='PREVIEW_READY'?{versionId:selected.versionId}:null}/>;
 return <div className="ed-extras">
  <MissingScenes projectId={project.id} request={request} onChanged={()=>{void prod.refresh();onChanged();}}/>
  <h3>Event sidecar</h3>
  <p className="field-hint">The JSON file from the Algonney Capture extension. Clicks, scrolls and page changes are attached to this project; the video works without it, and event timing stays unverified until its markers are matched to the recording.</p>
  <label className="simple-drop simple-drop-small"><strong>{sidecarBusy?'Importing events…':'Drop or choose the sidecar JSON'}</strong><span>algonney-capture-….json · up to 4 MB</span>
   <input className="visually-hidden" type="file" accept=".json,application/json" disabled={sidecarBusy} onChange={e=>{onSidecar(e.target.files?.[0]);e.target.value='';}}/></label>
 </div>;
}

function GoalForm({project,request,onSaved,note}:{project:WorkspaceProject;request:Request;onSaved:()=>void;note:ReactNode}){
 const [title,setTitle]=useState(project.title),[goal,setGoal]=useState(project.goal),[state,setState]=useState<''|'saving'|'saved'|string>('');
 useEffect(()=>{setTitle(project.title);setGoal(project.goal);},[project.id,project.title,project.goal]);
 const dirty=title.trim()!==project.title||goal.trim()!==project.goal;
 const save=async()=>{setState('saving');try{await request(`/api/projects/${project.id}`,{method:'PATCH',body:JSON.stringify({title:title.trim(),goal:goal.trim()})});setState('saved');onSaved();}catch(e){setState(e instanceof Error?e.message:'Could not save.');}};
 return <form onSubmit={e=>{e.preventDefault();void save();}}>
  {note}
  <label className="simple-field">Project name<input value={title} maxLength={120} onChange={e=>{setTitle(e.target.value);setState('');}} required/></label>
  <label className="simple-field">Goal — what viewers should take away<textarea rows={14} maxLength={2000} value={goal} onChange={e=>{setGoal(e.target.value);setState('');}} placeholder="What should someone understand after watching? Optional — without a goal the Director plans from your recordings."/></label>
  <p className="field-hint">{goal.length}/2000 · the Director plans from this goal.</p>
  <button className="button button-primary" disabled={!dirty||!title.trim()||state==='saving'}>{state==='saving'?'Saving…':'Save goal'}</button>
  {state==='saved'&&<span className="field-hint"> Saved.</span>}{state&&!['saving','saved'].includes(state)&&<p className="error-text">{state}</p>}
 </form>;
}

/** Provider, exact model (with its live test) and effort; saved with the style. Only one place for these settings. */
function DirectorForm({prod,note}:{prod:Production;note:ReactNode}){
 const {setup,choices,models,loadModels,busy,actions}=prod;
 const base=setup?{...defaultStyle(setup,choices),confirmed:true}:null;
 const [provider,setProvider]=useState(base?.provider??'GLM'),[effort,setEffort]=useState<StyleDraft['effort']>(base?.effort??null);
 if(!setup||!base)return null;
 const director=choices?.providers.find(p=>p.id===provider)??null,active=director&&models[director.id]?.models.find(m=>m.id===director.activeModel),supported=director?(active?.efforts?.length?active.efforts:director.efforts):[],levels:readonly string[]=supported.length?ALL_EFFORTS:[];
 const dirty=provider!==base.provider||effort!==base.effort;
 return <form onSubmit={e=>{e.preventDefault();void actions.saveStyle({...base,provider:provider as StyleDraft['provider'],effort});}}>
  {note}
  <label className="simple-field">Director<select value={provider} onChange={e=>{setProvider(e.target.value as StyleDraft['provider']);setEffort(null);}}>{(choices?.providers??[]).map(p=><option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
  {director&&<ModelChoice key={director.id} director={director} models={models[director.id]} busy={!!busy} onProve={(p,m)=>void actions.prove(p,m)} onLoadModels={loadModels}/>}
  {director&&levels.length>0&&<label className="simple-field">Effort<select value={effort&&levels.includes(effort)?effort:''} onChange={e=>setEffort((e.target.value||null) as StyleDraft['effort'])}><option value="">{effortLabel(null,active?.defaultEffort)}</option>{levels.map(x=>{const runs=nearestEffort(x,supported);return <option key={x} value={x}>{effortLabel(x)}{runs&&runs!==x?` (runs as ${effortLabel(runs)})`:''}</option>;})}</select><span className="field-hint">How long {director.id} thinks before planning. Higher is slower but more careful.</span></label>}
  {director?.remembered&&<p className="field-hint">Remembered for this workspace.</p>}
  {director&&!director.activeModel&&<p className="ed-note">{director.id} is not connected. Pick a model above and press <strong>Use this model</strong> to run its short live test.</p>}
  <button className="button button-primary" disabled={!!busy||!dirty}>Save Director</button>
  <p className="field-hint">Provider and effort are saved with the style; the exact model is the one whose live test passed.{setup.style?'':' Saving also saves the default style.'}</p>
 </form>;
}
