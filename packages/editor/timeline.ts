/**
 * Owner timeline editing (ADR-031): pure arithmetic shared by the browser editor and the server, so both agree exactly.
 * Times are microseconds. Output time is the edited video's clock; source time is a recording's own clock.
 * Effects and narration follow their footage: a time is carried to the edited clock through the source moment it shows.
 */
export interface EditSegment {assetId:string;inUs:number;outUs:number;rate:number;holdUs?:number;enter?:'FADE'|'DIP'|'SLIDE'|'WIPE'|'IRIS'|'WHIP'|'ZOOM'|'BLUR';enterMs?:number}
export interface Timed {startUs:number;endUs:number}

export const MIN_SEGMENT_US=100_000;
export const RATES=[0.25,0.5,0.75,1,1.25,1.5,2,3,4] as const;

export const segmentDuration=(s:EditSegment)=>s.holdUs!=null?s.holdUs:Math.round((s.outUs-s.inUs)/s.rate);
export function starts(segments:readonly EditSegment[]){const out:number[]=[];let t=0;for(const s of segments){out.push(t);t+=segmentDuration(s);}return out;}
export const totalDuration=(segments:readonly EditSegment[])=>segments.reduce((n,s)=>n+segmentDuration(s),0);

/** The segment shown at an output time (the last one at or past the end) and the offset into it. */
export function locate(segments:readonly EditSegment[],tUs:number){
 const at=starts(segments);let i=segments.length-1;for(let k=0;k<segments.length;k++){if(tUs<at[k]+segmentDuration(segments[k])){i=k;break;}}
 i=Math.max(0,i);return {index:i,startUs:at[i]??0,offsetUs:Math.max(0,tUs-(at[i]??0))};
}
/** Source moment shown at an output time. */
export function sourceAt(segments:readonly EditSegment[],tUs:number){
 const {index,offsetUs}=locate(segments,tUs),s=segments[index];if(!s)return null;
 return {index,assetId:s.assetId,sourceUs:s.holdUs!=null?s.inUs:Math.min(s.outUs,s.inUs+Math.round(offsetUs*s.rate))};
}

// ── edits (each returns a new array; the input is never changed) ─────────────────────────────────────────────

/** Splits the segment under the playhead into two; nothing changes when the cut would leave a sliver. */
export function splitAt(segments:readonly EditSegment[],tUs:number):EditSegment[]{
 const {index,offsetUs}=locate(segments,tUs),s=segments[index];if(!s||s.holdUs!=null)return [...segments];
 const cut=s.inUs+Math.round(offsetUs*s.rate);if(cut-s.inUs<MIN_SEGMENT_US||s.outUs-cut<MIN_SEGMENT_US)return [...segments];
 const {enter:_enter,enterMs:_enterMs,...rest}=s;return [...segments.slice(0,index),{...s,outUs:cut},{...rest,inUs:cut},...segments.slice(index+1)];
}
/** Removes an output range, closing the gap (ripple). At least one short segment always remains. */
export function removeRange(segments:readonly EditSegment[],fromUs:number,toUs:number):EditSegment[]{
 let next=splitAt(splitAt(segments,toUs),fromUs);const at=starts(next);
 const kept=next.filter((s,i)=>{const mid=at[i]+segmentDuration(s)/2;return mid<fromUs||mid>=toUs;});
 return kept.length?kept:[...segments];
}
export const removeSegment=(segments:readonly EditSegment[],index:number):EditSegment[]=>segments.length>1?segments.filter((_,i)=>i!==index):[...segments];
export function setRate(segments:readonly EditSegment[],index:number,rate:number):EditSegment[]{
 return segments.map((s,i)=>i===index&&s.holdUs==null?{...s,rate:Math.max(0.25,Math.min(4,rate))}:s);
}
/** Moves one edge of a segment by an output-time delta, within its recording and the minimum length. */
export function trimEdge(segments:readonly EditSegment[],index:number,edge:'in'|'out',deltaOutUs:number,sourceDurationUs:number):EditSegment[]{
 return segments.map((s,i)=>{
  if(i!==index)return s;
  if(s.holdUs!=null){const hold=Math.max(MIN_SEGMENT_US,Math.min(10_000_000,s.holdUs+(edge==='out'?deltaOutUs:-deltaOutUs)));return {...s,holdUs:hold};}
  const d=Math.round(deltaOutUs*s.rate);
  return edge==='in'?{...s,inUs:Math.max(0,Math.min(s.outUs-MIN_SEGMENT_US,s.inUs+d))}:{...s,outUs:Math.min(sourceDurationUs,Math.max(s.inUs+MIN_SEGMENT_US,s.outUs+d))};
 });
}

// ── carrying times to the edited clock ──────────────────────────────────────────────────────────────────────

interface Piece {a:number;b:number;c:number;scale:number}
/** Old-output → new-output pieces: every stretch of footage that both timelines show. */
export function timeMap(before:readonly EditSegment[],after:readonly EditSegment[]){
 const sa=starts(before),sb=starts(after),pieces:Piece[]=[];
 after.forEach((n,j)=>before.forEach((o,i)=>{
  if(o.assetId!==n.assetId)return;
  if(o.holdUs!=null){if(n.holdUs==null&&o.inUs>=n.inUs&&o.inUs<n.outUs)pieces.push({a:sa[i],b:sa[i]+o.holdUs,c:sb[j]+Math.round((o.inUs-n.inUs)/n.rate),scale:0});else if(n.holdUs!=null&&n.inUs===o.inUs)pieces.push({a:sa[i],b:sa[i]+o.holdUs,c:sb[j],scale:Math.min(1,n.holdUs/o.holdUs)});return;}
  if(n.holdUs!=null){if(n.inUs>=o.inUs&&n.inUs<o.outUs){const a=sa[i]+Math.round((n.inUs-o.inUs)/o.rate);pieces.push({a,b:a+1,c:sb[j],scale:0});}return;}
  const s0=Math.max(o.inUs,n.inUs),s1=Math.min(o.outUs,n.outUs);if(s1<=s0)return;
  pieces.push({a:sa[i]+Math.round((s0-o.inUs)/o.rate),b:sa[i]+Math.round((s1-o.inUs)/o.rate),c:sb[j]+Math.round((s0-n.inUs)/n.rate),scale:o.rate/n.rate});
 }));
 pieces.sort((x,y)=>x.a-y.a||x.c-y.c);
 const end=totalDuration(after);
 /** prefer: where a time inside removed footage goes — the next kept moment, or the previous one. */
 return (t:number,prefer:'next'|'prev'='next'):number|null=>{
  // Several stretches can show the same moment (a held frame and the footage around it): prefer the one where time moves.
  const hit=pieces.filter(p=>t>=p.a&&t<p.b).sort((x,y)=>y.scale-x.scale||x.c-y.c)[0];if(hit)return Math.min(end,Math.round(hit.c+(t-hit.a)*hit.scale));
  if(prefer==='next'){const p=pieces.filter(p=>p.a>t).sort((x,y)=>x.a-y.a)[0];return p?p.c:null;}
  const p=pieces.filter(p=>p.b<=t).sort((x,y)=>y.b-x.b||y.scale-x.scale)[0];return p?Math.min(end,Math.round(p.c+(p.b-p.a)*p.scale)):null;
 };
}
/** A time range on the edited clock, or null when all of its footage was removed. */
export function remapRange(map:ReturnType<typeof timeMap>,r:Timed):Timed|null{
 const s=map(r.startUs,'next'),e=map(Math.max(r.startUs,r.endUs-1),'prev');if(s==null||e==null)return null;const end=e+1;return end-s>=MIN_SEGMENT_US/2?{startUs:s,endUs:end}:null;
}

export interface NarrationLine {id:string;outputStartUs:number;outputEndUs:number}
/**
 * Narration keeps its spoken length; its start follows its footage (or the next kept moment when that footage was cut).
 * Lines never overlap: a line that would start inside the previous one waits for it. Lines whose footage is all gone
 * after the end of the edit are dropped. Returns the new placements and the ids that moved or were dropped.
 */
export function placeNarration<T extends NarrationLine>(lines:readonly T[],map:ReturnType<typeof timeMap>,endUs:number,fixed:Readonly<Record<string,number>>={}){
 const placed:T[]=[],moved:string[]=[],dropped:string[]=[];let prevEnd=0;
 // Owner-placed lines (fixed, already on the edited clock) keep their place; the rest follow their footage.
 const wanted=lines.map(line=>({line,at:fixed[line.id]??map(line.outputStartUs,'next')}));
 for(const {line,at:exact} of wanted.sort((a,b)=>(a.at??Infinity)-(b.at??Infinity))){
  const length=line.outputEndUs-line.outputStartUs;
  if(exact==null||exact>=endUs){dropped.push(line.id);continue;}
  const start=Math.max(exact,prevEnd);if(start!==exact||(fixed[line.id]==null&&map(line.outputStartUs,'prev')!==exact))moved.push(line.id);
  placed.push({...line,outputStartUs:start,outputEndUs:start+length});prevEnd=start+length;
 }
 return {lines:placed,moved,dropped,overrunUs:Math.max(0,prevEnd-endUs)};
}
