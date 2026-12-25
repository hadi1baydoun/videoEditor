import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../apps/server/app.js';

test('timed Arabic feedback maps the selected rendered version and restore preserves history', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avf-review-'));
  const {app, store} = await createApp({dataRoot: root, worker: false});
  try {
    const host = '127.0.0.1:4317';
    const session = await app.inject({url:'/api/session',headers:{host}});
    const headers = {host, cookie:String(session.headers['set-cookie']).split(';')[0], 'x-csrf-token':session.json().csrfToken};
    const p = store.createProject({title:'Review fixture',goal:'Version-specific feedback'},'TEST_FIXTURE');
    const file = join(root,'assets','synthetic'); await writeFile(file, 'TEST_FIXTURE — not media proof');
    const asset = store.putAsset('a'.repeat(64),file,'video/mp4',32);
    store.linkSource(p.id,{id:asset.id,name:'synthetic',sha256:asset.sha256,durationUs:10e6,width:1280,height:720,mime:'video/mp4',playbackId:null,thumbnailIds:[]});
    const plan = {schemaVersion:'1.0',evidenceClass:'TEST_FIXTURE',projectId:p.id,title:'First',segments:[{assetId:asset.id,inUs:2e6,outUs:8e6,rate:2}],highlights:[],width:1280,height:720,fps:30};
    const first = store.addVersion(p.id,plan); store.finishVersion(p.id,first.id,asset.id,{evidenceClass:'TEST_FIXTURE',description:'Contract test only; no decode/render claim'});
    const base = `/api/projects/${p.id}`;
    const payload = {versionId:first.id,versionHash:first.hash,timeUs:1e6,message:'كبّر النتيجة عند هذه النقطة',region:{x:.5,y:.2,w:.3,h:.4}};
    const feedback = await app.inject({method:'POST',url:`${base}/review-comments`,headers,payload});
    assert.equal(feedback.statusCode,200); assert.equal(feedback.json().actorKind,'TEST');
    assert.equal(feedback.json().source.timeUs,4e6); assert.equal(feedback.json().message,payload.message);
    assert.equal((await app.inject({method:'POST',url:`${base}/review-comments`,headers,payload:{...payload,timeUs:3e6}})).statusCode,400);
    assert.equal((await app.inject({method:'POST',url:`${base}/review-comments`,headers,payload:{...payload,versionHash:'b'.repeat(64)}})).statusCode,409);
    const second = store.addVersion(p.id,{...plan,title:'Changed'});
    assert.equal((await app.inject({method:'POST',url:`${base}/review-comments`,headers,payload:{...payload,versionId:second.id,versionHash:second.hash}})).statusCode,409);
    assert.equal((await app.inject({method:'POST',url:`${base}/versions/${first.id}/restore`,headers,payload:{expectedLatestVersionId:first.id}})).statusCode,409);
    const restored = await app.inject({method:'POST',url:`${base}/versions/${first.id}/restore`,headers,payload:{expectedLatestVersionId:second.id}});
    assert.equal(restored.statusCode,200); assert.equal(restored.json().hash,first.hash);
    assert.equal(restored.json().previewId,null); assert.equal(restored.json().lineage.restoredFrom,first.id);
    assert.equal(store.version(p.id,first.id).previewId,asset.id); assert.equal(store.versions(p.id).length,3);
    assert.equal((await app.inject({url:`${base}/review-comments`,headers})).json().length,1);
  } finally {await app.close(); await rm(root,{recursive:true,force:true});}
});
