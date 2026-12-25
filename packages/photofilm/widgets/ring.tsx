/** Round 12 living widget — RING / GAUGE: a conic sweep from 0 to the verified value (a full sweep when it is not a 0-100 share), the value counting in the centre. */
import React from 'react';
import {clamp01, easeOutCubic} from '../rig.js';
import {hexA} from '../shared.js';
import {CountingValue, Label, Surface, finalText, type WidgetProps} from './shared.js';

export const RingWidget: React.FC<WidgetProps> = ({spec, w, h, age, fps, accent, countFrom, countSeconds, beatLen}) => {
  const st = spec.style, cx = w / 2, cy = h / 2, r = Math.min(w, h) * 0.4, sw = Math.max(3, r * 0.12), len = 2 * Math.PI * r;
  const share = spec.percent != null && spec.percent > 0 && spec.percent <= 100 ? spec.percent / 100 : 1, sweep = easeOutCubic(clamp01(age / Math.max(1, beatLen))) * share;
  const chars = Math.max(2, finalText(spec.value ?? '').length), size = Math.min(r * 0.62, (r * 1.5) / (chars * 0.6));
  return <Surface spec={spec} w={w} h={h}>
    <svg width={w} height={h} style={{position: 'absolute', inset: 0}}>
      <circle cx={cx} cy={cy} r={r} fill="none" stroke={hexA(st.sub ?? st.fg, 0.18)} strokeWidth={sw}/>
      <circle cx={cx} cy={cy} r={r} fill="none" stroke={accent} strokeWidth={sw} strokeLinecap="round" strokeDasharray={`${(len * sweep).toFixed(1)} ${len.toFixed(1)}`} transform={`rotate(-90 ${cx} ${cy})`} style={{filter: `drop-shadow(0 0 ${sw}px ${hexA(accent, 0.7)})`}}/>
    </svg>
    <div style={{position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: size * 0.15}}>
      {spec.value && <CountingValue value={spec.value} size={size} color={st.fg} accent={accent} age={age} fps={fps} from={countFrom} seconds={countSeconds}/>}
    </div>
    <Label text={spec.label} size={Math.min(size * 0.32, h * 0.08)} color={st.sub ?? st.fg} age={age} fps={fps} style={{left: 0, right: 0, top: cy + size * 0.6, textAlign: 'center'}}/>
  </Surface>;
};
