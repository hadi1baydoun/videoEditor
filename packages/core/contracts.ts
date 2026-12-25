import { z } from 'zod';
import {timelinePlanSchema,legacyRectSchema,segmentSchema} from '../timeline/schemas.js';
import {compileTimeline,TimelineError} from '../timeline/compile.js';
import type {CompileContext} from '../timeline/types.js';
export const projectInput = z.object({title:z.string().trim().min(1).max(120),goal:z.string().trim().max(2000).default('')}).strict();
/** Projects are created with a name only; the owner adds the goal later inside the project. Planners fall back to this until then. */
export const DEFAULT_GOAL='Turn the recordings into a clear, polished video that shows what happens in them.';
export const projectGoal=(p:{goal:string})=>p.goal.trim()||DEFAULT_GOAL;
export const rect = legacyRectSchema;
export const segment = segmentSchema;
export const editPlan = timelinePlanSchema;
export type EditPlan=z.infer<typeof editPlan>;
export interface Source {generatedScene?:{plan:import("../scenes/contracts.js").SceneInsert;brand?:import("../renderer/types.js").RenderBrand;graphic:boolean};id:string;name:string;sha256:string;durationUs:number;width:number;height:number;mime:string;playbackId:string|null;thumbnailIds:string[];normalization?:{manifestId:string;mappingId:string;manifest:import('../ingest/normalize.js').NormalizationManifest};}
export interface Project {id:string;title:string;goal:string;state:string;createdAt:string;evidenceClass:'TEST_FIXTURE'|'REAL_OWNER_MEDIA';sourceCount:number;latestPreviewId:string|null;}
export interface Job {id:string;projectId:string;type:string;status:string;stage:string;attempts:number;error:string|null;progress:number|null;payload:Record<string,unknown>;leaseUntil:string|null;dependencyIds:string[];/** Sanitized one-line cause of the last failure (paths/URLs redacted). */diagnostic?:string|null;}
export class AppError extends Error {constructor(public code:string,message:string,public status=400){super(message);}}
export function compilePlan(value:unknown,sources:Source[],context?:CompileContext){
 try{return compileTimeline(value,sources,context);}catch(error){if(error instanceof TimelineError)throw new AppError(error.code,error.message);throw error;}
}
