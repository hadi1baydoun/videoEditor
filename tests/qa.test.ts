import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,writeFile,readFile,stat} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../packages/core/store.js';
import {fixture,commitFile,tools,run} from '../packages/core/media.js';
import {ApprovalStore} from '../packages/approvals/store.js';
import {QaService} from '../packages/qa/service.js';
import {audioChecks,signalFindings,measureMedia} from '../packages/qa/measure.js';
import {runFixtureQa} from './qa-support.js';

const prefix='avf-qa-test-',hasCode=(expected:string)=>(error:unknown)=>Boolean(error&&typeof error==='object'&&'code'in error&&error.code===expected);
async function remove(root:string){assert.equal(dirname(resolve(root)),resolve(tmpdir()));assert.ok(basename(root).startsWith(prefix));await rm(root,{recursive:true,force:true});}
test('black and frozen signal candidates require review and never automatically condemn legitimate holds',()=>{
  const result=signalFindings('[blackdetect] black_start:0 black_end:1.5 black_duration:1.5\n[freezedetect] lavfi.freezedetect.freeze_start: 2\n[freezedetect] lavfi.freezedetect.freeze_end: 6\n',10e6);assert.equal(result.length,2);assert.ok(result.every(check=>check.status==='WARNING'));assert.equal(result[0].timeUs,0);assert.equal(result[1].endUs,6e6);assert.match(result[1].detail,/legitimate/);assert.deepEqual(signalFindings('',10e6),[]);
});
test('missing required speech, unmeasurable signal and clipping are technical failures while silent plans remain explicit',()=>{
  assert.equal(audioChecks({expected:true,streams:0,durationUs:5e6})[0].status,'FAIL');assert.equal(audioChecks({expected:false,streams:0,durationUs:5e6})[0].status,'NOT_APPLICABLE');
  const loudness={integratedLufs:-16,truePeakDbtp:.4,loudnessRangeLu:2,threshold:-26,offset:0,samplePeakDbfs:0,normalizationMode:'linear' as const};const clipped=audioChecks({expected:true,streams:1,durationUs:5e6,loudness});assert.equal(clipped.find(check=>check.id==='audio-peak')?.status,'FAIL');assert.equal(clipped.find(check=>check.id==='audio-loudness')?.status,'PASS');
  const silent=audioChecks({expected:true,streams:1,durationUs:5e6,loudness:{...loudness,integratedLufs:null,truePeakDbtp:null}});assert.ok(silent.some(check=>check.status==='FAIL'));assert.equal(audioChecks({expected:true,streams:1,durationUs:1e6,loudness:{...loudness,truePeakDbtp:-1.5}}).find(check=>check.id==='audio-loudness')?.status,'WARNING');
});
test('native exact QA stores real images and measurements; TEST review is hash-bound and later corruption invalidates release',async()=>{
  const root=await mkdtemp(join(tmpdir(),prefix)),store=new Store(root);try{
    const project=store.createProject({title:'TEST QA decoded color motion',goal:'Native signal checks and review lineage'},'TEST_FIXTURE'),source=await commitFile(store,await fixture(store),'video/mp4',{kind:'TEST_FIXTURE_ORIGINAL'});
    store.linkSource(project.id,{id:source.id,name:'Synthetic motion',sha256:source.sha256,durationUs:6e6,width:1280,height:720,mime:'video/mp4',playbackId:source.id,thumbnailIds:[]});
    const version=store.addVersion(project.id,{schemaVersion:'1.0',evidenceClass:'TEST_FIXTURE',projectId:project.id,title:'Unchanged synthetic motion',segments:[{assetId:source.id,inUs:0,outUs:6e6,rate:1}],highlights:[],width:1280,height:720,fps:30}),approvals=new ApprovalStore(store);
    approvals.approve(project.id,{requestId:randomUUID(),versionId:version.id,planHash:version.hash,expectedLatestVersionId:version.id,expectedRevision:0,scope:'PLAN',action:'APPROVE_EXACT_PLAN'});store.finishVersion(project.id,version.id,source.id,{status:'TEST_FIXTURE_DIRECT_ENCODE',planHash:version.hash});
    const before=new QaService(store);await assert.rejects(before.requireReady(project.id,version.id),hasCode('QA_REQUIRED'));
    const {qa,report,review}=await runFixtureQa(store,project.id,version.id);assert.equal(report.status,'COMPLETE');assert.equal(report.checks.find(check=>check.id==='full-decode')?.status,'PASS');assert.equal(report.checks.find(check=>check.id==='duration')?.status,'PASS');assert.ok(report.images.some(image=>image.kind==='OUTPUT'));assert.ok(report.images.some(image=>image.kind==='SOURCE'));assert.ok(report.images.every(image=>image.inspection==='NOT_INSPECTED'));for(const image of report.images)assert.ok((await stat(store.asset(image.assetId).path)).size>100);
    const ready=await qa.requireReady(project.id,version.id);assert.equal(ready.actorKind,'TEST');assert.equal(ready.semanticProviderStatus,'UNVERIFIED');assert.equal(ready.reviewHash,review.hash);
    assert.equal(qa.queue(project.id,{versionId:version.id,planHash:version.hash}).report.id,report.id);assert.throws(()=>qa.queue(project.id,{versionId:version.id,planHash:'0'.repeat(64)}),hasCode('STALE_QA_VERSION'));
    const {id,projectId,versionId,actorKind,createdAt,hash,scope,permitsPublishing,...body}=review;assert.equal((await qa.recordReview(project.id,body)).id,review.id);await assert.rejects(qa.recordReview(project.id,{...body,requestId:randomUUID(),expectedLatestReviewId:null}),hasCode('STALE_QA_REVIEW'));
    const bytes=await readFile(source.path);await writeFile(source.path,Buffer.concat([bytes,Buffer.from('changed')]));await assert.rejects(qa.requireReady(project.id,version.id),hasCode('ASSET_CORRUPT'));
  }finally{store.close();await remove(root);}
});
test('native seeded dark/static output is flagged and a corrupt media file does not pass full decode',async()=>{
  const root=await mkdtemp(join(tmpdir(),prefix));try{
    const native=await tools(),video=join(root,'dark.mp4');await run(native.ffmpeg,['-nostdin','-hide_banner','-v','error','-f','lavfi','-i','color=c=black:s=320x180:r=30:d=3','-an','-c:v','libx264','-threads','2','-pix_fmt','yuv420p','-n',video]);
    const measured=await measureMedia(video,{durationUs:3e6,width:320,height:180,fps:30,audio:false});assert.ok(measured.checks.some(check=>check.id.startsWith('black-')&&check.status==='WARNING'));assert.ok(measured.checks.some(check=>check.id.startsWith('static-')&&check.status==='WARNING'));
    const corrupt=join(root,'corrupt.mp4');await writeFile(corrupt,(await readFile(video)).subarray(0,64));await assert.rejects(measureMedia(corrupt,{durationUs:3e6,width:320,height:180,fps:30,audio:false}));
  }finally{await remove(root);}
});
