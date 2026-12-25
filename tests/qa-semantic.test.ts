import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtemp,rm,readFile,writeFile,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createApp} from '../apps/server/app.js';
import {buildDirectorContext} from '../apps/server/director.js';
import {fixture,commitFile,tools,run} from '../packages/core/media.js';
import {ApprovalStore} from '../packages/approvals/store.js';
import {SemanticQaService,selectRenderedFrames} from '../packages/qa/semantic.js';
import {validate,planHash} from '../packages/director/validate.js';
import {prepareTask} from '../packages/director/runtime.js';
import type {DirectorRunResult} from '../packages/director/native.js';

const host='127.0.0.1:4317',H='a'.repeat(64);
test('rendered-frame selection is bounded, chronological and samples both sides of cuts',()=>{
  const plain=selectRenderedFrames({durationInFrames:180,fps:30,cutFrames:[],maxFrames:12});assert.equal(plain.length,12);assert.ok(plain.every((item,index)=>index===0||item.frame>plain[index-1].frame));assert.ok(plain.every(item=>item.reason==='EVEN'&&item.frame<180&&item.timeUs===Math.round(item.frame*1e6/30)));
  const cut=selectRenderedFrames({durationInFrames:180,fps:30,cutFrames:[90],maxFrames:12});assert.ok(cut.length<=12);assert.ok(cut.some(item=>item.reason==='CUT_AFTER'&&item.frame===99));assert.ok(cut.some(item=>item.reason==='CUT_BEFORE'&&item.frame===81));assert.ok(cut.every((item,index)=>index===0||item.frame>cut[index-1].frame));
  const many=selectRenderedFrames({durationInFrames:9000,fps:30,cutFrames:Array.from({length:60},(_,index)=>(index+1)*140),maxFrames:24});assert.ok(many.length<=24);assert.equal(new Set(many.map(item=>item.frame)).size,many.length);
  const tiny=selectRenderedFrames({durationInFrames:3,fps:30,cutFrames:[1],maxFrames:12});assert.ok(tiny.length<=3);assert.ok(tiny.every(item=>item.frame>=0&&item.frame<=2));
  assert.throws(()=>selectRenderedFrames({durationInFrames:0,fps:30,cutFrames:[],maxFrames:4}));
});
function renderedContext(){
  const projectId=randomUUID(),sourceId=randomUUID(),renderId=randomUUID(),frames=[randomUUID(),randomUUID()],versionId=randomUUID(),consent=randomUUID();
  const plan={schemaVersion:'1.0' as const,projectId,evidenceClass:'TEST_FIXTURE' as const,title:'Rendered protocol fixture',segments:[{assetId:sourceId,inUs:0,outUs:4e6,rate:1}],highlights:[],width:1280,height:720,fps:30};
  const hashOfPlan=planHash(plan);
  const context={schemaVersion:'1.0',requestId:randomUUID(),projectId,evidenceClass:'TEST_FIXTURE',mode:'REVIEW',goal:'Protocol fixture',audience:'Fixture users',sources:[{id:sourceId,name:'Source 1',sha256:H,durationUs:6e6,width:1280,height:720},{id:renderId,name:'Rendered output',sha256:'b'.repeat(64),durationUs:4e6,width:1280,height:720}],
    evidence:frames.map((id,index)=>({id,sourceId:renderId,sourceSha256:'b'.repeat(64),artifactSha256:(index?'c':'d').repeat(64),kind:'IMAGE',startUs:index*2e6,endUs:index*2e6+1,rect:{x:0,y:0,w:1,h:1},summary:'Rendered frame point.',readable:false,inspectionRecordId:null,privacyApprovalId:consent,egressApprovalId:consent})),
    numericFacts:[],observations:[],narrationMode:'NO_NARRATION',voiceId:null,musicCandidates:[],costEstimates:[],
    renderedReview:{kind:'RENDERED_OUTPUT_SEMANTIC_QA',versionId,versionHash:hashOfPlan,renderSourceId:renderId,renderSha256:'b'.repeat(64),packageId:randomUUID(),packageHash:'e'.repeat(64),frameEvidenceIds:frames,masking:'PRIVACY_MASKS_BAKED_INTO_RENDER',instructions:'Protocol fixture instructions.'},
    policyVersion:'f'.repeat(64),limits:{maxFrames:48,maxEvidenceRequests:1,maxCalls:3,maxResponseBytes:256*1024},baseVersion:{id:versionId,hash:hashOfPlan,plan},feedback:null};
  const response=(inspections?:unknown[],findings:unknown[]=[])=>({schemaVersion:'1.0',id:randomUUID(),requestId:context.requestId,projectId,type:'REVIEW',versionId,versionHash:hashOfPlan,findings,...(inspections?{inspections}:{}),approval:'NOT_GRANTED'});
  return {context,response,frames,sourceId,renderId};
}
test('a rendered-output REVIEW must report one inspection per attached rendered frame and cite only those frames',()=>{
  const {context,response,frames,sourceId,renderId}=renderedContext(),inspect=frames.map(id=>({evidenceId:id,readable:true,description:'A synthetic protocol frame.'}));
  const missing=validate(context,response());assert.equal(missing.ok,false);assert.ok(!missing.ok&&missing.repairable&&missing.issues[0].code==='RENDERED_INSPECTION_REQUIRED');
  assert.equal(validate(context,response(inspect.slice(0,1))).ok,false);
  assert.equal(validate(context,response(inspect)).ok,true);
  const good=validate(context,response(inspect,[{severity:'WARNING',code:'UNREADABLE',message:'Small caption text.',evidenceIds:[frames[1]],sourceId:renderId,timeUs:2e6,suggestedOperation:null}]));assert.equal(good.ok,true);
  const wrongSource=validate(context,response(inspect,[{severity:'WARNING',code:'UNREADABLE',message:'Small caption text.',evidenceIds:[frames[1]],sourceId,timeUs:2e6,suggestedOperation:null}]));assert.ok(!wrongSource.ok&&wrongSource.issues[0].code==='REVIEW_REFERENCE');
  assert.equal(validate(context,response([...inspect,inspect[0]])).ok,false);
  const mixed={...context,evidence:[...context.evidence.slice(0,1),{...context.evidence[1],sourceId,sourceSha256:H}]};assert.ok(!validate(mixed,response(inspect)).ok);
  const prepared=prepareTask(context);assert.equal(prepared.status,'PREPARED_LOCAL');if(prepared.status==='PREPARED_LOCAL'){assert.equal(JSON.parse(prepared.task.inputJson).trustedRequest.renderedReview.kind,'RENDERED_OUTPUT_SEMANTIC_QA');assert.equal(prepared.task.attachmentIntents.length,2);}
  const {renderedReview:_,...ordinary}=context;const plain=prepareTask(ordinary);assert.ok(plain.status==='PREPARED_LOCAL'&&!plain.task.inputJson.includes('renderedReview'));
});
test('TEST_FIXTURE: rendered frames need exact review consent, dispatch only through the Director authority and verify only real delivery',async()=>{
  const root=await mkdtemp(join(tmpdir(),'avf-qa-semantic-')),instance=await createApp({dataRoot:root,worker:false}),{app,store}=instance;
  try{
    const session=await app.inject({url:'/api/session',headers:{host}}),headers={host,cookie:String(session.headers['set-cookie']).split(';')[0],origin:`http://${host}`,'x-csrf-token':session.json().csrfToken};
    const project=store.createProject({title:'TEST semantic render QA',goal:'Check the synthetic rendered output clearly.'},'TEST_FIXTURE'),source=await commitFile(store,await fixture(store),'video/mp4',{kind:'TEST_FIXTURE_ORIGINAL'});
    store.linkSource(project.id,{id:source.id,name:'Synthetic motion',sha256:source.sha256,durationUs:6e6,width:1280,height:720,mime:'video/mp4',playbackId:source.id,thumbnailIds:[]});
    const version=store.addVersion(project.id,{schemaVersion:'1.0',evidenceClass:'TEST_FIXTURE',projectId:project.id,title:'Two synthetic parts',segments:[{assetId:source.id,inUs:0,outUs:3e6,rate:1},{assetId:source.id,inUs:3e6,outUs:6e6,rate:1}],highlights:[],width:1280,height:720,fps:30});
    new ApprovalStore(store).approve(project.id,{requestId:randomUUID(),versionId:version.id,planHash:version.hash,expectedLatestVersionId:version.id,expectedRevision:0,scope:'PLAN',action:'APPROVE_EXACT_PLAN'});
    const native=await tools(),renderPath=join(root,'staging',`${randomUUID()}.mp4`);await run(native.ffmpeg,['-nostdin','-hide_banner','-v','error','-f','lavfi','-i','testsrc2=size=1280x720:rate=30:duration=6','-vf','hue=s=0','-an','-c:v','libx264','-threads','2','-pix_fmt','yuv420p','-n',renderPath]);
    const preview=await commitFile(store,renderPath,'video/mp4',{kind:'TEST_FIXTURE_RENDER'});store.finishVersion(project.id,version.id,preview.id,{status:'TEST_FIXTURE_DIRECT_ENCODE',planHash:version.hash});
    const base=`/api/projects/${project.id}/qa/semantic`;
    let response=await app.inject({method:'POST',url:`${base}/packages`,headers,payload:{versionId:version.id,planHash:'0'.repeat(64),previewId:preview.id,maxFrames:6,action:'EXTRACT_RENDERED_FRAMES'}});assert.equal(response.statusCode,409,response.body);
    response=await app.inject({method:'POST',url:`${base}/packages`,headers,payload:{versionId:version.id,planHash:version.hash,previewId:preview.id,maxFrames:6,action:'EXTRACT_RENDERED_FRAMES'}});assert.equal(response.statusCode,200,response.body);
    const pack=response.json();assert.equal(pack.previewHash,preview.sha256);assert.ok(pack.frames.length>=4&&pack.frames.length<=6);assert.ok(pack.frames.some((frame:{reason:string})=>frame.reason!=='EVEN'));
    for(const [index,frame]of pack.frames.entries()){assert.ok(index===0||frame.timeUs>pack.frames[index-1].timeUs);assert.ok(frame.timeUs<pack.durationUs);const bytes=await readFile(store.asset(frame.assetId).path);assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');assert.equal(createHash('sha256').update(bytes).digest('hex'),frame.sha256);}
    response=await app.inject({method:'POST',url:`${base}/run`,headers,payload:{packageId:pack.id,provider:'GLM',action:'RUN_RENDERED_SEMANTIC_QA'}});assert.equal(response.statusCode,409);assert.equal(response.json().error.code,'EGRESS_PRIVACY_PENDING');
    response=await app.inject({method:'POST',url:`${base}/consents`,headers,payload:{packageId:pack.id,packageHash:pack.hash,provider:'GLM',reviewedArtifactHashes:[pack.frames[0].sha256],masksBakedReviewed:true,confirmed:true}});assert.equal(response.json().error.code,'EVIDENCE_REVIEW_REQUIRED');
    response=await app.inject({method:'POST',url:`${base}/consents`,headers,payload:{packageId:pack.id,packageHash:pack.hash,provider:'GLM',reviewedArtifactHashes:pack.frames.map((frame:{sha256:string})=>frame.sha256),confirmed:true}});assert.equal(response.statusCode,400);
    response=await app.inject({method:'POST',url:`${base}/consents`,headers,payload:{packageId:pack.id,packageHash:pack.hash,provider:'GLM',reviewedArtifactHashes:pack.frames.map((frame:{sha256:string})=>frame.sha256),masksBakedReviewed:true,confirmed:true}});assert.equal(response.statusCode,200,response.body);const consent=response.json();assert.equal(consent.actorKind,'TEST');
    const input={mode:'REVIEW',provider:'GLM',packageIds:[pack.id],baseVersionId:version.id,renderedQaPackageId:pack.id,narrationMode:'NO_NARRATION'};
    const context=buildDirectorContext(store,project.id,input,randomUUID());assert.equal(context.renderedReview?.renderSha256,preview.sha256);assert.equal(context.evidence.length,pack.frames.length);assert.ok(context.evidence.every(item=>item.sourceId===preview.id&&item.egressApprovalId===consent.id));assert.equal(context.sources.find(item=>item.id===preview.id)?.name.includes('Rendered'),true);assert.equal(prepareTask(context).status,'PREPARED_LOCAL');
    assert.throws(()=>buildDirectorContext(store,project.id,{...input,provider:'Codex'},randomUUID()),(error:unknown)=>(error as {code?:string}).code==='EGRESS_PRIVACY_PENDING');
    assert.throws(()=>buildDirectorContext(store,project.id,{...input,narrationMode:'NARRATED'},randomUUID()),(error:unknown)=>(error as {code?:string}).code==='RENDERED_QA_TASK_CONTEXT');
    response=await app.inject({method:'POST',url:`${base}/run`,headers,payload:{packageId:pack.id,provider:'GLM',action:'RUN_RENDERED_SEMANTIC_QA'}});assert.equal(response.statusCode,200,response.body);assert.equal(response.json().run.status,'BLOCKED');assert.equal(response.json().run.mediaSent,false);assert.equal(response.json().job,null);assert.equal(store.jobs(project.id).length,0);
    let state=(await app.inject({url:`/api/projects/${project.id}/qa`,headers})).json();assert.equal(state.semanticQa.records[0].status,'UNVERIFIED');assert.equal(state.semanticQa.records[0].reason,'B001_RUNTIME_ISOLATION');assert.equal(state.semanticQa.records[0].imagesDelivered,false);assert.equal(state.semanticProvider.status,'UNVERIFIED');
    // Protocol-only synthetic outcomes exercise the VERIFIED decision; they are not native capability proof.
    const semantic=new SemanticQaService(store),frames=pack.frames as Array<{id:string;sha256:string}>,inspections=frames.map(frame=>({evidenceId:frame.id,readable:true,description:'TEST_FIXTURE protocol description.'}));
    const review=(items=inspections)=>({schemaVersion:'1.0' as const,id:randomUUID(),requestId:context.requestId,projectId:project.id,type:'REVIEW' as const,versionId:version.id,versionHash:version.hash,findings:[],inspections:items,approval:'NOT_GRANTED' as const});
    const result=(hashes=frames.map(frame=>frame.sha256)):DirectorRunResult=>({status:'VALIDATED',validation:{ok:true,response:review(),corePlan:null,requiresOwnerReview:true,scope:'STRUCTURE_REFERENCES_AND_RECORDED_FACT_CONSISTENCY'},completion:{status:'COMPLETED',responseText:'{}',mediaSent:true,submission:{runId:randomUUID(),imageHashes:hashes,imageDelivery:'NATIVE_ATTACHMENT_SUBMITTED',argumentProfileHash:H,executableSha256:H,cliVersion:'TEST',model:'TEST_PROTOCOL'},usage:{inputTokens:null,outputTokens:null,cachedInputTokens:null}},checkpoint:{schemaVersion:'1.0',requestId:context.requestId,callsUsed:1,maxCalls:3,state:'RUNNING',quotaResetAt:null,failureCode:null},mediaSent:true,preparedTaskKey:H});
    const outcome=(overrides:Partial<Parameters<SemanticQaService['recordOutcome']>[1]>)=>semantic.recordOutcome(project.id,{id:randomUUID(),provider:'GLM',packageId:pack.id,context,result:result(),response:review(),cacheParentRunId:null,...overrides});
    const verified=await outcome({});assert.equal(verified.status,'VERIFIED',verified.reason??'');assert.equal(verified.approval,'NOT_GRANTED');assert.equal(verified.ownerAcceptance,false);assert.equal(verified.consentActorKind,'TEST');assert.equal(verified.renderHash,preview.sha256);
    assert.equal((await outcome({response:review(inspections.slice(1))})).reason,'FRAME_INSPECTIONS_INCOMPLETE');
    assert.equal((await outcome({result:result(frames.slice(1).map(frame=>frame.sha256))})).reason,'NATIVE_DELIVERY_MISMATCH');
    assert.equal((await outcome({cacheParentRunId:randomUUID()})).reason,'CACHED_RESPONSE_NOT_FRESH_INSPECTION');
    assert.equal((await outcome({response:review(inspections.map(item=>({...item,readable:false})))})).reason,'NO_READABLE_RENDERED_FRAME');
    assert.equal((await outcome({result:{status:'FAILED',code:'DIRECTOR_INVALID_OUTPUT',blockers:[],message:'x',mediaSent:true}})).reason,'DIRECTOR_INVALID_OUTPUT');
    state=(await app.inject({url:`/api/projects/${project.id}/qa`,headers})).json();assert.equal(state.semanticProvider.status,'RECORDED_PER_RENDER');assert.equal(state.semanticQa.records.find((item:{id:string})=>item.id===verified.id).effective.status,'VERIFIED');
    // Changed render bytes: dispatch and recording refuse; a replaced render invalidates the verified record.
    const previewPath=store.asset(preview.id).path,original=await readFile(previewPath);await writeFile(previewPath,Buffer.concat([original,Buffer.from('changed')]));
    response=await app.inject({method:'POST',url:`${base}/run`,headers,payload:{packageId:pack.id,provider:'GLM',action:'RUN_RENDERED_SEMANTIC_QA'}});assert.equal(response.statusCode,409);assert.equal(response.json().error.code,'RENDERED_QA_STALE_RENDER');
    assert.equal((await outcome({})).reason,'RENDER_HASH_CHANGED');await writeFile(previewPath,original);assert.equal((await stat(previewPath)).size,original.length);
    const row=store.db.prepare('SELECT json FROM versions WHERE id=?').get(version.id) as {json:string},stored=JSON.parse(row.json);store.db.prepare('UPDATE versions SET json=? WHERE id=?').run(JSON.stringify({...stored,previewId:source.id}),version.id);
    state=(await app.inject({url:`/api/projects/${project.id}/qa`,headers})).json();const invalid=state.semanticQa.records.find((item:{id:string})=>item.id===verified.id);assert.equal(invalid.effective.status,'INVALIDATED');assert.equal(invalid.effective.reason,'RENDER_REPLACED');assert.equal(state.semanticProvider.status,'UNVERIFIED');
    assert.throws(()=>buildDirectorContext(store,project.id,input,randomUUID()),(error:unknown)=>(error as {code?:string}).code==='RENDERED_QA_STALE_RENDER');
    response=await app.inject({method:'POST',url:`${base}/consents/${consent.id}/revoke`,headers,payload:{action:'REVOKE_RENDERED_QA_EGRESS'}});assert.equal(response.statusCode,200);assert.ok(response.json().revokedAt);
  }finally{await app.close();assert.ok(resolve(root).startsWith(resolve(tmpdir())));await rm(root,{recursive:true,force:true});}
});
