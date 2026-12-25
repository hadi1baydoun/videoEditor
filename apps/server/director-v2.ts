import type {Store} from '../../packages/core/store.js';
import {AppError} from '../../packages/core/contracts.js';
import type {RequestContext} from '../../packages/director/schemas.js';
import {PlanningManifestSchema,NARRATION_WORDS_PER_SECOND,type PlanningManifest} from '../../packages/director/plan-v2.js';
import {buildSceneManifest,type SceneManifest} from '../../packages/understanding/scenes.js';
import type {SourceVisualAnalysis} from '../../packages/ingest/visual-analysis.js';
import {resolvePlanningVoice} from '../../packages/voice/activation.js';
import type {VoiceObservation} from '../../packages/voice/preflight.js';
import {musicPlanningMetadata} from './music.js';

type ContextSource={id:string;sha256:string;durationUs:number;width:number;height:number};
/** The deterministic scene manifest for one source (the same one the evidence sampling plan used). */
export function sourceSceneManifest(store:Store,source:ContextSource):SceneManifest{
 const visual=(source as {visual?:SourceVisualAnalysis}).visual??store.visualAnalysis(source.sha256)??undefined;
 return buildSceneManifest(source,visual&&visual.sourceSha256===source.sha256?visual:undefined);
}
/** Generic TTS voice (OpenRouter, …) when configured with its local key; ElevenLabs activation voices stay credit-metered. */
export function planningVoiceInfo(store:Store,observation:VoiceObservation|null,ttsRoot:string){
 const voice=resolvePlanningVoice(store,observation,ttsRoot);
 return voice&&'generic'in voice&&voice.generic?{voiceId:voice.voiceId,provider:voice.provider as string,model:voice.model,generic:true as const}:voice?{voiceId:voice.voiceId,provider:'elevenlabs',model:'',generic:false as const}:null;
}
/** Seconds a KEEP scene is on screen (blank cut, long unchanging stretches sped up as the compiler does), the
 * narration words that fit in it and how many emphasis effects fit. The Director plans against these instead of guessing. */
export function sceneBudget(scene:{startUs:number;endUs:number;staticUs:{startUs:number;endUs:number}[];blankUs:{startUs:number;endUs:number}[]}){
 const sum=(list:{startUs:number;endUs:number}[],min=0)=>list.filter(i=>i.endUs-i.startUs>=min).reduce((n,i)=>n+i.endUs-i.startUs,0);
 const blank=sum(scene.blankUs,500_000),stillLong=sum(scene.staticUs,3_000_000),us=Math.max(0,scene.endUs-scene.startUs-blank-stillLong*(1-1/2.5)),seconds=Math.round(us/1e5)/10;
 return {seconds,maxNarrationWords:Math.max(0,Math.floor((seconds-0.8)*NARRATION_WORDS_PER_SECOND)),maxEffects:seconds<2.5?0:seconds<5?1:seconds<9?2:3};
}
export interface V2Extras{planning:PlanningManifest;musicCandidates:RequestContext['musicCandidates'];narration:NonNullable<RequestContext['narrationAvailability']>;observations:RequestContext['observations']}
/** Director Plan V2 context: scenes/focus targets from local analysis, the attached frames placed in their scenes, music
 * metadata, provider-neutral narration readiness and the owner's frame notes the owner chose to share with this provider. */
export function v2Context(store:Store,projectId:string,input:{narrationMode:'NO_NARRATION'|'NARRATED';evidenceExtensionsUsed:number},sources:ContextSource[],evidence:RequestContext['evidence'],musicCandidates:RequestContext['musicCandidates'],shared:{observations:Array<{id:string;evidenceId:string;text:string;status:'VERIFIED'|'UNVERIFIED'|'CONTRADICTORY';inspectionRecordId:string}>},voice:ReturnType<typeof planningVoiceInfo>):V2Extras{
 const manifests=sources.map(source=>sourceSceneManifest(store,source)),images=evidence.filter(e=>e.kind==='IMAGE');
 const multi=manifests.length>1,scenes=manifests.flatMap((m,sourceIndex)=>m.scenes.map(scene=>({id:multi?`S${sourceIndex+1}${scene.id.slice(1)}`:scene.id,original:scene.id,m,scene})));
 if(scenes.length>160)throw new AppError('SCENE_LIMIT','The selected sources have too many scenes for one plan; choose fewer sources.',409);
 const rename=new Map(scenes.map(s=>[`${s.m.sourceId}:${s.original}`,s.id]));
 const planning=PlanningManifestSchema.parse({format:'DIRECTOR_PLAN_V2',manifestHashes:manifests.map(m=>m.hash),contentRects:Object.fromEntries(manifests.map(m=>[m.sourceId,m.content])),
  scenes:scenes.map(({id,m,scene})=>({id,sourceId:m.sourceId,startUs:scene.startUs,endUs:scene.endUs,kind:scene.kind,activity:scene.activity,evidenceIds:images.filter(e=>e.sourceId===m.sourceId&&(e.startUs>=scene.startUs&&e.startUs<scene.endUs||scene.sampleTimesUs.includes(e.startUs))).map(e=>e.id).slice(0,48),focusTargetIds:m.focusTargets.filter(f=>f.sceneId===scene.id).map(f=>f.id.replace(scene.id,id)),staticUs:scene.staticUs.slice(0,40),blankUs:scene.blankUs.slice(0,40),...sceneBudget(scene)})),
  focusTargets:manifests.flatMap(m=>m.focusTargets.map(f=>{const sceneId=rename.get(`${m.sourceId}:${f.sceneId}`)!;return {...f,id:f.id.replace(f.sceneId,sceneId),sceneId};})).slice(0,480),
  evidenceExtensionsUsed:input.evidenceExtensionsUsed,maxEvidenceExtensions:1});
 const music=musicCandidates.map(candidate=>{try{return {...candidate,...musicPlanningMetadata(store,projectId,candidate.id)};}catch{return candidate;}});
 const narration=input.narrationMode==='NO_NARRATION'?{status:'UNAVAILABLE' as const,provider:null,voiceId:null,creditMetered:false,detail:'This request is silent by choice.'}:voice?{status:'READY' as const,provider:voice.provider,voiceId:voice.voiceId,creditMetered:!voice.generic,detail:voice.generic?`Narration is available through ${voice.provider} (${voice.model}); write narration freely.`:'Narration uses the owner-activated ElevenLabs voice; each generation needs its credit permit.'}:{status:'UNAVAILABLE' as const,provider:null,voiceId:null,creditMetered:false,detail:'No TTS provider is configured with its local key.'};
 const ids=new Set(images.map(e=>`${e.id}:${e.inspectionRecordId}`));
 const observations=shared.observations.filter(o=>ids.has(`${o.evidenceId}:${o.inspectionRecordId}`)).slice(0,256).map(o=>({id:o.id,evidenceId:o.evidenceId,text:o.text.slice(0,2000),status:o.status,inspectionRecordId:o.inspectionRecordId,kind:'VISUAL_OBSERVATION' as const}));
 return {planning,musicCandidates:music,narration,observations};
}
