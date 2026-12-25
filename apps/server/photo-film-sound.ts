/**
 * The film's sound and music rules as pure functions (no store, no I/O), unit-tested in
 * tests/photo-film-round4.test.ts.
 *  - Sound effects have a WEIGHT from their length: light (< 0.6 s), medium (0.6-1.5 s) or heavy (≥ 1.5 s). The title impact
 *    and the climax hits are never light (a 0.2 s "wood hit" is not a cinematic impact).
 *  - Samples rotate within their type: never the same file twice in a row, at most two uses of one file per film.
 *  - Ticks are single short ticks only (< 0.6 s); a continuous clock-ticking file is never a tick.
 *  - The music follows the brief: the owner's own music words first; every candidate (uploads, pack, online) is scored on mood
 *    fit + listening score + title-hit fit; an upload gets a bonus, not an automatic win.
 */
export type Weight = 'light' | 'medium' | 'heavy';
export const weightOf = (seconds: number): Weight => seconds < 0.6 ? 'light' : seconds < 1.5 ? 'medium' : 'heavy';
/** A sample of one sound type that may be used at all (ticks: single short ticks only). */
export const sampleAllowed = (type: string, s: {seconds: number; title?: string}) => type !== 'tick' || (s.seconds < 0.6 && !/\b(ticking|clock tick(s|ing)?|countdown|loop)\b/i.test(s.title ?? ''));
/** The heaviest-first order of samples allowed for a hit (title / climax): heavy, then medium; light ones never. */
export const hitSamples = <T extends {seconds: number}>(list: T[]) => [...list.filter(s => weightOf(s.seconds) === 'heavy'), ...list.filter(s => weightOf(s.seconds) === 'medium')];

export interface Wish {at: number; sound: string; hit?: boolean}
/**
 * The sample each sound wish plays (index into its type's list, or -1 = left out), in time order: hits take heavy samples
 * (never light), every type rotates through its samples from a seed offset, a file never plays twice in a row (across all
 * sounds) and never more than `maxUses` times in a film. A wish with no allowed sample is left out — never a repeat.
 */
export function assignSamples<S extends {key: string; seconds: number}>(wishes: Wish[], samples: Record<string, S[]>, seed = 0, maxUses = 2): Array<{wish: Wish; sample: S | null}> {
  const uses = new Map<string, number>(), turn = new Map<string, number>(); let last: string | null = null;
  return [...wishes].sort((a, b) => a.at - b.at).map(wish => {
    const pool = wish.hit ? hitSamples(samples[wish.sound] ?? []) : samples[wish.sound] ?? [];
    if (!pool.length) return {wish, sample: null};
    const start = (turn.get(wish.sound) ?? seed) % pool.length;
    for (let k = 0; k < pool.length; k++) {
      const s = pool[(start + k) % pool.length];
      if (s.key === last || (uses.get(s.key) ?? 0) >= maxUses) continue;
      uses.set(s.key, (uses.get(s.key) ?? 0) + 1); turn.set(wish.sound, start + k + 1); last = s.key; return {wish, sample: s};
    }
    return {wish, sample: null};
  });
}

// ── Music ────────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The owner's own music words from their brief / chat / setup answers: the lines that talk about music, without what they
 * negate ("Music: real epic motivational cinematic music (no synth beeps or sirens)" → "real epic motivational cinematic music").
 */
export function ownerMusicWords(text: string | null | undefined): string {
  const lines = (text ?? '').split(/\n|(?<=[.!?])\s+/).filter(l => /\b(music|soundtrack|score|track|song)\b|موسيقى/i.test(l));
  const words = lines.join(' ').replace(/\([^)]*\)/g, ' ').replace(/\b(no|not|never|without|avoid)\b(\s+\S+){1,4}/gi, ' ')
    .replace(/[^A-Za-z\s-]/g, ' ').toLowerCase().split(/\s+/).filter(w => w.length > 2 && !STOP.has(w));
  return [...new Set(words)].slice(0, 10).join(' ');
}
const STOP = new Set(['music', 'the', 'and', 'that', 'with', 'when', 'from', 'only', 'real', 'its', 'hits', 'lands', 'exactly', 'through', 'starts', 'rises', 'then', 'track', 'song', 'soundtrack', 'score', 'use', 'this', 'should', 'for', 'title', 'steps', 'biggest', 'drop', 'build', 'test']);
/**
 * One candidate's total score: mood fit (0-1, the strongest part), the listening score of its best section, how well one of
 * its strongest hits can land on the title, and a small bonus for the owner's own upload.
 */
export function musicScore(c: {moodFit: number; listen: number; titleFit: number; upload: boolean}) {
  return Math.round((0.5 * c.moodFit + 0.3 * Math.max(-0.5, Math.min(1.2, c.listen)) + 0.15 * c.titleFit + (c.upload ? 0.08 : 0)) * 1000) / 1000;
}
/** How well a candidate's mood fits the moods the brief asks for, best first: 1 / 0.7 / 0.4, unknown mood 0.45, else 0.15. */
export function moodFit(mood: string | null, wanted: string[]) {
  if (!mood || !wanted.length) return 0.45;
  const i = wanted.indexOf(mood); return i === 0 ? 1 : i === 1 ? 0.7 : i === 2 ? 0.4 : 0.15;
}
/** The mood words of a track's own title and tags (an upload has no pack mood): the first wanted mood its words name, else null. */
export function moodOfWords(words: string, wanted: string[], table: Array<[string, RegExp]>) {
  for (const m of wanted) {const re = table.find(t => t[0] === m)?.[1]; if (re && re.test(words)) return m;}
  return null;
}
/** Title fit: 1 when one of the 5 strongest hits can land on the title inside the track, 0.6 for the 16 strongest, else 0. */
export function titleFit(hits: number[], total: number, titleSec: number | null, seconds: number) {
  if (titleSec == null) return 0.5;
  const ok = (h: number) => h - titleSec >= 0 && h - titleSec + seconds <= total + 1.5;
  return hits.slice(0, 5).some(ok) ? 1 : hits.some(ok) ? 0.6 : 0;
}
