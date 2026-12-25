import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';

/** A build label identifies artifacts; it never authorizes provider or owner actions. */
export async function buildIdentity(){
 if(!import.meta.url.replaceAll('\\','/').includes('/dist/packages/core/'))return '0.1.0-source-development';
 try{
  const root=new URL('../../',import.meta.url),value=JSON.parse(await readFile(new URL('build-info.json',root),'utf8'));
  if(value.schemaVersion!=='1.0'||value.version!=='0.1.0'||!/^[a-f0-9]{64}$/.test(value.hash)||!Array.isArray(value.files)||!value.files.length||value.files.length>10000)throw new Error();
  if(createHash('sha256').update(JSON.stringify(value.files)).digest('hex')!==value.hash)throw new Error();
  for(const entry of value.files){if(!['dist','workspace'].includes(entry.scope)||typeof entry.path!=='string'||/[\\:#?%]/.test(entry.path)||entry.path.startsWith('/')||entry.path.split('/').some((part:string)=>!part||part==='.'||part==='..')||entry.scope==='workspace'&&!entry.path.startsWith('packages/')||!Number.isSafeInteger(entry.bytes)||!/^[a-f0-9]{64}$/.test(entry.sha256))throw new Error();const base=entry.scope==='dist'?root:new URL('../',root),bytes=await readFile(new URL(entry.path,base));if(bytes.length!==entry.bytes||createHash('sha256').update(bytes).digest('hex')!==entry.sha256)throw new Error();}
  return `0.1.0+${value.hash.slice(0,12)}`;
 }catch{return '0.1.0-build-unverified';}
}
