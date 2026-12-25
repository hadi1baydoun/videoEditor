import {randomUUID} from 'node:crypto';
import {Store,hashJson,now} from '../core/store.js';
import {AppError,type EditPlan} from '../core/contracts.js';
import {compileTimeline} from '../timeline/compile.js';
import type {CompileContext} from '../timeline/types.js';
import {assertVersionTrustCurrent,getVersionCompileContext} from '../core/trust.js';
import {productionForVersion} from '../director/records.js';
import {ProductionSchema,type Production} from '../director/schemas.js';
import {migrateScenes,sceneRecords,sceneSpend,type SceneRecord} from './store.js';

const sceneCueId=(id:string,i:number)=>{const h=hashJson({id,i,kind:'scene-music-split'});return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;};
export interface InsertSnapshot {sceneId:string;cacheKey:string;plan:SceneRecord['plan'];anchor:SceneRecord['anchor'];assetId:string;assetSha256:string;durationUs:number;reviewHash:string;settings:SceneRecord['settings'];provider:unknown;costs:unknown}
export interface SceneVersion {baseVersionId:string;planHash:string;productionHash:string|null;production:Production|null;inserts:InsertSnapshot[];contentHash:string;createdAt:string}
/** Reproduces inserts on canonical segments; source-time privacy/cleanup paths remain untouched. */
export function compileSceneInserts(store:Store,projectId:string,base:EditPlan,production:Production|null,inserts:InsertSnapshot[],context:CompileContext){
 if(base.operations?.some(op=>op.op.startsWith('source.')||op.op.startsWith('transition.')))throw new AppError('SCENE_TIMELINE_FORMAT','Create missing scenes requires the current Director V2 segment timeline.');
 const compiled=compileTimeline(base,store.sources(projectId),context),placements=new Map<number,InsertSnapshot[]>();
 for(const insert of inserts){
  const matches=compiled.map.map((clip,index)=>({clip,index})).filter(({clip})=>clip.assetId===insert.anchor.sourceId&&clip.inUs<insert.anchor.endUs);
  if(!matches.length)throw new AppError('SCENE_ANCHOR_REMOVED','The Director removed the scene used for this insert. Revise its placement.');
  let index=matches.at(-1)!.index,boundary=compiled.map[index].outputEndFrame;
  // Never interrupt an existing spoken sentence; move to the first following source clip boundary that clears it.
  const overlapping=production?.segments.filter(s=>s.outputStartUs<Math.round(boundary/30*1e6)&&s.outputEndUs>Math.round(boundary/30*1e6))??[];
  if(overlapping.length){const end=Math.max(...overlapping.map(s=>s.outputEndUs)),next=compiled.map.findIndex((c,i)=>i>=index&&c.outputEndFrame>=end/1e6*30);if(next>=0)index=next;}
  const list=placements.get(index)??[];list.push(insert);placements.set(index,list);
 }
 const additions:Array<{at:number;duration:number;insert:InsertSnapshot;start:number}>=[],segments:EditPlan['segments']=[];let added=0;
 for(const [i,segment]of base.segments.entries()){segments.push(structuredClone(segment));for(const insert of placements.get(i)??[]){const at=Math.round(compiled.map[i].outputEndFrame/30*1e6),duration=Math.round(insert.durationUs/1e6*30)/30*1e6,start=Math.round(at+added);additions.push({at,duration:Math.round(duration),insert,start});segments.push({assetId:insert.assetId,inUs:0,outUs:insert.durationUs,rate:1});added+=Math.round(duration);}}
 const shift=(t:number,end=false)=>Math.round(t+additions.filter(a=>end?a.at<t:a.at<=t).reduce((n,a)=>n+a.duration,0));
 const operations:NonNullable<EditPlan['operations']>=[];
 for(const operation of base.operations??[]){const params=operation.params;if('startUs' in params&&'endUs' in params){
  const boundaries=[params.startUs,...new Set(additions.filter(a=>a.at>params.startUs&&a.at<params.endUs).map(a=>a.at)),params.endUs];
  for(let i=0;i<boundaries.length-1;i++){const p={...params,startUs:shift(boundaries[i]),endUs:shift(boundaries[i+1],true)};if('keys'in p&&Array.isArray(p.keys)){const original=p.keys as Array<{atUs:number;rect:{x:number;y:number;w:number;h:number;space:'source_normalized';transformVersion:'1'}}>;const at=(time:number)=>{const next=original.findIndex(k=>k.atUs>=time);if(next<=0)return original[next===0?0:original.length-1].rect;const a=original[next-1],b=original[next],fraction=(time-a.atUs)/(b.atUs-a.atUs);return {...a.rect,x:a.rect.x+(b.rect.x-a.rect.x)*fraction,y:a.rect.y+(b.rect.y-a.rect.y)*fraction,w:a.rect.w+(b.rect.w-a.rect.w)*fraction,h:a.rect.h+(b.rect.h-a.rect.h)*fraction};};p.keys=[{atUs:p.startUs,rect:at(boundaries[i])},...original.filter(k=>k.atUs>boundaries[i]&&k.atUs<boundaries[i+1]).map(k=>({...k,atUs:shift(k.atUs)})),{atUs:p.endUs,rect:at(boundaries[i+1])}];}operations.push({...operation,id:i?`${operation.id}-part${i}`:operation.id,params:p} as typeof operation);}
 }else operations.push(structuredClone(operation));}
 const timeline:EditPlan={...base,segments,highlights:base.highlights.flatMap(h=>{const boundaries=[h.startUs,...new Set(additions.filter(a=>a.at>h.startUs&&a.at<h.endUs).map(a=>a.at)),h.endUs];return boundaries.slice(0,-1).map((a,i)=>({...h,startUs:shift(a),endUs:shift(boundaries[i+1],true)}));}),operations};
 let next:Production|null=null;
 if(production){const parts=production.segments.map(s=>({...s,outputStartUs:shift(s.outputStartUs),outputEndUs:shift(s.outputEndUs,true)}));
  if(production.narrationMode==='NARRATED')for(const a of additions)if(a.insert.plan.narration)parts.push({id:a.insert.sceneId,text:a.insert.plan.narration,claimIds:[],outputStartUs:a.start,outputEndUs:a.start+a.duration});
  // Preserve the original licensed source offsets and sound style; split/fade cues around a quiet insert.
  const cues=production.musicCues?.flatMap(c=>{const points=[c.outputStartUs,...new Set(additions.filter(a=>a.at>c.outputStartUs&&a.at<c.outputEndUs).map(a=>a.at)),c.outputEndUs];return points.slice(0,-1).map((at,i)=>({...c,id:i?sceneCueId(c.id,i):c.id,outputStartUs:shift(at),outputEndUs:shift(points[i+1],true),sourceOffsetUs:c.sourceOffsetUs+at-c.outputStartUs,fadeInUs:Math.min(c.fadeInUs,points[i+1]-at),fadeOutUs:Math.min(c.fadeOutUs,points[i+1]-at)}));});
  next=ProductionSchema.parse({...production,segments:parts.sort((a,b)=>a.outputStartUs-b.outputStartUs),...(cues?{musicCues:cues}:{})});
 }
 compileTimeline(timeline,store.sources(projectId),context);return {timeline,production:next};
}
export function assembleSceneVersion(store:Store,projectId:string,baseVersionId:string,runId:string){
 migrateScenes(store);assertVersionTrustCurrent(store,projectId,baseVersionId);const base=store.version(projectId,baseVersionId),records=sceneRecords(store,projectId).filter(r=>r.runId===runId&&r.baseVersionId===baseVersionId&&r.decision==='KEEP'&&r.status==='ACCEPTED'&&r.assetId);
 const inserts:InsertSnapshot[]=records.map(r=>{const a=store.asset(r.assetId!),source=store.sources(projectId).find(s=>s.id===a.id);if(!source)throw new AppError('SCENE_SOURCE_UNPREPARED','An accepted scene still needs media normalization.');return {sceneId:r.id,cacheKey:r.cacheKey,plan:r.plan,anchor:r.anchor,assetId:a.id,assetSha256:a.sha256,durationUs:source.durationUs,reviewHash:hashJson(r.review),settings:r.settings,provider:r.provider,costs:sceneSpend(store,projectId).records.filter(c=>c.sceneId===r.id)};});
 const contentHash=hashJson({baseVersionId,baseHash:base.hash,inserts}),existing=store.db.prepare("SELECT version_id FROM scene_versions WHERE project_id=? AND json_extract(json,'$.contentHash')=?").get(projectId,contentHash);if(existing&&store.versions(projectId)[0]?.id===existing.version_id)return store.version(projectId,String(existing.version_id));
 const production=productionForVersion(store,projectId,baseVersionId),context=getVersionCompileContext(store,projectId,baseVersionId),out=compileSceneInserts(store,projectId,base.plan,production,inserts,context);
 return store.db.transaction(()=>{const version=store.addVersion(projectId,out.timeline,{parentVersionId:baseVersionId}),productionHash=out.production?hashJson(out.production):null,record:SceneVersion={baseVersionId,planHash:version.hash,productionHash,production:out.production,inserts,contentHash,createdAt:now()},row=store.db.prepare('SELECT json FROM trust_versions WHERE version_id=?').get(baseVersionId);if(!row)throw new AppError('SCENE_BASE_TRUST_MISSING','Created scenes require an existing native Director version.');const snapshot=JSON.parse(String(row.json));store.db.prepare('INSERT INTO trust_versions VALUES(?,?,?)').run(version.id,projectId,JSON.stringify({...snapshot,planHash:version.hash,productionHash,sceneContentHash:contentHash,createdAt:now()}));store.db.prepare('INSERT INTO scene_versions VALUES(?,?,?)').run(version.id,projectId,JSON.stringify(record));store.updateProject(projectId,{state:'PROPOSAL_READY',latestPreviewId:null});store.audit('MISSING_SCENES_DRAFT_ASSEMBLED',{projectId,baseVersionId,versionId:version.id,insertIds:inserts.map(i=>i.sceneId),invalidates:['PREVIEW','PLAN_APPROVAL','CONTENT_APPROVAL','EXPORTS'],ownerApproval:false});return version;})();
}
