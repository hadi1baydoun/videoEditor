import test from 'node:test';
import assert from 'node:assert/strict';
import {MusicDiscovery,canonicalLicense,pageLicenseLinks,sourceHosts,type MusicCandidate} from '../packages/music/catalog.js';
import {followRedirects,publicGet} from '../packages/music/network.js';

const ok=(body='<html></html>')=>({body:Buffer.from(body),contentType:'text/html',status:200});
type Step={redirect:string;status:number}|ReturnType<typeof ok>;
const script=(steps:Record<string,Step>)=>{const seen:string[]=[];return {seen,request:async(url:URL)=>{seen.push(url.href);const step=steps[url.href];if(!step)throw new Error(`unexpected ${url.href}`);return step;}};};

test('bounded redirects follow allowlisted HTTPS canonical pages and record the chain',async()=>{
 const {seen,request}=script({'https://jamendo.com/track/1':{redirect:'https://www.jamendo.com/track/1',status:301},'https://www.jamendo.com/track/1':{redirect:'/track/1/slug',status:301},'https://www.jamendo.com/track/1/slug':ok()});
 const result=await followRedirects('https://jamendo.com/track/1',sourceHosts,3,request);
 assert.equal(result.finalUrl,'https://www.jamendo.com/track/1/slug');assert.equal(result.status,200);
 assert.deepEqual(result.redirects,[{url:'https://jamendo.com/track/1',status:301,location:'https://www.jamendo.com/track/1'},{url:'https://www.jamendo.com/track/1',status:301,location:'https://www.jamendo.com/track/1/slug'}]);
 assert.equal(seen.length,3);
 const trailing=script({'https://freesound.org/people/a/sounds/9':{redirect:'/people/a/sounds/9/',status:301},'https://freesound.org/people/a/sounds/9/':ok()});
 assert.equal((await followRedirects('https://freesound.org/people/a/sounds/9',sourceHosts,3,trailing.request)).finalUrl,'https://freesound.org/people/a/sounds/9/');
});

test('redirects never escape the allowlist, downgrade, loop or exceed the opt-in limit',async()=>{
 const deny=async(location:string)=>{const {request}=script({'https://freesound.org/x':{redirect:location,status:302}});await assert.rejects(followRedirects('https://freesound.org/x',sourceHosts,3,request),/not approved|invalid/,location);};
 for(const location of ['https://evil.example/x','http://freesound.org/x/','https://127.0.0.1/x','https://user:pw@freesound.org/y','https://freesound.org:8443/y','https://freesound.org/y#frag','https://freesound.org.evil.test/y','//169.254.169.254/latest/meta-data','https://upload.wikimedia.org/a.ogg'])await deny(location);
 const loop=script({'https://freesound.org/a':{redirect:'/b',status:301},'https://freesound.org/b':{redirect:'/a',status:301}});
 await assert.rejects(followRedirects('https://freesound.org/a',sourceHosts,3,loop.request),/loop/);
 const chain=script({'https://freesound.org/1':{redirect:'/2',status:301},'https://freesound.org/2':{redirect:'/3',status:301},'https://freesound.org/3':{redirect:'/4',status:301},'https://freesound.org/4':{redirect:'/5',status:301}});
 await assert.rejects(followRedirects('https://freesound.org/1',sourceHosts,3,chain.request),/redirect limit/);assert.equal(chain.seen.length,4);
 const none=script({'https://freesound.org/1':{redirect:'/2',status:301}});
 await assert.rejects(followRedirects('https://freesound.org/1',sourceHosts,0,none.request),/not followed/);
 await assert.rejects(followRedirects('https://freesound.org/1',sourceHosts,4,none.request),/redirect limit/);
 await assert.rejects(publicGet('https://freesound.org/1',sourceHosts,1024,undefined,{maxRedirects:-1}),/redirect limit/);
});

test('transfer deadlines are bounded opt-ins; acquisition uses a finite multi-minute deadline',async()=>{
 for(const totalTimeoutMs of [0,999,30*60_000+1,1.5,Number.POSITIVE_INFINITY])await assert.rejects(publicGet('https://freesound.org/1',sourceHosts,1024,undefined,{totalTimeoutMs}),/deadline/);
 const {MUSIC_DOWNLOAD_DEADLINE_MS}=await import('../apps/server/music.js');assert.ok(MUSIC_DOWNLOAD_DEADLINE_MS>=60_000&&MUSIC_DOWNLOAD_DEADLINE_MS<=30*60_000);
});

test('license evidence ignores site chrome and matches the page license in canonical form',()=>{
 const commons='<html><head><link rel="license" href="https://creativecommons.org/licenses/by-sa/4.0/"><script>var c={"x":"<a href=\\"https://creativecommons.org/publicdomain/zero/1.0/\\">"};</script></head><body><div class="rlicense-declaration">This file is licensed under the <a href="//creativecommons.org/licenses/by/4.0/deed.en">Attribution 4.0 International</a> license.</div><footer id="footer">structured data <a href="https://creativecommons.org/publicdomain/zero/1.0/">CC0</a> text <a href=\'https://creativecommons.org/licenses/by-sa/4.0/\'>BY-SA</a></footer></body></html>';
 assert.deepEqual(pageLicenseLinks(commons),['https://creativecommons.org/licenses/by/4.0/']);
 assert.equal(canonicalLicense('https://creativecommons.org/licenses/by/4.0'),'https://creativecommons.org/licenses/by/4.0/');
 assert.equal(canonicalLicense('https://creativecommons.org/licenses/by/3.0/us/deed.en'),null);
 assert.equal(canonicalLicense('https://creativecommons.org.evil.test/licenses/by/4.0/'),null);
 assert.deepEqual(pageLicenseLinks('<p>see https://creativecommons.org/licenses/by/4.0/ in plain text</p>'),[]);
});

test('source evidence opts into bounded redirects and reports exact license presence',async()=>{
 const base:MusicCandidate={id:'11111111-1111-4111-8111-111111111111',providerId:'22222222-2222-4222-8222-222222222222',title:'T',creator:'C',license:'by',licenseVersion:'4.0',licenseUrl:'https://creativecommons.org/licenses/by/4.0/',provider:'wikimedia_audio',sourceUrl:'https://commons.wikimedia.org/w/index.php?curid=1',mediaUrl:'https://upload.wikimedia.org/a.ogg',durationUs:1,tags:[],discoveredAt:new Date().toISOString(),discoveryHash:'0'.repeat(64),rightsStatus:'QUARANTINED',eligibility:'REVIEW_REQUIRED',reason:''};
 const page='<body><a href="//creativecommons.org/licenses/by/4.0/deed.en">BY</a><footer><a href="https://creativecommons.org/publicdomain/zero/1.0/">CC0</a></footer></body>';
 const options:unknown[]=[];const discovery=new MusicDiscovery(async(url,_hosts,_max,_signal,opts)=>{options.push(opts);return {...ok(page),finalUrl:url,redirects:[]};});
 const byEvidence=await discovery.sourceEvidence(base);assert.equal(byEvidence.licenseLinkPresent,true);assert.equal(byEvidence.status,200);assert.equal(byEvidence.finalUrl,base.sourceUrl);assert.deepEqual(options[0],{maxRedirects:3});
 const cc0=await discovery.sourceEvidence({...base,license:'cc0',licenseVersion:'1.0',licenseUrl:'https://creativecommons.org/publicdomain/zero/1.0/'});assert.equal(cc0.licenseLinkPresent,false,'footer CC0 must not count as the file license');
});

test('search never applies the music category filter and keeps the anonymous page cap',async()=>{
 // Category=music excluded useful CC0 audio, so it is never sent.
 const urls:string[]=[];const make=()=>new MusicDiscovery(async url=>{urls.push(url);return {body:Buffer.from('{"results":[]}'),contentType:'application/json',status:200};});
 await make().search({query:'calm',source:'wikimedia_audio'});await make().search({query:'calm'});await make().search({query:'calm',source:'jamendo'});
 const [commons,all,jamendo]=urls.map(u=>new URL(u).searchParams);
 assert.equal(commons.get('source'),'wikimedia_audio');assert.equal(commons.get('category'),null);assert.equal(commons.get('license'),'cc0,by');
 assert.equal(all.get('category'),null);assert.equal(all.get('source'),null);assert.equal(all.get('page_size'),'20');
 assert.equal(jamendo.get('category'),null);assert.equal(jamendo.get('source'),'jamendo');
 await assert.rejects(make().search({query:'calm',source:'ccmixter'}));await assert.rejects(make().search({query:'calm',extra:1}));
});
