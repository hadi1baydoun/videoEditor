import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {mkdir,realpath,rm,writeFile} from 'node:fs/promises';
import {join,relative,isAbsolute} from 'node:path';
import {Store} from '../packages/core/store.js';
import {OperationsService} from '../packages/operations/service.js';

test('Windows app-data redirection supports cache registration and backups of persisted logical asset paths',{skip:process.platform!=='win32'},async()=>{
  assert.ok(process.env.LOCALAPPDATA);
  const parent=join(process.env.LOCALAPPDATA!,'AlgonneyVideoFactory','verification'),logicalRoot=join(parent,`canonical-${randomUUID()}`);
  await mkdir(logicalRoot,{recursive:true});
  const verifiedParent=await realpath(parent),root=await realpath(logicalRoot),store=new Store(logicalRoot);
  try{
    const operations=new OperationsService(store);operations.markWorkerHooksInstalled();
    const directory=join(root,'cache','owned-cache');await mkdir(directory);
    await operations.registerCacheDirectory(relative(store.root,directory),'REMOTION_BUNDLE');
    const project=store.createProject({title:'TEST Windows data root',goal:'Check safe native path identity across app-data redirection'},'TEST_FIXTURE');
    const bytes=Buffer.from('TEST_FIXTURE immutable path identity'),sha=createHash('sha256').update(bytes).digest('hex');
    await mkdir(join(root,'assets',sha.slice(0,2)));
    await writeFile(join(root,'assets',sha.slice(0,2),sha),bytes);
    // Old app versions persisted the logical path. Its bytes still resolve to this exact managed file.
    const asset=store.putAsset(sha,join(logicalRoot,'assets',sha.slice(0,2),sha),'application/octet-stream',bytes.length);
    store.addEvidence(project.id,{kind:'TEST_PATH_PROOF',assetId:asset.id});
    const backup=await operations.createBackup(project.id,{requestId:randomUUID(),mode:'PORTABLE',action:'CREATE_LOCAL_BACKUP'});
    assert.equal(backup.status,'READY');assert.ok(backup.fileCount>=3);
  }finally{
    store.close();const checked=await realpath(root),part=relative(verifiedParent,checked);
    assert.ok(part&&!part.startsWith('..')&&!isAbsolute(part)&&part.startsWith('canonical-'));
    await rm(checked,{recursive:true,force:false});
  }
});
