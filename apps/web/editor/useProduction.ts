import {useCallback,useEffect,useRef,useState} from 'react';
import type {CollectionDraft,UploadItem} from '../simple/Cards';
import type {AutoRun,AutoSetup,DirectorChoices,DirectorModelList,Request,Style} from '../simple/model';
import {LAST_DIRECTOR_KEY} from '../simple/model';

const ACTIVE=new Set(['PREPARING','PRODUCING']);
export type Production=ReturnType<typeof useProduction>;

/**
 * The automatic-production state and every owner action of the Simple flow (ADR-030), shared by the editor workspace
 * (ADR-031). The server derives the state; actions refresh it. Nothing here decides for the owner.
 */
export function useProduction(projectId:string,request:Request,onChanged:()=>void){
 const [setup,setSetup]=useState<AutoSetup|null>(null),[choices,setChoices]=useState<DirectorChoices|null>(null),[busy,setBusy]=useState(''),[error,setError]=useState(''),[uploads,setUploads]=useState<UploadItem[]>([]);
 const [models,setModels]=useState<Record<string,DirectorModelList|undefined>>({});
 /** The file just dropped, played straight from this computer while the app imports and prepares it. */
 const [localPreview,setLocalPreview]=useState<{url:string;name:string}|null>(null);
 useEffect(()=>()=>{if(localPreview)URL.revokeObjectURL(localPreview.url);},[localPreview]);
 const loadModels=useCallback((provider:string,refresh=false)=>{void request<DirectorModelList>(`/api/providers/${provider}/models${refresh?'?refresh=1':''}`).then(list=>setModels(m=>({...m,[provider]:list})),e=>setModels(m=>({...m,[provider]:{provider,models:[],listedAt:'',error:e instanceof Error?e.message:'Could not list models.'}})));},[request]);
 const preparing=useRef(false),prepareFailed=useRef(false),styleSaved=useRef(false);
 const refresh=useCallback(async()=>{try{setSetup(await request<AutoSetup>(`/api/projects/${projectId}/auto`));}catch(e){setError(e instanceof Error?e.message:'Could not read this project.');}},[projectId,request]);
 const loadChoices=useCallback(async()=>{try{setChoices(await request<DirectorChoices>(`/api/projects/${projectId}/auto/providers`));}catch{/* the Director list shows empty */}},[projectId,request]);
 useEffect(()=>{setSetup(null);prepareFailed.current=false;styleSaved.current=false;void refresh();void loadChoices();},[refresh,loadChoices]);
 const uploading=uploads.some(u=>u.state==='waiting'||u.state==='uploading'),live=!!setup&&(ACTIVE.has(setup.simpleState)||setup.frames?.preparing||!!setup.importJob||uploading||(setup.recordings??[]).some(r=>r.included&&!r.frames.ready&&!r.frames.failed));
 useEffect(()=>{const t=setInterval(()=>void refresh(),live?2500:10000);return()=>clearInterval(t);},[refresh,live]);
 // Automatic, not a click: apply the workspace policies and prepare the frames locally once the recording is in.
 useEffect(()=>{
  if(!setup||preparing.current||prepareFailed.current||setup.evidenceClass!=='REAL_OWNER_MEDIA'||!setup.source||setup.importJob)return;
  // Rights under the workspace policy are recorded by this same step, so it must not wait for them (that was a deadlock).
  const waiting=(setup.recordings??[]).some(r=>r.included&&!r.frames.ready&&!r.frames.preparing&&!r.frames.failed);
  if(['NEEDS_RIGHTS','NEEDS_PRIVACY_REVIEW','PRODUCING','NEEDS_MORE_EVIDENCE'].includes(setup.simpleState)||!waiting)return;
  preparing.current=true;void request<AutoSetup>(`/api/projects/${projectId}/auto/prepare`,{method:'POST',body:'{}'}).then(setSetup,e=>{prepareFailed.current=true;setError(e instanceof Error?e.message:'Preparing the recording failed.');}).finally(()=>{preparing.current=false;});
 },[setup,projectId,request]);
 // The last failure's words, for callers that must show them (the Export box).
 const failure=useRef('');
 const act=async(name:string,work:()=>Promise<unknown>)=>{setBusy(name);setError('');failure.current='';try{await work();return true;}catch(e){const message=e instanceof Error?e.message:'That did not work.';failure.current=message;setError(message);return false;}finally{setBusy('');await refresh();onChanged();}};
 const post=(path:string,body:unknown)=>request(`/api/projects/${projectId}/auto${path}`,{method:'POST',body:JSON.stringify(body)});
 /** Several files: uploaded one after another (the server takes one upload at a time); a failed file never stops the others. */
 /** Pictures go to Media → Pictures (for films asked in the chat); they are never treated as recordings. */
 const uploadPhotos=async(images:File[])=>{
  window.dispatchEvent(new Event('avf-open-photos'));const failed:string[]=[];
  for(const file of images){try{const form=new FormData();form.append('file',file);await request(`/api/projects/${projectId}/photos`,{method:'POST',body:form});}catch(e){failed.push(`${file.name}: ${e instanceof Error?e.message:'could not be added'}`);}window.dispatchEvent(new Event('avf-photos-refresh'));}
  if(failed.length)setError(failed.join(' · '));
 };
 const uploadFiles=(files:File[])=>{
  const images=files.filter(f=>/\.(png|jpe?g|webp|bmp)$/i.test(f.name));if(images.length)void uploadPhotos(images);
  const valid=files.filter(f=>/\.(mp4|mkv|mov|webm)$/i.test(f.name)),skipped=files.filter(f=>!valid.includes(f)&&!images.includes(f));
  if(skipped.length)setError(`Skipped ${skipped.map(f=>f.name).join(', ')}: choose MP4, MKV, MOV or WebM videos, or PNG, JPG or WebP photos.`);
  if(!valid.length)return;
  setLocalPreview({url:URL.createObjectURL(valid[0]),name:valid[0].name});
  const items=valid.map(f=>({key:`${f.name}:${f.size}:${f.lastModified}:${Math.random()}`,name:f.name,state:'waiting' as const}));
  setUploads(u=>[...u.filter(x=>x.state!=='done'),...items]);
  void (async()=>{for(const [i,file] of valid.entries()){const key=items[i].key;setUploads(u=>u.map(x=>x.key===key?{...x,state:'uploading'}:x));
   for(let attempt=0;;attempt++){try{const form=new FormData();form.append('file',file);await request(`/api/projects/${projectId}/import`,{method:'POST',body:form});setUploads(u=>u.map(x=>x.key===key?{...x,state:'done'}:x));break;}
    catch(e){const message=e instanceof Error?e.message:'Upload failed.';if(/UPLOAD_BUSY|current recording upload/i.test(message)&&attempt<60){await new Promise(r=>setTimeout(r,2000));continue;}setUploads(u=>u.map(x=>x.key===key?{...x,state:'failed',error:message}:x));break;}}
   void refresh();onChanged();}})();
 };
 const actions={
  uploadFiles,
  saveCollection:(items:CollectionDraft[])=>act('collection',()=>post('/collection',{items})),
  /** Delete a video / recording from the project. */
  removeSource:(sourceId:string)=>act('remove',async()=>{await request(`/api/projects/${projectId}/sources/${sourceId}/remove`,{method:'POST',body:'{}'});await refresh();onChanged();window.dispatchEvent(new Event('avf-photos-refresh'));}),
  retryPrepare:(sourceId?:string)=>{prepareFailed.current=false;return act(sourceId?'retry':'prepare',()=>post('/prepare',sourceId?{retry:sourceId}:{}));},
  confirmRights:(remember:boolean)=>act('rights',()=>post('/rights',{confirmed:true,rememberForWorkspace:remember})),
  saveStyle:(style:Omit<Style,'savedAt'>)=>{try{localStorage.setItem(LAST_DIRECTOR_KEY,JSON.stringify({provider:style.provider,effort:style.effort??null}));}catch{/* private mode */}styleSaved.current=true;return act('style',()=>post('/style',style));},
  prove:(provider:string,model:string)=>act('prove',async()=>{const out=await request<{status:string;detail?:string}>('/api/native/live-proof',{method:'POST',body:JSON.stringify({provider,model})});await loadChoices();if(out.status!=='PASSED')throw new Error(`The live test with ${model} did not pass${out.detail?`: ${out.detail}`:'.'} The previous model stays in use.`);}),
  produce:(remember:boolean)=>act('produce',()=>post('/start',{confirmedSharing:true,rememberProvider:remember})),
  resume:(r:AutoRun)=>act('resume',()=>post(`/${r.id}/resume`,{})),
  cancel:(r:AutoRun)=>act('cancel',()=>post(`/${r.id}/cancel`,{})),
  extend:(r:AutoRun)=>act('extend',()=>post(`/${r.id}/extend`,{confirmedSharing:true})),
  revise:(r:AutoRun,feedback:string)=>act('revise',()=>post(`/${r.id}/revise`,{feedback})),
  approve:(r:AutoRun)=>act('approve',async()=>{const state=await request<{versions:{render:{assetId:string;assetHash:string}|null}[]}>(`/api/projects/${projectId}/approvals`),found=state.versions.find(v=>v.render?.assetId===r.previewAssetId);if(!found?.render)throw new Error('This preview is still being registered. Try again in a moment.');await post(`/${r.id}/approve`,{assetHash:found.render.assetHash,watched:true,listened:true});}),
 };
 // A style saved a moment ago (e.g. the chat's "no voice") is not in setup yet; it must never be
 // replaced by the default style when a video is started right after it.
 return {setup,choices,models,loadModels,busy,error,setError,uploads,localPreview,refresh,loadChoices,act,actions,request,styleSaved:()=>styleSaved.current,lastError:()=>failure.current};
}
