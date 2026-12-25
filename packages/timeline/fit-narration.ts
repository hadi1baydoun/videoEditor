import {compileTimeline,outputFrameToSources,TimelineError} from './compile.js';
import type {TimelinePlan,Operation} from './schemas.js';
import type {CompileContext,TimelineSource} from './types.js';

export interface FittableProduction {narrationMode:'NO_NARRATION'|'NARRATED';voiceId:string|null;segments:Array<{id:string;text:string;claimIds:string[];outputStartUs:number;outputEndUs:number}>;musicCandidateId:string|null;musicCues?:Array<{id:string;musicCandidateId:string;outputStartUs:number;outputEndUs:number;sourceOffsetUs:number;gainDb:number;fadeInUs:number;fadeOutUs:number}>}
export interface NarrationFit {
  plan:TimelinePlan;production:FittableProduction;segmentId:string;measuredDurationUs:number;
  insertion:{outputFrame:number;outputTimeUs:number;frames:number;durationUs:number;assetId:string;sourceTimeUs:number;sourceSha256:string};
  beforeDurationUs:number;afterDurationUs:number;scope:'EXPLICIT_HOLD_WITH_UNCHANGED_SPEECH';
  impacts:string[];
}
function fail(message:string):never{throw new TimelineError('NARRATION_FIT_UNSAFE',message);}
const us=(frame:number)=>Math.round(frame*1e6/30);
const frame=(time:number)=>Math.round(time*30/1e6);

/** Pure, bounded proposal. It never approves, truncates, time-stretches or sends speech. */
export function fitNarration(plan:TimelinePlan,sources:TimelineSource[],production:FittableProduction,segmentId:string,measuredDurationUs:number,context:CompileContext={}):NarrationFit{
  const compiled=compileTimeline(plan,sources,context),segment=production.segments.find(s=>s.id===segmentId);
  if(production.narrationMode!=='NARRATED'||!segment||!production.voiceId||!Number.isSafeInteger(measuredDurationUs)||measuredDurationUs<1)fail('An exact measured narration segment is required.');
  if(measuredDurationUs<=segment.outputEndUs-segment.outputStartUs)fail('This measured narration already fits its approved window.');
  const boundary=frame(segment.outputEndUs),at=us(boundary);
  if(Math.abs(at-segment.outputEndUs)>1||boundary<1||boundary>compiled.durationInFrames)fail('The narration boundary must coincide with a valid output frame.');
  const extraFrames=Math.ceil((measuredDurationUs-(segment.outputEndUs-segment.outputStartUs))*30/1e6)+1,extraUs=us(extraFrames);
  if(extraFrames>30*30)fail('More than thirty seconds of additional holding needs a Director revision.');
  const refs=outputFrameToSources(compiled.map,boundary-1);
  if(refs.length!==1||compiled.map.some(c=>c.splitPanel&&c.outputStartFrame<boundary&&c.outputEndFrame>=boundary)||compiled.transitions.some(t=>t.kind!=='CUT'&&t.startFrame<boundary&&t.endFrame>=boundary))fail('A split layout or overlapping transition cannot be frozen automatically. Request a Director revision.');
  const clip=compiled.map.find(c=>!c.splitPanel&&c.outputStartFrame<boundary&&c.outputEndFrame>=boundary);
  if(!clip)fail('The proposed hold has no unique source contributor.');
  const crossing=compiled.effects.filter(effect=>effect.startFrame<boundary&&effect.endFrame>=boundary);
  if(crossing.some(effect=>['visual.zoom','visual.pan','motion.keyframes','layout.split','text.subtitle'].includes(effect.operation.op)))fail('Motion, split layout or measured captions at this boundary require a separately reviewed Director timing revision.');
  if(compiled.audioTracks.length)fail('Plans containing audio operations need an explicit audio-aware Director revision.');
  const revision=structuredClone(compiled.plan),operations=revision.operations??[],used=new Set(operations.map(op=>op.id));
  let suffix=0;while(used.has(`fit_hold_${suffix}`)||used.has(`fit_split_${suffix}`)||used.has(`fit_concat_${suffix}`))suffix++;
  const prefix=`fit_${suffix}`,holdId=`fit_hold_${suffix}`,splitId=`fit_split_${suffix}`,holdClip=`${prefix}_hold_clip`;
  const added:Operation[]=[{id:holdId,op:'source.hold',version:1,dependsOn:[],params:{clipId:holdClip,assetId:clip.assetId,atUs:refs[0].sourceTimeUs,durationUs:extraUs}}];
  const order=compiled.map.filter(c=>!c.splitPanel).map(c=>c.clipId),index=order.indexOf(clip.clipId);
  let replacement:string[];
  if(boundary===clip.outputEndFrame)replacement=[clip.clipId,holdClip];
  else if(clip.kind==='HOLD')fail('An interior hold needs a separately reviewed hold-duration revision.');
  else{
    const splitAt=clip.inUs+Math.round((boundary-clip.outputStartFrame)*1e6/30*clip.rate),left=`${prefix}_left`,right=`${prefix}_right`;
    if(splitAt<=clip.inUs||splitAt>=clip.outUs)fail('The source split cannot preserve a nonempty frame-aware interval.');
    added.push({id:splitId,op:'source.split',version:1,dependsOn:[...clip.operationIds],params:{inputClipId:clip.clipId,atUs:splitAt,leftClipId:left,rightClipId:right}});replacement=[left,holdClip,right];
    for(const operation of operations)if(operation.op.startsWith('transition.')&&(operation.params as {afterClipId:string}).afterClipId===clip.clipId){(operation.params as {afterClipId:string}).afterClipId=right;operation.dependsOn.push(splitId);}
  }
  order.splice(index,1,...replacement);
  const shiftStart=(time:number)=>frame(time)>=boundary?time+extraUs:time;
  const shiftEnd=(time:number)=>frame(time)>=boundary?time+extraUs:time;
  // Motion keys are local offsets within their operation, so moving the whole
  // operation leaves those offsets unchanged. Crossing motion is rejected above.
  for(const operation of operations){const params=operation.params as {startUs?:number;endUs?:number};if(params.startUs!==undefined&&params.endUs!==undefined){params.startUs=shiftStart(params.startUs);params.endUs=shiftEnd(params.endUs);}}
  for(const highlight of revision.highlights){highlight.startUs=shiftStart(highlight.startUs);highlight.endUs=shiftEnd(highlight.endUs);}
  const concat=operations.find(op=>op.op==='source.concat');
  if(concat&&concat.op==='source.concat'){concat.params.clipIds=order;concat.dependsOn=[...new Set([...concat.dependsOn,...added.map(op=>op.id)])];}
  else added.push({id:`fit_concat_${suffix}`,op:'source.concat',version:1,dependsOn:added.map(op=>op.id),params:{clipIds:order}});
  revision.operations=[...operations,...added];
  const revisedProduction=structuredClone(production);
  for(const item of revisedProduction.segments){if(item.id===segmentId)item.outputEndUs+=extraUs;else if(item.outputStartUs>=segment.outputEndUs){item.outputStartUs+=extraUs;item.outputEndUs+=extraUs;}else if(item.outputEndUs>segment.outputEndUs)fail('Narration windows overlap the insertion boundary.');}
  // Music cues keep their source offset: later cues move with the hold and a cue spanning it plays on through it (its track length is re-measured by the mixer).
  for(const cue of revisedProduction.musicCues??[]){if(cue.outputStartUs>=segment.outputEndUs)cue.outputStartUs+=extraUs;if(cue.outputEndUs>=segment.outputEndUs)cue.outputEndUs+=extraUs;}
  const after=compileTimeline(revision,sources,context);
  if(after.durationInFrames!==compiled.durationInFrames+extraFrames)fail('The proposed split did not preserve the original output frame count.');
  // Verify every original output frame keeps the same source contributor/time
  // when shifted past the insertion. Sub-microsecond rate rounding is explicit.
  for(let i=0;i<compiled.durationInFrames;i++){
    const before=outputFrameToSources(compiled.map,i),next=outputFrameToSources(after.map,i+(i>=boundary?extraFrames:0));
    if(before.length!==next.length||before.some((ref,j)=>ref.assetId!==next[j]?.assetId||Math.abs(ref.sourceTimeUs-next[j].sourceTimeUs)>1))fail('The fit would alter existing source correspondence beyond microsecond rounding.');
  }
  return {plan:revision,production:revisedProduction,segmentId,measuredDurationUs,insertion:{outputFrame:boundary,outputTimeUs:at,frames:extraFrames,durationUs:extraUs,assetId:clip.assetId,sourceTimeUs:refs[0].sourceTimeUs,sourceSha256:clip.sourceSha256},beforeDurationUs:compiled.durationUs,afterDurationUs:after.durationUs,scope:'EXPLICIT_HOLD_WITH_UNCHANGED_SPEECH',impacts:['Freeze the explicitly identified original source frame; this is an editorial hold, not evidence that the application waited.','Extend the selected narration slot and shift later source/overlay/narration timing. Speech text, voice, rate, factual claims and audio bytes remain unchanged.','Create a new draft requiring fresh plan, content, technical and release approvals. Recheck visual meaning, music mix, chapters, captions and platform duration.']};
}
