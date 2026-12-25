import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {Store} from '../packages/core/store.js';
import {commitFile,run,tools} from '../packages/core/media.js';
import {analyzeMusic} from '../packages/music/features.js';
import {verifyMusicFile} from '../apps/server/music.js';

// TEST_FIXTURE: synthetic 44.1 kHz stereo Vorbis longer than the 120 s tempo window, the shape of real catalog tracks.
test('TEST_FIXTURE: native analysis measures a 44.1 kHz Vorbis track longer than the fine window', {timeout:180_000}, async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-music-long-')),store=new Store(root);
 try{
  const native=await tools();await mkdir(join(root,'staging'),{recursive:true});const path=join(root,'staging','synthetic-long.ogg');
  await run(native.ffmpeg,['-hide_banner','-nostdin','-loglevel','error','-f','lavfi','-i','aevalsrc=0.3*sin(2*PI*330*t)*(0.05+0.95*lt(mod(t\\,0.5)\\,0.08)):s=44100:d=130','-ac','2','-c:a','libvorbis','-q:a','4','-f','ogg','-n',path],{timeoutMs:120_000});
  const info=await verifyMusicFile(path);assert.equal(info.mime,'audio/ogg');
  const asset=await commitFile(store,path,info.mime,{kind:'TEST_FIXTURE_MUSIC'});
  const features=await analyzeMusic(store,{id:asset.id,sha256:asset.sha256});
  assert.ok(Math.abs(features.audio.durationUs-130e6)<50_000,String(features.audio.durationUs));
  assert.equal(features.energy.length,130);assert.equal(features.energy[0].startUs,0);assert.equal(features.energy.at(-1)!.startUs,129e6);
  assert.equal(features.tempo.confidence,'LOW');assert.ok(features.tempo.bpm!>=40&&features.tempo.bpm!<=200);assert.equal(features.listeningStatus,'PENDING');
 }finally{store.close();assert.ok(resolve(root).startsWith(resolve(tmpdir())));await rm(root,{recursive:true,force:true});}
});
