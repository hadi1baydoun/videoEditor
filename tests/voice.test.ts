import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ElevenLabsPreflight} from '../packages/voice/preflight.js';

test('voice preflight performs read-only requests and keeps secrets and production voice out of observations',async()=>{
  const calls:{url:string;method:string|undefined}[]=[];
  const fixtureKey='TEST_FIXTURE_KEY_NOT_REAL';
  const request:typeof fetch=async(input,init)=>{
    const url=String(input);calls.push({url,method:init?.method});
    assert.equal((init?.headers as Record<string,string>)['xi-api-key'],fixtureKey);assert.equal(init?.redirect,'error');
    const result=url.endsWith('/subscription')?{tier:'free',status:'free',character_count:20,character_limit:100,max_credit_limit_extension:0,private_field:'MUST_NOT_LEAK'}:url.includes('/voices?')?{voices:[{voice_id:'production',name:'Library voice',category:'professional'},{voice_id:'premade_fixture',name:'Development test voice',category:'premade'}],has_more:false}:[{model_id:'fixture_model',name:'Fixture',can_do_text_to_speech:true,maximum_text_length_per_request:2000,model_rates:{character_cost_multiplier:.5}},{model_id:'alpha',can_do_text_to_speech:true,requires_alpha_access:true}];
    return new Response(JSON.stringify(result),{headers:{'Content-Type':'application/json'}});
  };
  const client=new ElevenLabsPreflight(fixtureKey,request);const result=await client.inspect();
  assert.equal(calls.length,3);assert.ok(calls.every(c=>c.method==='GET'&&c.url.startsWith('https://api.elevenlabs.io/')));
  assert.equal(result.developmentVoice?.voiceId,'premade_fixture');assert.equal(result.remainingCharacters,80);assert.equal(result.overages,'DISABLED');
  assert.equal(result.models.length,1);assert.equal(result.generationEnabled,false);assert.equal(result.productionActive,false);assert.equal(result.allowance,null);
  assert.equal(JSON.stringify({client,result}).includes(fixtureKey),false);assert.equal(JSON.stringify(result).includes('MUST_NOT_LEAK'),false);
});
test('voice access errors and unexpected formats fail closed without reflecting upstream secrets',async()=>{
  for(const response of [new Response('secret upstream diagnostic',{status:401}),new Response('wrong content type',{headers:{'Content-Type':'text/html'}})]){
    const client=new ElevenLabsPreflight('secret-test',async()=>response);
    await assert.rejects(client.inspect(),error=>error instanceof Error&&!error.message.includes('secret')&&/voice/i.test(error.message));
  }
});
test('missing overage evidence remains unknown and absence of premade voice cannot select the library voice',async()=>{
  const request:typeof fetch=async input=>new Response(JSON.stringify(String(input).endsWith('/subscription')?{tier:'creator',status:'active',character_count:0,character_limit:10}:String(input).includes('/voices?')?{voices:[{voice_id:'paidLibrary',category:'professional'}],has_more:true}:[]),{headers:{'content-type':'application/json'}});
  const result=await new ElevenLabsPreflight('fixture',request).inspect();assert.equal(result.overages,'UNKNOWN');assert.equal(result.developmentVoice,null);assert.equal(result.status,'NO_PREMADE_VOICE');assert.equal(result.voicesPartial,true);
});
test('voice key loader resolves the named key from the project .env across Windows encodings with process.env precedence',async()=>{
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');const {join}=await import('node:path');const {tmpdir}=await import('node:os');
  const {loadVoiceKey}=await import('../packages/voice/preflight.js');
  const saved=process.env.ELEVENLABS_API_KEY;delete process.env.ELEVENLABS_API_KEY;
  const root=mkdtempSync(join(tmpdir(),'avf-voice-key-'));const file=join(root,'.env');const fixture='TEST_FIXTURE_KEY_NOT_REAL';
  try{
    assert.equal(await loadVoiceKey(root),null);
    const body=`OTHER=1\r\nELEVENLABS_API_KEY=${fixture}\r\n`,first=`ELEVENLABS_API_KEY=${fixture}\r\nOTHER=1\r\n`;
    for(const bytes of [Buffer.from(body),Buffer.from('﻿'+first,'utf8'),Buffer.concat([Buffer.from([0xFF,0xFE]),Buffer.from(first,'utf16le')]),Buffer.concat([Buffer.from([0xFE,0xFF]),Buffer.from(first,'utf16le').swap16()])]){
      writeFileSync(file,bytes);assert.equal(await loadVoiceKey(root),fixture);
    }
    writeFileSync(file,'ELEVENLABS_KEY=wrong-name\n');assert.equal(await loadVoiceKey(root),null);
    writeFileSync(file,`ELEVENLABS_API_KEY=${fixture}\n`);process.env.ELEVENLABS_API_KEY='  ';assert.equal(await loadVoiceKey(root),fixture);
    process.env.ELEVENLABS_API_KEY='TEST_ENV_OVERRIDE';assert.equal(await loadVoiceKey(root),'TEST_ENV_OVERRIDE');
  }finally{if(saved===undefined)delete process.env.ELEVENLABS_API_KEY;else process.env.ELEVENLABS_API_KEY=saved;rmSync(root,{recursive:true,force:true});}
});
test('a valid but scope-restricted key reports only the allowlisted missing permission identifier',async()=>{
  const body=JSON.stringify({detail:{status:'missing_permissions',message:'The API key you used is missing the permission user_read to execute this operation. secret-upstream'}});
  const client=new ElevenLabsPreflight('secret-test',async()=>new Response(body,{status:401,headers:{'Content-Type':'application/json'}}));
  await assert.rejects(client.inspect(),(error:Error&{code?:string})=>error.code==='VOICE_KEY_PERMISSION_MISSING'&&error.message.includes('"user_read"')&&!error.message.includes('secret'));
  const injected=JSON.stringify({detail:{status:'missing_permissions',message:'missing the permission <script>alert(1)</script> now'}});
  await assert.rejects(new ElevenLabsPreflight('k',async()=>new Response(injected,{status:403})).inspect(),(error:Error&{code?:string})=>error.code==='VOICE_ACCESS_DENIED'&&!error.message.includes('script'));
});
