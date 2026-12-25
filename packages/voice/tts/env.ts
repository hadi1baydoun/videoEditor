import {readFileSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parseEnv} from 'node:util';
import {AppError} from '../../core/contracts.js';

/** Owner-managed local secret loading: process.env first, then the project .env (BOM/UTF-16 tolerant).
 * The value is returned only to the requesting service client; never logged or sent to the browser. */
export async function loadLocalSecret(name:string,projectRoot:string):Promise<string|null>{
  if(process.env[name]?.trim())return process.env[name].trim();
  let found:string|null=null;
  try{found=secretFromEnvFile(await readFile(join(projectRoot,'.env')),name);}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  return found??(fallback?await fallback.load(name):null);
}
/** Round 8 cleanup: keys saved (encrypted) in Settings → AI & Models are read here too, after the environment and .env. */
let fallback:{present:(name:string)=>boolean;load:(name:string)=>Promise<string|null>}|null=null;
export const setSecretFallback=(f:typeof fallback)=>{fallback=f;};
/** Synchronous presence check for readiness/planning decisions; never returns the secret value. */
export function localSecretPresent(name:string,projectRoot:string):boolean{
  if(process.env[name]?.trim())return true;
  try{if(secretFromEnvFile(readFileSync(join(projectRoot,'.env')),name))return true;}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  return !!fallback?.present(name);
}
function secretFromEnvFile(contents:Buffer,name:string):string|null{
  if(contents.length>64*1024)throw new AppError('ENV_CONFIG_TOO_LARGE','The local environment file is too large.');
  const text=contents[0]===0xFF&&contents[1]===0xFE?contents.subarray(2).toString('utf16le')
    :contents[0]===0xFE&&contents[1]===0xFF?Buffer.from(contents.subarray(2)).swap16().toString('utf16le')
    :contents.toString('utf8').replace(/^﻿/,'');
  return parseEnv(text)[name]?.trim()||null;
}
