import {AppError} from '../core/contracts.js';
import {outputFrameToSources} from '../timeline/compile.js';
import type {TimelineSource} from '../timeline/types.js';
export {focusAt, layoutBoxes} from './visual.js';
import type {DeliveryLayout, DeliveryProfile, DerivedMap} from './contracts.js';

export function validateLayout(layout: DeliveryLayout, sources: TimelineSource[], usedIds: string[]) {
  if (layout.mode !== 'CONTEXT_DETAIL') return;
  if (new Set(layout.focusTracks.map(t => t.assetId)).size !== layout.focusTracks.length) throw new AppError('INVALID_FOCUS_PATH', 'Use one focus path per source.');
  for (const id of usedIds.filter(id=>!sources.find(s=>s.id===id)?.generatedScene)) if (!layout.focusTracks.some(t => t.assetId === id)) throw new AppError('INCOMPLETE_FOCUS_PATH', 'Every contributing source needs a reviewed focus path.');
  for (const track of layout.focusTracks) {
    const source = sources.find(s => s.id === track.assetId);if(source?.generatedScene)continue;
    if (!source || !usedIds.includes(track.assetId) || source.sha256 !== track.sourceSha256) throw new AppError('STALE_FOCUS_PATH', 'Focus coordinates must refer to the exact source hash.');
    if (track.keys[0].sourceTimeUs !== 0 || (track.keys.length > 1 && track.keys.at(-1)!.sourceTimeUs !== source.durationUs)) throw new AppError('INCOMPLETE_FOCUS_PATH', 'A moving focus path must cover the complete source clock; a static path has one key at zero.');
    for (const [index, key] of track.keys.entries()) if (key.sourceTimeUs > source.durationUs || (index && key.sourceTimeUs <= track.keys[index - 1].sourceTimeUs) || key.rect.w < 1 / 3 || key.rect.h < 1 / 3) throw new AppError('INVALID_FOCUS_PATH', 'Focus keys must be strictly ordered, bounded and no more than three times magnified.');
  }
}
export function derivedFrameToSources(map: DerivedMap, frame: number) {
  if (!Number.isInteger(frame) || frame < 0 || frame >= map.durationInFrames) throw new AppError('INVALID_OUTPUT_FRAME', 'Frame is outside this derived preview.');
  return {masterVersionId: map.masterVersionId, masterFrame: frame, derivedFrame: frame, references: outputFrameToSources(map.sources, frame, map.masterFps)};
}
