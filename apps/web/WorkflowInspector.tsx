import {useCallback,useEffect,useMemo,useState} from 'react';
import type {WorkflowCatalogue,WorkflowDefinition} from '../../packages/workflows/schema.js';

type Request=<T>(path:string,init?:RequestInit)=>Promise<T>;
const words=(value:string)=>value.toLowerCase().replaceAll('_',' ');
function Contract({label,value}:{label:string;value:WorkflowDefinition['input']}){
  return <details><summary>{label} · {words(value.kind)}</summary><p><code>{value.reference.module} · {value.reference.symbol}</code></p>{value.kind==='EXISTING_ZOD'?<pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:320,overflow:'auto'}}>{JSON.stringify(value.schema,null,2)}</pre>:value.kind==='VALIDATED_PARENT'?<><p>{value.validation}</p><p className="muted">Controller input contract: <code>{value.inheritedType.module} · {value.inheritedType.symbol}</code>. This stage has no separate public invocation.</p></>:<p>{value.description}</p>}</details>;
}
export default function WorkflowInspector({request}:{request:Request}){
  const [catalogue,setCatalogue]=useState<WorkflowCatalogue|null>(null),[error,setError]=useState<string|null>(null),[loading,setLoading]=useState(false),[query,setQuery]=useState(''),[family,setFamily]=useState('ALL');
  const reload=useCallback(async(signal?:AbortSignal)=>{setLoading(true);setError(null);try{const value=await request<WorkflowCatalogue>('/api/workflows/catalogue',{signal});if(!signal?.aborted)setCatalogue(value);}catch(e){if(!signal?.aborted)setError(e instanceof Error?e.message:'Workflow definitions could not be read.');}finally{if(!signal?.aborted)setLoading(false);}},[request]);
  useEffect(()=>{const controller=new AbortController();void reload(controller.signal);return()=>controller.abort();},[reload]);
  const families=useMemo(()=>[...new Set(catalogue?.workflows.map(item=>item.family)??[])].sort(),[catalogue]);
  const shown=useMemo(()=>catalogue?.workflows.filter(item=>(family==='ALL'||family===item.family)&&`${item.name} ${item.summary} ${item.entry.parent}`.toLowerCase().includes(query.toLowerCase().trim()))??[],[catalogue,query,family]);
  return <section className="panel" aria-labelledby="workflow-inspector-title">
    <div className="section-heading"><div><p className="eyebrow">Technical details</p><h2 id="workflow-inspector-title">Workflow catalogue</h2></div><button className="button secondary" disabled={loading} onClick={()=>void reload()}>{loading?'Reading…':'Refresh definitions'}</button></div>
    <p className="muted">Inspect the local application’s supported contracts and existing workflow boundaries. These definitions grant no execution or approval authority.</p>
    {error&&<p role="alert" className="error-message">{error}</p>}
    {catalogue&&<><p className="notice">{catalogue.nativePolicy}</p><div className="field-grid"><label>Find a workflow<input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Name or purpose"/></label><label>Family<select value={family} onChange={e=>setFamily(e.target.value)}><option value="ALL">All families</option>{families.map(value=><option key={value} value={value}>{words(value)}</option>)}</select></label></div>
      <p className="muted" aria-live="polite">{shown.length} of {catalogue.workflows.length} definitions · catalogue {catalogue.catalogueVersion} · runtime eligibility checked by each workflow</p>
      {shown.map(item=><details key={item.name} style={{borderTop:'1px solid var(--border, #34485b)',padding:'12px 0'}}><summary><strong>{item.name}</strong> <span className="muted">v{item.version} · {words(item.implementation)} · {words(item.cost.class)}</span></summary>
        <p>{item.summary}</p><p><strong>Existing path:</strong> {item.entry.parent}{item.entry.route&&<> · <code>{item.entry.route}</code></>}{item.entry.jobTypes.length>0&&<> · jobs: {item.entry.jobTypes.join(', ')}</>}</p>
        <p><strong>Cost:</strong> {item.cost.detail}</p><p><strong>Cancellation:</strong> {item.cancellation}</p><p><strong>Cache and retry:</strong> {item.cache}</p>
        <details><summary>Required state and constraints</summary><ul>{[...item.runtimeGate.requirements,...item.trustedDependencies,...item.constraints].map((value,i)=><li key={i}>{value}</li>)}</ul><p><strong>Failure modes:</strong> {item.failures.join(', ')}</p></details>
        <Contract label="Input" value={item.input}/><Contract label="Output" value={item.output}/><details><summary>Implementation bindings</summary><ul>{item.executors.map(value=><li key={`${value.module}:${value.symbol}`}><code>{value.module} · {value.symbol}</code></li>)}</ul></details>
      </details>)}
      {!shown.length&&<p>No definitions match this filter.</p>}
      <details><summary>Unsupported authority</summary><ul>{catalogue.unsupported.map(item=><li key={item.name}><strong>{item.name}</strong>: {item.reason}</li>)}</ul></details>
    </>}
  </section>;
}
