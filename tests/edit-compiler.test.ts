import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {buildSceneManifest,gridRegion,manifestSampleRequests,MAX_EVIDENCE_FRAMES} from '../packages/understanding/scenes.js';
import {compileCreativePlan,safeText,EditCompileError} from '../packages/timeline/edit-compiler.js';
import {compileTimeline} from '../packages/timeline/compile.js';
import {CreativePlanSchema,checkCreativePlan,type PlanningManifest} from '../packages/director/plan-v2.js';
import {validate,musicCueIssues} from '../packages/director/validate.js';
import {GRID,SAMPLE_INTERVAL_US,type SourceVisualAnalysis} from '../packages/ingest/visual-analysis.js';

const sha='a'.repeat(64),sourceId=randomUUID(),projectId=randomUUID(),requestId=randomUUID();
const durationUs=60_000_000,source={id:sourceId,sha256:sha,durationUs,width:1920,height:1080};
const cells=GRID.cols*GRID.rows;
/** 60 s synthetic analysis: navigations at 10 s, 20 s and 40 s; typing in a small top-left area during 22–30 s; 30–40 s unchanging; 50–52 s blank. Activity changes four cells: counts one to three changing cells (spinner, caret, pointer) as waiting. */
function visual():SourceVisualAnalysis{
 const samples:string[]=[],blank:number[]=[],flat:string[]=[];
 for(let i=0;i*SAMPLE_INTERVAL_US<durationUs;i++){const t=i*SAMPLE_INTERVAL_US;let s='0'.repeat(cells);
  if([10e6,20e6,40e6].includes(t))s='f'.repeat(cells);
  else if(t>=22e6&&t<30e6){const a=[...s];for(const c of [GRID.cols*2+2,GRID.cols*2+3,GRID.cols*3+2,GRID.cols*3+3])a[c]='8';s=a.join('');}
  else if(t<30e6||t>=40e6){const a=[...s];for(let c=10;c<14;c++)a[GRID.cols*6+c]='5';s=a.join('');}
  if(t>=50e6&&t<52e6)blank.push(i);samples.push(s);flat.push('0'.repeat(Math.ceil(48*27/4)));}
 return {version:5,sourceSha256:sha,width:1920,height:1080,content:{x:0,y:0.1,w:1,h:0.86},chrome:{topPx:108,bottomPx:43},sampleIntervalUs:SAMPLE_INTERVAL_US,grid:{...GRID},samples,blank,flat,detailGrid:{cols:48,rows:27}};
}
const manifest=buildSceneManifest(source,visual());
const evidence=manifest.scenes.flatMap(scene=>scene.sampleTimesUs.map(t=>({id:randomUUID(),sourceId,sourceSha256:sha,artifactSha256:'b'.repeat(64),kind:'IMAGE' as const,startUs:t,endUs:t+1,rect:{x:0,y:0,w:1,h:1},summary:'frame',readable:true,inspectionRecordId:null,privacyApprovalId:randomUUID(),egressApprovalId:randomUUID()})));
const planning:PlanningManifest={format:'DIRECTOR_PLAN_V2',manifestHashes:[manifest.hash],contentRects:{[sourceId]:manifest.content},scenes:manifest.scenes.map(s=>({id:s.id,sourceId,startUs:s.startUs,endUs:s.endUs,kind:s.kind,activity:s.activity,evidenceIds:evidence.filter(e=>e.startUs>=s.startUs&&e.startUs<s.endUs).map(e=>e.id),focusTargetIds:manifest.focusTargets.filter(f=>f.sceneId===s.id).map(f=>f.id),staticUs:s.staticUs,blankUs:s.blankUs})),focusTargets:manifest.focusTargets,evidenceExtensionsUsed:0,maxEvidenceExtensions:1};
const tracks=[{id:randomUUID(),rightsId:randomUUID(),rightsStatus:'VERIFIED' as const,durationUs:30_000_000,title:'Intro'},{id:randomUUID(),rightsId:randomUUID(),rightsStatus:'VERIFIED' as const,durationUs:120_000_000,title:'Bed'}];
const context={schemaVersion:'1.0',requestId,projectId,evidenceClass:'REAL_OWNER_MEDIA',mode:'PLAN',goal:'Explain the flow',audience:'viewers',sources:[{...source,name:'Source 1'}],evidence,numericFacts:[],observations:[],narrationMode:'NARRATED',voiceId:'openrouter:test:voice',musicCandidates:tracks,policyMode:'development_personal',costEstimates:[],policyVersion:'c'.repeat(64),limits:{maxFrames:48,maxEvidenceRequests:1,maxCalls:2,maxResponseBytes:256*1024},baseVersion:null,feedback:null,planningStage:'PROPOSE',planning};
const S=(n:number)=>manifest.scenes[n].id;
const plan=(extra:Record<string,unknown>={})=>({schemaVersion:'1.0',id:randomUUID(),requestId,projectId,type:'CREATIVE_PLAN',title:'Run a backtest in 3 steps',opening:{text:'Learn to run a backtest'},closing:{text:'Now try it on your own strategy'},pacing:'BALANCED',
 scenes:[{sceneId:S(0),action:'KEEP',narration:'First open the strategy page and pick the 2 settings you need.',emphasis:[{type:'ZOOM',target:'R2C2',strength:'STRONG'},{type:'HIGHLIGHT',target:'R3C4',at:'MIDDLE'}]},
  {sceneId:S(1),action:'KEEP',narration:'Type the name of your strategy here.',emphasis:[{type:'CALLOUT',target:manifest.focusTargets.find(f=>f.sceneId===S(1))?.id??'R1C1',label:'Strategy name field with a very-long-unbreakable-word-here'},{type:'ZOOM',target:'R2C3',strength:'MEDIUM'}],caption:'Name it'},
  ...manifest.scenes.slice(2).map(s=>({sceneId:s.id,action:s.kind==='BLANK'?'REMOVE':'ACCELERATE'}))],
 music:[{musicCandidateId:tracks[0].id,fromSceneId:S(0),toSceneId:S(0),role:'INTRO'},{musicCandidateId:tracks[1].id,fromSceneId:S(1),toSceneId:manifest.scenes.at(-1)!.id}],...extra});

test('scene manifest: deterministic ids, bounded frame plan covering every scene and activity focus targets',()=>{
 assert.equal(buildSceneManifest(source,visual()).hash,manifest.hash,'same analysis → same manifest');
 assert.ok(manifest.scenes.length>=4&&manifest.scenes[0].id==='S01');
 assert.equal(manifest.scenes[0].startUs,0);assert.equal(manifest.scenes.at(-1)!.endUs,durationUs);
 for(let i=1;i<manifest.scenes.length;i++)assert.equal(manifest.scenes[i].startUs,manifest.scenes[i-1].endUs,'scenes tile the recording');
 assert.ok(manifest.scenes.every(s=>s.sampleTimesUs.length>=1),'every scene is sampled');
 assert.ok(manifestSampleRequests(manifest).length<=MAX_EVIDENCE_FRAMES);
 assert.ok(manifest.scenes.some(s=>s.startUs===20e6),'navigation at 20 s starts a scene');
 assert.ok(manifest.scenes.some(s=>s.kind==='STATIC'),'the unchanging stretch is classified');
 const typing=manifest.focusTargets.find(f=>f.rect.x<0.3&&f.rect.y<0.35);assert.ok(typing,'typing area becomes a focus target');
 assert.deepEqual(gridRegion('R1C1',{x:0,y:0.1,w:1,h:0.8}),{x:0,y:0.1,w:0.2,h:0.16});
 assert.deepEqual(gridRegion('R2C3:R3C4',{x:0,y:0,w:1,h:1}),{x:0.4,y:0.2,w:0.4,h:0.4});
 assert.equal(gridRegion('R6C1',{x:0,y:0,w:1,h:1}),null);
});

test('edit compiler: semantic plan → valid timeline with no source graph, safe text, narration and legal music, zero AI',()=>{
 const creative=CreativePlanSchema.parse(plan());
 const out=compileCreativePlan({projectId,evidenceClass:'REAL_OWNER_MEDIA',plan:creative,manifest:planning,sources:[source],narration:{mode:'NARRATED',voiceId:'openrouter:test:voice'},music:tracks,checkMusic:(cues,d)=>musicCueIssues(context as never,{musicCandidateId:null,musicCues:cues},'m',d)});
 const compiled=compileTimeline(out.timeline,[source]);
 assert.ok(out.report.invariants.every(i=>i.status==='PASS'),JSON.stringify(out.report.invariants));
 assert.equal(out.report.zeroAiCalls,true);
 assert.ok(!(out.timeline.operations??[]).some(op=>op.op.startsWith('source.')||op.dependsOn.length),'no renderer graph');
 assert.equal(compiled.durationUs,out.report.outputDurationUs);
 assert.equal(out.timeline.title,'Run a backtest in three steps','numbers become words');
 assert.ok(out.production.segments[0].text.includes('two settings'));
 assert.ok((out.timeline.operations??[]).some(op=>op.op==='text.title'&&(op.params as {startUs:number}).startUs===0));
 assert.ok((out.timeline.operations??[]).some(op=>op.op==='text.cta'&&(op.params as {endUs:number}).endUs===compiled.durationUs));
 // Without known element boundaries a callout is never drawn on a guess; it becomes a close view.
 assert.ok(!(out.timeline.operations??[]).some(op=>op.op==='visual.callout')&&out.report.corrections.some(c=>c.code==='MARK_AS_CLOSE_VIEW'&&c.path==='scene S02 emphasis 1'),'callout without element boundaries → close view');
 assert.ok(out.timeline.segments.every(s=>s.rate>=1&&s.rate<=4));
 assert.ok(!out.timeline.segments.some(s=>s.inUs<52e6&&s.outUs>50e6&&s.rate<3),'blank screen is cut or ≥3×');
 const cues=out.production.musicCues??[];assert.ok(cues.length>=2,'multi-track music');assert.equal(cues[0].outputStartUs,0);assert.equal(cues.at(-1)!.outputEndUs,compiled.durationUs);
 assert.ok(out.production.segments.every((s,i,a)=>s.outputEndUs<=compiled.durationUs&&(i===0||s.outputStartUs>=a[i-1].outputEndUs)));
});

test('edit compiler: conflicting effects are resolved deterministically and recorded, long narration lengthens footage',()=>{
 const long='This is a deliberately long narration line that keeps talking about the screen for a very long time so that the accelerated scenes must slow down to give the voice enough room to finish speaking clearly';
 const creative=CreativePlanSchema.parse(plan({pacing:'BRISK',scenes:[{sceneId:S(0),action:'KEEP',emphasis:[{type:'ZOOM',target:'R2C2'},{type:'ZOOM',target:'R4C4'},{type:'HIGHLIGHT',target:'R1C1:R5C5'}]},...manifest.scenes.slice(1).map(s=>({sceneId:s.id,action:'ACCELERATE',narration:s.id===S(2)?long:null}))]}));
 const a=compileCreativePlan({projectId,evidenceClass:'REAL_OWNER_MEDIA',plan:creative,manifest:planning,sources:[source],narration:{mode:'NARRATED',voiceId:'v'},music:[]});
 const b=compileCreativePlan({projectId,evidenceClass:'REAL_OWNER_MEDIA',plan:creative,manifest:planning,sources:[source],narration:{mode:'NARRATED',voiceId:'v'},music:[]});
 assert.deepEqual(a,b,'deterministic');
 const codes=a.report.corrections.map(c=>c.code);
 assert.ok(a.report.corrections.some(c=>c.code==='MARK_AS_CLOSE_VIEW'&&c.path==='scene S01 emphasis 3'),'broad outline → close view');assert.ok(codes.some(c=>c==='EFFECT_SHIFTED'||c==='CAMERA_CONFLICT_DROPPED'));
 assert.ok(codes.includes('ACCELERATION_REDUCED_FOR_NARRATION'),codes.join(','));
 const measured=compileCreativePlan({projectId,evidenceClass:'REAL_OWNER_MEDIA',plan:creative,manifest:planning,sources:[source],narration:{mode:'NARRATED',voiceId:'v',measuredUs:{[a.production.segments[0].text]:9_000_000}},music:[]});
 const seg=measured.production.segments[0];assert.ok(seg.outputEndUs-seg.outputStartUs>=9_000_000,'window fits the measured audio');
});

test('V2 validation: fatal semantic ids justify a repair; compile problems never do',()=>{
 const good=validate(context,plan());assert.equal(good.ok,true,JSON.stringify(!good.ok&&good.issues));
 if(good.ok){assert.ok(good.corePlan&&good.production&&good.compileReport);}
 const bad=validate(context,plan({scenes:[{sceneId:'S99',action:'KEEP',narration:'Hello'}]}));assert.equal(bad.ok,false);if(!bad.ok){assert.equal(bad.repairable,true);assert.ok(bad.issues.some(i=>i.code==='UNKNOWN_SCENE'));}
 const claim=validate(context,plan({scenes:[{sceneId:S(0),action:'KEEP',narration:'This shows the win rate'}]}));assert.equal(claim.ok,false);
 const unknownTarget=checkCreativePlan(context as never,planning,CreativePlanSchema.parse(plan({scenes:[{sceneId:S(0),action:'KEEP',narration:'Look',emphasis:[{type:'ZOOM',target:'NOPE'}]}]})));
 assert.ok(unknownTarget.some(i=>i.code==='UNKNOWN_TARGET'&&!i.fatal),'unknown targets are dropped, not repaired');
 const ext=validate({...context,planning:{...planning,evidenceExtensionsUsed:1}},{schemaVersion:'1.0',id:randomUUID(),requestId,projectId,type:'EVIDENCE_EXTENSION',sceneIds:[S(0)],reason:'more'});assert.equal(ext.ok,false,'only one evidence extension');
 assert.equal(safeText('50% in 3.5 s'),'fifty percent in three point five s');
 assert.throws(()=>compileCreativePlan({projectId,evidenceClass:'REAL_OWNER_MEDIA',plan:CreativePlanSchema.parse(plan({scenes:[{sceneId:S(0),action:'REMOVE'}]})),manifest:{...planning,scenes:planning.scenes.slice(0,1)},sources:[source],narration:{mode:'NO_NARRATION',voiceId:null},music:[]}),EditCompileError);
});
