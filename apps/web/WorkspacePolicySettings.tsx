import {useCallback,useEffect,useState} from 'react';
import type {WorkspacePolicy} from '../../packages/core/workspace-policy';
type Request=<T>(path:string,init?:RequestInit)=>Promise<T>;
const when=(iso?:string)=>iso?new Date(iso).toLocaleString():'';
/** Workspace policies (ADR-030): one-time owner decisions that remove repeated confirmations in Simple mode. */
export default function WorkspacePolicySettings({request}:{request:Request}){
 const [policy,setPolicy]=useState<WorkspacePolicy|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const load=useCallback(async()=>{try{setPolicy(await request<WorkspacePolicy>('/api/workspace/policy'));}catch(e){setError(e instanceof Error?e.message:'Could not read workspace policies.');}},[request]);
 useEffect(()=>{void load();},[load]);
 const save=async(patch:Record<string,unknown>)=>{setBusy(true);setError('');try{setPolicy(await request<WorkspacePolicy>('/api/workspace/policy',{method:'POST',body:JSON.stringify({...patch,confirmed:true})}));}catch(e){setError(e instanceof Error?e.message:'The policy was not changed.');}finally{setBusy(false);}};
 if(!policy)return <section className="surface"><h2>Workspace policies</h2><p className="field-hint">{error||'Reading…'}</p></section>;
 const owner=policy.ownerRecordings?.enabled===true;
 return <section aria-labelledby="workspace-policy-title">
  <h3 id="workspace-policy-title">Workspace policies</h3>
  <p className="field-hint">One-time decisions so the app does not ask the same question on every video. Sharing new frames with a Director, privacy exceptions, approval and publishing always stay your explicit choices.</p>
  <label><input type="checkbox" checked={owner} disabled={busy} onChange={e=>void save({ownerRecordings:e.target.checked})}/> Recordings uploaded here are created by me or authorized for editing.</label>
  {policy.ownerRecordings&&<p className="field-hint">{owner?'On':'Off'} since {when(policy.ownerRecordings.changedAt)}. {owner?'New uploads get their source-rights record automatically.':'Each upload asks once.'}</p>}
  <p className="field-hint">Nothing in your recordings is hidden or blurred. Automatic detection of sensitive content is not available.</p>
  <h4>Remembered Directors</h4>
  {policy.rememberedProviders.length?<ul>{policy.rememberedProviders.map(p=><li key={p.provider}>{p.provider} <code>{p.model??'model not recorded'}</code> · since {when(p.rememberedAt)} <button className="text-button" disabled={busy} onClick={()=>void save({forgetProviders:[p.provider]})}>Forget</button></li>)}</ul>:<p className="field-hint">None. Choose “Remember” next to Produce video to stop being reminded.</p>}
  {error&&<p className="error-text" role="alert">{error}</p>}
 </section>;
}
