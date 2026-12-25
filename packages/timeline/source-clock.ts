import type {TimelineClip} from './types.js';

/** Same nearest-microsecond clock as the decoded native-frame inventory. */
export function sourceTimeAtFrame(clip:TimelineClip,frame:number,fps:number):number{
  if(!Number.isSafeInteger(frame)||frame<clip.outputStartFrame||!Number.isSafeInteger(fps)||fps<1)throw new Error('INVALID_OUTPUT_FRAME: source mapping needs a bounded integer output frame.');
  if(clip.kind==='HOLD')return clip.inUs;
  const numerator=BigInt(frame-clip.outputStartFrame)*1_000_000n*BigInt(clip.exactRate.num),denominator=BigInt(fps)*BigInt(clip.exactRate.den);
  const delta=Number((numerator+denominator/2n)/denominator);
  // The chosen source interval is half-open even if rounding reaches its end.
  return Math.max(clip.inUs,Math.min(clip.outUs-1,clip.inUs+delta));
}
