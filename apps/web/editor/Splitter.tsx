import {useState} from 'react';

/** A remembered panel size (per browser; a convenience only). */
export function usePanelSize(key:string,fallback:number):[number,(v:number)=>void,()=>void]{
 const read=()=>{try{const v=Number(localStorage.getItem(`avf-size-${key}`));return Number.isFinite(v)&&v>0?v:fallback;}catch{return fallback;}};
 const [size,setSize]=useState(read);
 const set=(v:number)=>{setSize(v);try{localStorage.setItem(`avf-size-${key}`,String(Math.round(v)));}catch{/* per-viewer convenience */}};
 const reset=()=>{setSize(fallback);try{localStorage.removeItem(`avf-size-${key}`);}catch{/* ignore */}};
 return [size,set,reset];
}

/**
 * A draggable border between two parts of the editor (ADR-031). `measure` turns the pointer position into the new size
 * of the part it controls; the size is clamped and remembered. Double-click restores the default.
 */
export function Splitter({axis,measure,min,max,onSize,onReset,label}:{axis:'x'|'y';measure:(e:PointerEvent)=>number;min:number;max:()=>number;onSize:(v:number)=>void;onReset:()=>void;label:string}){
 const start=(e:React.PointerEvent)=>{
  e.preventDefault();const bar=e.currentTarget as HTMLElement;bar.setPointerCapture(e.pointerId);document.body.classList.add(axis==='x'?'ed-resizing-x':'ed-resizing-y');
  const move=(m:PointerEvent)=>onSize(Math.round(Math.max(min,Math.min(max(),measure(m)))));
  const up=()=>{bar.removeEventListener('pointermove',move);bar.removeEventListener('pointerup',up);document.body.classList.remove('ed-resizing-x','ed-resizing-y');};
  bar.addEventListener('pointermove',move);bar.addEventListener('pointerup',up);
 };
 return <div className={`ed-splitter ed-splitter-${axis}`} role="separator" aria-orientation={axis==='x'?'vertical':'horizontal'} aria-label={label} title={`${label} — drag to resize, double-click to reset`} onPointerDown={start} onDoubleClick={onReset}/>;
}
