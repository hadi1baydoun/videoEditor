import type {FastifyInstance} from 'fastify';
import {spawn,type ChildProcess} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFile,writeFile,rename,mkdir,rm} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join,dirname} from 'node:path';
import {z} from 'zod';
import {Store} from '../../packages/core/store.js';
import {AppError} from '../../packages/core/contracts.js';
import {OPENCODE_CREDENTIAL_LABELS,parseCodexAuth,resolveNativeExecutable,runNativeStatus,scrubProviderEnvironment} from '../../packages/providers/status.js';
import {BUILTIN_PROVIDERS} from '../../packages/providers/registry.js';
import {setOpencodeProviderHeaders} from '../../packages/director/opencode.js';

/**
 * Settings › Providers: connect the owner's subscription AI tools (ADR-031).
 * Every sign-in belongs to the provider's own native tool — the app only shows the link
 * and code the tool prints, and never reads, stores or replays the tool's login files:
 *  - Codex (ChatGPT plan): `codex login --device-auth`, `codex login status`, `codex logout`.
 *  - OpenCode coding plans (Z.AI GLM and other *plan* providers): the plan key is pasted in
 *    Settings (no terminal window). The server writes it once into OpenCode's own credential file, exactly as
 *    `opencode auth login` does; the app keeps no copy, never logs it and never sends it back. Status is
 *    `opencode auth list`; Disconnect is `opencode auth logout`. Pay-per-use is refused.
 *  - API keys: Claude through the owner's own Anthropic API key, billed per use to the owner, saved
 *    into OpenCode the same way as a plan key. The Claude subscription sign-in is not offered (Anthropic terms).
 */
type LoginState='PENDING'|'SUCCEEDED'|'FAILED'|'CANCELLED'|'EXPIRED';
interface LoginSession {id:string;provider:'Codex';state:LoginState;url:string|null;code:string|null;message:string|null;startedAt:number;child:ChildProcess|null}
const sessions=new Map<string,LoginSession>(),LOGIN_TTL_MS=15*60_000;
const env=()=>scrubProviderEnvironment(process.env);
const plain=(s:string)=>s.replace(/\u001b\[[0-9;]*[A-Za-z]/g,'');
const isPlan=(id:string,name:string)=>/coding[-\s]?plan|[-\s]plan$|for[-\s]coding/i.test(`${id} ${name}`);

/** OpenCode's credential file (the path `opencode auth list` prints): $XDG_DATA_HOME/opencode/auth.json. */
const opencodeAuthFile=()=>join(process.env.XDG_DATA_HOME||join(homedir(),'.local','share'),'opencode','auth.json');
/** Saves one plan key the way `opencode auth login` does; every other saved credential is kept unchanged. */
async function saveOpencodeKey(providerId:string,key:string){
 const file=opencodeAuthFile();let current:Record<string,unknown>={};
 try{const raw=await readFile(file,'utf8');if(raw.trim())current=JSON.parse(raw) as Record<string,unknown>;}
 catch(error:any){if(error?.code!=='ENOENT')throw new AppError('OPENCODE_AUTH_UNREADABLE','OpenCode’s credential file could not be read, so it was left unchanged. In a terminal: opencode auth login',409);}
 if(!current||typeof current!=='object'||Array.isArray(current))throw new AppError('OPENCODE_AUTH_UNREADABLE','OpenCode’s credential file has an unexpected format, so it was left unchanged.',409);
 await mkdir(dirname(file),{recursive:true});const temp=`${file}.${randomUUID()}.tmp`;
 try{await writeFile(temp,JSON.stringify({...current,[providerId]:{type:'api',key}},null,2),{encoding:'utf8',mode:0o600});await rename(temp,file);}
 finally{await rm(temp,{force:true});}
}

/** Plan providers OpenCode knows (from the public models.dev registry), cached for an hour. */
let registry:{at:number;list:{id:string;name:string}[]}|null=null;
async function planProviders(){
 if(registry&&Date.now()-registry.at<3600_000)return registry.list;
 const fallback=[{id:'zai-coding-plan',name:'Z.AI Coding Plan'},{id:'zhipuai-coding-plan',name:'Zhipu AI Coding Plan'},{id:'kimi-for-coding',name:'Kimi For Coding'},{id:'minimax-coding-plan',name:'MiniMax Coding Plan'}];
 try{const response=await fetch('https://models.dev/api.json',{signal:AbortSignal.timeout(10_000)});const json=await response.json() as Record<string,{id?:string;name?:string}>;
  const list=Object.entries(json).map(([id,p])=>({id,name:p.name??id})).filter(p=>isPlan(p.id,p.name)).sort((a,b)=>a.name.localeCompare(b.name));
  registry={at:Date.now(),list:list.length?list:fallback};}catch{registry={at:Date.now(),list:fallback};}
 return registry.list;
}

async function codexStatus(){
 const exe=await resolveNativeExecutable('Codex',process.env);if(!exe)return {installed:false,state:'NOT_INSTALLED' as const,detail:'Install the Codex app (npm i -g @openai/codex), then connect here.'};
 const result=await runNativeStatus(exe,['login','status'],{cwd:process.cwd(),env:env()}),auth=parseCodexAuth(result);
 return {installed:true,state:auth==='SUBSCRIPTION'?'CONNECTED' as const:auth==='API_KEY'?'API_KEY' as const:auth==='LOGGED_OUT'?'SIGNED_OUT' as const:'UNKNOWN' as const,
  detail:auth==='API_KEY'?'Codex is signed in with an API key (pay-per-use). Sign out and connect with your ChatGPT plan instead.':plain(result.stdout||result.stderr||'').trim().split('\n')[0]?.slice(0,160)??null};
}
/** Owner provider options (not secret), e.g. the Anthropic workspace id an organization key needs: <data>/provider-options.json. */
const optionsFile=(store:Store)=>join(store.root,'provider-options.json');
async function readProviderOptions(store:Store):Promise<Record<string,{workspaceId?:string}>>{try{return JSON.parse(await readFile(optionsFile(store),'utf8'));}catch{return {};}}
async function applyProviderOptions(store:Store){const all=await readProviderOptions(store);for(const id of ['anthropic'])setOpencodeProviderHeaders(id,all[id]?.workspaceId?{'anthropic-workspace-id':all[id].workspaceId!}:null);return all;}
/** API-key providers the owner can connect: registry providers billed per use that run through OpenCode. */
const apiProviders=()=>BUILTIN_PROVIDERS.filter(p=>p.billing==='PAY_PER_USE'&&p.transport==='opencode'&&p.transportProviderId).map(p=>({id:p.transportProviderId!,provider:p.id,name:p.label,label:OPENCODE_CREDENTIAL_LABELS[p.transportProviderId!]??p.transportProviderId!}));

function startCodexLogin(exe:string):LoginSession{
 const session:LoginSession={id:randomUUID(),provider:'Codex',state:'PENDING',url:null,code:null,message:null,startedAt:Date.now(),child:null};
 const child=spawn(exe,['login','--device-auth'],{env:env(),windowsHide:true,stdio:['ignore','pipe','pipe']});session.child=child;
 let out='';const read=(chunk:Buffer)=>{out=(out+plain(chunk.toString('utf8'))).slice(-8000);
  session.url??=/(https:\/\/[^\s)]+)/.exec(out)?.[1]??null;
  session.code??=/\b([A-Z0-9]{4}-[A-Z0-9]{4,6})\b/.exec(out)?.[1]??null;};
 child.stdout?.on('data',read);child.stderr?.on('data',read);
 child.on('error',()=>{session.state='FAILED';session.message='Codex could not start.';});
 child.on('close',code=>{session.child=null;if(session.state!=='PENDING')return;session.state=code===0?'SUCCEEDED':'FAILED';if(code!==0)session.message=out.trim().split('\n').slice(-2).join(' ').slice(0,240)||'Codex sign-in did not finish.';});
 setTimeout(()=>{if(session.state==='PENDING'){session.state='EXPIRED';session.child?.kill();}},LOGIN_TTL_MS).unref();
 sessions.set(session.id,session);return session;
}
const view=(s:LoginSession)=>({id:s.id,provider:s.provider,state:s.state,url:s.url,code:s.code,message:s.message});

/** The Director sign-ins' state (Codex, OpenCode plans, OpenCode API keys) — also read by Settings → AI & Models. */
export async function providerConnections(store:Store){
  const [codex,plans]=await Promise.all([codexStatus(),planProviders()]);
  const opencode=await resolveNativeExecutable('GLM',process.env),listed=opencode?await runNativeStatus(opencode,['auth','list'],{cwd:process.cwd(),env:env()}):null;
  // Credential labels as OpenCode prints them ("● Z.AI Coding Plan  api", or "•" when not on a terminal); never the stored keys.
  const labels=listed?[...plain(`${listed.stdout}
${listed.stderr}`).matchAll(/^\s*[●•◆◉*]\s+(.+?)\s+(api|oauth|wellknown)\s*$/gm)].map(m=>({name:m[1].trim(),type:m[2]})):[];
  return {
   codex,
   // API-key credentials the app uses are listed under API keys, not as "pay-per-use, not used".
   opencode:{installed:!!opencode,linked:labels.filter(l=>!apiProviders().some(a=>a.label.toLowerCase()===l.name.toLowerCase())).map(l=>{const known=plans.find(p=>p.name.toLowerCase()===l.name.toLowerCase());return {id:known?.id??null,name:l.name,plan:isPlan(known?.id??'',l.name),type:l.type};}),plans},
   api:await (async()=>{const options=await readProviderOptions(store);return apiProviders().map(a=>({id:a.id,provider:a.provider,name:a.name,linked:labels.some(l=>l.name.toLowerCase()===a.label.toLowerCase()),workspaceId:options[a.id]?.workspaceId??null}));})(),
   login:[...sessions.values()].filter(s=>s.state==='PENDING').map(view),
  };
}
export {saveOpencodeKey,codexStatus,planProviders,readProviderOptions};
export function registerProviderConnect(app:FastifyInstance,store:Store,changed:()=>void){
 void applyProviderOptions(store);
 app.get('/api/providers/connections',async()=>providerConnections(store));
 app.post('/api/providers/codex/login',async()=>{
  const exe=await resolveNativeExecutable('Codex',process.env);if(!exe)throw new AppError('CODEX_NOT_INSTALLED','Install the Codex app first (npm i -g @openai/codex).',409);
  for(const s of sessions.values())if(s.state==='PENDING'){s.state='CANCELLED';s.child?.kill();}
  const session=startCodexLogin(exe);store.audit('PROVIDER_LOGIN_STARTED',{provider:'Codex',method:'DEVICE_CODE'});
  for(let i=0;i<40&&!(session.url&&session.code)&&session.state==='PENDING';i++)await new Promise(r=>setTimeout(r,250));
  return view(session);
 });
 app.get<{Params:{id:string}}>('/api/providers/login/:id',async req=>{const s=sessions.get(z.string().uuid().parse(req.params.id));if(!s)throw new AppError('LOGIN_UNKNOWN','This sign-in is no longer active.',404);if(s.state==='SUCCEEDED'){store.audit('PROVIDER_LOGIN_SUCCEEDED',{provider:s.provider});changed();}return view(s);});
 app.post<{Params:{id:string}}>('/api/providers/login/:id/cancel',async req=>{const s=sessions.get(z.string().uuid().parse(req.params.id));if(s&&s.state==='PENDING'){s.state='CANCELLED';s.child?.kill();}return {ok:true};});
 app.post('/api/providers/codex/logout',async()=>{
  const exe=await resolveNativeExecutable('Codex',process.env);if(!exe)throw new AppError('CODEX_NOT_INSTALLED','Codex is not installed.',409);
  await runNativeStatus(exe,['logout'],{cwd:process.cwd(),env:env()});store.audit('PROVIDER_LOGOUT',{provider:'Codex'});changed();return {ok:true};
 });
 /** Saves the plan key pasted in Settings into OpenCode; the key is never stored, logged or returned. */
 app.post('/api/providers/opencode/key',async req=>{
  const body=z.object({providerId:z.string().regex(/^[a-z0-9][a-z0-9._-]{1,63}$/),key:z.string().max(1000)}).strict().parse(req.body);
  const api=apiProviders().find(p=>p.id===body.providerId),plan=api?{id:api.id,name:api.name}:(await planProviders()).find(p=>p.id===body.providerId);
  if(!plan)throw new AppError('PROVIDER_NOT_A_PLAN','Only coding plans and the listed API-key providers can be connected here.',400);
  // Pasting often brings spaces, line breaks or quotes along; the key itself never contains them.
  const key=body.key.trim().replace(/^["']|["']$/g,'');
  if(key.length<16||/\s/.test(key))throw new AppError('PLAN_KEY_INVALID','That does not look like a complete plan key. Copy the whole key again and paste it.',400);
  const exe=await resolveNativeExecutable('GLM',process.env);if(!exe)throw new AppError('OPENCODE_NOT_INSTALLED','Install OpenCode first (npm i -g opencode-ai).',409);
  await saveOpencodeKey(plan.id,key);
  store.audit(api?'PROVIDER_API_KEY_SAVED':'PROVIDER_PLAN_KEY_SAVED',{provider:'OpenCode',providerId:plan.id,billing:api?'PAY_PER_USE':'SUBSCRIPTION'});changed();
  return {ok:true,provider:plan};
 });
 /** Anthropic workspace id for an organization-wide key (empty clears it). Applied to every following request. */
 app.post('/api/providers/opencode/options',async req=>{
  const body=z.object({providerId:z.literal('anthropic'),workspaceId:z.string().trim().max(120).regex(/^(?:[A-Za-z0-9_-]{4,120})?$/,'A workspace ID has only letters, numbers, - and _ (for example wrkspc_…).')}).strict().parse(req.body);
  const all=await readProviderOptions(store);all[body.providerId]={...all[body.providerId],workspaceId:body.workspaceId||undefined};
  await writeFile(optionsFile(store),JSON.stringify(all,null,2),'utf8');await applyProviderOptions(store);
  store.audit('PROVIDER_OPTIONS_SAVED',{providerId:body.providerId,workspaceId:body.workspaceId||null});changed();return {ok:true};
 });
 app.post('/api/providers/opencode/unlink',async req=>{
  const body=z.object({providerId:z.string().regex(/^[a-z0-9][a-z0-9._-]{1,63}$/)}).strict().parse(req.body);
  const exe=await resolveNativeExecutable('GLM',process.env);if(!exe)throw new AppError('OPENCODE_NOT_INSTALLED','OpenCode is not installed.',409);
  const out=await runNativeStatus(exe,['auth','logout',body.providerId],{cwd:process.cwd(),env:env()});if(out.failure||out.exitCode!==0)throw new AppError('OPENCODE_LOGOUT_FAILED',`OpenCode could not disconnect ${body.providerId}. In a terminal: opencode auth logout`,409);
  store.audit('PROVIDER_PLAN_UNLINKED',{provider:'OpenCode',providerId:body.providerId});changed();return {ok:true};
 });
}
