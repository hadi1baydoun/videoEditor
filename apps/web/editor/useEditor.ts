import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {locate,placeNarration,remapRange,removeRange,removeSegment,setRate,sourceAt,splitAt,starts,segmentDuration,timeMap,totalDuration,type EditSegment} from '../../../packages/editor/timeline';
import type {EditCommand} from '../../../packages/editor/commands';
import {checkEdit,freeSlot,textProblem} from '../../../packages/editor/validate';
import type {Request} from '../simple/model';
import {readAutosave,useAutosave} from './autosave';
import type {LiveEffect,LiveSource,Tune} from './LiveScreen';
import type {Lane,Selection,TimelineSource} from './Timeline';

interface EditProxy {proxyAssetId:string;spriteAssetId:string;intervalUs:number;cols:number;rows:number;count:number;thumbWidth:number;thumbHeight:number}
interface EditorSource {id:string;name:string;durationUs:number;width:number;height:number;content?:{x:number;y:number;w:number;h:number}|null;playbackId:string|null;edit:EditProxy|null;editStatus:'READY'|'PREPARING'|'FAILED';editError:string|null}
export interface Layer {id:string;name:string}
export interface EditorLayout {layers:Layer[];layerOf:Record<string,string>}
export interface EditorData {manual?:boolean;layout?:EditorLayout|null;version:{id:string;number:number;hash:string}|null;sources:EditorSource[];segments?:EditSegment[];effects?:LiveEffect[];narration?:{id:string;text:string;startUs:number;endUs:number;audioAssetId:string|null}[];music?:{id:string;startUs:number;endUs:number;gainDb?:number;fadeInUs?:number;fadeOutUs?:number;sourceOffsetUs?:number;trackId?:string;assetId?:string|null}[];productionNote?:string|null;sourceAudio?:SourceAudio;canEdit:boolean;reason:string|null}
/** The recordings' own sound: off, quietly under the narration, or full (as the render plays it). */
export type SourceAudio='OFF'|'UNDER_NARRATION'|'FULL';
export type EffectPatch=Partial<Pick<LiveEffect,'startUs'|'endUs'|'rect'|'scale'|'fromScale'|'color'|'opacity'|'text'|'look'|'place'|'tune'|'sound'|'gainDb'|'direction'>>;
export interface MusicPatch {startUs?:number;endUs?:number;gainDb?:number;fadeInUs?:number;fadeOutUs?:number}
interface Working {layers:Layer[];layerOf:Record<string,string>;segments:EditSegment[];removed:string[];changed:Record<string,EffectPatch>;added:LiveEffect[];voiceAt:Record<string,number>;voiceRemoved:string[];music:Record<string,MusicPatch>;musicRemoved:string[];musicAdded:AddedCue[];voiceAdded:AddedLine[];sourceAudio?:SourceAudio}
/** A narration line written by the owner (or the chat on the owner's order); spoken by the voice when the draft is saved. */
export interface AddedLine {id:string;text:string;startUs:number}
/** Until it is spoken, a new line's length is estimated (about 15 characters a second). */
export const estimateLineUs=(text:string)=>Math.max(1_200_000,Math.round(text.length/15*1e6)+400_000);
export interface AddedCue {id:string;trackId:string;name:string;startUs:number;endUs:number;gainDb:number;fadeInUs:number;fadeOutUs:number}
/** Effects the owner can add (the renderer's own presets). A zoom eases in, holds and eases back out, as rendered. */
export const EFFECT_PRESETS=[
 {key:'zoom-in',label:'Zoom in',op:'visual.zoom',fromScale:1,scale:1.6},
 {key:'highlight',label:'Highlight',op:'visual.highlight'},{key:'spotlight',label:'Spotlight',op:'visual.dim_surroundings'},{key:'callout',label:'Callout',op:'visual.callout',text:'Look here'},
 {key:'arrow',label:'Arrow',op:'visual.arrow'},{key:'click',label:'Click ring',op:'visual.click'},{key:'blur',label:'Blur background',op:'visual.blur'},
 {key:'ring',label:'Ring highlight',op:'visual.highlight',tune:{shape:'RING'}},{key:'underline',label:'Underline',op:'visual.highlight',tune:{shape:'UNDERLINE',dim:0}},{key:'brackets',label:'Corner brackets',op:'visual.highlight',tune:{shape:'BRACKETS',dim:0}},{key:'pulse',label:'Pulsing box',op:'visual.highlight',tune:{pulse:true,glow:0.7}},
 {key:'sfx-click',label:'Click sound',op:'audio.sfx',sound:'CLICK'},{key:'sfx-whoosh',label:'Whoosh',op:'audio.sfx',sound:'WHOOSH'},{key:'sfx-swoosh',label:'Swoosh down',op:'audio.sfx',sound:'SWOOSH_DOWN'},{key:'sfx-pop',label:'Pop',op:'audio.sfx',sound:'POP'},{key:'sfx-ding',label:'Ding',op:'audio.sfx',sound:'DING'},{key:'sfx-rise',label:'Rise',op:'audio.sfx',sound:'RISE'},{key:'sfx-typing',label:'Typing',op:'audio.sfx',sound:'TYPING'},{key:'sfx-impact',label:'Impact',op:'audio.sfx',sound:'IMPACT'},
 {key:'title',label:'Title',op:'text.title',text:'Title'},{key:'chapter',label:'Step label',op:'text.chapter',text:'Next step'},{key:'lower',label:'Caption',op:'text.lower_third',text:'Caption'},{key:'cta',label:'End card',op:'text.cta',text:'Thanks for watching'},
] as const;
export type PresetKey=typeof EFFECT_PRESETS[number]['key'];
const DEFAULT_LAYERS:Layer[]=[{id:'text',name:'Text'},{id:'effects',name:'Effects'}];
const LABEL:Record<string,string>={'visual.flow':'Signal trail','visual.reveal':'Reveal','visual.zoom':'Zoom','visual.highlight':'Highlight','visual.dim_surroundings':'Spotlight','visual.callout':'Callout','text.title':'Title','text.chapter':'Step','text.lower_third':'Caption','text.cta':'End card','visual.arrow':'Arrow','visual.click':'Click','visual.blur':'Blur','audio.sfx':'Sound'};
export type Editor=ReturnType<typeof useEditor>;

/** Editor state for one draft version: the owner's working timeline, undo/redo, and what follows each edit. */
export function useEditor(projectId:string,versionId:string|null,request:Request,onSaved:(notes:string[])=>void){
 /** The project's licensed music with each track's audio file (for the media box and for hearing music in the live edit). */
 const [tracks,setTracks]=useState<{id:string;title:string;creator:string;durationUs:number;assetId:string|null}[]>([]);
 const loadTracks=useCallback(async()=>{try{setTracks((await request<{tracks:typeof tracks}>(`/api/projects/${projectId}/music/tracks`)).tracks);}catch{/* the media box shows what it has */}},[projectId,request]);
 useEffect(()=>{void loadTracks();},[loadTracks]);
 const [data,setData]=useState<EditorData|null>(null),[error,setError]=useState(''),[saving,setSaving]=useState(false);
 const [past,setPast]=useState<Working[]>([]),[future,setFuture]=useState<Working[]>([]),[work,setWork]=useState<Working|null>(null);
 const [activeLayer,setActiveLayer]=useState<string|null>(null),[selection,setSelection]=useState<Selection>(null),[marks,setMarks]=useState<{inUs:number|null;outUs:number|null}>({inUs:null,outUs:null});
 const load=useCallback(async(retry=false)=>{try{const d=await request<EditorData>(`/api/projects/${projectId}/editor${versionId?`?versionId=${versionId}`:''}${retry?`${versionId?'&':'?'}retry=1`:''}`);setData(d);setError('');return d;}catch(e){setError(e instanceof Error?e.message:'The editor could not open this draft.');return null;}},[projectId,versionId,request]);
 useEffect(()=>{gesture.current=null;setData(null);setWork(null);setPast([]);setFuture([]);setSelection(null);setMarks({inUs:null,outUs:null});setRestored(false);void load();},[load]);
 const preparing=!!data?.sources.some(s=>s.editStatus==='PREPARING');
 useEffect(()=>{if(!preparing)return;const t=setInterval(()=>void load(),3000);return()=>clearInterval(t);},[preparing,load]);

 const base=useMemo<Working|null>(()=>data?.segments?{layers:data.layout?.layers??DEFAULT_LAYERS,layerOf:data.layout?.layerOf??{},segments:data.segments,removed:[],changed:{},added:[],voiceAt:{},voiceRemoved:[],music:{},musicRemoved:[],musicAdded:[],voiceAdded:[]}:null,[data]);
 const current=work??base,dirty=!!work&&!!base&&JSON.stringify(work)!==JSON.stringify(base);
 /** The latest working timeline, updated at once by every change, so several changes in a row (an AI reply) build on each other. */
 const live=useRef<Working|null>(null);live.current=current;
 // Autosave: unsaved work is kept on the app as it changes and comes back after a reload.
 const saveKey=data?`editor-${data.version?.id??'manual'}`:null,baseSig=data?(data.version?.hash??`manual:${JSON.stringify(data.segments??[])}`):'';
 const [restoredFor,setRestoredFor]=useState<string|null>(null),[restored,setRestored]=useState(false);
 useEffect(()=>{
  if(!saveKey||!data||restoredFor===saveKey)return;let cancelled=false;
  void readAutosave<{base:string;work:Working}>(request,projectId,saveKey).then(kept=>{
   if(cancelled)return;const ids=new Set(data.sources.map(s=>s.id));
   if(kept?.work&&kept.base===baseSig&&kept.work.segments?.length&&kept.work.segments.every(s=>ids.has(s.assetId))){live.current=kept.work;setWork(kept.work);setRestored(true);}
   setRestoredFor(saveKey);
  });
  return()=>{cancelled=true;};
 },[saveKey,data]);// eslint-disable-line react-hooks/exhaustive-deps
 const {failed:autosaveFailed}=useAutosave(request,projectId,saveKey,dirty&&work?{base:baseSig,work}:null,restoredFor===saveKey);
 /** A change still being made (a drag, a slider): the timeline before it, so it becomes one undo step when it is final. */
 const gesture=useRef<{before:Working;segments:boolean}|null>(null);
 const setLive=(w:Working|null)=>{live.current=w??base;setWork(w);};
 const preview=(next:Working,segments=false)=>{if(!gesture.current)gesture.current={before:cur(),segments};setLive(next);};
 /** Inside edit functions: the latest working timeline (null only before the editor has loaded). */
 const cur=()=>live.current as Working;
 const commit=(next:Working)=>{const prev=gesture.current?.before??cur();gesture.current=null;if(!prev)return;setPast(p=>[...p.slice(-99),prev]);setFuture([]);setLive(next);};
 /** A timeline change: owner-timed effects follow their footage exactly as Director effects do. */
 const change=(segments:EditSegment[],final=true)=>{
  if(!cur())return;const w=gesture.current?.segments?gesture.current.before:cur(),map=timeMap(w.segments,segments),end=totalDuration(segments);
  const follow=<T extends {startUs:number;endUs:number}>(e:T)=>{const r=remapRange(map,e);return r?{...e,startUs:r.startUs,endUs:Math.min(r.endUs,end)}:null;};
  const added=w.added.flatMap(e=>{const r=follow(e);return r?[r]:[];});
  const removed=[...w.removed],changed:Record<string,EffectPatch>={};
  for(const [id,p] of Object.entries(w.changed)){if(p.startUs===undefined||p.endUs===undefined){changed[id]=p;continue;}const r=follow({startUs:p.startUs,endUs:p.endUs});if(r)changed[id]={...p,...r};else removed.push(id);}
  // Lines and cues the owner placed follow their footage too.
  const voiceAt:Record<string,number>={};for(const [id,at] of Object.entries(w.voiceAt)){const t=map(at,'next');if(t!=null&&t<end)voiceAt[id]=t;}
  const music:Record<string,MusicPatch>={};for(const [id,m] of Object.entries(w.music)){if(m.startUs===undefined||m.endUs===undefined){music[id]=m;continue;}const r=follow({startUs:m.startUs,endUs:m.endUs});if(r)music[id]={...m,...r};}
  const musicAdded=w.musicAdded.flatMap(m=>{const r=follow(m);return r?[{...m,...r}]:[];});
  const voiceAdded=w.voiceAdded.flatMap(l=>{const t=map(l.startUs,'next');return t!=null&&t<end?[{...l,startUs:t}]:[];});
  const next={...w,segments,added,changed,removed,voiceAt,music,musicAdded,voiceAdded};if(final)commit(next);else preview(next,true);
 };
 const moveVoice=(id:string,startUs:number,final=true)=>{if(cur()){const w=cur(),owned=w.voiceAdded.some(l=>l.id===id),next=owned?{...w,voiceAdded:w.voiceAdded.map(l=>l.id===id?{...l,startUs:Math.max(0,startUs)}:l)}:{...w,voiceAt:{...w.voiceAt,[id]:Math.max(0,startUs)}};if(final)commit(next);else preview(next);}};
 const updateMusic=(id:string,patch:MusicPatch,final=true)=>{if(!cur())return;const owned=cur().musicAdded.some(m=>m.id===id);const next=owned?{...cur(),musicAdded:cur().musicAdded.map(m=>m.id===id?{...m,...patch}:m)}:{...cur(),music:{...cur().music,[id]:{...cur().music[id],...patch}}};if(final)commit(next);else preview(next);};
 const updateEffect=(id:string,patch:EffectPatch,final=true)=>{
  if(!cur())return;const owned=cur().added.some(e=>e.id===id);
  const next=owned?{...cur(),added:cur().added.map(e=>e.id===id?{...e,...patch}:e)}:{...cur(),changed:{...cur().changed,[id]:{...cur().changed[id],...patch}}};
  if(final)commit(next);else preview(next);
 };

 // Everything that follows the edit, computed exactly as the server will when saving.
 const derived=useMemo(()=>{
  if(!data?.segments||!current)return null;
  const map=timeMap(data.segments,current.segments),endUs=totalDuration(current.segments),removed=new Set(current.removed);
  const effects=[...(data.effects??[]).filter(e=>!removed.has(e.id)).flatMap(e=>{const p=current.changed[e.id];if(p?.startUs!==undefined&&p.endUs!==undefined)return [{...e,...p}];const r=remapRange(map,e);return r?[{...e,...p,startUs:r.startUs,endUs:Math.min(r.endUs,endUs)}]:[];}),...current.added].sort((a,b)=>a.startUs-b.startUs);
  const voiceRemoved=new Set(current.voiceRemoved),audio=new Map((data.narration??[]).map(l=>[l.id,l.audioAssetId]));
  const own=current.voiceAdded.map(l=>({id:l.id,text:l.text,outputStartUs:l.startUs,outputEndUs:l.startUs+estimateLineUs(l.text)}));
  const placed=placeNarration([...(data.narration??[]).filter(l=>!voiceRemoved.has(l.id)).map(l=>({id:l.id,text:l.text,outputStartUs:l.startUs,outputEndUs:l.endUs})),...own],map,endUs,{...current.voiceAt,...Object.fromEntries(own.map(l=>[l.id,l.outputStartUs]))});
  const mine=new Set(own.map(l=>l.id)),voice:Lane[]=placed.lines.map(l=>({id:l.id,startUs:l.outputStartUs,endUs:l.outputEndUs,text:l.text,audioUrl:audio.get(l.id)?`/api/assets/${audio.get(l.id)}`:null,editable:mine.has(l.id)?true:undefined}));
  const musicRemoved=new Set(current.musicRemoved);
  const music:Lane[]=(data.music??[]).filter(m=>!musicRemoved.has(m.id)).flatMap(m=>{const p=current.music[m.id],r=p?.startUs!==undefined&&p.endUs!==undefined?{startUs:p.startUs,endUs:p.endUs}:remapRange(map,m);return r?[{id:m.id,startUs:r.startUs,endUs:Math.min(r.endUs,endUs),gainDb:p?.gainDb??m.gainDb,fadeInUs:p?.fadeInUs??m.fadeInUs,fadeOutUs:p?.fadeOutUs??m.fadeOutUs,editable:m.id!=='bed',sourceOffsetUs:m.sourceOffsetUs??0,audioUrl:m.assetId?`/api/assets/${m.assetId}`:null,text:tracks.find(t=>t.id===m.trackId)?.title??null}]:[];}).concat(current.musicAdded.map(m=>{const a=tracks.find(t=>t.id===m.trackId)?.assetId;return {id:m.id,startUs:m.startUs,endUs:Math.min(m.endUs,endUs),text:m.name,gainDb:m.gainDb,fadeInUs:m.fadeInUs,fadeOutUs:m.fadeOutUs,editable:true,sourceOffsetUs:0,audioUrl:a?`/api/assets/${a}`:null};}));
  const layerIds=new Set(current.layers.map(l=>l.id)),layerFor=(e:LiveEffect)=>{const set=current.layerOf[e.id];if(set&&layerIds.has(set))return set;const byType=e.op.startsWith('text.')?'text':'effects';return layerIds.has(byType)?byType:current.layers[0]?.id??'effects';};
  const placedFx=effects.map(e=>({...e,layer:layerFor(e)}));
  const problems=checkEdit(effects.map(e=>({...e,changedText:current.changed[e.id]?.text!==undefined})),current.segments);
  const recordingSound:SourceAudio=current.sourceAudio??data.sourceAudio??'OFF';
  return {effects:placedFx,voice,music,endUs,recordingSound,dropped:placed.dropped.length,overrunUs:placed.overrunUs,problems};
 },[data,current,tracks]);

 const sources=useMemo(()=>{
  const live:Record<string,LiveSource>={},timeline:Record<string,TimelineSource>={};
  for(const s of data?.sources??[]){
   live[s.id]={url:s.edit?`/api/assets/${s.edit.proxyAssetId}`:s.playbackId?`/api/assets/${s.playbackId}`:null,width:s.width,height:s.height,content:s.content??null};
   timeline[s.id]={name:s.name,durationUs:s.durationUs,strip:s.edit?{url:`/api/assets/${s.edit.spriteAssetId}`,intervalUs:s.edit.intervalUs,cols:s.edit.cols,rows:s.edit.rows,count:s.edit.count,thumbWidth:s.edit.thumbWidth,thumbHeight:s.edit.thumbHeight}:null};
  }
  return {live,timeline};
 },[data]);

 const actions={
  /** Undo the last n changes in one step (an AI reply that made several). */
  undo:(n=1)=>{gesture.current=null;const now=cur();if(!past.length||!now)return;const k=Math.min(n,past.length),redo=[...past.slice(past.length-k+1),now];setFuture(f=>[...redo,...f]);setLive(past[past.length-k]);setPast(p=>p.slice(0,p.length-k));setSelection(null);},
  redo:()=>{gesture.current=null;const now=cur();if(!future.length||!now)return;setPast(p=>[...p,now]);setLive(future[0]);setFuture(f=>f.slice(1));setSelection(null);},
  split:(atUs:number)=>{if(cur())change(splitAt(cur().segments,atUs));},
  setSpeed:(index:number,rate:number)=>{if(cur())change(setRate(cur().segments,index,rate));},
  /** How a clip comes in (fade, slide, gentle zoom) or a plain cut; timing never changes. */
  setEnter:(index:number,enter:'FADE'|'DIP'|'SLIDE'|'WIPE'|'IRIS'|'WHIP'|'ZOOM'|'BLUR'|null,enterMs?:number|null)=>{const w=cur();if(!w||!w.segments[index])return;const segments=w.segments.map((s,i)=>{if(i!==index)return s;const {enter:_e,enterMs:_m,...rest}=s;const ms=enterMs===undefined?s.enterMs:enterMs??undefined;return enter?{...rest,enter,...(ms?{enterMs:ms}:{})}:rest;});commit({...w,segments});},
  deleteSelection:()=>{
   if(!cur())return;
   if(marks.inUs!=null&&marks.outUs!=null&&marks.outUs>marks.inUs){change(removeRange(cur().segments,marks.inUs,marks.outUs));setMarks({inUs:null,outUs:null});return;}
   if(selection?.kind==='clip'){change(removeSegment(cur().segments,selection.index));setSelection(null);}
   else if(selection?.kind==='effect'){actions.removeEffect(selection.id);}
   else if(selection?.kind==='voice'){const id=selection.id,w=cur();commit(w.voiceAdded.some(l=>l.id===id)?{...w,voiceAdded:w.voiceAdded.filter(l=>l.id!==id)}:{...w,voiceRemoved:[...w.voiceRemoved,id]});setSelection(null);}
   else if(selection?.kind==='music'){const id=selection.id;commit(cur().musicAdded.some(m=>m.id===id)?{...cur(),musicAdded:cur().musicAdded.filter(m=>m.id!==id)}:{...cur(),musicRemoved:[...cur().musicRemoved,id]});setSelection(null);}
  },
  removeEffect:(id:string)=>{if(!cur())return;commit(cur().added.some(e=>e.id===id)?{...cur(),added:cur().added.filter(e=>e.id!==id)}:{...cur(),removed:[...cur().removed,id]});setSelection(null);},
  updateEffect,moveVoice,updateMusic,
  // ── layers: add, rename, reorder, delete (with their effects), move an effect between layers ──
  addLayer:()=>{if(!cur())return;const id=`layer-${Date.now().toString(36)}`,n=cur().layers.length+1;commit({...cur(),layers:[...cur().layers,{id,name:`Layer ${n}`}]});setActiveLayer(id);},
  renameLayer:(id:string,name:string)=>{if(cur()&&name.trim())commit({...cur(),layers:cur().layers.map(l=>l.id===id?{...l,name:name.trim().slice(0,40)}:l)});},
  moveLayer:(id:string,dir:-1|1)=>{if(!cur())return;const i=cur().layers.findIndex(l=>l.id===id),j=i+dir;if(i<0||j<0||j>=cur().layers.length)return;const layers=[...cur().layers];[layers[i],layers[j]]=[layers[j],layers[i]];commit({...cur(),layers});},
  deleteLayer:(id:string)=>{
   if(!cur()||!derived)return;const gone=new Set(derived.effects.filter(e=>e.layer===id).map(e=>e.id));
   commit({...cur(),layers:cur().layers.filter(l=>l.id!==id),added:cur().added.filter(e=>!gone.has(e.id)),removed:[...cur().removed,...[...gone].filter(x=>!cur().added.some(a=>a.id===x))]});
   if(activeLayer===id)setActiveLayer(null);setSelection(null);
  },
  /** A recording from the media box, inserted at a time (the clip under it is split there); everything later moves along. */
  insertClip:(assetId:string,atUs:number,durationUs:number)=>{
   if(!cur())return;const end=totalDuration(cur().segments),t=Math.max(0,Math.min(atUs,end)),segs=t>0&&t<end?splitAt(cur().segments,t):[...cur().segments];
   const at=starts(segs),index=t>=end?segs.length:Math.max(0,at.findIndex((s,i)=>s>=t-1&&i>=0));const clip:EditSegment={assetId,inUs:0,outUs:durationUs,rate:1};
   const next=[...segs.slice(0,index<0?segs.length:index),clip,...segs.slice(index<0?segs.length:index)];change(next);
  },
  /** A narration line of the owner's own (or the chat's, on the owner's order) at a time; spoken when the draft is saved. */
  addVoiceLine:(text:string,atUs:number)=>{const w=cur();if(!w)return null;const line:AddedLine={id:crypto.randomUUID(),text:text.trim().slice(0,400),startUs:Math.max(0,Math.min(atUs,totalDuration(w.segments)-500_000))};commit({...w,voiceAdded:[...w.voiceAdded,line]});return line;},
  /** Licensed music from the media box: a cue from a time, as long as the track (or to the end of the video). */
  addMusic:(trackId:string,name:string,atUs:number,durationUs:number,opts:{replace?:boolean}={})=>{
   // It plays to the end of the video: a shorter track repeats with crossfades in the draft (and loops in the live edit).
   // The draft's single music bed is always replaced by the owner's music; replace: one track only (the chat's default).
   void durationUs;const w=cur();if(!w)return;const end=totalDuration(w.segments),start=opts.replace?0:Math.max(0,Math.min(atUs,end-500_000)),cue:AddedCue={id:crypto.randomUUID(),trackId,name,startUs:start,endUs:end,gainDb:-18,fadeInUs:500_000,fadeOutUs:3_000_000};
   const others=opts.replace?(data?.music??[]).map(m=>m.id):(data?.music??[]).filter(m=>m.id==='bed').map(m=>m.id);
   commit({...w,musicAdded:[...(opts.replace?[]:w.musicAdded),cue],musicRemoved:[...new Set([...w.musicRemoved,...others])]});setSelection({kind:'music',id:cue.id});
  },
  /** Music cues the chat asked to remove (all of them when ids is null). Returns how many were removed. */
  removeMusic:(ids:string[]|null)=>{const w=cur();if(!w)return 0;const all=[...(data?.music??[]).filter(m=>!w.musicRemoved.includes(m.id)).map(m=>m.id),...w.musicAdded.map(m=>m.id)],gone=new Set(ids??all);const n=all.filter(id=>gone.has(id)).length;if(!n)return 0;
   commit({...w,musicAdded:w.musicAdded.filter(m=>!gone.has(m.id)),musicRemoved:[...new Set([...w.musicRemoved,...(data?.music??[]).filter(m=>gone.has(m.id)).map(m=>m.id)])]});setSelection(null);return n;},
  /** One music track under the whole video: keeps the named cue (or the longest), removes every other cue. */
  oneMusic:(keepId:string|null)=>{
   const w=cur();if(!w||!derived?.music.length)return null;const end=totalDuration(w.segments);
   const keep=derived.music.find(m=>m.id===keepId)??[...derived.music].sort((a,b)=>(b.endUs-b.startUs)-(a.endUs-a.startUs))[0];
   const owned=w.musicAdded.find(m=>m.id===keep.id),fromBase=(data?.music??[]).filter(m=>m.id!==keep.id).map(m=>m.id);
   const musicAdded=owned?[{...owned,startUs:0,endUs:end}]:[];
   const music=owned||keep.id==='bed'?w.music:{...w.music,[keep.id]:{...w.music[keep.id],startUs:0,endUs:end}};
   commit({...w,musicAdded,music,musicRemoved:[...new Set([...w.musicRemoved.filter(id=>id!==keep.id),...fromBase])]});return keep.text??'the music';
  },
  /** Music volume in dB (−30 quiet … 0 loud) for one cue or all of them. The single draft bed keeps its level. */
  setMusicVolume:(gainDb:number,id:string|null)=>{
   const w=cur();if(!w||!derived)return 0;const g=Math.max(-30,Math.min(0,gainDb)),ids=new Set(derived.music.filter(m=>m.id!=='bed'&&(!id||m.id===id)).map(m=>m.id));if(!ids.size)return 0;
   const music={...w.music};for(const m of (data?.music??[]))if(ids.has(m.id))music[m.id]={...music[m.id],gainDb:g};
   commit({...w,music,musicAdded:w.musicAdded.map(m=>ids.has(m.id)?{...m,gainDb:g}:m)});return ids.size;
  },
  /** Narration lines removed by id (the chat picks them by time or words). */
  removeVoiceLines:(ids:string[])=>{const w=cur();if(!w||!ids.length)return;const gone=new Set(ids);commit({...w,voiceAdded:w.voiceAdded.filter(l=>!gone.has(l.id)),voiceRemoved:[...new Set([...w.voiceRemoved,...ids.filter(id=>!w.voiceAdded.some(l=>l.id===id))])]});setSelection(null);},
  /** The recordings' own sound in this draft: off, quietly under the narration, or full. */
  setRecordingSound:(mode:SourceAudio)=>{const w=cur();if(w)commit({...w,sourceAudio:mode});},
  /** One text design for the whole draft in one undo step: captions and the opening title; null = the Director's own choice. */
  setTextDesign:(design:string|null)=>{const w=cur();if(!w||!derived)return;let changed={...w.changed},added=w.added;
   for(const e of derived.effects){if(!['text.title','text.chapter','text.lower_third','text.cta'].includes(e.op))continue;const look=design;
    if(w.added.some(a=>a.id===e.id)){added=added.map(a=>a.id===e.id?{...a,look}:a);continue;}
    const {look:_old,...rest}=changed[e.id]??{};changed=look?{...changed,[e.id]:{...rest,look}}:Object.keys(rest).length?{...changed,[e.id]:rest}:(({[e.id]:_gone,...others})=>others)(changed);}
   commit({...w,changed,added});},
  setEffectLayer:(effectId:string,layerId:string)=>{if(cur())commit({...cur(),layerOf:{...cur().layerOf,[effectId]:layerId}});},
  addEffect:(key:PresetKey,atUs:number,opts:{durationUs?:number|null;text?:string|null;scale?:number;color?:string;opacity?:number;tune?:Tune|null;sound?:string|null;gainDb?:number|null;direction?:string|null}={})=>{
   if(!cur())return null;const preset=EFFECT_PRESETS.find(p=>p.key===key)!,end=totalDuration(cur().segments),sound=opts.sound??('sound' in preset?preset.sound:null),length=preset.op==='text.cta'?4_000_000:preset.op==='audio.sfx'?(sound==='DING'?1_400_000:sound==='CLICK'||sound==='POP'?400_000:1_000_000):preset.op==='visual.click'?900_000:3_000_000;
   const wanted=Math.max(300_000,opts.durationUs??length),startUs=Math.max(0,Math.min(freeSlot(derived?.effects??[],preset.op,atUs,wanted,end),end-500_000)),endUs=Math.min(end,startUs+wanted),visual=preset.op.startsWith('visual.')&&preset.op!=='visual.blur',marked=['visual.highlight','visual.callout','visual.arrow','visual.click'].includes(preset.op);
   const effect:LiveEffect={id:`owner-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,6)}`,op:preset.op,label:LABEL[preset.op]??preset.label,text:opts.text??('text' in preset?preset.text:null),startUs,endUs,
    rect:visual?(preset.op==='visual.click'?{x:.45,y:.45,w:.06,h:.06}:{x:.3,y:.3,w:.4,h:.4}):null,scale:'scale' in preset?preset.scale:null,fromScale:'fromScale' in preset?preset.fromScale:null,color:marked?'amber':null,opacity:preset.op==='visual.dim_surroundings'?0.45:null,
    assetId:visual?sourceAt(cur().segments,startUs)?.assetId??null:null,contentKind:'text' in preset?'CREATIVE':null,editable:true,owner:true,
    tune:opts.tune??('tune' in preset?{...preset.tune}:null),sound,gainDb:preset.op==='audio.sfx'?opts.gainDb??-12:null,direction:preset.op==='visual.arrow'?opts.direction??'left':null};
   if(opts.scale!=null)effect.scale=opts.scale;if(opts.color&&effect.color)effect.color=opts.color;if(opts.opacity!=null&&effect.opacity!=null)effect.opacity=opts.opacity;
   const layer=activeLayer&&cur().layers.some(l=>l.id===activeLayer)?activeLayer:null;
   const w=cur();commit({...w,added:[...w.added,effect],layerOf:layer?{...w.layerOf,[effect.id]:layer}:w.layerOf});setSelection({kind:'effect',id:effect.id});return effect;
  },
  mark:(edge:'in'|'out',atUs:number)=>setMarks(m=>edge==='in'?{inUs:atUs,outUs:m.outUs!=null&&m.outUs>atUs?m.outUs:null}:{inUs:m.inUs!=null&&m.inUs<atUs?m.inUs:null,outUs:atUs}),
  clearMarks:()=>setMarks({inUs:null,outUs:null}),
  discard:()=>{gesture.current=null;setLive(null);setPast([]);setFuture([]);setSelection(null);setMarks({inUs:null,outUs:null});},
  retryCopies:()=>void load(true),
  /** An instant instruction from the AI panel; returns a reason when it cannot be applied here. */
  applyCommand:(c:EditCommand,playheadUs:number):string|null=>{
   if(!cur()||!data?.canEdit)return data?.reason??'Open a draft to edit it.';const end=totalDuration(cur().segments),inside=(us:number)=>us>=0&&us<=end;
   if(c.kind==='remove'){if(!inside(c.fromUs)||c.toUs<=c.fromUs)return `The video is ${(end/1e6).toFixed(1)} s long; that range is outside it.`;change(removeRange(cur().segments,c.fromUs,Math.min(c.toUs,end)));return null;}
   if(c.kind==='split'){if(!inside(c.atUs))return 'That time is outside the video.';change(splitAt(cur().segments,c.atUs));return null;}
   if(c.kind==='speed'){
    if(c.fromUs!=null&&c.toUs!=null){const from=c.fromUs;if(!inside(from)||c.toUs<=from)return 'That range is outside the video.';const to=Math.min(c.toUs,end);let segs=splitAt(splitAt(cur().segments,to),from);const at=starts(segs);segs=segs.map((s,i)=>{const mid=at[i]+segmentDuration(s)/2;return mid>=from&&mid<to&&s.holdUs==null?{...s,rate:c.rate}:s;});change(segs);return null;}
    const index=selection?.kind==='clip'?selection.index:locate(cur().segments,playheadUs).index;change(setRate(cur().segments,index,c.rate));return null;
   }
   if(c.kind==='effect'){const at=c.atUs??playheadUs;if(!inside(at))return 'That time is outside the video.';{const op=EFFECT_PRESETS.find(p=>p.key===c.preset)?.op??'';const bad=c.text&&op.startsWith('text.')?textProblem(c.text,op):null;if(bad)return `“${(c.text??'').slice(0,60)}”: ${bad}`;}const o=c.opts??{},preset=EFFECT_PRESETS.find(p=>p.key===c.preset),base='tune' in (preset??{})?(preset as {tune:Tune}).tune:{};actions.addEffect(c.preset,at,{durationUs:c.durationUs,text:c.text,...(o.tune?{tune:{...base,...o.tune} as Tune}:{}),...(o.gainDb!=null?{gainDb:o.gainDb}:{}),...(o.direction?{direction:o.direction}:{}),...(o.scale!=null?{scale:o.scale}:{})});return null;}
   if(c.kind==='deleteSelection'){if(!selection&&!(marks.inUs!=null&&marks.outUs!=null))return 'Select a clip or an effect first.';actions.deleteSelection();return null;}
   return null;
  },
  save:async()=>{
   if(!cur()||!data||(!data.version&&!data.manual))return {ok:false as const,error:'There is no edit open to save.'};if(!dirty&&!data.manual)return {ok:true as const};setSaving(true);setError('');const derivedIds=new Set(derived?.effects.map(e=>e.id)??[]);
   try{const out=await request<{versionId:string;runId:string;notes:string[]}>(`/api/projects/${projectId}/editor/save`,{method:'POST',body:JSON.stringify({baseVersionId:data.version?.id??null,baseHash:data.version?.hash??null,layout:{layers:cur().layers,layerOf:Object.fromEntries(Object.entries(cur().layerOf).filter(([id,l])=>cur().layers.some(x=>x.id===l)&&(derivedIds.has(id))))},segments:cur().segments,removedOperationIds:cur().removed,
     addedOperations:cur().added.map(e=>({id:e.id,op:e.op,startUs:e.startUs,endUs:e.endUs,...(e.assetId?{assetId:e.assetId}:{}),...(e.rect?{rect:e.rect}:{}),...(e.op==='visual.zoom'?{fromScale:e.fromScale??1,toScale:e.scale??1.6}:{}),...(e.color?{color:e.color}:{}),...(e.opacity!=null?{opacity:e.opacity}:{}),...(e.text?{text:e.text}:{}),...(e.look&&e.op.startsWith('text.')?{look:e.look}:{}),...(e.place&&e.op.startsWith('text.')?{place:e.place}:{}),...(e.tune&&Object.keys(e.tune).length?{tune:e.tune}:{}),...(e.sound?{sound:e.sound}:{}),...(e.gainDb!=null?{gainDb:e.gainDb}:{}),...(e.direction?{direction:e.direction}:{})})),
     narrationPlacements:Object.entries(cur().voiceAt).filter(([id])=>!cur().voiceRemoved.includes(id)).map(([id,startUs])=>({id,startUs})),removedNarrationIds:cur().voiceRemoved,
     voiceAdded:cur().voiceAdded,
     musicAdded:cur().musicAdded.map(m=>({id:m.id,musicCandidateId:m.trackId,startUs:m.startUs,endUs:m.endUs,gainDb:m.gainDb,fadeInUs:m.fadeInUs,fadeOutUs:m.fadeOutUs})),
     musicChanges:Object.entries(cur().music).filter(([id])=>!cur().musicRemoved.includes(id)&&id!=='bed').map(([id,m])=>({id,...m})),removedMusicIds:cur().musicRemoved,...(cur().sourceAudio?{sourceAudio:cur().sourceAudio}:{}),
     changedOperations:Object.entries(cur().changed).filter(([id])=>!cur().removed.includes(id)).map(([id,p])=>({id,...(p.startUs!==undefined?{startUs:p.startUs,endUs:p.endUs}:{}),...(p.rect?{rect:p.rect}:{}),...(p.scale!=null?{toScale:p.scale}:{}),...(p.fromScale!=null?{fromScale:p.fromScale}:{}),...(p.color?{color:p.color}:{}),...(p.opacity!=null?{opacity:p.opacity}:{}),...(p.look?{look:p.look}:{}),...(p.place?{place:p.place}:{}),...(p.tune!==undefined?{tune:p.tune??{}}:{}),...(p.sound?{sound:p.sound}:{}),...(p.gainDb!=null?{gainDb:p.gainDb}:{}),...(p.direction?{direction:p.direction}:{}),...(p.text!==undefined&&p.text!==null?{text:p.text}:{})}))})});
    gesture.current=null;setLive(null);setPast([]);setFuture([]);setSelection(null);onSaved(out.notes);return {ok:true as const};}
   catch(e){const message=e instanceof Error?e.message:'The edit could not be saved.';setError(message);return {ok:false as const,error:message};}
   finally{setSaving(false);}
  },
 };
 return {autosaveFailed:autosaveFailed&&dirty,restored:restored&&dirty,reload:()=>void load(),tracks,loadTracks,data,error,saving,current,dirty,derived,sources,activeLayer,setActiveLayer,selection,setSelection,marks,change,canUndo:past.length>0,canRedo:future.length>0,preparing,actions};
}
