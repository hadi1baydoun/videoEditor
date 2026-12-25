import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm,writeFile,mkdir,readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../apps/server/app.js';
import {OperationsService} from '../packages/operations/service.js';
import {AppError} from '../packages/core/contracts.js';
test('localhost origin, auth, CSRF and asset-range access fail closed',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-api-'));const {app,store}=await createApp({dataRoot:root,worker:false});const host='127.0.0.1:4317';try{
  const init=await app.inject({url:'/api/session',headers:{host}});assert.equal(init.statusCode,200);const cookie=String(init.headers['set-cookie']).split(';')[0],csrf=init.json().csrfToken;const headers={host,cookie,'x-csrf-token':csrf,origin:`http://${host}`};
  assert.equal((await app.inject({url:'/api/projects',headers:{host}})).statusCode,401);
  assert.equal((await app.inject({url:'/api/session',headers:{host:'evil.test:4317'}})).statusCode,403);
  assert.equal((await app.inject({url:'/api/session',headers:{host,origin:'https://evil.test'}})).statusCode,403);
  assert.equal((await app.inject({method:'POST',url:'/api/projects',headers:{host,cookie},payload:{title:'X',goal:'Y'}})).statusCode,403);
  const create=await app.inject({method:'POST',url:'/api/projects',headers,payload:{title:'API test',goal:'Verify safety'}});assert.equal(create.statusCode,200);const p=create.json();
  const fixtureProject=store.createProject({title:'Fixture',goal:'Test boundary'},'TEST_FIXTURE');assert.equal((await app.inject({method:'POST',url:`/api/projects/${fixtureProject.id}/import`,headers,payload:{}})).statusCode,403);
  assert.equal((await app.inject({method:'POST',url:`/api/projects/${p.id}/fixture-plan`,headers,payload:{}})).statusCode,403);
  const assetPath=join(root,'assets','sample');await writeFile(assetPath,'0123456789');const asset=store.putAsset('b'.repeat(64),assetPath,'video/mp4',10);const ranged=await app.inject({url:`/api/assets/${asset.id}`,headers:{...headers,range:'bytes=2-5'}});assert.equal(ranged.statusCode,206);assert.equal(ranged.body,'2345');assert.equal(ranged.headers['content-range'],'bytes 2-5/10');
  assert.equal((await app.inject({url:`/api/assets/${asset.id}`,headers:{...headers,range:'bytes=20-'}})).statusCode,416);
  assert.equal((await app.inject({url:`/api/assets/${asset.id}`,headers:{...headers,range:'bytes=-0'}})).statusCode,416);
  assert.equal((await app.inject({url:'/api/assets/../../.env',headers})).statusCode>=400,true);
  assert.equal(JSON.stringify((await app.inject({url:'/api/diagnostics',headers})).json()).includes('payload'),false);
 }finally{await app.close();await rm(root,{recursive:true,force:true});}
});

test('health checks do not allocate sessions; malformed multipart leaves no orphaned staging input',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-upload-'));const {app,store}=await createApp({dataRoot:root,worker:false});const host='127.0.0.1:4317';
 try{
  for(let i=0;i<120;i++)assert.equal((await app.inject({url:'/api/health',headers:{host}})).json().application,'AlgonneyVideoFactory');
  const session=await app.inject({url:'/api/session',headers:{host}});const cookie=String(session.headers['set-cookie']).split(';')[0];
  const headers={host,cookie,'x-csrf-token':session.json().csrfToken};
  for(let i=0;i<120;i++){const response=await app.inject({url:'/api/session',headers});assert.equal(response.statusCode,200);assert.equal(response.json().csrfToken,session.json().csrfToken);assert.equal(response.headers['set-cookie'],undefined);}
  const project=store.createProject({title:'Broken upload fixture',goal:'No abandoned staging inputs'});
  const payload=Buffer.concat([Buffer.from('--review-boundary\r\nContent-Disposition: form-data; name="file"; filename="fixture.mp4"\r\nContent-Type: video/mp4\r\n\r\n'),Buffer.alloc(65536,1)]);
  const response=await app.inject({method:'POST',url:`/api/projects/${project.id}/import`,headers:{...headers,'content-type':'multipart/form-data; boundary=review-boundary'},payload});
  assert.equal(response.statusCode,400);assert.equal(response.json().error.code,'UPLOAD_INCOMPLETE');assert.equal(store.jobs(project.id).length,0);assert.deepEqual(await readdir(join(root,'staging')),[]);
 }finally{await app.close();await rm(root,{recursive:true,force:true});}
});

test('upload resource denial stops before a durable import and releases its upload guard',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-upload-reserve-')),{app,store}=await createApp({dataRoot:root,worker:false}),host='127.0.0.1:4317',original=OperationsService.prototype.preflight;
 try{const session=await app.inject({url:'/api/session',headers:{host}}),headers={host,cookie:String(session.headers['set-cookie']).split(';')[0],'x-csrf-token':session.json().csrfToken,'content-type':'multipart/form-data; boundary=reserve-fixture'},project=store.createProject({title:'TEST isolated upload guard',goal:'Simulate resource failure; no media acceptance'}),payload=Buffer.from('--reserve-fixture\r\nContent-Disposition: form-data; name="file"; filename="test.mp4"\r\nContent-Type: video/mp4\r\n\r\nTEST_FIXTURE\r\n--reserve-fixture--\r\n');
  for(const failAt of [1,2]){let calls=0;OperationsService.prototype.preflight=async()=>{calls++;if(calls===failAt)throw new AppError('DISK_RESERVE_REQUIRED','TEST simulated low disk reserve.',409);return {status:'PASS'} as never;};const result=await app.inject({method:'POST',url:`/api/projects/${project.id}/import`,headers,payload});assert.equal(result.statusCode,409);assert.equal(result.json().error.code,'DISK_RESERVE_REQUIRED');assert.equal(calls,failAt);assert.equal(store.jobs(project.id).length,0);assert.deepEqual(await readdir(join(root,'staging')),[]);}
 }finally{OperationsService.prototype.preflight=original;await app.close();await rm(root,{recursive:true,force:true});}
});
