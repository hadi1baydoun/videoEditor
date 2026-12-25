/**
 * Round 12 living widget — LINE / AREA chart: the REAL traced chart shape (chartPath points) drawn left to right with a glowing
 * comet head, the area fill following, and the end value (when verified) counting at the line's end.
 */
import React from 'react';
import {chartHeadAt, clamp01} from '../rig.js';
import {hexA, mixHex} from '../shared.js';
import {CountingValue, Surface, type WidgetProps} from './shared.js';

export const LineWidget: React.FC<WidgetProps> = ({spec, w, h, age, fps, W, accent, countFrom, countSeconds}) => {
  const path = spec.path ?? []; if (path.length < 4) return null;
  const st = spec.style, q = clamp01(age / Math.max(1, 1.4 * fps)), head = chartHeadAt(path, q) ?? {x: path[0], y: path[1], index: 0, done: false};
  const pts: Array<[number, number]> = []; for (let k = 0; k + 1 < path.length; k += 2) pts.push([path[k] * w, path[k + 1] * h]);
  const upto = [...pts.slice(0, head.index + 1), [head.x * w, head.y * h] as [number, number]], edge = Math.max(1.5, W * 0.0014), line = st.line ?? accent;
  const d = `M ${upto.map(p => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' L ')}`, bottom = h * 0.97, id = `lw-${Math.round(w)}-${Math.round(h)}-${Math.round(pts[0][1])}`;
  const area = spec.type === 'AREA' || spec.area ? `M ${upto[0][0].toFixed(1)} ${bottom} L ${upto.map(p => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' L ')} L ${upto[upto.length - 1][0].toFixed(1)} ${bottom} Z` : null;
  const hx = head.x * w, hy = head.y * h, comet = mixHex(line, '#ffffff', 0.35), end = pts[pts.length - 1];
  return <Surface spec={spec} w={w} h={h}>
    <svg width={w} height={h} style={{position: 'absolute', inset: 0, overflow: 'visible'}}>
      <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={line} stopOpacity={0.32}/><stop offset="100%" stopColor={line} stopOpacity={0}/></linearGradient></defs>
      {area && <path d={area} fill={`url(#${id})`}/>}
      <path d={d} fill="none" stroke={line} strokeWidth={edge * 2.2} strokeLinecap="round" strokeLinejoin="round" style={{filter: `drop-shadow(0 0 ${edge * 3}px ${hexA(line, 0.8)})`}}/>
      {!head.done && <><circle cx={hx} cy={hy} r={edge * 10} fill={line} opacity={0.22}/><circle cx={hx} cy={hy} r={edge * 4.5} fill={comet} opacity={0.6}/><circle cx={hx} cy={hy} r={edge * 2.2} fill="#ffffff" style={{filter: `drop-shadow(0 0 ${edge * 6}px ${line})`}}/></>}
    </svg>
    {spec.value && head.done && <div style={{position: 'absolute', right: Math.max(4, w - end[0] - 4), top: Math.max(2, end[1] - h * 0.16)}}>
      <CountingValue value={spec.value} size={Math.min(h * 0.12, w * 0.06)} color={st.fg} accent={accent} age={age - 1.4 * fps} fps={fps} from={countFrom} seconds={Math.min(0.8, countSeconds)}/></div>}
  </Surface>;
};
