import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,relative,isAbsolute} from 'node:path';
import {Store} from '../packages/core/store.js';
import {Worker} from '../packages/core/media.js';
import {AppError} from '../packages/core/contracts.js';
import {OperationsService} from '../packages/operations/service.js';

test('TEST_FIXTURE resource pressure pauses an owned native job and explicit resume completes without duplicate sources',{timeout:120000},async()=>{
  const folder=await mkdtemp(join(tmpdir(),'avf-resource-')),root=await realpath(folder),store=new Store(root),operations=new OperationsService(store),worker=new Worker(store,()=>{});
  const sentinel=join(root,'preserve-original.txt');await writeFile(sentinel,'TEST_FIXTURE original stays unchanged');
  worker.operations=operations;operations.markWorkerHooksInstalled();
  const original=operations.preflight.bind(operations);let checks=0,pressure=true;
  operations.preflight=async options=>{checks++;if(pressure&&checks>1)throw new AppError('MEMORY_RESERVE_REQUIRED','TEST simulated pressure after native work starts.',409);return original(options);};
  try{
    const project=store.createProject({title:'TEST resource recovery',goal:'Pause only owned local processing when available resources fall below reserve'},'TEST_FIXTURE');
    const job=store.enqueue(project.id,'SCENARIO_FIXTURE',{scenarioId:'silent_tutorial'},`${project.id}:scenario`);
    await worker.tick();assert.ok(checks>=2);assert.equal(store.job(job.id).status,'PAUSED');assert.equal(store.job(job.id).error,'MEMORY_RESERVE_REQUIRED');assert.equal(worker.active,null);
    pressure=false;worker.resume(job.id);await worker.tick();assert.equal(store.job(job.id).status,'SUCCEEDED');assert.equal(store.job(job.id).attempts,2);assert.equal(store.sources(project.id).length,1);
    assert.equal(await readFile(sentinel,'utf8'),'TEST_FIXTURE original stays unchanged');
  }finally{
    await worker.stop();store.close();const part=relative(await realpath(tmpdir()),root);assert.ok(part.startsWith('avf-resource-')&&!part.startsWith('..')&&!isAbsolute(part));await rm(root,{recursive:true,force:false});
  }
});
