import {useEffect,useState} from 'react';
import {MOTION_PRESETS,MOTION_PRESET_LABELS,presetDefaults,type MotionPreset,type MotionSettings} from '../../../packages/timeline/motion';

const ABOUT:Record<MotionPreset,string>={
 CLEAN_2D:'Flat, calm and readable: smooth close views that glide from one element to the next, light spotlight, no tilt.',
 LUXURY_25D:'Premium trailer: the screen floats on a tilted 2.5D plane, highlighted elements lift off the page with a glowing glass border, signal trails, pages build themselves in, rich sound.',
 HYBRID:'A light 2.5D tilt on wide shots (flat for every close-up), pop-out highlights and trails, regular sound.',
};
type Section='cameraConfig'|'spotlightConfig'|'pacingConfig'|'audioConfig';

/**
 * Motion look: one preset per project — Clean 2D walkthrough, Luxury 2.5D trailer or Hybrid — with
 * every setting adjustable underneath. Close-ups always use the recording's own pixels; nothing is generated.
 */
export function MotionLook({value,onChange}:{value:MotionSettings|undefined;onChange:(next:MotionSettings)=>void}){
 // The saved brand colour is what a film uses when it has no override (Settings → Brand), so the picker starts from it.
 const [brandPrimary,setBrandPrimary]=useState<string|null>(null);
 useEffect(()=>{void fetch('/api/brand').then(r=>r.ok?r.json():null).then((b:{primary?:string}|null)=>setBrandPrimary(b?.primary??null)).catch(()=>{});},[]);
 const preset=value?.preset??'CLEAN_2D',base=presetDefaults(preset);
 const get=<S extends Section,K extends keyof typeof base[S]>(s:S,k:K):typeof base[S][K]=>((value?.[s] as Record<string,unknown>|undefined)?.[k as string] as typeof base[S][K]|undefined)??base[s][k];
 const put=(s:Section,k:string,v:unknown)=>onChange({...(value??{preset}),preset,[s]:{...(value?.[s] as object|undefined),[k]:v}} as MotionSettings);
 const check=(s:Section,k:string,label:string)=><label className="simple-check"><input type="checkbox" checked={!!get(s,k as never)} onChange={e=>put(s,k,e.target.checked)}/> {label}</label>;
 const range=(s:Section,k:string,label:string,min:number,max:number,step:number,show:(v:number)=>string)=>{const v=Number(get(s,k as never));return <label className="simple-field">{label}: <strong>{show(v)}</strong><input type="range" min={min} max={max} step={step} value={v} onChange={e=>put(s,k,Number(e.target.value))}/></label>;};
 const tilt=get('cameraConfig','enable3DTilt'),angles={...base.cameraConfig.tiltAngles,...value?.cameraConfig?.tiltAngles};
 return <div className="simple-field">
  <span>Motion look</span>
  <div className="chip-group" role="radiogroup" aria-label="Motion look">{MOTION_PRESETS.map(p=><button type="button" key={p} className="chip" role="radio" aria-checked={preset===p} onClick={()=>onChange({preset:p,...(value?.brandColors?{brandColors:value.brandColors}:{})})}>{MOTION_PRESET_LABELS[p]}</button>)}</div>
  <span className="field-hint">{ABOUT[preset]} Close-ups always crop the recording's own pixels, so every number and word stays exact.</span>
  <details className="simple-more"><summary>Fine-tune the motion</summary>
   {range('cameraConfig','minScale','Close-up size from',1,3,0.05,v=>`${Math.round(v*100)} %`)}
   {range('cameraConfig','maxScale','Close-up size up to',1,3,0.05,v=>`${Math.round(v*100)} %`)}
   {range('cameraConfig','glideGapMs','Glide between close views when they are closer than',0,8000,250,v=>v?`${(v/1000).toFixed(2)} s`:'off')}
   {check('cameraConfig','enable3DTilt','2.5D tilted plane (flattens for every close-up)')}
   {tilt&&<>
    <label className="simple-field">Tilt down (pitch): <strong>{angles.pitch}°</strong><input type="range" min={0} max={18} step={1} value={angles.pitch} onChange={e=>put('cameraConfig','tiltAngles',{...angles,pitch:Number(e.target.value)})}/></label>
    <label className="simple-field">Turn (yaw): <strong>{angles.yaw}°</strong><input type="range" min={-12} max={12} step={1} value={angles.yaw} onChange={e=>put('cameraConfig','tiltAngles',{...angles,yaw:Number(e.target.value)})}/></label>
    <label className="simple-field">Slow drift: <strong>{angles.drift}°</strong><input type="range" min={0} max={4} step={0.5} value={angles.drift} onChange={e=>put('cameraConfig','tiltAngles',{...angles,drift:Number(e.target.value)})}/></label>
    {range('cameraConfig','edgeBlur','Edge depth blur',0,1,0.05,v=>`${Math.round(v*100)} %`)}
   </>}
   {check('spotlightConfig','enableZPopout','Highlighted element lifts off the page (pop-out card)')}
   {get('spotlightConfig','enableZPopout')&&<>
    {range('spotlightConfig','backdropDimOpacity','Dim behind it',0,0.8,0.01,v=>`${Math.round(v*100)} %`)}
    {range('spotlightConfig','popScale','Lift size',1,1.25,0.01,v=>`${Math.round(v*100)} %`)}
    {range('spotlightConfig','borderGlowIntensity','Border glow',0,1,0.05,v=>`${Math.round(v*100)} %`)}
   </>}
   {check('spotlightConfig','enableFlowLines','Glowing trail from one marked element to the next')}
   {check('spotlightConfig','enableRevealHooks','Just-loaded pages, charts and tables build themselves in')}
   {range('pacingConfig','maxIdleGapMs','Cut blank screens and idle waits longer than',500,6000,100,v=>`${(v/1000).toFixed(1)} s`)}
   {range('pacingConfig','dropdownSpeedMultiplier','Speed of typing, menus and dropdowns',0.5,2,0.05,v=>`${v.toFixed(2)}×`)}
   {check('pacingConfig','hideSpeedBadges','Hide the “2×” speed badge')}
   {range('audioConfig','bgmVolume','Music level',0.05,1,0.05,v=>`${Math.round(v*100)} %`)}
   {check('audioConfig','enableAutoSFX','Automatic sound: whoosh on fast camera moves, click on presses, impact on big transitions, riser into the end card')}
   <label className="simple-field">Override the brand colour for this film <span className="small-muted">{value?.brandColors?.primary?'this film only':'now: your main colour from Settings → Brand'}</span>
    <span style={{display:'flex',gap:8,alignItems:'center'}}><input type="color" value={value?.brandColors?.primary??brandPrimary??'#34dbc0'} onChange={e=>onChange({...(value??{preset}),brandColors:{...value?.brandColors,primary:e.target.value}})}/>{value?.brandColors?.primary&&<button type="button" className="text-button" onClick={()=>{const {primary:_p,...rest}=value.brandColors??{};onChange({...value,brandColors:Object.keys(rest).length?rest:undefined});}}>Use brand settings</button>}</span>
   </label>
   <button type="button" className="text-button" onClick={()=>onChange({preset})}>Reset to {MOTION_PRESET_LABELS[preset]}</button>
  </details>
  <span className="field-hint">Applies to the next video the Director makes (and to videos you build by hand).</span>
 </div>;
}
