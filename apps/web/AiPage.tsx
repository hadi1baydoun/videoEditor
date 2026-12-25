import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import TtsSettings from './TtsSettings';
import WorkspacePolicySettings from './WorkspacePolicySettings';
type Request=<T>(path:string,init?:RequestInit)=>Promise<T>;
type Role='DIRECTOR'|'VIDEO'|'IMAGE'|'AVATAR'|'VOICE'|'UPSCALE'|'STOCK';
type State='READY'|'KEY_PROBLEM'|'NO_CREDIT'|'CANT_REACH'|'CHECKING';
interface Method {id:string;kind:'API_KEY'|'SIGN_IN'|'PLAN_KEY'|'DIRECTOR_KEY'|'LOCAL';billing:'SUBSCRIPTION'|'PAY_PER_USE'|'FREE';label:string;roles:Role[];connected:boolean;state:State|null;detail:string|null;checkedAt:string|null;
 installed:boolean;installHint:string|null;key:{labels:string[];hint:string|null}|null;saved:{last4:string;savedAt:string}|null;adapterId:string|null;directorId:string|null;transportId:string|null;workspaceId?:string|null;
 models:Array<{id:string;label:string;role:Role;price:string;available:boolean;reason:string|null;edit?:PriceEdit|null}>;links:{terms:string|null;docs:string|null;keys:string|null}}
interface Entry {id:string;name:string;group:string;roles:Role[];methods:Method[]}
interface Login {id:string;provider:string;state:'PENDING'|'SUCCEEDED'|'FAILED'|'CANCELLED'|'EXPIRED';url:string|null;code:string|null;message:string|null}
interface Page {groups:string[];entries:Entry[];director:{value:{providerId:string;model:string|null}|null;reviewer:{providerId:string;model:string|null}|null;options:Array<{providerId:string;label:string;models:string[]}>};
 jobs:Array<{role:Role;value:string|null;options:Array<{id:string;label:string;price:string}>}>;budget:{monthlyUsd:number;perFilmUsd:number};spentThisMonthUsd:number}
const CHIP:Record<Role,string>={DIRECTOR:'Director',VIDEO:'Video',IMAGE:'Image',AVATAR:'Presenter',VOICE:'Voice',STOCK:'Stock',UPSCALE:'Upscale'};
const STATE:Record<State,string>={READY:'Ready',KEY_PROBLEM:'Key problem',NO_CREDIT:'No credit',CANT_REACH:'Can’t reach',CHECKING:'Checking…'};
const JOB:Record<string,[string,string]>={VIDEO:['Video','cinema shots'],IMAGE:['Image','images and first frames'],AVATAR:['Presenter','a person explaining'],VOICE:['Voice','narration'],UPSCALE:['Upscale','sharper, larger clips']};
const ago=(iso:string|null)=>{if(!iso)return '';const m=Math.max(0,Math.round((Date.now()-Date.parse(iso))/60000));return m<1?'checked just now':m<60?`checked ${m} min ago`:m<1440?`checked ${Math.round(m/60)} h ago`:`checked ${Math.round(m/1440)} d ago`;};
const money=(n:number)=>`$${n.toFixed(2)}`;
/** Plain words for a value that is clearly not a key (also checked on the server). */
function notAKey(v:string):string|null{
 const t=v.trim();if(!t)return null;
 if(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t))return 'This looks like an ID, not a key.';
 if(/^(wrkspc|org|proj|user|acct|workspace|account)[-_]/i.test(t))return 'This looks like a workspace or account ID, not a key.';
 if(/@/.test(t))return 'This looks like an e-mail address, not a key.';
 if(/^https?:\/\//i.test(t))return 'This is a web address, not a key.';
 if(/\s/.test(t))return 'A key has no spaces — copy only the key.';
 if(t.length<16)return 'This is too short to be a key.';
 return null;
}
const worst=(ms:Method[])=>{const order:State[]=['KEY_PROBLEM','NO_CREDIT','CANT_REACH','CHECKING','READY'];return order.find(s=>ms.some(m=>m.state===s))??null;};

/**
 * Settings → AI & Models (settings cleanup): one page, four sections — Connected, + Add a provider, Who does each job,
 * Budget & spending — plus Advanced. Everything comes from the registries; one row / drawer component everywhere.
 */
export default function AiPage({request,projects,onChanged}:{request:Request;projects:Array<{id:string;title:string|null}>;onChanged:()=>void}){
 const [page,setPage]=useState<Page|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(''),[adding,setAdding]=useState(false),[spending,setSpending]=useState(false);
 const load=useCallback(async()=>{try{setPage(await request<Page>('/api/ai-page'));}catch(e){setError(e instanceof Error?e.message:'Could not read your AI providers.');}},[request]);
 useEffect(()=>{void load();},[load]);
 // While a first check runs, the page refreshes by itself.
 useEffect(()=>{if(!page?.entries.some(e=>e.methods.some(m=>m.state==='CHECKING')))return;const t=window.setTimeout(()=>void load(),5000);return()=>window.clearTimeout(t);},[page,load]);
 const act=async(name:string,work:()=>Promise<unknown>,done?:string)=>{setBusy(name);setError('');setNotice('');try{await work();await load();onChanged();if(done)setNotice(done);return true;}catch(e){setError(e instanceof Error?e.message:'That did not work.');return false;}finally{setBusy('');}};
 if(!page)return <section className="surface"><h2>AI & Models</h2><p className="field-hint">{error||'Reading your AI providers…'}</p></section>;
 const connected=page.entries.filter(e=>e.methods.some(m=>m.connected));
 const check=(m:Method)=>m.kind==='API_KEY'?request(`/api/ai-models/${m.adapterId}/check`,{method:'POST',body:'{}'}):m.directorId?request('/api/native/live-proof',{method:'POST',body:JSON.stringify({provider:m.directorId})}):Promise.resolve();
 const remove=(m:Method)=>m.kind==='API_KEY'?request(`/api/ai-models/${m.adapterId}/remove`,{method:'POST',body:'{}'}):m.kind==='SIGN_IN'?request('/api/providers/codex/logout',{method:'POST',body:'{}'}):m.transportId?request('/api/providers/opencode/unlink',{method:'POST',body:JSON.stringify({providerId:m.transportId})}):Promise.resolve();
 return <div className="ai-page">
  {error&&<p className="error-text" role="alert">{error}</p>}{notice&&<p className="ed-note" role="status">{notice}</p>}
  <section className="surface" aria-labelledby="ai-connected"><div className="section-heading"><h2 id="ai-connected">Connected</h2><button className="button button-primary" onClick={()=>setAdding(a=>!a)}>{adding?'Close':'+ Add a provider'}</button></div>
   {!connected.length&&<p className="field-hint">Nothing is connected yet. Press <b>+ Add a provider</b>.</p>}
   <div className="ai-rows">{connected.map(e=>{const ms=e.methods.filter(m=>m.connected),st=worst(ms),last=ms.map(m=>m.checkedAt).filter(Boolean).sort().pop()??null;
    return <ProviderRow key={e.id} entry={e} methods={ms} state={st} extra={ago(last)} busy={busy===e.id} request={request} reload={load} onError={setError}
     actions={<>{ms.some(m=>m.kind!=='LOCAL')&&<button className="button button-secondary button-small" disabled={!!busy} onClick={()=>void act(e.id,()=>Promise.all(ms.map(check)),`${e.name} checked.`)}>Check</button>}
      {ms.some(m=>m.kind!=='LOCAL')&&<button className="text-button" disabled={!!busy} onClick={()=>{if(window.confirm(`Remove ${e.name}? Its keys and sign-ins are removed from this app.`))void act(e.id,()=>Promise.all(ms.filter(m=>m.kind!=='LOCAL').map(remove)),`${e.name} removed.`);}}>Remove</button>}</>}/>;})}</div>
  </section>
  {adding&&<AddProvider page={page} request={request} reload={load} onDone={text=>{setNotice(text);onChanged();}} onError={setError}/>}
  <Jobs page={page} request={request} onSaved={async p=>{setPage(p);onChanged();}} onError={setError}/>
  <section className="surface" aria-labelledby="ai-budget"><h2 id="ai-budget">Budget & spending</h2>
   <Budget page={page} request={request} onSaved={()=>void load()} onError={setError} onView={()=>setSpending(s=>!s)}/>
   {spending&&<Spending request={request} onClose={()=>setSpending(false)}/>}
  </section>
  <details className="settings-advanced"><summary>Advanced</summary><Advanced page={page} projects={projects} request={request} onSaved={p=>{if(p)setPage(p);onChanged();}} onError={setError}/></details>
  <p className="field-hint ai-terms">AI-generated parts are labelled automatically, following each provider's terms.</p>
 </div>;
}

/** The one row + drawer used everywhere: name, status dot, what it powers, and a closed drawer with its models, prices and terms. */
function ProviderRow({entry,methods,state,extra,actions,busy,request,reload,onError}:{entry:Entry;methods:Method[];state:State|null;extra:string;actions:React.ReactNode;busy:boolean;request:Request;reload:()=>Promise<void>;onError:(t:string)=>void}){
 const [open,setOpen]=useState(false),roles=[...new Set(methods.flatMap(m=>m.roles))],billing=[...new Set(methods.map(m=>m.label))];
 const others=entry.methods.filter(m=>!m.connected&&m.kind!=='LOCAL');
 return <div className="ai-row">
  <div className="ai-row-main">
   <button className="ai-row-name" aria-expanded={open} onClick={()=>setOpen(o=>!o)}><span className={`ai-dot ai-dot-${(state??'none').toLowerCase()}`} aria-hidden/><b>{entry.name}</b></button>
   <span className="ai-row-state">{state?STATE[state]:''}</span>
   <span className="ai-chips">{roles.map(r=><i key={r}>{CHIP[r]}</i>)}{billing.map(b=><i key={b} className="ai-chip-quiet">{b}</i>)}</span>
   <span className="ai-row-when">{extra}</span>
   <span className="ai-row-actions">{actions}</span>
  </div>
  {methods.filter(m=>m.state&&m.state!=='READY'&&m.state!=='CHECKING'&&m.detail).map(m=><p key={m.id} className="field-hint ai-row-detail">{m.detail}</p>)}
  {open&&<div className="ai-drawer">
   {methods.map(m=><div key={m.id} className="ai-method"><p className="chat-small"><b>{m.label}</b> · {m.roles.map(r=>CHIP[r]).join(' · ')}{m.saved?` · key ••••${m.saved.last4}`:''}{m.links.terms&&<> · <a href={m.links.terms} target="_blank" rel="noreferrer">Terms</a></>}</p>
    {m.kind==='DIRECTOR_KEY'&&m.workspaceId!==undefined&&<WorkspaceId method={m} request={request} reload={reload} onError={onError}/>}
    <Models method={m} request={request} reload={reload}/></div>)}
   {others.length>0&&<div className="ai-method"><p className="chat-small">Other ways to connect {entry.name}:</p>{others.map(m=><Connect key={m.id} method={m} name={entry.name} request={request} reload={reload} onDone={()=>{}} onError={onError}/>)}</div>}
  </div>}
  {busy&&<p className="field-hint"><span className="simple-spinner" aria-hidden/> Working…</p>}
 </div>;
}
interface PriceEdit {adapter:string;model:string;unit:string;usd:number|null;perResolution:boolean;owner:boolean;measured?:boolean;missing:boolean}
const UNIT_WORD:Record<string,string>={PER_SECOND:'per second',PER_IMAGE:'per image',PER_MINUTE:'per minute',PER_1K_CHARS:'per 1,000 characters',PER_REQUEST:'per request'};
/** Every paid model's price can be typed right in its row — needed when a provider lists none. */
function Models({method,request,reload}:{method:Method;request:Request;reload:()=>void}){
 const list=method.models,missing=list.filter(m=>m.edit?.missing).length;if(!list.length)return null;
 return <details className="ai-models" open={missing>0&&list.length<=12}><summary>{list.length} model{list.length===1?'':'s'} and prices{missing?` · ${missing} without a price`:''}</summary>
  <ul>{list.map(m=><ModelRow key={m.id} m={m} request={request} reload={reload}/>)}</ul></details>;
}
function ModelRow({m,request,reload}:{m:Method['models'][number];request:Request;reload:()=>void}){
 const [open,setOpen]=useState(false),[v,setV]=useState(''),[busy,setBusy]=useState(false),[err,setErr]=useState(''),e=m.edit,usd=Number(v.replace(',','.'));
 const save=async()=>{if(!e||!(usd>=0)||v.trim()==='')return;setBusy(true);setErr('');try{await request('/api/ai-models/prices',{method:'POST',body:JSON.stringify({adapter:e.adapter,model:e.model,resolution:'*',unit:e.unit,usd})});setOpen(false);setV('');reload();}catch(x){setErr(x instanceof Error?x.message:'Not saved.');}finally{setBusy(false);}};
 return <li className={m.available?'':'ai-off'}><span>{m.label}<small>{CHIP[m.role]}{m.reason?` · ${m.reason}`:''}{e?.owner?' · your price':e?.measured?' · measured from a real charge':''}</small></span>
  <span className="ai-price-cell"><b className={e?.missing&&!/estimate/.test(m.price)?'ai-price-missing':''}>{m.price}</b>
   {e&&!open&&<button type="button" className={e.missing?'button button-secondary button-small':'text-button'} onClick={()=>{setOpen(true);setV(e.usd!=null?String(e.usd):'');}}>{e.missing?'Set price':'Edit price'}</button>}</span>
  {e&&open&&<div className="ai-price-edit"><label>$ {UNIT_WORD[e.unit]??e.unit}{e.perResolution?' (replaces the per-size prices with one price)':''}<input inputMode="decimal" autoFocus placeholder="e.g. 0.0336" value={v} onChange={x=>setV(x.target.value)} onKeyDown={x=>{if(x.key==='Enter')void save();if(x.key==='Escape')setOpen(false);}}/></label>
   <button type="button" className="button button-primary button-small" disabled={busy||v.trim()===''||!(usd>=0)} onClick={()=>void save()}>{busy?'Saving…':'Save'}</button><button type="button" className="text-button" onClick={()=>setOpen(false)}>Cancel</button>{err&&<span className="error-text">{err}</span>}</div>}
 </li>;
}
/** Only for an organization-wide key: the workspace ID is NOT a key, so it has its own clearly named field. */
function WorkspaceId({method,request,reload,onError}:{method:Method;request:Request;reload:()=>Promise<void>;onError:(t:string)=>void}){
 const [v,setV]=useState(''),[open,setOpen]=useState(false);
 if(!open)return <p className="chat-small">{method.workspaceId?`Workspace ID set (${method.workspaceId.slice(0,10)}…). `:''}<button className="ed-link" onClick={()=>setOpen(true)}>{method.workspaceId?'Change workspace ID':'Organization key? Add its workspace ID'}</button></p>;
 return <form className="ai-key-form" onSubmit={e=>{e.preventDefault();void request('/api/providers/opencode/options',{method:'POST',body:JSON.stringify({providerId:method.transportId,workspaceId:v.trim()})}).then(()=>{setOpen(false);setV('');return reload();}).catch(x=>onError(x instanceof Error?x.message:'Not saved.'));}}>
  <label>Workspace ID — not a key; only for a key made for the whole organization<input value={v} onChange={e=>setV(e.target.value)} placeholder="wrkspc_…" autoComplete="off" spellCheck={false}/></label>
  <div className="chat-actions"><button className="button button-secondary button-small" type="submit">Save</button><button className="text-button" type="button" onClick={()=>setOpen(false)}>Cancel</button></div></form>;
}

/** "+ Add a provider": a searchable list grouped by what each provider does; one entry per company. */
function AddProvider({page,request,reload,onDone,onError}:{page:Page;request:Request;reload:()=>Promise<void>;onDone:(t:string)=>void;onError:(t:string)=>void}){
 const [q,setQ]=useState(''),[open,setOpen]=useState<string|null>(null);
 const list=useMemo(()=>page.entries.filter(e=>e.methods.some(m=>!m.connected)).filter(e=>{const t=q.trim().toLowerCase();return !t||`${e.name} ${e.group} ${e.roles.map(r=>CHIP[r]).join(' ')}`.toLowerCase().includes(t);}),[page,q]);
 return <section className="surface ai-add" aria-labelledby="ai-add"><h2 id="ai-add">Add a provider</h2>
  <input className="ai-search" type="search" placeholder="Search providers…" value={q} onChange={e=>setQ(e.target.value)} aria-label="Search providers"/>
  {page.groups.map(g=>{const items=list.filter(e=>e.group===g);return items.length?<div key={g} className="ai-add-group"><h3>{g}</h3>
   {items.map(e=><div key={e.id} className="ai-row"><div className="ai-row-main"><button className="ai-row-name" aria-expanded={open===e.id} onClick={()=>setOpen(o=>o===e.id?null:e.id)}><b>{e.name}</b></button>
     <span className="ai-chips">{e.roles.map(r=><i key={r}>{CHIP[r]}</i>)}{[...new Set(e.methods.map(m=>m.label))].map(b=><i key={b} className="ai-chip-quiet">{b}</i>)}</span></div>
    {open===e.id&&<div className="ai-drawer">{e.methods.filter(m=>!m.connected).map(m=><div key={m.id} className="ai-method">
     {e.methods.filter(x=>!x.connected).length>1&&<p className="chat-small"><b>{m.label}</b> · {m.roles.map(r=>CHIP[r]).join(' · ')}</p>}
     <Connect method={m} name={e.name} request={request} reload={reload} onDone={onDone} onError={onError}/>
     <Models method={m} request={request} reload={reload}/>{m.links.terms&&<p className="chat-small"><a href={m.links.terms} target="_blank" rel="noreferrer">Terms</a></p>}</div>)}</div>}</div>)}</div>:null;})}
  {!list.length&&<p className="field-hint">No provider matches “{q}”.</p>}
 </section>;
}
/** Connecting one way: a key (always empty, masked, checked when saved), a subscription sign-in, or an install hint. */
function Connect({method:m,name,request,reload,onDone,onError}:{method:Method;name:string;request:Request;reload:()=>Promise<void>;onDone:(t:string)=>void;onError:(t:string)=>void}){
 const [key,setKey]=useState(''),[secret,setSecret]=useState(''),[busy,setBusy]=useState(false),[login,setLogin]=useState<Login|null>(null),timer=useRef<number|null>(null);
 useEffect(()=>()=>{if(timer.current)window.clearInterval(timer.current);},[]);
 if(m.kind==='LOCAL')return <p className="field-hint">{m.installHint??'Installed on this PC.'}</p>;
 if(!m.installed&&m.installHint)return <p className="field-hint">{m.installHint}</p>;
 const run=async(work:()=>Promise<string>)=>{setBusy(true);onError('');try{const t=await work();await reload();onDone(t);setKey('');setSecret('');}catch(e){onError(e instanceof Error?e.message:'That did not work.');}finally{setBusy(false);}};
 if(m.kind==='SIGN_IN')return <div>
  {!login&&<button className="button button-primary" disabled={busy} onClick={()=>void run(async()=>{const l=await request<Login>('/api/providers/codex/login',{method:'POST',body:'{}'});setLogin(l);
   timer.current=window.setInterval(()=>void request<Login>(`/api/providers/login/${l.id}`).then(async x=>{setLogin(x);if(x.state!=='PENDING'){window.clearInterval(timer.current!);timer.current=null;if(x.state==='SUCCEEDED'){await request('/api/native/live-proof',{method:'POST',body:JSON.stringify({provider:m.directorId})}).catch(()=>null);await reload();onDone(`${name} is connected.`);}}}).catch(()=>{}),2000);return 'Sign in on the page that opens.';})}>Sign in with your subscription</button>}
  {login?.state==='PENDING'&&<div className="pc-login"><p>1. Open {login.url?<a href={login.url} target="_blank" rel="noreferrer">the sign-in page</a>:'the sign-in page'} and sign in.</p><p>2. Enter this code: <code className="pc-code">{login.code??'…'}</code></p><p className="field-hint"><span className="simple-spinner" aria-hidden/> Waiting… this updates by itself.</p></div>}
  {login&&['FAILED','EXPIRED'].includes(login.state)&&<p className="error-text">{login.message??'The sign-in did not finish.'} Try again.</p>}
 </div>;
 const labels=m.key?.labels??['API key'],bad=notAKey(key)??(labels.length>1?notAKey(secret):null);
 const save=()=>run(async()=>{
  if(m.kind==='API_KEY'){await request(`/api/ai-models/${m.adapterId}/key`,{method:'POST',body:JSON.stringify({key,...(labels.length>1?{secret}:{})})});return `${name} key saved and checked.`;}
  await request('/api/providers/opencode/key',{method:'POST',body:JSON.stringify({providerId:m.transportId,key})});
  const out=await request<{status:string;detail?:string}>('/api/native/live-proof',{method:'POST',body:JSON.stringify({provider:m.directorId})}).catch(()=>null);
  return out?.status==='PASSED'?`${name} is connected and ready.`:`${name} key saved. ${out?.detail?`The check said: ${out.detail}`:'It is checked again shortly.'}`;});
 return <form className="ai-key-form" onSubmit={e=>{e.preventDefault();if(!bad&&key.trim())void save();}}>
  <input type="password" autoComplete="off" spellCheck={false} aria-label={labels[0]} placeholder={`Paste your ${labels[0]}`} value={key} onChange={e=>setKey(e.target.value)}/>
  {labels.length>1&&<input type="password" autoComplete="off" spellCheck={false} aria-label={labels[1]} placeholder={`Paste your ${labels[1]}`} value={secret} onChange={e=>setSecret(e.target.value)}/>}
  <p className="field-hint">Where to get the key: {m.key?.hint??`your ${name} account → API keys.`}{m.links.keys&&<> <a href={m.links.keys} target="_blank" rel="noreferrer">Get a key</a></>}</p>
  {bad&&key.trim()&&<p className="error-text">{bad}</p>}
  <button className="button button-primary button-small" type="submit" disabled={busy||!key.trim()||!!bad}>{busy?'Saving and checking…':'Save'}</button>
 </form>;
}

/** WHO DOES EACH JOB — the single source of truth. A project's choice in the chat bar wins over this; then automatic. */
function Jobs({page,request,onSaved,onError}:{page:Page;request:Request;onSaved:(p:Page)=>void;onError:(t:string)=>void}){
 const d=page.director,dv=d.value?`${d.value.providerId}|${d.value.model??''}`:'';
 const directorOptions=d.options.flatMap(o=>[{v:`${o.providerId}|`,label:`${o.label} · its usual model`},...o.models.map(m=>({v:`${o.providerId}|${m}`,label:`${o.label} · ${m}`}))]);
 const setDirector=(v:string)=>{const [providerId,model]=v.split('|');void request<Page>('/api/ai-page/director',{method:'POST',body:JSON.stringify({providerId,model:model||null})}).then(onSaved).catch(e=>onError(e instanceof Error?e.message:'Not saved.'));};
 const setJob=(role:Role,model:string|null)=>void request('/api/ai-models/defaults',{method:'POST',body:JSON.stringify({role,model})}).then(()=>request<Page>('/api/ai-page')).then(onSaved).catch(e=>onError(e instanceof Error?e.message:'Not saved.'));
 return <section className="surface" aria-labelledby="ai-jobs"><h2 id="ai-jobs">Who does each job</h2>
  <p className="field-hint">One place for every job. A project can choose differently in its chat bar (shown there as “project”); otherwise it uses this; with nothing chosen, the cheapest connected model that fits.</p>
  <div className="ai-jobs">
   <label className="ai-job"><span><b>Director</b><small>plans, writes and reviews</small></span>
    <select value={directorOptions.some(o=>o.v===dv)?dv:''} onChange={e=>setDirector(e.target.value)} disabled={!directorOptions.length}>
     {!directorOptions.some(o=>o.v===dv)&&<option value="">{directorOptions.length?'Choose a Director…':'Connect a Director provider first'}</option>}
     {directorOptions.map(o=><option key={o.v} value={o.v}>{o.label}</option>)}</select></label>
   {page.jobs.map(j=><div key={j.role} className="ai-job-wrap">{j.role==='VOICE'
    // Narration always uses the one voice chosen below (Settings → Voice); a second picker here would save a value nothing reads.
    ?<><div className="ai-job"><span><b>{JOB[j.role][0]}</b><small>{JOB[j.role][1]}</small></span></div><details className="ai-models"><summary>Choose the voice and listen</summary><TtsSettings request={request} onChanged={()=>{}} embedded/></details></>
    :<label className="ai-job"><span><b>{JOB[j.role][0]}</b><small>{JOB[j.role][1]}</small></span>
    <select value={j.options.some(o=>o.id===j.value)?j.value!:''} onChange={e=>setJob(j.role,e.target.value||null)}>
     <option value="">{j.options.length?'Automatic (cheapest that fits)':'Nothing connected for this yet'}</option>
     {j.options.map(o=><option key={o.id} value={o.id}>{o.label} · {o.price}</option>)}</select></label>}
    {j.role==='AVATAR'&&<Presenter request={request} page={page}/>}
    {j.role==='AVATAR'&&<LocalPresenter request={request} page={page}/>}</div>)}
  </div>
 </section>;
}
/** Presenter models driven by an avatar: the owner's own or the provider's stock avatar and voice. */
function Presenter({request,page}:{request:Request;page:Page}){
 const m=page.entries.flatMap(e=>e.methods).find(x=>x.connected&&x.kind==='API_KEY'&&x.roles.includes('AVATAR')&&x.models.some(y=>y.role==='AVATAR'));
 const [list,setList]=useState<{avatars:Array<{id:string;name:string;own?:boolean}>;voices:Array<{id:string;name:string;own?:boolean}>}|null>(null),[cur,setCur]=useState<{avatarId:string|null;voiceId:string|null}|null>(null);
 useEffect(()=>{if(!m?.adapterId)return;void request<{avatars:never[];voices:never[]}>(`/api/ai-models/${m.adapterId}/avatars`).then(setList).catch(()=>setList(null));void request<{presenter:{avatarId:string|null;voiceId:string|null}}>('/api/ai-models').then(v=>setCur(v.presenter)).catch(()=>{});},[m?.adapterId,request]);
 if(!m||!list?.avatars.length||!cur)return null;
 const save=(p:{avatarId:string|null;voiceId:string|null})=>void request('/api/ai-models/presenter',{method:'POST',body:JSON.stringify(p)}).then(()=>setCur(p)).catch(()=>{});
 return <div className="ai-job ai-job-sub"><span><small>Your presenter (own or stock avatar — never an imitation of a real person)</small></span>
  <select value={cur.avatarId??''} onChange={e=>save({...cur,avatarId:e.target.value||null})}><option value="">Choose an avatar…</option>{list.avatars.map(a=><option key={a.id} value={a.id}>{a.name}{a.own?' (yours)':''}</option>)}</select>
  <select value={cur.voiceId??''} onChange={e=>save({...cur,voiceId:e.target.value||null})}><option value="">The avatar's own voice</option>{list.voices.map(a=><option key={a.id} value={a.id}>{a.name}{a.own?' (yours)':''}</option>)}</select></div>;
}
/**
 * The free presenter on this PC (SadTalker): ONE photo of the owner's own face, animated to speak the
 * presenter lines in the narration voice. Shown only when the local presenter is installed.
 */
function LocalPresenter({request,page}:{request:Request;page:Page}){
 const m=page.entries.flatMap(e=>e.methods).find(x=>x.kind==='LOCAL'&&x.roles.includes('AVATAR')&&x.connected);
 const [photo,setPhoto]=useState<string|null|undefined>(undefined),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{if(!m)return;void request<{presenter:{photoAssetId?:string|null}}>('/api/ai-models').then(v=>setPhoto(v.presenter.photoAssetId??null)).catch(()=>setPhoto(null));},[m?.id,request]);// eslint-disable-line react-hooks/exhaustive-deps
 if(!m||photo===undefined)return null;
 const upload=async(file:File)=>{setBusy(true);setError('');try{const form=new FormData();form.append('file',file);const r=await request<{photoAssetId:string}>('/api/ai-models/presenter/photo',{method:'POST',body:form});setPhoto(r.photoAssetId);}catch(e){setError(e instanceof Error?e.message:'The photo could not be saved.');}finally{setBusy(false);}};
 const remove=async()=>{setBusy(true);try{await request('/api/ai-models/presenter/photo',{method:'DELETE'});setPhoto(null);}catch(e){setError(e instanceof Error?e.message:'Not removed.');}finally{setBusy(false);}};
 return <div className="ai-job ai-job-sub local-presenter"><span><small>Free presenter on this PC: one clear, front-facing photo of your own face. It speaks the presenter lines in your narration voice. On this PC it takes about 3 minutes per second of video.</small></span>
  {photo&&<img src={`/api/assets/${photo}`} alt="Your presenter photo" width={96} height={96}/>}
  <label className="button button-secondary">{busy?'Saving…':photo?'Change photo':'Add your photo'}<input type="file" accept="image/png,image/jpeg,image/webp" hidden disabled={busy} onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void upload(f);}}/></label>
  {photo&&<button type="button" className="text-button" disabled={busy} onClick={()=>void remove()}>Remove</button>}
  {error&&<span className="error-text" role="alert">{error}</span>}</div>;
}
function Budget({page,request,onSaved,onError,onView}:{page:Page;request:Request;onSaved:()=>void;onError:(t:string)=>void;onView:()=>void}){
 const [m,setM]=useState(String(page.budget.monthlyUsd)),[f,setF]=useState(String(page.budget.perFilmUsd));
 const pct=page.budget.monthlyUsd>0?Math.min(100,page.spentThisMonthUsd/page.budget.monthlyUsd*100):0;
 return <div className="ai-budget">
  <p>You approve every paid step before it runs.</p>
  <div className="ai-budget-row"><label><span>Monthly limit ($)</span><input type="number" min={0} step={1} value={m} onChange={e=>setM(e.target.value)}/></label>
   <label><span>Per-film limit ($)</span><input type="number" min={0} step={0.5} value={f} onChange={e=>setF(e.target.value)}/></label>
   <button className="button button-secondary" onClick={()=>void request('/api/ai-models/budget',{method:'POST',body:JSON.stringify({monthlyUsd:Math.max(0,Number(m)||0),perFilmUsd:Math.max(0,Number(f)||0)})}).then(onSaved).catch(e=>onError(e instanceof Error?e.message:'Not saved.'))}>Save</button>
   <button className="button button-secondary" onClick={onView}>View spending</button></div>
  <div className="ai-meter"><i style={{width:`${pct}%`}}/></div>
  <p className="field-hint">This month: <b>{money(page.spentThisMonthUsd)}</b> of {money(page.budget.monthlyUsd)}.</p>
 </div>;
}
/** Advanced, in plain words: project mode, workspace policies, re-check installed tools, a separate model for reviews. */
function Advanced({page,projects,request,onSaved,onError}:{page:Page;projects:Array<{id:string;title:string|null}>;request:Request;onSaved:(p?:Page)=>void;onError:(t:string)=>void}){
 const [project,setProject]=useState(projects[0]?.id??''),[mode,setMode]=useState<string|null>(null),[probing,setProbing]=useState(false),[probed,setProbed]=useState('');
 useEffect(()=>{if(!project)return;void request<{mode:string}>(`/api/projects/${project}/mode`).then(v=>setMode(v.mode)).catch(()=>setMode(null));},[project,request]);
 const d=page.director,opts=d.options.flatMap(o=>[{v:`${o.providerId}|`,label:`${o.label} · its usual model`},...o.models.map(m=>({v:`${o.providerId}|${m}`,label:`${o.label} · ${m}`}))]),rv=d.reviewer?`${d.reviewer.providerId}|${d.reviewer.model??''}`:'';
 const setReviewer=(v:string)=>{if(!d.value)return;const [providerId,model]=v.split('|');void request<Page>('/api/ai-page/director',{method:'POST',body:JSON.stringify({providerId:d.value.providerId,model:d.value.model,reviewer:v?{providerId,model:model||null}:null})}).then(onSaved).catch(e=>onError(e instanceof Error?e.message:'Not saved.'));};
 return <div className="ai-advanced">
  <h3>Reviews</h3>
  <label className="ai-job"><span><small>Use a different model for reviews</small></span><select value={rv} disabled={!d.value} onChange={e=>setReviewer(e.target.value)}><option value="">Same as the Director</option>{opts.map(o=><option key={o.v} value={o.v}>{o.label}</option>)}</select></label>
  <h3>Project mode</h3>
  <p className="field-hint">Personal / testing never stops a render for music-rights or licence questions (they are noted). Commercial publishing asks for them before a final, published export.</p>
  <div className="ai-budget-row"><label><span>Project</span><select value={project} onChange={e=>setProject(e.target.value)}>{projects.map(p=><option key={p.id} value={p.id}>{p.title??'Untitled project'}</option>)}</select></label>
   <label><span>Mode</span><select value={mode??'development_personal'} disabled={!project} onChange={e=>void request<{mode:string}>(`/api/projects/${project}/mode`,{method:'POST',body:JSON.stringify({mode:e.target.value,action:'SET_PROJECT_OPERATING_MODE'})}).then(v=>{setMode(v.mode);onSaved();}).catch(x=>onError(x instanceof Error?x.message:'Not saved.'))}>
    <option value="development_personal">Personal / testing</option><option value="commercial_publish">Commercial publishing</option></select></label></div>
  <WorkspacePolicySettings request={request}/>
  <h3>Installed tools</h3>
  <p><button className="button button-secondary" disabled={probing} onClick={()=>{setProbing(true);setProbed('');void request('/api/providers/probe',{method:'POST',body:'{}'}).then(()=>setProbed('Installed AI tools checked again.')).catch(e=>onError(e instanceof Error?e.message:'The check did not run.')).finally(()=>setProbing(false));}}>{probing?'Checking…':'Re-check installed tools'}</button> <span className="field-hint">{probed}</span></p>
 </div>;
}
interface SpendingData {month:string;totalUsd:number;budgetUsd:number;films:Array<{projectId:string;filmId:string|null;usd:number;actual:boolean;title:string}>;providers:Array<{id:string;usd:number}>;reusedSavingsUsd:number;director?:DirectorSpend&{byStage:Array<DirectorSpend&{stage:string}>;byFilm:Array<DirectorSpend&{title:string;stages:Array<DirectorSpend&{stage:string}>}>}}
interface DirectorSpend {calls:number;inputTokens:number;cachedInputTokens:number;outputTokens:number;usd:number;subscription:number;failed:number}
const tokens=(n:number)=>n>=1000?`${(n/1000).toFixed(n>=100000?0:1)}k`:String(n);
const spendLine=(g:DirectorSpend)=>`${g.calls} call${g.calls===1?'':'s'} · ${tokens(g.inputTokens)} in${g.inputTokens?` · ${Math.round(g.cachedInputTokens/g.inputTokens*100)}% read from cache`:''} · ${tokens(g.outputTokens)} out${g.failed?` · ${g.failed} failed`:''}`;
/** This month's AI spending: total against the budget, films with their cost, per-provider totals, reused-shot savings, CSV. */
export function Spending({request,onClose}:{request:Request;onClose:()=>void}){
 const [d,setD]=useState<SpendingData|null>(null),[error,setError]=useState('');
 useEffect(()=>{void request<SpendingData>('/api/ai-spending').then(setD).catch(e=>setError(e instanceof Error?e.message:'Could not read spending.'));},[request]);
 return <div className="ai-spending">
  <div className="chat-gate-head"><b>Spending</b><button className="button button-secondary button-small" onClick={onClose}>Close</button></div>
  {!d?<p className="field-hint">{error||'Reading…'}</p>:<>
   <p><b>{money(d.totalUsd)}</b> spent in {d.month} of your {money(d.budgetUsd)} monthly budget.</p>
   <div className="ai-meter"><i style={{width:`${d.budgetUsd>0?Math.min(100,d.totalUsd/d.budgetUsd*100):0}%`}}/></div>
   {d.reusedSavingsUsd>0&&<p className="field-hint">Reused shots saved {money(d.reusedSavingsUsd)} this month.</p>}
   <h3>Films</h3>{d.films.length?<ul className="ai-list">{d.films.map((f,i)=><li key={i}><span>{f.title}{f.filmId?'':' · single clip'}</span><b>{money(f.usd)}{f.actual?'':' (estimate)'}</b></li>)}</ul>:<p className="field-hint">Nothing paid this month.</p>}
   {d.providers.length>0&&<><h3>By provider</h3><ul className="ai-list">{d.providers.map(p=><li key={p.id}><span>{p.id}</span><b>{money(p.usd)}</b></li>)}</ul></>}
   {d.director&&d.director.calls>0&&<><h3>Director (planning, reviews, chat)</h3>
    <p className="field-hint">{spendLine(d.director)} · <b>{money(d.director.usd)}</b>{d.director.subscription?` · ${d.director.subscription} on a subscription (no amount)`:''}. Not counted in the AI media budget.</p>
    <ul className="ai-list">{d.director.byStage.map(g=><li key={g.stage}><span>{g.stage}<small>{spendLine(g)}</small></span><b>{money(g.usd)}</b></li>)}</ul>
    <h3>Director per film</h3><ul className="ai-list">{d.director.byFilm.map((f,i)=><li key={i}><span>{f.title}<small>{f.stages.map(g=>`${g.stage} ${money(g.usd)}`).join(' · ')}</small></span><b>{money(f.usd)}</b></li>)}</ul></>}
   <p><a className="button button-secondary button-small" href="/api/ai-spending.csv" download>Export CSV</a></p></>}
 </div>;
}
