/**
 * Film revisions: a revision of a finished film changes ONLY the scenes inside the ranges the owner
 * named. This module holds the film side of the universal revision rules: which scenes a list of ranges opens, the guard that
 * puts every other scene, the timing and the whole film's look back exactly as they were, and the per-item results.
 */
import type {FilmItem} from '../../packages/photofilm/types.js';
import type {PhotoFilmRecord, RenderPlan} from './photo-film-store.js';
import {allowsOf, rangeText, scenesIn, unrequestedChanges, type ItemResult, type LockedSpec, type RevisionItem, type RevisionRange} from './revision.js';

type Times = NonNullable<PhotoFilmRecord['sceneTimes']>;
/** A film's locked spec: its measured scene timeline (or the composed one for films made before timelines were kept). */
export function specOf(f: PhotoFilmRecord, times: Times, fps: number): LockedSpec {
  const plan = f.renderPlan;
  return {seconds: f.result?.seconds ?? (times.at(-1)?.to ?? 0), width: f.result?.width ?? 0, height: f.result?.height ?? 0, fps, scenes: times.map(t => ({...t})),
    title: plan?.title ?? null, cta: plan?.cta ?? null, music: f.music?.trackId ?? null, look: plan ? `${plan.style?.grade ?? ''}|${(f.tune as {grade?: string} | undefined)?.grade ?? ''}|${(f.tune as {font?: string} | undefined)?.font ?? ''}` : null};
}
/** The plan scene ids a set of ranges opens (the scenes on screen during those seconds; never a card the owner did not name). */
export function openScenes(spec: LockedSpec, ranges: RevisionRange[], plan: RenderPlan): string[] {
  const planIds = new Set(plan.scenes.map(s => s.id).filter((x): x is string => !!x));
  return [...new Set(scenesIn(spec, ranges).map(s => s.id).filter(id => planIds.has(id)))];
}
const content = (s: FilmItem) => JSON.stringify({...s, frames: undefined, from: undefined});

/**
 * The guard before the render: every scene outside the opened ones comes back exactly as it was (content and length, in the
 * original order); the opened scenes between two kept scenes are fitted to the length the original had there (so nothing
 * after them moves); the title, tagline, intro, call to action, music words and the whole look stay the original's unless
 * an item named them. Returns the guarded plan and what had to be put back.
 */
export function guardPlan(base: RenderPlan, next: RenderPlan, open: Set<string>, items: RevisionItem[]): {plan: RenderPlan; restored: string[]} {
  const restored: string[] = [], allow = allowsOf(items), kept = (s: FilmItem) => !!s.id && !open.has(s.id) && base.scenes.some(b => b.id === s.id);
  // The new plan's scenes between kept scenes, keyed by the kept scene before them ('' = the start).
  const gaps = new Map<string, FilmItem[]>(); let key = '';
  for (const s of next.scenes) {if (kept(s)) {key = s.id!; continue;} gaps.set(key, [...(gaps.get(key) ?? []), s]);}
  const scenes: FilmItem[] = []; let gapKey = '', baseGap: FilmItem[] = [];
  const flush = () => {
    if (!baseGap.length && !(gaps.get(gapKey) ?? []).length) return;
    const want = baseGap.reduce((n, s) => n + s.frames, 0), got = gaps.get(gapKey) ?? [];
    if (!got.length) {if (baseGap.length) {restored.push(`${baseGap.length} opened scene(s) the revision removed were kept as they were`); scenes.push(...baseGap);} return;}
    if (!baseGap.length) {restored.push(`${got.length} scene(s) added between locked scenes were left out (they would move the rest)`); return;}
    const have = got.reduce((n, s) => n + s.frames, 0); let left = want;
    got.forEach((s, i) => {const frames = i === got.length - 1 ? Math.max(2, left) : Math.max(2, Math.round(s.frames * want / Math.max(1, have))); left -= frames; scenes.push({...s, frames} as FilmItem);});
    if (have !== want) restored.push(`the changed part was fitted back to its original ${(want / Math.max(1, base.fps || 30)).toFixed(1)} s`);
  };
  for (const b of base.scenes) {
    if (b.id && !open.has(b.id)) {
      flush(); baseGap = []; gapKey = b.id;
      const n = next.scenes.find(s => s.id === b.id);
      if (!n || content(n) !== content(b) || n.frames !== b.frames) restored.push(`scene ${b.id} put back exactly as it was`);
      scenes.push(b);
    } else baseGap.push(b);
  }
  flush();
  const plan: RenderPlan = {...next, scenes, style: allow.look ? next.style : base.style, transition: base.transition, arch: base.arch, fps: base.fps, loop: base.loop, button: base.button, logo: base.logo, sting: base.sting, titleStyle: base.titleStyle, disclosure: base.disclosure, finePrint: base.finePrint, cardFootage: base.cardFootage, footage: {...base.footage, ...next.footage},
    title: allow.title ? next.title : base.title, tagline: allow.title ? next.tagline : base.tagline, intro: base.intro, cta: allow.cta ? next.cta : base.cta, destination: base.destination, musicQuery: allow.music ? next.musicQuery : base.musicQuery};
  for (const k of ['title', 'tagline', 'cta', 'musicQuery'] as const) if (plan[k] !== next[k]) restored.push(`${k === 'musicQuery' ? 'music' : k} kept as it was`);
  if (JSON.stringify(plan.style) !== JSON.stringify(next.style)) restored.push('the look kept as it was');
  return {plan, restored: [...new Set(restored)]};
}

/** Each item's result after the render: done only when the final plan carries a change in its scenes (or its setting). */
export function itemResults(o: {items: RevisionItem[]; spec: LockedSpec; base: RenderPlan; plan: RenderPlan; open: Set<string>; resolution: {asked: string | null; width: number; height: number}; labelFree: boolean; reason?: string | null}): ItemResult[] {
  const before = new Map(o.base.scenes.map(s => [s.id, s]));
  return o.items.map(item => {
    const base = {n: item.n, text: item.text, kind: item.kind, ranges: item.ranges};
    if (item.kind === 'RANGE') {
      const ids = new Set(scenesIn(o.spec, item.ranges).map(s => s.id).filter(id => o.open.has(id))), where = item.ranges.map(rangeText).join(', ');
      if (!ids.size) return {...base, status: 'NOT_DONE', change: `${where}: nothing was changed`, reason: 'no scene of the film is in that range, so there was nothing to rebuild there'};
      const changed = [...ids].filter(id => {const a = before.get(id), b = o.plan.scenes.find(s => s.id === id); return !a || !b || content(a) !== content(b);}).length + o.plan.scenes.filter(s => !s.id || !before.has(s.id)).length;
      return changed ? {...base, status: 'DONE', change: `${where} rebuilt as asked (${ids.size} scene${ids.size > 1 ? 's' : ''}); everything around it kept`, reason: null}
        : {...base, status: 'NOT_DONE', change: `${where}: the rebuild came back unchanged`, reason: o.reason ?? 'the Director returned the same scenes for this range'};
    }
    if (item.kind === 'REMOVE_LABEL') return o.labelFree ? {...base, status: 'DONE', change: 'no corner label in this version (final renders never carry it)', reason: null} : {...base, status: 'NOT_DONE', change: 'the corner label is still there', reason: 'it is part of the source pixels here'};
    if (item.kind === 'QUALITY') {
      const want = Number(item.resolution ?? o.resolution.asked ?? 0), short = Math.min(o.resolution.width, o.resolution.height);
      return want && short >= want ? {...base, status: 'DONE', change: `rendered at ${o.resolution.width}×${o.resolution.height} with the sharpest text setting`, reason: null}
        : {...base, status: 'NOT_DONE', change: `rendered at ${o.resolution.width}×${o.resolution.height}`, reason: want ? `the source pictures cannot fill ${want}p without looking upscaled` : 'no resolution was named'};
    }
    return {...base, status: 'NOT_DONE', change: 'not applied', reason: 'it names no part of the video; tell me which seconds it is about'};
  });
}
export {unrequestedChanges};
