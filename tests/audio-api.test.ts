import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createApp} from '../apps/server/app.js';
import {executeAudioFixture,type AudioWorkspaceState} from '../apps/server/audio.js';
import {AppError} from '../packages/core/contracts.js';
import {hashFile} from '../packages/core/media.js';

const host='127.0.0.1:4317';
async function fixtureApp(){const root=await mkdtemp(join(tmpdir(),'avf-audio-api-')),instance=await createApp({dataRoot:root,worker:false}),session=await instance.app.inject({url:'/api/session',headers:{host}});const cookie=String(session.headers['set-cookie']).split(';')[0],headers={host,cookie,'x-csrf-token':session.json().csrfToken,origin:`http://${host}`};const cleanup=async()=>{await instance.app.close();assert.ok(resolve(root).startsWith(resolve(tmpdir())));await rm(root,{recursive:true,force:true});};return {...instance,root,headers,cleanup};}
test('audio fixture API enforces app auth/CSRF, exact origin, fixture provenance and strict empty body',async()=>{
  const {app,store,headers,cleanup}=await fixtureApp();try{
    const real=store.createProject({title:'Owner media',goal:'Must not authorize fixture audio'}),fixture=store.createProject({title:'Audio contract test',goal:'Synthetic local only'},'TEST_FIXTURE'),path=`/api/projects/${fixture.id}/audio/fixture`;
    assert.equal((await app.inject({method:'POST',url:path,headers:{host},payload:{}})).statusCode,401);
    assert.equal((await app.inject({method:'POST',url:path,headers:{host,cookie:headers.cookie},payload:{}})).statusCode,403);
    assert.equal((await app.inject({method:'POST',url:path,headers:{...headers,origin:'https://foreign.example'},payload:{}})).statusCode,403);
    const forbidden=await app.inject({method:'POST',url:`/api/projects/${real.id}/audio/fixture`,headers,payload:{}});assert.equal(forbidden.statusCode,403);assert.equal(forbidden.json().error.code,'AUDIO_FIXTURE_ONLY');assert.equal(store.jobs(real.id).length,0);
    for(const payload of [{authorization:{kind:'TEST_FIXTURE'}},{assetId:'client-asset'},{rightsId:'fake-rights'},{filter:'arbitrary'},{voiceId:'paid-production'}])assert.equal((await app.inject({method:'POST',url:path,headers,payload})).statusCode,400);
    const queued=await app.inject({method:'POST',url:path,headers,payload:{}});assert.equal(queued.statusCode,200);assert.equal(queued.json().job.type,'AUDIO_FIXTURE');assert.equal(queued.json().run.status,'QUEUED');assert.equal(queued.json().run.result,null);assert.equal('workDirectory' in queued.json().run,false);
    const repeat=await app.inject({method:'POST',url:path,headers,payload:{}});assert.equal(repeat.json().job.id,queued.json().job.id);assert.equal(store.jobs(fixture.id).length,1);assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM audio_runs').get()?.n,1);assert.ok(store.db.prepare('SELECT version FROM schema_migrations WHERE version=6').get());
    const realStatus=await app.inject({url:`/api/projects/${real.id}/audio`,headers});assert.equal(realStatus.json().enabled,false);assert.deepEqual(realStatus.json().runs,[]);
  }finally{await cleanup();}
});
test('durable audio jobs preserve queued cancellation and process interruption across restart',async()=>{
  const first=await fixtureApp();const fixture=first.store.createProject({title:'Recovery test',goal:'Synthetic restart checks'},'TEST_FIXTURE');let closed=false;try{
    const queue=await first.app.inject({method:'POST',url:`/api/projects/${fixture.id}/audio/fixture`,headers:first.headers,payload:{}}),id=queue.json().job.id;first.worker.cancel(id);
    let status=(await first.app.inject({url:`/api/projects/${fixture.id}/audio`,headers:first.headers})).json<AudioWorkspaceState>();assert.equal(status.runs[0].status,'CANCELLED');assert.equal(status.runs[0].result,null);
    first.worker.resume(id);assert.equal(first.store.claimNext()?.id,id);assert.equal(first.store.job(id).status,'RUNNING');await first.app.close();closed=true;
    const second=await createApp({dataRoot:first.root,worker:false});try{second.store.reconcile();const session=await second.app.inject({url:'/api/session',headers:{host}}),headers={host,cookie:String(session.headers['set-cookie']).split(';')[0]};status=(await second.app.inject({url:`/api/projects/${fixture.id}/audio`,headers})).json<AudioWorkspaceState>();assert.equal(status.runs[0].status,'PAUSED');assert.equal(status.runs[0].error?.code,'PROCESS_INTERRUPTED');assert.equal(status.runs[0].result,null);assert.equal(second.store.jobs(fixture.id).length,1);assert.equal(second.store.db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE version=6').get()?.n,1);}finally{await second.app.close();}
  }finally{if(!closed)await first.app.close();assert.ok(resolve(first.root).startsWith(resolve(tmpdir())));await rm(first.root,{recursive:true,force:true});}
});
test('claimed execution records injected local failure, retains committed IDs and cleans only its owned directory', {timeout:90_000},async()=>{
  const {app,store,root,headers,cleanup}=await fixtureApp();try{
    const fixture=store.createProject({title:'Failure recovery test',goal:'Synthetic failure after immutable commit'},'TEST_FIXTURE');const queued=(await app.inject({method:'POST',url:`/api/projects/${fixture.id}/audio/fixture`,headers,payload:{}})).json();
    await assert.rejects(executeAudioFixture(store,fixture.id),e=>e instanceof AppError&&e.code==='AUDIO_JOB_NOT_CLAIMED');store.claimNext();
    const unrelated=join(root,'cache','unrelated-sentinel');await mkdir(unrelated);await writeFile(join(unrelated,'keep.txt'),'preserve');
    await assert.rejects(executeAudioFixture(store,fixture.id,undefined,stage=>{if(stage==='Measuring synthetic narration')throw new AppError('TEST_ACTOR_FAILURE','Deliberate fixture fault after input commit.');}),e=>e instanceof AppError&&e.code==='TEST_ACTOR_FAILURE');store.updateJob(queued.job.id,{status:'FAILED',error:'TEST_ACTOR_FAILURE',stage:'Synthetic fault'});
    const state=(await app.inject({url:`/api/projects/${fixture.id}/audio`,headers})).json<AudioWorkspaceState>(),run=state.runs[0];assert.equal(run.status,'FAILED');assert.equal(run.error?.code,'TEST_ACTOR_FAILURE');assert.equal(run.result,null);assert.equal(run.cleanupStatus,'COMPLETE');assert.equal(run.retainedAssets.length,2);for(const asset of run.retainedAssets)assert.equal(await hashFile(store.asset(asset.id).path),asset.sha256);assert.deepEqual((await readdir(join(root,'cache'))).filter(name=>name.startsWith('audio-run-')),[]);assert.equal(await readFile(join(unrelated,'keep.txt'),'utf8'),'preserve');
    // Simulate interruption in the narrow commit→asset-ID-journal window.
    const row=store.db.prepare('SELECT json FROM audio_runs WHERE id=?').get(run.id),record=JSON.parse(String(row?.json));record.retainedAssets=[];store.db.prepare('UPDATE audio_runs SET json=? WHERE id=?').run(JSON.stringify(record),run.id);const recovered=(await app.inject({url:`/api/projects/${fixture.id}/audio`,headers})).json<AudioWorkspaceState>();assert.equal(recovered.runs[0].retainedAssets.length,2);assert.equal('artifactIntents' in recovered.runs[0],false);
  }finally{await cleanup();}
});
test('TEST_FIXTURE: actual queued worker produces immutable playable audio, measured QA and labelled sidecar assets', {timeout:180_000},async t=>{
  const {app,store,worker,root,headers,cleanup}=await fixtureApp();try{
    const fixture=store.createProject({title:'Audio native vertical path',goal:'Actual FFmpeg through durable worker'},'TEST_FIXTURE'),path=`/api/projects/${fixture.id}/audio/fixture`;const queued=(await app.inject({method:'POST',url:path,headers,payload:{}})).json();await worker.tick();assert.equal(store.job(queued.job.id).status,'SUCCEEDED',JSON.stringify(store.job(queued.job.id)));
    const response=await app.inject({url:`/api/projects/${fixture.id}/audio`,headers});assert.equal(response.statusCode,200);const run=response.json<AudioWorkspaceState>().runs[0],report=run.result!;assert.equal(run.status,'SUCCEEDED');assert.equal(run.cleanupStatus,'COMPLETE');assert.equal(run.retainedAssets.length,13);assert.equal(report.evidenceClass,'TEST_FIXTURE');assert.equal(report.voiceProvider,'NOT_CALLED');assert.equal(report.spend,0);assert.equal(report.listeningStatus,'PENDING');assert.equal(report.realVoiceStatus,'NOT_VERIFIED');assert.equal(report.captions.length,4);assert.equal(report.mix.sampleRate,48000);assert.equal(report.mix.channels,2);assert.equal(report.mix.durationUs,12_000_000);assert.ok(Math.abs(report.normalized.integratedLufs!+16)<=1);assert.ok(report.mix.truePeakDbtp!<=-1);assert.equal(JSON.stringify(report).includes(root),false);
    const playable=await app.inject({url:`/api/assets/${report.mixId}`,headers:{...headers,range:'bytes=0-43'}});assert.equal(playable.statusCode,206);assert.match(String(playable.headers['content-type']),/^audio\/wav/u);assert.equal(playable.rawPayload.subarray(0,4).toString(),'RIFF');
    for(const caption of report.captions){const srt=await app.inject({url:`/api/assets/${caption.srtId}`,headers}),vtt=await app.inject({url:`/api/assets/${caption.vttId}`,headers});assert.equal(srt.statusCode,200);assert.match(srt.body,/00:00:00,000 --> /u);assert.match(vtt.body,/^WEBVTT/u);if(caption.language==='ar')assert.ok(vtt.body.includes('الربح 10.'));}
    const before=store.db.prepare('SELECT COUNT(*) AS n FROM assets').get()?.n;const again=(await app.inject({method:'POST',url:path,headers,payload:{}})).json();assert.equal(again.run.result.mixId,report.mixId);assert.equal(again.job.id,queued.job.id);await worker.tick();assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM assets').get()?.n,before);assert.equal(store.jobs(fixture.id).length,1);
    for(const artifact of report.artifacts)assert.equal(await hashFile(store.asset(artifact.id).path),artifact.sha256);assert.deepEqual((await readdir(join(root,'cache'))).filter(name=>name.startsWith('audio-run-')),[]);assert.deepEqual(await readdir(join(root,'staging')),[]);
    // Upgrade a real completed run written before the cleanup journal existed.
    const legacy=JSON.parse(String(store.db.prepare('SELECT json FROM audio_runs WHERE id=?').get(run.id)?.json));
    for(const key of ['retainedAssets','artifactIntents','workDirectory','cleanupStatus'])delete legacy[key];
    store.db.prepare('UPDATE audio_runs SET json=? WHERE id=?').run(JSON.stringify(legacy),run.id);
    const upgradedResponse=await app.inject({url:`/api/projects/${fixture.id}/audio`,headers});assert.equal(upgradedResponse.statusCode,200);
    const upgraded=upgradedResponse.json<AudioWorkspaceState>().runs[0];assert.deepEqual(upgraded.result,report);assert.equal(upgraded.retainedAssets.length,13);assert.equal(upgraded.cleanupStatus,'NOT_STARTED');assert.equal('artifactIntents' in upgraded,false);
    assert.equal((await app.inject({method:'POST',url:path,headers,payload:{}})).json().job.id,queued.job.id);assert.equal(store.jobs(fixture.id).length,1);
    t.diagnostic(JSON.stringify({evidenceClass:'TEST_FIXTURE',ffmpeg:report.ffmpegVersion,mixLufs:report.mix.integratedLufs,mixTruePeakDbtp:report.mix.truePeakDbtp,outputAssets:report.artifacts.length,cleanup:run.cleanupStatus,voiceProvider:report.voiceProvider}));
  }finally{await cleanup();}
});
