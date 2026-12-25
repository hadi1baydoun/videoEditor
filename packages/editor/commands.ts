/**
 * Instant editing instructions (ADR-031 phase 3): exact, simple requests are understood on this computer without any
 * provider call. Anything this parser does not recognise goes to the Director instead. English and basic Arabic.
 * Times: "1:05", "1:05.5", "65s", "65 seconds", "65" (seconds), Arabic-Indic digits allowed.
 */
export type EffectPresetKey='zoom-in'|'highlight'|'spotlight'|'callout'|'title'|'chapter'|'lower'|'cta'|'arrow'|'click'|'blur'|'ring'|'underline'|'brackets'|'pulse'|'sfx-click'|'sfx-whoosh'|'sfx-swoosh'|'sfx-pop'|'sfx-ding'|'sfx-rise'|'sfx-typing';
/** An effect may come with its adjustable settings (tune), a sound effect's loudness and an arrow's direction. */
export interface EffectOpts {tune?:Record<string,unknown>;gainDb?:number;direction?:string;scale?:number}
export type EditCommand=
 |{kind:'remove';fromUs:number;toUs:number}
 |{kind:'split';atUs:number}
 |{kind:'speed';rate:number;fromUs:number|null;toUs:number|null}
 |{kind:'effect';preset:EffectPresetKey;atUs:number|null;durationUs:number|null;text:string|null;opts?:EffectOpts}
 |{kind:'seek';atUs:number}
 |{kind:'deleteSelection'};

const TIME=String.raw`(\d{1,2}:\d{2}(?:\.\d+)?|\d+(?:\.\d+)?\s*(?:seconds?|secs|sec|s|ثانية|ثواني|ث)?)`;
const RANGE=new RegExp(String.raw`(?:from|between|of|من|بين)?\s*${TIME}\s*(?:to|until|till|and|-|–|—|إلى|الى|لـ|حتى|و)\s*${TIME}`,'i');
const AT=new RegExp(String.raw`(?:at|@|في|عند|على)\s*${TIME}`,'i');
const FOR=new RegExp(String.raw`(?:for|لمدة|مدة)\s*${TIME}`,'i');
const RATE=/(\d+(?:\.\d+)?)\s*(?:x|×|times|مرة|مرات)/i;
/** Words that only say what to do or when; anything else left over names something on screen. */
const FILLER=new Set(['add','put','make','please','zoom','zooms','in','into','out','highlight','spotlight','callout','arrow','here','now','this','that','there','the','a','an','at','for','from','to','until','and','of','on','it','part','moment','second','seconds','sec','secs','s','x','with','strong','strongly','bit','little','more','slowly','smoothly','tkbyr','تكبير','كبر','زوم','قرب','ظلل','حدد','تمييز','ميز','تركيز','سلط','إشارة','اشارة','عند','في','لمدة','مدة','هنا','هذا','هذه','من','إلى','الى','و','ثانية','ثواني','ث','أضف','اضف']);
function namesTarget(text:string){return text.replace(QUOTED,' ').replace(new RegExp(TIME,'gi'),' ').toLowerCase().split(/[^\p{L}]+/u).some(w=>w.length>=3&&!FILLER.has(w));}
const GOTO=new RegExp(String.raw`(?:go to|jump to|seek to|seek|اذهب إلى|اذهب الى|انتقل إلى|انتقل الى|روح)\s*${TIME}`,'i');
const QUOTED=/["“”«»']([^"“”«»']{1,180})["“”«»']/;

/** Converts Arabic-Indic digits and the Arabic decimal separator. */
const westernDigits=(s:string)=>s.replace(/[٠-٩]/g,d=>String(d.charCodeAt(0)-0x660)).replace(/[۰-۹]/g,d=>String(d.charCodeAt(0)-0x6f0)).replace(/٫/g,'.');
export function parseTimeUs(raw:string):number|null{
 const t=westernDigits(raw).trim().replace(/\s*(s|sec|secs|seconds?|ثانية|ثواني|ث)$/i,'');
 const m=/^(\d{1,2}):(\d{2})(?:\.(\d+))?$/.exec(t);if(m)return Math.round((Number(m[1])*60+Number(m[2])+Number(`0.${m[3]??0}`))*1e6);
 const n=Number(t);return Number.isFinite(n)&&n>=0?Math.round(n*1e6):null;
}

export function parseCommand(input:string):EditCommand|null{
 const text=westernDigits(input).trim(),lower=text.toLowerCase();if(!text)return null;
 const range=RANGE.exec(text),at=AT.exec(text),forTime=FOR.exec(text),quoted=QUOTED.exec(text)?.[1]?.trim()??null;
 const from=range?parseTimeUs(range[1]):null,to=range?parseTimeUs(range[2]):null,atUs=at?parseTimeUs(at[1]):null,dur=forTime?parseTimeUs(forTime[1]):null;
 const has=(...words:string[])=>words.some(w=>new RegExp(`(^|[^\\p{L}])${w}`,'iu').test(lower));
 // Speed before cut, so "speed up from 1:00 to 1:20" is not read as a cut.
 if(has('speed','faster','slow','fast','سرع','أسرع','ابطئ','أبطئ','بطيء')){
  const r=RATE.exec(text.replace(RANGE,' ').replace(AT,' '));let rate=r?Number(r[1]):has('slow','ابطئ','أبطئ','بطيء')?0.5:2;if(has('slow','ابطئ','أبطئ','بطيء')&&rate>1)rate=1/rate;
  if(!(rate>=0.25&&rate<=4))return null;return {kind:'speed',rate,fromUs:from,toUs:to};
 }
 if(has('cut','delete','remove','trim','drop','قص','احذف','حذف','شيل','امسح')){
  if(from!=null&&to!=null&&to>from)return {kind:'remove',fromUs:from,toUs:to};
  if(atUs!=null&&has('split','cut','قص'))return {kind:'split',atUs};
  if(has('this','selected','هذا','هذه','المحدد'))return {kind:'deleteSelection'};
  return null;
 }
 if(has('split','قسم','اقسم')&&atUs!=null)return {kind:'split',atUs};
 const effect=(preset:EffectPresetKey)=>({kind:'effect' as const,preset,atUs:atUs??from,durationUs:dur??(from!=null&&to!=null&&to>from?to-from:null),text:quoted});
 // A named target ("on the Run button") needs eyes on the picture: the Director handles it.
 const visual=(preset:EffectPresetKey)=>namesTarget(text)?null:effect(preset);
 if(has('zoom','تكبير','كبر','زوم','قرب'))return visual('zoom-in');
 if(has('spotlight','تركيز','سلط'))return visual('spotlight');
 if(has('highlight','ظلل','حدد','تمييز','ميز'))return visual('highlight');
 if(has('callout','arrow','label this','إشارة','اشارة'))return visual('callout');
 if(has('end card','ending','outro','خاتمة','نهاية'))return effect('cta');
 if(has('step','chapter','خطوة','مرحلة'))return effect('chapter');
 if(has('caption','subtitle','lower third','تعليق','نص سفلي'))return effect('lower');
 if(has('title','heading','عنوان'))return effect('title');
 const go=GOTO.exec(text),goUs=go?parseTimeUs(go[1]):null;if(goUs!=null)return {kind:'seek',atUs:goUs};
 return null;
}

const clock=(us:number)=>{const s=us/1e6,m=Math.floor(s/60),r=s-m*60;return `${m}:${r<10?'0':''}${r.toFixed(r%1?1:0)}`;};
const NAMES:Record<EffectPresetKey,string>={'zoom-in':'Zoom in','highlight':'Highlight','spotlight':'Spotlight','callout':'Callout','title':'Title','chapter':'Step label','lower':'Caption','cta':'End card','arrow':'Arrow','click':'Click ring','blur':'Background blur','ring':'Ring highlight','underline':'Underline','brackets':'Corner brackets','pulse':'Pulsing box','sfx-click':'Click sound','sfx-whoosh':'Whoosh','sfx-swoosh':'Swoosh down','sfx-pop':'Pop sound','sfx-ding':'Ding','sfx-rise':'Rise sound','sfx-typing':'Typing sound'};
export function describeCommand(c:EditCommand,playheadUs:number):string{
 switch(c.kind){
  case 'remove':return `Remove ${clock(c.fromUs)}–${clock(c.toUs)} (${((c.toUs-c.fromUs)/1e6).toFixed(1)} s) and close the gap`;
  case 'split':return `Cut the clip at ${clock(c.atUs)}`;
  case 'speed':return `Play ${c.fromUs!=null&&c.toUs!=null?`${clock(c.fromUs)}–${clock(c.toUs)}`:'the selected clip'} at ${c.rate}×`;
  case 'effect':return `Add ${NAMES[c.preset]}${c.text?` “${c.text}”`:''} at ${clock(c.atUs??playheadUs)}${c.durationUs?` for ${(c.durationUs/1e6).toFixed(1)} s`:''}`;
  case 'seek':return `Go to ${clock(c.atUs)}`;
  case 'deleteSelection':return 'Delete the selected clip or effect';
 }
}
