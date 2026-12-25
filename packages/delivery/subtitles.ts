import {validateCaptionTrack, type CaptionTrack} from '../audio/captions.js';
import {TimelineError} from '../timeline/compile.js';
import type {CompiledTimeline} from '../timeline/types.js';

const timestamp = (timeUs: number, separator: ',' | '.') => {
  const ms = Math.round(timeUs / 1000);
  return `${String(Math.floor(ms / 3_600_000)).padStart(2, '0')}:${String(Math.floor(ms / 60_000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}${separator}${String(ms % 1000).padStart(3, '0')}`;
};
/** Only compiled, externally approved measured captions reach sidecars. Cue
 * timing remains audio-relative; the realized video-frame offset is added here. */
export function subtitleSidecars(compiled: CompiledTimeline, resolvedTranslations: Array<{startUs: number; track: CaptionTrack}> = []) {
  const languages = new Map<string, Array<{startUs: number; endUs: number; lines: string[]; direction: 'ltr' | 'rtl'}>>();
  const provenance: Array<{trackId: string; language: string; approvalId: string; audioSha256: string; requestedStartUs: number; realizedStartFrame: number; realizedStartUs: number; cueIds: string[]}> = [];
  const rendered = compiled.effects.filter(e => e.operation.op === 'text.subtitle' && e.caption);
  const baseTracks = rendered.map(effect => ({caption: effect.caption!, startFrame: effect.startFrame, requestedStartUs: (effect.operation.params as {startUs: number}).startUs}));
  const tracks = [...baseTracks], coverage = new Map<string, Set<number>>();
  for (const resolved of resolvedTranslations) {
    if (!resolved.track.translation) continue; // Base tracks are already compiled above.
    const baseIndex = baseTracks.findIndex(t => t.caption.track.id === resolved.track.translation!.sourceTrackId && t.requestedStartUs === resolved.startUs), base = baseTracks[baseIndex];
    if (!base || !resolved.track.translation.approvalId || resolved.track.audioSha256 !== base.caption.audioSha256 || resolved.track.cues.length !== base.caption.track.cues.length || resolved.track.cues.some((cue, i) => cue.groupId !== base.caption.track.cues[i].groupId || cue.startUs !== base.caption.track.cues[i].startUs || cue.endUs !== base.caption.track.cues[i].endUs)) throw new TimelineError('INVALID_CAPTION_ALIGNMENT', 'Translated sidecars require an approved matching measured source track and unchanged cue groups.');
    if (!/^en(?:-|$)/i.test(base.caption.track.language) || base.caption.track.translation) throw new TimelineError('INVALID_CAPTION_ALIGNMENT', 'Translated delivery captions must refer directly to an approved measured English source segment.');
    const languageCoverage = coverage.get(resolved.track.language) ?? new Set<number>();
    if (languageCoverage.has(baseIndex)) throw new TimelineError('DUPLICATE_CAPTION_TRANSLATION', 'A translated language contains more than one approved track for the same output segment.');
    languageCoverage.add(baseIndex); coverage.set(resolved.track.language, languageCoverage);
    tracks.push({caption: {...base.caption, id: resolved.track.id, approvalId: resolved.track.translation.approvalId, track: resolved.track}, startFrame: base.startFrame, requestedStartUs: resolved.startUs});
  }
  const englishSegments = baseTracks.map((item, index) => /^en(?:-|$)/i.test(item.caption.track.language) && !item.caption.track.translation ? index : -1).filter(index => index >= 0);
  for (const [language, included] of coverage) if (included.size !== englishSegments.length || englishSegments.some(index => !included.has(index))) throw new TimelineError('INCOMPLETE_CAPTION_TRANSLATION', `The ${language} translation covers ${included.size} of ${englishSegments.length} approved English output segments. Complete and approve every segment before exporting this language.`);
  for (const item of tracks) {
    const caption = item.caption, track = caption.track;
    validateCaptionTrack(track);
    const offset = item.startFrame * 1e6 / compiled.plan.fps;
    const cues = languages.get(track.language) ?? [];
    for (const cue of track.cues) {
      const startUs = offset + cue.startUs, endUs = offset + cue.endUs;
      if (endUs > compiled.durationUs + 1 || Math.round(endUs / 1000) <= Math.round(startUs / 1000)) throw new TimelineError('INVALID_CAPTION_ALIGNMENT', 'A sidecar cue exceeds the output or collapses at millisecond precision.');
      cues.push({startUs, endUs, lines: cue.lines, direction: track.direction});
    }
    languages.set(track.language, cues);
    provenance.push({trackId: caption.id, language: track.language, approvalId: caption.approvalId, audioSha256: caption.audioSha256, requestedStartUs: item.requestedStartUs, realizedStartFrame: item.startFrame, realizedStartUs: offset, cueIds: track.cues.map(c => c.id)});
  }
  for(const caption of compiled.sceneCaptions??[]){const cues=languages.get('en')??[];if(!cues.some(c=>c.startUs<caption.endUs&&caption.startUs<c.endUs))cues.push({startUs:caption.startUs,endUs:caption.endUs,lines:[caption.text],direction:'ltr'});languages.set('en',cues);}
  const files: Array<{path: string; bytes: Buffer; mime: string}> = [];
  for (const [language, cues] of languages) {
    if (!/^[a-z]{2}(?:-[A-Za-z]{2,8})?$/.test(language)) throw new TimelineError('INVALID_CAPTION_LANGUAGE', 'The caption language cannot form a safe sidecar filename.');
    cues.sort((a, b) => a.startUs - b.startUs);
    for (let i = 1; i < cues.length; i++) if (cues[i].startUs < cues[i - 1].endUs) throw new TimelineError('INVALID_CAPTION_ALIGNMENT', 'Measured sidecar cues overlap.');
    const text = (cue: typeof cues[number]) => cue.lines.map(line => `${cue.direction === 'rtl' ? '\u200f' : ''}${line.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')}`).join('\n');
    const srt = cues.map((c, i) => `${i + 1}\n${timestamp(c.startUs, ',')} --> ${timestamp(c.endUs, ',')}\n${text(c)}\n`).join('\n');
    const vtt = `WEBVTT\n\n${cues.map((c, i) => `${i + 1}\n${timestamp(c.startUs, '.')} --> ${timestamp(c.endUs, '.')} align:${c.direction === 'rtl' ? 'end' : 'center'}\n${text(c)}\n`).join('\n')}`;
    files.push({path: `subtitles/${language}.srt`, bytes: Buffer.from(srt, 'utf8'), mime: 'application/x-subrip'}, {path: `subtitles/${language}.vtt`, bytes: Buffer.from(vtt, 'utf8'), mime: 'text/vtt'});
  }
  return {files, provenance, sceneCaptionTiming:compiled.sceneCaptions??[], languages: [...languages.keys()]};
}
