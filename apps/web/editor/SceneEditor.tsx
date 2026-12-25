import {useEffect,useMemo,useState} from 'react';
import {Player} from '@remotion/player';
import {PhotoFilm} from '../../../packages/photofilm/film';
import {composeFilm} from '../../../packages/photofilm/motion';
import {CAMERAS,TEXT_STYLES,TRANSITIONS_V3,TUNE_KEYS,TUNE_SPEC,TECHNIQUE,cleanTune,resolveTune,type FilmTune,type TuneKey} from '../../../packages/photofilm/catalog';
import {ASPECTS,type FilmItem,type FilmPhoto,type FilmProps} from '../../../packages/photofilm/types';
import type {Request} from '../simple/model';
import {span,type Film,type PhotoFilmsState} from './usePhotoFilms';

/**
 * The scene editor: a version's scenes with thumbnail, kind, words, camera preset,
 * transition and length — edit, reorder, delete or add the owner's own type; every setting of the tune; a LIVE moving
 * preview in the browser (no render) so camera motion can be judged before anything renders; then "Render this edit"
 * (local, a new version, no AI call). Under the scenes: the Music row (replace, energy, section, upload) and the Export row
 * (1080p / 1440p / 4K with clear text). The same checks apply as everywhere: type words are the owner's own, a number can
 * only use a value read from that screen.
 */
type Preview={plan:{scenes:FilmItem[];style:FilmProps['style'];title:string;tagline:string|null;intro:string|null;cta:string|null;destination:string|null;shape:string|null;hook:string|null;logo:string|null;sting:string|null;titleStyle:string|null;button:FilmItem|null;loop:boolean;techniques:string[];fps:number;domain:string|null;arch:'FINCHER'|'APPLE'|'KINETIC'|null;transition:'FLASH'|'FADE'|'LIGHT'|'WHIP'|'DIP';footage:Record<string,{seconds:number}>;disclosure:string|null};
 purpose:Film['purpose'];aspect:Film['aspect'];tune:FilmTune;photos:FilmPhoto[];urls:Record<string,string>;locked:string[];music:{url:string;startSeconds:number;title:string}|null;facts:Array<{photoId:string;numbers:string[]}>;photoNames:Array<{id:string;name:string;thumbId:string}>};
type Option={trackId:string;title:string;creator:string;assetId:string;score:number;start:number;current:boolean};
const SHOT_SCENES=['FLY','MACRO','CHAIN','CURSOR','SCROLL','DEVICE'];
const GROUPS:Array<[string,string]>=[['camera','Camera'],['type','Type'],['look','Look'],['count','Counting & transitions'],['layers','Layers'],['pace','Pace & lengths'],['sound','Sound'],['music','Music'],['output','Output'],['footage','AI footage']];
const labelOf=(it:FilmItem)=>it.kind==='SHOT'?(it.scene??'FLY'):it.kind==='STACK'?it.mode:it.kind==='BRIDGE'?(it.style==='TUNNEL'?'TUNNEL':'BRIDGE'):it.kind==='CARD'?it.style:it.kind;

export function SceneEditor({film,pf,request,projectId,onClose}:{film:Film;pf:PhotoFilmsState;request:Request;projectId:string;onClose:()=>void}){
 const [data,setData]=useState<Preview|null>(null),[error,setError]=useState(''),[scenes,setScenes]=useState<FilmItem[]>([]),[tune,setTune]=useState<FilmTune>({}),[title,setTitle]=useState(''),[cta,setCta]=useState('');
 const [energy,setEnergy]=useState('BUILDING'),[options,setOptions]=useState<Option[]|null>(null),[query,setQuery]=useState(''),[start,setStart]=useState(''),[uploading,setUploading]=useState(false);
 const [res,setRes]=useState<'1080'|'1440'|'2160'>('2160'),[maxText,setMaxText]=useState(true),[fps,setFps]=useState<''|'24'|'30'|'60'>(''),[sent,setSent]=useState('');
 // Precise revisions: locked scenes never change; the Director patches only the part the owner's words are about.
 const [locks,setLocks]=useState<Set<string>>(new Set()),[ask,setAsk]=useState('');
 useEffect(()=>{let live=true;setError('');void request<Preview>(`/api/projects/${projectId}/photo-films/${film.id}/preview`).then(d=>{if(!live)return;setData(d);setScenes(d.plan.scenes);setTune(d.tune??{});setTitle(d.plan.title);setCta(d.plan.cta??'');setLocks(new Set(d.locked??[]));}).catch(e=>setError(e instanceof Error?e.message:'The plan could not be read.'));return()=>{live=false;};},[film.id,projectId,request]);
 const loadOptions=(e:string)=>{setOptions(null);void request<{tracks:Option[]}>(`/api/projects/${projectId}/photo-films/${film.id}/music-options?energy=${e}`).then(o=>setOptions(o.tracks)).catch(()=>setOptions([]));};
 useEffect(()=>{loadOptions(energy);},[film.id]);// eslint-disable-line react-hooks/exhaustive-deps
 const t=resolveTune(tune),fpsN=Number(t.fps)||30;
 // The live preview: the edited scenes assembled exactly as the renderer will (no beats — the render re-snaps to the music).
 const props=useMemo<FilmProps|null>(()=>{if(!data)return null;const [W,H]=ASPECTS[data.aspect],k=fpsN/(data.plan.fps||30);
  // The same combined motion guard as the render, so the preview shows exactly the guarded film.
  return composeFilm({purpose:data.purpose,fps:fpsN,tune:t,scenes:scenes.map(s=>({...s,frames:Math.max(2,Math.round(s.frames*k))})) as FilmItem[],arch:data.plan.arch,beats:[],transition:data.plan.transition,title:title||data.plan.title,tagline:data.plan.tagline,intro:data.plan.intro,cta:cta||data.plan.cta,destination:data.plan.destination,shape:data.plan.shape,hook:data.plan.hook,logo:data.plan.logo,sting:data.plan.sting,titleStyle:data.plan.titleStyle,button:data.plan.button,loop:data.plan.loop},
   {purpose:data.purpose,width:W,height:H,fps:fpsN,photos:data.photos,style:data.plan.style,tune,techniques:data.plan.techniques,footage:data.plan.footage,domain:data.plan.domain,urls:data.urls,music:data.music?{url:data.music.url,startSeconds:data.music.startSeconds,frames:0}:null,sfx:[],pulse:[]}).props;},[data,scenes,tune,title,cta,fpsN]);// eslint-disable-line react-hooks/exhaustive-deps
 if(error)return <Shell onClose={onClose}><p className="error-text">{error}</p></Shell>;
 if(!data||!props)return <Shell onClose={onClose}><p className="fs-hint">Loading the plan…</p></Shell>;
 const thumb=(id?:string)=>{const p=data.photoNames.find(x=>x.id===id);return p?`/api/assets/${p.thumbId}`:null;};
 const update=(i:number,patch:Partial<FilmItem>)=>setScenes(list=>list.map((s,j)=>j===i?{...s,...patch} as FilmItem:s));
 const move=(i:number,by:number)=>setScenes(list=>{const j=i+by;if(j<0||j>=list.length)return list;const out=[...list];[out[i],out[j]]=[out[j],out[i]];return out;});
 const seconds=(s:FilmItem)=>Math.round(s.frames/(data.plan.fps||30)*10)/10;
 const busy=!!pf.busy;
 const send=async(label:string,work:()=>Promise<boolean>)=>{setSent('');const ok=await work();setSent(ok?`${label} — a new version is being made; it appears in the versions when ready (this one is kept).`:'');if(ok)window.dispatchEvent(new Event('avf-photos-refresh'));};
 const estimate=film.timings?.render?Math.round(film.timings.render*(Number(res)/Math.min(film.result?.width??1920,film.result?.height??1080))**2*(maxText?1.25:1)):null;
 return <Shell onClose={onClose}>
  <div className="se-top">
   <div className="se-player">
    <Player component={PhotoFilm as unknown as React.ComponentType<Record<string,unknown>>} inputProps={props} durationInFrames={props.frames} compositionWidth={props.width} compositionHeight={props.height} fps={props.fps} controls loop style={{width:'100%',aspectRatio:`${props.width}/${props.height}`,maxHeight:'52vh',background:'#000',borderRadius:8}} acknowledgeRemotionLicense/>
    <p className="fs-hint">Live preview of your edit (moving, not rendered). Check the camera: it should never push in and pull back within a scene, and it holds still while text is read.</p>
   </div>
   <div className="se-side">
    <label className="se-field">Title<input value={title} maxLength={60} onChange={e=>setTitle(e.target.value)}/></label>
    <label className="se-field">Call to action<input value={cta} maxLength={60} onChange={e=>setCta(e.target.value)}/></label>
    {film.techniques&&<Coverage film={film}/>}
    <div className="chat-actions"><button className="button button-primary" disabled={busy} onClick={()=>void send('Rendering your edit',()=>pf.actions.edit(film.id,{scenes:scenes.map(s=>({...s,seconds:seconds(s)})),tune,title,cta}))}>Render this edit</button><button className="button button-secondary" onClick={onClose}>Close</button></div>
    <label className="se-field">Revise with the Director<textarea rows={3} maxLength={4000} value={ask} placeholder="What to change, e.g. “a stronger opening” — only that part changes; locked scenes (🔒) stay exactly as they are" onChange={e=>setAsk(e.target.value)}/></label>
    <div className="chat-actions"><button className="button button-secondary" disabled={busy||ask.trim().length<3} onClick={()=>void send('Revising only that part',()=>pf.actions.revise(film.id,ask.trim(),{locked:[...locks]}))}>Revise this part</button>
     <button className="button button-secondary" disabled={busy} onClick={()=>void pf.actions.lock(film.id,[...locks]).then(ok=>setSent(ok?'Locks saved: revisions from the chat keep these scenes exactly as they are.':''))} title="Keep the locks for chat revisions too">Save locks ({locks.size})</button></div>
    {sent&&<p className="fs-hint">{sent}</p>}{pf.error&&<p className="error-text">{pf.error}</p>}
   </div>
  </div>
  <div className="pf-section">Scenes · {scenes.length}</div>
  <ol className="se-scenes">{scenes.map((s,i)=>{const kind=labelOf(s),photoId=(s as {photoId?:string}).photoId,src=thumb(photoId);
   return <li key={i} className="se-scene">
    <span className="se-thumb">{src?<img src={src} alt=""/>:<i>{kind.slice(0,4)}</i>}</span>
    <div className="se-fields">
     <div className="se-row">
      <b>{i+1}.</b>
      {s.kind==='SHOT'?<select aria-label="Scene kind" value={s.scene??'FLY'} onChange={e=>update(i,{scene:e.target.value as 'FLY'})}>{SHOT_SCENES.map(k=><option key={k} value={k}>{TECHNIQUE.get(k)?.label??k}</option>)}{s.scene&&!SHOT_SCENES.includes(s.scene)&&<option value={s.scene}>{s.scene}</option>}</select>:<span className="se-kind">{TECHNIQUE.get(kind)?.label??kind}</span>}
      {s.kind==='SHOT'&&<select aria-label="Camera" value={s.camera??s.move} onChange={e=>update(i,{camera:e.target.value})}>{CAMERAS.map(c=><option key={c} value={c}>{TECHNIQUE.get(c)?.label??c}</option>)}</select>}
      <select aria-label="Transition into this scene" value={s.tin??''} onChange={e=>update(i,{tin:e.target.value||undefined})}><option value="">Default cut</option>{TRANSITIONS_V3.map(c=><option key={c} value={c}>{TECHNIQUE.get(c)?.label??c}</option>)}</select>
      <label className="se-len">s<input type="number" min={0.4} max={20} step={0.1} value={seconds(s)} onChange={e=>update(i,{frames:Math.round(Math.max(0.4,Math.min(20,Number(e.target.value)||1))*(data.plan.fps||30))})}/></label>
      {s.id&&<button type="button" className={`se-lock${locks.has(s.id)?' on':''}`} aria-pressed={locks.has(s.id)} title={locks.has(s.id)?'Locked: no revision changes this scene':'Lock this scene'} onClick={()=>setLocks(l=>{const n=new Set(l);if(n.has(s.id!))n.delete(s.id!);else n.add(s.id!);return n;})}>{locks.has(s.id)?'🔒':'🔓'}</button>}
      <span className="se-tools"><button type="button" onClick={()=>move(i,-1)} disabled={i===0} aria-label="Earlier">↑</button><button type="button" onClick={()=>move(i,1)} disabled={i===scenes.length-1} aria-label="Later">↓</button><button type="button" onClick={()=>setScenes(l=>l.filter((_,j)=>j!==i))} disabled={scenes.length<=1} aria-label="Delete">✕</button></span>
     </div>
     {s.kind==='TYPE'&&<div className="se-row"><input className="se-text" value={s.lines.join(' / ')} placeholder="Your words (≤ 9), lines split with /" onChange={e=>update(i,{lines:e.target.value.split('/').map(x=>x.trim()).filter(Boolean).slice(0,3)})}/>
      <select aria-label="Text style" value={s.textStyle} onChange={e=>update(i,{textStyle:e.target.value})}>{TEXT_STYLES.map(c=><option key={c} value={c}>{TECHNIQUE.get(c)?.label??c}</option>)}</select></div>}
     {(s.kind==='SHOT'||s.kind==='NUMBER'||s.kind==='STACK'||s.kind==='WIDGET'||s.kind==='MORPH'||s.kind==='CLIP')&&<div className="se-row"><input className="se-text" value={(s as {caption:string|null}).caption??''} placeholder="Caption (optional)" maxLength={64} onChange={e=>update(i,{caption:e.target.value||null} as Partial<FilmItem>)}/>
      {(s.kind==='SHOT')&&<select aria-label="Caption style" value={s.textStyle??''} onChange={e=>update(i,{textStyle:e.target.value||undefined})}><option value="">Caption block</option>{TEXT_STYLES.map(c=><option key={c} value={c}>{TECHNIQUE.get(c)?.label??c}</option>)}</select>}</div>}
     {s.kind==='NUMBER'&&<div className="se-row"><span className="fs-hint">Number (only values read from this screen):</span><select value={s.value} onChange={e=>update(i,{value:e.target.value})}>{[...new Set([s.value,...(data.facts.find(f=>f.photoId===s.photoId)?.numbers??[])])].map(v=><option key={v} value={v}>{v}</option>)}</select></div>}
     {s.kind==='SHOT'&&<div className="se-row"><button type="button" className="ed-link" onClick={()=>setScenes(l=>[...l.slice(0,i),{kind:'TYPE',from:0,frames:Math.round(1.8*(data.plan.fps||30)),lines:[s.caption??'Your words'],key:null,textStyle:'SLAM'} as FilmItem,...l.slice(i)])}>+ type scene before</button></div>}
    </div>
   </li>;})}</ol>
  <div className="chat-actions"><button type="button" className="button button-secondary" onClick={()=>setScenes(l=>[...l,{kind:'TYPE',from:0,frames:Math.round(1.8*(data.plan.fps||30)),lines:['Your words'],key:null,textStyle:'SLAM'} as FilmItem])}>+ Add a type scene</button></div>
  <details className="se-tune" open><summary className="pf-section">Settings (every value — changes play in the preview)</summary>
   {GROUPS.map(([g,label])=><fieldset key={g} className="se-group"><legend>{label}</legend>{TUNE_KEYS.filter(k=>TUNE_SPEC[k].group===g).map(k=><TuneInput key={k} k={k} value={t[k]} changed={k in tune} onChange={v=>setTune(old=>{const next={...old} as Record<string,unknown>;if(v===null)delete next[k];else next[k]=v;return cleanTune(next);})}/>)}</fieldset>)}
  </details>
  <div className="pf-section">Music</div>
  <div className="se-music">
   <p className="fs-hint">Now: {film.music?`${film.music.title}${film.music.start!=null?` (from ${Math.round(film.music.start)} s)`:''}`:'no music'}. Pick another fitting track, change its energy or section, or upload your own — the film is re-rendered with it as a new version (no AI call).</p>
   <div className="se-row"><label>Energy<select value={energy} onChange={e=>{setEnergy(e.target.value);loadOptions(e.target.value);}}>{['CALM','STEADY','BUILDING','DRIVING','EPIC'].map(x=><option key={x} value={x}>{x.toLowerCase()}</option>)}</select></label>
    <label>Start at (s)<input type="number" min={0} max={600} value={start} placeholder="auto" onChange={e=>setStart(e.target.value)}/></label>
    <button type="button" className="button button-secondary" disabled={busy} onClick={()=>void send('New music energy',()=>pf.actions.music(film.id,{energy,start:start===''?null:Number(start),trackId:film.music?.trackId??null}))}>Same track, this energy / start</button></div>
   {options===null?<p className="fs-hint">Listening to the tracks in your library…</p>:!options.length?<p className="fs-hint">No measured tracks in the library yet — search below or upload your own.</p>:
    <ul className="chat-tracks">{options.map(o=><li key={o.trackId}><span><b>{o.title}{o.current?' (current)':''}</b><small>{o.creator} · fit {o.score.toFixed(2)} · best section from {Math.round(o.start)} s</small></span><audio controls preload="none" src={`/api/assets/${o.assetId}`}/>
     <button className="button button-secondary" disabled={busy} onClick={()=>void send(`Music: ${o.title}`,()=>pf.actions.music(film.id,{trackId:o.trackId,energy,start:start===''?null:Number(start)}))}>Use</button></li>)}</ul>}
   <div className="se-row"><input className="se-text" value={query} placeholder="Other music, e.g. dark pulsing synth" onChange={e=>setQuery(e.target.value)}/><button type="button" className="button button-secondary" disabled={busy||query.trim().length<2} onClick={()=>void send(`Music: ${query}`,()=>pf.actions.music(film.id,{query,energy}))}>Find & use</button>
    <label className="button button-secondary se-upload">{uploading?'Uploading…':'Upload my music'}<input type="file" accept=".wav,.mp3,.flac,.ogg,.m4a" className="visually-hidden" disabled={uploading} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(!file)return;setUploading(true);void pf.actions.uploadMusic(file).then(id=>send(`Music: ${file.name}`,()=>pf.actions.music(film.id,{trackId:id,energy}))).catch(err=>setSent(err instanceof Error?err.message:'The upload did not work.')).finally(()=>setUploading(false));}}/></label></div>
  </div>
  <div className="pf-section">Export</div>
  <div className="se-row se-export">
   <label>Resolution<select value={res} onChange={e=>setRes(e.target.value as '2160')}><option value="1080">1080p</option><option value="1440">1440p</option><option value="2160">4K (2160p)</option></select></label>
   <label className="pf-check"><input type="checkbox" checked={maxText} onChange={e=>setMaxText(e.target.checked)}/>Maximum text quality (PNG frames)</label>
   <label>FPS<select value={fps} onChange={e=>setFps(e.target.value as '')}><option value="">as now</option><option value="24">24</option><option value="30">30</option><option value="60">60</option></select></label>
   <button type="button" className="button button-primary" disabled={busy} onClick={()=>void send(`Export ${res==='2160'?'4K':`${res}p`}`,()=>pf.actions.exportFilm(film.id,{resolution:res,maxTextQuality:maxText,fps:fps||null}))}>Export</button>
   {estimate!=null&&<span className="fs-hint">about {span(estimate)} to render</span>}
  </div>
  <p className="fs-hint">Text, numbers, cards and glass edges are drawn natively at the output size; screenshot pixels cannot gain detail beyond their own resolution, so the camera zooms less into small screenshots at 4K.</p>
 </Shell>;
}
function Shell({children,onClose}:{children:React.ReactNode;onClose:()=>void}){
 return <div className="pf-modal" role="dialog" aria-label="Scene editor" onClick={onClose}><div className="se-body" onClick={e=>e.stopPropagation()}>{children}</div></div>;
}
/** One tune value: a range for numbers, a list for choices, a box for yes/no, a colour for the accent. */
function TuneInput({k,value,changed,onChange}:{k:TuneKey;value:unknown;changed:boolean;onChange:(v:unknown)=>void}){
 const spec=TUNE_SPEC[k] as {kind:string;label:string;min?:number;max?:number;values?:readonly string[]};
 const reset=changed?<button type="button" className="ed-link" onClick={()=>onChange(null)} title="Back to the default">↺</button>:null;
 if(spec.kind==='num'){const step=(spec.max!-spec.min!)/100;return <label className={`se-tune-row${changed?' on':''}`}><span>{spec.label}</span><input type="range" min={spec.min} max={spec.max} step={step} value={Number(value)} onChange={e=>onChange(Number(e.target.value))}/><em>{Number(value).toFixed(step<0.05?2:1)}</em>{reset}</label>;}
 if(spec.kind==='bool')return <label className={`se-tune-row${changed?' on':''}`}><span>{spec.label}</span><input type="checkbox" checked={!!value} onChange={e=>onChange(e.target.checked)}/>{reset}</label>;
 if(spec.kind==='hex')return <label className={`se-tune-row${changed?' on':''}`}><span>{spec.label}</span><input type="color" value={/^#[0-9a-f]{6}$/i.test(String(value))?String(value):'#00f0ff'} onChange={e=>onChange(e.target.value)}/>{reset}</label>;
 return <label className={`se-tune-row${changed?' on':''}`}><span>{spec.label}</span><select value={String(value)} onChange={e=>onChange(e.target.value)}>{spec.values!.map(v=><option key={v} value={v}>{TECHNIQUE.get(v)?.label??v.toLowerCase().replace(/_/g,' ')}</option>)}</select>{reset}</label>;
}
/** "Used: … / Not possible: … (why)" — nothing silently dropped, nothing faked. */
export function Coverage({film}:{film:Film}){
 const t=film.techniques;if(!t)return null;const name=(id:string)=>TECHNIQUE.get(id)?.label??id;
 const asked=t.requested.filter(id=>t.used.includes(id));
 return <div className="fs-coverage">
  {t.requested.length>0&&<p><b>You asked for:</b> {t.requested.map(name).join(', ')}{asked.length?` — used: ${asked.map(name).join(', ')}`:''}</p>}
  <p><b>Used:</b> {t.used.slice(0,24).map(name).join(', ')}{t.used.length>24?` and ${t.used.length-24} more`:''}</p>
  {t.notPlaced.length>0&&<p><b>Not possible:</b> {t.notPlaced.map(n=>`${name(n.id)} (${n.reason})`).join('; ')}</p>}
 </div>;
}
