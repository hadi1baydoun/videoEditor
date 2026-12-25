import {useEffect,useRef,useState,useSyncExternalStore,type ReactNode} from 'react';

const FRAME_US=33_333;
export const timecode=(us:number)=>{let s=us/1e6;if(!Number.isFinite(s)||s<0)s=0;const m=Math.floor(s/60),sec=Math.floor(s%60),f=Math.floor((s%1)*30+1e-6);return `${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}.${String(f).padStart(2,'0')}`;};
const typing=(target:EventTarget|null)=>target instanceof HTMLElement&&(target.isContentEditable||['INPUT','TEXTAREA','SELECT'].includes(target.tagName));

/** The playhead clock: updated every frame by the viewer, read only by the few small parts that show it (low CPU). */
export interface Clock {get:()=>number;set:(us:number)=>void;subscribe:(fn:()=>void)=>()=>void}
export function createClock():Clock{let value=0;const subs=new Set<()=>void>();return {get:()=>value,set:us=>{if(us!==value){value=us;subs.forEach(f=>f());}},subscribe:fn=>{subs.add(fn);return()=>subs.delete(fn);}};}
export const useClock=(clock:Clock)=>useSyncExternalStore(clock.subscribe,clock.get);

/** What the transport drives: the rendered draft or the live edit. */
export interface Player {play():void;pause():void;seek(us:number):void;playing():boolean;durationUs():number;setRate(rate:number):void}

/**
 * Transport for either player. Keys: Space play/pause, ←/→ one frame, Shift+←/→ one second, J back 5 s, K pause,
 * L play (again: 2×, 4×), Home/End. Keys never fire while typing in a field.
 */
export function Transport({player,clock,durationUs,playing,extra}:{player:Player|null;clock:Clock;durationUs:number;playing:boolean;extra?:ReactNode}){
 const [rate,setRate]=useState(1),t=useClock(clock);
 const seek=(us:number)=>player?.seek(Math.max(0,Math.min(us,Math.max(0,durationUs-FRAME_US))));
 const toggle=()=>{if(!player)return;if(player.playing())player.pause();else{player.setRate(1);setRate(1);player.play();}};
 useEffect(()=>{
  const onKey=(e:KeyboardEvent)=>{
   if(!player||typing(e.target)||e.ctrlKey||e.metaKey||e.altKey)return;
   const step=e.shiftKey?1_000_000:FRAME_US,now=clock.get();let handled=true;
   if(e.key===' ')toggle();
   else if(e.key==='ArrowLeft'){player.pause();seek(now-step);}
   else if(e.key==='ArrowRight'){player.pause();seek(now+step);}
   else if(e.key==='j'||e.key==='J')seek(now-5_000_000);
   else if(e.key==='k'||e.key==='K')player.pause();
   else if(e.key==='l'||e.key==='L'){const next=player.playing()?Math.min(4,rate*2):1;setRate(next);player.setRate(next);player.play();}
   else if(e.key==='Home')seek(0);
   else if(e.key==='End')seek(durationUs);
   else handled=false;
   if(handled)e.preventDefault();
  };
  window.addEventListener('keydown',onKey);return()=>window.removeEventListener('keydown',onKey);
 });// eslint-disable-line react-hooks/exhaustive-deps
 return <div className="ed-transport" role="group" aria-label="Playback">
  <div className="ed-transport-extra">{extra}</div>
  <button type="button" className="ed-tbtn" disabled={!player} onClick={()=>seek(0)} aria-label="Go to start" title="Start (Home)">⏮</button>
  <button type="button" className="ed-tbtn" disabled={!player} onClick={()=>{player?.pause();seek(t-1_000_000);}} aria-label="Back one second" title="Back 1 s (Shift+←) · one frame (←)">◀◀</button>
  <button type="button" className="ed-tbtn ed-play" disabled={!player} onClick={toggle} aria-label={playing?'Pause':'Play'} title="Play / pause (Space)">{playing?'❚❚':'▶'}</button>
  <button type="button" className="ed-tbtn" disabled={!player} onClick={()=>{player?.pause();seek(t+1_000_000);}} aria-label="Forward one second" title="Forward 1 s (Shift+→) · one frame (→)">▶▶</button>
  <button type="button" className="ed-tbtn" disabled={!player} onClick={()=>seek(durationUs)} aria-label="Go to end" title="End (End)">⏭</button>
  {rate!==1&&<span className="ed-rate">{rate}×</span>}
  <span className="ed-time"><strong>{timecode(t)}</strong> / {timecode(durationUs)}</span>
 </div>;
}

/** The rendered draft (exact, with voice and music), played by the browser's own hardware-decoded <video>. */
export function DraftScreen({src,clock,onPlayer,onPlaying,onDuration}:{src:string;clock:Clock;onPlayer:(p:Player|null)=>void;onPlaying:(v:boolean)=>void;onDuration:(us:number)=>void}){
 const ref=useRef<HTMLVideoElement>(null);
 useEffect(()=>{
  const v=ref.current;if(!v)return;let raf=0;
  const tick=()=>{clock.set(Math.round(v.currentTime*1e6));if(!v.paused)raf=requestAnimationFrame(tick);};
  const player:Player={play:()=>{void v.play();},pause:()=>v.pause(),seek:us=>{v.currentTime=us/1e6;clock.set(us);},playing:()=>!v.paused,durationUs:()=>Math.round((v.duration||0)*1e6),setRate:r=>{v.playbackRate=r;}};
  const onPlay=()=>{onPlaying(true);raf=requestAnimationFrame(tick);},onPause=()=>{onPlaying(false);cancelAnimationFrame(raf);tick();};
  const onMeta=()=>onDuration(Math.round((v.duration||0)*1e6));
  v.addEventListener('play',onPlay);v.addEventListener('pause',onPause);v.addEventListener('ended',onPause);v.addEventListener('seeked',tick);v.addEventListener('loadedmetadata',onMeta);v.addEventListener('durationchange',onMeta);
  onPlayer(player);
  return()=>{cancelAnimationFrame(raf);v.removeEventListener('play',onPlay);v.removeEventListener('pause',onPause);v.removeEventListener('ended',onPause);v.removeEventListener('seeked',tick);v.removeEventListener('loadedmetadata',onMeta);v.removeEventListener('durationchange',onMeta);onPlayer(null);onPlaying(false);};
 },[src]);// eslint-disable-line react-hooks/exhaustive-deps
 return <video ref={ref} src={src} preload="auto" playsInline onClick={e=>{const v=e.currentTarget;if(v.paused)void v.play();else v.pause();}}/>;
}
