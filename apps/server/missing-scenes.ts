import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import type {Store} from '../../packages/core/store.js';
import {AppError} from '../../packages/core/contracts.js';
import {configureScenes} from '../../packages/scenes/service.js';
import {sceneSettings,saveSceneSettings,sceneSpend,sceneRecords,sceneRecord,patchScene,queueScene,sceneGaps} from '../../packages/scenes/store.js';
import {videoCapability,refreshSceneRequests} from '../../packages/scenes/provider.js';
import {rebuildScenePreview} from './auto-production.js';

export function registerMissingScenes(app:FastifyInstance,store:Store,changed:()=>void,options:{root:string;cancel:(id:string)=>void}){
 configureScenes(store,options.root);const uuid=z.string().uuid();
 app.get<{Params:{id:string}}>('/api/projects/:id/missing-scenes',async req=>{const id=uuid.parse(req.params.id);const latest=store.db.prepare("SELECT id,json FROM director_runs WHERE project_id=? AND json_extract(json,'$.status')='VALIDATED' AND json_extract(json,'$.response.type')='CREATIVE_PLAN' ORDER BY rowid DESC LIMIT 1").get(id),activeRunId=latest?JSON.parse(String(latest.json)).cacheParentRunId??String(latest.id):null;return {activeRunId,settings:sceneSettings(store,id),spend:sceneSpend(store,id),capability:videoCapability(options.root),gaps:sceneGaps(store,id),scenes:sceneRecords(store,id).map(r=>({id:r.id,runId:r.runId,baseVersionId:r.baseVersionId,plan:r.plan,status:r.jobId&&store.job(r.jobId).status==='CANCELLED'&&r.status!=='ACCEPTED'?'CANCELLED':r.status,decision:r.decision,attempts:r.attempts,maxAttempts:r.settings.maxAttempts,job:r.jobId?store.job(r.jobId):null,assetId:r.assetId,review:r.review,error:r.error,settingsSnapshot:r.settings,provider:r.provider}))};});
 app.post<{Params:{id:string}}>('/api/projects/:id/missing-scenes/refresh',async req=>{z.object({}).strict().parse(req.body);const spend=await refreshSceneRequests(store,uuid.parse(req.params.id),options.root);changed();return {spend};});
 app.put<{Params:{id:string}}>('/api/projects/:id/missing-scenes/settings',async req=>{const id=uuid.parse(req.params.id),settings=saveSceneSettings(store,id,req.body);if(!settings.enabled)for(const scene of sceneRecords(store,id)){if(scene.jobId&&['QUEUED','RUNNING','PAUSED'].includes(store.job(scene.jobId).status)){options.cancel(scene.jobId);patchScene(store,id,scene.id,{status:'CANCELLED',error:'SCENE_GENERATION_DISABLED'});}}changed();return {settings};});
 app.post<{Params:{id:string;sceneId:string}}>('/api/projects/:id/missing-scenes/:sceneId',async req=>{
  const id=uuid.parse(req.params.id),sceneId=uuid.parse(req.params.sceneId),body=z.object({action:z.enum(['KEEP','REMOVE','REGENERATE','CANCEL'])}).strict().parse(req.body),scene=sceneRecord(store,id,sceneId);
  const busy=store.db.prepare("SELECT id FROM auto_productions WHERE project_id=? AND json_extract(json,'$.status')='RUNNING'").get(id);if(busy&&body.action!=='CANCEL')throw new AppError('SCENE_DRAFT_BUSY','Wait for the current draft production before changing its inserts.',409);
  if(body.action==='CANCEL'){if(scene.jobId)options.cancel(scene.jobId);patchScene(store,id,sceneId,{status:'CANCELLED'});changed();return {scene:sceneRecord(store,id,sceneId)};}
  if(body.action==='REGENERATE'){const job=queueScene(store,scene,true);if(job)store.updateJob(job.id,{payload:{...job.payload,rebuild:true}});changed();return {job};}
  if(body.action==='KEEP'&&(scene.status!=='ACCEPTED'||!scene.assetId))throw new AppError('SCENE_NOT_ACCEPTED','Only a quality-accepted candidate can be kept. Regenerate an unresolved scene first.',409);
  if(scene.decision===body.action)return {scene};
  patchScene(store,id,sceneId,{decision:body.action});await rebuildScenePreview(store,id,scene.runId,changed);changed();return {scene:sceneRecord(store,id,sceneId)};
 });
}
