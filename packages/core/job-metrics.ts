import {OwnedProcessTreeSampler,type ProcessTreeMeasurement} from './process-tree.js';
import {randomUUID} from 'node:crypto';
import {cpus,freemem,totalmem} from 'node:os';
import {Store,now} from './store.js';
import type {Job} from './contracts.js';

export interface JobMeasurement {
 id:string;projectId:string;jobId:string;attempt:number;jobType:string;evidenceClass:'TEST_FIXTURE'|'REAL_OWNER_MEDIA';
 startedAt:string;lastSampleAt:string;finishedAt:string|null;state:'MEASURING'|'FINISHED'|'INTERRUPTED';jobStatus:string;
 wallTimeMs:number;samples:number;controllerPeakRssBytes:number;systemLowestAvailableBytes:number;systemTotalBytes:number;systemPeakCpuPercent:number|null;
 processTree?:ProcessTreeMeasurement;sourceDurationUs:number;scope:'CONTROLLER_RSS_AND_SHARED_SYSTEM_SAMPLES';notes:string[];
}
const cpu=()=>cpus().reduce((sum,item)=>({idle:sum.idle+item.times.idle,total:sum.total+Object.values(item.times).reduce((a,b)=>a+b,0)}),{idle:0,total:0});
export class JobMeasurements {
 constructor(readonly store:Store){store.db.exec('CREATE TABLE IF NOT EXISTS job_measurements(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),job_id TEXT NOT NULL REFERENCES jobs(id),attempt INTEGER NOT NULL,json TEXT NOT NULL,UNIQUE(job_id,attempt))');store.db.prepare('INSERT OR IGNORE INTO schema_migrations VALUES(23,?)').run(now());}
 list(projectId:string){this.store.project(projectId);return this.store.db.prepare('SELECT json FROM job_measurements WHERE project_id=? ORDER BY rowid DESC LIMIT 100').all(projectId).map(row=>JSON.parse(String(row.json)) as JobMeasurement);}
 private save(record:JobMeasurement){this.store.db.prepare('INSERT INTO job_measurements VALUES(?,?,?,?,?) ON CONFLICT(job_id,attempt) DO UPDATE SET json=excluded.json').run(record.id,record.projectId,record.jobId,record.attempt,JSON.stringify(record));}
 recover(){for(const row of this.store.db.prepare('SELECT json FROM job_measurements').all()){const record=JSON.parse(String(row.json)) as JobMeasurement;if(record.state==='MEASURING')this.save({...record,state:'INTERRUPTED',jobStatus:'INTERRUPTED',notes:[...record.notes,'App restart ended measurement; wall time stops at the last durable sample.']});}}
 begin(job:Job){
  const start=performance.now(),tree=new OwnedProcessTreeSampler(process.pid,2000);let previous=cpu(),closed=false,finishing=false;
  let record:JobMeasurement={id:randomUUID(),projectId:job.projectId,jobId:job.id,attempt:job.attempts,jobType:job.type,evidenceClass:this.store.project(job.projectId).evidenceClass,startedAt:now(),lastSampleAt:now(),finishedAt:null,state:'MEASURING',jobStatus:'RUNNING',wallTimeMs:0,samples:0,controllerPeakRssBytes:0,systemLowestAvailableBytes:freemem(),systemTotalBytes:totalmem(),systemPeakCpuPercent:null,sourceDurationUs:this.store.sources(job.projectId).reduce((n,s)=>n+s.durationUs,0),processTree:structuredClone(tree.measurement),scope:'CONTROLLER_RSS_AND_SHARED_SYSTEM_SAMPLES',notes:['This RSS field measures the Node controller only; separate processTree fields measure observed owned child processes on Windows.','CPU and available memory are shared system observations and can include unrelated applications.','One-second samples can miss shorter peaks. Job wall time includes local processing and external waits; it is separate from active owner time.']};
  const sample=()=>{if(closed)return;const current=cpu(),elapsed=current.total-previous.total,utilization=elapsed>0?Math.max(0,Math.min(100,100*(1-(current.idle-previous.idle)/elapsed))):null;previous=current;record={...record,lastSampleAt:now(),wallTimeMs:Math.round(performance.now()-start),samples:record.samples+1,controllerPeakRssBytes:Math.max(record.controllerPeakRssBytes,process.memoryUsage().rss),systemLowestAvailableBytes:Math.min(record.systemLowestAvailableBytes,freemem()),systemPeakCpuPercent:utilization===null?record.systemPeakCpuPercent:Math.max(record.systemPeakCpuPercent??0,utilization)};this.save(record);};
  const sampleTree=async()=>{if(closed||finishing)return;await tree.sample();if(!closed){record={...record,processTree:structuredClone(tree.measurement)};this.save(record);}};
  sample();void sampleTree().catch(()=>{});const timer=setInterval(()=>{try{sample();}catch{/* Diagnostics must not fail a media job. */}},1000),treeTimer=setInterval(()=>void sampleTree().catch(()=>{}),tree.measurement.samplingIntervalMs);timer.unref();treeTimer.unref();
  return {finish:async(status:string)=>{if(closed||finishing)return;finishing=true;clearInterval(timer);clearInterval(treeTimer);try{await tree.sample();sample();record={...record,processTree:structuredClone(tree.measurement),state:'FINISHED',jobStatus:status,finishedAt:now()};this.save(record);}finally{closed=true;}},record:()=>record};
 }
}
