import {useEffect,useRef,useState} from 'react';
import {clock} from './model';
type Request=<T>(path:string,init?:RequestInit)=>Promise<T>;
interface Suggestion {id:string;title:string;creator:string|null;durationUs:number|null;tags:string[];license:string;assetId:string|null;inProject:boolean}

/** Ten free music suggestions to listen to; the owner chooses one (it becomes the video's only
 * music), or asks for ten others. Tracks download only when played or chosen. */
export default function MusicPicker({projectId,request,contentType,chosenId,onChosen}:{projectId:string;request:Request;contentType:string;chosenId:string|null;onChosen:(track:{id:string;title:string})=>void}){
 const [page,setPage]=useState(1),[items,setItems]=useState<Suggestion[]|null>(null),[query,setQuery]=useState(''),[asked,setAsked]=useState(''),[busy,setBusy]=useState<string>(''),[error,setError]=useState(''),[playing,setPlaying]=useState<{id:string;assetId:string}|null>(null);
 const audio=useRef<HTMLAudioElement>(null);
 const load=async(next:number,q=asked)=>{setBusy('list');setError('');setPlaying(null);try{const out=await request<{items:Suggestion[]}>(`/api/projects/${projectId}/music/suggest`,{method:'POST',body:JSON.stringify({page:next,query:q||null,contentType})});setItems(out.items);setPage(next);if(!out.items.length)setError(next>1?'No more suggestions for this search. Try other words.':'No music found for this search. Try other words.');}catch(e){setError(e instanceof Error?e.message:'Music suggestions are unavailable.');}finally{setBusy('');}};
 useEffect(()=>{void load(1,'');},[projectId]);// eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{if(playing)void audio.current?.play().catch(()=>{});},[playing]);
 const listen=async(s:Suggestion)=>{if(playing?.id===s.id){audio.current?.pause();setPlaying(null);return;}setBusy(`play:${s.id}`);setError('');try{const out=s.assetId?{assetId:s.assetId}:await request<{assetId:string}>(`/api/music/${s.id}/preview`,{method:'POST',body:'{}'});setItems(list=>list?.map(x=>x.id===s.id?{...x,assetId:out.assetId}:x)??null);setPlaying({id:s.id,assetId:out.assetId});}catch(e){setError(e instanceof Error?e.message:'This track could not be played.');}finally{setBusy('');}};
 const [prep,setPrep]=useState<{id:string;status:'PREPARING'|'READY'|'FAILED'}|null>(null);
 // The choice counts at once; the track downloads and is measured in the background (about a minute).
 const choose=async(s:Suggestion)=>{setError('');onChosen({id:s.id,title:s.title});setPrep({id:s.id,status:'PREPARING'});try{const out=await request<{status:'PREPARING'|'READY'|'FAILED';error?:string}>(`/api/projects/${projectId}/music/pick`,{method:'POST',body:JSON.stringify({candidateId:s.id})});if(out.status==='FAILED'){setPrep(null);setError(out.error??'This track could not be prepared. Choose another one.');}else setPrep({id:s.id,status:out.status});}catch(e){setPrep(null);setError(e instanceof Error?e.message:'This track could not be chosen.');}};
 useEffect(()=>{if(prep?.status!=='PREPARING')return;const id=prep.id,t=setInterval(()=>{void request<{status:'PREPARING'|'READY'|'FAILED';error?:string}>(`/api/projects/${projectId}/music/pick/${id}`).then(out=>{if(out.status==='PREPARING')return;if(out.status==='FAILED'){setPrep(null);setError(out.error??'This track could not be prepared. Choose another one.');}else setPrep({id,status:'READY'});}).catch(()=>{});},3000);return()=>clearInterval(t);},[prep,projectId,request]);
 return <div className="music-picker">
  <form className="music-search" onSubmit={e=>{e.preventDefault();setAsked(query.trim());void load(1,query.trim());}}>
   <input value={query} maxLength={120} onChange={e=>setQuery(e.target.value)} placeholder="Mood or style, e.g. calm piano, upbeat corporate (optional)"/>
   <button className="button button-secondary button-small" disabled={!!busy}>Search</button>
  </form>
  {error&&<p className="field-hint music-error" role="alert">{error}</p>}
  {prep?.status==='PREPARING'&&<p className="field-hint">Downloading and measuring your track — usually under a minute. You can press Save style now.</p>}
  {prep?.status==='READY'&&<p className="field-hint">Track ready.</p>}
  {busy==='list'&&<p className="field-hint">Finding ten music tracks…</p>}
  {items&&items.length>0&&<ol className="music-list" start={(page-1)*10+1}>{items.map(s=><li key={s.id} className={chosenId===s.id?'music-chosen':''}>
   <button type="button" className="button button-quiet button-small music-play" disabled={!!busy&&busy!==`play:${s.id}`} onClick={()=>void listen(s)} aria-label={playing?.id===s.id?`Stop ${s.title}`:`Listen to ${s.title}`}>{busy===`play:${s.id}`?'…':playing?.id===s.id?'■':'▶'}</button>
   <span className="music-meta"><strong>{s.title}</strong><span className="small-muted">{s.creator??'Unknown artist'} · {s.durationUs?clock(s.durationUs):'—'} · {s.license}{s.tags.length?` · ${s.tags.slice(0,4).join(', ')}`:''}</span></span>
   {chosenId===s.id?<span className="music-tag">{prep?.id===s.id&&prep.status==='PREPARING'?'Chosen · preparing…':'Chosen ✓'}</span>:<button type="button" className="button button-secondary button-small" disabled={busy==='list'} onClick={()=>void choose(s)}>Use this</button>}
  </li>)}</ol>}
  {playing&&<audio ref={audio} src={`/api/assets/${playing.assetId}`} controls preload="auto" onEnded={()=>setPlaying(null)} className="music-audio"/>}
  <div className="music-nav">
   {page>1&&<button type="button" className="button button-quiet button-small" disabled={!!busy} onClick={()=>void load(page-1)}>‹ Previous ten</button>}
   <button type="button" className="button button-secondary button-small" disabled={!!busy||!items?.length} onClick={()=>void load(page+1)}>Show ten others ›</button>
  </div>
 </div>;
}
