import type {Region} from '../timeline/schemas.js';
import type {DeliveryLayout, DeliveryProfile} from './contracts.js';
export function focusAt(layout: DeliveryLayout, assetId: string, sourceTimeUs: number): Region | undefined {
  if (layout.mode !== 'CONTEXT_DETAIL') return undefined;
  const track = layout.focusTracks.find(t => t.assetId === assetId); if (!track) return undefined;
  const nextIndex = track.keys.findIndex(k => k.sourceTimeUs > sourceTimeUs);
  if (nextIndex <= 0) return {...track.keys[nextIndex === 0 ? 0 : track.keys.length - 1].rect};
  const previous = track.keys[nextIndex - 1], next = track.keys[nextIndex];
  const p = (sourceTimeUs - previous.sourceTimeUs) / (next.sourceTimeUs - previous.sourceTimeUs);
  return {...previous.rect, x: previous.rect.x + (next.rect.x - previous.rect.x) * p, y: previous.rect.y + (next.rect.y - previous.rect.y) * p, w: previous.rect.w + (next.rect.w - previous.rect.w) * p, h: previous.rect.h + (next.rect.h - previous.rect.h) * p};
}
export function layoutBoxes(profile: Pick<DeliveryProfile, 'width' | 'height' | 'safeArea'>, layout: DeliveryLayout) {
  const s = profile.safeArea, safe = {x: profile.width * s.left, y: profile.height * s.top, width: profile.width * (1 - s.left - s.right), height: profile.height * (1 - s.top - s.bottom)};
  // A 16:9 output shows the 16:9 master composition exactly (owner, 2026-10-01): the master's own layout already keeps captions
  // and highlights inside the frame, so a platform safe-area margin here only shrank the whole video (1920 → 1824 px wide).
  if (layout.mode === 'FIT_CONTEXT' && Math.abs(profile.width * 9 - profile.height * 16) <= 16) return {context: {x: 0, y: 0, width: profile.width, height: profile.height}, detail: null};
  if (layout.mode === 'FIT_CONTEXT') return {context: safe, detail: null};
  const gap = Math.max(16, profile.height * 0.02);
  if (profile.height >= profile.width) return {context: {...safe, height: (safe.height - gap) * 0.42}, detail: {...safe, y: safe.y + (safe.height - gap) * 0.42 + gap, height: (safe.height - gap) * 0.58}};
  return {context: {...safe, width: (safe.width - gap) * 0.46}, detail: {...safe, x: safe.x + (safe.width - gap) * 0.46 + gap, width: (safe.width - gap) * 0.54}};
}
