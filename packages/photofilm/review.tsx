/**
 * The review sheets: rendered locally from the moving review preview.
 * Each scene is a strip of frames in time order (so motion, pacing and reading time can be judged) with the camera's zoom
 * curve and the motion guard's notes; the sound is a graph — the music and effects loudness over the whole film with every
 * cut, every strong beat and every silence marked. Still frames alone cannot show pumping, drift, jumps or an off-beat cut.
 */
import React from 'react';
import {AbsoluteFill, Img} from 'remotion';

export interface ReviewSheetProps extends Record<string, unknown> {
  title: string; width: number; height: number;
  frames: Array<{url: string; label: string}>;
  strips: Array<{label: string; urls: string[]; scale: number[]; direction: string; fixes: string[]}>;
  audio: {seconds: number; envelope: number[]; cuts: number[]; beats: number[]; silences: Array<[number, number]>} | null;
}
const Curve: React.FC<{values: number[]; w: number; h: number}> = ({values, w, h}) => {
  const max = Math.max(1e-6, ...values), min = Math.min(...values, max);
  const pts = values.map((v, k) => `${(k / Math.max(1, values.length - 1) * w).toFixed(1)},${(h - (v - min) / Math.max(1e-6, max - min) * (h - 6) - 3).toFixed(1)}`).join(' ');
  return <svg width={w} height={h} style={{background: '#121826', borderRadius: 4, flex: 'none'}}><polyline points={pts} fill="none" stroke="#36e0ff" strokeWidth={2}/></svg>;
};
export const ReviewSheet: React.FC<ReviewSheetProps> = ({title, width, frames, strips, audio}) => {
  const cols = 4, cell = (width - 40) / cols, aw = width - 40, ah = 160;
  return <AbsoluteFill style={{background: '#0b0f17', color: '#e8eef8', fontFamily: 'Segoe UI, Arial, sans-serif', padding: 20}}>
    <div style={{fontSize: 22, fontWeight: 700, marginBottom: 10}}>{title}</div>
    {frames.length > 0 && <div style={{display: 'flex', flexWrap: 'wrap'}}>
      {frames.map((f, i) => <div key={i} style={{width: cell, padding: 4}}><Img src={f.url} style={{width: '100%', borderRadius: 4, display: 'block'}}/><div style={{fontSize: 13, marginTop: 2}}>{i + 1}. {f.label}</div></div>)}
    </div>}
    {strips.map((s, i) => <div key={i} style={{display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6}}>
      <div style={{width: 170, fontSize: 13, flex: 'none'}}>{s.label}<br/><span style={{color: '#8fb3ff'}}>zoom {s.direction.toLowerCase()}</span>{s.fixes.length ? <><br/><span style={{color: '#ffb86b'}}>{s.fixes.join('; ')}</span></> : null}</div>
      {s.urls.map((u, k) => <Img key={k} src={u} style={{width: Math.floor((width - 40 - 170 - 200 - 6 * 8) / Math.max(1, s.urls.length)), borderRadius: 3}}/>)}
      {s.scale.length > 1 && <Curve values={s.scale} w={200} h={70}/>}
    </div>)}
    {audio && <div style={{marginTop: 8}}>
      <div style={{fontSize: 15, marginBottom: 4}}>Sound over the film ({audio.seconds.toFixed(1)} s): loudness · <span style={{color: '#ff6b9a'}}>cuts</span> · <span style={{color: '#9cff8f'}}>strong beats</span> · <span style={{color: '#ffb86b'}}>silences</span></div>
      <svg width={aw} height={ah} style={{background: '#121826', borderRadius: 4}}>
        {audio.silences.map(([a, b], k) => <rect key={`s${k}`} x={a / audio.seconds * aw} y={0} width={Math.max(2, (b - a) / audio.seconds * aw)} height={ah} fill="#ffb86b" opacity={0.25}/>)}
        <polyline points={audio.envelope.map((v, k) => `${(k / Math.max(1, audio.envelope.length - 1) * aw).toFixed(1)},${(ah - v * (ah - 8) - 4).toFixed(1)}`).join(' ')} fill="none" stroke="#36e0ff" strokeWidth={1.5}/>
        {audio.beats.map((b, k) => <line key={`b${k}`} x1={b / audio.seconds * aw} x2={b / audio.seconds * aw} y1={ah - 18} y2={ah} stroke="#9cff8f" strokeWidth={2}/>)}
        {audio.cuts.map((c, k) => <line key={`c${k}`} x1={c / audio.seconds * aw} x2={c / audio.seconds * aw} y1={0} y2={ah} stroke="#ff6b9a" strokeWidth={1.5} strokeDasharray="4 3"/>)}
      </svg>
    </div>}
  </AbsoluteFill>;
};
