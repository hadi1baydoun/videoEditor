import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../packages/core/store.js';
import {MusicDiscovery} from '../packages/music/catalog.js';
import {registerMusic} from '../apps/server/music.js';
import {createApp} from '../apps/server/app.js';
const candidate={id:'c9f6aac4-a21f-4d3b-8214-b3ef04cbef12',title:'Synthetic index contract',creator:'TEST creator',license:'by',license_version:'4.0',license_url:'https://creativecommons.org/licenses/by/4.0/',provider:'jamendo',foreign_landing_url:'https://www.jamendo.com/track/123',url:'https://prod-1.storage.jamendo.com/?trackid=123&format=mp32',duration:120000};
test('TEST_FIXTURE: persisted discovery, original-page evidence and no forged live rights',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-music-api-')),store=new Store(root),app=Fastify();
 const discovery=new MusicDiscovery(async(url)=>url.includes('api.openverse.org')?{body:Buffer.from(JSON.stringify({results:[candidate]})),contentType:'application/json',status:200}:{body:Buffer.from('<html><a href="https://creativecommons.org/licenses/by/4.0/">CC BY</a></html>'),contentType:'text/html',status:200});
 registerMusic(app,store,()=>{},discovery);
 try{
  const project=store.createProject({title:'TEST fixture',goal:'Rights cannot be forged'},'TEST_FIXTURE');
  const result=await app.inject({method:'POST',url:'/api/music/search',payload:{query:'ambient'}});assert.equal(result.statusCode,200);assert.equal(result.json().rightsVerified,false);
  let item=(await app.inject('/api/music')).json().items[0];assert.equal(item.rightsStatus,'QUARANTINED');assert.equal(item.mediaUrl,undefined);
  const fetched=await app.inject({method:'POST',url:`/api/music/${item.id}/source-evidence`,payload:{}});assert.equal(fetched.statusCode,200);item=fetched.json();assert.equal(item.sourceEvidence.licenseLinkPresent,true);assert.equal(item.rightsStatus,'QUARANTINED');
  const approval=await app.inject({method:'POST',url:`/api/music/${item.id}/rights`,payload:{projectId:project.id,candidateHash:item.discoveryHash,sourceEvidenceId:item.sourceEvidence.id,action:'CONFIRM_TRACK_SPECIFIC_RIGHTS',commercial:true,synchronization:true,crossPlatform:true,attribution:[candidate.title,candidate.creator,candidate.foreign_landing_url,candidate.license_url].join(' — ')}});
  assert.equal(approval.statusCode,403);assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM music_rights').get()!.n,0);assert.equal(store.jobs().length,0);
 }finally{await app.close();store.close();await rm(root,{recursive:true,force:true});}
});
test('integrated music routes require authenticated local action and CSRF before network',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-music-security-'));const {app}=await createApp({dataRoot:root,worker:false});const host='127.0.0.1:4317';
 try{assert.equal((await app.inject({url:'/api/music',headers:{host}})).statusCode,401);const session=await app.inject({url:'/api/session',headers:{host}});const cookie=String(session.headers['set-cookie']).split(';')[0];assert.equal((await app.inject({method:'POST',url:'/api/music/search',headers:{host,cookie},payload:{query:'ambient'}})).statusCode,403);assert.equal((await app.inject({method:'POST',url:'/api/music/search',headers:{host,cookie,origin:'https://evil.example','x-csrf-token':session.json().csrfToken},payload:{query:'ambient'}})).statusCode,403);}finally{await app.close();await rm(root,{recursive:true,force:true});}
});
