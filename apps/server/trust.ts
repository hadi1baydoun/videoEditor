import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {Store,hashJson} from '../../packages/core/store.js';
import {TrustStore,EvidenceRequest} from '../../packages/core/trust.js';
import {tools} from '../../packages/core/media.js';
const uuid=z.string().uuid();
export function registerTrust(app:FastifyInstance,store:Store,changed:()=>void){
  const trust=new TrustStore(store);
  app.get<{Params:{id:string}}>('/api/projects/:id/trust',async req=>trust.state(uuid.parse(req.params.id)));
  app.post<{Params:{id:string}}>('/api/projects/:id/trust/privacy',async req=>{const value=trust.approvePolicy(uuid.parse(req.params.id),req.body);changed();return value;});
  app.post<{Params:{id:string}}>('/api/projects/:id/trust/rights',async req=>{const value=trust.recordRights(uuid.parse(req.params.id),req.body);changed();return value;});
  app.post<{Params:{id:string}}>('/api/projects/:id/trust/evidence',async req=>{const projectId=uuid.parse(req.params.id),body=EvidenceRequest.parse(req.body);trust.requireCurrentPolicy(projectId,body.policyId);await tools('evidence');const job=store.enqueue(projectId,'REVIEWED_EVIDENCE',body,`${projectId}:reviewed:${hashJson(body)}`);changed();return {job};});
  app.post<{Params:{id:string}}>('/api/projects/:id/trust/egress',async req=>{const value=trust.approveEgress(uuid.parse(req.params.id),req.body);changed();return value;});
  app.post<{Params:{id:string}}>('/api/projects/:id/trust/inspection',async req=>{const value=trust.inspect(uuid.parse(req.params.id),req.body);changed();return value;});
  app.post<{Params:{id:string}}>('/api/projects/:id/trust/facts',async req=>{const value=trust.addFact(uuid.parse(req.params.id),req.body);changed();return value;});
  app.post<{Params:{id:string}}>('/api/projects/:id/trust/claims',async req=>{const value=trust.approveClaim(uuid.parse(req.params.id),req.body);changed();return value;});
  app.post<{Params:{id:string}}>('/api/projects/:id/trust/results',async req=>{const value=trust.importResult(uuid.parse(req.params.id),req.body);changed();return value;});
  app.post<{Params:{id:string}}>('/api/projects/:id/trust/revoke-egress',async req=>{const body=z.object({consentId:uuid}).strict().parse(req.body),value=trust.revokeEgress(uuid.parse(req.params.id),body.consentId);changed();return value;});
  app.post<{Params:{id:string}}>('/api/projects/:id/trust/data-egress',async req=>{const value=trust.approveDataEgress(uuid.parse(req.params.id),req.body);changed();return value;});
  app.post<{Params:{id:string}}>('/api/projects/:id/trust/revoke-data-egress',async req=>{const body=z.object({consentId:uuid}).strict().parse(req.body),value=trust.revokeDataEgress(uuid.parse(req.params.id),body.consentId);changed();return value;});
  return trust;
}
