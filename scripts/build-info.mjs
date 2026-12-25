import {createHash} from 'node:crypto';
import {readFile,readdir,writeFile} from 'node:fs/promises';
import {join,relative} from 'node:path';
const root=join(process.cwd(),'dist'),files=[];
async function visit(folder,scope,base,include=()=>true){for(const item of await readdir(folder,{withFileTypes:true})){const file=join(folder,item.name);if(item.isSymbolicLink())throw new Error('Build inventory refuses symbolic links.');if(item.isDirectory())await visit(file,scope,base,include);else if(item.isFile()&&file!==join(root,'build-info.json')&&include(item.name)){const bytes=await readFile(file);files.push({scope,path:relative(base,file).replaceAll('\\','/'),bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});}}}
await visit(root,'dist',root);
// Remotion bundles project TypeScript at runtime, including imported package helpers.
await visit(join(process.cwd(),'packages'),'workspace',process.cwd(),name=>/\.(ts|tsx|mjs|js)$/.test(name)&&!name.includes('.test.')&&!name.includes('smoke'));
files.sort((a,b)=>(a.scope+'/'+a.path).localeCompare(b.scope+'/'+b.path,'en'));
const hash=createHash('sha256').update(JSON.stringify(files)).digest('hex');
await writeFile(join(root,'build-info.json'),JSON.stringify({schemaVersion:'1.0',version:'0.1.0',builtAt:new Date().toISOString(),node:process.version,hash,files},null,2));
console.log(`Build 0.1.0+${hash.slice(0,12)} (${files.length} artifact files)`);
