import {ChunkContextSchema,ChunkSummaryContentSchema,ReviewedChunkSummarySchema} from '../understanding/chunk-contracts.js';
import {z} from 'zod';
import {SceneSettingsSchema} from '../scenes/contracts.js';
import {editPlan,rect} from '../core/contracts.js';
import {operationRegistry} from '../timeline/registry.js';
import {ReviewedBriefContextSchema} from '../brief/contracts.js';
import {CreativePlanSchema,EvidenceExtensionSchema,PlanningManifestSchema} from './plan-v2.js';

export const DIRECTOR_SCHEMA_VERSION='1.0' as const;
/** Canonical PROPOSE card contract: one source for the response schema, the generation instructions and the repair text. */
export const PROPOSAL_CARD_CONTRACT=Object.freeze({
 treatmentNotes:{min:1,max:12,rule:'at least one treatment note describing the intended treatment'},
 shortConcepts:{min:0,max:5,rule:'shortConcepts may be an empty list when no evidence-backed short concept fits'},
 targetPlatforms:{min:1,max:5,rule:'targetPlatforms must be the requested platforms from creativeContext.targetPlatforms'},
});
const uuid=z.string().uuid(),hash=z.string().regex(/^[a-f0-9]{64}$/),us=z.number().int().nonnegative().max(12*3600_000_000),short=z.string().min(1).max(2000),refs=z.array(uuid).min(1).max(32);
/** Deterministic screen facts from local analysis (not a provider claim). */
export const ScreenSchema=z.object({contentRect:z.object({x:z.number().min(0).max(1),y:z.number().min(0).max(1),w:z.number().gt(0).max(1),h:z.number().gt(0).max(1)}).strict(),sceneChangesUs:z.array(us).max(400),blankIntervalsUs:z.array(z.object({startUs:us,endUs:us}).strict()).max(100),staticIntervalsUs:z.array(z.object({startUs:us,endUs:us}).strict()).max(200)}).strict();
export const SourceSchema=z.object({id:uuid,name:z.string().max(512),sha256:hash,durationUs:us.positive(),width:z.number().int().positive().max(16384),height:z.number().int().positive().max(16384),screen:ScreenSchema.optional()}).strict();
export const EvidenceSchema=z.object({id:uuid,sourceId:uuid,sourceSha256:hash,artifactSha256:hash,kind:z.enum(['IMAGE','STRUCTURED_RESULT','CAPTURE_EVENT']),startUs:us,endUs:us,rect:rect.nullable(),summary:z.string().max(2000),readable:z.boolean(),inspectionRecordId:uuid.nullable(),privacyApprovalId:uuid.nullable(),egressApprovalId:uuid.nullable()}).strict();
export const NumericFactSchema=z.object({id:uuid,kind:z.enum(['IMAGE_OBSERVATION','STRUCTURED_RESULT','CAPTURE_EVENT']),subjectKey:z.string().min(1).max(160),evidenceClass:z.enum(['TEST_FIXTURE','REAL_OWNER_MEDIA']),value:z.string().max(80).nullable(),unit:z.string().min(1).max(80),scope:z.string().min(1).max(500),sourceSha256:hash,artifactSha256:hash,status:z.enum(['READABLE','UNREADABLE','NOT_INSPECTED','CONTRADICTORY']),inspectionRecordId:uuid.nullable()}).strict();
export const ObservationSchema=z.object({id:uuid,evidenceId:uuid,text:short,status:z.enum(['VERIFIED','UNVERIFIED','CONTRADICTORY']),inspectionRecordId:uuid.nullable(),kind:z.enum(['VISUAL_OBSERVATION','STRUCTURED_RESULT','CAPTURE_EVENT'])}).strict();
const sourceRange={sourceId:uuid,inUs:us,outUs:us};
export const TrimOperation=z.object({op:z.literal('source.trim'),version:z.literal(1),params:z.object({assetId:uuid,inUs:us,outUs:us}).strict(),evidenceIds:refs}).strict();
export const HighlightOperation=z.object({op:z.literal('visual.highlight'),version:z.literal(1),params:z.object({startUs:us,endUs:us,rect,color:z.enum(['amber','blue','white'])}).strict(),evidenceIds:refs}).strict();
export const OperationSchema=z.discriminatedUnion('op',[TrimOperation,HighlightOperation]);
export type Operation=z.infer<typeof OperationSchema>;
const claimBase={id:uuid,text:short,evidenceIds:refs};
/** Bounds for sectional music cues: several licensed tracks placed on the output clock (intro sting, per-section beds, outro). */
export const MUSIC_CUE_LIMITS=Object.freeze({maxCues:12,maxCrossfadeUs:3_000_000,minGainDb:-30,maxGainDb:0,defaultGainDb:-18,maxFadeUs:5_000_000,defaultFadeInUs:500_000,defaultFadeOutUs:800_000,minCueUs:500_000});
/** One placed piece of a supplied music candidate. gainDb is relative to the loudness-normalized track; the whole music stem is then ducked 16 dB under narration or loudness-normalized when silent. */
export const MusicCueSchema=z.object({id:uuid,musicCandidateId:uuid,outputStartUs:us,outputEndUs:us.positive(),sourceOffsetUs:us.default(0),gainDb:z.number().min(MUSIC_CUE_LIMITS.minGainDb).max(MUSIC_CUE_LIMITS.maxGainDb).default(MUSIC_CUE_LIMITS.defaultGainDb),fadeInUs:z.number().int().min(0).max(MUSIC_CUE_LIMITS.maxFadeUs).default(MUSIC_CUE_LIMITS.defaultFadeInUs),fadeOutUs:z.number().int().min(0).max(MUSIC_CUE_LIMITS.maxFadeUs).default(MUSIC_CUE_LIMITS.defaultFadeOutUs)}).strict();
export type MusicCue=z.infer<typeof MusicCueSchema>;
/** Optional so that productions recorded before cues existed keep their exact hash; absent and [] both mean "no cues". */
const musicCues=z.array(MusicCueSchema).max(MUSIC_CUE_LIMITS.maxCues).optional();
/** Cues are authoritative scoring; a plan chooses either one whole-video bed (musicCandidateId) or cues, never both. */
export const musicSelectionExclusive=(value:{musicCandidateId:string|null;musicCues?:unknown[]})=>!(value.musicCandidateId&&value.musicCues?.length);
const MUSIC_EXCLUSIVE='Choose either one whole-video music bed (musicCandidateId) or sectional musicCues with musicCandidateId null, never both.';
export const ProductionSchema=z.object({narrationMode:z.enum(['NO_NARRATION','NARRATED']),voiceId:z.string().min(1).max(128).nullable(),segments:z.array(z.object({id:uuid,text:short,claimIds:z.array(uuid).max(8),outputStartUs:us,outputEndUs:us.positive()}).strict()).max(100),musicCandidateId:uuid.nullable(),musicCues}).strict().refine(musicSelectionExclusive,MUSIC_EXCLUSIVE).refine(value=>value.narrationMode==='NO_NARRATION'?value.voiceId===null&&value.segments.length===0:value.voiceId!==null&&value.segments.length>0,'Silent output has no voice or narration; narrated output needs a configured voice and segments.');
export type Production=z.infer<typeof ProductionSchema>;
export const ClaimSchema=z.discriminatedUnion('kind',[
 z.object({...claimBase,kind:z.literal('NUMERIC'),evidenceClass:z.enum(['TEST_FIXTURE','REAL_OWNER_MEDIA']),subjectKey:z.string().min(1).max(160),value:z.string().max(80),unit:z.string().min(1).max(80),scope:z.string().min(1).max(500)}).strict(),
 z.object({...claimBase,kind:z.literal('OBSERVATION'),observationId:uuid}).strict(),
]);
export const TargetPlatformSchema=z.enum(['YOUTUBE','FACEBOOK','INSTAGRAM','TIKTOK','X']);
export const ContentKindSchema=z.enum(['TUTORIAL','INTRODUCTION','STRATEGY_DEMO','OTHER']);
export const AnswerSchema=z.object({questionId:uuid,alternativeIndex:z.number().int().min(0).max(2).nullable(),text:z.string().trim().min(1).max(1000)}).strict();
export const ContinuationSchema=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('ACCEPT_PROPOSAL'),runId:uuid,responseHash:hash}).strict(),
 z.object({kind:z.literal('REQUEST_PROPOSAL_CHANGES'),runId:uuid,responseHash:hash,feedback:z.string().trim().min(1).max(20000)}).strict(),
 z.object({kind:z.literal('SELECT_SHORT_CONCEPT'),runId:uuid,responseHash:hash,conceptIndex:z.number().int().min(0).max(4),conceptHash:hash,durationLimitUs:z.number().int().min(5_000_000).max(180_000_000)}).strict(),
 z.object({kind:z.literal('ANSWER_QUESTIONS'),runId:uuid,responseHash:hash,answers:z.array(AnswerSchema).min(1).max(3)}).strict(),
 z.object({kind:z.literal('MORE_EVIDENCE'),runId:uuid,responseHash:hash}).strict(),
 z.object({kind:z.literal('QUOTA_RESUME'),runId:uuid,confirmedQuotaResolved:z.literal(true)}).strict(),
 z.object({kind:z.literal('ELIGIBLE_SWITCH'),runId:uuid,confirmedEligibleSwitch:z.literal(true)}).strict(),
]);
export const PreferenceChoiceSchema=z.discriminatedUnion('key',[
 z.object({key:z.literal('PACING'),value:z.enum(['SLOWER','BALANCED','FASTER'])}).strict(),
 z.object({key:z.literal('INTRO_LENGTH'),value:z.enum(['SHORTER','BALANCED','MORE_CONTEXT'])}).strict(),
 z.object({key:z.literal('CONTEXT_DENSITY'),value:z.enum(['LESS','BALANCED','MORE'])}).strict(),
 z.object({key:z.literal('MOTION_AMOUNT'),value:z.enum(['RESTRAINED','BALANCED','MORE'])}).strict(),
]);
export const VoicePlanningSchema=z.object({observedAt:z.iso.datetime().nullable(),status:z.enum(['UNAVAILABLE','STALE','OBSERVED_PERMIT_REQUIRED','READY_NOT_CREDIT_METERED']),provider:z.string().max(40).optional(),modelId:z.string().max(128).nullable(),creditMultiplier:z.number().positive().nullable(),remainingAccountCredits:z.number().int().nonnegative().nullable(),remainingMonthlyCredits:z.number().int().nonnegative().nullable(),unit:z.literal('CREDITS'),generationAuthorized:z.literal(false),settings:z.object({stability:z.literal(.5),similarityBoost:z.literal(.75),style:z.literal(0),useSpeakerBoost:z.literal(true),speed:z.literal(1)}).strict(),pronunciationVersion:z.literal('default-v1')}).strict();
/** Provider-neutral narration readiness for planning: any configured TTS provider (OpenRouter, ElevenLabs, …). */
export const NarrationAvailabilitySchema=z.object({status:z.enum(['READY','UNAVAILABLE']),provider:z.string().max(40).nullable(),voiceId:z.string().max(128).nullable(),creditMetered:z.boolean(),detail:z.string().max(300)}).strict();
export const AcceptedProposalSchema=z.object({runId:uuid,responseId:uuid,responseHash:hash,title:z.string().min(1).max(160),voiceId:z.string().max(128).nullable(),musicCandidateId:uuid.nullable(),musicCues,narration:z.array(z.object({text:short,claimId:uuid.nullable()}).strict()).max(100),claims:z.array(ClaimSchema).max(50),storyBeats:z.array(z.object({...sourceRange,description:short,evidenceIds:refs}).strict()).max(50),durationRangeUs:z.object({min:us,max:us}).strict()}).strict();
export const ShortConceptSchema=z.object({title:z.string().min(1).max(160),purpose:short,sourceIds:z.array(uuid).min(1).max(10),evidenceIds:refs}).strict();
export const SemanticShortSchema=z.object({kind:z.literal('SEMANTIC_SHORT'),parentRunId:uuid,parentResponseId:uuid,parentResponseHash:hash,parentVersionId:uuid.nullable(),conceptIndex:z.number().int().min(0).max(4),conceptHash:hash,concept:ShortConceptSchema,durationLimitUs:z.number().int().min(5_000_000).max(180_000_000),requiredClaims:z.array(ClaimSchema).max(50),requiredContextNotes:z.array(short).max(20),approvalPolicy:z.literal('NEW_PLAN_SCRIPT_CONTENT_AND_SPEND_APPROVALS')}).strict();
export const ReviewCommentSchema=z.object({id:uuid,versionId:uuid,versionHash:hash,timeUs:us,message:z.string().min(1).max(4000),region:rect.nullable(),regionSpace:z.literal('OUTPUT_NORMALIZED'),sources:z.array(z.object({sourceId:uuid,timeUs:us,clipId:z.string().max(100).nullable(),kind:z.string().max(80)}).strict()).min(1).max(8)}).strict();
/** Additive: a REVIEW of timestamped frames extracted from one exact rendered version file (VF-062). */
export const RenderedReviewSchema=z.object({kind:z.literal('RENDERED_OUTPUT_SEMANTIC_QA'),versionId:uuid,versionHash:hash,renderSourceId:uuid,renderSha256:hash,packageId:uuid,packageHash:hash,frameEvidenceIds:z.array(uuid).min(1).max(48),masking:z.literal('PRIVACY_MASKS_BAKED_INTO_RENDER'),instructions:short}).strict();
export const ContextSchema=z.object({
 schemaVersion:z.literal(DIRECTOR_SCHEMA_VERSION),requestId:uuid,projectId:uuid,evidenceClass:z.enum(['TEST_FIXTURE','REAL_OWNER_MEDIA']),mode:z.enum(['PLAN','REVISE','REVIEW']),goal:short,audience:z.string().max(500),
 sources:z.array(SourceSchema).min(1).max(50),evidence:z.array(EvidenceSchema).max(256),numericFacts:z.array(NumericFactSchema).max(256),observations:z.array(ObservationSchema).max(256),
 narrationMode:z.enum(['NO_NARRATION','NARRATED']).default('NARRATED'),voiceId:z.string().min(1).max(128).nullable(),musicCandidates:z.array(z.object({id:uuid,rightsStatus:z.enum(['VERIFIED','INFORMATIONAL']),rightsId:uuid.nullable(),durationUs:us.positive().optional(),title:z.string().max(200).optional(),creator:z.string().max(200).optional(),tags:z.array(z.string().max(40)).max(12).optional(),license:z.string().max(120).optional(),attributionRequired:z.boolean().optional()}).strict()).max(12)/* = MAX_V2_MUSIC_POOL (apps/server/director.ts) */,policyMode:z.enum(['development_personal','commercial_publish']).optional(),
 costEstimates:z.array(z.object({id:uuid,amountMicrousd:z.number().int().nonnegative().max(1_000_000_000),basisEvidenceIds:refs}).strict()).max(20),
 functionData:z.object({claims:z.array(z.object({id:uuid,factIds:refs}).strict()).max(256),series:z.array(z.object({id:uuid,factIds:refs}).strict()).max(64)}).strict().optional(),
 brand:z.object({wordmark:z.string().min(1).max(60),primary:z.string().regex(/^#[a-fA-F0-9]{6}$/),accent:z.string().regex(/^#[a-fA-F0-9]{6}$/),background:z.string().regex(/^#[a-fA-F0-9]{6}$/),text:z.string().regex(/^#[a-fA-F0-9]{6}$/)}).strict().optional(),
 chunk:ChunkContextSchema.nullable().optional(),chunkSummaries:z.array(ReviewedChunkSummarySchema).max(24).optional(),
 planningStage:z.enum(['PROPOSE','COMPILE_ACCEPTED_PROPOSAL','SUMMARIZE_CHUNK']).optional(),acceptedProposal:AcceptedProposalSchema.nullable().optional(),continuation:ContinuationSchema.nullable().optional(),
 priorProposal:AcceptedProposalSchema.nullable().optional(),
 semanticShort:SemanticShortSchema.nullable().optional(),
 continuationDepth:z.number().int().min(0).max(12).optional(),answeredQuestions:z.array(z.object({questionId:uuid,question:short,answer:z.string().min(1).max(1000)}).strict()).max(12).optional(),
 creativeContext:z.object({targetPlatforms:z.array(TargetPlatformSchema).min(1).max(5),contentType:ContentKindSchema,preferences:z.array(z.object({id:uuid,revision:z.number().int().positive(),choice:PreferenceChoiceSchema,origin:z.enum(['EXPLICIT','INFERRED']),confidence:z.enum(['OWNER_STATED','LOW'])}).strict()).max(4),voice:VoicePlanningSchema.nullable()}).strict().optional(),
 reviewComments:z.array(ReviewCommentSchema).max(20).optional(),
 renderedReview:RenderedReviewSchema.nullable().optional(),
 brief:ReviewedBriefContextSchema.nullable().optional(),
 localCandidates:z.array(z.object({sourceId:uuid,kind:z.enum(['STATIC','SILENCE','SCENE_CHANGE']),startUs:us,endUs:us,classification:z.literal('HEURISTIC'),action:z.literal('REVIEW_ONLY')}).strict()).max(256).optional(),
 coverage:z.array(z.object({sourceId:uuid,packageId:uuid,sampledFrameTimesUs:z.array(us).max(256),inspectedFrameTimesUs:z.array(us).max(256),uninspectedSpans:z.array(z.object({startUs:us,endUs:us}).strict()).max(257),statement:z.literal('SAMPLED_POINTS_ONLY_NOT_WATCHED_INTERVALS')}).strict()).max(4).optional(),
 policyVersion:hash,limits:z.object({maxFrames:z.number().int().min(1).max(48),maxEvidenceRequests:z.number().int().min(1).max(8),maxCalls:z.number().int().min(1).max(8),maxResponseBytes:z.number().int().min(1024).max(256*1024)}).strict(),
 baseVersion:z.object({id:uuid,hash,plan:editPlan}).strict().nullable(),baseProduction:ProductionSchema.nullable().optional(),feedback:z.string().max(20000).nullable(),
 /** Director Plan V2: deterministic scene/focus manifest and provider-neutral narration availability (ADR-029). */
 createMissingScenes:SceneSettingsSchema.extend({aiAvailable:z.boolean(),boundaryFrames:z.boolean(),providerDetail:z.string().max(500)}).optional(),
 planning:PlanningManifestSchema.optional(),narrationAvailability:NarrationAvailabilitySchema.optional(),
 /** V2 "Request changes": the validated plan the owner watched; feedback says what to change (ADR-030). */
 priorCreativePlan:CreativePlanSchema.optional(),
}).strict().refine(value=>value.narrationMode==='NO_NARRATION'?value.voiceId===null:value.voiceId!==null,'Narrated tasks need a configured voice; silent tasks use no voice.');
export type RequestContext=z.infer<typeof ContextSchema>;
const envelope={schemaVersion:z.literal(DIRECTOR_SCHEMA_VERSION),id:uuid,requestId:uuid,projectId:uuid};
const claims=z.array(ClaimSchema).max(50);
const TextLine=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('FACT'),claimId:uuid,text:short}).strict(),
 z.object({kind:z.literal('CREATIVE_DRAFT'),text:short}).strict(),
]);
const NeedEvidence=z.object({...envelope,type:z.literal('NEED_EVIDENCE'),requests:z.array(z.object({...sourceRange,cropEvidenceId:uuid.nullable(),maxFrames:z.number().int().min(1).max(48),reason:short}).strict()).min(1).max(8)}).strict();
const NeedOwner=z.object({...envelope,type:z.literal('NEED_OWNER_INPUT'),questions:z.array(z.object({id:uuid,category:z.enum(['MISSING_EVIDENCE','PRIVACY_CONSENT','MATERIAL_CONFLICT','RIGHTS','SPEND_AUTHORIZATION']),question:short,alternatives:z.array(z.string().min(1).max(500)).min(2).max(3),proposedDefaultIndex:z.number().int().min(0).max(2).nullable()}).strict()).min(1).max(3)}).strict();
const Proposal=z.object({...envelope,type:z.literal('PROPOSAL'),title:z.string().min(1).max(160),hook:TextLine,storyBeats:z.array(z.object({...sourceRange,description:short,evidenceIds:refs}).strict()).min(1).max(50),narration:z.array(TextLine).max(100),claims,voiceId:z.string().min(1).max(128).nullable(),musicCandidateId:uuid.nullable(),musicCues,outputProfile:z.literal('landscape-720p30'),durationRangeUs:z.object({min:us,max:us}).strict(),estimatedCost:z.object({estimateId:uuid.nullable(),amountMicrousd:z.number().int().nonnegative().nullable()}).strict(),uncertainties:z.array(short).max(20),capabilityGaps:z.array(short).max(10),treatmentNotes:z.array(short).min(PROPOSAL_CARD_CONTRACT.treatmentNotes.min).max(PROPOSAL_CARD_CONTRACT.treatmentNotes.max).optional(),shortConcepts:z.array(ShortConceptSchema).max(PROPOSAL_CARD_CONTRACT.shortConcepts.max).optional(),targetPlatforms:z.array(TargetPlatformSchema).min(PROPOSAL_CARD_CONTRACT.targetPlatforms.min).max(PROPOSAL_CARD_CONTRACT.targetPlatforms.max).optional(),alternativeMusicCandidateId:uuid.nullable().optional()}).strict();
const operationEvidence=z.record(z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),refs);
const Plan=z.object({...envelope,type:z.literal('EDIT_PLAN'),title:z.string().min(1).max(160),operations:z.array(OperationSchema).min(1).max(150).optional(),timeline:editPlan.optional(),operationEvidence:operationEvidence.optional(),production:ProductionSchema.optional(),claims}).strict().refine(value=>!!value.operations!==!!value.timeline,'Choose legacy operations or a complete timeline, never both.');
const Patch=z.object({...envelope,type:z.literal('REVISION_PATCH'),baseVersionId:uuid,baseVersionHash:hash,changes:z.array(z.discriminatedUnion('kind',[
 z.object({kind:z.literal('REPLACE_TRIM'),index:z.number().int().nonnegative().max(99),operation:TrimOperation}).strict(),
 z.object({kind:z.literal('REPLACE_HIGHLIGHT'),index:z.number().int().nonnegative().max(49),operation:HighlightOperation}).strict(),
 z.object({kind:z.literal('SET_TITLE'),title:z.string().min(1).max(160)}).strict(),
 z.object({kind:z.literal('REPLACE_TIMELINE'),timeline:editPlan,operationEvidence}).strict(),
])).min(1).max(20),production:ProductionSchema.optional(),reason:short,invalidates:z.array(z.enum(['PLAN_APPROVAL','CONTENT_APPROVAL','PREVIEW','EXPORTS'])).min(4).max(4),claims}).strict();
const Review=z.object({...envelope,type:z.literal('REVIEW'),versionId:uuid,versionHash:hash,findings:z.array(z.object({severity:z.enum(['INFO','WARNING','BLOCKER']),code:z.enum(['FACT_CONFLICT','UNREADABLE','COVERAGE_GAP','PRIVACY','TIMING','UNSUPPORTED_CAPABILITY']),message:short,evidenceIds:refs,sourceId:uuid.nullable(),timeUs:us.nullable(),suggestedOperation:z.enum(['source.trim','visual.highlight']).nullable()}).strict()).max(50),inspections:z.array(z.object({evidenceId:uuid,readable:z.boolean(),description:short}).strict()).max(48).optional(),approval:z.literal('NOT_GRANTED')}).strict();
const ChunkSummary=z.object({...envelope,type:z.literal('CHUNK_SUMMARY'),...ChunkSummaryContentSchema.shape}).strict();
export const ResponseSchema=z.discriminatedUnion('type',[NeedEvidence,NeedOwner,Proposal,Plan,Patch,Review,ChunkSummary,CreativePlanSchema,EvidenceExtensionSchema]);
export type DirectorResponse=z.infer<typeof ResponseSchema>;
export const responseJsonSchema=z.toJSONSchema(ResponseSchema,{target:'draft-2020-12'});
export const supportedFunctions=Object.freeze(operationRegistry().operations);
