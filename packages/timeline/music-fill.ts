import {createHash} from 'node:crypto';

/**
 * Music that lasts: a track shorter than the part of the video it plays under is repeated —
 * each copy crossfades into the next — instead of stopping and leaving the rest of the video silent; and the music under
 * the end of the video fades out over its last three seconds.
 */
export const MUSIC_LOOP_CROSSFADE_US = 1_200_000, MUSIC_END_FADE_US = 3_000_000, MAX_MUSIC_CUES = 12;
interface Cue {id: string; musicCandidateId: string; outputStartUs: number; outputEndUs: number; sourceOffsetUs: number; fadeInUs: number; fadeOutUs: number}

const derivedId = (id: string, copy: number) => {const h = createHash('sha256').update(`${id}:loop:${copy}`).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89ab'[parseInt(h[16], 16) % 4]}${h.slice(17, 20)}-${h.slice(20, 32)}`;};

/** One cue as consecutive copies of its track that cover the cue's whole time; a cue that fits its track is returned as is. */
export function loopMusicCue<T extends Cue>(cue: T, trackUs: number): T[] {
  const length = cue.outputEndUs - cue.outputStartUs;
  if (!(trackUs > 2 * MUSIC_LOOP_CROSSFADE_US) || length <= trackUs - cue.sourceOffsetUs) return [cue];
  const out: T[] = []; let start = cue.outputStartUs, offset = cue.sourceOffsetUs;
  // A cue that starts near the end of its track begins again from the top rather than with a sliver.
  if (trackUs - offset < 2 * MUSIC_LOOP_CROSSFADE_US) offset = 0;
  while (out.length < MAX_MUSIC_CUES) {
    const end = Math.min(cue.outputEndUs, start + (trackUs - offset)), last = end >= cue.outputEndUs, k = out.length;
    out.push({...cue, id: k ? derivedId(cue.id, k) : cue.id, outputStartUs: start, outputEndUs: end, sourceOffsetUs: offset,
      fadeInUs: k ? MUSIC_LOOP_CROSSFADE_US : cue.fadeInUs, fadeOutUs: last ? cue.fadeOutUs : MUSIC_LOOP_CROSSFADE_US});
    if (last) break;
    start = end - MUSIC_LOOP_CROSSFADE_US; offset = 0;
  }
  return out;
}

/** Loops every cue that outlasts its track, then fades the music that reaches the end of the video over its last 3 s. */
export function finishMusicCues<T extends Cue>(cues: T[], trackUs: (id: string) => number | undefined, endUs: number): T[] {
  const looped = cues.flatMap(c => {const t = trackUs(c.musicCandidateId); return t ? loopMusicCue(c, t) : [c];}).sort((a, b) => a.outputStartUs - b.outputStartUs).slice(0, MAX_MUSIC_CUES);
  return looped.map(c => {
    if (c.outputEndUs < endUs - 100_000) return c;
    const length = c.outputEndUs - c.outputStartUs, fadeOutUs = Math.max(c.fadeOutUs, Math.min(MUSIC_END_FADE_US, length - c.fadeInUs));
    return {...c, fadeOutUs: Math.max(0, Math.min(5_000_000, fadeOutUs))};
  });
}
