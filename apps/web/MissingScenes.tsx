import {useCallback,useEffect,useState} from 'react';
import type {SceneSettings,SceneInsert} from '../../packages/scenes/contracts';
type Request=<T>(path:string,init?:RequestInit)=>Promise<T>;
type Scene={id:string;runId:string;plan:SceneInsert;status:string;decision:string;attempts:number;maxAttempts:number;assetId:string|null;error:string|null;job:{id:string;status:string;stage:string}|null};
type State={activeRunId:string|null;settings:SceneSettings;spend:{reservedMicrousd:number;committedCeilingMicrousd:number;actualCostMicrousd:null};capability:{configured:boolean;detail:string;maxChargeMicrousd:number|null};scenes:Scene[];gaps:{runId:string;gaps:string[]}[]};
const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2}).format(n/1e6);
export default function MissingScenes({projectId,request,onChanged}:{projectId:string;request:Request;onChanged:()=>void}){
 const [state,setState]=useState<State|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[cap,setCap]=useState('0');
 const path=`/api/projects/${projectId}/missing-scenes`,refresh=useCallback(async()=>{const result=await request<State>(path);setState(result);return result;},[path,request]);
 useEffect(()=>{let live=true;void refresh().then(s=>{if(live)setCap(String(s.settings.maxSpendMicrousd/1e6));}).catch(e=>setError(String(e)));const timer=setInterval(()=>{void refresh().catch(()=>{});},3000);return()=>{live=false;clearInterval(timer);};},[refresh]);
 const act=async(fn:()=>Promise<unknown>)=>{setBusy(true);setError('');try{await fn();await refresh();onChanged();}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}};
 const save=(patch:Partial<SceneSettings>)=>state&&act(()=>request(`${path}/settings`,{method:'PUT',body:JSON.stringify({...state.settings,...patch})}));
 const action=(id:string,action:string)=>act(()=>request(`${path}/${id}`,{method:'POST',body:JSON.stringify({action})}));
 if(!state)return error?<p className="error-text" role="alert">{error}</p>:null;
 const latestRun=state.activeRunId,scenes=state.scenes.filter(s=>s.runId===latestRun),running=scenes.some(s=>s.job&&['QUEUED','RUNNING'].includes(s.job.status));
 return <section className="missing-scenes surface" aria-label="Create missing scenes">
  <label className="scene-toggle"><input type="checkbox" checked={state.settings.enabled} disabled={busy} onChange={e=>void save({enabled:e.target.checked})}/><strong>Create missing scenes</strong><span>{state.settings.enabled?'On':'Off'}</span></label>
  <p className="field-hint">Allow the Director to create extra scenes when needed to explain your message.</p>
  {state.settings.enabled&&<div className="scene-settings">
   <label>Allowed content<select disabled={busy} value={state.settings.allowedContent} onChange={e=>void save({allowedContent:e.target.value as SceneSettings['allowedContent']})}><option value="GRAPHICS">Graphics only</option><option value="GRAPHICS_AI">Graphics + AI footage</option></select></label>
   <label>Maximum generation spend (USD)<input type="number" min="0" max="1000" step="0.01" value={cap} disabled={busy} onChange={e=>setCap(e.target.value)}/><button className="button button-secondary" disabled={busy||!Number.isFinite(Number(cap))||Number(cap)<0} onClick={()=>void save({maxSpendMicrousd:Math.round(Number(cap)*1e6)})}>Save spend cap</button></label>
   <p className="field-hint">Separate from ordinary editing, narration and subscription costs. Local graphics have no generation charge. Paid requests reserve their full configured charge ceiling, including active requests.</p>
   <p>Saved cap: {money(state.settings.maxSpendMicrousd)} · Reserved: {money(state.spend.reservedMicrousd)} · Committed charge ceiling: {money(state.spend.committedCeilingMicrousd)}</p>
   <button className="text-button" disabled={busy} onClick={()=>void act(()=>request(`${path}/refresh`,{method:'POST',body:'{}'}))}>Refresh provider request status</button><p className="field-hint">Actual provider invoice cost is not reported by this adapter; the retained ceiling is not an actual charge.</p>
   <label><input type="checkbox" disabled={busy} checked={state.settings.allowMediaEgress} onChange={e=>void save({allowMediaEgress:e.target.checked})}/>Allow created scene images (including brand visuals) to be shared with the Director for visual review and supplied sanitized references with the configured AI footage provider.</label>
   <label>Maximum attempts per scene<select disabled={busy} value={state.settings.maxAttempts} onChange={e=>void save({maxAttempts:Number(e.target.value)})}>{[1,2,3].map(n=><option key={n} value={n}>{n}</option>)}</select></label>
   {state.settings.allowedContent==='GRAPHICS_AI'&&<p className="field-hint">{state.capability.detail}{state.capability.configured&&state.capability.maxChargeMicrousd?` Request ceiling: ${money(state.capability.maxChargeMicrousd)}.`:''}</p>}
  </div>}
  {state.gaps[0]?.gaps.length>0&&<div><h3>Important gaps</h3><ul>{state.gaps[0].gaps.map((g,i)=><li key={i}>{g}</li>)}</ul></div>}
  {scenes.length>0&&<div className="scene-candidates"><h3>Created inserts</h3>{scenes.map(s=><article key={s.id} className="scene-candidate">
   <div><strong>{s.plan.title}</strong><span>{s.status.toLowerCase().replaceAll('_',' ')} · {s.decision.toLowerCase()}</span></div><p>{s.plan.purpose}</p><p className="field-hint">{s.plan.explanation} · After {s.plan.afterSceneId} · {s.plan.durationSeconds}s · {s.plan.method.toLowerCase().replaceAll('_',' ')} · Attempt {s.attempts}/{s.maxAttempts}</p>
   {s.assetId&&<video controls preload="metadata" src={`/api/assets/${s.assetId}`} aria-label={`Created scene: ${s.plan.title}`}/>}
   {s.job&&['QUEUED','RUNNING'].includes(s.job.status)&&<p role="status">{s.job.stage}</p>}
   {s.error&&<p className="error-text">Unresolved: {s.error.replaceAll('_',' ').toLowerCase()}</p>}
   <div className="scene-actions"><button className="button button-secondary" disabled={busy||running||s.status!=='ACCEPTED'} onClick={()=>void action(s.id,'KEEP')}>Keep</button><button className="button button-secondary" disabled={busy||running||!state.settings.enabled||s.attempts>=Math.min(s.maxAttempts,state.settings.maxAttempts)} onClick={()=>void action(s.id,'REGENERATE')}>Regenerate</button><button className="button button-secondary" disabled={busy||running} onClick={()=>void action(s.id,'REMOVE')}>Remove</button>{s.job&&['QUEUED','RUNNING'].includes(s.job.status)&&<button className="text-button" disabled={busy} onClick={()=>void action(s.id,'CANCEL')}>Cancel</button>}</div>
  </article>)}<p className="field-hint">Changing inserts creates a new draft preview. Review and approve that exact draft before export.</p></div>}
  {error&&<p className="error-text" role="alert">{error}</p>}
 </section>;
}
