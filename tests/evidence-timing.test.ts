import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {Store} from '../packages/core/store.js';
import {tools,run,hashFile,importSource} from '../packages/core/media.js';
import {analyzeSource} from '../packages/core/analysis.js';
import {buildReviewedEvidence} from '../packages/core/reviewed-evidence.js';
import {TrustStore} from '../packages/core/trust.js';
import {displayedFrame} from '../packages/understanding/native-frames.js';
import {inventoryFrames} from '../packages/ingest/model.js';
import {recordDelivery,type EvidenceManifest,type FrameArtifact} from '../packages/understanding/logic.js';

test('decoded-frame intervals use relative first PTS, half-open EOF and exact held-frame identities',()=>{
  const inventory=inventoryFrames([{pts:'5000',duration:'100'},{pts:'5100',duration:'2000'}],{timebase:{num:1,den:1000},streamEndPts:null});
  assert.deepEqual(displayedFrame(inventory,0),{index:0,pts:'5000',startUs:0,endUs:100_000});
  assert.equal(displayedFrame(inventory,99_999).index,0);assert.equal(displayedFrame(inventory,100_000).index,1);
  assert.deepEqual(displayedFrame(inventory,2_099_999),{index:1,pts:'5100',startUs:100_000,endUs:2_100_000});
  assert.throws(()=>displayedFrame(inventory,2_100_000),{code:'INVALID_TIME'});
  const single=inventoryFrames([{pts:'19',duration:'1'}],{timebase:{num:1,den:30},streamEndPts:null});
  assert.equal(displayedFrame(single,33_332).index,0);assert.equal(displayedFrame(single,0).startUs,0);
  assert.throws(()=>displayedFrame(single,33_333),{code:'INVALID_TIME'});
});

test('TEST_FIXTURE: core local/reviewed extraction preserves nonzero PTS, one-frame EOF and held-frame privacy',{timeout:120_000},async t=>{
  const startedAt=new Date().toISOString(),started=Date.now(),native=await tools('fixture'),root=resolve('evidence/local',`evidence-timing-${Date.now()}`),store=new Store(root),commands:{tool:string;args:string[]}[]=[],reports:unknown[]=[];
  const execute=promisify(execFile);
  const command=async(tool:'ffmpeg'|'ffprobe',args:string[])=>{commands.push({tool,args});return run(native[tool],args);};
  const fixture=async(name:string,rate:string,frames:number,offset:string)=>{
    const file=join(root,'staging',name),filter="drawbox=x=0:y=48:w=96:h=16:color=blue:t=fill,drawtext=fontfile='C\\:/Windows/Fonts/arial.ttf':text=TEST_FIXTURE:fontcolor=white:fontsize=9:x=2:y=51";
    await command('ffmpeg',['-hide_banner','-nostdin','-v','error','-f','lavfi','-i',`color=c=white:s=96x64:r=${rate}`,'-vf',filter,'-frames:v',String(frames),'-an','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-output_ts_offset',offset,'-n',file]);return file;
  };
  const pixels=async(file:string)=>{const args=['-v','error','-i',file,'-vf','crop=8:8:8:8','-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','-'];commands.push({tool:'ffmpeg',args});return (await execute(native.ffmpeg,args,{windowsHide:true,encoding:'buffer',maxBuffer:4096})).stdout;};
  const verify=(manifest:EvidenceManifest,duration:number)=>{
    assert.equal(manifest.source.durationUs,duration);assert.equal(manifest.source.timing?.basis,'NATIVE_DECODED_FRAME_INVENTORY');
    assert.ok(manifest.artifacts.filter(frame=>frame.kind!=='CONTACT_SHEET').every(frame=>frame.nativeFrame?.selection==='DISPLAYED_DECODED_FRAME_INTERVAL'&&frame.nativeFrame.inventorySha256===manifest.source.timing?.inventorySha256));
    assert.ok(manifest.artifacts.every(frame=>frame.inspection==='NOT_INSPECTED'&&frame.delivery==='LOCAL_ONLY'));
    assert.deepEqual(manifest.coverage.uninspectedSpans,[{startUs:0,endUs:duration}]);
  };
  try{
    for(const scenario of [{name:'offset.mkv',rate:'10',frames:10,offset:'5',expectedDuration:1_000_000},{name:'one-frame.mp4',rate:'30',frames:1,offset:'0',expectedDuration:33_333},{name:'last-held.mp4',rate:'1/2',frames:2,offset:'0',expectedDuration:4_000_000}]){
      const project=store.createProject({title:`TEST_FIXTURE ${scenario.name}`,goal:'Verify exact source evidence timing and privacy without external inspection'},'TEST_FIXTURE'),input=await fixture(scenario.name,scenario.rate,scenario.frames,scenario.offset),source=await importSource(store,project.id,input,`TEST_FIXTURE ${scenario.name}`),initialHash=await hashFile(input);
      assert.equal(source.durationUs,scenario.expectedDuration);const info=JSON.parse((await command('ffprobe',['-v','error','-show_streams','-show_format','-of','json',input])).stdout);
      if(scenario.offset==='5')assert.equal(Math.round(Number(info.format.duration)*1e6),6_000_000,'The fixture must reproduce misleading container duration.');
      const local=await analyzeSource(store,project.id,source.id);verify(local.manifest,scenario.expectedDuration);assert.equal(local.manifest.privacyApprovalStatus,'PENDING');assert.equal(local.manifest.source.startTimeUs,Number(scenario.offset)*1e6);
      if(scenario.frames===1){assert.deepEqual(local.manifest.coverage.sampledFrameTimesUs,[0]);assert.ok(local.manifest.artifacts.filter(a=>a.kind==='FRAME').every(a=>a.sourceTimeUs===0&&a.nativeFrame?.sourceEndUs===33_333));}
      const trust=new TrustStore(store),held=scenario.rate==='1/2',maskId=randomUUID(),policy=trust.approvePolicy(project.id,{sourceId:source.id,sourceSha256:source.sha256,expectedVersion:0,confirmed:true,masks:[{id:maskId,startUs:held?2_500_000:0,endUs:held?3_500_000:source.durationUs,rect:{space:'source_normalized',transformVersion:'1',x:0,y:0,w:.5,h:.5}}]});
      const requests=(held?[0,1_999_999,2_000_000,2_100_000,3_000_000,3_999_999]:[0,source.durationUs-1]).map(timeUs=>({timeUs,crops:[{id:'protected-detail',rect:{space:'source_normalized' as const,transformVersion:'1' as const,x:0,y:0,w:.25,h:.25}}]}));
      const reviewed=await buildReviewedEvidence(store,project.id,{policyId:policy.id,requests});verify(reviewed.manifest,source.durationUs);
      const frameArtifacts=reviewed.manifest.artifacts.filter(a=>a.kind==='FRAME');
      for(const frame of frameArtifacts){const asset=store.asset(reviewed.images.find(image=>image.id===frame.id)!.assetId),data=await pixels(asset.path),masked=!held||frame.nativeFrame!.index===1;assert.equal(frame.maskIds.includes(maskId),masked);assert.ok(data.length===192);assert.ok(masked?data.every(value=>value<=2):data.every(value=>value>=245));if(held){assert.equal(frame.sourceTimeUs,frame.requestedTimeUs!<2_000_000?0:2_000_000);assert.equal(frame.nativeFrame!.sourceEndUs,frame.requestedTimeUs!<2_000_000?2_000_000:4_000_000);}}
      for(const crop of reviewed.manifest.artifacts.filter(a=>a.kind==='CROP'&&a.maskIds.includes(maskId))){const asset=store.asset(reviewed.images.find(image=>image.id===crop.id)!.assetId);assert.ok((await pixels(asset.path)).every(value=>value<=2));}
      await assert.rejects(buildReviewedEvidence(store,project.id,{policyId:policy.id,requests:[{timeUs:source.durationUs}]}),{code:'INVALID_TIME'});
      const localFrame=local.manifest.artifacts[0];assert.throws(()=>recordDelivery(local.manifest,{id:'test-blocked',artifactId:localFrame.id,artifactSha256:localFrame.sha256,deliveredAtUtc:startedAt,transportedAs:'IMAGE_CONTENT',providerRequestId:'TEST_NO_TRANSPORT',providerCapabilityObservationId:'TEST_NO_VISION'},{id:'TEST',sourceSha256:source.sha256,privacyPolicyId:local.manifest.privacyPolicyId,privacyPolicyVersion:1,reviewedArtifactHashes:[localFrame.sha256]}),{code:'EGRESS_PRIVACY_PENDING'});
      assert.equal(await hashFile(input),initialHash);assert.equal(await hashFile(store.asset(source.id).path),initialHash);
      const samplePath=join(root,`${scenario.name}.frame.png`);await writeFile(samplePath,await readFile(store.asset(reviewed.images.find(image=>image.id===frameArtifacts.at(-1)!.id)!.assetId).path));
      reports.push({scenario,sourceHash:initialHash,container:info.format,local:local.manifest,reviewed:reviewed.manifest,reviewedImages:reviewed.images,framePng:samplePath});
    }
    const report={evidenceClass:'TEST_FIXTURE',command:'node --import tsx --test tests/evidence-timing.test.ts tests/understanding.test.ts',startedAt,completedAt:new Date().toISOString(),elapsedMs:Date.now()-started,node:process.version,ffmpeg:native.version,commands,reports,providerInspection:false,ownerAcceptance:false};
    await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));t.diagnostic(JSON.stringify({root,elapsedMs:report.elapsedMs,scenarioCount:reports.length}));
  }finally{store.close();}
});
