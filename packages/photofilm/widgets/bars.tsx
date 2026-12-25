/** Round 12 living widget — BARS / progress: the screen's own bar pixels grow from the base (left, or bottom for a vertical bar), ending on a beat. */
import React from 'react';
import {Img} from 'remotion';
import {clamp01, easeOutCubic} from '../rig.js';
import {Surface, type WidgetProps} from './shared.js';

export const BarsWidget: React.FC<WidgetProps> = ({spec, w, h, x, y, cw, ch, src, age, fps, W, accent, beatLen}) => {
  const g = easeOutCubic(clamp01(age / Math.max(1, beatLen))), vertical = h > w * 1.4, edge = Math.max(1.5, W * 0.0013);
  return <Surface spec={spec} w={w} h={h}>
    <div style={{position: 'absolute', inset: 0, overflow: 'hidden', clipPath: vertical ? `inset(${((1 - g) * 100).toFixed(2)}% 0 0 0)` : `inset(0 ${((1 - g) * 100).toFixed(2)}% 0 0)`}}>
      <Img src={src} style={{position: 'absolute', left: -x, top: -y, width: cw, height: ch, maxWidth: 'none'}}/>
    </div>
    {g > 0 && g < 1 && <div style={{position: 'absolute', ...(vertical ? {left: 0, right: 0, top: (1 - g) * h - edge, height: edge * 2} : {top: 0, bottom: 0, left: g * w - edge, width: edge * 2}), background: '#ffffff', boxShadow: `0 0 ${edge * 8}px ${accent}`}}/>}
  </Surface>;
};
