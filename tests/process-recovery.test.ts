import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,type ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {randomUUID,createHash} from 'node:crypto';

test('TEST_FIXTURE: real controller crash during render resumes lease and preserves prior output',{timeout:180000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-process-recovery-'));const portProbe=createServer();portProbe.listen(0,'127.0.0.1');await once(portProbe,'listening');const port=(portProbe.address() as {port:number}).port;await new Promise<void>(resolve=>portProbe.close(()=>resolve()));
 const base=`http://127.0.0.1:${port}`;let child:ChildProcess|null=null,cookie='',csrf='',logs='';
 const start=()=>{child=spawn(process.execPath,['--import','tsx','apps/server/main.ts'],{cwd:process.cwd(),env:{...process.env,AVF_DATA_DIR:root,AVF_PORT:String(port)},windowsHide:true,stdio:['ignore','pipe','pipe']});child.stdout?.on('data',data=>{logs=(logs+data.toString()).slice(-4000);});child.stderr?.on('data',data=>{logs=(logs+data.toString()).slice(-4000);});};
 const waitFor=async<T>(check:()=>Promise<T|false>,timeout=45000)=>{const until=Date.now()+timeout;while(Date.now()<until){const value=await check();if(value!==false)return value;await new Promise(resolve=>setTimeout(resolve,50));}throw new Error(`Controller condition timed out. ${logs}`);};
 const ready=async()=>{await waitFor(async()=>{try{return(await fetch(base+'/api/health')).ok;}catch{return false;}});const response=await fetch(base+'/api/session');cookie=response.headers.get('set-cookie')!.split(';')[0];csrf=(await response.json()).csrfToken;};
 const request=async(path:string,body?:unknown)=>{const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{cookie,'x-csrf-token':csrf,'content-type':'application/json',origin:base},body:body===undefined?undefined:JSON.stringify(body)});const value=await response.json();assert.equal(response.ok,true,JSON.stringify(value));return value;};
 const crash=async()=>{if(!child||child.exitCode!==null)return;const owned=child;const exited=once(owned,'exit');if(process.platform==='win32'){const killer=spawn('taskkill.exe',['/PID',String(owned.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});await once(killer,'exit');}else owned.kill('SIGKILL');await exited;child=null;};
 try{
  start();await ready();const {project,job:fixtureJob}=await request('/api/fixtures',{});
  const detail=()=>request(`/api/projects/${project.id}`);
  await waitFor(async()=>{const current=await detail();const state=current.jobs.find((j:{id:string})=>j.id===fixtureJob.id).status;if(state==='FAILED')throw new Error('Fixture import failed.');return state==='SUCCEEDED';});
  const planAndRender=async()=>{const version=await request(`/api/projects/${project.id}/fixture-plan`,{});const state=await request(`/api/projects/${project.id}/approvals`);await request(`/api/projects/${project.id}/approvals`,{versionId:version.id,planHash:version.hash,expectedLatestVersionId:version.id,expectedRevision:state.revision,requestId:randomUUID(),scope:'PLAN',action:'APPROVE_EXACT_PLAN'});const {job}=await request(`/api/projects/${project.id}/render`,{versionId:version.id});return {version,job};};
  const first=await planAndRender();await waitFor(async()=>{const state=(await detail()).jobs.find((j:{id:string})=>j.id===first.job.id).status;if(state==='FAILED')throw new Error('Initial render failed.');return state==='SUCCEEDED';},90000);
  const firstVersion=(await detail()).versions.find((v:{id:string})=>v.id===first.version.id);const bytes=Buffer.from(await(await fetch(base+`/api/assets/${firstVersion.previewId}`,{headers:{cookie}})).arrayBuffer());const digest=createHash('sha256').update(bytes).digest('hex');
  const second=await planAndRender();await waitFor(async()=>{const job=(await detail()).jobs.find((j:{id:string})=>j.id===second.job.id);return job.status==='RUNNING'&&job.stage.includes('Rendering');});await crash();
  start();await ready();let state=await detail();const recovered=state.jobs.find((j:{id:string})=>j.id===second.job.id);assert.equal(recovered.status,'PAUSED');assert.equal(recovered.error,'PROCESS_INTERRUPTED');assert.equal(state.versions.find((v:{id:string})=>v.id===first.version.id).previewId,firstVersion.previewId);
  const preserved=Buffer.from(await(await fetch(base+`/api/assets/${firstVersion.previewId}`,{headers:{cookie}})).arrayBuffer());assert.equal(createHash('sha256').update(preserved).digest('hex'),digest);
  await request(`/api/jobs/${second.job.id}/resume`,{});await waitFor(async()=>{state=await detail();const job=state.jobs.find((j:{id:string})=>j.id===second.job.id);if(job.status==='FAILED')throw new Error(JSON.stringify(job));return job.status==='SUCCEEDED';},90000);
  assert.equal(state.jobs.find((j:{id:string})=>j.id===second.job.id).attempts,2);assert.equal(state.versions.length,2);assert.ok(state.versions[0].previewId);
  await request('/api/system/shutdown',{});await once(child!,'exit');child=null;
 }finally{await crash();await rm(root,{recursive:true,force:true});}
});
