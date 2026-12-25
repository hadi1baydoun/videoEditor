import { z } from 'zod';
import { ClockSampleSchema, CssRectSchema, ViewportSchema, type CssRect, type Viewport } from './contracts.js';

const us=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const ClockMapSchema=z.object({schemaVersion:z.literal('1.0'),id:z.string().uuid(),sessionId:z.string().uuid(),sourceId:z.string().uuid(),clockId:z.string().uuid(),intervalId:z.string().uuid(),createdAt:z.string().datetime(),provenance:z.enum(['TEST_FIXTURE','VERIFIED_MEDIA_MARKERS']),fromUs:us,toUs:us,sourceStartUs:us,rate:z.number().positive().max(2),uncertaintyUs:us,endpointDriftUs:us,markerEvidenceIds:z.array(z.string().uuid()).min(2)}).strict().refine(m=>m.toUs>m.fromUs);
export type ClockMap=z.infer<typeof ClockMapSchema>;
export function estimateControllerOffset(input:unknown[]){
 if(!input.length)throw new Error('Measured clock samples are required.');
 const samples=input.map(s=>ClockSampleSchema.parse(s));const first=samples[0];
 if(samples.some(s=>s.clockId!==first.clockId||s.pageId!==first.pageId||s.controllerClockId!==first.controllerClockId))throw new Error('Clock identity mismatch.');
 const best=samples.reduce((a,b)=>a.receivedUs-a.sentUs<=b.receivedUs-b.sentUs?a:b);
 return {offsetUs:Math.round(best.controllerUs-(best.sentUs+best.receivedUs)/2),uncertaintyUs:Math.ceil((best.receivedUs-best.sentUs)/2),status:'CONTROLLER_ONLY_NOT_MEDIA' as const};
}
export function mapEventToSource(mapInput:unknown,event:{sessionId:string;clockId:string;intervalId:string;monotonicUs:number},allowFixture=false):number{
 const map=ClockMapSchema.parse(mapInput);
 if(map.provenance==='TEST_FIXTURE'&&!allowFixture)throw new Error('Fixture mapping cannot authorize real media timing.');
 if(event.sessionId!==map.sessionId||event.clockId!==map.clockId||event.intervalId!==map.intervalId)throw new Error('Session, clock or recording interval mismatch.');
 if(!Number.isSafeInteger(event.monotonicUs)||event.monotonicUs<map.fromUs||event.monotonicUs>=map.toUs)throw new Error('Event is outside the calibrated half-open interval.');
 if(map.uncertaintyUs>100_000||map.endpointDriftUs>150_000)throw new Error('Exact event timing is disabled: calibration uncertainty or drift exceeds limits.');
 const result=Math.round(map.sourceStartUs+(event.monotonicUs-map.fromUs)*map.rate);if(!Number.isSafeInteger(result))throw new Error('Mapped timestamp exceeds safe precision.');return result;
}
/** Each visible marker carries four corner fiducials, so one full-resolution marker is enough geometry evidence. */
export const SpatialMapSchema=z.object({schemaVersion:z.literal('1.0'),id:z.string().uuid(),sessionId:z.string().uuid(),sourceId:z.string().uuid(),clockId:z.string().uuid(),intervalId:z.string().uuid(),captureRevision:z.number().int().nonnegative(),createdAt:z.string().datetime(),provenance:z.enum(['TEST_FIXTURE','VERIFIED_MEDIA_MARKERS']),viewport:ViewportSchema,fromUs:us,toUs:us,sourceWidth:z.number().int().positive(),sourceHeight:z.number().int().positive(),contentRect:CssRectSchema,residualPixels:z.number().nonnegative(),markerEvidenceIds:z.array(z.string().uuid()).min(1)}).strict().refine(m=>m.toUs>m.fromUs&&m.contentRect.x>=0&&m.contentRect.y>=0&&m.contentRect.width>0&&m.contentRect.height>0&&m.contentRect.x+m.contentRect.width<=m.sourceWidth&&m.contentRect.y+m.contentRect.height<=m.sourceHeight);
export type SpatialMap=z.infer<typeof SpatialMapSchema>;
export function sameViewport(a:Viewport,b:Viewport){return a.width===b.width&&a.height===b.height&&a.dpr===b.dpr&&a.visualScale===b.visualScale;}
export function mapRectToSource(mapInput:unknown,event:{sessionId:string;clockId:string;intervalId:string;captureRevision:number;monotonicUs:number;viewport:Viewport;rect:CssRect},allowFixture=false):CssRect{
 const map=SpatialMapSchema.parse(mapInput),rect=CssRectSchema.parse(event.rect);ViewportSchema.parse(event.viewport);
 if(map.provenance==='TEST_FIXTURE'&&!allowFixture)throw new Error('Fixture mapping cannot authorize real media coordinates.');
 if(event.sessionId!==map.sessionId||event.clockId!==map.clockId||event.intervalId!==map.intervalId||event.captureRevision!==map.captureRevision||!sameViewport(map.viewport,event.viewport))throw new Error('Capture geometry changed; recalibrate.');
 if(!Number.isSafeInteger(event.monotonicUs)||event.monotonicUs<map.fromUs||event.monotonicUs>=map.toUs||map.residualPixels>2)throw new Error('Spatial calibration is invalid or uncertain.');
 if(rect.x<0||rect.y<0||rect.width<=0||rect.height<=0||rect.x+rect.width>map.viewport.width||rect.y+rect.height>map.viewport.height)throw new Error('Target lies outside the observed viewport.');
 const sx=map.contentRect.width/map.viewport.width,sy=map.contentRect.height/map.viewport.height;
 return {x:map.contentRect.x+rect.x*sx,y:map.contentRect.y+rect.y*sy,width:rect.width*sx,height:rect.height*sy};
}
