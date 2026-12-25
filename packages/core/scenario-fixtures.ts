import {randomUUID} from 'node:crypto';
import {access,rm} from 'node:fs/promises';
import {basename,join,relative} from 'node:path';
import {Store,now} from './store.js';
import {AppError,type Job} from './contracts.js';
import {commitFile,contained,importSource,validateMediaSignature} from './media.js';
import {generateScenarioFixture} from '../fixtures/generate.js';
import {scenarioSchema} from '../fixtures/catalog.js';
import type {OperationsService} from '../operations/service.js';

function migrate(store:Store){store.db.exec('CREATE TABLE IF NOT EXISTS scenario_fixture_attempts(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,job_id TEXT NOT NULL,folder_id TEXT,state TEXT NOT NULL,updated_at TEXT NOT NULL)');store.db.prepare('INSERT OR IGNORE INTO schema_migrations VALUES(24,?)').run(now());}
async function cleanup(store:Store,id:string){if(!/^scenario-[a-f0-9-]{36}$/.test(id))throw new AppError('UNSAFE_PATH','Invalid scenario work folder.');const staging=join(store.root,'staging'),path=join(staging,id);try{const verified=await contained(staging,path);if(basename(verified)!==id)throw new AppError('UNSAFE_PATH','Scenario folder changed.');await rm(verified,{recursive:true,force:false});}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}}
export async function recoverScenarioFixtures(store:Store){migrate(store);for(const row of store.db.prepare("SELECT * FROM scenario_fixture_attempts WHERE state IN ('RUNNING','CLEANUP_REQUIRED')").all()){let state='RECOVERED';try{if(row.folder_id)await cleanup(store,String(row.folder_id));}catch{state='CLEANUP_REQUIRED';}store.db.prepare('UPDATE scenario_fixture_attempts SET state=?,updated_at=? WHERE id=?').run(state,now(),String(row.id));}}
export async function executeScenarioFixture(store:Store,job:Job,signal:AbortSignal,onStage:(stage:string)=>void,operations?:OperationsService){
 if(store.project(job.projectId).evidenceClass!=='TEST_FIXTURE')throw new AppError('FIXTURE_ONLY','Synthetic scenarios need an explicit fixture project.');migrate(store);const scenario=scenarioSchema.parse(job.payload.scenarioId),id=randomUUID();let folderId:string|null=null,state='FAILED';store.db.prepare('INSERT INTO scenario_fixture_attempts VALUES(?,?,?,?,?,?)').run(id,job.projectId,job.id,null,'RUNNING',now());
 try{
  const result=await generateScenarioFixture(store,scenario,{signal,onStage,onDirectory:folder=>{folderId=folder;store.db.prepare('UPDATE scenario_fixture_attempts SET folder_id=?,updated_at=? WHERE id=?').run(folder,now(),id);},onCacheDirectory:folder=>operations?.registerCacheDirectory(relative(store.root,folder),'REMOTION_BUNDLE')});
  const mediaResults:Array<{name:string;sha256:string;sourceId?:string;status:string;code?:string}>=[];
  for(const file of result.media){if(signal.aborted)throw new AppError('CANCELLED','Scenario import cancelled.');if(file.expected==='ACCEPT'){onStage(`Importing labelled sample: ${file.name}`);const source=await importSource(store,job.projectId,file.path,file.name,signal,onStage);mediaResults.push({name:file.name,sha256:file.sha256,sourceId:source.id,status:'IMPORTED'});}else{let rejected=false;try{await validateMediaSignature(file.path);}catch(error){if(error instanceof AppError&&error.code==='INVALID_MEDIA_SIGNATURE'){rejected=true;mediaResults.push({name:file.name,sha256:file.sha256,status:'EXPECTED_REJECTION',code:error.code});}else throw error;}if(!rejected)throw new AppError('FIXTURE_REJECTION_FAILED','Intentionally malformed test media was not rejected.');}}
  const manifest=await commitFile(store,result.manifestPath,'application/json',{kind:'SCENARIO_FIXTURE_MANIFEST',scenarioId:scenario,evidenceClass:'TEST_FIXTURE'}),artifactIds:string[]=[];
  for(const name of ['events.json','arabic.visual-fixture.vtt']){const path=join(result.folderPath,name);try{await access(path);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error;}artifactIds.push((await commitFile(store,path,name.endsWith('.vtt')?'text/vtt':'application/json',{kind:'SCENARIO_FIXTURE_SIDECAR',scenarioId:scenario,evidenceClass:'TEST_FIXTURE'})).id);}
  store.addEvidence(job.projectId,{kind:'SCENARIO_FIXTURE',scenarioId:scenario,manifestAssetId:manifest.id,artifactIds,mediaResults,evidenceClass:'TEST_FIXTURE',inspection:'EXPECTED_TEST_ORACLES_ONLY',ownerAcceptance:false});store.audit('SCENARIO_FIXTURE_IMPORTED',{projectId:job.projectId,jobId:job.id,scenarioId:scenario,manifestAssetId:manifest.id});state='COMPLETED';
 }finally{try{if(folderId)await cleanup(store,folderId);}catch{state='CLEANUP_REQUIRED';}store.db.prepare('UPDATE scenario_fixture_attempts SET state=?,updated_at=? WHERE id=?').run(state,now(),id);}
}
