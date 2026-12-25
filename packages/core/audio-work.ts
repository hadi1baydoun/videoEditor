import {randomUUID} from 'node:crypto';
import {dirname,basename,join,resolve} from 'node:path';
import {rm} from 'node:fs/promises';
import {Store,now} from './store.js';
import {contained} from './media.js';
import {AppError} from './contracts.js';

function migrate(store:Store){store.db.exec('CREATE TABLE IF NOT EXISTS audio_work_attempts(id TEXT PRIMARY KEY,folders_json TEXT NOT NULL,state TEXT NOT NULL,updated_at TEXT NOT NULL);');}
async function cleanupFolders(store:Store,folders:string[]){for(const folder of folders){const expected=resolve(store.root,'cache','audio');if(dirname(folder)!==expected||!/^[a-f0-9-]{36}$/.test(basename(folder)))throw new AppError('UNSAFE_AUDIO_CLEANUP','Audio cleanup requires its recorded owned directory.');try{const target=await contained(expected,folder);if(target!==folder)throw new AppError('UNSAFE_AUDIO_CLEANUP','Audio directory changed.');await rm(target,{recursive:true,force:false});}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}}}
/** Only directories explicitly registered by the local audio processor are retired. */
export function beginAudioWork(store:Store){migrate(store);const id=randomUUID(),folders:string[]=[];store.db.prepare('INSERT INTO audio_work_attempts VALUES(?,?,?,?)').run(id,'[]','RUNNING',now());return {onDirectory:(folder:string)=>{folders.push(folder);store.db.prepare('UPDATE audio_work_attempts SET folders_json=?,updated_at=? WHERE id=?').run(JSON.stringify(folders),now(),id);},cleanup:async()=>{let state='CLEANED';try{await cleanupFolders(store,folders);}catch{state='CLEANUP_REQUIRED';}store.db.prepare('UPDATE audio_work_attempts SET state=?,updated_at=? WHERE id=?').run(state,now(),id);}};}
export async function recoverAudioWork(store:Store){migrate(store);for(const row of store.db.prepare("SELECT * FROM audio_work_attempts WHERE state!='CLEANED'").all()){let state='CLEANED';try{const folders=JSON.parse(String(row.folders_json));if(!Array.isArray(folders)||folders.some(v=>typeof v!=='string'))throw new Error('Invalid journal');await cleanupFolders(store,folders);}catch{state='CLEANUP_REQUIRED';}store.db.prepare('UPDATE audio_work_attempts SET state=?,updated_at=? WHERE id=?').run(state,now(),String(row.id));}}
