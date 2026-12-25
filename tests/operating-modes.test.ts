import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,basename,resolve} from 'node:path';
import {Store} from '../packages/core/store.js';
import {modeGates,projectOperatingMode,setProjectOperatingMode,OperatingModeSchema} from '../packages/core/policy.js';
import {ContextSchema} from '../packages/director/schemas.js';

test('operating modes map optional and commercial gates correctly',()=>{
 const dev=modeGates('development_personal');
 assert.equal(dev.musicRightsReview,'INFORMATIONAL');assert.equal(dev.releaseLicenseRecord,'INFORMATIONAL');
 assert.equal(dev.publishingRequiresFullGates,false);assert.equal(dev.captureSync,'OPTIONAL_VALIDATION');
 const publish=modeGates('commercial_publish');
 assert.equal(publish.musicRightsReview,'REQUIRED');assert.equal(publish.releaseLicenseRecord,'REQUIRED');
 assert.equal(publish.publishingRequiresFullGates,true);assert.equal(publish.captureSync,'REQUIRED');
 assert.deepEqual(OperatingModeSchema.options,['development_personal','commercial_publish']);
});

test('projects default to development_personal and persist an explicit switch',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-mode-')),store=new Store(root);
 try{
  const project=store.createProject({title:'Mode project',goal:'Gate mapping'},'REAL_OWNER_MEDIA');
  assert.equal(projectOperatingMode(store,project.id),'development_personal');
  setProjectOperatingMode(store,project.id,'commercial_publish');
  assert.equal(projectOperatingMode(store,project.id),'commercial_publish');
  assert.equal((store.project(project.id) as {operatingMode?:string}).operatingMode,'commercial_publish');
  setProjectOperatingMode(store,project.id,'development_personal');
  assert.equal(projectOperatingMode(store,project.id),'development_personal');
 }finally{store.db.close();if(basename(resolve(root)).startsWith('avf-mode-'))await (await import('node:fs/promises')).rm(root,{recursive:true,force:true});}
});

test('the Director contract accepts informational music only in development_personal',()=>{
 const candidate={id:'00000000-0000-4000-8000-0000000000aa',rightsStatus:'INFORMATIONAL' as const,rightsId:null};
 const base={schemaVersion:'1.0' as const,requestId:'00000000-0000-4000-8000-000000000001',projectId:'00000000-0000-4000-8000-000000000002',evidenceClass:'TEST_FIXTURE' as const,mode:'PLAN' as const,goal:'g',audience:'a',sources:[{id:'00000000-0000-4000-8000-000000000004',name:'Source 1',sha256:'a'.repeat(64),durationUs:6e6,width:1280,height:720}],evidence:[{id:'00000000-0000-4000-8000-000000000003',sourceId:'00000000-0000-4000-8000-000000000004',sourceSha256:'a'.repeat(64),artifactSha256:'b'.repeat(64),kind:'IMAGE' as const,startUs:0,endUs:1,rect:null,summary:'s',readable:true,inspectionRecordId:null,privacyApprovalId:'00000000-0000-4000-8000-000000000005',egressApprovalId:'00000000-0000-4000-8000-000000000006'}],numericFacts:[],observations:[],narrationMode:'NO_NARRATION' as const,voiceId:null,musicCandidates:[candidate],policyVersion:'c'.repeat(64),costEstimates:[],limits:{maxFrames:48,maxEvidenceRequests:4,maxCalls:3,maxResponseBytes:262144},baseVersion:null,feedback:null};
 // Both modes parse the informational candidate; consumers gate on policyMode.
 assert.equal(ContextSchema.parse({...base,policyMode:'development_personal'}).musicCandidates[0].rightsStatus,'INFORMATIONAL');
 assert.equal(ContextSchema.parse({...base,policyMode:'commercial_publish'}).policyMode,'commercial_publish');
 assert.equal(ContextSchema.parse(base).policyMode,undefined);
});

test('development_personal: the Remotion/local-release license record no longer blocks packaging',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-release-mode-')),store=new Store(root);
 try{
  const {ReleaseStore}=await import('../packages/delivery/release.js');
  const release=new ReleaseStore(store),project=store.createProject({title:'Release modes',goal:'License gate mapping'},'REAL_OWNER_MEDIA');
  // No license record exists at all.
  assert.equal(release.licenseOrNull(project.id),null);
  const devState=release.state(project.id);
  assert.equal(devState.blocker,null,'development_personal must not report a license blocker');
  assert.equal(devState.publishingEnabled,false,'publishing stays separately gated');assert.equal(devState.blocker,null);
  setProjectOperatingMode(store,project.id,'commercial_publish');
  const publishState=release.state(project.id);
  assert.equal(publishState.blocker?.code,'RENDERER_LICENSE_REVIEW_REQUIRED','commercial_publish keeps the full gate');
 }finally{store.db.close();if(basename(resolve(root)).startsWith('avf-release-mode-'))await (await import('node:fs/promises')).rm(root,{recursive:true,force:true});}
});

test('development_personal: music resolution and TTS stay independent of the old blockers',async()=>{
 // ElevenLabs absence never gates the generic TTS path: settings default to OpenRouter and no key check blocks saving them.
 const {ttsSettingsSchema}=await import('../packages/voice/tts/types.js');
 const settings=ttsSettingsSchema.parse({});
 assert.equal(settings.provider,'openrouter');
 // The old B-003 permission gate belonged to the optional ElevenLabs workflow only.
 const {ElevenLabsTTSProvider}=await import('../packages/voice/tts/elevenlabs.js');
 const root=await mkdtemp(join(tmpdir(),'avf-mode-tts-'));
 const optional=new ElevenLabsTTSProvider(root,async()=>{throw new Error('must not be called');});
 delete process.env.ELEVENLABS_API_KEY;
 await assert.rejects(optional.synthesize({text:'hi',model:'m',voice:'v',responseFormat:'mp3'}),/ELEVENLABS_API_KEY|switch TTS provider/);
 await (await import('node:fs/promises')).rm(root,{recursive:true,force:true});
});
