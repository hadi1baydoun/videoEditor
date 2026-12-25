import {appendFile,mkdir,rename,stat,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import {safePath} from './snapshot.js';

const recordSchema=z.object({kind:z.enum(['BACKUP_READY','BACKUP_FAILED','RECOVERY_READY','RECOVERY_FAILED','CACHE_CLEANUP_COMPLETE','CACHE_CLEANUP_FAILED','RESOURCE_POLICY_CHANGED','JOB_STOPPED','SUPPORT_BUNDLE_CREATED']),createdAt:z.string().datetime(),projectId:z.string().uuid().optional(),jobId:z.string().uuid().optional(),code:z.enum(['CANCELLED','PROCESS_INTERRUPTED','DISK_RESERVE_REQUIRED','MEMORY_RESERVE_REQUIRED','MEDIA_FAILED','PROCESS_TIMEOUT','LOCAL_OPERATION_FAILED','REDACTED_ERROR']).optional()}).strict();
export type DiagnosticRecord=z.infer<typeof recordSchema>;
/** Structured allowlist log, 1 MiB per file, four previous files. No raw messages. */
export class OperationsLog {
  private pending:Promise<void>=Promise.resolve();
  constructor(private root:string,private maxBytes=1024*1024){}
  write(value:DiagnosticRecord){
    const record=recordSchema.parse(value);const run=async()=>{
      const directory=await safePath(this.root,'logs');await mkdir(directory,{recursive:true});
      const current=await safePath(this.root,join('logs','operations.ndjson')),line=JSON.stringify(record)+'\n';
      let bytes=0;try{bytes=(await stat(current)).size;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
      if(bytes+Buffer.byteLength(line)>this.maxBytes){
        const oldest=await safePath(this.root,join('logs','operations.4.ndjson'));try{await unlink(oldest);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
        for(let index=3;index>=0;index--){const source=await safePath(this.root,join('logs',index===0?'operations.ndjson':`operations.${index}.ndjson`)),target=await safePath(this.root,join('logs',`operations.${index+1}.ndjson`));try{await rename(source,target);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}}
      }
      await appendFile(current,line,{encoding:'utf8'});
    };
    const next=this.pending.then(run);this.pending=next.catch(()=>{});return next;
  }
  async close(){await this.pending;}
}
