import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm,utimes,access,symlink,readdir,cp,unlink} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../packages/core/store.js';
import {ApprovalStore} from '../packages/approvals/store.js';
import {CreditLedger} from '../packages/approvals/ledger.js';
import {DeliveryService} from '../packages/delivery/service.js';
import {OperationsService} from '../packages/operations/service.js';
import {OperationsLog} from '../packages/operations/logs.js';

const prefix='avf-operations-test-',sha=(value:string)=>createHash('sha256').update(value).digest('hex');
const hasCode=(code:string)=>(error:unknown)=>Boolean(error&&typeof error==='object'&&'code'in error&&error.code===code);
async function cleanup(root:string){assert.equal(dirname(resolve(root)),resolve(tmpdir()));assert.ok(basename(root).startsWith(prefix));await rm(root,{recursive:true,force:true});}
async function fixture(){
  const root=await mkdtemp(join(tmpdir(),prefix)),store=new Store(root);new DeliveryService(store);
  store.db.exec('CREATE TABLE IF NOT EXISTS service_settings(key TEXT PRIMARY KEY,json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS capture_sessions(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS capture_events(session_id TEXT NOT NULL REFERENCES capture_sessions(id),sequence INTEGER NOT NULL,json TEXT NOT NULL,PRIMARY KEY(session_id,sequence));');
  let wall=new Date('2026-09-26T12:00:00Z'),mono=100;
  const operations=new OperationsService(store,{clock:()=>wall,monotonic:()=>mono,build:'TEST_FIXTURE'});operations.recoverStartup();operations.markWorkerHooksInstalled();
  const project=store.createProject({title:'TEST fixture operations',goal:'Preserve local project lineage'},'TEST_FIXTURE');
  const content='TEST_FIXTURE bytes only, not a video',hash=sha(content),path=join(root,'assets',hash.slice(0,2),hash);await mkdir(dirname(path));await writeFile(path,content);const asset=store.putAsset(hash,path,'application/octet-stream',Buffer.byteLength(content),{kind:'original'});
  store.linkSource(project.id,{id:asset.id,name:'TEST fixture source',sha256:hash,durationUs:5e6,width:1280,height:720,mime:'video/mp4',playbackId:null,thumbnailIds:[]});
  const version=store.addVersion(project.id,{schemaVersion:'1.0',evidenceClass:'TEST_FIXTURE',projectId:project.id,title:'Silent test plan',segments:[{assetId:asset.id,inUs:0,outUs:5e6,rate:1}],highlights:[],width:1280,height:720,fps:30});
  const approvals=new ApprovalStore(store),approved=approvals.approve(project.id,{requestId:randomUUID(),versionId:version.id,planHash:version.hash,expectedLatestVersionId:version.id,expectedRevision:0,scope:'PLAN',action:'APPROVE_EXACT_PLAN'}),ledger=new CreditLedger(approvals,()=>wall);
  ledger.setMonthlyPolicy(project.id,{expectedRevision:0,ceilingCredits:100,action:'AUTHORIZE_TEST_MONTHLY_CEILING'});
  const permit=ledger.createPermit(project.id,{versionId:version.id,planHash:version.hash,expectedLatestVersionId:version.id,planApprovalId:approved.id,requestHash:sha('approved TEST voice request'),limitCredits:40,expiresAt:'2026-09-27T12:00:00Z',action:'AUTHORIZE_TEST_CREDIT_PERMIT'});
  const reservation=ledger.prepare(project.id,{permitId:permit.id,operationId:randomUUID(),requestHash:permit.requestHash,estimatedCredits:20,reservedCredits:30});ledger.markSent(reservation.id,reservation.revision);
  return{root,store,operations,project,asset,version,approved,reservation,permit,advance:(ms:number)=>{wall=new Date(wall.getTime()+ms);mono+=ms;},close:async()=>{await operations.close();store.close();await cleanup(root);}};
}

test('portable project backup restores copied database, exact assets and approvals while disabling job/pairing/spend replay',async()=>{
  const f=await fixture();try{
    const other=f.store.createProject({title:'UNRELATED_PRIVATE_TITLE',goal:'Excluded other project'}),secret='TEST_SECRET_DO_NOT_COPY';f.store.db.prepare('INSERT INTO service_settings VALUES(?,?)').run('test-only',JSON.stringify({apiKey:secret}));
    const job=f.store.enqueue(f.project.id,'RENDER',{versionId:f.version.id},randomUUID()),captureId=randomUUID();f.store.db.prepare('INSERT INTO capture_sessions VALUES(?,?,?)').run(captureId,f.project.id,JSON.stringify({id:captureId,projectId:f.project.id,state:'PAIRED'}));f.store.db.prepare('INSERT INTO capture_events VALUES(?,?,?)').run(captureId,1,'{"kind":"TEST_FIXTURE"}');
    const request={requestId:randomUUID(),mode:'PORTABLE',action:'CREATE_LOCAL_BACKUP'},backup=await f.operations.createBackup(f.project.id,request);assert.equal(backup.status,'READY');assert.equal((await f.operations.createBackup(f.project.id,request)).id,backup.id);
    const snapshot=await readFile(join(f.root,backup.relativePath,'snapshot.json'),'utf8');assert.equal(snapshot.includes(other.id),false);assert.equal(snapshot.includes(secret),false);
    const restoreRequest={requestId:randomUUID(),action:'RESTORE_TO_SEPARATE_FOLDER'},recovered=await f.operations.restore(backup.id,restoreRequest);assert.equal(recovered.status,'READY');assert.equal((await f.operations.restore(backup.id,restoreRequest)).id,recovered.id);
    const copy=new Store(join(f.root,recovered.relativePath));try{
      assert.equal(copy.projects().length,1);assert.equal(copy.project(f.project.id).id,f.project.id);assert.equal(await readFile(copy.asset(f.asset.id).path,'utf8'),'TEST_FIXTURE bytes only, not a video');assert.equal(copy.version(f.project.id,f.version.id).hash,f.version.hash);
      assert.equal(new ApprovalStore(copy).records(f.project.id)[0].id,f.approved.id);assert.equal(copy.job(job.id).status,'CANCELLED');assert.equal(copy.job(job.id).attempts,3);
      assert.equal(JSON.parse(String(copy.db.prepare('SELECT json FROM capture_sessions WHERE id=?').get(captureId)!.json)).state,'REVOKED');assert.equal(copy.db.prepare('SELECT * FROM capture_events').all().length,1);
      const ledger=new CreditLedger(new ApprovalStore(copy));assert.equal(ledger.policy('TEST'),null);assert.equal(ledger.reservation(f.reservation.id).state,'UNKNOWN');assert.equal(ledger.reservation(f.reservation.id).reservedCredits,30);assert.equal(ledger.permits(f.project.id)[0].expiresAt,'1970-01-01T00:00:00.000Z');
    }finally{copy.close();}
    assert.equal(f.store.job(job.id).status,'QUEUED');assert.equal(await readFile(f.asset.path,'utf8'),'TEST_FIXTURE bytes only, not a video');
  }finally{await f.close();}
});

test('cache-service construction preserves live owner time and startup recovery is explicit and idempotent',async()=>{
  const f=await fixture();try{
    const session=f.operations.startOwnerTime(f.project.id,{requestId:randomUUID(),action:'START_ACTIVE_OWNER_TIME'}),backupId=randomUUID();
    f.store.db.prepare('INSERT INTO operations_backups VALUES(?,?,?,?)').run(backupId,f.project.id,randomUUID(),JSON.stringify({id:backupId,status:'CREATING'}));
    const cacheService=new OperationsService(f.store);assert.equal(cacheService.ownerSessions(f.project.id)[0].state,'ACTIVE');assert.equal(cacheService.backups()[0].status,'CREATING');
    f.advance(10_000);assert.equal(f.operations.heartbeatOwnerTime(f.project.id,session.id,{active:true}).activeMs,10_000);
    f.operations.recoverStartup();assert.equal(f.operations.ownerSessions(f.project.id)[0].state,'ACTIVE');
    const restarted=new OperationsService(f.store);restarted.recoverStartup();assert.equal(restarted.ownerSessions(f.project.id)[0].reason,'PROCESS_INTERRUPTED');assert.equal(restarted.backups()[0].status,'INTERRUPTED');
    const next=restarted.startOwnerTime(f.project.id,{requestId:randomUUID(),action:'START_ACTIVE_OWNER_TIME'});restarted.recoverStartup();assert.equal(restarted.ownerSessions(f.project.id).find(item=>item.id===next.id)?.state,'ACTIVE');
    restarted.stopOwnerTime(f.project.id,next.id,{action:'STOP_ACTIVE_OWNER_TIME'});
  }finally{await f.close();}
});

test('portable recovery preserves chunk/fitting ancestry but revokes restored chunk disclosure, regardless of build fingerprint',async()=>{
  const f=await fixture();try{
    for(const table of ['evidence_chunk_plans','evidence_chunks','evidence_chunk_summaries','evidence_chunk_consents'])f.store.db.exec(`CREATE TABLE ${table}(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),json TEXT NOT NULL)`);
    f.store.db.exec('CREATE TABLE speech_fit_proposals(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),base_version_id TEXT NOT NULL REFERENCES versions(id),json TEXT NOT NULL)');
    const planId=randomUUID(),chunkId=randomUUID(),summaryId=randomUUID(),consentId=randomUUID(),fitId=randomUUID();
    for(const [table,id,value] of [['evidence_chunk_plans',planId,{id:planId,chunkIds:[chunkId],sourceId:f.asset.id}],['evidence_chunks',chunkId,{id:chunkId,planId,sourceId:f.asset.id}],['evidence_chunk_summaries',summaryId,{id:summaryId,chunkId,hash:sha('TEST reviewed historical summary')}],['evidence_chunk_consents',consentId,{id:consentId,summaryId,provider:'Codex',revokedAt:null}]] as const)f.store.db.prepare(`INSERT INTO ${table} VALUES(?,?,?)`).run(id,f.project.id,JSON.stringify(value));
    f.store.db.prepare('INSERT INTO speech_fit_proposals VALUES(?,?,?,?)').run(fitId,f.project.id,f.version.id,JSON.stringify({id:fitId,baseVersionId:f.version.id,outputHash:sha('TEST retained audio')}));
    const old=new OperationsService(f.store,{build:'0.1.0-local'});old.markWorkerHooksInstalled();const backup=await old.createBackup(f.project.id,{requestId:randomUUID(),mode:'PORTABLE',action:'CREATE_LOCAL_BACKUP'});
    const fresh=new OperationsService(f.store,{build:'0.1.0+0123456789abcdef'});fresh.markWorkerHooksInstalled();const recovery=await fresh.restore(backup.id,{requestId:randomUUID(),action:'RESTORE_TO_SEPARATE_FOLDER'});assert.equal(recovery.status,'READY');
    const restored=new Store(join(f.root,recovery.relativePath));try{for(const table of ['evidence_chunk_plans','evidence_chunks','evidence_chunk_summaries','speech_fit_proposals'])assert.equal(restored.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()!.count,1);const consent=JSON.parse(String(restored.db.prepare('SELECT json FROM evidence_chunk_consents WHERE id=?').get(consentId)!.json));assert.ok(consent.revokedAt);assert.equal(consent.summaryId,summaryId);assert.equal(JSON.parse(String(f.store.db.prepare('SELECT json FROM evidence_chunk_consents WHERE id=?').get(consentId)!.json)).revokedAt,null);}finally{restored.close();}
  }finally{await f.close();}
});

test('backup hash and junction substitution fail closed; metadata-only restore requires unchanged originals',async()=>{
  const f=await fixture();try{
    const metadata=await f.operations.createBackup(f.project.id,{requestId:randomUUID(),mode:'METADATA_ONLY',action:'CREATE_LOCAL_BACKUP'});await assert.rejects(access(join(f.root,metadata.relativePath,'assets')));
    await writeFile(f.asset.path,'Changed original');await assert.rejects(f.operations.restore(metadata.id,{requestId:randomUUID(),action:'RESTORE_TO_SEPARATE_FOLDER'}),hasCode('BACKUP_FILE_CHANGED'));await writeFile(f.asset.path,'TEST_FIXTURE bytes only, not a video');
    const portable=await f.operations.createBackup(f.project.id,{requestId:randomUUID(),mode:'PORTABLE',action:'CREATE_LOCAL_BACKUP'}),manifest=join(f.root,portable.relativePath,'manifest.json');await writeFile(manifest,'{}');await assert.rejects(f.operations.restore(portable.id,{requestId:randomUUID(),action:'RESTORE_TO_SEPARATE_FOLDER'}),hasCode('BACKUP_MANIFEST_CHANGED'));
    const linked=join(f.root,'cache','linked');await symlink(join(f.root,'assets'),linked,process.platform==='win32'?'junction':'dir');await assert.rejects(f.operations.registerCacheDirectory('cache/linked','DRAFT_RENDER'),hasCode('UNSAFE_PATH'));
  }finally{await f.close();}
});

test('portable catalog recovery works without original project/index and needs an independently saved manifest hash',async()=>{
  const f=await fixture(),target=await mkdtemp(join(tmpdir(),prefix));let restoredStore:Store|undefined,operations:OperationsService|undefined;try{
    const backup=await f.operations.createBackup(f.project.id,{requestId:randomUUID(),mode:'PORTABLE',action:'CREATE_LOCAL_BACKUP'});
    // A new data root receives this schema through normal setup. Test copies schema only, never source records.
    restoredStore=new Store(target);const definitions=f.store.db.prepare("SELECT type,sql FROM sqlite_master WHERE type IN ('table','index') AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type DESC").all();for(const item of definitions){try{restoredStore.db.exec(String(item.sql));}catch(error){if(!String(error).includes('already exists'))throw error;}}
    operations=new OperationsService(restoredStore);operations.recoverStartup();operations.markWorkerHooksInstalled();await cp(join(f.root,backup.relativePath),join(target,backup.relativePath),{recursive:true,errorOnExist:true,force:false});
    await assert.rejects(operations.catalogPortableBackup({backupId:backup.id,manifestHash:'0'.repeat(64),action:'CATALOG_PORTABLE_BACKUP_BY_SAVED_HASH'}),hasCode('BACKUP_MANIFEST_CHANGED'));
    await operations.catalogPortableBackup({backupId:backup.id,manifestHash:backup.manifestHash,action:'CATALOG_PORTABLE_BACKUP_BY_SAVED_HASH'});assert.equal(restoredStore.projects().length,0);
    const recovery=await operations.restore(backup.id,{requestId:randomUUID(),action:'RESTORE_TO_SEPARATE_FOLDER'});assert.equal(recovery.status,'READY');assert.equal(recovery.verifiedAssets,1);
  }finally{if(operations)await operations.close();restoredStore?.close();await cleanup(target);await f.close();}
});

test('cleanup requires creating-code registration and a fresh immutable preview; source and referenced cache remain protected',async()=>{
  const f=await fixture();try{
    const folder=`cache/render-${randomUUID()}`,directory=join(f.root,folder);await mkdir(directory);const eligible=join(directory,'partial.tmp'),retained=join(directory,'retained.tmp'),unregistered=join(f.root,'cache','unknown.tmp');
    for(const path of [eligible,retained,unregistered]){await writeFile(path,'old cache');await utimes(path,new Date('2026-01-01'),new Date('2026-01-01'));}
    f.store.enqueue(f.project.id,'RENDER',{retainedFile:retained},randomUUID());let preview=await f.operations.previewCleanup({action:'PREVIEW_CACHE_CLEANUP'});assert.equal(preview.files.length,0);
    await f.operations.registerCacheDirectory(folder,'DRAFT_RENDER');preview=await f.operations.previewCleanup({action:'PREVIEW_CACHE_CLEANUP'});assert.equal(preview.files.length,1);assert.equal(preview.files[0].path.replaceAll('\\','/'),folder+'/partial.tmp');
    await writeFile(eligible,'changed');await assert.rejects(f.operations.applyCleanup(preview.id,{action:'DELETE_PREVIEWED_CACHE_FILES'}),hasCode('CLEANUP_PREVIEW_STALE'));await access(retained);await access(f.asset.path);
    await utimes(eligible,new Date('2026-01-01'),new Date('2026-01-01'));preview=await f.operations.previewCleanup({action:'PREVIEW_CACHE_CLEANUP'});const done=await f.operations.applyCleanup(preview.id,{action:'DELETE_PREVIEWED_CACHE_FILES'});assert.equal(done.removedFiles,1);assert.equal((await f.operations.applyCleanup(preview.id,{action:'DELETE_PREVIEWED_CACHE_FILES'})).removedFiles,1);await assert.rejects(access(eligible));await access(retained);await access(unregistered);await access(f.asset.path);
  }finally{await f.close();}
});

test('resource policy is bounded and versioned; owner time credits only short server-measured active intervals',async()=>{
  const f=await fixture();try{
    assert.throws(()=>f.operations.setResourcePolicy({expectedRevision:0,reserveMiB:1,minimumFreeMemoryMiB:256,cacheRetentionDays:14,action:'SET_LOCAL_RESOURCE_POLICY'}));f.operations.setResourcePolicy({expectedRevision:0,reserveMiB:512,minimumFreeMemoryMiB:256,cacheRetentionDays:2,action:'SET_LOCAL_RESOURCE_POLICY'});assert.throws(()=>f.operations.setResourcePolicy({expectedRevision:0,reserveMiB:512,minimumFreeMemoryMiB:256,cacheRetentionDays:2,action:'SET_LOCAL_RESOURCE_POLICY'}),hasCode('STALE_RESOURCE_POLICY'));
    await assert.rejects(f.operations.preflight({estimatedBytes:-1}),hasCode('RESOURCE_ESTIMATE_INVALID'));
    const session=f.operations.startOwnerTime(f.project.id,{requestId:randomUUID(),action:'START_ACTIVE_OWNER_TIME'});f.advance(10000);assert.equal(f.operations.heartbeatOwnerTime(f.project.id,session.id,{active:true}).activeMs,10000);f.advance(10000);assert.equal(f.operations.heartbeatOwnerTime(f.project.id,session.id,{active:false}).activeMs,10000);f.advance(60000);assert.equal(f.operations.heartbeatOwnerTime(f.project.id,session.id,{active:true}).activeMs,10000);assert.throws(()=>f.operations.heartbeatOwnerTime(f.project.id,session.id,{active:true,activeMs:99999}));assert.equal(f.operations.stopOwnerTime(f.project.id,session.id,{action:'STOP_ACTIVE_OWNER_TIME'}).actorKind,'TEST');assert.equal(f.operations.ownerSummary(f.project.id).targetVerified,false);
  }finally{await f.close();}
});

test('support and rotating diagnostics omit raw secrets, user text, paths and environment values',async()=>{
  const f=await fixture();try{
    const secret='TEST_SECRET_DO_NOT_EXPORT';f.store.updateProject(f.project.id,{goal:secret,title:'TEST_PRIVATE_TITLE'});f.store.audit('UNTRUSTED_TEXT',{secret,path:f.root});const job=f.store.enqueue(f.project.id,'UNKNOWN_SECRET_TYPE',{secret},randomUUID());f.store.updateJob(job.id,{status:'FAILED',error:secret});
    const support=await f.operations.supportBundle({action:'CREATE_REDACTED_SUPPORT_BUNDLE'}),text=(await f.operations.readSupport(support.id)).toString();for(const excluded of [secret,'TEST_PRIVATE_TITLE',f.root,f.asset.path])assert.equal(text.includes(excluded),false);assert.ok(text.includes('REDACTED_ERROR'));
    const logs=new OperationsLog(f.root,180);for(let i=0;i<20;i++)await logs.write({kind:'JOB_STOPPED',createdAt:'2026-09-26T12:00:00Z',code:'REDACTED_ERROR'});await logs.close();const files=(await readdir(join(f.root,'logs'))).filter(name=>name.startsWith('operations.'));assert.ok(files.length<=5);for(const file of files)assert.equal((await readFile(join(f.root,'logs',file),'utf8')).includes(secret),false);
  }finally{await f.close();}
});
