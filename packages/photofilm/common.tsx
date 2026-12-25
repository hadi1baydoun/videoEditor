/** Pieces shared by the shot renderer and the other scene kinds. */
import React from 'react';
import {AbsoluteFill, Loop, OffthreadVideo} from 'remotion';
import type {Tune} from './catalog.js';
import {hexA, urlOf} from './shared.js';
import type {FilmProps} from './types.js';

/** Imported AI footage behind or around a real screen (§17): looped, slowed and brand-graded; never the product itself. */
export const FootageLayer: React.FC<{p: FilmProps; id: string; tune: Tune; accent: string}> = ({p, id, tune, accent}) => {
  const url = urlOf(p, id), info = (p.footage as Record<string, {seconds: number}> | undefined)?.[id];
  if (!url) return null;
  const speed = tune.footageSpeed, loop = Math.max(1, Math.floor((info?.seconds ?? 6) * p.fps / speed) - 2);
  return <AbsoluteFill style={{opacity: tune.footageBlend}}>
    <Loop durationInFrames={loop}><OffthreadVideo src={url} muted playbackRate={speed} style={{width: '100%', height: '100%', objectFit: 'cover', filter: `saturate(${1 - 0.5 * tune.footageGrade}) brightness(0.8)`}}/></Loop>
    <AbsoluteFill style={{background: hexA(accent, 0.18 * tune.footageGrade), mixBlendMode: 'color'}}/>
  </AbsoluteFill>;
};

