import {randomUUID} from 'node:crypto';
import {copyFile} from 'node:fs/promises';
import {join} from 'node:path';
import {Store,hashJson} from '../core/store.js';
import {AppError,type Job} from '../core/contracts.js';
import {commitFile,contained,hashFile,probe,run,tools} from '../core/media.js';
import {normalizeStoredSource} from '../core/import-source.js';
import {assertVersionTrustCurrent,getVersionCompileContext} from '../core/trust.js';
import {renderBrand} from '../core/brand.js';
import {getRenderPlaybackMaps} from '../core/playback.js';
import {compileTimeline} from '../timeline/compile.js';
import {renderTimeline} from '../renderer/render.js';
import {serveRenderAssets} from '../core/render-server.js';
import type {NativeAttachment} from '../director/transport.js';
import {renderScene} from './render.js';
import {technicalReview,visualReview} from './review.js';
import {generateFootage,type VideoConfig} from './provider.js';
import {sceneRecord,sceneRecords,patchScene,sceneSettings,reserveSceneSpend,sceneSpend,type SceneRecord} from './store.js';

const secretRoots=new WeakMap<Store,string>();
export function configureScenes(store:Store,root:string){secretRoots.set(store,root);}
function allowed(store:Store,r:SceneRecord,signal?:AbortSignal){if(signal?.aborted||!sceneSettings(store,r.projectId).enabled)throw new AppError('CANCELLED','Missing-scene creation stopped; no new generation request will be dispatched.',409);assertVersionTrustCurrent(store,r.projectId,r.baseVersionId);}
function referenceAsset(store:Store,r:SceneRecord,id:string){const evidence=r.context.evidence.find(e=>e.id===id&&e.kind==='IMAGE'&&e.egressApprovalId&&e.privacyApprovalId);if(!evidence)throw new AppError('SCENE_REFERENCE_UNVERIFIED','Use a supplied, sanitized and shared reference image.');const row=store.db.prepare('SELECT id FROM assets WHERE sha256=?').get(evidence.artifactSha256);if(!row)throw new AppError('SCENE_REFERENCE_MISSING','The real reference image is no longer available.');const a=store.asset(String(row.id));if(a.mime!=='image/png')throw new AppError('SCENE_REFERENCE_FORMAT','The supplied sanitized reference must be PNG.');return a;}
async function references(store:Store,r:SceneRecord){const results:NativeAttachment[]=[];for(const id of r.plan.references){const e=r.context.evidence.find(e=>e.id===id);if(e?.kind!=='IMAGE')continue;const a=referenceAsset(store,r,id);await contained(join(store.root,'assets'),a.path);if(await hashFile(a.path)!==a.sha256)throw new AppError('SCENE_REFERENCE_CHANGED','Scene evidence changed.');results.push({evidenceId:id,path:a.path,sha256:a.sha256});}if(!results.length)throw new AppError('SCENE_VISUAL_REFERENCE_MISSING','No actual image supports this explanation; obtain factual material first.');return results;}
async function genuineCandidate(store:Store,r:SceneRecord,output:string,signal?:AbortSignal){
 const selected=r.plan.recording;if(!selected)throw new AppError('SCENE_RECORDING_MISSING','No real recording range is supplied.');const source=store.sources(r.projectId).find(s=>s.id===selected.sourceId);if(!source||selected.outUs>source.durationUs||selected.outUs<=selected.inUs)throw new AppError('SCENE_RECORDING_RANGE','The genuine recording range is invalid.');
 const duration=r.plan.durationSeconds*1e6,rate=(selected.outUs-selected.inUs)/duration;if(rate<.25||rate>4)throw new AppError('SCENE_RECORDING_DURATION','Choose a real clip with a duration that fits without excessive speed changes.');
 const plan={schemaVersion:'1.0' as const,evidenceClass:store.project(r.projectId).evidenceClass,projectId:r.projectId,title:r.plan.title,segments:[{assetId:source.id,inUs:selected.inUs,outUs:selected.outUs,rate}],highlights:[],width:1280 as const,height:720 as const,fps:30 as const},context=getVersionCompileContext(store,r.projectId,r.baseVersionId),compiled=compileTimeline(plan,[source],context),maps=await getRenderPlaybackMaps(store,r.projectId,compiled),brand=renderBrand(r.brand),ids=[source.id,...(brand?.logoAssetId?[brand.logoAssetId]:[])],assets=await serveRenderAssets(store,ids,maps.aliases);
 try{await renderTimeline({plan,sourceMetadata:[source],compileContext:context,assetUrls:assets.urls,assetSizes:{[source.id]:{width:source.width,height:source.height}},playbackMaps:maps.playbackMaps,brand,renderScale:1.5,outputPath:output,managedRoot:store.root,signal});}finally{await assets.close();}
}
/** All generated assets pass technical AND actual native visual review before being exposed as accepted sources. */
export async function executeMissingScene(store:Store,job:Job,signal?:AbortSignal,onStage?:(s:string)=>void){
 let r=sceneRecord(store,job.projectId,String(job.payload.sceneId));allowed(store,r,signal);const limit=Math.min(r.settings.maxAttempts,sceneSettings(store,r.projectId).maxAttempts);
 if(r.attempts>=limit)throw new AppError('SCENE_RETRY_LIMIT','Scene creation reached its configured limit.',409);
 const referenceImages=await references(store,r),provider=(r.provider as {video:VideoConfig|null}).video;
 // A reservation with no prediction id is an ambiguous metered dispatch. Never send a second request in its place.
 const uncertain=sceneSpend(store,r.projectId).records.find(x=>x.sceneId===r.id&&x.state==='UNKNOWN'&&!x.predictionId);if(uncertain){patchScene(store,r.projectId,r.id,{status:'UNRESOLVED',error:'SCENE_PROVIDER_RECONCILIATION_REQUIRED'});throw new AppError('SCENE_PROVIDER_RECONCILIATION_REQUIRED','The earlier paid request is ambiguous. Its reservation is retained; no paid retry is permitted.',409);}
 const cached=job.payload.regenerate?null:sceneRecords(store,r.projectId).find(s=>s.id!==r.id&&s.cacheKey===r.cacheKey&&s.status==='ACCEPTED'&&s.assetId&&s.settings.enabled);
 if(cached){const a=store.asset(cached.assetId!);if(await hashFile(await contained(join(store.root,'assets'),a.path))===a.sha256){patchScene(store,r.projectId,r.id,{status:'ACCEPTED',assetId:a.id,review:cached.review,technical:cached.technical,error:null});return;}}
 for(let attempt=r.attempts;attempt<limit;attempt++){
  allowed(store,r,signal);r=patchScene(store,r.projectId,r.id,{attempts:attempt+1,status:'GENERATING',error:null});let fallback=r.plan.method==='AI_FOOTAGE';/* Generated footage is never used; it becomes a graphic card */
  try{
   let imageId:string|undefined,videoId:string|undefined;
   if(r.plan.method==='VERIFIED_SCREENSHOT')imageId=referenceAsset(store,r,r.plan.referenceEvidenceId!).id;
   if(r.plan.method==='AI_FOOTAGE'&&!fallback&&attempt===0){
    try{
     const current=sceneSettings(store,r.projectId);if(!provider||current.allowedContent!=='GRAPHICS_AI'||!current.allowMediaEgress||!r.settings.allowMediaEgress)throw new AppError('SCENE_AI_UNAVAILABLE','AI footage is unavailable; using a referenced explanatory graphic.');
     const ref=referenceAsset(store,r,r.plan.referenceEvidenceId!),boundary=r.plan.boundaryEvidenceId?referenceAsset(store,r,r.plan.boundaryEvidenceId).id:undefined;
     onStage?.('Reviewing the cinematic reference before generation');const review=await visualReview(store,r,referenceImages,'REFERENCE',signal);if(!review.accepted)throw new AppError('SCENE_REFERENCE_REJECTED','The reference is unsuitable for a professional cinematic insert.');allowed(store,r,signal);
     const root=secretRoots.get(store)??process.cwd(),prior=sceneSpend(store,r.projectId).records.find(x=>x.sceneId===r.id&&['RESERVED','UNKNOWN'].includes(String(x.state))&&x.predictionId),reservationId=prior?String(prior.id):reserveSceneSpend(store,r,provider.maxChargeMicrousd),raw=join(store.root,'staging',`${randomUUID()}.mp4`);
     onStage?.('Generating reference-guided illustrative footage');const provenance=await generateFootage(store,{config:provider,reservationId,referenceId:ref.id,boundaryId:boundary,prompt:`${r.plan.shotPrompt}. Short simple shot, controlled camera, preserve reference composition and lighting. No text, logos, product UI, prices or trading results.`,duration:r.plan.durationSeconds,output:raw,root,signal,predictionId:prior?String(prior.predictionId):undefined,beforeDispatch:()=>allowed(store,r,signal),onPrediction:id=>patchScene(store,r.projectId,r.id,{provider:{...r.provider as object,predictionId:id,reservationId}})});
     const native=await probe(raw,signal);if(native.durationUs<r.plan.durationSeconds*1e6-40_000)throw new AppError('SCENE_VIDEO_TOO_SHORT','Provider footage is shorter than the planned explanation.');
     const asset=await commitFile(store,raw,'video/mp4',{kind:'MISSING_SCENE_UNREVIEWED_FOOTAGE',sceneId:r.id,provenance});videoId=asset.id;patchScene(store,r.projectId,r.id,{referenceAssetId:ref.id,provider:{...r.provider as object,provenance}});
    }catch(e){if(signal?.aborted)throw e;allowed(store,r,signal);fallback=true;store.audit('MISSING_SCENE_GRAPHIC_FALLBACK',{sceneId:r.id,reason:e instanceof AppError?e.code:'SCENE_VIDEO_FAILED'});}
   }
   const raw=join(store.root,'staging',`${randomUUID()}.scene.mp4`),candidate=join(store.root,'staging',`${randomUUID()}.scene.mp4`),brand=renderBrand(r.brand);
   onStage?.(fallback?'Rendering a factual graphic replacement':'Rendering the scene at delivery resolution');
   if(r.plan.method==='GENUINE_RECORDING')await genuineCandidate(store,r,raw,signal);else await renderScene(store,{scene:r.plan,brand,width:1920,height:1080,frames:Math.round(r.plan.durationSeconds*30)},raw,{image:imageId,video:videoId,logo:brand?.logoAssetId},signal);
   // Pin cadence, color tags and silence before technical/visual acceptance. Generated footage audio never replaces the project's voice.
   const native=await tools();await run(native.ffmpeg,['-nostdin','-v','error','-protocol_whitelist','file,pipe','-i',raw,'-t',String(Math.round(r.plan.durationSeconds*30)/30),'-an','-vf','fps=30,scale=1920:1080:flags=lanczos:out_color_matrix=bt709','-c:v','libx264','-preset','medium','-crf','18','-pix_fmt','yuv420p','-color_primaries','bt709','-color_trc','bt709','-colorspace','bt709','-color_range','tv','-map_metadata','-1','-movflags','+faststart','-n',candidate],{signal,timeoutMs:10*60_000});
   allowed(store,r,signal);onStage?.('Checking complete decode, readability, flicker, motion and style');const candidateAsset=await commitFile(store,candidate,'video/mp4',{kind:'MISSING_SCENE_CANDIDATE',sceneId:r.id,attempt:attempt+1});r=patchScene(store,r.projectId,r.id,{candidates:[...(r.candidates??[]),{attempt:attempt+1,assetId:candidateAsset.id}]});const measured=await technicalReview(store,r,candidateAsset.path,signal);r=patchScene(store,r.projectId,r.id,{technical:measured.technical,status:'REVIEWING'});const reviewed=await visualReview(store,r,[...measured.attachments,...referenceImages],'CANDIDATE',signal);patchScene(store,r.projectId,r.id,{review:reviewed});if(!reviewed.accepted)throw new AppError('SCENE_QUALITY_FAILED',reviewed.review.findings.join(' ')||'The candidate failed professional visual review.');
   allowed(store,r,signal);const asset=store.asset(candidateAsset.id);store.db.prepare('UPDATE assets SET json=? WHERE id=?').run(JSON.stringify({kind:'MISSING_SCENE_ACCEPTED',sceneId:r.id,cacheKey:r.cacheKey,method:fallback?'GRAPHIC_FALLBACK':r.plan.method,rights:r.plan.method==='AI_FOOTAGE'&&!fallback?'CONFIGURED_PROVIDER_RIGHTS':'LOCAL_RENDER_FROM_APPROVED_REFERENCES',review:reviewed,technical:measured.technical}),asset.id);
   const source=await normalizeStoredSource(store,r.projectId,asset.id,`Created scene: ${r.plan.title}`,signal,onStage);if(!source.generatedScene)store.db.prepare('UPDATE project_sources SET json=? WHERE project_id=? AND asset_id=?').run(JSON.stringify({...source,generatedScene:{plan:r.plan,brand,graphic:(!imageId&&!videoId&&r.plan.method!=='GENUINE_RECORDING')}}),r.projectId,asset.id);patchScene(store,r.projectId,r.id,{status:'ACCEPTED',assetId:asset.id,review:reviewed,error:null,candidates:(r.candidates??[]).map(c=>c.assetId===asset.id?{...c,review:reviewed,technical:measured.technical}:c)});return;
  }catch(e){const cancelled=signal?.aborted||!sceneSettings(store,r.projectId).enabled,code=e instanceof AppError?e.code:'SCENE_CREATION_FAILED';r=patchScene(store,r.projectId,r.id,{status:cancelled?'CANCELLED':'UNRESOLVED',error:code,candidates:(r.candidates??[]).map(c=>c.attempt===attempt+1?{...c,error:code,review:r.review,technical:r.technical}:c)});if(cancelled||code==='SCENE_REVIEW_UNAVAILABLE'||code==='SCENE_REVIEW_CONSENT_REQUIRED'||attempt+1>=limit)throw e;onStage?.('Retrying the failed candidate within the configured scene limit');}
 }
}
