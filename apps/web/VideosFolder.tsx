import {useEffect,useState} from 'react';
import type {Request} from './simple/model';

/**
 * One easy place: every finished video is also saved by itself to the videos folder on the Desktop,
 * one sub-folder per project. This shows where and opens it in File Explorer (main folder when no project is given).
 */
export function VideosFolder({request,projectId}:{request:Request;projectId?:string}){
 const [path,setPath]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{void request<{path:string}>(`/api/videos-folder${projectId?`?projectId=${projectId}`:''}`).then(r=>setPath(r.path),()=>{});},[request,projectId]);
 const open=async()=>{setBusy(true);setError('');try{const r=await request<{path:string}>('/api/videos-folder/open',{method:'POST',body:JSON.stringify(projectId?{projectId}:{})});setPath(r.path);}catch(e){setError(e instanceof Error?e.message:'The folder could not be opened.');}finally{setBusy(false);}};
 return <div className="dl-row dl-folder"><div><strong>All your finished videos are saved here automatically</strong><br/><span className="field-hint">{path||'Desktop\\videosedited'}</span>{error&&<><br/><span className="error-text" role="alert">{error}</span></>}</div><button type="button" className="button button-secondary" disabled={busy} onClick={()=>void open()}>📁 Open videos folder</button></div>;
}
