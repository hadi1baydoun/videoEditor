import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {OwnedProcessTreeSampler,ProcessTreeIdentity} from '../packages/core/process-tree.js';

test('process tree uses parent and birth identity, excludes sampler and rejects PID reuse',()=>{
 const tree=new ProcessTreeIdentity(100),base=Date.now(),ticks=(time:number)=>String((BigInt(time)+62135596800000n)*10000n),row=(pid:number,parentPid:number,birth:number,memory=100,cpuTicks='0')=>({pid,parentPid,createdTicks:ticks(birth),workingSetBytes:String(memory),cpuTicks}),root=row(100,1,base-10000),child=row(101,100,base-5000,200),helper=row(102,100,base,900),helperChild=row(103,102,base,900),unrelated=row(999,1,base,900),impossible=row(104,101,base-8000,900);let sample=tree.accept([root,child,helper,helperChild,unrelated,impossible],102,base,1);assert.equal(sample.processCount,2);assert.equal(sample.workingSetBytes,300);assert.equal(sample.cpuPercent,null);
 sample=tree.accept([root,{...child,parentPid:777,cpuTicks:'10000000'},helper],102,base+1000,1);assert.equal(sample.retainedOrphans,1);assert.equal(sample.processCount,2);assert.ok(sample.cpuPercent!==null&&sample.cpuPercent>0);
 sample=tree.accept([root,row(101,888,base+1500,999),helper],102,base+2000,1);assert.equal(sample.excludedReusedPids,1);assert.equal(sample.workingSetBytes,100);assert.throws(()=>tree.accept([row(100,1,base+3000),helper],102,base+4000,1),/ROOT_IDENTITY_CHANGED/);
});
test('LOCAL_WINDOWS TEST_FIXTURE: actual child allocation appears in owned-tree working set; measurement helper is excluded',{timeout:30000,skip:process.platform!=='win32'},async()=>{
 const sampler=new OwnedProcessTreeSampler(process.pid,2000),before=await sampler.sample();assert.ok(before,JSON.stringify(sampler.measurement));
 const child=spawn(process.execPath,['-e',"const buffer=Buffer.alloc(128*1024*1024,7);process.stdout.write('READY\\n');const timer=setInterval(()=>{for(let i=0;i<buffer.length;i+=4096)buffer[i]^=1;},200);process.on('SIGTERM',()=>{clearInterval(timer);process.exit(0);});"],{shell:false,windowsHide:true,stdio:['ignore','pipe','ignore']});
 try{await Promise.race([once(child.stdout,'data'),delay(5000).then(()=>{throw new Error('Fixture child did not become ready');})]);const during=await sampler.sample();assert.ok(during,JSON.stringify(sampler.measurement));assert.ok(during.workingSetBytes>=before.workingSetBytes+64*1024*1024,JSON.stringify({before,during}));assert.ok(during.processCount>=before.processCount+1);assert.ok(during.processCount<=before.processCount+2,'PowerShell measurement helper must not appear in the owned result');assert.ok(sampler.measurement.observedPeakWorkingSetBytes!>=during.workingSetBytes);assert.equal(sampler.measurement.failedSamples,0);assert.equal(sampler.measurement.scope,'OWNED_PROCESS_TREE_SAMPLED_WORKING_SET_AND_CPU');process.stdout.write(JSON.stringify({evidenceClass:'TEST_FIXTURE',actualWindowsProcessTree:true,allocationBytes:128*1024*1024,before,during,measurement:sampler.measurement})+'\n');
 }finally{if(child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}}
});
