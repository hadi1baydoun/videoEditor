import {randomUUID} from 'node:crypto';
import {rm} from 'node:fs/promises';
import {join} from 'node:path';
import {Store,now} from './store.js';
import {AppError} from './contracts.js';
import {commitFile,contained,diskCheck,run,tools,writableDirectory} from './media.js';

/**
 * Light editing copy of a recording (ADR-031): ≤720 lines, a keyframe every half second for instant seeking, made once from
 * the mapped playback proxy in one decode together with the timeline thumbnail strip. Editing plays this copy with the
 * browser's hardware decoder; the final render never uses it.
 */
export const EDIT_PROXY_PROFILE='edit-720p-g15-v1';
export interface EditProxy {profile:typeof EDIT_PROXY_PROFILE;sourceId:string;proxyAssetId:string;spriteAssetId:string;intervalUs:number;cols:number;rows:number;count:number;thumbWidth:number;thumbHeight:number;createdAt:string}
const THUMB_HEIGHT=72,MAX_THUMBS=400;

function migrate(store:Store){store.db.exec('CREATE TABLE IF NOT EXISTS edit_proxies(source_id TEXT PRIMARY KEY,json TEXT NOT NULL)');}
export function readEditProxy(store:Store,sourceId:string):EditProxy|null{migrate(store);const row=store.db.prepare('SELECT json FROM edit_proxies WHERE source_id=?').get(sourceId) as {json:string}|undefined;const value=row?JSON.parse(row.json) as EditProxy:null;return value?.profile===EDIT_PROXY_PROFILE?value:null;}

const running=new Map<string,Promise<EditProxy>>(),failures=new Map<string,string>();
export const editProxyFailure=(sourceId:string)=>failures.get(sourceId)??null;
export const editProxyRunning=(sourceId:string)=>running.has(sourceId);

/** Starts (once) or joins the editing-copy job for a source; resolves with the stored record. */
export function ensureEditProxy(store:Store,projectId:string,sourceId:string):Promise<EditProxy>{
 const done=readEditProxy(store,sourceId);if(done)return Promise.resolve(done);
 const current=running.get(sourceId);if(current)return current;
 failures.delete(sourceId);
 const work=build(store,projectId,sourceId).catch(error=>{failures.set(sourceId,error instanceof Error?error.message:'The editing copy could not be made.');throw error;}).finally(()=>running.delete(sourceId));
 running.set(sourceId,work);work.catch(()=>{});return work;
}

async function build(store:Store,projectId:string,sourceId:string):Promise<EditProxy>{
 const source=store.sources(projectId).find(s=>s.id===sourceId);if(!source?.playbackId)throw new AppError('EDIT_PROXY_SOURCE','Prepare this recording before editing it.',409);
 const playback=store.asset(source.playbackId),t=await tools(),work=join(store.root,'cache',`edit-${randomUUID()}`);
 await contained(store.root,join(store.root,'cache'));await writableDirectory(store,work);await diskCheck(store.root,Math.max(64*1024*1024,playback.size/4));
 try{
  const landscape=source.width>=source.height,seconds=Math.max(1,source.durationUs/1e6),interval=Math.max(2,Math.ceil(seconds/MAX_THUMBS)),count=Math.max(1,Math.ceil(seconds/interval));
  const thumbHeight=THUMB_HEIGHT,thumbWidth=Math.max(2,Math.round(THUMB_HEIGHT*source.width/source.height/2)*2),cols=Math.min(20,count),rows=Math.ceil(count/cols);
  const proxyPath=join(work,'edit.mp4'),spritePath=join(work,'strip.jpg');
  const scale=landscape?'scale=-2:min(720\\,ih)':'scale=min(720\\,iw):-2';
  const graph=`[0:v]split=2[e][s];[e]${scale}:flags=bilinear,format=yuv420p[ev];[s]fps=1/${interval},scale=${thumbWidth}:${thumbHeight}:flags=area,tile=${cols}x${rows}[sv]`;
  await run(t.ffmpeg,['-hide_banner','-nostdin','-loglevel','error','-i',playback.path,'-filter_complex',graph,
   '-map','[ev]','-map','0:a?','-c:v','libx264','-preset','veryfast','-crf','27','-g','15','-keyint_min','15','-sc_threshold','0','-tune','fastdecode','-c:a','aac','-b:a','96k','-ac','2','-movflags','+faststart','-y',proxyPath,
   '-map','[sv]','-frames:v','1','-q:v','5','-y',spritePath],{timeoutMs:30*60_000});
  const proxy=await commitFile(store,proxyPath,'video/mp4',{kind:'EDIT_PROXY',sourceId,profile:EDIT_PROXY_PROFILE}),sprite=await commitFile(store,spritePath,'image/jpeg',{kind:'EDIT_THUMBNAIL_STRIP',sourceId,profile:EDIT_PROXY_PROFILE});
  const record:EditProxy={profile:EDIT_PROXY_PROFILE,sourceId,proxyAssetId:proxy.id,spriteAssetId:sprite.id,intervalUs:interval*1_000_000,cols,rows,count,thumbWidth,thumbHeight,createdAt:now()};
  migrate(store);store.db.prepare('INSERT INTO edit_proxies VALUES(?,?) ON CONFLICT(source_id) DO UPDATE SET json=excluded.json').run(sourceId,JSON.stringify(record));return record;
 }finally{await rm(work,{recursive:true,force:true}).catch(()=>{});}
}
