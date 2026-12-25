import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BUILTIN_PROVIDERS,ROLE_DEFINITIONS,ROLE_IDS,buildDefaultRegistry,builtinRegistry,defaultRoleAssignments,parseProviderConfig,ProviderRegistry,resolveRole,RoleAssignmentsSchema} from '../packages/providers/registry.js';
import {CapabilitySchema,evaluateProvider,selectEligibleProvider} from '../packages/director/native.js';
import type {z} from 'zod';
import {GLM_ARGUMENT_PROFILE_HASH,opencodeArgumentProfileHash,GLM_AGENT,GLM_PROVIDER_ID} from '../packages/director/opencode.js';
import {invokeNative} from '../packages/director/invoke.js';
import {proofTargetFor} from '../packages/providers/collector.js';
import {NativeTransportError} from '../packages/director/transport.js';
import {AppError} from '../packages/core/contracts.js';
const code=(expected:string)=>(error:unknown)=>{assert.ok(error instanceof AppError,`expected AppError ${expected}`);assert.equal(error.code,expected);return true;};

const capability=(name:string,overrides:Partial<Record<string,unknown>>={}):z.infer<typeof CapabilitySchema>=>({name,cliVersion:'1.0.0',model:`${name.toLowerCase()}/model-x`,authMode:'SUBSCRIPTION',policyStatus:'PERMITTED',ownerEnabled:true,billingConfirmed:true,isolation:{status:'PASSED',evidenceClass:'LIVE_PROVIDER',observationId:'00000000-0000-4000-8000-000000000001',cliVersion:'1.0.0',model:`${name.toLowerCase()}/model-x`},vision:{status:'PASSED',evidenceClass:'LIVE_PROVIDER',observationId:'00000000-0000-4000-8000-000000000002',cliVersion:'1.0.0',model:`${name.toLowerCase()}/model-x`},structuredOutput:{status:'PASSED',evidenceClass:'LIVE_PROVIDER',observationId:'00000000-0000-4000-8000-000000000003',cliVersion:'1.0.0',model:`${name.toLowerCase()}/model-x`},quota:{status:'AVAILABLE',resetAt:null},...overrides});

test('registry treats Codex, Claude, GLM and ClaudeAPI as equal peers with no hierarchy',()=>{
 const registry=builtinRegistry();
 // ClaudeAPI: (own Anthropic API key, pay-per-use, never chosen automatically).
 assert.deepEqual([...registry.ids()].sort(),['Claude','ClaudeAPI','Codex','GLM']);
 for(const provider of registry.providers){assert.ok(provider.capabilities.structuredOutput,`${provider.id} exposes structured output`);}
 // No provider is the implicit main authority: any id can be the preferred selection.
 for(const id of registry.ids()){const selection=selectEligibleProvider([capability(id)],id,false);assert.equal(selection.status,'SELECTED');assert.equal(selection.provider,id);assert.equal(selection.switched,false);}
});

test('configured adapters (Gemini, Qwen, OpenRouter models) join the registry without code changes',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-registry-')),config=join(root,'config');
 await mkdir(config);
 await writeFile(join(config,'providers.json'),JSON.stringify({schemaVersion:'1.0',providers:[
  {id:'Gemini',label:'Gemini · Google AI Studio via OpenCode',transport:'opencode',transportProviderId:'google',capabilities:{text:true,structuredOutput:true,vision:true,tools:false}},
  {id:'Qwen',label:'Qwen · OpenRouter route',transport:'opencode',transportProviderId:'qwen',capabilities:{text:true,structuredOutput:true,vision:true,tools:false}}
 ]}));
 const registry=await buildDefaultRegistry(root);
 assert.ok(registry.has('Gemini')&&registry.has('Qwen')&&registry.has('GLM'));
 // The configured adapter is selectable with the same capability record shape as the built-ins.
 assert.equal(selectEligibleProvider([capability('Gemini')],'Gemini',false).status,'SELECTED');
 assert.ok(CapabilitySchema.safeParse(capability('Qwen')).success);
 // Its OpenCode transport is dispatchable and derives its own agent/profile hash.
 const gemini=registry.get('Gemini'),target=proofTargetFor(gemini);
 assert.equal(target.agent,'avf-gemini');assert.equal(target.transportProviderId,'google');
 assert.notEqual(target.profileHash,GLM_ARGUMENT_PROFILE_HASH);
 assert.throws(()=>new ProviderRegistry(parseProviderConfig({providers:[{id:'Gemini',label:'x',transport:'opencode',capabilities:{text:true,structuredOutput:true,vision:true,tools:false}},{id:'Gemini',label:'dup',transport:'opencode',capabilities:{text:true,structuredOutput:true,vision:true,tools:false}}]})),code('PROVIDER_CONFIG_INVALID'));
});

test('roles own permissions: any provider can be assigned to any role it can serve',()=>{
 const registry=builtinRegistry(),assignments=defaultRoleAssignments(registry);
 assert.equal(assignments.director.providerId,'GLM');
 // Director = GLM, Producer = Claude-eligible-capability, Reviewer = Codex: a valid mixed combination.
 const mixed:Record<string,{providerId:string;model:string|null}>={director:{providerId:'GLM',model:null},producer:{providerId:'Codex',model:null},reviewer:{providerId:'Codex',model:null},writer:{providerId:'Claude',model:null},researcher:{providerId:'GLM',model:null}};
 assert.equal(resolveRole(registry,mixed,'director').providerId,'GLM');
 assert.equal(resolveRole(registry,mixed,'reviewer').providerId,'Codex');
 assert.ok(RoleAssignmentsSchema.safeParse(mixed).success);
 // A provider without vision cannot take the Director role (roles keep their capability floor).
 const visionless=new ProviderRegistry(parseProviderConfig({providers:[{id:'Blind',label:'Text only',transport:'opencode',capabilities:{text:true,structuredOutput:true,vision:false,tools:false}}]}));
 assert.throws(()=>resolveRole(visionless,defaultRoleAssignments(visionless),'director'),code('ROLE_CAPABILITY_MISMATCH'));
 assert.equal(resolveRole(visionless,defaultRoleAssignments(visionless),'writer').providerId,'Blind');
 assert.deepEqual(ROLE_IDS,['director','producer','reviewer','writer','researcher']);
 assert.equal(ROLE_DEFINITIONS.length,5);
});

test('provider switching stays explicit: ineligible preferred blocks instead of silently re-routing',()=>{
 const providers=[capability('GLM',{ownerEnabled:false}),capability('Codex')];
 const blocked=selectEligibleProvider(providers,'GLM',false);
 assert.equal(blocked.status,'BLOCKED');assert.equal(blocked.code,'PREFERRED_PROVIDER_INELIGIBLE');
 const switched=selectEligibleProvider(providers,'GLM',true);
 assert.equal(switched.status,'SELECTED');assert.equal(switched.provider,'Codex');assert.equal(switched.switched,true);
 assert.equal(evaluateProvider(capability('GLM',{authMode:'API_KEY'})).blockers.includes('PAID_API_PROHIBITED'),true);
});

test('GLM transport profile hash is byte-stable through the registry refactor',()=>{
 assert.equal(opencodeArgumentProfileHash(GLM_PROVIDER_ID,GLM_AGENT),GLM_ARGUMENT_PROFILE_HASH);
 assert.equal(proofTargetFor(builtinRegistry().get('GLM')).profileHash,GLM_ARGUMENT_PROFILE_HASH);
});

test('invoke routing is registry-driven; transports without adapters fail closed',async()=>{
 const authority={capability:capability('Claude'),binding:{} as never};
 await assert.rejects(invokeNative({task:{} as never,authority,runtimeRoot:'x',repositoryRoot:'y',attachments:[],onDispatch:()=>{}}),(error:unknown)=>error instanceof NativeTransportError&&/no enabled native transport/.test(error.message));
});
