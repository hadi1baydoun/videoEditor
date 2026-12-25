import {useCallback,useEffect,useRef,useState} from 'react';
import type {Request} from './model';
import OutputVersions from './OutputVersions';
import SampleCompare from './SampleCompare';
import RecordingUpscale from './RecordingUpscale';

type Fps=24|25|30|50|60;
type Enhancement={preset:'OFF'|'GENTLE'|'STRONG';denoise:'AUTO'|'OFF'|'ON';sharpen:number;method:'FINISH'|'RESTORE'};
type Settings={preset:'720p'|'1080p'|'1440p'|'2160p'|'CUSTOM';aspect:'16:9'|'9:16'|'1:1'|'4:5';customWidth?:number;customHeight?:number;previewQuality:'STANDARD'|'FULL';fps:Fps;motion:'REPEAT'|'INTERPOLATE';acceleration:'CPU'|'GPU';enhancement:Enhancement;savedAt?:string};
type Resolved={width:number;height:number;fps:Fps;masterGeometry:boolean;cadence:{method:string;label:string};preview:{width:number;height:number};problems:string[]};
type OutputState={settings:Settings;resolved:Resolved;limits:{min:number;max:number};enhancementPresets:Record<string,{detail:string;denoise:Enhancement['denoise'];sharpen:number}>;disabled:Record<string,string>;backends:{restoration:{available:boolean;backend:string;model:string;note:string};hardwareEncoder:string|null;gpu:string[]}};
type Stage={stage:string;label:string;backend:string;settings:string;memoryBytes:number;diskBytes:number;projectedSeconds:number|null;calibration:null|{measuredAt:string;secondsPerUnit:number;unit:string;sample:string}};
type Assessment={timeNote:string;assessedAt:string;verdict:'WITHIN_BUDGET'|'DEMANDING'|'BLOCKED';reasons:string[];recommendations:string[];uncertainty:string;stages:Stage[];totalProjectedSeconds:number|null;
 machine:{cpu:string;logicalCores:number;totalMemoryBytes:number;freeMemoryBytes:number;freeDiskBytes:number};
 capabilities:{ffmpeg:{version:string;libx264:boolean;workingHardwareEncoder:string|null};renderer:{browser:string|null};gpu:{names:string[];detected:boolean;note:string}}};

const SIZES:Array<[Settings['preset'],string]>=[['720p','720p'],['1080p','1080p'],['1440p','1440p'],['2160p','4K'],['CUSTOM','Custom']];
const SHAPES:Array<[Settings['aspect'],string]>=[['16:9','Landscape 16:9'],['9:16','Vertical 9:16'],['1:1','Square 1:1'],['4:5','Portrait 4:5']];
const FPS:Array<[Fps,string]>=[[24,'24'],[25,'25'],[30,'30 (native)'],[50,'50'],[60,'60']];
const SHORT={'720p':720,'1080p':1080,'1440p':1440,'2160p':2160} as const,RATIO={'16:9':[16,9],'9:16':[9,16],'1:1':[1,1],'4:5':[4,5]} as const;
const VERDICT={WITHIN_BUDGET:['OK for this PC','ok'],DEMANDING:['Heavy for this PC — will work, slower','warn'],BLOCKED:['Not possible on this PC right now','bad']} as const;
const gb=(b:number)=>`${(b/1024**3).toFixed(1)} GB`,mb=(b:number)=>`${Math.round(b/1024**2).toLocaleString('en-US')} MB`,dur=(s:number)=>s<90?`${s} s`:`${Math.round(s/60)} min`;
const even=(n:number)=>Math.max(2,Math.round(n/2)*2);
/** Same rule as the server's resolveOutput: final size and the 16:9 preview size for a draft. */
function sizeOf(s:Settings){
 let w:number,h:number;if(s.preset==='CUSTOM'){w=s.customWidth??1920;h=s.customHeight??1080;}else{const short=SHORT[s.preset],[a,b]=RATIO[s.aspect];if(a>=b){h=short;w=even(short*a/b);}else{w=short;h=even(short*b/a);}}
 const side=Math.min(Math.max(360,Math.min(w,h)),2160),ph=Math.max(360,Math.floor(Math.min(side,s.previewQuality==='FULL'?2160:1080)/36)*36);
 return {w,h,pw:ph*16/9,ph,master:Math.abs(w*9-h*16)<=16};
}
/** Same words as the server's cadenceOf. */
function cadence(fps:Fps,motion:Settings['motion']){if(fps===30)return 'Native 30 fps: every frame is a frame of the edit.';if(fps<30)return `${fps} fps: about ${Math.round((1-fps/30)*100)} % of the frames are dropped (no motion is invented).`;return motion==='INTERPOLATE'?`${fps} fps by motion interpolation: in-between frames are synthesized and checked for warped text; cuts are not blended.`:`${fps} fps by frame repetition: each frame of the 30 fps edit is shown ${fps===60?'twice':`about ${(fps/30).toFixed(2)} times`}. Motion is unchanged; it does not look smoother.`;}
function customProblem(s:Settings,limits:{min:number;max:number}){if(s.preset!=='CUSTOM')return '';const {w,h}=sizeOf(s);if(!Number.isInteger(w)||!Number.isInteger(h)||w%2||h%2)return 'Width and height must be even whole numbers.';if(w<limits.min||h<limits.min||w>limits.max||h>limits.max)return `Each side must be ${limits.min}–${limits.max} px.`;if(w*h>3840*2160)return 'At most 3840 × 2160 pixels.';return '';}

function Row({label,hint,children}:{label:string;hint?:React.ReactNode;children:React.ReactNode}){return <div className="vo-row"><div className="vo-label">{label}</div><div className="vo-control">{children}{hint&&<p className="field-hint">{hint}</p>}</div></div>;}
/** Radio chips; a choice that would be refused is disabled and says why. */
function Chips<T extends string|number>({value,options,onPick,label,disabled={},prefix}:{value:T;options:Array<[T,string]>;onPick:(v:T)=>void;label:string;disabled?:Record<string,string>;prefix?:string}){
 return <div className="chip-group" role="radiogroup" aria-label={label}>{options.map(([key,name])=>{const why=prefix?disabled[`${prefix}:${key}`]:undefined;return <button type="button" key={String(key)} className="chip" role="radio" aria-checked={value===key} disabled={!!why&&value!==key} title={why} onClick={()=>onPick(key)}>{name}</button>;})}</div>;
}

/**
 * Video output (owner, 2026-10-01): size, shape, frame rate, preview quality, enhancement and encoder, saved automatically
 * for this project; a sample comparison before committing; and whether this PC can handle each stage. Nothing here starts
 * processing until "Try on a sample" or "Create new video version".
 */
export default function VideoOutput({projectId,request,approved}:{projectId:string;request:Request;approved:{versionId:string}|null}){
 const [state,setState]=useState<OutputState|null>(null),[draft,setDraft]=useState<Settings|null>(null),[pc,setPc]=useState<Assessment|null>(null),[status,setStatus]=useState<'saved'|'saving'|'error'|''>(''),[error,setError]=useState('');
 const load=useCallback(async()=>{try{const s=await request<OutputState>(`/api/projects/${projectId}/output`);setState(s);setDraft(d=>d??s.settings);return s;}catch(e){setError(e instanceof Error?e.message:'Could not read the output settings.');return null;}},[projectId,request]);
 useEffect(()=>{setDraft(null);void load();},[load]);
 const assess=useCallback(()=>{void request<Assessment>(`/api/projects/${projectId}/output/assess`,{method:'POST',body:JSON.stringify({purpose:'OUTPUT_VERSION'})}).then(setPc,()=>setPc(null));},[projectId,request]);
 useEffect(()=>{if(state)assess();},[state?.settings.savedAt,assess]);// eslint-disable-line react-hooks/exhaustive-deps
 // Every change is saved automatically (shortly after the last click); an invalid custom size is not saved until fixed.
 const timer=useRef<ReturnType<typeof setTimeout>|null>(null);
 const change=(patch:Partial<Settings>)=>{if(!draft||!state)return;const next={...draft,...patch};if(next.fps<=30&&next.motion==='INTERPOLATE')next.motion='REPEAT';if(next.enhancement.preset==='OFF'&&next.enhancement.method==='RESTORE')next.enhancement={...next.enhancement,method:'FINISH'};setDraft(next);setError('');
  const problem=customProblem(next,state.limits);if(problem){setStatus('error');setError(problem);return;}
  setStatus('saving');if(timer.current)clearTimeout(timer.current);
  timer.current=setTimeout(()=>{const {savedAt:_s,...body}=next;void request<OutputState>(`/api/projects/${projectId}/output`,{method:'POST',body:JSON.stringify(body)}).then(s=>{setState(s);setStatus('saved');},e=>{setStatus('error');setError(e instanceof Error?e.message:'Could not save.');});},500);};
 if(!state||!draft)return <section className="simple-card video-output"><header><h2>Video output</h2></header><p className="field-hint">{error||'Loading…'}</p></section>;
 const {w,h,pw,ph,master}=sizeOf(draft),e=draft.enhancement,verdict=pc?VERDICT[pc.verdict]:null,disabled=state.disabled;
 const setEnh=(preset:Enhancement['preset'])=>{const p=state.enhancementPresets[preset];change({enhancement:{preset,denoise:p.denoise,sharpen:p.sharpen,method:preset==='OFF'?'FINISH':e.method}});};
 const processing=e.preset==='OFF'?'no enhancement':`${e.preset.toLowerCase()} ${e.method==='RESTORE'?'learned restoration (checked)':'finishing'} of the recorded screen, sharpening ≤ ${e.sharpen.toFixed(2)}, denoise ${e.denoise.toLowerCase()}`;
 return <section className="simple-card simple-card-open video-output" aria-labelledby="video-output-title">
  <header><h2 id="video-output-title">Video output</h2><span className={`vo-save vo-save-${status||'idle'}`}>{status==='saving'?'Saving…':status==='saved'?'Saved ✓':status==='error'?'Not saved':'Saved automatically'}</span></header>
  <p className="vo-summary">Final video <strong>{w} × {h} · {draft.fps} fps</strong> <span className="field-hint">· {processing} · encoder {draft.acceleration==='GPU'?state.backends.hardwareEncoder??'GPU':'CPU (libx264)'} · first preview {pw} × {ph}</span></p>
  <Row label="Resolution"><Chips label="Resolution" value={draft.preset} options={SIZES} disabled={disabled} prefix="preset" onPick={preset=>change({preset,...(preset==='CUSTOM'&&!draft.customWidth?{customWidth:w,customHeight:h}:{})})}/>
   {draft.preset==='CUSTOM'&&<div className="vo-custom"><input aria-label="Width" type="number" min={state.limits.min} max={state.limits.max} step={2} value={draft.customWidth??''} onChange={ev=>change({customWidth:Number(ev.target.value)})}/><span>×</span><input aria-label="Height" type="number" min={state.limits.min} max={state.limits.max} step={2} value={draft.customHeight??''} onChange={ev=>change({customHeight:Number(ev.target.value)})}/><span className="field-hint">even numbers, {state.limits.min}–{state.limits.max} px</span></div>}</Row>
  {draft.preset!=='CUSTOM'&&<Row label="Shape" hint={master?'Same framing as your edit: the picture fills the frame, nothing is shrunk or cropped.':'Another shape: your 16:9 edit is placed inside it with margins (nothing is cropped). It needs its own look before use.'}><Chips label="Shape" value={draft.aspect} options={SHAPES} disabled={disabled} prefix="aspect" onPick={aspect=>change({aspect})}/></Row>}
  <Row label="Frame rate" hint={cadence(draft.fps,draft.motion)}><Chips label="Frame rate" value={draft.fps} options={FPS} disabled={disabled} prefix="fps" onPick={fps=>change({fps})}/>
   {draft.fps>30&&<div className="vo-custom"><Chips label="Motion" value={draft.motion} options={[['REPEAT','Repeat frames'],['INTERPOLATE','Interpolate motion']]} disabled={disabled} prefix="motion" onPick={motion=>change({motion})}/>{draft.motion==='INTERPOLATE'&&<span className="field-hint">Synthesizes frames: can warp text and the cursor; it is checked and flagged, and is slow. Try a sample first.</span>}</div>}</Row>
  <Row label="Preview" hint="The first preview is what you review in step 4 before making versions."><Chips label="Preview" value={draft.previewQuality} options={[['STANDARD','Fast (up to 1080p)'],['FULL','Same as final']]} onPick={previewQuality=>change({previewQuality})}/></Row>
  <Row label="Enhancement" hint={e.preset==='OFF'?'Optional. Applied only to the recorded screen (never to captions, logos or highlights) when you create a version. No AI service, nothing uploaded.':<>{state.enhancementPresets[e.preset]?.detail} Applied when you create a version; <strong>try it on a sample first</strong>. It makes existing edges clearer — it cannot recover detail the recording never had.</>}>
   <Chips label="Enhancement" value={e.preset} options={[['OFF','Off'],['GENTLE','Gentle'],['STRONG','Strong']]} onPick={setEnh}/>
   {e.preset!=='OFF'&&<div className="vo-enh-options">
    <label className="vo-inline">Sharpening limit <input type="range" min={0} max={1} step={0.05} value={e.sharpen} onChange={ev=>change({enhancement:{...e,sharpen:Number(ev.target.value)}})}/> {e.sharpen.toFixed(2)} <span className="field-hint">(lowered automatically where it would cause halos; 0 = none)</span></label>
    <div className="vo-inline">Denoise <Chips label="Denoise" value={e.denoise} options={[['AUTO','Auto'],['OFF','Off'],['ON','On']]} onPick={denoise=>change({enhancement:{...e,denoise}})}/> <span className="field-hint">{e.denoise==='AUTO'?'Only if noise is measured (clean screen recordings are left alone).':e.denoise==='ON'?'Spatial only, so changing numbers and scrolling do not smear.':'Never.'}</span></div>
    <div className="vo-inline">Method <Chips label="Method" value={e.method} options={[['FINISH','Finishing'],['RESTORE','Learned restoration']]} disabled={disabled} prefix="method" onPick={method=>change({enhancement:{...e,method}})}/></div>
    {e.method==='RESTORE'&&<p className="field-hint vo-warning">Learned restoration ({state.backends.restoration.backend}, {state.backends.restoration.model}, on this PC's graphics) can invent plausible detail. It is checked against your recording and refused wherever letters, digits, dates, prices or chart lines would change — then finishing is used instead. Missing information cannot be guaranteed recoverable.</p>}
   </div>}</Row>
  <Row label="Encoder" hint={draft.acceleration==='GPU'?`Final encode on ${state.backends.hardwareEncoder??'the GPU'} (faster; intermediate steps stay on the CPU at near-lossless quality).`:'libx264 on the CPU with a bounded number of threads.'}><Chips label="Encoder" value={draft.acceleration} options={[['CPU','CPU'],['GPU',`GPU${state.backends.hardwareEncoder?` (${state.backends.hardwareEncoder})`:''}`]]} disabled={disabled} prefix="acceleration" onPick={acceleration=>change({acceleration})}/></Row>
  <Row label="This PC">{!pc?<span className="field-hint">Checking…</span>:<div className={`vo-pc assess-${verdict![1]}`}>
   <p><strong>{verdict![0]}</strong>{pc.reasons[0]?<span className="field-hint"> — {pc.reasons[0]}</span>:null}{pc.totalProjectedSeconds!==null?<span className="field-hint"> · about {dur(pc.totalProjectedSeconds)} (measured on this PC)</span>:null}</p>
   {pc.recommendations.length>0&&<p className="field-hint">Suggestion: {pc.recommendations.join(' ')}</p>}
   <details><summary>Details per stage</summary>
    <table className="vo-stage-table"><thead><tr><th>Stage</th><th>Runs on</th><th>Settings</th><th>Memory</th><th>Disk</th><th>Time</th></tr></thead><tbody>
     {pc.stages.map((s,i)=><tr key={i}><td>{s.label}</td><td>{s.backend}</td><td>{s.settings}</td><td>{mb(s.memoryBytes)}</td><td>{mb(s.diskBytes)}</td><td>{s.projectedSeconds!==null?<span title={s.calibration?`${s.calibration.secondsPerUnit} s per ${s.calibration.unit.toLowerCase().replace('_',' ')} — ${s.calibration.sample}, ${new Date(s.calibration.measuredAt).toLocaleString()}`:''}>{dur(s.projectedSeconds)}</span>:'not measured'}</td></tr>)}
    </tbody></table>
    <p className="field-hint">{pc.machine.cpu} · {pc.machine.logicalCores} cores · {gb(pc.machine.freeMemoryBytes)} of {gb(pc.machine.totalMemoryBytes)} memory free · {gb(pc.machine.freeDiskBytes)} disk free · FFmpeg {pc.capabilities.ffmpeg.version.split(' ')[0]}{pc.capabilities.renderer.browser?'':' · no Chrome/Edge found'} · graphics: {pc.capabilities.gpu.detected?pc.capabilities.gpu.names.join(', '):'not detected'}. {pc.capabilities.gpu.note}</p>
    <p className="field-hint">{pc.uncertainty}</p>
   </details>
  </div>}</Row>
  {error&&<p className="error-text" role="alert">{error}</p>}
  <RecordingUpscale projectId={projectId} request={request} saving={status==='saving'||status==='error'}/>
  {approved&&<SampleCompare projectId={projectId} request={request} versionId={approved.versionId} saving={status==='saving'||status==='error'} savedAt={state.settings.savedAt}/>}
  <OutputVersions projectId={projectId} request={request} approved={approved} saving={status==='saving'||status==='error'} savedAt={state.settings.savedAt} summary={`${w} × ${h} · ${draft.fps} fps${e.preset!=='OFF'?` · ${e.preset.toLowerCase()} enhancement`:''}`}/>
 </section>;
}
