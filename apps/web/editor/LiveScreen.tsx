import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {locate,starts,segmentDuration,totalDuration,type EditSegment} from '../../../packages/editor/timeline';
import type {Clock,Player} from './Viewer';

export interface LiveSource {url:string|null;width:number;height:number;content?:Box|null}
export interface Box {x:number;y:number;w:number;h:number}
export interface LiveEffect {id:string;op:string;label:string;text:string|null;startUs:number;endUs:number;rect:Box|null;scale:number|null;color:string|null;fromScale?:number|null;opacity?:number|null;assetId?:string|null;contentKind?:string|null;editable?:boolean;owner?:boolean;layer?:string;look?:string|null;place?:{x:number;y:number}|null;
 /** Adjustable settings (packages/timeline/schemas.ts tuneSchema); a sound effect's sound and loudness; an arrow's direction. */
 tune?:Tune|null;sound?:string|null;gainDb?:number|null;direction?:string|null}
export interface Tune {easeInMs?:number;easeOutMs?:number;easing?:string;hold?:boolean;shape?:string;thickness?:number;dim?:number;glow?:number;pulse?:boolean;padding?:number;size?:number;color?:string;textColor?:string;background?:string;weight?:number;align?:string;enter?:string;exit?:string;animMs?:number;wordByWord?:boolean;radius?:number;opacity?:number;amount?:number}
/** The renderer's zoom curve (packages/renderer/visual-state.ts zoomScaleAt) on microseconds: in over ≤0.9 s, hold, back over ≤0.8 s. */
const easeInOut=(p:number)=>p<0.5?4*p*p*p:1-Math.pow(-2*p+2,3)/2,lerp=(a:number,b:number,p:number)=>a+(b-a)*p;
/** The renderer's curves (visual-state.ts easeBy) and its adjustable zoom timing (tune easeInMs/easeOutMs/easing/hold). */
const bez=(a:number,b:number,s:number)=>3*a*s*(1-s)**2+3*b*s*s*(1-s)+s**3,decelerate=(t:number)=>{let s=t;for(let i=0;i<8;i++){const x=bez(0.22,0.36,s)-t,d=3*0.22*(1-s)**2+6*(0.36-0.22)*s*(1-s)+3*(1-0.36)*s*s;if(Math.abs(x)<1e-5||Math.abs(d)<1e-6)break;s=Math.max(0,Math.min(1,s-x/d));}return bez(1,1,s);};
const easeBy=(name:string|undefined,p:number)=>{const t=Math.max(0,Math.min(1,p));if(name==='LINEAR')return t;if(name==='DECELERATE')return decelerate(t);if(name==='GENTLE')return 0.5-Math.cos(Math.PI*t)/2;if(name==='SNAPPY')return t<0.5?16*t**5:1-Math.pow(-2*t+2,5)/2;if(name==='BOUNCE'){const c=1.70158*1.525;return t<0.5?(Math.pow(2*t,2)*((c+1)*2*t-c))/2:(Math.pow(2*t-2,2)*((c+1)*(t*2-2)+c)+2)/2;}return easeInOut(t);};
function zoomScaleAt(from:number,to:number,t:number,start:number,end:number,tune:Tune={}){const length=Math.max(1,end-start),local=t-start,inUs=Math.max(1,Math.min(length*(tune.easeInMs!=null?0.95:0.3),(tune.easeInMs??900)*1000)),outUs=tune.hold?0:Math.max(1,Math.min(length*(tune.easeOutMs!=null?0.95:0.25),(tune.easeOutMs??800)*1000,length-inUs));if(local<inUs)return lerp(from,to,easeBy(tune.easing,local/inUs));if(outUs>0&&local>=length-outUs)return lerp(to,from,easeBy(tune.easing,(local-(length-outUs))/outUs));return to;}
/** How an effect's adjustable settings look in the live preview (close to the render). */
const boxLook=(e:LiveEffect):CSSProperties=>{const t=e.tune??{};return {...(t.color?{borderColor:t.color,['--fx' as string]:t.color}:{}),...(t.thickness?{borderWidth:t.thickness}:{}),...(t.shape==='BOX'?{borderRadius:0}:t.shape==='PILL'?{borderRadius:999}:t.shape==='RING'?{borderRadius:'50%'}:t.shape==='UNDERLINE'?{borderTopColor:'transparent',borderLeftColor:'transparent',borderRightColor:'transparent',borderRadius:0}:{}),...(t.opacity!=null?{opacity:t.opacity}:{}),...(t.pulse?{animation:'ed-pulse 1s ease-in-out infinite'}:{})};};
const textLook=(e:LiveEffect):CSSProperties=>{const t=e.tune??{};return {...(t.size&&t.size!==1?{scale:String(t.size)}:{}),...(t.textColor?{color:t.textColor}:{}),...(t.background?{background:t.background,backdropFilter:'none'}:{}),...(t.weight?{fontWeight:t.weight}:{}),...(t.align?{textAlign:t.align.toLowerCase() as 'left'|'center'|'right'}:{}),...(t.radius!=null?{borderRadius:t.radius}:{}),...(t.opacity!=null?{opacity:t.opacity}:{}),...(t.color?{['--key' as string]:t.color}:{})};};

/**
 * Live edit preview (ADR-031): plays the timeline straight from the light editing copies — no render. Two <video>
 * elements take turns so a cut switches without a visible seek; a continuous cut stays on the same element. Zoom is a
 * GPU transform; highlights and text are drawn on top. Narration, music and the recording's own sound play as in the render.
 */
export function LiveScreen({segments,sources,effects,voice=[],music=[],recordingSound='OFF',clock,onPlayer,onPlaying,editing,onRect,onPick,onPlace,onText,onRemove,onDone}:{segments:EditSegment[];sources:Record<string,LiveSource>;effects:LiveEffect[];voice?:{id:string;startUs:number;endUs:number;audioUrl?:string|null}[];music?:{id:string;startUs:number;endUs:number;audioUrl?:string|null;gainDb?:number;fadeInUs?:number;fadeOutUs?:number;sourceOffsetUs?:number}[];recordingSound?:'OFF'|'UNDER_NARRATION'|'FULL';clock:Clock;onPlayer:(p:Player|null)=>void;onPlaying:(v:boolean)=>void;editing?:LiveEffect|null;onRect?:(id:string,rect:Box,final:boolean)=>void;onPick?:(id:string)=>void;onPlace?:(id:string,place:{x:number;y:number},final:boolean)=>void;onText?:(id:string,text:string)=>void;onRemove?:(id:string)=>void;onDone?:()=>void}){
 const videos=[useRef<HTMLVideoElement>(null),useRef<HTMLVideoElement>(null)],zoomRef=useRef<HTMLDivElement>(null),voiceRef=useRef<HTMLAudioElement>(null);
 const st=useRef({active:0,index:0,playing:false,raf:0,holdFrom:0,holdOffset:0,userRate:1,segments,effects,voice,music,line:'',players:new Map<string,HTMLAudioElement>(),editing:null as string|null,recordingSound}).current;
 st.recordingSound=recordingSound;st.segments=segments;st.effects=effects;st.voice=voice;st.music=music;st.editing=editing?.rect?editing.id:null;
 const [shown,setShown]=useState<LiveEffect[]>([]),[aspect,setAspect]=useState(16/9),[active,setActive]=useState(0),[crop,setCrop]=useState<Box>(FULL);
 /** The recording's content area fills the stage; the browser bar and taskbar fall outside it, as in the render. */
 const frameBox={left:`${-crop.x/crop.w*100}%`,top:`${-crop.y/crop.h*100}%`,width:`${100/crop.w}%`,height:`${100/crop.h}%`};
 const shownKey=useRef(''),stage=useRef<HTMLDivElement>(null),[typing,setTyping]=useState<string|null>(null);
 /** Correct the AI on the picture — a click picks a text, a drag moves it, a double-click rewrites it. */
 const grab=(ev:React.PointerEvent<HTMLDivElement>,e:LiveEffect)=>{if(!onPick||!e.editable||typing===e.id||ev.button!==0)return;ev.stopPropagation();const was=editing?.id===e.id,typeable=!!onText&&e.contentKind!=='FACT';onPick(e.id);if(!onPlace){if(was&&typeable)setTyping(e.id);return;}
  const box=stage.current!.getBoundingClientRect(),el=ev.currentTarget.getBoundingClientRect(),x0=(el.left-box.left)/box.width,y0=(el.top-box.top)/box.height,w=el.width/box.width,h=el.height/box.height,px=ev.clientX,py=ev.clientY,target=ev.currentTarget;let moved=false,last={x:x0,y:y0},raf=0;
  target.setPointerCapture(ev.pointerId);
  const move=(m:PointerEvent)=>{if(!moved&&Math.hypot(m.clientX-px,m.clientY-py)<4)return;moved=true;last={x:Math.max(0,Math.min(1-w,x0+(m.clientX-px)/box.width)),y:Math.max(0,Math.min(1-h,y0+(m.clientY-py)/box.height))};cancelAnimationFrame(raf);raf=requestAnimationFrame(()=>onPlace(e.id,last,false));};
  const up=()=>{cancelAnimationFrame(raf);target.removeEventListener('pointermove',move);target.removeEventListener('pointerup',up);target.removeEventListener('pointercancel',up);if(moved)onPlace(e.id,last,true);else if(was&&typeable)setTyping(e.id);};
  target.addEventListener('pointermove',move);target.addEventListener('pointerup',up);target.addEventListener('pointercancel',up);};

 useEffect(()=>{
  const el=(k:number)=>videos[k].current!;
  const segAt=(i:number)=>st.segments[i];
  const startOf=(i:number)=>starts(st.segments)[i]??0;
  const load=(v:HTMLVideoElement,seg:EditSegment,atUs:number)=>{const url=sources[seg.assetId]?.url;if(!url)return;if(v.dataset.src!==url){v.dataset.src=url;v.src=url;}v.currentTime=atUs/1e6;};
  const preloadNext=()=>{const next=segAt(st.index+1),cur=segAt(st.index);if(!next)return;if(cur&&continuous(cur,next))return;load(el(1-st.active),next,next.inUs);};
  const outTime=()=>{const seg=segAt(st.index);if(!seg)return 0;const at=startOf(st.index);if(seg.holdUs!=null)return at+Math.min(seg.holdUs,st.holdOffset+(st.playing?(performance.now()-st.holdFrom)*1000*st.userRate:0));return at+Math.max(0,Math.round((el(st.active).currentTime*1e6-seg.inUs)/seg.rate));};
  /** Narration: the line under the playhead plays from its own voice file at its new place (recording sound is lowered under it). */
  const speak=(t:number)=>{
   const a=voiceRef.current;if(!a)return;const line=st.playing?st.voice.find(l=>l.audioUrl&&t>=l.startUs&&t<l.endUs):undefined;
   if(!line){if(st.line){st.line='';a.pause();}return;}
   if(st.line!==line.id){st.line=line.id;a.src=line.audioUrl!;a.currentTime=Math.max(0,(t-line.startUs)/1e6);a.playbackRate=st.userRate;void a.play().catch(()=>{});}
  };
  /** Music: each cue under the playhead plays its own track at its volume and fades, lower while a voice line speaks. */
  const score=(t:number)=>{
   const speaking=st.voice.some(l=>t>=l.startUs&&t<l.endUs);
   for(const cue of st.music){
    const on=st.playing&&!!cue.audioUrl&&t>=cue.startUs&&t<cue.endUs;let a=st.players.get(cue.id);
    if(!on){if(a&&!a.paused)a.pause();continue;}
    if(!a){a=new Audio();a.preload='auto';st.players.set(cue.id,a);}
    if(a.dataset.src!==cue.audioUrl){a.dataset.src=cue.audioUrl!;a.src=cue.audioUrl!;}
    // Past the end of a short track the music starts again, as the draft repeats it.
    const raw=((cue.sourceOffsetUs??0)+(t-cue.startUs))/1e6,want=a.duration>3?raw%a.duration:raw;if(Math.abs(a.currentTime-want)>0.35)a.currentTime=want;
    const fadeIn=cue.fadeInUs?Math.min(1,(t-cue.startUs)/cue.fadeInUs):1,fadeOut=cue.fadeOutUs?Math.min(1,(cue.endUs-t)/cue.fadeOutUs):1;
    // -18 dB is the usual bed: heard clearly here, but below the voice and the recording's own sound.
    a.volume=Math.max(0,Math.min(1,Math.pow(10,((cue.gainDb??-18)+12)/20)*Math.max(0,Math.min(fadeIn,fadeOut))*(speaking?0.35:1)));a.playbackRate=st.userRate;
    if(a.paused)void a.play().catch(()=>{});
   }
  };
  /** The recording's own sound, as the render plays it: off, quiet under a voice line, or full; sped-up parts are silent. */
  const level=(t:number)=>{
   const seg=segAt(st.index),v=el(st.active),other=el(1-st.active);other.muted=true;
   const speaking=st.voice.some(l=>t>=l.startUs-200_000&&t<l.endUs+200_000);
   const want=!seg||seg.holdUs!=null||Math.abs(seg.rate-1)>0.01||st.recordingSound==='OFF'?0:st.recordingSound==='FULL'?0.7:speaking?0.16:0.55;
   v.muted=want===0;if(want>0)v.volume=want;
  };
  const paint=(t:number)=>{
   const list=st.effects.filter(e=>t>=e.startUs&&t<e.endUs),key=list.map(e=>e.id).join(',');if(key!==shownKey.current){shownKey.current=key;setShown(list);}
   const z=list.find(e=>e.op==='visual.zoom'&&e.rect),box=zoomRef.current;if(!box)return;
   // A spotlight/highlight without its own zoom brings the camera in on it (same rule as the renderer).
   const mark=!z?list.find(e=>['visual.highlight','visual.dim_surroundings','visual.callout'].includes(e.op)&&e.rect):undefined;
   if(mark&&!st.editing){const r=mark.rect!,fit=Math.min(0.92/(r.w*1.15),0.92/(r.h*1.15)),target=Math.min(fit,Math.max(1.45,Math.min(1.9,0.65/Math.max(0.0001,r.w*r.h))));if(target>=1.15){const len=mark.endUs-mark.startUs,ramp=Math.min(400_000,len/3),p=Math.min((t-mark.startUs)/ramp,(mark.endUs-t)/ramp,1),k=1+(target-1)*easeBy(t-mark.startUs<ramp?'DECELERATE':'SMOOTH',Math.max(0,p));box.style.transformOrigin=`${(r.x+r.w/2)*100}% ${(r.y+r.h/2)*100}%`;box.style.transform=`scale(${k})`;return;}}
   if(!z||st.editing){box.style.transform='';return;}
   const k=zoomScaleAt(z.fromScale??1,z.scale??1.6,t,z.startUs,z.endUs,z.tune??{});
   box.style.transformOrigin=`${(z.rect!.x+z.rect!.w/2)*100}% ${(z.rect!.y+z.rect!.h/2)*100}%`;box.style.transform=`scale(${k})`;
  };
  const show=(i:number)=>{const seg=segAt(i),src=seg&&sources[seg.assetId];if(src){const c=src.content??FULL;setAspect(src.width*c.w/(src.height*c.h));setCrop(c);}};
  const stopLoop=()=>cancelAnimationFrame(st.raf);
  const tick=()=>{
   const seg=segAt(st.index);if(!seg){pause();return;}
   const t=outTime(),end=startOf(st.index)+segmentDuration(seg);clock.set(Math.min(t,totalDuration(st.segments)));paint(t);speak(t);score(t);level(t);
   if(st.playing&&t>=end-8_000)advance();
   if(st.playing)st.raf=requestAnimationFrame(tick);
  };
  const begin=()=>{const seg=segAt(st.index);if(!seg)return;const v=el(st.active);level(clock.get());if(seg.holdUs!=null){v.pause();st.holdFrom=performance.now();}else{v.playbackRate=seg.rate*st.userRate;void v.play().catch(()=>{});}};
  const advance=()=>{
   const cur=segAt(st.index),next=segAt(st.index+1);
   if(!next){pause();clock.set(totalDuration(st.segments));return;}
   st.index++;st.holdOffset=0;show(st.index);
   if(cur&&continuous(cur,next)){begin();preloadNext();return;}
   const old=el(st.active);st.active=1-st.active;setActive(st.active);old.pause();
   const v=el(st.active);if(Math.abs(v.currentTime*1e6-next.inUs)>40_000||v.dataset.src!==sources[next.assetId]?.url)load(v,next,next.inUs);
   begin();preloadNext();
  };
  const pause=()=>{if(!st.playing)return;el(0).muted=true;el(1).muted=true;const seg=segAt(st.index);if(seg?.holdUs!=null)st.holdOffset+=(performance.now()-st.holdFrom)*1000*st.userRate;st.playing=false;el(0).pause();el(1).pause();stopLoop();st.line='';voiceRef.current?.pause();for(const a of st.players.values())a.pause();onPlaying(false);};
  const seek=(us:number)=>{
   const wasPlaying=st.playing;pause();const total=totalDuration(st.segments),t=Math.max(0,Math.min(us,total));
   const {index,offsetUs}=locate(st.segments,t),seg=segAt(index);if(!seg)return;st.index=index;st.holdOffset=seg.holdUs!=null?offsetUs:0;show(index);
   load(el(st.active),seg,seg.holdUs!=null?seg.inUs:seg.inUs+Math.round(offsetUs*seg.rate));preloadNext();clock.set(t);paint(t);
   if(wasPlaying)play();
  };
  const play=()=>{if(st.playing)return;if(clock.get()>=totalDuration(st.segments)-20_000)seek(0);st.playing=true;onPlaying(true);begin();st.raf=requestAnimationFrame(tick);};
  const player:Player={play,pause,seek,playing:()=>st.playing,durationUs:()=>totalDuration(st.segments),setRate:r=>{st.userRate=r;const seg=segAt(st.index);if(seg&&seg.holdUs==null)el(st.active).playbackRate=seg.rate*r;}};
  onPlayer(player);seek(Math.min(clock.get(),totalDuration(st.segments)));
  return()=>{pause();for(const a of st.players.values()){a.pause();a.removeAttribute('src');}st.players.clear();onPlayer(null);};
 },[segments,sources]);// eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{const t=clock.get();const list=effects.filter(e=>t>=e.startUs&&t<e.endUs);shownKey.current=list.map(e=>e.id).join(',');setShown(list);},[effects,clock]);

 const boxes=shown.filter(e=>e.rect&&e.op!=='visual.zoom'),texts=shown.filter(e=>e.op.startsWith('text.'));
 return <div className="ed-stage" ref={stage} style={{aspectRatio:String(aspect)}}>
  <div className="ed-zoom" ref={zoomRef} style={{...frameBox,...(()=>{const b=shown.find(e=>e.op==='visual.blur');return b?{filter:`blur(${b.tune?.amount??8}px)`}:{};})()}}>
   {[0,1].map(k=><video key={k} ref={videos[k]} className={active===k?'ed-live-on':'ed-live-off'} preload="auto" playsInline muted/>)}
   <audio ref={voiceRef} preload="none"/>
   {boxes.map(e=><div key={e.id} className={`ed-fx-box ed-fx-${e.op.split('.')[1]}${onPick&&e.editable?' is-pickable':''}`} onPointerDown={onPick&&e.editable&&editing?.id!==e.id?ev=>{ev.stopPropagation();onPick(e.id);}:undefined} style={{left:`${e.rect!.x*100}%`,top:`${e.rect!.y*100}%`,width:`${e.rect!.w*100}%`,height:`${e.rect!.h*100}%`,...boxLook(e)}}>{e.text&&<span>{e.text}</span>}</div>)}
  </div>
  {texts.map(e=><div key={e.id} className={`ed-fx-text ed-fx-${e.op.split('.')[1]}${e.look?` ed-look-${e.look.toLowerCase()}`:''}${onPick&&e.editable?' is-pickable':''}${editing?.id===e.id?' is-editing':''}`} style={{...(e.place?{left:`${e.place.x*100}%`,top:`${e.place.y*100}%`,right:'auto',bottom:'auto',transform:'none'}:{}),...textLook(e)}}
   onPointerDown={ev=>grab(ev,e)} onDoubleClick={onText&&e.editable&&e.contentKind!=='FACT'?()=>setTyping(e.id):undefined} title={onPick&&e.editable?(editing?.id===e.id?'Click to type · drag to move':'Click to select · click again to type · drag to move'):undefined}>
   {typing===e.id?<span className="ed-typing" contentEditable suppressContentEditableWarning ref={n=>{if(n&&document.activeElement!==n){n.focus();const r=document.createRange();r.selectNodeContents(n);const s=window.getSelection();s?.removeAllRanges();s?.addRange(r);}}}
     onBlur={ev=>{const t=(ev.currentTarget.textContent??'').trim();setTyping(null);if(t&&t!==e.text)onText?.(e.id,t.slice(0,180));}} onKeyDown={ev=>{if(ev.key==='Enter'&&!ev.shiftKey){ev.preventDefault();ev.currentTarget.blur();}if(ev.key==='Escape'){ev.currentTarget.textContent=e.text??'';ev.currentTarget.blur();}}}>{e.text??''}</span>
   :(e.text??e.label).split(/(\*+[^*]+\*+)/g).map((part,i)=>/^\*.*\*$/.test(part)?<b key={i} className="ed-key">{part.replace(/\*/g,'')}</b>:<span key={i}>{part}</span>)}</div>)}
  {editing&&(onDone||onRemove)&&<div className="ed-stage-tools" role="toolbar" aria-label="Selected effect" onPointerDown={ev=>ev.stopPropagation()}>
   <span className="ed-stage-tools-name">{editing.label}</span>
   <span className="ed-stage-tools-hint">{editing.op.startsWith('text.')?'Click the text to type · drag to move':'Drag the box to move · corner to resize'}</span>
   {editing.op.startsWith('text.')&&onText&&editing.contentKind!=='FACT'&&<button type="button" className="ed-stage-edit" title="Change the words" onClick={()=>setTyping(editing.id)}>✎ Edit words</button>}
   {onDone&&<button type="button" className="ed-stage-ok" title="Keep my change" aria-label="Keep my change" onClick={onDone}>✓</button>}
   {onRemove&&<button type="button" className="ed-stage-x" title="Remove this effect" aria-label="Remove this effect" onClick={()=>onRemove(editing.id)}>✕</button>}
  </div>}
  {editing?.rect&&onRect&&<div className="ed-frame" style={frameBox}><RectEditor effect={editing} onRect={onRect}/></div>}
 </div>;
}
const FULL:Box={x:0,y:0,w:1,h:1};
const continuous=(a:EditSegment,b:EditSegment)=>a.holdUs==null&&b.holdUs==null&&a.assetId===b.assetId&&a.outUs===b.inUs&&a.rate===b.rate;

/** Draw or adjust an effect's area on the picture: drag inside to move, the corner to resize, elsewhere to draw anew. */
function RectEditor({effect,onRect}:{effect:LiveEffect;onRect:(id:string,rect:Box,final:boolean)=>void}){
 const layer=useRef<HTMLDivElement>(null),r=effect.rect!;
 const clamp=(b:Box):Box=>{const w=Math.max(.03,Math.min(1,b.w)),h=Math.max(.03,Math.min(1,b.h));return {x:Math.max(0,Math.min(1-w,b.x)),y:Math.max(0,Math.min(1-h,b.y)),w,h};};
 const point=(e:{clientX:number;clientY:number})=>{const el=layer.current!.getBoundingClientRect();return {x:(e.clientX-el.left)/el.width,y:(e.clientY-el.top)/el.height};};
 const drag=(e:React.PointerEvent,mode:'move'|'resize'|'draw')=>{
  e.stopPropagation();e.preventDefault();const target=e.currentTarget as HTMLElement;target.setPointerCapture(e.pointerId);const p0=point(e),start=r;let last=r;
  const move=(m:PointerEvent)=>{const p=point(m),dx=p.x-p0.x,dy=p.y-p0.y;
   last=clamp(mode==='move'?{...start,x:start.x+dx,y:start.y+dy}:mode==='resize'?{...start,w:start.w+dx,h:start.h+dy}:{x:Math.min(p0.x,p.x),y:Math.min(p0.y,p.y),w:Math.abs(dx),h:Math.abs(dy)});onRect(effect.id,last,false);};
  const up=()=>{target.removeEventListener('pointermove',move);target.removeEventListener('pointerup',up);onRect(effect.id,last,true);};
  target.addEventListener('pointermove',move);target.addEventListener('pointerup',up);
 };
 return <div className="ed-rect-layer" ref={layer} onPointerDown={e=>drag(e,'draw')} title="Drag to draw the area">
  <div className="ed-rect" style={{left:`${r.x*100}%`,top:`${r.y*100}%`,width:`${r.w*100}%`,height:`${r.h*100}%`}} onPointerDown={e=>drag(e,'move')}>
   <span className="ed-rect-label">{effect.label}</span><span className="ed-rect-corner" onPointerDown={e=>drag(e,'resize')} aria-label="Resize"/>
  </div>
 </div>;
}
