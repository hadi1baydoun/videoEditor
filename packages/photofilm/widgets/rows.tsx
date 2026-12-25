/** Round 12 living widget — TABLE / LIST rows: the screen's own rows slide in one by one (clip + a small rise, staggered) on the element's surface. */
import React from 'react';
import {Img} from 'remotion';
import {clamp01, easeOutCubic} from '../rig.js';
import {Surface, type WidgetProps} from './shared.js';

export const RowsWidget: React.FC<WidgetProps> = ({spec, w, h, x, y, cw, ch, src, age, fps, W}) => {
  const rows = spec.rows?.length ? spec.rows : [[0, 1] as [number, number]], gap = Math.round(Math.min(0.08, Math.max(0.045, 0.7 / rows.length)) * fps), each = Math.round(0.32 * fps);
  const rise = Math.min(12, Math.max(6, h * 0.025)) * W / 1920, slide = w * 0.04;
  return <Surface spec={spec} w={w} h={h}>
    {rows.map(([t, b], i) => {const e = easeOutCubic(clamp01((age - i * gap) / each)); if (e <= 0) return null; const top = t * h, hh = Math.max(1, (b - t) * h);
      return <div key={i} style={{position: 'absolute', left: 0, top, width: w, height: hh, overflow: 'hidden', opacity: e}}>
        <Img src={src} style={{position: 'absolute', left: -x + (1 - e) * slide, top: -y - top + (1 - e) * rise, width: cw, height: ch, maxWidth: 'none'}}/>
      </div>;})}
  </Surface>;
};
