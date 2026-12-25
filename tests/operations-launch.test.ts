import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:net';
import {mkdtemp,mkdir,writeFile,readFile,copyFile,rm} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {stripTypeScriptTypes} from 'node:module';
import {controllerIdentity} from '../packages/core/identity.js';

const exec=promisify(execFile),prefix='avf-operations-launch-',repository=resolve(import.meta.dirname,'..');
test('Windows launch starts from a closed port after connection refusal and stops only its isolated controller',{skip:process.platform!=='win32'},async()=>{
  const root=await mkdtemp(join(tmpdir(),prefix)),checkout=join(root,'Checkout With Spaces'),data=join(root,'Data With Spaces');let ownedPid:number|undefined;
  try{
    await mkdir(join(checkout,'scripts'),{recursive:true});await mkdir(join(checkout,'dist','packages','core'),{recursive:true});await mkdir(join(checkout,'dist','apps','server'),{recursive:true});await mkdir(data);
    await writeFile(join(checkout,'package.json'),'{"type":"module"}');await writeFile(join(checkout,'dist','packages','core','identity.js'),stripTypeScriptTypes(await readFile(join(repository,'packages','core','identity.ts'),'utf8')));
    for(const name of ['start.ps1','stop.ps1'])await copyFile(join(repository,'scripts',name),join(checkout,'scripts',name));
    await writeFile(join(checkout,'dist','apps','server','main.js'),`import {createServer} from 'node:http';
import {controllerIdentity} from '../../packages/core/identity.js';
const identity=controllerIdentity(process.env.AVF_DATA_DIR,process.cwd());
const server=createServer((req,res)=>{res.setHeader('Content-Type','application/json');
if(req.url==='/api/health')res.end(JSON.stringify({application:'AlgonneyVideoFactory',build:'TEST_FIXTURE',identity}));
else if(req.url==='/api/session'){res.setHeader('Set-Cookie','avf_session=TEST_FIXTURE; HttpOnly; SameSite=Strict; Path=/');res.end('{"csrfToken":"TEST_CSRF"}');}
else if(req.url==='/api/system/shutdown'&&req.method==='POST'&&req.headers['x-csrf-token']==='TEST_CSRF'&&req.headers.cookie?.includes('avf_session=TEST_FIXTURE'))res.end('{"status":"STOPPING"}',()=>server.close());
else{res.statusCode=403;res.end('{}');}});
server.listen(Number(process.env.AVF_PORT),'127.0.0.1');
setTimeout(()=>server.close(),45000).unref();
`);
    const reserve=createServer();await new Promise<void>(done=>reserve.listen(0,'127.0.0.1',done));const address=reserve.address();assert.ok(address&&typeof address==='object');const port=address.port;await new Promise<void>(done=>reserve.close(()=>done()));
    const env:NodeJS.ProcessEnv={};const allow=new Set(['path','pathext','systemroot','windir','temp','tmp','localappdata','appdata','userprofile']);for(const[key,value]of Object.entries(process.env))if(allow.has(key.toLowerCase()))env[key]=value;env.AVF_DATA_DIR=data;env.AVF_PORT=String(port);
    const shell=await exec('pwsh.exe',['-NoProfile','-NonInteractive','-Command','exit 0'],{windowsHide:true,timeout:15000}).then(()=>'pwsh.exe',()=>'powershell.exe');
    const script=async(name:string)=>exec(shell,['-NoProfile','-NonInteractive','-File',join(checkout,'scripts',name),...(name==='start.ps1'?['-NoBrowser']:[])],{cwd:checkout,env,windowsHide:true,timeout:30000});
    const started=await script('start.ps1');assert.match(started.stdout,/Running:/);assert.doesNotMatch(started.stdout,/Already running/);
    const instance=JSON.parse(await readFile(join(data,'instance.json'),'utf8'));ownedPid=instance.pid;assert.equal(instance.identity.fingerprint,controllerIdentity(data,checkout).fingerprint);
    const health=await(await fetch(`http://127.0.0.1:${port}/api/health`)).json() as {identity:{fingerprint:string}};assert.equal(health.identity.fingerprint,instance.identity.fingerprint);
    const stopped=await script('stop.ps1');assert.match(stopped.stdout,/Stopped gracefully/);ownedPid=undefined;
  }finally{
    // Only the PID created by this fixture's copied launcher can be stopped here.
    if(ownedPid){try{process.kill(ownedPid);}catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')throw error;}}
    assert.equal(dirname(resolve(root)),resolve(tmpdir()));assert.ok(basename(root).startsWith(prefix));await rm(root,{recursive:true,force:true});
  }
});
