import {createHash} from 'node:crypto';
import {contentHash, TimelineError} from './compile.js';
import {validateTrustedData} from './trusted.js';
import {coveringFrames} from './frames.js';
import type {ApprovedProduction, CompileContext, CompiledEffect, CompiledTimeline, TimelineSource} from './types.js';

function fail(code: string, message: string): never {throw new TimelineError(code, message);}
const digest = /^[a-f0-9]{64}$/i, uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
/** Attach resolved measured production assets after plan/spend approval. This
 * does not call a provider or authorize paid work. The controller authenticates
 * the production record, rights and approval before constructing this argument. */
export function applyApprovedProduction(compiled: CompiledTimeline, production: ApprovedProduction | undefined, sources: TimelineSource[], context: CompileContext = {}): CompiledTimeline {
  if (!production) return compiled;
  const planHash = createHash('sha256').update(JSON.stringify(compiled.plan)).digest('hex');
  if (production.schemaVersion !== '1.0' || !uuid.test(production.versionId) || production.planHash !== planHash || !digest.test(production.productionHash) || !production.approvalId || production.evidenceClass !== compiled.plan.evidenceClass || (production.actorKind !== 'OWNER' && !(production.actorKind === 'TEST' && compiled.plan.evidenceClass === 'TEST_FIXTURE')) || production.audioTracks.length > 100 || production.captionTracks.length > 100) fail('STALE_PRODUCTION', 'Measured production assets must be approved and bound to this exact plan.');
  const trusted = validateTrustedData({...context, captionTracks: production.captionTracks.map(c => c.caption)}, sources, compiled.plan.evidenceClass, new Map((context.claims ?? []).map(c => [c.claim.id, c.claim.text])), fail, /\b(?:guaranteed?\s+(?:future\s+)?(?:profits?|returns?)|risk[- ]free|no\s+risk|always\s+wins?|outperform|win\s+rate|profitability|accuracy)\b/i);
  const audioTracks = [...compiled.audioTracks], effects: CompiledEffect[] = [...compiled.effects];
  const fps = compiled.plan.fps;
  for (const track of production.audioTracks) {
    const startFrame = Math.round(track.startUs * fps / 1e6), durationFrames = coveringFrames(track.durationUs, fps);
    const at = `Audio ${track.assetId} (start ${track.startUs} µs, duration ${track.durationUs} µs = ${durationFrames} frames at ${fps} fps)`;
    if (!uuid.test(track.assetId) || !digest.test(track.sha256) || (track.alignmentAudioSha256?.length ?? 0) > 100 || track.alignmentAudioSha256?.some(hash => !digest.test(hash))) fail('NARRATION_FIT_REQUIRED', `${at}: asset identity or alignment hashes are invalid.`);
    if (!Number.isSafeInteger(track.startUs) || track.startUs < 0 || !Number.isSafeInteger(track.durationUs) || track.durationUs < 1) fail('NARRATION_FIT_REQUIRED', `${at}: start or duration is not a positive whole microsecond value.`);
    if (startFrame + durationFrames > compiled.durationInFrames) fail('NARRATION_FIT_REQUIRED', `${at}: ends at frame ${startFrame + durationFrames}, past the timeline end at frame ${compiled.durationInFrames}. Measured audio must fit the approved output without trimming speech.`);
    if (track.endUs !== undefined && (!Number.isSafeInteger(track.endUs) || track.startUs + track.durationUs > track.endUs)) fail('NARRATION_FIT_REQUIRED', `${at}: runs ${track.startUs + track.durationUs - (track.endUs ?? 0)} µs past its approved slot end ${track.endUs} µs. Measured narration must fit its slot without trimming speech.`);
    if (audioTracks.some(a => a.assetId === track.assetId && a.sha256 === track.sha256 && a.startFrame === startFrame)) continue;
    if (audioTracks.some(a => startFrame < a.startFrame + coveringFrames(a.durationUs, fps) && a.startFrame < startFrame + durationFrames)) fail('AMBIGUOUS_AUDIO', 'Overlapping production audio requires one approved measured mix.');
    audioTracks.push({assetId: track.assetId, sha256: track.sha256, durationUs: track.durationUs, startFrame});
  }
  for (const [index, item] of production.captionTracks.entries()) {
    const caption = trusted.captions.get(item.caption.id)!;
    const startFrame = Math.round(item.startUs * fps / 1e6), endFrame = startFrame + coveringFrames(caption.audioDurationUs, fps);
    if (!Number.isSafeInteger(item.startUs) || item.startUs < 0 || endFrame > compiled.durationInFrames || !production.audioTracks.some(a => (a.sha256 === caption.audioSha256 || a.alignmentAudioSha256?.includes(caption.audioSha256)) && item.startUs >= a.startUs && item.startUs + caption.audioDurationUs <= a.startUs + a.durationUs)) fail('INVALID_CAPTION_ALIGNMENT', 'Production captions must identify the measured audio or its controller-verified mix lineage.');
    if (effects.some(e => ['text.subtitle', 'text.chapter', 'text.lower_third', 'text.cta'].includes(e.operation.op) && startFrame < e.endFrame && e.startFrame < endFrame)) fail('LAYOUT_OVERFLOW', 'Measured production captions conflict with an occupied text lane.');
    if (effects.some(e => ['chart.series', 'chart.comparison', 'chart.annotation', 'layout.metric_card', 'layout.panel', 'layout.inset'].includes(e.operation.op) && startFrame < e.endFrame && e.startFrame < endFrame && 'rect' in e.operation.params && e.operation.params.rect.y + e.operation.params.rect.h > 0.83) || compiled.map.some(c => c.splitPanel && c.splitPanel.box.y + c.splitPanel.box.h > 0.83 && startFrame < c.outputEndFrame && c.outputStartFrame < endFrame)) fail('LAYOUT_OVERFLOW', 'A planned panel occupies the measured caption lane; revise the layout before rendering.');
    effects.push({operation: {id: `production-caption-${index}`, op: 'text.subtitle', version: 1, dependsOn: [], params: {startUs: item.startUs, endUs: item.startUs + caption.audioDurationUs, trackId: caption.id}}, startFrame, endFrame, caption});
  }
  const productionArtifactHash = contentHash(production);
  return {...compiled, effects, audioTracks, manifest: {...compiled.manifest, semanticHash: contentHash({base: compiled.manifest.semanticHash, productionArtifactHash}), productionHash: production.productionHash, productionArtifactHash, productionApprovalId: production.approvalId, audioHashes: Object.fromEntries(audioTracks.map(a => [a.assetId, a.sha256]))}};
}
