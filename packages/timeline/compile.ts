import {createHash} from 'node:crypto';
import {validateNumericClaim} from '../understanding/logic.js';
import {isOperationName, unsupportedReason} from './registry.js';
import {sourceTimeAtFrame} from './source-clock.js';
import {operationSchemas, regionSchema, REGISTRY_VERSION, timelinePlanSchema, type Operation, type TimelinePlan} from './schemas.js';
import type {CompileContext, CompiledEffect, CompiledTimeline, CompiledTransition, ExactRate, TimelineClip, TimelineSource, TrustedPrivacyPolicy, VisualAdjustment} from './types.js';
import {validateRenderMask, validateTrustedData} from './trusted.js';
import type {CleanupPatch} from '../ingest/cleanup.js';
import {DETAIL_CHANGE_FRACTION, detailChangeFraction, firstTargetChangeUs, isSceneChange, outsideContent, targetIsEmpty, type SourceVisualAnalysis} from '../ingest/visual-analysis.js';
import {targetPresent} from '../ingest/controls.js';

export class TimelineError extends Error {constructor(public code: string, message: string) {super(message); this.name = 'TimelineError';}}
function fail(code: string, message: string): never {throw new TimelineError(code, message);}
const canonical = (value: unknown): string => value === null || typeof value !== 'object' ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
export const contentHash = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
function gcd(a: bigint, b: bigint): bigint {return b === 0n ? a : gcd(b, a % b);}
function exactRate(value: number): ExactRate {
  const [whole, fraction = ''] = String(value).split('.');
  const numerator = BigInt(whole + fraction); const denominator = 10n ** BigInt(fraction.length); const divisor = gcd(numerator, denominator);
  return {num: String(numerator / divisor), den: String(denominator / divisor)};
}
function frames(durationUs: number, fps: number, rate: ExactRate = {num: '1', den: '1'}) {
  const numerator = BigInt(durationUs) * BigInt(fps) * BigInt(rate.den);
  const denominator = 1_000_000n * BigInt(rate.num);
  return Number((numerator * 2n + denominator) / (2n * denominator));
}
const intervalFrames = (startUs: number, endUs: number, fps: number) => ({startFrame: frames(startUs, fps), endFrame: frames(endUs, fps)});
const overlaps = (a: {startFrame: number; endFrame: number}, b: {startFrame: number; endFrame: number}) => a.startFrame < b.endFrame && b.startFrame < a.endFrame;

function orderedOperations(operations: Operation[]) {
  const byId = new Map(operations.map(op => [op.id, op]));
  if (byId.size !== operations.length) fail('INVALID_DEPENDENCY', 'Operation IDs must be unique.');
  const visiting = new Set<string>(); const complete = new Set<string>(); const result: Operation[] = [];
  const visit = (id: string, from?: string) => {
    if (complete.has(id)) return;
    if (visiting.has(id)) fail('DEPENDENCY_CYCLE', `Operations contain a dependency cycle through "${id}".`);
    const op = byId.get(id); if (!op) fail('INVALID_DEPENDENCY', from ? `Operation "${from}" depends on "${id}", which is not an operation id in this plan.` : `Unknown operation "${id}".`);
    if (new Set(op.dependsOn).size !== op.dependsOn.length) fail('INVALID_DEPENDENCY', `Operation "${id}" lists a dependency more than once.`);
    visiting.add(id); for (const dependency of op.dependsOn) visit(dependency, id); visiting.delete(id); complete.add(id); result.push(op);
  };
  for (const operation of operations) visit(operation.id);
  const ancestorCache = new Map<string, Set<string>>();
  const ancestors = (op: Operation): Set<string> => {let result = ancestorCache.get(op.id); if (!result) {result = new Set(op.dependsOn.flatMap(id => [id, ...ancestors(byId.get(id)!)])); ancestorCache.set(op.id, result);} return result;};
  return {operations: result, ancestors};
}

const prohibited = /\b(?:guaranteed?\s+(?:future\s+)?(?:profits?|returns?)|risk[- ]free|no\s+risk|always\s+wins?|outperform|win\s+rate|profitability|accuracy)\b/i;
export const CALLOUT_MAX_CHARS = 64, CALLOUT_MAX_WORD_CHARS = 18;
function creativeText(text: string) {
  if (/[0-9\u0660-\u0669\u06f0-\u06f9%]/.test(text) || prohibited.test(text)) fail('MISSING_EVIDENCE', 'Numerical or performance text needs an exact approved factual claim reference.');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) fail('INVALID_TEXT', 'Control characters are not supported in text.');
  return text;
}

export function compileTimeline(value: unknown, sources: TimelineSource[], context: CompileContext = {}): CompiledTimeline {
  const rawOperations = value && typeof value === 'object' && 'operations' in value ? (value as {operations?: unknown}).operations : [];
  if (Array.isArray(rawOperations)) for (const op of rawOperations) if (!op || typeof op !== 'object' || !('op' in op) || !isOperationName(String(op.op))) fail('UNSUPPORTED_OPERATION', unsupportedReason(String(op?.op)));
  const parsed = timelinePlanSchema.safeParse(value);
  if (!parsed.success) {
    // Name the exact fields so a Director repair can fix them instead of guessing (operations[i] is labelled with its id and op).
    const label = (path: PropertyKey[]) => path.map((part, index) => { if (typeof part === 'number' && path[index - 1] === 'operations' && Array.isArray(rawOperations)) { const op = rawOperations[part] as {id?: unknown; op?: unknown} | undefined; return `[${part}] (id "${String(op?.id ?? '?')}", ${String(op?.op ?? '?')})`; } return typeof part === 'number' ? `[${part}]` : `.${String(part)}`; }).join('').replace(/^\./, '') || '(plan)';
    fail('INVALID_PLAN', `Plan fields, operation parameters or source coordinates are invalid: ${parsed.error.issues.slice(0, 6).map(issue => `${label(issue.path)}: ${issue.message}`).join('; ')}`.slice(0, 1200));
  }
  const plan = parsed.data;
  const sourceMap = new Map(sources.map(s => [s.id, s]));
  if (sourceMap.size !== sources.length) fail('INVALID_SOURCE', 'Source identifiers must be unique.');
  for (const source of sources) if (!/^[a-f0-9]{64}$/i.test(source.sha256) || !Number.isSafeInteger(source.durationUs) || source.durationUs <= 0 || !Number.isSafeInteger(source.width) || !Number.isSafeInteger(source.height) || source.width < 1 || source.height < 1 || source.width > 16384 || source.height > 16384) fail('INVALID_SOURCE', 'Source dimensions, duration and content hash must be verified.');
  const getSource = (id: string) => {const source = sourceMap.get(id); if (!source) fail('MISSING_SOURCE', 'Plan refers to an unknown source.'); return source;};
  const clipPool = new Map<string, TimelineClip>(); const producer = new Map<string, string>();
  const addClip = (clipId: string, assetId: string, inUs: number, outUs: number, rate: ExactRate, operationIds: string[], holdDurationUs?: number) => {
    const source = getSource(assetId);
    if (clipPool.has(clipId)) fail('DUPLICATE_CLIP', 'Each named clip must have a unique immutable identity.');
    if (inUs < 0 || inUs >= source.durationUs || outUs > source.durationUs || (holdDurationUs === undefined && outUs <= inUs)) fail('INVALID_SOURCE_RANGE', 'Clip interval must stay inside the immutable source.');
    clipPool.set(clipId, {clipId, assetId, sourceSha256: source.sha256, kind: holdDurationUs === undefined ? 'VIDEO' : 'HOLD', inUs, outUs, rate: Number(rate.num) / Number(rate.den), exactRate: rate, ...(holdDurationUs === undefined ? {} : {holdDurationUs}), outputStartFrame: 0, outputEndFrame: 0, operationIds});
  };
  plan.segments.forEach((segment, index) => {addClip(`segment-${index}`, segment.assetId, segment.inUs, segment.outUs, exactRate(segment.holdUs ? 1 : segment.rate), [], segment.holdUs); if (segment.enter) {clipPool.get(`segment-${index}`)!.enter = segment.enter; if (segment.enterMs) clipPool.get(`segment-${index}`)!.enterMs = segment.enterMs;}});
  const graph = orderedOperations(plan.operations ?? []);
  let order = plan.segments.map((_, index) => `segment-${index}`); let concatSeen = false; let sourceChanges = false;
  const consume = (id: string, op: Operation) => {
    const clip = clipPool.get(id); if (!clip) fail('MISSING_CLIP', `Operation "${op.id}" references clip "${id}", which no earlier source operation produced.`);
    const producing = producer.get(id); if (producing && !graph.ancestors(op).has(producing)) fail('INVALID_DEPENDENCY', `Operation "${op.id}" uses clip "${id}" but does not depend (directly or indirectly) on "${producing}", which produces it; add it to dependsOn.`);
    return clip;
  };
  for (const op of graph.operations) {
    const p = op.params;
    switch (op.op) {
      case 'source.trim': {const q = op.params; addClip(q.clipId, q.assetId, q.inUs, q.outUs, {num: '1', den: '1'}, [op.id]); producer.set(q.clipId, op.id); sourceChanges = true; break;}
      case 'source.split': {const q = op.params; const input = consume(q.inputClipId, op); if (input.kind !== 'VIDEO' || q.atUs <= input.inUs || q.atUs >= input.outUs) fail('INVALID_SOURCE_RANGE', 'A split must be strictly inside a video clip.'); for (const [id, start, end] of [[q.leftClipId, input.inUs, q.atUs], [q.rightClipId, q.atUs, input.outUs]] as const) {addClip(id, input.assetId, start, end, input.exactRate, [...input.operationIds, op.id]); producer.set(id, op.id);} sourceChanges = true; break;}
      case 'source.speed': {const q = op.params; const input = consume(q.inputClipId, op); if (input.kind !== 'VIDEO') fail('INVALID_SOURCE_RANGE', 'A hold has a measured output duration and cannot be speed-adjusted.'); const divisor = gcd(BigInt(q.rate.num), BigInt(q.rate.den)); addClip(q.clipId, input.assetId, input.inUs, input.outUs, {num: String(BigInt(q.rate.num) / divisor), den: String(BigInt(q.rate.den) / divisor)}, [...input.operationIds, op.id]); producer.set(q.clipId, op.id); sourceChanges = true; break;}
      case 'source.hold': {const q = op.params; addClip(q.clipId, q.assetId, q.atUs, q.atUs, {num: '1', den: '1'}, [op.id], q.durationUs); producer.set(q.clipId, op.id); sourceChanges = true; break;}
      case 'source.concat': {if (concatSeen) fail('INVALID_OPERATION', 'Exactly one final concatenation order is supported.'); concatSeen = true; for (const id of op.params.clipIds) consume(id, op); if (new Set(op.params.clipIds).size !== op.params.clipIds.length) fail('DUPLICATE_CLIP', 'Repeated clips need distinct named instances for unambiguous transition mapping.'); order = op.params.clipIds; break;}
      default: void p;
    }
  }
  if (sourceChanges && !concatSeen) fail('MISSING_CONCAT', 'Source operations require a final source.concat to select their exact order.');
  const transitionsByClip = new Map<string, Operation>();
  for (const op of graph.operations.filter(op => op.op.startsWith('transition.'))) {
    const afterClipId = (op.params as {afterClipId: string}).afterClipId;
    const index = order.indexOf(afterClipId);
    if (index < 0 || index === order.length - 1 || transitionsByClip.has(afterClipId)) fail('INVALID_TRANSITION', 'A transition needs one unique boundary between adjacent output clips.');
    consume(afterClipId, op); transitionsByClip.set(afterClipId, op);
  }
  let cursor = 0; const map: TimelineClip[] = []; const transitions: CompiledTransition[] = [];
  for (const [index, clipId] of order.entries()) {
    const clip = clipPool.get(clipId)!; const length = frames(clip.holdDurationUs ?? clip.outUs - clip.inUs, plan.fps, clip.exactRate);
    if (length < 1) fail('INVALID_SOURCE_RANGE', 'A clip must occupy at least one output frame.');
    const transition = index ? transitionsByClip.get(order[index - 1]) : undefined;
    let overlap = 0;
    if (transition && transition.op !== 'transition.cut') {
      const q = transition.params as {durationUs: number; direction?: 'left' | 'right'}; overlap = frames(q.durationUs, plan.fps);
      const previous = map[index - 1]; const previousLength = previous.outputEndFrame - previous.outputStartFrame;
      if (overlap < 1 || overlap * 2 > Math.min(length, previousLength)) fail('INVALID_TRANSITION', 'A transition must be at least one frame and at most half of each adjacent clip.');
      transitions.push({operationId: transition.id, afterClipId: order[index - 1], beforeClipId: clipId, kind: transition.op === 'transition.fade' ? 'FADE' : 'SLIDE', startFrame: cursor - overlap, endFrame: cursor, direction: q.direction});
    } else if (transition) transitions.push({operationId: transition.id, afterClipId: order[index - 1], beforeClipId: clipId, kind: 'CUT', startFrame: cursor, endFrame: cursor});
    map.push({...clip, outputStartFrame: cursor - overlap, outputEndFrame: cursor - overlap + length}); cursor = cursor - overlap + length;
  }
  if (cursor > 30 * 60 * plan.fps) fail('PLAN_TOO_LONG', 'The maximum output duration is thirty minutes.');
  const splitRanges: Array<{startFrame: number; endFrame: number}> = [];
  for (const op of graph.operations) if (op.op === 'layout.split') {
    const interval = intervalFrames(op.params.startUs, op.params.endUs, plan.fps);
    if (interval.endFrame <= interval.startFrame || interval.endFrame > cursor || splitRanges.some(r => overlaps(r, interval)) || splitRanges.length >= 12) fail('INVALID_SPLIT_LAYOUT', 'Split layouts must be non-overlapping bounded output intervals.');
    const [a, b] = op.params.panels.map(panel => panel.box);
    if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) fail('LAYOUT_OVERFLOW', 'Split panels must not overlap.');
    splitRanges.push(interval);
    for (const clip of map.filter(c => !c.splitPanel)) {
      const visible = clip.visibleIntervals ?? [{startFrame: clip.outputStartFrame, endFrame: clip.outputEndFrame}];
      clip.visibleIntervals = visible.flatMap(r => !overlaps(r, interval) ? [r] : [{startFrame: r.startFrame, endFrame: Math.min(r.endFrame, interval.startFrame)}, {startFrame: Math.max(r.startFrame, interval.endFrame), endFrame: r.endFrame}].filter(p => p.endFrame > p.startFrame));
    }
    for (const [index, panel] of op.params.panels.entries()) {
      const clip = consume(panel.clipId, op), available = frames(clip.holdDurationUs ?? clip.outUs - clip.inUs, plan.fps, clip.exactRate);
      if (available < interval.endFrame - interval.startFrame || panel.rect.w < 1 / 3 || panel.rect.h < 1 / 3) fail('INVALID_SPLIT_LAYOUT', 'Each split source needs enough material and a bounded readable region.');
      map.push({...clip, clipId: `${op.id}-panel-${index}`, outputStartFrame: interval.startFrame, outputEndFrame: interval.endFrame, operationIds: [...clip.operationIds, op.id], splitPanel: {rect: panel.rect, box: panel.box}});
    }
  }
  const usedAssetIds = [...new Set(map.map(clip => clip.assetId))];
  const approvedTexts = new Map<string, string>(); const claimApprovalIds: string[] = [];
  for (const approved of context.claims ?? []) {
    if (!approved.approvalId || (approved.actorKind !== 'OWNER' && !(approved.actorKind === 'TEST' && plan.evidenceClass === 'TEST_FIXTURE')) || approved.claim.evidenceClass !== plan.evidenceClass) fail('STALE_APPROVAL', 'A factual text claim requires the correct evidence class and an explicit trusted approval.');
    if (approvedTexts.has(approved.claim.id) || approved.facts.some(f => !sources.some(s => s.sha256 === f.sourceSha256))) fail('MISSING_EVIDENCE', 'Claim evidence must reference current source hashes.');
    const checked = validateNumericClaim(approved.claim, approved.facts);
    if (checked.status !== 'SUPPORTED_BY_RECORDED_FACTS' || prohibited.test(approved.claim.text)) fail('MISSING_EVIDENCE', 'Claim data is unsupported, contradictory, unreadable or prohibited.');
    approvedTexts.set(approved.claim.id, approved.claim.text); claimApprovalIds.push(approved.approvalId);
  }
  if (plan.evidenceClass === 'REAL_OWNER_MEDIA' && ![...approvedTexts.values()].includes(plan.title)) creativeText(plan.title);
  const resolveText = (content: {kind: 'CREATIVE'; text: string} | {kind: 'FACT'; claimId: string}) => content.kind === 'CREATIVE' ? creativeText(content.text) : approvedTexts.get(content.claimId) ?? fail('MISSING_EVIDENCE', 'The controller did not supply validated and approved text for this claim.');
  const trusted = validateTrustedData(context, sources, plan.evidenceClass, approvedTexts, fail, prohibited);
  const audioTracks: CompiledTimeline['audioTracks'] = [];
  const effects: CompiledEffect[] = [];
  for (const operation of graph.operations) {
    if (operation.op.startsWith('source.') || operation.op.startsWith('transition.') || operation.op.startsWith('privacy.') || operation.op === 'layout.split') continue;
    const q = operation.params as {startUs: number; endUs: number; assetId?: string; content?: Parameters<typeof resolveText>[0]};
    const interval = intervalFrames(q.startUs, q.endUs, plan.fps);
    if (q.endUs <= q.startUs || interval.endFrame <= interval.startFrame || interval.endFrame > cursor) fail('INVALID_OVERLAY_RANGE', 'Effect interval must occupy valid output frames.');
    if (q.assetId) {
      getSource(q.assetId); let coverage = interval.startFrame;
      const visible = map.filter(c => c.assetId === q.assetId).flatMap(c => c.visibleIntervals ?? [{startFrame: c.outputStartFrame, endFrame: c.outputEndFrame}]).sort((a, b) => a.startFrame - b.startFrame);
      for (const range of visible) if (range.startFrame <= coverage) coverage = Math.max(coverage, range.endFrame);
      if (coverage < interval.endFrame) fail('MISSING_TARGET', 'A source target must be displayed throughout its effect interval.');
      if (['visual.fit', 'visual.reframe', 'visual.zoom', 'visual.pan', 'motion.keyframes', 'layout.panel', 'layout.inset'].includes(operation.op) && map.some(c => c.assetId === q.assetId && c.splitPanel && overlaps(interval, {startFrame: c.outputStartFrame, endFrame: c.outputEndFrame}))) fail('AMBIGUOUS_CAMERA', 'A split panel defines its source region and placement; overlapping camera or layout overrides must be separated into another output interval.');
    }
    if (operation.op === 'visual.reframe' || operation.op === 'visual.pan') {
      const regions = operation.op === 'visual.reframe' ? [operation.params.rect] : [operation.params.from, operation.params.to];
      if (regions.some(r => r.w < 1 / 3 || r.h < 1 / 3)) fail('UNREADABLE_CROP', 'The renderer caps source cropping at three times scale; choose a readable layout instead.');
    }
    const effect: CompiledEffect = {operation, ...interval, ...(q.content ? {text: resolveText(q.content)} : {})};
    if (operation.op === 'motion.keyframes') {
      const keys = operation.params.keys;
      if (keys[0].atUs !== 0 || keys.at(-1)!.atUs !== q.endUs - q.startUs || keys.some((key, index) => index > 0 && key.atUs <= keys[index - 1].atUs || key.rect.w < 1 / 3 || key.rect.h < 1 / 3)) fail('INVALID_MOTION_PATH', 'Motion keys must cover their output interval in order and stay within the camera scale limit.');
    }
    if (operation.op === 'layout.metric_card' || operation.op === 'chart.annotation') {
      const claim = trusted.claims.get(operation.params.claimId); if (!claim) fail('MISSING_EVIDENCE', 'A metric or chart annotation needs an externally validated claim.');
      effect.text = claim.text; effect.claimContext = {unit: claim.unit, scope: claim.scope};
      if (operation.params.rect.w < 0.25 || operation.params.rect.h < 0.18) fail('LAYOUT_OVERFLOW', 'A factual card or annotation needs enough space for its value, units and scope.');
      if (operation.op === 'chart.annotation') {
        const chartOperationId = operation.params.chartOperationId;
        const chart = graph.operations.find(op => op.id === chartOperationId);
        if (!chart || !['chart.series', 'chart.comparison'].includes(chart.op) || !graph.ancestors(operation).has(chart.id)) fail('INVALID_DEPENDENCY', 'A chart annotation must depend on its displayed chart.');
        const chartParams = chart.params as {startUs: number; endUs: number; seriesId?: string; seriesIds?: string[]};
        const seriesIds = chartParams.seriesIds ?? [chartParams.seriesId!];
        if (q.startUs < chartParams.startUs || q.endUs > chartParams.endUs || !seriesIds.some(id => trusted.series.get(id)?.points.some(p => p.claimId === claim.id))) fail('MISSING_EVIDENCE', 'A chart annotation must refer to a point in that displayed chart.');
      }
    }
    if (operation.op === 'chart.series' || operation.op === 'chart.comparison') {
      const ids = operation.op === 'chart.series' ? [operation.params.seriesId] : operation.params.seriesIds;
      if (new Set(ids).size !== ids.length) fail('INVALID_CHART', 'A comparison cannot repeat the same series.');
      effect.series = ids.map(id => trusted.series.get(id) ?? fail('MISSING_EVIDENCE', 'A chart references an unavailable approved series.'));
      if (effect.series.some(s => s.unit !== effect.series![0].unit || s.scope !== effect.series![0].scope || JSON.stringify(s.points.map(p => p.label)) !== JSON.stringify(effect.series![0].points.map(p => p.label)))) fail('INCOMPARABLE_SERIES', 'Comparison series must share units, scope and point labels.');
      if (operation.params.rect.w < 0.4 || operation.params.rect.h < 0.35) fail('LAYOUT_OVERFLOW', 'A chart needs a readable bounded panel.');
    }
    if (operation.op === 'text.subtitle') {
      const caption = trusted.captions.get(operation.params.trackId); if (!caption) fail('MISSING_EVIDENCE', 'Synchronized subtitles require an approved measured caption track.');
      if (Math.abs(q.endUs - q.startUs - caption.audioDurationUs) > 1e6 / plan.fps || caption.track.cues.some(c => q.startUs + c.endUs > q.endUs)) fail('INVALID_CAPTION_ALIGNMENT', 'Caption/audio duration must fit this exact output interval without truncating speech.');
      effect.caption = caption;
      const audio = {assetId: caption.audioAssetId, sha256: caption.audioSha256, durationUs: caption.audioDurationUs, startFrame: interval.startFrame};
      if (!audioTracks.some(a => a.assetId === audio.assetId && a.sha256 === audio.sha256 && a.startFrame === audio.startFrame)) {
        if (audioTracks.some(a => overlaps({startFrame: a.startFrame, endFrame: a.startFrame + frames(a.durationUs, plan.fps)}, interval))) fail('AMBIGUOUS_AUDIO', 'Overlapping narration needs a separately approved measured audio mix.');
        audioTracks.push(audio);
      }
    }
    effects.push(effect);
  }
  const visualOf = (id: string) => {const source = getSource(id), visual = source.visual ?? context.sourceVisuals?.[source.sha256]; return visual && visual.sourceSha256 === source.sha256 ? visual : undefined;};
  const visualAdjustments = stabilizeOverlays(effects, map, visualOf, plan.fps);
  // A highlight that is dropped or moved takes its close view (same area, same moment) and its explanation caption (placed
  // with it) along, so the picture never zooms toward, or explains, something that is no longer marked.
  const companions = new Set<string>();
  for (const adjustment of visualAdjustments.filter(a => a.action !== 'SHORTENED')) {
    const marked = effects.find(e => e.operation.id === adjustment.operationId); if (!marked) continue;
    const p = marked.operation.params as {assetId?: string; rect?: {x: number; y: number; w: number; h: number}};
    for (const other of effects) {
      if (other === marked || visualAdjustments.some(a => a.operationId === other.operation.id)) continue;
      const q = other.operation.params as {assetId?: string; rect?: {x: number; y: number; w: number; h: number}};
      const sameArea = !!(p.rect && q.rect) && Math.abs(p.rect!.x - q.rect!.x) < 0.003 && Math.abs(p.rect!.y - q.rect!.y) < 0.003 && Math.abs(p.rect!.w - q.rect!.w) < 0.003 && Math.abs(p.rect!.h - q.rect!.h) < 0.003;
      if (other.operation.op === 'visual.zoom' && q.assetId === p.assetId && sameArea && other.startFrame < marked.endFrame && marked.startFrame < other.endFrame) companions.add(other.operation.id);
      // A signal trail to or from a mark that moved or was dropped would point at the wrong place: it goes with the mark.
      const from = (other.operation.params as {from?: {x: number; y: number; w: number; h: number}}).from, fromSame = !!(p.rect && from) && Math.abs(p.rect!.x - from!.x) < 0.003 && Math.abs(p.rect!.y - from!.y) < 0.003 && Math.abs(p.rect!.w - from!.w) < 0.003 && Math.abs(p.rect!.h - from!.h) < 0.003;
      if (other.operation.op === 'visual.flow' && q.assetId === p.assetId && (sameArea || fromSame)) companions.add(other.operation.id);
      if (other.operation.op === 'text.lower_third' && other.startFrame >= marked.startFrame && other.startFrame <= marked.startFrame + Math.round(plan.fps * 0.8)) companions.add(other.operation.id);
    }
  }
  for (const id of companions) {const index = effects.findIndex(e => e.operation.id === id), e = effects[index]; if (index < 0) continue; visualAdjustments.push({operationId: id, action: 'DROPPED', reason: 'TARGET_CHANGED', fromEndFrame: e.endFrame, toEndFrame: e.startFrame});}
  for (const adjustment of visualAdjustments) {const index = effects.findIndex(e => e.operation.id === adjustment.operationId); if (adjustment.action === 'DROPPED') effects.splice(index, 1); else effects[index] = {...effects[index], startFrame: adjustment.toStartFrame ?? effects[index].startFrame, endFrame: adjustment.toEndFrame};}
  // The end card and the blur behind it are anchored to the final frame of the
  // video — never ending early (also after owner edits), so no unblurred still screen trails after them.
  {const lastCta = effects.filter(e => e.operation.op === 'text.cta').sort((a, b) => b.startFrame - a.startFrame)[0];
    if (lastCta) {const ctaStart = lastCta.startFrame; for (const [index, e] of effects.entries()) if ((e === lastCta || (e.operation.op === 'visual.blur' && e.endFrame > ctaStart)) && e.endFrame < cursor) effects[index] = {...e, endFrame: cursor};}}
  const camera = effects.filter(e => ['visual.fit', 'visual.reframe', 'visual.zoom', 'visual.pan', 'motion.keyframes'].includes(e.operation.op));
  for (const [index, effect] of camera.entries()) for (const other of camera.slice(index + 1)) if ((effect.operation.params as {assetId: string}).assetId === (other.operation.params as {assetId: string}).assetId && overlaps(effect, other)) fail('AMBIGUOUS_CAMERA', 'Overlapping camera operations on the same source are not supported.');
  // Step labels (text.chapter) sit in the top lane with the opening title, not in the lower text lane.
  const topLane = effects.filter(e => ['text.title', 'text.chapter'].includes(e.operation.op));
  for (const [index, effect] of topLane.entries()) for (const other of topLane.slice(index + 1)) if (overlaps(effect, other)) fail('LAYOUT_OVERFLOW', 'Only one title or step label may occupy the top lane at a time.');
  const textLane = effects.filter(e => ['text.lower_third', 'text.cta', 'text.subtitle'].includes(e.operation.op));
  for (const [index, effect] of textLane.entries()) for (const other of textLane.slice(index + 1)) if (overlaps(effect, other)) fail('LAYOUT_OVERFLOW', 'Only one text item may occupy the lower safe-area lane at a time.');
  const charts = effects.filter(e => ['chart.series', 'chart.comparison', 'layout.metric_card'].includes(e.operation.op));
  for (const [index, effect] of charts.entries()) {
    const rect = (effect.operation.params as {rect: {x: number; y: number; w: number; h: number}}).rect;
    if (rect.y + rect.h > 0.83 && textLane.some(t => overlaps(effect, t))) fail('LAYOUT_OVERFLOW', 'A factual graphic overlaps the reserved caption or lower-text lane.');
    for (const other of charts.slice(index + 1)) {const next = (other.operation.params as {rect: {x: number; y: number; w: number; h: number}}).rect; if (overlaps(effect, other) && rect.x < next.x + next.w && next.x < rect.x + rect.w && rect.y < next.y + next.h && next.y < rect.y + rect.h) fail('LAYOUT_OVERFLOW', 'Factual chart and metric panels must remain independently readable.');}
  }
  for (const clip of map) if (clip.splitPanel && clip.splitPanel.box.y + clip.splitPanel.box.h > 0.83 && textLane.some(t => overlaps({startFrame: clip.outputStartFrame, endFrame: clip.outputEndFrame}, t))) fail('LAYOUT_OVERFLOW', 'A split panel overlaps the reserved caption or lower-text lane.');
  for (const name of ['text.title', 'layout.panel', 'layout.inset']) {
    const lane = effects.filter(e => e.operation.op === name);
    for (const [index, effect] of lane.entries()) for (const other of lane.slice(index + 1)) if (overlaps(effect, other) && (!('assetId' in effect.operation.params) || ('assetId' in other.operation.params && effect.operation.params.assetId === other.operation.params.assetId))) fail('LAYOUT_OVERFLOW', 'Only one title, panel and inset per source may occupy its lane at a time.');
  }
  const annotations = effects.filter(e => ['visual.highlight', 'visual.arrow', 'visual.dim_surroundings', 'visual.callout'].includes(e.operation.op));
  for (const effect of annotations) if (annotations.filter(other => other.startFrame <= effect.startFrame && other.endFrame > effect.startFrame).length > 8) fail('RESOURCE_LIMIT', 'At most eight visual annotations can be active together.');
  // Callout labels are short on-screen notes; longer copy belongs in a lower third. Checked here so the Director can repair before a render.
  for (const effect of annotations) if (effect.operation.op === 'visual.callout') {const text = effect.text ?? ''; if ([...text].length > CALLOUT_MAX_CHARS || text.split(/\s+/).some(word => [...word].length > CALLOUT_MAX_WORD_CHARS)) fail('LAYOUT_OVERFLOW', `A callout label holds at most ${CALLOUT_MAX_CHARS} characters with words of at most ${CALLOUT_MAX_WORD_CHARS} characters; shorten it or use a lower third.`);}
  if ((context.privacyPolicies?.length ?? 0) > 32 || (context.privacyPolicies ?? []).reduce((sum, policy) => sum + policy.masks.length, 0) > 128) fail('RESOURCE_LIMIT', 'The current visual renderer supports at most thirty-two policies and one hundred twenty-eight masks.');
  if ((context.privacyPolicies ?? []).flatMap(p => p.masks).filter(m => m.mode === 'BLUR').length > 4) fail('RESOURCE_LIMIT', 'The bounded renderer supports at most four approved blur regions.');
  const privacyPolicies: TrustedPrivacyPolicy[] = [];
  for (const policy of context.privacyPolicies ?? []) {
    const source = getSource(policy.sourceId);
    if (!policy.id || !Number.isSafeInteger(policy.version) || policy.version < 1 || !policy.approvalId || policy.sourceSha256 !== source.sha256 || (policy.actorKind !== 'OWNER' && !(policy.actorKind === 'TEST' && plan.evidenceClass === 'TEST_FIXTURE')) || policy.masks.length > 64 || privacyPolicies.some(p => p.id === policy.id)) fail('STALE_APPROVAL', 'A privacy policy must be unique, source-bound and approved by the correct trusted actor.');
    const ids = new Set<string>();
    for (const mask of policy.masks) {if (!mask.id || ids.has(mask.id) || !Number.isSafeInteger(mask.startUs) || !Number.isSafeInteger(mask.endUs) || mask.startUs < 0 || mask.endUs <= mask.startUs || mask.endUs > source.durationUs) fail('INVALID_PRIVACY_MASK', 'Privacy masks need valid half-open source intervals and unique IDs.'); ids.add(mask.id); regionSchema.parse(mask.rect); validateRenderMask(mask, fail);}
    privacyPolicies.push(structuredClone(policy));
  }
  for (const op of graph.operations) if (op.op === 'privacy.mask' || op.op === 'privacy.blur' || op.op === 'privacy.track_region') {
    const policy = privacyPolicies.find(p => p.id === op.params.policyId); if (!policy) fail('STALE_APPROVAL', 'A plan cannot grant its own privacy approval.');
    if (op.op === 'privacy.blur' && !policy.masks.some(m => m.mode === 'BLUR')) fail('STALE_APPROVAL', 'Blur mode must be explicitly approved in the trusted policy.');
    if (op.op === 'privacy.track_region') {const maskId = op.params.maskId; if (!policy.masks.some(m => m.id === maskId && m.keyframes?.length)) fail('STALE_APPROVAL', 'Region tracking requires an externally reviewed complete source-time path.');}
  }
  for (const highlight of plan.highlights) if (highlight.endUs <= highlight.startUs || frames(highlight.endUs, plan.fps) > cursor) fail('INVALID_OVERLAY_RANGE', 'A highlight exceeds the compiled output timeline.');
  // Include source inputs to discarded intermediate operations too: their
  // dependency hashes must invalidate when immutable input content changes.
  const referencedAssetIds = [...new Set([...clipPool.values()].map(clip => clip.assetId))];
  const sourceHashes = Object.fromEntries(referencedAssetIds.map(id => [id, getSource(id).sha256]));
  const operationHashes: Record<string, string> = {};
  for (const op of graph.operations) operationHashes[op.id] = contentHash({registryVersion: REGISTRY_VERSION, operation: operationSchemas[op.op].parse(op), dependencyHashes: op.dependsOn.map(id => [id, operationHashes[id]]), sourceHashes, privacyPolicies, approvedTexts: [...approvedTexts], series: [...trusted.series.values()], captions: [...trusted.captions.values()]});
  const contentRegions: Record<string, {x: number; y: number; w: number; h: number}> = {};
  for (const id of usedAssetIds) {const own = plan.crop?.find(c => c.assetId === id)?.rect; if (own) {contentRegions[id] = own; continue;} const visual = visualOf(id); if (visual && (visual.content.y > 0 || visual.content.h < 1 || visual.content.x > 0 || visual.content.w < 1)) contentRegions[id] = visual.content;}
  // Owner review 18–20: screen cleanup patches (recorder strip, error banner, browser menu) of the sources this timeline uses.
  const cleanup: Record<string, CleanupPatch[]> = {};
  for (const id of usedAssetIds) {const patches = visualOf(id)?.cleanup?.patches; if (patches?.length) cleanup[id] = patches;}
  const manifest = {schemaVersion: '1.0' as const, registryVersion: REGISTRY_VERSION, semanticHash: contentHash({generatedScenes:Object.fromEntries(sources.filter(s=>s.generatedScene&&usedAssetIds.includes(s.id)).map(s=>[s.id,s.generatedScene])),plan, map, effects, transitions, privacyPolicies, audioTracks, sourceHashes, approvedTexts: [...approvedTexts], ...(Object.keys(contentRegions).length ? {contentRegions} : {})}), planHash: contentHash(plan), operationHashes, dependencyOrder: graph.operations.map(op => op.id), sourceHashes, privacyApprovalIds: privacyPolicies.map(p => p.approvalId), claimApprovalIds: [...claimApprovalIds, ...[...trusted.series.values(), ...trusted.captions.values()].map(v => v.approvalId)], clock: 'MASTER_OUTPUT_FRAMES' as const, sourceClock: 'RELATIVE_SOURCE_MICROSECONDS' as const, rounding: 'NEAREST_OUTPUT_FRAME_HALF_UP' as const, scope: 'Deterministic composition of externally approved source, privacy, structured facts and measured captions/audio. No automatic tracking, semantic verification or final release approval is implied.'};
  const sceneCaptions=map.flatMap(c=>{const s=sources.find(s=>s.id===c.assetId)?.generatedScene;return s?.plan.narration?[{sceneId:s.plan.id,text:s.plan.narration,startUs:Math.round(c.outputStartFrame/plan.fps*1e6),endUs:Math.round(c.outputEndFrame/plan.fps*1e6),timing:'SCENE_WINDOW_NOT_WORD_ALIGNED' as const}]:[];});
  return {...(sceneCaptions.length?{sceneCaptions}:{}),plan, map, effects, transitions, privacyPolicies, audioTracks, durationInFrames: cursor, durationUs: Math.round(cursor / plan.fps * 1e6), usedAssetIds, manifest, ...(Object.keys(contentRegions).length ? {contentRegions} : {}), ...(Object.keys(cleanup).length ? {cleanup} : {}), ...(visualAdjustments.length ? {visualAdjustments} : {}), ...(context.sourceAudio === 'FULL' || context.sourceAudio === 'UNDER_NARRATION' ? {sourceAudio: context.sourceAudio} : {})};
}

export function mapOutputFrame(timeline: Pick<CompiledTimeline, 'map' | 'plan' | 'durationInFrames'>, frame: number) {
  if (!Number.isInteger(frame) || frame < 0 || frame >= timeline.durationInFrames) fail('INVALID_OUTPUT_FRAME', 'Output frame is outside this timeline.');
  return outputFrameToSources(timeline.map, frame, timeline.plan.fps);
}

/** All source contributors, including both sides of a transition. Timestamps are
 * decoder requests relative to the source, not a claim about native VFR PTS. */
export function outputFrameToSources(map: TimelineClip[], frame: number, fps = 30) {
  const visible = map.filter(c => frame >= c.outputStartFrame && frame < c.outputEndFrame && (!c.visibleIntervals || c.visibleIntervals.some(r => frame >= r.startFrame && frame < r.endFrame)));
  if (!Number.isInteger(frame) || frame < 0 || !Number.isInteger(fps) || fps <= 0 || !visible.length) fail('INVALID_OUTPUT_FRAME', 'Output frame is outside this timeline.');
  return visible.map(clip => ({clipId: clip.clipId, assetId: clip.assetId, sourceSha256: clip.sourceSha256, sourceTimeUs: sourceTimeAtFrame(clip,frame,fps), kind: clip.kind, operationIds: clip.operationIds}));
}

const ANNOTATIONS = ['visual.highlight', 'visual.arrow', 'visual.dim_surroundings', 'visual.callout'];
/** Overlays point at on-screen content, so they must end when that content moves or leaves: a scroll/navigation in the
 * source (from the source's visual analysis), or a cut to non-continuous footage. Rects outside the useful content (for
 * example the OS taskbar) are dropped. Applied to every plan, whichever Director produced it; each change is recorded. */
export function stabilizeOverlays(effects: CompiledEffect[], map: TimelineClip[], visualFor: (assetId: string) => SourceVisualAnalysis | undefined, fps: number, minFrames = Math.round(fps / 2)): VisualAdjustment[] {
  const out: VisualAdjustment[] = [];
  for (const effect of effects) {
    const op = effect.operation, params = op.params as {assetId?: string; rect?: {x: number; y: number; w: number; h: number}};
    if (!ANNOTATIONS.includes(op.op) || !params.assetId || !params.rect) continue;
    const visual = visualFor(params.assetId);
    if (visual && outsideContent(params.rect, visual.content)) {out.push({operationId: op.id, action: 'DROPPED', reason: 'OUTSIDE_CONTENT', fromEndFrame: effect.endFrame, toEndFrame: effect.startFrame}); continue;}
    const startClip = map.find(c => c.assetId === params.assetId && effect.startFrame >= c.outputStartFrame && effect.startFrame < c.outputEndFrame);
    if (visual && startClip && targetIsEmpty(visual, params.rect, sourceTimeAtFrame(startClip, effect.startFrame, fps))) {out.push({operationId: op.id, action: 'DROPPED', reason: 'EMPTY_TARGET', fromEndFrame: effect.endFrame, toEndFrame: effect.startFrame}); continue;}
    let end = effect.endFrame, reason: VisualAdjustment['reason'] | null = null, previous: {clip: TimelineClip; timeUs: number} | null = null, startUs: number | null = null;
    // An exact control target stays valid while that box is on screen at the same place (typing into a
    // field or hovering does not end it); it ends when the box moves or disappears, or the page changes.
    const controls = visual?.controls, anchored = !!(controls && startClip && targetPresent(controls, params.rect, sourceTimeAtFrame(startClip, effect.startFrame, fps)));
    for (let frame = effect.startFrame; frame < effect.endFrame && reason === null; frame++) {
      const clip = map.find(c => c.assetId === params.assetId && frame >= c.outputStartFrame && frame < c.outputEndFrame && (!c.visibleIntervals || c.visibleIntervals.some(r => frame >= r.startFrame && frame < r.endFrame)));
      if (!clip) continue;
      const timeUs = sourceTimeAtFrame(clip, frame, fps);
      startUs ??= timeUs;
      if (previous && previous.clip !== clip && Math.abs(timeUs - previous.timeUs) > 1e6 / fps * Math.max(clip.rate, previous.clip.rate) * 2) {end = frame; reason = 'CUT_AWAY'; break;}
      if (anchored && previous && visual && timeUs > previous.timeUs) {
        for (let i = Math.floor(previous.timeUs / visual.sampleIntervalUs) + 1; i <= Math.floor(timeUs / visual.sampleIntervalUs); i++) if (isSceneChange(visual, i)) {end = Math.max(effect.startFrame, frame - Math.round((timeUs - (i - 0.5) * visual.sampleIntervalUs) * fps / 1e6 / clip.rate)); reason = 'TARGET_CHANGED'; break;}
        if (reason === null && Math.floor(timeUs / controls!.intervalUs) !== Math.floor(previous.timeUs / controls!.intervalUs) && !targetPresent(controls!, params.rect, timeUs)) {end = Math.max(effect.startFrame, frame - Math.round(controls!.intervalUs / 2 * fps / 1e6 / clip.rate)); reason = 'TARGET_CHANGED';}
        if (reason !== null) break;
        previous = {clip, timeUs}; continue;
      }
      if (previous && visual && timeUs > previous.timeUs) {const changeUs = firstTargetChangeUs(visual, params.rect, previous.timeUs, timeUs); if (changeUs !== null) {end = Math.max(effect.startFrame, frame - Math.round((timeUs - changeUs) * fps / 1e6 / clip.rate)); reason = 'TARGET_CHANGED'; break;}}
      if (previous && visual && startUs !== null && Math.round(timeUs / visual.sampleIntervalUs) !== Math.round(previous.timeUs / visual.sampleIntervalUs) && (targetIsEmpty(visual, params.rect, timeUs) || detailChangeFraction(visual, params.rect, startUs, timeUs) >= DETAIL_CHANGE_FRACTION)) {end = Math.max(effect.startFrame, frame - Math.round(visual.sampleIntervalUs / 2 * fps / 1e6 / clip.rate)); reason = 'TARGET_CHANGED'; break;}
      previous = {clip, timeUs};
    }
    if (reason === null) continue;
    // An outline that would last under 1.2 s (it flashed for 0.7 s on a dropdown that then closed)
    // is moved to a steady moment like one that ends at once, or left out.
    if (end - effect.startFrame < Math.max(minFrames, Math.round(1.2 * fps))) {
      // The target changes right after the effect begins. Rather than drop it, show it for at least 1.2 s where the
      // same shot holds the target unchanged: just before the change, else the next unchanged stretch after it (within about
      // two seconds of the planned moment). Never across a cut, never on an empty target.
      const wanted = Math.min(effect.endFrame - effect.startFrame, Math.max(minFrames, Math.round(1.2 * fps)));
      const clipAt = (frame: number) => map.find(c => c.assetId === params.assetId && frame >= c.outputStartFrame && frame < c.outputEndFrame);
      // One continuous shot: the same clip, or two adjacent clips that continue the same source time (a speed change, not a cut).
      const steady = (_clip: TimelineClip, a: number) => {const b = a + wanted - 1, first = clipAt(a), last = clipAt(b); if (!first || !last || (first !== last && (first.outputEndFrame !== last.outputStartFrame || first.outUs !== last.inUs))) return false; const r = params.rect!; if (effects.some(o => o !== effect && ANNOTATIONS.includes(o.operation.op) && o.startFrame <= b && a < o.endFrame && (() => {const q = (o.operation.params as {rect?: typeof r}).rect; return !!q && q.x < r.x + r.w && r.x < q.x + q.w && q.y < r.y + r.h && r.y < q.y + q.h;})())) return false; const from = sourceTimeAtFrame(first, a, fps), to = sourceTimeAtFrame(last, b, fps); return firstTargetChangeUs(visual!, params.rect!, from, to) === null && !targetIsEmpty(visual!, params.rect!, from) && detailChangeFraction(visual!, params.rect!, from, to) < DETAIL_CHANGE_FRACTION;};
      let movedTo: number | null = null;
      if (visual && startClip && reason === 'TARGET_CHANGED') {
        if (steady(startClip, end - wanted)) movedTo = end - wanted;
        else for (let a = end + 1; a <= effect.endFrame + 2 * fps && movedTo === null; a += Math.max(1, Math.round(fps / 5))) {const clip = map.find(c => c.assetId === params.assetId && a >= c.outputStartFrame && a < c.outputEndFrame); if (clip && Math.abs(sourceTimeAtFrame(clip, a, fps) - sourceTimeAtFrame(startClip, Math.min(effect.startFrame, startClip.outputEndFrame - 1), fps)) < 12e6 && steady(clip, a)) movedTo = a;}
      }
      if (movedTo !== null) {out.push({operationId: op.id, action: 'MOVED', reason: 'MOVED_TO_STEADY_TARGET', fromEndFrame: effect.endFrame, toEndFrame: movedTo + wanted, toStartFrame: movedTo}); continue;}
      out.push({operationId: op.id, action: 'DROPPED', reason: 'TOO_SHORT_AFTER_CHANGE', fromEndFrame: effect.endFrame, toEndFrame: effect.startFrame});
    }
    else out.push({operationId: op.id, action: 'SHORTENED', reason, fromEndFrame: effect.endFrame, toEndFrame: end});
  }
  return out;
}
