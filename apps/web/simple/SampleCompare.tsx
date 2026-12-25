import {useCallback,useEffect,useRef,useState} from 'react';
import type {Request} from './model';
import type {Job} from './ScanPlayer';

type Quality={verdict:'NO_ARTIFACTS_DETECTED'|'LITTLE_VISIBLE_CHANGE'|'ARTIFACTS_DETECTED';summary:string;flags:string[];edgeStatisticChangePct:number|null;haloPct:number;clippedPct:number;flatNoiseRatio:number;structure:{worstBlockSsim:number;meanBlockSsim:number};color:{meanShift:number;worstBlockShift:number};temporal:{shimmerRatio:number;ghostPct:number}|null;moments?:Array<{label:string;startUs:number;result:{verdict:string;flags:string[]}}>};
type Decision={assetId:string;method:'NONE'|'FINISH'|'RESTORE';raster:{width:number;height:number;factor:number;displayScale:number};noise:{sigma:number;decision:string;reason:string};sharpen:{limit:number;chosen:number;reason:string};restoration:null|{accepted:boolean;reason:string}};
type Sample={createdAt:string;output:{width:number;height:number;fps:number;cadence:string};moments:Array<{kind:string;label:string;editStartUs:number;sampleStartUs:number;durationUs:number}>;before:{assetId:string};after:{assetId:string};crops:Array<{moment:string;assetId:string}>;quality:Quality|null;treatment:null|{sources:Decision[]};interpolationCheck?:null|{framesChecked:number;warpedBlocks:number;staticBlocks:number;flags:string[]};measurements:{analysisMs:number;sourceMs:number;renderBeforeMs:number;renderAfterMs:number;encodeMs:number;totalMs:number;framesRendered:number}};
type State={applicable:boolean;record:Sample|null;job:Job|null};
const ACTIVE=new Set(['QUEUED','RUNNING']);
const sec=(ms:number)=>`${(ms/1000).toFixed(ms<10000?1:0)} s`;
export const VERDICT_TEXT={NO_ARTIFACTS_DETECTED:['No problems detected','ok'],LITTLE_VISIBLE_CHANGE:['Little visible change','warn'],ARTIFACTS_DETECTED:['Problems detected','bad']} as const;
const FLAG_TEXT:Record<string,string>={HALOS:'halos around edges',CLIPPED_STROKES:'strokes clipped to black/white',NOISE_AMPLIFIED:'noisier flat areas',STRUCTURE_CHANGED:'text shapes changed',COLOR_SHIFT:'colors shifted',SHIMMER:'flicker in still areas',GHOSTING:'trails behind movement'};
export const flagText=(f:string)=>FLAG_TEXT[f]??f.toLowerCase();

/** The quality result in plain words, with the measured numbers behind it (an edge statistic is not "quality"). */
export function QualityResult({q,against}:{q:Quality;against:string}){
 const [label,tone]=VERDICT_TEXT[q.verdict];
 return <div className={`vo-quality assess-${tone}`}>
  <p><strong>{label}</strong> <span className="field-hint">compared with {against}</span></p>
  <p className="field-hint">{q.summary}</p>
  {q.flags.length>0&&<ul>{q.flags.map(f=><li key={f}>{flagText(f)}</li>)}</ul>}
  <details><summary>Measurements</summary><p className="field-hint">Edge statistic {q.edgeStatisticChangePct===null?'n/a':`${q.edgeStatisticChangePct>=0?'+':''}${q.edgeStatisticChangePct} %`} (how strongly edges stand out; halos raise it too, so it is not detail or quality) · halos {q.haloPct} % of edges · clipped strokes {q.clippedPct} % · flat-area noise {q.flatNoiseRatio}× · text structure worst {q.structure.worstBlockSsim} / mean {q.structure.meanBlockSsim} · color shift {q.color.meanShift} (worst area {q.color.worstBlockShift}){q.temporal?` · flicker ${q.temporal.shimmerRatio}× · trails ${q.temporal.ghostPct} %`:''}</p>
   {q.moments&&<ul className="field-hint">{q.moments.map((m,i)=><li key={i}>{m.label} ({(m.startUs/1e6).toFixed(1)} s): {m.result.flags.length?m.result.flags.map(flagText).join(', '):'no problems'}</li>)}</ul>}</details>
 </div>;
}
export function TreatmentSummary({sources}:{sources:Decision[]}){
 return <ul className="vo-treatment">{sources.map((d,i)=><li key={d.assetId}>
  <strong>Recording {i+1}:</strong> {d.method==='NONE'?'left unchanged':d.method==='RESTORE'?'learned restoration':'finishing'}{d.raster.factor>1?` · prepared at ${d.raster.width} × ${d.raster.height} (${d.raster.factor}×, shown at ${d.raster.displayScale}× its pixels)`:''}
  <span className="field-hint"> — Sharpening {d.sharpen.chosen>0?`${d.sharpen.chosen} (limit ${d.sharpen.limit})`:'none'}: {d.sharpen.reason} Denoise: {d.noise.reason}{d.restoration?` Restoration: ${d.restoration.reason}`:''}</span>
 </li>)}</ul>;
}

/** Before and After played in lockstep at the same display size; jump to each sample moment; or look at one at a time. */
function SyncPair({before,after,moments}:{before:string;after:string;moments:Sample['moments']}){
 const a=useRef<HTMLVideoElement>(null),b=useRef<HTMLVideoElement>(null),[playing,setPlaying]=useState(false),[time,setTime]=useState(0),[duration,setDuration]=useState(0),[view,setView]=useState<'BOTH'|'BEFORE'|'AFTER'>('BOTH');
 const seek=(t:number)=>{for(const v of [a.current,b.current])if(v)v.currentTime=t;setTime(t);};
 const toggle=()=>{const va=a.current,vb=b.current;if(!va||!vb)return;if(playing){va.pause();vb.pause();setPlaying(false);}else{vb.currentTime=va.currentTime;void va.play();void vb.play();setPlaying(true);}};
 useEffect(()=>{const va=a.current,vb=b.current;if(!va||!vb)return;const tick=()=>{setTime(va.currentTime);if(Math.abs(vb.currentTime-va.currentTime)>0.08)vb.currentTime=va.currentTime;};const end=()=>{setPlaying(false);vb.pause();};va.addEventListener('timeupdate',tick);va.addEventListener('ended',end);va.addEventListener('loadedmetadata',()=>setDuration(va.duration));return()=>{va.removeEventListener('timeupdate',tick);va.removeEventListener('ended',end);};},[]);
 return <div className="vo-sync">
  <div className={`vo-sync-videos vo-sync-${view.toLowerCase()}`}>
   <figure hidden={view==='AFTER'}><figcaption>Before · enhancement off</figcaption><video ref={a} src={before} muted preload="auto" playsInline/></figure>
   <figure hidden={view==='BEFORE'}><figcaption>After · these settings</figcaption><video ref={b} src={after} muted preload="auto" playsInline/></figure>
  </div>
  <div className="vo-sync-controls">
   <button type="button" className="button button-secondary" onClick={toggle}>{playing?'Pause':'Play both'}</button>
   <input type="range" aria-label="Position" min={0} max={duration||1} step={1/30} value={time} onChange={e=>seek(Number(e.target.value))}/>
   <span className="field-hint">{time.toFixed(2)} s</span>
   <div className="chip-group" role="radiogroup" aria-label="View">{([['BOTH','Side by side'],['BEFORE','Before'],['AFTER','After']] as const).map(([k,l])=><button type="button" key={k} className="chip" role="radio" aria-checked={view===k} onClick={()=>setView(k)}>{l}</button>)}</div>
  </div>
  <div className="chip-group" aria-label="Sample moments">{moments.map((m,i)=><button type="button" key={i} className="chip" onClick={()=>seek(m.sampleStartUs/1e6+0.01)}>{m.label} · {(m.editStartUs/1e6).toFixed(0)} s</button>)}</div>
 </div>;
}

/**
 * Try on a sample (2026-10-01): a short Before/After of the current settings at representative moments of this edit, made
 * exactly like the full version (same composition, size, frame rate and encode), measured, with text crops to inspect.
 */
export default function SampleCompare({projectId,request,versionId,saving,savedAt}:{projectId:string;request:Request;versionId:string;saving:boolean;savedAt?:string}){
 const [state,setState]=useState<State|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const load=useCallback(async()=>{try{setState(await request<State>(`/api/projects/${projectId}/output/sample?versionId=${versionId}`));}catch(e){setError(e instanceof Error?e.message:'Could not read the sample.');}},[projectId,versionId,request]);
 useEffect(()=>{if(!saving)void load();},[load,saving,savedAt]);
 const running=!!state?.job&&ACTIVE.has(state.job.status);
 useEffect(()=>{if(!running)return;const t=setInterval(()=>void load(),1500);return()=>clearInterval(t);},[running,load]);
 const start=async()=>{setBusy(true);setError('');try{setState(await request<State>(`/api/projects/${projectId}/output/sample`,{method:'POST',body:JSON.stringify({versionId})}));}catch(e){setError(e instanceof Error?e.message:'The sample could not start.');}finally{setBusy(false);}};
 if(!state)return null;
 const r=state.record,job=state.job;
 return <div className="vo-sample">
  <div className="vo-create">
   <button className="button button-secondary" disabled={saving||busy||running||!state.applicable||!!r} onClick={()=>void start()}>{running?'Making the sample…':r?'Sample ready for these settings':'Try on a sample'}</button>
   <span className="field-hint">{!state.applicable?'Choose an enhancement or another frame rate to compare.':r?`Made ${new Date(r.createdAt).toLocaleString()}. Change a setting to try another.`:'About 10 s of your edit — setup text, values, charts, scrolling, a transition — made exactly like the full version, Before (off) and After (these settings). Nothing is approved.'}</span>
  </div>
  {running&&job&&<div className="enhance-sample-progress"><p>{job.status==='QUEUED'?'Waiting for the local worker…':job.stage}</p><div className={`scan-bar${job.percent===null?' scan-bar-indeterminate':''}`}><span style={job.percent===null?undefined:{width:`${job.percent}%`}}/></div></div>}
  {!running&&job&&(job.status==='FAILED'||job.status==='CANCELLED')&&!r&&<p className="error-text">The sample did not finish: {(job.diagnostic??job.error??job.status).split('\n')[0]} <button className="text-button" onClick={()=>void start()}>Try again</button></p>}
  {error&&<p className="error-text" role="alert">{error}</p>}
  {r&&<>
   <SyncPair before={`/api/assets/${r.before.assetId}`} after={`/api/assets/${r.after.assetId}`} moments={r.moments}/>
   <p className="field-hint">{r.output.width} × {r.output.height} · {r.output.cadence}</p>
   {r.quality?<QualityResult q={r.quality} against="Before (enhancement off), same moments, size and frame rate"/>:<p className="field-hint">Not measured: this shape cannot be compared pixel for pixel.</p>}
   {r.interpolationCheck&&<p className={`vo-quality assess-${r.interpolationCheck.flags.length?'bad':'ok'}`}><strong>{r.interpolationCheck.flags.length?'Interpolation warped text':'Interpolation kept still text intact'}</strong> <span className="field-hint">{r.interpolationCheck.warpedBlocks} of {r.interpolationCheck.staticBlocks} still text blocks changed in {r.interpolationCheck.framesChecked} synthesized frames.</span></p>}
   {r.treatment&&<TreatmentSummary sources={r.treatment.sources}/>}
   {r.crops.length>0&&<details open><summary>Text and chart close-ups (left: Before · right: After)</summary><div className="vo-crops">{r.crops.map(c=><figure key={c.assetId}><img src={`/api/assets/${c.assetId}`} alt={`Before and after close-up: ${c.moment}`} loading="lazy"/><figcaption>{c.moment}</figcaption></figure>)}</div></details>}
   <p className="field-hint">Measured on this PC: analysis {sec(r.measurements.analysisMs)} · footage {sec(r.measurements.sourceMs)} · render Before {sec(r.measurements.renderBeforeMs)} / After {sec(r.measurements.renderAfterMs)} ({r.measurements.framesRendered} frames) · encode {sec(r.measurements.encodeMs)} · total {sec(r.measurements.totalMs)}. Sharpening makes existing edges clearer; it cannot recover detail the recording never had.</p>
  </>}
 </div>;
}
