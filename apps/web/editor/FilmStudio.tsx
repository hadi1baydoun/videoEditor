import {useEffect,useState} from 'react';
import type {Request} from '../simple/model';
import {ACTIVE,PURPOSE_INFO,batchProgress,batchesOf,fileName,span,type Film,type PhotoFilmsState} from './usePhotoFilms';
import {Coverage,SceneEditor} from './SceneEditor';
import {Checklist,ExportPicker} from './Revisions';

/**
 * Photo film studio: in a project made from photos, the big viewer plays the films and the space
 * under it shows the versions of the latest request as cards — pick one to watch it, choose it, download it or add it to
 * Videos. While versions are being made, the viewer shows one clear progress view for the whole request.
 */
const STEPS:Array<[string,string]>=[['SHARPEN','Sharpening the photos for close-ups'],['PLAN','The AI Director looks at your photos and authors different films'],['PREPARE','Scenes, the parts that come alive, the repaired pages and music']];
const ORDER=['WAITING','SHARPEN','PLAN','PREPARE','RENDER'];

function useTick(on:boolean){const [,tick]=useState(0);useEffect(()=>{if(!on)return;const t=setInterval(()=>tick(n=>n+1),1000);return()=>clearInterval(t);},[on]);}

/** The whole request in progress: steps with ticks, each version's turn, one bar, time and one Cancel. */
export function BatchProgress({list,onCancel,busy}:{list:Film[];onCancel:()=>void;busy:boolean}){
 useTick(true);
 const p=batchProgress(list),at=ORDER.indexOf(p.step),elapsed=p.started?(Date.now()-Date.parse(p.started))/1000:0,left=p.step==='RENDER'&&p.overall>22&&elapsed>20?elapsed*(100-p.overall)/p.overall:null,first=list[0];
 return <div className="fs-progress" role="status" aria-live="polite">
  <h3>Making {list.length>1?`${list.length} ${PURPOSE_INFO[first.purpose][0].toLowerCase()} versions`:`your ${PURPOSE_INFO[first.purpose][0].toLowerCase()}`}</h3>
  <ol className="fs-steps">
   {STEPS.map(([key,text])=>{const i=ORDER.indexOf(key),state=at>i?'done':at===i?'now':'next';return <li key={key} className={`fs-${state}`}><span>{state==='done'?'✓':state==='now'?<i className="simple-spinner"/>:'○'}</span>{text}{state==='now'&&key==='SHARPEN'&&/photo (\d+ of \d+)/.exec(p.label)?<b> {/photo (\d+ of \d+)/.exec(p.label)![1]}</b>:null}</li>;})}
   {list.map((f,i)=>{const n=i+1,state=f.status==='READY'?'done':f.status==='FAILED'||f.status==='CANCELLED'?'bad':p.step==='RENDER'&&p.version===n?'now':'next';
    return <li key={f.id} className={`fs-${state}`}><span>{state==='done'?'✓':state==='bad'?'✕':state==='now'?<i className="simple-spinner"/>:'○'}</span>Version {n}{f.concept?` · ${f.concept}`:''}{state==='now'?<b> {p.inVersion} %</b>:state==='bad'?<em> {f.status==='CANCELLED'?'cancelled':'failed'}</em>:''}</li>;})}
  </ol>
  <progress value={p.overall} max={100}/>
  <div className="fs-progress-foot"><span>{p.overall} %{elapsed?` · ${span(elapsed)} elapsed`:''}{left!==null?` · about ${span(left)} left`:''}</span><button type="button" className="button" disabled={busy} onClick={onCancel}>Cancel</button></div>
  <p className="fs-hint">Versions are made one after another; each appears below as soon as it is ready.</p>
 </div>;
}

/** What the big viewer shows in a photo project. */
export function FilmScreen({pf,selectedId}:{pf:PhotoFilmsState;selectedId:string|null}){
 const films=pf.view?.films??[],batches=batchesOf(films),selected=films.find(f=>f.id===selectedId)??null,current=selected?batches.find(b=>b.some(f=>f.id===selected.id))??batches[0]:batches[0];
 const active=current?.some(f=>ACTIVE.has(f.status));
 const play=selected?.status==='READY'?selected:!active?current?.find(f=>f.chosen&&f.result)??current?.find(f=>f.result)??null:null;
 if(play?.result)return <div className="fs-screen"><video key={play.id} src={`/api/assets/${play.result.assetId}`} controls playsInline preload="auto" className="fs-video"/><span className="fs-screen-label">{(play.variants??1)>1?`Version ${(play.variant??0)+1} · `:''}{play.concept??play.plan?.title??'Film'}</span></div>;
 if(active&&current)return <div className="fs-screen fs-screen-busy"><BatchProgress list={current} busy={!!pf.busy} onCancel={()=>pf.actions.cancel(current)}/></div>;
 return <div className="fs-screen fs-screen-empty"><div><h3>{pf.view?.photos.length?'Your pictures are ready':'Make a film from pictures'}</h3><p>{pf.view?.photos.length?'Tell the chat what to make — for example “make a trailer from my pictures” (or a product, motivational or promo video).':'Add your pictures in Media on the right, then tell the chat what to make from them.'}</p></div></div>;
}

/** The versions of the selected request, under the viewer. */
export function FilmStrip({pf,selectedId,onSelect,request,projectId}:{pf:PhotoFilmsState;selectedId:string|null;onSelect:(id:string|null)=>void;request:Request;projectId:string}){
 const films=pf.view?.films??[],batches=batchesOf(films),[batchIx,setBatchIx]=useState(0),list=batches[Math.min(batchIx,Math.max(0,batches.length-1))]??[],[editing,setEditing]=useState<string|null>(null);
 // The chat can open the scene editor (for example "use my own music").
 useEffect(()=>{const go=(e:Event)=>{const id=(e as CustomEvent<string>).detail;if(id)setEditing(id);};window.addEventListener('avf-open-scene-editor',go);return()=>window.removeEventListener('avf-open-scene-editor',go);},[]);
 useEffect(()=>{setBatchIx(0);},[batches[0]?.[0]?.id]);// a new request shows first
 const selected=films.find(f=>f.id===selectedId)??null,active=list.some(f=>ACTIVE.has(f.status)),versions=pf.view?.versions??[];
 useTick(active);
 if(!batches.length)return <div className="fs-strip fs-strip-empty"><p>Your film versions will appear here.</p></div>;
 const first=list[0];
 return <div className="fs-strip">
  <div className="fs-strip-head">
   <div><b>{PURPOSE_INFO[first.purpose][0]}{list.length>1?` · ${list.length} versions`:''}</b><small>{first.plan?.title?`“${first.plan.title}” · `:''}{first.aspect} · {new Date(first.createdAt).toLocaleString()}</small></div>
   {batches.length>1&&<label className="fs-older">Request<select value={batchIx} onChange={e=>{setBatchIx(Number(e.target.value));onSelect(null);}}>{batches.map((b,i)=><option key={b[0].id} value={i}>{i===0?'Latest':''} {PURPOSE_INFO[b[0].purpose][0]} · {new Date(b[0].createdAt).toLocaleString()}</option>)}</select></label>}
   {selected?.result&&<div className="fs-actions">
    {(selected.variants??1)>1&&(selected.chosen?<span className="fs-chosen">★ Your choice</span>:<button type="button" className="button button-primary" disabled={!!pf.busy} onClick={()=>pf.actions.choose(selected)}>★ Choose this version</button>)}
    <ExportPicker projectId={projectId} request={request} assetId={selected.result.assetId} name={fileName(selected)}/>
    {selected.scenes?<button type="button" className="button" disabled={!!pf.busy} onClick={()=>setEditing(selected.id)} title="Edit the scenes, settings, music and export — with a live preview">Edit scenes · music · export</button>:null}
    {selected.addedSourceId||selected.adding==='DONE'?<span className="fs-chosen">✓ In Videos</span>:<button type="button" className="button" disabled={selected.adding==='RUNNING'||!!pf.busy} onClick={()=>pf.actions.addToVideos(selected)} title="Add it to Videos to edit it on the timeline">{selected.adding==='RUNNING'?'Adding…':'Add to Videos'}</button>}
   </div>}
  </div>
  {list.filter(f=>f.resumable).map(f=><div key={`r${f.id}`} className="fs-resume-row"><span>{f.concept??'This version'} was paused (low memory or the app closed). It continues from the parts already rendered — no new AI call.</span><button type="button" className="button button-primary" disabled={!!pf.busy} onClick={()=>pf.actions.resume(f)}>Resume</button></div>)}
  <div className="fs-cards" role="list">
   {list.map((f,i)=>{const ready=f.status==='READY'&&f.result,on=f.id===selectedId;
    return <button type="button" role="listitem" key={f.id} className={`fs-card${on?' fs-card-on':''}${f.chosen?' fs-card-chosen':''}`} onClick={()=>ready&&onSelect(f.id)} disabled={!ready} title={ready?'Watch this version in the viewer':undefined}>
     <span className="fs-thumb">{ready?<>{f.posterId?<img src={`/api/assets/${f.posterId}`} alt=""/>:<video src={`/api/assets/${f.result!.assetId}#t=2`} muted preload="metadata"/>}<i>▶</i></>:ACTIVE.has(f.status)?<span className="fs-wait">{f.status==='RUNNING'&&f.percent!=null?<><i className="simple-spinner"/>{f.percent} %</>:'In line'}</span>:<span className="fs-wait fs-bad">{f.status==='CANCELLED'?'Cancelled':'Failed'}</span>}</span>
     <span className="fs-card-text"><b>{f.chosen?'★ ':''}{list.length>1?`${i+1} · `:''}{f.concept??(ACTIVE.has(f.status)?'Being planned…':PURPOSE_INFO[f.purpose][0])}{f.recommended&&list.length>1?<em className="chat-gate-rec">Recommended</em>:null}</b>
      <small>{f.resumable?f.error:f.look??(f.status==='FAILED'?f.error:f.status==='QUEUED'?'Waits for its turn':'')}</small>
      {ready&&<small className="fs-meta">{f.quality?`quality ${f.quality.score} · `:''}{f.reviewReport?f.reviewReport.status==='PASSED'?'✓ reviewed · ':f.reviewReport.status==='ISSUES'?'⚠ issues listed · ':'':''}{f.result!.seconds} s{Math.min(f.result!.width,f.result!.height)>=2000?' · 4K':Math.min(f.result!.width,f.result!.height)>=1400?' · 1440p':''}{f.music?` · ♪ ${f.music.title}`:''}{f.aiCost&&f.aiCost.usd>0?` · AI cost $${f.aiCost.usd.toFixed(2)}${f.aiCost.actual?'':' (estimate)'}`:f.aiCost?' · AI cost $0':''}{f.change?` · ${f.change}`:''}</small>}</span>
    </button>;})}
  </div>
  {/* Every earlier render stays playable and downloadable: a new request adds versions, it never replaces them. */}
  {versions.length>list.filter(f=>f.result).length&&<div className="fs-all">
   <div className="pf-section">All versions · {versions.length} (newest first — every render is kept)</div>
   <div className="fs-all-row" role="list">{versions.map(v=>{const film=films.find(f=>f.id===v.versionId);
    return <div key={v.versionId} role="listitem" className={`fs-all-item${v.versionId===selectedId?' fs-card-on':''}`}>
     <button type="button" title="Watch this version in the viewer" onClick={()=>{const bi=batches.findIndex(b=>b.some(f=>f.id===v.versionId));if(bi>=0)setBatchIx(bi);onSelect(v.versionId);}}>
      <span className="fs-thumb">{v.posterUrl?<img src={v.posterUrl} alt=""/>:<video src={`${v.videoUrl}#t=2`} muted preload="metadata"/>}<i>▶</i></span>
      <b>{v.styleName}</b><small>{PURPOSE_INFO[v.purpose][0]} · {v.aspectRatio} · {v.seconds} s{v.change?` · ${v.change}`:''} · {new Date(v.timestamp).toLocaleString()}</small>
     </button>
     <a className="ed-link" href={v.videoUrl} download={film?fileName(film):`${v.styleName}.mp4`}>Download</a>
    </div>;})}</div>
  </div>}
  {selected?.plan?.logline&&<p className="fs-story"><b>Story:</b> {selected.plan.logline}{selected.plan.flow?.length?<span> — {selected.plan.flow.map(x=>`${x.beat.toLowerCase()} (photo ${x.photo})`).join(' → ')}</span>:null}</p>}
  {selected?.plan?.shape&&<p className="fs-hint"><b>Shape:</b> {selected.plan.shape.toLowerCase().replace(/_/g,' ')}{selected.plan.hook?` · hook: ${selected.plan.hook.toLowerCase().replace(/_/g,' ')}`:''}{selected.tuneText?` · settings: ${selected.tuneText}`:''}</p>}
  {selected&&<Coverage film={selected}/>}
  {selected?.footageNote&&<p className="fs-hint">{selected.footageNote}</p>}
  {selected?.limited&&<p className="fs-hint">{selected.limited}</p>}
  {(()=>{const rf=selected?.revision?.results?.length?selected:!selected?list.find(f=>f.revision?.results?.length)??null:null;return rf?<div className="fs-hint"><b>Your requests{rf.concept?` · ${rf.concept}`:''}</b><Checklist results={rf.revision!.results!} unrequested={rf.status==='READY'?rf.revision!.unrequested??[]:null}/></div>:null;})()}
  {selected&&<ReviewSummary film={selected}/>}
  {selected?.treatment&&<p className="fs-hint"><b>Treatment</b> ({(selected.family??selected.treatment.family).toLowerCase().replace(/_/g,' ')}): {selected.treatment.concept}{selected.treatment.arc?` · arc: ${selected.treatment.arc}`:''}{selected.treatment.signature?` · signature: ${selected.treatment.signature}`:''}</p>}
  {selected?.result&&selected.treatment&&<RenameProduct film={selected} request={request} projectId={projectId}/>}
  {selected?.studio&&<StudioScores film={selected}/>}
  {selected?.selfCheck&&<SelfCheckTable film={selected}/>}
  {selected?.motion?.length?<details className="chat-more"><summary>{selected.motion[0]}</summary><ul>{selected.motion.slice(1).map((m,i)=><li key={i}>{m}</li>)}</ul></details>:null}
  {selected?.notes?.length?<details className="chat-more"><summary>Plan repairs before render ({selected.notes.length})</summary><ul>{selected.notes.map((m,i)=><li key={i}>{m}</li>)}</ul></details>:null}
  {selected?.note&&<p className="fs-hint">{selected.note}{selected.noMusic&&<> <button type="button" className="ed-link" onClick={()=>window.dispatchEvent(new Event('avf-open-music'))}>Open the Music tab ›</button></>}</p>}
  {selected?.music&&<details className="chat-more"><summary>♪ {selected.music.title} — {selected.music.creator}{selected.music.mood?` · ${selected.music.mood}`:''}{selected.music.license?` · ${selected.music.license}`:''}{selected.music.titleHitMs!=null?` · hit on the title ${selected.music.titleHitMs>0?'+':''}${selected.music.titleHitMs} ms`:''}</summary>
   <p className="fs-hint">{selected.music.source?`From ${selected.music.source}. `:''}Credit (in the description): {selected.music.attribution}</p>
   {selected.music.why&&<p className="fs-hint">Why this track: {selected.music.why}</p>}
   {selected.loudness?.integratedLufs!=null&&<p className="fs-hint">Loudness {selected.loudness.integratedLufs} LUFS · true peak {selected.loudness.truePeakDbtp} dBTP</p>}
   {selected.sounds?.length?<ul>{selected.sounds.map((x,i)=><li key={i}>{x.seconds.toFixed(2)} s · {x.sound.toLowerCase().replace(/_/g,' ')}{x.weight?` (${x.weight})`:''} · {x.source}</li>)}</ul>:<p className="fs-hint">No sound effects in this version.</p>}
  </details>}
  {selected?.timings?.total!=null&&<p className="fs-hint">Made in {span(selected.timings.total)}{selected.timings.prepare?` · preparing the request ${span(selected.timings.prepare)}`:''}{selected.timings.music?` · music ${span(selected.timings.music)}`:''}{selected.timings.render!=null?` · rendering ${span(selected.timings.render)}`:''}.</p>}
  {selected?.plannedBy==='LOCAL'&&<p className="fs-hint"><b>Auto plan</b> — the Director's plan could not be used, so this version was planned on this PC from your brief and the reading of your media (see Plan repairs). Ask the chat to revise it once the Director answers again.</p>}
  {selected?.plannedBy==='DIRECTOR'&&<p className="fs-hint">{selected.mode==='RERENDER'?'Re-rendered on this PC from the stored plan (no AI call)':`Planned by ${selected.director??'the Director'}${selected.photosSeen?`, who looked at ${selected.photosSeen} images`:''}`}.{selected.music?` Music: ${selected.music.attribution}.`:''}</p>}
  {(()=>{const f=editing==='latest'?films.find(x=>x.status==='READY'&&x.result):films.find(x=>x.id===editing);return f?<SceneEditor film={f} pf={pf} request={request} projectId={projectId} onClose={()=>setEditing(null)}/>:null;})()}
 </div>;
}

/** A from-scratch film's product name swapped in one click (its screens are re-drawn, the film re-rendered locally). */
function RenameProduct({film,request,projectId}:{film:Film;request:Request;projectId:string}){
 const [busy,setBusy]=useState(false),[note,setNote]=useState<string|null>(null),placeholder=film.plan?.title==='Your Brand';
 const go=async()=>{const name=window.prompt('Your product name (it replaces the name on the screens, the title and the end card):',placeholder?'':film.plan?.title??'');if(!name?.trim())return;
  setBusy(true);setNote(null);try{await request(`/api/projects/${projectId}/photo-films/${film.id}/rename`,{method:'POST',body:JSON.stringify({name:name.trim().slice(0,30)})});setNote('Re-rendering with your name as a new version…');window.dispatchEvent(new Event('avf-photos-refresh'));}
  catch(e){setNote(e instanceof Error?e.message:'The name could not be changed.');}finally{setBusy(false);}};
 return <p className="fs-hint">{placeholder?<><b>Placeholder name</b> — “Your Brand” stands in for your product. </>:null}<button type="button" className="ed-link" disabled={busy} onClick={()=>void go()}>{placeholder?'Use my product name ›':'Change the product name ›'}</button>{note?` ${note}`:''}</p>;
}
const STUDIO_LABEL:Record<string,string>={brightness:'Brightness',sharpness:'Sharpness',highlightAccuracy:'Highlight accuracy',motion:'Motion',storyClarity:'Story clarity',copyEnergy:'Copy energy',cohesion:'Cohesion',variety:'Variety'};
/** "would a top studio ship this?" — the rubric scores (0-10, bar 7), before and after the one automatic fix pass. */
function StudioScores({film}:{film:Film}){
 const s=film.studio;if(!s)return null;
 return <details className="chat-more" open={s.verdict==='FIX'}><summary>Studio check: {s.verdict==='SHIP'?'✓ ships':`⚠ ${s.below.length} below the bar`} · {Object.entries(s.scores).map(([k,v])=>`${STUDIO_LABEL[k]??k} ${v}`).join(' · ')}</summary>
  <table className="fs-check"><tbody>{Object.entries(s.scores).map(([k,v])=><tr key={k}><td>{v>=s.bar?'✓':'⚠'}</td><td>{STUDIO_LABEL[k]??k}</td><td>{v}/10</td><td>{s.before&&s.before[k]!==undefined&&s.before[k]!==v?`before the fix ${s.before[k]}`:''}</td></tr>)}</tbody></table>
  {s.applied.length?<p className="fs-hint"><b>Fixed automatically (one pass, then rendered again):</b> {s.applied.join(' · ')}</p>:null}
  {s.note&&<p className="fs-hint">{s.note}{s.by?` — ${s.by}`:''}</p>}
 </details>;
}
/** The built-in self-check of the finished film — every check PASS / FAIL with its detail, and the automatic fix pass. */
function SelfCheckTable({film}:{film:Film}){
 const c=film.selfCheck;if(!c)return null;
 return <details className="chat-more" open={c.items.some(q=>q.status==='FAIL'&&q.severity==='MAJOR')}><summary>Self-check: {c.pass} passed · {c.fail} failed{c.fixed.length?` · auto-fixed ${c.fixed.length}`:''}</summary>
  <table className="fs-check"><tbody>{c.items.map(q=><tr key={q.id}><td>{q.status==='PASS'?'✓':q.severity==='MAJOR'?'⚠':'·'}</td><td>{q.label}</td><td>{q.status}</td><td>{q.detail}</td></tr>)}</tbody></table>
  {c.fixed.length?<p className="fs-hint"><b>Fixed automatically (one pass, then rendered again):</b> {c.fixed.join(' · ')}</p>:null}
 </details>;
}

/** The review loop's outcome: passed or the faults left (never hidden), what was fixed, the moving review preview, the score. */
function ReviewSummary({film}:{film:Film}){
 const r=film.reviewReport,q=film.quality;if(!r&&!q)return null;
 const majors=r?.faults.filter(f=>f.severity==='MAJOR')??[],minors=r?.faults.filter(f=>f.severity==='MINOR')??[];
 return <details className="chat-more" open={r?.status==='ISSUES'}><summary>{r?r.status==='PASSED'?`✓ Reviewed${r.rounds?` in ${r.rounds} round${r.rounds>1?'s':''}`:''}: no major fault left`:r.status==='ISSUES'?`⚠ Ready with ${majors.length} major fault${majors.length===1?'':'s'} left (listed below)`:'Not reviewed':'Quality'}{q?` · quality ${q.score}/100${film.recommended?' · recommended':''}`:''}</summary>
  {r?.note&&<p className="fs-hint">{r.note}</p>}
  {r?.director&&<p className="fs-hint">Critique by {r.director} from the moving preview (frames in time order with the sound graph).</p>}
  {majors.length+minors.length>0&&<ul>{[...majors,...minors].map((f,i)=><li key={i}>{f.severity==='MAJOR'?'⚠':'·'} {f.scene?`scene ${f.scene}: `:''}{f.problem}{f.source==='DIRECTOR'?' (Director)':''}</li>)}</ul>}
  {r?.fixed.length?<p className="fs-hint"><b>Fixed by the review:</b> {r.fixed.join(' · ')}</p>:null}
  {/* Faults reported twice and still there are named with why — never hidden behind a low score. */}
  {r?.unfixed?.length?<div className="fs-hint"><b>Could not fix automatically:</b><ul>{r.unfixed.map((u,i)=><li key={i}>⚠ {u.scene?`scene ${u.scene}: `:''}{u.problem} — could not fix: {u.reason}</li>)}</ul></div>:null}
  {r?.previewAssetId&&<p className="fs-hint"><a className="ed-link" href={`/api/assets/${r.previewAssetId}`} target="_blank" rel="noreferrer">Watch the review preview</a> (6 frames per second, with sound — what the review looked at)</p>}
  {q&&<p className="fs-hint">Score parts: {Object.entries(q.parts).map(([k,v])=>`${k} ${v>0?'+':''}${v}`).join(' · ')||'no deductions'}{q.director?` · Director's ranking ${q.director.score}: ${q.director.reason}`:''}</p>}
  {film.reuse&&film.reuse.reused>0&&<p className="fs-hint">{film.reuse.reused} of {film.reuse.chunks} render parts were reused from earlier renders (unchanged scenes).</p>}
 </details>;
}

/** The same versions as a compact list, for the Media panel of a project that also has recordings. */
export function FilmList({pf,onWatch}:{pf:PhotoFilmsState;onWatch:(f:Film)=>void}){
 const batches=batchesOf(pf.view?.films??[]);if(!batches.length)return null;
 return <div className="fs-list">{batches.map(list=><div key={list[0].id} className="fs-list-batch">
  <div className="pf-section">{PURPOSE_INFO[list[0].purpose][0]} · {new Date(list[0].createdAt).toLocaleString()}</div>
  {list.some(f=>ACTIVE.has(f.status))&&<BatchProgress list={list} busy={!!pf.busy} onCancel={()=>pf.actions.cancel(list)}/>}
  {list.filter(f=>f.result).map((f,i)=><div key={f.id} className="fs-list-row"><b>{f.chosen?'★ ':''}{list.length>1?`${(f.variant??i)+1} · `:''}{f.concept??f.plan?.title??'Film'}</b><button type="button" className="ed-link" onClick={()=>onWatch(f)}>Watch</button><a className="ed-link" href={`/api/assets/${f.result!.assetId}`} download={fileName(f)}>Download</a></div>)}
 </div>)}</div>;
}
