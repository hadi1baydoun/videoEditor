import {finishMusicCues} from '../../packages/timeline/music-fill.js';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {Store,hashJson,now} from '../../packages/core/store.js';
import {AppError,editPlan,type EditPlan} from '../../packages/core/contracts.js';
import {ensureEditProxy,readEditProxy,editProxyFailure,editProxyRunning} from '../../packages/core/edit-proxy.js';
import {productionForVersion,ownerEditHash,type OwnerEditRecord} from '../../packages/director/records.js';
import {MUSIC_CUE_LIMITS,ProductionSchema,type Production} from '../../packages/director/schemas.js';
import {operationSchemas,tuneSchema,SFX_SOUNDS} from '../../packages/timeline/schemas.js';
import {placeNarration,remapRange,sourceAt,timeMap,totalDuration,type EditSegment} from '../../packages/editor/timeline.js';
const sourceAtOut=(segs:EditSegment[],us:number)=>sourceAt(segs,us)?.assetId??null;
import {includedSources,productionRunning,runForVersion,startManualRun,startOwnerEditRun} from './auto-production.js';
import {listApprovedMusic,resolveApprovedMusic} from './music.js';
import {TtsService} from './tts.js';
import {currentTtsSettings,genericTtsProvider,ttsPlanningVoiceId} from '../../packages/voice/tts/planning.js';
import {ttsRootFor} from './auto-production.js';
import {textProblem} from '../../packages/editor/validate.js';
import {bindOwnerManualVersionTrust} from '../../packages/core/trust.js';
import {projectMotion} from './director.js';
import {resolveMotion} from '../../packages/timeline/motion.js';

const uuid=z.string().uuid();
/** Owner layers (ADR-031): how effects are grouped into timeline rows. Arrangement only — it does not change the picture. */
const LayoutInput=z.object({layers:z.array(z.object({id:z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),name:z.string().trim().min(1).max(40)}).strict()).max(30),layerOf:z.record(z.string().max(80),z.string().max(40))}).strict();
const SegmentInput=z.object({assetId:uuid,inUs:z.number().int().nonnegative(),outUs:z.number().int().positive(),rate:z.number().min(0.25).max(4),holdUs:z.number().int().positive().max(10_000_000).optional(),enter:z.enum(['FADE','DIP','SLIDE','WIPE','IRIS','WHIP','ZOOM','BLUR']).optional(),enterMs:z.number().int().min(100).max(3000).optional()}).strict().refine(s=>s.outUs>s.inUs,'A clip must end after it starts.');
const opId=z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),rect=z.object({x:z.number().min(0).max(1),y:z.number().min(0).max(1),w:z.number().positive().max(1),h:z.number().positive().max(1)}).strict();
/** Owner effects (ADR-031 phase 2): the presets the renderer already draws; owner text is creative text, never a fact. */
export const OWNER_EFFECTS=['visual.zoom','visual.highlight','visual.dim_surroundings','visual.callout','visual.arrow','visual.click','visual.blur','audio.sfx','text.title','text.chapter','text.lower_third','text.cta'] as const;
const EffectFields={startUs:z.number().int().nonnegative(),endUs:z.number().int().positive(),assetId:uuid.optional(),rect:rect.optional(),fromScale:z.number().min(1).max(3).optional(),toScale:z.number().min(1).max(3).optional(),color:z.enum(['amber','blue','white','mint']).optional(),opacity:z.number().min(0.1).max(0.85).optional(),text:z.string().trim().min(1).max(180).optional(),
 /** Owner text design (2026-10-13): HERO/CORNER for the opening title, LOWER_THIRD/SUBTITLE/KEYWORD/NOTE for captions. */
 look:z.enum(['HERO','CORNER','LOWER_THIRD','GLASS','SUBTITLE','KEYWORD','NOTE','BOLD','MINIMAL','TECH']).optional(),
 /** Owner on-screen edit (2026-10-13): where the owner dragged a text (top-left corner as a fraction of the frame). */
 place:z.object({x:z.number().min(0).max(1),y:z.number().min(0).max(1)}).strict().optional(),
 /** The adjustable settings of any effect (see tuneSchema); a sound effect's sound and loudness; an arrow's direction. */
 tune:tuneSchema.optional(),sound:z.enum(SFX_SOUNDS).optional(),gainDb:z.number().min(-40).max(0).optional(),direction:z.enum(['left','right','up','down']).optional()};
const AddedEffect=z.object({id:opId,op:z.enum(OWNER_EFFECTS),...EffectFields}).strict();
const ChangedEffect=z.object({id:opId,startUs:EffectFields.startUs.optional(),endUs:EffectFields.endUs.optional(),assetId:uuid.optional(),rect:rect.optional(),fromScale:EffectFields.fromScale,toScale:EffectFields.toScale,color:EffectFields.color,opacity:EffectFields.opacity,text:EffectFields.text,look:EffectFields.look,place:EffectFields.place,tune:EffectFields.tune,sound:EffectFields.sound,gainDb:EffectFields.gainDb,direction:EffectFields.direction}).strict();
/** Owner audio (ADR-031 phase 4): narration lines move or go (their words never change); music cues move, get louder or quieter, fade. */
/** The recordings' own sound in the draft: off, quietly under the narration, or full (owner or chat choice). */
export const SourceAudio=z.enum(['OFF','UNDER_NARRATION','FULL']);
const NarrationPlacement=z.object({id:uuid,startUs:z.number().int().nonnegative()}).strict();
const MusicAdded=z.object({id:uuid,musicCandidateId:uuid,startUs:z.number().int().nonnegative(),endUs:z.number().int().positive(),gainDb:z.number().min(MUSIC_CUE_LIMITS.minGainDb).max(MUSIC_CUE_LIMITS.maxGainDb).default(MUSIC_CUE_LIMITS.defaultGainDb),fadeInUs:z.number().int().min(0).max(MUSIC_CUE_LIMITS.maxFadeUs).default(MUSIC_CUE_LIMITS.defaultFadeInUs),fadeOutUs:z.number().int().min(0).max(MUSIC_CUE_LIMITS.maxFadeUs).default(MUSIC_CUE_LIMITS.defaultFadeOutUs)}).strict();
const VoiceAdded=z.object({id:uuid,text:z.string().trim().min(2).max(400),startUs:z.number().int().nonnegative()}).strict();
const MusicChange=z.object({id:uuid,startUs:z.number().int().nonnegative().optional(),endUs:z.number().int().positive().optional(),gainDb:z.number().min(MUSIC_CUE_LIMITS.minGainDb).max(MUSIC_CUE_LIMITS.maxGainDb).optional(),fadeInUs:z.number().int().min(0).max(MUSIC_CUE_LIMITS.maxFadeUs).optional(),fadeOutUs:z.number().int().min(0).max(MUSIC_CUE_LIMITS.maxFadeUs).optional()}).strict();
export const SaveInput=z.object({baseVersionId:uuid,baseHash:z.string().regex(/^[a-f0-9]{64}$/),segments:z.array(SegmentInput).min(1).max(100),removedOperationIds:z.array(opId).max(300).default([]),addedOperations:z.array(AddedEffect).max(100).default([]),changedOperations:z.array(ChangedEffect).max(300).default([]),
 layout:LayoutInput.nullable().optional(),voiceAdded:z.array(VoiceAdded).max(40).default([]),musicAdded:z.array(MusicAdded).max(12).default([]),narrationPlacements:z.array(NarrationPlacement).max(100).default([]),removedNarrationIds:z.array(uuid).max(100).default([]),musicChanges:z.array(MusicChange).max(12).default([]),removedMusicIds:z.array(z.union([uuid,z.literal('bed')])).max(13).default([]),sourceAudio:SourceAudio.optional()}).strict();
type EffectInput=z.infer<typeof AddedEffect>;
const ManualInput=z.object({baseVersionId:z.null(),baseHash:z.null().optional(),segments:z.array(SegmentInput).min(1).max(100),addedOperations:z.array(AddedEffect).max(100).default([]),voiceAdded:z.array(VoiceAdded).max(40).default([]),musicAdded:z.array(z.object({id:z.string().uuid(),musicCandidateId:z.string().uuid(),startUs:z.number().int().nonnegative(),endUs:z.number().int().positive(),gainDb:z.number().min(-30).max(0).default(-18),fadeInUs:z.number().int().min(0).max(5_000_000).default(500_000),fadeOutUs:z.number().int().min(0).max(5_000_000).default(800_000)}).strict()).max(12).default([])}).passthrough();
/**
 * Owner narration lines (ADR-031): spoken by the configured TTS voice (the draft's own voice when it has narration),
 * measured now so each line gets a window that fits its audio; the render reuses that exact audio.
 */
async function ownerLines(store:Store,projectId:string,lines:{id:string;text:string;startUs:number}[],draftVoice:string|null){
 if(!lines.length)return {voiceId:draftVoice,lines:[] as {id:string;text:string;claimIds:string[];outputStartUs:number;outputEndUs:number}[]};
 for(const l of lines){const p=textProblem(l.text,'text.lower_third');if(p)throw new AppError('EDIT_VOICE_TEXT',`“${l.text.slice(0,60)}”: ${p}`,400);}
 const voiceId=draftVoice??ttsPlanningVoiceId(currentTtsSettings(store));
 if(!genericTtsProvider(voiceId))throw new AppError('EDIT_VOICE_PROVIDER','This draft uses a recorded voice; new lines need the configured text-to-speech voice. Ask the Director for a new draft instead.',409);
 const measured=await new TtsService(store,ttsRootFor(store)).measureForPlanning(projectId,voiceId,lines.map(l=>l.text));
 return {voiceId,lines:lines.map(l=>{const us=measured[l.text];if(!us)throw new AppError('EDIT_VOICE_MEASURE','A new narration line could not be spoken; check the voice in Settings.',409);return {id:l.id,text:l.text,claimIds:[] as string[],outputStartUs:l.startUs,outputEndUs:l.startUs+us+250_000};})};
}
/** Owner music cues: licensed tracks of this project, inside the video, at least the shortest cue. */
/** Music that lasts the whole stretch it was placed under (looped, crossfaded) and fades out over the video's last 3 s. */
const finishCues=<T extends {id:string;musicCandidateId:string;outputStartUs:number;outputEndUs:number;sourceOffsetUs:number;fadeInUs:number;fadeOutUs:number}>(store:Store,projectId:string,cues:T[],endUs:number)=>{const tracks=new Map(listApprovedMusic(store,projectId).map(m=>[m.id,m.durationUs]));return finishMusicCues(cues,id=>tracks.get(id)??undefined,endUs);};
function ownerCues(store:Store,projectId:string,added:{id:string;musicCandidateId:string;startUs:number;endUs:number;gainDb:number;fadeInUs:number;fadeOutUs:number}[],endUs:number){
 const licensed=new Set(listApprovedMusic(store,projectId).map(m=>m.id));
 return added.flatMap(m=>{if(!licensed.has(m.musicCandidateId))throw new AppError('EDIT_MUSIC_UNLICENSED','Use music from this project\'s licensed tracks.',400);const start=Math.min(m.startUs,endUs),len=Math.min(m.endUs,endUs)-start;if(len<MUSIC_CUE_LIMITS.minCueUs)return [];return [{id:m.id,musicCandidateId:m.musicCandidateId,outputStartUs:start,outputEndUs:start+len,sourceOffsetUs:0,gainDb:m.gainDb,fadeInUs:Math.min(m.fadeInUs,len),fadeOutUs:Math.min(m.fadeOutUs,len)}];});
}
const region=(r:{x:number;y:number;w:number;h:number})=>({space:'source_normalized' as const,transformVersion:'1' as const,x:r.x,y:r.y,w:Math.min(r.w,1-r.x),h:Math.min(r.h,1-r.y)});
/** Builds and validates one owner effect with the renderer's own schema. */
function ownerOperation(e:EffectInput,shownAsset:(us:number)=>string):Operation{
 const assetId=e.assetId??shownAsset(e.startUs),box=region(e.rect??{x:.3,y:.3,w:.4,h:.4}),text={kind:'CREATIVE' as const,text:e.text??'Text'};
 const params=e.op==='visual.zoom'?{startUs:e.startUs,endUs:e.endUs,assetId,rect:box,fromScale:e.fromScale??1,toScale:e.toScale??1.6}
  :e.op==='visual.highlight'?{startUs:e.startUs,endUs:e.endUs,assetId,rect:box,color:e.color??'amber'}
  :e.op==='visual.dim_surroundings'?{startUs:e.startUs,endUs:e.endUs,assetId,rect:box,opacity:e.opacity??0.45}
  :e.op==='visual.callout'?{startUs:e.startUs,endUs:e.endUs,assetId,rect:box,content:text,color:e.color??'amber'}
  :e.op==='visual.arrow'?{startUs:e.startUs,endUs:e.endUs,assetId,rect:box,color:e.color??'amber',direction:e.direction??'left'}
  :e.op==='visual.click'?{startUs:e.startUs,endUs:e.endUs,assetId,rect:box,color:e.color??'amber'}
  :e.op==='visual.blur'?{startUs:e.startUs,endUs:e.endUs}
  :e.op==='audio.sfx'?{startUs:e.startUs,endUs:e.endUs,sound:e.sound??'CLICK',gainDb:e.gainDb??-12}
  :{startUs:e.startUs,endUs:e.endUs,content:text,...(e.look?{look:e.look}:{}),...(e.place?{place:e.place}:{})};
 if(e.tune&&e.op!=='audio.sfx')(params as Record<string,unknown>).tune=e.tune;
 return operationSchemas[e.op].parse({id:e.id,op:e.op,version:1,dependsOn:[],params}) as Operation;
}
type Operation=NonNullable<EditPlan['operations']>[number];
const ONE_FRAME_US=33_334;

/** How a version plays the recordings' own sound (what the render does). */
function readSourceAudio(store:Store,versionId:string):z.infer<typeof SourceAudio>{try{const row=store.db.prepare('SELECT json FROM version_source_audio WHERE version_id=?').get(versionId) as {json:string}|undefined;const mode=row?(JSON.parse(row.json) as {mode?:string}).mode:null;return mode==='FULL'||mode==='UNDER_NARRATION'?mode:'OFF';}catch{return 'OFF';}}
function migrate(store:Store){store.db.exec('CREATE TABLE IF NOT EXISTS owner_edits(version_id TEXT PRIMARY KEY,project_id TEXT NOT NULL,json TEXT NOT NULL);CREATE TABLE IF NOT EXISTS editor_layouts(version_id TEXT PRIMARY KEY,project_id TEXT NOT NULL,json TEXT NOT NULL)');}
const readLayout=(store:Store,versionId:string)=>{migrate(store);const row=store.db.prepare('SELECT json FROM editor_layouts WHERE version_id=?').get(versionId) as {json:string}|undefined;return row?JSON.parse(row.json) as z.infer<typeof LayoutInput>:null;};
const saveLayout=(store:Store,projectId:string,versionId:string,layout:unknown)=>{if(layout==null)return;const value=LayoutInput.parse(layout);store.db.prepare('INSERT INTO editor_layouts VALUES(?,?,?) ON CONFLICT(version_id) DO UPDATE SET json=excluded.json').run(versionId,projectId,JSON.stringify(value));};
const timed=(op:Operation)=>{const p=op.params as {startUs?:unknown;endUs?:unknown};return typeof p.startUs==='number'&&typeof p.endUs==='number'?{startUs:p.startUs,endUs:p.endUs}:null;};
const LABELS:Record<string,string>={'visual.flow':'Signal trail','visual.reveal':'Reveal','visual.zoom':'Zoom','visual.highlight':'Highlight','visual.callout':'Callout','visual.pan':'Pan','visual.reframe':'Reframe','visual.arrow':'Arrow','visual.dim_surroundings':'Spotlight','motion.keyframes':'Motion','text.title':'Title','text.chapter':'Step','text.lower_third':'Caption','text.cta':'End card','visual.blur':'Blur','visual.click':'Click','audio.sfx':'Sound'};
function describe(op:Operation){const p=op.params as {content?:{kind:string;text?:string};rect?:{x:number;y:number;w:number;h:number};assetId?:string;fromScale?:number;toScale?:number;color?:string;opacity?:number};const t=timed(op);
 return t?{id:op.id,op:op.op,label:LABELS[op.op]??op.op.split('.').pop()!,text:p.content?.kind==='CREATIVE'?p.content.text??null:null,look:typeof (p as {look?:unknown}).look==='string'?(p as {look:string}).look:null,place:(p as {place?:{x:number;y:number}}).place??null,startUs:t.startUs,endUs:t.endUs,rect:p.rect?{x:p.rect.x,y:p.rect.y,w:p.rect.w,h:p.rect.h}:null,scale:p.toScale??null,fromScale:p.fromScale??null,color:p.color??null,opacity:p.opacity??null,assetId:p.assetId??null,contentKind:p.content?.kind??null,editable:(OWNER_EFFECTS as readonly string[]).includes(op.op),tune:(p as {tune?:unknown}).tune??null,sound:(p as {sound?:string}).sound??null,gainDb:(p as {gainDb?:number}).gainDb??null,direction:(p as {direction?:string}).direction??null}:null;}

/**
 * Editor workspace server (ADR-031). GET opens a version for editing (plan, narration, music, recordings with their light
 * editing copies, made once in the background). POST saves the owner's timeline as a new draft: effects, narration and
 * music follow their footage; the narration script is never changed; the parent draft stays as it was.
 */
/**
 * Autosave. The owner's working state — the unsaved
 * timeline of a draft, and the chat — is kept here as they work and restored when the page opens again. It is only
 * the owner's work in progress: nothing here becomes a version until the owner saves it.
 */
const AutosaveKey=z.string().regex(/^[a-z][a-z0-9:_-]{0,119}$/i);
const autosaveTable=(store:Store)=>store.db.exec('CREATE TABLE IF NOT EXISTS workspace_autosave(project_id TEXT NOT NULL,key TEXT NOT NULL,json TEXT NOT NULL,saved_at TEXT NOT NULL,PRIMARY KEY(project_id,key))');
function registerAutosave(app:FastifyInstance,store:Store){
 app.get<{Params:{id:string};Querystring:{key?:string}}>('/api/projects/:id/autosave',async req=>{
  const projectId=uuid.parse(req.params.id),key=AutosaveKey.parse(req.query.key);store.project(projectId);autosaveTable(store);
  const row=store.db.prepare('SELECT json,saved_at FROM workspace_autosave WHERE project_id=? AND key=?').get(projectId,key) as {json:string;saved_at:string}|undefined;
  return row?{value:JSON.parse(row.json) as unknown,savedAt:row.saved_at}:{value:null,savedAt:null};
 });
 app.put<{Params:{id:string};Querystring:{key?:string}}>('/api/projects/:id/autosave',async req=>{
  const projectId=uuid.parse(req.params.id),key=AutosaveKey.parse(req.query.key);store.project(projectId);autosaveTable(store);
  const body=z.object({value:z.unknown()}).strict().parse(req.body),json=JSON.stringify(body.value??null);
  if(json.length>900_000)throw new AppError('AUTOSAVE_TOO_LARGE','This work in progress is too large to keep automatically. Save it as a draft.',413);
  if(body.value==null)store.db.prepare('DELETE FROM workspace_autosave WHERE project_id=? AND key=?').run(projectId,key);
  else store.db.prepare('INSERT INTO workspace_autosave VALUES(?,?,?,?) ON CONFLICT(project_id,key) DO UPDATE SET json=excluded.json,saved_at=excluded.saved_at').run(projectId,key,json,now());
  return {ok:true,savedAt:now()};
 });
}

export function registerEditor(app:FastifyInstance,store:Store,changed:()=>void){
 registerAutosave(app,store);
 app.get<{Params:{id:string};Querystring:{versionId?:string;retry?:string}}>('/api/projects/:id/editor',async req=>{
  const projectId=uuid.parse(req.params.id);store.project(projectId);
  const versionId=req.query.versionId?uuid.parse(req.query.versionId):null,version=versionId?store.version(projectId,versionId):null;
  const plan=version?.plan??null,used=new Set(plan?.segments.map(s=>s.assetId)??[]);
  const retry=req.query.retry==='1',sources=store.sources(projectId).map(s=>{
   if((used.has(s.id)||!plan)&&!readEditProxy(store,s.id)&&(retry||!editProxyFailure(s.id)))void ensureEditProxy(store,projectId,s.id).then(()=>changed(),()=>changed());
   const edit=readEditProxy(store,s.id);
   const content=(s as {visual?:{content?:{x:number;y:number;w:number;h:number}}}).visual?.content??null;
   return {id:s.id,name:s.name,durationUs:s.durationUs,width:s.width,height:s.height,content,playbackId:s.playbackId??null,edit,editStatus:edit?'READY':editProxyRunning(s.id)?'PREPARING':editProxyFailure(s.id)?'FAILED':'PREPARING',editError:editProxyFailure(s.id)};
  });
  if(!version||!plan){
   // No draft yet: the timeline starts from the included recordings, in the owner's order, at full length.
   const segments=includedSources(store,projectId).map(({source})=>({assetId:source.id,inUs:0,outUs:source.durationUs,rate:1}));
   const busy=productionRunning(store,projectId),ready=segments.length>0&&sources.filter(s=>segments.some(g=>g.assetId===s.id)).every(s=>s.playbackId);
   return {version:null,manual:true,layout:null,sources,segments,effects:[],narration:[],music:[],sourceAudio:'FULL',productionNote:null,canEdit:ready&&!busy,reason:!segments.length?'Add a recording to start.':!ready?'The recording is still being prepared.':busy?'Wait for the current production to finish.':null};
  }
  let production:Production|null=null,productionNote:string|null=null;
  try{production=productionForVersion(store,projectId,version.id);}catch(error){productionNote=error instanceof Error?error.message:'Narration is not available for this version.';}
  /** Each music track's own audio, for hearing it in the live edit. */
  const trackAudio=(trackId:string)=>{try{return resolveApprovedMusic(store,projectId,trackId).assetId;}catch{return null;}};
  const run=runForVersion(store,projectId,version.id),busy=productionRunning(store,projectId),voice=narrationAudio(store,version.id,production?hashJson(production):null);
  return {version:{id:version.id,number:version.number,hash:version.hash},layout:readLayout(store,version.id),sources,
   segments:plan.segments.map(s=>({assetId:s.assetId,inUs:s.inUs,outUs:s.outUs,rate:s.rate,...(s.holdUs!=null?{holdUs:s.holdUs}:{})})),
   effects:(plan.operations??[]).map(describe).filter(Boolean),
   narration:production?.segments.map(l=>({id:l.id,text:l.text,startUs:l.outputStartUs,endUs:l.outputEndUs,audioAssetId:voice.get(l.id)??null}))??[],
   music:production?.musicCues?.map(c=>({id:c.id,startUs:c.outputStartUs,endUs:c.outputEndUs,gainDb:c.gainDb,fadeInUs:c.fadeInUs,fadeOutUs:c.fadeOutUs,sourceOffsetUs:c.sourceOffsetUs,trackId:c.musicCandidateId,assetId:trackAudio(c.musicCandidateId)}))??(production?.musicCandidateId?[{id:'bed',startUs:0,endUs:totalDuration(plan.segments),gainDb:-18,trackId:production.musicCandidateId,assetId:trackAudio(production.musicCandidateId)}]:[]),
   sourceAudio:readSourceAudio(store,version.id),productionNote,canEdit:!!run&&!busy,reason:!run?'This version was not made in this workspace.':busy?'Wait for the current production to finish.':null};
 });

 app.post<{Params:{id:string}}>('/api/projects/:id/editor/save',async req=>{
  const projectId=uuid.parse(req.params.id);migrate(store);const project=store.project(projectId);
  if((req.body as {baseVersionId?:unknown})?.baseVersionId===null){
   // A draft cut by hand from the recordings: the owner's clips and effects only (creative text), no narration.
   const manual=ManualInput.parse(req.body);if(productionRunning(store,projectId))throw new AppError('EDIT_BUSY','Wait for the current production to finish, then save.',409);
   const sources=new Map(store.sources(projectId).map(s=>[s.id,s]));for(const s of manual.segments){const src=sources.get(s.assetId);if(!src)throw new AppError('EDIT_SOURCE','A clip uses a recording that is not in this project.',400);if(s.outUs>src.durationUs)throw new AppError('EDIT_RANGE','A clip runs past the end of its recording.',400);}
   const segments=manual.segments as EditSegment[],endUs=totalDuration(segments),shown=(us:number)=>sourceAtOut(segments,us)??segments[0].assetId;
   const operations=manual.addedOperations.map(e=>{if(e.endUs<=e.startUs||e.endUs>endUs)throw new AppError('EDIT_EFFECT_TIME','An effect must start before it ends, inside the video.',400);return ownerOperation(e,shown);});
   // The plan title is checked like on-screen text because it is the suggested
   // publishing title. A hand-made edit takes the owner's own opening title, else the project name when it passes, else a neutral one.
   const ownTitle=manual.addedOperations.find(o=>o.op==='text.title'&&o.text&&!textProblem(o.text,'text.title'))?.text,planTitle=(ownTitle??(textProblem(project.title,'text.title')?'Edited video':project.title)).slice(0,160);
   const motion=projectMotion(store,projectId);const plan=editPlan.parse({schemaVersion:'1.0',evidenceClass:project.evidenceClass,projectId,title:planTitle,segments,highlights:[],operations,width:1280,height:720,fps:30,...(motion?{motion:resolveMotion(motion)}:{})});
   const voice=await ownerLines(store,projectId,manual.voiceAdded,null),placedVoice=placeNarration(voice.lines,timeMap(segments,segments),endUs,Object.fromEntries(voice.lines.map(l=>[l.id,l.outputStartUs])));
   const cues=finishCues(store,projectId,ownerCues(store,projectId,manual.musicAdded,endUs),endUs),spoken=placedVoice.lines;
   const production=cues.length||spoken.length?ProductionSchema.parse({narrationMode:spoken.length?'NARRATED':'NO_NARRATION',voiceId:spoken.length?voice.voiceId:null,segments:spoken,musicCandidateId:null,musicCues:cues}):null;
   const notes=[`Made by hand from the recordings: ${segments.length} clip(s), ${operations.length} effect(s)${cues.length?`, ${cues.length} music cue(s)`:''}, ${spoken.length?`${spoken.length} narration line(s) of your own`:'no narration'}.`];
   const version=store.db.transaction(()=>{const v=store.addVersion(projectId,plan);
    if(production){const record:OwnerEditRecord={ownerLines:spoken.map(l=>l.id),baseVersionId:null,baseHash:null,planHash:v.hash,production,productionHash:hashJson(production),notes,createdAt:now()};bindOwnerManualVersionTrust(store,projectId,v.id,{ownerEditHash:ownerEditHash(record),productionHash:record.productionHash});store.db.prepare('INSERT INTO owner_edits VALUES(?,?,?)').run(v.id,projectId,JSON.stringify(record));}
    else bindOwnerManualVersionTrust(store,projectId,v.id);store.updateProject(projectId,{state:'PROPOSAL_READY',latestPreviewId:null});store.audit('OWNER_MANUAL_DRAFT_SAVED',{projectId,versionId:v.id,segments:segments.length,operations:operations.length});saveLayout(store,projectId,v.id,(req.body as {layout?:unknown}).layout);return v;})();
   const run=startManualRun(store,projectId,version.id,notes,changed,SourceAudio.optional().parse((req.body as {sourceAudio?:unknown}).sourceAudio));return {versionId:version.id,runId:run.id,notes};
  }
  const body=SaveInput.parse(req.body);
  if(productionRunning(store,projectId))throw new AppError('EDIT_BUSY','Wait for the current production to finish, then save.',409);
  const base=store.version(projectId,body.baseVersionId);if(base.hash!==body.baseHash)throw new AppError('EDIT_BASE_CHANGED','This draft changed while you edited. Reload the editor.',409);
  if(!runForVersion(store,projectId,base.id))throw new AppError('EDIT_BASE_RUN_MISSING','Edit a draft made in this workspace.',409);
  const draftVoice=productionForVersion(store,projectId,base.id)?.voiceId??null,voice=await ownerLines(store,projectId,body.voiceAdded,draftVoice);
  const {plan,record,segments,kept,gone,notes}=buildOwnerEdit(store,projectId,base,body,voice);
  const version=store.db.transaction(()=>{
   const v=store.addVersion(projectId,plan,{parentVersionId:base.id}),full:OwnerEditRecord={...record,planHash:v.hash};
   const row=store.db.prepare('SELECT json FROM trust_versions WHERE project_id=? AND version_id=?').get(projectId,base.id);if(!row)throw new AppError('EDIT_BASE_TRUST_MISSING','Only drafts made by the Director can be edited.',409);
   const {fitProposalId:_f,fitFrom:_ff,restoredFrom:_r,sceneContentHash:_s,...snapshot}=JSON.parse(String(row.json));
   store.db.prepare('INSERT INTO trust_versions VALUES(?,?,?)').run(v.id,projectId,JSON.stringify({...snapshot,planHash:v.hash,productionHash:full.productionHash,ownerEditHash:ownerEditHash(full),createdAt:now()}));
   store.db.prepare('INSERT INTO owner_edits VALUES(?,?,?)').run(v.id,projectId,JSON.stringify(full));saveLayout(store,projectId,v.id,body.layout);
   store.updateProject(projectId,{state:'PROPOSAL_READY',latestPreviewId:null});
   store.audit('OWNER_TIMELINE_EDIT_SAVED',{projectId,baseVersionId:base.id,versionId:v.id,segments:segments.length,operations:kept.length,removedOperations:gone.size,addedOperations:body.addedOperations.length,changedOperations:body.changedOperations.length,ownerText:body.addedOperations.some(e=>e.text)||body.changedOperations.some(c=>c.text!==undefined),notes:notes.length});
   return v;
  })();
  const run=startOwnerEditRun(store,projectId,base.id,version.id,notes,changed,body.sourceAudio);
  return {versionId:version.id,runId:run.id,notes};
 });
}

/** Each narration line's own voice file for this version (configured TTS, or recorded speech), for the live edit preview. */
function narrationAudio(store:Store,versionId:string,productionHash:string|null){
 const out=new Map<string,string>(),table=(name:string)=>!!store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name);
 if(table('tts_outputs'))for(const row of store.db.prepare('SELECT json FROM tts_outputs WHERE version_id=?').all(versionId) as {json:string}[]){const o=JSON.parse(row.json) as {segmentId:string;audioId:string};out.set(o.segmentId,o.audioId);}
 if(productionHash&&table('speech_outputs'))for(const row of store.db.prepare('SELECT json FROM speech_outputs').all() as {json:string}[]){const o=JSON.parse(row.json) as {segmentId?:string;audioId?:string;productionHash?:string};if(o.productionHash===productionHash&&o.segmentId&&o.audioId&&!out.has(o.segmentId))out.set(o.segmentId,o.audioId);}
 return out;
}

/** The owner's edit as a plan and production (no writes): validated, effects/narration/music carried to the edited clock. */
export function buildOwnerEdit(store:Store,projectId:string,base:ReturnType<Store['version']>,body:z.infer<typeof SaveInput>,voice:{voiceId:string|null;lines:{id:string;text:string;claimIds:string[];outputStartUs:number;outputEndUs:number}[]}={voiceId:null,lines:[]}){
  const sources=new Map(store.sources(projectId).map(s=>[s.id,s]));
 for(const s of body.segments){const src=sources.get(s.assetId);if(!src)throw new AppError('EDIT_SOURCE','A clip uses a recording that is not in this project.',400);if(s.outUs>src.durationUs)throw new AppError('EDIT_RANGE','A clip runs past the end of its recording.',400);}
 let segments:EditSegment[]=body.segments.map(s=>({...s}));
 const notes:string[]=[],removed=new Set(body.removedOperationIds),before=base.plan.segments as EditSegment[];
 const baseProduction=productionForVersion(store,projectId,base.id);

 // Narration keeps its words and length; an overrun past the new end holds the last frame (at most 10 s).
 const removedLines=new Set(body.removedNarrationIds),fixed=Object.fromEntries(body.narrationPlacements.map(p=>[p.id,p.startUs]));
 // The owner's own lines (already on the edited clock) keep their place among the Director's.
 for(const l of voice.lines)fixed[l.id]=l.outputStartUs;
 const allLines=[...(baseProduction?.segments.filter(l=>!removedLines.has(l.id))??[]),...voice.lines];
 const place=(segs:EditSegment[])=>allLines.length?placeNarration(allLines,timeMap(before,segs),totalDuration(segs),fixed):null;
 let placed=place(segments);
 if(placed&&placed.overrunUs>0){const last=segments.at(-1)!,hold=Math.min(10_000_000,placed.overrunUs+300_000);
  segments=[...segments,{assetId:last.assetId,inUs:Math.max(last.inUs,(last.holdUs!=null?last.inUs:last.outUs)-ONE_FRAME_US),outUs:last.holdUs!=null?last.outUs:last.outUs,rate:1,holdUs:hold}];
  placed=place(segments);notes.push(`The last frame is held ${(hold/1e6).toFixed(1)} s so the narration can finish.`);}
 const map=timeMap(before,segments),endUs=totalDuration(segments);

 // Effects follow their footage; an effect whose footage was removed (or that depends on one) is dropped and named.
 const kept:Operation[]=[],gone=new Set<string>();
 for(const op of base.plan.operations??[]){
  if(removed.has(op.id)||op.dependsOn.some(d=>gone.has(d))){gone.add(op.id);continue;}
  const t=timed(op);if(!t||body.changedOperations.some(c=>c.id===op.id&&c.startUs!==undefined)){kept.push(op);continue;}
  const r=remapRange(map,t);if(!r){gone.add(op.id);notes.push(`${LABELS[op.op]??op.op} at ${(t.startUs/1e6).toFixed(1)} s was removed with its footage.`);continue;}
  kept.push({...op,params:{...op.params,startUs:r.startUs,endUs:Math.min(r.endUs,endUs)}} as Operation);
 }
 // Owner changes carry final times on the edited clock; a fact the Director cited keeps its words.
 const changes=new Map(body.changedOperations.map(c=>[c.id,c]));
 for(const [i,op] of kept.entries()){const c=changes.get(op.id);if(!c)continue;
  if(!(OWNER_EFFECTS as readonly string[]).includes(op.op))throw new AppError('EDIT_EFFECT_LOCKED','This effect can be removed but not changed here.',400);
  const p={...(op.params as Record<string,unknown>)},content=p.content as {kind:string}|undefined;
  if(c.text!==undefined&&content?.kind!=='CREATIVE')throw new AppError('EDIT_FACT_TEXT','Text that states a checked fact cannot be rewritten; remove the effect and add your own text instead.',400);
  for(const k of ['startUs','endUs','fromScale','toScale','color','opacity'] as const)if(c[k]!==undefined)p[k]=c[k];
  if(c.rect)p.rect=region(c.rect as {x:number;y:number;w:number;h:number});if(c.text!==undefined)p.content={kind:'CREATIVE',text:c.text};if(c.assetId)p.assetId=c.assetId;
  if(c.look!==undefined&&['text.title','text.chapter','text.lower_third','text.cta'].includes(op.op))p.look=c.look;
  if(c.place!==undefined&&['text.title','text.chapter','text.lower_third','text.cta'].includes(op.op))p.place=c.place;
  if(c.tune!==undefined&&op.op!=='audio.sfx'){if(Object.keys(c.tune).length)p.tune=c.tune;else delete p.tune;}
  if(op.op==='audio.sfx'){if(c.sound)p.sound=c.sound;if(c.gainDb!==undefined)p.gainDb=c.gainDb;}
  if(op.op==='visual.arrow'&&c.direction)p.direction=c.direction;
  kept[i]=operationSchemas[op.op as typeof OWNER_EFFECTS[number]].parse({...op,params:p}) as Operation;
 }
 const ids=new Set(kept.map(o=>o.id)),shown=(us:number)=>{const at=sourceAtOut(segments,us);return at??segments[0].assetId;};
 for(const e of body.addedOperations){if(ids.has(e.id))throw new AppError('EDIT_EFFECT_ID','Two effects share an id.',400);if(e.endUs<=e.startUs||e.endUs>endUs)throw new AppError('EDIT_EFFECT_TIME','An effect must start before it ends, inside the video.',400);ids.add(e.id);kept.push(ownerOperation(e,shown));}
 if(body.addedOperations.length||body.changedOperations.length)notes.push(`${body.addedOperations.length} effect(s) added and ${body.changedOperations.length} changed by hand.`);
 let production:Production|null=null;
 const baseProd:Production|null=baseProduction??(voice.lines.length?{narrationMode:'NARRATED',voiceId:voice.voiceId,segments:[],musicCandidateId:null}:null);
 // One sound: the owner's own music replaces the draft's single music bed, and the bed can be removed.
 const dropBed=body.removedMusicIds.includes('bed')||body.musicAdded.length>0;
 if(baseProd){
  if(voice.lines.length)notes.push(`${voice.lines.length} narration line(s) of your own added.`);
  if(removedLines.size)notes.push(`${removedLines.size} narration line(s) removed by hand.`);
  if(body.narrationPlacements.length)notes.push(`${body.narrationPlacements.length} narration line(s) moved by hand.`);
  if(placed?.dropped.length)notes.push(`${placed.dropped.length} narration line(s) were removed because their footage was cut.`);
  if(placed?.moved.length)notes.push(`${placed.moved.length} narration line(s) moved to stay with the video.`);
  const musicEdits=new Map(body.musicChanges.map(m=>[m.id,m])),removedCues=new Set(body.removedMusicIds.filter(id=>id!=='bed'));
  const cues=baseProd.musicCues?.flatMap(c=>{
   if(removedCues.has(c.id))return [];const m=musicEdits.get(c.id),r=m?.startUs!==undefined&&m.endUs!==undefined?{startUs:m.startUs,endUs:m.endUs}:remapRange(map,{startUs:c.outputStartUs,endUs:c.outputEndUs});if(!r)return [];
   const start=Math.min(r.startUs,endUs),len=Math.min(r.endUs,endUs)-start;if(len<MUSIC_CUE_LIMITS.minCueUs)return [];
   return [{...c,outputStartUs:start,outputEndUs:start+len,gainDb:m?.gainDb??c.gainDb,fadeInUs:Math.min(m?.fadeInUs??c.fadeInUs,len),fadeOutUs:Math.min(m?.fadeOutUs??c.fadeOutUs,len)}];});
  if(body.musicChanges.length||removedCues.size)notes.push(`Music changed by hand (${body.musicChanges.length} cue(s) adjusted, ${removedCues.size} removed).`);
  if(dropBed&&baseProd.musicCandidateId)notes.push(body.musicAdded.length?'Your music replaced the draft music bed.':'The draft music bed was removed.');
  const spoken=placed?.lines??[],narrated=(baseProd.narrationMode==='NARRATED'||voice.lines.length>0)&&spoken.length>0;
  production=ProductionSchema.parse({...baseProd,narrationMode:narrated?'NARRATED':'NO_NARRATION',voiceId:narrated?(baseProd.voiceId??voice.voiceId):null,segments:narrated?spoken:[],musicCandidateId:dropBed?null:baseProd.musicCandidateId,...(cues?{musicCues:cues}:{})});
 }
 if(body.musicAdded.length){
  const extra=ownerCues(store,projectId,body.musicAdded,endUs);
  if(extra.length){production=ProductionSchema.parse(production?{...production,musicCues:[...(production.musicCues??[]),...extra]}:{narrationMode:'NO_NARRATION',voiceId:null,segments:[],musicCandidateId:null,musicCues:extra});notes.push(`${extra.length} music cue(s) added by hand.`);}
 }
 if(production?.musicCues?.length)production=ProductionSchema.parse({...production,musicCues:finishCues(store,projectId,production.musicCues,endUs)});
 const plan=editPlan.parse({...base.plan,segments,operations:kept});
 const record:Omit<OwnerEditRecord,'planHash'>={ownerLines:voice.lines.map(l=>l.id).filter(id=>production?.segments.some(x=>x.id===id)),baseVersionId:base.id,baseHash:base.hash,production,productionHash:production?hashJson(production):null,notes,createdAt:now()};
 return {plan,record,segments,kept,gone,notes};
}
