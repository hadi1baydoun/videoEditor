import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import type {Store} from '../../packages/core/store.js';
import {QaService} from '../../packages/qa/service.js';
import {SemanticQaService} from '../../packages/qa/semantic.js';
const uuid=z.string().uuid();
export function registerQa(app:FastifyInstance,store:Store,changed:()=>void){
  const qa=new QaService(store);
  app.get<{Params:{id:string}}>('/api/projects/:id/qa',async req=>qa.state(uuid.parse(req.params.id)));
  app.post<{Params:{id:string}}>('/api/projects/:id/qa',async req=>{const result=qa.queue(uuid.parse(req.params.id),req.body);changed();return result;});
  app.post<{Params:{id:string}}>('/api/projects/:id/qa/reviews',async req=>{const result=await qa.recordReview(uuid.parse(req.params.id),req.body);changed();return result;});
  // VF-062 rendered-output semantic QA: local frame extraction and exact per-provider egress consent. Dispatch lives with the Director (director.ts).
  const semantic=new SemanticQaService(store);
  app.post<{Params:{id:string}}>('/api/projects/:id/qa/semantic/packages',async req=>{const result=await semantic.preparePackage(uuid.parse(req.params.id),req.body);changed();return result;});
  app.post<{Params:{id:string}}>('/api/projects/:id/qa/semantic/consents',async req=>{const result=semantic.approveEgress(uuid.parse(req.params.id),req.body);changed();return result;});
  app.post<{Params:{id:string;consentId:string}}>('/api/projects/:id/qa/semantic/consents/:consentId/revoke',async req=>{z.object({action:z.literal('REVOKE_RENDERED_QA_EGRESS')}).strict().parse(req.body);const result=semantic.revokeEgress(uuid.parse(req.params.id),uuid.parse(req.params.consentId));changed();return result;});
  return qa;
}
