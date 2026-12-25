import type {QaCheck} from './contracts.js';
import type {CompiledTimeline, TimelineSource} from '../timeline/types.js';
import type {SourceVisualAnalysis} from '../ingest/visual-analysis.js';
import {isSceneChange, staticIntervalsUs} from '../ingest/visual-analysis.js';
import {newInformation, targetPresent} from '../ingest/controls.js';
import {sourceTimeAtFrame} from '../timeline/source-clock.js';
import {clipViewport} from '../renderer/visual-state.js';
import {STYLE} from '../renderer/style.js';

/**
 * Edit quality: a file can decode perfectly and still point at the wrong thing. These checks judge the
 * finished edit from the compiled timeline and the source's own control analysis, with no provider call:
 * - target alignment: every highlight/callout sits on a detected element at the moment it is shown;
 * - overlay collisions: no highlight target lies under a text card (title, step label, caption, end card) shown with it;
 * - reading time: still screens that show a lot of new information are not fast-forwarded from their first moment.
 * Planned-versus-shown explanations are reported by the edit compiler (report.explanations) for the same run.
 */
type Rect = {x: number; y: number; w: number; h: number};
const ANNOTATIONS = ['visual.highlight', 'visual.callout'];
const overlap = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const seconds = (us: number) => `${(us / 1e6).toFixed(1)} s`;

export function editQualityChecks(compiled: CompiledTimeline, sources: TimelineSource[]): QaCheck[] {
  const plan = compiled.plan, fps = plan.fps, W = plan.width, H = plan.height, checks: QaCheck[] = [];
  const visualOf = (assetId: string): SourceVisualAnalysis | undefined => {const s = sources.find(x => x.id === assetId), v = s?.visual; return v && v.sourceSha256 === s!.sha256 ? v : undefined;};
  const clipAt = (assetId: string, frame: number) => compiled.map.find(c => c.assetId === assetId && frame >= c.outputStartFrame && frame < c.outputEndFrame);
  const marks = compiled.effects.filter(e => ANNOTATIONS.includes(e.operation.op));

  // 1. Target alignment.
  const misaligned: string[] = []; let checked = 0;
  for (const e of marks) {
    const p = e.operation.params as {assetId: string; rect: Rect}, controls = visualOf(p.assetId)?.controls; if (!controls) continue;
    const middle = Math.floor((e.startFrame + e.endFrame) / 2), clip = clipAt(p.assetId, e.startFrame); if (!clip) continue;
    checked++;
    const ok = [e.startFrame, middle, Math.max(e.startFrame, e.endFrame - 2)].every(f => {const c = clipAt(p.assetId, f); return !c || targetPresent(controls, p.rect, sourceTimeAtFrame(c, f, fps));});
    if (!ok) misaligned.push(`${e.operation.id} at ${seconds(e.startFrame * 1e6 / fps)}`);
  }
  checks.push(checked ? {id: 'edit-target-alignment', category: 'LAYOUT', status: misaligned.length ? 'WARNING' : 'PASS', label: 'Highlights on their elements', detail: misaligned.length ? `${checked - misaligned.length} of ${checked} highlights and callouts sit on a detected on-screen element; check ${misaligned.slice(0, 6).join(', ')}.` : `All ${checked} highlights and callouts sit on a detected on-screen element at their start, middle and end.`, measured: {checked, misaligned: misaligned.length}}
    : {id: 'edit-target-alignment', category: 'LAYOUT', status: 'NOT_APPLICABLE', label: 'Highlights on their elements', detail: marks.length ? 'The source has no control analysis; alignment was not measured.' : 'This version has no highlights or callouts.'});

  // 1b. Stale marks (report 2026-10-13 #2): a highlight or callout must end when its action does; one that is still shown after
  // the page scrolls or is replaced marks a screen that has moved on.
  const stale: string[] = []; let tracked = 0;
  for (const e of marks) {
    const p = e.operation.params as {assetId: string}, visual = visualOf(p.assetId); if (!visual) continue; tracked++;
    let previous = -1;
    for (let f = e.startFrame + Math.round(fps * 0.3); f < e.endFrame; f += Math.max(1, Math.round(fps / 10))) {const c = clipAt(p.assetId, f); if (!c) continue; const i = Math.floor(sourceTimeAtFrame(c, f, fps) / visual.sampleIntervalUs); if (previous >= 0 && i > previous && Array.from({length: i - previous}, (_, k) => previous + 1 + k).some(k => isSceneChange(visual, k))) {stale.push(`${e.operation.id} at ${seconds(f * 1e6 / fps)}`); break;} previous = i;}
  }
  checks.push(tracked ? {id: 'edit-stale-marks', category: 'LAYOUT', status: stale.length ? 'WARNING' : 'PASS', label: 'Marks end with their action', detail: stale.length ? `Still shown after the page changed: ${stale.slice(0, 6).join(', ')}.` : `All ${tracked} highlights and callouts end before the page changes.`, measured: {tracked, stale: stale.length}}
    : {id: 'edit-stale-marks', category: 'LAYOUT', status: 'NOT_APPLICABLE', label: 'Marks end with their action', detail: marks.length ? 'The source has no screen analysis; page changes were not measured.' : 'This version has no highlights or callouts.'});

  // 2. Overlay collisions: the text cards' screen areas (the renderer's own style constants) against highlight targets.
  // Compact panels; the renderer additionally moves them off the explained element, so this is their default place.
  const textBox = (op: string): Rect | null => op === 'text.title' || op === 'text.chapter' ? {x: STYLE.safeX, y: STYLE.safeY, w: op === 'text.title' ? 560 : 340, h: op === 'text.title' ? 48 : 46} : op === 'text.lower_third' ? {x: STYLE.safeX, y: H - STYLE.safeY - 62, w: 700, h: 62} : op === 'text.cta' ? {x: (W - 720) / 2, y: H - STYLE.safeY - 110, w: 720, h: 86} : null;
  const texts = compiled.effects.filter(e => textBox(e.operation.op));
  const collisions: string[] = [];
  for (const e of marks) {
    const p = e.operation.params as {assetId: string; rect: Rect}, frame = Math.floor((e.startFrame + e.endFrame) / 2);
    const source = sources.find(s => s.id === p.assetId); if (!source) continue;
    const {box, sourceBox} = clipViewport(p.assetId, {width: source.width, height: source.height}, frame, W, H, compiled.effects, visualOf(p.assetId)?.content);
    const target = {x: box.x + sourceBox.x + p.rect.x * sourceBox.width, y: box.y + sourceBox.y + p.rect.y * sourceBox.height, w: p.rect.w * sourceBox.width, h: p.rect.h * sourceBox.height};
    for (const t of texts) if (t.startFrame < e.endFrame && e.startFrame < t.endFrame && overlap(target, textBox(t.operation.op)!) > target.w * target.h * 0.15) collisions.push(`${e.operation.id} under ${t.operation.op.replace('text.', '')} at ${seconds(Math.max(e.startFrame, t.startFrame) * 1e6 / fps)}`);
  }
  const textClash: string[] = [];
  for (const [i, a] of texts.entries()) for (const b of texts.slice(i + 1)) if (a.startFrame < b.endFrame && b.startFrame < a.endFrame && overlap(textBox(a.operation.op)!, textBox(b.operation.op)!) > 0) textClash.push(`${a.operation.id} and ${b.operation.id}`);
  checks.push({id: 'edit-overlay-places', category: 'LAYOUT', status: collisions.length || textClash.length ? 'WARNING' : 'PASS', label: 'Every overlay has its own place', detail: collisions.length || textClash.length ? [...collisions, ...textClash.map(t => `text overlap: ${t}`)].slice(0, 6).join('; ') : 'No highlight target lies under a title, step label, caption or end card, and no two text cards overlap.', measured: {collisions: collisions.length, textOverlaps: textClash.length}});

  // 3. Reading time: a still screen with a lot of new information played fast from its start.
  const rushed: string[] = []; let stills = 0;
  for (const source of sources) {
    const visual = visualOf(source.id), controls = visual?.controls; if (!visual || !controls) continue;
    for (const still of staticIntervalsUs(visual, 1_500_000)) {
      const info = newInformation(controls, still.startUs + 300_000); if (info < 15) continue;
      const shown = compiled.map.filter(c => c.assetId === source.id && c.inUs < still.endUs && still.startUs < c.outUs); if (!shown.length) continue;
      stills++;
      const first = shown.sort((a, b) => a.inUs - b.inUs)[0];
      // Time at normal speed from the moment the screen settles.
      let normal = 0; for (const c of shown) if (c.rate <= 1.05) normal += Math.min(c.outUs, still.endUs) - Math.max(c.inUs, still.startUs);
      if (first.rate > 1.5 && normal < 1_500_000) rushed.push(`${seconds(still.startUs)} in the recording (${info} new elements, ${first.rate}×)`);
    }
  }
  checks.push({id: 'edit-reading-time', category: 'LAYOUT', status: rushed.length ? 'WARNING' : stills ? 'PASS' : 'NOT_APPLICABLE', label: 'Time to read new information', detail: rushed.length ? `Fast-forwarded from its first moment while showing new information: ${rushed.slice(0, 5).join('; ')}.` : stills ? `${stills} still screen(s) with new information keep reading time at normal speed.` : 'No still screen with a lot of new information is used.', measured: {stills, rushed: rushed.length}});
  return checks;
}
