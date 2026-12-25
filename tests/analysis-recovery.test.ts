import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir,mkdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Store} from '../packages/core/store.js';
import {fixture,importSource,hashFile} from '../packages/core/media.js';
import {analyzeSource,recoverAnalysisAttempts} from '../packages/core/analysis.js';
import {cleanupEvidenceFolder} from '../packages/understanding/extract.js';

test('TEST_FIXTURE: cancelled evidence cleans derivatives and retry preserves immutable references',{timeout:120000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-analysis-recovery-'));const store=new Store(root);
 try {
  const project=store.createProject({title:'Evidence recovery',goal:'Cancel safely'},'TEST_FIXTURE');
  const input=await fixture(store);const source=await importSource(store,project.id,input,'Synthetic fixture.mp4');
  const controller=new AbortController();
  await assert.rejects(analyzeSource(store,project.id,source.id,controller.signal,stage=>{if(stage.startsWith('Stored local evidence image 1 '))controller.abort();}),/cancelled/i);
  assert.equal(store.analyses(project.id).length,0);assert.deepEqual(await readdir(join(root,'cache','evidence')),[]);
  const failed=store.db.prepare('SELECT state,asset_ids FROM analysis_attempts').get() as {state:string;asset_ids:string};
  assert.equal(failed.state,'CANCELLED');assert.equal(JSON.parse(failed.asset_ids).length,1);
  const result=await analyzeSource(store,project.id,source.id);assert.equal(result.images.length,13);
  assert.equal(result.images[0].assetId,JSON.parse(failed.asset_ids)[0]);
  assert.equal(await hashFile(store.asset(source.id).path),source.sha256);
  assert.deepEqual(await readdir(join(root,'cache','evidence')),[]);
  const crashId=randomUUID(),folderId=randomUUID();await mkdir(join(root,'cache','evidence',folderId));await writeFile(join(root,'cache','evidence',folderId,'partial.png'),'incomplete');
  store.db.prepare('INSERT INTO analysis_attempts VALUES(?,?,?,?,?,?,?)').run(crashId,project.id,source.id,'RUNNING',folderId,'[]',new Date().toISOString());
  await recoverAnalysisAttempts(store);assert.equal((store.db.prepare('SELECT state FROM analysis_attempts WHERE id=?').get(crashId) as {state:string}).state,'INTERRUPTED');
  assert.deepEqual(await readdir(join(root,'cache','evidence')),[]);
  await assert.rejects(cleanupEvidenceFolder(root,'../../assets'),/Invalid/);
 } finally {store.close();await rm(root,{recursive:true,force:true});}
});
