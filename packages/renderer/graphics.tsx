import React from 'react';
import {useCurrentFrame} from 'remotion';
import type {CompiledEffect} from '../timeline/types.js';
import {MeasuredText} from './layers.js';

const palette = ['#34dbc0', '#f4b552', '#58a8ff', '#e6a4ff'];
const easeOut = (p: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, p)), 3);
/** Rolling counter: every number of an approved claim counts up to its exact value in its own format;
 * from the end of the roll the text is the approved text, character for character. */
export function rollingText(text: string, p: number) {
  if (p >= 1) return text;
  return text.replace(/\d[\d,]*(?:\.\d+)?/g, token => {const value = Number(token.replace(/,/g, '')), decimals = token.includes('.') ? token.split('.')[1].length : 0; if (!Number.isFinite(value)) return token; const now = (value * easeOut(p)).toFixed(decimals); return token.includes(',') ? now.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : now;});
}
export const GraphicLayer: React.FC<{effect: CompiledEffect; width: number; height: number; animate?: boolean}> = ({effect, width, height, animate = false}) => {
  const operation = effect.operation, local = useCurrentFrame() - effect.startFrame, fps = 30;
  // KPI numbers roll up, a line draws itself with a glowing leading node, bars
  // and points come in one after another. Off = the finished graphic from the first frame.
  const roll = animate ? Math.min(1, local / (fps * 0.9)) : 1, draw = animate ? easeOut(local / (fps * 1.2)) : 1;
  if (!['chart.series', 'chart.comparison', 'chart.annotation', 'layout.metric_card'].includes(operation.op) || !('rect' in operation.params)) return null;
  const r = operation.params.rect, w = r.w * width, h = r.h * height;
  const style: React.CSSProperties = {position: 'absolute', left: r.x * width, top: r.y * height, width: w, height: h, background: '#13283c', border: '1px solid #52718a', boxSizing: 'border-box', color: '#eef3f8', overflow: 'hidden'};
  if (operation.op === 'chart.annotation' || operation.op === 'layout.metric_card') return <div style={style}>
    <MeasuredText text={operation.op === 'layout.metric_card' ? rollingText(effect.text ?? '', roll) : effect.text ?? ''} style={{position: 'absolute', left: 18, right: 18, top: 14, height: h * 0.54, fontSize: operation.op === 'layout.metric_card' ? 30 : 22, fontWeight: 600, lineHeight: 1.14, fontVariantNumeric: 'tabular-nums'}} />
    <MeasuredText text={`${effect.claimContext?.unit ?? ''} · ${effect.claimContext?.scope ?? ''}`} style={{position: 'absolute', left: 18, right: 18, bottom: 12, height: h * 0.3, fontSize: 16, lineHeight: 1.15, color: '#c1d0dc'}} />
  </div>;
  const series = effect.series ?? []; if (!series.length) return null;
  const values = series.flatMap(s => s.points.map(p => Number(p.value))), minimum = Math.min(0, ...values), maximum = Math.max(0, ...values), range = maximum - minimum || 1;
  const left = 66, top = 75, plotWidth = Math.max(100, w - 90), plotHeight = Math.max(80, h - 165), points = series[0].points;
  const x = (index: number) => left + plotWidth * (index + 0.5) / points.length;
  const y = (value: number) => top + plotHeight * (1 - (value - minimum) / range);
  const bar = operation.op === 'chart.series' && operation.params.style === 'bar';
  return <div style={style}>
    <MeasuredText text={series.map(s => s.label).join(' / ')} style={{position: 'absolute', left: 16, right: 16, top: 10, height: 26, fontSize: 21, fontWeight: 600, lineHeight: 1.1}} />
    <MeasuredText text={`${series[0].unit} · ${series[0].scope}`} style={{position: 'absolute', left: 16, right: 16, top: 39, height: 30, fontSize: 15, lineHeight: 1.1}} />
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{position: 'absolute', inset: 0}}>
      <path d={`M${left} ${top}V${top + plotHeight}H${left + plotWidth} M${left} ${y(0)}H${left + plotWidth}`} fill="none" stroke="#7e97aa" strokeWidth={1} />
      <text x={left - 8} y={top + 7} textAnchor="end" fill="#c1d0dc" fontSize={12}>{maximum}</text><text x={left - 8} y={top + plotHeight} textAnchor="end" fill="#c1d0dc" fontSize={12}>{minimum}</text>
      {series.map((s, seriesIndex) => <g key={s.id}>
        {!bar && <path d={s.points.map((point, index) => `${index ? 'L' : 'M'}${x(index)} ${y(Number(point.value))}`).join(' ')} fill="none" stroke={palette[seriesIndex]} strokeWidth={3} pathLength={1} strokeDasharray="1 1" strokeDashoffset={1 - draw} />}
        {s.points.map((point, index) => {const shown = Math.max(0, Math.min(1, (draw * s.points.length - index) * 1.5)); if (shown <= 0) return null; const grow = easeOut(shown), value = y(Number(point.value)); return bar ? <rect key={index} x={x(index) - plotWidth / points.length * 0.3} y={Math.min(y(0), y(0) + (value - y(0)) * grow)} width={plotWidth / points.length * 0.6} height={Math.max(1, Math.abs(value - y(0)) * grow)} fill={palette[seriesIndex]} /> : <circle key={index} cx={x(index)} cy={value} r={4 * grow} fill={palette[seriesIndex]} />;})}
        {!bar && draw < 1 && (() => {const at = draw * (s.points.length - 1), i = Math.min(s.points.length - 2, Math.floor(at)), f = at - i, a = s.points[Math.max(0, i)], b = s.points[Math.min(s.points.length - 1, i + 1)]; if (!a || !b) return null; const cx = x(Math.max(0, i)) + (x(Math.min(s.points.length - 1, i + 1)) - x(Math.max(0, i))) * f, cy = y(Number(a.value)) + (y(Number(b.value)) - y(Number(a.value))) * f; return <circle cx={cx} cy={cy} r={6} fill="#ffffff" stroke={palette[seriesIndex]} strokeWidth={3} style={{filter: `drop-shadow(0 0 8px ${palette[seriesIndex]})`}} />;})()}
      </g>)}
    </svg>
    {points.map((point, index) => <MeasuredText key={index} text={point.label} style={{position: 'absolute', left: left + plotWidth * index / points.length, top: top + plotHeight + 8, width: plotWidth / points.length, height: 32, padding: '0 3px', fontSize: 12, lineHeight: 1.1, textAlign: 'center'}} />)}
    {series.map((s, index) => <div key={s.id} style={{position: 'absolute', left: 16 + (w - 32) * index / series.length, width: (w - 32) / series.length, bottom: 26, height: 18}}><span style={{position: 'absolute', left: 0, top: 4, width: 10, height: 10, background: palette[index]}} /><MeasuredText text={s.label} style={{position: 'absolute', left: 15, right: 6, top: 0, height: 18, fontSize: 12, lineHeight: 1.1}} /></div>)}
    <MeasuredText text={`Source: ${[...new Set(series.map(s => s.sourceLabel))].join(' / ')}`} style={{position: 'absolute', left: 16, right: 16, bottom: 6, height: 18, fontSize: 12, lineHeight: 1.1, color: '#c1d0dc'}} />
  </div>;
};
