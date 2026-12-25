import {useEffect,useRef,useState} from 'react';
import {ProduceBody,Progress,ReviewNotes,TechnicalDetails,defaultStyle,type StyleDraft} from '../simple/Cards';
import {failureInfo,type FailureInfo} from '../simple/model';
import {ALL_EFFORTS,effortLabel,nearestEffort,type AutoRun,type DirectorChoice,type Request} from '../simple/model';
import {segmentDuration,starts} from '../../../packages/editor/timeline';
import {describeCommand,parseCommand,type EditCommand} from '../../../packages/editor/commands';
import type {Production} from './useProduction';
import type {Tune} from './LiveScreen';
import {tuneSchema} from '../../../packages/timeline/schemas';
import {textProblem} from '../../../packages/editor/validate';
import {EFFECT_PRESETS,estimateLineUs,type Editor} from './useEditor';
import {ShowLog,mmss,type Show,type ShowStep} from './Show';
import {readAutosave,useAutosave} from './autosave';
import {cleanTune,knownTechniques,TECHNIQUE} from '../../../packages/photofilm/catalog';
import type {Clock,Player} from './Viewer';
import {Spending} from '../AiPage';
import {useWorkNotes} from './Revisions';

interface FoundTrack {id:string;title:string;creator:string;durationUs:number;assetId:string|null}
type Line={who:'you'|'ai';text:string;undo?:number;tracks?:FoundTrack[];id?:number;failure?:FailureInfo};
type ChatOut={reply:string;actions:ChatAction[];model:string};
/** A chat message answered on the server (it keeps running through a refresh or another page; see chat.ts). */
type Turn={id:string;message:string;status:'RUNNING'|'DONE'|'FAILED';result:ChatOut|null;error:{code:string;message:string}|null};
const pause=(ms:number)=>new Promise(r=>setTimeout(r,ms));
/** The local app was unreachable for a moment (for example while it restarted). */
const isOffline=(e:unknown)=>e instanceof TypeError||/failed to fetch|could not be reached/i.test(String((e as Error)?.message));
type Proposal={id:number;kind:'local';command:EditCommand;summary:string;say?:{text:string;atUs:number}}|{id:number;kind:'director';text:string}|{id:number;kind:'audio';summary:string;action:ChatAction};
interface ChatAction {settings?:string|null;query?:string|null;kind:'remove'|'split'|'speed'|'effect'|'seek'|'newDraft'|'makeVideo'|'saveDraft'|'say'|'findMusic'|'makePlan'|'render'|'makeFilm'|'voiceMode'|'editText'|'removeEffect'|'adjust'|'removeIdle'|'transition'|'reviseFilm'|'tuneFilm'|'cutdown'|'filmMusic'|'exportFilm'|'generateFootage'|'chooseModel'|AudioKind;gainDb?:number|null;fromSeconds:number|null;toSeconds:number|null;atSeconds:number|null;durationSeconds:number|null;rate:number|null;preset:string|null;text:string|null;instruction:string|null}
type AudioKind='oneSound'|'removeMusic'|'musicVolume'|'recordingSound'|'removeVoice'|'moveVoice';
const AUDIO:readonly string[]=['oneSound','removeMusic','musicVolume','recordingSound','removeVoice','moveVoice'];
const us=(s:number|null)=>s==null?null:Math.round(s*1e6);
/**
 * The film setup questions: the media are read first (PREPARING, with progress),
 * then six questions build the brief. Nothing is rendered until they are answered or "Decide for me" is chosen.
 */
type GateKey='VERSIONS'|'GOAL'|'STYLE'|'STORY'|'CONTENT'|'BRAND';
interface Gate {id:string;purpose:string;aspect:string;status:'PREPARING'|'OPEN'|'FAILED';auto?:boolean;awaitingChoices?:boolean;stage:string|null;error:string|null;source:'DIRECTOR'|'LOCAL';director:string|null;note:string|null;contentType:string|null;summary:string|null;questions:Array<{key:GateKey;title:string;options:Array<{label:string;detail:string}>}>}
type GateAnswer={key:GateKey;option:number;custom:string|null};
const DECIDE=/(decide for me|you choose|you decide|you pick|choose for me|pick for me|^\s*auto\b|auto-?pilot|قرر عني|قرر أنت|قرر انت|اختر أنت|اختر انت|اختار انت)/i;
/** "1, 2, 1, 4: my own words, …" → one answer per question, in order (option 4 carries the owner's own text). */
function parseGateReply(t:string,gate:Gate):GateAnswer[]|null{
 const parts=t.trim().split(/\s*,\s*(?=[1-4]\s*(?::|,|$))/);if(parts.length!==gate.questions.length)return null;const out:GateAnswer[]=[];
 for(const [i,p] of parts.entries()){const m=/^([1-4])\s*(?::\s*([\s\S]*))?$/.exec(p.trim());if(!m)return null;out.push({key:gate.questions[i].key,option:Number(m[1]),custom:m[2]?.trim()||null});}
 return out;
}
const SOUND_NAMES={OFF:'off',UNDER_NARRATION:'quietly under the narration',FULL:'full'} as const;
const has=(text:string|null|undefined,q:string|null|undefined)=>!!q&&!!text&&text.toLowerCase().includes(q.toLowerCase().trim());
/** What a sound action will do, in words. */
function describeAudio(a:ChatAction):string{
 const range=a.fromSeconds!=null&&a.toSeconds!=null?` ${mmss(us(a.fromSeconds)!)}–${mmss(us(a.toSeconds)!)}`:'';
 switch(a.kind){
  case 'oneSound':return `One sound: keep one music track${a.query?` (“${a.query}”)`:''} under the whole video and turn the recordings' own sound off`;
  case 'removeMusic':return `Remove ${a.query?`the music “${a.query}”`:range?`the music at${range}`:'all music'}`;
  case 'musicVolume':return `Set ${a.query?`“${a.query}”`:'the music'} to ${a.gainDb??-18} dB`;
  case 'recordingSound':return `Recording sound: ${SOUND_NAMES[(a.text??'OFF').toUpperCase() as keyof typeof SOUND_NAMES]??'off'}`;
  case 'removeVoice':return a.text==='all'?'Remove all narration':`Remove narration${a.query?` saying “${a.query}”`:range}`;
  case 'moveVoice':return `Move the narration${a.query?` “${a.query}”`:a.fromSeconds!=null?` at ${mmss(us(a.fromSeconds)!)}`:''} to ${mmss(us(a.atSeconds)??0)}`;
  default:return 'Sound change';
 }
}
/** Undo steps made beyond one by the last sound action (oneSound can make two). */
let extraEdits=0;
/** Carries out a sound action on the editor as it is now; returns a reason when nothing could be done. */
function runAudio(e:Editor,a:ChatAction):string|null{
 const d=e.derived;if(!e.current||!e.data?.canEdit||!d)return e.data?.reason??'Open a draft to edit it.';
 const from=us(a.fromSeconds),to=us(a.toSeconds);
 if(a.kind==='oneSound'){
  const keep=d.music.find(m=>has(m.text,a.query))?.id??null;
  if(d.music.length){e.actions.oneMusic(keep);extraEdits++;}
  if(d.recordingSound!=='OFF'){e.actions.setRecordingSound('OFF');extraEdits++;}
  if(extraEdits)extraEdits--;
  return d.music.length||d.recordingSound!=='OFF'?null:'There is only one sound already (no music and no recording sound under the voice).';
 }
 if(a.kind==='removeMusic'){
  const ids=a.query?d.music.filter(m=>has(m.text,a.query)).map(m=>m.id):from!=null&&to!=null?d.music.filter(m=>m.startUs<to&&m.endUs>from).map(m=>m.id):null;
  if(ids&&!ids.length)return 'No music matches that.';return e.actions.removeMusic(ids)?null:'There is no music to remove.';
 }
 if(a.kind==='musicVolume'){const id=a.query?d.music.find(m=>has(m.text,a.query))?.id??null:null;return e.actions.setMusicVolume(a.gainDb??-18,id)?null:'There is no music cue whose volume can change.';}
 if(a.kind==='recordingSound'){const mode=(a.text??'OFF').toUpperCase();if(mode!=='OFF'&&mode!=='UNDER_NARRATION'&&mode!=='FULL')return 'Unknown sound setting.';e.actions.setRecordingSound(mode as 'OFF'|'UNDER_NARRATION'|'FULL');return null;}
 if(a.kind==='removeVoice'){
  const ids=a.text==='all'?d.voice.map(v=>v.id):a.query?d.voice.filter(v=>has(v.text,a.query)).map(v=>v.id):from!=null&&to!=null?d.voice.filter(v=>v.startUs<to&&v.endUs>from).map(v=>v.id):[];
  if(!ids.length)return 'No narration line matches that.';e.actions.removeVoiceLines(ids);return null;
 }
 if(a.kind==='moveVoice'){
  const at=us(a.atSeconds);if(at==null)return 'Say where the line should start.';
  const line=a.query?d.voice.find(v=>has(v.text,a.query)):from!=null?[...d.voice].sort((x,y)=>Math.abs(x.startUs-from)-Math.abs(y.startUs-from))[0]:undefined;
  if(!line)return 'No narration line matches that.';e.actions.moveVoice(line.id,Math.max(0,Math.min(at,d.endUs-500_000)));return null;
 }
 return null;
}
/** The settings the model sent (one JSON object): only known fields with valid values are kept (packages/timeline/schemas.ts). */
export function cleanSettings(text:string|null|undefined):{tune:Tune;gainDb?:number;direction?:string;scale?:number;sound?:string}|null{
 if(!text)return null;let raw:unknown;try{raw=JSON.parse(text);}catch{return null;}if(!raw||typeof raw!=='object')return null;
 const tune:Tune={},shape=tuneSchema.shape as Record<string,{safeParse:(v:unknown)=>{success:boolean;data?:unknown}}>;const out:{tune:Tune;gainDb?:number;direction?:string;scale?:number;sound?:string}={tune};
 for(const [k,v] of Object.entries(raw as Record<string,unknown>)){
  if(k==='gainDb'&&typeof v==='number')out.gainDb=Math.max(-40,Math.min(0,v));
  else if(k==='direction'&&['left','right','up','down'].includes(String(v)))out.direction=String(v);
  else if(k==='scale'&&typeof v==='number')out.scale=Math.max(1.05,Math.min(3,v));
  else if(k==='sound'&&typeof v==='string')out.sound=v.toUpperCase();
  else if(shape[k]){const r=shape[k].safeParse(typeof v==='string'&&!k.toLowerCase().includes('color')&&k!=='background'?v.toUpperCase():v);if(r.success)(tune as Record<string,unknown>)[k]=r.data;}}
 return out;
}
const effectOpts=(a:ChatAction)=>{const s=cleanSettings(a.settings);return s?{...(Object.keys(s.tune).length?{tune:s.tune as Record<string,unknown>}:{}),...(s.gainDb!=null?{gainDb:s.gainDb}:{}),...(s.direction?{direction:s.direction}:{}),...(s.scale!=null?{scale:s.scale}:{})}:undefined;};
/** A model-proposed action as an editor command (the same instant edits the owner can type), or a new-draft request. */
function toProposal(a:ChatAction,id:number,playheadUs:number):Proposal|null{
 if(a.kind==='newDraft')return a.instruction?{id,kind:'director',text:a.instruction}:null;
 const c:EditCommand|null=a.kind==='remove'&&a.fromSeconds!=null&&a.toSeconds!=null?{kind:'remove',fromUs:us(a.fromSeconds)!,toUs:us(a.toSeconds)!}
  :a.kind==='split'&&a.atSeconds!=null?{kind:'split',atUs:us(a.atSeconds)!}
  :a.kind==='speed'&&a.rate!=null?{kind:'speed',rate:a.rate,fromUs:us(a.fromSeconds),toUs:us(a.toSeconds)}
  :a.kind==='effect'&&a.preset?{kind:'effect',preset:a.preset as Extract<EditCommand,{kind:'effect'}>['preset'],atUs:us(a.atSeconds),durationUs:us(a.durationSeconds),text:a.text,opts:effectOpts(a)}
  :a.kind==='seek'&&a.atSeconds!=null?{kind:'seek',atUs:us(a.atSeconds)!}:null;
 return c?{id,kind:'local',command:c,summary:describeCommand(c,playheadUs)}:null;
}

/** How one exact edit is shown while it is made: where, what, and the part of the timeline it touches. */
function stepFor(c:EditCommand,playheadUs:number):Omit<ShowStep,'run'>{
 if(c.kind==='remove')return {kind:'cut',icon:'✂',caption:`Cutting out ${mmss(c.fromUs)}–${mmss(c.toUs)}`,atUs:c.fromUs,range:{startUs:c.fromUs,endUs:c.toUs},after:()=>({startUs:c.fromUs,endUs:c.fromUs+250_000})};
 if(c.kind==='split')return {kind:'split',icon:'✂',caption:`Splitting the clip at ${mmss(c.atUs)}`,atUs:c.atUs,range:{startUs:c.atUs,endUs:c.atUs+250_000}};
 if(c.kind==='speed'){const from=c.fromUs??playheadUs;return {kind:'speed',icon:'⏩',caption:`${c.rate>1?'Speeding up':'Slowing down'} to ${c.rate}×${c.fromUs!=null&&c.toUs!=null?` from ${mmss(c.fromUs)} to ${mmss(c.toUs)}`:''}`,atUs:from,range:c.toUs!=null?{startUs:from,endUs:c.toUs}:null};}
 if(c.kind==='effect'){const at=c.atUs??playheadUs,label=EFFECT_PRESETS.find(p=>p.key===c.preset)?.label??'Effect';return {kind:'effect',icon:c.preset==='zoom-in'?'⤢':['title','chapter','lower','cta'].includes(c.preset)?'T':'✦',caption:`Adding ${label.toLowerCase()} at ${mmss(at)}`,detail:c.text?`“${c.text}”`:null,atUs:at,range:{startUs:at,endUs:at+(c.durationUs??3_000_000)}};}
 if(c.kind==='deleteSelection')return {kind:'cut',icon:'✂',caption:'Removing the selection'};
 return {kind:'clip',icon:'▶',caption:'Moving the playhead'};
}

/**
 * The AI conversation (ADR-031), laid out like a chat app: the state of the project as the assistant's messages, your
 * messages on the right, a proposed change with Apply/Discard, and one composer with the Director, model and effort.
 */
export function AiChat({onRender,show,projectId,request,prod,director,run,selected,runs,editor,clock,player,onPick,onOpenDirector,onMake,onPlan,onGo}:{onRender:()=>Promise<unknown>;show:Show;onPlan:(direction?:string|null)=>Promise<void>;onGo:()=>Promise<unknown>;onMake:(direction?:string|null)=>Promise<void>;projectId:string;request:Request;prod:Production;director:DirectorChoice|null;run:AutoRun|null;selected:AutoRun|null;runs:AutoRun[];editor:Editor;clock:Clock;player:{current:Player|null};onPick:(runId:string)=>void;onOpenDirector:()=>void}){
 const {setup,busy,actions}=prod,[text,setText]=useState(''),[lines,setLines]=useState<Line[]>([]),[proposals,setProposals]=useState<Proposal[]>([]),[thinking,setThinking]=useState(false);
 const feed=useRef<HTMLDivElement>(null),box=useRef<HTMLTextAreaElement>(null);
 const [gate,setGate]=useState<Gate|null>(null),[gateBusy,setGateBusy]=useState(false),[choices,setChoices]=useState<{data:ChoicesData;onPick:(p:Picked)=>void;onRetry?:()=>void}|null>(null);
 // The open setup questions survive a reload (kept on the server until answered or replaced).
 useEffect(()=>{let live=true;const load=()=>void request<{preflight:Gate|null}>(`/api/projects/${projectId}/photos`).then(out=>{if(live)setGate(out.preflight??null);}).catch(()=>{});
  load();window.addEventListener('avf-photos-refresh',load);return()=>{live=false;window.removeEventListener('avf-photos-refresh',load);};},[projectId,request]);
 // While the media are being read (minutes), the gate is polled for its progress, then its questions.
 const preparing=gate?.status==='PREPARING';
 useEffect(()=>{if(!preparing)return;const t=setInterval(()=>void request<{preflight:Gate|null}>(`/api/projects/${projectId}/photos`).then(out=>{setGate(out.preflight??null);if(out.preflight?.status!=='PREPARING')window.dispatchEvent(new Event('avf-photos-refresh'));}).catch(()=>{}),2000);return()=>clearInterval(t);},[preparing,projectId,request]);
 /** The editor as it is now: the walk-through runs over several renders, and each step must build on the last. */
 const ed=useRef(editor);ed.current=editor;
 // The conversation and an unsent message survive a reload. Undo links do not (the undo history starts fresh).
 const [chatReady,setChatReady]=useState(false);
 useEffect(()=>{let cancelled=false;setChatReady(false);void readAutosave<{lines:Line[];text:string}>(request,projectId,'chat').then(kept=>{if(cancelled)return;if(kept?.lines?.length){const old=kept.lines.map(({undo:_u,...l})=>l).filter(l=>!(l.who==='ai'&&/^(Director set to |Effort set to |Testing \S+ with |\S+ passed its test and is now in use|\S+ did not pass its test, so |The test could not run)/.test(l.text)));/* setting changes are no longer chat messages */setLines(now=>[...old,...now].slice(-60));}if(kept?.text)setText(now=>now||kept.text);setChatReady(true);});return()=>{cancelled=true;};},[projectId,request]);
 useAutosave(request,projectId,'chat',lines.length||text?{lines:lines.slice(-40).map(({undo:_u,...l})=>l),text}:null,chatReady);
 // A message still being answered (or answered while the page was away) is picked up again when the
 // chat opens - after a refresh, a visit to another page or in another tab - like ChatGPT and Claude.
 const alive=useRef(true),pid=useRef(projectId),resume=useRef<(t:Turn)=>void>(()=>{});pid.current=projectId;
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 useEffect(()=>{if(!chatReady)return;let live=true;void request<{turn:Turn|null}>(`/api/projects/${projectId}/chat/pending`).then(out=>{if(live&&out.turn)resume.current(out.turn);}).catch(()=>{});return()=>{live=false;};},[chatReady,projectId,request]);
 /** Agent mode (default): orders are carried out at once and can be undone. "Ask first" shows each change for Apply/Discard. */
 const [askFirst,setAskFirst]=useState(()=>{try{return localStorage.getItem('avf-chat-ask-first')==='1';}catch{return false;}});
 const setAsk=(v:boolean)=>{setAskFirst(v);try{localStorage.setItem('avf-chat-ask-first',v?'1':'0');}catch{/* per-viewer convenience */}};
 useEffect(()=>{feed.current?.scrollTo({top:feed.current.scrollHeight,behavior:'smooth'});},[lines,proposals,thinking,setup?.simpleState,selected?.id,show.state?.index]);
 useEffect(()=>{const t=box.current;if(t){t.style.height='auto';t.style.height=`${Math.min(160,t.scrollHeight)}px`;}},[text]);
 // Every stop is posted once in the conversation with where it came from (kept with the chat, so not repeated after a reload).
 useEffect(()=>{const info=run?failureInfo(run):null;if(!chatReady||!info)return;setLines(l=>l.some(x=>x.failure?.runId===info.runId)?l:[...l.slice(-40),{who:'ai',text:info.headline,failure:info}]);},[run,chatReady]);
 // Beside Produce: this PC's projected render time and whether the working space fits, measured on the server.
 const [estimate,setEstimate]=useState<string|null>(null),canProduce=!!setup&&['FAILED','NEEDS_MORE_EVIDENCE','NEEDS_RIGHTS','NEEDS_PRIVACY_REVIEW'].includes(setup.simpleState);
 useEffect(()=>{if(!canProduce)return;let live=true;void (async()=>{try{const a=await request<{totalProjectedSeconds:number|null;estimates:{diskBytes:number}}>(`/api/projects/${projectId}/output/assess`,{method:'POST',body:JSON.stringify({purpose:'PRODUCTION'})});
   const time=a.totalProjectedSeconds!=null?`about ${Math.max(1,Math.round(a.totalProjectedSeconds/60))} min to render on this PC`:null;
   const space=await request<{availableBytes:number}>('/api/operations/resources/estimate',{method:'POST',body:JSON.stringify({estimatedBytes:Math.max(0,Math.round(a.estimates.diskBytes))})}).then(o=>`${(o.availableBytes/1024**3).toFixed(0)} GB free`,(e:unknown)=>e instanceof Error?e.message:null);
   if(live)setEstimate([time,space].filter(Boolean).join(' · ')||null);}catch{if(live)setEstimate(null);}})();return()=>{live=false;};},[canProduce,projectId,request]);
 // "Decide for me" that waits for the choices card: the card opens by itself (money and quality are never decided automatically).
 const askedChoices=useRef(new Set<string>()),openChoices=useRef<(g:Gate)=>void>(()=>{});
 useEffect(()=>{if(!gate||gate.status!=='OPEN'||!gate.awaitingChoices||choices||askedChoices.current.has(gate.id))return;askedChoices.current.add(gate.id);openChoices.current(gate);},[gate,choices]);
 // Rules of Hooks: every hook above runs on every render; only then may the chat render nothing.
 if(!setup)return null;
 const s=setup.simpleState,finished=runs.filter(r=>r.previewAssetId);
 const say=(who:Line['who'],line:string,undo?:number,tracks?:FoundTrack[])=>setLines(l=>[...l.slice(-40),{who,text:line,...(undo?{undo}:{}),...(tracks?{tracks}:{})}]);
 // While a film or a revision works, the chat says what is happening at each important step.
 useWorkNotes(projectId,request,text=>say('ai',text));
 /** Music under the whole video (or from the playhead when a draft is long), as one cue the owner can move and trim. */
 const addTrack=(t:FoundTrack,fromStart=true)=>{const e=ed.current,at=fromStart?0:clock.get();e.actions.addMusic(t.id,t.title,at,t.durationUs,{replace:true});};
 const findMusic=async(query:string,add:boolean)=>{
  setThinking(true);
  try{const out=await request<{tracks:FoundTrack[]}>(`/api/projects/${projectId}/music/find`,{method:'POST',body:JSON.stringify({query})});
   if(!out.tracks.length){say('ai',`I could not find free music for “${query}”. Try other words, e.g. “calm piano” or “upbeat corporate”.`);return;}
   if(add&&!askFirst&&editor.current?.segments.length){const t=out.tracks[0],end=ed.current.derived?.endUs??0;setThinking(false);
    await show.play([{kind:'music',icon:'♪',caption:`Adding music: ${t.title}`,detail:t.creator,atUs:0,range:{startUs:0,endUs:end},run:()=>addTrack(t)}]);
    say('ai',`“${t.title}” is now the only music under the video. Other matches to listen to:`,1,out.tracks.slice(1));}
   else say('ai',`Here is free music for “${query}” — press ▶ to listen, then Add to put one under the video:`,undefined,out.tracks);
  }catch(e){say('ai',e instanceof Error?e.message:'The music search did not work.');}
  finally{setThinking(false);}
 };
 /** What the model sees: the timeline as it is now on screen (owner edits included), in seconds. */
 /** A film from the pictures added in Media, started by the Director's makeFilm action. */
 /** The film settings the model sent: {"auto":true,"techniques":[…],"review":true, …tune keys} (or the old "AUTO" text). */
 const filmSettings=(text:string|null|undefined)=>{let raw:Record<string,unknown>={};try{const v=JSON.parse(text??'');if(v&&typeof v==='object')raw=v as Record<string,unknown>;}catch{/* plain text */}
  const auto=raw.auto===true||/\bauto\b/i.test(text??''),techniques=knownTechniques(raw.techniques),review=raw.review!==false,locked=Array.isArray(raw.locked)?raw.locked.map(String).slice(0,60):null,{auto:_a,techniques:_t,review:_r,locked:_l,trackId,energy,start,maxTextQuality,...rest}=raw;
  return {auto,techniques,review,locked,tune:cleanTune(rest),trackId:typeof trackId==='string'?trackId:null,energy:typeof energy==='string'?energy.toUpperCase():null,start:typeof start==='number'?start:null,maxTextQuality:maxTextQuality===true,raw};};
 const makeFilm=async(a:ChatAction)=>{
  const purpose=['TRAILER','PRODUCT','MOTIVATION','PROMO'].includes((a.query??'').toUpperCase())?(a.query as string).toUpperCase():'TRAILER',aspect=['16:9','9:16','1:1','4:5'].includes(a.text??'')?a.text:'16:9',fs=filmSettings(a.settings),auto=fs.auto;
  setGateBusy(true);setThinking(true);
  try{const out=await request<{preflight:Gate}>(`/api/projects/${projectId}/photo-films/preflight`,{method:'POST',body:JSON.stringify({purpose,aspect,instruction:a.instruction??null,techniques:Array.isArray(fs.raw.techniques)?fs.raw.techniques.map(String).slice(0,60):fs.techniques,review:fs.review,tune:fs.tune,auto})});
   if(fs.techniques.length)say('ai',`Techniques I passed to the Director: ${fs.techniques.map(id=>TECHNIQUE.get(id)?.label??id).join(', ')}. The version card will say which were used and which were not possible (and why).`);
   setGate(out.preflight);setThinking(false);
   say('ai',auto?'The Director is reading all your media first (every picture and video, small text included). Then it takes the recommended answers and makes one version — follow the progress below.':'The Director is reading all your media first (every picture and video, small text included). Then I show you six quick setup questions — pick an option for each (or write your own), or press Decide for me. You can also reply like “1, 2, 1, 4: my own words, 1, 1”.');}
  catch(e){say('ai',e instanceof Error?e.message:'The setup questions could not be prepared.');}
  finally{setGateBusy(false);setThinking(false);}
 };
 /** Unlocks the render with the owner's answers (or every recommended answer and one version for "Decide for me").
  *  When a paid model will be used, the short choices card (versions, resolution, length, with prices) comes first. */
 const startFilm=async(g:Gate,input:{auto:true}|{answers:GateAnswer[]},choices?:Picked)=>{
  setGateBusy(true);
  try{
   if(!choices){const c=await request<ChoicesData>(`/api/projects/${projectId}/ai-choices`,{method:'POST',body:JSON.stringify({kind:'FILM',preflightId:g.id,auto:'auto' in input,answers:'answers' in input?input.answers:[]})}).catch(()=>null);
    if(c?.needed){setChoices({data:c,onPick:picked=>void startFilm(g,input,picked),onRetry:()=>{setChoices(null);void startFilm(g,input);}});return;}
    if(c?.given?.resolution)choices={versions:null,seconds:null,resolution:c.given.resolution};}
   setChoices(null);
   await request(`/api/projects/${projectId}/photo-films`,{method:'POST',body:JSON.stringify({preflightId:g.id,...input,...(choices?{choices}:{})})});setGate(null);window.dispatchEvent(new Event('avf-photos-refresh'));
   const n=choices?.versions??('auto' in input?1:Math.max(1,Number(g.questions[0].options[(input.answers[0].option??1)-1]?.label.match(/\d+/)?.[0]??/\d+/.exec(input.answers[0].custom??'')?.[0]??1))),kind=g.purpose==='PRODUCT'?'product video':g.purpose.toLowerCase();
   say('ai',`${'auto' in input&&!choices?'Decided: the recommended answers. ':''}Making ${n>1?`${n} different ${kind} versions`:`your ${kind}`} (${g.aspect}). ${choices?'The exact price comes on the cost card before anything is paid. ':''}${prod.setup?.recordings?.length?'Follow the progress in the Versions tab, where you watch, choose and download.':'Follow the progress in the viewer; the result appears under it.'}`);}
  catch(e){say('ai',e instanceof Error?e.message:'The film could not be started.');}
  finally{setGateBusy(false);}
 };
 openChoices.current=g=>{say('ai','The creative answers are decided. Versions, resolution and length change the price, so you choose them:');void startFilm(g,{auto:true});};
 /** An AI clip from the chat's visual description, through the cost router (reused / free / paid after Approve). */
 const generateFootage=async(a:ChatAction,ownerText:string,choices?:Picked)=>{
  const prompt=(a.instruction??a.text??'').trim(),size=['WIDE','WIDE_SMALL','VERTICAL','SQUARE'].includes(a.text??'')?a.text:'WIDE_SMALL';
  if(prompt.length<8){say('ai','Describe the scene to generate in a few more words.');return;}
  const aspect=size==='VERTICAL'?'9:16':size==='SQUARE'?'1:1':'16:9';
  try{
   if(!choices){const c=await request<ChoicesData>(`/api/projects/${projectId}/ai-choices`,{method:'POST',body:JSON.stringify({kind:'CLIP',text:`${ownerText}\n${prompt}`,aspect,seconds:a.durationSeconds??null})}).catch(()=>null);
    if(c?.needed){setChoices({data:c,onPick:picked=>void generateFootage(a,ownerText,picked),onRetry:()=>{setChoices(null);void generateFootage(a,ownerText);}});return;}
    choices={versions:1,seconds:c?.given?.seconds&&c.given.seconds>0?c.given.seconds:null,resolution:c?.given?.resolution??null};}
   setChoices(null);
   const seconds=Math.max(1,Math.min(10,Math.round(choices.seconds??a.durationSeconds??3)));
   const out=await request<{route:string;reason?:string}>(`/api/projects/${projectId}/ai-clip`,{method:'POST',body:JSON.stringify({prompt,seconds,aspect,resolution:choices.resolution})});window.dispatchEvent(new Event('avf-photos-refresh'));window.dispatchEvent(new Event('avf-cost-refresh'));
   say('ai',out.route==='LOCAL'?`Making “${prompt}” (${seconds} s) on this PC, free. It takes several minutes; the clip appears in Media → AI footage.`:out.route==='NONE'?(out.reason??'Nothing can make this clip yet.'):out.route==='PAID'?'Here is the exact price. Nothing is paid until you press Approve.':`Getting “${prompt}” for free (${out.route==='REUSED'?'from your library':'free stock footage'}). It appears in Media → AI footage.`);}
  catch(e){say('ai',e instanceof Error?e.message:'The clip could not be started.');}
 };
 /** "use <model> for the videos": the named model, matched against the connected ones, is used exactly from now on. */
 const chooseModel=async(a:ChatAction)=>{
  const role=(['VIDEO','IMAGE','AVATAR','VOICE'] as const).find(r=>r===(a.text??'').toUpperCase())??'VIDEO',want=(a.query??'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  try{const p=await request<Pickers>(`/api/projects/${projectId}/ai-pickers`),list=p.usable.filter(u=>u.role===role),norm=(t:string)=>t.toLowerCase().replace(/[^a-z0-9]+/g,' ');
   const words=want.split(' ').filter(Boolean),hits=list.filter(u=>words.length>0&&words.every(w=>norm(`${u.label} ${u.id}`).includes(w)));
   const name=ROLE_LABEL[role];
   if(!hits.length){say('ai',list.length?`“${a.query}” is not among your connected ${name} models. Connected: ${list.map(u=>u.short).join(', ')}.`:`No ${name} model is connected yet. Add a key in Settings → AI.`);return;}
   if(hits.length>1&&!hits.some(h=>norm(h.short)===want)){say('ai',`Which one? ${hits.map(u=>`${u.short} (${u.price})`).join(' · ')}`);return;}
   const hit=hits.find(h=>norm(h.short)===want)??hits[0];
   await request(`/api/projects/${projectId}/ai-mode`,{method:'POST',body:JSON.stringify({model:{role,id:hit.id}})});window.dispatchEvent(new Event('avf-pickers-refresh'));
   say('ai',`${name[0].toUpperCase()}${name.slice(1)} now use ${hit.label} (${hit.price}) in this project. It is used exactly as chosen.`);}
  catch(e){say('ai',e instanceof Error?e.message:'The model could not be chosen.');}
 };
 /**
  * Changes to a finished film: revise (the Director, with that version's plan),
  * tune / cut-down / music / export (local re-renders from the stored plan, no AI call). Each one appends a new version.
  */
 const filmAction=async(a:ChatAction,ask:string)=>{
  const id=(a.query??'latest').trim()||'latest',fs=filmSettings(a.settings),base=`/api/projects/${projectId}/photo-films/${encodeURIComponent(id)}`,post=(path:string,body:unknown)=>request(`${base}/${path}`,{method:'POST',body:JSON.stringify(body)});
  try{
   if(a.kind==='reviseFilm'){await post('revise',{feedback:(a.instruction??ask).slice(0,20000),techniques:fs.techniques,review:fs.review,tune:fs.tune,locked:fs.locked});say('ai',`Revising only the part your notes are about${fs.locked?.length?` (scenes ${fs.locked.join(', ')} locked)`:''} — every other scene stays exactly as it is and reuses its rendered parts. ${fs.review?'It is reviewed again before it is ready. ':''}The new version appears next to the old one, which is kept.`);}
   else if(a.kind==='tuneFilm'){if(!Object.keys(fs.tune).length){say('ai','I could not read those settings — tell me what to change, for example “slower camera” or “bigger text”.');return;}await post('tune',{settings:fs.tune});say('ai','Re-rendering with the new settings on this PC (no AI call). It appears as a new version.');}
   else if(a.kind==='cutdown'){const seconds=Math.max(4,Math.min(120,Math.round(a.durationSeconds??15))),aspect=['16:9','9:16','1:1','4:5'].includes(a.text??'')?a.text:null;await post('cutdown',{seconds,aspect});say('ai',`Making a ${seconds}-second${aspect?` ${aspect}`:''} cut from the stored plan (hook, strongest proof and end card kept) — no AI call.`);}
   else if(a.kind==='filmMusic'){
    if((a.text??'').trim().toLowerCase()==='upload'){window.dispatchEvent(new CustomEvent('avf-open-scene-editor',{detail:id}));say('ai','Opened the film editor: press “Upload my music” in the Music row. The film is re-rendered with your track as a new version.');return;}
    await post('music',{query:a.text?.trim()||null,trackId:fs.trackId,energy:['CALM','STEADY','BUILDING','DRIVING','EPIC'].includes(fs.energy??'')?fs.energy:null,start:fs.start});say('ai',`Re-scoring that version${a.text?` with “${a.text}”`:''}${fs.energy?` at ${fs.energy.toLowerCase()} energy`:''}; the cuts re-snap to the new track's beats. No AI call.`);}
   else if(a.kind==='exportFilm'){const asked=(a.text??'').replace(/p$/i,''),resolution=['1080','1440','2160'].includes(asked)?asked:'2160',fps=typeof fs.raw.fps==='string'||typeof fs.raw.fps==='number'?String(fs.raw.fps):null;
    const out=await post('export',{resolution,maxTextQuality:fs.maxTextQuality||resolution==='2160',fps:['24','30','60'].includes(fps??'')?fps:null,codec:fs.raw.codec==='H265'?'H265':null}) as {estimateSeconds?:number|null};
    say('ai',`Exporting at ${resolution==='2160'?'4K':`${resolution}p`} with text drawn natively at that size${out?.estimateSeconds?` — about ${Math.max(1,Math.round(out.estimateSeconds/60))} min`:' — 4K takes about four times as long as 1080p'}. It appears as a new version.`);}
   window.dispatchEvent(new Event('avf-photos-refresh'));
  }catch(e){say('ai',e instanceof Error?e.message:'That change could not be started.');}
 };
 const photoCount=async()=>{try{return (await request<{photos:unknown[]}>(`/api/projects/${projectId}/photos`)).photos.length;}catch{return 0;}};
 const context=(photos=0)=>{
  const cur=editor.current,d=editor.derived,sec=(v:number)=>Math.round(v/1e4)/100,name=(id:string)=>editor.data?.sources.find(x=>x.id===id)?.name??'recording',at=cur?starts(cur.segments):[];
  return {state:setup.simpleState,playheadSeconds:sec(clock.get()),hasDraft:!!selected?.previewAssetId,durationSeconds:sec(d?.endUs??0),
   clips:(cur?.segments??[]).slice(0,100).map((g,i)=>({recording:name(g.assetId),fromSeconds:sec(g.inUs),toSeconds:sec(g.holdUs!=null?g.inUs:g.outUs),inVideoAt:sec(at[i]),speed:g.rate,held:g.holdUs!=null})),
   effects:(d?.effects??[]).slice(0,150).map(e=>({id:e.id,type:e.label,text:e.text,fromSeconds:sec(e.startUs),toSeconds:sec(e.endUs),settings:e.tune&&Object.keys(e.tune).length?JSON.stringify(e.tune).slice(0,600):null})),
   narration:(d?.voice??[]).slice(0,100).map(v=>({text:(v.text??'').slice(0,400),fromSeconds:sec(v.startUs),toSeconds:sec(v.endUs)})),
   music:(d?.music??[]).slice(0,20).map(m=>({title:m.text?.slice(0,200)??null,fromSeconds:sec(m.startUs),toSeconds:sec(m.endUs),gainDb:m.gainDb??null})),recordingSound:d?.recordingSound??'OFF',photos};
 };
 /** The Director gets the owner's own words unchanged (this message, or the last brief when this one
  * is short, like "go"), with the chat's summary after them. */
 const ownerDirection=(ask:string,summary:string|null)=>{const brief=ask.length>=200?ask:[...lines].reverse().find(l=>l.who==='you'&&l.text.length>=200)?.text,words=[brief&&brief!==ask?brief:null,ask].filter(Boolean).join('\n\n');
  return [`The owner's own words (exact, binding):\n${words}`,summary&&summary.trim()!==words.trim()?`Chat assistant's summary:\n${summary}`:null].filter(Boolean).join('\n\n').slice(0,20000);};
 const send=async()=>{
  const ask=text.trim();if(ask.length<1||thinking)return;
  if(gate&&gate.status==='OPEN'&&!gateBusy){
   if(DECIDE.test(ask)){setText('');say('you',ask);await startFilm(gate,{auto:true});return;}
   const answers=parseGateReply(ask,gate);
   if(answers){setText('');say('you',ask);const missing=answers.find(x=>x.option===4&&!x.custom);if(missing){say('ai',`Write your own answer for “${gate.questions.find(q=>q.key===missing.key)?.title}” after the 4, like “4: my words”.`);return;}await startFilm(gate,{answers});return;}
  }
  setText('');// Only what the server accepts in the history: who and text (no ids, tracks or undo marks).
  // The whole recent conversation (memory); a stop is sent with its source and message so the AI knows what happened.
  const history=lines.slice(-40).map(l=>({who:l.who,text:(l.failure?`[The video stopped: ${l.failure.headline} From: ${l.failure.source}. ${l.failure.message}]`:l.text).slice(0,20000)}));say('you',ask);setThinking(true);
  await turn(ask,async()=>{
   // The chat answers with the Director the bar shows (a project without a saved Style still shows the owner's last choice).
   const bar=setup?defaultStyle(setup,prod.choices):null,turnId=crypto.randomUUID();
   const body=JSON.stringify({message:ask,turnId,history,context:context(await photoCount()),...(bar?{director:{provider:bar.provider,effort:bar.effort??null}}:{})}),call=()=>request<{turnId:string}>(`/api/projects/${projectId}/chat`,{method:'POST',body});
   // "Failed to fetch" means the local app was unreachable for a moment (for example while it restarted): wait and try once
   // more - with the same turn id, so a message that did reach the server is not answered twice.
   return (await call().catch(async e=>{if(isOffline(e)){await pause(2500);return call();}throw e;})).turnId;});
 };
 /** Follows a turn on the server until its answer is in; null when this page left (the answer waits for the chat to open again). */
 const waitTurn=async(id:string):Promise<ChatOut|null>=>{
  const here=projectId,base=`/api/projects/${here}/chat/turns/${id}`,gone=()=>!alive.current||pid.current!==here;
  for(;;){
   if(gone())return null;
   const t=await request<{turn:Turn}>(base).then(o=>o.turn,e=>{if(isOffline(e))return null;throw e;});
   if(!t||t.status==='RUNNING'){await pause(t?1500:2500);continue;}
   if(gone())return null;
   const mine=await request<{turn:Turn}>(`${base}/claim`,{method:'POST'}).then(o=>o.turn,()=>null);
   if(!mine)return null;// already applied in another window
   if(mine.status==='FAILED'||!mine.result)throw new Error(mine.error?.message??'The AI could not answer.');
   // Work the answer started on the server (a revision, a film) shows at once under the viewer and in the progress notes.
   window.dispatchEvent(new Event('avf-photos-refresh'));window.dispatchEvent(new Event('avf-work-refresh'));
   return mine.result;
  }
 };
 resume.current=t=>{if(thinking)return;setLines(l=>[...l].reverse().find(x=>x.who==='you')?.text===t.message?l:[...l.slice(-40),{who:'you',text:t.message}]);setThinking(true);void turn(t.message,async()=>t.id);};
 /** One chat turn: started (or picked up) on the server, then its answer is carried out here. */
 const turn=async(ask:string,start:()=>Promise<string>)=>{
  try{
   const out=await waitTurn(await start());
   if(!out)return;
   // Text the owner wants changed or removed (their own script): applied directly, each one reported if it could not be.
   {const fx=editor.derived?.effects??[],kindOf=(e:{op:string})=>e.op==='text.lower_third'?'captions':e.op==='text.chapter'?'labels':['visual.highlight','visual.callout','visual.dim_surroundings'].includes(e.op)?'highlights':'';
    const textProblems:string[]=[];let textDone=0;
    for(const a of out.actions.filter(x=>x.kind==='editText'||x.kind==='removeEffect')){
     if(a.kind==='removeEffect'&&!a.query&&a.text){const ids=fx.filter(e=>a.text==='all-text'?e.op.startsWith('text.'):kindOf(e)===a.text).map(e=>e.id);ids.forEach(id=>editor.actions.removeEffect(id));textDone+=ids.length;if(!ids.length)textProblems.push(`nothing to remove for “${a.text}”`);continue;}
     const at=a.atSeconds!=null?a.atSeconds*1e6:null,target=a.query?fx.find(e=>e.id===a.query):at!=null?fx.find(e=>e.op.startsWith('text.')&&e.startUs<=at&&e.endUs>at):undefined;
     if(!target){textProblems.push(`no effect ${a.query?`“${a.query}”`:`at ${a.atSeconds}s`}`);continue;}
     if(a.kind==='removeEffect'){editor.actions.removeEffect(target.id);textDone++;continue;}
     if(!a.text?.trim()){textProblems.push(`no new words for ${target.label}`);continue;}
     {const bad=textProblem(a.text.trim(),target.op);if(bad){textProblems.push(`“${a.text.trim().slice(0,60)}” for ${target.label}: ${bad}`);continue;}}
     editor.actions.updateEffect(target.id,{text:a.text.trim().slice(0,180)});textDone++;}
    // Change any effect's settings ("make the zooms slower", "thicker green boxes", "bigger captions").
    for(const a of out.actions.filter(x=>x.kind==='adjust')){const s=cleanSettings(a.settings);if(!s){textProblems.push('settings I could not read');continue;}
     const group=a.query&&/^all(-|$)/.test(a.query)?a.query:null,at=a.atSeconds!=null?a.atSeconds*1e6:null;
     const matches=(e:{op:string})=>group==='all'||group==='all-text'&&e.op.startsWith('text.')||group==='all-zooms'&&e.op==='visual.zoom'||group==='all-highlights'&&['visual.highlight','visual.callout','visual.dim_surroundings'].includes(e.op)||group==='all-captions'&&e.op==='text.lower_third'||group==='all-labels'&&e.op==='text.chapter'||group==='all-arrows'&&e.op==='visual.arrow'||group==='all-clicks'&&e.op==='visual.click'||group==='all-sounds'&&e.op==='audio.sfx';
     const targets=group?fx.filter(matches):a.query?fx.filter(e=>e.id===a.query):at!=null?fx.filter(e=>e.startUs<=at&&e.endUs>at).slice(0,1):[];
     if(!targets.length){textProblems.push(`no effect ${a.query?`“${a.query}”`:`at ${a.atSeconds}s`} to adjust`);continue;}
     for(const t of targets){const patch:Record<string,unknown>={};if(Object.keys(s.tune).length)patch.tune={...(t.tune??{}),...s.tune};if(s.gainDb!=null&&t.op==='audio.sfx')patch.gainDb=s.gainDb;if(s.sound&&t.op==='audio.sfx')patch.sound=s.sound;if(s.direction&&t.op==='visual.arrow')patch.direction=s.direction;if(s.scale!=null&&t.op==='visual.zoom')patch.scale=s.scale;
      if(!Object.keys(patch).length)continue;editor.actions.updateEffect(t.id,patch as Parameters<typeof editor.actions.updateEffect>[1]);textDone++;}}
    // Transitions with their style and length at a cut ("a two-second cross dissolve at 0:40").
    for(const a of out.actions.filter(x=>x.kind==='transition')){const cur=editor.current;if(!cur){textProblems.push('no timeline for a transition');continue;}const at=(a.atSeconds??0)*1e6,list=starts(cur.segments);
     let index=list.findIndex((s,i)=>i>0&&Math.abs(s-at)<=1_000_000);if(index<0)index=list.reduce((best,s,i)=>i>0&&Math.abs(s-at)<Math.abs((list[best]??Infinity)-at)?i:best,1);
     const style=(a.text??'FADE').toUpperCase(),ms=a.durationSeconds!=null?Math.round(Math.max(0.1,Math.min(3,a.durationSeconds))*1000):null;
     if(!cur.segments[index]){textProblems.push('no cut there for a transition');continue;}
     editor.actions.setEnter(index,style==='CUT'?null:(['FADE','DIP','SLIDE','WIPE','IRIS','WHIP','ZOOM','BLUR'].includes(style)?style:'FADE') as 'FADE',ms);textDone++;}
    // Idle removal: still screens (no change for the given seconds) are cut out and the rest closes up.
    for(const a of out.actions.filter(x=>x.kind==='removeIdle').slice(0,1)){const min=Math.max(0.5,Math.min(20,a.durationSeconds??1.5)),keep=0.25;
     try{const idle=await request<{sources:Record<string,{startUs:number;endUs:number}[]>}>(`/api/projects/${projectId}/idle?minSeconds=${min}`),cur=editor.current;if(!cur)throw new Error('no timeline');
      const at=starts(cur.segments),cuts:{fromUs:number;toUs:number}[]=[];
      cur.segments.forEach((s,i)=>{if(s.holdUs!=null)return;for(const r of idle.sources[s.assetId]??[]){const a0=Math.max(r.startUs,s.inUs)+keep*1e6,b0=Math.min(r.endUs,s.outUs)-keep*1e6;if(b0-a0<min*1e6-2*keep*1e6||b0<=a0)continue;cuts.push({fromUs:at[i]+Math.round((a0-s.inUs)/s.rate),toUs:at[i]+Math.round((b0-s.inUs)/s.rate)});}});
      let removed=0;for(const c of cuts.sort((x,y)=>y.fromUs-x.fromUs)){if(!editor.actions.applyCommand({kind:'remove',fromUs:c.fromUs,toUs:c.toUs},clock.get()))removed+=c.toUs-c.fromUs;}
      say('ai',cuts.length?`Removed ${cuts.length} idle stretch${cuts.length===1?'':'es'} (${(removed/1e6).toFixed(1)} s in total); the rest closed up with no gaps. Undo with Ctrl+Z.`:`No still stretch of ${min} s or longer is left in this edit.`);}
     catch(e){textProblems.push(`idle removal: ${e instanceof Error?e.message:'failed'}`);}}
    if(textProblems.length)say('ai',`Changes not done: ${textProblems.join(' · ')}.`);else if(textDone)say('ai',`${textDone} change${textDone===1?'':'s'} applied on the timeline. Play it with Live edit; Save as new draft keeps it.`);}
   // Voice on/off is a style choice: saved first, so a draft saved or a video made in the same answer follows it.
   const voice=out.actions.find(a=>a.kind==='voiceMode'&&(a.text==='NO_NARRATION'||a.text==='NARRATED'));
   if(voice&&setup){const base={...defaultStyle(setup,prod.choices),confirmed:true},mode=voice.text as StyleDraft['narrationMode'];await actions.saveStyle({...base,narrationMode:mode,...(mode==='NO_NARRATION'&&base.originalAudio==='UNDER_NARRATION'?{originalAudio:'OFF' as const}:{})});}
   const now=clock.get(),special=out.actions.filter(a=>a.kind==='makeVideo'||a.kind==='saveDraft'||a.kind==='findMusic'||a.kind==='makePlan'||a.kind==='render'||a.kind==='makeFilm'||a.kind==='reviseFilm'||a.kind==='tuneFilm'||a.kind==='cutdown'||a.kind==='filmMusic'||a.kind==='exportFilm'||a.kind==='generateFootage'||a.kind==='chooseModel'),spoken=out.actions.filter(a=>a.kind==='say'&&a.text),audio=out.actions.filter(a=>AUDIO.includes(a.kind));
   const next=out.actions.map((a,i)=>toProposal(a,Date.now()+i,now)).filter((p):p is Proposal=>!!p);
   for(const p of next)if(p.kind==='local'&&p.command.kind==='seek'){player.current?.seek(p.command.atUs);}
   const changes=next.filter(p=>!(p.kind==='local'&&p.command.kind==='seek'));
   if(askFirst){say('ai',out.reply);setProposals([...changes,...audio.map((a,i)=>({id:Date.now()+50+i,kind:'audio' as const,summary:describeAudio(a),action:a})),...spoken.map((a,i)=>({id:Date.now()+100+i,kind:'local' as const,command:{kind:'effect' as const,preset:'lower' as const,atUs:null,durationUs:null,text:null},summary:`Narration: “${a.text}”${a.atSeconds!=null?` at ${a.atSeconds.toFixed(1)} s`:''}`,say:{text:a.text!,atUs:us(a.atSeconds)??clock.get()}}))]);}
   else{
    // Act, and let the owner watch: each exact edit is played out on the viewer and timeline (one undo step each).
    const lineId=Date.now();setLines(l=>[...l.slice(-40),{who:'ai',text:out.reply,id:lineId}]);setThinking(false);
    let applied=0;const problems:string[]=[],steps:ShowStep[]=[];
    for(const p of changes)if(p.kind==='local'){const c=p.command;steps.push({...stepFor(c,clock.get()),run:()=>{const problem=ed.current.actions.applyCommand(c,clock.get());if(problem)problems.push(`${p.summary}: ${problem}`);else applied++;}});}
    for(const a of audio){const summary=describeAudio(a),voiceKind=a.kind==='moveVoice'||a.kind==='removeVoice',at=us(a.atSeconds)??us(a.fromSeconds)??0;steps.push({kind:voiceKind?'voice':'music',icon:voiceKind?'🎙':'♪',caption:summary,atUs:at,range:{startUs:at,endUs:at+400_000},run:()=>{extraEdits=0;const problem=runAudio(ed.current,a);if(problem)problems.push(`${summary}: ${problem}`);else applied+=1+extraEdits;}});}
    for(const a of spoken){const at=us(a.atSeconds)??clock.get(),line=a.text!;steps.push({kind:'voice',icon:'🎙',caption:`Writing narration at ${mmss(at)}`,detail:`“${line}”`,atUs:at,range:{startUs:at,endUs:at+estimateLineUs(line)},run:()=>{const e=ed.current;if(e.current&&e.data?.canEdit&&e.actions.addVoiceLine(line,at))applied++;}});}
    await show.play(steps);
    const tail=(problems.length?`\n\nNot done: ${problems.join(' · ')}`:'')+(spoken.length?'\n\nNew narration lines are on the Voice track; they are spoken when you save the draft.':'')+(audio.length&&applied?'\n\nThe sound changes play in Live edit now; Save makes them part of the draft.':'');
    setLines(l=>l.map(x=>x.id===lineId?{...x,text:x.text+tail,undo:applied||undefined}:x));
    const draft=changes.find(p=>p.kind==='director');if(draft&&draft.kind==='director'&&selected)void actions.revise(selected,draft.text);
   }
   for(const a of special){if(a.kind==='render'){if(setup.simpleState==='RENDER_READY')void onRender();else if(setup.simpleState==='PLAN_READY')void onGo();else say('ai','There is no finished edit waiting to be rendered yet.');}else if(a.kind==='makeVideo')void onMake(ownerDirection(ask,a.instruction));else if(a.kind==='saveDraft'&&editor.dirty)void editor.actions.save();else if(a.kind==='findMusic'&&a.query)void findMusic(a.query,a.text==='add');else if(a.kind==='makePlan')void onPlan(ownerDirection(ask,a.instruction));else if(a.kind==='makeFilm')void makeFilm(a);else if(a.kind==='reviseFilm'||a.kind==='tuneFilm'||a.kind==='cutdown'||a.kind==='filmMusic'||a.kind==='exportFilm')void filmAction(a,ask);else if(a.kind==='generateFootage')void generateFootage(a,ask);else if(a.kind==='chooseModel')void chooseModel(a);}
  }catch(e){
   // Not connected or unavailable: still do an exact edit locally, and say why the AI did not answer.
   const why=e instanceof Error?e.message:'The AI could not answer.',command=ask.length<=80?parseCommand(ask):null;// a long brief is never read as an exact edit (it once turned "keep the pace fast" into 2× speed)
   if(command&&command.kind!=='seek'&&editor.current){say('ai',`${why} I can still do this exact edit here:`);setProposals([{id:Date.now(),kind:'local',command,summary:describeCommand(command,clock.get())}]);}
   else if(command?.kind==='seek'){player.current?.seek(command.atUs);say('ai',`${describeCommand(command,clock.get())}. (${why})`);}
   else say('ai',why);
  }finally{setThinking(false);}
 };
 const apply=(p:Proposal)=>{
  if(p.kind==='local'&&p.say){editor.actions.addVoiceLine(p.say.text,p.say.atUs);say('ai','Added to the Voice track; it is spoken when you save the draft.');setProposals(list=>list.filter(x=>x.id!==p.id));return;}
  if(p.kind==='audio'){const problem=runAudio(editor,p.action);say('ai',problem??`Done — ${p.summary.charAt(0).toLowerCase()+p.summary.slice(1)}. Ctrl+Z undoes it; Save on the timeline makes the new draft.`);setProposals(list=>list.filter(x=>x.id!==p.id));return;}
  if(p.kind==='local'){const problem=editor.actions.applyCommand(p.command,clock.get());say('ai',problem??`Done — ${p.summary.toLowerCase()}. Ctrl+Z undoes it; Save on the timeline makes the new draft.`);}
  else if(selected){void actions.revise(selected,p.text).then(ok=>say('ai',ok?`Working on a new draft with ${selected.input.provider}; it appears in Versions when ready, and this one is kept.`:'That could not be sent.'));}
  setProposals(list=>list.filter(x=>x.id!==p.id));
 };
 const parent=selected?.revision&&selected.parentRunId?runs.find(r=>r.id===selected.parentRunId&&r.previewAssetId):null,draftNo=(r:AutoRun)=>finished.length-finished.indexOf(r);
 const frames=setup.packages.filter(p=>(setup.recordings??[]).some(r=>r.included&&r.frames.packageId===p.id)).flatMap(p=>p.frames);

 return <div className="chat">
  <div className="chat-feed" ref={feed} aria-live="polite">
   {/* The assistant's view of where the project is — one message, one action at most. */}
   {!setup.recordings?.length?<Ai>Drop a recording on the picture to start. Then tell me here what video you want — I make the whole edit — or cut it yourself on the timeline. Have pictures instead? Add them in <b>Media</b> and tell me here “make a trailer from my pictures” (or a product, motivational or promo video).</Ai>
    :s==='PRODUCING'&&run?<Ai><Progress run={run} busy={!!busy} onCancel={r=>void actions.cancel(r)}/></Ai>
    :['FAILED','NEEDS_MORE_EVIDENCE','NEEDS_RIGHTS','NEEDS_PRIVACY_REVIEW'].includes(s)?<Ai><ProduceBody setup={setup} director={director} busy={!!busy} onProduce={r=>void actions.produce(r)} onResume={r=>void actions.resume(r)} onCancel={r=>void actions.cancel(r)} onReconnect={(p,m)=>void actions.prove(p,m)} onExtend={r=>void actions.extend(r)} onChangeStyle={onOpenDirector} onRetryFrames={()=>void actions.retryPrepare()} estimate={estimate}/></Ai>
    :!setup.frames.ready?<Ai>Getting your recording ready ({setup.frames.readyCount}/{setup.frames.total}). You can already play it and cut it on the timeline.</Ai>
    :!selected&&s!=='PLAN_READY'?<Ai>Ready. Tell me what video you want (a goal, a script, steps to show — as long as you like) and {director?.label.split(' · ')[0]} makes the whole edit from {frames.length} still frames. Press <b>Export</b> at the top whenever you want the video.
      {frames.length>0&&<details className="chat-more"><summary>See the {frames.length} frames</summary><div className="auto-frames">{frames.map(f=><img key={f.id} src={`/api/assets/${f.assetId}`} alt="" loading="lazy"/>)}</div></details>}</Ai>:null}
   {s==='PLAN_READY'&&<Ai><b>The plan is ready.</b> It is on the timeline now — play it with Live edit, change anything you like, then go ahead to make the video (voice, music and render).
    <PlanList editor={editor} onSeek={us=>player.current?.seek(us)}/>
    <div className="chat-actions"><button className="button button-primary" disabled={!!busy} onClick={()=>void onGo()}>{editor.dirty?'Go ahead with my changes':'Go ahead — make the video'}</button></div></Ai>}
   {s==='RENDER_READY'&&<Ai><b>Your edit is ready to check.</b> Nothing has been rendered yet. Play it with <b>Live edit</b>: the voice and music are included. Change anything here in the chat or on the timeline; press <b>Export</b> at the top when you want the video.
    <div className="chat-actions"><button className="button button-primary" disabled={!!busy||editor.saving} onClick={()=>void onRender()}>{editor.dirty?'Save my changes first':'Render the video'}</button></div></Ai>}
   {selected?.previewAssetId&&s!=='PRODUCING'&&s!=='RENDER_READY'&&s!=='PLAN_READY'&&<Ai>
    <b>Draft {draftNo(selected)} is ready.</b> {selected.ownerEdit?'Edited by hand.':selected.input.model?`Made with ${selected.input.provider} (${selected.input.model}).`:''} Play it above, change anything on the timeline, or tell me what to change.
    {parent&&<p className="chat-small">Not better? <button className="ed-link" onClick={()=>onPick(parent.id)}>Back to Draft {draftNo(parent)}</button></p>}
    {selected.approvedAt&&<p><a className="button button-primary" href={`/api/assets/${selected.previewAssetId}`} download={`${setup.projectTitle.replace(/[^\p{L}\p{N}]+/gu,'-').replace(/^-|-$/g,'')||'video'}.mp4`}>Download approved video</a></p>}
    <details className="chat-more"><summary>Checks and details</summary>{selected.ownerEdit?.notes.length?<ul>{selected.ownerEdit.notes.map((n,i)=><li key={i}>{n}</li>)}</ul>:null}<ReviewNotes run={selected}/><TechnicalDetails run={selected}/></details>
   </Ai>}
   {lines.map((l,i)=>l.who==='you'?<div key={i} className="chat-you">{l.text}</div>:l.failure?<Ai key={i}><FailureNote info={l.failure}/></Ai>:<Ai key={i}>{l.text}{l.tracks?.length?<ul className="chat-tracks">{l.tracks.map(t=><li key={t.id}><span><b>{t.title}</b><small>{t.creator} · {Math.round(t.durationUs/1e6)} s</small></span>{t.assetId&&<audio controls preload="none" src={`/api/assets/${t.assetId}`}/>}<button className="button button-secondary" disabled={!editor.current||!editor.data?.canEdit} onClick={()=>{addTrack(t);say('ai',`“${t.title}” is now the only music under the video. Drag it on the Music track to move or trim it.`,1);}}>Add to video</button></li>)}</ul>:null}{l.undo?<div className="chat-actions"><button className="ed-link" onClick={()=>{for(let k=0;k<l.undo!;k++)editor.actions.undo();setLines(all=>all.map((x,j)=>j===i?{...x,undo:undefined,text:`${x.text}\n(Undone.)`}:x));}}>↶ Undo {l.undo>1?`these ${l.undo} changes`:'this change'}</button></div>:null}</Ai>)}
   {proposals.map(p=><Ai key={p.id}><div className="chat-proposal"><b>Proposed change</b>
    <p>{p.kind!=='director'?<>{p.summary}.</>:<>A new draft: “{p.text}”. <span className="chat-small">{selected?.input.provider??'The Director'} takes a few minutes; this draft is kept.</span></>}</p>
    <div className="chat-actions"><button className="button button-primary" disabled={!!busy} onClick={()=>apply(p)}>Apply</button><button className="button button-secondary" onClick={()=>setProposals(list=>list.filter(x=>x.id!==p.id))}>Discard</button></div></div></Ai>)}
   {choices&&<Ai><ChoicesCard data={choices.data} request={request} onRetry={choices.onRetry} onPick={choices.onPick} onCancel={()=>{setChoices(null);say('ai','Stopped before anything was paid.');}}/></Ai>}
   <CostCards projectId={projectId} request={request}/>
   {gate&&!(gate.awaitingChoices&&choices)&&<Ai><GateCard gate={gate} busy={gateBusy} onStart={input=>void startFilm(gate,input)} onDismiss={()=>void request(`/api/projects/${projectId}/photo-films/preflight/${gate.id}/dismiss`,{method:'POST',body:'{}'}).then(()=>{setGate(null);say('ai','Setup questions closed. Ask me again whenever you want the film.');}).catch(()=>setGate(null))}/></Ai>}
   {show.state&&show.state.steps.length>1&&<Ai><b>Working on it. Watch the video.</b><ShowLog show={show}/></Ai>}
   {thinking&&<Ai><span className="chat-thinking" aria-label="Thinking"><i/><i/><i/></span></Ai>}
  </div>
  <form className="chat-composer" onSubmit={e=>{e.preventDefault();void send();}}>
   <div className="chat-bar"><ModelBar prod={prod}/><ModeSwitch projectId={projectId} request={request}/><label className="chat-ask" title="Off: the AI carries out your orders at once (you can undo). On: it shows each change for Apply first."><input type="checkbox" checked={askFirst} onChange={e=>setAsk(e.target.checked)}/> Ask first</label></div>
   <div className="chat-input"><textarea ref={box} rows={1} maxLength={20000} value={text} onChange={e=>setText(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();void send();}}} placeholder={thinking?'Thinking…':'Ask anything — “how can I make the intro better?”, “cut 0:10 to 0:15”…'}/>
    <button className="chat-send" disabled={thinking||text.trim().length<1} aria-label="Send">↑</button></div>
  </form>
 </div>;
}
/**
 * The film setup questions: three suggestions per question (the first recommended) and a fourth "write my own"; the video is
 * made only from here — with every answer given, or with "Decide for me" (recommended answers, one video).
 */
function GateCard({gate,busy,onStart,onDismiss}:{gate:Gate;busy:boolean;onStart:(input:{auto:true}|{answers:GateAnswer[]})=>void;onDismiss:()=>void}){
 const [picked,setPicked]=useState<Record<string,number>>({}),[own,setOwn]=useState<Record<string,string>>({});
 useEffect(()=>{setPicked({});setOwn({});},[gate.id]);
 if(gate.status==='PREPARING')return <div className="chat-gate"><div className="chat-gate-head"><b>Reading your media</b><button className="button button-secondary" disabled={busy} onClick={onDismiss}>Cancel</button></div>
  <p className="chat-small"><i className="simple-spinner"/> {gate.stage??'Starting…'}</p><p className="chat-small">Every picture is read with close-ups of its small text, every video as frames over time, and the facts are checked on this PC. This takes a few minutes; the questions appear here when it is done.</p></div>;
 if(gate.status==='FAILED')return <div className="chat-gate"><div className="chat-gate-head"><b>The media could not be read</b><button className="button button-secondary" onClick={onDismiss}>Close</button></div><p className="error-text">{gate.error}</p><p className="chat-small">Ask me again to make the film once the problem is solved.</p></div>;
 const answers:GateAnswer[]=gate.questions.map(q=>({key:q.key,option:picked[q.key]??0,custom:picked[q.key]===4?(own[q.key]??'').trim()||null:null}));
 const ready=answers.every(a=>a.option>=1&&a.option<=4&&(a.option!==4||!!a.custom));
 return <div className="chat-gate">
  <div className="chat-gate-head"><b>Before I render — {gate.questions.length} quick questions</b><button className="button button-primary" disabled={busy} onClick={()=>onStart({auto:true})}>Decide for me (best picks · 1 video)</button></div>
  {gate.summary&&<p className="chat-small"><b>What I read:</b> {gate.summary}</p>}
  <p className="chat-small">{gate.source==='DIRECTOR'?`Suggestions by ${gate.director??'the Director'} after reading all your media.${gate.note?` ${gate.note}`:''}`:gate.note??'Suggestions made on this PC from the reading of your media.'}</p>
  {gate.questions.map((q,qi)=><fieldset key={q.key} className="chat-gate-q" disabled={busy}>
   <legend>{qi+1}. {q.title}</legend>
   {q.options.map((o,i)=><label key={i} className={`chat-gate-opt${picked[q.key]===i+1?' on':''}`}><input type="radio" name={`${gate.id}-${q.key}`} checked={picked[q.key]===i+1} onChange={()=>setPicked(p=>({...p,[q.key]:i+1}))}/>
    <span><b>{i+1}. {o.label}</b>{i===0&&<em className="chat-gate-rec">Recommended</em>}<small>{o.detail}</small></span></label>)}
   <label className={`chat-gate-opt${picked[q.key]===4?' on':''}`}><input type="radio" name={`${gate.id}-${q.key}`} checked={picked[q.key]===4} onChange={()=>setPicked(p=>({...p,[q.key]:4}))}/>
    <span><b>4. Write my own…</b>{picked[q.key]===4&&<textarea rows={2} maxLength={2000} autoFocus value={own[q.key]??''} onChange={e=>setOwn(o=>({...o,[q.key]:e.target.value}))} placeholder="Your instructions for this"/>}</span></label>
  </fieldset>)}
  <div className="chat-actions"><button className="button button-primary" disabled={busy||!ready} onClick={()=>onStart({answers})}>{busy?'Starting…':ready?'Make the video':`Answer all ${gate.questions.length} to start`}</button><button className="button button-secondary" disabled={busy} onClick={onDismiss}>Cancel</button></div>
 </div>;
}
/** A stop, explained: what happened, where it came from, what to do, and the exact technical record (copyable). */
function FailureNote({info}:{info:FailureInfo}){
 const details=`Source: ${info.source}\nStep: ${info.stage}\nCode: ${info.code}\nTime: ${new Date(info.at).toLocaleString()}\nRun: ${info.runId}\nMessage: ${info.message}`;
 return <div className={`chat-failure chat-failure-${info.kind.toLowerCase()}`}>
  <p><b>⚠ The video stopped: {info.headline}</b></p>
  <p className="chat-small">From: <b>{info.source}</b></p>
  {info.suggestion&&info.suggestion!==info.message&&<p>{info.suggestion}</p>}
  <details className="chat-more"><summary>Details (for debugging)</summary><pre className="chat-log">{details}</pre><button className="ed-link" onClick={()=>void navigator.clipboard?.writeText(details)}>Copy details</button></details>
 </div>;
}
const Ai=({children}:{children:React.ReactNode})=><div className="chat-ai"><span className="chat-avatar" aria-hidden>✦</span><div className="chat-ai-body">{children}</div></div>;

/**
 * Director, exact model and effort in one steady row under the conversation (nothing is posted
 * into the chat when they change, and the row never reflows). A provider or effort change is saved with the style;
 * another model runs its short live test first — quietly, shown on the status line — and the previous model stays in
 * use until it passes. A failed test shows the provider's own reason on that line.
 */
function ModelBar({prod}:{prod:Production}){
 const {setup,choices,models,loadModels,busy,actions}=prod,[testing,setTesting]=useState<string|null>(null),[note,setNote]=useState<{text:string;bad?:boolean}|null>(null),retested=useRef(new Set<string>()),pickRef=useRef<((model:string)=>void)|null>(null);
 const base=setup?{...defaultStyle(setup,choices),confirmed:true}:null,provider=base?.provider??choices?.providers[0]?.id??'GLM';
 const director=choices?.providers.find(p=>p.id===provider)??null,list=director?models[director.id]:undefined;
 useEffect(()=>{if(director&&!list)loadModels(director.id);},[director,list,loadModels]);
 // The chosen model stays: when its test has expired, the same model is checked again once by itself (never the default).
 useEffect(()=>{if(!director||director.activeModel||!director.lastModel||testing||busy||retested.current.has(director.id))return;retested.current.add(director.id);pickRef.current?.(director.lastModel);});
 // A confirmation fades after a few seconds; a problem stays until the next change.
 useEffect(()=>{if(!note||note.bad)return;const t=window.setTimeout(()=>setNote(null),3500);return()=>window.clearTimeout(t);},[note]);
 if(!setup||!base||!choices?.providers.length)return null;
 const active=director?.activeModel??null,usable=[...new Set([...(active?[active]:[]),...(list?.models??[]).filter(m=>m.usable).map(m=>m.id)])];
 const supported=director?((list?.models.find(m=>m.id===active)?.efforts?.length?list.models.find(m=>m.id===active)!.efforts:director.efforts)):[];
 const save=(patch:Partial<StyleDraft>,done:string)=>{setNote(null);void actions.saveStyle({...base,...patch}).then(ok=>setNote(ok?{text:done}:{text:'Could not save that choice.',bad:true}));};
 const pickModel=(model:string)=>{if(!director||model===active)return;setTesting(model);setNote(null);
  void (async()=>{try{const out=await prod.request<{status:string;detail?:string}>('/api/native/live-proof',{method:'POST',body:JSON.stringify({provider:director.id,model})});await prod.loadChoices();prod.loadModels(director.id);
   setNote(out.status==='PASSED'?{text:`${model} is ready.`}:{text:`${model} did not pass its check, so ${active??'the previous model'} stays in use. ${out.detail??''}`.trim(),bad:true});}
   catch(e){setNote({text:`The check could not run: ${e instanceof Error?e.message:'unknown error'}`,bad:true});}finally{setTesting(null);}})();};
 pickRef.current=pickModel;
 const status=testing?<><span className="simple-spinner" aria-hidden/> Checking {testing}…</>:note?note.text:!active?'Not connected: choose a model to connect.':list&&list.models.some(m=>!m.usable)?`${usable.length} of ${list.models.length} models can direct`:setup.style?.provider&&choices.defaultProvider&&setup.style.provider!==choices.defaultProvider?'Director: project choice':'Director: default';
 return <div className="chat-models-wrap">
  <div className="chat-models" role="group" aria-label="AI model">
   <select aria-label="Director" title="Director" value={provider} disabled={!!busy} onChange={e=>save({provider:e.target.value as StyleDraft['provider'],effort:null},`Director: ${e.target.value}.`)}>{choices.providers.map(p=><option key={p.id} value={p.id}>{p.label.split(' · ')[0]}</option>)}</select>
   <select aria-label="Model" title={active??'Model'} value={testing??active??''} disabled={!!busy||!!testing||!(list?.models.length||usable.length)} onChange={e=>pickModel(e.target.value)}>
    {!active&&<option value="">{list?usable.length?'Choose a model…':'No models listed':'Loading models…'}</option>}
    {usable.map(id=><option key={id} value={id}>{id}{id===active?' ✓':''}</option>)}
    {/* Listed but not usable for directing (the Director plans from still frames): shown, not selectable, with the reason. */}
    {(list?.models??[]).filter(m=>!m.usable&&m.id!==active).map(m=><option key={m.id} value={m.id} disabled>{m.id} — {m.reason}</option>)}
   </select>
   {/* Every level can be picked; one the model lacks runs as its nearest level, said in the list. */}
   <select aria-label="Effort" title="Thinking effort" value={base.effort??''} disabled={!!busy||!supported.length} onChange={e=>save({effort:(e.target.value||null) as StyleDraft['effort']},`Effort: ${effortLabel((e.target.value||null) as StyleDraft['effort'])}.`)}>
    <option value="">{supported.length?effortLabel(null,list?.models.find(m=>m.id===active)?.defaultEffort):'Effort'}</option>{ALL_EFFORTS.map(x=>{const runs=nearestEffort(x,supported);return <option key={x} value={x}>{effortLabel(x)}{runs&&runs!==x?` (runs as ${effortLabel(runs)})`:''}</option>;})}</select>
  </div>
  <p className={`chat-model-note${note?.bad||(!active&&!testing)?' chat-model-bad':''}`} role="status" title={typeof status==='string'?status:undefined}>{status}</p>
 </div>;
}

/** The plan second by second: every cut, speed change, effect, narration line and music cue in time order. */
function PlanList({editor,onSeek}:{editor:Editor;onSeek:(us:number)=>void}){
 const cur=editor.current,d=editor.derived;if(!cur||!d)return <p className="chat-small">Loading the plan…</p>;
 const at=starts(cur.segments),mmss=(us:number)=>{const s=Math.max(0,us/1e6),m=Math.floor(s/60),r=Math.floor(s%60);return `${m}:${String(r).padStart(2,'0')}`;};
 const name=(id:string)=>editor.data?.sources.find(x=>x.id===id)?.name.replace(/\.[a-z0-9]+$/i,'')??'recording';
 const rows=[
  ...cur.segments.map((g,i)=>({t:at[i],end:at[i]+segmentDuration(g),kind:'clip',text:g.holdUs!=null?`Hold a still frame of ${name(g.assetId)}`:`${name(g.assetId)} ${mmss(g.inUs)}–${mmss(g.outUs)}${g.rate!==1?` at ${g.rate}×`:''}`})),
  ...d.effects.map(e=>({t:e.startUs,end:e.endUs,kind:'effect',text:`${e.label}${e.text?`: “${e.text}”`:''}`})),
  ...d.voice.map(v=>({t:v.startUs,end:v.endUs,kind:'voice',text:`Says: “${v.text}”`})),
  ...d.music.map(m=>({t:m.startUs,end:m.endUs,kind:'music',text:`Music${m.text?` “${m.text}”`:''}`})),
 ].sort((a,b)=>a.t-b.t||a.kind.localeCompare(b.kind));
 return <ol className="plan-list">{rows.map((r,i)=><li key={i} className={`plan-${r.kind}`}><button className="plan-time" onClick={()=>onSeek(r.t)} title="Go there">{mmss(r.t)}–{mmss(r.end)}</button><span>{r.text}</span></li>)}</ol>;
}

type AiMode='FREE'|'SMART'|'BEST';
interface CostCardView {id:string;filmId:string|null;variant:number;title:string;status:string;mode:AiMode;cheaper:number;createdAt:string;items:Array<{id:string;label:string;kind:string;source:string;detail:string;usd:number;stale:boolean;outcome?:string|null}>;
 totalUsd:number;approvedUsd:number;spentUsd:number;budgetLeftUsd:number;perFilmUsd:number;overBudget:boolean;notes:string[];extra:{usd:number;reason:string}|null;final:{usd:number;actual:boolean}|null;freeReason?:string|null}
const money=(n:number)=>`$${n.toFixed(2)}`;
const SOURCE:Record<string,string>={REUSED:'Reused, $0',LOCAL:'Free · this PC',STOCK:'Free · stock',GRAPHIC:'Free · motion graphic',PAID:''};
/**
 * The COST CARD in the chat: every paid item (shot, model, seconds, size, takes, price), the reused and free
 * items at $0, the total and the remaining budget. [Approve $X] [Make it cheaper] [Free only] [Cancel]. While it works it
 * shows the live spend; when the film is done, its real cost.
 */
function CostCards({projectId,request}:{projectId:string;request:Request}){
 const [list,setList]=useState<CostCardView[]>([]),[busy,setBusy]=useState<string|null>(null),[error,setError]=useState('');
 const load=useRef<()=>void>(()=>{});
 load.current=()=>void request<{cards:CostCardView[]}>(`/api/projects/${projectId}/cost-cards`).then(out=>setList(out.cards)).catch(()=>{});
 useEffect(()=>{load.current();const t=setInterval(()=>load.current(),3000),on=()=>load.current();window.addEventListener('avf-cost-refresh',on);return()=>{clearInterval(t);window.removeEventListener('avf-cost-refresh',on);};},[projectId]);
 const act=async(c:CostCardView,what:'approve'|'cheaper'|'free'|'cancel')=>{setBusy(c.id);setError('');try{await request(`/api/cost-cards/${c.id}/${what}`,{method:'POST',body:'{}'});load.current();}catch(e){setError(e instanceof Error?e.message:'That did not work.');}finally{setBusy(null);}};
 const shown=list.filter(c=>c.status!=='AUTO_FREE'||Date.now()-Date.parse(c.createdAt)<10*60_000);
 return <>{shown.map(c=>{
  if(c.status==='AUTO_FREE'&&!c.items.some(i=>i.source==='PAID'))return <Ai key={c.id}><p className="chat-small">{c.title}: needs no paid AI shots — {c.freeReason??'nothing to pay for'} — $0</p></Ai>;
  const paid=c.items.filter(i=>i.source==='PAID'),free=c.items.filter(i=>i.source!=='PAID'),open=c.status==='PENDING';
  const head=c.status==='AUTO_FREE'?'All free':c.status==='DONE'?'Finished':c.status==='CANCELLED'?'Cancelled':c.status==='NEEDS_MORE'?'One more step needs your OK':c.status==='RUNNING'||c.status==='APPROVED'?'Working on it':c.status==='FREE_ONLY'?'Free only':'The price first';
  return <Ai key={c.id}><div className="chat-gate cost-card">
   <div className="chat-gate-head"><b>{head} · {c.title}</b><span className="chat-small">{c.mode==='FREE'?'Free':c.mode==='BEST'?'Best':'Smart'}</span></div>
   {paid.length>0&&<ul className="cost-items">{paid.map(i=><li key={i.id}><span><b>{i.label}</b><small>{i.detail}{i.stale&&!i.outcome?' · price may be outdated':''}</small>{i.outcome&&<small className={/^made/.test(i.outcome)?'cost-outcome cost-made':'cost-outcome cost-failed'}>{i.outcome}</small>}</span><b>{i.outcome&&/not charged/.test(i.outcome)?<s>{money(i.usd)}</s>:money(i.usd)}</b></li>)}</ul>}
   {free.length>0&&<ul className="cost-items cost-free">{free.map(i=><li key={i.id}><span>{i.label}<small>{i.detail}</small></span><b>{SOURCE[i.source]??'$0'}</b></li>)}</ul>}
   {c.status==='DONE'&&c.final?<p><b>Real cost: {money(c.final.usd)}</b>{c.final.actual?'':' (estimate — this provider does not report the charged amount)'}</p>
    :c.status==='RUNNING'||c.status==='APPROVED'?<><p>Spending <b>{money(c.spentUsd)}</b> of {money(c.approvedUsd)}</p><div className="ai-meter"><i style={{width:`${c.approvedUsd?Math.min(100,c.spentUsd/c.approvedUsd*100):0}%`}}/></div></>
    :open||c.status==='NEEDS_MORE'?<p><b>Total {money(c.totalUsd)}</b> · budget left this month {money(c.budgetLeftUsd)} · per-film limit {money(c.perFilmUsd)}<br/><span className="chat-small">An estimate: the final amount can differ slightly.</span></p>:null}
   {c.notes.map((n,i)=><p key={i} className="chat-small">{n}{/Settings → AI/.test(n)&&<> <button className="ed-link" onClick={()=>window.dispatchEvent(new Event('avf-open-ai-models'))}>Open AI Models</button></>}</p>)}
   {c.status==='NEEDS_MORE'&&c.extra&&<><p>{c.extra.reason}: <b>{money(c.extra.usd)}</b> more than approved.</p>
    <div className="chat-actions"><button className="button button-primary" disabled={busy===c.id} onClick={()=>void act(c,'approve')}>Approve {money(c.extra.usd)}</button><button className="button button-secondary" disabled={busy===c.id} onClick={()=>void act(c,'free')}>No, use the free alternative</button><button className="text-button" disabled={busy===c.id} onClick={()=>void act(c,'cancel')}>Cancel</button></div></>}
   {open&&<div className="chat-actions"><button className="button button-primary" disabled={busy===c.id||c.overBudget} onClick={()=>void act(c,'approve')}>Approve {money(c.totalUsd)}</button>
    <button className="button button-secondary" disabled={busy===c.id} onClick={()=>void act(c,'cheaper')}>Make it cheaper</button><button className="button button-secondary" disabled={busy===c.id} onClick={()=>void act(c,'free')}>Free only</button><button className="text-button" disabled={busy===c.id} onClick={()=>void act(c,'cancel')}>Cancel</button></div>}
   {error&&busy===null&&<p className="error-text">{error}</p>}
  </div></Ai>;})}</>;
}
type PickRole='VIDEO'|'IMAGE'|'AVATAR'|'VOICE';
const ROLE_NAME:Record<PickRole,string>={VIDEO:'Video',IMAGE:'Image',AVATAR:'Presenter',VOICE:'Voice'};
const ROLE_LABEL:Record<PickRole,string>={VIDEO:'videos',IMAGE:'images',AVATAR:'presenter clips',VOICE:'voices'};
interface Pickers {mode:AiMode;preset:string|null;models:Partial<Record<string,string|null>>;defaults?:Partial<Record<string,string|null>>;resolution:string|null;usable:Array<{id:string;role:string;label:string;short:string;price:string;free:boolean}>;presets:Array<{id:string;label:string;idea:string}>}
type Picked={versions:number|null;seconds:number|null;resolution:string|null};
interface ChoicesData {needed:boolean;ask?:{versions:boolean;resolution:boolean;length:boolean};given?:{versions?:number|null;seconds?:number|null;resolution?:string|null};model?:string;
 resolutions?:Array<{key:string;label:string;upscaled:boolean}>;lengths?:number[];versions?:number[];prices?:Record<string,Record<string,number>>;baseLength?:number;note?:string;
 /** The chosen model cannot be used as it is — not connected (blocked) or no price anywhere (needsPrice). */ blocked?:string;needsPrice?:{adapter:string;model:string;label:string;provider:string;pricing:string|null}}
/**
 * ONE short card before anything paid: only what changes cost or result (versions, resolution the
 * model supports, length when not given), each option with its price. The exact cost card follows.
 */
function ChoicesCard({data,onPick,onCancel,request,onRetry}:{data:ChoicesData;onPick:(p:Picked)=>void;onCancel:()=>void;request:Request;onRetry?:()=>void}){
 const [price,setPrice]=useState(''),[saving,setSaving]=useState(false),[err,setErr]=useState('');
 const free=()=>onPick({versions:data.given?.versions&&data.given.versions>0?data.given.versions:null,seconds:data.given?.seconds&&data.given.seconds>0?data.given.seconds:null,resolution:data.given?.resolution??null});
 if(data.blocked||data.needsPrice){const np=data.needsPrice,usd=Number(price.replace(',','.'));
  const save=async()=>{if(!np||!(usd>0))return;setSaving(true);setErr('');try{await request('/api/ai-models/prices',{method:'POST',body:JSON.stringify({adapter:np.adapter,model:np.model,resolution:'*',unit:'PER_SECOND',usd})});onRetry?.();}catch(e){setErr(e instanceof Error?e.message:'Not saved.');}finally{setSaving(false);}};
  return <div className="chat-gate cost-card">
   <div className="chat-gate-head"><b>Before anything starts · {data.model}</b></div>
   <p>{data.blocked??data.note}</p>
   {np&&<div className="chat-price-ask"><label>Price per second (USD) for {np.label}<input inputMode="decimal" placeholder="e.g. 0.05" value={price} onChange={e=>setPrice(e.target.value)}/></label>{np.pricing&&<a href={np.pricing} target="_blank" rel="noreferrer">{np.provider} prices</a>}</div>}
   {err&&<p className="error-text">{err}</p>}
   <div className="chat-actions">{np&&<button className="button button-primary" disabled={saving||!(usd>0)} onClick={()=>void save()}>Use this price</button>}<button className="button button-secondary" onClick={free}>Continue free</button><button className="text-button" onClick={onCancel}>Cancel</button></div>
  </div>;}
 const res=data.resolutions??[],lens=data.lengths??[],cheapest=res.slice().sort((a,b)=>(data.prices?.[a.key]?.[String(data.baseLength)]??0)-(data.prices?.[b.key]?.[String(data.baseLength)]??0))[0]?.key??'720p';
 const givenV=data.given?.versions&&data.given.versions>0?data.given.versions:null,givenL=data.given?.seconds&&data.given.seconds>0?data.given.seconds:null;
 const [v,setV]=useState<number>(givenV??1),[r,setR]=useState<string>(data.given?.resolution&&res.some(x=>x.key===data.given!.resolution)?data.given.resolution!:cheapest),[l,setL]=useState<number>(givenL??data.baseLength??lens[0]??15);
 const per=(rk:string,len:number)=>data.prices?.[rk]?.[String(len)]??data.prices?.[rk]?.[String(data.baseLength)]??0,total=per(r,l)*v;
 return <div className="chat-gate cost-card">
  <div className="chat-gate-head"><b>Before anything is paid · {data.model}</b></div>
  {data.ask?.versions&&<fieldset className="chat-choice"><legend>Versions</legend>{(data.versions??[1,2,3]).map(n=><button type="button" key={n} aria-pressed={v===n} onClick={()=>setV(n)}>{n} <small>{money(per(r,l)*n)}</small></button>)}</fieldset>}
  {data.ask?.resolution&&<fieldset className="chat-choice"><legend>Resolution</legend>{res.map(x=><button type="button" key={x.key} aria-pressed={r===x.key} onClick={()=>setR(x.key)} title={x.label}>{x.label} <small>{money(per(x.key,l)*v)}</small></button>)}</fieldset>}
  {data.ask?.length&&<fieldset className="chat-choice"><legend>Length</legend>{lens.map(n=><button type="button" key={n} aria-pressed={l===n} onClick={()=>setL(n)}>{n} s <small>{money(per(r,n)*v)}</small></button>)}</fieldset>}
  <p><b>About {money(total)}</b>{v>1?` for ${v} versions`:''} · <span className="chat-small">{data.note}</span></p>
  <div className="chat-actions"><button className="button button-primary" onClick={()=>onPick({versions:data.ask?.versions?v:givenV,seconds:data.ask?.length?l:givenL,resolution:r})}>Continue — see the exact price</button><button className="text-button" onClick={onCancel}>Cancel</button></div>
 </div>;
}
/**
 * Next to the Director's model selector: the Video and Image models (and Presenter / Voice when connected) — only connected
 * models, each with its price — used exactly as chosen in this project; the cost mode, the look preset and Spending.
 */
function ModeSwitch({projectId,request}:{projectId:string;request:Request}){
 const [p,setP]=useState<Pickers|null>(null),[spending,setSpending]=useState(false),[err,setErr]=useState('');
 const load=useRef<()=>void>(()=>{});
 load.current=()=>void request<Pickers>(`/api/projects/${projectId}/ai-pickers`).then(setP).catch(()=>{});
 useEffect(()=>{load.current();const on=()=>load.current();window.addEventListener('avf-pickers-refresh',on);return()=>window.removeEventListener('avf-pickers-refresh',on);},[projectId]);
 const save=(patch:Record<string,unknown>)=>{setErr('');void request(`/api/projects/${projectId}/ai-mode`,{method:'POST',body:JSON.stringify(patch)}).then(()=>load.current()).catch(e=>setErr(e instanceof Error?e.message:'Not saved.'));};
 if(!p)return null;
 const tips:Record<AiMode,string>={FREE:'Free: nothing is ever paid (this PC, free stock footage, motion graphics).',SMART:'Smart: paid models only for the 2–4 shots that need them; always asks first.',BEST:'Best: paid models for every AI shot, within your budget; always asks first.'};
 const roles=(['VIDEO','IMAGE','AVATAR','VOICE'] as const).filter(r=>r==='VIDEO'||r==='IMAGE'||p.usable.some(u=>u.role===r));
 return <div className="chat-mode">
  <div className="chat-pickers">{roles.map(role=>{const list=p.usable.filter(u=>u.role===role),chosen=p.models[role]??'';return <select key={role} aria-label={`${role} model`} title={`Model for ${ROLE_LABEL[role]}`} value={chosen} onChange={e=>save({model:{role,id:e.target.value||null}})}>
   <option value="">{ROLE_NAME[role]}: {!list.length?'none connected':p.defaults?.[role]?`default · ${list.find(u=>u.id===p.defaults![role])?.short??'from Settings'}`:'default (automatic)'}</option>
   {list.map(u=><option key={u.id} value={u.id}>{ROLE_NAME[role]}: {u.short} · {u.price} (project)</option>)}
   {chosen&&!list.some(u=>u.id===chosen)&&<option value={chosen} disabled>{chosen} — not connected</option>}</select>;})}</div>
  <div className="chat-mode-row">
  <div className="chat-mode-seg" role="group" aria-label="Cost mode">{(['FREE','SMART','BEST'] as const).map(m=><button type="button" key={m} aria-pressed={p.mode===m} title={tips[m]} onClick={()=>save({mode:m})}>{m==='FREE'?'Free':m==='SMART'?'Smart':'Best'}</button>)}</div>
  {p.presets.length>0&&<select aria-label="Look" title={p.presets.find(x=>x.id===p.preset)?.idea??'The Director picks the look from your brief'} value={p.preset??''} onChange={e=>save({preset:e.target.value||null})}><option value="">Look: Director picks</option>{p.presets.map(x=><option key={x.id} value={x.id}>{x.label}</option>)}</select>}
  <button type="button" className="ed-link" onClick={()=>setSpending(s=>!s)}>Spending</button>
  {err&&<span className="chat-model-bad">{err}</span>}
  </div>
  {spending&&<div className="chat-mode-pop"><Spending request={request} onClose={()=>setSpending(false)}/></div>}
 </div>;
}
