import {useEffect,useRef,useState} from 'react';
import {ACTIVE,type Film,type PhotoFilmsState,type VideoGen} from './usePhotoFilms';
import {FilmList} from './FilmStudio';

/**
 * Photos in the Media panel: Media is only where recordings, videos and pictures are added —
 * nothing is made here. Films from the photos (trailer, promo…) are asked for in the chat.
 */
export function PhotoFilms({pf}:{pf:PhotoFilmsState}){
 const {view,busy,error,upload,actions}=pf;
 const [drag,setDrag]=useState(false);
 const input=useRef<HTMLInputElement>(null);
 if(!view)return <p className="bin-empty">{error||'Loading…'}</p>;
 const active=view.films.some(f=>ACTIVE.has(f.status));
 return <div className={`pf${drag?' pf-drag':''}`} onDragOver={e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();setDrag(true);}}} onDragLeave={()=>setDrag(false)} onDrop={e=>{if(!e.dataTransfer.files.length)return;e.preventDefault();setDrag(false);void actions.add([...e.dataTransfer.files]);}}>
  <div className="pf-head"><strong>Pictures</strong><span>{view.photos.length?`${view.photos.length}`:''}</span></div>
  {view.photos.length>0?<ol className="pf-grid">{view.photos.map((p,i)=><li key={p.id} title={p.name}>
    <img src={`/api/assets/${p.thumbId}`} alt={p.name} loading="lazy"/><b>{i+1}</b>
    <span className="pf-tools"><button type="button" onClick={()=>actions.move(p.id,-1)} disabled={i===0||!!busy} aria-label="Move earlier">‹</button><button type="button" onClick={()=>actions.move(p.id,1)} disabled={i===view.photos.length-1||!!busy} aria-label="Move later">›</button><button type="button" onClick={()=>actions.remove(p.id)} disabled={!!busy||active} aria-label="Remove">✕</button></span>
   </li>)}</ol>:<p className="pf-empty">Drop your pictures here, or add them below.</p>}
  <button type="button" className="bin-upload pf-upload" disabled={!!upload} onClick={()=>input.current?.click()}>{upload?`Adding ${Math.min(upload.done+1,upload.total)} of ${upload.total}…`:'+ Add pictures'}</button>
  <input ref={input} className="visually-hidden" type="file" multiple accept=".png,.jpg,.jpeg,.webp,.bmp" onChange={e=>{void actions.add([...(e.target.files??[])]);e.target.value='';}}/>
  {upload&&<progress value={upload.done} max={upload.total}/>}
  {error&&<p className="error-text" role="alert">{error}</p>}
  <AiFootage pf={pf}/>
 </div>;
}

/**
 * Generating AI footage on this PC (videogen.ts): install once (the owner accepts the model's licence; several GB), then
 * describe a scene — the clip is made locally (minutes per second of video on this PC's graphics), checked for text and
 * added to the AI footage. The measured speed of the last clip is shown, never a promised one.
 */
function Generator({pf}:{pf:PhotoFilmsState}){
 const {view,busy,actions}=pf,[gen,setGen]=useState<VideoGen|null>(null),[accept,setAccept]=useState(false),[prompt,setPrompt]=useState(''),[seconds,setSeconds]=useState(3),[size,setSize]=useState('WIDE_SMALL'),[failed,setFailed]=useState('');
 const load=()=>void actions.videogen().then(setGen).catch(e=>setFailed(e instanceof Error?e.message:'The generator status could not be read.'));
 useEffect(load,[]);// eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{if(gen?.state!=='INSTALLING')return;const t=setInterval(load,3000);return()=>clearInterval(t);},[gen?.state]);// eslint-disable-line react-hooks/exhaustive-deps
 const running=view?.generating??[];
 if(failed)return <p className="pf-bad">{failed}</p>;
 if(!gen)return null;
 return <div className="pf-footage-form">
  <b>Generate on this PC</b>
  {gen.state==='READY'?<>
   <textarea className="pf-wish" rows={2} maxLength={600} value={prompt} onChange={e=>setPrompt(e.target.value)} placeholder="Describe the scene, e.g. slow aerial drift over a neon city at night, volumetric light, no text"/>
   <div className="se-row"><label>Seconds<input type="number" min={1} max={5} step={1} value={seconds} onChange={e=>setSeconds(Math.max(1,Math.min(5,Number(e.target.value)||3)))}/></label>
    <label>Size<select value={size} onChange={e=>setSize(e.target.value)}>{gen.sizes.map(s=><option key={s} value={s}>{s.toLowerCase().replace('_',' ')}</option>)}</select></label>
    <button type="button" className="button button-secondary" disabled={prompt.trim().length<8||!!busy} onClick={()=>void actions.generate({prompt:prompt.trim(),seconds,size}).then(ok=>{if(ok)setPrompt('');})}>Generate clip</button></div>
   <p className="pf-hint">{gen.model.name} · {gen.speed?`last clip: ${gen.speed}`:'its speed on this PC is measured with the first clip (expect minutes per second of video)'}.</p></>
  :gen.state==='INSTALLING'?<p className="pf-hint"><i className="simple-spinner"/> Installing the video generator: {gen.stage}</p>
  :<>
   <p className="pf-hint">{gen.state==='FAILED'?<span className="pf-bad">The installation failed: {gen.error} </span>:null}Installs {gen.model.name} with {gen.model.engine} into this app's folder (several GB download, about an hour). Model licence: {gen.model.licence} <a className="ed-link" href={gen.model.url} target="_blank" rel="noreferrer">Model page</a></p>
   <label className="pf-check"><input type="checkbox" checked={accept} onChange={e=>setAccept(e.target.checked)}/>I accept the model's licence</label>
   <button type="button" className="button button-secondary" disabled={!accept||!!busy} onClick={()=>void actions.installVideogen().then(load)}>Install the video generator</button></>}
  {running.map(j=><p key={j.id} className="pf-hint"><i className="simple-spinner"/> “{j.prompt}” — {j.stage}</p>)}
 </div>;
}

/**
 * AI footage, bring-your-own: clips made in the owner's own tools, used ONLY as cinematic
 * backgrounds and extra scenes behind and between the real screens — never the product. Each clip is checked on this PC
 * for readable text or numbers (Windows OCR) and keeps its provenance (tool, date, the owner's rights statement).
 */
function AiFootage({pf}:{pf:PhotoFilmsState}){
 const {view,busy,actions}=pf,[file,setFile]=useState<File|null>(null),[tool,setTool]=useState(''),[rights,setRights]=useState(''),input=useRef<HTMLInputElement>(null);
 const clips=view?.footage??[];
 return <details className="pf-footage" open={clips.length>0}>
  <summary className="pf-section">AI footage · backgrounds only{clips.length?` · ${clips.length}`:''}</summary>
  <p className="pf-hint">AI clips become cinematic backgrounds and extra scenes behind your real screens — never the product itself. Generate them on this PC, or import clips you made in your own tools. Clips showing text or numbers are not used; generated clips are always labelled AI-generated on the end card.</p>
  {clips.length>0&&<ul className="pf-clips">{clips.map(c=><li key={c.id} title={c.generated?`Prompt: ${c.generated.prompt} · seed ${c.generated.seed}`:c.reason??c.name}><img src={`/api/assets/${c.thumbId}`} alt=""/><span><b>{c.name}</b><small>{c.seconds} s · {c.provenance.tool}{c.generated?` · made in ${Math.round(c.generated.tookSeconds/60)} min`:''} · {c.usable?'usable':'not used'}</small>{c.reason&&<small className="pf-bad">{c.reason}</small>}</span><button type="button" className="ed-link" disabled={!!busy} onClick={()=>actions.removeFootage(c.id)}>Remove</button></li>)}</ul>}
  <Generator pf={pf}/>
  <div className="pf-footage-form">
   <button type="button" className="bin-upload pf-upload" onClick={()=>input.current?.click()}>{file?file.name:'+ Choose a clip (MP4, MOV, WebM)'}</button>
   <input ref={input} className="visually-hidden" type="file" accept=".mp4,.mov,.webm,.mkv,.m4v" onChange={e=>{setFile(e.target.files?.[0]??null);e.target.value='';}}/>
   <input className="pf-wish" value={tool} maxLength={120} onChange={e=>setTool(e.target.value)} placeholder="Made with (tool name)"/>
   <textarea className="pf-wish" value={rights} maxLength={2000} rows={2} onChange={e=>setRights(e.target.value)} placeholder="Your rights statement (e.g. I generated this clip and may use it in my videos)"/>
   <button type="button" className="button button-secondary" disabled={!file||tool.trim().length<1||rights.trim().length<10||!!busy} onClick={()=>{if(!file)return;void actions.addFootage(file,tool.trim(),rights.trim()).then(ok=>{if(ok){setFile(null);setTool('');setRights('');}});}}>{busy==='footage'?'Checking the clip…':'Import clip'}</button>
  </div>
 </details>;
}

/** Films made from the pictures (asked for in the chat), listed in Versions when the viewer shows the recording edit. */
export function FilmVersions({pf}:{pf:PhotoFilmsState}){
 const [watch,setWatch]=useState<Film|null>(null);
 if(!pf.view?.films.length)return null;
 return <div className="pf">
  <div className="pf-section">Films from your pictures</div>
  <FilmList pf={pf} onWatch={setWatch}/>
  {watch?.result&&<div className="pf-modal" role="dialog" aria-label="Watch the film" onClick={()=>setWatch(null)}>
   <div className="pf-modal-body" onClick={e=>e.stopPropagation()}><video src={`/api/assets/${watch.result.assetId}`} controls autoPlay style={{aspectRatio:`${watch.result.width}/${watch.result.height}`}}/>
    <div className="pf-modal-bar"><b>{watch.concept??watch.plan?.title??'Film'}</b>{watch.look&&<span>{watch.look}</span>}<button type="button" className="button" onClick={()=>setWatch(null)}>Close</button></div></div>
  </div>}
 </div>;
}
