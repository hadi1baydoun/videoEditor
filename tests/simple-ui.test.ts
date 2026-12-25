import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {UploadBody,StyleBody,ProduceBody,WatchBody,DoneBody,Step} from '../apps/web/simple/Cards.js';
import type {AutoRun,AutoSetup,DirectorChoice} from '../apps/web/simple/model.js';

const HASH='a'.repeat(64),noop=()=>{};
const frames=Array.from({length:3},(_,i)=>({id:`f${i}`,assetId:`asset-${i}`,sourceTimeUs:i*1e6,sha256:HASH}));
const setup=(patch:Partial<AutoSetup>={}):AutoSetup=>({projectId:'p',projectTitle:'TEST fixture video',evidenceClass:'REAL_OWNER_MEDIA',simpleState:'READY_TO_PRODUCE',workspacePolicy:{ownerRecordings:null,noMaskingByDefault:null,rememberedProviders:[]},style:{contentType:'TUTORIAL',targetPlatforms:['YOUTUBE'],narrationMode:'NARRATED',music:{mode:'AUTO',trackIds:[]},direction:null,audience:'General viewers',provider:'GLM',effort:null,confirmed:true,savedAt:'2026-09-30T00:00:00Z'},importJob:null,frames:{ready:true,preparing:false,failed:null,progress:null},extension:null,source:{id:'s',name:'TEST_recording.mp4',durationUs:192e6,sha256:HASH,width:1920,height:1080},rights:{id:'r',statement:'x'},privacy:{id:'pv',version:1,masks:0},packages:[{id:'pkg-1',hash:HASH,createdAt:'',frames,shared:[],auto:true}],recordings:[{id:'s',included:true,frames:{ready:true,packageId:'pkg-1'}}],limits:{maxRecordings:4,frameLimit:48,frameBudget:12},evidenceRequests:[],music:[],runs:[],...patch} as AutoSetup);
const glm:DirectorChoice={id:'GLM',label:'GLM · Z.AI Coding Plan via OpenCode',activeModel:'zai-coding-plan/glm-5.3-flash',provenModels:['zai-coding-plan/glm-5.3-flash'],efforts:['low'],remembered:false};
const run=(patch:Partial<AutoRun>={}):AutoRun=>({id:'run-1',projectId:'p',createdAt:'',updatedAt:'',status:'RUNNING',input:{provider:'GLM',packageIds:['pkg-1'],musicTrackIds:[],narrationMode:'NARRATED',targetPlatforms:['YOUTUBE'],contentType:'TUTORIAL',audience:'a',direction:null,musicMode:'AUTO',model:'zai-coding-plan/glm-5.3-flash',effort:null,authorizePreview:true},authorization:{actorKind:'TEST' as 'OWNER',authorizedAt:'',scope:'PREVIEW_RENDER_AND_CONFIGURED_TTS_ONLY',permitsPublishing:false,delegatedAgent:null},stages:[{stage:'DIRECTOR',status:'DONE',startedAt:null,endedAt:null,durationMs:4000,detail:'CREATIVE_PLAN validated'},{stage:'COMPILE',status:'RUNNING',startedAt:null,endedAt:null,durationMs:null,detail:'Deterministic edit compiler'}],counters:{directorRequests:1,directorCalls:1,semanticRepairCalls:0,evidenceExtensions:0,evidencePackages:1,compileAttempts:1,deterministicCorrections:2,deterministicRetries:0},directorCalls:[],directorRunIds:[],versionId:null,previewAssetId:null,qaReportId:null,qa:null,compile:null,evidenceExtension:null,error:null,...patch});
const html=(el:Parameters<typeof renderToStaticMarkup>[0])=>renderToStaticMarkup(el);
/** Simple cards must not leak engineering vocabulary outside the folded Technical details. */
const outsideTechnical=(markup:string)=>markup.replace(/<details class="simple-technical">[\s\S]*?<\/details>/g,'').replace(/<details class="simple-more">[\s\S]*?<\/details>/g,'');
const JARGON=/egress|compile|renderer|sha-?256|package|asset id|operation|deterministic|evidence|job/i;

test('only the open step renders its body; closed steps show a one-line summary', () => {
 const open=html(createElement(Step,{n:1,title:'Upload',open:true,summary:'x.mp4'},createElement('p',null,'BODY')));
 const closed=html(createElement(Step,{n:2,title:'Style',open:false,summary:'Tutorial for YouTube',onChange:noop},createElement('p',null,'BODY')));
 assert.match(open,/BODY/);assert.doesNotMatch(open,/simple-summary/);
 assert.doesNotMatch(closed,/BODY/);assert.match(closed,/Tutorial for YouTube/);assert.match(closed,/Change/);
});

test('upload asks for rights only when the workspace policy is off, in plain words', () => {
 const drop=html(createElement(UploadBody,{setup:setup({simpleState:'NEEDS_UPLOAD',source:null,recordings:[]}),busy:false,uploads:[],onFiles:noop,onCollection:noop,onRetry:noop,onRights:noop}));
 assert.match(drop,/Drop your recordings here/);assert.doesNotMatch(drop,/allowed to edit/);
 const rights=html(createElement(UploadBody,{setup:setup({simpleState:'NEEDS_RIGHTS'}),busy:false,uploads:[],onFiles:noop,onCollection:noop,onRetry:noop,onRights:noop}));
 assert.match(rights,/I made this recording or I’m allowed to edit it/);assert.match(rights,/Remember this for all my uploads/);
 assert.doesNotMatch(outsideTechnical(rights),JARGON);assert.doesNotMatch(rights,new RegExp(HASH));
});

test('Produce is one button with the exact provider, model and frame count beside it', () => {
 const markup=html(createElement(ProduceBody,{setup:setup(),director:glm,busy:false,onProduce:noop,onCancel:noop,onReconnect:noop,onExtend:noop,onChangeStyle:noop,onRetryFrames:noop}));
 assert.match(markup,/Produce video/);
 assert.match(markup,/GLM \(<code>zai-coding-plan\/glm-5\.3-flash<\/code>\) will receive 3 still frames from this recording to plan the edit\./);
 assert.match(markup,/Remember GLM for this workspace/);
 assert.equal((markup.match(/button-primary/g)??[]).length,1);
 assert.doesNotMatch(outsideTechnical(markup),JARGON);
 const remembered=html(createElement(ProduceBody,{setup:setup(),director:{...glm,remembered:true},busy:false,onProduce:noop,onCancel:noop,onReconnect:noop,onExtend:noop,onChangeStyle:noop,onRetryFrames:noop}));
 assert.match(remembered,/Remembered for this workspace/);assert.match(remembered,/will receive 3 still frames/);
 const offline=html(createElement(ProduceBody,{setup:setup(),director:{...glm,activeModel:null},busy:false,onProduce:noop,onCancel:noop,onReconnect:noop,onExtend:noop,onChangeStyle:noop,onRetryFrames:noop}));
 assert.match(offline,/GLM is not connected right now/);assert.match(offline,/Reconnect GLM/);
});

test('progress shows the six stages; timings and counters stay folded in Technical details', () => {
 const markup=html(createElement(ProduceBody,{setup:setup({simpleState:'PRODUCING',runs:[run()]}),director:glm,busy:false,onProduce:noop,onCancel:noop,onReconnect:noop,onExtend:noop,onChangeStyle:noop,onRetryFrames:noop}));
 for(const label of ['Planning','Building','Voice','Music','Rendering','Checking'])assert.match(markup,new RegExp(`>${label}<`));
 assert.match(markup,/Making your video — Building/);
 const visible=outsideTechnical(markup);assert.doesNotMatch(visible,/auto-timings|Director calls|deterministic/i);
 assert.match(markup,/<details class="simple-technical"><summary>Technical details<\/summary>[\s\S]*Director calls 1/);
});

test('more evidence is one plain question with one Continue', () => {
 const markup=html(createElement(ProduceBody,{setup:setup({simpleState:'NEEDS_MORE_EVIDENCE',extension:{extraFrames:4,sceneCount:2,reason:'The results table is unreadable.'},runs:[run({status:'WAITING_OWNER',evidenceExtension:{sceneIds:['S03','S04'],reason:'x'}})]}),director:glm,busy:false,onProduce:noop,onCancel:noop,onReconnect:noop,onExtend:noop,onChangeStyle:noop,onRetryFrames:noop}));
 assert.match(markup,/GLM needs 4 more frames to understand 2 scenes\. Continue\?/);
 assert.equal((markup.match(/button-primary/g)??[]).length,1);
});

test('watch offers request changes and sends approval to Video output; download appears only after approval', () => {
 const ready=run({status:'PREVIEW_READY',previewAssetId:'preview-1',qa:{status:'PASS',failures:[],warnings:0},stages:[]});
 const watch=html(createElement(WatchBody,{run:ready,busy:false,onApprove:noop,onRevise:noop}));
 // Approval moved to Video output (output versions): the owner approves the exact file made there, not the edit preview.
 assert.match(watch,/go to <strong>Video output<\/strong> below[\s\S]*approve that exact file there/);assert.match(watch,/Request changes/);assert.match(watch,/Automatic checks passed/);assert.doesNotMatch(watch,/Download video|NaN/);
 assert.doesNotMatch(html(createElement(WatchBody,{run:{...ready,createdAt:'2026-09-30T00:00:00Z',updatedAt:'2026-09-30T00:05:00Z'},busy:false,onRevise:noop})),/NaN/);
 const done=html(createElement(DoneBody,{run:{...ready,approvedAt:'2026-09-30T00:00:00Z'},title:'TEST fixture video',busy:false,onRevise:noop}));
 assert.match(done,/Approved — nothing has been published\./);assert.match(done,/download="TEST-fixture-video\.mp4"/);assert.match(done,/Download video/);
 assert.doesNotMatch(outsideTechnical(done),JARGON);
});

test('style card: pick-for-me music by default, exact model id and honest GLM effort labels under More options', () => {
 const markup=html(createElement(StyleBody,{setup:setup({style:null,music:[{id:'m1',title:'Calm',creator:'TEST',durationUs:6e7}] as AutoSetup['music']}),choices:{providers:[glm],reasoningEffort:null},models:{GLM:{provider:'GLM',models:[{id:'zai-coding-plan/glm-5.3-flash',label:'glm-5.3-flash',usable:true,reason:null,efforts:['low','high','max'],defaultEffort:null},{id:'zai-coding-plan/glm-5.2v',label:'glm-5.2v',usable:true,reason:null,efforts:[],defaultEffort:null},{id:'zai-coding-plan/glm-5.3',label:'glm-5.3',usable:false,reason:'cannot see images',efforts:[],defaultEffort:null}],listedAt:'',error:null}},busy:false,onSave:noop,onProve:noop}));
 assert.match(markup,/aria-checked="true"[^>]*>Pick for me/);
 assert.match(markup,/The app finds free instrumental music that suits this video/);
 const library=html(createElement(StyleBody,{setup:setup({style:null,music:[1,2,3].map(i=>({id:`m${i}`,title:'Calm',creator:'TEST',durationUs:6e7})) as AutoSetup['music']}),choices:{providers:[glm],reasoningEffort:null},models:{},busy:false,onSave:noop,onProve:noop}));
 assert.match(library,/The Director picks from your 3 tracks and uses only as many as the video needs/);
 // Models come from the provider's own list; the owner picks, never types.
 assert.match(markup,/<option value="zai-coding-plan\/glm-5\.3-flash" selected="">zai-coding-plan\/glm-5\.3-flash — in use<\/option>/);
 assert.match(markup,/<option value="zai-coding-plan\/glm-5\.2v">zai-coding-plan\/glm-5\.2v<\/option>/);
 assert.match(markup,/<option value="zai-coding-plan\/glm-5\.3" disabled="">zai-coding-plan\/glm-5\.3 — cannot see images<\/option>/);
 assert.doesNotMatch(markup,/Other model id|placeholder="model id"/);
 assert.match(markup,/<option value="" selected="">Model default<\/option><option value="low">Low<\/option><option value="high">High<\/option><option value="max">Maximum<\/option>/);

});
