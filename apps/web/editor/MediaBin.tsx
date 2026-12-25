import {useEffect,useRef,useState,type ReactNode} from 'react';
import {textProblem} from '../../../packages/editor/validate';
import type {Tune} from './LiveScreen';
import type {PresetKey} from './useEditor';
import {timecode} from './Viewer';

export interface EffectOptions {text?:string;scale?:number;color?:string;opacity?:number;tune?:Tune;sound?:string;gainDb?:number;direction?:string}
/** What can be dragged from the media box onto the timeline. */
export type BinItem={type:'video';assetId:string;durationUs:number;name:string}|{type:'music';trackId:string;durationUs:number;name:string}|{type:'effect';preset:PresetKey;name:string;opts?:EffectOptions};
export const BIN_MIME='application/x-avf-bin';
export interface BinVideo {id:string;name:string;durationUs:number;thumb:string|null;ready:boolean}
export interface BinTrack {id:string;title:string;creator:string;durationUs:number;assetId?:string|null}

/** Ready-made samples for tutorials and explainers. Text has no digits or claims, as the renderer requires. */
const TEXT_SAMPLES:{group:string;items:{preset:PresetKey;name:string;text:string}[]}[]=[
 {group:'Titles',items:[{preset:'title',name:'Welcome',text:'Welcome to this tutorial'},{preset:'title',name:'Get started',text:"Let's get started"},{preset:'title',name:'How it works',text:'How it works'},{preset:'title',name:'Quick overview',text:'A quick overview'}]},
 {group:'Step labels',items:[{preset:'chapter',name:'First step',text:'First step'},{preset:'chapter',name:'Next step',text:'Next step'},{preset:'chapter',name:'Set up',text:'Set up'},{preset:'chapter',name:'Run it',text:'Run it'},{preset:'chapter',name:'Results',text:'Read the results'},{preset:'chapter',name:'Final step',text:'Final step'}]},
 {group:'Captions',items:[{preset:'lower',name:'Tip',text:'Tip: take your time here'},{preset:'lower',name:'Key point',text:'Key point to remember'},{preset:'lower',name:'Save',text:'Remember to save your changes'},{preset:'lower',name:'Note',text:'Note: this step is optional'},{preset:'lower',name:'Check',text:'Check this before you continue'}]},
 {group:'End cards',items:[{preset:'cta',name:'Thanks',text:'Thanks for watching'},{preset:'cta',name:'Try it',text:'Now try it yourself'},{preset:'cta',name:'More',text:'Watch the next tutorial'}]},
];
const EFFECT_SAMPLES:{group:string;items:{preset:PresetKey;name:string;opts?:EffectOptions}[]}[]=[
 {group:'Zoom',items:[{preset:'zoom-in',name:'Gentle zoom',opts:{scale:1.3}},{preset:'zoom-in',name:'Zoom in',opts:{scale:1.6}},{preset:'zoom-in',name:'Close-up',opts:{scale:2.2}}]},
 {group:'Highlight',items:[{preset:'highlight',name:'Amber box',opts:{color:'amber'}},{preset:'highlight',name:'Blue box',opts:{color:'blue'}},{preset:'highlight',name:'Mint box',opts:{color:'mint'}}]},
 {group:'Spotlight',items:[{preset:'spotlight',name:'Soft spotlight',opts:{opacity:0.35}},{preset:'spotlight',name:'Strong spotlight',opts:{opacity:0.65}}]},
 {group:'Callouts',items:[{preset:'callout',name:'Click here',opts:{text:'Click here'}},{preset:'callout',name:'Look here',opts:{text:'Look here'}},{preset:'callout',name:'Important',opts:{text:'Important'}},{preset:'callout',name:'New',opts:{text:'New'}}]},
 // More focus tools; every one is adjustable in the Inspector after it is placed.
 {group:'Camera moves',items:[{preset:'zoom-in',name:'Quick punch-in',opts:{scale:1.5,tune:{easeInMs:250,easeOutMs:250,easing:'SNAPPY'}}},{preset:'zoom-in',name:'Slow push-in (stays close)',opts:{scale:1.4,tune:{easeInMs:2500,easing:'GENTLE',hold:true}}},{preset:'zoom-in',name:'Zoom with overshoot',opts:{scale:1.7,tune:{easing:'BOUNCE'}}}]},
 {group:'Shapes',items:[{preset:'ring',name:'Ring'},{preset:'underline',name:'Underline'},{preset:'brackets',name:'Corner brackets'},{preset:'pulse',name:'Pulsing box'},{preset:'highlight',name:'Emerald box',opts:{tune:{color:'#10B981',glow:0.6}}}]},
 {group:'Pointers',items:[{preset:'arrow',name:'Arrow (points left)',opts:{direction:'left'}},{preset:'arrow',name:'Arrow (points down)',opts:{direction:'down'}},{preset:'click',name:'Click ring'},{preset:'click',name:'Repeating click',opts:{tune:{pulse:true}}}]},
 {group:'Picture',items:[{preset:'blur',name:'Blur the background'},{preset:'blur',name:'Strong blur',opts:{tune:{amount:20}}}]},
 {group:'Sound effects',items:[{preset:'sfx-click',name:'Click sound'},{preset:'sfx-whoosh',name:'Whoosh'},{preset:'sfx-swoosh',name:'Swoosh down'},{preset:'sfx-pop',name:'Pop'},{preset:'sfx-ding',name:'Ding'},{preset:'sfx-rise',name:'Rise'},{preset:'sfx-typing',name:'Typing'}]},
];
/** One-click music searches for tutorial and educational videos (free instrumental tracks, development mode). */
const MUSIC_MOODS:[string,string][]=[['Calm tutorial','calm tutorial background piano'],['Upbeat explainer','upbeat explainer corporate'],['Focus lo-fi','lofi focus study'],['Corporate','corporate background positive'],['Inspiring','inspiring uplifting background'],['Soft ambient','soft ambient background']];

/**
 * The media box (ADR-031): recordings, music (with listening and one-click searches), and ready-made text and effects.
 * Drag an item onto its track — video onto Video, music onto Music, text and effects onto any layer — or press +.
 */
/** Write any text and put it on the video at the playhead (title, step label, caption, end card or callout). */
const TEXT_KINDS:[PresetKey,string][]=[['lower','Caption'],['title','Title'],['chapter','Step label'],['cta','End card'],['callout','Callout (points at an area)']];
function TextComposer({canEdit,onAdd}:{canEdit:boolean;onAdd:(item:BinItem)=>void}){
 const [text,setText]=useState(''),[kind,setKind]=useState<PresetKey>('lower');
 const op={lower:'text.lower_third',title:'text.title',chapter:'text.chapter',cta:'text.cta',callout:'visual.callout'}[kind as 'lower']??'text.lower_third',clean=text.trim(),problem=clean?textProblem(clean,op):null;
 const add=()=>{if(!clean||problem||!canEdit)return;onAdd({type:'effect',preset:kind,name:'Your text',opts:{text:clean.slice(0,180)}});setText('');};
 return <div className="bin-write">
  <strong>Write your own text</strong>
  <textarea value={text} maxLength={180} rows={2} placeholder="Type the words to show…" onChange={e=>setText(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();add();}}}/>
  <div className="bin-write-row"><select aria-label="Text type" value={kind} onChange={e=>setKind(e.target.value as PresetKey)}>{TEXT_KINDS.map(([k,l])=><option key={k} value={k}>{l}</option>)}</select>
   <button type="button" className="button button-primary button-small" disabled={!canEdit||!clean||!!problem} onClick={add} title={canEdit?'Put it on the video at the playhead (Ctrl+Enter)':'Open your edit on the timeline first'}>Add at playhead</button></div>
  {problem?<p className="bin-write-warn">{problem}</p>:<p className="field-hint">{clean.length}/180 · mark key words with *asterisks*. After adding: click it on the picture to select, click again to change the words, drag to move.</p>}
  {!canEdit&&<p className="field-hint">Open your edit on the timeline to add text.</p>}
 </div>;
}
export function MediaBin({videos,music,onAdd,onUpload,onFind,canEdit,photos,library,designs}:{photos?:ReactNode;library?:ReactNode;designs?:ReactNode;videos:BinVideo[];music:BinTrack[];onAdd:(item:BinItem)=>void;onUpload:(files:File[])=>void;onFind:(query:string)=>Promise<string|null>;canEdit:boolean}){
 const [tab,setTab]=useState<'videos'|'photos'|'music'|'text'|'effects'>('videos'),[finding,setFinding]=useState<string|null>(null),[note,setNote]=useState<string|null>(null),[playing,setPlaying]=useState<string|null>(null);
 const audio=useRef<HTMLAudioElement|null>(null);
 // A film without music sends the owner here ("No music found — add a track").
 useEffect(()=>{const open=()=>setTab('music');window.addEventListener('avf-open-music',open);return()=>window.removeEventListener('avf-open-music',open);},[]);
 // The chat opens Photos when it starts a photo film.
 useEffect(()=>{if(!photos)return;const open=()=>setTab('photos');window.addEventListener('avf-open-photos',open);return()=>window.removeEventListener('avf-open-photos',open);},[photos]);
 const listen=(t:BinTrack)=>{if(!t.assetId)return;if(!audio.current)audio.current=new Audio();const a=audio.current;if(playing===t.id){a.pause();setPlaying(null);return;}a.src=`/api/assets/${t.assetId}`;a.currentTime=0;a.volume=0.8;void a.play();a.onended=()=>setPlaying(null);setPlaying(t.id);};
 const find=async(label:string,query:string)=>{setFinding(label);setNote(null);const problem=await onFind(query);setFinding(null);setNote(problem??`Added free “${label.toLowerCase()}” tracks — press ▶ to listen.`);};
 const drag=(item:BinItem)=>(e:React.DragEvent)=>{e.dataTransfer.setData(BIN_MIME,JSON.stringify(item));e.dataTransfer.setData('text/plain',item.name);e.dataTransfer.effectAllowed='copy';};
 const Item=({item,sub,thumb,disabled,extra}:{item:BinItem;sub?:string;thumb?:string|null;disabled?:boolean;extra?:React.ReactNode})=><li className={`bin-item${disabled?' bin-off':''}`} draggable={canEdit&&!disabled} onDragStart={drag(item)} title={disabled?'Still being prepared':`Drag onto the timeline${item.type==='video'?' (Video track)':item.type==='music'?' (Music track)':' (any layer)'}`}>
  {thumb!==undefined?<span className="bin-thumb">{thumb?<img src={thumb} alt="" loading="lazy"/>:<span aria-hidden>{item.type==='music'?'♪':'▶'}</span>}</span>:<span/>}
  <span className="bin-text"><strong>{item.name}</strong>{sub&&<small>{sub}</small>}</span>
  <span className="bin-btns">{extra}<button type="button" className="bin-add" disabled={!canEdit||disabled} onClick={()=>onAdd(item)} aria-label={`Add ${item.name} at the playhead`} title="Add at the playhead">+</button></span>
 </li>;
 return <section className="bin" aria-label="Media">
  <div className="bin-tabs" role="tablist">{([['videos','Videos'],...(photos?[['photos','Photos'] as const]:[]),['music','Music'],['text','Text'],['effects','Effects']] as const).map(([k,l])=><button key={k} role="tab" aria-selected={tab===k} onClick={()=>setTab(k)}>{l}</button>)}</div>
  {tab==='photos'&&photos?<div className="bin-list bin-photos">{photos}</div>:<ul className="bin-list">
   {tab==='videos'&&<>{videos.map(v=><Item key={v.id} item={{type:'video',assetId:v.id,durationUs:v.durationUs,name:v.name}} sub={timecode(v.durationUs).slice(0,5)} thumb={v.thumb} disabled={!v.ready}/>)}
    <li><label className="bin-upload">+ Import videos or photos<input className="visually-hidden" type="file" multiple accept=".mp4,.mkv,.mov,.webm,.png,.jpg,.jpeg,.webp,.bmp" onChange={e=>{onUpload([...(e.target.files??[])]);e.target.value='';}}/></label></li>
    <RetinaHint/></>}
   {tab==='music'&&<>
    {library?<><li className="bin-group">Music library — yours and free tracks</li><li className="bin-lib">{library}</li></>:<><li className="bin-group">Find music for this video</li>
    <li className="bin-moods">{MUSIC_MOODS.map(([label,q])=><button key={label} type="button" className="bin-chip" disabled={!!finding} onClick={()=>void find(label,q)}>{finding===label?'Searching…':label}</button>)}</li>
    {note&&<li className="bin-empty">{note}</li>}</>}
    <li className="bin-group">In this project</li>
    {music.length?music.map(m=><Item key={m.id} item={{type:'music',trackId:m.id,durationUs:m.durationUs,name:m.title}} sub={`${m.creator} · ${timecode(m.durationUs).slice(0,5)}`} thumb={null}
      extra={m.assetId?<button type="button" className="bin-add" onClick={()=>listen(m)} aria-label={playing===m.id?'Stop listening':`Listen to ${m.title}`} title={playing===m.id?'Stop':'Listen'}>{playing===m.id?'■':'▶'}</button>:null}/>)
     :<li className="bin-empty">No music yet — press a mood above to fetch free tracks.</li>}
   </>}
   {tab==='text'&&<li className="bin-lib"><TextComposer canEdit={canEdit} onAdd={onAdd}/></li>}
   {tab==='text'&&designs&&<><li className="bin-group">Text design — one click changes every caption</li><li className="bin-lib">{designs}</li></>}
   {tab==='text'&&TEXT_SAMPLES.map(g=>[<li key={g.group} className="bin-group">{g.group}</li>,...g.items.map(t=><Item key={`${g.group}-${t.name}`} item={{type:'effect',preset:t.preset,name:t.name,opts:{text:t.text}}} sub={`“${t.text}”`}/>)])}
   {tab==='effects'&&EFFECT_SAMPLES.map(g=>[<li key={g.group} className="bin-group">{g.group}</li>,...g.items.map(e=><Item key={`${g.group}-${e.name}`} item={{type:'effect',preset:e.preset,name:e.name,opts:e.opts}} sub="drop on a layer"/>)])}
  </ul>}
 </section>;
}

/** Told once, beside the upload — the sharpest films come from 2× screenshots (dismissed for good). */
function RetinaHint(){
 const key='avf.retinaHint.v1',[shown,setShown]=useState(()=>{try{return localStorage.getItem(key)!=='done';}catch{return true;}});
 if(!shown)return null;
 return <li className="bin-hint" role="note">For the sharpest films, upload screenshots at 2× (Retina) size. <button type="button" className="link" onClick={()=>{try{localStorage.setItem(key,'done');}catch{/* private mode */}setShown(false);}}>Got it</button></li>;
}
