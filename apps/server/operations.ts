import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Store } from '../../packages/core/store.js';
import { OperationsService, type OperationsOptions } from '../../packages/operations/service.js';

const uuid=z.string().uuid();
/** Registered beneath the controller's existing session/Origin/CSRF boundary. */
export function registerOperations(app:FastifyInstance,store:Store,changed:()=>void,options:OperationsOptions={}){
  const operations=new OperationsService(store,options);
  operations.recoverStartup();
  app.addHook('preClose',async()=>operations.close());
  app.get('/api/operations',async()=>operations.state());
  app.post('/api/operations/resources',async req=>{const value=operations.setResourcePolicy(req.body);changed();return value;});
  app.post('/api/operations/resources/estimate',async req=>{const body=z.object({estimatedBytes:z.number().int().nonnegative()}).strict().parse(req.body);return operations.preflight(body);});
  app.post<{Params:{id:string}}>('/api/projects/:id/backups',async req=>{const value=await operations.createBackup(uuid.parse(req.params.id),req.body);changed();return value;});
  app.post('/api/operations/backups/catalog',async req=>{const value=await operations.catalogPortableBackup(req.body);changed();return value;});
  app.post<{Params:{id:string}}>('/api/operations/backups/:id/restore',async req=>{const value=await operations.restore(uuid.parse(req.params.id),req.body);changed();return value;});
  app.post('/api/operations/cache/preview',async req=>{const value=await operations.previewCleanup(req.body);changed();return value;});
  app.post<{Params:{id:string}}>('/api/operations/cache/:id/apply',async req=>{const value=await operations.applyCleanup(uuid.parse(req.params.id),req.body);changed();return value;});
  app.post('/api/operations/support',async req=>{const value=await operations.supportBundle(req.body);changed();return value;});
  app.get<{Params:{id:string}}>('/api/operations/support/:id',async(req,reply)=>{const id=uuid.parse(req.params.id);return reply.type('application/json').header('Cache-Control','no-store').header('Content-Disposition',`attachment; filename="avf-support-${id}.json"`).send(await operations.readSupport(id));});
  app.get('/api/operations/owner-time/active',async()=>({session:operations.ownerSessions().find(item=>item.state==='ACTIVE')??null}));
  app.get<{Params:{id:string}}>('/api/projects/:id/owner-time',async req=>operations.ownerSummary(uuid.parse(req.params.id)));
  app.post<{Params:{id:string}}>('/api/projects/:id/owner-time/start',async req=>{const value=operations.startOwnerTime(uuid.parse(req.params.id),req.body);changed();return value;});
  app.post<{Params:{id:string;sessionId:string}}>('/api/projects/:id/owner-time/:sessionId/heartbeat',async req=>operations.heartbeatOwnerTime(uuid.parse(req.params.id),uuid.parse(req.params.sessionId),req.body));
  app.post<{Params:{id:string;sessionId:string}}>('/api/projects/:id/owner-time/:sessionId/stop',async req=>{const value=operations.stopOwnerTime(uuid.parse(req.params.id),uuid.parse(req.params.sessionId),req.body);changed();return value;});
  return operations;
}
