import {useCallback,useEffect,useRef,useState} from 'react';
import {segmentDuration,starts} from '../../../packages/editor/timeline';
import {stageViews,type AutoRun} from '../simple/model';
import type {Editor} from './useEditor';
import type {Player} from './Viewer';

/**
 * "Watch it being made": every change the AI makes is played out on screen, one step at a
 * time — the playhead travels there, the timeline lights up the part being changed, the change lands, and a second
 * of the result plays. The same stage shows the Director's finished plan as a montage while the production runs.
 * Cheap on a weak PC: no rendering, only seeks, CSS and the live preview that already exists.
 */
export type ShowKind='cut'|'split'|'speed'|'effect'|'voice'|'music'|'clip';
export interface Glow {startUs:number;endUs:number;kind:ShowKind}
export interface ShowStep {kind:ShowKind;icon:string;caption:string;detail?:string|null;atUs?:number|null;range?:{startUs:number;endUs:number}|null;run?:()=>void|Promise<void>;after?:()=>{startUs:number;endUs:number}|null;preview?:boolean}
export interface ShowState {steps:ShowStep[];index:number;phase:'before'|'after'}
export type Show=ReturnType<typeof useShow>;

export const mmss=(us:number)=>{const s=Math.max(0,us/1e6),m=Math.floor(s/60),r=Math.floor(s%60);return `${m}:${String(r).padStart(2,'0')}`;};
const reduced=()=>{try{return matchMedia('(prefers-reduced-motion: reduce)').matches;}catch{return false;}};

export function useShow(player:{current:Player|null}){
 const [state,setState]=useState<ShowState|null>(null),[glow,setGlow]=useState<Glow|null>(null);
 const queue=useRef<{steps:ShowStep[];done:()=>void}[]>([]),running=useRef(false),skipping=useRef(false),wake=useRef<(()=>void)|null>(null);
 const wait=(ms:number)=>new Promise<void>(resolve=>{if(skipping.current){resolve();return;}const t=window.setTimeout(()=>{wake.current=null;resolve();},reduced()?ms/3:ms);wake.current=()=>{window.clearTimeout(t);wake.current=null;resolve();};});
 const drain=async()=>{
  if(running.current)return;running.current=true;
  while(queue.current.length){
   const job=queue.current.shift()!;
   for(let i=0;i<job.steps.length;i++){
    const s=job.steps[i];setState({steps:job.steps,index:i,phase:'before'});
    if(!skipping.current){
     await wait(80);// lets the viewer switch to the live edit first
     if(s.atUs!=null){player.current?.pause();player.current?.seek(s.atUs);}
     setGlow(s.range?{...s.range,kind:s.kind}:s.atUs!=null?{startUs:s.atUs,endUs:s.atUs+400_000,kind:s.kind}:null);
     await wait(s.run?800:350);
    }
    try{await s.run?.();}catch{/* each step reports its own problem */}
    if(skipping.current)continue;
    const landed=s.after?.()??s.range??null;setState({steps:job.steps,index:i,phase:'after'});setGlow(landed?{...landed,kind:s.kind}:null);
    // A short look at the result: play a moment around the change, then stop.
    if(s.preview!==false&&s.atUs!=null){await wait(180);const p=player.current;if(p){p.seek(Math.max(0,(landed?.startUs??s.atUs)-(s.run?600_000:0)));p.play();await wait(1800);p.pause();}}
    else await wait(900);
   }
   job.done();
  }
  running.current=false;skipping.current=false;setState(null);setGlow(null);
 };
 const drainRef=useRef(drain);drainRef.current=drain;
 /** Queue steps; resolves when they have all been shown (or skipped — skipped steps are still applied). */
 const play=useCallback((steps:ShowStep[])=>new Promise<void>(done=>{if(!steps.length){done();return;}queue.current.push({steps,done});void drainRef.current();}),[]);
 const skip=useCallback(()=>{skipping.current=true;player.current?.pause();wake.current?.();},[player]);
 return {state,glow,active:!!state,play,skip};
}

/** The Director's plan as a short montage: what it cut, where it zooms, what it says and the music, in time order. */
export function planSteps(editor:Editor,limit=10):ShowStep[]{
 const cur=editor.current,d=editor.derived;if(!cur||!d)return [];
 const at=starts(cur.segments),cuts=cur.segments.length;
 const rows:ShowStep[]=[
  ...d.effects.map(e=>({kind:'effect' as const,icon:e.op.startsWith('text.')?'T':e.op==='visual.zoom'?'⤢':'✦',caption:`${e.label} at ${mmss(e.startUs)}`,detail:e.text,atUs:e.startUs,range:{startUs:e.startUs,endUs:e.endUs}})),
  ...d.voice.map(v=>({kind:'voice' as const,icon:'🎙',caption:`Says at ${mmss(v.startUs)}`,detail:v.text?`“${v.text}”`:null,atUs:v.startUs,range:{startUs:v.startUs,endUs:v.endUs}})),
  ...cur.segments.flatMap((g,i)=>g.rate!==1&&g.holdUs==null?[{kind:'speed' as const,icon:'⏩',caption:`${g.rate>1?'Speeds up':'Slows down'} to ${g.rate}× at ${mmss(at[i])}`,atUs:at[i],range:{startUs:at[i],endUs:at[i]+segmentDuration(g)}}]:[]),
 ].sort((a,b)=>a.atUs-b.atUs);
 // Spread the picks over the whole video rather than the first few seconds.
 const picked=rows.length<=limit?rows:Array.from({length:limit},(_,k)=>rows[Math.floor(k*rows.length/limit)]);
 const first:ShowStep={kind:'clip',icon:'✂',caption:cuts>1?`Cut the recording into ${cuts} clips`:'Trimmed the recording',detail:`${mmss(d.endUs)} long`,atUs:0,range:{startUs:0,endUs:d.endUs},preview:false};
 const music=d.music[0]?[{kind:'music' as const,icon:'♪',caption:d.music[0].text?`Music: ${d.music[0].text}`:'Music under the video',atUs:d.music[0].startUs,range:{startUs:d.music[0].startUs,endUs:d.music[0].endUs},preview:false}]:[];
 return [first,...music,...picked];
}

/** What the Director is doing right now, in words — shown over its still frames while it plans. */
const THOUGHTS=['Watching your recording','Finding the important moments','Choosing what to cut','Deciding where to zoom','Writing what to say','Timing every step'];
const STAGE_LINE:Record<string,string>={Planning:'Planning your video',Building:'Building the edit',Voice:'Recording the voice',Music:'Mixing the music',Rendering:'Rendering the final video',Checking:'Final checks'};

/**
 * Over the viewer while a production runs. Before the plan exists: the frames the Director is looking at, slowly
 * panning, with what it is doing. Once the plan is on the timeline: a small line with the current stage.
 */
export function MakingOf({run,frames,planShown}:{run:AutoRun;frames:string[];planShown:boolean}){
 const views=stageViews(run),current=views.find(v=>v.status==='running'),done=views.filter(v=>v.status==='done'||v.status==='skipped').length;
 const [tick,setTick]=useState(0);
 useEffect(()=>{const t=window.setInterval(()=>setTick(n=>n+1),1800);return()=>window.clearInterval(t);},[]);
 const stages=<ol className="mk-stages">{views.map(v=><li key={v.label} data-status={v.status}>{v.status==='done'?'✓ ':''}{v.label}</li>)}</ol>;
 if(planShown)return <div className="mk-pill" role="status"><span className="mk-pulse" aria-hidden/><b>{STAGE_LINE[current?.label??'']??current?.label??'Working'}{current?.progress!=null?` · ${Math.round(current.progress*100)} %`:'…'}</b><span className="mk-count">{Math.min(done+1,views.length)}/{views.length}</span>{stages}</div>;
 const frame=frames.length?frames[tick%frames.length]:null;
 return <div className="mk-stage" role="status">
  {frame&&<img key={tick} className="mk-frame" src={frame} alt=""/>}
  <span className="mk-scan" aria-hidden/>
  <div className="mk-caption">
   <span className="mk-pulse" aria-hidden/>
   <div><b>{current?.label==='Planning'||!current?THOUGHTS[tick%THOUGHTS.length]:STAGE_LINE[current.label]??current.label}…</b>
    <small>{current?.label==='Planning'&&frames.length?`Looking at frame ${tick%frames.length+1} of ${frames.length}`:'Your video is being made — the plan appears on the timeline next'}</small></div>
   {stages}
  </div>
 </div>;
}

/** The step being shown, over the picture: what is happening, how far along, and Skip. */
export function ShowCaption({show}:{show:Show}){
 const s=show.state;if(!s)return null;const step=s.steps[s.index],n=s.steps.length;
 return <div className={`show-cap show-${step.kind}${s.phase==='after'?' show-done':''}`} role="status">
  <span className="show-icon" aria-hidden>{step.icon}</span>
  <span className="show-text"><b>{step.caption}</b>{step.detail&&<small>{step.detail}</small>}</span>
  {n>1&&<span className="show-count">{s.index+1}/{n}</span>}
  <button type="button" className="show-skip" onClick={show.skip} title="Apply everything now without the walk-through">Skip</button>
  <i className="show-bar" style={{width:`${(s.index+(s.phase==='after'?1:.5))/n*100}%`}} aria-hidden/>
 </div>;
}

/** In the chat: the list of steps, ticking off as they land. */
export function ShowLog({show}:{show:Show}){
 const s=show.state;if(!s||s.steps.length<2)return null;
 return <ol className="show-log">{s.steps.map((step,i)=><li key={i} data-state={i<s.index||(i===s.index&&s.phase==='after')?'done':i===s.index?'now':'next'}><span aria-hidden>{i<s.index||(i===s.index&&s.phase==='after')?'✓':i===s.index?'●':'○'}</span>{step.caption}</li>)}</ol>;
}
