import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ProductionSchema,MusicCueSchema,MUSIC_CUE_LIMITS,type MusicCue} from '../packages/director/schemas.js';
import {musicCueIssues} from '../packages/director/validate.js';
import {productionMusicTrackIds} from '../packages/director/records.js';
import {musicCueFilterGraph,assertMusicCuesFit} from '../apps/server/production-audio.js';
import {fitNarration,type FittableProduction} from '../packages/timeline/fit-narration.js';
import type {TimelinePlan} from '../packages/timeline/schemas.js';
import {hashJson} from '../packages/core/store.js';
import {tools,run} from '../packages/core/media.js';

const id=()=>randomUUID();
const cue=(musicCandidateId:string,outputStartUs:number,outputEndUs:number,extra:Partial<MusicCue>={}):MusicCue=>MusicCueSchema.parse({id:id(),musicCandidateId,outputStartUs,outputEndUs,...extra});
const a={id:id(),rightsId:id(),rightsStatus:'VERIFIED' as const,durationUs:10_000_000},b={id:id(),rightsId:null,rightsStatus:'INFORMATIONAL' as const,durationUs:4_000_000};
const context={musicCandidates:[a,b],policyMode:'development_personal' as const};
const codes=(issues:{code:string}[])=>issues.map(i=>i.code);

test('music cue schema: defaults, bounds, exclusivity with the single bed and unchanged legacy hashes',()=>{
 const parsed=MusicCueSchema.parse({id:id(),musicCandidateId:a.id,outputStartUs:0,outputEndUs:2e6});
 assert.deepEqual([parsed.sourceOffsetUs,parsed.gainDb,parsed.fadeInUs,parsed.fadeOutUs],[0,MUSIC_CUE_LIMITS.defaultGainDb,MUSIC_CUE_LIMITS.defaultFadeInUs,MUSIC_CUE_LIMITS.defaultFadeOutUs]);
 for(const bad of [{gainDb:-31},{gainDb:1},{fadeInUs:5_000_001},{sourceOffsetUs:-1},{outputEndUs:0},{extra:true}])assert.equal(MusicCueSchema.safeParse({id:id(),musicCandidateId:a.id,outputStartUs:0,outputEndUs:2e6,...bad}).success,false,JSON.stringify(bad));
 const legacy={narrationMode:'NO_NARRATION',voiceId:null,segments:[],musicCandidateId:a.id};
 assert.equal(hashJson(ProductionSchema.parse(legacy)),hashJson(legacy),'productions recorded before cues keep their exact hash');
 const sectional={...legacy,musicCandidateId:null,musicCues:[cue(a.id,0,2e6),cue(b.id,2e6,4e6)]};
 assert.equal(ProductionSchema.safeParse(sectional).success,true);
 assert.equal(ProductionSchema.safeParse({...sectional,musicCandidateId:a.id}).success,false,'a bed and cues together are rejected');
 assert.equal(ProductionSchema.safeParse({...sectional,musicCues:Array.from({length:13},(_,i)=>cue(a.id,i*1e6,i*1e6+500_000))}).success,false,'at most 12 cues');
 assert.deepEqual(productionMusicTrackIds(sectional),[a.id,b.id]);assert.deepEqual(productionMusicTrackIds({...sectional,musicCues:[cue(b.id,0,1e6),cue(b.id,1e6,2e6)]}),[b.id]);
 assert.deepEqual(productionMusicTrackIds(legacy),[a.id]);assert.deepEqual(productionMusicTrackIds({musicCandidateId:null}),[]);
});

test('music cue validation reports precise repair issues for rights, clock, track length, fades and overlaps',()=>{
 const ok=[cue(a.id,0,3e6,{fadeOutUs:1e6}),cue(b.id,2e6,6e6,{fadeInUs:1e6}),cue(a.id,6e6,8e6,{sourceOffsetUs:7e6})];
 assert.deepEqual(musicCueIssues(context,{musicCandidateId:null,musicCues:ok},'musicCues',8e6),[]);
 assert.deepEqual(musicCueIssues(context,{musicCandidateId:a.id},'musicCues',8e6),[],'the single bed is unaffected');
 assert.deepEqual(codes(musicCueIssues(context,{musicCandidateId:a.id,musicCues:ok},'musicCues',8e6)),['MUSIC_SELECTION_CONFLICT']);
 assert.deepEqual(codes(musicCueIssues(context,{musicCandidateId:null,musicCues:[ok[0],{...ok[1],id:ok[0].id}]},'musicCues',8e6)),['MUSIC_CUE_DUPLICATE']);
 const rights=musicCueIssues(context,{musicCandidateId:null,musicCues:[cue(id(),0,1e6)]},'production.musicCues',8e6);assert.deepEqual(rights.map(i=>[i.code,i.path]),[['MUSIC_RIGHTS','production.musicCues.0.musicCandidateId']]);
 assert.deepEqual(codes(musicCueIssues({...context,policyMode:'commercial_publish'},{musicCandidateId:null,musicCues:[cue(b.id,0,1e6)]},'musicCues',8e6)),['MUSIC_RIGHTS'],'informational rights only in development mode');
 assert.deepEqual(codes(musicCueIssues(context,{musicCandidateId:null,musicCues:[cue(a.id,1e6,1_200_000,{fadeInUs:0,fadeOutUs:0})]},'musicCues',8e6)),['MUSIC_CUE_WINDOW']);
 const outside=musicCueIssues(context,{musicCandidateId:null,musicCues:[cue(a.id,7e6,9e6)]},'musicCues',8e6);assert.deepEqual(codes(outside),['MUSIC_CUE_OUTSIDE_OUTPUT']);assert.match(outside[0].message,/8000000 µs/);
 const long=musicCueIssues(context,{musicCandidateId:null,musicCues:[cue(b.id,0,3e6,{sourceOffsetUs:2e6})]},'musicCues',8e6);assert.deepEqual(codes(long),['MUSIC_CUE_EXCEEDS_TRACK']);assert.match(long[0].message,/4\.00 s long .*at most 2\.00 s/);
 assert.deepEqual(codes(musicCueIssues(context,{musicCandidateId:null,musicCues:[cue(a.id,0,1e6,{fadeInUs:600_000,fadeOutUs:600_000})]},'musicCues',8e6)),['MUSIC_CUE_FADE']);
 assert.deepEqual(codes(musicCueIssues({musicCandidates:[{...a,durationUs:undefined}]},{musicCandidateId:null,musicCues:[cue(a.id,0,1e6,{fadeInUs:0,fadeOutUs:0})]},'musicCues',8e6)),['MUSIC_CUE_TRACK_UNMEASURED']);
 assert.deepEqual(codes(musicCueIssues(context,{musicCandidateId:null,musicCues:[cue(a.id,0,6e6,{fadeOutUs:4e6}),cue(a.id,2e6,6_500_000,{fadeInUs:4e6,fadeOutUs:0})]},'musicCues',8e6)),['MUSIC_CUE_OVERLAP'],'overlap longer than the bounded crossfade');
 assert.deepEqual(codes(musicCueIssues(context,{musicCandidateId:null,musicCues:[cue(a.id,0,6e6),cue(b.id,2e6,3e6,{fadeInUs:0,fadeOutUs:0})]},'musicCues',8e6)),['MUSIC_CUE_OVERLAP'],'a cue nested inside another');
 assert.deepEqual(codes(musicCueIssues(context,{musicCandidateId:null,musicCues:[cue(a.id,0,3e6,{fadeOutUs:200_000}),cue(b.id,2e6,4e6)]},'musicCues',8e6)),['MUSIC_CUE_CROSSFADE']);
 assert.deepEqual(codes(musicCueIssues(context,{musicCandidateId:null,musicCues:[cue(a.id,0,3e6),cue(b.id,3e6,4e6,{fadeOutUs:0})]},'musicCues',null)),[],'touching cues need no crossfade; proposals may omit the exact clock');
});

test('mixer graph places every cue with its offset, gain, fades and output delay, and re-checks track length',()=>{
 const cues=[cue(a.id,0,2_500_000,{gainDb:-6,fadeInUs:0,fadeOutUs:500_000}),cue(b.id,2e6,6e6,{sourceOffsetUs:0,fadeInUs:500_000,fadeOutUs:800_000}),cue(a.id,6e6,8e6,{sourceOffsetUs:7_250_000})],graph=musicCueFilterGraph(cues,8e6),chains=graph.split(';');
 assert.equal(chains.length,4);
 assert.equal(chains[0],'[1:a:0]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,atrim=start=0.000000:duration=2.500000,asetpts=PTS-STARTPTS,volume=-6.00dB,afade=t=out:st=2.000000:d=0.500000:curve=hsin,adelay=delays=0:all=1[c0]');
 assert.match(chains[1],/^\[2:a:0\].*atrim=start=0\.000000:duration=4\.000000,.*volume=-18\.00dB,afade=t=in:st=0:d=0\.500000:curve=hsin,afade=t=out:st=3\.200000:d=0\.800000:curve=hsin,adelay=delays=2000:all=1\[c1\]$/);
 assert.match(chains[2],/^\[3:a:0\].*atrim=start=7\.250000:duration=2\.000000,.*adelay=delays=6000:all=1\[c2\]$/);
 assert.equal(chains[3],'[0:a:0][c0][c1][c2]amix=inputs=4:duration=first:normalize=0:dropout_transition=0,atrim=duration=8.000000[music]');
 const tracks=[{trackId:a.id,durationUs:a.durationUs},{trackId:b.id,durationUs:b.durationUs}];assertMusicCuesFit(cues,tracks,8e6);
 assert.throws(()=>assertMusicCuesFit([cue(a.id,6e6,9e6)],tracks,8e6),{code:'MUSIC_CUE_OUTSIDE_OUTPUT'});
 assert.throws(()=>assertMusicCuesFit([cue(b.id,0,3e6,{sourceOffsetUs:1_500_000})],tracks,8e6),{code:'MUSIC_CUE_EXCEEDS_TRACK'});
 assert.throws(()=>assertMusicCuesFit([cue(id(),0,1e6)],tracks,8e6),{code:'MUSIC_RIGHTS_UNVERIFIED'});
});

test('TEST_FIXTURE: native FFmpeg renders the cue graph with silence between sections and the exact output length',async()=>{
 const native=await tools(),folder=await mkdtemp(join(tmpdir(),'avf-music-cues-'));try{
  const tone=async(name:string,frequency:number,seconds:number)=>{const file=join(folder,name);await run(native.ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-f','lavfi','-i',`sine=frequency=${frequency}:sample_rate=48000:duration=${seconds}`,'-ac','2','-c:a','pcm_s16le','-n',file]);return file;};
  const files={[a.id]:await tone('a.wav',440,10),[b.id]:await tone('b.wav',660,4)},cues=[cue(a.id,0,1e6,{gainDb:0,fadeInUs:0,fadeOutUs:200_000}),cue(b.id,2e6,3_500_000,{sourceOffsetUs:1e6,gainDb:-12,fadeInUs:200_000,fadeOutUs:200_000})],out=join(folder,'stem.wav');
  await run(native.ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-f','lavfi','-i','anullsrc=channel_layout=stereo:sample_rate=48000:duration=4',...cues.flatMap(c=>['-i',files[c.musicCandidateId]]),'-filter_complex',musicCueFilterGraph(cues,4e6),'-map','[music]','-ar','48000','-ac','2','-c:a','pcm_s16le','-f','wav','-n',out]);
  const durationUs=Math.round(Number((await run(native.ffprobe,['-v','error','-show_entries','format=duration','-of','csv=p=0',out])).stdout.trim())*1e6);assert.ok(Math.abs(durationUs-4e6)<=1_000,`stem lasts ${durationUs} µs`);
  const peak=async(startSeconds:number,seconds:number)=>{const r=await run(native.ffmpeg,['-nostdin','-hide_banner','-ss',String(startSeconds),'-t',String(seconds),'-i',out,'-af','volumedetect','-f','null','-']);const m=/max_volume:\s*(-?inf|[-\d.]+) dB/.exec(r.stderr);return m?m[1]==='-inf'?-Infinity:Number(m[1]):-Infinity;};
  const intro=await peak(0.2,0.5);assert.ok(intro>-24,`intro cue plays the unattenuated tone (${intro} dB; the stereo lavfi sine peaks near -21 dBFS)`);assert.ok(await peak(1.2,0.6)<-80,'gap between cues is silent');
  const bed=await peak(2.4,0.8);assert.ok(bed<intro-10&&bed>intro-14,`second cue plays 12 dB lower (${bed} dB vs ${intro} dB)`);assert.ok(await peak(3.6,0.35)<-80,'silence after the last cue');
 }finally{await rm(folder,{recursive:true,force:true});}
});

test('narration timing fit moves later music cues and extends a cue spanning the hold',()=>{
 const projectId=id(),sourceId=id(),segmentId=id(),source={id:sourceId,sha256:'a'.repeat(64),width:160,height:96,durationUs:6e6};
 const plan:TimelinePlan={schemaVersion:'1.0',projectId,evidenceClass:'TEST_FIXTURE',title:'TEST_FIXTURE cue fit',width:1280,height:720,fps:30,segments:[{assetId:sourceId,inUs:0,outUs:6e6,rate:1}],highlights:[]};
 const production:FittableProduction={narrationMode:'NARRATED',voiceId:'TEST_VOICE',segments:[{id:segmentId,text:'Hello.',claimIds:[],outputStartUs:0,outputEndUs:1e6}],musicCandidateId:null,musicCues:[cue(a.id,0,500_000),cue(a.id,500_000,2e6),cue(b.id,2e6,3e6)]};
 const fit=fitNarration(plan,[source],production,segmentId,1_700_000),shift=fit.insertion.durationUs;
 assert.deepEqual(fit.production.musicCues?.map(c=>[c.outputStartUs,c.outputEndUs]),[[0,500_000],[500_000,2e6+shift],[2e6+shift,3e6+shift]]);
 assert.deepEqual(fitNarration(plan,[source],{...production,musicCues:undefined},segmentId,1_700_000).production.musicCues,undefined);
});
