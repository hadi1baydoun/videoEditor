/** Round 12 living widget — BUTTON: the button's own pixels pressed (anticipation, press, release) with one ripple from the press point. */
import React from 'react';
import {Img} from 'remotion';
import {clamp01, easeOutCubic, lerp} from '../rig.js';
import {hexA} from '../shared.js';
import {Surface, type WidgetProps} from './shared.js';

export const ButtonWidget: React.FC<WidgetProps> = ({spec, w, h, x, y, cw, ch, src, age, fps, accent}) => {
  const t = age / fps, press = t < 0.25 ? 1 : t < 0.37 ? lerp((t - 0.25) / 0.12, 1, 0.94) : t < 0.55 ? lerp((t - 0.37) / 0.18, 0.94, 1.02) : t < 0.7 ? lerp((t - 0.55) / 0.15, 1.02, 1) : 1;
  const r = easeOutCubic(clamp01((t - 0.37) / 0.6)), rr = Math.max(w, h) * 0.9 * r;
  return <div style={{position: 'absolute', inset: 0, transform: `scale(${press.toFixed(4)})`}}>
    <Surface spec={spec} w={w} h={h}>
      <Img src={src} style={{position: 'absolute', left: -x, top: -y, width: cw, height: ch, maxWidth: 'none'}}/>
      {r > 0 && r < 1 && <div style={{position: 'absolute', left: w * 0.55 - rr, top: h * 0.55 - rr, width: rr * 2, height: rr * 2, borderRadius: '50%', background: `radial-gradient(circle, ${hexA(accent, 0.35 * (1 - r))} 0%, transparent 70%)`}}/>}
    </Surface>
  </div>;
};
