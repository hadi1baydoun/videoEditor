import {createHash} from 'node:crypto';
import {boxesAt, decodeBoxes, matchBox, RING_BOX, type ControlAnalysis, type ControlBox} from '../ingest/controls.js';
import {GRID, CELL_CHANGE_LEVEL, blankIntervalsUs, isSceneChange, sceneChangeTimesUs, staticIntervalsUs, type Region, type SourceVisualAnalysis} from '../ingest/visual-analysis.js';

/**
 * Deterministic scene manifest for Director Plan V2 (ADR-029). Computed once per source hash from the local screen
 * analysis, with no provider call:
 * - scenes: the recording split at scroll/navigation changes (bounded length), each with a stable id (S01, S02, …);
 * - a frame sampling plan that covers the whole recording and samples densely around each change, so one evidence
 *   package normally answers every planning question in the first Director request;
 * - focus targets: regions of local UI activity inside each scene (typing, opened menus, results appearing);
 * - a 5×5 grid of named content cells (R1C1…R5C5) the Director can name instead of inventing coordinates.
 */
/** v2: focus targets are real control boundaries when the analysis has them. */
export const SCENE_MANIFEST_VERSION = 2;
export const MIN_SCENE_US = 1_500_000, MAX_SCENE_US = 12_000_000, MAX_EVIDENCE_FRAMES = 48, MAX_SCENES = 40;
/** First planning pass: one frame per non-blank scene plus a few for long active scenes. The single extension may still go up to MAX_EVIDENCE_FRAMES. */
export const MAX_PLANNING_FRAMES = 24;
export const REGION_GRID = 5;

export type SceneKind = 'ACTIVE' | 'STATIC' | 'BLANK';
/** ACTIVITY: a coarse grid region where the screen changed (older analyses). CONTROL: the exact box of one on-screen
 * element; role CONTROL (field, button, tab), PANEL (card, table, chart) or TEXT (a value or label without an outline). */
export interface FocusTarget {id: string; sceneId: string; rect: Region; kind: 'ACTIVITY' | 'CONTROL'; activity: number; role?: 'CONTROL' | 'PANEL' | 'TEXT'; confidence?: number}
export const MAX_SCENE_TARGETS = 5;
export interface Scene {
  id: string; sourceId: string; startUs: number; endUs: number; kind: SceneKind;
  /** Fraction of content cells that changed at least once inside the scene (0–1, two decimals). */
  activity: number;
  staticUs: Array<{startUs: number; endUs: number}>; blankUs: Array<{startUs: number; endUs: number}>;
  sampleTimesUs: number[];
}
export interface SceneManifest {version: typeof SCENE_MANIFEST_VERSION; sourceId: string; sourceSha256: string; durationUs: number; content: Region; scenes: Scene[]; focusTargets: FocusTarget[]; hash: string}

const clampInterval = (list: Array<{startUs: number; endUs: number}>, start: number, end: number) => list.map(i => ({startUs: Math.max(start, i.startUs), endUs: Math.min(end, i.endUs)})).filter(i => i.endUs - i.startUs > 0);
const sum = (list: Array<{startUs: number; endUs: number}>) => list.reduce((n, i) => n + i.endUs - i.startUs, 0);
const hashOf = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const pad = (n: number) => String(n).padStart(2, '0');

/** Scene boundaries: scene changes at least MIN_SCENE_US apart (the first of a burst wins), long scenes split evenly. */
function boundaries(durationUs: number, visual: SourceVisualAnalysis | undefined): number[] {
  const cuts = [0];
  for (const t of visual ? sceneChangeTimesUs(visual) : []) if (t - cuts.at(-1)! >= MIN_SCENE_US && durationUs - t >= MIN_SCENE_US) cuts.push(t);
  cuts.push(durationUs);
  const out = [0];
  for (let i = 1; i < cuts.length; i++) {
    const start = cuts[i - 1], length = cuts[i] - start, parts = Math.max(1, Math.ceil(length / MAX_SCENE_US));
    for (let p = 1; p <= parts; p++) out.push(Math.round(start + length * p / parts));
  }
  return out;
}

/** Per-cell change counts inside [startUs, endUs), excluding whole-screen changes (they belong to the boundary). */
function activityCells(visual: SourceVisualAnalysis, startUs: number, endUs: number) {
  const counts = new Array<number>(GRID.cols * GRID.rows).fill(0);
  const first = Math.floor(startUs / visual.sampleIntervalUs) + 1, last = Math.min(visual.samples.length - 1, Math.floor((endUs - 1) / visual.sampleIntervalUs));
  for (let index = first; index <= last; index++) {
    if (isSceneChange(visual, index)) continue;
    const sample = visual.samples[index];
    for (let cell = 0; cell < sample.length; cell++) if (parseInt(sample[cell], 16) >= CELL_CHANGE_LEVEL) counts[cell]++;
  }
  return counts;
}

/** Connected components (4-neighbour) of active cells inside the content rows → bounding boxes, busiest first. */
function focusRegions(counts: number[], content: Region): Array<{rect: Region; activity: number}> {
  const {cols, rows} = GRID, r0 = Math.floor(content.y * rows), r1 = Math.ceil((content.y + content.h) * rows), seen = new Set<number>(), out: Array<{rect: Region; activity: number; cells: number}> = [];
  for (let start = 0; start < counts.length; start++) {
    const sr = Math.floor(start / cols); if (!counts[start] || seen.has(start) || sr < r0 || sr >= r1) continue;
    const stack = [start], cells: number[] = []; seen.add(start);
    while (stack.length) {
      const cell = stack.pop()!; cells.push(cell); const r = Math.floor(cell / cols), c = cell % cols;
      for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {const nr = r + dr, nc = c + dc, next = nr * cols + nc; if (nr >= r0 && nr < r1 && nc >= 0 && nc < cols && counts[next] && !seen.has(next)) {seen.add(next); stack.push(next);}}
    }
    if (cells.length > counts.length * 0.4) continue; // a whole-screen change is not a focus target
    const rs = cells.map(c => Math.floor(c / cols)), cs = cells.map(c => c % cols);
    const x = Math.min(...cs) / cols, y = Math.max(content.y, Math.min(...rs) / rows), w = (Math.max(...cs) + 1) / cols - x, h = Math.min(content.y + content.h, (Math.max(...rs) + 1) / rows) - y;
    if (w <= 0 || h <= 0) continue;
    out.push({rect: {x: round(x), y: round(y), w: round(w), h: round(h)}, activity: cells.reduce((n, c) => n + counts[c], 0), cells: cells.length});
  }
  return out.sort((a, b) => b.activity - a.activity || a.rect.y - b.rect.y || a.rect.x - b.rect.x).slice(0, 3).map(({rect, activity}) => ({rect, activity}));
}
const round = (v: number) => Math.round(v * 10_000) / 10_000;

/** Exact focus targets from control boxes: up to three elements that changed inside the scene (typed into, opened,
 * clicked, results appearing), then up to two large panels visible at its start (a results table, a chart). */
function controlTargets(controls: ControlAnalysis, startUs: number, endUs: number, content: Region): Array<{rect: Region; activity: number; role: 'CONTROL' | 'PANEL' | 'TEXT'; confidence: number}> {
  const first = Math.ceil(startUs / controls.intervalUs), last = Math.min(controls.frames.length - 1, Math.floor((endUs - 1) / controls.intervalUs));
  const tracked: Array<{box: ControlBox; changes: number; seen: number}> = [];
  const inContent = (b: ControlBox) => b.y >= content.y - 0.005 && b.y + b.h <= content.y + content.h + 0.005;
  // The first second of a scene is the page change itself; activity counts from the second one.
  for (let i = first + 1; i <= last; i++) for (const b of decodeBoxes(controls.frames[i] ?? '')) {
    if (!inContent(b) || b.w * b.h < 0.0006 || b.w > 0.5 || b.h > 0.35) continue;
    const known = tracked.find(t => matchBox([t.box], b, 0.7)); if (known) {known.seen++; if (b.change >= 1 / 15) known.changes += b.change; continue;}
    tracked.push({box: b, changes: b.change >= 1 / 15 ? b.change : 0, seen: 1});
  }
  const role = (b: ControlBox) => b.ring >= RING_BOX ? (b.w * b.h >= 0.02 ? 'PANEL' as const : 'CONTROL' as const) : 'TEXT' as const;
  const active = tracked.filter(t => t.changes > 0).sort((a, b) => b.changes * (0.5 + b.box.ring) - a.changes * (0.5 + a.box.ring))
    .filter((t, i, list) => !list.slice(0, i).some(o => matchBox([o.box], t.box, 0.3))).slice(0, 3)
    .map(t => ({rect: {x: round(t.box.x), y: round(t.box.y), w: round(t.box.w), h: round(t.box.h)}, activity: Math.max(1, Math.round(t.changes * 15)), role: role(t.box), confidence: Math.round(Math.min(1, 0.5 + t.box.ring * 0.3 + Math.min(0.2, t.changes)) * 100) / 100}));
  const panels = boxesAt(controls, Math.min(endUs - 1, startUs + controls.intervalUs)).filter(b => inContent(b) && b.ring >= RING_BOX && b.w * b.h >= 0.02 && b.w * b.h <= 0.45 && !active.some(a => matchBox([b], a.rect, 0.5)))
    .sort((a, b) => b.w * b.h - a.w * a.h).slice(0, MAX_SCENE_TARGETS - active.length).slice(0, 2)
    .map(b => ({rect: {x: round(b.x), y: round(b.y), w: round(b.w), h: round(b.h)}, activity: 0, role: 'PANEL' as const, confidence: Math.round((0.5 + b.ring * 0.4) * 100) / 100}));
  return [...active, ...panels];
}

/** Frame times: one just after each scene begins (the new screen), then extra frames for the longest active scenes. */
function sampleTimes(scenes: Array<{startUs: number; endUs: number; kind: SceneKind}>, durationUs: number, statics: Array<{startUs: number; endUs: number}> = []): number[][] {
  const last = Math.max(0, durationUs - 40_000);
  // Two moments inside one measured unchanging stretch show the same picture.
  const still = (a: number, b: number) => statics.some(s => s.startUs <= Math.min(a, b) && Math.max(a, b) < s.endUs);
  // A blank scene needs no picture (it is cut unless the Director keeps it); every other scene gets one frame just after it
  // begins, or shares the previous frame when the screen has not changed since (one image, referenced by both scenes).
  let previous: number | null = null;
  const first = scenes.map(s => {
    if (s.kind === 'BLANK') return [];
    const t = Math.min(last, s.startUs + Math.min(600_000, Math.floor((s.endUs - s.startUs) / 2)));
    if (previous !== null && still(previous, t)) return [previous];
    previous = t; return [t];
  });
  // A shared frame still counts against the budget: the repeat is saved, not spent on another picture.
  let budget = MAX_PLANNING_FRAMES - first.reduce((n, list) => n + list.length, 0);
  // Extra frames only where the screen keeps changing for a while (static screens look the same later).
  const extra = scenes.map((s, i) => ({i, length: s.endUs - s.startUs, active: s.kind === 'ACTIVE'})).filter(s => s.active && s.length >= 5_000_000).sort((a, b) => b.length - a.length);
  for (const pass of [0.66, 0.33]) for (const s of extra) {
    if (budget <= 0) break; const scene = scenes[s.i]; if (pass === 0.33 && s.length < 10_000_000) continue;
    const t = Math.min(last, Math.round(scene.startUs + (scene.endUs - scene.startUs) * pass));
    if (first[s.i].every(v => Math.abs(v - t) >= 400_000 && !still(v, t))) {first[s.i].push(t); budget--;}
  }
  return first.map(list => [...new Set(list)].sort((a, b) => a - b));
}

export function buildSceneManifest(source: {id: string; sha256: string; durationUs: number}, visual?: SourceVisualAnalysis): SceneManifest {
  const analysis = visual && visual.sourceSha256 === source.sha256 ? visual : undefined, content = analysis?.content ?? {x: 0, y: 0, w: 1, h: 1};
  const statics = analysis ? staticIntervalsUs(analysis, 1_500_000, 3) : [], blanks = analysis ? blankIntervalsUs(analysis) : [];
  let cuts = boundaries(source.durationUs, analysis);
  // Bound the scene count by merging the shortest neighbours.
  while (cuts.length - 1 > MAX_SCENES) {let best = 1; for (let i = 1; i < cuts.length - 1; i++) if (cuts[i + 1] - cuts[i - 1] < cuts[best + 1] - cuts[best - 1]) best = i; cuts = cuts.filter((_, i) => i !== best);}
  const raw = cuts.slice(1).map((endUs, i) => {
    const startUs = cuts[i], length = endUs - startUs, blankUs = clampInterval(blanks, startUs, endUs), staticUs = clampInterval(statics, startUs, endUs);
    const counts = analysis ? activityCells(analysis, startUs, endUs) : [], activity = counts.length ? Math.round(counts.filter(Boolean).length / counts.length * 100) / 100 : 0;
    const kind: SceneKind = sum(blankUs) >= length * 0.6 ? 'BLANK' : analysis && sum(staticUs) >= length * 0.8 ? 'STATIC' : 'ACTIVE';
    return {startUs, endUs, kind, activity, blankUs, staticUs, counts};
  });
  const times = sampleTimes(raw, source.durationUs, statics);
  const scenes: Scene[] = raw.map((s, i) => ({id: `S${pad(i + 1)}`, sourceId: source.id, startUs: s.startUs, endUs: s.endUs, kind: s.kind, activity: s.activity, staticUs: s.staticUs, blankUs: s.blankUs, sampleTimesUs: times[i]}));
  const controls = analysis?.controls;
  const focusTargets: FocusTarget[] = analysis ? raw.flatMap((s, i): FocusTarget[] => {
    if (s.kind === 'BLANK') return [];
    const exact = controls ? controlTargets(controls, s.startUs, s.endUs, content) : [];
    if (exact.length) return exact.map((f, n) => ({id: `${scenes[i].id}-F${n + 1}`, sceneId: scenes[i].id, rect: f.rect, kind: 'CONTROL' as const, activity: f.activity, role: f.role, confidence: f.confidence}));
    return focusRegions(s.counts, content).map((f, n) => ({id: `${scenes[i].id}-F${n + 1}`, sceneId: scenes[i].id, rect: f.rect, kind: 'ACTIVITY' as const, activity: f.activity}));
  }) : [];
  const body = {version: SCENE_MANIFEST_VERSION as typeof SCENE_MANIFEST_VERSION, sourceId: source.id, sourceSha256: source.sha256, durationUs: source.durationUs, content, scenes, focusTargets};
  return {...body, hash: hashOf(body)};
}

/**
 * Planning frames of one recording, at most `limit` (multi-recording projects share the Director's per-request frame limit).
 * When the scenes offer more sample times than the limit, they are thinned evenly across the whole recording, never cut at
 * the end, so every part of every recording keeps frames.
 */
export const manifestSampleRequests = (manifest: SceneManifest, limit: number = MAX_PLANNING_FRAMES) => {
  const all = [...new Set(manifest.scenes.flatMap(s => s.sampleTimesUs))].sort((a, b) => a - b), n = Math.max(1, Math.min(limit, all.length));
  const picked = all.length <= n ? all : Array.from({length: n}, (_, i) => all[Math.round(i * (all.length - 1) / Math.max(1, n - 1))]);
  return [...new Set(picked)].map(timeUs => ({timeUs}));
};

/** A named content cell (R1C1…R5C5) or span of cells ("R2C3:R3C4") → source-normalized rect inside the content region. */
export function gridRegion(name: string, content: Region): Region | null {
  const match = /^R([1-5])C([1-5])(?::R([1-5])C([1-5]))?$/.exec(name.trim().toUpperCase()); if (!match) return null;
  const r1 = Number(match[1]), c1 = Number(match[2]), r2 = Number(match[3] ?? match[1]), c2 = Number(match[4] ?? match[2]);
  const top = Math.min(r1, r2) - 1, bottom = Math.max(r1, r2), left = Math.min(c1, c2) - 1, right = Math.max(c1, c2), cw = content.w / REGION_GRID, ch = content.h / REGION_GRID;
  return {x: round(content.x + left * cw), y: round(content.y + top * ch), w: round((right - left) * cw), h: round((bottom - top) * ch)};
}
