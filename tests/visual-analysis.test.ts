import assert from 'node:assert/strict';
import test from 'node:test';
import {DETAIL_GRID, targetIsEmpty, analyzeChanges, blankIntervalsUs, clampRegionToContent, detectContentRegion, firstTargetChangeUs, GRID, outsideContent, sceneChangeTimesUs, SAMPLE_INTERVAL_US, VISUAL_ANALYSIS_VERSION, type SourceVisualAnalysis} from '../packages/ingest/visual-analysis.js';
import {compileTimeline} from '../packages/timeline/compile.js';
import type {TimelinePlan} from '../packages/timeline/schemas.js';
import {clipViewport, zoomScaleAt} from '../packages/renderer/visual-state.js';
import {fitSource} from '../packages/renderer/types.js';
import {planOperationBudget} from '../packages/director/validate.js';

// Synthetic screen recording (TEST_FIXTURE geometry measured from a real owner capture): 40 px grey browser chrome with
// tab text that changes, a dark page whose middle scrolls, and a static 12 px taskbar.
const W = 120, H = 400;
function screen(seed: number) {
  const f = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v: number;
    if (y < 40) v = y < 12 ? 44 + ((x + seed) % 7 === 0 && y > 4 ? 30 : 0) : 60;          // tabs (title text varies) + toolbar
    else if (y >= H - 12) v = 32 + (x % 20 === 0 ? 40 : 0);                                  // taskbar icons, static
    else if (y < 60) v = 14 + (x % 11 === 0 ? 50 : 0);                                       // page's own sticky header, static
    else v = 10 + (((y + seed * 9) % 17 === 0) ? 90 : 0) + (x % 13 === 0 ? 20 : 0);           // scrolling page body
    f[y * W + x] = v;
  }
  return f;
}

test('browser chrome and OS taskbar are excluded; the page header is kept', () => {
  const region = detectContentRegion([0, 1, 2, 3, 4, 5].map(screen), W, H);
  assert.equal(region.topPx, 40);
  assert.equal(region.bottomPx, 12);
  assert.deepEqual(region.content, {x: 0, y: 40 / H, w: 1, h: (H - 52) / H});
});

// A still recording is searched only within the usual browser-bar and taskbar heights, so its
// chrome is still removed but no line of the page is taken for an edge; a single frame is never cropped.
test('static recordings crop only the usual bar heights; single frames are never cropped', () => {
  assert.deepEqual(detectContentRegion([screen(0), screen(0), screen(0)], W, H), {content: {x: 0, y: 40 / H, w: 1, h: (H - 52) / H}, topPx: 40, bottomPx: 12});
  assert.deepEqual(detectContentRegion([screen(0)], W, H).content, {x: 0, y: 0, w: 1, h: 1});
});

const small = (fill: (x: number, y: number) => number) => {const f = new Uint8Array(160 * 90); for (let y = 0; y < 90; y++) for (let x = 0; x < 160; x++) f[y * 160 + x] = fill(x, y); return f;};
const page = (shift: number) => small((x, y) => 10 + ((y + shift) % 6 === 0 ? 120 : 0) + (x % 9 === 0 ? 30 : 0));
const loading = small((x, y) => (x < 12 ? 40 : 12) + (y < 6 ? 30 : 0));

test('changes, scene changes and blank loading screens are measured per cell', () => {
  const content = {x: 0, y: 0, w: 1, h: 1};
  const frames = [page(0), page(0), page(3), page(3), loading, loading, page(0)];
  const {samples, blank, flat} = analyzeChanges(frames, content);
  assert.equal(samples.length, 7); assert.ok(samples.every(s => s.length === GRID.cols * GRID.rows));
  assert.deepEqual(blank, [4, 5]);
  const analysis: SourceVisualAnalysis = {version: VISUAL_ANALYSIS_VERSION, sourceSha256: 'a'.repeat(64), width: 1920, height: 1080, content, chrome: {topPx: 0, bottomPx: 0}, sampleIntervalUs: SAMPLE_INTERVAL_US, grid: {...GRID}, samples, blank, flat, detailGrid: {...GRID}};
  assert.equal(flat.length, 7); assert.ok(targetIsEmpty(analysis, {x: .3, y: .3, w: .3, h: .3}, 2_000_000)); assert.equal(targetIsEmpty(analysis, {x: .3, y: .3, w: .3, h: .3}, 0), false);
  assert.deepEqual(sceneChangeTimesUs(analysis), [1_000_000, 2_000_000, 3_000_000]);
  assert.deepEqual(blankIntervalsUs(analysis), [{startUs: 2_000_000, endUs: 3_000_000}]);
  assert.equal(firstTargetChangeUs(analysis, {x: .2, y: .2, w: .2, h: .2}, 0, 400_000), null);
  assert.equal(firstTargetChangeUs(analysis, {x: .2, y: .2, w: .2, h: .2}, 0, 1_200_000), 750_000);
});

test('overlay geometry helpers keep targets inside the useful content', () => {
  const content = {x: 0, y: 0.08, w: 1, h: 0.88};
  assert.equal(outsideContent({x: .3, y: .97, w: .4, h: .03}, content), true);
  assert.equal(outsideContent({x: .3, y: .5, w: .4, h: .1}, content), false);
  const clamped = clampRegionToContent({x: .1, y: .05, w: .2, h: .1}, content);
  assert.equal(clamped.y, .08); assert.ok(Math.abs(clamped.h - .07) < 1e-9 && clamped.x === .1 && Math.abs(clamped.w - .2) < 1e-9);
});

const assetId = '18c5e808-5fcf-437b-957c-ddc8c54fe508';
const plan = (operations: object[]): TimelinePlan => ({schemaVersion: '1.0', evidenceClass: 'TEST_FIXTURE', projectId: 'daefc8ad-1347-4054-9ebf-8ce53c0b759f', title: 'Overlay stability', segments: [{assetId, inUs: 0, outUs: 4_000_000, rate: 1}], highlights: [], width: 1280, height: 720, fps: 30, operations} as TimelinePlan);
const region = (x: number, y: number, w: number, h: number) => ({space: 'source_normalized' as const, transformVersion: '1' as const, x, y, w, h});
const highlight = (id: string, rect: ReturnType<typeof region>, startUs = 0, endUs = 3_000_000) => ({id, op: 'visual.highlight', version: 1, dependsOn: [], params: {assetId, startUs, endUs, rect, color: 'mint'}});
function analysisWithScrollAt(sample: number, content = {x: 0, y: 0, w: 1, h: 1}, emptyTarget = false): SourceVisualAnalysis {
  const quiet = '0'.repeat(GRID.cols * GRID.rows), scroll = 'f'.repeat(GRID.cols * GRID.rows);
  return {version: VISUAL_ANALYSIS_VERSION, sourceSha256: 'a'.repeat(64), width: 640, height: 360, content, chrome: {topPx: 0, bottomPx: 0}, sampleIntervalUs: SAMPLE_INTERVAL_US, grid: {...GRID}, samples: Array.from({length: 9}, (_, i) => i === sample ? scroll : quiet), blank: [], flat: Array.from({length: 9}, () => (emptyTarget ? 'f' : '0').repeat(36)), detailGrid: {...GRID}};
}
const source = (visual?: SourceVisualAnalysis) => ({id: assetId, sha256: 'a'.repeat(64), durationUs: 4_000_000, width: 640, height: 360, ...(visual ? {visual} : {})});

test('any Director: overlays end when the page scrolls under them, and off-content overlays are dropped', () => {
  const compiled = compileTimeline(plan([highlight('rule', region(.2, .3, .3, .1)), highlight('taskbar', region(.3, .97, .4, .03))]), [source(analysisWithScrollAt(3, {x: 0, y: .08, w: 1, h: .88}))]);
  const rule = compiled.effects.find(e => e.operation.id === 'rule')!;
  assert.equal(rule.endFrame, 37); // scroll first seen in the 1.5 s sample, estimated at 1.25 s (frame 37.5) → ends on the earlier frame
  assert.equal(compiled.effects.some(e => e.operation.id === 'taskbar'), false);
  assert.deepEqual(compiled.visualAdjustments?.map(a => [a.operationId, a.action, a.reason]), [['rule', 'SHORTENED', 'TARGET_CHANGED'], ['taskbar', 'DROPPED', 'OUTSIDE_CONTENT']]);
  assert.deepEqual(compiled.contentRegions, {[assetId]: {x: 0, y: .08, w: 1, h: .88}});
});

test('overlays that would flash for under half a second are dropped, and sources without analysis are unchanged', () => {
  // rather than flash before the change, the outline moves to the next steady 1.2 s.
  const early = compileTimeline(plan([highlight('flash', region(.2, .3, .3, .1))]), [source(analysisWithScrollAt(1))]);
  assert.deepEqual(early.effects.map(e => [e.startFrame, e.endFrame]), [[20, 56]]); assert.deepEqual(early.visualAdjustments?.map(a => [a.action, a.reason]), [['MOVED', 'MOVED_TO_STEADY_TARGET']]);
  const cut = {...plan([highlight('cut', region(.2, .3, .3, .1), 0, 2_000_000)]), segments: [{assetId, inUs: 0, outUs: 1_000_000, rate: 1}, {assetId, inUs: 3_000_000, outUs: 4_000_000, rate: 1}]};
  const short = compileTimeline(cut, [source()]);
  assert.equal(short.effects.length, 0, 'under 1.2 s before a cut it is left out'); assert.equal(short.visualAdjustments?.[0].reason, 'TOO_SHORT_AFTER_CHANGE');
  const plain = compileTimeline(plan([highlight('rule', region(.2, .3, .3, .1))]), [source()]);
  assert.equal(plain.effects[0].endFrame, 90); assert.equal(plain.visualAdjustments, undefined); assert.equal(plain.contentRegions, undefined);
});

test('overlays pointing at empty space are dropped', () => {
  const compiled = compileTimeline(plan([highlight('empty', region(.2, .3, .3, .1))]), [source(analysisWithScrollAt(99, undefined, true))]);
  assert.equal(compiled.effects.length, 0); assert.equal(compiled.visualAdjustments?.[0].reason, 'EMPTY_TARGET');
});

test('overlays end at a cut to non-continuous footage', () => {
  const cut = {...plan([highlight('rule', region(.2, .3, .3, .1), 0, 3_000_000)]), segments: [{assetId, inUs: 0, outUs: 2_000_000, rate: 1}, {assetId, inUs: 3_000_000, outUs: 4_000_000, rate: 1}, {assetId, inUs: 2_000_000, outUs: 3_000_000, rate: 1}]};
  const compiled = compileTimeline(cut, [source()]);
  assert.equal(compiled.effects[0].endFrame, 60); assert.equal(compiled.visualAdjustments?.[0].reason, 'CUT_AWAY');
});

test('the picture fills the frame, framed to the content region; zooms ease in and back out', () => {
  assert.deepEqual(fitSource(1920, 1080, 1280, 720), {x: 0, y: 0, width: 1280, height: 720});
  const content = {x: 0, y: .084, w: 1, h: .882};
  const view = clipViewport(assetId, {width: 1920, height: 1080}, 0, 1280, 720, [], content);
  assert.deepEqual(view.crop, {space: 'source_normalized', transformVersion: '1', ...content});
  // Content without chrome is wider than 16:9: it spans the full width with thin bars, never cropping the page sides.
  assert.ok(Math.abs(view.box.width - 1280) < 1e-9 && view.box.height > 620 && view.box.height < 720);
  const text = [{operation: {id: 'lower', op: 'text.lower_third', version: 1, dependsOn: [], params: {startUs: 0, endUs: 1e6, content: {kind: 'CREATIVE', text: 'x'}}}, startFrame: 0, endFrame: 30}];
  assert.equal(clipViewport(assetId, {width: 1920, height: 1080}, 0, 1280, 720, text as never).box.height, 720, 'text never shrinks the picture');
  assert.equal(zoomScaleAt(1, 1.7, 0, 0, 90), 1);
  assert.equal(zoomScaleAt(1, 1.7, 45, 0, 90), 1.7);
  assert.ok(zoomScaleAt(1, 1.7, 89, 0, 90) < 1.05, 'returns to the starting scale instead of snapping');
  const zoom = [{operation: {id: 'z', op: 'visual.zoom', version: 1, dependsOn: [], params: {assetId, startUs: 0, endUs: 3e6, rect: region(0, .9, .2, .1), fromScale: 1, toScale: 2}}, startFrame: 0, endFrame: 90}];
  const zoomed = clipViewport(assetId, {width: 1920, height: 1080}, 45, 1280, 720, zoom as never, content);
  assert.ok(zoomed.crop.y + zoomed.crop.h <= content.y + content.h + 1e-9, 'zoom never shows the taskbar');
});

test('plan size budget scales with output duration for every provider', () => {
  assert.equal(planOperationBudget(10_000_000), 12);
  assert.equal(planOperationBudget(63_000_000), 26);
});

test('small targets end when they close or empty out, detected on the fine detail grid', () => {
  const quiet = '0'.repeat(GRID.cols * GRID.rows), cells = DETAIL_GRID.cols * DETAIL_GRID.rows / 4;
  const structured = '0'.repeat(cells), emptied = 'f'.repeat(cells);
  const visual: SourceVisualAnalysis = {version: VISUAL_ANALYSIS_VERSION, sourceSha256: 'a'.repeat(64), width: 640, height: 360, content: {x: 0, y: 0, w: 1, h: 1}, chrome: {topPx: 0, bottomPx: 0}, sampleIntervalUs: SAMPLE_INTERVAL_US, grid: {...GRID}, samples: Array.from({length: 9}, () => quiet), blank: [], flat: Array.from({length: 9}, (_, i) => i < 4 ? structured : emptied), detailGrid: {...DETAIL_GRID}};
  const compiled = compileTimeline(plan([highlight('dropdown', region(.3, .5, .1, .1))]), [source(visual)]);
  assert.equal(compiled.visualAdjustments?.[0].reason, 'TARGET_CHANGED');
  assert.ok(compiled.effects[0].endFrame < 60 && compiled.effects[0].endFrame >= 45, `ended at ${compiled.effects[0].endFrame}`);
  const viaContext = compileTimeline(plan([highlight('dropdown', region(.3, .5, .1, .1))]), [source()], {sourceVisuals: {['a'.repeat(64)]: visual}});
  assert.equal(viaContext.effects[0].endFrame, compiled.effects[0].endFrame, 'Director validation sees the same analysis through its compile context');
});

test('evidence sampling gives every distinct screen of a second or more a frame, then fills the largest gaps', async () => {
  const {sampleTimes} = await import('../packages/understanding/chunks.js');
  assert.deepEqual(sampleTimes(0, 10_000_000, 3), [0, 4_999_999, 9_999_999], 'without analysis: evenly spaced as before');
  const times = sampleTimes(0, 60_000_000, 8, [10_000_000, 10_500_000, 11_000_000, 30_000_000, 32_000_000]);
  assert.equal(times.length, 8);
  assert.ok(times.some(t => t >= 30_000_000 && t < 32_000_000), 'the two-second screen between scene changes is sampled');
  assert.equal(times.filter(t => t >= 10_000_000 && t < 11_000_000).length, 0, 'half-second scroll steps are not sampled as screens');
  let gap = 0; for (let i = 1; i < times.length; i++) gap = Math.max(gap, times[i] - times[i - 1]);
  assert.ok(gap <= 12_000_000, `largest gap ${gap}`);
});
