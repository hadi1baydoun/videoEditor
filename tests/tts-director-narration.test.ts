import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {Store,hashJson} from '../packages/core/store.js';
import {AppError} from '../packages/core/contracts.js';
import {tools,run,hashFile,importSource,renderDraft,probe,commitFile} from '../packages/core/media.js';
import {TrustStore,bindFixtureVersionTrust} from '../packages/core/trust.js';
import {ApprovalStore} from '../packages/approvals/store.js';
import {assertGenericTtsPublishable,assertProductionRightsCurrent,getApprovedProduction} from '../packages/core/production.js';
import {setProjectOperatingMode} from '../packages/core/policy.js';
import {NarrationFittingService} from '../packages/core/narration-fitting.js';
import {resolvePlanningVoice,selectedPlanningVoice} from '../packages/voice/activation.js';
import {genericTtsProvider,isGenericTtsVoiceId,ttsPlanningVoiceId} from '../packages/voice/tts/planning.js';
import {OpenRouterTTSProvider,OPENROUTER_SPEECH_URL,type FetchLike} from '../packages/voice/tts/openrouter.js';
import {ElevenLabsTTSProvider} from '../packages/voice/tts/elevenlabs.js';
import {KokoroTTSProvider} from '../packages/voice/tts/kokoro.js';
import {proposalCreditEstimate,voicePlanningContext} from '../packages/director/workflow.js';
import {TtsService,type TtsOutput} from '../apps/server/tts.js';
import {createApp} from '../apps/server/app.js';
import {coverage,type EvidenceManifest} from '../packages/understanding/logic.js';
import type {VoiceObservation} from '../packages/voice/preflight.js';
import type {TimelinePlan} from '../packages/timeline/schemas.js';

const code=(expected:string)=>(error:unknown)=>{assert.ok(error instanceof AppError,`expected AppError ${expected}, got ${String(error)}`);assert.equal(error.code,expected);return true;};
const OWNER_VOICE='openrouter:deepgram/flux-tts:free:flux-cliff-en',KEY='OPENROUTER_API_KEY';
/** Run with the OpenRouter key controlled by the test (never a real key; restored afterwards). */
async function withKey<T>(value:string|null,body:()=>Promise<T>|T):Promise<T>{const prior=process.env[KEY];if(value===null)delete process.env[KEY];else process.env[KEY]=value;try{return await body();}finally{if(prior===undefined)delete process.env[KEY];else process.env[KEY]=prior;}}
const saveSettings=(store:Store,settings:unknown)=>{store.db.exec('CREATE TABLE IF NOT EXISTS service_settings(key TEXT PRIMARY KEY,json TEXT NOT NULL)');store.db.prepare("INSERT INTO service_settings VALUES('tts.settings',?) ON CONFLICT(key) DO UPDATE SET json=excluded.json").run(JSON.stringify(settings));};
const premade={observedAt:new Date().toISOString(),developmentVoice:{voiceId:'ElevenPremade01',name:'TEST premade',category:'premade'}} as unknown as VoiceObservation;
function wavBuffer(seconds:number):Buffer{const sampleRate=8000,dataBytes=Math.floor(seconds*sampleRate)*2,header=Buffer.alloc(44);header.write('RIFF',0,'ascii');header.writeUInt32LE(36+dataBytes,4);header.write('WAVE',8,'ascii');header.write('fmt ',12,'ascii');header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(1,22);header.writeUInt32LE(sampleRate,24);header.writeUInt32LE(sampleRate*2,28);header.writeUInt16LE(2,32);header.writeUInt16LE(16,34);header.write('data',36,'ascii');header.writeUInt32LE(dataBytes,40);return Buffer.concat([header,Buffer.alloc(dataBytes)]);}

test('planning voice: stable bounded OpenRouter identity from TTS settings; ElevenLabs activation behaviour unchanged',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-tts-plan-')),store=new Store(root);
 try{
  assert.equal(ttsPlanningVoiceId({provider:'openrouter',model:'deepgram/flux-tts:free',voice:'flux-cliff-en'}),OWNER_VOICE);
  const long=ttsPlanningVoiceId({provider:'openrouter',model:'m'.repeat(200),voice:'v'.repeat(200)});assert.ok(long.length<=128);assert.match(long,/^openrouter:sha256:[a-f0-9]{64}$/);assert.equal(long,ttsPlanningVoiceId({provider:'openrouter',model:'m'.repeat(200),voice:'v'.repeat(200)}));
  assert.equal(genericTtsProvider(OWNER_VOICE),'openrouter');assert.equal(genericTtsProvider('ElevenPremade01'),null);assert.equal(genericTtsProvider('unknown:model:voice'),null);assert.equal(isGenericTtsVoiceId(null),false);
  // No saved settings, no ElevenLabs observation, no key: nothing is configured.
  await withKey(null,()=>assert.equal(resolvePlanningVoice(store,null,root),null));
  // Defaults + key present → the default free OpenRouter voice (deepgram/flux-tts:free was retired by OpenRouter in 2026-10).
  await withKey('sk-or-test-key-not-sent',()=>assert.equal(resolvePlanningVoice(store,null,root)?.voiceId,'openrouter:fish-audio/s2.1-pro-free:free:model-default'));
  // ElevenLabs premade observation keeps winning while the owner never saved a TTS selection (unchanged behaviour).
  await withKey('sk-or-test-key-not-sent',()=>{assert.equal(resolvePlanningVoice(store,premade,root)?.voiceId,'ElevenPremade01');assert.equal(selectedPlanningVoice(store,premade)?.voiceId,'ElevenPremade01');});
  // An explicitly saved OpenRouter selection is the owner's current choice.
  saveSettings(store,{provider:'openrouter',model:'openai/gpt-4o-mini-tts',voice:'alloy'});
  await withKey('sk-or-test-key-not-sent',()=>{const voice=resolvePlanningVoice(store,premade,root);assert.equal(voice?.voiceId,'openrouter:openai/gpt-4o-mini-tts:alloy');assert.equal(voice?.profile,'development');});
  // Saved OpenRouter but the key is missing: no silent substitution by ElevenLabs.
  await withKey(null,()=>assert.equal(resolvePlanningVoice(store,premade,root),null));
  // Saved ElevenLabs provider: the existing ElevenLabs activation path is used unchanged.
  saveSettings(store,{provider:'elevenlabs',model:'eleven_multilingual_v2',voice:'ElevenPremade01'});
  await withKey('sk-or-test-key-not-sent',()=>assert.equal(resolvePlanningVoice(store,premade,root)?.voiceId,'ElevenPremade01'));
  // Credits are ElevenLabs-specific: generic TTS estimates are not credit-metered and never require a permit.
  const project=store.createProject({title:'TEST credits',goal:'Credit estimate basis.'},'TEST_FIXTURE'),context=voicePlanningContext(store,project.id,null);
  const generic=proposalCreditEstimate({voiceId:OWNER_VOICE,narration:[{text:'Hello there.'}]} as never,context);assert.equal(generic.basis,'GENERIC_TTS_NOT_CREDIT_METERED');assert.equal(generic.estimatedCredits,null);assert.equal(generic.incrementalGenerationRequiresPermit,false);assert.equal(generic.characters,12);
  const eleven=proposalCreditEstimate({voiceId:'ElevenPremade01',narration:[{text:'Hello there.'}]} as never,context);assert.equal(eleven.basis,'UNVERIFIED_RATE');assert.equal(eleven.incrementalGenerationRequiresPermit,true);
 }finally{store.db.close();}
});

test('TEST_FIXTURE: Director accepts NARRATED with the configured OpenRouter TTS voice (no request sent)',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-tts-director-')),instance=await createApp({dataRoot:root,worker:false,secretsRoot:root}),{app,store}=instance,host='127.0.0.1:4317';
 try{await withKey(null,async()=>{
  const session=await app.inject({url:'/api/session',headers:{host}}),headers={host,cookie:String(session.headers['set-cookie']).split(';')[0],origin:`http://${host}`,'x-csrf-token':session.json().csrfToken};const project=store.createProject({title:'TEST TTS Director',goal:'Explain a synthetic workflow clearly.'},'TEST_FIXTURE');const sourcePath=join(root,'staging','fixture-source.bin');await writeFile(sourcePath,'TEST_FIXTURE_PROTOCOL_SOURCE_NOT_MEDIA');const source=await commitFile(store,sourcePath,'application/octet-stream',{kind:'TEST_FIXTURE_PROTOCOL'});store.linkSource(project.id,{id:source.id,name:'fixture.mp4',sha256:source.sha256,durationUs:6e6,width:1280,height:720,mime:source.mime,playbackId:null,thumbnailIds:[]});
  const trust=new TrustStore(store);trust.recordRights(project.id,{sourceId:source.id,sourceSha256:source.sha256,permitted:true,statement:'TEST actor synthetic protocol fixture only.',confirmed:true});const policy=trust.approvePolicy(project.id,{sourceId:source.id,sourceSha256:source.sha256,expectedVersion:0,masks:[],confirmed:true});const imagePath=join(root,'staging','fixture.png');await writeFile(imagePath,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p1sAAAAASUVORK5CYII=','base64'));const image=await commitFile(store,imagePath,'image/png',{kind:'TEST_FIXTURE_PROTOCOL_PIXEL'}),artifactId=randomUUID();const artifact={id:artifactId,kind:'FRAME' as const,sha256:image.sha256,bytes:image.size,width:1,height:1,parentId:null,requestedTimeUs:0,sourceTimeUs:0,ptsTicks:'0',maskIds:[],crop:null,delivery:'LOCAL_ONLY' as const,inspection:'NOT_INSPECTED' as const};const manifest:EvidenceManifest={schemaVersion:'1.0',id:randomUUID(),createdAtUtc:new Date().toISOString(),evidenceClass:'TEST_FIXTURE',source:{id:source.id,sha256:source.sha256,durationUs:6e6,startTimeUs:0,width:1280,height:720,timebase:{num:1,den:30},fps:{num:30,den:1},hasAudio:false,evidenceClass:'TEST_FIXTURE'},privacyPolicyId:policy.id,privacyPolicyVersion:policy.version,privacyApprovalStatus:'APPROVED',privacyReviewRequired:true,artifacts:[artifact],deliveries:[],inspections:[],coverage:coverage(6e6,[artifact])};const pack=trust.savePackage({id:randomUUID(),projectId:project.id,sourceId:source.id,policyId:policy.id,createdAt:new Date().toISOString(),manifest,images:[{id:artifactId,assetId:image.id,kind:'FRAME',sourceTimeUs:0,width:1,height:1}]});trust.inspect(project.id,{packageId:pack.id,artifactId,artifactSha256:image.sha256,readable:true,observation:'A synthetic test pixel.',confirmed:true});trust.approveEgress(project.id,{packageId:pack.id,packageHash:pack.hash,provider:'Codex',reviewedArtifactHashes:[image.sha256],confirmed:true});
  const body={mode:'PLAN',provider:'Codex',packageIds:[pack.id],narrationMode:'NARRATED'},state=async()=>(await app.inject({url:`/api/projects/${project.id}/director`,headers})).json();
  assert.equal((await state()).developmentVoiceReady,false);let response=await app.inject({method:'POST',url:`/api/projects/${project.id}/director/prepare`,headers,payload:body});assert.equal(response.json().error.code,'VOICE_NOT_CONFIGURED');
  response=await app.inject({method:'POST',url:'/api/tts/settings',headers,payload:{provider:'openrouter',model:'deepgram/flux-tts:free',voice:'flux-cliff-en',responseFormat:'mp3'}});assert.equal(response.statusCode,200,response.body);
  await withKey('sk-or-test-key-not-sent',async()=>{
   assert.equal((await state()).developmentVoiceReady,true);const tts=(await app.inject({url:'/api/tts',headers})).json();assert.equal(tts.planningVoiceId,OWNER_VOICE);assert.equal(tts.directorNarrationReady,true);
   response=await app.inject({method:'POST',url:`/api/projects/${project.id}/director/prepare`,headers,payload:body});assert.equal(response.statusCode,200,response.body);const prepared=response.json();assert.equal(prepared.mediaSent,false);
   const record=JSON.parse(String(store.db.prepare('SELECT json FROM director_runs WHERE id=?').get(prepared.id)!.json));assert.equal(record.context.narrationMode,'NARRATED');assert.equal(record.context.voiceId,OWNER_VOICE);assert.equal(JSON.stringify(record.context).includes('sk-or-test'),false);
  });
 });}finally{await app.close();assert.ok(resolve(root).startsWith(resolve(tmpdir())));await rm(root,{recursive:true,force:true});}
});

test('TEST_FIXTURE: approved NARRATED version is synthesized through the configured TTS adapter (mocked HTTP), cached by hash, fitted and rendered',{timeout:180_000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-tts-generate-')),store=new Store(root),native=await tools('fixture');
 try{await withKey('sk-or-test-key-not-sent',async()=>{
  const p=store.createProject({title:'TEST_FIXTURE TTS narration',goal:'Generic TTS narration without network.'},'TEST_FIXTURE'),input=join(root,'staging','TEST_SOURCE.mp4');
  await run(native.ffmpeg,['-v','error','-f','lavfi','-i','testsrc2=size=160x96:rate=30:duration=3','-an','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-n',input]);const imported=await importSource(store,p.id,input,'TEST_FIXTURE source.mp4'),trust=new TrustStore(store);trust.approvePolicy(p.id,{sourceId:imported.id,sourceSha256:imported.sha256,expectedVersion:0,masks:[],confirmed:true});
  const plan:TimelinePlan={schemaVersion:'1.0',projectId:p.id,evidenceClass:'TEST_FIXTURE',title:'TEST_FIXTURE TTS narration',width:1280,height:720,fps:30,segments:[{assetId:imported.id,inUs:0,outUs:3e6,rate:1}],highlights:[]};
  const first=randomUUID(),second=randomUUID(),production={narrationMode:'NARRATED' as const,voiceId:OWNER_VOICE,segments:[{id:first,text:'Hello.',claimIds:[],outputStartUs:0,outputEndUs:1e6},{id:second,text:'Continue.',claimIds:[],outputStartUs:1_500_000,outputEndUs:2_900_000}],musicCandidateId:null},productionHash=hashJson(production),base=store.addVersion(p.id,plan),runId=randomUUID();bindFixtureVersionTrust(store,p.id,base.id);
  // Explicitly synthetic protocol lineage; no native transport or owner proof.
  store.db.exec('CREATE TABLE IF NOT EXISTS director_runs(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,json TEXT NOT NULL)');store.db.prepare('INSERT INTO director_runs VALUES(?,?,?)').run(runId,p.id,JSON.stringify({id:runId,versionId:base.id,status:'VALIDATED',production,productionHash,result:{status:'VALIDATED',mediaSent:true,completion:{submission:{testFixture:'SIMULATED_PROTOCOL_NOT_PROVIDER_PROOF'}},validation:{corePlan:base.plan}},testFixture:'NOT_NATIVE_PROOF'}));const snapshot=JSON.parse(String(store.db.prepare('SELECT json FROM trust_versions WHERE version_id=?').get(base.id)!.json));store.db.prepare('UPDATE trust_versions SET json=? WHERE version_id=?').run(JSON.stringify({...snapshot,productionHash}),base.id);
  const approvals=new ApprovalStore(store);approvals.approve(p.id,{versionId:base.id,planHash:base.hash,expectedLatestVersionId:base.id,expectedRevision:0,requestId:randomUUID(),scope:'PLAN',action:'APPROVE_EXACT_PLAN'});
  // Mocked OpenRouter HTTP: the adapter builds the real request; bytes are a local WAV whose length depends on the text.
  const calls:{url:string;body:Record<string,unknown>;auth:string}[]=[],fetcher:FetchLike=async(url,init)=>{const body=JSON.parse(init.body!);calls.push({url,body,auth:init.headers.Authorization});return {status:200,headers:{'content-type':'audio/wav','x-request-id':`TEST-${calls.length}`},body:wavBuffer(body.input==='Hello.'?1.7:0.5)};};
  let elevenCalls=0;const eleven=new ElevenLabsTTSProvider(root,async()=>{elevenCalls++;throw new Error('ElevenLabs must not be called');}),service=new TtsService(store,root,projectRoot=>({openrouter:new OpenRouterTTSProvider(projectRoot,fetcher),elevenlabs:eleven,kokoro:new KokoroTTSProvider(projectRoot)}));
  service.saveSettings({provider:'openrouter',model:'deepgram/flux-tts:free',voice:'flux-cliff-en',responseFormat:'wav'});
  const generated=await service.generateAll(p.id,{versionId:base.id,action:'GENERATE_TTS_NARRATION_ALL'});
  assert.equal(calls.length,2);assert.equal(elevenCalls,0);assert.equal(calls[0].url,OPENROUTER_SPEECH_URL);assert.equal(calls[0].auth,'Bearer sk-or-test-key-not-sent');assert.deepEqual(calls.map(c=>[c.body.model,c.body.voice,c.body.input,c.body.response_format]),[['deepgram/flux-tts:free','flux-cliff-en','Hello.','wav'],['deepgram/flux-tts:free','flux-cliff-en','Continue.','wav']]);
  assert.equal(generated.generated,2);assert.deepEqual(generated.requiresTimingRevision,[first]);assert.equal(generated.captionStatus,'APPROXIMATE_UNAVAILABLE');
  const [one,two]=generated.outputs as TtsOutput[];assert.equal(one.durationUs,1_700_000);assert.equal(two.durationUs,500_000);assert.equal(two.timingStatus,'FIT');assert.equal(one.voiceId,OWNER_VOICE);assert.equal(one.text,'Hello.');assert.equal(one.generationId,'TEST-1');assert.equal(await hashFile(store.asset(one.audioId).path),one.audioSha256);assert.equal(JSON.stringify(service.outputs(p.id)).includes('sk-or-test'),false);
  // Idempotent: a second request reuses the immutable outputs without another provider call.
  const again=await service.generateAll(p.id,{versionId:base.id,action:'GENERATE_TTS_NARRATION_ALL'});assert.equal(again.reused,2);assert.equal(calls.length,2);
  // Generic TTS voice: no ElevenLabs owner authorization is required in development_personal; commercial publishing is gated honestly.
  assert.equal(assertProductionRightsCurrent(store,p.id,base.id)?.id,'GENERIC_TTS_PROVENANCE');assertGenericTtsPublishable(store,p.id,base.id);setProjectOperatingMode(store,p.id,'commercial_publish');assert.throws(()=>assertGenericTtsPublishable(store,p.id,base.id),code('TTS_VOICE_RIGHTS_REQUIRED'));setProjectOperatingMode(store,p.id,'development_personal');
  assert.throws(()=>getApprovedProduction(store,p.id,base.id),code('SPEECH_OUTPUT_MISMATCH'));
  // Narration fitting works on measured TTS audio: explicit hold, new draft, approval, then reuse by request hash without generation.
  const fitting=new NarrationFittingService(store),proposal=await fitting.prepare(p.id,{versionId:base.id,planHash:base.hash,outputId:one.id}),accepted=await fitting.accept(p.id,{proposalId:proposal.id,proposalHash:proposal.hash,expectedLatestVersionId:base.id,confirmedFrozenFrameContext:true}),revision=accepted.version;
  approvals.approve(p.id,{versionId:revision.id,planHash:revision.hash,expectedLatestVersionId:revision.id,expectedRevision:approvals.revision(p.id),requestId:randomUUID(),scope:'PLAN',action:'APPROVE_EXACT_PLAN'});
  const cached=await service.generateAll(p.id,{versionId:revision.id,action:'GENERATE_TTS_NARRATION_ALL'});assert.equal(calls.length,2);assert.equal(cached.reused,2);assert.deepEqual(cached.requiresTimingRevision,[]);assert.deepEqual(cached.outputs.map(o=>o.audioSha256),[one.audioSha256,two.audioSha256]);assert.deepEqual(cached.outputs.map(o=>o.reusedFromOutputId),[one.id,two.id]);
  const reused=await fitting.reuse(p.id,{proposalId:proposal.id,proposalHash:proposal.hash,versionId:revision.id,action:'REUSE_RETAINED_AUDIO_WITHOUT_GENERATION'});assert.equal(reused.generationRequests,0);assert.deepEqual(reused.unfittedSegmentIds,[]);
  const approved=getApprovedProduction(store,p.id,revision.id)!;assert.equal(approved.audioTracks.length,2);assert.equal(approved.captionTracks.length,0);assert.deepEqual(approved.audioTracks.map(t=>t.durationUs),[1_700_000,500_000]);
  const rendered=await renderDraft(store,p.id,revision.id),probed=await probe(rendered.path);assert.ok(probed.raw.streams.some((s:{codec_type:string})=>s.codec_type==='audio'));
  // Changing the TTS selection after approval never silently substitutes the approved voice.
  service.saveSettings({provider:'openrouter',model:'deepgram/flux-tts:free',voice:'another-voice',responseFormat:'wav'});await assert.rejects(service.generateAll(p.id,{versionId:base.id,action:'GENERATE_TTS_NARRATION_ALL'}),code('TTS_VOICE_CHANGED'));
  assert.throws(()=>(service as unknown as {approvedSettings:(voiceId:string)=>unknown}).approvedSettings('ElevenPremade01'),code('VOICE_CHANGED'));assert.equal(calls.length,2);
 });}finally{store.close();assert.ok(resolve(root).startsWith(resolve(tmpdir())));await rm(root,{recursive:true,force:true}).catch(()=>{});}
});
