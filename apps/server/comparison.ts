import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import type {Store} from '../../packages/core/store.js';
import {compareVersions} from '../../packages/core/version-compare.js';
export function registerComparison(app:FastifyInstance,store:Store){app.get<{Params:{id:string};Querystring:{baseId:string;targetId:string}}>('/api/projects/:id/version-comparison',async req=>{const projectId=z.string().uuid().parse(req.params.id),body=z.object({baseId:z.string().uuid(),targetId:z.string().uuid()}).strict().parse(req.query);return compareVersions(store,projectId,body.baseId,body.targetId);});}
