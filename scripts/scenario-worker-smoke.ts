import {mkdtemp} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../packages/core/store.ts';
import {executeScenarioFixture} from '../packages/core/scenario-fixtures.ts';
import {OperationsService} from '../packages/operations/service.ts';
const root=await mkdtemp(join(tmpdir(),'avf-scenario-worker-')), store=new Store(root), operations=new OperationsService(store);
const project=store.createProject({title:'TEST scenario worker',goal:'Verify actual generation/import/cache journal without owner media'},'TEST_FIXTURE');
const job=store.enqueue(project.id,'SCENARIO_FIXTURE',{scenarioId:'silent_tutorial'},`${project.id}:scenario`);
console.log({root,projectId:project.id});
try {await executeScenarioFixture(store,job,new AbortController().signal,stage=>console.log(stage),operations);console.log('PASS',store.sources(project.id).length);}catch(error){console.error(error);process.exitCode=1;}finally{store.close();}