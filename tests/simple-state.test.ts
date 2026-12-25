import test from 'node:test';
import assert from 'node:assert/strict';
import {deriveSimpleState,SIMPLE_STAGES,type SimpleFacts} from '../apps/server/auto-state.js';
import {activeCard,stageViews,plainFailure,effortLabel} from '../apps/web/simple/model.js';

const base:SimpleFacts={importing:false,hasSource:true,rights:true,privacy:true,ownerRecordingsPolicy:true,noMaskingPolicy:true,sensitiveFindings:0,styleConfirmed:false,run:null};
const at=(patch:Partial<SimpleFacts>)=>deriveSimpleState({...base,...patch});

test('Simple state machine: upload, workspace policies and style', () => {
 assert.equal(at({hasSource:false}),'NEEDS_UPLOAD');
 assert.equal(at({hasSource:false,importing:true}),'PREPARING');
 // Owner-recordings policy on: rights are applied automatically, so the owner is never asked.
 assert.equal(at({rights:false}),'PREPARING');
 assert.equal(at({rights:false,ownerRecordingsPolicy:false}),'NEEDS_RIGHTS');
 // No masking unless asked: the privacy review is recorded automatically; turning the policy off asks for a review.
 assert.equal(at({privacy:false}),'PREPARING');
 assert.equal(at({privacy:false,noMaskingPolicy:false}),'NEEDS_PRIVACY_REVIEW');
 assert.equal(at({sensitiveFindings:2}),'NEEDS_PRIVACY_REVIEW');
 assert.equal(at({}),'READY_FOR_STYLE');
 assert.equal(at({styleConfirmed:true}),'READY_TO_PRODUCE');
});

test('Simple state machine: production, extra evidence, preview and approval', () => {
 const run=(status:NonNullable<SimpleFacts['run']>['status'],approved=false)=>at({styleConfirmed:true,run:{status,approved}});
 assert.equal(run('RUNNING'),'PRODUCING');
 assert.equal(run('WAITING_OWNER'),'NEEDS_MORE_EVIDENCE');
 assert.equal(run('PREVIEW_READY'),'PREVIEW_READY');
 assert.equal(run('PREVIEW_READY',true),'APPROVED');
 assert.equal(run('FAILED'),'FAILED');
 assert.equal(run('CANCELLED'),'READY_TO_PRODUCE');
 assert.deepEqual(['NEEDS_UPLOAD','READY_FOR_STYLE','READY_TO_PRODUCE','PRODUCING','NEEDS_MORE_EVIDENCE','FAILED','PREVIEW_READY','APPROVED'].map(s=>activeCard(s as never)),[1,2,3,3,3,3,4,4]);
});

test('six owner-facing stages; extra-frame preparation shows as Planning', () => {
 assert.deepEqual(SIMPLE_STAGES.map(([,label])=>label),['Planning','Building','Voice','Music','Rendering','Checking']);
 const views=stageViews({stages:[{stage:'EVIDENCE',status:'RUNNING',startedAt:null,endedAt:null,durationMs:null,detail:''},{stage:'TTS',status:'SKIPPED',startedAt:null,endedAt:null,durationMs:0,detail:''}]});
 assert.equal(views.length,6);assert.equal(views[0].status,'running');assert.equal(views[2].status,'skipped');assert.equal(views[5].status,'waiting');
});

test('failures and effort labels speak plainly', () => {
 const failed=(cause:string,stage='RENDER')=>plainFailure({input:{provider:'GLM'},error:{stage,field:'job x',cause,message:'m',suggestion:'Inspect the render job.'}} as never);
 assert.equal(failed('PAUSED_QUOTA','DIRECTOR').headline,'GLM has reached its usage limit for now.');
 assert.equal(failed('NATIVE_PROOF_EXPIRED','DIRECTOR').headline,'GLM is not connected right now.');
 assert.equal(failed('RENDER_FAILED').headline,'The production stopped while rendering.');
 assert.equal(effortLabel(null,'medium'),'Model default (Medium)');
 assert.equal(effortLabel('max'),'Maximum');
 assert.equal(effortLabel('xhigh'),'Extra high');
});
