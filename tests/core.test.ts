import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm,writeFile,mkdir,symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store } from '../packages/core/store.js';
import { compilePlan } from '../packages/core/contracts.js';
import { contained } from '../packages/core/media.js';
import { lockController } from '../packages/core/lock.js';

test('SQLite migrations persist, foreign keys reject orphans, immutable version output cannot be replaced',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-store-'));let db=new Store(root);
 try{const p=db.createProject({title:'Synthetic',goal:'Validate persistence'},'TEST_FIXTURE');const a=db.putAsset('a'.repeat(64),join(root,'source'),'video/mp4',5);const source={id:a.id,name:'source',sha256:a.sha256,durationUs:6e6,width:1280,height:720,mime:'video/mp4',playbackId:null,thumbnailIds:[]};db.linkSource(p.id,source);db.linkSource(p.id,source);assert.equal(db.sources(p.id).length,1);assert.throws(()=>db.linkSource(randomUUID(),source));const plan={schemaVersion:'1.0',projectId:p.id,evidenceClass:'TEST_FIXTURE',title:'Draft',segments:[{assetId:a.id,inUs:1e6,outUs:5e6,rate:2}],highlights:[],width:1280,height:720,fps:30};const v=db.addVersion(p.id,plan);db.finishVersion(p.id,v.id,a.id,{status:'TEST_FIXTURE'});assert.throws(()=>db.finishVersion(p.id,v.id,randomUUID(),{}),/cannot be overwritten/);db.close();db=new Store(root);assert.equal(db.project(p.id).latestPreviewId,a.id);assert.ok(db.db.prepare('SELECT version FROM schema_migrations WHERE version=1').get());assert.ok(db.db.prepare('SELECT version FROM schema_migrations WHERE version=3').get());assert.equal(db.versions(p.id)[0].hash,v.hash);
 }finally{db.close();await rm(root,{recursive:true,force:true});}
});
test('half-open timing, unsafe parameters and unsupported plan fields are rejected',()=>{
 const id=randomUUID(),projectId=randomUUID();const source={id,name:'test',sha256:'a'.repeat(64),durationUs:10e6,width:1280,height:720,mime:'video/mp4',playbackId:null,thumbnailIds:[]};const plan={schemaVersion:'1.0',projectId,evidenceClass:'TEST_FIXTURE',title:'Synthetic',segments:[{assetId:id,inUs:1e6,outUs:5e6,rate:2},{assetId:id,inUs:5e6,outUs:8e6,rate:1}],highlights:[],width:1280,height:720,fps:30};const result=compilePlan(plan,[source]);assert.equal(result.durationInFrames,150);assert.equal(result.map[1].outputStartFrame,60);for(const invalid of [{...plan,shell:'whoami'},{...plan,segments:[{assetId:id,inUs:0,outUs:11e6}]},{...plan,segments:[{assetId:randomUUID(),inUs:0,outUs:1e6}]},{...plan,highlights:[{startUs:0,endUs:6e6,rect:{x:0,y:0,w:1,h:1},color:'blue'}]}])assert.throws(()=>compilePlan(invalid,[source]));
});
test('jobs deduplicate keys and interrupted leases require explicit resume',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-job-'));let db=new Store(root);try{const p=db.createProject({title:'Jobs',goal:'Recover'});const j=db.enqueue(p.id,'RENDER',{versionId:'test'},'stable');assert.equal(db.enqueue(p.id,'RENDER',{},'stable').id,j.id);assert.equal(db.claimNext()?.attempts,1);db.close();db=new Store(root);db.reconcile();assert.equal(db.job(j.id).status,'PAUSED');assert.equal(db.claimNext(),null);db.updateJob(j.id,{status:'QUEUED'});assert.equal(db.claimNext()?.attempts,2);}finally{db.close();await rm(root,{recursive:true,force:true});}
});
test('managed asset paths reject traversal and junction escape',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-path-'));const inside=join(root,'inside'),outside=join(root,'outside');await mkdir(inside);await mkdir(outside);await writeFile(join(outside,'secret'),'not accessible');try{await assert.rejects(contained(inside,join(outside,'secret')),/outside/);await symlink(outside,join(inside,'escape'),'junction');await assert.rejects(contained(inside,join(inside,'escape','secret')),/outside/);}finally{await rm(root,{recursive:true,force:true});}
});
test('data folder ownership prevents a second controller from touching leases',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-lock-'));try{const release=await lockController(root);await assert.rejects(lockController(root),/Another controller/);await release();const again=await lockController(root);await again();}finally{await rm(root,{recursive:true,force:true});}
});
test('asset output junction cannot redirect immutable writes outside managed storage',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-junction-'));const outside=await mkdtemp(join(tmpdir(),'avf-junction-outside-'));try{await symlink(outside,join(root,'assets'),'junction');assert.throws(()=>new Store(root),/outside the application/);}finally{await rm(root,{recursive:true,force:true});await rm(outside,{recursive:true,force:true});}
});
