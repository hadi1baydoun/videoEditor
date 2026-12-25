import { join,resolve } from 'node:path';
import { homedir } from 'node:os';
import { createApp } from './app.js';
const dataRoot=resolve(process.env.AVF_DATA_DIR??join(process.env.LOCALAPPDATA??join(homedir(),'AppData','Local'),'AlgonneyVideoFactory'));
const port=Number(process.env.AVF_PORT??4317);if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('Invalid AVF_PORT');
// A shutdown request ends the process too, so background media work can never keep the data-folder lock.
let stop:(reason:string)=>void=()=>{};
const {app}=await createApp({dataRoot,port,onShutdown:reason=>stop(reason)});try{await app.listen({host:'127.0.0.1',port});}catch(error){await app.close();throw error;}console.log(`Algonney Video Factory: http://127.0.0.1:${port}`);
// Graceful shutdown with a bound: a stuck close (open event streams, a long media job) must never keep the port held.
let closing=false;async function close(reason:string){if(closing)return;closing=true;console.log(`Stopping (${reason})…`);const force=setTimeout(()=>{console.error('Shutdown exceeded 15 s; exiting so the port is released.');process.exit(1);},15_000);force.unref();try{await app.close();}finally{process.exit(0);}}
stop=reason=>void close(reason);
for(const signal of ['SIGINT','SIGTERM','SIGBREAK','SIGHUP'] as const)process.on(signal,()=>void close(signal));
// Development launcher watchdog (scripts/dev.mjs): exit when the launching process is gone (IDE stop, closed terminal).
const parent=Number(process.env.AVF_PARENT_PID);if(Number.isInteger(parent)&&parent>0){const timer=setInterval(()=>{try{process.kill(parent,0);}catch{void close('launcher exited');}},2000);timer.unref();}
