import {AppError} from './contracts.js';
import {Store,hashJson} from './store.js';
import {productionForVersion} from '../director/records.js';
export interface DiffValue{present:boolean;json:string|null;sha256:string|null;truncated:boolean}
export interface VersionDifference{path:string;kind:'ADDED'|'REMOVED'|'CHANGED';before:DiffValue;after:DiffValue}
const display=(value:unknown):DiffValue=>{if(value===undefined)return{present:false,json:null,sha256:null,truncated:false};const json=JSON.stringify(value);return{present:true,json:json.slice(0,2000),sha256:hashJson(value),truncated:json.length>2000};};
export function compareVersions(store:Store,projectId:string,baseId:string,targetId:string){
  const read=(id:string)=>{const version=store.version(projectId,id);if(hashJson(version.plan)!==version.hash)throw new AppError('VERSION_INTEGRITY','A compared plan does not match its immutable hash.',409);return{version,content:{plan:version.plan,production:productionForVersion(store,projectId,id)}};};
  const base=read(baseId),target=read(targetId),differences:VersionDifference[]=[];let changedCount=0,visited=0;
  const walk=(before:unknown,after:unknown,path:string)=>{if(++visited>30000)throw new AppError('COMPARISON_LIMIT','The comparison exceeds its bounded structure limit.');if(JSON.stringify(before)===JSON.stringify(after))return;
    if(before&&after&&typeof before==='object'&&typeof after==='object'&&Array.isArray(before)===Array.isArray(after)){for(const key of [...new Set([...Object.keys(before),...Object.keys(after)])].sort())walk((before as Record<string,unknown>)[key],(after as Record<string,unknown>)[key],`${path}/${key.replaceAll('~','~0').replaceAll('/','~1')}`);return;}
    changedCount++;if(differences.length<300)differences.push({path,kind:before===undefined?'ADDED':after===undefined?'REMOVED':'CHANGED',before:display(before),after:display(after)});
  };
  walk(base.content,target.content,'');
  const summary=(value:typeof base)=>({id:value.version.id,number:value.version.number,hash:value.version.hash,title:value.version.plan.title,status:value.version.status,previewId:value.version.previewId,narrationStatus:value.content.production?'TRUSTED_VERSION_PRODUCTION':'NO_TRUSTED_NARRATION_RECORD',contentHash:hashJson(value.content)});
  return{projectId,base:summary(base),target:summary(target),samePlan:base.version.hash===target.version.hash,sameProduction:hashJson(base.content.production)===hashJson(target.content.production),changedCount,differences,truncated:changedCount>differences.length,scope:'IMMUTABLE_PLAN_AND_TRUSTED_NARRATION_MUSIC_VALUES' as const,approvalsTransferred:false as const,historyChanged:false as const};
}
export type VersionComparison=ReturnType<typeof compareVersions>;
