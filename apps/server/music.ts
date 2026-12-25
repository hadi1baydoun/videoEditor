import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {randomUUID} from 'node:crypto';
import {writeFile,rm,open,stat,rename} from 'node:fs/promises';
import {createWriteStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {Transform} from 'node:stream';
import {join} from 'node:path';
import {Store,now} from '../../packages/core/store.js';
import {AppError} from '../../packages/core/contracts.js';
import {commitFile,contained,diskCheck,hashFile,run,tools} from '../../packages/core/media.js';
import {MusicDiscovery,licenseEligible,mediaHosts,musicLike,musicSearchInput,rankMusic,type MusicCandidate} from '../../packages/music/catalog.js';
import {modeGates,projectOperatingMode} from '../../packages/core/policy.js';
import {publicGet} from '../../packages/music/network.js';
import {analyzeMusic,type MusicFeatures} from '../../packages/music/features.js';
import {packItem,packMusic} from './sound-pack.js';

const uuid=z.string().uuid();
/** Rights-reviewed media can be up to 32 MiB; slow residential links need minutes. Stalls still fail after 20 s without data. */
/** A whole track download (about 3–10 MB at the music sites' ~80 KB/s): 5 minutes, after which the owner gets a clear failure. */
export const MUSIC_DOWNLOAD_DEADLINE_MS=5*60_000;
const OWNER_MUSIC_MAX_BYTES=200*1024*1024;
type SourceEvidence={id:string;assetId:string;sha256:string;capturedAt:string;url:string;licenseLinkPresent:boolean;finalUrl?:string;httpStatus?:number;redirects?:{url:string;status:number;location:string}[];licenseLinks?:string[]};
type Rights={id:string;projectId:string;actorKind:'TEST'|'OWNER';candidateHash:string;sourceEvidenceId:string;sourceEvidenceHash:string;licenseUrl:string;approvedAt:string;commercial:true;synchronization:true;crossPlatform:true;attribution:string};
export type CatalogItem=MusicCandidate&{sourceEvidence:SourceEvidence|null;rights:Rights|null;assetId:string|null;sha256:string|null;measuredDurationUs:number|null;usedAt:string[];acquisitionJobId:string|null};
type LocalRights={id:string;actorKind:'OWNER';assetSha256:string;basis:'OWN_COMPOSITION'|'CC0'|'CC_BY'|'OWNER_SUPPLIED';evidenceText:string;licenseUrl:string|null;approvedAt:string;commercial:true;synchronization:true;crossPlatform:true;attribution:string;expiresAt:string|null;restrictions:'NONE'};
/** Owner-supplied audio provenance: no external license workflow; one confirmation bound to the exact file hash. */
export type MusicProvenance={kind:'owner_supplied';importedAt:string;actorKind:'OWNER';statement:string;sha256:string};
type LocalItem={id:string;projectId:string;title:string;creator:string;tags:string[];assetId:string|null;sha256:string;rights:LocalRights|null;status:'IMPORTING'|'IMPORTED'|'FAILED';error:string|null;createdAt:string;analysisJobId:string|null;sourceKind:'LOCAL';provenance:MusicProvenance|null};
export function migrate(store:Store){store.db.transaction(()=>{store.db.exec('CREATE TABLE IF NOT EXISTS music_catalog(id TEXT PRIMARY KEY,provider_id TEXT NOT NULL UNIQUE,json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS music_searches(id TEXT PRIMARY KEY,created_at TEXT NOT NULL,status TEXT NOT NULL,json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS music_rights(id TEXT PRIMARY KEY,candidate_id TEXT NOT NULL REFERENCES music_catalog(id),json TEXT NOT NULL)');store.db.prepare('INSERT OR IGNORE INTO schema_migrations VALUES(9,?)').run(now());store.db.exec('CREATE TABLE IF NOT EXISTS music_local(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS music_features(track_id TEXT NOT NULL,sha256 TEXT NOT NULL,json TEXT NOT NULL,PRIMARY KEY(track_id,sha256)); CREATE TABLE IF NOT EXISTS music_history(id TEXT PRIMARY KEY,track_id TEXT NOT NULL,kind TEXT NOT NULL,json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS music_export_uses(id TEXT PRIMARY KEY,track_id TEXT NOT NULL,export_sha256 TEXT NOT NULL,version_id TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(track_id,export_sha256,version_id))');store.db.prepare('INSERT OR IGNORE INTO schema_migrations VALUES(11,?)').run(now());})();}
const read=(store:Store,id:string)=>{const row=store.db.prepare('SELECT json FROM music_catalog WHERE id=?').get(id);if(!row)throw new AppError('NOT_FOUND','Music candidate not found.',404);return JSON.parse(String(row.json)) as CatalogItem;};
const save=(store:Store,item:CatalogItem)=>{store.db.prepare('UPDATE music_catalog SET json=? WHERE id=?').run(JSON.stringify(item),item.id);return item;};
const history=(store:Store,id:string,kind:string,value:unknown)=>store.db.prepare('INSERT INTO music_history VALUES(?,?,?,?)').run(randomUUID(),id,kind,JSON.stringify(value));
const features=(store:Store,id:string,sha:string|null):MusicFeatures|null=>{const row=sha?store.db.prepare('SELECT json FROM music_features WHERE track_id=? AND sha256=?').get(id,sha):null;return row?JSON.parse(String(row.json)):null;};
const publicJob=(store:Store,id:string)=>{const {status,stage,error}=store.job(id);return {id,status,stage,error};};
const uses=(store:Store,id:string)=>store.db.prepare('SELECT json FROM music_export_uses WHERE track_id=? ORDER BY rowid DESC').all(id).map(row=>JSON.parse(String(row.json)) as {usedAt:string;exportSha256:string;versionId:string});
const publicItem=(store:Store,item:CatalogItem)=>{const {mediaUrl,...safe}=item;const measured=features(store,item.id,item.sha256),useHistory=uses(store,item.id);return {...safe,sourceKind:'CATALOG' as const,features:measured,durationUs:measured?.audio.durationUs??item.durationUs,useHistory,usedAt:useHistory.map(use=>use.usedAt),rightsStatus:item.rights?.actorKind==='OWNER'?'VERIFIED':item.rights?'TEST_ONLY':'QUARANTINED',analysisJob:item.acquisitionJobId?publicJob(store,item.acquisitionJobId):null};};
const localRead=(store:Store,id:string)=>{const row=store.db.prepare('SELECT json FROM music_local WHERE id=?').get(id);if(!row)throw new AppError('NOT_FOUND','Local music not found.',404);return JSON.parse(String(row.json)) as LocalItem;};
const localSave=(store:Store,item:LocalItem)=>{store.db.prepare('UPDATE music_local SET json=? WHERE id=?').run(JSON.stringify(item),item.id);return item;};
const localPublic=(store:Store,item:LocalItem)=>{const measured=features(store,item.id,item.sha256),useHistory=uses(store,item.id);const valid=item.rights&&(!item.rights.expiresAt||Date.parse(item.rights.expiresAt)>Date.now());const job=item.analysisJobId?store.job(item.analysisJobId):null;const provenanceReady=item.provenance?.kind==='owner_supplied'&&item.provenance.sha256===item.sha256;return {...item,license:item.rights?.basis??'unknown',licenseVersion:null,licenseUrl:item.rights?.licenseUrl??null,sourceUrl:null,sourceEvidence:null,eligibility:item.provenance?.kind==='owner_supplied'?'OWNER_SUPPLIED':'REVIEW_REQUIRED',reason:item.provenance?.kind==='owner_supplied'?'Owner-supplied audio with recorded owner statement; no repeated confirmation is required for this exact file.':'Local inspection alone does not establish permission to reuse this audio; record rights once or import it as owner-supplied.',rightsStatus:valid||provenanceReady?'VERIFIED':'QUARANTINED',durationUs:measured?.audio.durationUs??null,features:measured,useHistory,usedAt:useHistory.map(use=>use.usedAt),analysisJob:job?{id:job.id,status:job.status,stage:job.stage,error:job.error}:null};};
/** Every track with downloaded audio (catalog and owner imports), however old: a project's music must not drop out of a
 * recent-items window when new searches add many suggestions. */
const downloadedItems=(store:Store)=>[...store.db.prepare("SELECT id FROM music_catalog WHERE json_extract(json,'$.assetId') IS NOT NULL ORDER BY rowid DESC").all().map(row=>({id:String(row.id)})),...store.db.prepare('SELECT id FROM music_local ORDER BY rowid DESC').all().map(row=>({id:String(row.id)})),...packMusic(store).map(item=>({id:item.id}))];
const allItems=(store:Store)=>[...store.db.prepare('SELECT json FROM music_catalog ORDER BY rowid DESC LIMIT 100').all().map(row=>publicItem(store,JSON.parse(String(row.json)))),...store.db.prepare('SELECT json FROM music_local ORDER BY rowid DESC LIMIT 100').all().map(row=>localPublic(store,JSON.parse(String(row.json))))];
/**
 * My music: every track the owner uploaded, from any project. Owner-supplied tracks carry their
 * own provenance, so each one is usable in every project once it is measured (READY).
 */
export function ownerMusic(store:Store){
 return store.db.prepare('SELECT json FROM music_local ORDER BY rowid DESC LIMIT 200').all().map(row=>JSON.parse(String(row.json)) as LocalItem).filter(i=>i.provenance?.kind==='owner_supplied'&&!(i as {hidden?:boolean}).hidden).map(i=>{
  const measured=features(store,i.id,i.sha256),job=i.analysisJobId?(()=>{try{return store.job(i.analysisJobId!);}catch{return null;}})():null;
  const status=i.status==='FAILED'||job?.status==='FAILED'?'FAILED':i.status==='IMPORTED'&&measured?'READY':'MEASURING';
  return {id:i.id,title:i.title,creator:i.creator,tags:i.tags,durationUs:measured?.audio.durationUs??null,assetId:i.assetId,status,error:status==='FAILED'?(job?.error??i.error??'MUSIC_IMPORT_FAILED'):null,createdAt:i.createdAt};});
}
function recoverLocalImports(store:Store){for(const row of store.db.prepare("SELECT json FROM music_local WHERE json_extract(json,'$.status')='IMPORTING'").all()){const item=JSON.parse(String(row.json)) as LocalItem;const retained=store.db.prepare('SELECT id FROM assets WHERE sha256=?').get(item.sha256);store.db.transaction(()=>{if(retained){const job=store.enqueue(item.projectId,'MUSIC_ANALYZE',{trackId:item.id},`music:analyze:${item.id}:${item.sha256}:v1`);localSave(store,{...item,assetId:String(retained.id),status:'IMPORTED',analysisJobId:job.id,error:null});}else localSave(store,{...item,status:'FAILED',error:'IMPORT_INTERRUPTED'});history(store,item.id,'IMPORT_RECOVERED',{assetId:retained?String(retained.id):null,at:now(),rightsStatus:'QUARANTINED'});})();}}

export function registerMusic(app:FastifyInstance,store:Store,changed:()=>void,discovery=new MusicDiscovery()) {
 migrate(store);recoverLocalImports(store);
 app.post<{Params:{projectId:string}}>('/api/projects/:projectId/music/suggest',async req=>{const projectId=uuid.parse(req.params.projectId),body=z.object({page:z.number().int().min(1).max(20).default(1),query:z.string().trim().max(120).nullable().optional(),contentType:z.string().max(40).nullable().optional()}).strict().parse(req.body??{});return suggestMusic(store,projectId,body,discovery);});
 app.get('/api/music/mine',async()=>({items:ownerMusic(store)}));
 app.get('/api/music/library',async()=>({collections:MUSIC_COLLECTIONS.map(({id,label,hint})=>({id,label,hint}))}));
 app.post<{Params:{projectId:string}}>('/api/projects/:projectId/music/library',async req=>{const projectId=uuid.parse(req.params.projectId),body=z.object({collection:z.string().trim().min(1).max(40),page:z.number().int().min(1).max(20).default(1)}).strict().parse(req.body??{});const out=await musicLibrary(store,projectId,body,discovery);prefetchAudio(store,(out.items as Array<{id:string;assetId?:string|null;inProject?:boolean}>).filter(t=>!t.assetId&&!t.inProject).slice(0,4).map(t=>t.id));return out;});
 app.get<{Params:{id:string}}>('/api/music/:id/stream',async(req,reply)=>{const out=streamMusic(store,uuid.parse(req.params.id));if('assetId' in out)return reply.redirect(`/api/assets/${out.assetId}`);
  reply.hijack();const res=reply.raw;res.writeHead(200,{'Content-Type':out.contentType,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});const stop=out.pipe(chunk=>res.write(chunk),()=>res.end());req.raw.on('close',stop);});
 app.post<{Params:{id:string}}>('/api/music/:id/preview',async req=>{const result=await previewMusic(store,uuid.parse(req.params.id));changed();return result;});
 app.post<{Params:{projectId:string}}>('/api/projects/:projectId/music/pick',async req=>{const projectId=uuid.parse(req.params.projectId),{candidateId}=z.object({candidateId:uuid}).strict().parse(req.body);store.project(projectId);return startPick(store,projectId,candidateId,changed);});
 app.get<{Params:{projectId:string;candidateId:string}}>('/api/projects/:projectId/music/pick/:candidateId',async req=>pickStatus(store,uuid.parse(req.params.projectId),uuid.parse(req.params.candidateId),changed));
 app.get('/api/music',async()=>({items:allItems(store),searches:store.db.prepare('SELECT json FROM music_searches ORDER BY rowid DESC LIMIT 5').all().map(row=>JSON.parse(String(row.json)))}));
 app.post('/api/music/rank',async req=>{const body=z.object({durationUs:z.number().int().positive().max(1800e6),tags:z.array(z.string().trim().min(1).max(100)).max(50),repeatWindowDays:z.number().int().min(1).max(365).default(30)}).strict().parse(req.body);const candidates=allItems(store).filter(item=>item.assetId&&item.features);const ranked=rankMusic(candidates,{...body,nowMs:Date.now()});return {items:ranked.map(({track,...ranking})=>({id:track.id,title:track.title,...ranking})),onlyPreviouslyUsed:ranked.length>0&&ranked.every(item=>item.recentUses>0),basis:'Tags, measured duration and recent completed exports; no automated listening or mood recognition is claimed.'};});
 app.post<{Params:{projectId:string}}>('/api/projects/:projectId/music/import',async req=>{
  const projectId=uuid.parse(req.params.projectId);if(store.project(projectId).evidenceClass!=='REAL_OWNER_MEDIA')throw new AppError('FIXTURE_IMPORT_DENIED','Local uploads belong in a separate owner-media project.',403);
  await tools();await diskCheck(store.root,OWNER_MUSIC_MAX_BYTES*2);await contained(store.root,join(store.root,'staging'));const path=join(store.root,'staging',`${randomUUID()}.music-upload`);let received=false;let metadata:unknown=null;
  try{for await(const part of req.parts({limits:{files:1,fields:1,parts:2,fileSize:OWNER_MUSIC_MAX_BYTES,fieldSize:8192}})){
   if(part.type==='file'){if(part.fieldname!=='audio'||received)throw new AppError('MUSIC_UPLOAD_INVALID','Provide one audio file.');received=true;let bytes=0;await pipeline(part.file,new Transform({transform(chunk,_encoding,callback){bytes+=chunk.length;callback(bytes>OWNER_MUSIC_MAX_BYTES?new AppError('UPLOAD_TOO_LARGE','Music upload limit is 200 MB.',413):null,chunk);}}),createWriteStream(path,{flags:'wx'}));if(part.file.truncated)throw new AppError('UPLOAD_TOO_LARGE','Music upload limit is 200 MB.',413);}
   else {if(part.fieldname!=='metadata'||metadata!==null||part.valueTruncated||typeof part.value!=='string')throw new AppError('MUSIC_UPLOAD_INVALID','Provide one bounded music metadata record.');try{metadata=JSON.parse(part.value);}catch{throw new AppError('MUSIC_UPLOAD_INVALID','Music metadata must be JSON.');}}
  }
  if(!received)throw new AppError('FILE_REQUIRED','Choose a WAV, MP3, FLAC or Ogg audio file.');const input=z.object({title:z.string().trim().min(1).max(240),creator:z.string().trim().min(1).max(240),tags:z.array(z.string().trim().min(1).max(80)).max(20).default([]),ownerSupplied:z.boolean().default(false),ownerStatement:z.string().trim().max(2000).optional()}).strict().parse(metadata);
  const info=await verifyMusicFile(path,undefined,OWNER_MUSIC_MAX_BYTES);const sha256=await hashFile(path);const duplicate=store.db.prepare("SELECT json FROM music_local WHERE json_extract(json,'$.sha256')=? AND json_extract(json,'$.status')='IMPORTED'").get(sha256);if(duplicate)return {item:localPublic(store,JSON.parse(String(duplicate.json))),duplicate:true};
  const item:LocalItem={id:randomUUID(),projectId,title:input.title,creator:input.creator,tags:[...new Set(input.tags)],assetId:null,sha256,rights:input.ownerSupplied?{id:randomUUID(),actorKind:'OWNER',assetSha256:sha256,basis:'OWNER_SUPPLIED',evidenceText:input.ownerStatement||'Owner-supplied local audio; owner confirms it may be used in this project.',licenseUrl:null,approvedAt:now(),commercial:true,synchronization:true,crossPlatform:true,attribution:`${input.title} — ${input.creator} (owner-supplied)`,expiresAt:null,restrictions:'NONE'}:null,status:'IMPORTING',error:null,createdAt:now(),analysisJobId:null,sourceKind:'LOCAL',provenance:input.ownerSupplied?{kind:'owner_supplied',importedAt:now(),actorKind:'OWNER',statement:input.ownerStatement||'Owner-supplied local audio.',sha256}:null};store.db.prepare('INSERT INTO music_local VALUES(?,?,?)').run(item.id,projectId,JSON.stringify(item));
  try{const asset=await commitFile(store,path,info.mime,{kind:'LOCAL_MUSIC_QUARANTINED',trackId:item.id,sha256});const saved=store.db.transaction(()=>{const job=store.enqueue(projectId,'MUSIC_ANALYZE',{trackId:item.id},`music:analyze:${item.id}:${sha256}:v1`);return localSave(store,{...item,assetId:asset.id,status:'IMPORTED',analysisJobId:job.id});})();changed();return {item:localPublic(store,saved),duplicate:false};}
  catch(error){const retained=store.db.prepare('SELECT id FROM assets WHERE sha256=?').get(sha256);localSave(store,{...item,assetId:retained?String(retained.id):null,status:'FAILED',error:error instanceof AppError?error.code:'MUSIC_IMPORT_FAILED'});changed();throw error;}
  }finally{await cleanStaging(store,path,'MUSIC_IMPORT_CLEANUP_REQUIRED');}
 });
 app.post<{Params:{id:string}}>('/api/music/local/:id/rights',async req=>{
  const body=z.object({projectId:uuid,assetSha256:z.string().regex(/^[a-f0-9]{64}$/),action:z.literal('CONFIRM_LOCAL_MUSIC_RIGHTS'),basis:z.enum(['OWN_COMPOSITION','CC0','CC_BY','OWNER_SUPPLIED']),evidenceText:z.string().trim().min(20).max(8000),licenseUrl:z.string().max(300).nullable(),commercial:z.literal(true),synchronization:z.literal(true),crossPlatform:z.literal(true),attribution:z.string().trim().min(1).max(2000),expiresAt:z.iso.datetime().nullable(),restrictions:z.literal('NONE')}).strict().parse(req.body);
  const item=localRead(store,uuid.parse(req.params.id));if(store.project(body.projectId).evidenceClass!=='REAL_OWNER_MEDIA'||body.projectId!==item.projectId)throw new AppError('MUSIC_RIGHTS_ACTOR_DENIED','Rights must be recorded in the importing owner-media project.',403);
  if(item.status!=='IMPORTED'||!item.assetId||item.sha256!==body.assetSha256||store.asset(item.assetId).sha256!==body.assetSha256)throw new AppError('STALE_MUSIC_RIGHTS','Review the exact imported file before recording rights.',409);
  if(body.expiresAt&&Date.parse(body.expiresAt)<=Date.now())throw new AppError('MUSIC_RIGHTS_EXPIRED','The supplied permission has expired.');
  if(body.basis==='CC0'&&!licenseEligible('cc0','1.0',body.licenseUrl)||body.basis==='CC_BY'&&!['2.0','2.5','3.0','4.0'].some(v=>licenseEligible('by',v,body.licenseUrl))||(body.basis==='OWN_COMPOSITION'||body.basis==='OWNER_SUPPLIED')&&body.licenseUrl!==null)throw new AppError('MUSIC_RIGHTS_UNSUPPORTED','Use CC0, a supported CC BY license, an owner-supplied statement, or an original composition without third-party restrictions.');
  if(body.basis==='CC_BY'&&[item.title,item.creator,body.licenseUrl!].some(value=>!body.attribution.includes(value)))throw new AppError('MUSIC_ATTRIBUTION_INCOMPLETE','CC BY attribution must include the exact title, creator and license URL.');
  const {projectId,action,assetSha256,...record}=body;const rights:LocalRights={...record,assetSha256,id:randomUUID(),actorKind:'OWNER',approvedAt:now()};const saved=store.db.transaction(()=>{history(store,item.id,'LOCAL_RIGHTS_RECORDED',rights);return localSave(store,{...item,rights});})();changed();return localPublic(store,saved);
 });
 app.post<{Params:{id:string}}>('/api/music/:id/revoke-rights',async req=>{const body=z.object({rightsId:uuid,action:z.literal('REVOKE_MUSIC_RIGHTS')}).strict().parse(req.body);const id=uuid.parse(req.params.id);const local=store.db.prepare('SELECT id FROM music_local WHERE id=?').get(id);const item=local?localRead(store,id):read(store,id);if(item.rights?.id!==body.rightsId)throw new AppError('STALE_MUSIC_RIGHTS','Rights record changed.',409);store.db.transaction(()=>{history(store,id,'RIGHTS_REVOKED',{rightsId:body.rightsId,revokedAt:now()});if(local)localSave(store,{...item as LocalItem,rights:null});else save(store,{...item as CatalogItem,rights:null});})();changed();return {rightsStatus:'QUARANTINED'};});
 app.get<{Params:{id:string}}>('/api/music/:id/history',async req=>{const id=uuid.parse(req.params.id);return {events:store.db.prepare('SELECT kind,json FROM music_history WHERE track_id=? ORDER BY rowid DESC').all(id).map(row=>({kind:row.kind,record:JSON.parse(String(row.json))})),catalogRights:store.db.prepare('SELECT json FROM music_rights WHERE candidate_id=? ORDER BY rowid DESC').all(id).map(row=>JSON.parse(String(row.json))),exports:uses(store,id)};});
 app.post('/api/music/search',async req=>{
  const query=musicSearchInput.parse(req.body),id=randomUUID();
  try{
   const result=await discovery.search(query);store.db.transaction(()=>{for(const candidate of result){const prior=store.db.prepare('SELECT json FROM music_catalog WHERE provider_id=?').get(candidate.providerId);const previous:CatalogItem|null=prior?JSON.parse(String(prior.json)):null;const item:CatalogItem={...candidate,id:previous?.id??candidate.id,sourceEvidence:null,rights:null,assetId:null,sha256:null,measuredDurationUs:null,usedAt:previous?.usedAt??[],acquisitionJobId:null};if(previous){if(previous.discoveryHash!==candidate.discoveryHash){history(store,previous.id,'CATALOG_REVISION',previous);save(store,item);store.audit('MUSIC_INDEX_CHANGED',{candidateId:item.id,previousHash:previous.discoveryHash,currentHash:item.discoveryHash,rightsInvalidated:true});}}else store.db.prepare('INSERT INTO music_catalog VALUES(?,?,?)').run(item.id,item.providerId,JSON.stringify(item));}store.db.prepare('INSERT INTO music_searches VALUES(?,?,?,?)').run(id,now(),'SUCCEEDED',JSON.stringify({id,query:query.query,source:query.source??null,status:'SUCCEEDED',returned:result.length,createdAt:now(),rightsVerified:false}));})();changed();return {returned:result.length,rightsVerified:false};
  }catch(error){const code=error instanceof AppError?error.code:'MUSIC_SEARCH_FAILED';store.db.prepare('INSERT INTO music_searches VALUES(?,?,?,?)').run(id,now(),'FAILED',JSON.stringify({id,query:query.query,status:'FAILED',code,createdAt:now()}));changed();throw error;}
 });
 app.post<{Params:{id:string}}>('/api/music/:id/source-evidence',async req=>{
  z.object({}).strict().parse(req.body);const item=read(store,uuid.parse(req.params.id));const evidence=await discovery.sourceEvidence(item);
  const path=join(store.root,'staging',`${randomUUID()}.source-page`);await contained(store.root,join(store.root,'staging'));
  try{await writeFile(path,evidence.body,{flag:'wx'});const asset=await commitFile(store,path,'application/octet-stream',{kind:'MUSIC_RIGHTS_SOURCE_PAGE',url:evidence.url,finalUrl:evidence.finalUrl,redirects:evidence.redirects,httpStatus:evidence.status,sha256:evidence.sha256});
   const sourceEvidence={id:randomUUID(),assetId:asset.id,sha256:evidence.sha256,capturedAt:evidence.capturedAt,url:evidence.url,licenseLinkPresent:evidence.licenseLinkPresent,finalUrl:evidence.finalUrl,httpStatus:evidence.status,redirects:evidence.redirects,licenseLinks:evidence.licenseLinks};
   const current=read(store,item.id);if(current.discoveryHash!==item.discoveryHash)throw new AppError('STALE_MUSIC_RIGHTS','The catalog entry changed while retrieving its original page.',409);
   const saved=store.db.transaction(()=>{if(current.sourceEvidence)history(store,current.id,'SOURCE_EVIDENCE_REPLACED',{sourceEvidence:current.sourceEvidence,rights:current.rights});history(store,current.id,'SOURCE_EVIDENCE_CAPTURED',sourceEvidence);return save(store,{...current,sourceEvidence,rights:current.sourceEvidence?.sha256===sourceEvidence.sha256?current.rights:null});})();changed();return publicItem(store,saved);
  }finally{try{await contained(join(store.root,'staging'),path);await rm(path);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')store.audit('MUSIC_SOURCE_CLEANUP_REQUIRED',{candidateId:item.id});}}
 });
 app.post<{Params:{id:string}}>('/api/music/:id/rights',async req=>{
  const body=z.object({projectId:uuid,candidateHash:z.string().regex(/^[a-f0-9]{64}$/),sourceEvidenceId:uuid,action:z.literal('CONFIRM_TRACK_SPECIFIC_RIGHTS'),commercial:z.literal(true),synchronization:z.literal(true),crossPlatform:z.literal(true),attribution:z.string().trim().min(1).max(2000)}).strict().parse(req.body);
  const item=read(store,uuid.parse(req.params.id)),project=store.project(body.projectId);
  if(item.discoveryHash!==body.candidateHash||item.sourceEvidence?.id!==body.sourceEvidenceId)throw new AppError('STALE_MUSIC_RIGHTS','The candidate or source evidence changed. Review the current record.',409);
  if(!licenseEligible(item.license,item.licenseVersion,item.licenseUrl)||!item.sourceEvidence.licenseLinkPresent||!item.creator||!item.sourceUrl)throw new AppError('MUSIC_RIGHTS_UNVERIFIED','The original page, creator and supported license must be verified before approval.',409);
  const required=[item.title,item.creator,item.licenseUrl!,item.sourceUrl];if(required.some(value=>!body.attribution.includes(value)))throw new AppError('MUSIC_ATTRIBUTION_INCOMPLETE','Attribution must include the exact track title, creator, source URL and license URL.');
  const rights:Rights={id:randomUUID(),projectId:project.id,actorKind:project.evidenceClass==='TEST_FIXTURE'?'TEST':'OWNER',candidateHash:item.discoveryHash,sourceEvidenceId:item.sourceEvidence.id,sourceEvidenceHash:item.sourceEvidence.sha256,licenseUrl:item.licenseUrl!,approvedAt:now(),commercial:true,synchronization:true,crossPlatform:true,attribution:body.attribution};
  if(rights.actorKind==='TEST')throw new AppError('LIVE_MUSIC_TEST_APPROVAL_DENIED','Synthetic test actions cannot approve rights for a real catalog track.',403);
  const saved=store.db.transaction(()=>{store.db.prepare('INSERT INTO music_rights VALUES(?,?,?)').run(rights.id,item.id,JSON.stringify(rights));const result=save(store,{...item,rights});store.audit('MUSIC_RIGHTS_APPROVED',{candidateId:item.id,rightsId:rights.id,actorKind:rights.actorKind});return result;})();changed();return publicItem(store,saved);
 });
 app.post<{Params:{id:string}}>('/api/music/:id/acquire',async req=>{
  const body=z.object({projectId:uuid,rightsId:uuid}).strict().parse(req.body);const item=read(store,uuid.parse(req.params.id));
  const project=store.project(body.projectId);if(project.evidenceClass!=='REAL_OWNER_MEDIA')throw new AppError('LIVE_MUSIC_TEST_APPROVAL_DENIED','Live assets cannot be acquired using a synthetic project.',403);
  requireCatalogRights(item,body.rightsId);if(item.rights!.projectId!==project.id)throw new AppError('MUSIC_RIGHTS_PROJECT_MISMATCH','Music rights belong to another project.',409);
  if(!item.mediaUrl)throw new AppError('MUSIC_SOURCE_UNAVAILABLE','No supported media source is available.');
  if(item.assetId){await verifiedAsset(store,item.assetId,item.sha256!);return {assetId:item.assetId,job:null};}
  // Manual retry without duplicate concurrent downloads: an active attempt for this exact track is returned as-is.
  if(item.acquisitionJobId){const existing=store.job(item.acquisitionJobId);if(['QUEUED','RUNNING'].includes(existing.status))return {job:publicJob(store,existing.id),alreadyActive:true};}
  const job=store.enqueue(project.id,'MUSIC_ACQUIRE',{candidateId:item.id,rightsId:body.rightsId},`music:${item.providerId}:${body.rightsId}`);save(store,{...item,acquisitionJobId:job.id});changed();return {job};
 });

 app.post<{Params:{id:string}}>('/api/music/:id/analyze',async req=>{const body=z.object({projectId:uuid}).strict().parse(req.body);const project=store.project(body.projectId);if(project.evidenceClass!=='REAL_OWNER_MEDIA')throw new AppError('FIXTURE_IMPORT_DENIED','Local library analysis belongs in an owner-media project.',403);const id=uuid.parse(req.params.id),local=store.db.prepare('SELECT id FROM music_local WHERE id=?').get(id),item=local?localRead(store,id):read(store,id);if(local&&(item as LocalItem).projectId!==project.id)throw new AppError('PROJECT_MISMATCH','Analyze local audio in its importing project.',403);if(!item.assetId||!item.sha256)throw new AppError('MUSIC_ASSET_REQUIRED','Import or acquire the audio before analyzing it.');const job=store.enqueue(project.id,'MUSIC_ANALYZE',{trackId:id},`music:analyze:${id}:${item.sha256}:v1`);if(local)localSave(store,{...item as LocalItem,analysisJobId:job.id});changed();return {job};});
}

async function cleanStaging(store:Store,path:string,code:string){try{const checked=await contained(join(store.root,'staging'),path);if(checked!==path)throw new AppError('UNSAFE_PATH','Staged audio became a link.');await rm(path);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')store.audit(code,{retained:true});}}
function requireCatalogRights(item:CatalogItem,rightsId:string){const cc0=item.license==='cc0';const age=cc0?0:item.sourceEvidence?Date.now()-Date.parse(item.sourceEvidence.capturedAt):NaN;if(!item.rights||item.rights.actorKind!=='OWNER'||item.rights.id!==rightsId||item.rights.candidateHash!==item.discoveryHash||item.rights.sourceEvidenceHash!==item.sourceEvidence?.sha256||item.rights.sourceEvidenceId!==item.sourceEvidence?.id||item.rights.licenseUrl!==item.licenseUrl||!item.sourceEvidence?.licenseLinkPresent||item.sourceEvidence.url!==item.sourceUrl||!item.rights.commercial||!item.rights.synchronization||!item.rights.crossPlatform||!Number.isFinite(age)||age<0||age>30*86400_000||!licenseEligible(item.license,item.licenseVersion,item.licenseUrl))throw new AppError('MUSIC_RIGHTS_UNVERIFIED','Review current track-specific rights before acquisition.',409);}
async function verifiedAsset(store:Store,id:string,sha256:string){const asset=store.asset(id);if(asset.sha256!==sha256)throw new AppError('MUSIC_HASH_MISMATCH','Music identity changed.');const path=await contained(join(store.root,'assets'),asset.path);if(path!==asset.path||await hashFile(path)!==sha256)throw new AppError('MUSIC_HASH_MISMATCH','Stored music failed its integrity check.');return asset;}
/** Narrow local decoder: a file cannot instruct FFmpeg to fetch playlists or secondary URLs. */
export async function verifyMusicFile(path:string,signal?:AbortSignal,maxBytes=32*1024*1024){
 if((await stat(path)).size>maxBytes)throw new AppError('MUSIC_RESPONSE_LIMIT',`Music files must not exceed ${Math.round(maxBytes/1048576)} MB.`);
 const file=await open(path,'r');let head:Buffer;try{head=Buffer.alloc(16);const result=await file.read(head,0,16,0);if(result.bytesRead<12)throw new AppError('MUSIC_SIGNATURE_INVALID','Audio container is incomplete.');}finally{await file.close();}
 const wav=head.toString('ascii',0,4)==='RIFF'&&head.toString('ascii',8,12)==='WAVE',ogg=head.toString('ascii',0,4)==='OggS',flac=head.toString('ascii',0,4)==='fLaC',mp3=head.toString('ascii',0,3)==='ID3'||head[0]===255&&(head[1]&224)===224;if(!wav&&!ogg&&!flac&&!mp3)throw new AppError('MUSIC_SIGNATURE_INVALID','Choose an actual WAV, MP3, FLAC or Ogg audio container.');
 const native=await tools(),format=['-protocol_whitelist','file,pipe','-format_whitelist','wav,mp3,flac,ogg'],probe=async()=>JSON.parse((await run(native.ffprobe,['-v','error',...format,'-show_streams','-show_format','-of','json',path],{signal,timeoutMs:30000})).stdout);
 let metadata=await probe();
 // MP3s from Jamendo and many owner files carry
 // embedded cover art, which ffprobe lists as a second (picture) stream, so every such track was rejected after download and
 // never kept. Cover art is not music: the one audio stream is copied out bit for bit (no re-encode) and the picture dropped.
 {const all=(metadata.streams??[]) as Array<{codec_type?:string;codec_name?:string;disposition?:{attached_pic?:number}}>,audio=all.filter(x=>x.codec_type==='audio'),pictures=all.filter(x=>x.codec_type==='video'&&(x.disposition?.attached_pic===1||['mjpeg','png','bmp','gif','webp'].includes(String(x.codec_name))));
  if(audio.length===1&&pictures.length&&audio.length+pictures.length===all.length){const kind=wav?'wav':flac?'flac':ogg?'ogg':'mp3',clean=`${path}.clean.${kind}`;
   try{await run(native.ffmpeg,['-hide_banner','-nostdin','-v','error',...format,'-i',path,'-map','0:a:0','-c:a','copy','-map_metadata','0','-f',kind,'-n',clean],{signal,timeoutMs:120000});await rm(path,{force:true});await rename(clean,path);}
   catch(error){await rm(clean,{force:true});throw error;}
   metadata=await probe();}}
 const streams=metadata.streams??[],stream=streams[0],duration=Number(metadata.format?.duration),sampleRate=Number(stream?.sample_rate);
 if(streams.length!==1||stream?.codec_type!=='audio'||![1,2].includes(stream.channels)||!Number.isSafeInteger(sampleRate)||sampleRate<8000||sampleRate>192000||!Number.isFinite(duration)||duration<=0||duration>1800)throw new AppError('MUSIC_MEDIA_INVALID','Expected one mono or stereo audio stream of at most 30 minutes.');
 await run(native.ffmpeg,['-hide_banner','-nostdin','-v','error','-xerror','-threads','2',...format,'-i',path,'-map','0:a:0','-vn','-sn','-dn','-t','1800','-f','null','-'],{signal,timeoutMs:120000});return {durationUs:Math.round(duration*1e6),mime:wav?'audio/wav':flac?'audio/flac':ogg?'audio/ogg':'audio/mpeg'};
}

export async function executeMusicAnalysis(store:Store,projectId:string,trackId:string,signal?:AbortSignal,onStage?:(stage:string)=>void){migrate(store);store.project(projectId);const local=store.db.prepare('SELECT id FROM music_local WHERE id=?').get(uuid.parse(trackId));const item=local?localRead(store,trackId):read(store,trackId);if(local&&(item as LocalItem).projectId!==projectId)throw new AppError('PROJECT_MISMATCH','Local audio belongs to another importing project.');if(!item.assetId||!item.sha256)throw new AppError('MUSIC_ASSET_REQUIRED','Audio has not been imported.');const asset=await verifiedAsset(store,item.assetId,item.sha256);const existing=features(store,trackId,asset.sha256);if(existing)return existing;onStage?.('Measuring local loudness, energy and uncertain tempo');const measured=await analyzeMusic(store,{id:asset.id,sha256:asset.sha256},signal);if(signal?.aborted)throw new AppError('CANCELLED','Music analysis cancelled.');store.db.prepare('INSERT OR REPLACE INTO music_features VALUES(?,?,?)').run(trackId,asset.sha256,JSON.stringify(measured));store.audit('MUSIC_MEASURED',{trackId,sha256:asset.sha256,listeningStatus:'PENDING',rightsUnchanged:true});return measured;}

// Compatibility export for internal callers. The implementation now belongs to
// the core music package and is wired to immutable delivery commit/recovery.
export {recordMusicExport,type CompletedMusicExport} from '../../packages/music/export-history.js';

export async function acquireMusic(store:Store,projectId:string,candidateId:string,rightsId:string,signal?:AbortSignal,onStage?:(stage:string)=>void) {
 migrate(store);const item=read(store,candidateId),project=store.project(projectId);
 if(project.evidenceClass!=='REAL_OWNER_MEDIA')throw new AppError('LIVE_MUSIC_TEST_APPROVAL_DENIED','Live acquisition requires an owner-media project.',403);requireCatalogRights(item,rightsId);if(item.rights!.projectId!==projectId)throw new AppError('MUSIC_RIGHTS_PROJECT_MISMATCH','Music rights belong to another project.',409);
 if(item.assetId){const asset=await verifiedAsset(store,item.assetId,item.sha256!);await executeMusicAnalysis(store,projectId,item.id,signal,onStage);return asset;}
 if(!item.mediaUrl)throw new AppError('MUSIC_SOURCE_UNAVAILABLE','No supported download source.');await diskCheck(store.root,64*1024*1024);onStage?.('Downloading the rights-reviewed track');
 const response=await publicGet(item.mediaUrl,mediaHosts,32*1024*1024,signal,{totalTimeoutMs:MUSIC_DOWNLOAD_DEADLINE_MS});
 if(!['audio/mpeg','audio/mp3','audio/wav','audio/x-wav','audio/ogg','application/ogg','audio/flac','audio/x-flac','application/octet-stream'].includes(response.contentType))throw new AppError('MUSIC_FORMAT_DENIED','The source did not return an allowed audio content type.');
 await contained(store.root,join(store.root,'staging'));const path=join(store.root,'staging',`${randomUUID()}.audio`);
 try{
  await writeFile(path,response.body,{flag:'wx'});onStage?.('Verifying actual audio streams');const info=await verifyMusicFile(path,signal);
  if(signal?.aborted)throw new AppError('CANCELLED','Music acquisition cancelled.');const current=read(store,item.id);requireCatalogRights(current,rightsId);if(current.rights!.projectId!==projectId)throw new AppError('MUSIC_RIGHTS_PROJECT_MISMATCH','Music rights changed during acquisition.',409);if(current.discoveryHash!==item.discoveryHash)throw new AppError('STALE_MUSIC_RIGHTS','Catalog source changed during acquisition.');
  const sha256=await hashFile(path);history(store,item.id,'ACQUISITION_COMMIT_INTENT',{sha256,rightsId,at:now()});const asset=await commitFile(store,path,info.mime,{kind:'RIGHTS_REVIEWED_MUSIC',rightsId,candidateId:item.id});save(store,{...read(store,item.id),assetId:asset.id,sha256:asset.sha256,measuredDurationUs:info.durationUs});history(store,item.id,'ACQUIRED',{assetId:asset.id,sha256:asset.sha256,rightsId});store.audit('MUSIC_ACQUIRED',{candidateId:item.id,assetId:asset.id,sha256:asset.sha256,rightsId});await executeMusicAnalysis(store,projectId,item.id,signal,onStage);return asset;
 }finally{await cleanStaging(store,path,'MUSIC_DOWNLOAD_CLEANUP_REQUIRED');}
}

/** Search wording per video type for "Pick for me" (instrumental beds that sit under a voice). */
const AUTO_MUSIC_QUERIES:Record<string,[string,...string[]]>={TUTORIAL:['upbeat positive background music','friendly corporate instrumental','happy acoustic background','light lofi beat'],INTRODUCTION:['upbeat corporate instrumental','inspiring background music','positive acoustic instrumental'],STRATEGY_DEMO:['ambient electronic instrumental','focus background music','minimal technology background'],OTHER:['instrumental background music','ambient instrumental','calm acoustic instrumental']};
const AUTO_POOL_SIZE=4,AUTO_MIN_US=40_000_000,AUTO_MAX_US=600_000_000,AUTO_SEARCH_REUSE_MS=7*24*3600_000;
/**
 * "Pick for me": when the project has fewer than three usable tracks, find free/open instrumental music for the
 * video type (Openverse, CC0 first), download, verify and measure a few distinct tracks so the Director gets a real pool.
 * Only in development_personal mode, where external-music rights review is informational (ADR-027); commercial mode and
 * test projects keep the explicit rights workflow. A track that fails to download or measure is skipped, never faked.
 */
export async function autoMusicPool(store:Store,projectId:string,contentType:string,signal?:AbortSignal,onStage?:(stage:string)=>void,discovery=new MusicDiscovery()){
 migrate(store);const project=store.project(projectId),pool=()=>listApprovedMusic(store,projectId);
 if(project.evidenceClass!=='REAL_OWNER_MEDIA')return {pool:pool(),added:0,skipped:'TEST_PROJECT' as const,searchReused:false};
 if(modeGates(projectOperatingMode(store,projectId)).musicRightsReview!=='INFORMATIONAL')return {pool:pool(),added:0,skipped:'COMMERCIAL_MODE' as const,searchReused:false};
 // Only tracks that suit this video type count: trailer music from photo films never satisfies a tutorial's pool.
 const suited=()=>{const list=pool().filter(m=>isMusicTrack(store,m.id)),ids=eligibleMusic(store,projectId,list.map(m=>m.id),contentType);return ids.map(id=>list.find(m=>m.id===id)!);};
 const existing=suited();if(existing.length>=3)return {pool:existing,added:0,skipped:null,searchReused:false};
 const [query,...terms]=AUTO_MUSIC_QUERIES[contentType]??AUTO_MUSIC_QUERIES.OTHER;onStage?.(`Finding free music: "${query}"`);
 // The same query within a week reuses the stored result list (no catalog request, no politeness wait).
 const searchKey=JSON.stringify(['music-only-v2',query,...terms]),cached=store.db.prepare("SELECT json FROM music_searches WHERE status='AUTO_POOL' AND created_at>? ORDER BY rowid DESC LIMIT 20").all(new Date(Date.now()-AUTO_SEARCH_REUSE_MS).toISOString()).map(row=>JSON.parse(String(row.json)) as {key:string;providerIds:string[]}).find(r=>r.key===searchKey&&r.providerIds.length);
 const cachedItems=cached?cached.providerIds.flatMap(id=>{const row=store.db.prepare('SELECT json FROM music_catalog WHERE provider_id=?').get(id);return row?[JSON.parse(String(row.json)) as CatalogItem]:[];}):[];
 const searchReused=cachedItems.length>0,found=searchReused?[]:await discovery.search({query,terms},signal);
 if(!searchReused){const id=randomUUID();store.db.prepare('INSERT INTO music_searches VALUES(?,?,?,?)').run(id,now(),'AUTO_POOL',JSON.stringify({id,key:searchKey,query,status:'AUTO_POOL',providerIds:found.map(f=>f.providerId),createdAt:now()}));}
 const stored=searchReused?cachedItems:store.db.transaction(()=>found.map(candidate=>{const prior=store.db.prepare('SELECT json FROM music_catalog WHERE provider_id=?').get(candidate.providerId);if(prior)return JSON.parse(String(prior.json)) as CatalogItem;const item:CatalogItem={...candidate,sourceEvidence:null,rights:null,assetId:null,sha256:null,measuredDurationUs:null,usedAt:[],acquisitionJobId:null};store.db.prepare('INSERT INTO music_catalog VALUES(?,?,?)').run(item.id,item.providerId,JSON.stringify(item));return item;}))();
 const have=new Set(existing.map(e=>e.id)),creators=new Set<string>(),picks:CatalogItem[]=[];
 const instrumental=(i:CatalogItem)=>i.tags.some(t=>/instrumental|background|ambient|piano|lofi|corporate|calm/i.test(t))?1:0,profile=MUSIC_PROFILES[contentType]??MUSIC_PROFILES.OTHER;
 for(const item of stored.filter(i=>!have.has(i.id)&&i.mediaUrl&&licenseEligible(i.license,i.licenseVersion,i.licenseUrl)&&i.durationUs!==null&&i.durationUs>=AUTO_MIN_US&&i.durationUs<=AUTO_MAX_US&&!/vocal|voice|speech|sfx|effect/i.test(`${i.title} ${i.tags.join(' ')}`)&&!profile.avoid.test(`${i.title} ${i.tags.join(' ')}`)&&musicLike(i)).sort((a,b)=>(a.license==='cc0'?0:1)-(b.license==='cc0'?0:1)||instrumental(b)-instrumental(a)||Math.abs((a.durationUs??0)-120e6)-Math.abs((b.durationUs??0)-120e6))){
  const creator=(item.creator??item.id).toLowerCase();if(creators.has(creator))continue;creators.add(creator);picks.push(item);if(existing.length+picks.length>=AUTO_POOL_SIZE)break;}
 let added=0;
 // Two tracks at a time: downloads wait on the network, measurements on one local process each.
 for(let index=0;index<picks.length;index+=2){
  if(signal?.aborted)throw new AppError('CANCELLED','Music preparation cancelled.');
  const batch=picks.slice(index,index+2);onStage?.(`Downloading and measuring free track${batch.length>1?`s ${index+1}–${index+batch.length}`:` ${index+1}`} of ${picks.length}: ${batch.map(i=>i.title).join(', ')}`);
  await Promise.all(batch.map(async item=>{
   try{if(!read(store,item.id).assetId)await downloadCatalogAudio(store,item.id,signal);await executeMusicAnalysis(store,projectId,item.id,signal);history(store,item.id,'AUTO_POOL_ADDED',{projectId,at:now(),rightsReview:'INFORMATIONAL_DEV_MODE'});added++;}
   catch(error){if(signal?.aborted)throw error;store.audit('MUSIC_AUTO_TRACK_SKIPPED',{projectId,candidateId:item.id,title:item.title,reason:error instanceof AppError?error.code:'UNEXPECTED'});}
  }));
 }
 store.audit('MUSIC_AUTO_POOL',{projectId,query,found:searchReused?cachedItems.length:found.length,searchReused,added,pool:pool().length,rightsReview:'INFORMATIONAL_DEV_MODE'});
 return {pool:suited(),added,skipped:null,searchReused};
}
/**
 * Report 2026-10-13 #5: music must suit the video type. Photo films search for trailer music (epic, cinematic, energetic) and
 * those tracks land in the same project library; a tutorial must never pick them up. Each video type has words a track's
 * title/tags must not carry, and words that make it a better fit. Owner-imported tracks are always eligible (the owner chose
 * them); an owner's explicit choice in Style is never filtered.
 */
const MUSIC_PROFILES:Record<string,{label:string;avoid:RegExp;prefer:RegExp}>={
 TUTORIAL:{label:'tutorial',avoid:/\b(?:sad|dark|melanchol\w*|gloomy|sombre|somber|funeral|tense|epic|trailer|cinematic|battle|action|heroic|rock|metal|punk|dubstep|trap|drill|hardstyle|edm|rave|vocals?|voice|sing(?:ing|er)?|choir|rap|hip ?hop|orchestral|dramatic|horror|intense|aggressive|suspense)\b/i,prefer:/\b(?:upbeat|positive|happy|bright|friendly|cheerful|uplifting|inspiring|motivational|optimistic|corporate|acoustic|lo-?fi|light|warm|background|instrumental|groovy|fun)\b/i},
 STRATEGY_DEMO:{label:'strategy demo',avoid:/\b(?:epic|trailer|cinematic|battle|heroic|rock|metal|punk|dubstep|trap|drill|hardstyle|rave|vocals?|voice|sing(?:ing|er)?|choir|rap|orchestral|dramatic|horror|aggressive|suspense)\b/i,prefer:/\b(?:ambient|electronic|technology|tech|minimal|focus|calm|background|corporate|instrumental|lo-?fi)\b/i},
 INTRODUCTION:{label:'introduction',avoid:/\b(?:battle|metal|punk|dubstep|hardstyle|vocals?|voice|sing(?:ing|er)?|choir|rap|horror|dark|aggressive|suspense)\b/i,prefer:/\b(?:upbeat|corporate|inspiring|positive|acoustic|bright|uplifting|motivational|happy|instrumental)\b/i},
 OTHER:{label:'video',avoid:/\b(?:vocals?|voice|sing(?:ing|er)?|choir|rap|horror|metal|dubstep|hardstyle)\b/i,prefer:/\b(?:instrumental|background|ambient|calm)\b/i},
};
export function musicFit(store:Store,projectId:string,trackId:string,contentType:string):{eligible:boolean;score:number;reason:string}{
 if(store.db.prepare('SELECT id FROM music_local WHERE id=?').get(trackId))return {eligible:true,score:3,reason:'Your own imported track'};
 const profile=MUSIC_PROFILES[contentType]??MUSIC_PROFILES.OTHER;
 try{const meta=musicPlanningMetadata(store,projectId,trackId),text=`${meta.title} ${meta.tags.join(' ')}`,bad=profile.avoid.exec(text);
  if(bad)return {eligible:false,score:0,reason:`Not for a ${profile.label}: “${bad[0]}”`};
  const good=new Set((text.match(new RegExp(profile.prefer.source,'gi'))??[]).map(w=>w.toLowerCase()));
  return {eligible:true,score:good.size,reason:good.size?`Fits a ${profile.label}: ${[...good].slice(0,3).join(', ')}`:`No ${profile.label} tags; allowed`};
 }catch{return {eligible:false,score:0,reason:'Track details unavailable'};}
}
/** Eligible tracks for a video type, best fit first (stable within equal fit). */
export function eligibleMusic(store:Store,projectId:string,trackIds:string[],contentType:string){
 return trackIds.map((id,i)=>({id,i,fit:musicFit(store,projectId,id,contentType)})).filter(t=>t.fit.eligible).sort((a,b)=>b.fit.score-a.fit.score||a.i-b.i).map(t=>t.id);
}
/** A pool track that is music (owner-imported tracks always count; catalog tracks must pass musicLike). */
export function isMusicTrack(store:Store,trackId:string){if(store.db.prepare('SELECT id FROM music_local WHERE id=?').get(trackId)||packItem(store,trackId)?.kind==='music')return true;try{return musicLike(read(store,trackId));}catch{return false;}}
const SUGGEST_QUERIES:Record<string,string[]>={TUTORIAL:['upbeat positive background music','friendly corporate instrumental','happy acoustic background','light lofi beat'],INTRODUCTION:['upbeat corporate instrumental','inspiring background music','positive acoustic instrumental'],STRATEGY_DEMO:['ambient electronic instrumental','focus background music','minimal technology background'],OTHER:['instrumental background music','ambient instrumental','calm acoustic instrumental']};
/** Ten music suggestions to listen to and choose one; "ten more" asks for the next ten. */
export async function suggestMusic(store:Store,projectId:string,input:{page:number;query?:string|null;contentType?:string|null},discovery:MusicDiscovery,signal?:AbortSignal){
 migrate(store);const project=store.project(projectId);
 if(project.evidenceClass!=='REAL_OWNER_MEDIA')throw new AppError('MUSIC_TEST_PROJECT','Music search is for projects with your own recordings.',409);
 const q=input.query?.trim(),queries=q?[q.slice(0,120),`${q.slice(0,100)} instrumental`]:SUGGEST_QUERIES[input.contentType??'']??SUGGEST_QUERIES.OTHER;
 const out:CatalogItem[]=[],creators=new Set<string>(),seen=new Set<string>();let skip=(input.page-1)*10;
 // Catalog pages are walked until ten new music tracks are found; the tracks of earlier suggestion pages are skipped.
 for(let page=1;page<=8&&out.length<10;page++){
  const found=await discovery.search({query:queries[0],terms:queries.slice(1),page},signal);if(!found.length)break;
  const stored=store.db.transaction(()=>found.map(candidate=>{const prior=store.db.prepare('SELECT json FROM music_catalog WHERE provider_id=?').get(candidate.providerId);if(prior)return JSON.parse(String(prior.json)) as CatalogItem;const item:CatalogItem={...candidate,sourceEvidence:null,rights:null,assetId:null,sha256:null,measuredDurationUs:null,usedAt:[],acquisitionJobId:null};store.db.prepare('INSERT INTO music_catalog VALUES(?,?,?)').run(item.id,item.providerId,JSON.stringify(item));return item;}))();
  for(const i of stored){if(seen.has(i.id)||!i.mediaUrl||!licenseEligible(i.license,i.licenseVersion,i.licenseUrl)||i.durationUs===null||i.durationUs<30_000_000||i.durationUs>AUTO_MAX_US||!musicLike(i))continue;seen.add(i.id);const creator=(i.creator??i.id).toLowerCase();if(creators.has(creator))continue;creators.add(creator);if(skip>0){skip--;continue;}out.push(i);if(out.length>=10)break;}
 }
 const inProject=new Set(listApprovedMusic(store,projectId).map(m=>m.id));
 return {page:input.page,items:out.map(i=>({id:i.id,title:i.title,creator:i.creator,durationUs:i.durationUs,tags:i.tags.slice(0,6),license:`${i.license.toUpperCase()}${i.licenseVersion?' '+i.licenseVersion:''}`,assetId:i.assetId,inProject:inProject.has(i.id)}))};
}
/** A library of free music to browse by mood (upbeat tutorials, explainers, motivational), listen to
 * and switch between. Each collection page is one throttled catalog search over a few terms; only tracks that pass the existing
 * license policy, have an approved source page and download, are music without vocals and last 45 s – 6 min are offered. */
export const MUSIC_COLLECTIONS:{id:string;label:string;hint:string;terms:[string,...string[]]}[]=[
 {id:'upbeat-tutorial',label:'Upbeat tutorial',hint:'Bright and happy, keeps a tutorial moving',terms:['upbeat instrumental','happy upbeat background','positive upbeat music','upbeat pop instrumental']},
 {id:'friendly-explainer',label:'Friendly explainer',hint:'Light, playful, friendly',terms:['explainer background music','light happy instrumental','playful background music','ukulele happy']},
 {id:'motivational',label:'Motivational / inspiring',hint:'Uplifting build, feel-good energy',terms:['motivational instrumental','inspiring uplifting','uplifting piano','inspirational background music']},
 {id:'corporate',label:'Corporate positive',hint:'Clean, confident, professional',terms:['corporate upbeat','corporate positive background','business background music','corporate motivational']},
 {id:'lofi',label:'Lo-fi focus',hint:'Relaxed beats for concentration',terms:['lofi','lofi hip hop instrumental','chillhop','lo-fi beats']},
 {id:'piano',label:'Calm piano',hint:'Soft piano, warm and clear',terms:['calm piano','soft piano','piano background','gentle piano']},
 {id:'tech',label:'Tech / modern',hint:'Modern electronic, for software and tech',terms:['technology background music','electronic upbeat instrumental','modern electronic background','synth pop instrumental']},
 {id:'acoustic',label:'Happy acoustic',hint:'Acoustic guitar, sunny and natural',terms:['happy acoustic guitar','acoustic upbeat','folk acoustic instrumental','acoustic guitar positive']},
];
const LIBRARY_MIN_US=45_000_000,LIBRARY_MAX_US=360_000_000,LIBRARY_CACHE_MS=6*3600_000,LIBRARY_PER_CREATOR=2;
const NO_VOCALS=/\b(?:vocals?|voices?|sing(?:ing|er|s)?|lyrics?|choir|rap(?:per|ping)?|a ?cappella|spoken|speech|podcast|narration|sfx|sound ?effects?)\b/i;
const NOT_UPBEAT=/\b(?:horror|scary|creepy|dark|sad|funeral|melanchol(?:y|ic)|suspense|tense|metal|dubstep|hardstyle|noise|drone|grief)\b/i;
const libraryCache=new Map<string,{at:number;ids:string[]}>(),libraryLoading=new Map<string,Promise<string[]>>();
const licenseName=(i:CatalogItem)=>`${i.license==='cc0'?'CC0':`CC ${i.license.toUpperCase()}`}${i.licenseVersion?' '+i.licenseVersion:''}`;
/** The credit the license asks for (CC BY: title, author, source, license); CC0 needs none, the same text is an optional courtesy. */
export function libraryAttribution(i:CatalogItem){return `“${i.title}” by ${i.creator||'Unknown artist'} (${i.sourceUrl}) — ${licenseName(i)}${i.license==='cc0'?' public domain dedication':''} (${i.licenseUrl})`;}
const libraryOffer=(i:CatalogItem)=>{const text=`${i.title} ${i.tags.join(' ')}`;return i.eligibility!=='BLOCKED'&&!!i.mediaUrl&&!!i.sourceUrl&&!!i.licenseUrl&&licenseEligible(i.license,i.licenseVersion,i.licenseUrl)&&i.durationUs!==null&&i.durationUs>=LIBRARY_MIN_US&&i.durationUs<=LIBRARY_MAX_US&&musicLike(i)&&!NO_VOCALS.test(text)&&!NOT_UPBEAT.test(text);};
export async function musicLibrary(store:Store,projectId:string,input:{collection:string;page:number},discovery:MusicDiscovery,signal?:AbortSignal){
 migrate(store);const project=store.project(projectId);
 if(project.evidenceClass!=='REAL_OWNER_MEDIA')throw new AppError('MUSIC_TEST_PROJECT','Music search is for projects with your own recordings.',409);
 if(modeGates(projectOperatingMode(store,projectId)).musicRightsReview!=='INFORMATIONAL')throw new AppError('MUSIC_COMMERCIAL_MODE','Commercial mode uses only rights-reviewed music: import a track you own in Style instead.',409);
 const collection=MUSIC_COLLECTIONS.find(c=>c.id===input.collection);if(!collection)throw new AppError('NOT_FOUND','Unknown music collection.',404);
 const key=`${collection.id}:${input.page}`,hit=libraryCache.get(key),cached=!!hit&&Date.now()-hit.at<LIBRARY_CACHE_MS;
 let ids=cached?hit!.ids:null;
 if(!ids){
  // One catalog search per collection page (the catalog's own 10 s spacing applies); the same page asked twice shares it.
  let loading=libraryLoading.get(key);
  if(!loading){loading=(async()=>{
   const found=await discovery.search({query:collection.terms[0],terms:collection.terms.slice(1),page:input.page},signal);
   const stored=store.db.transaction(()=>found.map(candidate=>{const prior=store.db.prepare('SELECT json FROM music_catalog WHERE provider_id=?').get(candidate.providerId);if(prior)return JSON.parse(String(prior.json)) as CatalogItem;const item:CatalogItem={...candidate,sourceEvidence:null,rights:null,assetId:null,sha256:null,measuredDurationUs:null,usedAt:[],acquisitionJobId:null};store.db.prepare('INSERT INTO music_catalog VALUES(?,?,?)').run(item.id,item.providerId,JSON.stringify(item));return item;}))();
   const seen=new Set<string>(),creators=new Map<string,number>(),out:string[]=[];
   for(const i of stored){if(seen.has(i.id)||!libraryOffer(i))continue;seen.add(i.id);const creator=(i.creator??i.id).toLowerCase(),n=creators.get(creator)??0;if(n>=LIBRARY_PER_CREATOR)continue;creators.set(creator,n+1);out.push(i.id);}
   libraryCache.set(key,{at:Date.now(),ids:out});store.audit('MUSIC_LIBRARY_SEARCH',{projectId,collection:collection.id,page:input.page,found:found.length,offered:out.length,rightsReview:'INFORMATIONAL_DEV_MODE'});return out;
  })().finally(()=>libraryLoading.delete(key));libraryLoading.set(key,loading);}
  ids=await loading;
 }
 const inProject=new Set(listApprovedMusic(store,projectId).map(m=>m.id));
 // Re-read and re-check each time: a track whose catalog record changed since caching and no longer passes is dropped.
 const items=ids.flatMap(id=>{let i:CatalogItem;try{i=read(store,id);}catch{return [];}if(!libraryOffer(i))return [];
  return [{id:i.id,title:i.title,creator:i.creator,durationUs:i.durationUs,tags:i.tags.slice(0,6),license:licenseName(i),licenseUrl:i.licenseUrl,sourceUrl:i.sourceUrl,attribution:libraryAttribution(i),attributionRequired:i.license!=='cc0',assetId:i.assetId,inProject:inProject.has(i.id)}];});
 return {collection:collection.id,page:input.page,cached,items};
}
/** Download a suggestion so the owner can listen to it (served from this computer; nothing is chosen yet). */
export async function previewMusic(store:Store,candidateId:string,signal?:AbortSignal){migrate(store);if(!read(store,candidateId).assetId)await downloadCatalogAudio(store,candidateId,signal);const item=read(store,candidateId);if(!item.assetId)throw new AppError('MUSIC_SOURCE_UNAVAILABLE','This track could not be downloaded.',502);return {assetId:item.assetId};}
/** Downloading and measuring a free track can take a minute or
 * more, so a pick is prepared in the background; the owner's choice counts at once and its state can be polled. */
const picking=new Map<string,Promise<unknown>>(),pickState=new Map<string,{status:'PREPARING'|'READY'|'FAILED';error?:string}>();
export function startPick(store:Store,projectId:string,candidateId:string,onDone:()=>void){
 const key=`${projectId}:${candidateId}`;read(store,candidateId);
 if(listApprovedMusic(store,projectId).some(m=>m.id===candidateId)&&!picking.has(key)){pickState.set(key,{status:'READY'});history(store,candidateId,'OWNER_PICKED',{projectId,at:now(),rightsReview:'INFORMATIONAL_DEV_MODE'});return {status:'READY' as const};}
 if(!picking.has(key)){pickState.set(key,{status:'PREPARING'});picking.set(key,pickMusic(store,projectId,candidateId).then(()=>pickState.set(key,{status:'READY'}),error=>pickState.set(key,{status:'FAILED',error:error instanceof Error?error.message:'The track could not be prepared.'})).finally(()=>{picking.delete(key);onDone();}));}
 return pickState.get(key)!;
}
/** Status of a pick. A pick lost with an app restart (the state lives in memory) is started again here, so a waiting
 * "Use" always ends in READY or a real failure — never in a pick nobody is working on. */
export function pickStatus(store:Store,projectId:string,candidateId:string,onDone:()=>void=()=>{}){const key=`${projectId}:${candidateId}`;const known=pickState.get(key);if(known)return known;if(listApprovedMusic(store,projectId).some(m=>m.id===candidateId))return {status:'READY' as const};try{return startPick(store,projectId,candidateId,onDone);}catch(error){return {status:'FAILED' as const,error:error instanceof Error?error.message:'This track could not be prepared.'};}}
/** The first tracks of a library list are downloaded in the
 * background, one at a time, so "Use" only measures (~2 s). Nothing is added to a project; a failure is silent. */
// queued: waiting in line (a pick does not wait for it); prefetching: downloading now (a pick of that track waits for it).
const queued=new Set<string>(),prefetching=new Map<string,Promise<void>>();let prefetchChain:Promise<void>=Promise.resolve();
function prefetchAudio(store:Store,ids:string[]){for(const id of ids){if(queued.has(id)||prefetching.has(id))continue;queued.add(id);
 prefetchChain=prefetchChain.then(async()=>{if(!queued.delete(id)||read(store,id).assetId)return;const job=downloadCatalogAudio(store,id).then(()=>undefined,()=>undefined);prefetching.set(id,job);await job;prefetching.delete(id);});}}
/** Before a production: a chosen track still being prepared is waited for (or prepared now). */
export async function ensurePicked(store:Store,projectId:string,candidateId:string){if(listApprovedMusic(store,projectId).some(m=>m.id===candidateId))return;const running=picking.get(`${projectId}:${candidateId}`);if(running)await running;if(!listApprovedMusic(store,projectId).some(m=>m.id===candidateId))await pickMusic(store,projectId,candidateId);}
/** The owner's pick: measured and added to this project's music, ready to be the only track of the next plan. */
export async function pickMusic(store:Store,projectId:string,candidateId:string,signal?:AbortSignal){migrate(store);store.project(projectId);queued.delete(candidateId);await prefetching.get(candidateId);if(!read(store,candidateId).assetId)await downloadCatalogAudio(store,candidateId,signal);await executeMusicAnalysis(store,projectId,candidateId,signal);history(store,candidateId,'OWNER_PICKED',{projectId,at:now(),rightsReview:'INFORMATIONAL_DEV_MODE'});const track=listApprovedMusic(store,projectId).find(m=>m.id===candidateId);if(!track)throw new AppError('MUSIC_NOT_READY','The track could not be prepared for this project. Choose another one.',409);return {track};}
/**
 * Owner/AI music search (ADR-031 chat): free instrumental tracks for a mood or style in the owner's words, downloaded,
 * verified and measured like the automatic pool, then listed with their audio for preview. Development mode only.
 */
export async function findMusic(store:Store,projectId:string,query:string,signal?:AbortSignal,discovery=new MusicDiscovery(),options:{limit?:number}={}){
 migrate(store);const project=store.project(projectId);
 if(project.evidenceClass!=='REAL_OWNER_MEDIA')throw new AppError('MUSIC_TEST_PROJECT','Music search is for projects with your own recordings.',409);
 if(modeGates(projectOperatingMode(store,projectId)).musicRightsReview!=='INFORMATIONAL')throw new AppError('MUSIC_COMMERCIAL_MODE','Commercial mode uses only rights-reviewed music: import a track you own in Style instead.',409);
 const words=query.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu,' ').split(/\s+/).filter(w=>w.length>2).slice(0,5),main=words.slice(0,3).join(' ')||'background instrumental';
 const found=await discovery.search({query:main,terms:[...words.slice(3),'instrumental']},signal);
 const stored=store.db.transaction(()=>found.map(candidate=>{const prior=store.db.prepare('SELECT json FROM music_catalog WHERE provider_id=?').get(candidate.providerId);if(prior)return JSON.parse(String(prior.json)) as CatalogItem;const item:CatalogItem={...candidate,sourceEvidence:null,rights:null,assetId:null,sha256:null,measuredDurationUs:null,usedAt:[],acquisitionJobId:null};store.db.prepare('INSERT INTO music_catalog VALUES(?,?,?)').run(item.id,item.providerId,JSON.stringify(item));return item;}))();
 const creators=new Set<string>(),picks:CatalogItem[]=[];
 for(const item of stored.filter(i=>i.mediaUrl&&licenseEligible(i.license,i.licenseVersion,i.licenseUrl)&&i.durationUs!==null&&i.durationUs>=AUTO_MIN_US&&i.durationUs<=AUTO_MAX_US&&!/vocal|voice|speech|sfx|effect/i.test(`${i.title} ${i.tags.join(' ')}`)&&musicLike(i))){
  const creator=(item.creator??item.id).toLowerCase();if(creators.has(creator))continue;creators.add(creator);picks.push(item);if(picks.length>=(options.limit??4))break;}
 for(let index=0;index<picks.length;index+=2){
  if(signal?.aborted)throw new AppError('CANCELLED','Music search cancelled.');
  await Promise.all(picks.slice(index,index+2).map(async item=>{
   try{if(!read(store,item.id).assetId)await downloadCatalogAudio(store,item.id,signal);await executeMusicAnalysis(store,projectId,item.id,signal);history(store,item.id,'CHAT_SEARCH_ADDED',{projectId,at:now(),query,rightsReview:'INFORMATIONAL_DEV_MODE'});}
   catch(error){if(signal?.aborted)throw error;store.audit('MUSIC_CHAT_TRACK_SKIPPED',{projectId,candidateId:item.id,reason:error instanceof AppError?error.code:'UNEXPECTED'});}
  }));
 }
 store.audit('MUSIC_CHAT_SEARCH',{projectId,query,found:found.length,picked:picks.length,rightsReview:'INFORMATIONAL_DEV_MODE'});
 const ids=new Set(picks.map(p=>p.id));
 return listApprovedMusic(store,projectId).filter(m=>ids.has(m.id)).map(m=>{const r=resolveApprovedMusic(store,projectId,m.id);return {...m,assetId:r.assetId,attribution:r.attribution};});
}
/** Downloads, verifies and stores a catalog track's audio (no rights record: development-mode reuse only, re-checked before publishing). */
/** The music sites send about 100 KB/s, so a track took 13–40 s before it could play. One shared
 * download per track (preview, Use, background prefetch); its bytes are streamed to a listening preview while they arrive. */
interface LiveDownload {chunks:Buffer[];contentType:string;ended:boolean;failed:boolean;listeners:Set<(chunk:Buffer|null)=>void>;promise:Promise<unknown>}
const live=new Map<string,LiveDownload>();
function sharedDownload(store:Store,candidateId:string,signal?:AbortSignal){
 const running=live.get(candidateId);if(running)return running;
 const d:LiveDownload={chunks:[],contentType:'audio/mpeg',ended:false,failed:false,listeners:new Set(),promise:Promise.resolve()};
 const emit=(chunk:Buffer|null)=>{for(const l of d.listeners){try{l(chunk);}catch{/* listener gone */}}};
 d.promise=downloadFromSource(store,candidateId,signal,(chunk,type)=>{if(type)d.contentType=type;d.chunks.push(chunk);emit(chunk);})
  .then(asset=>{d.ended=true;emit(null);return asset;},error=>{d.failed=true;d.ended=true;emit(null);throw error;})
  .finally(()=>{setTimeout(()=>live.delete(candidateId),30_000).unref?.();});
 live.set(candidateId,d);return d;
}
async function downloadCatalogAudio(store:Store,candidateId:string,signal?:AbortSignal){return sharedDownload(store,candidateId,signal).promise;}
/** Plays a catalog track while it downloads: what has arrived is sent at once, the rest as it comes (it is kept for Use). */
export function streamMusic(store:Store,candidateId:string):{assetId:string}|{contentType:string;pipe:(write:(chunk:Buffer)=>void,end:()=>void)=>()=>void}{
 const item=read(store,candidateId);if(item.assetId)return {assetId:item.assetId};
 const d=sharedDownload(store,candidateId);d.promise.catch(()=>{});
 return {contentType:/^audio\//.test(d.contentType)||d.contentType==='application/ogg'?d.contentType:'audio/mpeg',pipe:(write,end)=>{for(const c of d.chunks)write(c);if(d.ended){end();return ()=>{};}const l=(c:Buffer|null)=>{if(c)write(c);else{d.listeners.delete(l);end();}};d.listeners.add(l);return ()=>d.listeners.delete(l);}};
}
async function downloadFromSource(store:Store,candidateId:string,signal?:AbortSignal,onChunk?:(chunk:Buffer,type:string)=>void){
 const item=read(store,candidateId);if(!item.mediaUrl)throw new AppError('MUSIC_SOURCE_UNAVAILABLE','No supported download source.');await diskCheck(store.root,64*1024*1024);
 const response=await publicGet(item.mediaUrl,mediaHosts,32*1024*1024,signal,{totalTimeoutMs:MUSIC_DOWNLOAD_DEADLINE_MS,onChunk});
 if(!['audio/mpeg','audio/mp3','audio/wav','audio/x-wav','audio/ogg','application/ogg','audio/flac','audio/x-flac','application/octet-stream'].includes(response.contentType))throw new AppError('MUSIC_FORMAT_DENIED','The source did not return an allowed audio content type.');
 await contained(store.root,join(store.root,'staging'));const path=join(store.root,'staging',`${randomUUID()}.audio`);
 try{await writeFile(path,response.body,{flag:'wx'});const info=await verifyMusicFile(path,signal);const current=read(store,item.id);if(current.discoveryHash!==item.discoveryHash)throw new AppError('STALE_MUSIC_RIGHTS','Catalog source changed during download.');
  const asset=await commitFile(store,path,info.mime,{kind:'DEV_MODE_OPEN_MUSIC',candidateId:item.id,license:item.license});/* kept once: every later listen, Use and render reads this stored copy */save(store,{...current,assetId:asset.id,sha256:asset.sha256,measuredDurationUs:info.durationUs});history(store,item.id,'ACQUIRED_DEV_MODE',{assetId:asset.id,sha256:asset.sha256});store.audit('MUSIC_ACQUIRED',{candidateId:item.id,assetId:asset.id,sha256:asset.sha256,rightsId:null,mode:'development_personal'});return asset;}
 catch(error){
  // A file that is not one usable audio track will never become one: it is taken off the offer, so it is not downloaded
  // again on every visit and "Use" is not offered for it.
  if(error instanceof AppError&&['MUSIC_MEDIA_INVALID','MUSIC_SIGNATURE_INVALID','MUSIC_FORMAT_DENIED','MUSIC_RESPONSE_LIMIT'].includes(error.code)){try{save(store,{...read(store,item.id),eligibility:'BLOCKED'} as CatalogItem);store.audit('MUSIC_SOURCE_BLOCKED',{candidateId:item.id,reason:error.code});}catch{/* the record stays as it was */}}
  throw error;}
 finally{await cleanStaging(store,path,'MUSIC_DOWNLOAD_CLEANUP_REQUIRED');}
}

/** Trusted reuse lookup; media processors must also verify these immutable bytes before decoding. */
export interface ResolvedMusic {assetId:string;sha256:string;rightsId:string|null;rightsStatus:'VERIFIED'|'INFORMATIONAL_DEV_MODE';durationUs:number;attribution:string;licenseUrl:string|null;title:string;creator:string;provenance:MusicProvenance|null}
export function resolveApprovedMusic(store:Store,projectId:string,trackId:string):ResolvedMusic{
 uuid.parse(projectId);uuid.parse(trackId);migrate(store);if(store.project(projectId).evidenceClass!=='REAL_OWNER_MEDIA')throw new AppError('LIVE_MUSIC_TEST_APPROVAL_DENIED','Test actors cannot reuse owner music.',403);
 // Starter-pack tracks: licence and source evidence were checked when they were downloaded (assets/LICENSES.json);
 // a CC BY track carries its credit as the film's attribution automatically.
 {const pack=packItem(store,trackId);if(pack){if(pack.kind!=='music'||!pack.assetId||pack.status!=='READY')throw new AppError('MUSIC_MEASUREMENT_REQUIRED','This pack track is still being measured.',409);const asset=store.asset(pack.assetId),measured=features(store,trackId,asset.sha256);if(!measured)throw new AppError('MUSIC_MEASUREMENT_REQUIRED','This pack track is still being measured.',409);
  return {assetId:asset.id,sha256:asset.sha256,rightsId:null,rightsStatus:'VERIFIED',durationUs:measured.audio.durationUs,attribution:pack.attribution,licenseUrl:pack.licenseUrl,title:pack.title,creator:pack.author,provenance:null};}}
 const local=store.db.prepare('SELECT id FROM music_local WHERE id=?').get(trackId);const item=local?localRead(store,trackId):read(store,trackId);
 // AI-generated and owner-supplied audio carry provenance instead of the external license workflow.
 if(local){const value=item as LocalItem;if(value.provenance&&value.provenance.sha256===value.sha256&&value.assetId&&value.status==='IMPORTED'){const asset=store.asset(value.assetId),measured=features(store,trackId,value.sha256);if(!measured||measured.sourceSha256!==asset.sha256)throw new AppError('MUSIC_MEASUREMENT_REQUIRED','The exact current audio bytes need measured duration and loudness.',409);return {assetId:asset.id,sha256:asset.sha256,rightsId:value.rights&&(!value.rights.expiresAt||Date.parse(value.rights.expiresAt)>Date.now())?value.rights.id:null,rightsStatus:'VERIFIED',durationUs:measured.audio.durationUs,attribution:`${value.title} — ${value.creator} (owner-supplied)`,licenseUrl:null,title:value.title,creator:value.creator,provenance:value.provenance};}}
 const mode=projectOperatingMode(store,projectId);
 if(!item.rights||item.rights.actorKind!=='OWNER'||!item.assetId||!item.sha256){
  if(local||modeGates(mode).musicRightsReview!=='INFORMATIONAL')throw new AppError('MUSIC_RIGHTS_UNVERIFIED','This exact music file has no current reuse authorization.',409);
  // development_personal: an acquired external track may render and test locally; its rights review stays informational and is re-checked before publishing.
  const catalog=item as CatalogItem;if(!catalog.assetId||!catalog.sha256)throw new AppError('MUSIC_RIGHTS_UNVERIFIED','Acquire the track before using it.',409);const measured=features(store,trackId,catalog.sha256);if(!measured)throw new AppError('MUSIC_MEASUREMENT_REQUIRED','The exact current audio bytes need measured duration and loudness.',409);
  return {assetId:catalog.assetId,sha256:catalog.sha256,rightsId:null,rightsStatus:'INFORMATIONAL_DEV_MODE',durationUs:measured.audio.durationUs,attribution:`${catalog.title} — ${catalog.creator??'creator unknown'} (external license review pending; informational in development mode)`,licenseUrl:catalog.licenseUrl,title:catalog.title,creator:catalog.creator??'',provenance:null};
 }
 if(!item.rights)throw new AppError('MUSIC_RIGHTS_UNVERIFIED','This exact music file has no current reuse authorization.',409);
 if(local){const value=item as LocalItem,rights=value.rights!;const expiry=rights.expiresAt===null?Infinity:Date.parse(rights.expiresAt);if(value.projectId!==projectId||value.status!=='IMPORTED'||rights.assetSha256!==value.sha256||expiry<=Date.now()||Number.isNaN(expiry)||rights.restrictions!=='NONE')throw new AppError('MUSIC_RIGHTS_UNVERIFIED','Local music rights are stale, expired or belong to another project.',409);}else{const value=item as CatalogItem;requireCatalogRights(value,value.rights!.id);if(store.asset(value.sourceEvidence!.assetId).sha256!==value.sourceEvidence!.sha256)throw new AppError('MUSIC_RIGHTS_UNVERIFIED','Archived source evidence identity changed.',409);if(value.rights!.projectId!==projectId)throw new AppError('MUSIC_RIGHTS_PROJECT_MISMATCH','Record catalog rights in the project that will reuse the track.',409);}
 if(!item.rights.commercial||!item.rights.synchronization||!item.rights.crossPlatform)throw new AppError('MUSIC_RIGHTS_UNVERIFIED','Commercial synchronization and cross-platform permission are required.',409);
 const asset=store.asset(item.assetId),measured=features(store,trackId,item.sha256);if(asset.sha256!==item.sha256||!measured||measured.sourceSha256!==asset.sha256||measured.audio.sourceSha256!==asset.sha256||!Number.isSafeInteger(measured.audio.durationUs)||measured.audio.durationUs<=0||measured.audio.durationUs>1800e6)throw new AppError('MUSIC_MEASUREMENT_REQUIRED','The exact current audio bytes need measured duration and loudness.',409);
 return {assetId:asset.id,sha256:asset.sha256,rightsId:item.rights.id,rightsStatus:'VERIFIED',durationUs:measured.audio.durationUs,attribution:item.rights.attribution,licenseUrl:item.rights.licenseUrl,title:item.title,creator:item.creator??'',provenance:null};
}
/** UI-only local labels. Native planning receives only explicitly selected opaque identifiers. */
export function listApprovedMusic(store:Store,projectId:string){
 migrate(store);store.project(projectId);return downloadedItems(store).flatMap(item=>{try{const value=resolveApprovedMusic(store,projectId,item.id);return [{id:item.id,title:value.title,creator:value.creator,durationUs:value.durationUs,rightsStatus:value.rightsStatus}];}catch(error){if(error instanceof AppError)return [];throw error;}});
}
/** Planning metadata for the Director: title, creator, tags and license, never file paths or URLs. */
export function musicPlanningMetadata(store:Store,projectId:string,trackId:string){
 const value=resolveApprovedMusic(store,projectId,trackId),pack=packItem(store,trackId);
 if(pack)return {title:value.title.slice(0,200),creator:value.creator.slice(0,200),tags:[...new Set([pack.group,...pack.tags].map(tag=>tag.slice(0,40)))].slice(0,12),license:pack.license.slice(0,120),attributionRequired:pack.attributionRequired};
 const local=store.db.prepare('SELECT id FROM music_local WHERE id=?').get(trackId);
 const tags=local?localRead(store,trackId).tags:read(store,trackId).tags,license=local?(localRead(store,trackId).rights?.basis??'OWNER_SUPPLIED'):(()=>{const item=read(store,trackId);return `${item.license}${item.licenseVersion?' '+item.licenseVersion:''}`;})();
 return {title:value.title.slice(0,200),creator:value.creator.slice(0,200),tags:[...new Set((tags??[]).map(tag=>tag.slice(0,40)))].slice(0,12),license:license.slice(0,120),attributionRequired:!/^(cc0|pdm|OWN_COMPOSITION|OWNER_SUPPLIED|CC0)/i.test(license)};
}
