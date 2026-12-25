import type {Source,EditPlan} from './contracts.js';
import {AppError} from './contracts.js';

/** Engineering test actor only. No inferred owner story, observation or approval. */
export const fixtureStyles = ['basic', 'motion', 'tutorial', 'introduction', 'strategy'] as const;
export type FixtureStyle = typeof fixtureStyles[number];
export function fixturePlan(projectId:string,source:Source,style:FixtureStyle='basic', additionalSources:Source[]=[]):EditPlan {
 if(!fixtureStyles.includes(style))throw new AppError('INVALID_FIXTURE_STYLE','Choose a registered synthetic fixture treatment.');
 const duration=Math.min(source.durationUs,5e6);
 const base:EditPlan={schemaVersion:'1.0',projectId,evidenceClass:'TEST_FIXTURE',title:'Local renderer validation',segments:[{assetId:source.id,inUs:0,outUs:duration,rate:1}],highlights:[{startUs:0,endUs:duration,rect:{x:.63,y:.38,w:.23,h:.29},color:'amber'}],width:1280,height:720,fps:30};
 if(style==='basic')return base;
 if(['tutorial','introduction','strategy'].includes(style))return breadthPlan(projectId,source,style as 'tutorial'|'introduction'|'strategy',additionalSources);
 if(source.durationUs<6e6)throw new AppError('FIXTURE_TOO_SHORT','The motion fixture requires the complete six-second synthetic source.');
 const assetId=source.id,region={space:'source_normalized' as const,transformVersion:'1' as const,x:.63,y:.38,w:.23,h:.29};
 return {...base,title:'Synthetic motion and source timing',highlights:[],operations:[
  {id:'opening',op:'source.trim',version:1,dependsOn:[],params:{clipId:'opening',assetId,inUs:0,outUs:2e6}},
  {id:'hold',op:'source.hold',version:1,dependsOn:[],params:{clipId:'hold',assetId,atUs:2e6,durationUs:1e6}},
  {id:'tail',op:'source.trim',version:1,dependsOn:[],params:{clipId:'tail',assetId,inUs:2e6,outUs:6e6}},
  {id:'fast',op:'source.speed',version:1,dependsOn:['tail'],params:{inputClipId:'tail',clipId:'fast',rate:{num:2,den:1}}},
  {id:'order',op:'source.concat',version:1,dependsOn:['opening','hold','fast'],params:{clipIds:['opening','hold','fast']}},
  {id:'fade',op:'transition.fade',version:1,dependsOn:['order'],params:{afterClipId:'opening',durationUs:200000}},
  {id:'slide',op:'transition.slide',version:1,dependsOn:['order'],params:{afterClipId:'hold',durationUs:200000,direction:'left'}},
  {id:'title',op:'text.title',version:1,dependsOn:[],params:{startUs:0,endUs:2e6,content:{kind:'CREATIVE',text:'Explore the synthetic interface'}}},
  {id:'label',op:'text.lower_third',version:1,dependsOn:[],params:{startUs:0,endUs:4.6e6,content:{kind:'CREATIVE',text:'Test fixture · hold, speed and transitions'}}},
  {id:'highlight',op:'visual.highlight',version:1,dependsOn:[],params:{startUs:0,endUs:1.6e6,assetId,rect:region,color:'amber'}},
  {id:'zoom',op:'visual.zoom',version:1,dependsOn:[],params:{startUs:3e6,endUs:4.6e6,assetId,rect:region,fromScale:1,toScale:1.5}},
 ]};
}

/** Deliberately different engineering treatments, never an inferred owner strategy. */
function breadthPlan(projectId:string,source:Source,style:'tutorial'|'introduction'|'strategy',additional:Source[]):EditPlan {
 if(source.durationUs<3e6)throw new AppError('FIXTURE_TOO_SHORT','Style breadth needs at least three seconds of labelled synthetic source.');
 const length=Math.min(source.durationUs,6e6),assetId=source.id,full={space:'source_normalized' as const,transformVersion:'1' as const,x:0,y:0,w:1,h:1};
 const plan:EditPlan={schemaVersion:'1.0',projectId,evidenceClass:'TEST_FIXTURE',title:style==='tutorial'?'Synthetic tutorial':style==='introduction'?'Synthetic product introduction':'Synthetic strategy review',segments:[{assetId,inUs:0,outUs:length,rate:1}],highlights:[],width:1280,height:720,fps:30,operations:[]};
 const third=Math.floor(length/3/1e6*30)/30*1e6, first=Math.round(third),second=Math.round(third*2);
 if(style==='tutorial') {
  plan.operations=[
   {id:'setup',op:'text.chapter',version:1,dependsOn:[],params:{startUs:0,endUs:first,content:{kind:'CREATIVE',text:'Begin with the setup'}}},
   {id:'inspect',op:'text.chapter',version:1,dependsOn:[],params:{startUs:first,endUs:second,content:{kind:'CREATIVE',text:'Inspect the visible controls'}}},
   {id:'read',op:'text.chapter',version:1,dependsOn:[],params:{startUs:second,endUs:length,content:{kind:'CREATIVE',text:'Leave time to read the result'}}},
   {id:'focus',op:'visual.highlight',version:1,dependsOn:[],params:{assetId,startUs:first,endUs:second,rect:{...full,x:.23,y:.26,w:.71,h:.58},color:'amber'}},
  ];
 } else if(style==='introduction') {
  plan.operations=[
   {id:'welcome',op:'text.title',version:1,dependsOn:[],params:{startUs:0,endUs:length,content:{kind:'CREATIVE',text:'Explore a reviewable workflow'}}},
   {id:'overview',op:'text.lower_third',version:1,dependsOn:[],params:{startUs:0,endUs:second,content:{kind:'CREATIVE',text:'Choose inputs, inspect context, review the result'}}},
   {id:'invite',op:'text.cta',version:1,dependsOn:[],params:{startUs:second,endUs:length,content:{kind:'CREATIVE',text:'Open the details before deciding'}}},
   {id:'reveal',op:'motion.keyframes',version:1,dependsOn:[],params:{assetId,startUs:0,endUs:length,keys:[{atUs:0,rect:full},{atUs:length,rect:{...full,x:.2,y:.12,w:.78,h:.78}}]}},
  ];
 } else {
  const companion=additional.find(s=>s.id!==assetId&&s.durationUs>=first)??source;
  if(companion.id!==assetId)plan.segments.push({assetId:companion.id,inUs:0,outUs:first,rate:1});
  const total=length+(companion.id!==assetId?first:0);
  plan.operations=[
   {id:'context',op:'text.title',version:1,dependsOn:[],params:{startUs:0,endUs:total,content:{kind:'CREATIVE',text:'Inspect the setup and its limits'}}},
   {id:'caution',op:'text.lower_third',version:1,dependsOn:[],params:{startUs:0,endUs:total,content:{kind:'CREATIVE',text:'Synthetic illustration · no outcome is inferred'}}},
   {id:'compare',op:'layout.split',version:1,dependsOn:[],params:{startUs:first,endUs:second,panels:[{clipId:'segment-0',rect:full,box:{x:.02,y:.2,w:.46,h:.5}},{clipId:companion.id===assetId?'segment-0':'segment-1',rect:full,box:{x:.52,y:.2,w:.46,h:.5}}]}},
  ];
 }
 return plan;
}
