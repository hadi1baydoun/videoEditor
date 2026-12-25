import {TextDesigns} from './TextDesigns';
import {TuneEditor} from './TuneEditor';
import {useEffect,useRef,useState,type ReactNode} from 'react';
import {RATES,segmentDuration,starts,totalDuration} from '../../../packages/editor/timeline';
import {DraftScreen,Transport,timecode,type Clock,type Player} from './Viewer';
import {LiveScreen} from './LiveScreen';
import {Timeline} from './Timeline';
import {EFFECT_PRESETS,type Editor,type PresetKey} from './useEditor';
import {textProblem} from '../../../packages/editor/validate';
import {MediaBin,type BinItem,type BinTrack,type BinVideo} from './MediaBin';
import {Splitter,usePanelSize} from './Splitter';
import {ShowCaption,type Show} from './Show';

const typing=(t:EventTarget|null)=>t instanceof HTMLElement&&(t.isContentEditable||['INPUT','TEXTAREA','SELECT'].includes(t.tagName));

/**
 * Centre of the workspace: viewer (rendered draft, or the live edit while you change it) and the timeline with its tools.
 * Editing keys: C cut at the playhead · Delete remove the selection or the I–O range · I / O mark · Ctrl+Z / Ctrl+Y.
 */
/** Upload / preparation progress drawn on the picture, so the owner always sees what is happening and how far it is. */
function ImportStatus({text}:{text:string}){
 const [since]=useState(()=>Date.now()),[,tick]=useState(0);useEffect(()=>{const t=setInterval(()=>tick(n=>n+1),1000);return()=>clearInterval(t);},[]);
 const m=/(\d{1,3}) ?%/.exec(text),pct=m?Number(m[1]):null,secs=Math.round((Date.now()-since)/1000);
 return <div className="ed-import-status" role="status" aria-live="polite"><div className="ed-import-line"><span className="simple-spinner" aria-hidden/><span>{text.replace(/ ?· ?\d{1,3} ?%$/,'')}</span><b>{pct!==null?`${pct} %`:''}</b></div>
  {pct!==null?<progress value={pct} max={100}/>:<progress/>}<small>{secs<60?`${secs} s`:`${Math.floor(secs/60)} min ${secs%60} s`} elapsed</small></div>;
}

export function EditorArea({show,making,reveal=false,rendering=false,editor,clock,onPlayer,draftSrc,draftLabel,recordingSrc,empty,notice,status,onInspect,bin,studio}:{studio?:{screen:ReactNode;bottom:ReactNode}|null;show:Show;making?:ReactNode;reveal?:boolean;rendering?:boolean;editor:Editor;clock:Clock;onPlayer:(p:Player|null)=>void;draftSrc:string|null;draftLabel:string;recordingSrc:string|null;empty:ReactNode;notice:ReactNode;status?:string|null;onInspect:()=>void;bin:{videos:BinVideo[];onUpload:(files:File[])=>void;onFind:(query:string)=>Promise<string|null>;photos?:ReactNode;library?:ReactNode;designs?:ReactNode}}){
 const [player,setPlayerState]=useState<Player|null>(null),[playing,setPlaying]=useState(false),[draftUs,setDraftUs]=useState(0);
 const setPlayer=(p:Player|null)=>{setPlayerState(p);onPlayer(p);};
 const [mode,setMode]=useState<'draft'|'live'>('draft'),[pps,setPps]=useState(24);
 const {data,current,derived,dirty}=editor,editing=!!current&&!!derived,copiesReady=!!data?.sources.length&&(current?.segments??[]).every(s=>data.sources.find(x=>x.id===s.assetId)?.edit);
 useEffect(()=>{if(dirty)setMode('live');},[dirty]);
 useEffect(()=>{if(!draftSrc&&editing)setMode('live');},[draftSrc,editing]);
 // While the AI shows its work, the viewer plays the live edit so each change is seen as it lands.
 useEffect(()=>{if(show.active&&editing)setMode('live');},[show.active,editing]);
 // A newly finished draft takes the viewer, with a short "ready" moment.
 const lastDraft=useRef<string|null|undefined>(undefined),[ready,setReady]=useState(false);
 useEffect(()=>{const before=lastDraft.current;lastDraft.current=draftSrc;if(before===undefined||!draftSrc||before===draftSrc||dirty)return;setMode('draft');setReady(true);const t=window.setTimeout(()=>setReady(false),6000);return()=>window.clearTimeout(t);},[draftSrc]);// eslint-disable-line react-hooks/exhaustive-deps
 const live=mode==='live'&&editing,durationUs=live?derived!.endUs:draftUs||(current?totalDuration(current.segments):0);
 const seek=(us:number)=>player?.seek(us);

 useEffect(()=>{
  const onKey=(e:KeyboardEvent)=>{
   if(typing(e.target)||!editing||!data?.canEdit)return;const k=e.key.toLowerCase(),now=clock.get();
   if((e.ctrlKey||e.metaKey)&&k==='z'&&!e.shiftKey){e.preventDefault();editor.actions.undo();return;}
   if((e.ctrlKey||e.metaKey)&&(k==='y'||(k==='z'&&e.shiftKey))){e.preventDefault();editor.actions.redo();return;}
   if(e.ctrlKey||e.metaKey||e.altKey)return;
   if(k==='c'){e.preventDefault();setMode('live');editor.actions.split(now);}
   else if(k==='delete'||k==='backspace'){e.preventDefault();editor.actions.deleteSelection();}
   else if(k==='i'){e.preventDefault();editor.actions.mark('in',now);}
   else if(k==='o'){e.preventDefault();editor.actions.mark('out',now);}
   else if(k==='escape'){editor.setSelection(null);editor.actions.clearMarks();}
  };
  window.addEventListener('keydown',onKey);return()=>window.removeEventListener('keydown',onKey);
 });

 /** A media-box item placed at a time (dropped, or + at the playhead); text and effects go to the layer they were dropped on. */
 const place=(item:BinItem,atUs:number,layerId:string|null)=>{
  if(!editor.current||!data?.canEdit)return;setMode('live');
  if(item.type==='video')editor.actions.insertClip(item.assetId,atUs,item.durationUs);
  else if(item.type==='music')editor.actions.addMusic(item.trackId,item.name,atUs,item.durationUs);
  else{if(layerId)editor.setActiveLayer(layerId);editor.actions.addEffect(item.preset,atUs,item.opts??{});onInspect();}
 };
 const sel=editor.selection,clip=sel?.kind==='clip'&&current?current.segments[sel.index]:null,selectedEffect=sel?.kind==='effect'?derived?.effects.find(e=>e.id===sel.id)??null:null;
 const screen=live&&current?<LiveScreen segments={current.segments} sources={editor.sources.live} effects={derived!.effects} voice={derived!.voice} music={derived!.music} recordingSound={derived!.recordingSound} clock={clock} onPlayer={setPlayer} onPlaying={setPlaying} editing={selectedEffect?.editable&&data?.canEdit?selectedEffect:null} onRect={(id,rect,final)=>editor.actions.updateEffect(id,{rect},final)}
  {...(data?.canEdit?{onPick:(id:string)=>editor.setSelection({kind:'effect',id}),onPlace:(id:string,place:{x:number;y:number},final:boolean)=>editor.actions.updateEffect(id,{place},final),onText:(id:string,text:string)=>editor.actions.updateEffect(id,{text}),onRemove:(id:string)=>editor.actions.removeEffect(id),onDone:()=>editor.setSelection(null)}:{})}/>
  :draftSrc?<DraftScreen src={draftSrc} clock={clock} onPlayer={setPlayer} onPlaying={setPlaying} onDuration={setDraftUs}/>
  :recordingSrc?<DraftScreen src={recordingSrc} clock={clock} onPlayer={setPlayer} onPlaying={setPlaying} onDuration={setDraftUs}/>:null;
 const modes=editing&&<div className="ed-modes" role="group" aria-label="What the viewer shows">
  <button aria-pressed={!live} disabled={!draftSrc} onClick={()=>setMode('draft')} title="The rendered draft: exact picture with voice and music">Draft</button>
  <button aria-pressed={live} disabled={!copiesReady&&!live} onClick={()=>setMode('live')} title="Your edit, played live from the recordings (no voice or music until you save)">Live edit{dirty?' •':''}</button>
 </div>;

 // The owner sets how much room the timeline gets: drag the bar between the viewer and the timeline (remembered here).
 const [binW,setBinW,resetBinW]=usePanelSize('bin',240);
 const [tlHeight,setTlHeight]=useState(()=>{try{return Number(localStorage.getItem('avf-timeline-height'))||0;}catch{return 0;}});
 const resize=(e:React.PointerEvent)=>{const bar=e.currentTarget as HTMLElement,main=bar.parentElement!;bar.setPointerCapture(e.pointerId);
  const move=(m:PointerEvent)=>{const r=main.getBoundingClientRect(),h=Math.round(Math.max(180,Math.min(r.height-200,r.bottom-m.clientY)));setTlHeight(h);};
  const up=()=>{bar.removeEventListener('pointermove',move);bar.removeEventListener('pointerup',up);setTlHeight(h=>{try{localStorage.setItem('avf-timeline-height',String(h));}catch{/* per-viewer convenience only */}return h;});};
  bar.addEventListener('pointermove',move);bar.addEventListener('pointerup',up);};
 // A project made from photos: the viewer plays the films and the versions sit under it (no timeline to edit).
 if(studio)return <main className="ed-center ed-studio" style={tlHeight?{['--tl-h' as string]:`${tlHeight}px`}:undefined}>
  <section className="ed-viewer" aria-label="Viewer"><div className="ed-screen">{studio.screen}{status&&<ImportStatus text={status}/>}</div></section>
  <div className="ed-split" role="separator" aria-orientation="horizontal" aria-label="Drag to resize" title="Drag to resize" onPointerDown={resize} onDoubleClick={()=>{setTlHeight(0);try{localStorage.removeItem('avf-timeline-height');}catch{/* ignore */}}}/>
  <div className="ed-bottom ed-studio-bottom">{studio.bottom}</div>
 </main>;
 return <main className="ed-center" style={tlHeight?{['--tl-h' as string]:`${tlHeight}px`}:undefined}>
  <section className="ed-viewer" aria-label="Viewer">
   <div className={`ed-screen${show.active||making?' ed-showing':''}${ready?' ed-ready':''}`}>{screen??<div className="ed-empty">{empty}</div>}{making}<ShowCaption show={show}/>{status&&!making&&<ImportStatus text={status}/>}{ready&&!show.active&&<span className="show-cap show-ready" role="status"><span className="show-icon" aria-hidden>✦</span><span className="show-text"><b>Your video is ready</b><small>Press play to watch it with voice and music</small></span></span>}<span className="ed-screen-label">{live&&data?.manual?'Your cut of the recordings':live?'Live edit · music plays in the saved draft':draftSrc?draftLabel:recordingSrc?'Recording':''}</span></div>
   <Transport player={player} clock={clock} durationUs={durationUs} playing={playing} extra={modes}/>
  </section>
  <div className="ed-split" role="separator" aria-orientation="horizontal" aria-label="Drag to resize the timeline" title="Drag to resize the timeline" onPointerDown={resize} onDoubleClick={()=>{setTlHeight(0);try{localStorage.removeItem('avf-timeline-height');}catch{/* ignore */}}}/>
  <div className="ed-bottom" style={{gridTemplateColumns:`${binW}px 6px minmax(0,1fr)`}}>
  <MediaBin photos={bin.photos} library={bin.library} designs={editor.derived?<TextDesigns effects={editor.derived.effects} disabled={!editing||!data?.canEdit} onPick={design=>editor.actions.setTextDesign(design)}/>:undefined} videos={bin.videos} music={editor.tracks} onUpload={bin.onUpload} onFind={bin.onFind} canEdit={!!editing&&!!data?.canEdit} onAdd={item=>place(item,clock.get(),null)}/>
  <Splitter axis="x" label="Media box width" min={160} max={()=>Math.max(200,window.innerWidth*0.45)} measure={m=>m.clientX-(document.querySelector('.ed-bottom')?.getBoundingClientRect().left??0)} onSize={setBinW} onReset={resetBinW}/>
  <section className="ed-timeline" aria-label="Timeline">
   {editing?<>
    <div className="ed-toolbar">
     <button className="ed-tool" disabled={!editor.canUndo} onClick={()=>editor.actions.undo()} title="Undo (Ctrl+Z)">↶</button>
     <button className="ed-tool" disabled={!editor.canRedo} onClick={editor.actions.redo} title="Redo (Ctrl+Y)">↷</button>
     <span className="ed-sep"/>
     <button className="ed-tool" disabled={!data?.canEdit} onClick={()=>{setMode('live');editor.actions.split(clock.get());}} title="Cut at the playhead (C)">✂ Cut</button>
     <button className="ed-tool" disabled={!data?.canEdit||(!sel&&!(editor.marks.inUs!=null&&editor.marks.outUs!=null))} onClick={editor.actions.deleteSelection} title="Delete the selected clip or effect, or the marked I–O range (Delete)">🗑 Delete</button>
     <label className="ed-tool ed-speed" title="Speed of the selected clip">Speed<select disabled={!clip||clip.holdUs!=null||!data?.canEdit} value={clip?.rate??1} onChange={e=>sel?.kind==='clip'&&editor.actions.setSpeed(sel.index,Number(e.target.value))}>{RATES.map(r=><option key={r} value={r}>{r}×</option>)}</select></label>
     <label className="ed-tool ed-add" title="Add an effect at the playhead">+ Effect<select value="" disabled={!data?.canEdit} onChange={e=>{const key=e.target.value as PresetKey;if(!key)return;setMode('live');editor.actions.addEffect(key,clock.get());onInspect();}}><option value="">Choose…</option>{EFFECT_PRESETS.map(p=><option key={p.key} value={p.key}>{p.label}</option>)}</select></label>
     <span className="ed-sep"/>
     <label className="ed-tool ed-zoom-slider" title="Timeline zoom">−<input type="range" min={4} max={200} value={pps} onChange={e=>setPps(Number(e.target.value))} aria-label="Timeline zoom"/>+</label>
     <span className="ed-toolbar-status">{editor.preparing?<><span className="simple-spinner" aria-hidden/> Preparing the light editing copy…</>:data?.sources.some(s=>s.editStatus==='FAILED')?<>Editing copy failed. <button className="ed-link" onClick={editor.actions.retryCopies}>Try again</button></>:!data?.canEdit?data?.reason:derived!.problems.length?<span className="error-text">⚠ {derived!.problems[0].message}{derived!.problems.length>1?` (+${derived!.problems.length-1} more)`:''}</span>:dirty?`${editor.restored?'Restored your edit from before the reload · ':''}${derived!.dropped?`${derived!.dropped} narration line(s) will be removed · `:''}${editor.autosaveFailed?'':'Unsaved edit (kept automatically) · '}${timecode(derived!.endUs)}`:''}{dirty&&editor.autosaveFailed&&<span className="error-text"> · ⚠ Your unsaved edit could not be kept automatically — retrying. Save it to be safe.</span>}</span>
     {dirty&&<button className="ed-link" onClick={editor.actions.discard} disabled={editor.saving}>Discard</button>}
     <button className="button button-primary ed-save" disabled={(!dirty&&!data?.manual)||editor.saving||!data?.canEdit||derived!.problems.length>0} onClick={()=>void editor.actions.save()} title={data?.manual?'Make a draft from your own cut of the recordings (no narration)':'Make a new draft from this edit; the current draft stays in Versions'}>{editor.saving?'Saving…':data?.manual?'Save my draft':'Save as new draft'}</button>
    </div>
    {editor.error&&<p className="error-text">{editor.error}</p>}
    <Timeline glow={show.glow} reveal={reveal} rendering={rendering} segments={current!.segments} sources={editor.sources.timeline} effects={derived!.effects} voice={derived!.voice} music={derived!.music} durationUs={derived!.endUs} pps={pps} clock={clock} selection={sel} marks={editor.marks} problemIds={derived!.problems.map(p=>p.id)} layers={current!.layers} activeLayer={editor.activeLayer} canEdit={!!data?.canEdit}
     layerActions={{add:editor.actions.addLayer,rename:editor.actions.renameLayer,move:editor.actions.moveLayer,pick:id=>editor.setActiveLayer(id),assign:(fx,l)=>{setMode('live');editor.actions.setEffectLayer(fx,l);},
      remove:(id,count)=>{if(count===0||window.confirm(`Delete this layer and its ${count} effect${count===1?'':'s'}?`))editor.actions.deleteLayer(id);}}}
     onSeek={us=>{if(!live&&dirty)setMode('live');seek(us);}} onBinDrop={place} onSelect={s=>{editor.setSelection(s);if(s)onInspect();}} onSegments={(next,final)=>{setMode('live');editor.change(next,final);}} onEffectTime={(id,startUs,endUs,final)=>{setMode('live');editor.actions.updateEffect(id,{startUs,endUs},final);}} onVoiceMove={(id,startUs,final)=>{setMode('live');editor.actions.moveVoice(id,startUs,final);}} onMusicTime={(id,startUs,endUs,final)=>{setMode('live');editor.actions.updateMusic(id,{startUs,endUs},final);}}/>
   </>:<div className="ed-timeline-empty">{notice}</div>}
  </section>
  </div>
 </main>;
}

/** Inspector: the selected clip or effect, or the editing keys. */
export function Inspector({editor}:{editor:Editor}){
 const {current,derived,selection:sel,data}=editor;
 if(!current||!derived)return <p className="field-hint">Open a draft to edit it. Select a clip or an effect on the timeline to see it here.</p>;
 if(sel?.kind==='clip'){const s=current.segments[sel.index];if(!s)return null;const src=data?.sources.find(x=>x.id===s.assetId),at=starts(current.segments)[sel.index];
  return <div className="ed-inspect"><h3>Clip {sel.index+1}</h3>
   <dl><dt>Recording</dt><dd>{src?.name??'—'}</dd><dt>From the recording</dt><dd>{timecode(s.inUs)} – {timecode(s.holdUs!=null?s.inUs:s.outUs)}</dd><dt>In the video</dt><dd>{timecode(at)} – {timecode(at+segmentDuration(s))} ({(segmentDuration(s)/1e6).toFixed(1)} s)</dd></dl>
   <label className="simple-field">Transition in<select value={s.enter??''} disabled={!data?.canEdit||sel.index===0} onChange={e=>editor.actions.setEnter(sel.index,(e.target.value||null) as 'FADE'|'DIP'|'SLIDE'|'WIPE'|'IRIS'|'WHIP'|'ZOOM'|'BLUR'|null)}><option value="">Cut (none)</option><option value="FADE">Cross dissolve</option><option value="DIP">Dip through dark (new chapter)</option><option value="SLIDE">Push (slide over)</option><option value="WIPE">Wipe</option><option value="IRIS">Iris open (reveal)</option><option value="WHIP">Whip pan</option><option value="ZOOM">Push in</option><option value="BLUR">Focus pull</option></select></label>
   {s.enter&&<label className="simple-field">Transition length · {((s.enterMs??0)/1000||'standard').toString()}{s.enterMs?' s':''}<input type="range" min={100} max={3000} step={50} value={s.enterMs??550} disabled={!data?.canEdit} onChange={e=>editor.actions.setEnter(sel.index,s.enter!,Number(e.target.value))}/></label>}
   {s.holdUs==null?<label className="simple-field">Speed<select value={s.rate} disabled={!data?.canEdit} onChange={e=>editor.actions.setSpeed(sel.index,Number(e.target.value))}>{RATES.map(r=><option key={r} value={r}>{r}×{r<1?' (slower)':r>1?' (faster)':''}</option>)}</select></label>:<p className="field-hint">A held still frame.</p>}
   <button className="button button-secondary" disabled={!data?.canEdit||current.segments.length<2} onClick={editor.actions.deleteSelection}>Delete clip</button>
   <p className="field-hint">Drag a clip's edge on the timeline to trim it. Effects and narration move with their footage.</p>
  </div>;}
 if(sel?.kind==='effect'){const e=derived.effects.find(x=>x.id===sel.id);if(!e)return null;const can=!!data?.canEdit,editable=can&&!!e.editable,len=e.endUs-e.startUs;
  const set=(patch:Parameters<typeof editor.actions.updateEffect>[1],final=true)=>editor.actions.updateEffect(e.id,patch,final);
  const time=(k:'startUs'|'endUs',us:number)=>{const s0=k==='startUs'?Math.max(0,Math.min(us,e.endUs-200_000)):e.startUs,e0=k==='endUs'?Math.min(derived.endUs,Math.max(us,e.startUs+200_000)):e.endUs;set({startUs:s0,endUs:e0});};
  const problem=derived.problems.find(p=>p.id===e.id)?.message??(e.text&&(e.owner||e.contentKind==='CREATIVE')?textProblem(e.text,e.op):null);
  return <div className="ed-inspect"><h3>{e.label}{e.owner?' · yours':''}</h3>{problem&&<p className="ed-note">⚠ {problem}</p>}
   <dl><dt>Starts</dt><dd>{timecode(e.startUs)} <button className="ed-link" disabled={!editable} onClick={()=>time('startUs',e.startUs-100_000)}>−0.1 s</button><button className="ed-link" disabled={!editable} onClick={()=>time('startUs',e.startUs+100_000)}>+0.1 s</button></dd>
    <dt>Ends</dt><dd>{timecode(e.endUs)} <button className="ed-link" disabled={!editable} onClick={()=>time('endUs',e.endUs-100_000)}>−0.1 s</button><button className="ed-link" disabled={!editable} onClick={()=>time('endUs',e.endUs+100_000)}>+0.1 s</button></dd>
    <dt>Length</dt><dd>{(len/1e6).toFixed(1)} s</dd></dl>
   {(e.contentKind==='CREATIVE'||(e.owner&&e.text!=null))&&<label className="simple-field">Text<input value={e.text??''} maxLength={180} disabled={!editable} onChange={ev=>set({text:ev.target.value},false)} onBlur={ev=>set({text:ev.target.value.trim()||'Text'})}/></label>}
   {e.contentKind==='FACT'&&<p className="field-hint">This text states a checked fact, so its words stay as they are. You can move it or remove it.</p>}
   {e.op==='visual.zoom'&&<label className="simple-field">Zoom strength · {(e.scale??1.6).toFixed(1)}×<input type="range" min={1.1} max={3} step={0.1} value={e.scale??1.6} disabled={!editable} onChange={ev=>set({scale:Number(ev.target.value)},false)} onPointerUp={ev=>set({scale:Number((ev.target as HTMLInputElement).value)})}/></label>}
   {e.op==='visual.dim_surroundings'&&<label className="simple-field">Darkness · {Math.round((e.opacity??.45)*100)} %<input type="range" min={0.1} max={0.85} step={0.05} value={e.opacity??0.45} disabled={!editable} onChange={ev=>set({opacity:Number(ev.target.value)},false)} onPointerUp={ev=>set({opacity:Number((ev.target as HTMLInputElement).value)})}/></label>}
   {e.color&&<fieldset className="chip-group"><legend>Colour</legend>{(['amber','blue','white','mint'] as const).map(c=><button type="button" key={c} className="chip" role="radio" aria-checked={e.color===c} disabled={!editable} onClick={()=>set({color:c})}>{c}</button>)}</fieldset>}
   <TuneEditor effect={e} editable={editable} set={(p,final)=>set(p as Parameters<typeof editor.actions.updateEffect>[1],final)}/>
   {e.rect&&<p className="field-hint">{editable?'Drag on the picture to draw the area; drag the box to move it or its corner to resize.':"Its area follows the Director's choice."}</p>}
   <button className="button button-secondary" disabled={!can} onClick={()=>editor.actions.removeEffect(e.id)}>Remove effect</button>
   <p className="field-hint">Drag the block on the timeline to move it, or its edges to change when it starts and ends. Effects follow their footage when you cut or trim.</p></div>;}
 if(sel?.kind==='voice'){const l=derived.voice.find(x=>x.id===sel.id);if(!l)return null;const can=!!data?.canEdit;
  return <div className="ed-inspect"><h3>Narration line</h3><p>“{l.text}”</p>
   <dl><dt>Plays</dt><dd>{timecode(l.startUs)} – {timecode(l.endUs)} ({((l.endUs-l.startUs)/1e6).toFixed(1)} s)</dd></dl>
   <div className="simple-actions"><button className="ed-link" disabled={!can} onClick={()=>editor.actions.moveVoice(l.id,l.startUs-250_000)}>Earlier 0.25 s</button><button className="ed-link" disabled={!can} onClick={()=>editor.actions.moveVoice(l.id,l.startUs+250_000)}>Later 0.25 s</button></div>
   <button className="button button-secondary" disabled={!can} onClick={editor.actions.deleteSelection}>Remove this line</button>
   <p className="field-hint">Drag the line on the Voice track to move it. The words stay exactly as the Director wrote them; to change them, ask in the AI panel.</p></div>;}
 if(sel?.kind==='music'){const m=derived.music.find(x=>x.id===sel.id);if(!m)return null;const can=!!data?.canEdit&&m.editable!==false,set=(p:Parameters<typeof editor.actions.updateMusic>[1],final=true)=>editor.actions.updateMusic(m.id,p,final);
  return <div className="ed-inspect"><h3>Music</h3>
   <dl><dt>Plays</dt><dd>{timecode(m.startUs)} – {timecode(m.endUs)}</dd></dl>
   {m.editable===false?<p className="field-hint">One music bed plays under the whole video; change it in Style.</p>:<>
    <label className="simple-field">Volume · {m.gainDb??-18} dB<input type="range" min={-30} max={0} step={1} value={m.gainDb??-18} disabled={!can} onChange={e=>set({gainDb:Number(e.target.value)},false)} onPointerUp={e=>set({gainDb:Number((e.target as HTMLInputElement).value)})}/></label>
    <label className="simple-field">Fade in · {((m.fadeInUs??500_000)/1e6).toFixed(1)} s<input type="range" min={0} max={5} step={0.1} value={(m.fadeInUs??500_000)/1e6} disabled={!can} onChange={e=>set({fadeInUs:Math.round(Number(e.target.value)*1e6)},false)} onPointerUp={e=>set({fadeInUs:Math.round(Number((e.target as HTMLInputElement).value)*1e6)})}/></label>
    <label className="simple-field">Fade out · {((m.fadeOutUs??800_000)/1e6).toFixed(1)} s<input type="range" min={0} max={5} step={0.1} value={(m.fadeOutUs??800_000)/1e6} disabled={!can} onChange={e=>set({fadeOutUs:Math.round(Number(e.target.value)*1e6)},false)} onPointerUp={e=>set({fadeOutUs:Math.round(Number((e.target as HTMLInputElement).value)*1e6)})}/></label>
    <button className="button button-secondary" disabled={!can} onClick={editor.actions.deleteSelection}>Remove this music</button>
    <p className="field-hint">Drag it on the Music track to move it, or its edges to trim it. Music still dips under the voice automatically.</p></>}</div>;}
 return <div className="ed-inspect"><h3>Editing keys</h3><dl className="ed-keys">
  <dt>Space</dt><dd>Play / pause</dd><dt>← →</dt><dd>One frame (Shift: one second)</dd><dt>J K L</dt><dd>Back 5 s · pause · play faster</dd>
  <dt>C</dt><dd>Cut at the playhead</dd><dt>I / O</dt><dd>Mark a range, then Delete removes it</dd><dt>Delete</dt><dd>Remove the selected clip, effect, line or music</dd><dt>Layers</dt><dd>+ Layer adds one · click a layer to add effects to it · drag an effect up or down to move it · ✕ deletes a layer with its effects</dd><dt>Ctrl+Z / Ctrl+Y</dt><dd>Undo / redo</dd></dl>
  <p className="field-hint">Select a clip or an effect on the timeline to change it.</p></div>;
}
