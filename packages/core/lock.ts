import { mkdir,open,readFile,rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppError } from './contracts.js';
export async function lockController(root:string){
 await mkdir(root,{recursive:true});const path=join(root,'controller.lock');const nonce=randomUUID();
 for(let attempt=0;attempt<2;attempt++){
  try{const file=await open(path,'wx');await file.writeFile(JSON.stringify({pid:process.pid,nonce,createdAt:new Date().toISOString()}));await file.close();return async()=>{const current=JSON.parse(await readFile(path,'utf8'));if(current.nonce===nonce)await rm(path);};}
  catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;let pid:number;try{pid=JSON.parse(await readFile(path,'utf8')).pid;if(!Number.isInteger(pid)||pid<1)throw new Error();}catch{throw new AppError('CONTROLLER_LOCK_INVALID','The application ownership record is invalid. Inspect diagnostics before recovery.',503);}let alive=true;try{process.kill(pid,0);}catch(error){if((error as NodeJS.ErrnoException).code==='ESRCH')alive=false;}if(alive)throw new AppError('CONTROLLER_ALREADY_RUNNING','Another controller owns this data folder.',409);await rm(path);
  }
 }
 throw new AppError('CONTROLLER_LOCK_FAILED','Could not acquire application ownership.',503);
}
