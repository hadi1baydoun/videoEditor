/**
 * Revisions of an existing video ("fix 0:07–0:10, remove the draft label, keep everything else the
 * same" was turned into a brand-new film — new length, colours, captions, font and script, none of the fixes in it, while
 * the chat said they were done). Universal rules, for every video and every provider:
 * - a request to fix PARTS of an existing video is a revision: never a new video, never the setup questions, never a new
 *   script or style;
 * - everything the owner did not name is LOCKED (length, scene order and timings, caption text, font, grade, music, end card);
 * - each numbered request is one checklist item mapped to a concrete change before anything renders; an item that cannot be
 *   done is said plainly and asked about, never swapped for something else;
 * - an item is reported done only when the final render carries it, and every change the owner did not ask for is listed.
 * Pure functions only (no store, no I/O): the parsing, the locked spec, the guard and the report.
 */

export interface RevisionRange {from: number; to: number}
export type ItemKind = 'RANGE' | 'REMOVE_LABEL' | 'QUALITY' | 'GLOBAL';
export interface RevisionItem {n: number; text: string; kind: ItemKind; ranges: RevisionRange[]; resolution: '2160' | '1440' | '1080' | null}
export interface RevisionRequest {isRevision: boolean; keepRest: boolean; items: RevisionItem[]; why: string}
export type ItemStatus = 'PLANNED' | 'DONE' | 'NOT_DONE';
export interface ItemResult {n: number; text: string; kind: ItemKind; ranges: RevisionRange[]; status: ItemStatus; change: string; reason: string | null}
/** What may not change: the original's length, its scenes (timing and words) and its look. */
export interface SpecScene {id: string; kind: string; from: number; to: number; words: string | null}
export interface LockedSpec {seconds: number; width: number; height: number; fps: number; scenes: SpecScene[]; title: string | null; cta: string | null; music: string | null; look: string | null}

const TIME = String.raw`(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?`;
const RANGE_RE = new RegExp(`${TIME}\\s*(?:–|—|-|to|until|till|→|->|حتى|إلى)\\s*${TIME}`, 'gi'), AT_RE = new RegExp(`(?:^|[^\\d:])${TIME}(?![\\d:])`, 'g');
const seconds = (h: string | undefined, m: string, s: string, ms: string | undefined) => (Number(h ?? 0) * 3600) + Number(m) * 60 + Number(s) + (ms ? Number(`0.${ms}`) : 0);
/** Every time range ("0:07–0:10", "1:02 to 1:05") and single moment ("at 0:12" → ±1 s) named in a text. */
export function rangesIn(text: string): RevisionRange[] {
  const out: RevisionRange[] = [], used: Array<[number, number]> = [];
  for (const m of text.matchAll(RANGE_RE)) {const a = seconds(m[1], m[2], m[3], m[4]), b = seconds(m[5], m[6], m[7], m[8]); if (b > a) out.push({from: a, to: b}); used.push([m.index!, m.index! + m[0].length]);}
  for (const m of text.matchAll(AT_RE)) {const at = m.index! + m[0].search(/\d/); if (used.some(([s, e]) => at >= s && at < e)) continue; const t = seconds(m[1], m[2], m[3], m[4]); out.push({from: Math.max(0, t - 1), to: t + 1});}
  return out.sort((x, y) => x.from - y.from);
}
const LABEL = /\b(remove|hide|delete|drop|take (out|off)|get rid of|without|no)\b[^.\n]{0,80}\b(label|watermark|badge|draft|corner (logo|text|name)|logo (in|at|from) the (top|bottom)?\s*(right|left)?\s*corner)\b|\b(draft|watermark)\b[^.\n]{0,40}\b(remove|hide|off|gone)\b|إزالة.{0,30}(العلامة|الشعار|المسودة)/i;
const QUALITY = /\b(4k|2160p?|uhd|1440p?|2k|1080p?|full hd|highest (resolution|quality)|resolution|bitrate|sharp(er|ness)?|crisp)\b|دقة|جودة/i;
/** The owner's request, split into its numbered items (or one item), each with its time ranges and kind. */
export function parseItems(message: string): RevisionItem[] {
  const lines = message.replace(/\r/g, '').split('\n'), parts: Array<{n: number; text: string}> = [];
  for (const line of lines) {
    const m = /^\s*(\d{1,2})\s*[.)\-:]\s+(.*)$/.exec(line);
    if (m) parts.push({n: Number(m[1]), text: m[2]});
    else if (parts.length && line.trim()) parts[parts.length - 1].text += `\n${line.trim()}`;
  }
  const raw = parts.length ? parts : [{n: 1, text: message.trim()}];
  return raw.map((p, i) => {
    const text = p.text.trim().slice(0, 2000), ranges = rangesIn(text), res = /\b(4k|2160p?|uhd)\b/i.test(text) ? '2160' : /\b(1440p?|2k)\b/i.test(text) ? '1440' : /\b(1080p?|full hd)\b/i.test(text) ? '1080' : QUALITY.test(text) ? '2160' : null;
    const kind: ItemKind = ranges.length ? 'RANGE' : LABEL.test(text) ? 'REMOVE_LABEL' : QUALITY.test(text) && /\b(export|render|output|quality|resolution|bitrate|4k|sharp)\b/i.test(text) ? 'QUALITY' : 'GLOBAL';
    return {n: parts.length ? p.n : i + 1, text, kind, ranges, resolution: kind === 'QUALITY' || (kind !== 'RANGE' && res) ? res : null};
  });
}
const KEEP_REST = /\bkeep (everything|all|the rest|anything) (else )?(the )?(same|as it is|unchanged|identical|exactly)\b|\bkeep everything else\b|\b(don'?t|do not|never) (change|touch) (anything|the rest|other)\b|\bonly (change|fix|edit|touch)\b|\bleave (everything|the rest) (else )?(as it is|alone|unchanged)\b|\bsame video\b|اترك (الباقي|كل شيء)|لا تغير/i;
const FIX = /\b(fix|change|adjust|correct|repair|tweak|edit|update|remove|replace|make it|re-?do|smooth(er)?)\b|أصلح|عدّل|غيّر|احذف/i;
const NEW_VIDEO = /\b(new|another|different|fresh)\s+(video|trailer|film|cut|version|one)\b|\bfrom scratch\b|\bstart over\b|\bremake (it|the (whole|entire))\b|فيديو جديد/i;
/**
 * A revision: the owner names parts of an EXISTING video to fix (time ranges, or "keep everything else") and does not ask
 * for a new one. `hasVideo` = the project has a finished video to revise; `hasDraftEdit` = it has a live edit timeline, where
 * the chat's own edit actions already change only what is asked (so that is not routed here).
 */
export function parseRevision(message: string, o: {hasVideo: boolean; hasDraftEdit: boolean}): RevisionRequest {
  const items = parseItems(message), keepRest = KEEP_REST.test(message), ranged = items.some(i => i.ranges.length), fixing = FIX.test(message);
  if (!o.hasVideo) return {isRevision: false, keepRest, items, why: 'no finished video in this project'};
  if (o.hasDraftEdit) return {isRevision: false, keepRest, items, why: 'the project has a live edit: the chat edits it directly'};
  if (NEW_VIDEO.test(message) && !keepRest) return {isRevision: false, keepRest, items, why: 'the owner asked for a new video'};
  const isRevision = keepRest ? fixing || ranged || items.some(i => i.kind !== 'GLOBAL') : ranged && fixing;
  return {isRevision, keepRest, items, why: isRevision ? keepRest ? 'fix named parts, keep everything else' : 'fixes at named times' : 'no named part to fix'};
}

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const rangeText = (r: RevisionRange) => `${fmt(r.from)}–${fmt(r.to)}`;
const overlaps = (a: RevisionRange, b: RevisionRange) => a.from < b.to && b.from < a.to;
/** The scenes of a spec that a set of ranges touch (any overlap). */
export const scenesIn = (spec: LockedSpec, ranges: RevisionRange[]) => spec.scenes.filter(s => ranges.some(r => overlaps({from: s.from, to: s.to}, r)));

/**
 * The cheap automatic guard (metadata only, no AI): what differs between the locked original and the new version OUTSIDE the
 * ranges the owner named — the length, the scenes there (by id: timing within one frame, words) and the title, call to
 * action, music and look. An empty list means nothing changed that the owner did not ask for.
 */
export function unrequestedChanges(before: LockedSpec, after: LockedSpec, allowed: RevisionRange[], allow: {title?: boolean; cta?: boolean; music?: boolean; look?: boolean; size?: boolean} = {}): string[] {
  const out: string[] = [], frame = 1 / Math.max(1, before.fps) + 0.02;
  if (Math.abs(before.seconds - after.seconds) > Math.max(frame, 0.1)) out.push(`length ${before.seconds.toFixed(1)} s → ${after.seconds.toFixed(1)} s`);
  if (!allow.size && (before.width !== after.width || before.height !== after.height)) out.push(`size ${before.width}×${before.height} → ${after.width}×${after.height}`);
  const free = (s: SpecScene) => allowed.some(r => overlaps({from: s.from, to: s.to}, r)), next = new Map(after.scenes.map(s => [s.id, s]));
  for (const s of before.scenes) {
    if (free(s)) continue;
    const n = next.get(s.id), at = rangeText({from: s.from, to: s.to});
    if (!n) {out.push(`${at}: ${s.kind.toLowerCase()} scene removed`); continue;}
    if (Math.abs(n.from - s.from) > frame || Math.abs(n.to - s.to) > frame) out.push(`${at}: ${s.kind.toLowerCase()} scene moved to ${rangeText(n)}`);
    if ((n.words ?? '') !== (s.words ?? '')) out.push(`${at}: words "${s.words ?? ''}" → "${n.words ?? ''}"`);
  }
  if (!allow.title && (before.title ?? '') !== (after.title ?? '')) out.push(`title "${before.title ?? ''}" → "${after.title ?? ''}"`);
  if (!allow.cta && (before.cta ?? '') !== (after.cta ?? '')) out.push(`call to action "${before.cta ?? ''}" → "${after.cta ?? ''}"`);
  if (!allow.music && (before.music ?? '') !== (after.music ?? '')) out.push('music track changed');
  if (!allow.look && (before.look ?? '') !== (after.look ?? '')) out.push(`look ${before.look ?? '—'} → ${after.look ?? '—'}`);
  return out;
}
/** Which parts of the locked whole an item list explicitly frees (the owner asked to change the title, the music…). */
export const allowsOf = (items: RevisionItem[]) => {const t = items.map(i => i.text).join('\n').toLowerCase();
  return {title: /\btitle\b/.test(t), cta: /\b(cta|call to action|end card|ending card)\b/.test(t), music: /\b(music|track|song|soundtrack)\b/.test(t), look: /\b(colou?r|grade|look|brighter|darker)\b/.test(t), size: items.some(i => i.resolution)};};

/** The plain-words checklist the chat and the version card show (no claims beyond each item's status). */
export function checklistText(results: ItemResult[], unrequested: string[] | null): string {
  const mark = (s: ItemStatus) => s === 'DONE' ? 'Done' : s === 'NOT_DONE' ? 'Not done' : 'Planned';
  const lines = results.map(r => `${r.n}. ${mark(r.status)}: ${r.change}${r.reason ? ` (${r.reason})` : ''}`);
  if (unrequested) lines.push(unrequested.length ? `Changed without being asked: ${unrequested.join('; ')}.` : 'Nothing else changed.');
  return lines.join('\n');
}
