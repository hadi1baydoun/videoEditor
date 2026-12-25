import {memo,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {starts,segmentDuration,totalDuration,trimEdge,type EditSegment} from '../../../packages/editor/timeline';
import {timecode,useClock,type Clock} from './Viewer';
import type {LiveEffect} from './LiveScreen';
import {BIN_MIME,type BinItem} from './MediaBin';
import type {Glow} from './Show';

export interface StripInfo {url:string;intervalUs:number;cols:number;rows:number;count:number;thumbWidth:number;thumbHeight:number}
export interface TimelineSource {name:string;durationUs:number;strip:StripInfo|null}
export interface Lane {id:string;startUs:number;endUs:number;text?:string|null;audioUrl?:string|null;sourceOffsetUs?:number;gainDb?:number;fadeInUs?:number;fadeOutUs?:number;editable?:boolean}
export type Selection={kind:'clip';index:number}|{kind:'effect';id:string}|{kind:'voice';id:string}|{kind:'music';id:string}|null;
const CLIP_H=54,HEAD=118;
export interface LayerRow {id:string;name:string}
/** What a drag shows until the pointer is released: trimmed clips (later items shifted along) or one item's new time. */
type Drag={kind:'clip';segments:EditSegment[];fromUs:number;shiftUs:number}|{kind:'item';key:string;s:number;e:number}|null;
export interface LayerActions {add:()=>void;remove:(id:string,count:number)=>void;rename:(id:string,name:string)=>void;move:(id:string,dir:-1|1)=>void;pick:(id:string)=>void;assign:(effectId:string,layerId:string)=>void}

/**
 * Timeline (ADR-031): Video (clips with thumbnails from the editing strip), Effects, Voice and Music lanes. DOM only, no
 * per-frame work: the playhead is the only part that moves while playing. Drag a clip edge to trim; click to select.
 */
export const Timeline=memo(function Timeline({glow=null,reveal=false,rendering=false,segments,sources,effects,voice,music,durationUs,pps,clock,selection,marks,onSeek,onSelect,onSegments,onEffectTime,onVoiceMove,onMusicTime,problemIds=[],layers,activeLayer,layerActions,canEdit=true,onBinDrop}:{glow?:Glow|null;reveal?:boolean;rendering?:boolean;segments:EditSegment[];sources:Record<string,TimelineSource>;effects:LiveEffect[];voice:Lane[];music:Lane[];durationUs:number;pps:number;clock:Clock;selection:Selection;marks:{inUs:number|null;outUs:number|null};onSeek:(us:number)=>void;onSelect:(s:Selection)=>void;onSegments:(next:EditSegment[],commit:boolean)=>void;onEffectTime:(id:string,startUs:number,endUs:number,commit:boolean)=>void;onVoiceMove:(id:string,startUs:number,commit:boolean)=>void;onMusicTime:(id:string,startUs:number,endUs:number,commit:boolean)=>void;problemIds?:string[];layers:LayerRow[];activeLayer:string|null;layerActions:LayerActions;canEdit?:boolean;onBinDrop?:(item:BinItem,atUs:number,layerId:string|null)=>void}){
 const scroller=useRef<HTMLDivElement>(null),[drag,setDrag]=useState<Drag>(null),gesture=useRef<((ok:boolean)=>void)|null>(null);
 // A drag is drawn here at most once a frame and reaches the editor once, on release (one undo step, no per-move re-layout).
 const segs=drag?.kind==='clip'?drag.segments:segments,at=starts(segs),width=Math.max(400,Math.ceil(Math.max(durationUs,drag?.kind==='clip'?totalDuration(segs):0)/1e6*pps)+80);
 const x=(us:number)=>us/1e6*pps;
 const shift=(us:number)=>drag?.kind==='clip'&&us>=drag.fromUs?Math.max(drag.fromUs,us+drag.shiftUs):us;
 const span=(key:string,s:number,e:number)=>drag?.kind==='item'&&drag.key===key?{s:drag.s,e:drag.e}:{s:shift(s),e:shift(e)};
 /** The part the AI is changing is brought into view. */
 useEffect(()=>{const el=scroller.current;if(!glow||!el)return;const left=HEAD+glow.startUs/1e6*pps,right=HEAD+glow.endUs/1e6*pps;if(left<el.scrollLeft+HEAD||right>el.scrollLeft+el.clientWidth)el.scrollTo({left:Math.max(0,left-HEAD-el.clientWidth*0.2),behavior:'smooth'});},[glow,pps]);
 /** Zoom keeps the playhead where it is on screen (or the middle of the view when the playhead is out of sight). */
 const zoomFrom=useRef(pps);
 useLayoutEffect(()=>{const el=scroller.current,prev=zoomFrom.current;zoomFrom.current=pps;if(!el||prev===pps)return;
  const t=clock.get(),px=HEAD+t/1e6*prev-el.scrollLeft,seen=px>=HEAD&&px<=el.clientWidth,screen=seen?px:HEAD+(el.clientWidth-HEAD)/2,us=seen?t:(el.scrollLeft+screen-HEAD)/prev*1e6;
  el.scrollLeft=Math.max(0,HEAD+us/1e6*pps-screen);},[pps,clock]);
 useEffect(()=>()=>gesture.current?.(false),[]);
 /** During a reveal, items appear left to right. */
 const delay=(us:number)=>reveal?{animationDelay:`${Math.min(2.4,us/Math.max(1,durationUs)*2.4).toFixed(2)}s`}:undefined;
 const toUs=(clientX:number)=>{const el=scroller.current;if(!el)return 0;const r=el.getBoundingClientRect();return Math.max(0,Math.min(durationUs,Math.round((clientX-r.left+el.scrollLeft-HEAD)/pps*1e6)));};
 /** One pointer gesture: captured (it keeps going outside the element), moves handled once a frame, ended once. */
 const track=(e:React.PointerEvent,move:(m:PointerEvent)=>void,end:(ok:boolean)=>void)=>{
  gesture.current?.(false);const target=e.currentTarget as HTMLElement,id=e.pointerId;try{target.setPointerCapture(id);}catch{/* the pointer is already gone */}
  let frame=0,pending:PointerEvent|null=null,done=false;
  const flush=()=>{frame=0;const m=pending;pending=null;if(m)move(m);};
  const onMove=(m:PointerEvent)=>{if(m.pointerId!==id)return;pending=m;if(!frame)frame=requestAnimationFrame(flush);};
  const stop=(ok:boolean)=>{if(done)return;done=true;cancelAnimationFrame(frame);if(ok)flush();target.removeEventListener('pointermove',onMove);target.removeEventListener('pointerup',up);target.removeEventListener('pointercancel',cancel);target.removeEventListener('lostpointercapture',up);if(gesture.current===stop)gesture.current=null;end(ok);};
  const up=(m:PointerEvent)=>{if(m.pointerId===id)stop(true);},cancel=(m:PointerEvent)=>{if(m.pointerId===id)stop(false);};
  target.addEventListener('pointermove',onMove);target.addEventListener('pointerup',up);target.addEventListener('pointercancel',cancel);target.addEventListener('lostpointercapture',up);gesture.current=stop;
 };
 const scrub=(e:React.PointerEvent)=>{if(e.button!==0)return;onSeek(toUs(e.clientX));track(e,m=>onSeek(toUs(m.clientX)),()=>{});};
 const trim=(e:React.PointerEvent,index:number,edge:'in'|'out')=>{
  e.stopPropagation();if(e.button!==0)return;const from=e.clientX,base=segments,limit=sources[segments[index].assetId]?.durationUs??Number.MAX_SAFE_INTEGER,total=totalDuration(base),begin=starts(base)[index],fromUs=edge==='in'?begin:begin+segmentDuration(base[index]),was=JSON.stringify(base[index]);let last=base;
  track(e,m=>{last=trimEdge(base,index,edge,Math.round((m.clientX-from)/pps*1e6),limit);setDrag({kind:'clip',segments:last,fromUs,shiftUs:totalDuration(last)-total});},
   ok=>{setDrag(null);if(ok&&last!==base&&JSON.stringify(last[index])!==was)onSegments(last,true);});
 };
 const clearDrop=()=>document.querySelectorAll('.ed-layer-drop').forEach(n=>n.classList.remove('ed-layer-drop'));
 /** Effect block: drag the body to move it, an edge to change its start or end; a click selects it and seeks. */
 const dragEffect=(e:React.PointerEvent,fx:LiveEffect)=>{
  e.stopPropagation();if(e.button!==0)return;onSelect({kind:'effect',id:fx.id});const target=e.currentTarget as HTMLElement,r=target.getBoundingClientRect(),from=e.clientX,edge=e.clientX-r.left<7?'start':r.right-e.clientX<7?'end':'move';
  if(!fx.editable&&edge!=='move'){onSeek(fx.startUs);return;}
  let moved=false,last={s:fx.startUs,e:fx.endUs},overLayer:string|null=null;const len=fx.endUs-fx.startUs;
  const layerAt=(m:PointerEvent)=>(document.elementsFromPoint(m.clientX,m.clientY).find(el=>(el as HTMLElement).dataset?.layer) as HTMLElement|undefined)?.dataset.layer??null;
  track(e,m=>{if(edge==='move'){const l=layerAt(m);if(l!==overLayer){overLayer=l;clearDrop();if(l&&l!==fx.layer)document.querySelector(`[data-layer="${l}"]`)?.classList.add('ed-layer-drop');}}const d=Math.round((m.clientX-from)/pps*1e6);if(!moved&&Math.abs(m.clientX-from)<3&&!(overLayer&&overLayer!==fx.layer))return;moved=true;
   last=edge==='move'?{s:Math.max(0,Math.min(durationUs-len,fx.startUs+d)),e:0}:edge==='start'?{s:Math.max(0,Math.min(fx.endUs-200_000,fx.startUs+d)),e:fx.endUs}:{s:fx.startUs,e:Math.min(durationUs,Math.max(fx.startUs+200_000,fx.endUs+d))};
   if(edge==='move')last.e=last.s+len;setDrag({kind:'item',key:`fx:${fx.id}`,s:last.s,e:last.e});},
   ok=>{setDrag(null);clearDrop();if(!ok)return;if(overLayer&&overLayer!==fx.layer)layerActions.assign(fx.id,overLayer);if(moved&&(last.s!==fx.startUs||last.e!==fx.endUs))onEffectTime(fx.id,last.s,last.e,true);else if(!moved)onSeek(fx.startUs);});
 };
 /** Narration line: drag to move (its length is the spoken length). Music cue: drag to move, edges to trim. */
 const dragLane=(e:React.PointerEvent,lane:Lane,kind:'voice'|'music')=>{
  e.stopPropagation();if(e.button!==0)return;onSelect({kind,id:lane.id});const target=e.currentTarget as HTMLElement,r=target.getBoundingClientRect(),from=e.clientX;
  const edge=kind==='music'&&lane.editable!==false?(e.clientX-r.left<7?'start':r.right-e.clientX<7?'end':'move'):'move';
  if(kind==='music'&&lane.editable===false){onSeek(lane.startUs);return;}
  let moved=false,last={s:lane.startUs,e:lane.endUs};const len=lane.endUs-lane.startUs;
  track(e,m=>{if(!moved&&Math.abs(m.clientX-from)<3)return;moved=true;const d=Math.round((m.clientX-from)/pps*1e6);
   last=edge==='move'?{s:Math.max(0,Math.min(durationUs-len,lane.startUs+d)),e:0}:edge==='start'?{s:Math.max(0,Math.min(lane.endUs-500_000,lane.startUs+d)),e:lane.endUs}:{s:lane.startUs,e:Math.min(durationUs,Math.max(lane.startUs+500_000,lane.endUs+d))};
   if(edge==='move')last.e=last.s+len;setDrag({kind:'item',key:`${kind}:${lane.id}`,s:last.s,e:last.e});},
   ok=>{setDrag(null);if(!ok)return;if(!moved){onSeek(lane.startUs);return;}if(last.s===lane.startUs&&last.e===lane.endUs)return;if(kind==='voice')onVoiceMove(lane.id,last.s,true);else onMusicTime(lane.id,last.s,last.e,true);});
 };
 /** Drop target for the media box: the time under the pointer, and the layer when dropped on one. */
 const dropProps=(layerId:string|null)=>({onDragOver:(e:React.DragEvent)=>{if(e.dataTransfer.types.includes(BIN_MIME)){e.preventDefault();e.dataTransfer.dropEffect='copy';(e.currentTarget as HTMLElement).classList.add('ed-layer-drop');}},
  onDragLeave:(e:React.DragEvent)=>(e.currentTarget as HTMLElement).classList.remove('ed-layer-drop'),
  onDrop:(e:React.DragEvent)=>{(e.currentTarget as HTMLElement).classList.remove('ed-layer-drop');const raw=e.dataTransfer.getData(BIN_MIME);if(!raw||!onBinDrop)return;e.preventDefault();try{onBinDrop(JSON.parse(raw) as BinItem,toUs(e.clientX),layerId);}catch{/* not a media-box item */}}});
 const ticks=useMemo(()=>{const step=pps>=120?1:pps>=40?5:pps>=15?10:30,out:number[]=[];for(let s=0;s<=durationUs/1e6+step;s+=step)out.push(s);return {step,out};},[pps,durationUs]);
 /** Inside one layer, overlapping effects share the row in two half-height lines. */
 const effectRows=useMemo(()=>{const rows=new Map<string,number[]>();return effects.map(e=>{const key=e.layer??'',list=rows.get(key)??[];rows.set(key,list);let r=list.findIndex(end=>end<=e.startUs);if(r<0){r=list.length;list.push(0);}list[r]=e.endUs;return {e,row:r%2};});},[effects]);
 return <div className="ed-tl" ref={scroller} onWheel={e=>{if(!e.ctrlKey&&scroller.current&&Math.abs(e.deltaY)>Math.abs(e.deltaX)){scroller.current.scrollLeft+=e.deltaY;}}}>
  <div className={`ed-tl-inner${reveal?' ed-tl-reveal':''}${rendering?' ed-tl-rendering':''}${drag?' ed-tl-dragging':''}`} style={{width:width+HEAD}}>
   {glow&&<span key={`${glow.kind}${glow.startUs}`} className={`ed-tl-glow ed-glow-${glow.kind}`} style={{left:HEAD+x(glow.startUs),width:Math.max(4,x(glow.endUs-glow.startUs))}} aria-hidden/>}
   <div className="ed-tl-ruler" onPointerDown={scrub}><span className="ed-tl-head"/>
    {ticks.out.map(s=><span key={s} className="ed-tl-tick" style={{left:HEAD+x(s*1e6)}}>{timecode(s*1e6).slice(0,5)}</span>)}
    {marks.inUs!=null&&<span className="ed-tl-mark" style={{left:HEAD+x(marks.inUs)}} title="In (I)">I</span>}
    {marks.outUs!=null&&<span className="ed-tl-mark" style={{left:HEAD+x(marks.outUs)}} title="Out (O)">O</span>}
    {marks.inUs!=null&&marks.outUs!=null&&marks.outUs>marks.inUs&&<span className="ed-tl-range" style={{left:HEAD+x(marks.inUs),width:x(marks.outUs-marks.inUs)}}/>}
   </div>
   <div className="ed-tl-track ed-tl-video" {...dropProps(null)}><span className="ed-tl-label">Video</span>
    {segs.map((s,i)=>{const w=Math.max(4,x(segmentDuration(s))),src=sources[s.assetId],on=selection?.kind==='clip'&&selection.index===i;
     return <div key={`${i}:${s.assetId}`} className={`ed-clip${on?' ed-clip-on':''}${s.holdUs!=null?' ed-clip-hold':''}`} style={{left:HEAD+x(at[i]),width:w,...delay(at[i])}} onPointerDown={e=>{onSelect({kind:'clip',index:i});onSeek(toUs(e.clientX));}} title={`${src?.name??'Recording'} · ${timecode(s.inUs)}–${timecode(s.outUs)}${s.rate!==1?` · ${s.rate}×`:''}${s.holdUs!=null?' · held frame':''}`}>
      <Thumbs seg={s} width={w} pps={pps} strip={src?.strip??null}/>
      {(s.rate!==1||s.holdUs!=null)&&<span className="ed-clip-badge">{s.holdUs!=null?'Hold':`${s.rate}×`}</span>}
      <span className="ed-clip-edge ed-clip-in" onPointerDown={e=>trim(e,i,'in')} aria-label="Trim start"/>
      <span className="ed-clip-edge ed-clip-out" onPointerDown={e=>trim(e,i,'out')} aria-label="Trim end"/>
     </div>;})}
   </div>
   {layers.map((layer,li)=>{const items=effectRows.filter(({e})=>e.layer===layer.id);return <div key={layer.id} className={`ed-tl-track ed-tl-fx${activeLayer===layer.id?' ed-layer-on':''}`} data-layer={layer.id} {...dropProps(layer.id)}>
    <span className="ed-tl-label ed-layer-head" onClick={()=>layerActions.pick(layer.id)} title="Click to add new effects to this layer · double-click to rename">
     <span className="ed-layer-name" onDoubleClick={()=>{if(!canEdit)return;const name=window.prompt('Layer name',layer.name);if(name)layerActions.rename(layer.id,name);}}>{layer.name}</span>
     {canEdit&&<span className="ed-layer-tools"><button aria-label="Move layer up" disabled={li===0} onClick={ev=>{ev.stopPropagation();layerActions.move(layer.id,-1);}}>▲</button><button aria-label="Move layer down" disabled={li===layers.length-1} onClick={ev=>{ev.stopPropagation();layerActions.move(layer.id,1);}}>▼</button><button aria-label="Delete layer" onClick={ev=>{ev.stopPropagation();layerActions.remove(layer.id,items.length);}}>✕</button></span>}
    </span>
    {items.map(({e,row})=>{const t=span(`fx:${e.id}`,e.startUs,e.endUs);return <button key={e.id} className={`ed-block ed-block-fx${e.owner?' ed-block-owner':''}${problemIds.includes(e.id)?' ed-block-bad':''}${selection?.kind==='effect'&&selection.id===e.id?' ed-block-on':''}`} style={{left:HEAD+x(t.s),width:Math.max(6,x(t.e-t.s)),top:3+row*17,...delay(e.startUs)}} onPointerDown={ev=>dragEffect(ev,e)} title={`${e.label}${e.text?`: ${e.text}`:''} · ${timecode(e.startUs)}–${timecode(e.endUs)}`}>{e.text?`${e.label}: ${e.text}`:e.label}</button>;})}
   </div>;})}
   {canEdit&&<div className="ed-tl-track ed-tl-addlayer"><button className="ed-tl-label ed-addlayer" onClick={layerActions.add}>+ Layer</button></div>}
   <div className="ed-tl-track ed-tl-voice"><span className="ed-tl-label">Voice</span>
    {voice.map(l=>{const t=span(`voice:${l.id}`,l.startUs,l.endUs);return <span key={l.id} className={`ed-block ed-block-voice${selection?.kind==='voice'&&selection.id===l.id?' ed-block-on':''}`} style={{left:HEAD+x(t.s),width:Math.max(6,x(t.e-t.s)),...delay(l.startUs)}} title={l.text??''} onPointerDown={e=>dragLane(e,l,'voice')}>{l.text}</span>;})}
   </div>
   <div className="ed-tl-track ed-tl-music" {...dropProps(null)}><span className="ed-tl-label">Music</span>
    {music.map(l=>{const t=span(`music:${l.id}`,l.startUs,l.endUs);return <span key={l.id} className={`ed-block ed-block-music${selection?.kind==='music'&&selection.id===l.id?' ed-block-on':''}`} style={{left:HEAD+x(t.s),width:Math.max(6,x(t.e-t.s)),opacity:l.gainDb!=null?Math.max(.35,1+l.gainDb/40):1,...delay(l.startUs)}} title={l.editable===false?'Music bed for the whole video':`Music · ${l.gainDb??''} dB`} onPointerDown={e=>dragLane(e,l,'music')}>{l.text&&<span className="ed-music-name">{l.text}</span>}</span>;})}
   </div>
   <Playhead clock={clock} pps={pps}/>
  </div>
 </div>;
});

function Playhead({clock,pps}:{clock:Clock;pps:number}){const t=useClock(clock);return <span className="ed-playhead" style={{transform:`translateX(${HEAD+t/1e6*pps}px)`}} aria-hidden/>;}

/** Thumbnails for one clip from its recording's strip (one image, background positions only). */
const Thumbs=memo(function Thumbs({seg,width,pps,strip}:{seg:EditSegment;width:number;pps:number;strip:StripInfo|null}){
 if(!strip)return <span className="ed-clip-plain"/>;
 const tw=Math.round(strip.thumbWidth*CLIP_H/strip.thumbHeight),n=Math.min(80,Math.max(1,Math.ceil(width/tw))),scale=CLIP_H/strip.thumbHeight;
 const items=[];for(let k=0;k<n;k++){const outOffsetUs=(k*tw+tw/2)/pps*1e6,src=seg.holdUs!=null?seg.inUs:seg.inUs+outOffsetUs*seg.rate,idx=Math.max(0,Math.min(strip.count-1,Math.floor(src/strip.intervalUs))),col=idx%strip.cols,row=Math.floor(idx/strip.cols);
  items.push(<span key={k} className="ed-thumb" style={{left:k*tw,width:tw,backgroundImage:`url(${strip.url})`,backgroundSize:`${strip.cols*strip.thumbWidth*scale}px ${strip.rows*strip.thumbHeight*scale}px`,backgroundPosition:`-${col*strip.thumbWidth*scale}px -${row*strip.thumbHeight*scale}px`}}/>);}
 return <>{items}</>;
});
