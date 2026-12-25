/** Round 12 living widget — STATUS pill: the pill's own pixels with a pulsing live dot and a soft breathing glow. */
import React from 'react';
import {Img} from 'remotion';
import {hexA} from '../shared.js';
import {Surface, type WidgetProps} from './shared.js';

export const StatusWidget: React.FC<WidgetProps> = ({spec, w, h, x, y, cw, ch, src, f, fps, accent}) => {
  const k = 0.5 + 0.5 * Math.sin(f / fps * Math.PI * 1.6), dot = Math.min(h * 0.32, w * 0.08), colour = spec.style.line ?? accent;
  return <Surface spec={spec} w={w} h={h}>
    <Img src={src} style={{position: 'absolute', left: -x, top: -y, width: cw, height: ch, maxWidth: 'none'}}/>
    <div style={{position: 'absolute', left: -dot * 0.2, top: h / 2 - dot / 2, width: dot, height: dot, borderRadius: '50%', background: colour, opacity: 0.6 + 0.4 * k, boxShadow: `0 0 ${(dot * (1 + k)).toFixed(1)}px ${hexA(colour, 0.8)}`}}/>
    <div style={{position: 'absolute', inset: 0, boxShadow: `0 0 ${(h * 0.6 * k).toFixed(1)}px ${hexA(colour, 0.35)} inset`}}/>
  </Surface>;
};
