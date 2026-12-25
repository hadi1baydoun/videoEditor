import {useEffect,useState} from 'react';
type Request=<T>(path:string,init?:RequestInit)=>Promise<T>;
interface Descriptor {id:string;label:string;keyEnv:string;supportsSpeed:boolean;supportsVoice:boolean;defaultModel:string|null;notes:string;keyPresent:boolean}
interface Settings {provider:string;model:string;voice:string;responseFormat:string;speed:number|null;options:Record<string,string|number|boolean>}
interface State {settings:Settings;providers:Descriptor[]}
interface SpeechModel {id:string;name:string|null;free:boolean|null;voices:string[]|null}
interface LocalVoices {installed:boolean;voices:Array<{id:string;name:string}>}
interface TestResult {audioId:string;audioSha256:string;durationUs:number;metadata:{provider:string;model:string;voice:string;characters:number;generationId:string|null}}
const MODEL_DEFAULT='model-default';

/** Narration voice: the owner picks ONE voice here — the free local Kokoro voice (2026-11-28) or an OpenRouter model and voice; every video narrates
 * with exactly it — the Director never chooses or changes the voice. The OpenRouter key can be replaced here too. */
export default function TtsSettings({request,onChanged,embedded=false}:{request:Request;onChanged:()=>void;embedded?:boolean}){
 const [local,setLocal]=useState<LocalVoices|null>(null),[state,setState]=useState<State|null>(null),[saved,setSaved]=useState<Settings|null>(null),[models,setModels]=useState<SpeechModel[]|null>(null),[busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[test,setTest]=useState<TestResult|null>(null),[text,setText]=useState('This is a short voice test from Algonney Video Factory.');
  const load=()=>request<State>('/api/tts').then(value=>{setState(value);setSaved(value.settings);}).catch(e=>setError(e instanceof Error?e.message:'Voice settings are unavailable.'));
 // The voice catalogue (models with their named voices); when it is unavailable, the provider's own model list (no voices).
 useEffect(()=>{void load();void request<LocalVoices>('/api/tts/local-voices').then(setLocal,()=>setLocal({installed:false,voices:[]}));const discovered=()=>request<Array<{id:string;name:string|null;audioOutput:boolean}>>('/api/tts/models?provider=openrouter').then(list=>setModels(list.filter(m=>m.audioOutput).map(m=>({id:m.id,name:m.name,free:null,voices:null})))).catch(()=>setModels([]));
  request<{models:SpeechModel[]}>('/api/tts/voices').then(r=>r.models.length?setModels(r.models):discovered()).catch(discovered);},[request]);// eslint-disable-line react-hooks/exhaustive-deps
 if(!state)return <section className="surface readiness-panel"><div className="section-heading"><h2>Narration voice</h2></div>{error&&<div className="error-banner" role="alert">{error}</div>||<p className="empty-inline">Loading voice settings…</p>}</section>;
 const settings=state.settings,descriptor=state.providers.find(provider=>provider.id===settings.provider);
 const patch=(next:Partial<Settings>)=>{setState({...state,settings:{...settings,...next}});setNotice('');setTest(null);};
 const model=models?.find(m=>m.id===settings.model)??null,voices=model?.voices??null;
 const dirty=!!saved&&JSON.stringify(saved)!==JSON.stringify(settings);
 const isLocal=settings.provider==='kokoro';
 const useLocal=()=>patch({provider:'kokoro',model:'kokoro-82m',voice:local?.voices.some(v=>v.id===settings.voice)?settings.voice:local?.voices.some(v=>v.id==='am_fenrir')?'am_fenrir':local?.voices[0]?.id??'am_fenrir',responseFormat:'wav'});
 const useOpenRouter=()=>{const first=models?.find(m=>m.free&&m.voices?.length)??models?.[0];patch({provider:'openrouter',model:first?.id??'fish-audio/s2.1-pro-free:free',voice:first?.voices?.[0]??MODEL_DEFAULT,responseFormat:'mp3'});};
 const chooseModel=(id:string)=>{const m=models?.find(x=>x.id===id);patch({provider:'openrouter',model:id,voice:m?.voices?.includes(settings.voice)?settings.voice:m?.voices?.[0]??MODEL_DEFAULT});};
 const save=async()=>{setBusy('save');setError('');try{await request('/api/tts/settings',{method:'POST',body:JSON.stringify(settings)});setSaved(settings);setNotice('Voice saved. Every new video narrates with this one voice.');onChanged();}catch(e){setError(e instanceof Error?e.message:'Could not save the voice.');}finally{setBusy('');}};
 const runTest=async()=>{setBusy('test');setError('');setNotice('');setTest(null);try{const result=await request<TestResult>('/api/tts/test',{method:'POST',body:JSON.stringify({text,settings})});setTest(result);}catch(e){setError(e instanceof Error?e.message:'Voice test failed.');}finally{setBusy('');}};
 const price=(m:SpeechModel)=>m.free===null?'price not listed':m.free?'free':'paid';
 return <section className="surface readiness-panel" aria-labelledby="tts-title">
  {!embedded&&<div className="section-heading"><div><h2 id="tts-title">One voice for every video</h2></div></div>}
  <p className="settings-note">The voice you pick here narrates every line of every new video. The Director writes the words only — it never picks or changes the voice. Videos already planned keep the voice they were planned with; ask for a new plan to hear a new voice.</p>
  <dl className="provider-facts voice-current"><div><dt>In use now</dt><dd><strong>{saved?.voice===MODEL_DEFAULT?'Model’s own voice':saved?.provider==='kokoro'?local?.voices.find(v=>v.id===saved.voice)?.name??saved.voice:saved?.voice}</strong> · {saved?.model}{saved?.provider==='kokoro'?' · free local voice':saved?.provider!=='openrouter'?` · ${saved?.provider}`:''}</dd></div></dl>
  {error&&<div className="error-banner" role="alert">{error}</div>}{notice&&<p role="status" className="field-hint">{notice}</p>}

  <div className="voice-source" role="radiogroup" aria-label="Where the voice comes from">
   <button type="button" role="radio" aria-checked={isLocal} className={`button ${isLocal?'button-primary':'button-secondary'}`} disabled={!local?.installed} onClick={useLocal}>Free local voice (Kokoro)</button>
   <button type="button" role="radio" aria-checked={!isLocal&&settings.provider==='openrouter'} className={`button ${!isLocal&&settings.provider==='openrouter'?'button-primary':'button-secondary'}`} onClick={useOpenRouter}>OpenRouter voices</button>
  </div>
  <p className="field-hint">{isLocal?'Kokoro runs on this computer: free, no limit per day, works offline, and the text never leaves this PC. It speaks English and a few other languages, but not Arabic.':local?.installed?'Tip: the free local voice (Kokoro) has no daily limit and needs no key.':'The free local voice (Kokoro) is not installed in tools\kokoro.'}</p>
  {isLocal?<div className="voice-grid">
   <label>Voice
    <select value={local?.voices.some(v=>v.id===settings.voice)?settings.voice:''} onChange={e=>patch({voice:e.target.value})}>
     {!local?.voices.some(v=>v.id===settings.voice)&&<option value="">— choose a voice —</option>}
     {local?.voices.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}
    </select>
   </label>
   <label>Speed<input type="number" min={0.5} max={2} step={0.05} value={settings.speed??1} onChange={e=>patch({speed:e.target.value===''?null:Number(e.target.value)})}/></label>
  </div>:<div className="voice-grid">
   <label>Voice model (OpenRouter)
    <select value={settings.provider==='openrouter'?settings.model:''} onChange={e=>chooseModel(e.target.value)} disabled={!models}>
     {!models&&<option value="">Loading models…</option>}
     {models&&!model&&settings.provider==='openrouter'&&<option value={settings.model}>{settings.model} (not listed now)</option>}
     {settings.provider!=='openrouter'&&<option value="">— choose an OpenRouter model —</option>}
     {models?.map(m=><option key={m.id} value={m.id}>{m.name??m.id} · {price(m)}{m.voices?.length?` · ${m.voices.length} voices`:' · no fixed voice'}</option>)}
    </select>
   </label>
   <label>Voice
    {voices?.length?<select value={voices.includes(settings.voice)?settings.voice:''} onChange={e=>patch({voice:e.target.value})}>
      {!voices.includes(settings.voice)&&<option value="">— choose a voice —</option>}
      {voices.map(v=><option key={v} value={v}>{v}</option>)}
     </select>
     :<input value={settings.voice} maxLength={200} onChange={e=>patch({voice:e.target.value.trim()||MODEL_DEFAULT})} placeholder="voice id"/>}
   </label>
   {descriptor?.supportsSpeed&&<label>Speed<input type="number" min={0.25} max={4} step={0.05} value={settings.speed??1} onChange={e=>patch({speed:e.target.value===''?null:Number(e.target.value)})}/></label>}
  </div>}
  {!isLocal&&model&&!voices?.length&&<p className="field-hint voice-warning">This model has no fixed named voices, so each narration line may come out in a different voice. For one steady voice, pick a model that lists voices.</p>}
  {!isLocal&&model&&model.free===false&&<p className="field-hint">This model is paid — OpenRouter charges your account per character spoken.</p>}

  <label>Test sentence<textarea value={text} maxLength={600} rows={2} onChange={e=>setText(e.target.value)}/></label>
  <div className="review-submit-row">
   <button className="button button-secondary" disabled={!!busy} onClick={()=>void runTest()}>{busy==='test'?'Testing…':'Listen to this voice'}</button>
   <button className="button button-primary" disabled={!!busy||!dirty||!settings.voice} onClick={()=>void save()}>{busy==='save'?'Saving…':'Use this voice'}</button>
  </div>
  {test&&<div><audio controls autoPlay preload="metadata" src={`/api/assets/${test.audioId}`} aria-label="Voice test"/><p className="field-hint">{(test.durationUs/1e6).toFixed(1)} s · {test.metadata.model} · {test.metadata.voice}</p></div>}

  {/* The voice providers' keys are added in Settings → AI & Models (one place for every key). */}

  <details className="settings-advanced"><summary>Advanced — other provider, manual model id, file format</summary>
   <div className="review-submit-row">
    <label>Provider<select value={settings.provider} onChange={e=>patch({provider:e.target.value,model:state.providers.find(p=>p.id===e.target.value)?.defaultModel??settings.model})}>{state.providers.map(provider=><option key={provider.id} value={provider.id}>{provider.label}{provider.keyPresent?'':' · not connected (add it under + Add a provider)'}</option>)}</select></label>
    <label>Model id<input value={settings.model} maxLength={200} onChange={e=>patch({model:e.target.value})}/></label>
    <label>Voice id<input value={settings.voice} maxLength={200} onChange={e=>patch({voice:e.target.value})}/></label>
    <label>Format<select value={settings.responseFormat} onChange={e=>patch({responseFormat:e.target.value})}>{['mp3','wav','opus','aac','flac','pcm'].map(format=><option key={format} value={format}>{format}</option>)}</select></label>
   </div>
  </details>
 </section>;
}
