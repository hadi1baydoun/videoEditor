import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import type {OperationsState} from '../../packages/operations/service.js';
import type {BackupRecord,CleanupPreview,OwnerTimeSession,RecoveryRecord} from '../../packages/operations/contracts.js';

type Request=<T>(path:string,init?:RequestInit)=>Promise<T>;
type Project={id:string;title:string;evidenceClass:'TEST_FIXTURE'|'REAL_OWNER_MEDIA'};
const post=(body:unknown):RequestInit=>({method:'POST',body:JSON.stringify(body)});
const words=(value:string)=>value.toLowerCase().replaceAll('_',' ').replace(/^./,letter=>letter.toUpperCase());
const size=(bytes:number)=>bytes<1024*1024?`${(bytes/1024).toFixed(1)} KB`:`${(bytes/1024/1024).toFixed(1)} MB`;
const date=(value:string)=>new Date(value).toLocaleString();

/** Mount once for the whole app. It measures visible recent interaction only after an explicit start. */
export function OwnerTimeHeartbeat({request}:{request:Request}){
  useEffect(()=>{
    let stopped=false,running=false,lastInteraction=0;
    const touched=()=>{if(document.visibilityState==='visible')lastInteraction=performance.now();};
    const pulse=async()=>{if(stopped||running)return;running=true;try{const {session}=await request<{session:OwnerTimeSession|null}>('/api/operations/owner-time/active');if(session&&!stopped)await request(`/api/projects/${session.projectId}/owner-time/${session.id}/heartbeat`,post({active:document.visibilityState==='visible'&&document.hasFocus()&&performance.now()-lastInteraction<60_000}));}catch{/* A disconnected controller receives no credited time. Settings exposes connection errors. */}finally{running=false;}};
    for(const event of ['pointerdown','keydown','scroll','pointermove'])window.addEventListener(event,touched,{passive:true});
    const timer=window.setInterval(()=>void pulse(),10000);void pulse();
    return()=>{stopped=true;window.clearInterval(timer);for(const event of ['pointerdown','keydown','scroll','pointermove'])window.removeEventListener(event,touched);};
  },[request]);
  return null;
}

export default function OperationsSettings({projects,request}:{projects:Project[];request:Request}){
  const [state,setState]=useState<OperationsState|null>(null),[error,setError]=useState<string|null>(null),[notice,setNotice]=useState<string|null>(null),[busy,setBusy]=useState(false),saving=useRef(false),generation=useRef(0);
  const [projectId,setProjectId]=useState(projects[0]?.id??''),[mode,setMode]=useState<'PORTABLE'|'METADATA_ONLY'>('PORTABLE');
  const [reserve,setReserve]=useState('1024'),[memory,setMemory]=useState('512'),[retention,setRetention]=useState('14'),[policyEditing,setPolicyEditing]=useState(false);
  const [preview,setPreview]=useState<CleanupPreview|null>(null),[support,setSupport]=useState<{downloadUrl:string;sha256:string}|null>(null);
  const [catalogId,setCatalogId]=useState(''),[catalogHash,setCatalogHash]=useState('');
  const refresh=useCallback(async()=>{const current=++generation.current;try{const result=await request<OperationsState>('/api/operations');if(current===generation.current)setState(result);}catch(e){if(current===generation.current)setError(e instanceof Error?e.message:'The operations panel could not refresh.');}},[request]);
  useEffect(()=>{void refresh();const timer=window.setInterval(()=>{if(!saving.current)void refresh();},10000);return()=>{generation.current++;window.clearInterval(timer);};},[refresh]);
  useEffect(()=>{if(!projects.some(project=>project.id===projectId))setProjectId(projects[0]?.id??'');},[projects,projectId]);
  useEffect(()=>{if(state&&!policyEditing){setReserve(String(state.policy.reserveMiB));setMemory(String(state.policy.minimumFreeMemoryMiB));setRetention(String(state.policy.cacheRetentionDays));}},[state,policyEditing]);
  const act=async(work:()=>Promise<void>)=>{if(saving.current)return;saving.current=true;setBusy(true);setError(null);setNotice(null);try{await work();await refresh();}catch(e){setError(e instanceof Error?e.message:'The local operation failed.');}finally{saving.current=false;setBusy(false);}};
  const policySubmit=(event:FormEvent)=>{event.preventDefault();void act(async()=>{if(!state)return;await request('/api/operations/resources',post({action:'SET_LOCAL_RESOURCE_POLICY',expectedRevision:state.policy.revision,reserveMiB:Number(reserve),minimumFreeMemoryMiB:Number(memory),cacheRetentionDays:Number(retention)}));setPolicyEditing(false);setPreview(null);setNotice('Resource and retention policy saved. Cleanup still requires a preview.');});};
  const selected=projects.find(project=>project.id===projectId),backups=state?.backups.filter(item=>item.projectId===projectId)??[],recoveries=state?.recoveries.filter(item=>item.projectId===projectId)??[],sessions=state?.ownerTime.filter(item=>item.projectId===projectId)??[],active=state?.ownerTime.find(item=>item.state==='ACTIVE');
  const maintenanceDisabled=busy||Boolean(state?.maintenanceActive)||!state?.workerGuardsInstalled;
  const makeBackup=()=>void act(async()=>{const result=await request<BackupRecord>(`/api/projects/${projectId}/backups`,post({requestId:crypto.randomUUID(),mode,action:'CREATE_LOCAL_BACKUP'}));setNotice(result.status==='READY'?`${mode==='PORTABLE'?'Portable':'Metadata-only'} backup saved and hashed locally.`:`Backup status: ${words(result.status)}.`);});
  const restore=(backup:BackupRecord)=>void act(async()=>{const result=await request<RecoveryRecord>(`/api/operations/backups/${backup.id}/restore`,post({requestId:crypto.randomUUID(),action:'RESTORE_TO_SEPARATE_FOLDER'}));setNotice(result.status==='READY'?`Recovered a separate copy and verified ${result.verifiedAssets} assets and ${result.verifiedExports} approved export packages. Current projects are unchanged.`:`Recovery status: ${words(result.status)}.`);});
  return <section className="surface settings-card" aria-labelledby="operations-heading">
    <div className="section-heading"><div><h2 id="operations-heading">Backup &amp; storage</h2></div><button className="button secondary" disabled={busy} onClick={()=>void refresh()}>Refresh</button></div>
    {error&&<p className="error-banner" role="alert">{error}</p>}{notice&&<p className="inline-notice" role="status">{notice}</p>}
    {!state?<p>Loading local operations…</p>:<>
      <p>Available disk: {size(state.disk.availableBytes)} · Available memory: {size(state.memory.availableBytes)} · One local job at a time.</p>
      {!state.workerGuardsInstalled&&<p className="error-banner">Maintenance is locked until the controller installs its worker resource guard.</p>}
      {state.maintenanceActive&&<p role="status">A local maintenance operation is running. New jobs will wait.</p>}
      <form onSubmit={policySubmit} className="capture-fields">
        <label>Disk space to keep free (MB)<input type="number" min="512" max="16384" value={reserve} onChange={e=>{setPolicyEditing(true);setReserve(e.target.value);}} required/></label>
        <label>Memory to keep free (MB)<input type="number" min="256" max="8192" value={memory} onChange={e=>{setPolicyEditing(true);setMemory(e.target.value);}} required/></label>
        <label>Retain cache for at least (days)<input type="number" min="1" max="365" value={retention} onChange={e=>{setPolicyEditing(true);setRetention(e.target.value);}} required/></label>
        <button className="button secondary" type="submit" disabled={busy||!policyEditing}>Save local policy</button>
      </form>
      <hr/>
      <label>Project<select value={projectId} onChange={e=>setProjectId(e.target.value)} disabled={busy||!projects.length}><option value="" disabled>Choose a project</option>{projects.map(project=><option key={project.id} value={project.id}>{project.title}{project.evidenceClass==='TEST_FIXTURE'?' (test project)':''}</option>)}</select></label>
      <h3>Backup and recovery</h3>
      <p>Portable backups include this project’s source media, referenced assets, rights, approvals and export packages. Credentials and spending policies are excluded. Recovery opens and verifies a separate copied database.</p>
      <div className="capture-fields"><label>Backup contents<select value={mode} onChange={e=>setMode(e.target.value as typeof mode)} disabled={busy}><option value="PORTABLE">Portable — metadata and media</option><option value="METADATA_ONLY">Metadata only — media remains required</option></select></label><button className="button secondary" disabled={maintenanceDisabled||!projectId} onClick={makeBackup}>Create local backup</button></div>
      {mode==='METADATA_ONLY'&&<p className="inline-notice">A metadata-only backup cannot recover missing media. Restore will need the unchanged media and export files still in this data folder.</p>}
      {backups.length?<ul className="review-list">{backups.map(backup=><li key={backup.id}><strong>{words(backup.mode)} · {words(backup.status)}</strong><p>{date(backup.createdAt)} · {size(backup.bytes)} · {backup.fileCount} files{backup.error?` · ${backup.error}`:''}</p>{backup.manifestHash&&<details><summary>Integrity record</summary><code>{backup.manifestHash}</code><p>Folder under local data: {backup.relativePath}</p></details>}<button className="button secondary" disabled={maintenanceDisabled||backup.status!=='READY'} onClick={()=>restore(backup)}>Verify and restore a separate copy</button></li>)}</ul>:<p>No backups recorded for this project.</p>}
      <details><summary>Recover a portable backup after database loss</summary><p>Copy the complete backup folder into this app’s local <code>backups</code> folder. Enter the folder UUID and the manifest SHA-256 you saved separately when creating it. The app verifies every file before cataloging it. Keep a separate copy of both the backup folder and its hash.</p><form className="capture-fields" onSubmit={event=>{event.preventDefault();void act(async()=>{await request('/api/operations/backups/catalog',post({backupId:catalogId.trim(),manifestHash:catalogHash.trim(),action:'CATALOG_PORTABLE_BACKUP_BY_SAVED_HASH'}));setNotice('Copied portable backup verified and cataloged. Restore it to a separate folder next.');setCatalogId('');setCatalogHash('');});}}><label>Backup folder UUID<input value={catalogId} onChange={e=>setCatalogId(e.target.value)} required/></label><label>Previously saved manifest SHA-256<input value={catalogHash} onChange={e=>setCatalogHash(e.target.value)} minLength={64} maxLength={64} pattern="[a-f0-9]{64}" required/></label><button className="button secondary" disabled={maintenanceDisabled} type="submit">Verify copied backup</button></form></details>
      {state.backups.filter(item=>!projects.some(project=>project.id===item.projectId)).map(backup=><div key={backup.id} className="inline-notice"><strong>Recovered catalog · {backup.id}</strong><p>{date(backup.createdAt)} · {size(backup.bytes)} · Project {backup.projectId}</p><button className="button secondary" disabled={maintenanceDisabled||backup.status!=='READY'} onClick={()=>restore(backup)}>Restore this portable project</button></div>)}
      {state.recoveries.length>0&&<details open><summary>Recovered workspaces</summary><ul>{state.recoveries.filter(item=>item.projectId===projectId||!projects.some(project=>project.id===item.projectId)).map(item=><li key={item.id}><strong>{words(item.status)}</strong> · {date(item.createdAt)}<p>{item.status==='READY'?`${item.verifiedAssets} assets and ${item.verifiedExports} export packages verified.`:item.error??'Recovery in progress.'}</p><p>Separate folder under local data: <code>{item.relativePath}</code></p>{item.status==='READY'&&<p>To use this copy, stop the app and select this folder as its data directory before starting again. Jobs remain stopped; pairing, credentials and spending require fresh setup.</p>}</li>)}</ul></details>}
      <hr/><h3>Cache cleanup</h3><p>Preview unreferenced import, render and bundle cache files older than {state.policy.cacheRetentionDays} days. Originals, committed media, exports, rights and backups are protected. Nothing is deleted automatically.</p>
      <button className="button secondary" disabled={maintenanceDisabled} onClick={()=>void act(async()=>{setPreview(await request<CleanupPreview>('/api/operations/cache/preview',post({action:'PREVIEW_CACHE_CLEANUP'})));})}>Preview eligible cache</button>
      {preview&&<div className="inline-notice"><p>{preview.files.length} files · {size(preview.bytes)} · {words(preview.state)}. Preview expires {date(preview.expiresAt)}.</p>{preview.files.length>0&&<details><summary>Review files</summary><ul>{preview.files.map(file=><li key={file.path}><code>{file.path}</code> · {size(file.bytes)}</li>)}</ul></details>}<button className="button secondary" disabled={maintenanceDisabled||preview.state!=='PREVIEW'||!preview.files.length} onClick={()=>void act(async()=>{const result=await request<CleanupPreview>(`/api/operations/cache/${preview.id}/apply`,post({action:'DELETE_PREVIEWED_CACHE_FILES'}));setPreview(result);setNotice(`Removed ${result.removedFiles} previewed cache files (${size(result.removedBytes)}).`);})}>Delete these cache files</button></div>}
      <hr/><h3>Support bundle</h3><p>Create a local JSON file with build, resource and job counts. It excludes credentials, environment values, paths, raw logs, project text, media and provider output. Review it before sharing; the app sends nothing.</p>
      <button className="button secondary" disabled={busy} onClick={()=>void act(async()=>{setSupport(await request('/api/operations/support',post({action:'CREATE_REDACTED_SUPPORT_BUNDLE'})));setNotice('A redacted support bundle is ready to download locally.');})}>Create support bundle</button>
      {support&&<p><a href={support.downloadUrl} download>Download redacted JSON</a> · SHA-256 <code>{support.sha256}</code></p>}
    </>}
  </section>;
}
