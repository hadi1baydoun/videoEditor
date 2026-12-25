import { z } from 'zod';
import { MARKER_POSITIONS } from './marker.js';

/** 1.1 adds session-relative time, machine-readable marker codes and batch clock samples. No 1.0 capture data exists in the field. */
export const CAPTURE_VERSION = '1.1' as const;
export const MAX_BATCH_EVENTS = 100;
export const MAX_SIDECAR_EVENTS = 5_000;
const us = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const uuid = z.string().uuid();
export const CaptureOriginSchema = z.string().max(2048).refine(value => {
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && url.origin === value && !url.username && !url.password; } catch { return false; }
}, 'Expected an HTTP(S) origin without path or credentials');
export const ViewportSchema = z.object({width:z.number().positive().max(100_000),height:z.number().positive().max(100_000),dpr:z.number().positive().max(16),visualScale:z.number().positive().max(16)}).strict();
export const CssRectSchema = z.object({x:z.number().min(-100_000).max(100_000),y:z.number().min(-100_000).max(100_000),width:z.number().nonnegative().max(100_000),height:z.number().nonnegative().max(100_000)}).strict();
export const SafeLabelSchema = z.enum(['button','link','menu','tab','dialog','image','control','run','start','stop','pause','save','cancel','close','next','back','submit','search','settings','unknown']);
export const TargetSchema = z.object({role:z.enum(['button','link','tab','menuitem','dialog','img','control','unknown']),label:SafeLabelSchema,rect:CssRectSchema.nullable(),limitation:z.enum(['none','sensitive-element','canvas','shadow-boundary','unknown-target'])}).strict();
export const SafePathSchema = z.string().max(512).regex(/^\/(?:[a-z-]+|~)?(?:\/(?:[a-z-]+|~))*\/?$/).refine(path=>path.split('/').every(segment=>!segment || segment==='~' || ['home','dashboard','projects','project','settings','help','about','results','result','reports','report','editor','builder','backtest','backtests','strategies','strategy','new','edit','view','overview','search','login','logout','account','profile','docs'].includes(segment)), 'Only public route vocabulary is allowed');
const eventBase = {schemaVersion:z.literal(CAPTURE_VERSION),sessionId:uuid,sequence:z.number().int().positive(),pageId:uuid,pageSequence:z.number().int().positive(),clockId:uuid,intervalId:uuid,captureRevision:z.number().int().nonnegative(),monotonicUs:us,sessionUs:us,viewport:ViewportSchema};
export const CaptureEventSchema = z.discriminatedUnion('kind',[
 z.object({...eventBase,kind:z.literal('click'),x:z.number().nonnegative().max(100_000),y:z.number().nonnegative().max(100_000),target:TargetSchema}).strict(),
 z.object({...eventBase,kind:z.literal('scroll'),x:z.number().min(-100_000_000).max(100_000_000),y:z.number().min(-100_000_000).max(100_000_000)}).strict(),
 z.object({...eventBase,kind:z.literal('resize')}).strict(),
 z.object({...eventBase,kind:z.literal('route'),origin:CaptureOriginSchema,pathname:SafePathSchema}).strict(),
 z.object({...eventBase,kind:z.literal('visibility'),state:z.enum(['visible','hidden'])}).strict(),
 z.object({...eventBase,kind:z.literal('focus'),focused:z.boolean()}).strict(),
 z.object({...eventBase,kind:z.literal('state'),state:z.enum(['start','pause','resume','stop'])}).strict(),
 z.object({...eventBase,kind:z.literal('marker'),markerId:uuid,code:z.number().int().min(0).max(0xffff),position:z.enum(MARKER_POSITIONS),status:z.literal('CANDIDATE_UNCONFIRMED')}).strict(),
]).superRefine((event,ctx)=>{if(event.kind==='click'&&(event.x>event.viewport.width||event.y>event.viewport.height))ctx.addIssue({code:'custom',message:'Click lies outside the captured viewport'});});
export type CaptureEvent = z.infer<typeof CaptureEventSchema>;
export type Viewport = z.infer<typeof ViewportSchema>;
export type CssRect = z.infer<typeof CssRectSchema>;
export const ClockSampleSchema = z.object({pageId:uuid,clockId:uuid,controllerClockId:uuid,sentUs:us,receivedUs:us,controllerUs:us}).strict().refine(s=>s.receivedUs>=s.sentUs,'Clock sample ran backwards');
export type ClockSample = z.infer<typeof ClockSampleSchema>;
export const SessionStateSchema = z.enum(['RECORDING','PAUSED','STOPPED']);
export const CaptureBatchSchema = z.object({schemaVersion:z.literal(CAPTURE_VERSION),sessionId:uuid,batchId:uuid,events:z.array(CaptureEventSchema).max(MAX_BATCH_EVENTS),droppedEvents:us,sessionState:SessionStateSchema,clockSamples:z.array(ClockSampleSchema).max(16)}).strict().superRefine((batch,ctx)=>{
 let previous=0;
 for(const event of batch.events){if(event.sessionId!==batch.sessionId || event.sequence<=previous)ctx.addIssue({code:'custom',message:'Session mismatch or unordered sequence'});previous=event.sequence;}
});
export const PairRequestSchema = z.object({schemaVersion:z.literal(CAPTURE_VERSION),code:z.string().regex(/^[A-Z0-9-]{6,32}$/),sessionId:uuid,extensionId:z.string().regex(/^[a-p]{32}$/)}).strict();
export const CaptureSessionSchema = z.object({schemaVersion:z.literal(CAPTURE_VERSION),id:uuid,createdAt:z.string().datetime(),provenance:z.literal('BROWSER_EXTENSION'),scopeOrigin:CaptureOriginSchema,tabPseudonym:uuid,sourceId:uuid.nullable(),state:SessionStateSchema,syncStatus:z.literal('UNVERIFIED'),clockSamples:z.array(ClockSampleSchema).max(64),droppedEvents:us,limitations:z.array(z.enum(['top-frame-only','no-video-captured','marker-unconfirmed','clock-unverified','coordinates-uncalibrated','queue-loss','capture-interrupted'])).max(16)}).strict();
export const CaptureSidecarSchema = z.object({schemaVersion:z.literal(CAPTURE_VERSION),session:CaptureSessionSchema,events:z.array(CaptureEventSchema).max(MAX_SIDECAR_EVENTS)}).strict().superRefine((sidecar,ctx)=>{
 let previous=0;for(const event of sidecar.events){if(event.sessionId!==sidecar.session.id || event.sequence<=previous || (event.kind==='route'&&event.origin!==sidecar.session.scopeOrigin))ctx.addIssue({code:'custom',message:'Session, origin mismatch or unordered sidecar'});previous=event.sequence;}
});
