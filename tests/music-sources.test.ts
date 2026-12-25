import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile} from 'node:fs/promises';
const indexed={id:'00000000-0000-4000-8000-0000000000b1',title:'Indexed audio',creator:'TEST creator',license:'by',license_version:'4.0',license_url:'https://creativecommons.org/licenses/by/4.0/',provider:'freesound',foreign_landing_url:'https://freesound.org/people/x/sounds/2',url:'https://cdn.freesound.org/previews/2.mp3',duration:120,tags:[{name:'calm'}]};
import {tmpdir} from 'node:os';
import {join,dirname,basename} from 'node:path';
import {resolve} from 'node:path';
import {Store,now} from '../packages/core/store.js';
import {AppError} from '../packages/core/contracts.js';
const code=(expected:string)=>(error:unknown)=>{assert.ok(error instanceof AppError,`expected AppError ${expected}, got ${String(error)}`);assert.equal(error.code,expected);return true;};
import {setProjectOperatingMode,projectOperatingMode} from '../packages/core/policy.js';
import {resolveApprovedMusic,listApprovedMusic,migrate as migrateMusic} from '../apps/server/music.js';
import {captureMusicExportReference} from '../packages/music/export-history.js';
import {MusicDiscovery} from '../packages/music/catalog.js';
import {randomUUID} from 'node:crypto';
import {mkdir} from 'node:fs/promises';

function wavBuffer(seconds=0.3):Buffer{
 const sampleRate=8000,dataBytes=Math.floor(seconds*sampleRate)*2,header=Buffer.alloc(44);
 header.write('RIFF',0,'ascii');header.writeUInt32LE(36+dataBytes,4);header.write('WAVE',8,'ascii');header.write('fmt ',12,'ascii');header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(1,22);header.writeUInt32LE(sampleRate,24);header.writeUInt32LE(sampleRate*2,28);header.writeUInt16LE(2,32);header.writeUInt16LE(16,34);header.write('data',36,'ascii');header.writeUInt32LE(dataBytes,40);
 return Buffer.concat([header,Buffer.alloc(dataBytes)]);
}

async function fixture(){
 const root=await mkdtemp(join(tmpdir(),'avf-musicsrc-')),store=new Store(root),project=store.createProject({title:'Music sources',goal:'Three independent sources'},'REAL_OWNER_MEDIA');migrateMusic(store);
 const close=async()=>{store.db.close();const verified=dirname(resolve(root));if(basename(resolve(root)).startsWith('avf-musicsrc-'))await (await import('node:fs/promises')).rm(root,{recursive:true,force:true});};
 return {root,store,project,close};
}
type LocalRow={id:string;projectId:string;title:string;creator:string;tags:string[];assetId:string|null;sha256:string;rights:Record<string,unknown>|null;status:string;error:null;createdAt:string;analysisJobId:null;sourceKind:'LOCAL';provenance:{kind:'owner_supplied';sha256:string;importedAt?:string;actorKind?:string;statement?:string}|null};
async function putTrack(store:Store,projectId:string,overrides:{provenance:LocalRow['provenance'];rights?:Record<string,unknown>|null;title?:string}){
 const sha256='f'.repeat(64),bytes=wavBuffer(),file=join(store.root,'staging',`${sha256}.wav`);await (await import('node:fs/promises')).mkdir(join(store.root,'staging'),{recursive:true});await writeFile(file,bytes);
 const asset=store.putAsset(sha256,file,'audio/wav',bytes.length),id=(await import('node:crypto')).randomUUID();
 const row:LocalRow={id,projectId,title:overrides.title??'Test track',creator:'TEST owner',tags:[],assetId:asset.id,sha256,status:'IMPORTED',error:null,createdAt:now(),analysisJobId:null,sourceKind:'LOCAL',provenance:overrides.provenance,rights:overrides.rights===undefined?null:overrides.rights};
 store.db.prepare('INSERT INTO music_local VALUES(?,?,?)').run(id,projectId,JSON.stringify(row));
 store.db.prepare('INSERT OR REPLACE INTO music_features VALUES(?,?,?)').run(id,sha256,JSON.stringify({sourceSha256:sha256,audio:{sourceSha256:sha256,durationUs:300000,integratedLufs:-20,truePeakDbtp:-3,sampleRate:8000}}));
 return row;
}

test('owner-supplied music: provenance replaces the license workflow and never re-prompts',async()=>{
 const {store,project,close}=await fixture();
 try{
  const track=await putTrack(store,project.id,{provenance:{kind:'owner_supplied',sha256:'f'.repeat(64),importedAt:now(),actorKind:'OWNER',statement:'Mine.'},rights:null});
  const first=resolveApprovedMusic(store,project.id,track.id);
  assert.equal(first.rightsStatus,'VERIFIED');assert.match(first.attribution,/owner-supplied/);assert.equal(first.provenance?.kind,'owner_supplied');
  // The same approved asset resolves identically on every later use: no repeated confirmation.
  const second=resolveApprovedMusic(store,project.id,track.id);
  assert.deepEqual({rightsStatus:second.rightsStatus,sha256:second.sha256},{rightsStatus:'VERIFIED',sha256:first.sha256});
  assert.ok(listApprovedMusic(store,project.id).some(item=>item.id===track.id&&item.rightsStatus==='VERIFIED'));
 }finally{await close();}
});

test('free music discovery: Openverse CC0-first, no category filter, page_size 20, multi-term dedupe by id',async()=>{
 const urls:URL[]=[];
 const discovery=new MusicDiscovery(async(url)=>{urls.push(new URL(url));const cc0={...indexed,id:'00000000-0000-4000-8000-0000000000c1',license:'cc0',license_version:'1.0',license_url:'https://creativecommons.org/publicdomain/zero/1.0/'};const other={...indexed,id:'00000000-0000-4000-8000-0000000000b2'};
  return {body:Buffer.from(JSON.stringify({results:[indexed,other,cc0]})),status:200,contentType:'application/json'};});
 const result=await discovery.search({query:'ambient',terms:['calm','background']});
 assert.equal(urls.length,3);
 for(const url of urls){assert.equal(url.searchParams.get('page_size'),'20');assert.equal(url.searchParams.get('category'),null,'category filter must not exclude useful CC0 audio');assert.equal(url.searchParams.get('license'),'cc0,by');}
 assert.equal(result.length,3,'duplicate Openverse ids across terms are deduplicated');
 assert.equal(result[0].license,'cc0','CC0 ranks first');
 assert.equal(result[0].rightsStatus,'QUARANTINED','index metadata alone still proves nothing');
});

test('verified CC0 stays approved: old source evidence never re-prompts the owner',async()=>{
 const {store,project,close}=await fixture();
 try{
  const sha256='d'.repeat(64),bytes=wavBuffer(),file=join(store.root,'staging',`${sha256}.mp3`);await mkdir(join(store.root,'staging'),{recursive:true});await writeFile(file,bytes);
  const asset=store.putAsset(sha256,file,'audio/mpeg',bytes.length),id=randomUUID(),oldEvidence=new Date(Date.now()-90*86400_000).toISOString();
  const evidence={id:randomUUID(),assetId:asset.id,sha256,capturedAt:oldEvidence,url:'https://freesound.org/people/x/sounds/1',licenseLinkPresent:true,finalUrl:'https://freesound.org/people/x/sounds/1',httpStatus:200,redirects:[],licenseLinks:['https://creativecommons.org/publicdomain/zero/1.0/']};
  const rights={id:randomUUID(),projectId:project.id,actorKind:'OWNER',candidateHash:'c'.repeat(64),sourceEvidenceId:evidence.id,sourceEvidenceHash:sha256,licenseUrl:'https://creativecommons.org/publicdomain/zero/1.0/',approvedAt:oldEvidence,commercial:true,synchronization:true,crossPlatform:true,attribution:'Track — creator — https://creativecommons.org/publicdomain/zero/1.0/'};
  const item={id,providerId:'ov-cc0',title:'Old verified CC0',creator:'Creator',license:'cc0',licenseVersion:'1.0',licenseUrl:'https://creativecommons.org/publicdomain/zero/1.0/',provider:'freesound',sourceUrl:'https://freesound.org/people/x/sounds/1',mediaUrl:'https://cdn.freesound.org/x.mp3',durationUs:null,tags:[],discoveredAt:oldEvidence,discoveryHash:'c'.repeat(64),rightsStatus:'QUARANTINED',eligibility:'REVIEW_REQUIRED',reason:'TEST',sourceEvidence:evidence,rights,assetId:asset.id,sha256,measuredDurationUs:null,usedAt:[],acquisitionJobId:null};
  store.db.prepare('INSERT INTO music_catalog VALUES(?,?,?)').run(id,'ov-cc0',JSON.stringify(item));
  store.db.prepare('INSERT OR REPLACE INTO music_features VALUES(?,?,?)').run(id,sha256,JSON.stringify({sourceSha256:sha256,audio:{sourceSha256:sha256,durationUs:300000,integratedLufs:-20,truePeakDbtp:-3,sampleRate:8000}}));
  // 90-day-old evidence + approval still resolves without any new owner confirmation.
  const resolved=resolveApprovedMusic(store,project.id,id);
  assert.equal(resolved.rightsStatus,'VERIFIED');assert.equal(resolved.rightsId,rights.id);
 }finally{await close();}
});

test('external licensed music: dev mode is informational, commercial publish keeps the hard gate',async()=>{
 const {store,project,close}=await fixture();
 try{
  // Acquired external catalog track with no owner rights record.
  const sha256='e'.repeat(64),bytes=wavBuffer(),file=join(store.root,'staging',`${sha256}.mp3`);await (await import('node:fs/promises')).mkdir(join(store.root,'staging'),{recursive:true});await writeFile(file,bytes);
  const asset=store.putAsset(sha256,file,'audio/mpeg',bytes.length),id=(await import('node:crypto')).randomUUID();
  store.db.prepare('INSERT INTO music_catalog VALUES(?,?,?)').run(id,'provider-x',JSON.stringify({id,providerId:'provider-x',title:'External track',creator:'Someone',license:'by',licenseVersion:'4.0',licenseUrl:'https://creativecommons.org/licenses/by/4.0/',provider:'jamendo',sourceUrl:'https://www.jamendo.com/track/9',mediaUrl:'https://prod-1.storage.jamendo.com/x.mp3',durationUs:null,tags:[],discoveredAt:now(),discoveryHash:'a'.repeat(64),rightsStatus:'QUARANTINED',eligibility:'REVIEW_REQUIRED',reason:'TEST',sourceEvidence:null,rights:null,assetId:asset.id,sha256,measuredDurationUs:null,usedAt:[],acquisitionJobId:null}));
  store.db.prepare('INSERT OR REPLACE INTO music_features VALUES(?,?,?)').run(id,sha256,JSON.stringify({sourceSha256:sha256,audio:{sourceSha256:sha256,durationUs:300000,integratedLufs:-20,truePeakDbtp:-3,sampleRate:8000}}));
  assert.equal(projectOperatingMode(store,project.id),'development_personal');
  const dev=resolveApprovedMusic(store,project.id,id);
  assert.equal(dev.rightsStatus,'INFORMATIONAL_DEV_MODE');assert.equal(dev.rightsId,null);assert.match(dev.attribution,/informational in development mode/);
  // The informational use is recorded honestly in export history, never as rights proof.
  const reference=captureMusicExportReference(store,project.id,{trackId:id,assetId:asset.id,sha256,rightsId:null});
  assert.equal(reference.rightsId,'INFORMATIONAL_DEV_MODE');
  // Commercial publish restores the original-source/license gate.
  setProjectOperatingMode(store,project.id,'commercial_publish');
  assert.throws(()=>resolveApprovedMusic(store,project.id,id),code('MUSIC_RIGHTS_UNVERIFIED'));
  assert.throws(()=>captureMusicExportReference(store,project.id,{trackId:id,assetId:asset.id,sha256,rightsId:null}),code('MUSIC_EXPORT_RIGHTS_MISMATCH'));
  // A metadata search result alone still proves nothing: an unacquired catalog entry cannot resolve at all.
  const unacquired=(await import('node:crypto')).randomUUID();
  store.db.prepare('INSERT INTO music_catalog VALUES(?,?,?)').run(unacquired,'provider-y',JSON.stringify({id:unacquired,providerId:'provider-y',title:'Not acquired',creator:'x',license:'by',licenseVersion:'4.0',licenseUrl:'https://creativecommons.org/licenses/by/4.0/',provider:'jamendo',sourceUrl:null,mediaUrl:null,durationUs:null,tags:[],discoveredAt:now(),discoveryHash:'b'.repeat(64),rightsStatus:'QUARANTINED',eligibility:'REVIEW_REQUIRED',reason:'TEST',sourceEvidence:null,rights:null,assetId:null,sha256:null,measuredDurationUs:null,usedAt:[],acquisitionJobId:null}));
  setProjectOperatingMode(store,project.id,'development_personal');
  assert.throws(()=>resolveApprovedMusic(store,project.id,unacquired),code('MUSIC_RIGHTS_UNVERIFIED'));
 }finally{await close();}
});

