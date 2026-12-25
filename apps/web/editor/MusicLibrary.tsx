import {useEffect,useRef,useState} from 'react';
import type {Editor} from './useEditor';
import {timecode} from './Viewer';
type Request=<T>(path:string,init?:RequestInit)=>Promise<T>;
interface Collection {id:string;label:string;hint:string}
interface LibTrack {id:string;title:string;creator:string|null;durationUs:number|null;tags:string[];license:string;licenseUrl:string|null;sourceUrl:string|null;attribution:string;attributionRequired:boolean;assetId:string|null;inProject:boolean}
interface Shelf {items:LibTrack[];page:number;done:boolean}
type Chosen={id:string;title:string;license:string;attribution:string;attributionRequired:boolean};
type Pick={status:'PREPARING'|'READY'|'FAILED';error?:string};
interface MyTrack {id:string;title:string;creator:string;durationUs:number|null;assetId:string|null;status:'READY'|'MEASURING'|'FAILED';error:string|null}
interface Sending {name:string;state:'uploading'|'failed';error?:string}
/** "Boom - Dyalla.mp3" → title Boom, artist Dyalla (the usual "Title - Artist" naming of free music downloads). */
const nameParts=(file:string)=>{const base=file.replace(/\.[a-z0-9]+$/i,'').replace(/[_]+/g,' ').trim()||'My track',m=/^(.+?)\s+[-–—]\s+(.+)$/.exec(base);return m?{title:m[1].trim().slice(0,240),creator:m[2].trim().slice(0,240)}:{title:base.slice(0,240),creator:'Me'};};

/**
 * Music library: free tracks by mood for tutorials, explainers and motivational videos.
 * ▶ downloads a track on demand and plays it here; Use puts it under the whole video, replacing the music that was there
 * (one step, undo with Ctrl+Z). The chosen track's credit stays visible with a copy button.
 */
export function MusicLibrary({projectId,request,editor}:{projectId:string;request:Request;editor:Editor}){
 const [collections,setCollections]=useState<Collection[]>([]),[active,setActive]=useState<string>(()=>{try{return localStorage.getItem('avf-music-collection')??'upbeat-tutorial';}catch{return 'upbeat-tutorial';}});
 const [shelves,setShelves]=useState<Record<string,Shelf>>({}),[loading,setLoading]=useState<Record<string,boolean>>({}),[error,setError]=useState('');
 const [playing,setPlaying]=useState<string|null>(null),[fetching,setFetching]=useState<string|null>(null),[using,setUsingRaw]=useState<{id:string;track:LibTrack}|null>(()=>{try{return JSON.parse(localStorage.getItem(`avf-music-using-${projectId}`)??'null');}catch{return null;}}),[copied,setCopied]=useState(false);
 const [chosen,setChosen]=useState<Chosen|null>(()=>{try{return JSON.parse(localStorage.getItem(`avf-music-chosen-${projectId}`)??'null');}catch{return null;}});
 const audio=useRef<HTMLAudioElement|null>(null),canEdit=!!editor.current&&!!editor.data?.canEdit;
 // Use never feels dead: while the timeline cannot take music yet (no recording, still preparing, a production running),
 // the choice is kept and goes under the video by itself the moment the timeline is editable.
 const [waiting,setWaitingRaw]=useState<{id:string;title:string;durationUs:number;chosen:Chosen}|null>(()=>{try{return JSON.parse(localStorage.getItem(`avf-music-waiting-${projectId}`)??'null');}catch{return null;}});
 // A track being prepared and a choice waiting for the timeline are kept for this
 // project, so a page reload or an app restart picks them up again instead of leaving a dead "Waiting".
 const keep=(key:string,value:unknown)=>{try{if(value)localStorage.setItem(`avf-music-${key}-${projectId}`,JSON.stringify(value));else localStorage.removeItem(`avf-music-${key}-${projectId}`);}catch{/* per-viewer convenience */}};
 const setUsing=(value:{id:string;track:LibTrack}|null)=>{setUsingRaw(value);keep('using',value);};
 const setWaiting=(value:{id:string;title:string;durationUs:number;chosen:Chosen}|null)=>{setWaitingRaw(value);keep('waiting',value);};
 // While a choice waits, the timeline is asked again every 3 s: an old "not editable" answer can never hold it forever.
 useEffect(()=>{if(!waiting||canEdit)return;const timer=setInterval(()=>editor.reload(),3000);return()=>clearInterval(timer);},[waiting?.id,canEdit]);// eslint-disable-line react-hooks/exhaustive-deps
 const why=editor.data?.reason??(editor.data?'':'The timeline is still loading.');
 // My music: the owner's own tracks, uploaded once and usable in every project.
 const [mine,setMine]=useState<MyTrack[]>([]),[sending,setSending]=useState<Sending[]>([]);
 const loadMine=async()=>{try{setMine((await request<{items:MyTrack[]}>('/api/music/mine')).items);}catch{/* the list stays as it was */}};
 useEffect(()=>{void loadMine();},[]);// eslint-disable-line react-hooks/exhaustive-deps
 const measuring=mine.some(t=>t.status==='MEASURING');
 useEffect(()=>{if(!measuring)return;const timer=setInterval(()=>{void loadMine().then(()=>editor.loadTracks());},3000);return()=>clearInterval(timer);},[measuring]);// eslint-disable-line react-hooks/exhaustive-deps
 /** One file after another (the server takes one upload at a time); a failed file never stops the others. */
 const upload=async(files:File[])=>{const list=files.filter(f=>/\.(mp3|wav|flac|ogg|oga)$/i.test(f.name));if(!list.length){setError('Choose MP3, WAV, FLAC or Ogg audio files.');return;}setError('');
  for(const file of list){setSending(s=>[...s.filter(x=>x.name!==file.name),{name:file.name,state:'uploading'}]);
   try{const {title,creator}=nameParts(file.name),form=new FormData();
    form.append('metadata',JSON.stringify({title,creator,tags:['owner upload'],ownerSupplied:true,ownerStatement:'Uploaded by the owner to My music; the owner confirms they may use this audio in their videos.'}));form.append('audio',file);
    await request(`/api/projects/${projectId}/music/import`,{method:'POST',body:form});setSending(s=>s.filter(x=>x.name!==file.name));}
   catch(e){setSending(s=>s.map(x=>x.name===file.name?{...x,state:'failed',error:e instanceof Error?e.message:'Upload failed.'}:x));}
   await loadMine();}
  void editor.loadTracks();};
 useEffect(()=>{void request<{collections:Collection[]}>('/api/music/library').then(out=>setCollections(out.collections)).catch(()=>setError('The music library is unavailable.'));},[request]);
 useEffect(()=>()=>{audio.current?.pause();},[]);
 const load=async(id:string,page:number)=>{setLoading(l=>({...l,[id]:true}));setError('');
  try{const out=await request<{items:LibTrack[]}>(`/api/projects/${projectId}/music/library`,{method:'POST',body:JSON.stringify({collection:id,page})});
   setShelves(s=>{const prev=page>1?s[id]?.items??[]:[],have=new Set(prev.map(t=>t.id));return {...s,[id]:{items:[...prev,...out.items.filter(t=>!have.has(t.id))],page,done:page>=20}};});}
  catch(e){setError(e instanceof Error?e.message:'The music library is unavailable.');}finally{setLoading(l=>({...l,[id]:false}));}};
 useEffect(()=>{if(collections.length&&!collections.some(c=>c.id===active)){setActive(collections[0].id);return;}if(collections.length&&!shelves[active]&&!loading[active])void load(active,1);},[collections,active]);// eslint-disable-line react-hooks/exhaustive-deps
 const open=(id:string)=>{setActive(id);try{localStorage.setItem('avf-music-collection',id);}catch{/* per-viewer convenience */}};
 const patch=(id:string,p:Partial<LibTrack>)=>setShelves(s=>Object.fromEntries(Object.entries(s).map(([k,v])=>[k,{...v,items:v.items.map(t=>t.id===id?{...t,...p}:t)}])));
 const listen=async(t:LibTrack)=>{if(!audio.current)audio.current=new Audio();const a=audio.current;if(playing===t.id){a.pause();setPlaying(null);return;}
  // Plays at once: a track not downloaded yet streams while it arrives (the same download is kept for Use).
  setFetching(t.id);setError('');try{
   a.pause();a.src=t.assetId?`/api/assets/${t.assetId}`:`/api/music/${t.id}/stream`;a.currentTime=0;a.volume=0.8;a.onended=()=>setPlaying(null);await a.play();setPlaying(t.id);}
  catch(e){setError(e instanceof Error?e.message:'This track could not be played.');}finally{setFetching(null);}};
 const remember=(c:Chosen)=>{setChosen(c);try{localStorage.setItem(`avf-music-chosen-${projectId}`,JSON.stringify(c));}catch{/* per-viewer convenience */}};
 const put=async(id:string,title:string,durationUs:number,c:Chosen)=>{
  if(!canEdit){setWaiting({id,title,durationUs,chosen:c});return;}
  setWaiting(null);await editor.loadTracks();editor.actions.addMusic(id,title,0,durationUs,{replace:true});remember(c);};
 useEffect(()=>{if(canEdit&&waiting)void put(waiting.id,waiting.title,waiting.durationUs,waiting.chosen);},[canEdit,waiting?.id]);// eslint-disable-line react-hooks/exhaustive-deps
 const place=async(t:LibTrack)=>{patch(t.id,{inProject:true});setUsing(null);
  await put(t.id,t.title,t.durationUs??0,{id:t.id,title:t.title,license:t.license,attribution:t.attribution,attributionRequired:t.attributionRequired});};
 // The track downloads and is measured once (usually under a minute); then it goes under the whole video.
 const use=async(t:LibTrack)=>{setError('');setUsing({id:t.id,track:t});
  try{const out=await request<Pick>(`/api/projects/${projectId}/music/pick`,{method:'POST',body:JSON.stringify({candidateId:t.id})});
   if(out.status==='READY')await place(t);else if(out.status==='FAILED'){setUsing(null);setError(out.error??'This track could not be prepared. Choose another one.');}}
  catch(e){setUsing(null);setError(e instanceof Error?e.message:'This track could not be added.');}};
 useEffect(()=>{if(!using)return;const {id,track}=using,timer=setInterval(()=>{void request<Pick>(`/api/projects/${projectId}/music/pick/${id}`).then(out=>{if(out.status==='READY'){clearInterval(timer);void place(track);}else if(out.status==='FAILED'){clearInterval(timer);setUsing(null);setError(out.error??'This track could not be prepared. Choose another one.');}}).catch(()=>{});},3000);return()=>clearInterval(timer);},[using?.id]);// eslint-disable-line react-hooks/exhaustive-deps
 const useMine=async(t:MyTrack)=>{if(t.status!=='READY'||!t.durationUs)return;setError('');
  await put(t.id,t.title,t.durationUs,{id:t.id,title:t.title,license:'Your upload',attribution:`${t.title} — ${t.creator} (your upload)`,attributionRequired:false});};
 const listenMine=async(t:MyTrack)=>{if(!t.assetId)return;if(!audio.current)audio.current=new Audio();const a=audio.current;if(playing===t.id){a.pause();setPlaying(null);return;}
  try{a.pause();a.src=`/api/assets/${t.assetId}`;a.currentTime=0;a.volume=0.8;a.onended=()=>setPlaying(null);await a.play();setPlaying(t.id);}catch(e){setError(e instanceof Error?e.message:'This track could not be played.');}};
 const shelf=shelves[active],list=shelf?.items??[],next=chosen?list[list.findIndex(t=>t.id===chosen.id)+1]:undefined;
 const copy=()=>{if(!chosen)return;void navigator.clipboard?.writeText(chosen.attribution).then(()=>{setCopied(true);setTimeout(()=>setCopied(false),1500);});};
 return <div className="lib">
  {chosen&&<div className="lib-chosen">
   <span className="lib-chosen-head"><small>In your video</small><strong>{chosen.title}</strong></span>
   <p className="lib-credit"><b>{chosen.attributionRequired?'Credit required':'Credit optional (CC0)'}:</b> {chosen.attribution}</p>
   <span className="bin-btns"><button type="button" className="ed-link" onClick={copy}>{copied?'Copied ✓':'Copy credit'}</button>{next&&<button type="button" className="ed-link" disabled={!!using} onClick={()=>void use(next)} title={`Switch to “${next.title}”`}>Try the next one ›</button>}</span>
  </div>}
  <div className="lib-mine">
   <span className="lib-mine-head"><strong>My music</strong><label className="button button-secondary button-small lib-upload" title="Add your own tracks (MP3, WAV, FLAC or Ogg, up to 200 MB). They are kept for every project.">+ Upload music<input className="visually-hidden" type="file" multiple accept=".mp3,.wav,.flac,.ogg,.oga,audio/*" onChange={e=>{void upload([...(e.target.files??[])]);e.target.value='';}}/></label></span>
   {sending.map(f=><p key={f.name} className={`bin-empty${f.state==='failed'?' lib-error':''}`}>{f.state==='uploading'?`Uploading “${f.name}”…`:`“${f.name}” was not added: ${f.error}`}</p>)}
   <p className="fs-hint lib-note">Upload only music you made or have a licence for (a CC BY track needs its credit in the video description).</p>
   {mine.length?<ul className="lib-list">{mine.map(t=><li key={t.id} className={`lib-item${chosen?.id===t.id?' lib-on':''}`}>
    <button type="button" className="bin-add" disabled={!t.assetId} onClick={()=>void listenMine(t)} aria-label={playing===t.id?`Stop ${t.title}`:`Listen to ${t.title}`} title="Listen">{playing===t.id?'■':'▶'}</button>
    <span className="bin-text"><strong title={t.title}>{t.title}</strong><small>{t.creator} · {t.status==='READY'&&t.durationUs?timecode(t.durationUs).slice(0,5):t.status==='FAILED'?`could not be read (${t.error})`:'measuring…'} <span className="lib-badge lib-cc0" title="Your own upload">Yours</span></small></span>
    {chosen?.id===t.id&&!waiting?<span className="lib-tag">In use</span>:waiting?.id===t.id?<span className="lib-tag">Waiting</span>:<button type="button" className="button button-secondary button-small lib-use" disabled={t.status!=='READY'} onClick={()=>void useMine(t)} title={t.status==='READY'?'Put this track under the whole video (replaces the current music)':'Still being measured — a few seconds'}>{t.status==='MEASURING'?'…':'Use'}</button>}
   </li>)}</ul>:<p className="bin-empty">Upload your own tracks here — they stay available in every project, and the Director can pick them too.</p>}
  </div>
  <StarterPack request={request} playing={playing} play={async(id,assetId)=>{if(!audio.current)audio.current=new Audio();const a=audio.current;if(playing===id){a.pause();setPlaying(null);return;}
    try{a.pause();a.src=`/api/assets/${assetId}`;a.currentTime=0;a.volume=0.8;a.onended=()=>setPlaying(null);await a.play();setPlaying(id);}catch(e){setError(e instanceof Error?e.message:'This track could not be played.');}}}
   use={t=>void put(t.id,t.title,t.durationUs??0,{id:t.id,title:t.title,license:t.license,attribution:t.attribution,attributionRequired:t.attributionRequired})} inUse={chosen?.id??null}/>
  <div className="bin-moods" role="tablist" aria-label="Music moods">{collections.map(c=><button key={c.id} type="button" role="tab" aria-selected={active===c.id} className="bin-chip lib-chip" title={c.hint} onClick={()=>open(c.id)}>{c.label}</button>)}</div>
  {error&&<p className="bin-empty lib-error" role="alert">{error}</p>}
  {using&&<p className="bin-empty">Preparing “{using.track.title}” — downloading and measuring, usually under a minute…</p>}
  {waiting&&!canEdit&&<p className="bin-empty">“{waiting.title}” is chosen and goes under your video as soon as the timeline is ready{why?` — ${why}`:'.'} <button type="button" className="ed-link" onClick={()=>setWaiting(null)}>Cancel</button></p>}
  <ul className="lib-list">{list.map(t=><li key={t.id} className={`lib-item${chosen?.id===t.id?' lib-on':''}`}>
   <button type="button" className="bin-add" disabled={!!fetching&&fetching!==t.id} onClick={()=>void listen(t)} aria-label={playing===t.id?`Stop ${t.title}`:`Listen to ${t.title}`} title={t.assetId?'Listen':'Listen (downloads the track first)'}>{fetching===t.id?'…':playing===t.id?'■':'▶'}</button>
   <span className="bin-text"><strong title={t.title}>{t.title}</strong><small>{t.creator??'Unknown artist'} · {t.durationUs?timecode(t.durationUs).slice(0,5):'—'} <a className={`lib-badge${t.attributionRequired?'':' lib-cc0'}`} href={t.licenseUrl??undefined} target="_blank" rel="noreferrer" title={t.attributionRequired?'Free to use with credit':'Free to use, no credit needed'}>{t.license}</a></small></span>
   {chosen?.id===t.id&&!waiting?<span className="lib-tag">In use</span>:waiting?.id===t.id?<span className="lib-tag">Waiting</span>:<button type="button" className="button button-secondary button-small lib-use" disabled={using?.id===t.id} onClick={()=>void use(t)} title="Put this track under the whole video (replaces the current music)">{using?.id===t.id?'…':'Use'}</button>}
  </li>)}</ul>
  {loading[active]&&<p className="bin-empty">{shelf?'Finding more tracks…':'Finding free tracks for this mood…'} (the catalog allows one search every 10 s)</p>}
  {shelf&&!list.length&&!loading[active]&&<p className="bin-empty">No tracks passed the license and music checks for this mood yet. Try More or another mood.</p>}
  {shelf&&!shelf.done&&!loading[active]&&<button type="button" className="ed-link lib-more" onClick={()=>void load(active,shelf.page+1)}>More tracks ›</button>}
 </div>;
}

interface PackTrack {id:string;kind:'music'|'sfx';group:string;title:string;author:string;source:string;sourceUrl:string|null;license:string;licenseUrl:string;attribution:string;attributionRequired:boolean;durationUs:number|null;seconds:number;assetId:string|null;status:'READY'|'MEASURING'|'FAILED';error:string|null;hidden:boolean;evidence:{sha256:string;capturedAt:string}|null}
interface PackView {fetch:{running:boolean;percent:number;stage:string;finishedAt:string|null;exitCode:number|null;log:string[]};settings:{searchOnline:boolean};music:PackTrack[];sfx:Array<{type:string;count:number}>}
const MOOD_LABEL:Record<string,string>={epic:'Epic','motivational-tech':'Motivational tech','dark-cyber':'Dark cyber','calm-corporate':'Calm corporate','uplifting-electronic':'Uplifting electronic'};
/**
 * The starter pack: licence-checked music and sound effects downloaded by the app itself (scripts/fetch-sound-pack.mjs).
 * "Get more music & sounds" runs it in the background with progress; films use these tracks first (online search only when
 * switched on below). Each track shows its licence and source; Remove hides it from films, Re-measure analyses it again.
 */
function StarterPack({request,playing,play,use,inUse}:{request:Request;playing:string|null;play:(id:string,assetId:string)=>Promise<void>;use:(t:PackTrack)=>void;inUse:string|null}){
 const [view,setView]=useState<PackView|null>(null),[mood,setMood]=useState<string>('all'),[busy,setBusy]=useState<string|null>(null),[error,setError]=useState('');
 const load=async()=>{try{setView(await request<PackView>('/api/sound-pack'));}catch(e){setError(e instanceof Error?e.message:'The starter pack is unavailable.');}};
 useEffect(()=>{void load();},[]);// eslint-disable-line react-hooks/exhaustive-deps
 const running=!!view?.fetch.running,measuring=!!view?.music.some(t=>t.status==='MEASURING');
 useEffect(()=>{if(!running&&!measuring)return;const timer=setInterval(()=>void load(),2000);return()=>clearInterval(timer);},[running,measuring]);// eslint-disable-line react-hooks/exhaustive-deps
 const act=async(key:string,path:string,body:unknown)=>{setBusy(key);setError('');try{await request(path,{method:'POST',body:JSON.stringify(body)});await load();}catch(e){setError(e instanceof Error?e.message:'That did not work.');}finally{setBusy(null);}};
 if(!view)return error?<p className="bin-empty lib-error">{error}</p>:null;
 const moods=[...new Set(view.music.map(t=>t.group))],list=view.music.filter(t=>mood==='all'||t.group===mood),sfx=view.sfx.reduce((n,s)=>n+s.count,0);
 return <div className="lib-mine lib-pack">
  <span className="lib-mine-head"><strong>Starter pack</strong>
   <button type="button" className="button button-secondary button-small" disabled={running} onClick={()=>void act('fetch','/api/sound-pack/fetch',{})} title="Downloads licence-checked music and sound effects (CC0, CC BY, Mixkit free licence) — small files, resumes if the connection drops">{running?`Getting… ${view.fetch.percent} %`:'Get more music & sounds'}</button></span>
  {running&&<p className="bin-empty">{view.fetch.stage}</p>}
  {!running&&view.fetch.finishedAt&&<p className="bin-empty">{view.fetch.stage}</p>}
  <label className="lib-switch"><input type="checkbox" checked={view.settings.searchOnline} disabled={busy==='settings'} onChange={e=>void act('settings','/api/sound-pack/settings',{searchOnline:e.target.checked})}/> Search online music too (Openverse) when the pack and your uploads have nothing that fits</label>
  {error&&<p className="bin-empty lib-error" role="alert">{error}</p>}
  {view.music.length?<>
   <div className="bin-moods" role="tablist" aria-label="Pack moods">{['all',...moods].map(m=><button key={m} type="button" role="tab" aria-selected={mood===m} className="bin-chip lib-chip" onClick={()=>setMood(m)}>{m==='all'?`All (${view.music.length})`:`${MOOD_LABEL[m]??m} (${view.music.filter(t=>t.group===m).length})`}</button>)}</div>
   <ul className="lib-list">{list.map(t=><li key={t.id} className={`lib-item${inUse===t.id?' lib-on':''}${t.hidden?' lib-hidden':''}`}>
    <button type="button" className="bin-add" disabled={!t.assetId} onClick={()=>t.assetId&&void play(t.id,t.assetId)} aria-label={playing===t.id?`Stop ${t.title}`:`Listen to ${t.title}`} title="Listen">{playing===t.id?'■':'▶'}</button>
    <span className="bin-text"><strong title={t.title}>{t.title}</strong><small>{t.author} · {t.durationUs?timecode(t.durationUs).slice(0,5):t.status==='FAILED'?`not readable (${t.error})`:'measuring…'} · {MOOD_LABEL[t.group]??t.group} <a className={`lib-badge${t.attributionRequired?'':' lib-cc0'}`} href={t.licenseUrl} target="_blank" rel="noreferrer" title={t.attributionRequired?`Credit (added to the film's description automatically): ${t.attribution}`:'No credit needed'}>{t.license}</a>{t.sourceUrl&&<> <a className="ed-link" href={t.sourceUrl} target="_blank" rel="noreferrer" title={t.evidence?`Source page saved ${t.evidence.capturedAt.slice(0,10)} (sha256 ${t.evidence.sha256.slice(0,10)}…)`:'Source page'}>source</a></>}</small></span>
    <span className="bin-btns">
     {inUse===t.id?<span className="lib-tag">In use</span>:<button type="button" className="button button-secondary button-small lib-use" disabled={t.status!=='READY'||t.hidden} onClick={()=>use(t)} title="Put this track under the whole video">Use</button>}
     <button type="button" className="ed-link" disabled={busy===t.id} onClick={()=>void act(t.id,`/api/sound-pack/${t.id}/hidden`,{hidden:!t.hidden})} title={t.hidden?'Let films use this track again':'Films will not use this track'}>{t.hidden?'Restore':'Remove'}</button>
     <button type="button" className="ed-link" disabled={busy===`m${t.id}`} onClick={()=>void act(`m${t.id}`,`/api/sound-pack/${t.id}/analyze`,{})} title="Measure the loudness, energy and length again">Re-measure</button>
    </span>
   </li>)}</ul></>:<p className="bin-empty">No pack music yet — press “Get more music & sounds”. Films use these tracks first.</p>}
  <p className="fs-hint">Sound effects in the pack: {sfx} ({view.sfx.filter(s=>s.count).map(s=>`${s.type.replace(/_/g,' ')} ${s.count}`).join(' · ')||'none yet'}). Films use them for whooshes, impacts and presses.</p>
 </div>;
}
