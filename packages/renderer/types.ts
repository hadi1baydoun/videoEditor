import type {TimelinePlan} from '../timeline/schemas.js';
import type {CompiledAudio, CompiledEffect, CompiledTransition, TimelineClip, TrustedPrivacyPolicy} from '../timeline/types.js';
import type {PlaybackMap} from '../ingest/lookup.js';
export interface RenderBrand {fontFamily?:string;wordmark: string; primary: string; accent: string; background: string; text: string; logoAssetId?: string; /** The corner badge: drafts only (false on every final export). */ badge?: boolean}

export interface RenderSegment {
  assetId: string;
  inUs: number;
  outUs: number;
  rate: number;
  outputStartFrame: number;
  outputEndFrame: number;
}

export interface CompositionProps extends Record<string, unknown> {
  /** Sound effect → its synthesized audio asset id (audio.sfx). */
  sfxAssets?: Record<string, string>;
  generatedScenes?:Record<string,NonNullable<import("../core/contracts.js").Source["generatedScene"]>>;
  plan: TimelinePlan;
  map: RenderSegment[];
  durationInFrames: number;
  assetUrls: Record<string, string>;
  assetSizes: Record<string, {width: number; height: number}>;
  clips?: TimelineClip[];
  effects?: CompiledEffect[];
  transitions?: CompiledTransition[];
  privacyPolicies?: TrustedPrivacyPolicy[];
  audioTracks?: CompiledAudio[];
  playbackMaps?: Record<string, PlaybackMap>;
  brand?: RenderBrand;
  /** Useful picture area per source (browser/OS chrome excluded), source-normalized. */
  contentRegions?: Record<string, {x: number; y: number; w: number; h: number}>;
  /** Screen cleanup patches per source: drawn over the page in source coordinates, so they follow every camera move. */
  cleanup?: Record<string, import('../ingest/cleanup.js').CleanupPatch[]>;
  /** Pixel size the composition is rendered at (part of the visual cache identity). */
  renderSize?: {width: number; height: number};
  /** sha256 of the enhanced derivative served for a source (part of the visual cache identity). */
  sourceVariants?: Record<string, string>;
  /** The recordings' own sound (see CompiledTimeline.sourceAudio). */
  sourceAudio?: 'UNDER_NARRATION' | 'FULL';
}

/** The source fills the output: the whole source stays visible (letterbox/pillarbox only for a different aspect ratio).
 * No area is reserved for titles or captions; text overlays are drawn over the picture on their own backing. */
/** Draft previews render the 1280×720 layout at 1.5× (1920×1080) so screen text stays as sharp as a 1080p recording. */
export const DRAFT_RENDER_SCALE = 1.5;
export function fitSource(width: number, height: number, outputWidth: number, outputHeight: number) {
  const scale = Math.min(outputWidth / width, outputHeight / height);
  const fittedWidth = width * scale;
  const fittedHeight = height * scale;
  return {x: (outputWidth - fittedWidth) / 2, y: (outputHeight - fittedHeight) / 2, width: fittedWidth, height: fittedHeight};
}
