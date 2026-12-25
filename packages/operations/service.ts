import { randomUUID } from 'node:crypto';
import { freemem, totalmem, cpus, platform, release } from 'node:os';
import { join, relative } from 'node:path';
import { mkdir, readFile, writeFile, stat, statfs, unlink, lstat, realpath } from 'node:fs/promises';
import { z } from 'zod';
import { Store, hashJson, now } from '../core/store.js';
import { AppError } from '../core/contracts.js';
import { hashFile } from '../core/media.js';
import { approvalTransaction } from '../approvals/store.js';
import { DeliveryService } from '../delivery/service.js';
import { resourcePolicyInput, backupInput, restoreInput, catalogBackupInput, backupManifestSchema, type ResourcePolicy, type BackupRecord, type BackupManifest, type RecoveryRecord, type StoredFile, type CleanupPreview, type OwnerTimeSession, type SupportRecord } from './contracts.js';
import { snapshotProject, schemas, safePath, safeRelative, treeFiles, copyVerified, restoreSnapshot, strings, type Snapshot } from './snapshot.js';
import {OperationsLog,type DiagnosticRecord} from './logs.js';

const MiB = 1024 * 1024;
const parse = <T>(row: unknown): T => JSON.parse(String((row as {json: string}).json));
const code = (error: unknown) => error instanceof AppError ? error.code : 'LOCAL_OPERATION_FAILED';
const uuid = z.string().uuid();
export interface OperationsOptions { clock?: () => Date; monotonic?: () => number; build?: string }
export class OperationsService {
  private busy = false;
  private hooksReady = false;
  private startupRecovered = false;
  private ownerClocks = new Map<string, number>();
  private log:OperationsLog;
  constructor(public store: Store, private options: OperationsOptions = {}) {
    this.log=new OperationsLog(store.root);
    approvalTransaction(store,()=>{
      store.db.exec(`CREATE TABLE IF NOT EXISTS operations_settings(key TEXT PRIMARY KEY,json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS operations_backups(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,request_id TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(project_id,request_id));
        CREATE TABLE IF NOT EXISTS operations_recoveries(id TEXT PRIMARY KEY,backup_id TEXT NOT NULL REFERENCES operations_backups(id),project_id TEXT NOT NULL,request_id TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(backup_id,request_id));
        CREATE TABLE IF NOT EXISTS operations_cleanup(id TEXT PRIMARY KEY,json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS operations_cache_registry(relative_path TEXT PRIMARY KEY,kind TEXT NOT NULL,created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS operations_support(id TEXT PRIMARY KEY,json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS operations_owner_time(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),json TEXT NOT NULL);`);
      store.db.prepare('INSERT OR IGNORE INTO schema_migrations VALUES(15,?)').run(now());
    })();
  }
  /** Controller startup only. Cache registration may construct lightweight service instances. */
  recoverStartup() {
    if (this.startupRecovered) return;
    const store = this.store;
    approvalTransaction(store,()=>{
      for (const [table, pending] of [['operations_backups','CREATING'],['operations_recoveries','RESTORING'],['operations_cleanup','APPLYING']] as const) for (const row of store.db.prepare(`SELECT json FROM ${table}`).all()) {
        const item = parse<Record<string,unknown>>(row); if (item.status === pending || item.state === pending) { if ('status' in item) item.status = 'INTERRUPTED'; else item.state = 'INTERRUPTED'; item.error = 'PROCESS_INTERRUPTED'; store.db.prepare(`UPDATE ${table} SET json=? WHERE id=?`).run(JSON.stringify(item),String(item.id)); }
      }
      for (const item of this.ownerSessions()) if (item.state === 'ACTIVE') this.saveOwner({...item,state:'PAUSED',endedAt:this.timestamp(),reason:'PROCESS_INTERRUPTED'});
    })();
    this.startupRecovered = true;
  }
  private clock() { return this.options.clock?.() ?? new Date(); }
  private timestamp() { return this.clock().toISOString(); }
  private monotonic() { return this.options.monotonic?.() ?? performance.now(); }
  async recordDiagnostic(value:Omit<DiagnosticRecord,'createdAt'>){try{await this.log.write({...value,createdAt:this.timestamp()});}catch{this.store.audit('DIAGNOSTIC_LOG_WRITE_FAILED',{});}}
  /** Root calls this only after worker preflight/canClaimJobs hooks have been installed. */
  markWorkerHooksInstalled() { this.hooksReady = true; }
  canClaimJobs() { return !this.busy; }
  resourcePolicy(): ResourcePolicy { const row = this.store.db.prepare("SELECT json FROM operations_settings WHERE key='resource_policy'").get(); return row ? parse<ResourcePolicy>(row) : {revision:0,reserveMiB:1024,minimumFreeMemoryMiB:512,cacheRetentionDays:14,maxConcurrentJobs:1,updatedAt:this.timestamp()}; }
  setResourcePolicy(input: unknown) {
    if(this.busy)throw new AppError('MAINTENANCE_ACTIVE','Wait for the active maintenance operation before changing its resource or retention policy.',409);
    const body = resourcePolicyInput.parse(input); return approvalTransaction(this.store,()=>{
      const prior = this.resourcePolicy(); if (body.expectedRevision !== prior.revision) throw new AppError('STALE_RESOURCE_POLICY','Resource settings changed. Refresh before saving.',409);
      const value: ResourcePolicy = {revision:prior.revision+1,reserveMiB:body.reserveMiB,minimumFreeMemoryMiB:body.minimumFreeMemoryMiB,cacheRetentionDays:body.cacheRetentionDays,maxConcurrentJobs:1,updatedAt:this.timestamp()};
      this.store.db.prepare("INSERT INTO operations_settings VALUES('resource_policy',?) ON CONFLICT(key) DO UPDATE SET json=excluded.json").run(JSON.stringify(value)); this.store.audit('RESOURCE_POLICY_CHANGED',{revision:value.revision}); void this.recordDiagnostic({kind:'RESOURCE_POLICY_CHANGED'}); return value;
    })();
  }
  /** Keep child rendering bounded; constrained hosts use one browser worker. */
  /** Browser tabs rendering at once: at most 2, so rendering never uses more CPU or memory than before. */
  renderConcurrency():1|2 {return cpus().length>=4&&freemem()-this.resourcePolicy().minimumFreeMemoryMiB*MiB>=1024*MiB?2:1;}
  async preflight(options: {estimatedBytes: number}) {
    if (!Number.isSafeInteger(options.estimatedBytes) || options.estimatedBytes < 0 || options.estimatedBytes > 4 * 1024 ** 4) throw new AppError('RESOURCE_ESTIMATE_INVALID','A bounded working-space estimate is required.');
    if (this.busy) throw new AppError('MAINTENANCE_ACTIVE','A local backup, restore or cache cleanup is active. Resume the job afterward.',409);
    const policy = this.resourcePolicy(), disk = await statfs(this.store.root), available = disk.bavail * disk.bsize;
    if (available < options.estimatedBytes + policy.reserveMiB * MiB) throw new AppError('DISK_RESERVE_REQUIRED','The estimated working space would consume the configured disk reserve.',409);
    if (freemem() < policy.minimumFreeMemoryMiB * MiB) throw new AppError('MEMORY_RESERVE_REQUIRED','Available memory is below the configured reserve. Close another application or resume later.',409);
    return {estimatedBytes:options.estimatedBytes,availableBytes:available,reserveBytes:policy.reserveMiB*MiB};
  }
  private async exclusive<T>(work:()=>Promise<T>): Promise<T> {
    if (!this.hooksReady) throw new AppError('WORKER_GUARD_NOT_INSTALLED','The controller must install its resource guard before local maintenance can run.',409);
    if (this.busy || this.store.jobs().some(job=>job.status==='RUNNING')) throw new AppError('LOCAL_WORK_ACTIVE','Wait for active local work to finish or cancel it before maintenance.',409);
    this.busy = true; try { return await work(); } finally { this.busy = false; }
  }
  private async spaceFor(bytes: number) { const disk = await statfs(this.store.root); if (disk.bavail * disk.bsize < bytes + this.resourcePolicy().reserveMiB * MiB) throw new AppError('DISK_RESERVE_REQUIRED','This operation needs additional space while preserving the configured reserve.',409); }
  backups(projectId?: string): BackupRecord[] { if(projectId)this.store.project(projectId); return (projectId?this.store.db.prepare('SELECT json FROM operations_backups WHERE project_id=? ORDER BY rowid DESC').all(projectId):this.store.db.prepare('SELECT json FROM operations_backups ORDER BY rowid DESC').all()).map(row=>parse<BackupRecord>(row)); }
  recoveries(projectId?: string): RecoveryRecord[] { return (projectId?this.store.db.prepare('SELECT json FROM operations_recoveries WHERE project_id=? ORDER BY rowid DESC').all(projectId):this.store.db.prepare('SELECT json FROM operations_recoveries ORDER BY rowid DESC').all()).map(row=>parse<RecoveryRecord>(row)); }
  private saveBackup(item: BackupRecord) { this.store.db.prepare('UPDATE operations_backups SET json=? WHERE id=?').run(JSON.stringify(item),item.id); return item; }
  private saveRecovery(item: RecoveryRecord) { this.store.db.prepare('UPDATE operations_recoveries SET json=? WHERE id=?').run(JSON.stringify(item),item.id); return item; }
  private async backupFiles(snapshot: Snapshot): Promise<{files: StoredFile[];exportedManifestHashes:{id:string;hash:string}[]}> {
    const files = new Map<string,StoredFile>(), exportedManifestHashes: {id:string;hash:string}[] = [];
    for (const asset of snapshot.tables.assets ?? []) {
      const hash = String(asset.sha256); if (!/^[a-f0-9]{64}$/.test(hash)) throw new AppError('ASSET_CORRUPT','A referenced asset hash is invalid.',409);
      const path = join('assets',hash.slice(0,2),hash), absolute = await safePath(this.store.root,path);
      const persistedCanonical=await realpath(String(asset.path));
      if (relative(this.store.root,persistedCanonical).replaceAll('\\','/') !== path.replaceAll('\\','/') || (await stat(absolute)).size !== asset.size || await hashFile(absolute) !== hash) throw new AppError('ASSET_CORRUPT','A project asset differs from its protected original or committed output.',409);
      files.set(path,{path,sha256:hash,bytes:Number(asset.size),kind:'ASSET'});
    }
    const reservations=(snapshot.tables.credit_reservations??[]).map(row=>JSON.parse(String(row.json)) as {id:string;requestHash:string});
    for(const reservation of reservations){
      if(!/^[a-f0-9]{64}$/.test(reservation.requestHash))throw new AppError('VOICE_RECEIPT_INVALID','A saved credit reservation has an invalid request hash.',409);
      const path=join('cache','speech-generation',`${reservation.requestHash}.json`);let absolute:string;
      try{absolute=await safePath(this.store.root,path);await stat(absolute);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error;}
      if((await stat(absolute)).size>2*MiB)throw new AppError('VOICE_RECEIPT_INVALID','A retained speech receipt exceeds its bounded size.',409);
      const record=JSON.parse(await readFile(absolute,'utf8'));
      if(record.cacheKey!==reservation.requestHash||record.requestHash!==reservation.requestHash||!reservations.some(item=>item.id===record.reservationId)||hashJson(record.request)!==reservation.requestHash)throw new AppError('VOICE_RECEIPT_INVALID','A speech receipt does not match this project’s durable reservation.',409);
      files.set(path,{path,sha256:await hashFile(absolute),bytes:(await stat(absolute)).size,kind:'VOICE_RECEIPT'});
      if(record.artifact){const artifact=record.artifact;if(!/^[a-f0-9]{64}$/.test(artifact.sha256)||!Number.isSafeInteger(artifact.bytes)||artifact.bytes<=0||artifact.bytes>8*MiB)throw new AppError('VOICE_RECEIPT_INVALID','A speech receipt contains an invalid audio reference.',409);const audioPath=join('cache','speech-generation',`${artifact.sha256}.mp3`),audio=await safePath(this.store.root,audioPath);if((await stat(audio)).size!==artifact.bytes||await hashFile(audio)!==artifact.sha256)throw new AppError('VOICE_RECEIPT_INVALID','Retained speech audio failed hash verification.',409);files.set(audioPath,{path:audioPath,sha256:artifact.sha256,bytes:artifact.bytes,kind:'VOICE_RECEIPT'});}
    }
    const delivery = new DeliveryService(this.store);
    for (const row of snapshot.tables.delivery_exports ?? []) {
      const record = JSON.parse(String(row.json)); const verified = await delivery.resolveExport(snapshot.projectId,String(row.id));
      const expected = join('exports',snapshot.projectId,String(record.versionId),String(record.id));
      if (record.relativePath.replaceAll('\\','/') !== expected.replaceAll('\\','/')) throw new AppError('EXPORT_PATH_INVALID','An export package is outside its managed project location.',409);
      for (const path of await treeFiles(this.store.root,expected)) { const absolute = await safePath(this.store.root,path); files.set(path,{path,sha256:await hashFile(absolute),bytes:(await stat(absolute)).size,kind:'EXPORT'}); }
      exportedManifestHashes.push({id:verified.exportId,hash:verified.manifestHash});
    }
    return {files:[...files.values()].sort((a,b)=>a.path.localeCompare(b.path)),exportedManifestHashes};
  }
  async createBackup(projectId: string, input: unknown) {
    const body = backupInput.parse(input); this.store.project(projectId);
    const prior = this.backups(projectId).find(item=>item.requestId===body.requestId); if (prior) { if(prior.mode!==body.mode)throw new AppError('BACKUP_REQUEST_CONFLICT','This request ID belongs to another backup mode.',409); return prior; }
    return this.exclusive(async()=>{
      const id=randomUUID(), relativePath=join('backups',id); let record: BackupRecord = {id,projectId,requestId:body.requestId,mode:body.mode,status:'CREATING',createdAt:this.timestamp(),completedAt:null,manifestHash:null,bytes:0,fileCount:0,error:null,relativePath};
      this.store.db.prepare('INSERT INTO operations_backups VALUES(?,?,?,?)').run(id,projectId,body.requestId,JSON.stringify(record));
      try {
        const directory = await safePath(this.store.root,relativePath); await mkdir(directory); new DeliveryService(this.store); const snapshot = snapshotProject(this.store,projectId);
        const listed = await this.backupFiles(snapshot), snapshotText=JSON.stringify(snapshot), snapshotPath=join(directory,'snapshot.json');
        if (Buffer.byteLength(snapshotText)>64*MiB) throw new AppError('BACKUP_METADATA_LIMIT','The project metadata exceeds the bounded snapshot size.');
        const estimated=Buffer.byteLength(snapshotText)+listed.files.reduce((sum,file)=>sum+(body.mode==='PORTABLE'?file.bytes:0),0)+MiB; await this.spaceFor(estimated);
        await writeFile(snapshotPath,snapshotText,{flag:'wx'});
        if (body.mode==='PORTABLE') for (const file of listed.files) await copyVerified(this.store.root,directory,file);
        const manifest: BackupManifest = {schemaVersion:'1.0',id,projectId,evidenceClass:this.store.project(projectId).evidenceClass,mode:body.mode,createdAt:record.createdAt,snapshotHash:await hashFile(snapshotPath),schemaHash:snapshot.schemaHash,...listed,excluded:['Provider credentials and sessions','Monthly spending policies','Transient files and executable jobs','Other projects','Unreferenced shared library items']};
        const manifestPath=join(directory,'manifest.json'); await writeFile(manifestPath,JSON.stringify(manifest,null,2),{flag:'wx'});
        record=this.saveBackup({...record,status:'READY',completedAt:this.timestamp(),manifestHash:await hashFile(manifestPath),bytes:estimated-MiB+(await stat(manifestPath)).size,fileCount:body.mode==='PORTABLE'?listed.files.length+2:2});
        this.store.audit('BACKUP_READY',{backupId:id,projectId,mode:body.mode,manifestHash:record.manifestHash}); await this.recordDiagnostic({kind:'BACKUP_READY',projectId}); return record;
      } catch(error) { this.saveBackup({...record,status:'FAILED',error:code(error)});await this.recordDiagnostic({kind:'BACKUP_FAILED',projectId,code:'LOCAL_OPERATION_FAILED'}); throw error; }
    });
  }
  async restore(backupId: string, input: unknown) {
    const body=restoreInput.parse(input), backup=this.backups().find(item=>item.id===uuid.parse(backupId)); if(!backup || backup.status!=='READY' || !backup.manifestHash) throw new AppError('BACKUP_NOT_READY','Choose a completed local backup.',409);
    const prior=this.recoveries().find(item=>item.backupId===backupId && item.requestId===body.requestId); if(prior)return prior;
    return this.exclusive(async()=>{
      const id=randomUUID(), relativePath=join('backups','recoveries',id); let record: RecoveryRecord={id,backupId,projectId:backup.projectId,requestId:body.requestId,status:'RESTORING',createdAt:this.timestamp(),completedAt:null,relativePath,verifiedAssets:0,verifiedExports:0,error:null};
      this.store.db.prepare('INSERT INTO operations_recoveries VALUES(?,?,?,?,?)').run(id,backupId,backup.projectId,body.requestId,JSON.stringify(record));
      try {
        const source=await safePath(this.store.root,backup.relativePath), manifestPath=await safePath(source,'manifest.json');
        if(await hashFile(manifestPath)!==backup.manifestHash)throw new AppError('BACKUP_MANIFEST_CHANGED','The backup manifest no longer matches the trusted local record.',409);
        if((await stat(manifestPath)).size>32*MiB)throw new AppError('BACKUP_METADATA_LIMIT','The backup manifest exceeds its size limit.');
        const manifest=backupManifestSchema.parse(JSON.parse(await readFile(manifestPath,'utf8')));
        if(manifest.id!==backupId || manifest.projectId!==backup.projectId || manifest.mode!==backup.mode || manifest.schemaVersion!=='1.0')throw new AppError('BACKUP_IDENTITY_MISMATCH','The backup identity is invalid.',409);
        const snapshotPath=await safePath(source,'snapshot.json'); if((await stat(snapshotPath)).size>64*MiB || await hashFile(snapshotPath)!==manifest.snapshotHash)throw new AppError('BACKUP_SNAPSHOT_CHANGED','The backup project snapshot failed integrity verification.',409);
        const snapshot=JSON.parse(await readFile(snapshotPath,'utf8')) as Snapshot; this.validateManifestFiles(manifest,snapshot); if(snapshot.projectId!==backup.projectId || snapshot.schemaHash!==manifest.schemaHash)throw new AppError('BACKUP_IDENTITY_MISMATCH','The snapshot identity is invalid.',409);
        await this.spaceFor(manifest.files.reduce((sum,file)=>sum+file.bytes,0)+(await stat(snapshotPath)).size*3+MiB);
        const target=await safePath(this.store.root,relativePath,true); await mkdir(target);
        for(const directory of ['assets','staging','cache','jobs','exports','backups'])await mkdir(join(target,directory));
        const copySource=backup.mode==='PORTABLE'?source:this.store.root;
        for(const file of manifest.files)await copyVerified(copySource,target,file);
        await restoreSnapshot(this.store,target,snapshot);
        // Opening the copied project verifies the actual database, references and original hashes.
        const copied=new Store(target);
        try {
          if(copied.project(backup.projectId).evidenceClass!==manifest.evidenceClass)throw new AppError('BACKUP_PROJECT_MISMATCH','The recovered project identity changed.',409);
          const delivery=new DeliveryService(copied);
          for(const exported of manifest.exportedManifestHashes){const verified=await delivery.resolveExport(backup.projectId,exported.id);if(verified.manifestHash!==exported.hash)throw new AppError('BACKUP_EXPORT_CHANGED','A recovered approved export differs from the backup.',409);}
        } finally {copied.close();}
        record=this.saveRecovery({...record,status:'READY',completedAt:this.timestamp(),verifiedAssets:manifest.files.filter(file=>file.kind==='ASSET').length,verifiedExports:manifest.exportedManifestHashes.length});
        this.store.audit('RECOVERY_READY',{recoveryId:id,backupId,projectId:backup.projectId});await this.recordDiagnostic({kind:'RECOVERY_READY',projectId:backup.projectId});return record;
      } catch(error) {this.saveRecovery({...record,status:'FAILED',error:code(error)});await this.recordDiagnostic({kind:'RECOVERY_FAILED',projectId:backup.projectId,code:'LOCAL_OPERATION_FAILED'});throw error;}
    });
  }
  private validateManifestFiles(manifest:BackupManifest,snapshot:Snapshot){
    if(snapshot.schemaVersion!=='1.0'||snapshot.projectId!==manifest.projectId||snapshot.schemaHash!==manifest.schemaHash||!snapshot.tables||typeof snapshot.tables!=='object')throw new AppError('BACKUP_SNAPSHOT_INVALID','The snapshot structure does not match its manifest.',409);
    const paths=new Set<string>();let total=0;
    for(const file of manifest.files){const normalized=safeRelative(file.path).replaceAll('\\','/');if(paths.has(normalized))throw new AppError('BACKUP_FILE_DUPLICATE','The manifest repeats a file.',409);paths.add(normalized);total+=file.bytes;
      const valid=file.kind==='ASSET'?normalized===`assets/${file.sha256.slice(0,2)}/${file.sha256}`:file.kind==='EXPORT'?normalized.startsWith(`exports/${manifest.projectId}/`):/^cache\/speech-generation\/[a-f0-9]{64}\.(?:json|mp3)$/.test(normalized);
      if(!valid)throw new AppError('BACKUP_FILE_SCOPE','The backup contains a file outside this project’s portable media scope.',409);
    }
    if(!Number.isSafeInteger(total)||total>4*1024**4)throw new AppError('BACKUP_SIZE_LIMIT','The portable backup exceeds its total size limit.');
    for(const asset of snapshot.tables.assets??[]){if(!manifest.files.some(file=>file.kind==='ASSET'&&file.sha256===asset.sha256&&file.bytes===asset.size))throw new AppError('BACKUP_ASSET_MISSING','A referenced asset is missing from the portable manifest.',409);}
    if((snapshot.tables.projects??[]).length!==1||snapshot.tables.projects[0].id!==manifest.projectId)throw new AppError('BACKUP_PROJECT_MISMATCH','The snapshot must contain exactly its named project.',409);
  }
  async catalogPortableBackup(input:unknown){
    const body=catalogBackupInput.parse(input),prior=this.backups().find(item=>item.id===body.backupId);if(prior){if(prior.manifestHash!==body.manifestHash)throw new AppError('BACKUP_REQUEST_CONFLICT','A different manifest is already cataloged for this backup ID.',409);return prior;}
    return this.exclusive(async()=>{
      const relativePath=join('backups',body.backupId),directory=await safePath(this.store.root,relativePath),manifestPath=await safePath(directory,'manifest.json');
      if((await stat(manifestPath)).size>32*MiB||await hashFile(manifestPath)!==body.manifestHash)throw new AppError('BACKUP_MANIFEST_CHANGED','The copied backup does not match the independently saved manifest hash.',409);
      const manifest=backupManifestSchema.parse(JSON.parse(await readFile(manifestPath,'utf8')));if(manifest.mode!=='PORTABLE'||manifest.id!==body.backupId)throw new AppError('PORTABLE_BACKUP_REQUIRED','Catalog recovery requires a complete portable backup with the matching folder ID.',409);
      const snapshotPath=await safePath(directory,'snapshot.json');if((await stat(snapshotPath)).size>64*MiB||await hashFile(snapshotPath)!==manifest.snapshotHash)throw new AppError('BACKUP_SNAPSHOT_CHANGED','The project snapshot failed integrity verification.',409);
      const snapshot=JSON.parse(await readFile(snapshotPath,'utf8')) as Snapshot;this.validateManifestFiles(manifest,snapshot);
      for(const file of manifest.files){const path=await safePath(directory,file.path);if((await stat(path)).size!==file.bytes||await hashFile(path)!==file.sha256)throw new AppError('BACKUP_FILE_CHANGED','A copied portable file failed integrity verification.',409);}
      const value:BackupRecord={id:manifest.id,projectId:manifest.projectId,requestId:randomUUID(),mode:'PORTABLE',status:'READY',createdAt:manifest.createdAt,completedAt:this.timestamp(),manifestHash:body.manifestHash,bytes:manifest.files.reduce((sum,file)=>sum+file.bytes,0)+(await stat(manifestPath)).size+(await stat(snapshotPath)).size,fileCount:manifest.files.length+2,error:null,relativePath};
      this.store.db.prepare('INSERT INTO operations_backups VALUES(?,?,?,?)').run(value.id,value.projectId,value.requestId,JSON.stringify(value));this.store.audit('PORTABLE_BACKUP_CATALOGED',{backupId:value.id,manifestHash:body.manifestHash});return value;
    });
  }
  private references() {
    const values=new Set<string>(); for(const schema of schemas(this.store).filter(item=>item.type==='table' && !item.name.startsWith('operations_') && item.name!=='audit_log' && item.name!=='service_settings')){
      if(!/^[a-z_][a-z0-9_]*$/.test(schema.name))continue;
      for(const row of this.store.db.prepare(`SELECT * FROM "${schema.name}"`).all())strings(row,values);
    } return values;
  }
  private referenced(path: string, refs: Set<string>) { const normalize=(value:string)=>process.platform==='win32'?value.replaceAll('/','\\').toLowerCase():value; const p=normalize(path); for(const ref of refs){const r=normalize(ref);if(r===p || p.startsWith(r+'\\') || p.startsWith(r+'/'))return true;}return false; }
  /** Trusted creating code only. Existing unregistered directories are never guessed eligible. */
  async registerCacheDirectory(relativePath:string,kind:'IMPORT_PROXY'|'DRAFT_RENDER'|'REMOTION_BUNDLE'|'RENDER_SEGMENT'){
    const rel=safeRelative(relativePath).replaceAll('\\','/');if(!rel.startsWith('cache/')||rel.split('/').length<2||!['IMPORT_PROXY','DRAFT_RENDER','REMOTION_BUNDLE','RENDER_SEGMENT'].includes(kind))throw new AppError('CACHE_REGISTRATION_INVALID','Only a concrete regenerable app cache directory may be registered.');
    const directory=await safePath(this.store.root,rel);if(!(await lstat(directory)).isDirectory())throw new AppError('CACHE_REGISTRATION_INVALID','The cache directory must already exist.');
    this.store.db.prepare('INSERT OR IGNORE INTO operations_cache_registry VALUES(?,?,?)').run(rel,kind,this.timestamp());
  }
  cleanupPreviews(): CleanupPreview[] {return this.store.db.prepare('SELECT json FROM operations_cleanup ORDER BY rowid DESC LIMIT 10').all().map(row=>parse<CleanupPreview>(row));}
  private saveCleanup(value: CleanupPreview){this.store.db.prepare('UPDATE operations_cleanup SET json=? WHERE id=?').run(JSON.stringify(value),value.id);return value;}
  async previewCleanup(input: unknown) {
    z.object({action:z.literal('PREVIEW_CACHE_CLEANUP')}).strict().parse(input);
    return this.exclusive(async()=>{
      const policy=this.resourcePolicy(), refs=this.references(), threshold=this.clock().getTime()-policy.cacheRetentionDays*86400_000, files:CleanupPreview['files']=[]; let bytes=0,omitted=0;
      const registered=this.store.db.prepare('SELECT relative_path FROM operations_cache_registry').all().map(row=>String(row.relative_path));
      for(const path of await treeFiles(this.store.root,'cache',50000)){
        // Audio/evidence journals own their cleanup; only explicitly registered creating-code paths qualify.
        if(!registered.some(directory=>path.replaceAll('\\','/').startsWith(directory+'/'))){omitted++;continue;}
        const absolute=await safePath(this.store.root,path), info=await stat(absolute);
        if(info.mtimeMs>threshold || this.referenced(absolute,refs)){omitted++;continue;}
        if(files.length>=2000 || bytes+info.size>4*1024**3){omitted++;continue;}
        files.push({path,bytes:info.size,modifiedAt:info.mtimeMs,sha256:await hashFile(absolute)});bytes+=info.size;
      }
      const value:CleanupPreview={id:randomUUID(),createdAt:this.timestamp(),expiresAt:new Date(this.clock().getTime()+15*60_000).toISOString(),policyRevision:policy.revision,retentionDays:policy.cacheRetentionDays,files,bytes,omitted,state:'PREVIEW',removedFiles:0,removedBytes:0,error:null};
      this.store.db.prepare('INSERT INTO operations_cleanup VALUES(?,?)').run(value.id,JSON.stringify(value));return value;
    });
  }
  async applyCleanup(id: string,input:unknown){
    z.object({action:z.literal('DELETE_PREVIEWED_CACHE_FILES')}).strict().parse(input); uuid.parse(id);
    return this.exclusive(async()=>{
      const row=this.store.db.prepare('SELECT json FROM operations_cleanup WHERE id=?').get(id);if(!row)throw new AppError('CLEANUP_NOT_FOUND','Cache cleanup preview was not found.',404);
      let value=parse<CleanupPreview>(row);if(value.state==='COMPLETE')return value;if(value.state!=='PREVIEW' || Date.parse(value.expiresAt)<this.clock().getTime() || value.policyRevision!==this.resourcePolicy().revision)throw new AppError('CLEANUP_PREVIEW_STALE','Create a new cleanup preview before deleting cache files.',409);
      const refs=this.references();
      // Validate the whole batch before the first deletion. A crash retains precise partial counts.
      for(const file of value.files){if(!file.path.replaceAll('\\','/').startsWith('cache/'))throw new AppError('CLEANUP_PATH_INVALID','Only cache files may be deleted.',403);const absolute=await safePath(this.store.root,file.path), info=await lstat(absolute);if(!info.isFile() || info.size!==file.bytes || info.mtimeMs!==file.modifiedAt || this.referenced(absolute,refs) || await hashFile(absolute)!==file.sha256)throw new AppError('CLEANUP_PREVIEW_STALE','A cache file changed or became referenced. Create a fresh preview.',409);}
      value=this.saveCleanup({...value,state:'APPLYING'});
      try{for(const file of value.files){const absolute=await safePath(this.store.root,file.path);const info=await lstat(absolute);if(!info.isFile()||info.size!==file.bytes||info.mtimeMs!==file.modifiedAt||await hashFile(absolute)!==file.sha256)throw new AppError('CLEANUP_PREVIEW_STALE','A cache file changed during cleanup.',409);await unlink(absolute);value=this.saveCleanup({...value,removedFiles:value.removedFiles+1,removedBytes:value.removedBytes+file.bytes});}value=this.saveCleanup({...value,state:'COMPLETE'});this.store.audit('CACHE_CLEANUP_COMPLETE',{cleanupId:id,files:value.removedFiles,bytes:value.removedBytes});await this.recordDiagnostic({kind:'CACHE_CLEANUP_COMPLETE'});return value;}
      catch(error){this.saveCleanup({...value,state:'FAILED',error:code(error)});await this.recordDiagnostic({kind:'CACHE_CLEANUP_FAILED',code:'LOCAL_OPERATION_FAILED'});throw error;}
    });
  }
  ownerSessions(projectId?:string):OwnerTimeSession[]{return(projectId?this.store.db.prepare('SELECT json FROM operations_owner_time WHERE project_id=? ORDER BY rowid DESC').all(projectId):this.store.db.prepare('SELECT json FROM operations_owner_time ORDER BY rowid DESC').all()).map(row=>parse<OwnerTimeSession>(row));}
  private saveOwner(item:OwnerTimeSession){this.store.db.prepare('UPDATE operations_owner_time SET json=? WHERE id=?').run(JSON.stringify(item),item.id);return item;}
  startOwnerTime(projectId:string,input:unknown){
    const body=z.object({requestId:z.string().uuid(),action:z.literal('START_ACTIVE_OWNER_TIME')}).strict().parse(input),project=this.store.project(projectId);const previous=this.ownerSessions().find(item=>item.id===body.requestId);if(previous){if(previous.projectId!==projectId)throw new AppError('OWNER_TIME_REQUEST_CONFLICT','This request ID belongs to another project.',409);return previous;}
    for(const item of this.ownerSessions())if(item.state==='ACTIVE'){this.saveOwner({...item,state:'PAUSED',endedAt:this.timestamp(),reason:'SWITCHED_PROJECT'});this.ownerClocks.delete(item.id);}
    const value:OwnerTimeSession={id:body.requestId,projectId,actorKind:project.evidenceClass==='TEST_FIXTURE'?'TEST':'OWNER',state:'ACTIVE',startedAt:this.timestamp(),endedAt:null,activeMs:0,lastHeartbeatAt:this.timestamp(),reason:null};this.store.db.prepare('INSERT INTO operations_owner_time VALUES(?,?,?)').run(value.id,projectId,JSON.stringify(value));this.ownerClocks.set(value.id,this.monotonic());return value;
  }
  heartbeatOwnerTime(projectId:string,id:string,input:unknown){
    const body=z.object({active:z.boolean()}).strict().parse(input);const value=this.ownerSessions(projectId).find(item=>item.id===uuid.parse(id));if(!value)throw new AppError('OWNER_TIME_NOT_FOUND','Owner-time session was not found.',404);if(value.state!=='ACTIVE')return value;
    const previous=this.ownerClocks.get(id), current=this.monotonic();this.ownerClocks.set(id,current);const elapsed=previous===undefined?0:Math.max(0,current-previous);
    // A missing/late heartbeat receives no retroactive credit. Client-supplied durations are never accepted.
    const activeMs=body.active && elapsed<=30_000 ? value.activeMs+Math.min(elapsed,15_000):value.activeMs;
    return this.saveOwner({...value,activeMs:Math.floor(activeMs),lastHeartbeatAt:this.timestamp()});
  }
  stopOwnerTime(projectId:string,id:string,input:unknown){z.object({action:z.literal('STOP_ACTIVE_OWNER_TIME')}).strict().parse(input);const value=this.ownerSessions(projectId).find(item=>item.id===uuid.parse(id));if(!value)throw new AppError('OWNER_TIME_NOT_FOUND','Owner-time session was not found.',404);if(value.state==='STOPPED')return value;this.ownerClocks.delete(id);return this.saveOwner({...value,state:'STOPPED',endedAt:this.timestamp(),reason:'EXPLICIT_STOP'});}
  ownerSummary(projectId:string){const sessions=this.ownerSessions(projectId);return{sessions,activeMs:sessions.reduce((sum,item)=>sum+item.activeMs,0),measurement:'EXPLICIT_VISIBLE_INTERACTION_HEARTBEATS',targetMinutes:20,targetVerified:false};}
  async supportBundle(input:unknown){
    z.object({action:z.literal('CREATE_REDACTED_SUPPORT_BUNDLE')}).strict().parse(input);const id=randomUUID(),jobs=this.store.jobs(), count=(values:string[])=>Object.fromEntries([...new Set(values)].map(value=>[value,values.filter(item=>item===value).length]));
    const safeStatuses=new Set(['QUEUED','RUNNING','PAUSED','SUCCEEDED','FAILED','CANCELLED']);const safeTypes=new Set(['IMPORT','FIXTURE','ANALYZE','RENDER','AUDIO_FIXTURE','MUSIC_ACQUIRE','MUSIC_ANALYZE','REVIEWED_EVIDENCE','DELIVERY_PREVIEW','DELIVERY_EXPORT','SCENARIO_FIXTURE','NORMALIZE_SOURCE','DIRECTOR','DIRECTOR_TRANSLATION','SPEECH_SEGMENT','SPEECH_RECOVERY','PRODUCTION_AUDIO','QA_MEDIA']);
    const safeErrors=new Set(['CANCELLED','PROCESS_INTERRUPTED','MEDIA_FAILED','PROCESS_TIMEOUT','DISK_LOW','DISK_RESERVE_REQUIRED','MEMORY_RESERVE_REQUIRED','ASSET_CORRUPT','SOURCE_CHANGED','RETRY_LIMIT','PLAN_APPROVAL_REQUIRED','UNKNOWN_JOB','JOB_FAILED','OUTPUT_LIMIT']);
    const migrations=this.store.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map(row=>Number(row.version));const disk=await statfs(this.store.root);
    const bundle={schemaVersion:'1.0',evidenceClass:'LOCAL_DIAGNOSTICS',createdAt:this.timestamp(),application:'AlgonneyVideoFactory',build:/^[a-zA-Z0-9._+-]{1,80}$/.test(this.options.build??'')?this.options.build:'UNREPORTED',runtime:{node:process.versions.node,platform:platform(),osRelease:release(),cpuCount:cpus().length,totalMemoryBytes:totalmem(),freeMemoryBytes:freemem()},migrations,resources:{...this.resourcePolicy(),availableBytes:disk.bavail*disk.bsize,workerGuardsInstalled:this.hooksReady},projects:{total:this.store.projects().length,fixture:this.store.projects().filter(p=>p.evidenceClass==='TEST_FIXTURE').length},jobs:{total:jobs.length,statuses:count(jobs.map(job=>safeStatuses.has(job.status)?job.status:'OTHER')),types:count(jobs.map(job=>safeTypes.has(job.type)?job.type:'OTHER')),errors:count(jobs.filter(job=>job.error).map(job=>safeErrors.has(job.error!)?job.error!:'REDACTED_ERROR'))},operations:{backups:count(this.backups().map(item=>item.status)),recoveries:count(this.recoveries().map(item=>item.status))},redaction:{policy:'ALLOWLIST_ONLY',excluded:['Environment variables','Credentials, cookies and tokens','Provider raw output and logs','Project titles, goals and source names','Filesystem paths','Owner text, analytics and personal data','Media and event payloads'],networkSent:false}};
    const directory=await safePath(this.store.root,join('backups','support'),true);await mkdir(directory,{recursive:true});const relativePath=join('backups','support',`${id}.json`),path=await safePath(this.store.root,relativePath);await writeFile(path,JSON.stringify(bundle,null,2),{flag:'wx'});
    const value:SupportRecord={id,createdAt:this.timestamp(),sha256:await hashFile(path),bytes:(await stat(path)).size,relativePath};this.store.db.prepare('INSERT INTO operations_support VALUES(?,?)').run(id,JSON.stringify(value));return{...value,downloadUrl:`/api/operations/support/${id}`};
  }
  async readSupport(id:string){uuid.parse(id);const row=this.store.db.prepare('SELECT json FROM operations_support WHERE id=?').get(id);if(!row)throw new AppError('SUPPORT_BUNDLE_NOT_FOUND','Support bundle was not found.',404);const record=parse<SupportRecord>(row),path=await safePath(this.store.root,record.relativePath);if(await hashFile(path)!==record.sha256 || (await stat(path)).size>MiB)throw new AppError('SUPPORT_BUNDLE_CHANGED','Support bundle integrity verification failed.',409);return readFile(path);}
  async state(){const disk=await statfs(this.store.root);return{policy:this.resourcePolicy(),maintenanceActive:this.busy,workerGuardsInstalled:this.hooksReady,disk:{availableBytes:disk.bavail*disk.bsize},memory:{availableBytes:freemem()},backups:this.backups(),recoveries:this.recoveries(),cleanup:this.cleanupPreviews(),ownerTime:this.ownerSessions(),retention:{automaticDeletion:false,eligible:'Unreferenced import, render and bundle cache files older than the retention period',protected:['Originals','Committed assets','Approved exports','Rights and approvals','Recovery journals','Backups'],batchFileLimit:2000,batchBytesLimit:4*1024**3},runtime:{maxConcurrentJobs:1,backgroundWhileAppOpenOnly:true}};}
  async close(){for(const item of this.ownerSessions())if(item.state==='ACTIVE')this.saveOwner({...item,state:'PAUSED',endedAt:this.timestamp(),reason:'APP_CLOSED'});this.ownerClocks.clear();await this.log.close();}
}
export type OperationsState=Awaited<ReturnType<OperationsService['state']>>;
