import type {LiveEffect,Tune} from './LiveScreen';

/**
 * The settings of the selected effect. Each control
 * writes the effect's tune (the renderer reads the same fields); empty = the standard look. Sliders preview while dragging
 * and save on release; "Standard settings" clears them.
 */
type Set=(patch:{tune?:Tune|null;sound?:string;gainDb?:number;direction?:string},final?:boolean)=>void;
const CAMERA=['visual.zoom','visual.pan','visual.reframe','motion.keyframes'],MARKS=['visual.highlight','visual.callout','visual.arrow','visual.click','visual.dim_surroundings'],TEXTS=['text.title','text.chapter','text.lower_third','text.cta'];
export const SOUNDS:[string,string][]=[['CLICK','Click'],['WHOOSH','Whoosh'],['SWOOSH_DOWN','Swoosh down'],['POP','Pop'],['DING','Ding'],['RISE','Rise'],['TYPING','Typing'],['IMPACT','Impact']];
const MOTIONS:[string,string][]=[['FADE','Fade'],['RISE','Rise up'],['SLIDE','Slide in'],['POP','Pop'],['TYPE','Typewriter'],['BLUR','Blur in'],['NONE','None']];

export function TuneEditor({effect,editable,set}:{effect:LiveEffect;editable:boolean;set:Set}){
 const t=effect.tune??{},op=effect.op;
 const put=(patch:Partial<Tune>,final=true)=>{const next:Tune={...t,...patch};for(const k of Object.keys(next) as (keyof Tune)[])if(next[k]===undefined||next[k]===null)delete next[k];set({tune:next},final);};
 const Range=({label,k,min,max,step,fallback,unit='',scale=1}:{label:string;k:keyof Tune;min:number;max:number;step:number;fallback:number;unit?:string;scale?:number})=>{const v=(t[k] as number|undefined)??fallback;
  return <label className="simple-field">{label} · {(v*scale).toFixed(step*scale<1?(step*scale<0.1?2:1):0)}{unit}{t[k]===undefined?' (standard)':''}<input type="range" min={min} max={max} step={step} value={v} disabled={!editable} onChange={e=>put({[k]:Number(e.target.value)} as Partial<Tune>,false)} onPointerUp={e=>put({[k]:Number((e.target as HTMLInputElement).value)} as Partial<Tune>)}/></label>;};
 const Pick=({label,k,options}:{label:string;k:keyof Tune;options:[string,string][]})=><label className="simple-field">{label}<select value={(t[k] as string|undefined)??''} disabled={!editable} onChange={e=>put({[k]:e.target.value||undefined} as Partial<Tune>)}><option value="">Standard</option>{options.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>;
 const Check=({label,k}:{label:string;k:keyof Tune})=><label className="tune-check"><input type="checkbox" checked={!!t[k]} disabled={!editable} onChange={e=>put({[k]:e.target.checked||undefined} as Partial<Tune>)}/> {label}</label>;
 const Colour=({label,k,fallback}:{label:string;k:keyof Tune;fallback:string})=><label className="tune-colour">{label}<input type="color" value={((t[k] as string|undefined)??fallback).slice(0,7)} disabled={!editable} onChange={e=>put({[k]:e.target.value} as Partial<Tune>,false)} onBlur={e=>put({[k]:e.target.value} as Partial<Tune>)}/>{t[k]!==undefined&&<button type="button" className="ed-link" disabled={!editable} onClick={()=>put({[k]:undefined} as Partial<Tune>)}>standard</button>}</label>;
 return <fieldset className="tune"><legend>Adjust</legend>
  {op==='audio.sfx'&&<>
   <label className="simple-field">Sound<select value={effect.sound??'CLICK'} disabled={!editable} onChange={e=>set({sound:e.target.value})}>{SOUNDS.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
   <label className="simple-field">Volume · {effect.gainDb??-12} dB<input type="range" min={-40} max={0} step={1} value={effect.gainDb??-12} disabled={!editable} onChange={e=>set({gainDb:Number(e.target.value)},false)} onPointerUp={e=>set({gainDb:Number((e.target as HTMLInputElement).value)})}/></label>
  </>}
  {CAMERA.includes(op)&&<>
   <Range label="Move in" k="easeInMs" min={0} max={3000} step={50} fallback={900} unit=" ms"/>
   <Range label="Move back out" k="easeOutMs" min={0} max={3000} step={50} fallback={800} unit=" ms"/>
   <Pick label="Motion curve" k="easing" options={[['SMOOTH','Smooth (ease in and out)'],['GENTLE','Gentle'],['SNAPPY','Snappy'],['LINEAR','Linear'],['BOUNCE','Slight overshoot'],['DECELERATE','Fast start, soft settle']]}/>
   <Check label="Stay close until the end (no move back out)" k="hold"/>
  </>}
  {MARKS.includes(op)&&<>
   {op==='visual.highlight'&&<Pick label="Shape" k="shape" options={[['ROUNDED','Rounded box'],['BOX','Square box'],['RING','Ring'],['PILL','Pill'],['UNDERLINE','Underline'],['BRACKETS','Corner brackets']]}/>}
   {op==='visual.arrow'&&<label className="simple-field">Points<select value={effect.direction??'left'} disabled={!editable} onChange={e=>set({direction:e.target.value})}><option value="left">from the right, pointing left</option><option value="right">from the left, pointing right</option><option value="up">from below, pointing up</option><option value="down">from above, pointing down</option></select></label>}
   {op!=='visual.dim_surroundings'&&<Colour label="Colour" k="color" fallback="#f4b552"/>}
   {op!=='visual.dim_surroundings'&&<Range label="Line thickness" k="thickness" min={1} max={14} step={0.5} fallback={op==='visual.arrow'?7:op==='visual.click'?4:3} unit=" px"/>}
   {(op==='visual.highlight'||op==='visual.dim_surroundings')&&<Range label="Darken around it" k="dim" min={0} max={0.9} step={0.05} fallback={op==='visual.dim_surroundings'?(effect.opacity??0.45):0.28} scale={100} unit=" %"/>}
   {op==='visual.highlight'&&<Range label="Glow" k="glow" min={0} max={1} step={0.05} fallback={0.33} scale={100} unit=" %"/>}
   {(op==='visual.arrow'||op==='visual.click')&&<Range label="Size" k="size" min={0.4} max={3} step={0.1} fallback={1} unit="×"/>}
   <Range label="Space around it" k="padding" min={0} max={40} step={1} fallback={op==='visual.arrow'?10:2} unit=" px"/>
   {op!=='visual.dim_surroundings'&&<Check label={op==='visual.arrow'?'Moves gently (off = still)':op==='visual.click'?'Repeats while shown':'Pulses'} k="pulse"/>}
  </>}
  {TEXTS.includes(op)&&<>
   <Range label="Text size" k="size" min={0.5} max={2.5} step={0.05} fallback={1} unit="×"/>
   <Colour label="Text colour" k="textColor" fallback="#ffffff"/>
   <Colour label="Panel colour" k="background" fallback="#111a26"/>
   <Colour label="Key-word colour" k="color" fallback="#f4b552"/>
   <Range label="Boldness" k="weight" min={300} max={900} step={50} fallback={600}/>
   <Range label="Corner rounding" k="radius" min={0} max={40} step={1} fallback={10} unit=" px"/>
   <Pick label="Alignment" k="align" options={[['LEFT','Left'],['CENTER','Centre'],['RIGHT','Right']]}/>
   <Pick label="Comes in" k="enter" options={MOTIONS}/>
   <Pick label="Goes out" k="exit" options={MOTIONS.filter(([v])=>v!=='TYPE')}/>
   <Range label="Animation length" k="animMs" min={0} max={2000} step={50} fallback={330} unit=" ms"/>
   <label className="tune-check"><input type="checkbox" checked={t.wordByWord!==false} disabled={!editable} onChange={e=>put({wordByWord:e.target.checked?undefined:false})}/> Words appear one by one</label>
   <p className="field-hint">Mark key words with *asterisks* to draw them in the key-word colour.</p>
  </>}
  {op==='visual.blur'&&<Range label="Blur strength" k="amount" min={1} max={40} step={1} fallback={8} unit=" px"/>}
  {op!=='audio.sfx'&&<Range label="Opacity" k="opacity" min={0.05} max={1} step={0.05} fallback={1} scale={100} unit=" %"/>}
  {op!=='audio.sfx'&&Object.keys(t).length>0&&<button type="button" className="ed-link" disabled={!editable} onClick={()=>set({tune:null})}>Standard settings</button>}
 </fieldset>;
}
