import {spawn} from 'node:child_process';
import {existsSync,readdirSync} from 'node:fs';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AppError} from '../../core/contracts.js';
import {DEFAULT_LOCAL_VOICE,ttsRequestHash,type TTSProvider,type TTSProviderDescriptor,type TTSRequest,type TTSResult} from './types.js';

/**
 * Kokoro — free local voice. Kokoro-82M (Apache-2.0) runs offline on this PC's CPU through
 * tools/kokoro/speak.py: no key, no account, no daily limit, nothing leaves the computer. Voices are the *.bin style files
 * in tools/kokoro; the first letter of a voice id is its language (a = American English, b = British English, …).
 */
export const KOKORO_MODEL='kokoro-82m';
const MAX_CHARS=20000,TIMEOUT_MS=10*60_000;
const LANGS:Record<string,{lang:string;label:string}>={a:{lang:'en-us',label:'American English'},b:{lang:'en-gb',label:'British English'},e:{lang:'es',label:'Spanish'},f:{lang:'fr-fr',label:'French'},h:{lang:'hi',label:'Hindi'},i:{lang:'it',label:'Italian'},p:{lang:'pt-br',label:'Portuguese'},j:{lang:'ja',label:'Japanese'},z:{lang:'cmn',label:'Chinese'}};
export const kokoroRoot=(projectRoot:string)=>join(projectRoot,'tools','kokoro');
const python=(projectRoot:string)=>join(kokoroRoot(projectRoot),'venv','Scripts','python.exe');
/** Installed voices, e.g. am_michael → "Michael · American English · male". */
export function kokoroVoices(projectRoot:string):Array<{id:string;name:string}>{
  try{return readdirSync(kokoroRoot(projectRoot)).filter(f=>/^[a-z]{2}_[a-z0-9]+\.bin$/.test(f)).map(f=>f.slice(0,-4)).sort().map(id=>{const lang=LANGS[id[0]]?.label??'other language',sex=id[1]==='f'?'female':id[1]==='m'?'male':'';const name=id.slice(3).replace(/^\w/,c=>c.toUpperCase());return {id,name:`${name} · ${lang}${sex?` · ${sex}`:''}`};});}catch{return [];}
}
export const kokoroInstalled=(projectRoot:string)=>existsSync(python(projectRoot))&&existsSync(join(kokoroRoot(projectRoot),'model_quantized.onnx'))&&kokoroVoices(projectRoot).length>0;

export class KokoroTTSProvider implements TTSProvider {
  readonly descriptor:TTSProviderDescriptor={id:'kokoro',label:'Kokoro · free local voice',keyEnv:'',supportsSpeed:true,supportsVoice:true,defaultModel:KOKORO_MODEL,notes:'Runs on this computer: free, unlimited, offline. English and a few other languages (no Arabic).'};
  constructor(private readonly projectRoot:string=process.cwd()){}
  /** No key: "connected" means installed. */
  async apiKey(){return kokoroInstalled(this.projectRoot)?'local':null;}
  localReady(){return kokoroInstalled(this.projectRoot);}
  async listModels(){return [{id:KOKORO_MODEL,name:'Kokoro 82M (local)',audioOutput:true}];}
  async listVoices(){return kokoroVoices(this.projectRoot);}
  async synthesize(request:TTSRequest,signal?:AbortSignal):Promise<TTSResult>{
    if(!kokoroInstalled(this.projectRoot))throw new AppError('TTS_LOCAL_MISSING','The free local voice (Kokoro) is not installed in tools/kokoro.',409);
    const text=request.text.trim();if(!text)throw new AppError('TTS_TEXT_LIMIT','Speech text is empty.',409);
    if(text.length>MAX_CHARS)throw new AppError('TTS_TEXT_LIMIT','The narration segment is too long for one request; split it.',409);
    const voices=kokoroVoices(this.projectRoot),voice=voices.some(v=>v.id===request.voice)?request.voice:voices.some(v=>v.id===DEFAULT_LOCAL_VOICE)?DEFAULT_LOCAL_VOICE:voices[0]!.id;
    const work=await mkdtemp(join(tmpdir(),'kokoro-')),input=join(work,'text.txt'),out=join(work,'speech.wav');
    try{
      await writeFile(input,text,'utf8');
      const args=['-I',join(kokoroRoot(this.projectRoot),'speak.py'),'--text-file',input,'--out',out,'--voice',voice,'--speed',String(request.speed??1),'--lang',LANGS[voice[0]!]?.lang??'en-us'];
      const {code,stdout,stderr}=await new Promise<{code:number|null;stdout:string;stderr:string}>((done,fail)=>{
        const child=spawn(python(this.projectRoot),args,{windowsHide:true,cwd:kokoroRoot(this.projectRoot)});let o='',e='';
        const timer=setTimeout(()=>child.kill(),TIMEOUT_MS);const abort=()=>child.kill();signal?.addEventListener('abort',abort,{once:true});
        child.stdout.on('data',c=>{o+=c;});child.stderr.on('data',c=>{e=(e+c).slice(-4000);});child.on('error',fail);
        child.on('close',c=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);done({code:c,stdout:o,stderr:e});});
      });
      if(signal?.aborted)throw new AppError('CANCELLED','Speech cancelled.');
      const last=stdout.trim().split(/\r?\n/).at(-1)??'';let info:{ok?:boolean;error?:string}={};try{info=JSON.parse(last);}catch{/* reported below */}
      if(code!==0||!info.ok)throw new AppError('TTS_PROVIDER_FAILED',`The local voice failed: ${info.error??(stderr.trim().split(/\r?\n/).at(-1)||`exit ${code}`)}`.slice(0,400),502);
      const audio=await readFile(out);if(audio.length<100)throw new AppError('TTS_AUDIO_INVALID','The local voice produced no audio.',502);
      return {audio,contentType:'audio/wav',metadata:{provider:'kokoro',model:KOKORO_MODEL,voice,responseFormat:'wav',speed:request.speed,generationId:null,characters:text.length,generatedAt:new Date().toISOString(),requestHash:ttsRequestHash(request)}};
    }finally{await rm(work,{recursive:true,force:true}).catch(()=>{});}
  }
}
