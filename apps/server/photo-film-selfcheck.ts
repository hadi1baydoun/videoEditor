import {resolveTune} from '../../packages/photofilm/catalog.js';
import {defaultIn, transitionFrames} from '../../packages/photofilm/transitions.js';
import {framingArea} from '../../packages/photofilm/rig-plan.js';
import {barsOf} from '../../packages/photofilm/shared.js';
import type {Rig} from '../../packages/photofilm/rig.js';
import type {Box, FilmItem, FilmProps} from '../../packages/photofilm/types.js';
import {copiedLabels, destinationOf, norm, rankNumber, readingSeconds} from '../../packages/photofilm/rules.js';
import {weightOf} from './photo-film-sound.js';
import type {FilmQuality} from './photo-film-store.js';
import type {ReviewFault} from './photo-film-review.js';

/**
 * The built-in self-check of every finished film (permanent; runs after every render and is shown under the
 * film). Each check is PASS or FAIL with a plain detail; a MAJOR failure triggers one automatic fix pass before the result is
 * reported. Checks: story order and length against the brief; forbidden techniques and a pointer drawn while forbidden;
 * captions that copy a screen label; reading time; the hero zoom against the readability rule; a losing figure in frame; the
 * NUMBER's strength; a duplicated title / call to action; a file name or address leak; music mood and title hit; sound effect
 * repetition and weight; loudness and true peak.
 */
export interface CheckItem {id: string; label: string; status: 'PASS' | 'FAIL'; severity: 'MAJOR' | 'MINOR'; detail: string}
export interface SelfCheck {at: string; items: CheckItem[]; pass: number; fail: number; fixed: string[]}
export interface SelfCheckInput {
  props: FilmProps; seconds: number;
  /** The picture order the brief states (picture numbers) and the film's picture ids in Media order. */ order: number[]; photoIds: string[];
  minSeconds: number | null; maxSeconds: number | null;
  forbidden: Set<string>; used: string[];
  /** Per picture id: its UI labels, its losing figures and the narrowest sharp framing (fraction of its width). */ pictures: Map<string, {labels: string[]; losses: Box[]; minW: number}>;
  destination: string | null; title: string | null; cta: string | null;
  music: {mood: string | null; wanted: string[]; titleHitMs: number | null; upload: boolean} | null;
  sounds: Array<{seconds: number; sound: string; source: string; key?: string; weight?: string}>;
  loudness: {integratedLufs: number | null; truePeakDbtp: number | null} | null;
  /** The brief's required items the film does not show (from the review's coverage measure). */ missing?: string[];
  /** The camera rigs of the shots: what the camera really shows is checked for losing figures (else only the planned framing). */ rigs?: Map<number, Rig>;
  /** What the rendered film measures (stillness, near-black, text size, shot length, LRA, energy rise, owner lines). */ quality?: FilmQuality | null;
}
const textOf = (it: FilmItem): string[] => [...('caption' in it && it.caption ? [it.caption] : []), ...('word' in it && it.word ? [String(it.word)] : []), ...(it.kind === 'TYPE' ? [it.lines.join(' ')] : []), ...(it.kind === 'CARD' ? [it.text, it.sub ?? '', it.disclosure ?? ''] : []), ...(it.kind === 'NUMBER' ? [it.label ?? ''] : [])].filter(Boolean);
const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const FILE = /\b[\w-]+\.(jpe?g|png|gif|webp|bmp|heic|mp4|mov|webm|mkv|pdf|txt|zip)\b/i;

export function selfCheck(x: SelfCheckInput): SelfCheck {
  const p = x.props, fps = p.fps, items: CheckItem[] = [];
  const add = (id: string, label: string, ok: boolean, severity: 'MAJOR' | 'MINOR', detail: string) => items.push({id, label, status: ok ? 'PASS' : 'FAIL', severity, detail});
  // 1. Story order: the pictures appear in the brief's order (first appearance of each picture).
  // Every scene that shows a picture counts (fly-overs, numbers, widgets, stacks, morphs) — montage punch-ins do not.
  const firsts: number[] = [], shows = (it: FilmItem): string[] => it.kind === 'SHOT' ? (it.scene === 'MONTAGE' ? [] : [it.photoId]) : it.kind === 'NUMBER' || it.kind === 'WIDGET' ? [it.photoId] : it.kind === 'STACK' ? it.layers.map(l => l.photoId) : it.kind === 'MORPH' ? [it.a.photoId, it.b.photoId] : [];
  for (const it of p.items) for (const id of shows(it)) {const n = x.photoIds.indexOf(id) + 1; if (n > 0 && !firsts.includes(n)) firsts.push(n);}
  if (x.order.length >= 2) {const seen = firsts.filter(n => x.order.includes(n)), expected = x.order.filter(n => seen.includes(n)), absent = x.order.filter(n => !firsts.includes(n)), ok = seen.join() === expected.join() && !absent.length;
    add('ORDER', 'Story order matches the brief', ok, absent.length ? 'MAJOR' : 'MINOR', ok ? `pictures in the brief's order (${seen.join(' → ')})` : `shown ${seen.join(' → ')}; the brief asks ${x.order.join(' → ')}${absent.length ? ` — picture ${absent.join(', ')} never shown` : ''}`);}
  else add('ORDER', 'Story order matches the brief', true, 'MINOR', 'the brief names no picture order');
  // 1b. The brief's required content is on screen.
  if (x.missing) add('REQUIRED', 'Everything the brief requires is shown', !x.missing.length, 'MAJOR', x.missing.length ? `not shown: ${x.missing.join('; ')}` : 'every required item is on screen');
  // 2. Length.
  const lenOk = (x.minSeconds == null || x.seconds >= x.minSeconds - 0.5) && (x.maxSeconds == null || x.seconds <= x.maxSeconds + 0.5);
  add('LENGTH', 'Length within the brief', lenOk, 'MINOR', `${x.seconds.toFixed(1)} s${x.minSeconds != null ? ` (brief ${x.minSeconds}-${x.maxSeconds} s)` : ''}`);
  // 3. Forbidden techniques / 4. a pointer while the cursor is forbidden.
  const forbiddenUsed = [...new Set([...x.used.filter(id => x.forbidden.has(id)), ...p.items.flatMap(it => [it.kind === 'SHOT' ? it.scene ?? '' : '', (it as {textStyle?: string}).textStyle ?? '', it.tin ?? '', it.kind === 'SHOT' ? it.camera ?? '' : ''].filter(id => id && x.forbidden.has(id))), ...(p.style.textStyle && x.forbidden.has(p.style.textStyle) ? [p.style.textStyle] : [])])];
  add('FORBIDDEN', 'No forbidden technique', !forbiddenUsed.length, 'MAJOR', forbiddenUsed.length ? `used although your words forbid it: ${forbiddenUsed.join(', ')}` : x.forbidden.size ? `none of ${[...x.forbidden].join(', ')} is used` : 'nothing was forbidden');
  const pointers = p.items.filter(it => it.kind === 'SHOT' && it.pointer).length, noCursor = x.forbidden.has('CURSOR') || x.forbidden.has('CURSOR_PRESS');
  add('POINTER', 'No pointer arrow while forbidden', !(noCursor && pointers), 'MAJOR', noCursor ? pointers ? `${pointers} shot(s) draw a pointer arrow` : 'no pointer arrow drawn' : pointers ? `${pointers} pointer press(es) (allowed)` : 'no pointer arrow drawn');
  // 5. Captions that only copy a screen label.
  const labels = [...x.pictures.values()].flatMap(q => q.labels), copied = copiedLabels(p.items.flatMap(textOf), labels);
  add('LABELS', 'Captions are trailer copy, not screen labels', !copied.length, 'MINOR', copied.length ? `copied labels: ${copied.map(t => `"${t}"`).join(', ')}` : 'no caption repeats a screen label');
  // 6. Reading time (on screen after the transitions and the caption fades).
  const short = readingDeficits(p).map(d => `"${d.text}" ${d.shown.toFixed(1)} s (needs ${d.need.toFixed(1)} s)`);
  add('READING', 'Every line has its reading time', !short.length, 'MAJOR', short.length ? short.slice(0, 4).join('; ') : 'every caption and type line is on screen long enough');
  // 7. The hero zoom (the hero card fills ≥ 35 % of the frame width, or the framing is at the sharpness limit).
  const wide: string[] = [], losses: string[] = [];
  p.items.forEach((it, i) => {
    if (it.kind !== 'SHOT' || it.scene === 'MONTAGE' || it.scene === 'SCROLL' || it.cutout) return;
    const pic = x.pictures.get(it.photoId), hero = it.pops.find(q => q.kind !== 'BAR');
    if (hero && pic && hero.w / it.view.w < 0.35 - 0.005 && it.view.w > pic.minW + 0.01) wide.push(`scene ${i + 1}: hero ${Math.round(hero.w / it.view.w * 100)} % of the frame (×${(1 / it.view.w).toFixed(1)})`);
    if (!x.rigs && pic?.losses.some(l => overlaps(it.view, l))) losses.push(`scene ${i + 1}`);
  });
  if (x.rigs) for (const h of lossesOnScreen(p, x.rigs, id => x.pictures.get(id)?.losses ?? [])) losses.push(`scene ${h.index + 1} (${h.count} red figure${h.count > 1 ? 's' : ''} from ${h.seconds} s)`);
  add('ZOOM', 'Hero card readable (≥ 35 % of the frame)', !wide.length, 'MINOR', wide.length ? wide.join('; ') : 'every screen shot frames its hero close');
  add('LOSSES', 'No losing figure in frame', !losses.length, 'MAJOR', losses.length ? `a losing figure is inside the framing of ${losses.join(', ')}` : 'no red / losing figure framed');
  // 8. The NUMBER's strength.
  const weak = p.items.filter(it => it.kind === 'NUMBER' && rankNumber(it.value, it.label) < 40).map(it => (it as {value: string}).value), numbers = p.items.filter(it => it.kind === 'NUMBER').map(it => (it as {value: string}).value);
  add('NUMBER', 'The big number is a real gain', !weak.length, 'MAJOR', weak.length ? `weak / count numbers: ${weak.join(', ')}` : numbers.length ? `number: ${numbers.join(', ')}` : 'no number scene');
  // 9. Title and call to action once each.
  const titles = p.items.filter(it => it.kind === 'CARD' && it.style === 'TITLE').length, ctas = p.items.filter(it => it.kind === 'CARD' && it.style === 'CTA').length;
  const echo = p.items.filter(it => it.kind === 'TYPE' && (norm(it.lines.join(' ')) === norm(x.cta) || norm(it.lines.join(' ')) === norm(x.title))).length;
  add('ENDING', 'Title and call to action appear once', titles <= 1 && ctas <= 1 && !echo, 'MINOR', `title ${titles}×, call to action ${ctas}×${echo ? `, ${echo} type line(s) repeat them` : ''}`);
  // 10. No file name or address that is not the owner's real domain.
  const leaks = p.items.flatMap(textOf).filter(t => FILE.test(t) || (destinationOf(t) !== null && destinationOf(t) !== x.destination));
  add('LEAK', 'No file name or fake address', !leaks.length, 'MAJOR', leaks.length ? `found: ${leaks.slice(0, 3).map(t => `"${t}"`).join(', ')}` : x.destination ? `only your address ${x.destination}` : 'no address shown');
  // 11. Music mood and the title hit.
  if (x.music) {
    const fit = !x.music.wanted.length || (x.music.mood ? x.music.wanted.slice(0, 2).includes(x.music.mood) : false);
    add('MUSIC_MOOD', 'Music fits the brief', fit, 'MINOR', `${x.music.mood ?? (x.music.upload ? 'your upload (no mood tag)' : 'no mood tag')}; the brief asks ${x.music.wanted.slice(0, 2).join(' / ') || 'any'}`);
    add('TITLE_HIT', 'Music hit on the title (± 250 ms)', x.music.titleHitMs != null && Math.abs(x.music.titleHitMs) <= 250, 'MINOR', x.music.titleHitMs == null ? 'no title card or no hit measured' : `${x.music.titleHitMs > 0 ? '+' : ''}${x.music.titleHitMs} ms`);
  } else add('MUSIC_MOOD', 'Music fits the brief', false, 'MINOR', 'the film has no music');
  // 12. Sound effects: no file twice in a row, ≤ 2 uses per file, no light title impact, ≤ 1 accent per 1.2 s.
  const keyOf = (s: SelfCheckInput['sounds'][number]) => s.key ?? s.source, bad: string[] = [], count = new Map<string, number>();
  x.sounds.forEach((s, i) => {count.set(keyOf(s), (count.get(keyOf(s)) ?? 0) + 1); if (i && keyOf(x.sounds[i - 1]) === keyOf(s)) bad.push(`${s.source} twice in a row at ${s.seconds} s`);});
  for (const [k, n] of count) if (n > 2) bad.push(`${k} used ${n}×`);
  const titleAt = p.items.find(it => it.kind === 'CARD' && it.style === 'TITLE'), impact = titleAt ? x.sounds.find(s => s.sound === 'IMPACT' && Math.abs(s.seconds - titleAt.from / fps) < 0.1) : undefined;
  if (impact && impact.weight === 'light') bad.push(`title impact "${impact.source}" is a short light hit`);
  const accents = x.sounds.filter(s => !['IMPACT', 'SUB_DROP', 'RISER'].includes(s.sound) || !titleAt || Math.abs(s.seconds - titleAt.from / fps) > 2.5).map(s => s.seconds).sort((a, b) => a - b);
  for (let i = 1; i < accents.length; i++) if (accents[i] - accents[i - 1] < 1.19) {bad.push(`two accents ${(accents[i] - accents[i - 1]).toFixed(2)} s apart at ${accents[i - 1]} s`); break;}
  add('SFX', 'Sound effects rotate, weigh right, never crowd', !bad.length, 'MINOR', bad.length ? bad.slice(0, 4).join('; ') : `${x.sounds.length} effects, no file twice in a row${impact ? `, title impact "${impact.source}" (${impact.weight ?? weightOf(0)})` : ''}`);
  // 13. Loudness.
  const I = x.loudness?.integratedLufs ?? null, TP = x.loudness?.truePeakDbtp ?? null;
  add('LOUDNESS', 'Loudness −14 LUFS ±1, true peak ≤ −1.5 dBTP', I != null && TP != null && Math.abs(I + 14) <= 1 && TP <= -1.5, 'MAJOR', I == null ? 'not measured (no sound)' : `${I} LUFS · ${TP} dBTP`);
  // Quality measured on the rendered file — the trailer recipe's targets.
  const q = x.quality;
  if (q) {
    const r1 = (v: number) => Math.round(v * 10) / 10, spans = (l: Array<{from: number; to: number}>) => l.slice(0, 4).map(w => `${r1(w.from)}-${r1(w.to)} s`).join(', ');
    add('OWNER_LINES', 'Your lines used word for word', !q.ownerLines.missing.length, 'MAJOR', q.ownerLines.total ? `${q.ownerLines.used} / ${q.ownerLines.total} used${q.ownerLines.missing.length ? ` — missing or reworded: ${q.ownerLines.missing.map(t => `"${t}"`).join(', ')}` : ''}` : 'the brief gives no lines of its own');
    add('STILL', 'Never still (no frozen picture outside text cards)', !q.stillWindows.length && !q.frozen.length, 'MAJOR', q.stillWindows.length || q.frozen.length ? `${q.stillSeconds} s still: ${spans(q.stillWindows.length ? q.stillWindows : q.frozen)}` : 'the picture moves in every window (0 still seconds)');
    add('DARK', 'The picture fills the frame (no near-black frames)', !q.darkWindows.length, 'MAJOR', `${Math.round(q.nearBlackAvg * 100)} % near-black on average${q.darkWindows.length ? `; over 55 % for > 1 s at ${spans(q.darkWindows)}` : ''}`);
    add('BRIGHT', 'Bright: never darker than your screenshot', !(q.dimWindows ?? []).length && !(q.heroDarker ?? []).length, 'MAJOR', `average frame luma ${q.averageLuma ?? '?'} / 255${(q.dimWindows ?? []).length ? `; under 45 for > 1 s at ${spans(q.dimWindows!)}` : ''}${(q.heroDarker ?? []).length ? `; darker than the screenshot: ${q.heroDarker!.slice(0, 3).join(', ')}` : ''}`);
    add('SHARP', 'Sharp: no crop enlarged past 1.25×', q.maxUpscale == null || q.maxUpscale <= 1.26, 'MAJOR', q.maxUpscale == null ? 'no screenshot crop measured' : `largest crop enlargement ${q.maxUpscale}×`);
    add('TEXT_SIZE', 'Hero text readable (≥ 2.2 % of the frame height)', q.smallestText == null || q.smallestText >= 0.022, 'MAJOR', q.smallestText == null ? 'no cut-out hero text measured' : `smallest hero text ${(q.smallestText * 100).toFixed(1)} % of the frame height`);
    add('PACE', 'Average shot ≤ 2.4 s', q.averageShot <= 2.4, 'MINOR', `${q.averageShot} s per scene`);
    add('DYNAMICS', 'Loudness range ≥ 5 LU (the music keeps its build)', q.lra != null && q.lra >= 5, 'MINOR', q.lra == null ? 'not measured' : `LRA ${q.lra} LU`);
    add('BUILD', 'The music rises ≥ 6 dB into the drop', q.energyRise != null && q.energyRise >= 6, 'MINOR', q.energyRise == null ? 'not measured' : `${q.energyRise >= 0 ? '+' : ''}${q.energyRise} dB from the opening to the drop`);
  }
  const fail = items.filter(q => q.status === 'FAIL').length;
  return {at: new Date().toISOString(), items, pass: items.length - fail, fail, fixed: []};
}
/**
 * What
 * the camera really shows of a shot's picture, frame by frame: the camera window is fitted into the framing area (above the
 * caption, inside the letterbox), so the screen shows MORE of the picture than the window — the caption band below, the sides,
 * and the wide start of a push. Returns the times a losing figure is on screen (at least a quarter of it, faded-in frames only).
 */
export function lossesOnScreen(p: FilmProps, rigs: Map<number, Rig>, lossesOf: (photoId: string) => Box[]): Array<{index: number; id: string | null; seconds: number; count: number}> {
  const out: Array<{index: number; id: string | null; seconds: number; count: number}> = [], W = p.width, H = p.height;
  p.items.forEach((it, i) => {
    if (it.kind !== 'SHOT' || it.scene === 'MONTAGE') return;
    const losses = lossesOf(it.photoId); if (!losses.length) return;
    // A cut-out shot shows only its crops sharp (the rest is a blurred far background) — a loss counts when a crop holds it.
    if (it.cutout) {const crops = [it.cutout.hero, ...it.cutout.sibs], hit = losses.filter(l => crops.some(c => overlaps(c, l))).length; if (hit) out.push({index: i, id: it.id ?? null, seconds: Math.round(it.from / p.fps * 10) / 10, count: hit}); return;}
    const rig = rigs.get(i); if (!rig) return;
    const tune = resolveTune(p.tune, it.tune), area = framingArea(p, it, tune), bars = barsOf(p, tune), sw = Math.max(1, area.x1 - area.x0), mx = (area.x0 + area.x1) / 2, my = (area.y0 + area.y1) / 2;
    const seen = new Set<number>(); let first = -1;
    for (let f = 0; f < it.frames; f += 2) {
      const c = rig.camera(f); if (c.opacity < 0.5) continue;
      // Plane px per screen px at this frame, a small margin for the 3D tilt.
      const k = c.win.w / sw * 1.04, x0 = (c.win.cx - mx * k) / rig.cw, x1 = (c.win.cx + (W - mx) * k) / rig.cw, y0 = (c.win.cy - (my - bars) * k) / rig.ch, y1 = (c.win.cy + (H - bars - my) * k) / rig.ch;
      losses.forEach((l, n) => {const ix = Math.max(0, Math.min(x1, l.x + l.w) - Math.max(x0, l.x)), iy = Math.max(0, Math.min(y1, l.y + l.h) - Math.max(y0, l.y)); if (ix * iy >= 0.25 * l.w * l.h) {seen.add(n); if (first < 0) first = f;}});
    }
    if (seen.size) out.push({index: i, id: it.id ?? null, seconds: Math.round((it.from + first) / p.fps * 10) / 10, count: seen.size});
  });
  return out;
}
/** Every caption / type line on screen shorter than its reading time (after the cuts and the caption fades). */
export function readingDeficits(p: FilmProps): Array<{index: number; text: string; shown: number; need: number; missing: number}> {
  const fps = p.fps, out: Array<{index: number; text: string; shown: number; need: number; missing: number}> = [];
  p.items.forEach((it, i) => {
    const text = it.kind === 'TYPE' ? it.lines.join(' ') : 'caption' in it && it.caption ? it.caption : null; if (!text) return;
    const t = resolveTune(p.tune, it.tune), next = p.items[i + 1], tin = i ? transitionFrames(defaultIn(it, p.style), fps, t.transitionScale) : 0, tout = next ? transitionFrames(defaultIn(next, p.style), fps, t.transitionScale) : 0;
    const shown = (it.frames - tin - tout - Math.round((it.kind === 'TYPE' ? 0 : t.captionIn + t.captionOut) * fps)) / fps, need = readingSeconds(text);
    if (shown + 0.05 < need) out.push({index: i, text, shown, need, missing: need - shown});
  });
  return out;
}
/** The failed checks as review faults (shown with the review's own). */
export const selfCheckFaults = (c: SelfCheck): ReviewFault[] => c.items.filter(q => q.status === 'FAIL').map(q => ({scene: null, id: null, kind: `CHECK_${q.id}`, severity: q.severity, problem: `${q.label}: ${q.detail}`, source: 'LOCAL'}));
