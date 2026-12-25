import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import type {Store} from '../../packages/core/store.js';
import {NativeAuthorityStore} from '../../packages/providers/authority.js';
import {builtinRegistry,providerNameSchema} from '../../packages/providers/registry.js';

export function registerNative(app:FastifyInstance,store:Store,changed:()=>void){
 const native=new NativeAuthorityStore(store),registry=builtinRegistry();
 // Every registry provider is an equal peer here: diagnostics report the whole registry, not a fixed trio.
 app.get('/api/native/diagnostics',async()=>{const authorities=await Promise.all(registry.ids().map(async id=>[id,(await native.authority(id))?.capability??null] as const));return {...native.state(),providers:registry.providers,liveAuthority:authorities.some(([,capability])=>!!capability),liveAuthorities:Object.fromEntries(authorities)};});
 app.post('/api/native/live-proof',async req=>{const body=z.object({provider:providerNameSchema,model:z.string().trim().min(1).max(200).optional()}).strict().parse(req.body);const result=await native.collectLiveProof(body.provider,body.model);changed();return result;});
 app.post('/api/native/diagnostics',async req=>{z.object({}).strict().parse(req.body);const result=await native.probe();changed();return result;});
 app.post('/api/native/revoke',async req=>{z.object({}).strict().parse(req.body);const result=native.revoke();changed();return result;});
 return native;
}
