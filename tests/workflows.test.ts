import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import Fastify from 'fastify';
import {workflowCatalogue} from '../packages/workflows/catalogue.js';
import {catalogueSchema,workflowSchema} from '../packages/workflows/schema.js';
import {registerWorkflows} from '../apps/server/workflows.js';
import {operationRegistry} from '../packages/timeline/registry.js';
import {EvidenceRequest} from '../packages/core/trust.js';
import {SpeechSegmentRequest} from '../packages/voice/generation.js';
import {exportRequest} from '../packages/delivery/contracts.js';
import {ChunkRequestSchema} from '../packages/understanding/chunk-contracts.js';
import {PrepareNarrationFit} from '../packages/core/narration-fitting.js';
import {z} from 'zod';

test('strict catalogue covers every mandatory docs07 name without widening timeline authority',async()=>{
  const doc=await readFile(resolve('docs/FUNCTION_CATALOG.md'),'utf8'),catalogue=workflowCatalogue(),names=catalogue.workflows.map(v=>v.name);
  assert.equal(names.length,new Set(names).size);assert.equal(catalogue.authority,'NO_EXECUTION_OR_APPROVAL_AUTHORITY');
  const documented=[...new Set([...doc.matchAll(/`([a-z_]+\.[a-z_]+)`/g)].map(m=>m[1]))].filter(name=>!['privacy.auto_track','execute.shell'].includes(name));
  assert.ok(documented.length>=70,'The spec extraction must retain mandatory catalogue coverage');
  for(const name of documented)assert.ok(names.includes(name),`Missing mandatory workflow ${name}`);
  for(const op of operationRegistry().operations){const item=catalogue.workflows.find(v=>v.name===op.name)!;assert.equal(item.implementation,'PLAN_OPERATION');assert.equal(item.input.kind,'EXISTING_ZOD');if(item.input.kind==='EXISTING_ZOD')assert.deepEqual(item.input.schema,op.schema);}
  for(const item of catalogue.workflows){assert.equal(item.directInvocation,false);assert.equal(item.availability,'IMPLEMENTED_CONTEXT_GATED');assert.equal(item.runtimeGate.liveEvidence,'NOT_ASSERTED_BY_CATALOGUE');assert.ok(item.executors.length);assert.ok(item.constraints.length);}
  assert.equal(catalogueSchema.safeParse({...catalogue,execute:'shell'}).success,false);
  assert.equal(workflowSchema.safeParse({...catalogue.workflows[0],directInvocation:true}).success,false);
});

test('catalogued JSON schemas reuse the actual rejecting validators, never a loose substitute',()=>{
  const cat=workflowCatalogue();for(const [name,schema] of [['evidence.crop',EvidenceRequest],['voice.generate',SpeechSegmentRequest],['export.package',exportRequest],['evidence.chunk_plan',ChunkRequestSchema],['timeline.fit_narration',PrepareNarrationFit]] as const){
    const item=cat.workflows.find(v=>v.name===name)!;assert.equal(item.input.kind,'EXISTING_ZOD');if(item.input.kind==='EXISTING_ZOD')assert.deepEqual(item.input.schema,z.toJSONSchema(schema,{target:'draft-2020-12'}));
    assert.equal(schema.safeParse({command:'powershell',approved:true}).success,false,`${name} must reject fabricated authority`);
  }
  const native=cat.workflows.filter(v=>v.cost.class==='SUBSCRIPTION_NATIVE');assert.ok(native.some(v=>v.name==='caption.translate'));assert.ok(native.some(v=>v.name==='short.compile'));for(const item of native)assert.ok(item.runtimeGate.requirements.some(v=>/native|subscription/i.test(v)));
});

function declared(source:string,symbol:string){
  const [owner,method]=symbol.split('.');
  if(method)return new RegExp(`\\bclass\\s+${owner}\\b`).test(source)&&new RegExp(`\\b${method}\\s*\\(`).test(source);
  return new RegExp(`\\b(?:const|let|function|class|interface|type)\\s+${owner}\\b`).test(source);
}
test('every implementation and contract source binding exists; reachable routes and durable jobs retain their actual names',async()=>{
  const cache=new Map<string,{text:string}>();async function load(module:string){let value=cache.get(module);if(!value){value={text:await readFile(resolve(module),'utf8')};cache.set(module,value);}return value;}
  const cat=workflowCatalogue(),issues:string[]=[];for(const item of cat.workflows){
    const refs=[...item.executors,item.input.reference,item.output.reference,...(item.input.kind==='VALIDATED_PARENT'?[item.input.inheritedType]:[])];for(const reference of refs){const source=await load(reference.module);if(!declared(source.text,reference.symbol))issues.push(`${item.name}: missing ${reference.module}#${reference.symbol}`);}
    for(const reference of item.executors){const module=await import(pathToFileURL(resolve(reference.module)).href),[name,method]=reference.symbol.split('.');if(typeof(method?module[name]?.prototype?.[method]:module[name])!=='function')issues.push(`${item.name}: ${reference.symbol} is not an actual exported function/method`);}
    const entry=await load(item.entry.module);const route=item.entry.route??'';
    const dynamicSpeech=route.startsWith('/api/projects/:id/speech/')&&(entry.text.includes('`/api/projects/:id/speech/${route}`')&&entry.text.includes(`'${route.split('/').at(-1)}'`)||route.includes('/fitting/')&&entry.text.includes('"/api/projects/:id/speech/fitting/"+method'));
    if(!(entry.text.includes(route)||route.startsWith('/api/projects/:projectId/chunks')&&entry.text.includes("base='/api/projects/:projectId/chunks'")||dynamicSpeech))issues.push(`${item.name}: missing route ${route}`);
    for(const job of item.entry.jobTypes){const worker=(await load('packages/core/media.ts')).text;if(!worker.includes(`'${job}'`))issues.push(`${item.name}: unknown durable job ${job}`);}
  }
  assert.deepEqual(issues,[]);
});

test('HTTP inspector has no execution endpoint and returns only serializable public definitions',async()=>{
  const app=Fastify();registerWorkflows(app);try{const response=await app.inject({method:'GET',url:'/api/workflows/catalogue'});assert.equal(response.statusCode,200);const value=catalogueSchema.parse(response.json());assert.equal(value.readOnly,true);for(const url of ['/api/workflows/catalogue','/api/workflows/execute'])assert.equal((await app.inject({method:'POST',url,payload:{name:'voice.generate',approved:true}})).statusCode,404);assert.equal(JSON.stringify(value).includes('apiKey'),false);}finally{await app.close();}
});
