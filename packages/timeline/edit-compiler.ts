import {finishMusicCues, loopMusicCue} from './music-fill.js';
import {createHash} from 'node:crypto';
import {compileTimeline, CALLOUT_MAX_CHARS, CALLOUT_MAX_WORD_CHARS, TimelineError} from './compile.js';
import type {Operation, TimelinePlan} from './schemas.js';
import type {CompileContext, TimelineSource} from './types.js';
import {sameSubject, type CreativePlan, type PlanningManifest} from '../director/plan-v2.js';
import {gridRegion} from '../understanding/scenes.js';
import {boxesAt, newInformation, padRect, snapToControl, targetPresent} from '../ingest/controls.js';
import {isSceneChange, type SourceVisualAnalysis} from '../ingest/visual-analysis.js';
import {resolveMotion} from './motion.js';

/**
 * Deterministic edit compiler (ADR-029): Director Plan V2 (creative intent) → the existing renderer timeline + production.
 * It owns every technical rule, so no renderer/compile error can ever be sent back to a Director:
 * - the simplest legal timeline form: rate-bearing segments plus overlay operations (no source graph, no concat, no
 *   dependencies), with deterministic operation ids;
 * - output clocks computed with the renderer's own half-up frame rounding;
 * - narration placed from measured (or conservatively estimated) durations, lengthening accelerated footage first;
 * - one camera operation per source at a time, crop scale ≤ 3×, bounded annotation targets and concurrency, one
 *   lower-lane text at a time, opening title in the first second, closing text to the last frame;
 * - renderer-safe creative text (numbers as words, callout limits), bounded music cues with legal crossfades;
 * - a final compileTimeline() check; a failing overlay is removed (never the footage) and recorded.
 * Zero AI calls. Every adjustment is recorded in report.corrections.
 */
export const EDIT_COMPILER_VERSION = '1.4.0';
const FPS = 30, US = 1_000_000;
export interface Correction {code: string; path: string; detail: string}
export interface MusicCandidateInfo {id: string; durationUs?: number}
export interface EditCompilerInput {
  projectId: string; evidenceClass: 'TEST_FIXTURE' | 'REAL_OWNER_MEDIA';
  plan: CreativePlan; manifest: PlanningManifest; sources: TimelineSource[]; compileContext?: CompileContext;
  narration: {mode: 'NARRATED' | 'NO_NARRATION'; voiceId: string | null; measuredUs?: Record<string, number>;
    /** Report 2026-10-13 #6: where the retained voice of each exact text is speaking (local silence detection, audio-relative). */
    speechRuns?: Record<string, Array<{startUs: number; endUs: number}>>};
  music: MusicCandidateInfo[];
  /** Validator for the finished cue list (the Director validator's musicCueIssues); empty list means legal. */
  checkMusic?: (cues: MusicCueOut[], outputDurationUs: number) => Array<{path: string; message: string}>;
}
export interface MusicCueOut {id: string; musicCandidateId: string; outputStartUs: number; outputEndUs: number; sourceOffsetUs: number; gainDb: number; fadeInUs: number; fadeOutUs: number}
export interface ProductionOut {narrationMode: 'NARRATED' | 'NO_NARRATION'; voiceId: string | null; segments: Array<{id: string; text: string; claimIds: string[]; outputStartUs: number; outputEndUs: number}>; musicCandidateId: null; musicCues?: MusicCueOut[]}
/** What the Director planned against what the finished timeline shows, and how many highlight targets are exact. */
export interface ExplanationCoverage {coverage?: Array<{step: string; status: 'SHOWN' | 'SUMMARIZED' | 'MISSING'; sceneId?: string}>; reviewItems?: string[]; cueTiming?: {measured: number; estimated: number}; captions: {planned: number; shown: number}; emphasis: {planned: number; shown: number}; chapters: {planned: number; shown: number}; narration: {planned: number; shown: number}; exactTargets: {exact: number; total: number}; missing: string[]}
export interface EditCompilerReport {version: string; corrections: Correction[]; compileAttempts: number; invariants: Array<{name: string; status: 'PASS' | 'FAIL'; detail?: string}>; outputDurationUs: number; operationCount: number; narration: Array<{text: string; durationUs: number; measured: boolean}>; explanations?: ExplanationCoverage;
  /** Report 2026-10-13 #7: every still hold with its reason and length. */ holds?: Array<{atUs: number; durationUs: number; reason: string}>; zeroAiCalls: true}
export class EditCompileError extends Error {constructor(public stage: string, public field: string, public causeCode: string, message: string, public suggestion: string) {super(message); this.name = 'EditCompileError';}}

// ── helpers ─────────────────────────────────────────────────────────────────────────────────────────────
/** The renderer's clip length: decimal rate as an exact fraction, nearest output frame, half up (compile.ts). */
const frames = (durationUs: number, rate = 1) => {
  const [whole, fraction = ''] = String(rate).split('.'), rateNum = BigInt(whole + fraction), rateDen = 10n ** BigInt(fraction.length);
  const n = BigInt(Math.round(durationUs)) * BigInt(FPS) * rateDen, d = BigInt(US) * rateNum;
  return Number((n * 2n + d) / (2n * d));
};
const usAt = (frame: number) => Math.round(frame * US / FPS);
const uuidFrom = (...parts: unknown[]) => {const h = createHash('sha256').update(JSON.stringify(parts)).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89ab'[parseInt(h[16], 16) % 4]}${h.slice(17, 20)}-${h.slice(20, 32)}`;};
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'], TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
export function numberWords(n: number): string {
  if (n < 20) return ONES[n]; if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : '');
  if (n < 1000) return ONES[Math.floor(n / 100)] + ' hundred' + (n % 100 ? ' ' + numberWords(n % 100) : '');
  if (n < 1_000_000) return numberWords(Math.floor(n / 1000)) + ' thousand' + (n % 1000 ? ' ' + numberWords(n % 1000) : '');
  return 'many';
}
/** Renderer-safe creative text: numbers become words, percent signs become the word, control characters are removed. */
/** How many number words a text shows on screen once its digits are spelled out. */
const spelledNumbers = (value: string) => (safeText(value).toLowerCase().match(/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|point)\b/g) ?? []).length;
export function safeText(value: string): string {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
    .replace(/(\d+)\.(\d+)/g, (_, a: string, b: string) => `${numberWords(Number(a))} point ${[...b].map(d => ONES[Number(d)]).join(' ')}`)
    .replace(/\d+/g, digits => numberWords(Math.min(Number(digits), 999_999)))
    .replace(/%/g, ' percent').replace(/[٠-٩۰-۹]/g, '').replace(/\s+/g, ' ').trim();
}
/** An arrow points at a small control (snapped like a callout); a spotlight frames one element (like a highlight). */
const snapPurpose = (type: string): 'HIGHLIGHT' | 'CALLOUT' | 'ZOOM' => type === 'ARROW' ? 'CALLOUT' : type === 'SPOTLIGHT' || type === 'CLICK' ? 'HIGHLIGHT' : type as 'HIGHLIGHT' | 'CALLOUT' | 'ZOOM';
const PROHIBITED = /\b(?:guaranteed?\s+(?:future\s+)?(?:profits?|returns?)|risk[- ]free|no\s+risk|always\s+wins?|outperform|win\s+rate|profitability|accuracy)\b/i;
export const estimateNarrationUs = (text: string) => Math.round((text.trim().split(/\s+/).length / 2.5 + 0.35) * 1.15 * US);
const calloutLabel = (value: string) => {let text = safeText(value).split(' ').map(w => [...w].length > CALLOUT_MAX_WORD_CHARS ? [...w].slice(0, CALLOUT_MAX_WORD_CHARS - 1).join('') + '…' : w).join(' '); if ([...text].length > CALLOUT_MAX_CHARS) text = [...text].slice(0, CALLOUT_MAX_CHARS - 1).join('').replace(/\s+\S*$/, '') + '…'; return text;};
const region = (r: {x: number; y: number; w: number; h: number}) => {const x = Math.min(0.999, Math.max(0, r.x)), y = Math.min(0.999, Math.max(0, r.y)), w = Math.max(0.001, Math.min(1 - x, r.w)), h = Math.max(0.001, Math.min(1 - y, r.h)); const q = (v: number) => Math.floor(v * 10_000) / 10_000; return {space: 'source_normalized' as const, transformVersion: '1' as const, x: q(x), y: q(y), w: q(w), h: q(h)};};
const RATE_STEPS = [4, 3, 2, 1.5, 1];
/** Time a still screen stays at normal speed so the viewer can read it before it is sped up. */
const READING_HOLD_US = 1_200_000, MAX_READING_US = 6_000_000, FINAL_MIN_RATE = 0.75;
/** Owner review #16: a still screen in a scene the viewer follows (KEEP) is read first, then only gently sped up; 4× is
 * for genuine waiting (loading, a running job, blank screens) and scenes the Director accelerates. */
const KEEP_STATIC_RATE = 2, KEEP_READING_MIN_US = 2_000_000;
/** Reading time of an explanation: about 3.3 words per second after a short settle, 2.4–5.5 s. */
const readingUs = (text: string) => Math.round(Math.min(5_500_000, Math.max(2_400_000, 1_300_000 + text.trim().split(/\s+/).length * 300_000)));
// The screen analyzer sizes a single control as up to two 9-row grid cells tall (2/9 ≈ 0.222). With h: 0.2 every
// analyzer focus target counted as "broad", so HIGHLIGHTs on them always fell back to ZOOM and could never be refined.
const MAX_TARGET = {w: 0.45, h: 0.23};

/** holdUs: a freeze of the frame at inUs. */
interface Span {sceneId: string; assetId: string; inUs: number; outUs: number; rate: number; floorRate: number; holdUs?: number; fixed?: boolean; pause?: string; enter?: 'FADE' | 'DIP' | 'SLIDE' | 'WIPE' | 'IRIS' | 'WHIP' | 'ZOOM' | 'BLUR'; holdReason?: string}
interface Placed extends Span {startFrame: number; endFrame: number}

export function compileCreativePlan(input: EditCompilerInput): {timeline: TimelinePlan; production: ProductionOut; report: EditCompilerReport} {
  const corrections: Correction[] = [], note = (code: string, path: string, detail: string) => {if (corrections.length < 200) corrections.push({code, path, detail});};
  const {plan, manifest} = input, scenes = new Map(manifest.scenes.map(s => [s.id, s])), targets = new Map(manifest.focusTargets.map(t => [t.id, t]));
  // The project's motion look (camera range, glide, idle threshold, interaction speed, reveals, flow
  // lines, sound) — absent = Clean 2D. It is frozen into the timeline so the renderer draws exactly this version's look.
  const motion = resolveMotion(input.compileContext?.motion ?? null), idleUs = motion.pacingConfig.maxIdleGapMs * 1000, cam = motion.cameraConfig;
  const sourceById = new Map(input.sources.map(s => [s.id, s]));
  const visualFor = (assetId: string): SourceVisualAnalysis | undefined => {const s = sourceById.get(assetId); if (!s) return undefined; const v = s.visual ?? input.compileContext?.sourceVisuals?.[s.sha256]; return v && v.sourceSha256 === s.sha256 ? v : undefined;};
  /** Reading time for a still screen follows how much new information it shows (elements that were not on
   * screen just before): a spinner on an unchanged page is waiting (short hold), a results table or settings panel is read. */
  const readingHoldUs = (assetId: string, atUs: number) => {const c = visualFor(assetId)?.controls; if (!c) return READING_HOLD_US; return Math.round(Math.min(MAX_READING_US, Math.max(READING_HOLD_US, US + newInformation(c, atUs + 300_000) * 120_000)));};
  const sourceOrder = new Map(input.sources.map((s, i) => [s.id, i])), chronological = (a: string, b: string) => {const x = scenes.get(a)!, y = scenes.get(b)!; return (sourceOrder.get(x.sourceId) ?? 0) - (sourceOrder.get(y.sourceId) ?? 0) || x.startUs - y.startUs;};
  // The owner's exact cuts and speeds (source time) are binding; automatic pacing stays out of them.
  const exact = (plan as {exact?: {cuts?: Array<{fromUs: number; toUs: number; sourceId?: string}>; speeds?: Array<{fromUs: number; toUs: number; rate: number; sourceId?: string}>; crop?: {x: number; y: number; w: number; h: number; sourceId?: string} | null}}).exact;
  const onlySource = input.sources.length === 1 ? input.sources[0].id : null, ofSource = <T extends {sourceId?: string; fromUs: number; toUs: number}>(list: T[] | undefined, what: string) => (list ?? []).flatMap((r, i) => {const sourceId = r.sourceId ?? onlySource; if (!sourceId || !sourceById.has(sourceId) || r.toUs <= r.fromUs) {note('EXACT_RANGE_IGNORED', `exact.${what}.${i}`, 'This range names no recording of this project or ends before it starts.'); return [];} return [{...r, sourceId}];});
  const exactCuts = ofSource(exact?.cuts, 'cuts'), exactSpeeds = ofSource(exact?.speeds, 'speeds');
  const ownerRange = (sourceId: string, a: number, b: number) => [...exactCuts, ...exactSpeeds].some(r => r.sourceId === sourceId && r.fromUs < b && a < r.toUs);
  // ── 1. scene decisions ──
  const entries = new Map<string, CreativePlan['scenes'][number]>();
  for (const [i, entry] of plan.scenes.entries()) {if (!scenes.has(entry.sceneId)) {note('UNKNOWN_SCENE_DROPPED', `scenes.${i}`, `Scene ${entry.sceneId} does not exist.`); continue;} if (entries.has(entry.sceneId)) {note('DUPLICATE_SCENE_IGNORED', `scenes.${i}`, `Second entry for ${entry.sceneId} ignored.`); continue;} entries.set(entry.sceneId, entry);}
  // A kept scene the plan explains in no way (no
  // caption, narration, emphasis or step label) is sped through instead of playing as dead air.
  for (const [id, entry] of entries) {
    const scene = scenes.get(id)!;
    if (entry.action === 'KEEP' && !entry.caption && !entry.narration && !entry.emphasis.length && !entry.chapter && scene.endUs - scene.startUs > 3 * US) {entries.set(id, {...entry, action: 'ACCELERATE'}); note('UNEXPLAINED_SCENE_ACCELERATED', `scene ${id}`, 'Nothing explains this scene, so it is sped through instead of playing as dead time.');}
  }
  const mentioned = [...entries.keys()].filter(id => entries.get(id)!.action !== 'REMOVE');
  const inOrder = mentioned.every((id, i) => i === 0 || chronological(mentioned[i - 1], id) < 0);
  let order: string[];
  if (inOrder) {
    order = [...scenes.keys()].sort(chronological).filter(id => {const entry = entries.get(id), scene = scenes.get(id)!; if (entry) return entry.action !== 'REMOVE'; if (scene.kind === 'BLANK') {note('UNMENTIONED_BLANK_REMOVED', `scene ${id}`, 'Blank scene not mentioned by the Director was cut.'); return false;} note('UNMENTIONED_SCENE_ACCELERATED', `scene ${id}`, 'Scene not mentioned by the Director is kept sped up for continuity.'); return true;});
  } else {order = mentioned; note('CUSTOM_ORDER', 'scenes', 'The Director reordered scenes; unmentioned scenes are omitted.');}
  if (!order.length) throw new EditCompileError('COMPILE', 'scenes', 'NO_SCENES_KEPT', 'The creative plan keeps no scene.', 'The Director semantic check should have caught this; keep at least one scene.');
  // ── 2. source spans with pacing ──
  const accelerate = {RELAXED: 2, BALANCED: 3, BRISK: 4}[plan.pacing];
  let spans: Span[] = [], lastEnterAt = -10;
  for (const id of order) {
    const scene = scenes.get(id)!, entry = entries.get(id), action = entry?.action ?? 'ACCELERATE', emphasized = !!entry?.emphasis.length;
    // Kept interaction footage (typing, dropdowns, menus) plays at the motion look's interaction speed (1 = real time).
    const base = action === 'KEEP' ? motion.pacingConfig.dropdownSpeedMultiplier : emphasized ? Math.min(accelerate, 2) : accelerate;
    // Mark blank spans (always ≥ 3×) and long static spans (sped up, very long ones trimmed in the middle).
    const marks: Array<{startUs: number; endUs: number; rate: number; floor: number}> = [];
    // Blank/loading frames longer than the idle threshold are cut down to a short beat (0.2 s each side
    // at 4×); shorter ones play at 4×.
    for (const b of scene.blankUs) {
      if (b.endUs - b.startUs > idleUs + 400_000) {marks.push({startUs: b.startUs, endUs: b.startUs + 200_000, rate: 4, floor: 3}, {startUs: b.startUs + 200_000, endUs: b.endUs - 200_000, rate: 0, floor: 0}, {startUs: b.endUs - 200_000, endUs: b.endUs, rate: 4, floor: 3}); note('BLANK_TRIMMED', `scene ${id}`, `Blank/loading screen ${(b.startUs / US).toFixed(1)}–${(b.endUs / US).toFixed(1)} s cut down (over the ${(idleUs / US).toFixed(1)} s idle limit).`);}
      else if (b.endUs - b.startUs >= 500_000) marks.push({...b, rate: 4, floor: 3});
    }
    // A page reached by navigation that first shows a blank screen, a spinner or a
    // skeleton (the screen repaints again and again before it settles) is cut straight from the click to the first settled,
    // fully drawn frame of the new page. Content-agnostic: only the screen's own change and blank analysis decide.
    {const v = visualFor(scene.sourceId), head = Math.min(4_000_000, (scene.endUs - scene.startUs) * 0.7);
      if (v && head > 600_000) {
        const at = Math.floor(scene.startUs / v.sampleIntervalUs), navigated = [-1, 0, 1].some(d => isSceneChange(v, at + d));
        const repaints = Array.from({length: Math.ceil(head / v.sampleIntervalUs)}, (_, k) => at + 1 + k).filter(i => isSceneChange(v, i)).length;
        const blankAtStart = scene.blankUs.some(b => b.startUs < scene.startUs + 1_500_000 && b.endUs > scene.startUs);
        const settled = scene.staticUs.find(x => x.startUs > scene.startUs + 300_000 && x.startUs < scene.startUs + head && x.endUs - x.startUs >= 800_000);
        if (navigated && (blankAtStart || repaints >= 2) && settled) {
          const from = scene.startUs + 150_000, to = settled.startUs;
          if (to - from >= 300_000) {for (let k = marks.length - 1; k >= 0; k--) if (marks[k].startUs < to && from < marks[k].endUs) marks.splice(k, 1); marks.push({startUs: from, endUs: to, rate: 0, floor: 0}); note('LOADING_TRIMMED', `scene ${id}`, `Loading frames ${(from / US).toFixed(1)}–${(to / US).toFixed(1)} s cut: the video goes from the click straight to the finished page.`);}
        }
      }}
    // Unchanging screens: a reading hold at normal speed, then the rest at 4×; very long waits are cut in the
    // middle. Every sped-up part can slow back down (floor 1) when narration needs the time.
    if (base < 2) for (const s of scene.staticUs) {
      const hold = Math.max(KEEP_READING_MIN_US, readingHoldUs(scene.sourceId, s.startUs)), length = s.endUs - s.startUs; if (length < hold + 1_500_000 || marks.some(m => m.startUs < s.endUs && s.startUs < m.endUs)) continue;
      const holdEnd = s.startUs + hold, rest = s.endUs - holdEnd;
      if (rest > Math.max(3_600_000, idleUs + 2_000_000)) {marks.push({startUs: holdEnd, endUs: holdEnd + 2 * US, rate: KEEP_STATIC_RATE, floor: 1}, {startUs: holdEnd + 2 * US, endUs: s.endUs - 1_500_000, rate: 0, floor: 0}, {startUs: s.endUs - 1_500_000, endUs: s.endUs, rate: KEEP_STATIC_RATE, floor: 1}); note('STATIC_TRIMMED', `scene ${id}`, `Unchanging screen ${(s.startUs / US).toFixed(1)}–${(s.endUs / US).toFixed(1)} s: ${(hold / US).toFixed(1)} s to read, then sped up and the middle ${((rest - 3.5 * US) / US).toFixed(1)} s cut.`);}
      else {marks.push({startUs: holdEnd, endUs: s.endUs, rate: KEEP_STATIC_RATE, floor: 1}); note('STATIC_ACCELERATED', `scene ${id}`, `Unchanging screen ${(s.startUs / US).toFixed(1)}–${(s.endUs / US).toFixed(1)} s: ${(hold / US).toFixed(1)} s to read, the rest at ${KEEP_STATIC_RATE}×.`);}
    }
    // Waiting inside a sped-up scene: long unchanging stretches play at 4× and
    // anything past 12 s is cut in the middle.
    // An unchanging stretch longer than the idle threshold inside a sped-up scene plays at
    // 4× and, past threshold + 1.5 s, keeps only 0.75 s at each end (the middle is cut). Test13: a wait that opens on a newly
    // shown page (a results page, 39 new elements) is first read at normal speed.
    if (base >= 2) for (const s of scene.staticUs) {
      const length = s.endUs - s.startUs; if (length < Math.max(1_000_000, idleUs) || marks.some(m => m.startUs < s.endUs && s.startUs < m.endUs)) continue;
      const info = visualFor(scene.sourceId)?.controls ? newInformation(visualFor(scene.sourceId)!.controls!, s.startUs + 300_000) : 0, read = info >= 15 && base < 4 ? Math.max(0, Math.min(readingHoldUs(scene.sourceId, s.startUs), length - 1_000_000)) : 0;
      if (read > 0) marks.push({startUs: s.startUs, endUs: s.startUs + read, rate: 1, floor: 1});
      const a = s.startUs + read, rest = s.endUs - a;
      if (rest > idleUs + 1_500_000) {marks.push({startUs: a, endUs: a + 750_000, rate: 4, floor: 1}, {startUs: a + 750_000, endUs: s.endUs - 750_000, rate: 0, floor: 0}, {startUs: s.endUs - 750_000, endUs: s.endUs, rate: 4, floor: 1}); note('WAIT_TRIMMED', `scene ${id}`, `Waiting screen ${(s.startUs / US).toFixed(1)}–${(s.endUs / US).toFixed(1)} s${read ? ` read for ${(read / US).toFixed(1)} s, then` : ''} sped up and the middle ${((rest - 1_500_000) / US).toFixed(1)} s cut.`);}
      else if (rest > 0) {marks.push({startUs: a, endUs: s.endUs, rate: 4, floor: 1}); note('WAIT_ACCELERATED', `scene ${id}`, `Waiting screen ${(s.startUs / US).toFixed(1)}–${(s.endUs / US).toFixed(1)} s played at 4×${read ? ` after ${(read / US).toFixed(1)} s to read the new page` : ''}.`);}
    }
    {const own = marks.filter(m => !ownerRange(scene.sourceId, m.startUs, m.endUs)); marks.length = 0; marks.push(...own);}
    marks.sort((a, b) => a.startUs - b.startUs);
    const firstSpan = spans.length;
    let cursor = scene.startUs;
    const push = (inUs: number, outUs: number, rate: number, floor: number) => {if (outUs - inUs <= 0 || rate === 0) return; const last = spans.at(-1); if (last && last.sceneId === id && last.outUs === inUs && last.rate === rate) {last.outUs = outUs; return;} spans.push({sceneId: id, assetId: scene.sourceId, inUs, outUs, rate, floorRate: floor});};
    for (const m of marks) {const start = Math.max(cursor, m.startUs), end = Math.min(scene.endUs, m.endUs); if (end <= start) continue; push(cursor, start, base, action === 'KEEP' ? 1 : 1); push(start, end, m.rate, m.floor); cursor = end;}
    push(cursor, scene.endUs, base, 1);
    // Report 2026-10-13 #8: transitions come from the shared catalog at meaningful changes: a new chapter dips from dark when
    // the Director gave none, and two entrances are never closer than three scenes.
    let transition = entry?.transition; const at = order.indexOf(id);
    if (!transition && entry?.chapter && at > 0) {transition = 'DIP'; note('CHAPTER_TRANSITION', `scene ${id}`, 'A new chapter begins: the scene dips in from dark.');}
    if (transition && transition !== 'CUT' && at - lastEnterAt < 3) {note('TRANSITION_SPACED', `scene ${id}`, `The ${transition.toLowerCase()} transition is left out: another transition is less than three scenes earlier.`); transition = undefined;}
    // Never blend through a scroll. Where this scene continues the previous one's footage while the page
    // is moving, the picture simply keeps playing (a clean action cut) instead of dissolving over the scroll.
    if (transition && transition !== 'CUT' && spans[firstSpan] && firstSpan > 0) {
      const prev = spans[firstSpan - 1], first = spans[firstSpan], v = visualFor(first.assetId);
      if (prev.assetId === first.assetId && Math.abs(prev.outUs - first.inUs) <= 150_000 && v) {const i = Math.floor(first.inUs / v.sampleIntervalUs); if ([i - 1, i, i + 1, i + 2].some(k => k >= 0 && isSceneChange(v, k))) {note('TRANSITION_ON_SCROLL_DROPPED', `scene ${id}`, `The ${transition.toLowerCase()} transition is left out: the page is scrolling or changing right here, so the footage simply continues.`); transition = undefined;}}
    }
    // Two parts of the same page never dissolve into each other (double-image
    // ghosting). Within one recording a transition is kept only at a real route change — a loading or blank moment at the
    // cut — otherwise it is a clean hard cut; transitions between different recordings stay.
    if (transition && transition !== 'CUT' && spans[firstSpan] && firstSpan > 0) {
      const prev = spans[firstSpan - 1], first = spans[firstSpan];
      if (prev.assetId === first.assetId) {
        const near = (list: Array<{startUs: number; endUs: number}>, at: number) => list.some(b => b.startUs < at + 1_500_000 && b.endUs > at - 1_500_000);
        const route = near(scenes.get(prev.sceneId)?.blankUs ?? [], prev.outUs) || near(scene.blankUs, first.inUs);
        if (!route) {note('SAME_PAGE_TRANSITION_DROPPED', `scene ${id}`, `The ${transition.toLowerCase()} transition is left out: both sides show the same page, so it is a clean cut (no double image).`); transition = undefined;}
      }
    }
    if (transition && transition !== 'CUT' && spans[firstSpan]) {spans[firstSpan].enter = transition; const ms = entry?.transitionMs ?? (plan as {look?: {transitionMs?: number}}).look?.transitionMs; if (ms) (spans[firstSpan] as {enterMs?: number}).enterMs = ms; lastEnterAt = at; note('SCENE_TRANSITION', `scene ${id}`, `Comes in with a ${transition.toLowerCase()} transition.`);}
  }
  if (exactCuts.length || exactSpeeds.length) {
    const out: Span[] = [];
    for (const s of spans) {
      const rs = [...exactCuts, ...exactSpeeds].filter(r => r.sourceId === s.assetId && r.fromUs < s.outUs && s.inUs < r.toUs);
      if (!rs.length) {out.push(s); continue;}
      const bounds = [...new Set([s.inUs, s.outUs, ...rs.flatMap(r => [r.fromUs, r.toUs]).filter(t => t > s.inUs && t < s.outUs)])].sort((a, b) => a - b);
      let first = true;
      for (let i = 0; i < bounds.length - 1; i++) {
        const a = bounds[i], b = bounds[i + 1], mid = (a + b) / 2, inside = (r: {sourceId: string; fromUs: number; toUs: number}) => r.sourceId === s.assetId && r.fromUs <= mid && mid < r.toUs;
        if (exactCuts.some(inside)) continue;
        const speed = exactSpeeds.filter(inside).at(-1), piece: Span = {...s, inUs: a, outUs: b, ...(speed ? {rate: speed.rate, floorRate: speed.rate, fixed: true} : {})};
        if (!first) delete piece.enter; first = false; out.push(piece);
      }
    }
    spans = out; order = order.filter(id => spans.some(s => s.sceneId === id));
    note('EXACT_EDITS_APPLIED', 'exact', `${exactCuts.length} cut(s) and ${exactSpeeds.length} speed change(s) applied exactly as the owner gave them.`);
    if (!spans.length) throw new EditCompileError('COMPILE', 'exact.cuts', 'NO_FOOTAGE_LEFT', 'The exact cuts remove the whole recording.', 'Keep at least part of the recording.');
  }
  // Tiny spans (under three output frames) merge into their neighbour's rate or are dropped. A tiny blank/loading beat
  // (floor ≥ 3×) is dropped: merged into a neighbour it would play at that neighbour's (possibly normal) speed.
  spans = spans.filter((s, i) => {if (frames(s.outUs - s.inUs, s.rate) >= 3) return true; if (s.floorRate > 1) return false; const prev = spans[i - 1]; if (prev && prev.assetId === s.assetId && prev.outUs === s.inUs) {prev.outUs = s.outUs; return false;} const next = spans[i + 1]; if (next && next.assetId === s.assetId && next.inUs === s.outUs) {next.inUs = s.inUs; return false;} return false;});
  // ── 2b. pauses: an emphasis with pause freezes the frame where the final values are on screen, so the
  // viewer reads the settled setting instead of remembering intermediate ones. END = the last still moment of the scene.
  for (const id of order) {
    const entry = entries.get(id), scene = scenes.get(id)!; if (!entry || entry.action === 'REMOVE') continue;
    for (const [j, e] of entry.emphasis.entries()) {
      if (!e.pause) continue;
      // END means after the scene's actions. A still stretch counts only when it ends in the last
      // 40 % of the scene; the scene's only still moment being its first second used to freeze the picture before the
      // action (DOGE chosen after the voice had already said so over a frozen BTCUSDT screen).
      const last = scene.staticUs.filter(st => st.endUs > scene.startUs && st.startUs < scene.endUs && Math.min(st.endUs, scene.endUs) >= scene.startUs + (scene.endUs - scene.startUs) * 0.6).at(-1);
      let at = e.at === 'START' ? scene.startUs + Math.min(US, (scene.endUs - scene.startUs) / 4) : e.at === 'MIDDLE' ? (scene.startUs + scene.endUs) / 2 : last ? Math.min(last.endUs, scene.endUs) - 250_000 : scene.endUs - 300_000;
      at = Math.round(Math.max(scene.startUs + 50_000, Math.min(scene.endUs - 100_000, at)));
      const index = spans.findIndex(p => !p.holdUs && p.sceneId === id && p.inUs <= at && at < p.outUs);
      if (index < 0) {note('PAUSE_SKIPPED', `scene ${id} emphasis ${j + 1}`, 'That moment of the scene is cut; no pause added.'); continue;}
      const p = spans[index], holdUs = Math.min(8 * US, readingUs(e.label ?? '') + US), parts: Span[] = [];
      if (at - p.inUs >= 40_000) parts.push({...p, outUs: at});
      parts.push({sceneId: id, assetId: p.assetId, inUs: at, outUs: at, rate: 1, floorRate: 1, holdUs, pause: `${id}:${j}`, holdReason: 'Reading the settled values while they are explained'});
      if (p.outUs - at >= 40_000) parts.push({...p, inUs: at});
      spans.splice(index, 1, ...parts);
      note('PAUSED_ON_VALUES', `scene ${id} emphasis ${j + 1}`, `The picture holds ${(holdUs / US).toFixed(1)} s on the settled values while they are explained.`);
    }
  }
  const spanFrames = (s: Span) => s.holdUs ? frames(s.holdUs) : frames(s.outUs - s.inUs, s.rate);
  const place = (): Placed[] => {let cursor = 0; return spans.map(s => {const n = spanFrames(s), placed = {...s, startFrame: cursor, endFrame: cursor + n}; cursor += n; return placed;});};
  const sceneSpan = (placed: Placed[], id: string) => {const list = placed.filter(p => p.sceneId === id); return list.length ? {start: list[0].startFrame, end: list.at(-1)!.endFrame} : null;};
  // ── 3. narration placement (measured durations when available) ──
  const narrated = input.narration.mode === 'NARRATED' && !!input.narration.voiceId;
  let lines = narrated ? order.flatMap(id => {const raw = entries.get(id)?.narration; if (!raw) return []; const text = safeText(raw); if (PROHIBITED.test(text)) {note('NARRATION_PROHIBITED_DROPPED', `scene ${id}`, 'A narration line with a performance claim was dropped.'); return [];} if (text !== raw.trim()) note('NARRATION_TEXT_NORMALIZED', `scene ${id}`, 'Numbers were written as words for speech and on-screen safety.'); const measured = input.narration.measuredUs?.[text]; return [{sceneId: id, text, durationUs: measured ?? estimateNarrationUs(text), measured: measured !== undefined}];}) : [];
  const layout = (placed: Placed[]) => {const out: Array<{startUs: number; endUs: number}> = []; let prev = 0; for (const line of lines) {const span = sceneSpan(placed, line.sceneId)!; const start = Math.max(usAt(span.start) + (span.start === 0 ? 400_000 : 250_000), prev + 200_000); out.push({startUs: start, endUs: start + line.durationUs}); prev = start + line.durationUs;} return out;};
  const plannedNarration = lines.length;
  let placed = place(), finalRate: number | null = null; const driftHeld = new Set<string>();
  for (let iteration = 0; iteration < 400; iteration++) {
    const windows = layout(placed), total = usAt(placed.at(-1)!.endFrame);
    // First violation: the last line must finish before the closing tail; each line must begin while its scene is visible.
    let violation = -1;
    for (let i = 0; i < lines.length; i++) {const span = sceneSpan(placed, lines[i].sceneId)!; if (windows[i].startUs > usAt(span.end) - 300_000) {violation = i; break;}}
    const overflow = windows.length ? windows.at(-1)!.endUs + 600_000 - total : 0;
    if (violation < 0 && overflow <= 0) {
      // A line should not keep describing a scene long after it has left the screen: slow that scene's own
      // sped-up footage when it has some (never below normal speed).
      const late = lines.findIndex((line, i) => {const span = sceneSpan(placed, line.sceneId)!; return windows[i].endUs > usAt(span.end) + 1_200_000 && spans.some(q => q.sceneId === line.sceneId && q.rate > q.floorRate && q.rate > 1);});
      if (late < 0) break;
      const slow = spans.filter(q => q.sceneId === lines[late].sceneId && q.rate > q.floorRate && q.rate > 1).sort((a, b) => b.rate - a.rate)[0], next = RATE_STEPS.find(r => r < slow.rate && r >= slow.floorRate) ?? 1;
      note('ACCELERATION_REDUCED_FOR_NARRATION', `scene ${slow.sceneId}`, `Played at ${next}× instead of ${slow.rate}× so its narration ends while it is on screen.`); slow.rate = next; placed = place(); continue;
    }
    // Lengthen accelerated footage between the previous line's scene and the violating one (or anywhere after the last line's scene).
    const from = violation > 0 ? order.indexOf(lines[violation - 1].sceneId) : violation === 0 ? 0 : order.indexOf(lines.at(-1)!.sceneId), to = violation >= 0 ? order.indexOf(lines[violation].sceneId) : order.length - 1;
    const window = new Set(order.slice(Math.max(0, from), to + 1));
    const candidate = spans.filter(s => window.has(s.sceneId) && s.rate > s.floorRate && s.rate > 1).sort((a, b) => b.rate - a.rate || (b.outUs - b.inUs) - (a.outUs - a.inUs))[0]
      ?? (violation < 0 ? spans.filter(s => s.rate > s.floorRate && s.rate > 1).sort((a, b) => b.rate - a.rate)[0] : undefined);
    if (candidate) {const next = RATE_STEPS.find(r => r < candidate.rate && r >= candidate.floorRate) ?? 1; note('ACCELERATION_REDUCED_FOR_NARRATION', `scene ${candidate.sceneId}`, `Played at ${next}× instead of ${candidate.rate}× to fit narration.`); candidate.rate = next; placed = place(); continue;}
    if (violation >= 0) {
      // Report 2026-10-13 #6: the earlier line is still being spoken when this scene ends. Hold the previous scene's last frame
      // (the screen that line explains) just long enough, once per scene and at most three seconds, so this line starts while
      // its own scene is on screen; only when that is not possible is the drift accepted and recorded.
      const vid = lines[violation].sceneId, vi = order.indexOf(vid), prevId = vi > 0 ? order[vi - 1] : null, vSpan = sceneSpan(placed, vid)!;
      const need = windows[violation].startUs - (usAt(vSpan.end) - 300_000) + 400_000, lastOfPrev = prevId ? spans.map(q => q.sceneId === prevId && !q.holdUs).lastIndexOf(true) : -1;
      if (prevId && lastOfPrev >= 0 && need > 0 && need <= 3 * US && !driftHeld.has(vid)) {
        const q = spans[lastOfPrev], holdAt = Math.max(q.inUs, q.outUs - 40_000);
        spans.splice(lastOfPrev + 1, 0, {sceneId: prevId, assetId: q.assetId, inUs: holdAt, outUs: holdAt, rate: 1, floorRate: 1, holdUs: Math.round(Math.max(500_000, need)), holdReason: 'The explanation of this screen finishes before the next step'});
        driftHeld.add(vid); note('HELD_FOR_NARRATION', `scene ${prevId}`, `The last frame holds ${(Math.max(500_000, need) / US).toFixed(1)} s so the voice finishes before scene ${vid} begins.`); placed = place(); continue;
      }
      note('NARRATION_DRIFT', `scene ${vid}`, 'Narration for this scene starts after the scene; earlier narration is long and no short hold could fix it.');
    }
    if (overflow > 0) {
      const last = spans.at(-1)!;
      if (last.holdUs) {const dropped = lines.pop()!; note('NARRATION_DROPPED', `scene ${dropped.sceneId}`, 'The final narration line could not fit the available footage and was dropped.'); continue;}
      finalRate ??= last.rate;
      if (last.rate > FINAL_MIN_RATE && !last.fixed) {const needed = frames(overflow) + 1, length = last.outUs - last.inUs, rate = Math.max(FINAL_MIN_RATE, Math.floor(length * FPS / US / (frames(length, last.rate) + needed) * 100) / 100); note('FINAL_SCENE_EXTENDED', `scene ${last.sceneId}`, `Final scene slowed to ${rate}× so narration ends before the video.`); last.rate = rate; last.floorRate = rate; placed = place(); continue;}
      // Undo the final-scene slowdown before dropping a line, otherwise the slowed ending plays in silence.
      if (finalRate !== null && last.rate !== finalRate) {last.rate = finalRate; last.floorRate = Math.min(last.floorRate, finalRate); placed = place();}
      const dropped = lines.pop()!; note('NARRATION_DROPPED', `scene ${dropped.sceneId}`, 'The final narration line could not fit the available footage and was dropped.'); continue;
    }
    break;
  }
  // ── 3b. closing screen: the video ends on a finished, still screen. The final footage
  // stops at the last moment its screen is settled (a menu or popup opened after it is not shown), and that frame holds
  // under the end card, which starts once the last narration line has finished.
  // The end card is the last 3.5 s of the video, to its final frame.
  const CLOSE_US = 3_500_000;
  let closingHoldStartUs: number | null = null;
  {
    const lastIndex = spans.map(p => !p.holdUs).lastIndexOf(true), last = spans[lastIndex], scene = scenes.get(last.sceneId)!;
    const settled = scene.staticUs.filter(st => st.endUs > last.inUs + 300_000 && st.startUs < last.outUs).at(-1);
    let at = last.outUs - 40_000;
    if (settled && settled.endUs < last.outUs && last.outUs - settled.endUs <= 3_500_000) {at = Math.max(last.inUs + 300_000, Math.min(settled.endUs, last.outUs) - 150_000); note('CLOSING_ON_SETTLED_SCREEN', `scene ${last.sceneId}`, `The last ${((last.outUs - at) / US).toFixed(1)} s (the screen changing again) are left out; the video ends on the settled screen.`);}
    if (at < last.outUs - 40_000) {last.outUs = at + 40_000; spans.splice(lastIndex + 1);}
    // The final step is on screen for at least 4.5 s (at most 6 s with this rule)
    // before the end card: its sped-up parts play at normal speed first, then its settled screen holds for the rest.
    {const FINAL_MIN = 4_500_000, FINAL_MAX = 6_000_000, mine = () => spans.filter(p => p.sceneId === last.sceneId), length = () => mine().reduce((n, p) => n + (p.holdUs ?? Math.round((p.outUs - p.inUs) / p.rate)), 0);
      if (length() < FINAL_MIN) {
        // Blank/loading beats keep their ≥ 3× floor; the settled screen's hold below covers the rest.
        for (const p of mine()) if (!p.holdUs && p.rate > 1 && !p.fixed && p.floorRate <= 1) {p.rate = 1; p.floorRate = Math.min(p.floorRate, 1);}
        const need = Math.min(FINAL_MIN, FINAL_MAX) - length();
        if (need > 100_000) spans.push({sceneId: last.sceneId, assetId: last.assetId, inUs: at, outUs: at, rate: 1, floorRate: 1, holdUs: Math.round(need), holdReason: 'The final step stays on screen long enough to read'});
        note('FINAL_STEP_LENGTHENED', `scene ${last.sceneId}`, `The final step is shown for ${(Math.max(length(), FINAL_MIN) / US).toFixed(1)} s before the end card.`);
      }}
    const w = layout(place()), lastEnd = w.length ? w.at(-1)!.endUs : 0, footageEnd = usAt(place().at(-1)!.endFrame);
    const holdUs = Math.min(10 * US, Math.max(CLOSE_US, lastEnd + 400_000 + CLOSE_US - footageEnd));
    closingHoldStartUs = footageEnd;
    spans.push({sceneId: last.sceneId, assetId: last.assetId, inUs: at, outUs: at, rate: 1, floorRate: 1, holdUs, holdReason: 'Closing: the finished screen under the end card'});
    placed = place();
  }
  const totalFrames = placed.at(-1)!.endFrame, total = usAt(totalFrames), windows = layout(placed);
  const lastNarrationEnd = windows.length ? windows.at(-1)!.endUs : 0;
  // ── 4. overlays ──
  const content = (assetId: string) => manifest.contentRects[assetId] ?? {x: 0, y: 0, w: 1, h: 1};
  interface Draft {priority: number; op: Operation}
  const drafts: Draft[] = [];
  let opIndex = 0; const nextId = (kind: string) => `${kind}-${String(++opIndex).padStart(3, '0')}`;
  const titleText = safeText(plan.title), openingText = safeText(plan.opening.text), closingText = safeText(plan.closing.text);
  const closeStart = Math.max(0, total - CLOSE_US); void closingHoldStartUs;
  if (lastNarrationEnd > closeStart) note('CLOSING_OVER_NARRATION', 'closing', 'The footage could not be extended enough; the end card begins while the last line is still spoken.');
  // A short opening promise over the first scene, so the interface is visible at once.
  const titleEnd = Math.min(3 * US, closeStart);
  const top: Array<{start: number; end: number}> = [];
  if (titleEnd >= US && !PROHIBITED.test(openingText)) {drafts.push({priority: 100, op: {id: nextId('title'), op: 'text.title', version: 1, dependsOn: [], params: {startUs: 0, endUs: titleEnd, content: {kind: 'CREATIVE', text: openingText.slice(0, 180)}, look: (input.plan as {opening?: {look?: 'HERO' | 'CORNER'}}).opening?.look ?? 'HERO'}} as Operation}); top.push({start: 0, end: titleEnd});}
  else note('OPENING_SKIPPED', 'opening', 'The video is too short for an opening title or the text is not allowed.');
  if (!PROHIBITED.test(closingText)) drafts.push({priority: 99, op: {id: nextId('closing'), op: 'text.cta', version: 1, dependsOn: [], params: {startUs: closeStart, endUs: total, content: {kind: 'CREATIVE', text: closingText.slice(0, 180)}}} as Operation});
  interface LaneItem {start: number; end: number; kind: 'CAPTION' | 'CLOSING'; op?: Operation}
  const camera = new Map<string, Array<{start: number; end: number; op?: Operation}>>(), annotations: Array<{start: number; end: number}> = [], lane: LaneItem[] = [{start: closeStart, end: total, kind: 'CLOSING'}];
  const free = (list: Array<{start: number; end: number}>, start: number, end: number, limit = 1) => list.filter(i => i.start < end && start < i.end).length < limit;
  const sceneTargets = (id: string) => manifest.focusTargets.filter(t => t.sceneId === id);
  const inside = (a: {x: number; y: number; w: number; h: number}, b: {x: number; y: number; w: number; h: number}) => {const cx = a.x + a.w / 2, cy = a.y + a.h / 2; return cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h;};
  /** Output-time windows of a scene where the screen does not change (its unchanging source stretches on the output clock). */
  const stillWindows = (id: string, list: Placed[]) => {const scene = scenes.get(id)!, out: Array<{start: number; end: number}> = [];
    for (const st of scene.staticUs) for (const p of list.filter(q => q.sceneId === id)) {const a = Math.max(st.startUs, p.inUs), b = Math.min(st.endUs, p.outUs); if (b - a < 300_000) continue; const start = usAt(p.startFrame) + Math.round((a - p.inUs) / p.rate), end = usAt(p.startFrame) + Math.round((b - p.inUs) / p.rate); out.push({start, end});}
    return out.sort((x, y) => (y.end - y.start) - (x.end - x.start));};
  /** Source time shown at output time t. */
  const srcAt = (t: number) => {const frame = Math.max(0, Math.min(totalFrames - 1, Math.floor(t * FPS / US))), p = placed.find(q => frame >= q.startFrame && frame < q.endFrame) ?? placed.at(-1)!; if (p.holdUs) return p.inUs; return Math.min(p.outUs - 1, Math.max(p.inUs, Math.round(p.inUs + (t - usAt(p.startFrame)) * p.rate)));};
  const fastest = (a: number, b: number) => Math.max(1, ...placed.filter(p => usAt(p.startFrame) < b && a < usAt(p.endFrame)).map(p => p.rate));
  /** First window in [from, latestStart] (100 ms steps) that fits at least min and at most want before limit, clear of list. */
  const slot = (list: Array<{start: number; end: number}>, from: number, latestStart: number, limit: number, want: number, min: number) => {for (let t = from; t <= latestStart; t += 100_000) {let end = Math.min(t + want, limit); for (const i of list) if (i.start < end && t < i.end) end = Math.min(end, i.start <= t ? t : i.start); if (end - t >= min) return {start: t, end};} return null;};
  // With the continuous camera (glide), close views may follow each other closely: the camera travels between them.
  const CAMERA_GAP_US = cam.glideGapMs > 0 ? 300_000 : 1_500_000;
  /** Output time of a source moment inside a scene's played footage (holds excluded), or null when that moment is cut. */
  const outAt = (id: string, src: number) => {const p = placed.find(q => q.sceneId === id && !q.holdUs && q.inUs <= src && src < q.outUs); return p ? usAt(p.startFrame) + Math.round((src - p.inUs) / p.rate) : null;};
  /** Owner review #21: a scene that opens on a loading page (a blank screen, or the page replaced in its first three seconds)
   * is explained from the moment its screen has settled, so results are never described over a half-drawn chart. */
  const settleAt = (id: string, s0: number) => {
    const scene = scenes.get(id)!, v = visualFor(scene.sourceId);
    const loading = scene.blankUs.some(b => b.startUs < scene.startUs + 1_500_000 && b.endUs > scene.startUs) || (!!v && Array.from({length: 6}, (_, k) => Math.floor((scene.startUs + k * 500_000) / v.sampleIntervalUs)).some(i => isSceneChange(v, i)));
    if (!loading) return s0;
    const st = scene.staticUs.find(x => x.startUs >= scene.startUs && x.startUs < scene.startUs + (scene.endUs - scene.startUs) * 0.7 && x.endUs - x.startUs >= 800_000), t = st ? outAt(id, st.startUs + 150_000) : null;
    return t !== null && t > s0 ? t : s0;
  };
  /** True when the page scrolls or is replaced between two output times: a close view must not ride through it. */
  const pageChanges = (assetId: string, a: number, b: number) => {
    const v = visualFor(assetId); if (!v) return false; let previous = -1;
    for (let t = a; t <= b; t += 100_000) {const i = Math.floor(srcAt(t) / v.sampleIntervalUs); if (previous >= 0) for (let k = previous + 1; k <= i; k++) if (isSceneChange(v, k)) return true; previous = i;}
    return false;
  };
  /** Output time of the first page scroll/replacement in (a, b], or null (report 2026-10-13 #2: overlays end with their action). */
  const firstPageChange = (assetId: string, a: number, b: number): number | null => {
    const v = visualFor(assetId); if (!v) return null; let previous = -1;
    for (let t = a; t <= b; t += 100_000) {const i = Math.floor(srcAt(t) / v.sampleIntervalUs); if (previous >= 0) for (let k = previous + 1; k <= i; k++) if (isSceneChange(v, k)) return t; previous = i;}
    return null;
  };
  /** Report 2026-10-13 #6: when the voice says a character position of a line. Measured speech runs (local silence detection on
   * the retained audio) are matched to the line's phrases; otherwise the line's words are spread over its measured speech;
   * without retained audio the word position is an estimate, and is recorded as one. */
  const cueTiming = {measured: 0, estimated: 0};
  const spokenAt = (line: {text: string}, window: {startUs: number; endUs: number}, charIndex: number): {us: number; measured: boolean} => {
    const words = (t: string) => t.trim() ? t.trim().split(/\s+/).length : 0, before = words(line.text.slice(0, charIndex)), runs = input.narration.speechRuns?.[line.text];
    if (runs?.length) {
      const phrases = line.text.split(/(?<=[,.;:!?\u2014])\s+/).filter(Boolean);
      if (phrases.length === runs.length) {let offset = 0; for (const [k, phrase] of phrases.entries()) {const end = offset + phrase.length; if (charIndex < end || k === phrases.length - 1) {const share = words(line.text.slice(offset, Math.max(offset, charIndex))) / Math.max(1, words(phrase)); return {us: window.startUs + Math.round(runs[k].startUs + Math.min(1, share) * (runs[k].endUs - runs[k].startUs)), measured: true};} offset = end + 1;}}
      const voiced = runs.reduce((n, r) => n + r.endUs - r.startUs, 0); let target = before / Math.max(1, words(line.text)) * voiced;
      for (const r of runs) {const length = r.endUs - r.startUs; if (target <= length) return {us: window.startUs + Math.round(r.startUs + target), measured: true}; target -= length;}
      return {us: window.startUs + runs.at(-1)!.endUs, measured: true};
    }
    return {us: Math.round(window.startUs + before / Math.max(1, words(line.text)) * (window.endUs - window.startUs)), measured: false};
  };
  const reviewItems: string[] = [];
  /** A caption in the lower lane (the renderer moves it clear of the explained control); a previous caption may be shortened (≥ 2 s). */
  const placeCaption = (text: string, from: number, latest: number, limit: number, want: number, look?: 'LOWER_THIRD' | 'SUBTITLE' | 'KEYWORD' | 'NOTE'): {start: number; end: number} | null => {
    let got = latest >= from ? slot(lane, from, latest, limit, want, 1_500_000) : null;
    if (!got && latest >= from) {
      const previous = lane.filter(i => i.kind === 'CAPTION' && i.op && i.end > from && i.start < limit).sort((a, b) => b.start - a.start)[0];
      const cut = previous ? Math.max(previous.start + 2 * US, from) : Infinity;
      if (previous && cut < previous.end) {previous.end = cut; (previous.op!.params as {endUs: number}).endUs = cut; got = slot(lane, from, latest, limit, want, 1_500_000); if (got) note('CAPTION_SHORTENED', previous.op!.id, 'Shortened so the next explanation keeps its place.');}
    }
    if (got) {const op = {id: nextId('caption'), op: 'text.lower_third', version: 1, dependsOn: [], params: {startUs: got.start, endUs: got.end, content: {kind: 'CREATIVE', text: text.slice(0, 180)}, ...(look ? {look} : {})}} as Operation; lane.push({...got, kind: 'CAPTION', op}); drafts.push({priority: 40, op});}
    return got;
  };
  let exactTargets = 0, annotatedTargets = 0;
  for (const id of order) {
    const entry = entries.get(id), span = sceneSpan(placed, id); if (!entry || !span) continue;
    const scene = scenes.get(id)!, s0 = usAt(span.start), sceneEnd = usAt(span.end), s1 = Math.min(sceneEnd, closeStart), rect0 = content(scene.sourceId);
    const source = sourceById.get(scene.sourceId), aspect = source ? source.width / source.height : 16 / 9, controls = visualFor(scene.sourceId)?.controls, settle = settleAt(id, s0);
    if (settle > s0 + 300_000) note('EXPLAINED_AFTER_LOADING', `scene ${id}`, `Explanations start ${((settle - s0) / US).toFixed(1)} s into the scene, once the page has finished loading.`);
    // A short step label at the start of the scene that begins a new step (top lane, after the title).
    if (entry.chapter) {
      const text = safeText(entry.chapter).slice(0, 40);
      if (PROHIBITED.test(text)) note('CHAPTER_PROHIBITED_DROPPED', `scene ${id}`, 'Step label with a performance claim dropped.');
      else {const got = slot(top, s0 + 100_000, Math.min(sceneEnd - 500_000, closeStart - 1_500_000), closeStart, 2_800_000, 1_500_000); if (got) {top.push(got); drafts.push({priority: 45, op: {id: nextId('chapter'), op: 'text.chapter', version: 1, dependsOn: [], params: {startUs: got.start, endUs: got.end, content: {kind: 'CREATIVE', text}}} as Operation});} else note('CHAPTER_SKIPPED', `scene ${id}`, 'The scene is too short on screen for its step label.');}
    }
    // A caption gets a planned place: the first free lower-lane window from the scene start (after the
    // opening title), which may run up to 1.5 s past the scene; when a previous caption holds it, that caption is shortened
    // (never below 2 s) instead of this one being lost. Reading time follows the caption's length.
    if (entry.caption) {
      const text = safeText(entry.caption);
      if (PROHIBITED.test(text)) note('CAPTION_PROHIBITED_DROPPED', `scene ${id}`, 'Caption with a performance claim dropped.');
      // Numbers are spelled out on screen,
      // so a caption made mostly of values reads badly; the narration says them instead.
      else if (spelledNumbers(entry.caption) >= 4) note('CAPTION_VALUES_DROPPED', `scene ${id}`, 'A caption made of dates or amounts reads badly spelled out on screen; it is left to the narration.');
      else {
        // A scene's caption stays while its action is on screen (up to 8 s), so the captions read as one continuous guide.
        // A caption lives inside its step — it never runs on into the next scene.
        const from = Math.max(settle + 300_000, titleEnd + 200_000), latest = Math.min(sceneEnd - 1_500_000, closeStart - 1_500_000), limit = Math.min(sceneEnd, closeStart);
        const want = Math.max(readingUs(text), Math.min(8 * US, sceneEnd - from - 200_000));
        const got = placeCaption(text, from, latest, limit, want, (entry as {captionLook?: 'LOWER_THIRD' | 'SUBTITLE' | 'KEYWORD' | 'NOTE'}).captionLook);
        if (got) {if (got.start - from > US) note('CAPTION_MOVED', `scene ${id}`, `Shown ${((got.start - from) / US).toFixed(1)} s later, when the text lane is free.`);}
        else note(sceneEnd > closeStart && s1 - s0 < 1_500_000 ? 'CAPTION_UNDER_CLOSING' : 'CAPTION_SKIPPED', `scene ${id}`, sceneEnd > closeStart && s1 - s0 < 1_500_000 ? 'This scene is on screen mostly under the end card; the caption is not shown.' : 'No free lower-lane time near this scene for its caption.');
      }
    }
    // A page that has just finished loading builds itself in from its own pixels —
    // a chart draws left to right, a table or list fades in row by row. The area is the scene's largest exact panel, else
    // the page; the style follows what the scene's words are about.
    if (motion.spotlightConfig.enableRevealHooks && settle > s0 + 300_000 && settle + 1_300_000 < s1 && fastest(settle, settle + 1_100_000) <= 2) {
      const panel = sceneTargets(id).filter(t => t.kind === 'CONTROL' && t.role === 'PANEL' && t.rect.w * t.rect.h >= 0.08 * rect0.w * rect0.h && (!controls || targetPresent(controls, t.rect, srcAt(settle + 200_000)))).sort((a, b) => b.rect.w * b.rect.h - a.rect.w * a.rect.h)[0];
      const words = `${entry.caption ?? ''} ${entry.narration ?? ''} ${entry.chapter ?? ''} ${entry.emphasis.map(e => `${e.label ?? ''} ${e.targetText ?? ''}`).join(' ')}`, chart = /\b(chart|graph|curve|trend|equity|line|growth|performance|over time)\b/i.test(words);
      const area = panel?.rect ?? rect0, length = chart ? 1_100_000 : 900_000;
      drafts.push({priority: 30, op: {id: nextId('reveal'), op: 'visual.reveal', version: 1, dependsOn: [], params: {assetId: scene.sourceId, startUs: Math.round(settle), endUs: Math.round(settle + length), rect: region(area), style: chart ? 'WIPE' : 'ROWS'}} as Operation});
      note('REVEAL_HOOK', `scene ${id}`, `The just-loaded ${panel ? 'panel' : 'page'} builds itself in (${chart ? 'drawn left to right' : 'row by row'}).`);
    }
    if (scene.kind === 'BLANK' && entry.emphasis.length) {note('EMPHASIS_ON_BLANK_DROPPED', `scene ${id}`, 'Emphasis on a blank screen was dropped.'); continue;}
    for (const [j, e] of entry.emphasis.entries()) {
      const path = `scene ${id} emphasis ${j + 1}`, target = targets.get(e.target), known = target && target.sceneId === id ? target : undefined, raw = known ? known.rect : gridRegion(e.target, rect0);
      if (!raw) {note('UNKNOWN_TARGET_DROPPED', path, `Target ${e.target} is unknown.`); continue;}
      // The Director's effect type is kept (a zoom enlarges, a highlight identifies).
      let type = e.type; const exact = known?.kind === 'CONTROL'; let rect = raw;
      const broad = raw.w > MAX_TARGET.w || raw.h > MAX_TARGET.h;
      const inner = sceneTargets(id).filter(t => t.rect.w <= MAX_TARGET.w && t.rect.h <= MAX_TARGET.h && inside(t.rect, raw)).sort((a, b) => b.activity - a.activity)[0];
      // An outline claims "this exact element". On a broad area, or where
      // no element boundaries are known, it is shown as a gentle close view of the area instead of an outline on a guess
      // (it used to be moved to the busiest element inside, which was often a different one).
      if (type !== 'ZOOM' && ((broad && !(exact && known?.role === 'PANEL')) || !controls)) {type = 'ZOOM'; note('MARK_AS_CLOSE_VIEW', path, broad ? 'The area is broad, so it is shown as a close view rather than an outline on one element.' : 'No element boundaries are known here, so it is shown as a close view rather than an outline on a guess.');}
      // Report 2026-10-13 #1/#2: an outline claims "this is what the words are about". When the element's visible words
      // (targetText) do not match the label/cue, or a large panel is outlined without its words being confirmed, the element
      // is left unmarked: the explanation is still shown at its moment, and the gap is recorded for review.
      const subject = `${e.label ?? ''} ${e.cue ?? ''}`.trim(), area = raw.w * raw.h / Math.max(0.0001, rect0.w * rect0.h);
      const mismatch = type !== 'ZOOM' && !!e.targetText && !!subject && !sameSubject(subject, e.targetText);
      const unconfirmedPanel = type !== 'ZOOM' && area > 0.18 && !!subject && !(e.targetText && sameSubject(subject, e.targetText));
      if (mismatch || unconfirmedPanel) {
        const why = mismatch ? `the label talks about something other than the marked element (its visible words are “${e.targetText}”)` : 'a large panel would be outlined without its own words confirming it is the subject';
        note('TARGET_MEANING_UNCONFIRMED', path, `Not outlined: ${why}; the explanation is shown without a mark.`); reviewItems.push(`${path}: ${why}`);
        const text = e.label ? safeText(e.label) : '';
        if (text && !PROHIBITED.test(text)) {const lineIndex = lines.findIndex(l => l.sceneId === id), w = lineIndex >= 0 ? windows[lineIndex] : null, found = w && e.cue ? lines[lineIndex].text.toLowerCase().indexOf(safeText(e.cue).toLowerCase()) : -1, at = w ? spokenAt(lines[lineIndex], w, Math.max(0, found)).us : Math.max(settle, s0) + 300_000;
          placeCaption(text, Math.max(s0, Math.min(at, s1 - 1_500_000)), Math.max(s0, Math.min(at, s1 - 1_500_000)) + 700_000, Math.min(sceneEnd, closeStart), readingUs(text));}
        continue;
      }
      // Owner review #12/#15: an effect stays while its explanation is read.
      const ownerScale = (e as {scale?: number}).scale;
      const label = e.label ? safeText(e.label) : '', base = type === 'ZOOM' ? {SUBTLE: 2.6, MEDIUM: 3.2, STRONG: 3.8}[e.strength] * US : type === 'CALLOUT' ? 3 * US : 2.4 * US, min = type === 'ZOOM' ? 1.6 * US : 1.1 * US;
      let length = Math.max(base, label && type !== 'CALLOUT' ? readingUs(label) : 0);
      const pause = placed.find(p => p.pause === `${id}:${j}`), pauseStart = pause ? usAt(pause.startFrame) : 0, pauseEnd = pause ? usAt(pause.endFrame) : 0;
      if (pause) length = Math.max(min, pauseEnd - pauseStart - 900_000);
      const sEnd = s1, available = sEnd - s0 - 400_000;
      if (available < min) {note(sceneEnd > closeStart ? 'EFFECT_UNDER_CLOSING' : 'SCENE_TOO_SHORT', path, sceneEnd > closeStart ? 'This scene is on screen mostly under the end card; the effect would be hidden by it.' : 'The scene is too short on screen for this emphasis.'); continue;}
      const duration = Math.min(length, available);
      // A close view eases in first (about 0.9 s), so an explained element starts a little after the scene has settled.
      const lead = type === 'ZOOM' ? 200_000 : 900_000;
      let start = e.at === 'START' ? settle + lead : e.at === 'MIDDLE' ? Math.round((Math.max(s0, settle) + sEnd - duration) / 2) : sEnd - duration - 200_000;
      start = Math.max(Math.min(settle + lead, sEnd - duration), s0 + 200_000, Math.min(start, sEnd - duration));
      if (pause && pauseStart + 600_000 + duration <= sEnd) start = pauseStart + 600_000;
      // What is marked appears while the voice talks about it. With a cue, at the moment those words
      // are spoken (their place in the measured line); otherwise the scene's emphases follow its sentence in order.
      const lineIndex = lines.findIndex(l => l.sceneId === id), voiceWindow = lineIndex >= 0 ? windows[lineIndex] : null;
      let synced = false;
      if (voiceWindow && !pause) {
        const line = lines[lineIndex], cue = e.cue ? safeText(e.cue).toLowerCase() : '', found = cue ? line.text.toLowerCase().indexOf(cue) : -1;
        const charAt = found >= 0 ? found : entry.emphasis.length > 1 ? Math.round(j / entry.emphasis.length * line.text.length) : 0, timed = spokenAt(line, voiceWindow, charAt);
        if (timed.measured) cueTiming.measured++; else cueTiming.estimated++;
        const spoken = timed.us - (type === 'ZOOM' ? 450_000 : 150_000);
        start = Math.max(s0 + 200_000, Math.min(Math.max(spoken, settle), sEnd - duration)); synced = true;
        if (e.cue && found < 0) note('CUE_NOT_IN_NARRATION', path, `The words “${e.cue}” are not in this scene's narration; the effect follows the sentence instead.`);
        else note('SYNCED_TO_NARRATION', path, `${found >= 0 ? `Appears when the voice says “${e.cue}”` : 'Appears with its part of the sentence'} (${timed.measured ? 'measured speech timing' : 'estimated word timing; no retained voice audio'}).`);
      }
      /** How far an effect may move from its spoken moment and still match the voice. */
      const SYNC_US = 1_500_000, near = (t: number) => !synced || Math.abs(t - start) <= SYNC_US;
      // Follow the element's real boundary with a small, even margin. With control data, a highlight or
      // callout is never drawn on a guess: no convincing element → not shown (recorded for QA).
      let snapped = controls ? snapToControl(controls, rect, srcAt(start), srcAt(start + duration), snapPurpose(type), aspect, {preferActive: !exact && scene.kind === 'ACTIVE', exact}) : null;
      if (controls && !snapped && type !== 'ZOOM' && exact) {
        // An exact focus target of this scene: show it at the nearest moment it is on screen.
        const padded = padRect(rect, aspect), at = (t: number) => targetPresent(controls, padded, srcAt(t)) && targetPresent(controls, padded, srcAt(t + duration * 0.6));
        let found: number | null = null;
        for (let t = start; t + duration <= sEnd && found === null && near(t); t += 200_000) if (at(t)) found = t;
        for (let t = synced ? Math.max(s0 + 200_000, start - SYNC_US) : s0 + 200_000; t < start && found === null; t += 200_000) if (at(t)) found = t;
        if (found !== null) {snapped = {rect: padded, confidence: known?.confidence ?? 0.6, ring: 1, box: rect}; start = found;}
      }
      if (controls && !snapped && type !== 'ZOOM') {note('TARGET_NOT_FOUND', path, `No clear on-screen element was found for ${e.target}; a box drawn on a guess would mislead, so this ${type.toLowerCase()} is not shown.`); continue;}
      if (snapped) {rect = type === 'ZOOM' ? snapped.box : snapped.rect; note('TARGET_SNAPPED', path, `${type} fitted to the element's boundary (confidence ${snapped.confidence}).`);}
      // A close view of a rough area (a grid cell) centred on empty page space. Without one clear
      // element, it centres on the elements actually inside that area at that moment.
      else if (type === 'ZOOM' && controls) {
        const inArea = boxesAt(controls, srcAt(start + 300_000)).filter(b => b.w * b.h >= 0.0004 && b.w < 0.9 && inside(b, raw));
        if (inArea.length) {const x0 = Math.min(...inArea.map(b => b.x)), y0 = Math.min(...inArea.map(b => b.y)), x1 = Math.max(...inArea.map(b => b.x + b.w)), y1 = Math.max(...inArea.map(b => b.y + b.h)), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, w = Math.max(rect.w, Math.min(rect0.w, x1 - x0)), h = Math.max(rect.h, Math.min(rect0.h, y1 - y0));
          rect = {x: Math.max(rect0.x, Math.min(rect0.x + rect0.w - w, cx - w / 2)), y: Math.max(rect0.y, Math.min(rect0.y + rect0.h - h, cy - h / 2)), w, h}; note('ZOOM_CENTRED_ON_CONTENT', path, `Close view centred on the ${inArea.length} element(s) inside the area.`);}
      }
      // One annotation at a time; a callout label never competes with a caption. Captions and step labels
      // move clear of the explained element in the renderer, so they no longer delay an effect.
      const cameraLane = camera.get(scene.sourceId) ?? [];
      const blocked = (t: number) => {const b = t + duration;
        if (type === 'ZOOM') return !free(cameraLane, t - CAMERA_GAP_US, b + CAMERA_GAP_US) || fastest(t, b) > (ownerScale ? 4 : 1.5); // No zoom over fast-forwarded footage, a pause between moves
        if (fastest(t, b) > 2) return true; // an outline over fast-forwarded footage cannot be followed
        if (!free(annotations, t, b, 1)) return true;
        if (type === 'CALLOUT' && lane.some(i => i.kind === 'CAPTION' && i.start < b && t < i.end)) return true;
        return false;};
      const still = type === 'ZOOM' || snapped || pause || synced ? [] : stillWindows(id, placed).filter(w => w.end - w.start >= duration);
      let placedAt: number | null = pause && !blocked(start) ? start : null;
      for (const w of still) {for (let t = Math.max(w.start, s0 + 200_000); t + duration <= Math.min(w.end, sEnd); t += 200_000) if (!blocked(t)) {placedAt = t; break;} if (placedAt !== null) break;}
      if (placedAt === null) for (let t = start; t + duration <= sEnd && near(t); t += 200_000) if (!blocked(t)) {placedAt = t; break;}
      if (placedAt === null) for (let t = Math.max(s0 + 200_000, settle, synced ? start - SYNC_US : 0); t < start; t += 200_000) if (!blocked(t)) {placedAt = t; break;}
      if (placedAt === null) {note(type === 'ZOOM' ? 'CAMERA_CONFLICT_DROPPED' : 'ANNOTATION_CONFLICT_DROPPED', path, synced ? 'No free moment while the voice talks about it; shown nowhere rather than out of step with the voice.' : type === 'ZOOM' ? 'Another camera move, or fast-forwarded footage, occupies this moment.' : 'Another explanation already occupies this moment.'); continue;}
      if (placedAt !== start) note('EFFECT_SHIFTED', path, `Moved ${(Math.abs(placedAt - start) / US).toFixed(1)} s ${placedAt > start ? 'later' : 'earlier'} so it does not compete with another explanation.`);
      // Moved: the element must still be there at the new moment, else fit again or leave it out.
      if (controls && type !== 'ZOOM' && placedAt !== start && !targetPresent(controls, rect, srcAt(placedAt))) {
        const again = snapToControl(controls, raw, srcAt(placedAt), srcAt(placedAt + duration), snapPurpose(type), aspect, {preferActive: !exact && scene.kind === 'ACTIVE', exact});
        if (!again) {note('TARGET_NOT_FOUND', path, 'The element is no longer on screen at the free moment; this effect is not shown.'); continue;}
        rect = again.rect;
      }
      const startUs = Math.round(placedAt); let endUs = Math.round(placedAt + duration);
      // Report 2026-10-13 #2: a mark ends when its action does: the first page scroll or replacement after it appears.
      if (type !== 'ZOOM') {const change = firstPageChange(scene.sourceId, startUs + 300_000, endUs); if (change !== null) {if (change - 100_000 - startUs < min) {note('ACTION_CHANGED_DROPPED', path, 'The page changes right after this element would be marked; a mark on the old page would be stale, so it is not shown.'); continue;} endUs = change - 100_000; note('ENDED_WITH_ACTION', path, `Ends at ${(endUs / US).toFixed(1)} s when the page changes, so it never marks a screen that has moved on.`);}}
      if (type !== 'ZOOM') {annotatedTargets++; if (snapped) exactTargets++;}
      const firstDraft = drafts.length;
      if (type === 'ZOOM') {
        // A zoom whose area already nearly fills the picture moves to the most active focus target inside it (a real magnification).
        if (!ownerScale && Math.min(0.92 * rect0.w / rect.w, 0.92 * rect0.h / rect.h) < 1.3 && inner) {rect = {x: Math.max(rect0.x, inner.rect.x - inner.rect.w * 0.6), y: Math.max(rect0.y, inner.rect.y - inner.rect.h * 0.6), w: Math.min(rect0.w, inner.rect.w * 2.2), h: Math.min(rect0.h, inner.rect.h * 2.2)}; note('TARGET_REFINED', path, `Zoom narrowed to the area around focus target ${inner.id} so it magnifies.`);}
        // A readable close view stays inside the motion look's range (150–200 % by default).
        const maxScale = ownerScale ? 3 : Math.min(3, cam.maxScale, 0.92 * rect0.w / rect.w, 0.92 * rect0.h / rect.h), wanted = ownerScale ?? Math.max(cam.minScale, Math.min(cam.maxScale, {SUBTLE: 1.35, MEDIUM: 1.75, STRONG: 2.3}[e.strength])), scale = Math.round(Math.min(wanted, maxScale) * 100) / 100;
        if (scale < 1.12) {note('ZOOM_TARGET_TOO_LARGE', path, 'The target already fills the picture; no zoom added.'); continue;}
        // When the area is wider or taller than the close view, the camera centres on
        // where the interaction happens — a clicked or marked element of this scene inside the area, else its most active
        // element — never on the middle of the area; the view is clamped inside the area and the page.
        {const viewW = rect0.w / scale, viewH = rect0.h / scale;
          if (rect.w > viewW * 1.02 || rect.h > viewH * 1.02) {
            const marked = entry.emphasis.filter(o => o !== e && o.type !== 'ZOOM').map(o => targets.get(o.target)).filter((t): t is NonNullable<typeof t> => !!t && t.sceneId === id && inside(t.rect, rect));
            const hot = marked[0] ?? sceneTargets(id).filter(t => inside(t.rect, rect) && t.rect.w < viewW && t.rect.h < viewH).sort((a, b) => b.activity - a.activity)[0];
            if (hot) {const cx = hot.rect.x + hot.rect.w / 2, cy = hot.rect.y + hot.rect.h / 2, w = Math.min(rect.w, viewW), h = Math.min(rect.h, viewH);
              rect = {x: Math.max(rect.x, Math.min(rect.x + rect.w - w, cx - w / 2)), y: Math.max(rect.y, Math.min(rect.y + rect.h - h, cy - h / 2)), w, h};
              note('ZOOM_ON_INTERACTION', path, `The close view centres on ${marked[0] ? 'the element being used' : 'the most active element'} (${hot.id}) instead of the middle of the area.`);}
          }}
        if (scale < wanted) note('ZOOM_SCALE_LIMITED', path, `Zoom limited to ${scale}× to keep the target readable.`);
        cameraLane.push({start: startUs, end: endUs}); camera.set(scene.sourceId, cameraLane);
        drafts.push({priority: {STRONG: 80, MEDIUM: 70, SUBTLE: 60}[e.strength], op: {id: nextId('zoom'), op: 'visual.zoom', version: 1, dependsOn: [], params: {assetId: scene.sourceId, startUs, endUs, rect: region(rect), fromScale: 1, toScale: scale}} as Operation});
      } else if (type === 'CALLOUT') {
        const short = e.label ? calloutLabel(e.label) : '';
        if (!short || PROHIBITED.test(short)) {note('CALLOUT_WITHOUT_LABEL', path, 'Callout had no usable label; shown as a highlight.');}
        annotations.push({start: startUs, end: endUs});
        drafts.push({priority: 55, op: short && !PROHIBITED.test(short) ? {id: nextId('callout'), op: 'visual.callout', version: 1, dependsOn: [], params: {assetId: scene.sourceId, startUs, endUs, rect: region(rect), color: 'amber', content: {kind: 'CREATIVE', text: short}}} as Operation : {id: nextId('highlight'), op: 'visual.highlight', version: 1, dependsOn: [], params: {assetId: scene.sourceId, startUs, endUs, rect: region(rect), color: 'amber'}} as Operation});
      } else if (type === 'ARROW') {
        // An arrow beside a small control, pointing at it from the side with the most room; the element is outlined too.
        annotations.push({start: startUs, end: endUs});const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2, room = {left: cx - rect0.x, right: rect0.x + rect0.w - cx, up: cy - rect0.y, down: rect0.y + rect0.h - cy};
        const from = (Object.entries(room) as Array<[keyof typeof room, number]>).sort((a, b) => b[1] - a[1])[0][0], direction = ({left: 'right', right: 'left', up: 'down', down: 'up'} as const)[from];
        drafts.push({priority: 52, op: {id: nextId('arrow'), op: 'visual.arrow', version: 1, dependsOn: [], params: {assetId: scene.sourceId, startUs, endUs, rect: region(rect), color: 'amber', direction}} as Operation});
        drafts.push({priority: 50, op: {id: nextId('highlight'), op: 'visual.highlight', version: 1, dependsOn: [], params: {assetId: scene.sourceId, startUs, endUs, rect: region(rect), color: 'amber'}} as Operation});
      } else if (type === 'SPOTLIGHT') {
        annotations.push({start: startUs, end: endUs});
        drafts.push({priority: 51, op: {id: nextId('spotlight'), op: 'visual.dim_surroundings', version: 1, dependsOn: [], params: {assetId: scene.sourceId, startUs, endUs, rect: region(rect), opacity: 0.62}} as Operation});
        drafts.push({priority: 50, op: {id: nextId('highlight'), op: 'visual.highlight', version: 1, dependsOn: [], params: {assetId: scene.sourceId, startUs, endUs, rect: region(rect), color: 'amber'}} as Operation});
      } else if (type === 'CLICK') {
        // A click ring where the recording presses a control, short and on the press itself.
        annotations.push({start: startUs, end: Math.min(endUs, startUs + 1_200_000)});
        drafts.push({priority: 49, op: {id: nextId('click'), op: 'visual.click', version: 1, dependsOn: [], params: {assetId: scene.sourceId, startUs, endUs: Math.min(endUs, startUs + 1_200_000), rect: region(rect), color: 'amber'}} as Operation});
      } else {annotations.push({start: startUs, end: endUs}); drafts.push({priority: 50, op: {id: nextId('highlight'), op: 'visual.highlight', version: 1, dependsOn: [], params: {assetId: scene.sourceId, startUs, endUs, rect: region(rect), color: 'amber'}} as Operation});}
      // The Director's own settings for this effect (emphasis.style) travel with every operation it made.
      if (e.style) for (const d of drafts.slice(firstDraft)) {const st = e.style as Record<string, unknown>, camera = d.op.op === 'visual.zoom', keep = Object.fromEntries(Object.entries(st).filter(([k]) => camera ? ['easeInMs', 'easeOutMs', 'easing', 'hold'].includes(k) : !['easeInMs', 'easeOutMs', 'easing', 'hold'].includes(k))); if (Object.keys(keep).length) (d.op.params as {tune?: Record<string, unknown>}).tune = {...(d.op.params as {tune?: Record<string, unknown>}).tune, ...keep};}
      // Owner review #11/#12: a readable close view of the explained element from the original recording: the camera eases
      // toward it (label, value and some surroundings stay in view), holds while it is explained, then eases back out so the
      // viewer keeps their bearings. Not over fast-forwarded footage, never through a scroll or page change, one camera move at a time.
      if (type !== 'ZOOM') {
        // The camera arrives on the marked element as it lights up — 400 ms, fast
        // start and soft settle (cubic-bezier(0.22, 1, 0.36, 1)).
        const zoomLead = Math.min(400_000, startUs - s0), zs = startUs - zoomLead, ze = Math.min(endUs + 600_000, closeStart);
        // Report 2026-10-13 #3: close enough to read. The element's text should reach about 5.5 % of the picture height, within
        // what the recording's own pixels support (a 1440p screen allows more magnification than 720p) and its surroundings.
        const detailCap = source ? Math.max(1.5, Math.min(2.6, source.height / 720 * 1.3)) : 2, readable = 0.055 / Math.max(0.005, rect.h);
        const scale = ownerScale ?? Math.round(Math.min(cam.maxScale, detailCap, 0.92 * rect0.w / Math.max(0.001, rect.w * 1.3), 0.92 * rect0.h / Math.max(0.001, rect.h * 2.4), Math.max(cam.minScale, readable)) * 100) / 100;
        // Keep the framing across related actions: when the previous close view of this recording is still near and its view
        // already contains this element, it simply stays close instead of zooming out and in again.
        const prior = cameraLane.filter(c => c.op && c.end > zs - 2_500_000 && c.end <= zs + 200_000).at(-1), within = (c: typeof prior) => {if (!c?.op) return false; const p = c.op.params as {rect: {x: number; y: number; w: number; h: number}; toScale: number}, cx = p.rect.x + p.rect.w / 2, cy = p.rect.y + p.rect.h / 2, vw = rect0.w / p.toScale, vh = rect0.h / p.toScale; return rect.x >= cx - vw / 2 && rect.x + rect.w <= cx + vw / 2 && rect.y >= cy - vh / 2 && rect.y + rect.h <= cy + vh / 2;};
        if (prior && within(prior) && fastest(prior.end, ze) <= 1.5 && !pageChanges(scene.sourceId, prior.end, ze) && free(cameraLane.filter(c => c !== prior), prior.start, ze + US)) {
          prior.end = ze; (prior.op!.params as {endUs: number}).endUs = ze; note('CLOSE_VIEW_HELD', path, 'The camera stays close from the previous related element to this one.');
        } else if (scale >= 1.3 && ze - zs >= 1_200_000 && free(cameraLane, zs - CAMERA_GAP_US, ze + CAMERA_GAP_US) && fastest(zs, ze) <= (ownerScale ? 4 : 1.5) && !pageChanges(scene.sourceId, zs, ze)) {
          const op = {id: nextId('zoom'), op: 'visual.zoom', version: 1, dependsOn: [], params: {assetId: scene.sourceId, startUs: zs, endUs: ze, rect: region(rect), fromScale: 1, toScale: scale, tune: {easeInMs: Math.max(150, Math.min(400, Math.round(zoomLead / 1000) || 400)), easing: 'DECELERATE'}}} as Operation;
          cameraLane.push({start: zs, end: ze, op}); camera.set(scene.sourceId, cameraLane);
          drafts.push({priority: 58, op});
          note('CLOSE_VIEW', path, `Eased ${scale}× toward the element while it is explained, then back out.`);
        } else if (scale >= 1.3) {note('CLOSE_VIEW_SKIPPED', path, 'Another camera move, fast-forwarded footage or a page change is too close; shown at full view.'); reviewItems.push(`${path}: shown only in the wide view (no readable close view fitted)`);}
      }
      // Owner review #2/#15: the explanation of this element appears with it, so the text always matches what is marked.
      if (label && type !== 'CALLOUT') {
        if (PROHIBITED.test(label)) note('CAPTION_PROHIBITED_DROPPED', path, 'Explanation with a performance claim dropped.');
        // The explanation starts with its effect and ends with it (and with its scene).
        else {const change = firstPageChange(scene.sourceId, endUs, endUs + readingUs(label)), limit = Math.min(Math.max(endUs, startUs + 1_500_000), closeStart, change ?? Infinity, sceneEnd);
          if (!placeCaption(label, startUs, startUs + 700_000, limit, Math.min(readingUs(label), limit - startUs), 'NOTE')) note('EXPLANATION_SKIPPED', path, 'No free text time at this effect for its explanation.');}
      }
    }
  }
  // A read-only/inspection scene (at least 3 s, mostly a still screen being read,
  // no click, no marked element and no other camera move) never sits at the full view: the camera eases to 1.6× over
  // 500 ms on the upper content (45 % across, 35 % down) and pans slowly to the lower content (55 %, 65 %) for the rest of
  // the scene, easing back out when the same recording continues. The close view keeps the output's 16:9 shape.
  {let pans = 0;
    for (const id of order) {
      const entry = entries.get(id), span = sceneSpan(placed, id), scene = scenes.get(id)!; if (!span || scene.kind === 'BLANK') continue;
      const s0 = usAt(span.start), s1 = Math.min(usAt(span.end), closeStart), length = s1 - s0, source = sourceById.get(scene.sourceId);
      if (length < 3 * US || !source || entry?.emphasis.some(e => e.type === 'CLICK')) continue;
      if (!free(camera.get(scene.sourceId) ?? [], s0 - 200_000, s1 + 200_000) || annotations.some(a => a.start < s1 && s0 < a.end) || fastest(s0, s1) > 2.5) continue;
      if (placed.some(p => usAt(p.startFrame) < s1 && s0 < usAt(p.endFrame) && p.assetId !== scene.sourceId)) continue;
      const still = stillWindows(id, placed).reduce((n, w) => n + Math.max(0, Math.min(w.end, s1) - Math.max(w.start, s0)), 0); if (still < length * 0.6) continue;
      const c = content(scene.sourceId), scale = 1.6, w = Math.max(0.34, c.w / scale), h = Math.max(0.34, Math.min(c.h, w * source.width / source.height * 9 / 16));
      const view = (fx: number, fy: number) => region({x: Math.max(c.x, Math.min(c.x + c.w - w, c.x + fx * c.w - w / 2)), y: Math.max(c.y, Math.min(c.y + c.h - h, c.y + fy * c.h - h / 2)), w, h});
      const next = placed.find(p => usAt(p.startFrame) >= usAt(span.end) - 1), backOut = !!next && next.assetId === scene.sourceId && s1 === usAt(span.end);
      const keys = [{atUs: 0, rect: region(c)}, {atUs: 500_000, rect: view(0.45, 0.35)}, ...(backOut ? [{atUs: length - 500_000, rect: view(0.55, 0.65)}, {atUs: length, rect: region(c)}] : [{atUs: length, rect: view(0.55, 0.65)}])];
      if (keys.some(k => k.rect.w < 1 / 3 || k.rect.h < 1 / 3)) continue;
      const op = {id: nextId('inspect'), op: 'motion.keyframes', version: 1, dependsOn: [], params: {assetId: scene.sourceId, startUs: s0, endUs: s1, keys}} as Operation;
      const lane = camera.get(scene.sourceId) ?? []; lane.push({start: s0, end: s1, op}); camera.set(scene.sourceId, lane); drafts.push({priority: 35, op}); pans++;
    }
    if (pans) note('INSPECTION_PAN', 'scenes', `${pans} reading scene(s) get a slow 1.6× inspection pan instead of a still full view.`);}
  // Bounded plan size (the same budget every Director plan has): lowest priority overlays go first.
  const budget = Math.max(16, Math.ceil(total / 1_200_000));
  // One text design for the whole video — every title, step label, caption and end card.
  const design = (plan as {textDesign?: string}).textDesign ?? 'GLASS';
  for (const d of drafts) if (['text.title', 'text.chapter', 'text.lower_third', 'text.cta'].includes(d.op.op)) (d.op.params as {look?: string}).look = design;
  // The plan's adjustable look reaches every operation it concerns (an effect's own style wins).
  const look = (plan as {look?: {accentColor?: string; text?: Record<string, unknown>; marks?: Record<string, unknown>; camera?: Record<string, unknown>; soundEffects?: string; endBlur?: boolean}}).look;
  if (look) for (const d of drafts) {
    const p = d.op.params as {tune?: Record<string, unknown>}, op = d.op.op;
    const base = op.startsWith('text.') ? {...look.text, ...(look.accentColor ? {color: look.accentColor} : {})} : ['visual.highlight', 'visual.callout', 'visual.arrow', 'visual.click'].includes(op) ? {...look.marks, ...(look.accentColor ? {color: look.accentColor} : {})} : op === 'visual.dim_surroundings' ? (look.marks?.dim !== undefined ? {dim: look.marks.dim} : {}) : op === 'visual.zoom' ? {...look.camera} : {};
    const merged: Record<string, unknown> = {...base, ...p.tune}; for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
    if (Object.keys(merged).length) p.tune = merged;
  }
  // The motion look's camera curve for every move that does not set its own.
  if (cam.easingCurve !== 'SMOOTH') for (const d of drafts) if (d.op.op === 'visual.zoom') {const p = d.op.params as {tune?: Record<string, unknown>}; if (!p.tune?.easing) p.tune = {...p.tune, easing: cam.easingCurve};}
  // When the guide moves from one marked element to the next on the same page
  // within a short time, a glowing trail runs from the first to the second just before its action.
  if (motion.spotlightConfig.enableFlowLines) {
    const marks = drafts.filter(d => ['visual.highlight', 'visual.callout', 'visual.click'].includes(d.op.op)).map(d => d.op.params as {assetId: string; startUs: number; endUs: number; rect: {x: number; y: number; w: number; h: number}}).sort((a, b) => a.startUs - b.startUs);
    const same = (a: {x: number; y: number; w: number; h: number}, b: {x: number; y: number; w: number; h: number}) => Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01 && Math.abs(a.w - b.w) < 0.01 && Math.abs(a.h - b.h) < 0.01;
    let flows = 0;
    for (let i = 1; i < marks.length; i++) {
      const b = marks[i], a = marks.slice(0, i).reverse().find(m => m.assetId === b.assetId && !same(m.rect, b.rect)); if (!a) continue;
      const start = Math.max(a.startUs + 300_000, b.startUs - 800_000), end = b.startUs + 300_000, dist = Math.hypot(a.rect.x + a.rect.w / 2 - b.rect.x - b.rect.w / 2, a.rect.y + a.rect.h / 2 - b.rect.y - b.rect.h / 2);
      if (b.startUs - a.endUs > 2_500_000 || end - start < 500_000 || end > closeStart || dist < 0.05) continue;
      if (placed.some(p => usAt(p.startFrame) < end && start < usAt(p.endFrame) && p.assetId !== b.assetId) || pageChanges(b.assetId, Math.min(a.startUs, start), end) || fastest(start, end) > 2) continue;
      drafts.push({priority: 3, op: {id: nextId('flow'), op: 'visual.flow', version: 1, dependsOn: [], params: {assetId: b.assetId, startUs: Math.round(start), endUs: Math.round(end), rect: region(b.rect), from: region(a.rect)}} as Operation}); flows++;
    }
    if (flows) note('FLOW_LINES', 'motion.spotlightConfig', `${flows} signal trail(s) lead from one marked element to the next.`);
  }
  // Sound effects (look.soundEffects) and the end-card blur, placed on the output clock.
  if (look?.endBlur) {const cta = drafts.find(d => d.op.op === 'text.cta'); if (cta) {const c = cta.op.params as {startUs: number; endUs: number}; drafts.push({priority: 98, op: {id: nextId('blur'), op: 'visual.blur', version: 1, dependsOn: [], params: {startUs: c.startUs, endUs: c.endUs, tune: {amount: 7}}} as Operation}); note('END_BLUR', 'look.endBlur', 'The picture blurs softly behind the end card.');}}
  // With enableAutoSFX the motion look turns sound effects on (rich for the 2.5D
  // trailer); otherwise the Director's look.soundEffects decides.
  const soundMode = motion.audioConfig.enableAutoSFX ? (look?.soundEffects === 'RICH' || motion.preset === 'LUXURY_25D' ? 'RICH' : 'SUBTLE') : look?.soundEffects ?? 'OFF';
  if (soundMode !== 'OFF') {
    const rich = soundMode === 'RICH', sfx = (atUs: number, sound: string, gainDb: number, lengthUs: number, why: string) => {const startUs = Math.max(0, Math.round(atUs)), endUs = Math.min(total, startUs + lengthUs); if (endUs - startUs < 100_000) return; drafts.push({priority: 4, op: {id: nextId('sfx'), op: 'audio.sfx', version: 1, dependsOn: [], params: {startUs, endUs, sound, gainDb}} as Operation}); void why;};
    // Transitions: a whoosh for moving ones, a soft swoosh for blends, a sub-bass impact for major page changes (dip, iris, zoom).
    let outAt = 0, made = 0; for (const s of spans) {const len = (s as {holdUs?: number}).holdUs ?? Math.round((s.outUs - s.inUs) / s.rate); if (s.enter && outAt > 0) {const major = s.enter === 'DIP' || s.enter === 'IRIS' || s.enter === 'ZOOM'; sfx(outAt - 120_000, major ? 'IMPACT' : s.enter === 'FADE' || s.enter === 'BLUR' ? 'SWOOSH_DOWN' : 'WHOOSH', major ? -14 : -16, major ? 900_000 : 700_000, 'transition'); if (major && rich) sfx(outAt - 200_000, 'SWOOSH_DOWN', -20, 500_000, 'transition'); made++;} outAt += len;}
    for (const d of drafts.slice()) {
      const p = d.op.params as {startUs: number; endUs: number; fromScale?: number; toScale?: number; tune?: {easeInMs?: number}};
      // A whoosh only for a camera move fast enough to be felt (scale change per second of the move in).
      if (d.op.op === 'visual.zoom') {const inS = p.tune?.easeInMs != null ? p.tune.easeInMs / 1000 : Math.min(0.9, (p.endUs - p.startUs) * 0.3 / US), speed = Math.abs((p.toScale ?? 1) - (p.fromScale ?? 1)) / Math.max(0.1, inS); if (speed >= 0.45) {sfx(p.startUs, 'WHOOSH', -20, 700_000, 'zoom'); made++;}}
      else if (d.op.op === 'visual.click') {sfx(p.startUs, 'CLICK', -10, 300_000, 'click'); made++;}
      else if (rich && d.op.op === 'text.chapter') {sfx(p.startUs, 'POP', -16, 300_000, 'step'); made++;}
      else if (d.op.op === 'text.cta') {if (rich) {sfx(p.startUs - 850_000, 'RISE', -16, 850_000, 'end riser'); sfx(p.startUs, 'IMPACT', -13, 900_000, 'end impact'); made += 2;} else {sfx(p.startUs, 'DING', -18, 1_300_000, 'end'); made++;}}
    }
    note('SOUND_EFFECTS', motion.audioConfig.enableAutoSFX ? 'motion.audioConfig' : 'look.soundEffects', `${made} sound effect(s) placed (${soundMode.toLowerCase()}).`);
  }
  drafts.sort((a, b) => b.priority - a.priority);
  for (const dropped of drafts.splice(budget)) note('OPERATION_BUDGET', dropped.op.id, 'Dropped to keep the plan within its size budget.');
  let operations = drafts.map(d => d.op).sort((a, b) => (a.params as {startUs: number}).startUs - (b.params as {startUs: number}).startUs || a.id.localeCompare(b.id));
  // ── 5. music ──
  const musicCues = compileMusic(input, plan, order, placed, total, note);
  // The motion look's music level (on top of ducking under narration and the fade-out at the end).
  if (motion.audioConfig.bgmVolume < 1 && musicCues.length) {const db = 20 * Math.log10(motion.audioConfig.bgmVolume); for (const c of musicCues) c.gainDb = Math.round(Math.max(-30, Math.min(0, c.gainDb + db)) * 10) / 10; note('MUSIC_LEVEL', 'motion.audioConfig.bgmVolume', `Music lowered by ${(-db).toFixed(1)} dB.`);}
  // ── 6. production ──
  const segments = lines.map((line, i) => {const w = windows[i], nextStart = windows[i + 1]?.startUs ?? total, end = Math.min(nextStart, total, w.endUs + (line.measured ? 150_000 : Math.round(line.durationUs * 0.1))); return {id: uuidFrom(plan.id, 'narration', i, line.text), text: line.text, claimIds: [] as string[], outputStartUs: w.startUs, outputEndUs: Math.max(end, w.startUs + 1)};});
  const production: ProductionOut = {narrationMode: segments.length ? 'NARRATED' : 'NO_NARRATION', voiceId: segments.length ? input.narration.voiceId : null, segments, musicCandidateId: null, ...(musicCues.length ? {musicCues} : {})};
  if (narrated && !segments.length) throw new EditCompileError('COMPILE', 'scenes[].narration', 'NARRATION_EMPTY', 'Narration was requested but no usable narration line remains.', 'The Director semantic check requires narration; inspect NARRATION_PROHIBITED_DROPPED corrections.');
  // ── 7. final check with the real timeline compiler; failing overlays are removed one at a time ──
  const segmentsOut = spans.map(s => s.holdUs ? {assetId: s.assetId, inUs: s.inUs, outUs: Math.min(s.inUs + 40_000, sourceById.get(s.assetId)?.durationUs ?? s.inUs + 40_000), rate: 1, holdUs: s.holdUs} : {assetId: s.assetId, inUs: s.inUs, outUs: s.outUs, rate: s.rate, ...(s.enter ? {enter: s.enter} : {}), ...((s as {enterMs?: number}).enterMs ? {enterMs: (s as {enterMs?: number}).enterMs} : {})});
  const crop = exact?.crop ? input.sources.filter(s => !exact.crop!.sourceId || s.id === exact.crop!.sourceId).map(s => {const c = exact.crop!, x = Math.min(0.8, c.x), y = Math.min(0.8, c.y); return {assetId: s.id, rect: {x, y, w: Math.min(1 - x, c.w), h: Math.min(1 - y, c.h)}};}) : [];
  if (crop.length) note('EXACT_CROP', 'exact.crop', 'The picture shows only the area the owner chose.');
  /** Two close views of one recording that follow within the glide gap, on
   * the same page and at readable speed, become one camera path — the first lasts until the second starts (the renderer
   * keeps it close while a glide follows), and the second
   * glides from that framing to its element. Recomputed from the final operation list each time, so a removed overlay
   * never leaves a camera holding on nothing. */
  const glided = (ops: Operation[]): Operation[] => {
    if (cam.glideGapMs <= 0) return ops;
    const out = ops.slice(), zooms = out.map((op, i) => ({op, i})).filter(z => z.op.op === 'visual.zoom').sort((a, b) => (a.op.params as {startUs: number}).startUs - (b.op.params as {startUs: number}).startUs);
    for (let k = 1; k < zooms.length; k++) {
      const A = out[zooms[k - 1].i], B = out[zooms[k].i], a = A.params as {assetId: string; startUs: number; endUs: number; tune?: Record<string, unknown>}, b = B.params as {assetId: string; startUs: number; endUs: number; tune?: Record<string, unknown>};
      const gap = b.startUs - a.endUs; if (a.assetId !== b.assetId || gap < 0 || gap > cam.glideGapMs * 1000 || a.tune?.hold === false) continue;
      if (placed.some(p => usAt(p.startFrame) < b.startUs && a.endUs - 1 < usAt(p.endFrame) && p.assetId !== a.assetId) || pageChanges(a.assetId, a.endUs - 200_000, b.startUs + 300_000) || fastest(a.endUs - 100_000, b.startUs + 100_000) > 2) continue;
      out[zooms[k - 1].i] = {...A, params: {...a, endUs: b.startUs}} as Operation;
      out[zooms[k].i] = {...B, params: {...b, tune: {...b.tune, glide: true}}} as Operation;
    }
    return out;
  };
  const motionField = input.compileContext?.motion ? {motion} : {};
  const build = (): TimelinePlan => ({schemaVersion: '1.0', evidenceClass: input.evidenceClass, projectId: input.projectId, title: titleText.slice(0, 160), segments: segmentsOut, highlights: [], operations: glided(operations), width: 1280, height: 720, fps: 30, ...(crop.length ? {crop} : {}), ...motionField});
  let attempts = 0, timeline = build(), compiled: ReturnType<typeof compileTimeline> | null = null, lastError: TimelineError | null = null;
  for (; attempts < Math.max(4, operations.length + 2);) {
    attempts++;
    try {compiled = compileTimeline(timeline, input.sources, input.compileContext); break;}
    catch (error) {
      if (!(error instanceof TimelineError)) throw error; lastError = error;
      const removable = [...operations].reverse().find(op => op.op !== 'text.cta' && op.op !== 'text.title') ?? operations.find(op => op.op === 'text.title');
      if (!removable) break;
      // Remove the lowest-priority overlay that the error concerns (by id when named, else the latest overlay).
      const named = operations.find(op => error.message.includes(`"${op.id}"`)) ?? removable;
      note('COMPILER_OVERLAY_REMOVED', named.id, `${error.code}: ${error.message.slice(0, 200)}`); operations = operations.filter(op => op !== named); timeline = build();
    }
  }
  if (!compiled) throw new EditCompileError('COMPILE', lastError ? 'timeline' : 'segments', lastError?.code ?? 'COMPILE_FAILED', `The deterministic timeline could not be compiled: ${lastError?.message ?? 'unknown'}`, 'This is an edit-compiler defect: add a construction rule for this renderer constraint in packages/timeline/edit-compiler.ts.');
  for (const adjustment of compiled.visualAdjustments ?? []) note(`OVERLAY_${adjustment.action}`, adjustment.operationId, `Screen analysis: ${adjustment.reason.toLowerCase().replaceAll('_', ' ')}.`);
  // ── 8. invariants (recorded; a failure is a compiler defect, never a Director repair) ──
  const invariants: EditCompilerReport['invariants'] = [];
  const check = (name: string, ok: boolean, detail?: string) => invariants.push({name, status: ok ? 'PASS' : 'FAIL', ...(detail ? {detail} : {})});
  check('output-duration-matches-clips', compiled.durationInFrames === totalFrames, `${compiled.durationInFrames} vs ${totalFrames} frames`);
  let prev = 0, ordered = true; for (const s of production.segments) {if (s.outputStartUs < prev || s.outputEndUs <= s.outputStartUs || s.outputEndUs > compiled.durationUs) ordered = false; prev = s.outputEndUs;}
  check('narration-windows-ordered-inside-output', ordered);
  check('narration-fits-measured-audio', lines.every((l, i) => production.segments[i].outputEndUs - production.segments[i].outputStartUs >= l.durationUs));
  check('closing-reaches-final-frame', operations.some(op => op.op === 'text.cta' && (op.params as {endUs: number}).endUs >= compiled!.durationUs - 500_000));
  const cams = compiled.effects.filter(e => e.operation.op === 'visual.zoom'); check('camera-operations-do-not-overlap', cams.every((a, i) => cams.slice(i + 1).every(b => (a.operation.params as {assetId: string}).assetId !== (b.operation.params as {assetId: string}).assetId || a.endFrame <= b.startFrame || b.endFrame <= a.startFrame)));
  check('operation-budget', operations.length <= budget, `${operations.length}/${budget}`);
  const musicIssues = input.checkMusic?.(musicCues, compiled.durationUs) ?? []; check('music-cues-legal', !musicIssues.length, musicIssues.map(i => i.message).join('; ').slice(0, 300));
  const kept = [...entries.values()].filter(e => e.action !== 'REMOVE' && order.includes(e.sceneId)), shown = (ops: string[]) => compiled.effects.filter(e => ops.includes(e.operation.op)).length;
  // Report 2026-10-13 #10: what the recording covers. A step the story needs but the recording never shows must be said plainly.
  const coverage = plan.coverage ?? [], missingSteps = coverage.filter(c => c.status === 'MISSING');
  if (missingSteps.length && !/\b(?:not|never|isn't|aren't|missing|no)\b/i.test(`${closingText} ${lines.at(-1)?.text ?? ''}`)) {note('COVERAGE_UNSTATED', 'closing', `The recording does not show ${missingSteps.map(m => m.step).join(', ')}, but the ending does not say so.`); reviewItems.push(`closing: say that ${missingSteps.map(m => m.step).join(', ')} is not shown`);}
  const explanations: ExplanationCoverage = {coverage, reviewItems: reviewItems.slice(0, 30), cueTiming, captions: {planned: kept.filter(e => e.caption).length, shown: shown(['text.lower_third'])}, emphasis: {planned: kept.reduce((n, e) => n + e.emphasis.length, 0), shown: shown(['visual.highlight', 'visual.callout', 'visual.zoom'])}, chapters: {planned: kept.filter(e => e.chapter).length, shown: shown(['text.chapter'])}, narration: {planned: plannedNarration, shown: lines.length},
    exactTargets: {exact: exactTargets, total: annotatedTargets}, missing: [...missingSteps.map(m => `coverage: ${m.step} is not in the recording`), ...corrections.filter(c => /SKIPPED|DROPPED|NOT_FOUND|UNDER_CLOSING|OVER_NARRATION/.test(c.code) && !/UNMENTIONED|BUDGET/.test(c.code)).map(c => `${c.path}: ${c.detail}`)].slice(0, 30)};
  const failed = invariants.filter(i => i.status === 'FAIL');
  if (failed.length) throw new EditCompileError('COMPILE_INVARIANT', failed[0].name, 'INVARIANT_VIOLATION', `Compiled timeline violates ${failed.map(f => f.name).join(', ')}${failed[0].detail ? ` (${failed[0].detail})` : ''}.`, 'Fix the construction rule for this invariant in packages/timeline/edit-compiler.ts; do not ask the Director.');
  return {timeline, production, report: {version: EDIT_COMPILER_VERSION, corrections, compileAttempts: attempts, invariants, outputDurationUs: compiled.durationUs, operationCount: operations.length, narration: lines.map(l => ({text: l.text, durationUs: l.durationUs, measured: l.measured})), explanations, holds: placed.filter(q => q.holdUs).map(q => ({atUs: usAt(q.startFrame), durationUs: q.holdUs!, reason: q.holdReason ?? 'Hold'})), zeroAiCalls: true}};
}

/** Music sections → legal cues: scene windows mapped to the output clock, gaps closed, bounded crossfades, track lengths respected. */
function compileMusic(input: EditCompilerInput, plan: CreativePlan, order: string[], placed: Placed[], total: number, note: (code: string, path: string, detail: string) => void): MusicCueOut[] {
  const tracks = new Map(input.music.filter(m => m.durationUs && m.durationUs >= 1_000_000).map(m => [m.id, m.durationUs!]));
  if (!tracks.size) {if (plan.music.length) note('MUSIC_UNAVAILABLE', 'music', 'No measured licensed track is available; the video has no music.'); return [];}
  const all = input.manifest.scenes.map(s => s.id), frameOf = (id: string, edge: 'start' | 'end'): number | null => {
    const list = placed.filter(p => p.sceneId === id); if (list.length) return edge === 'start' ? list[0].startFrame : list.at(-1)!.endFrame;
    const index = all.indexOf(id); if (index < 0) return null;
    // A removed scene: the section starts at the next kept scene / ends at the previous kept scene.
    const candidates = edge === 'start' ? all.slice(index + 1) : all.slice(0, index).reverse(); for (const other of candidates) if (order.includes(other)) {const l = placed.filter(p => p.sceneId === other); if (l.length) return edge === 'start' ? l[0].startFrame : l.at(-1)!.endFrame;}
    return null;
  };
  let sections = plan.music.flatMap((m, i) => {if (!tracks.has(m.musicCandidateId)) {note('MUSIC_TRACK_UNKNOWN', `music.${i}`, 'Unknown or unmeasured track dropped.'); return [];} const a = frameOf(m.fromSceneId, 'start'), b = frameOf(m.toSceneId, 'end'); if (a === null || b === null || b <= a) {note('MUSIC_SECTION_EMPTY', `music.${i}`, 'The section covers no kept footage.'); return [];} return [{...m, start: usAt(a), end: usAt(b)}];}).sort((a, b) => a.start - b.start);
  if (!sections.length) {const [id] = [...tracks.entries()].sort((a, b) => b[1] - a[1])[0]; sections = [{musicCandidateId: id, fromSceneId: order[0], toSceneId: order.at(-1)!, role: 'BED', energy: 'MEDIUM', start: 0, end: total}]; note('MUSIC_DEFAULT_BED', 'music', 'No music section given; the longest licensed track is used as one bed.');}
  // Close gaps and overlaps into consecutive windows that cover the whole output.
  sections[0].start = 0; sections.at(-1)!.end = total;
  for (let i = 1; i < sections.length; i++) {if (sections[i].start < sections[i - 1].end) sections[i].start = sections[i - 1].end; if (sections[i].start > sections[i - 1].end) sections[i - 1].end = sections[i].start;}
  sections = sections.filter(s => s.end - s.start >= 1_000_000 || (note('MUSIC_SECTION_TOO_SHORT', s.musicCandidateId, 'A section under one second was merged away.'), false));
  if (!sections.length) return [];
  sections[0].start = 0; sections.at(-1)!.end = total; for (let i = 1; i < sections.length; i++) sections[i - 1].end = sections[i].start;
  // Merge consecutive sections of the same track.
  const merged: typeof sections = []; for (const s of sections) {const last = merged.at(-1); if (last && last.musicCandidateId === s.musicCandidateId) last.end = s.end; else merged.push({...s});}
  const XFADE = 1_200_000, cues: MusicCueOut[] = [];
  for (const [i, s] of merged.entries()) {
    const trackUs = tracks.get(s.musicCandidateId)!, lead = i > 0 ? XFADE / 2 : 0, tail = i < merged.length - 1 ? XFADE / 2 : 0;
    let start = Math.max(0, s.start - lead), end = Math.min(total, s.end + tail);
    const gain = Math.max(-30, Math.min(0, {INTRO: -12, BED: -18, OUTRO: -14}[s.role] + {LOW: -2, MEDIUM: 0, HIGH: 2}[s.energy]));
    // A track shorter than its section repeats (crossfaded copies) so the music never stops halfway.
    const copies = loopMusicCue({id: uuidFrom(plan.id, 'music', i, s.musicCandidateId), musicCandidateId: s.musicCandidateId, outputStartUs: Math.round(start), outputEndUs: Math.round(end), sourceOffsetUs: 0, gainDb: gain, fadeInUs: 0, fadeOutUs: 0}, trackUs);
    if (copies.length > 1) note('MUSIC_LOOPED', s.musicCandidateId, `The track is ${(trackUs / US).toFixed(1)} s long; it plays ${copies.length} times with crossfades so the music lasts the whole section.`);
    cues.push(...copies);
  }
  // Fades: every junction is a bounded crossfade no longer than either cue's fades; the last cue fades out.
  for (const [i, cue] of cues.entries()) {
    const length = cue.outputEndUs - cue.outputStartUs, prev = cues[i - 1], next = cues[i + 1];
    const overlapIn = prev ? Math.max(0, prev.outputEndUs - cue.outputStartUs) : 0, overlapOut = next ? Math.max(0, cue.outputEndUs - next.outputStartUs) : 0;
    cue.fadeInUs = Math.min(5_000_000, Math.max(overlapIn, i === 0 ? 500_000 : 800_000));
    cue.fadeOutUs = Math.min(5_000_000, Math.max(overlapOut, next ? 800_000 : 3_000_000));
    if (cue.fadeInUs + cue.fadeOutUs > length) {const scale = length / (cue.fadeInUs + cue.fadeOutUs); cue.fadeInUs = Math.max(overlapIn, Math.floor(cue.fadeInUs * scale)); cue.fadeOutUs = Math.max(overlapOut, Math.floor(length - cue.fadeInUs));}
  }
  return finishMusicCues(cues.filter(c => c.outputEndUs - c.outputStartUs >= 500_000), () => undefined, total);
}
