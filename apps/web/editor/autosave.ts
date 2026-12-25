import {useEffect,useRef,useState} from 'react';
import type {Request} from '../simple/model';

/** Read the owner's kept work in progress (null when there is none or the app cannot be reached). */
export async function readAutosave<T>(request:Request,projectId:string,key:string):Promise<T|null>{
 try{return (await request<{value:T|null}>(`/api/projects/${projectId}/autosave?key=${encodeURIComponent(key)}`)).value;}catch{return null;}
}
/** Keep or clear (null) the owner's work in progress. Throws when the app did not keep it, so the caller can retry and say so. */
export async function writeAutosave(request:Request,projectId:string,key:string,value:unknown){
 await request(`/api/projects/${projectId}/autosave?key=${encodeURIComponent(key)}`,{method:'PUT',body:JSON.stringify({value})});
}
const RETRY_MS=[3_000,10_000,30_000];
/**
 * Saves `value` a moment after it stops changing, and right away when the page is hidden or closed — so a reload never
 * loses work. Nothing is written until `ready` (the kept value has been read back first, so it is never overwritten).
 * Content counts as kept only after the app confirms it; a failed save is retried (3 s, 10 s, then every 30 s) and the
 * returned `failed` flag stays on until a save succeeds, so the screen can tell the owner.
 */
export function useAutosave(request:Request,projectId:string,key:string|null,value:unknown,ready:boolean){
 const [failed,setFailed]=useState(false);
 const latest=useRef({value,key,kept:'',inFlight:'',attempt:0,retry:0});latest.current.value=value;latest.current.key=key;
 const send=()=>{const st=latest.current,k=st.key;if(!k)return;const json=JSON.stringify(st.value??null);if(json===st.kept||st.inFlight)return;// one save at a time; the newest value follows when it finishes
  window.clearTimeout(st.retry);st.inFlight=json;
  void writeAutosave(request,projectId,k,st.value??null).then(()=>{if(st.key!==k)return;if(st.inFlight===json)st.inFlight='';st.kept=json;st.attempt=0;setFailed(false);
   // The value may have changed while this was being sent.
   if(JSON.stringify(st.value??null)!==json)send();},
  ()=>{if(st.key!==k)return;if(st.inFlight===json)st.inFlight='';setFailed(true);const wait=RETRY_MS[Math.min(st.attempt,RETRY_MS.length-1)];st.attempt++;st.retry=window.setTimeout(send,wait);});};
 const flush=()=>{const st=latest.current,k=st.key;if(!k)return;const json=JSON.stringify(st.value??null);if(json===st.kept)return;
  // On page close a normal request may be cut off; keepalive lets it finish.
  void fetch(`/api/projects/${projectId}/autosave?key=${encodeURIComponent(k)}`,{method:'PUT',keepalive:json.length<60_000,credentials:'same-origin',headers:{'Content-Type':'application/json',...csrfHeader()},body:JSON.stringify({value:st.value??null})}).then(r=>{if(r.ok&&st.key===k)st.kept=json;else if(!r.ok)setFailed(true);},()=>setFailed(true));};
 useEffect(()=>{if(!ready||!key)return;const t=window.setTimeout(send,700);return()=>window.clearTimeout(t);},[value,ready,key,projectId,request]);// eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{if(!ready)return;const hide=()=>{if(document.visibilityState==='hidden')flush();};window.addEventListener('pagehide',flush);document.addEventListener('visibilitychange',hide);return()=>{window.removeEventListener('pagehide',flush);document.removeEventListener('visibilitychange',hide);};},[ready,projectId]);// eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{const st=latest.current;window.clearTimeout(st.retry);st.kept='';st.inFlight='';st.attempt=0;setFailed(false);},[key]);
 useEffect(()=>()=>window.clearTimeout(latest.current.retry),[]);
 return {failed};
}
let csrf:string|null=null;
/** The page's CSRF token, remembered from the app's own session call (see App.tsx api). */
export const setAutosaveCsrf=(token:string|null)=>{csrf=token;};
const csrfHeader=():Record<string,string>=>csrf?{'X-CSRF-Token':csrf}:{};
