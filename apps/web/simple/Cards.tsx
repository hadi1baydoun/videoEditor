import {useEffect,useState,type ReactNode} from 'react';
import MusicPicker from './MusicPicker';
import {MotionLook} from './MotionLook';
import {CONTENT_TYPES,PLATFORMS,clock,effortLabel,lastDirector,elapsed,plainFailure,resumeFrom,runTiming,stageViews,type AutoRun,type AutoSetup,type DirectorChoice,type DirectorChoices,type DirectorModelList,type Style} from './model';

/** One step of the Simple flow: open (current) or a one-line summary. */
export function Step({n,title,open,summary,onChange,children}:{n:number;title:string;open:boolean;summary?:ReactNode;onChange?:()=>void;children?:ReactNode}){
 return <section className={`simple-card${open?' simple-card-open':''}`} aria-current={open?'step':undefined}>
  <header><span className="simple-step">{n}</span><h2>{title}</h2>{!open&&summary!=null&&<p className="simple-summary">{summary}</p>}{!open&&onChange&&<button className="text-button" onClick={onChange}>Change</button>}</header>
  {open&&<div className="simple-body">{children}</div>}
 </section>;
}

/** A file the owner chose in this browser session, uploaded one at a time (the server accepts one upload at a time). */
export type UploadItem={key:string;name:string;state:'waiting'|'uploading'|'done'|'failed';error?:string};
type Recording=AutoSetup['recordings'][number];
export type CollectionDraft={sourceId:string;label:string|null;description:string|null;included:boolean};
const toDraft=(r:Recording[]):CollectionDraft[]=>r.map(x=>({sourceId:x.id,label:x.label,description:x.description,included:x.included}));

/**
 * Upload (owner, 2026-10-01): one or several recordings — e.g. introduction, demonstration and results — combined into one
 * video. Order, names, descriptions and inclusion are saved for this project; excluding a recording keeps its original.
 * Each recording is prepared on its own and can be retried on its own.
 */
export function UploadBody({setup,busy,uploads,onFiles,onRights,onCollection,onRetry,onRemove}:{setup:AutoSetup;busy:boolean;uploads:UploadItem[];onFiles:(files:File[])=>void;onRights:(remember:boolean)=>void;onCollection:(items:CollectionDraft[])=>void;onRetry:(sourceId:string)=>void;onRemove?:(sourceId:string)=>void}){
 const [drag,setDrag]=useState(false),[own,setOwn]=useState(false),[remember,setRemember]=useState(true);
 const recordings=setup.recordings??[],limits=setup.limits,included=recordings.filter(r=>r.included);
 const [draft,setDraft]=useState<CollectionDraft[]>(()=>toDraft(recordings));
 const ids=recordings.map(r=>`${r.id}:${r.included}:${r.order}`).join(',');
 useEffect(()=>{setDraft(toDraft(recordings));},[ids]);// eslint-disable-line react-hooks/exhaustive-deps
 const save=(next:CollectionDraft[])=>{setDraft(next);onCollection(next);};
 const move=(i:number,d:number)=>{const j=i+d;if(j<0||j>=draft.length)return;const next=[...draft];[next[i],next[j]]=[next[j],next[i]];save(next);};
 const patch=(i:number,p:Partial<CollectionDraft>,persist=true)=>{const next=draft.map((x,k)=>k===i?{...x,...p}:x);if(persist)save(next);else setDraft(next);};
 const rightsNeeded=setup.simpleState==='NEEDS_RIGHTS';
 const pendingUploads=uploads.filter(u=>u.state!=='done'),active=setup.imports?.active??[],failedImports=setup.imports?.failed??[];
 return <div>
  {rightsNeeded&&<div className="simple-notice">
   <p>Before the Director looks at {included.filter(r=>!r.rights).map(r=><strong key={r.id}>{r.label??r.name} </strong>)}confirm {included.filter(r=>!r.rights).length>1?'they are':'it is'} yours to edit.</p>
   <label><input type="checkbox" checked={own} onChange={e=>setOwn(e.target.checked)}/> I made {included.length>1?'these recordings':'this recording'} or I’m allowed to edit {included.length>1?'them':'it'}</label>
   <label><input type="checkbox" checked={remember} onChange={e=>setRemember(e.target.checked)}/> Remember this for all my uploads</label>
   <button className="button button-primary" disabled={!own||busy} onClick={()=>onRights(remember)}>Continue</button>
  </div>}
  {setup.simpleState==='NEEDS_PRIVACY_REVIEW'&&<p className="simple-notice">A recording needs a privacy check before it is shared with the Director, so it is on hold.</p>}
  {recordings.length>0&&<ol className="rec-list">
   {draft.map((d,i)=>{const r=recordings.find(x=>x.id===d.sourceId);if(!r)return null;return <li key={r.id} className={`rec-item${d.included?'':' rec-excluded'}`}>
    <div className="rec-thumb">{r.thumbnailAssetId?<img src={`/api/assets/${r.thumbnailAssetId}`} alt="" loading="lazy"/>:<span aria-hidden>▶</span>}<span className="rec-number">{d.included?draft.filter(x=>x.included).indexOf(d)+1:'–'}</span></div>
    <div className="rec-main">
     <input className="rec-label" aria-label={`Name for ${r.name}`} maxLength={60} placeholder={`Name, e.g. ${['Introduction','Demonstration','Results','Summary'][i]??'Part '+(i+1)}`} value={d.label??''} onChange={e=>patch(i,{label:e.target.value||null},false)} onBlur={()=>save(draft)}/>
     <p className="field-hint">{r.name} · {clock(r.durationUs)} · {r.width} × {r.height}{r.hasAudio?' · has sound':' · no sound'}</p>
     <details className="rec-note"><summary>{d.description?'Note for the Director':'Add a note (optional)'}</summary><textarea rows={2} maxLength={300} value={d.description??''} placeholder="What this part shows, in your words (the Director treats it as your note, not as proof)." onChange={e=>patch(i,{description:e.target.value||null},false)} onBlur={()=>save(draft)}/></details>
     <p className="rec-status">{!d.included?'Not in this video — kept in the project'
      :!r.rights?'Waiting for your confirmation'
      :!r.privacy?'Privacy check'
      :r.frames.ready?`✓ Ready · ${r.frames.count} frames for the Director`
      :r.frames.preparing?<><span className="simple-spinner" aria-hidden/> Getting ready{r.frames.progress!=null?` · ${Math.round(r.frames.progress*100)} %`:'…'}</>
      :r.frames.failed?<span className="error-text">Preparing failed ({r.frames.failed}) <button className="text-button" disabled={busy} onClick={()=>onRetry(r.id)}>Try again</button></span>
      :<><span className="simple-spinner" aria-hidden/> Waiting to be prepared</>}</p>
    </div>
    <div className="rec-actions">
     <button type="button" className="text-button" aria-label="Move up" disabled={busy||i===0} onClick={()=>move(i,-1)}>↑</button>
     <button type="button" className="text-button" aria-label="Move down" disabled={busy||i===draft.length-1} onClick={()=>move(i,1)}>↓</button>
     {onRemove&&<button type="button" className="text-button rec-delete" aria-label={`Delete ${r.label??r.name}`} title="Delete this video from the project" disabled={busy} onClick={()=>{if(window.confirm(`Delete “${r.label??r.name}” from this project?

It leaves Media and every new edit. Drafts already made from it can no longer be rendered again.`))onRemove(r.id);}}>🗑 Delete</button>}
     <label className="rec-include" title={!d.included&&included.length>=limits.maxRecordings?`At most ${limits.maxRecordings} recordings per video`:''}><input type="checkbox" checked={d.included} disabled={busy||(!d.included&&draft.filter(x=>x.included).length>=limits.maxRecordings)||(d.included&&draft.filter(x=>x.included).length===1)} onChange={e=>patch(i,{included:e.target.checked})}/> In video</label>
    </div>
   </li>;})}
  </ol>}
  {(pendingUploads.length>0||active.length>0||failedImports.length>0)&&<ul className="rec-uploads">
   {pendingUploads.map(u=><li key={u.key}>{u.state==='uploading'?<span className="simple-spinner" aria-hidden/>:null} {u.name} — {u.state==='waiting'?'waiting to upload':u.state==='uploading'?'uploading…':<span className="error-text">upload failed: {u.error}</span>}</li>)}
   {active.map(j=><li key={j.id}><span className="simple-spinner" aria-hidden/> {j.name} — checking and preparing{j.progress!=null?` · ${Math.round(j.progress*100)} %`:''}</li>)}
   {failedImports.map(j=><li key={j.id} className="error-text">{j.name} could not be imported{j.error?` (${j.error})`:''}. Choose the file again, or export it from your recorder as MP4. Your other recordings are kept.</li>)}
  </ul>}
  <DropZone busy={busy} drag={drag} setDrag={setDrag} onFiles={onFiles} more={recordings.length>0}/>
  {recordings.length>0&&<p className="field-hint">Up to {limits.maxRecordings} recordings make one video, in this order. The Director sees {limits.frameLimit} frames per plan, so each included recording gets {limits.frameBudget} frames. Names and notes help the Director; they are not treated as proof of what a recording shows.</p>}
 </div>;
}
export function DropZone({busy,drag,setDrag,onFiles,more}:{busy:boolean;drag:boolean;setDrag:(v:boolean)=>void;onFiles:(files:File[])=>void;more:boolean}){
 return <label className={`simple-drop${more?' simple-drop-small':''}${drag?' simple-drop-over':''}`} onDragOver={e=>{e.preventDefault();setDrag(true);}} onDragLeave={()=>setDrag(false)} onDrop={e=>{e.preventDefault();setDrag(false);onFiles([...e.dataTransfer.files]);}}>
  <strong>{more?'Add more recordings':'Drop your recordings here'}</strong><span>one or several · or click to choose · MP4, MKV, MOV or WebM — or photos (PNG, JPG, WebP) for a photo film</span>
  <input className="visually-hidden" type="file" multiple accept=".mp4,.mkv,.mov,.webm,.png,.jpg,.jpeg,.webp,.bmp" disabled={busy} onChange={e=>{onFiles([...(e.target.files??[])]);e.target.value='';}}/>
 </label>;
}
export const uploadSummary=(setup:AutoSetup)=>{const inc=(setup.recordings??[]).filter(r=>r.included);if(!inc.length)return null;const total=inc.reduce((n,r)=>n+r.durationUs,0),names=inc.map(r=>r.label??r.name).join(' → ');return `${inc.length>1?`${inc.length} recordings: ${names}`:names} · ${clock(total)}${setup.frames.ready?'':setup.frames.failed?' · preparation failed':` · getting ready (${setup.frames.readyCount}/${setup.frames.total})…`}`;};
/** Review information: how much of each recording the edit shows; parts left out are named, not hidden. */
export function SourceUsage({run}:{run:AutoRun}){
 const u=run.sourceUsage;if(!u||(u.length<2&&!u.some(x=>x.note)))return null;
 return <details className="field-hint" open={u.some(x=>x.note)}><summary>Recordings in this edit</summary><ul>{u.map((x,i)=><li key={x.sourceId}>{i+1}. {x.label}: {clock(x.shownUs)} on screen from {clock(x.durationUs)} recorded{x.note?<strong> — {x.note}</strong>:''}</li>)}</ul></details>;
}

export type StyleDraft=Omit<Style,'savedAt'>;
export function defaultStyle(setup:AutoSetup,choices:DirectorChoices|null):StyleDraft{
 if(setup.style){const {savedAt:_savedAt,...saved}=setup.style;return saved;}
 return {contentType:'TUTORIAL',targetPlatforms:['YOUTUBE'],narrationMode:'NARRATED',originalAudio:'OFF',music:{mode:'AUTO',trackIds:[]},direction:null,audience:'General viewers',provider:choices?.providers.find(p=>p.id===choices.defaultProvider)?.id??choices?.providers.find(p=>p.id===lastDirector().provider)?.id??choices?.providers.find(p=>p.id==='GLM')?.id??choices?.providers[0]?.id??'GLM',effort:(lastDirector().effort??choices?.reasoningEffort??null) as StyleDraft['effort'],confirmed:true};
}
export function StyleBody({setup,choices,models={},busy,onSave,onProve,onLoadModels=()=>{},hideDirector=false,projectId,request}:{setup:AutoSetup;choices:DirectorChoices|null;models?:Record<string,DirectorModelList|undefined>;busy:boolean;onSave:(style:StyleDraft)=>void;onProve:(provider:string,model:string)=>void;onLoadModels?:(provider:string,refresh?:boolean)=>void;hideDirector?:boolean;projectId?:string;request?:<T>(path:string,init?:RequestInit)=>Promise<T>}){
 const [draft,setDraft]=useState<StyleDraft>(()=>defaultStyle(setup,choices)),set=(patch:Partial<StyleDraft>)=>setDraft(d=>({...d,...patch}));
 const director=choices?.providers.find(p=>p.id===draft.provider)??null;
 const [picked,setPicked]=useState<{id:string;title:string}|null>(null),chosenTitle=draft.music.trackIds[0]?(picked?.id===draft.music.trackIds[0]?picked.title:setup.music.find(m=>m.id===draft.music.trackIds[0])?.title??null):null;
 return <form onSubmit={e=>{e.preventDefault();onSave({...draft,confirmed:true});}}>
  <Chips label="What kind of video?" options={CONTENT_TYPES} value={[draft.contentType]} onPick={v=>set({contentType:v as StyleDraft['contentType']})}/>
  <Chips label="Where will it be posted?" multi options={PLATFORMS} value={draft.targetPlatforms} onPick={v=>set({targetPlatforms:draft.targetPlatforms.includes(v as never)?draft.targetPlatforms.length>1?draft.targetPlatforms.filter(p=>p!==v):draft.targetPlatforms:[...draft.targetPlatforms,v as StyleDraft['targetPlatforms'][number]]})}/>
  <Chips label="Sound" options={[['NARRATED|OFF','Narration'],['NARRATED|UNDER_NARRATION','Narration + recording sound'],['NO_NARRATION|FULL','Recording sound only'],['NO_NARRATION|OFF','No voice']] as const} value={[`${draft.narrationMode}|${draft.originalAudio??'OFF'}`]} onPick={v=>{const [n,o]=v.split('|');set({narrationMode:n as StyleDraft['narrationMode'],originalAudio:o as StyleDraft['originalAudio']});}}/>
  {(draft.originalAudio??'OFF')!=='OFF'&&<p className="field-hint">{draft.originalAudio==='FULL'?'Each recording keeps its own sound wherever it plays at normal speed; sped-up parts are silent.':'Each recording\'s own sound plays quietly under the narration at normal speed; sped-up parts are silent.'} Recordings without sound stay silent.</p>}
  <Chips label="Music" options={setup.music.length||(projectId&&request)?[['AUTO','Pick for me'],['CHOSEN',projectId&&request?'I choose (10 suggestions)':'Choose tracks'],['NONE','No music']] as const:[['AUTO','Pick for me'],['NONE','No music']] as const} value={[draft.music.mode]} onPick={v=>set({music:{mode:v as StyleDraft['music']['mode'],trackIds:v==='CHOSEN'&&projectId&&request?draft.music.trackIds.slice(0,1):draft.music.trackIds}})}/>
  {draft.music.mode==='AUTO'&&<p className="field-hint">{setup.music.length>=3?`The Director picks from your ${setup.music.length} tracks and uses only as many as the video needs.`:'The app finds free instrumental music that suits this video; the Director places it in sections with fades, and the music dips under the voice.'}</p>}
  {draft.music.mode==='CHOSEN'&&projectId&&request&&<>
   <p className="field-hint">{chosenTitle?<>Music for this video: <strong>{chosenTitle}</strong>. Save style to use it — the Director uses only this track.</>:'Listen and choose one track. Not happy with these? Show ten others or search a mood.'}</p>
   <MusicPicker projectId={projectId} request={request} contentType={draft.contentType} chosenId={draft.music.trackIds[0]??null} onChosen={t=>{setPicked(t);set({music:{mode:'CHOSEN',trackIds:[t.id]}});}}/>
  </>}
  {draft.music.mode==='CHOSEN'&&!(projectId&&request)&&<div className="simple-tracks">{setup.music.map(m=><label key={m.id}><input type="checkbox" checked={draft.music.trackIds.includes(m.id)} onChange={e=>set({music:{mode:'CHOSEN',trackIds:e.target.checked?[...draft.music.trackIds,m.id]:draft.music.trackIds.filter(id=>id!==m.id)}})}/> {m.title} — {m.creator} <span className="small-muted">{clock(m.durationUs)}</span></label>)}</div>}
  <MotionLook value={draft.motion} onChange={motion=>set({motion})}/>
  <label className="simple-field">Anything the Director should know? <span className="small-muted">optional</span><textarea rows={3} maxLength={4000} value={draft.direction??''} onChange={e=>set({direction:e.target.value||null})} placeholder="e.g. Keep it under three minutes and highlight the backtest results."/></label>
  <details className="simple-more"><summary>More options</summary>
   <label className="simple-field">Audience<input value={draft.audience} maxLength={500} onChange={e=>set({audience:e.target.value})}/></label>
   {!hideDirector&&<><label className="simple-field">Director<select value={draft.provider} onChange={e=>set({provider:e.target.value as StyleDraft['provider'],effort:null})}>{(choices?.providers??[]).map(p=><option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
   {director&&<ModelChoice key={director.id} director={director} models={models[director.id]} busy={busy} onProve={onProve} onLoadModels={onLoadModels}/>}
   {director&&(()=>{const active=models[director.id]?.models.find(m=>m.id===director.activeModel),levels=active?.efforts?.length?active.efforts:director.efforts;return levels.length>0&&<label className="simple-field">Effort<select value={draft.effort&&levels.includes(draft.effort)?draft.effort:''} onChange={e=>set({effort:(e.target.value||null) as StyleDraft['effort']})}><option value="">{effortLabel(null,active?.defaultEffort)}</option>{levels.map(x=><option key={x} value={x}>{effortLabel(x)}</option>)}</select><span className="field-hint">How long {director.id} thinks before planning. Higher is slower but more careful.</span></label>;})()}</>}
  </details>
  <button className="button button-primary" type="submit" disabled={busy||(draft.music.mode==='CHOSEN'&&!draft.music.trackIds.length)}>Save style</button>
 </form>;
}
/** The provider's own model list, filled in automatically; the owner only picks. A new pick runs its live test before use. */
export function ModelChoice({director,models,busy,onProve,onLoadModels}:{director:DirectorChoice;models:DirectorModelList|undefined;busy:boolean;onProve:(provider:string,model:string)=>void;onLoadModels:(provider:string,refresh?:boolean)=>void}){
 useEffect(()=>{if(!models)onLoadModels(director.id);},[director.id,models,onLoadModels]);
 const active=director.activeModel,listed=models?.models??[],ids=[...new Set([...(active?[active]:[]),...listed.filter(m=>m.usable).map(m=>m.id)])],unusable=listed.filter(m=>!m.usable&&m.id!==active);
 const [pick,setPick]=useState(active??ids[0]??'');useEffect(()=>{if(!pick&&ids[0])setPick(active??ids[0]);},[pick,active,ids]);
 const note=(id:string)=>id===active?' — in use':director.provenModels.includes(id)?' — tested before':'';
 return <div className="simple-model">
  <label className="simple-field">Model<select value={pick} disabled={!ids.length} onChange={e=>setPick(e.target.value)}>{ids.length?ids.map(id=><option key={id} value={id}>{id}{note(id)}</option>):<option value="">{models?'No usable models listed':'Loading models…'}</option>}{unusable.map(m=><option key={m.id} value={m.id} disabled>{m.id} — {m.reason}</option>)}</select></label>
  {models?.error&&<p className="field-hint">{models.error} <button type="button" className="text-button" onClick={()=>onLoadModels(director.id,true)}>Try again</button></p>}
  {pick&&pick!==active&&<><button type="button" className="button button-secondary" disabled={busy} onClick={()=>onProve(director.id,pick)}>Use this model</button><p className="field-hint">It runs a short live test with this exact model first. Until it passes, {active?<code>{active}</code>:'nothing'} stays in use.</p></>}
  {!active&&!pick&&models&&!models.models.length&&<p className="field-hint">{director.id} lists no model the Director can use.</p>}
 </div>;
}
function Chips<T extends string>({label,options,value,onPick,multi}:{label:string;options:readonly (readonly [T,string])[];value:readonly string[];onPick:(v:T)=>void;multi?:boolean}){
 return <fieldset className="chip-group"><legend>{label}</legend>{options.map(([key,name])=><button type="button" key={key} className="chip" role={multi?'checkbox':'radio'} aria-checked={value.includes(key)} onClick={()=>onPick(key)}>{name}</button>)}</fieldset>;
}
export function styleSummary(style:Style|null,setup:AutoSetup){
 if(!style)return null;const type=CONTENT_TYPES.find(([k])=>k===style.contentType)?.[1],where=style.targetPlatforms.map(p=>PLATFORMS.find(([k])=>k===p)?.[1]).join(', ');
 const music=style.music.mode==='AUTO'?'music picked for you':style.music.mode==='CHOSEN'?`${style.music.trackIds.length} chosen track(s)`:'no music';
 const sound=style.narrationMode==='NARRATED'?(style.originalAudio==='UNDER_NARRATION'?'narrated with recording sound':'narrated'):style.originalAudio==='FULL'?'recording sound':'no voice';
 return `${type} for ${where} · ${sound} · ${music}`;
}

export function ProduceBody({setup,director,busy,onProduce,onResume,onCancel,onReconnect,onExtend,onChangeStyle,onRetryFrames,estimate}:{setup:AutoSetup;director:DirectorChoice|null;busy:boolean;/** The projected render time and the working-space check of this PC, shown beside Produce. */estimate?:string|null;onProduce:(remember:boolean)=>void;onResume?:(run:AutoRun)=>void;onCancel:(run:AutoRun)=>void;onReconnect:(provider:string,model:string)=>void;onExtend:(run:AutoRun)=>void;onChangeStyle:()=>void;onRetryFrames:()=>void}){
 const run=setup.runs[0]??null,[remember,setRemember]=useState(false),ready=setup.frames.ready,readyIds=new Set((setup.recordings??[]).filter(r=>r.included).map(r=>r.frames.packageId).filter(Boolean)),packs=setup.packages.filter(p=>readyIds.has(p.id)),pack=ready&&packs.length?packs[0]:null,recordingCount=packs.length;
 if(setup.simpleState==='PRODUCING'&&run)return <Progress run={run} busy={busy} onCancel={onCancel}/>;
 if(setup.simpleState==='NEEDS_MORE_EVIDENCE'&&run)return <div aria-live="polite">
  <p className="simple-lead">{run.input.provider} needs {setup.extension?.extraFrames||'a few'} more frame{setup.extension?.extraFrames===1?'':'s'} to understand {setup.extension?.sceneCount===1?'one scene':`${setup.extension?.sceneCount??'some'} scenes`}. Continue?</p>
  {setup.extension?.reason&&<p className="field-hint">“{setup.extension.reason}”</p>}
  <button className="button button-primary" disabled={busy} onClick={()=>onExtend(run)}>Continue</button> <button className="text-button" disabled={busy} onClick={()=>onCancel(run)}>Stop</button>
 </div>;
 const provider=director?.id??setup.style?.provider??'The Director',frames=packs.reduce((n,p)=>n+p.frames.length,0),failed=setup.simpleState==='FAILED'&&run?plainFailure(run):null;
 /** A render/QA failure on a saved version resumes at rendering — the plan, voice and music mix are reused. */
 const resumable=!!(failed&&run&&onResume&&resumeFrom(run));
 return <div>
  {failed&&<div className="simple-failure" role="alert"><p className="simple-lead">{failed.headline}</p><p className="field-hint">{failed.suggestion}</p></div>}
  {!pack?<p className="simple-progress-line" aria-live="polite">{setup.frames.failed?<>Preparing {setup.frames.failed} failed. <button className="text-button" disabled={busy} onClick={onRetryFrames}>Try again</button></>:setup.simpleState==='NEEDS_RIGHTS'||setup.simpleState==='NEEDS_PRIVACY_REVIEW'?<>Press <strong>Confirm your recordings</strong> at the top to begin. Then the app gets them ready for the AI.</>:<><span className="simple-spinner" aria-hidden/> Getting your {setup.frames.total>1?`recordings ready (${setup.frames.readyCount} of ${setup.frames.total})`:'recording ready'} — Produce unlocks in a moment.</>}</p>
   :director&&!director.activeModel?<div className="simple-notice"><p>{provider} is not connected right now.</p>{director.provenModels[0]?<button className="button button-secondary" disabled={busy} onClick={()=>onReconnect(director.id,director.provenModels[0])}>Reconnect {provider}</button>:<p className="field-hint">Connect it once in Settings › Providers.</p>}</div>:null}
  <button className="button button-primary simple-produce" disabled={busy||!pack||!!(director&&!director.activeModel)} onClick={()=>resumable&&run?onResume!(run):onProduce(remember)}>{failed?'Try again':'Produce video'}</button>{estimate&&<span className="field-hint simple-estimate"> {estimate}</span>}
  {pack&&<p className="simple-disclosure">{provider}{director?.activeModel?<> (<code>{director.activeModel}</code>)</>:null} will receive {frames} still frames from {recordingCount>1?`your ${recordingCount} recordings`:'this recording'} to plan the edit.</p>}
  {pack&&(director?.remembered?<p className="field-hint">Remembered for this workspace.</p>:<label><input type="checkbox" checked={remember} onChange={e=>setRemember(e.target.checked)}/> Remember {provider} for this workspace</label>)}
  {pack&&<details className="simple-more"><summary>See the {frames} frames</summary><div className="auto-frames">{packs.flatMap(p=>p.frames).map(f=><figure key={f.id}><img src={`/api/assets/${f.assetId}`} alt={`Frame at ${clock(f.sourceTimeUs)}`} loading="lazy"/><figcaption>{clock(f.sourceTimeUs)}</figcaption></figure>)}</div></details>}
  {failed&&<button className="text-button" onClick={onChangeStyle}>Change style</button>}
  {run&&setup.simpleState==='FAILED'&&<TechnicalDetails run={run}/>}
 </div>;
}
export function Progress({run,busy,onCancel}:{run:AutoRun;busy:boolean;onCancel:(run:AutoRun)=>void}){
 const views=stageViews(run),current=views.find(v=>v.status==='running');
 return <div aria-live="polite">
  <p className="simple-lead">{run.revision?'Applying your changes':'Making your video'}{current?` — ${current.label}`:''}…</p>
  {run.revision&&<p className="field-hint">Reusing {(run.reused??[]).join(', ').toLowerCase()}.</p>}
  <ol className="stage-track">{views.map(v=><li key={v.label} data-status={v.status}><span aria-hidden>{v.status==='done'?'✓':v.status==='failed'?'✕':v.status==='skipped'?'–':v.status==='running'?'●':'○'}</span>{v.label}{v.status==='skipped'&&<small> not needed</small>}</li>)}</ol>
  <button className="text-button" disabled={busy} onClick={()=>onCancel(run)}>Cancel</button>
  <TechnicalDetails run={run}/>
 </div>;
}

export function WatchBody({run,busy,onRevise}:{run:AutoRun;busy:boolean;onApprove?:(run:AutoRun)=>void;onRevise:(run:AutoRun,feedback:string)=>void}){
 const [changes,setChanges]=useState(''),[asking,setAsking]=useState(false);
 return <div>
  {run.previewAssetId&&<video className="simple-player" controls preload="metadata" src={`/api/assets/${run.previewAssetId}`}/>}
  <ReviewNotes run={run}/>
  <p>Watch the whole edit with sound. If something should change, request it here. When the edit is right, go to <strong>Video output</strong> below: make the version you want (size, frame rate, enhancement), watch it, and approve that exact file there.</p>
  <div className="simple-actions"><button className="button button-secondary" disabled={busy} onClick={()=>setAsking(!asking)}>Request changes</button></div>
  {asking&&<RevisionBox value={changes} setValue={setChanges} busy={busy} onSubmit={()=>onRevise(run,changes)}/>}
  <TechnicalDetails run={run}/>
 </div>;
}
/** Automatic checks, timing, planned-versus-shown and recording usage for a finished run. */
export function ReviewNotes({run}:{run:AutoRun}){
 const qa=run.qa;
 return <>
  <p className="simple-qa">{!qa?'':qa.status==='PASS'?'✓ Automatic checks passed':qa.status==='WARNING'?`✓ Automatic checks passed with ${qa.warnings} note${qa.warnings===1?'':'s'}`:qa.status==='NEEDS_REVIEW'?`⚠ Technical checks passed; ${qa.review?.length??0} content item${qa.review?.length===1?'':'s'} need your review`:`${qa.failures.length} thing(s) to look at`}{qa?.audio?.integratedLufs!=null?` · sound ${qa.audio.integratedLufs} LUFS, peak ${qa.audio.truePeakDbtp} dBTP`:''}</p>
  {qa?.status==='NEEDS_REVIEW'&&!!qa.review?.length&&<details className="field-hint" open><summary>What to check before approving</summary><ul>{qa.review.map((m,i)=><li key={i}>{m}</li>)}</ul></details>}
  {timingLine(run)&&<p className="field-hint">{timingLine(run)}</p>}
  <ExplanationLine run={run}/>
  <SourceUsage run={run}/>
  {run.revision&&<p className="field-hint">This version applies: “{run.revision.feedback}”</p>}
 </>;
}
function RevisionBox({value,setValue,busy,onSubmit}:{value:string;setValue:(v:string)=>void;busy:boolean;onSubmit:()=>void}){
 return <form className="simple-revise" onSubmit={e=>{e.preventDefault();onSubmit();}}><label className="simple-field">What should change?<textarea rows={3} maxLength={2000} value={value} onChange={e=>setValue(e.target.value)} placeholder="e.g. Make the intro shorter and slow down the results part (you can name a recording)."/></label><p className="field-hint">Only what you ask for is redone. The prepared frames, sharing, music choices and unchanged narration are reused.</p><button className="button button-primary" disabled={busy||value.trim().length<3}>Apply changes</button></form>;
}
export function DoneBody({run,title,busy,onRevise}:{run:AutoRun;title:string;busy:boolean;onRevise:(run:AutoRun,feedback:string)=>void}){
 const [changes,setChanges]=useState(''),[asking,setAsking]=useState(false),file=`${title.replace(/[^\p{L}\p{N}]+/gu,'-').replace(/^-|-$/g,'')||'video'}.mp4`;
 return <div>
  <p className="simple-lead">Approved — nothing has been published.</p>
  {run.previewAssetId&&<video className="simple-player simple-player-small" controls preload="metadata" src={`/api/assets/${run.previewAssetId}`}/>}
  <div className="simple-actions">{run.previewAssetId&&<a className="button button-primary" href={`/api/assets/${run.previewAssetId}`} download={file}>Download video</a>}<button className="text-button" disabled title="Publishing is not available yet">Publish options (later)</button></div>
  <p className="field-hint">The download is the exact file you approved (MP4).</p>
  <button className="text-button" onClick={()=>setAsking(!asking)}>Make changes</button>
  {asking&&<RevisionBox value={changes} setValue={setChanges} busy={busy} onSubmit={()=>onRevise(run,changes)}/>}
  <TechnicalDetails run={run}/>
 </div>;
}

/** What the Director planned against what the video shows, so nothing important disappears silently. */
function ExplanationLine({run}:{run:AutoRun}){
 const e=run.compile?.explanations;if(!e)return null;
 const parts=([['captions',e.captions],['highlights and zooms',e.emphasis],['step labels',e.chapters],['narration lines',e.narration]] as const).filter(([,v])=>v.planned>0).map(([name,v])=>`${name} ${v.shown}/${v.planned}`);
 const exact=e.exactTargets.total?` · ${e.exactTargets.exact}/${e.exactTargets.total} highlights fitted to their element`:'';
 return <>{parts.length>0&&<p className="field-hint">Shown as planned: {parts.join(' · ')}{exact}</p>}{e.missing.length>0&&<details className="field-hint"><summary>{e.missing.length} planned item{e.missing.length===1?'':'s'} not shown — why</summary><ul>{e.missing.map((m,i)=><li key={i}>{m}</li>)}</ul></details>}</>;
}
// No line when the run's timestamps are missing ("Made in NaN min" was shown).
const timingLine=(run:AutoRun)=>{const t=runTiming(run);if(!Number.isFinite(t.totalMs))return null;return `Made in ${elapsed(t.activeMs)} of processing${t.waitingMs>=1000?` · ${elapsed(t.waitingMs)} waiting or recovering`:''} · ${elapsed(t.totalMs)} in total${t.beforeMs?` (upload and frame preparation before Produce: ${elapsed(t.beforeMs)})`:''}`;};
const tokens=(n:number|null|undefined)=>n==null?'not reported':n.toLocaleString('en-US');
/** Everything technical lives here, folded away. */
export function TechnicalDetails({run}:{run:AutoRun}){
 const t=runTiming(run),cost=run.cost,earlier=run.earlierFailures??[];
 return <details className="simple-technical"><summary>Technical details</summary>
  <p>Time · processing {elapsed(t.activeMs)} · waiting/recovery {elapsed(t.waitingMs)} · total {elapsed(t.totalMs)}{t.beforeMs?` · before Produce ${elapsed(t.beforeMs)}`:''}</p>
  <table className="auto-timings"><thead><tr><th>Stage</th><th>Status</th><th>Time</th><th>Detail</th></tr></thead><tbody>{run.stages.map(s=><tr key={s.stage}><td>{s.stage}</td><td>{s.status}</td><td>{elapsed(s.durationMs??s.jobWallTimeMs)}</td><td>{s.detail}</td></tr>)}</tbody></table>
  <p>Run {run.id}{run.parentRunId?` · revision of ${run.parentRunId}`:''} · provider {run.input.provider} · model {run.input.model??'not recorded'} · effort {run.input.effort??'default'}</p>
  <p>Director calls {run.counters.directorCalls} (repairs {run.counters.semanticRepairCalls}) · evidence extensions {run.counters.evidenceExtensions} · compile attempts {run.counters.compileAttempts} · deterministic corrections {run.counters.deterministicCorrections} · automatic retries {run.counters.deterministicRetries} · resumes {run.resumes??0}</p>
  {run.directorCalls.map(c=><p key={c.runId+c.call}>Call {c.call} · {c.provider}{c.model?` · ${c.model}`:''} · {c.reason} · {elapsed(c.durationMs)}{c.issueCodes?.length?` · ${c.issueCodes.join(', ')}`:''}</p>)}
  <p>Evidence packages {run.input.packageIds.join(', ')} · music pool {run.input.musicTrackIds.length} track(s) · version {run.versionId??'—'} · preview asset {run.previewAssetId??'—'}</p>
  {run.compile&&<p>{run.compile.operationCount} operations · {run.compile.corrections.length} deterministic corrections{run.compile.corrections.length?`: ${run.compile.corrections.map(c=>`${c.code} ${c.path}`).join('; ')}`:''}</p>}
  {run.qa&&<p>QA {run.qa.status} · {run.qa.warnings} warning(s){run.qa.explainedStill?` · ${run.qa.explainedStill} still span(s) explained by narration, a hold or the closing`:''}{run.qa.failures.map(f=>` · ${f.id}: ${f.detail}`).join('')}</p>}
  {run.qa?.audio&&<p>Final preview audio · integrated {run.qa.audio.integratedLufs??'—'} LUFS · true peak {run.qa.audio.truePeakDbtp??'—'} dBTP · loudness range {run.qa.audio.loudnessRangeLu??'—'} LU · sample peak {run.qa.audio.samplePeakDbfs??'—'} dBFS</p>}
  {cost?.director&&<p>Director usage · {cost.director.provider}{cost.director.model?` ${cost.director.model}`:''} · {cost.director.calls} call(s), {cost.director.images} frame(s) · input {tokens(cost.director.inputTokens)} tokens (cached {tokens(cost.director.cachedInputTokens)}) · output {tokens(cost.director.outputTokens)} tokens · billing: subscription quota · estimated API cost: not estimated · actual charge: none reported. {cost.director.note}</p>}
  {cost?.narration&&<p>Narration · {cost.narration.generated} generated, {cost.narration.reused} reused. {cost.narration.note}</p>}
  {cost?.music&&<p>Music · {cost.music.tracks} track(s): {cost.music.reused} reused, {cost.music.added} new. {cost.music.note}</p>}
  {run.error&&<p>Current error · {run.error.stage} · {run.error.field} · {run.error.cause} · {run.error.message}</p>}
  {earlier.length>0&&<div><p>Earlier attempts (resolved, kept for the record):</p><ul>{earlier.map((f,i)=><li key={i}>{f.at.slice(11,19)} · {f.stage} · {f.cause} · {f.resolvedBy==='AUTOMATIC_RETRY'?'retried automatically':'resumed with Try again'}{f.jobIds.length?` · job ${f.jobIds.join(', ')}`:''} · {f.message}</li>)}</ul></div>}
  {(run.resumes??0)>0&&<p>Resumed {run.resumes} time(s) from the saved version (no new Director call).</p>}
 </details>;
}
