import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Store } from '../../packages/core/store.js';
import { BriefStore, type BriefOptions } from '../../packages/brief/store.js';
const uuid = z.string().uuid();
/** Existing controller authentication, Origin and CSRF hooks cover all mutations. */
export function registerBrief(app: FastifyInstance, store: Store, changed: () => void, options: BriefOptions = {}) {
  const brief = new BriefStore(store,options);
  app.get<{Params:{id:string}}>('/api/projects/:id/brief',async req => brief.state(uuid.parse(req.params.id)));
  app.post<{Params:{id:string}}>('/api/projects/:id/brief',async req => { const value=brief.save(uuid.parse(req.params.id),req.body); changed(); return value; });
  app.post<{Params:{id:string}}>('/api/projects/:id/brief/review',async req => { const value=brief.review(uuid.parse(req.params.id),req.body); changed(); return value; });
  app.post<{Params:{id:string}}>('/api/projects/:id/brief/consent',async req => { const value=brief.consent(uuid.parse(req.params.id),req.body); changed(); return value; });
  app.post<{Params:{id:string;consentId:string}}>('/api/projects/:id/brief/consent/:consentId/revoke',async req => { z.object({action:z.literal('REVOKE_BRIEF_PROVIDER_CONSENT')}).strict().parse(req.body); const value=brief.revokeConsent(uuid.parse(req.params.id),uuid.parse(req.params.consentId)); changed(); return value; });
  app.post<{Params:{id:string}}>('/api/projects/:id/brief/reference-hosts',async req => { const value=brief.allowHost(uuid.parse(req.params.id),req.body); changed(); return value; });
  app.post<{Params:{id:string;hostId:string}}>('/api/projects/:id/brief/reference-hosts/:hostId/revoke',async req => { z.object({action:z.literal('REVOKE_REFERENCE_HOST')}).strict().parse(req.body); const value=brief.revokeHost(uuid.parse(req.params.id),uuid.parse(req.params.hostId)); changed(); return value; });
  app.post<{Params:{id:string}}>('/api/projects/:id/brief/references',async req => { const value=await brief.fetchReference(uuid.parse(req.params.id),req.body); changed(); return value; });
  return brief;
}
