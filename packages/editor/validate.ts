import {starts,segmentDuration,type EditSegment} from './timeline.js';

/**
 * The renderer's layout rules (packages/timeline/compile.ts) checked while editing (ADR-031), so the owner sees a clear
 * reason and the effect to fix instead of a failed save. The server's compile stays the final authority.
 */
export interface CheckedEffect {id:string;op:string;startUs:number;endUs:number;text?:string|null;assetId?:string|null;contentKind?:string|null;owner?:boolean;changedText?:boolean}
export interface EditProblem {id:string;message:string}

export const TOP_LANE=['text.title','text.chapter'],LOWER_LANE=['text.lower_third','text.cta','text.subtitle'];
const CAMERA=['visual.fit','visual.reframe','visual.zoom','visual.pan','motion.keyframes'],ANNOTATIONS=['visual.highlight','visual.arrow','visual.dim_surroundings','visual.callout'];
const PROHIBITED=/\b(?:guaranteed?\s+(?:future\s+)?(?:profits?|returns?)|risk[- ]free|no\s+risk|always\s+wins?|outperform|win\s+rate|profitability|accuracy)\b/i;
const overlaps=(a:{startUs:number;endUs:number},b:{startUs:number;endUs:number})=>a.startUs<b.endUs&&b.startUs<a.endUs;

/** Why owner text cannot be shown as creative text, or null. */
export function textProblem(text:string,op:string):string|null{
 if(/[0-9٠-٩۰-۹%]/.test(text))return 'Numbers and percentages need a checked fact — write it in words, or ask the Director.';
 if(PROHIBITED.test(text))return 'Performance claims (profits, win rate, accuracy…) need a checked fact — ask the Director.';
 if(op==='visual.callout'&&(text.length>64||text.split(/\s+/).some(w=>w.length>18)))return 'A callout fits at most 64 characters and 18 per word.';
 return null;
}

export function checkEdit(effects:readonly CheckedEffect[],segments:readonly EditSegment[]):EditProblem[]{
 const out:EditProblem[]=[],at=starts(segments);
 const lane=(ops:string[],message:string)=>{const list=effects.filter(e=>ops.includes(e.op));list.forEach((e,i)=>{const other=list.slice(i+1).find(o=>overlaps(e,o));if(other)out.push({id:other.owner?other.id:e.id,message});});};
 lane(TOP_LANE,'Only one title or step label can show at a time — move one of them.');
 lane(LOWER_LANE,'Only one caption or end card can show at a time — move one of them.');
 const cams=effects.filter(e=>CAMERA.includes(e.op));cams.forEach((e,i)=>{const other=cams.slice(i+1).find(o=>o.assetId===e.assetId&&overlaps(e,o));if(other)out.push({id:other.owner?other.id:e.id,message:'Two zooms overlap — move one so they follow each other.'});});
 for(const e of effects.filter(x=>x.assetId&&(CAMERA.includes(x.op)||ANNOTATIONS.includes(x.op)))){
  // The effect's recording must be on screen for its whole length.
  let covered=e.startUs;for(const [i,s] of segments.entries()){if(s.assetId!==e.assetId)continue;const a=at[i],b=a+segmentDuration(s);if(a<=covered&&b>covered)covered=b;}
  if(covered<e.endUs)out.push({id:e.id,message:'This effect runs past the end of its recording’s footage — shorten it or move it.'});
 }
 const notes=effects.filter(e=>ANNOTATIONS.includes(e.op));for(const e of notes)if(notes.filter(o=>o.startUs<=e.startUs&&o.endUs>e.startUs).length>8){out.push({id:e.id,message:'At most eight highlights, spotlights and callouts can show together.'});break;}
 for(const e of effects)if((e.owner||e.changedText)&&e.text){const p=textProblem(e.text,e.op);if(p)out.push({id:e.id,message:p});}
 return out;
}

/** The first start time at or after `fromUs` where an effect of this kind fits without breaking a lane rule. */
export function freeSlot(effects:readonly CheckedEffect[],op:string,fromUs:number,lengthUs:number,endUs:number):number{
 const ops=TOP_LANE.includes(op)?TOP_LANE:LOWER_LANE.includes(op)?LOWER_LANE:CAMERA.includes(op)?CAMERA:null;if(!ops)return fromUs;
 const busy=effects.filter(e=>ops.includes(e.op)).sort((a,b)=>a.startUs-b.startUs);let t=fromUs;
 for(const e of busy)if(overlaps({startUs:t,endUs:t+lengthUs},e))t=e.endUs;
 return t+lengthUs<=endUs?t:fromUs;
}
