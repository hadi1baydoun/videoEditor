import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store,hashJson} from '../packages/core/store.js';
import {SpeechService} from '../apps/server/speech.js';
import type {VoiceObservation} from '../packages/voice/preflight.js';

test('TEST_FIXTURE simulated account states cannot bypass speech rights, freshness or disabled-overage gates',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-speech-gates-')),store=new Store(root);
 try{const service=new SpeechService(store),project=store.createProject({title:'Isolated negative contract',goal:'No real account, speech generation or owner approval is involved'}),fixture=store.createProject({title:'TEST_FIXTURE',goal:'Synthetic actors cannot configure voice spend'},'TEST_FIXTURE');
  assert.throws(()=>service.eligibility(),/account check first/);assert.throws(()=>service.configure(fixture.id,{}),/Fixtures cannot authorize/);
  const observation:VoiceObservation={schemaVersion:'1.0',observedAt:new Date().toISOString(),status:'ACCOUNT_READABLE_ALLOWANCE_LOCKED',profile:'development',productionActive:false,generationEnabled:false,tier:'creator',accountStatus:'active',characterCount:0,characterLimit:100,remainingCharacters:100,overages:'DISABLED',nextResetUnix:null,developmentVoice:{voiceId:'TEST_PREMADE',name:'Synthetic contract voice',category:'premade'},models:[{modelId:'TEST_MODEL',name:'Synthetic contract model',maximumCharacters:100,characterCostMultiplier:1}],voicesPartial:false,commercialRights:'UNVERIFIED',allowance:null};
  const set=(value:VoiceObservation)=>store.db.prepare('INSERT INTO service_settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET json=excluded.json').run('voice.preflight',JSON.stringify(value));
  const configure=(value:VoiceObservation)=>service.configure(project.id,{observationHash:hashJson(value),modelId:'TEST_MODEL',rightsStatement:'TEST_FIXTURE only: never an actual rights attestation.',rightsEvidenceUrl:'https://elevenlabs.io/terms-of-use',ceilingCredits:20,expectedRevision:0,confirmed:true});
  for(const patch of [{overages:'ENABLED' as const},{overages:'UNKNOWN' as const},{tier:'free'},{accountStatus:'inactive'},{observedAt:'2000-01-01T00:00:00.000Z'}]){const invalid={...observation,...patch};set(invalid);assert.throws(()=>configure(invalid));assert.equal(service.authorization(),null,'Failed account checks must roll back their temporary rights record.');}
  set(observation);assert.throws(()=>service.eligibility(),/Confirm rights/);assert.equal(service.drafts(project.id).length,0);assert.equal(store.jobs(project.id).length,0);assert.equal(service.outputs(project.id).length,0);
 }finally{store.close();await rm(root,{recursive:true,force:true});}
});
