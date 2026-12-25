import type {FastifyInstance} from 'fastify';
import {workflowCatalogue} from '../../packages/workflows/catalogue.js';

/** Mount after the app's normal local-session/origin guards. Introspection has no mutations. */
export function registerWorkflows(app:FastifyInstance){
  app.get('/api/workflows/catalogue',async()=>workflowCatalogue());
}
