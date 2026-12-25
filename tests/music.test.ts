import test from 'node:test';
import assert from 'node:assert/strict';
import {MusicDiscovery,licenseEligible,rankMusic} from '../packages/music/catalog.js';
import {approvedUrl,publicAddress} from '../packages/music/network.js';
const indexed={id:'c9f6aac4-a21f-4d3b-8214-b3ef04cbef12',title:'Synthetic catalog record',creator:'TEST creator',license:'by',license_version:'4.0',license_url:'https://creativecommons.org/licenses/by/4.0/',provider:'jamendo',foreign_landing_url:'https://www.jamendo.com/track/123',url:'https://prod-1.storage.jamendo.com/?trackid=123&format=mp32',duration:120000,tags:[{name:'calm'}]};
test('music discovery remains quarantined, bounded and independent of index licensing claims',async()=>{
 const calls:string[]=[];const discovery=new MusicDiscovery(async(url,hosts,max)=>{calls.push(url);assert.deepEqual(hosts,['api.openverse.org']);assert.equal(max,2*1024*1024);return {body:Buffer.from(JSON.stringify({results:[indexed,{...indexed,id:'ac1b521c-895d-400b-8ddf-59eea22be7d4',license:'by-nc',license_url:'https://creativecommons.org/licenses/by-nc/4.0/'}]})),status:200,contentType:'application/json'};});
 const result=await discovery.search({query:'calm ambient'});assert.equal(result[0].rightsStatus,'QUARANTINED');assert.equal(result[0].eligibility,'REVIEW_REQUIRED');assert.equal(result[1].eligibility,'BLOCKED');assert.equal(result[0].durationUs,120e6);assert.equal(calls.length,1);{const cancel=new AbortController(),waiting=[1,2,3].map(()=>discovery.search({query:'again'},cancel.signal));await assert.rejects(discovery.search({query:'again'}),/already waiting/);cancel.abort();for(const queued of waiting)await assert.rejects(queued,/cancelled/);}
});
test('public acquisition rejects credentials, redirect destinations and private address forms',()=>{
 for(const url of ['http://api.openverse.org/v1/','https://api.openverse.org.evil.test/','https://user:key@api.openverse.org/','https://api.openverse.org:8443/','https://127.0.0.1/'])assert.throws(()=>approvedUrl(url,['api.openverse.org']));
 for(const address of ['127.0.0.1','10.0.0.1','172.16.0.1','192.168.1.1','169.254.169.254','100.64.0.1','::1','::ffff:127.0.0.1','fe80::1','fc00::1','2001:db8::1'])assert.equal(publicAddress(address),false,address);
 assert.equal(publicAddress('8.8.8.8'),true);assert.equal(publicAddress('2606:4700:4700::1111'),true);
 assert.equal(licenseEligible('by-nd','4.0','https://creativecommons.org/licenses/by-nd/4.0/'),false);assert.equal(licenseEligible('cc0','1.0','https://creativecommons.org/publicdomain/zero/1.0/'),true);
});
test('repeat-aware ranking deduplicates hashes without exhausting a small library',()=>{
 const now=Date.now();const base={rightsStatus:'VERIFIED',durationUs:30e6,tags:['calm'],usedAt:[] as string[]};const tracks=[{...base,id:'first',sha256:'a',usedAt:[new Date(now-86400000).toISOString()]},{...base,id:'second',sha256:'b'},{...base,id:'duplicate',sha256:'b'},{...base,id:'unknown',sha256:'c',rightsStatus:'QUARANTINED'}];
 const ranked=rankMusic(tracks,{durationUs:20e6,tags:['calm'],nowMs:now});assert.deepEqual(ranked.map(item=>item.track.id),['second','first']);assert.equal(ranked[1].recentUses,1);assert.equal(rankMusic([tracks[0]],{durationUs:20e6,tags:['calm'],nowMs:now}).length,1);
});

test('a source page that says the track was deleted is recognised instead of reported as a missing license link', async () => {
  const {sourcePageRemoved} = await import('../packages/music/catalog.js');
  assert.equal(sourcePageRemoved('<html><head><title>Freesound - Deleted sound</title></head><body><p>This sound has been deleted.</p></body></html>'), true);
  assert.equal(sourcePageRemoved('<html><head><title>Freesound - "Epic Intro" by MichaelMalong</title></head><body><a href="https://creativecommons.org/publicdomain/zero/1.0/">CC0</a></body></html>'), false);
});
