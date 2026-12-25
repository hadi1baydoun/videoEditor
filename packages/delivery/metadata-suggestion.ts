import {hashJson} from '../core/store.js';
import type {CompiledTimeline} from '../timeline/types.js';

export interface MetadataSuggestion {
  status: 'LOCAL_DRAFT_NOT_REVIEWED'; title: string; description: string; chapters: Array<{startUs: number; title: string}>;
  basis: 'MEASURED_NARRATION_TEXT' | 'VISIBLE_TITLE_TEXT' | 'PLAN_TITLE_AND_SCENE_MARKERS';
  references: Array<{kind: 'PLAN_TITLE' | 'MEASURED_CAPTION' | 'VISIBLE_TITLE' | 'SCENE_MARKER'; id: string; startUs: number; textHash?: string}>;
  warnings: string[];
}
/** Copy reviewed composition text and deterministic output markers only. This
 * does not summarize claims, infer scene contents or create publishing approval. */
export function suggestMetadata(compiled: CompiledTimeline): MetadataSuggestion {
  const toUs = (frame: number) => Math.round(frame * 1e6 / compiled.plan.fps), warnings: string[] = [];
  const title = compiled.plan.title.length <= 160 ? compiled.plan.title : '';
  if (!title) warnings.push('The plan title exceeds the publishing field. Write a shorter title without changing its factual scope.');
  const references: MetadataSuggestion['references'] = [{kind: 'PLAN_TITLE', id: compiled.manifest.planHash, startUs: 0, textHash: hashJson(compiled.plan.title)}];
  const captions = compiled.effects.filter(effect => effect.caption && effect.operation.op === 'text.subtitle').sort((a, b) => a.startFrame - b.startFrame);
  const titles = compiled.effects.filter(effect => ['text.title', 'text.chapter'].includes(effect.operation.op) && effect.text?.trim()).sort((a, b) => a.startFrame - b.startFrame);
  const scenes = [...new Map(compiled.map.map(clip => [clip.outputStartFrame, clip])).values()].sort((a, b) => a.outputStartFrame - b.outputStartFrame);
  for (const effect of captions) references.push({kind: 'MEASURED_CAPTION', id: effect.caption!.id, startUs: toUs(effect.startFrame), textHash: hashJson(effect.caption!.track.displayText)});
  for (const effect of titles) references.push({kind: 'VISIBLE_TITLE', id: effect.operation.id, startUs: toUs(effect.startFrame), textHash: hashJson(effect.text)});
  const basis: MetadataSuggestion['basis'] = captions.length ? 'MEASURED_NARRATION_TEXT' : titles.length ? 'VISIBLE_TITLE_TEXT' : 'PLAN_TITLE_AND_SCENE_MARKERS';
  const paragraphs = captions.length ? captions.map(effect => effect.caption!.track.displayText) : titles.length ? titles.map(effect => effect.text!) : [compiled.plan.title, ...scenes.map((_, index) => `Scene ${index + 1}`)];
  let description = paragraphs.join('\n\n');
  if (description.length > 5000) {description = ''; warnings.push('The complete source text exceeds the description limit. Write a shorter description retaining factual conditions; no partial transcript was substituted.');}
  const markers = new Map<number, string>();
  if (titles.length) for (const effect of titles) {const startUs = toUs(effect.startFrame); if (startUs < compiled.durationUs && effect.text!.length <= 160 && !markers.has(startUs)) markers.set(startUs, effect.text!); else if (effect.text!.length > 160) warnings.push('A visible title exceeds the chapter-label limit. Review the generic scene marker or write an accurate shorter label.');}
  if (!markers.size) for (const [index, clip] of scenes.entries()) {const startUs = toUs(clip.outputStartFrame); markers.set(startUs, `Scene ${index + 1}`); references.push({kind: 'SCENE_MARKER', id: clip.clipId, startUs});}
  if (!markers.has(0)) markers.set(0, title || 'Scene 1');
  let chapters = [...markers].sort(([a], [b]) => a - b).map(([startUs, text]) => ({startUs, title: text}));
  if (chapters.length > 60) {chapters = []; warnings.push('This version has more than 60 scene/title markers. Select meaningful chapter boundaries before saving.');}
  return {status: 'LOCAL_DRAFT_NOT_REVIEWED', title, description, chapters, basis, references, warnings};
}
