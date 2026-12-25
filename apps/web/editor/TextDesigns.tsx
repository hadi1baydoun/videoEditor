/**
 * One-click text design for a finished draft: pick a sample and EVERY text of the video — the
 * opening title, step labels, captions and the end card — takes that one design, live in the preview; one undo step; no
 * Director call (no tokens). "Director's choice" goes back to the looks the Director picked scene by scene.
 */
export const TEXT_DESIGNS=[
 {id:null,key:'director',name:'Director’s choice',hint:'The looks the Director picked for each scene'},
 {id:'GLASS',key:'glass',name:'Glass panels',hint:'Frosted panels, calm and clean'},
 {id:'SUBTITLE',key:'subtitles',name:'Clean subtitles',hint:'Bold white text, no boxes'},
 {id:'KEYWORD',key:'keyword',name:'Keyword pop',hint:'A big key term with a short explanation'},
 {id:'NOTE',key:'notes',name:'Sticky notes',hint:'Light paper notes next to what is explained'},
 {id:'BOLD',key:'bold',name:'Bold accent',hint:'Solid accent blocks, energetic'},
 {id:'MINIMAL',key:'minimal',name:'Minimal',hint:'Text only, very light'},
 {id:'TECH',key:'tech',name:'Tech glow',hint:'Dark panels with a glowing edge'},
] as const;
const TEXT_OPS=['text.title','text.chapter','text.lower_third','text.cta'];

export function TextDesigns({effects,disabled,onPick}:{effects:{op:string;look?:string|null}[];disabled:boolean;onPick:(design:string|null)=>void}){
 const texts=effects.filter(e=>TEXT_OPS.includes(e.op)),looks=new Set(texts.map(e=>e.look==='LOWER_THIRD'?'GLASS':e.look??null)),current=looks.size===1?[...looks][0]:null;
 const active=TEXT_DESIGNS.find(d=>d.id!==null&&d.id===current)?.key??'director';
 if(!texts.length)return <p className="field-hint">This draft has no text yet.</p>;
 return <div className="ed-designs" role="radiogroup" aria-label="Text design">
  {TEXT_DESIGNS.map(d=><button key={d.key} type="button" role="radio" aria-checked={active===d.key} className={`ed-design${active===d.key?' is-on':''}`} disabled={disabled} title={d.hint} onClick={()=>onPick(d.id)}>
   <span className={`ed-design-sample ed-sample-${d.key}`} aria-hidden><i>Set the <b>pair</b> to test</i></span>
   <span className="ed-design-name">{d.name}</span>
  </button>)}
 </div>;
}
