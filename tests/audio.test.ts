import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {copyFile,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {AudioError,AudioAssetSchema,LocalAudioProcessor,exportSrt,exportVtt,segmentMeasuredAlignment,translateCueGroups,validateCaptionTrack,parseLoudness,type AudioAsset,type MeasuredCaptionInput} from '../packages/audio/index.js';

const sha='a'.repeat(64);
function measured(text:string,step=.14):MeasuredCaptionInput {
  const characters=Array.from(text);return {schemaVersion:'1.0',audioId:'synthetic-audio',audioSha256:sha,audioDurationUs:Math.ceil((characters.length*step+.5)*1e6),language:'en',originalText:text,normalizedText:text,displayText:text,alignment:{characters,characterStartTimesSeconds:characters.map((_,i)=>i*step),characterEndTimesSeconds:characters.map((_,i)=>(i+1)*step)},provenance:{kind:'TEST_FIXTURE',receiptId:'synthetic-alignment',audioSha256:sha,measuredAt:'2026-09-26T00:00:00.000Z'}};
}
const code=(expected:string)=>(error:unknown)=>error instanceof AudioError&&error.code===expected;
test('TEST_FIXTURE: measured Unicode cue boundaries preserve all text mappings and actual times',()=>{
  const input=measured('Market moves higher. Watch the next signal.');const track=segmentMeasuredAlignment(input);
  assert.ok(track.cues.length>=2);assert.equal(track.originalText,input.originalText);assert.equal(track.normalizedText,input.normalizedText);assert.equal(track.mapping.length,Array.from(input.originalText).length);assert.equal(track.provenance.kind,'TEST_FIXTURE');
  for(const cue of track.cues){const trimmedStart=cue.normalizedStart+Array.from(input.normalizedText).slice(cue.normalizedStart,cue.normalizedEnd).findIndex(c=>! /\s/u.test(c));assert.equal(cue.startUs,Math.round(input.alignment!.characterStartTimesSeconds[trimmedStart]*1e6));assert.ok(cue.charactersPerSecond<=20);}
  const unicode=segmentMeasuredAlignment(measured('Price 🚀 moved higher.'));assert.equal(unicode.mapping.length,Array.from(unicode.originalText).length);assert.ok(unicode.mapping.length<unicode.originalText.length);
  assert.equal(track.timingStatus,'SUPPLIED_MEASURED_ALIGNMENT');assert.equal(track.reviewStatus,'PENDING');
});
test('missing, nullable, mismatched, nonmonotonic and zero spoken timing fail closed',()=>{
  const input=measured('A measured sentence.');
  assert.throws(()=>segmentMeasuredAlignment({...input,alignment:null}),code('ALIGNMENT_MISSING'));
  const {alignment,...missing}=input;assert.throws(()=>segmentMeasuredAlignment(missing),code('ALIGNMENT_MISSING'));
  assert.throws(()=>segmentMeasuredAlignment({...input,unknown:true}),code('CAPTION_SCHEMA_INVALID'));
  assert.throws(()=>segmentMeasuredAlignment({...input,provenance:{...input.provenance,audioSha256:'b'.repeat(64)}}),code('ALIGNMENT_AUDIO_MISMATCH'));
  assert.throws(()=>segmentMeasuredAlignment({...input,alignment:{...alignment,characters:['X']}}),code('ALIGNMENT_TEXT_MISMATCH'));
  assert.throws(()=>segmentMeasuredAlignment({...input,audioDurationUs:20_000}),code('ALIGNMENT_TIMING_INVALID'));
  const bad=structuredClone(input);bad.alignment!.characterStartTimesSeconds[2]=0;assert.throws(()=>segmentMeasuredAlignment(bad),code('ALIGNMENT_TIMING_INVALID'));
  const zero=structuredClone(input);zero.alignment!.characterEndTimesSeconds[0]=0;assert.throws(()=>segmentMeasuredAlignment(zero),code('ALIGNMENT_TIMING_INVALID'));
});
test('normalization changes need explicit contiguous atomic mapping, not guessed character correspondence',()=>{
  const input=measured('Profit is ten dollars.');input.originalText='Profit is $10.';input.displayText='Profit is $10.';
  assert.throws(()=>segmentMeasuredAlignment(input),code('NORMALIZATION_MAPPING_REQUIRED'));
  input.mapping=[{originalStart:0,originalEnd:10,normalizedStart:0,normalizedEnd:10,displayStart:0,displayEnd:10},{originalStart:10,originalEnd:14,normalizedStart:10,normalizedEnd:22,displayStart:10,displayEnd:14}];
  const track=segmentMeasuredAlignment(input);assert.equal(track.cues[0].text,'Profit is $10.');assert.equal(track.cues[0].endUs,3_080_000);assert.equal(track.mapping[1].normalizedEnd,22);
  assert.throws(()=>segmentMeasuredAlignment({...input,mapping:[{...input.mapping![0],originalEnd:9},input.mapping![1]]}),code('NORMALIZATION_MAPPING_INVALID'));
});
test('readability failures block without extending or inventing alignment',()=>{
  assert.throws(()=>segmentMeasuredAlignment(measured('Too much text for this measured audio.',.01)),code('CAPTION_READABILITY_BLOCKED'));
  const long=measured('AnExtraordinarilyLongUnbrokenCaptionTokenThatCannotFitTheProfile');assert.throws(()=>segmentMeasuredAlignment(long),code('CAPTION_READABILITY_BLOCKED'));
  const track=segmentMeasuredAlignment(measured('One measured cue.'));assert.throws(()=>validateCaptionTrack({...track,cues:[{...track.cues[0],endUs:track.audioDurationUs+1}]}),code('CAPTION_TIMING_INVALID'));
  assert.throws(()=>exportSrt({...track,arbitraryField:true} as any),code('CAPTION_SCHEMA_INVALID'));
});
test('UTF-8 en/ar/fr/es sidecars preserve semantic groups, logical RTL, numbers and review gates',()=>{
  const source=segmentMeasuredAlignment(measured('Profit is 10.'));assert.equal(source.cues.length,1);
  for(const [language,text] of [['ar','الربح 10.'],['fr','Gain de 10.'],['es','Ganancia 10.']] as const){
    const translated=translateCueGroups(source,{language,receiptId:`supplied-${language}`,approvalId:null,cues:[{groupId:source.cues[0].groupId,text}]});
    assert.equal(translated.cues[0].startUs,source.cues[0].startUs);assert.equal(translated.cues[0].endUs,source.cues[0].endUs);assert.equal(translated.translation?.sourceTrackId,source.id);assert.equal(translated.reviewStatus,'PENDING');
    for(const content of [exportSrt(translated),exportVtt(translated)]){assert.equal(Buffer.from(content.toString('utf8'),'utf8').compare(content),0);assert.ok(content.toString('utf8').includes(text));}
    if(language==='ar'){assert.equal(translated.direction,'rtl');assert.ok(exportVtt(translated).toString().includes('align:end'));assert.ok(exportSrt(translated).toString().includes(`\u200f${text}`));assert.equal(translated.renderShapingStatus,'NOT_VERIFIED');}
  }
  assert.match(exportVtt(source).toString(),/^WEBVTT\n\n1\n00:00:00\.000 --> /u);
  assert.throws(()=>translateCueGroups(source,{language:'fr',receiptId:'wrong',approvalId:null,cues:[{groupId:source.cues[0].groupId,text:'Gain de 100.'}]}),code('TRANSLATION_FACT_MISMATCH'));
  assert.throws(()=>translateCueGroups(source,{language:'fr',receiptId:'wrong',approvalId:null,cues:[{groupId:'unrelated',text:'Gain de 10.'}]}),code('TRANSLATION_GROUP_MISMATCH'));
});
test('supplied glossary and caption markup/control boundaries are enforced',()=>{
  const track=segmentMeasuredAlignment(measured('Algonney shows 10.'));assert.throws(()=>translateCueGroups(track,{language:'fr',receiptId:'translation',approvalId:null,glossary:[{source:'Algonney',target:'Algonney'}],cues:[{groupId:track.cues[0].groupId,text:'Gain de 10.'}]}),code('TRANSLATION_GLOSSARY_MISMATCH'));
  assert.throws(()=>segmentMeasuredAlignment(measured('Forged \u202econtent')),code('CAPTION_SCHEMA_INVALID'));
  const markup=segmentMeasuredAlignment(measured('<b>Plain text</b>.'));assert.ok(exportVtt(markup).toString().includes('&lt;b&gt;Plain text&lt;/b&gt;.'));
});
test('loudness parser preserves silence as unmeasurable and rejects incomplete native output',()=>{
  const raw='Peak level dB: -inf\n{"input_i":"-inf","input_tp":"-inf","input_lra":"0.00","input_thresh":"-70.00","target_offset":"inf","normalization_type":"dynamic"}';const m=parseLoudness(raw);assert.equal(m.integratedLufs,null);assert.equal(m.truePeakDbtp,null);assert.equal(m.offset,null);assert.equal(m.samplePeakDbfs,null);
  assert.throws(()=>parseLoudness('{"input_i":"-16"}'),code('AUDIO_MEASUREMENT_MISSING'));assert.equal(AudioAssetSchema.safeParse({id:'x',sha256:sha,role:'NARRATION',authorization:{kind:'TEST_FIXTURE'},path:'C:/private.wav'}).success,false);
});
test('TEST_FIXTURE: native FFprobe parses UTF-8 SRT and WebVTT in all four supported languages',async()=>{
  const root=await mkdtemp(join(tmpdir(),'avf-sidecar-'));try{const {tools}=await import('../packages/core/media.js'),native=await tools(),source=segmentMeasuredAlignment(measured('Profit is 10.'));
    for(const [language,text] of [['en','Profit is 10.'],['ar','الربح 10.'],['fr','Gain de 10.'],['es','Ganancia 10.']] as const){const track=language==='en'?source:translateCueGroups(source,{language,receiptId:`parse-${language}`,approvalId:null,cues:[{groupId:source.cues[0].groupId,text}]});
      for(const [format,bytes] of [['srt',exportSrt(track)],['webvtt',exportVtt(track)]] as const){const file=join(root,`${language}.${format}`);await writeFile(file,bytes);const env:NodeJS.ProcessEnv={};for(const key of ['SystemRoot','WINDIR','PATH','TEMP','TMP'])if(process.env[key])env[key]=process.env[key];const result=await promisify(execFile)(native.ffprobe,['-v','error','-f',format,'-show_packets','-show_entries','packet=pts_time,duration_time,size','-of','json',file],{windowsHide:true,shell:false,env,timeout:10_000,maxBuffer:100_000});const packets=JSON.parse(result.stdout).packets;assert.equal(packets.length,1);assert.equal(Math.round(Number(packets[0].pts_time)*1000),Math.round(track.cues[0].startUs/1000));assert.equal(Math.round(Number(packets[0].duration_time)*1000),Math.round(track.cues[0].endUs/1000)-Math.round(track.cues[0].startUs/1000));assert.ok(Number(packets[0].size)>0);}
    }
  }finally{assert.ok(resolve(root).startsWith(resolve(tmpdir())));await rm(root,{recursive:true,force:true});}
});

async function fixtureAsset(root:string,role:AudioAsset['role'],silent=false,duration=12){
  const rate=48000,samples=rate*duration,header=Buffer.alloc(44),pcm=Buffer.alloc(samples*2);
  header.write('RIFF',0);header.writeUInt32LE(36+pcm.length,4);header.write('WAVEfmt ',8);header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(1,22);header.writeUInt32LE(rate,24);header.writeUInt32LE(rate*2,28);header.writeUInt16LE(2,32);header.writeUInt16LE(16,34);header.write('data',36);header.writeUInt32LE(pcm.length,40);
  for(let i=0;i<samples;i++){const t=i/rate,phase=t%3;const envelope=role==='NARRATION'?(phase<2?Math.min(1,phase/.03,(2-phase)/.03):0):1;const value=silent?0:role==='NARRATION'?envelope*(.08*Math.sin(2*Math.PI*220*t)+.025*Math.sin(2*Math.PI*440*t)):.09*Math.sin(2*Math.PI*880*t);pcm.writeInt16LE(Math.round(value*32767),i*2);}
  const bytes=Buffer.concat([header,pcm]),sha256=createHash('sha256').update(bytes).digest('hex'),folder=join(root,'assets',sha256.slice(0,2));await mkdir(folder,{recursive:true});await writeFile(join(folder,sha256),bytes);return {id:`fixture-${role}-${silent}`,sha256,role,authorization:{kind:'TEST_FIXTURE'}} as AudioAsset;
}
async function promote(root:string,output:{sha256:string;outputPath:string},role:AudioAsset['role']){const folder=join(root,'assets',output.sha256.slice(0,2));await mkdir(folder,{recursive:true});await copyFile(output.outputPath,join(folder,output.sha256));return {id:`fixture-${role}-${output.sha256.slice(0,12)}`,sha256:output.sha256,role,authorization:{kind:'TEST_FIXTURE'}} as AudioAsset;}
async function pcm24(file:string){const bytes=await readFile(file);let offset=12,channels=0,bits=0,rate=0;while(offset+8<=bytes.length){const tag=bytes.toString('ascii',offset,offset+4),size=bytes.readUInt32LE(offset+4);if(tag==='fmt '){channels=bytes.readUInt16LE(offset+10);rate=bytes.readUInt32LE(offset+12);bits=bytes.readUInt16LE(offset+22);}if(tag==='data'){assert.equal(bits,24);const data=bytes.subarray(offset+8,offset+8+size),values=new Float64Array(data.length/(3*channels));for(let i=0;i<values.length;i++)values[i]=data.readIntLE(i*3*channels,3)/8388608;return {values,rate};}offset+=8+size+(size%2);}throw new Error('Missing PCM data');}
function amplitude(pcm:{values:Float64Array;rate:number},frequency:number,start:number,end:number){let re=0,im=0,n=0;for(let i=Math.round(start*pcm.rate);i<Math.round(end*pcm.rate);i++){const angle=2*Math.PI*frequency*i/pcm.rate;re+=pcm.values[i]*Math.cos(angle);im+=pcm.values[i]*Math.sin(angle);n++;}return 2*Math.hypot(re,im)/n;}
test('TEST_FIXTURE: native FFmpeg measures, normalizes, fades and ducks real synthetic PCM with immutable inputs', {timeout:180_000},async t=>{
  const keep=process.env.AVF_AUDIO_EVIDENCE==='1',base=keep?join(process.cwd(),'evidence','2026-09-26-w06'):tmpdir();if(keep)await mkdir(base,{recursive:true});const root=await mkdtemp(join(base,'avf-audio-'));try{
    await mkdir(join(root,'cache'));const narration=await fixtureAsset(root,'NARRATION'),music=await fixtureAsset(root,'MUSIC');const processor=await LocalAudioProcessor.create(root);const cap=await processor.capabilities();assert.equal(cap.status,'READY');
    const original=await processor.analyze(narration);assert.equal(original.sampleRate,48000);assert.equal(original.durationUs,12_000_000);assert.ok(original.integratedLufs!==null&&original.truePeakDbtp!==null&&original.samplePeakDbfs!==null);assert.equal(original.listeningStatus,'PENDING');
    const normalized=await processor.normalize(narration);assert.equal(normalized.analysis.channels,2);assert.equal(normalized.analysis.sampleRate,48000);assert.ok(Math.abs(normalized.analysis.integratedLufs!+16)<=1);assert.ok(normalized.analysis.truePeakDbtp!<=-1);assert.equal(normalized.evidenceClass,'TEST_FIXTURE');assert.equal(normalized.analysis.durationUs,12_000_000);const normalizedAsset=await promote(root,normalized,'NARRATION');
    const faded=await processor.fade(music,{fadeInUs:500_000,fadeOutUs:500_000});const fadePcm=await pcm24(faded.outputPath);assert.ok(amplitude(fadePcm,880,.005,.05)<amplitude(fadePcm,880,1,1.1)*.04);assert.ok(amplitude(fadePcm,880,11.95,11.99)<amplitude(fadePcm,880,1,1.1)*.04);
    const mixed=await processor.mix(normalizedAsset,music),plain=await processor.mix(normalizedAsset,music,{duck:false});const duckPcm=await pcm24(mixed.outputPath),plainPcm=await pcm24(plain.outputPath);const duckAmplitude=amplitude(duckPcm,880,.8,1.8),plainAmplitude=amplitude(plainPcm,880,.8,1.8);assert.ok(duckAmplitude<plainAmplitude*.8,`Measured music harmonic ${duckAmplitude} must be lower than ${plainAmplitude}`);assert.equal(mixed.analysis.durationUs,12_000_000);assert.ok(mixed.analysis.truePeakDbtp!<=-1);assert.equal(mixed.ducking,true);
    assert.equal((await processor.analyze(narration)).sourceSha256,narration.sha256);assert.equal((await processor.analyze(music)).sourceSha256,music.sha256);
    await assert.rejects(processor.fade(narration,{fadeInUs:5_000_000,fadeOutUs:8_000_000} as any),code('AUDIO_SCHEMA_INVALID'));await assert.rejects(processor.normalize(narration,{filter:'amovie=C:/secret'} as any),code('AUDIO_SCHEMA_INVALID'));
    await assert.rejects(processor.mix(narration,{...music,authorization:{kind:'APPROVED_LOCAL_AUDIO',approvalId:'approval',rightsId:'rights'}}),code('AUDIO_PROVENANCE_MISMATCH'));
    const controller=new AbortController();controller.abort();await assert.rejects(processor.analyze(narration,controller.signal),code('CANCELLED'));
    const silent=await fixtureAsset(root,'NARRATION',true);assert.equal((await processor.analyze(silent)).silenceOrUnmeasurable,true);await assert.rejects(processor.normalize(silent),code('AUDIO_UNMEASURABLE'));
    const short=await fixtureAsset(root,'NARRATION',false,1);assert.equal((await processor.analyze(short)).loudnessScope,'SHORT_CLIP_LIMITED');await assert.rejects(processor.fade(short,{fadeInUs:600_000,fadeOutUs:600_000}),code('AUDIO_FADE_BOUNDS'));
    const playlist=Buffer.from('#EXTM3U\nfile:///private/no-read.wav\n'),playlistHash=createHash('sha256').update(playlist).digest('hex');await mkdir(join(root,'assets',playlistHash.slice(0,2)),{recursive:true});await writeFile(join(root,'assets',playlistHash.slice(0,2),playlistHash),playlist);await assert.rejects(processor.analyze({...music,id:'playlist-fixture',sha256:playlistHash}),code('AUDIO_FORMAT_UNSUPPORTED'));
    const file=join(root,'assets',music.sha256.slice(0,2),music.sha256),pristine=await readFile(file);try{await writeFile(file,'mutated');await assert.rejects(processor.analyze(music),code('AUDIO_HASH_MISMATCH'));}finally{await writeFile(file,pristine);}
    if(keep){const caption=segmentMeasuredAlignment({...measured('Profit is 10.'),audioId:narration.id,audioSha256:narration.sha256,audioDurationUs:12_000_000,provenance:{kind:'TEST_FIXTURE',receiptId:'synthetic-contract-alignment',audioSha256:narration.sha256,measuredAt:new Date().toISOString()}});for(const [language,text] of [['en','Profit is 10.'],['ar','الربح 10.'],['fr','Gain de 10.'],['es','Ganancia 10.']] as const){const track=language==='en'?caption:translateCueGroups(caption,{language,receiptId:`supplied-fixture-${language}`,approvalId:null,cues:[{groupId:caption.cues[0].groupId,text}]});await writeFile(join(root,`${language}.srt`),exportSrt(track));await writeFile(join(root,`${language}.vtt`),exportVtt(track));}
      await writeFile(join(root,'audio-proof.json'),JSON.stringify({schemaVersion:'1.0',evidenceClass:'TEST_FIXTURE',createdAt:new Date().toISOString(),ffmpeg:cap.version,command:'node --import tsx --test tests/audio.test.ts',input:original,normalized,faded,mixed,unducked:plain,duckMusicAmplitude:duckAmplitude,unduckedMusicAmplitude:plainAmplitude,caption,alignmentScope:'SYNTHETIC_TIMING_CONTRACT_ONLY_NOT_SPEECH_PROOF',voiceProvider:'NOT_CALLED',listening:'PENDING'},null,2));}
    t.diagnostic(JSON.stringify({evidenceClass:'TEST_FIXTURE',ffmpeg:cap.version,evidencePath:keep?join(root,'audio-proof.json'):null,inputLufs:original.integratedLufs,normalizedLufs:normalized.analysis.integratedLufs,normalizedTruePeakDbtp:normalized.analysis.truePeakDbtp,normalizedSha256:normalized.sha256,mixLufs:mixed.analysis.integratedLufs,mixTruePeakDbtp:mixed.analysis.truePeakDbtp,mixSha256:mixed.sha256,duckMusicAmplitude:duckAmplitude,unduckedMusicAmplitude:plainAmplitude,voiceProvider:'NOT_CALLED',listening:'PENDING'}));
  }finally{if(!keep){assert.ok(resolve(root).startsWith(resolve(tmpdir())));await rm(root,{recursive:true,force:true});}}
});
