/** Round 12 living widget — NUMBER / KPI: the card's surface, its label, the verified value counting up with a digit roll and a landing glow. */
import React from 'react';
import {CountingValue, Label, Surface, finalText, type WidgetProps} from './shared.js';

export const NumberWidget: React.FC<WidgetProps> = ({spec, w, h, age, fps, accent, countFrom, countSeconds}) => {
  const st = spec.style, vb = st.valueBox ?? {x: 0.08, y: 0.42, w: 0.84, h: 0.34}, chars = Math.max(2, finalText(spec.value ?? '').length);
  const size = Math.min(vb.h * h / 0.72, (vb.w * w + 0.1 * w) / (chars * 0.6)), label = Math.min(size * 0.34, h * 0.16);
  const align = st.align ?? 'left', left = align === 'left' ? vb.x * w : undefined, right = align === 'right' ? (1 - vb.x - vb.w) * w : undefined;
  const lb = st.labelBox ?? (vb.y > 0.4 ? {x: vb.x, y: Math.max(0.06, vb.y - 0.3), w: vb.w, h: 0.2} : {x: vb.x, y: Math.min(0.8, vb.y + vb.h + 0.08), w: vb.w, h: 0.2});
  return <Surface spec={spec} w={w} h={h}>
    <Label text={spec.label} size={label} color={st.sub ?? st.fg} age={age} fps={fps} style={{left: lb.x * w, top: lb.y * h}}/>
    <div style={{position: 'absolute', top: vb.y * h, height: vb.h * h, left: align === 'center' ? 0 : left, right: align === 'center' ? 0 : right, display: 'flex', alignItems: 'center', justifyContent: align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'flex-start'}}>
      {spec.value && <CountingValue value={spec.value} size={size} color={st.fg} accent={accent} age={age} fps={fps} from={countFrom} seconds={countSeconds} weight={st.weight}/>}
    </div>
  </Surface>;
};
