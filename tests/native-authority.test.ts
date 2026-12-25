import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Store} from '../packages/core/store.js';
import {NativeAuthorityStore} from '../packages/providers/authority.js';
import {NATIVE_ARGUMENT_PROFILE_HASH} from '../packages/director/transport.js';

test('offline diagnostic records and forged incomplete proof never grant runtime authority',async()=>{
 const root=await mkdtemp(join(tmpdir(),'avf-native-authority-')),store=new Store(root),native=new NativeAuthorityStore(store);
 try{
  assert.equal(await native.authority(),null);assert.equal(await native.authority('Claude'),null);
  store.db.prepare('INSERT INTO native_probes VALUES(?,?,?)').run(randomUUID(),'Codex',JSON.stringify({status:'PASSED',vision:'PASSED',schema:'PASSED'}));
  assert.equal(await native.authority(),null);
  await assert.rejects(native.recordVerifiedLiveProof({provider:'Codex',authority:{binding:{noTools:true}},evidenceClass:'TEST_FIXTURE'}));
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM native_authorities').get()!.n,0);
  const proof={status:'PASSED',evidenceClass:'LIVE_PROVIDER',observationId:randomUUID(),cliVersion:'0.0.0-test',model:'TEST_FIXTURE'};
  await assert.rejects(native.recordVerifiedLiveProof({id:randomUUID(),provider:'Codex',createdAt:'2000-01-01T00:00:00.000Z',expiresAt:'2000-01-01T01:00:00.000Z',authority:{capability:{name:'Codex',cliVersion:'0.0.0-test',model:'TEST_FIXTURE',authMode:'SUBSCRIPTION',policyStatus:'PERMITTED',ownerEnabled:true,billingConfirmed:true,isolation:proof,vision:proof,structuredOutput:proof,quota:{status:'UNKNOWN',resetAt:null}},binding:{schemaVersion:'1.0',executable:'missing-fixture.exe',executableSha256:'a'.repeat(64),argumentProfileHash:NATIVE_ARGUMENT_PROFILE_HASH,observedAt:'2000-01-01T00:00:00.000Z',runtimePlatform:'win32',noTools:true,toolRegistry:[],repositoryReadDenied:true,shellDenied:true,fileEditsDenied:true}},evidence:['NATIVE_TOOL_REGISTRY','NATIVE_TOOL_DENIAL','LIVE_IMAGE_SEQUENCE','LIVE_STRUCTURED_RESPONSE'].map(kind=>({path:join(root,kind),sha256:'b'.repeat(64),kind,evidenceClass:'LIVE_PROVIDER'}))}),/expired/);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM native_authorities').get()!.n,0);
  store.db.prepare('INSERT INTO native_authorities VALUES(?,?,?)').run(randomUUID(),'Codex','{}');assert.equal(await native.authority(),null);
  native.revoke();assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM native_authorities').get()!.n,0);
 }finally{store.close();await rm(root,{recursive:true,force:true});}
});
