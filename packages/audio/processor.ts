import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {access,lstat,mkdir,open,realpath,rename,stat,statfs} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {AudioError} from './captions.js';

const Identifier=z.string().min(1).max(160).regex(/^[A-Za-z0-9_.:-]+$/),Hash=z.string().regex(/^[a-f0-9]{64}$/);
export const AudioAssetSchema=z.object({
  id:Identifier,sha256:Hash,role:z.enum(['NARRATION','MUSIC','MIX']),
  authorization:z.discriminatedUnion('kind',[
    z.object({kind:z.literal('TEST_FIXTURE')}).strict(),
    z.object({kind:z.literal('APPROVED_LOCAL_AUDIO'),approvalId:Identifier,rightsId:Identifier}).strict(),
  ]),
}).strict();
export type AudioAsset=z.infer<typeof AudioAssetSchema>;
/** Default true peak −2 dBTP: the render's AAC encode adds about 0.7 dB of inter-sample peak, so a −1.2 dBTP mix measured −0.54 dBTP in the final file and failed the −1 dBTP check. */
export const NormalizeOptionsSchema=z.object({integratedLufs:z.number().min(-24).max(-12).default(-16),truePeakDbtp:z.number().min(-3).max(-1).default(-2),loudnessRangeLu:z.number().min(1).max(20).default(7)}).strict();
export const FadeOptionsSchema=z.object({fadeInUs:z.number().int().min(0).max(5_000_000).default(150_000),fadeOutUs:z.number().int().min(0).max(5_000_000).default(500_000)}).strict();
export const MixOptionsSchema=z.object({
  musicBelowNarrationDb:z.number().min(12).max(20).default(16),
  musicFadeInUs:z.number().int().min(0).max(5_000_000).default(300_000),musicFadeOutUs:z.number().int().min(0).max(5_000_000).default(800_000),
  duck:z.boolean().default(true),
}).strict();
export interface AudioExecutables {ffmpeg:string;ffprobe:string;version:string}
export interface AudioCommand {tool:'ffmpeg'|'ffprobe';operation:string;arguments:string[];startedAt:string;durationMs:number;exitCode:0;argumentSha256:string}
export interface AudioAnalysis {
  schemaVersion:'1.0';sourceSha256:string;measuredAt:string;durationUs:number;sampleRate:number;channels:number;codec:string;
  measurementLayout:'48_KHZ_STEREO';integratedLufs:number|null;truePeakDbtp:number|null;samplePeakDbfs:number|null;loudnessRangeLu:number|null;
  silenceOrUnmeasurable:boolean;loudnessScope:'SHORT_CLIP_LIMITED'|'INTEGRATED_MEASUREMENT';listeningStatus:'PENDING';commands:AudioCommand[];
}
export interface AudioOutput {
  schemaVersion:'1.0';id:string;operation:'NORMALIZE'|'FADE'|'MIX';createdAt:string;evidenceClass:'TEST_FIXTURE'|'APPROVED_LOCAL_AUDIO';
  sourceHashes:string[];approvalIds:string[];outputPath:string;sha256:string;size:number;analysis:AudioAnalysis;commands:AudioCommand[];
  normalizationMode?:'linear'|'dynamic';musicGainDb?:number;ducking?:boolean;listeningStatus:'PENDING';
}
export const AUDIO_FILTERS=['aformat','aresample','loudnorm','astats','volume','afade','asplit','sidechaincompress','amix','atrim','apad','asetpts'] as const;
const Format=['-protocol_whitelist','file,pipe','-format_whitelist','wav,flac,mp3,ogg'];
const Canonical='aformat=sample_rates=48000:channel_layouts=stereo';
const seconds=(us:number)=>(us/1e6).toFixed(6);
function fail(code:string,message:string):never{throw new AudioError(code,message);}
function strict<T>(schema:z.ZodType<T>,value:unknown):T{const result=schema.safeParse(value);if(!result.success)fail('AUDIO_SCHEMA_INVALID',result.error.issues.map(i=>`${i.path.join('.')}: ${i.message}`).join('; '));return result.data;}
const inside=(root:string,target:string)=>{const rel=path.relative(root,target);return rel!==''&&rel!=='..'&&!rel.startsWith(`..${path.sep}`)&&!path.isAbsolute(rel)&&!rel.includes(':');};
export async function audioSha256(file:string){const digest=createHash('sha256');for await(const chunk of createReadStream(file))digest.update(chunk);return digest.digest('hex');}
async function safeDirectory(root:string,parts:string[]){let current=root;for(const part of parts){const next=path.join(current,part);try{if((await lstat(next)).isSymbolicLink())fail('AUDIO_UNSAFE_PATH','Audio directories cannot be links.');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}await mkdir(next).catch(e=>{if(e.code!=='EEXIST')throw e;});current=await realpath(next);if(!inside(root,current))fail('AUDIO_UNSAFE_PATH','Audio directory escaped the managed root.');}return current;}
async function signature(file:string){const handle=await open(file,'r');try{const bytes=Buffer.alloc(16);const {bytesRead}=await handle.read(bytes,0,16,0);const wav=bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WAVE';const flac=bytes.toString('ascii',0,4)==='fLaC';const ogg=bytes.toString('ascii',0,4)==='OggS';const mp3=bytes.toString('ascii',0,3)==='ID3'||(bytes[0]===255&&(bytes[1]&224)===224);if(bytesRead<12||(!wav&&!flac&&!ogg&&!mp3))fail('AUDIO_FORMAT_UNSUPPORTED','Only managed WAV, FLAC, MP3 or Ogg audio is accepted; playlists and external references are blocked.');}finally{await handle.close();}}
const numeric=(value:unknown):number|null=>{if(typeof value!=='string'&&typeof value!=='number')return null;const n=Number(value);return Number.isFinite(n)?n:null;};
export function parseLoudness(stderr:string){
  const records=[...stderr.matchAll(/\{[^{}]*"input_i"[^{}]*\}/gu)];if(records.length!==1)fail('AUDIO_MEASUREMENT_MISSING','FFmpeg did not return exactly one loudness measurement.');
  let json:Record<string,unknown>;try{json=JSON.parse(records[0][0]);}catch{fail('AUDIO_MEASUREMENT_MISSING','Malformed loudness measurement.');}
  for(const key of ['input_i','input_tp','input_lra','input_thresh','target_offset'])if(!(key in json!))fail('AUDIO_MEASUREMENT_MISSING','Incomplete loudness measurement.');
  const integratedLufs=numeric(json!.input_i),truePeakDbtp=numeric(json!.input_tp),loudnessRangeLu=numeric(json!.input_lra),threshold=numeric(json!.input_thresh),offset=numeric(json!.target_offset);
  const peaks=[...stderr.matchAll(/Peak level dB:\s*(-?inf|[-+]?\d+(?:\.\d+)?)/giu)];
  return {integratedLufs,truePeakDbtp,loudnessRangeLu,threshold,offset,samplePeakDbfs:peaks.length?numeric(peaks.at(-1)![1]):null,normalizationMode:json!.normalization_type==='linear'?'linear' as const:'dynamic' as const};
}

/** Backend-only boundary. Asset approval/rights IDs must come from persisted records, never client JSON. */
export class LocalAudioProcessor {
  private constructor(readonly managedRoot:string,private exes:AudioExecutables,private timeoutMs:number,private onDirectory?:(folder:string)=>Promise<void>|void){}
  static async create(managedRoot:string,options:{executables?:AudioExecutables;timeoutMs?:number;onDirectory?:(folder:string)=>Promise<void>|void}={}){
    const exes=options.executables??await (await import('../core/media.js')).tools();
    for(const name of ['ffmpeg','ffprobe'] as const){if(!path.isAbsolute(exes[name]))fail('AUDIO_TOOL_UNAVAILABLE','Native media executable must use an absolute path.');await access(exes[name]);}
    const timeoutMs=options.timeoutMs??120_000;if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1000||timeoutMs>300_000)fail('AUDIO_SCHEMA_INVALID','Audio timeout must be 1–300 seconds.');
    const processor=new LocalAudioProcessor(await realpath(managedRoot),exes,timeoutMs,options.onDirectory);await processor.capabilities();return processor;
  }
  private run(tool:'ffmpeg'|'ffprobe',args:string[],operation:string,signal?:AbortSignal):Promise<{stdout:string;stderr:string;command:AudioCommand}>{
    return new Promise((resolve,reject)=>{
      if(signal?.aborted){reject(new AudioError('CANCELLED','Audio operation cancelled.'));return;}
      const env:NodeJS.ProcessEnv={};for(const key of ['SystemRoot','WINDIR','PATH','TEMP','TMP'])if(process.env[key])env[key]=process.env[key];
      const startedAt=new Date().toISOString(),start=Date.now();const child=spawn(this.exes[tool],args,{shell:false,windowsHide:true,env,cwd:this.managedRoot,stdio:['ignore','pipe','pipe']});let stdout='',stderr='',error:Error|null=null,settled=false;
      const stop=(e:Error)=>{error??=e;child.kill();};const timer=setTimeout(()=>stop(new AudioError('AUDIO_TIMEOUT','Audio child exceeded its bounded run time.')),this.timeoutMs);const abort=()=>stop(new AudioError('CANCELLED','Audio operation cancelled.'));signal?.addEventListener('abort',abort,{once:true});
      const finish=(failure:Error|null,code:number|null)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);if(failure)reject(failure);else if(code!==0)reject(new AudioError('AUDIO_PROCESS_FAILED',`Native ${tool} failed during ${operation} (exit ${code}).`));else resolve({stdout,stderr,command:{tool,operation,arguments:args.map(arg=>arg.replaceAll(this.managedRoot,'<MANAGED_ROOT>')),startedAt,durationMs:Date.now()-start,exitCode:0,argumentSha256:createHash('sha256').update(JSON.stringify(args)).digest('hex')}});};
      child.stdout.on('data',chunk=>{stdout+=chunk.toString();if(stdout.length>4_000_000)stop(new AudioError('AUDIO_OUTPUT_LIMIT','Native output exceeded 4 MB.'));});child.stderr.on('data',chunk=>{stderr+=chunk.toString();if(stderr.length>4_000_000)stop(new AudioError('AUDIO_OUTPUT_LIMIT','Native diagnostics exceeded 4 MB.'));});child.on('error',e=>finish(e,null));child.on('close',code=>finish(error,code));
    });
  }
  async capabilities(signal?:AbortSignal){const r=await this.run('ffmpeg',['-hide_banner','-filters'],'CAPABILITIES',signal);const names=new Set(r.stdout.split(/\r?\n/u).map(line=>/^\s*[TSC\.]{2,3}\s+(\w+)\s/u.exec(line)?.[1]).filter(Boolean));const missing=AUDIO_FILTERS.filter(name=>!names.has(name));if(missing.length)fail('AUDIO_CAPABILITY_MISSING',`Configured FFmpeg lacks required audio filters: ${missing.join(', ')}.`);return {status:'READY' as const,version:this.exes.version,filters:[...AUDIO_FILTERS],command:r.command};}
  private async localSource(value:unknown){const asset=strict(z.object({id:Identifier,sha256:Hash}).strict(),value),assets=await realpath(path.join(this.managedRoot,'assets'));if(!inside(this.managedRoot,assets))fail('AUDIO_UNSAFE_PATH','Asset root escaped the managed directory.');const requested=path.join(assets,asset.sha256.slice(0,2),asset.sha256),file=await realpath(requested);if(!inside(assets,file)||file!==requested)fail('AUDIO_UNSAFE_PATH','Audio asset path cannot escape or link outside its content-addressed location.');const info=await stat(file);if(!info.isFile()||info.size>512*1024*1024)fail('AUDIO_RESOURCE_LIMIT','Audio requires a regular managed file no larger than 512 MB.');if(await audioSha256(file)!==asset.sha256)fail('AUDIO_HASH_MISMATCH','Audio asset failed its SHA-256 integrity check.');await signature(file);return {asset,file};}
  private async source(value:unknown){const asset=strict(AudioAssetSchema,value);const local=await this.localSource({id:asset.id,sha256:asset.sha256});return {...local,asset};}
  private async unchanged(sources:{asset:AudioAsset;file:string}[]){for(const source of sources)if(await audioSha256(source.file)!==source.asset.sha256)fail('AUDIO_HASH_MISMATCH','An original audio asset changed while processing.');}
  private async probe(file:string,signal?:AbortSignal){const r=await this.run('ffprobe',['-v','error',...Format,'-show_entries','stream=codec_type,codec_name,sample_rate,channels,duration:format=duration','-of','json',file],'PROBE',signal);let p:any;try{p=JSON.parse(r.stdout);}catch{fail('AUDIO_PROBE_INVALID','Audio probe returned malformed data.');}const streams=p.streams??[],s=streams[0],duration=Number(p.format?.duration??s?.duration),sampleRate=Number(s?.sample_rate);if(streams.length!==1||s.codec_type!=='audio'||!Number.isFinite(duration)||duration<=0||duration>1800||!Number.isSafeInteger(sampleRate)||sampleRate<8000||sampleRate>192000||![1,2].includes(s.channels))fail('AUDIO_PROBE_INVALID','Expected one bounded mono/stereo audio stream, duration ≤30 minutes.');return {durationUs:Math.round(duration*1e6),sampleRate,channels:s.channels as number,codec:String(s.codec_name),command:r.command};}
  private async measurement(file:string,sourceSha256:string,target:z.infer<typeof NormalizeOptionsSchema>,signal?:AbortSignal){
    const info=await this.probe(file,signal);const filters=`${Canonical},astats=metadata=0:reset=0:measure_perchannel=none:measure_overall=Peak_level,loudnorm=I=${target.integratedLufs}:TP=${target.truePeakDbtp}:LRA=${target.loudnessRangeLu}:print_format=json`;
    const r=await this.run('ffmpeg',['-nostdin','-hide_banner','-loglevel','info','-threads','2',...Format,'-i',file,'-map','0:a:0','-vn','-sn','-dn','-filter_threads','2','-af',filters,'-t','1800','-f','null','-'],'MEASURE',signal),raw=parseLoudness(r.stderr);
    if(raw.samplePeakDbfs===null&&raw.integratedLufs!==null)fail('AUDIO_MEASUREMENT_MISSING','Sample peak measurement is missing.');
    const analysis:AudioAnalysis={schemaVersion:'1.0',sourceSha256,measuredAt:new Date().toISOString(),durationUs:info.durationUs,sampleRate:info.sampleRate,channels:info.channels,codec:info.codec,measurementLayout:'48_KHZ_STEREO',integratedLufs:raw.integratedLufs,truePeakDbtp:raw.truePeakDbtp,samplePeakDbfs:raw.samplePeakDbfs,loudnessRangeLu:raw.loudnessRangeLu,silenceOrUnmeasurable:raw.integratedLufs===null||raw.truePeakDbtp===null,loudnessScope:info.durationUs<10_000_000?'SHORT_CLIP_LIMITED':'INTEGRATED_MEASUREMENT',listeningStatus:'PENDING',commands:[info.command,r.command]};return {analysis,raw};
  }
  async analyze(value:AudioAsset,signal?:AbortSignal):Promise<AudioAnalysis>{const source=await this.source(value),m=await this.measurement(source.file,source.asset.sha256,NormalizeOptionsSchema.parse({}),signal);await this.unchanged([source]);return m.analysis;}
  /** Local inspection only: this grants no right to normalize, mix, export or reuse the asset. */
  async analyzeLocal(value:{id:string;sha256:string},signal?:AbortSignal):Promise<AudioAnalysis>{const source=await this.localSource(value),m=await this.measurement(source.file,source.asset.sha256,NormalizeOptionsSchema.parse({}),signal);if(await audioSha256(source.file)!==source.asset.sha256)fail('AUDIO_HASH_MISMATCH','Audio changed during local inspection.');return m.analysis;}
  private async workspace(durationUs:number){const free=await statfs(this.managedRoot);if(free.bavail*free.bsize<512*1024*1024+durationUs/1e6*48000*2*3*3)fail('AUDIO_DISK_LOW','Audio work requires output space plus 512 MB reserve.');const folder=await safeDirectory(this.managedRoot,['cache','audio',randomUUID()]);await this.onDirectory?.(folder);return folder;}
  private outputArgs(file:string){return ['-map_metadata','-1','-t','1800','-ar','48000','-ac','2','-c:a','pcm_s24le','-f','wav','-n',file];}
  private async finish(operation:AudioOutput['operation'],sources:{asset:AudioAsset;file:string}[],partial:string,commands:AudioCommand[],signal?:AbortSignal):Promise<AudioOutput>{
    await this.unchanged(sources);const sha256=await audioSha256(partial),analysis=(await this.measurement(partial,sha256,NormalizeOptionsSchema.parse({}),signal)).analysis;
    if(analysis.sampleRate!==48000||analysis.channels!==2)fail('AUDIO_QA_FAILED','Output must be measured 48 kHz stereo.');
    const outputPath=path.join(path.dirname(partial),'output.wav');await rename(partial,outputPath);const approvals=sources.flatMap(s=>s.asset.authorization.kind==='APPROVED_LOCAL_AUDIO'?[s.asset.authorization.approvalId]:[]);
    return {schemaVersion:'1.0',id:randomUUID(),createdAt:new Date().toISOString(),operation,evidenceClass:sources[0].asset.authorization.kind,sourceHashes:sources.map(s=>s.asset.sha256),approvalIds:[...new Set(approvals)],outputPath,sha256,size:(await stat(outputPath)).size,analysis,commands:[...commands,...analysis.commands],listeningStatus:'PENDING'};
  }
  async normalize(value:AudioAsset,options:z.input<typeof NormalizeOptionsSchema>={},signal?:AbortSignal):Promise<AudioOutput>{
    const target=strict(NormalizeOptionsSchema,options),source=await this.source(value),{analysis,raw}=await this.measurement(source.file,source.asset.sha256,target,signal);
    if(analysis.silenceOrUnmeasurable||raw.threshold===null||raw.offset===null)fail('AUDIO_UNMEASURABLE','Silent/unmeasurable audio cannot be normalized to a fabricated loudness.');
    const measured=`measured_I=${raw.integratedLufs}:measured_TP=${raw.truePeakDbtp}:measured_LRA=${raw.loudnessRangeLu}:measured_thresh=${raw.threshold}:offset=${raw.offset}`;
    const within=(a:AudioAnalysis)=>Math.abs(a.durationUs-analysis.durationUs)<=1_000&&a.integratedLufs!==null&&Math.abs(a.integratedLufs-target.integratedLufs)<=1&&a.truePeakDbtp!==null&&a.truePeakDbtp<=Math.min(-1,target.truePeakDbtp+0.05);
    // 1. Linear (transparent) loudnorm. Very quiet or very peaky tracks cannot reach the target linearly without crossing the
    //    true-peak ceiling (it missed by more than 1 LU, so every retry failed the same way); then 2. dynamic loudnorm, and
    //    3. exact gain into a true-peak limiter. Every result is measured against the same tolerance — nothing out of spec passes.
    const gainDb=target.integratedLufs-(raw.integratedLufs as number);
    const attempt=async(step:string,mode:'loudnorm'|'limiter')=>{
     const folder=await this.workspace(analysis.durationUs),partial=path.join(folder,'output.partial.wav');
     const r=await this.run('ffmpeg',['-nostdin','-hide_banner','-loglevel','info','-threads','2',...Format,'-i',source.file,'-map','0:a:0','-vn','-filter_threads','2','-af',`${Canonical},${step}`,...this.outputArgs(partial)],'NORMALIZE',signal);
     const result=await this.finish('NORMALIZE',[source],partial,[...analysis.commands,r.command],signal);result.normalizationMode=mode==='loudnorm'?parseLoudness(r.stderr).normalizationMode:'dynamic';return result;
    };
    let last:AudioOutput|null=null;
    for(const step of [`loudnorm=I=${target.integratedLufs}:TP=${target.truePeakDbtp}:LRA=${target.loudnessRangeLu}:${measured}:linear=true:print_format=json`,
     `loudnorm=I=${target.integratedLufs}:TP=${target.truePeakDbtp}:LRA=${Math.max(target.loudnessRangeLu,11)}:${measured}:linear=false:print_format=json`]){
     const result=await attempt(step,'loudnorm');if(within(result.analysis))return result;last=result;}
    // Closed loop: exact gain into a true-peak limiter at 4× sample rate (inter-sample peaks are caught), then measure and add
    // whatever loudness is still missing, until the result is inside the tolerance (limiting lowers loudness a little each time).
    let gain=gainDb,limitDb=Math.min(-1,target.truePeakDbtp)-0.4;
    for(let round=0;round<5;round++){
     const result=await attempt(`aresample=192000,volume=${gain.toFixed(2)}dB,alimiter=limit=${Math.pow(10,limitDb/20).toFixed(4)}:attack=2:release=60:level=disabled,aresample=48000`,'limiter');
     if(within(result.analysis))return result;last=result;
     if(result.analysis.integratedLufs!==null)gain+=Math.max(-6,Math.min(6,target.integratedLufs-result.analysis.integratedLufs));
     if(result.analysis.truePeakDbtp!==null&&result.analysis.truePeakDbtp>Math.min(-1,target.truePeakDbtp+0.05))limitDb-=0.4;
    }
    fail('AUDIO_QA_FAILED',`Measured normalized output stays outside the 1 LU tolerance/true-peak ceiling after linear, dynamic and limited normalization (${last?.analysis.integratedLufs ?? '?'} LUFS); choose another track.`);
  }
  async fade(value:AudioAsset,options:z.input<typeof FadeOptionsSchema>={},signal?:AbortSignal):Promise<AudioOutput>{
    const f=strict(FadeOptionsSchema,options),source=await this.source(value),info=await this.probe(source.file,signal);if(f.fadeInUs+f.fadeOutUs>info.durationUs)fail('AUDIO_FADE_BOUNDS','Fades cannot overlap or exceed audio duration.');
    const folder=await this.workspace(info.durationUs),partial=path.join(folder,'output.partial.wav'),filters=[Canonical];if(f.fadeInUs)filters.push(`afade=t=in:st=0:d=${seconds(f.fadeInUs)}:curve=hsin`);if(f.fadeOutUs)filters.push(`afade=t=out:st=${seconds(info.durationUs-f.fadeOutUs)}:d=${seconds(f.fadeOutUs)}:curve=hsin`);
    const r=await this.run('ffmpeg',['-nostdin','-hide_banner','-loglevel','error','-threads','2',...Format,'-i',source.file,'-map','0:a:0','-vn','-filter_threads','2','-af',filters.join(','),...this.outputArgs(partial)],'FADE',signal);const result=await this.finish('FADE',[source],partial,[info.command,r.command],signal);if(Math.abs(result.analysis.durationUs-info.durationUs)>1_000)fail('AUDIO_QA_FAILED','Faded output duration differs from the input.');return result;
  }
  async mix(narrationValue:AudioAsset,musicValue:AudioAsset,options:z.input<typeof MixOptionsSchema>={},signal?:AbortSignal):Promise<AudioOutput>{
    const optionsValue=strict(MixOptionsSchema,options),narration=await this.source(narrationValue),music=await this.source(musicValue);
    if(narration.asset.role!=='NARRATION'||music.asset.role!=='MUSIC')fail('AUDIO_ROLE_MISMATCH','Mix requires an approved narration asset and a music asset.');
    if(narration.asset.authorization.kind!==music.asset.authorization.kind)fail('AUDIO_PROVENANCE_MISMATCH','Do not mix synthetic fixture authorization with real local audio.');
    const n=await this.measurement(narration.file,narration.asset.sha256,NormalizeOptionsSchema.parse({}),signal),m=await this.measurement(music.file,music.asset.sha256,NormalizeOptionsSchema.parse({}),signal);
    if(n.analysis.silenceOrUnmeasurable||m.analysis.silenceOrUnmeasurable)fail('AUDIO_UNMEASURABLE','Mix gain needs measured narration and music loudness.');
    if(optionsValue.musicFadeInUs+optionsValue.musicFadeOutUs>n.analysis.durationUs)fail('AUDIO_FADE_BOUNDS','Music fades exceed the narration clock.');
    const gain=n.analysis.integratedLufs!-optionsValue.musicBelowNarrationDb-m.analysis.integratedLufs!;if(gain<-60||gain>24)fail('AUDIO_GAIN_REVIEW_REQUIRED','Measured music gain falls outside the safe adjustment range.');
    const duration=seconds(n.analysis.durationUs),musicFilter=`[1:a:0]${Canonical},asetpts=PTS-STARTPTS,apad=whole_dur=${duration},atrim=duration=${duration},volume=${gain.toFixed(6)}dB${optionsValue.musicFadeInUs?`,afade=t=in:st=0:d=${seconds(optionsValue.musicFadeInUs)}:curve=hsin`:''}${optionsValue.musicFadeOutUs?`,afade=t=out:st=${seconds(n.analysis.durationUs-optionsValue.musicFadeOutUs)}:d=${seconds(optionsValue.musicFadeOutUs)}:curve=hsin`:''}[music]`;
    const voiceFilter=`[0:a:0]${Canonical},asetpts=PTS-STARTPTS${optionsValue.duck?',asplit=2[voice][sidechain]':'[voice]'}`;
    const compression=optionsValue.duck?';[music][sidechain]sidechaincompress=threshold=0.05:ratio=6:attack=60:release=650:makeup=1[ducked]':'';
    const filter=`${voiceFilter};${musicFilter}${compression};[voice][${optionsValue.duck?'ducked':'music'}]amix=inputs=2:duration=first:normalize=0:dropout_transition=0,atrim=duration=${duration}[out]`;
    const folder=await this.workspace(n.analysis.durationUs),partial=path.join(folder,'output.partial.wav');
    const r=await this.run('ffmpeg',['-nostdin','-hide_banner','-loglevel','error','-threads','2',...Format,'-i',narration.file,...Format,'-i',music.file,'-filter_complex_threads','2','-filter_complex',filter,'-map','[out]','-vn',...this.outputArgs(partial)],'MIX',signal);
    const result=await this.finish('MIX',[narration,music],partial,[...n.analysis.commands,...m.analysis.commands,r.command],signal);result.musicGainDb=gain;result.ducking=optionsValue.duck;
    if(Math.abs(result.analysis.durationUs-n.analysis.durationUs)>1_000||result.analysis.truePeakDbtp!==null&&result.analysis.truePeakDbtp>-1)fail('AUDIO_QA_FAILED','Mix changes the narration duration or exceeds −1 dBTP; reduce/normalize the approved inputs before final mix.');return result;
  }
}
