import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {createApp} from '../apps/server/app.js';
import {advanceSetup} from '../apps/server/auto-production.js';
import {TrustStore} from '../packages/core/trust.js';
import {commitFile} from '../packages/core/media.js';
import {coverage,type EvidenceManifest} from '../packages/understanding/logic.js';
import type {Store} from '../packages/core/store.js';
const host='127.0.0.1:4317',PIXEL='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p1sAAAAASUVORK5CYII=';
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));

async function source(store:Store,root:string,projectId:string){
 const path=join(root,'staging',`${randomUUID()}.bin`);await writeFile(path,`TEST_FIXTURE_PROTOCOL_SOURCE ${randomUUID()}`);
 const asset=await commitFile(store,path,'application/octet-stream',{kind:'TEST_FIXTURE_PROTOCOL'});
 store.linkSource(projectId,{id:asset.id,name:'TEST_recording.mp4',sha256:asset.sha256,durationUs:6e6,width:1280,height:720,mime:asset.mime,playbackId:null,thumbnailIds:[]});return asset;
}
/** A one-frame sanitized package recorded as the automatic preprocessing result (synthetic pixel, no media sent). */
async function autoPackage(store:Store,root:string,projectId:string,src:{id:string;sha256:string},policy:{id:string;version:number}){
 const path=join(root,'staging',`${randomUUID()}.png`);await writeFile(path,Buffer.from(PIXEL,'base64'));const image=await commitFile(store,path,'image/png',{kind:'TEST_FIXTURE_PROTOCOL_PIXEL'}),artifactId=randomUUID();
 const artifact={id:artifactId,kind:'FRAME' as const,sha256:image.sha256,bytes:image.size,width:1,height:1,parentId:null,requestedTimeUs:0,sourceTimeUs:0,ptsTicks:'0',maskIds:[],crop:null,delivery:'LOCAL_ONLY' as const,inspection:'NOT_INSPECTED' as const};
 const manifest:EvidenceManifest={schemaVersion:'1.0',id:randomUUID(),createdAtUtc:new Date().toISOString(),evidenceClass:'TEST_FIXTURE',source:{id:src.id,sha256:src.sha256,durationUs:6e6,startTimeUs:0,width:1280,height:720,timebase:{num:1,den:30},fps:{num:30,den:1},hasAudio:false,evidenceClass:'TEST_FIXTURE'},privacyPolicyId:policy.id,privacyPolicyVersion:policy.version,privacyApprovalStatus:'APPROVED',privacyReviewRequired:true,artifacts:[artifact],deliveries:[],inspections:[],coverage:coverage(6e6,[artifact])};
 const pack=new TrustStore(store).savePackage({id:randomUUID(),projectId,sourceId:src.id,policyId:policy.id,createdAt:new Date().toISOString(),manifest,images:[{id:artifactId,assetId:image.id,kind:'FRAME',sourceTimeUs:0,width:1,height:1}]});
 const job=store.enqueue(projectId,'REVIEWED_EVIDENCE',{policyId:policy.id},`${projectId}:TEST:${randomUUID()}`);store.updateJob(job.id,{status:'SUCCEEDED'} as never);
 store.db.prepare('INSERT INTO auto_evidence VALUES(?,?,?)').run(randomUUID(),projectId,JSON.stringify({id:randomUUID(),jobId:job.id,packageId:pack.id,policyId:policy.id,frames:1,manifestHash:'x',extension:false,visualAnalysisMs:0,createdAt:new Date().toISOString()}));
 return pack;
}

test('TEST_FIXTURE: workspace policies replace repeated confirmations; Produce records sharing; Request changes reuses frames and sharing',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-simple-')),{app,store}=await createApp({dataRoot:root,worker:false,secretsRoot:root});
 try{
  const session=await app.inject({url:'/api/session',headers:{host}}),headers={host,cookie:String(session.headers['set-cookie']).split(';')[0],origin:`http://${host}`,'x-csrf-token':session.json().csrfToken};
  const call=async(method:'GET'|'POST',url:string,payload?:unknown)=>{const r=await app.inject({method,url,headers,...(payload===undefined?{}:{payload:payload as object})});return {status:r.statusCode,body:r.json()};};
  const project=store.createProject({title:'TEST simple flow',goal:'Explain a synthetic workflow.'}),src=await source(store,root,project.id),trust=new TrustStore(store);
  let prepared=0;const stub={prepare:async()=>{prepared++;return {} as never;}};

  // Policy off: nothing is recorded for the owner; the Simple view asks once.
  assert.equal((await call('GET','/api/workspace/policy')).body.ownerRecordings,null);
  await advanceSetup(store,project.id,stub);
  assert.equal(trust.state(project.id).rights.length,0);assert.equal((await call('GET',`/api/projects/${project.id}/auto`)).body.simpleState,'NEEDS_RIGHTS');

  // One-time owner decision: rights and a no-mask privacy review are recorded automatically; no masks are ever created.
  assert.equal((await call('POST','/api/workspace/policy',{ownerRecordings:true,confirmed:true})).status,200);
  await advanceSetup(store,project.id,stub);await advanceSetup(store,project.id,stub);
  const rights=trust.state(project.id).rights;assert.equal(rights.length,1);assert.equal(rights[0].permitted,true);assert.match(rights[0].statement,/created by me or authorized for editing\. \(workspace policy /);
  const policy=trust.currentPolicy(project.id,src.id)!;assert.equal(policy.masks.length,0);assert.equal(policy.version,1);assert.equal(prepared,2);
  assert.equal((await call('GET',`/api/projects/${project.id}/auto`)).body.simpleState,'READY_FOR_STYLE');

  // Test media never receives owner decisions; a revoked rights record is never overridden by the policy.
  const fixture=store.createProject({title:'TEST fixture',goal:'Boundary.'},'TEST_FIXTURE');await source(store,root,fixture.id);await advanceSetup(store,fixture.id,stub);assert.equal(trust.state(fixture.id).rights.length,0);
  const revoked=store.createProject({title:'TEST revoked',goal:'Boundary.'}),revokedSrc=await source(store,root,revoked.id);trust.recordRights(revoked.id,{sourceId:revokedSrc.id,sourceSha256:revokedSrc.sha256,permitted:false,statement:'Permission revoked from the local project interface.',confirmed:true});
  await advanceSetup(store,revoked.id,stub);assert.equal(trust.state(revoked.id).rights.every(r=>!r.permitted),true);assert.equal(trust.currentPolicy(revoked.id,revokedSrc.id),null);

  // Director choices expose exact models (none proven in this temp store) and only honoured effort levels.
  const choices=(await call('GET',`/api/projects/${project.id}/auto/providers`)).body;
  const glm=choices.providers.find((p:{id:string})=>p.id==='GLM');assert.equal(glm.activeModel,null);assert.deepEqual(glm.efforts,['low','high','max']);
  assert.deepEqual(choices.providers.find((p:{id:string})=>p.id==='Codex').efforts,['low','medium','high','xhigh']);

  const pack=await autoPackage(store,root,project.id,src,policy);
  assert.equal((await call('POST',`/api/projects/${project.id}/auto/start`,{confirmedSharing:true})).body.error.code,'STYLE_REQUIRED');
  assert.equal((await call('POST',`/api/projects/${project.id}/auto/style`,{contentType:'TUTORIAL',targetPlatforms:['YOUTUBE'],narrationMode:'NO_NARRATION',music:{mode:'CHOSEN',trackIds:[randomUUID()]},provider:'GLM'})).body.error.code,'MUSIC_NOT_LICENSED');
  assert.equal((await call('POST',`/api/projects/${project.id}/auto/style`,{contentType:'TUTORIAL',targetPlatforms:['YOUTUBE'],narrationMode:'NO_NARRATION',music:{mode:'NONE'},provider:'GLM',effort:'low'})).status,200);
  assert.equal((await call('GET',`/api/projects/${project.id}/auto`)).body.simpleState,'READY_TO_PRODUCE');
  assert.equal((await call('POST',`/api/projects/${project.id}/auto/start`,{})).status,400);

  // Produce video: the one owner action records sharing for exactly the prepared frames, then starts the run.
  assert.equal(trust.egress(project.id).length,0);
  const started=await call('POST',`/api/projects/${project.id}/auto/start`,{confirmedSharing:true,rememberProvider:true});assert.equal(started.status,200,JSON.stringify(started.body));
  const grants=trust.egress(project.id);assert.equal(grants.length,1);assert.equal(grants[0].packageId,pack.id);assert.equal(grants[0].provider,'GLM');assert.deepEqual(grants[0].reviewedArtifactHashes,pack.manifest.artifacts.map(a=>a.sha256));
  assert.equal(started.body.input.effort,'low');assert.equal(started.body.input.model,null);assert.deepEqual(started.body.input.musicTrackIds,[]);
  assert.deepEqual((await call('GET','/api/workspace/policy')).body.rememberedProviders.map((p:{provider:string;model:string|null})=>[p.provider,p.model]),[['GLM',null]]);
  const settle=async(id:string)=>{for(let i=0;i<200;i++){const run=(await call('GET',`/api/projects/${project.id}/auto`)).body.runs.find((r:{id:string})=>r.id===id);if(run.status!=='RUNNING')return run;await sleep(50);}throw new Error('run did not settle');};
  const first=await settle(started.body.id);assert.notEqual(first.status,'PREVIEW_READY');
  assert.equal((await call('POST',`/api/projects/${project.id}/auto/${first.id}/extend`,{confirmedSharing:true})).body.error.code,'AUTO_NOT_WAITING');
  assert.equal((await call('POST',`/api/projects/${project.id}/auto/${first.id}/revise`,{feedback:'Make the intro shorter.'})).body.error.code,'PREVIEW_REQUIRED');

  // Request changes on a watched preview: the child run reuses frames and sharing (no new grant) and sends the prior plan + change.
  const planRunId=randomUUID(),plan={schemaVersion:'1.0',id:randomUUID(),requestId:planRunId,projectId:project.id,type:'CREATIVE_PLAN',title:'TEST plan',opening:{text:'Learn the TEST flow'},closing:{text:'Try it yourself'},pacing:'BALANCED',scenes:[{sceneId:'S01',action:'KEEP',emphasis:[]}],music:[]};
  store.db.prepare('INSERT INTO director_runs VALUES(?,?,?)').run(planRunId,project.id,JSON.stringify({id:planRunId,projectId:project.id,status:'VALIDATED',response:plan,input:{provider:'GLM'}}));
  const row=store.db.prepare('SELECT json FROM auto_productions WHERE id=?').get(first.id) as {json:string};
  store.db.prepare('UPDATE auto_productions SET json=? WHERE id=?').run(JSON.stringify({...JSON.parse(row.json),status:'PREVIEW_READY',error:null,versionId:randomUUID(),directorRunIds:[planRunId]}),first.id);
  const revised=await call('POST',`/api/projects/${project.id}/auto/${first.id}/revise`,{feedback:'Make the intro shorter.'});assert.equal(revised.status,200,JSON.stringify(revised.body));
  assert.equal(revised.body.parentRunId,first.id);assert.deepEqual(revised.body.revision,{feedback:'Make the intro shorter.',priorPlanRunId:planRunId});
  assert.match(revised.body.stages.find((s:{stage:string})=>s.stage==='EVIDENCE').detail,/Reused from the previous version/);
  await settle(revised.body.id);assert.equal(trust.egress(project.id).length,1);
  const directorRows=store.db.prepare('SELECT json FROM director_runs WHERE project_id=? ORDER BY rowid DESC').all(project.id).map(r=>JSON.parse(String((r as {json:string}).json)));
  const child=directorRows.find(r=>r.input?.autoProductionId===revised.body.id);assert.ok(child,'the revision prepared a Director request');
  assert.equal(child.input.priorPlanRunId,planRunId);assert.equal(child.input.feedback,'Make the intro shorter.');
  assert.ok(child.context,`the revision context was built (status ${child.status}, ${JSON.stringify(child.error)})`);assert.equal(child.context.priorCreativePlan.id,plan.id);assert.equal(child.context.feedback,'Make the intro shorter.');

  // V1 proposals keep the five-track limit; V2 receives the pool.
  const tracks=Array.from({length:6},()=>randomUUID());
  assert.equal((await call('POST',`/api/projects/${project.id}/director/prepare`,{mode:'PLAN',provider:'GLM',packageIds:[pack.id],musicTrackIds:tracks})).body.error.code,'MUSIC_LIMIT');
 }finally{await app.close();await rm(root,{recursive:true,force:true});}
});
