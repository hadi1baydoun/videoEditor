import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm,copyFile,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../packages/core/store.js';
import { fixture,hashFile,importSource,renderDraft,validateMediaSignature,Worker,tools,run } from '../packages/core/media.js';
test('TEST_FIXTURE: real media import, immutable dedupe, strict plan, full-decode preview and cache', {timeout:180000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-media-'));const store=new Store(root);try{
  const p=store.createProject({title:'Synthetic proof',goal:'Verify actual decode and rendering'},'TEST_FIXTURE');const input=await fixture(store);const originalHash=await hashFile(input);const source=await importSource(store,p.id,input,'اختبار synthetic source.mp4');assert.equal(source.sha256,originalHash);assert.equal(source.durationUs,6e6);assert.equal(source.thumbnailIds.length,4);const duplicate=await importSource(store,p.id,input,'Duplicate');assert.equal(duplicate.id,source.id);assert.equal(store.sources(p.id).length,1);assert.equal(await hashFile(input),originalHash);
  const version=store.addVersion(p.id,{schemaVersion:'1.0',evidenceClass:'TEST_FIXTURE',projectId:p.id,title:'Synthetic proof',segments:[{assetId:source.id,inUs:1e6,outUs:5e6,rate:1}],highlights:[{startUs:0,endUs:2e6,rect:{x:.63,y:.38,w:.23,h:.29},color:'amber'}],width:1280,height:720,fps:30});const output=await renderDraft(store,p.id,version.id);assert.equal(output.mime,'video/mp4');assert.equal((await renderDraft(store,p.id,version.id)).id,output.id);assert.equal(store.version(p.id,version.id).status,'REVIEW_READY');assert.equal(await hashFile(store.asset(source.id).path),originalHash);
  const duplicateJob=store.enqueue(p.id,'IMPORT',{path:input,name:'Duplicate completed recording.mp4',previousProjectState:'REVIEW_READY'},`${p.id}:duplicate-import-proof`);store.updateProject(p.id,{state:'INGESTING'});await new Worker(store,()=>{}).tick();assert.equal(store.job(duplicateJob.id).status,'SUCCEEDED');assert.equal(store.project(p.id).state,'REVIEW_READY');assert.equal(store.project(p.id).latestPreviewId,output.id);assert.equal(store.sources(p.id).length,1);
 }finally{store.close();await rm(root,{recursive:true,force:true});}
});
test('playlist masquerading as video is rejected before decoder runs',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-format-'));try{const file=join(root,'fake.mp4');await writeFile(file,'#EXTM3U\nfile:///private/file');await assert.rejects(validateMediaSignature(file),/not a supported/);}finally{await rm(root,{recursive:true,force:true});}
});

test('single-frame sources keep valid mapped local thumbnails without seeking beyond EOF',{timeout:60000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-single-frame-')),store=new Store(root);
 try{const t=await tools('fixture'),input=join(root,'staging','single.mp4'),p=store.createProject({title:'TEST single frame',goal:'Import a bounded one-frame synthetic source'},'TEST_FIXTURE');await run(t.ffmpeg,['-nostdin','-v','error','-f','lavfi','-i','color=c=red:s=64x64:r=30','-frames:v','1','-an','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-n',input]);const source=await importSource(store,p.id,input,'TEST single frame.mp4');assert.equal(source.normalization?.manifest.source.frameCount,1);assert.equal(source.thumbnailIds.length,4);assert.ok(store.evidence(p.id).every(frame=>frame.timeUs===0));assert.equal(await hashFile(input),source.sha256);
 }finally{store.close();await rm(root,{recursive:true,force:true});}
});
