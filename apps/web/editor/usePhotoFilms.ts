import {useCallback,useEffect,useState} from 'react';
import type {Request} from '../simple/model';

export type Purpose='TRAILER'|'PRODUCT'|'MOTIVATION'|'PROMO';
export type Aspect='16:9'|'9:16'|'1:1'|'4:5';
export type Photo={id:string;name:string;assetId:string;thumbId:string;width:number;height:number;accent:string};
/** Imported AI footage (Media → AI footage): backgrounds and extra scenes only, checked locally for text. */
export type FootageClip={id:string;name:string;assetId:string;thumbId:string;seconds:number;usable:boolean;reason:string|null;provenance:{tool:string;date:string;rights:string};check:'PASSED'|'TEXT_FOUND'|'UNAVAILABLE';generated:{prompt:string;seed:number;model:string;device:string;tookSeconds:number}|null};
/** The local video generator (OpenVINO GenAI + LTX-Video): installed on the owner's acceptance of the model's licence. */
export type VideoGen={state:'NOT_INSTALLED'|'INSTALLING'|'READY'|'FAILED';stage:string|null;error:string|null;acceptedAt:string|null;installedAt:string|null;packages:string[];speed:string|null;sizes:string[];model:{repo:string;name:string;engine:string;licence:string;url:string}};
export type Film={id:string;purpose:Purpose;aspect:Aspect;instruction:string|null;createdAt:string;startedAt?:string;status:'QUEUED'|'RUNNING'|'READY'|'FAILED'|'CANCELLED';jobId:string|null;error:string|null;
 plannedBy?:'DIRECTOR'|'LOCAL';director?:string|null;note?:string;photosSeen?:number;batchId?:string;variant?:number;variants?:number;concept?:string|null;look?:string|null;chosen?:boolean;
 plan?:{title:string;tagline:string|null;logline?:string;flow?:Array<{photo:number;beat:string;why:string;scene?:string}>;shape?:string;hook?:string};music?:{title:string;creator:string;attribution:string;trackId?:string;start?:number;source?:string;mood?:string|null;license?:string|null;titleHitMs?:number|null;why?:string|null}|null;noMusic?:boolean;
 /** Ids the owner's words forbid, and the built-in self-check of the finished film. */ forbidden?:string[];selfCheck?:{at:string;pass:number;fail:number;fixed:string[];items:Array<{id:string;label:string;status:'PASS'|'FAIL';severity:'MAJOR'|'MINOR';detail:string}>}|null;
 /** The style family, the Director's treatment and the studio gate's scores (0-10, bar 7). */
 family?:string|null;treatment?:{concept:string;family:string;arc:string;music:string;signature:string}|null;
 studio?:{bar:number;scores:Record<string,number>;before?:Record<string,number>|null;verdict:'SHIP'|'FIX';below:string[];applied:string[];note:string;by:string|null;pass:'FIRST'|'AFTER_FIX'}|null;
 sounds?:Array<{seconds:number;sound:string;source:string;weight?:string}>;loudness?:{integratedLufs:number|null;truePeakDbtp:number|null;lra:number|null}|null;
 result:{assetId:string;width:number;height:number;bytes:number;seconds:number}|null;aiCost?:{usd:number;actual:boolean}|null;addedSourceId?:string|null;percent:number|null;stage:string|null;batchStage?:string|null;timings?:{prepare?:number;music?:number;render?:number;total?:number};jobStartedAt?:string|null;adding:'RUNNING'|'DONE'|'FAILED'|null;
 /** v3: how this version was made, what it used, and what was not possible (with why). */
 mode?:'PLAN'|'RERENDER';parentId?:string|null;change?:string|null;techniques?:{requested:string[];used:string[];notPlaced:Array<{id:string;reason:string}>};tuneText?:string|null;posterId?:string|null;
 limited?:string|null;notes?:string[];motion?:string[];footageNote?:string|null;estimateSeconds?:number|null;shape?:string|null;hook?:string|null;scenes?:number|null;resumable?:boolean;contentType?:string|null;
 /** The review loop (moving preview with sound, checks, the Director's critique, checked again), the measured quality and the recommendation. */
 reviewReport?:{status:'PASSED'|'ISSUES'|'NOT_REVIEWED';rounds:number;faults:Array<{scene:number|null;id:string|null;kind:string;severity:'MAJOR'|'MINOR';problem:string;source:'LOCAL'|'DIRECTOR'}>;fixed:string[];director:string|null;note:string;previewAssetId:string|null;unfixed?:Array<{scene:number|null;id:string|null;kind:string;problem:string;reason:string}>}|null;
 quality?:{score:number;parts:Record<string,number>;director?:{score:number;reason:string}|null}|null;recommended?:boolean;locked?:string[];reuse?:{chunks:number;reused:number}|null;
 /** A revision of named ranges: each request done / not done, and what changed unasked. */
 revision?:{results?:Array<{n:number;text:string;kind:string;status:'PLANNED'|'DONE'|'NOT_DONE';change:string;reason:string|null}>;unrequested?:string[];guard?:string[]}|null};
/** Every finished render of the project, newest first: appended by each request, never replaced. */
export type Version={versionId:string;batchId:string|null;timestamp:string;styleName:string;title:string|null;aspectRatio:Aspect;purpose:Purpose;seconds:number;videoUrl:string;posterUrl?:string|null;change?:string|null;width?:number;height?:number;score?:number|null;recommended?:boolean};
export type View={photos:Photo[];films:Film[];versions?:Version[];footage?:FootageClip[];generating?:Array<{id:string;stage:string;prompt:string}>};
export const ACTIVE=new Set(['QUEUED','RUNNING']);
export const PURPOSE_INFO:Record<Purpose,[string,string]>={TRAILER:['Trailer','Cinematic, dramatic, big title'],PRODUCT:['Product','Clear: what it is and why it matters'],MOTIVATION:['Motivation','Inspiring words that build emotion'],PROMO:['Promo','Fast, bold and eye-catching']};
export const span=(s:number)=>s<60?`${Math.max(0,Math.round(s))} s`:`${Math.floor(s/60)} min ${Math.round(s%60)} s`;
/** Versions made together, newest request first. */
export const batchesOf=(films:Film[])=>{const map=new Map<string,Film[]>();for(const f of films){const k=f.batchId??f.id;map.set(k,[...(map.get(k)??[]),f]);}
 return [...map.values()].map(list=>list.sort((a,b)=>(a.variant??0)-(b.variant??0))).sort((a,b)=>b[0].createdAt.localeCompare(a[0].createdAt));};
export const fileName=(f:Film)=>`${(f.plan?.title??'film').replace(/[^\p{L}\p{N}]+/gu,'-').replace(/^-|-$/g,'')||'film'}-${(f.concept??f.purpose).replace(/[^\p{L}\p{N}]+/gu,'-').toLowerCase()}${f.result&&Math.min(f.result.width,f.result.height)>=2000?'-4k':''}.mp4`;

/**
 * Overall progress of one request (all its versions): planning steps first, then each version in turn.
 * Stage texts come from the server job: "Sharpening photo …", "The Director is looking …", "Preparing …", "Version i of N · … · p %".
 */
export function batchProgress(list:Film[]){
 const any=list.find(f=>f.batchStage)??null,stage=any?.batchStage??'',n=list.length,v=/^Version (\d+) of (\d+) · (.+?) · (.+?) · (\d{1,3}) ?%\s*$/.exec(stage),pctAtEnd=/(\d{1,3}) ?%\s*$/.exec(stage);
 const step=!stage?'WAITING':/Sharpening/i.test(stage)?'SHARPEN':/Director is (looking|revising)|Checking the AI Director|too much like|Placing the techniques/i.test(stage)?'PLAN':/Preparing|Repairing the page|review/i.test(stage)?'PREPARE':v?'RENDER':'WAITING';
 const version=v?Number(v[1]):0,inVersion=v?Number(v[5]):0;
 const overall=v?Math.round(16+((version-1)+inVersion/100)*84/n):pctAtEnd?Math.min(16,Number(pctAtEnd[1])):0;
 const started=any?.jobStartedAt??list.find(f=>f.startedAt)?.startedAt??null;
 return {step,version,inVersion,overall,label:v?`${v[3]} — ${v[4]}`:stage.replace(/ ?· ?\d{1,3} ?%\s*$/,''),started};
}

export function usePhotoFilms(projectId:string,request:Request){
 const [view,setView]=useState<View|null>(null),[busy,setBusy]=useState(''),[error,setError]=useState(''),[upload,setUpload]=useState<{done:number;total:number}|null>(null);
 const load=useCallback(async()=>{try{setView(await request<View>(`/api/projects/${projectId}/photos`));}catch(e){setError(e instanceof Error?e.message:'Could not read the photos.');}},[projectId,request]);
 useEffect(()=>{void load();const again=()=>void load();window.addEventListener('avf-photos-refresh',again);return()=>window.removeEventListener('avf-photos-refresh',again);},[load]);
 const running=!!view?.films.some(f=>ACTIVE.has(f.status)||f.adding==='RUNNING')||!!view?.generating?.length;
 useEffect(()=>{if(!running)return;const t=setInterval(()=>void load(),1500);return()=>clearInterval(t);},[running,load]);
 const act=async(name:string,work:()=>Promise<unknown>)=>{setBusy(name);setError('');try{await work();return true;}catch(e){setError(e instanceof Error?e.message:'That did not work.');return false;}finally{setBusy('');await load();}};
 const post=(path:string,body:unknown='{}')=>request(`/api/projects/${projectId}${path}`,{method:'POST',body:typeof body==='string'?body:JSON.stringify(body)});
 const actions={
  add:async(files:File[])=>{
   const images=files.filter(f=>/\.(png|jpe?g|webp|bmp)$/i.test(f.name));if(files.length&&!images.length){setError('Choose PNG, JPG, WebP or BMP images.');return;}if(!images.length)return;
   setError('');setUpload({done:0,total:images.length});
   for(const [i,file] of images.entries()){try{const form=new FormData();form.append('file',file);setView(await request<View>(`/api/projects/${projectId}/photos`,{method:'POST',body:form}));}catch(e){setError(`${file.name}: ${e instanceof Error?e.message:'could not be added'}`);}setUpload({done:i+1,total:images.length});}
   setUpload(null);
  },
  move:(id:string,by:number)=>{if(!view)return;const ids=view.photos.map(p=>p.id),i=ids.indexOf(id),j=i+by;if(j<0||j>=ids.length)return;[ids[i],ids[j]]=[ids[j],ids[i]];void act('order',()=>post('/photos/order',{ids}));},
  remove:(id:string)=>void act('rm',()=>post(`/photos/${id}/remove`)),
  cancel:(list:Film[])=>{const f=list.find(x=>ACTIVE.has(x.status));if(!f)return;void act('cancel',()=>f.status==='RUNNING'&&f.jobId?request(`/api/jobs/${f.jobId}/cancel`,{method:'POST',body:'{}'}):post(`/photo-films/${f.id}/cancel`));},
  choose:(f:Film)=>void act('choose',()=>post(`/photo-films/${f.id}/choose`)),
  addToVideos:(f:Film)=>void act('add',()=>post(`/photo-films/${f.id}/add`)),
  /** A paused version continues from its kept plan and render parts (no new AI call). */
  resume:(f:Film)=>void act('resume',()=>f.jobId?request(`/api/jobs/${f.jobId}/resume`,{method:'POST',body:'{}'}):Promise.resolve()),
  /** v3: changes to a finished version — each one appends a new version (nothing is replaced). */
  revise:(id:string,feedback:string,opts:{techniques?:string[];review?:boolean;locked?:string[]}={})=>act('revise',()=>post(`/photo-films/${id}/revise`,{feedback,techniques:opts.techniques??[],review:opts.review!==false,locked:opts.locked??null})),
  /** Scenes the owner locks: no revision or review changes them. */
  lock:(id:string,ids:string[])=>act('lock',()=>post(`/photo-films/${id}/locks`,{ids})),
  tune:(id:string,settings:Record<string,unknown>)=>act('tune',()=>post(`/photo-films/${id}/tune`,{settings})),
  cutdown:(id:string,seconds:number,aspect:Aspect|null)=>act('cutdown',()=>post(`/photo-films/${id}/cutdown`,{seconds,aspect})),
  music:(id:string,body:{query?:string|null;trackId?:string|null;energy?:string|null;start?:number|null})=>act('music',()=>post(`/photo-films/${id}/music`,{query:body.query??null,trackId:body.trackId??null,energy:body.energy??null,start:body.start??null})),
  exportFilm:(id:string,body:{resolution:'1080'|'1440'|'2160';maxTextQuality?:boolean;fps?:'24'|'30'|'60'|null;codec?:'H264'|'H265'|null})=>act('export',()=>post(`/photo-films/${id}/export`,{resolution:body.resolution,maxTextQuality:!!body.maxTextQuality,fps:body.fps??null,codec:body.codec??null})),
  edit:(id:string,body:{scenes:unknown[];tune:Record<string,unknown>;title?:string|null;cta?:string|null})=>act('edit',()=>post(`/photo-films/${id}/edit`,{scenes:body.scenes,tune:body.tune,title:body.title??null,cta:body.cta??null})),
  /** The owner's own music for a film: imported (owner-supplied), then measured; returns its track id. */
  uploadMusic:async(file:File)=>{const form=new FormData();form.append('metadata',JSON.stringify({title:file.name.replace(/\.[a-z0-9]+$/i,'').slice(0,200)||'My music',creator:'Owner',tags:['owner'],ownerSupplied:true,ownerStatement:'Owner-supplied music for a photo film; the owner confirms it may be used in this project.'}));form.append('audio',file);
   const out=await request<{item:{id:string}}>(`/api/projects/${projectId}/music/import`,{method:'POST',body:form});return out.item.id;},
  addFootage:(file:File,tool:string,rights:string)=>act('footage',async()=>{const form=new FormData();form.append('tool',tool);form.append('rights',rights);form.append('file',file);await request(`/api/projects/${projectId}/footage`,{method:'POST',body:form});}),
  removeFootage:(id:string)=>void act('footage-rm',()=>post(`/footage/${id}/remove`)),
  /** The local video generator: its state, its installation (the owner accepts the model's licence) and a generation. */
  videogen:()=>request<VideoGen>('/api/videogen'),
  installVideogen:()=>act('videogen-install',()=>request('/api/videogen/install',{method:'POST',body:JSON.stringify({acceptLicence:true})})),
  generate:(body:{prompt:string;seconds:number;size:string})=>act('generate',()=>post('/footage/generate',body)),
 };
 return {view,busy,error,setError,upload,actions,reload:load};
}
export type PhotoFilmsState=ReturnType<typeof usePhotoFilms>;
