import type {NumericClaim, NumericFact} from '../understanding/logic.js';
import type {Operation, Region, TimelinePlan} from './schemas.js';
import type {CaptionTrack} from '../audio/captions.js';
import type {VisualCacheReport} from '../renderer/segment-keys.js';

export interface TimelineSource {generatedScene?:import("../core/contracts.js").Source["generatedScene"];id: string; sha256: string; durationUs: number; width: number; height: number; /** Deterministic screen analysis for this exact source hash (content region, per-cell change). Optional. */ visual?: import('../ingest/visual-analysis.js').SourceVisualAnalysis}
/** Automatic, recorded compile-time adjustments that keep overlays on stable, visible content. */
export interface VisualAdjustment {operationId: string; action: 'SHORTENED' | 'DROPPED' | 'MOVED'; reason: 'TARGET_CHANGED' | 'CUT_AWAY' | 'TOO_SHORT_AFTER_CHANGE' | 'OUTSIDE_CONTENT' | 'EMPTY_TARGET' | 'MOVED_TO_STEADY_TARGET'; fromEndFrame: number; toEndFrame: number; /** MOVED only: the new first frame (the effect now ends where its target changes). */toStartFrame?: number}
export interface ExactRate {num: string; den: string}
export interface TimelineClip {
  clipId: string; assetId: string; sourceSha256: string; kind: 'VIDEO' | 'HOLD';
  inUs: number; outUs: number; rate: number; exactRate: ExactRate; holdDurationUs?: number;
  outputStartFrame: number; outputEndFrame: number; operationIds: string[];
  /** Entrance transition of this clip (segment.enter); timing is unchanged. */
  enter?: 'FADE' | 'DIP' | 'SLIDE' | 'WIPE' | 'IRIS' | 'WHIP' | 'ZOOM' | 'BLUR';
  /** How long the entrance lasts (owner-adjustable; absent = the transition's standard length). */
  enterMs?: number;
  visibleIntervals?: Array<{startFrame: number; endFrame: number}>;
  splitPanel?: {rect: Region; box: {x: number; y: number; w: number; h: number}};
}
export interface TrustedPrivacyMask {
  id: string; startUs: number; endUs: number; rect: Region;
  mode?: 'OPAQUE' | 'BLUR'; blurRadiusPx?: number;
  /** Reviewed source-time path inside the conservative rect used for egress. */
  keyframes?: Array<{sourceTimeUs: number; rect: Region}>;
}
export interface TrustedPrivacyPolicy {
  id: string; version: number; sourceId: string; sourceSha256: string; approvalId: string;
  actorKind: 'OWNER' | 'TEST'; masks: TrustedPrivacyMask[];
}
export interface TrustedClaim {
  claim: NumericClaim; facts: NumericFact[]; approvalId: string; actorKind: 'OWNER' | 'TEST';
}
export interface TrustedSeries {
  id: string; approvalId: string; actorKind: 'OWNER' | 'TEST'; evidenceClass: 'TEST_FIXTURE' | 'REAL_OWNER_MEDIA';
  label: string; unit: string; scope: string; sourceLabel: string; sourceHashes: string[]; artifactSha256: string; inspectionRecordId: string;
  points: Array<{label: string; value: string; claimId: string}>;
}
export interface TrustedCaptionTrack {
  id: string; approvalId: string; actorKind: 'OWNER' | 'TEST'; evidenceClass: 'TEST_FIXTURE' | 'REAL_OWNER_MEDIA';
  track: CaptionTrack; audioAssetId: string; audioSha256: string; audioDurationUs: number;
  claimIds: string[]; shapingReviewed: boolean;
}
export interface CompiledAudio {assetId: string; sha256: string; durationUs: number; startFrame: number}
/** Supplied by the trusted per-version production store, never by EditPlan. */
export interface ApprovedProduction {
  schemaVersion: '1.0'; versionId: string; planHash: string; productionHash: string; approvalId: string;
  actorKind: 'OWNER' | 'TEST'; evidenceClass: 'TEST_FIXTURE' | 'REAL_OWNER_MEDIA';
  audioTracks: Array<{assetId: string; sha256: string; startUs: number; durationUs: number; endUs?: number; alignmentAudioSha256?: string[]}>;
  captionTracks: Array<{startUs: number; caption: TrustedCaptionTrack}>;
}
export interface CompileContext {/** The project's motion look (passed when a Director plan is compiled; never part of the trusted-context hash). */ motion?: import('./motion.js').MotionSettings | null; /** The recordings' own sound for this version (saved once when its plan was compiled). */ sourceAudio?: 'OFF' | 'UNDER_NARRATION' | 'FULL'; privacyPolicies?: TrustedPrivacyPolicy[]; claims?: TrustedClaim[]; series?: TrustedSeries[]; captionTracks?: TrustedCaptionTrack[]; /** Screen analyses by source hash, for callers whose sources do not carry them (Director validation). */ sourceVisuals?: Record<string, import('../ingest/visual-analysis.js').SourceVisualAnalysis>}
export interface CompiledEffect {operation: Operation; startFrame: number; endFrame: number; text?: string; series?: TrustedSeries[]; claimContext?: {unit: string; scope: string}; caption?: TrustedCaptionTrack}
export interface CompiledTransition {operationId: string; afterClipId: string; beforeClipId: string; kind: 'CUT' | 'FADE' | 'SLIDE'; startFrame: number; endFrame: number; direction?: 'left' | 'right'}
export interface CompiledTimeline {
  sceneCaptions?:Array<{sceneId:string;text:string;startUs:number;endUs:number;timing:'SCENE_WINDOW_NOT_WORD_ALIGNED'}>;
  plan: TimelinePlan; map: TimelineClip[]; effects: CompiledEffect[]; transitions: CompiledTransition[];
  privacyPolicies: TrustedPrivacyPolicy[]; durationInFrames: number; durationUs: number; usedAssetIds: string[];
  audioTracks: CompiledAudio[];
  /** Useful picture area per used source (browser/OS chrome excluded); absent when no analysis exists. */
  contentRegions?: Record<string, {x: number; y: number; w: number; h: number}>;
  visualAdjustments?: VisualAdjustment[];
  /** Screen cleanup patches per used source (source-normalized rects, source-time windows). */
  cleanup?: Record<string, import('../ingest/cleanup.js').CleanupPatch[]>;
  /** The recordings' own sound is played for clips at normal speed: FULL as recorded, UNDER_NARRATION lowered while narration speaks. */
  sourceAudio?: 'UNDER_NARRATION' | 'FULL';
  manifest: {schemaVersion: '1.0'; visualCache?: VisualCacheReport; registryVersion: string; semanticHash: string; planHash: string; operationHashes: Record<string, string>; dependencyOrder: string[]; sourceHashes: Record<string, string>; privacyApprovalIds: string[]; claimApprovalIds: string[]; productionHash?: string; productionArtifactHash?: string; productionApprovalId?: string; audioHashes?: Record<string, string>; brandHash?: string; playbackMapHashes?: Record<string, string>; frameSelection?: 'MEASURED_PROXY_FRAME_OR_EXPLICIT_NEAREST_RETAINED'; clock: 'MASTER_OUTPUT_FRAMES'; sourceClock: 'RELATIVE_SOURCE_MICROSECONDS'; rounding: 'NEAREST_OUTPUT_FRAME_HALF_UP'; scope: string};
}
