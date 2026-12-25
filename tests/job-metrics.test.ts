import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../packages/core/store.js';
import {JobMeasurements} from '../packages/core/job-metrics.js';

test('job wall time stays distinct from owner time and interrupted measurements stop at the last sample',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-job-metrics-')),store=new Store(root);
 try{const p=store.createProject({title:'TEST_FIXTURE measurements',goal:'Observe local machine work without claiming owner activity'},'TEST_FIXTURE'),queued=store.enqueue(p.id,'TEST_METRIC',{},'TEST_METRIC'),job=store.claimNext()!;assert.equal(job.id,queued.id);const service=new JobMeasurements(store),active=service.begin(job);await active.finish('FAILED');await active.finish('SUCCEEDED');const [result]=service.list(p.id);assert.equal(result.jobStatus,'FAILED');assert.equal(result.state,'FINISHED');assert.ok(result.controllerPeakRssBytes>0);assert.ok(result.samples>=2);assert.ok(result.wallTimeMs>=0);assert.equal(result.scope,'CONTROLLER_RSS_AND_SHARED_SYSTEM_SAMPLES');assert.equal('ownerTimeMs' in result,false);
  store.db.prepare('UPDATE job_measurements SET json=? WHERE id=?').run(JSON.stringify({...result,state:'MEASURING',finishedAt:null,wallTimeMs:123}),result.id);service.recover();const [recovered]=service.list(p.id);assert.equal(recovered.state,'INTERRUPTED');assert.equal(recovered.wallTimeMs,123);assert.equal(recovered.finishedAt,null);
 }finally{store.close();await rm(root,{recursive:true,force:true});}
});
