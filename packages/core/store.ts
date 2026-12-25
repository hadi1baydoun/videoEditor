import type { LocalAnalysis } from './analysis.js';
import {VISUAL_ANALYSIS_VERSION,type SourceVisualAnalysis} from '../ingest/visual-analysis.js';
import {getCompileContext} from './trust.js';
import { Database } from './database.js';
import { createHash,randomUUID } from 'node:crypto';
import { mkdirSync,realpathSync,rmSync } from 'node:fs';
import { isAbsolute,join,relative,sep } from 'node:path';
import { AppError,compilePlan,projectInput,type Project,type Source,type Job,type EditPlan } from './contracts.js';
export const now=()=>new Date().toISOString();
export const hashJson=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const parse=<T>(r:unknown):T=>JSON.parse((r as {json:string}).json);
export class Store {
 db:Database;
 constructor(public root:string){
  mkdirSync(root,{recursive:true});this.root=realpathSync.native(root);root=this.root;for(const folder of ['assets','staging','cache','jobs','exports','backups']){mkdirSync(join(root,folder),{recursive:true});const rel=relative(root,realpathSync.native(join(root,folder)));if(rel==='..'||rel.startsWith(`..${sep}`)||rel.includes(':'))throw new AppError('UNSAFE_PATH','A managed folder resolves outside the application data root.',403);}
  this.db=new Database(join(root,'app.sqlite'));this.db.pragma('journal_mode = WAL');this.db.pragma('foreign_keys = ON');this.db.pragma('busy_timeout = 5000');
  this.db.transaction(()=>{this.db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY,applied_at TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,json TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY,sha256 TEXT UNIQUE NOT NULL,path TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,json TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS project_sources(project_id TEXT REFERENCES projects(id),asset_id TEXT REFERENCES assets(id),json TEXT NOT NULL,PRIMARY KEY(project_id,asset_id));
   CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,project_id TEXT REFERENCES projects(id),task_key TEXT UNIQUE NOT NULL,json TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS versions(id TEXT PRIMARY KEY,project_id TEXT REFERENCES projects(id),number INTEGER NOT NULL,hash TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(project_id,number));
   CREATE TABLE IF NOT EXISTS evidence(id TEXT PRIMARY KEY,project_id TEXT REFERENCES projects(id),json TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS audit_log(id INTEGER PRIMARY KEY,created_at TEXT NOT NULL,kind TEXT NOT NULL,json TEXT NOT NULL);`);this.db.prepare('INSERT OR IGNORE INTO schema_migrations VALUES(1,?)').run(now());})();
  this.db.transaction(()=>{this.db.exec('CREATE TABLE IF NOT EXISTS analyses(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),source_id TEXT NOT NULL REFERENCES assets(id),json TEXT NOT NULL,UNIQUE(project_id,source_id))');this.db.prepare('INSERT OR IGNORE INTO schema_migrations VALUES(3,?)').run(now());})();
  this.db.transaction(()=>{this.db.exec('CREATE TABLE IF NOT EXISTS source_visual_analysis(sha256 TEXT NOT NULL,version INTEGER NOT NULL,json TEXT NOT NULL,PRIMARY KEY(sha256,version))');this.db.prepare('INSERT OR IGNORE INTO schema_migrations VALUES(30,?)').run(now());})();
 }
 audit(kind:string,data:unknown){this.db.prepare('INSERT INTO audit_log(created_at,kind,json) VALUES(?,?,?)').run(now(),kind,JSON.stringify(data));}
 projects():Project[]{return this.db.prepare('SELECT json FROM projects ORDER BY rowid DESC').all().map(r=>parse<Project>(r));}
 project(id:string):Project{const r=this.db.prepare('SELECT json FROM projects WHERE id=?').get(id);if(!r)throw new AppError('NOT_FOUND','Project not found.',404);return parse<Project>(r);}
 createProject(value:unknown,evidenceClass:Project['evidenceClass']='REAL_OWNER_MEDIA'){
  const data=projectInput.parse(value);const p:Project={...data,id:randomUUID(),createdAt:now(),state:'DRAFT',evidenceClass,sourceCount:0,latestPreviewId:null};this.db.prepare('INSERT INTO projects VALUES(?,?)').run(p.id,JSON.stringify(p));this.audit('PROJECT_CREATED',{projectId:p.id,evidenceClass});return p;
 }
 /** Owner deletes a project from Diagnostics: every row tied to it (by project, version or its own recordings) and recording files no other project uses. Refuses while a job of the project is running. */
 deleteProject(id:string){
  this.project(id);
  if(this.jobs(id).some(j=>['RUNNING','CANCELLING'].includes(j.status)))throw new AppError('PROJECT_BUSY','This project is still working. Cancel its running job first, then delete it.',409);
  const ids=(sql:string,...a:string[])=>(this.db.prepare(sql).all(...a) as {v:string}[]).map(r=>r.v);
  const versions=ids('SELECT id AS v FROM versions WHERE project_id=?',id);
  const assets=ids('SELECT asset_id AS v FROM project_sources WHERE project_id=? AND asset_id NOT IN(SELECT asset_id FROM project_sources WHERE project_id<>? AND asset_id IS NOT NULL)',id,id);
  const files=assets.map(a=>(this.db.prepare('SELECT path FROM assets WHERE id=?').get(a) as {path:string}|undefined)?.path).filter((v):v is string=>!!v);
  const tables=(this.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as {name:string}[]).map(t=>t.name).filter(n=>/^[a-z_0-9]+$/.test(n)&&n!=='audit_log');
  const columns=(t:string)=>(this.db.prepare(`PRAGMA table_info(${t})`).all() as {name:string}[]).map(c=>c.name);
  const del=(t:string,c:string,values:string[])=>{for(let i=0;i<values.length;i+=500){const part=values.slice(i,i+500);this.db.prepare(`DELETE FROM ${t} WHERE ${c} IN(${part.map(()=>'?').join(',')})`).run(...part);}};
  this.db.pragma('foreign_keys = OFF');
  try{this.db.transaction(()=>{
   for(const t of tables){if(t==='projects'||t==='assets')continue;const cols=columns(t);
    if(cols.includes('project_id'))del(t,'project_id',[id]);
    if(versions.length&&cols.includes('version_id'))del(t,'version_id',versions);
    if(assets.length)for(const c of ['source_id','asset_id'])if(cols.includes(c))del(t,c,assets);}
   del('assets','id',assets);del('projects','id',[id]);
  })();}finally{this.db.pragma('foreign_keys = ON');}
  for(const f of files){const full=isAbsolute(f)?f:join(this.root,f),rel=relative(this.root,full);if(!rel.startsWith('..')&&!isAbsolute(rel))try{rmSync(full,{force:true});}catch{/* a locked file is left for cleanup */}}
  this.audit('PROJECT_DELETED',{projectId:id,versions:versions.length,recordings:assets.length});
 }
 updateProject(id:string,patch:Partial<Project>){const p={...this.project(id),...patch,id};this.db.prepare('UPDATE projects SET json=? WHERE id=?').run(JSON.stringify(p),id);return p;}
 asset(id:string){const a=this.db.prepare('SELECT * FROM assets WHERE id=?').get(id) as {id:string;sha256:string;path:string;mime:string;size:number;json:string}|undefined;if(!a)throw new AppError('NOT_FOUND','Asset not found.',404);return a;}
 putAsset(sha256:string,path:string,mime:string,size:number,meta:unknown={}){const prev=this.db.prepare('SELECT id FROM assets WHERE sha256=?').get(sha256) as {id:string}|undefined;if(prev)return this.asset(prev.id);const id=randomUUID();this.db.prepare('INSERT INTO assets VALUES(?,?,?,?,?,?)').run(id,sha256,path,mime,size,JSON.stringify(meta));return this.asset(id);}
 /** Sources carry their visual analysis as a non-enumerable property: the compiler reads it, but record JSON, hashes and approvals never include it. */
 sources(projectId:string):Source[]{return this.db.prepare('SELECT json FROM project_sources WHERE project_id=?').all(projectId).map(r=>{const source=parse<Source>(r),visual=this.visualAnalysis(source.sha256);if(visual)Object.defineProperty(source,'visual',{value:visual,enumerable:false});return source;});}
 visualAnalysis(sha256:string):SourceVisualAnalysis|null{const row=this.db.prepare('SELECT json FROM source_visual_analysis WHERE sha256=? AND version=?').get(sha256,VISUAL_ANALYSIS_VERSION) as {json:string}|undefined;return row?JSON.parse(row.json) as SourceVisualAnalysis:null;}
 saveVisualAnalysis(value:SourceVisualAnalysis){this.db.prepare('INSERT OR REPLACE INTO source_visual_analysis VALUES(?,?,?)').run(value.sourceSha256,value.version,JSON.stringify(value));}
 linkSource(projectId:string,source:Source){this.db.transaction(()=>{this.db.prepare('INSERT OR IGNORE INTO project_sources VALUES(?,?,?)').run(projectId,source.id,JSON.stringify(source));this.updateProject(projectId,{sourceCount:this.sources(projectId).length,state:'EVIDENCE_READY'});})();}
 evidence(projectId:string){return this.db.prepare('SELECT json FROM evidence WHERE project_id=?').all(projectId).map(r=>parse<Record<string,unknown>>(r));}
 addEvidence(projectId:string,value:Record<string,unknown>){if(this.evidence(projectId).some(e=>e.assetId===value.assetId&&e.timeUs===value.timeUs&&e.imageId===value.imageId))return;const id=randomUUID();this.db.prepare('INSERT INTO evidence VALUES(?,?,?)').run(id,projectId,JSON.stringify({...value,id}));}
 jobs(projectId?:string):Job[]{return (projectId?this.db.prepare('SELECT json FROM jobs WHERE project_id=?').all(projectId):this.db.prepare('SELECT json FROM jobs ORDER BY rowid DESC').all()).map(r=>parse<Job>(r));}
 job(id:string):Job{const r=this.db.prepare('SELECT json FROM jobs WHERE id=?').get(id);if(!r)throw new AppError('NOT_FOUND','Job not found.',404);return parse<Job>(r);}
 enqueue(projectId:string,type:string,payload:Job['payload'],key:string,dependencyIds:string[]=[]){this.project(projectId);const existing=this.db.prepare('SELECT json FROM jobs WHERE task_key=?').get(key);if(existing)return parse<Job>(existing);for(const id of dependencyIds)if(this.job(id).projectId!==projectId)throw new AppError('INVALID_DEPENDENCY','Jobs may only depend on this project.');const j:Job={id:randomUUID(),projectId,type,status:'QUEUED',stage:'Queued',attempts:0,error:null,progress:null,payload,leaseUntil:null,dependencyIds};this.db.prepare('INSERT INTO jobs VALUES(?,?,?,?)').run(j.id,projectId,key,JSON.stringify(j));return j;}
 updateJob(id:string,patch:Partial<Job>){const j={...this.job(id),...patch,id};this.db.prepare('UPDATE jobs SET json=? WHERE id=?').run(JSON.stringify(j),id);return j;}
 claimNext(){return this.db.transaction(()=>{const jobs=this.jobs();if(jobs.some(j=>j.status==='RUNNING'))return null;const j=jobs.reverse().find(j=>j.status==='QUEUED'&&(j.dependencyIds??[]).every(id=>this.job(id).status==='SUCCEEDED'));return j?this.updateJob(j.id,{status:'RUNNING',attempts:j.attempts+1,leaseUntil:new Date(Date.now()+30_000).toISOString()}):null;})();}
 reconcile(){for(const j of this.jobs())if(j.status==='RUNNING')this.updateJob(j.id,{status:'PAUSED',stage:'Interrupted — resume to retry the local stage',leaseUntil:null,error:'PROCESS_INTERRUPTED'});}
 versions(projectId:string):Array<{id:string;number:number;hash:string;plan:EditPlan;status:string;previewId:string|null;qa:unknown}>{return this.db.prepare('SELECT json FROM versions WHERE project_id=? ORDER BY number DESC').all(projectId).map(r=>parse(r));}
 version(projectId:string,id:string){const v=this.versions(projectId).find(v=>v.id===id);if(!v)throw new AppError('NOT_FOUND','Version not found.',404);return v;}
 addVersion(projectId:string,value:unknown,lineage?:{restoredFrom?:string;parentVersionId:string}){const compiled=compilePlan(value,this.sources(projectId),getCompileContext(this,projectId));if(compiled.plan.projectId!==projectId)throw new AppError('PROJECT_MISMATCH','Plan belongs to a different project.');return this.db.transaction(()=>{const version={id:randomUUID(),number:this.versions(projectId).length+1,hash:hashJson(compiled.plan),plan:compiled.plan,status:'DRAFT',previewId:null,qa:null,lineage:lineage??null};this.db.prepare('INSERT INTO versions VALUES(?,?,?,?,?)').run(version.id,projectId,version.number,version.hash,JSON.stringify(version));return version;})();}
 finishVersion(projectId:string,id:string,previewId:string,qa:unknown){const v=this.version(projectId,id);
  // The same plan rendered again because its approved audio was remade (an audio QA failure) replaces the draft preview; any other overwrite stays refused.
  const audioOf=(value:unknown)=>(value as {operationManifest?:{productionArtifactHash?:string}}|null)?.operationManifest?.productionArtifactHash??null,newAudio=audioOf(qa);
  if(v.previewId && v.previewId!==previewId && !(newAudio!==null && audioOf(v.qa)!==newAudio))throw new AppError('IMMUTABLE_VERSION','A completed version cannot be overwritten.');this.db.prepare('UPDATE versions SET json=? WHERE id=?').run(JSON.stringify({...v,status:'REVIEW_READY',previewId,qa}),id);this.updateProject(projectId,{state:'REVIEW_READY',latestPreviewId:previewId});}
 analyses(projectId:string):LocalAnalysis[]{this.project(projectId);return this.db.prepare('SELECT json FROM analyses WHERE project_id=? ORDER BY rowid DESC').all(projectId).map(r=>parse<LocalAnalysis>(r));}
 addAnalysis(projectId:string,value:LocalAnalysis){if(!this.sources(projectId).some(s=>s.id===value.sourceId))throw new AppError('MISSING_SOURCE','Analysis source is not linked to this project.');this.db.prepare('INSERT INTO analyses VALUES(?,?,?,?)').run(value.id,projectId,value.sourceId,JSON.stringify(value));}
 close(){this.db.close();}
}
