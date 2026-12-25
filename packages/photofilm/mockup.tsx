/**
 * The UI MOCKUP library — product screens drawn by the engine in React, crisp at any zoom
 * (rendered at 2-3× as PNG "screenshots", then shown by the 3D engine exactly like real screenshots: cut-out cards, precise
 * highlights, counters and chart draws on boxes the layout knows exactly). Components: dashboard stats, chart / equity curve,
 * order lists, order tracking with a route map, checkout, notification toasts, profile, settings, onboarding, cards, buttons,
 * tabs, progress, inputs and toggles, inside a phone or a laptop screen. Themed by the brand kit (colours, font, corner
 * radius, a light UI — or a lifted dark one that stays bright and readable). Every screen carries a small "Illustrative
 * interface" tag: its numbers are plausible examples, never claims.
 */
import React from 'react';
import {AbsoluteFill} from 'remotion';
import {ensureFonts} from './fonts.js';
import {hexA, mixHex} from './shared.js';
import {layoutMock, plotArea, routePoints, seriesOf, type MBox, type MockCard, type MockScreen, type MockTheme} from './mockup-layout.js';

ensureFonts();
export interface MockupProps extends Record<string, unknown> {screen: MockScreen; theme: MockTheme; variant: number}
const palette = (t: MockTheme) => t.mode === 'LIGHT'
  ? {bg: '#f4f6fb', surface: '#ffffff', text: '#101828', muted: '#667085', line: '#e4e7ec', chip: mixHex(t.primary, '#ffffff', 0.86)}
  : {bg: '#141b2d', surface: '#1d2740', text: '#f5f7ff', muted: '#a7b0c8', line: '#2c3856', chip: mixHex(t.primary, '#1d2740', 0.7)};

const Card: React.FC<{c: MockCard; b: MBox; t: MockTheme; phone: boolean; seed: number}> = ({c, b, t, phone, seed}) => {
  const p = palette(t), r = t.radius, f = phone ? 0.86 : 1, title = <div style={{fontSize: 15 * f, fontWeight: 600, color: p.muted, letterSpacing: '0.01em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'}}>{c.title}</div>;
  const box: React.CSSProperties = {position: 'absolute', left: b.x, top: b.y, width: b.w, height: b.h, background: p.surface, borderRadius: r, boxShadow: t.mode === 'LIGHT' ? '0 1px 2px rgba(16,24,40,.06), 0 4px 14px rgba(16,24,40,.06)' : '0 2px 10px rgba(0,0,0,.25)', border: `1px solid ${p.line}`, padding: phone ? 14 : 20, boxSizing: 'border-box', overflow: 'hidden', fontFamily: t.font, color: p.text};
  switch (c.kind) {
    case 'STAT': return <div style={box}>{title}<div style={{fontSize: (phone ? 30 : 38), fontWeight: 700, marginTop: phone ? 8 : 14, letterSpacing: '-0.02em', fontVariantNumeric: 'tabular-nums'}}>{c.value ?? '—'}</div>
      {c.sub && <div style={{display: 'inline-block', marginTop: 10, padding: '4px 10px', borderRadius: 999, fontSize: 13 * f, fontWeight: 600, background: p.chip, color: t.mode === 'LIGHT' ? mixHex(t.primary, '#000000', 0.25) : '#ffffff'}}>{c.sub}</div>}</div>;
    case 'CHART': case 'ROUTE': {
      const a = plotArea({x: 0, y: 0, w: b.w, h: b.h}, phone), id = `g${seed}`;
      if (c.kind === 'ROUTE') {
        const pts = routePoints(seed).map(([x, y]) => [a.x + x * a.w, a.y + y * a.h] as const), d = `M ${pts.map(q => `${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join(' L ')}`, end = pts[pts.length - 1], start = pts[0], mid = pts[Math.floor(pts.length * 0.6)];
        return <div style={{...box, padding: 0}}><div style={{padding: phone ? 14 : 20}}>{title}</div>
          <svg width={b.w} height={b.h} style={{position: 'absolute', left: 0, top: 0}}>
            <rect x={a.x} y={a.y} width={a.w} height={a.h} rx={r * 0.6} fill={t.mode === 'LIGHT' ? '#eef2f7' : '#18213a'}/>
            {Array.from({length: 7}, (_, k) => <line key={`v${k}`} x1={a.x + a.w * (k + 0.5) / 7} y1={a.y} x2={a.x + a.w * (k + 0.5) / 7 + (k % 2 ? 18 : -12)} y2={a.y + a.h} stroke={p.surface} strokeWidth={k % 3 ? 6 : 12}/>)}
            {Array.from({length: 5}, (_, k) => <line key={`h${k}`} x1={a.x} y1={a.y + a.h * (k + 0.5) / 5} x2={a.x + a.w} y2={a.y + a.h * (k + 0.5) / 5 + (k % 2 ? 10 : -6)} stroke={p.surface} strokeWidth={k % 2 ? 6 : 10}/>)}
            <path d={d} fill="none" stroke={hexA(t.primary, 0.25)} strokeWidth={14} strokeLinecap="round" strokeLinejoin="round"/>
            <path d={d} fill="none" stroke={t.primary} strokeWidth={5} strokeLinecap="round" strokeLinejoin="round"/>
            <circle cx={start[0]} cy={start[1]} r={9} fill="#ffffff" stroke={t.primary} strokeWidth={4}/>
            <circle cx={end[0]} cy={end[1]} r={13} fill={t.primary}/><circle cx={end[0]} cy={end[1]} r={5} fill="#ffffff"/>
            <circle cx={mid[0]} cy={mid[1]} r={11} fill={t.secondary} stroke="#ffffff" strokeWidth={4}/>
          </svg>
          {c.value && <div style={{position: 'absolute', right: phone ? 14 : 20, top: phone ? 12 : 16, padding: '4px 12px', borderRadius: 999, background: p.chip, fontSize: 14 * f, fontWeight: 700}}>{c.value}</div>}</div>;
      }
      const s = seriesOf(c), pts = s.map((v, k) => [a.x + a.w * k / (s.length - 1), a.y + a.h * (1 - (0.08 + v * 0.84))] as const), d = `M ${pts.map(q => `${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join(' L ')}`;
      return <div style={{...box, padding: 0}}><div style={{padding: phone ? 14 : 20, display: 'flex', justifyContent: 'space-between'}}>{title}{c.value && <span style={{fontSize: 16 * f, fontWeight: 700}}>{c.value}</span>}</div>
        <svg width={b.w} height={b.h} style={{position: 'absolute', left: 0, top: 0}}>
          <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={t.primary} stopOpacity={0.22}/><stop offset="100%" stopColor={t.primary} stopOpacity={0}/></linearGradient></defs>
          {[0.25, 0.5, 0.75].map(k => <line key={k} x1={a.x} x2={a.x + a.w} y1={a.y + a.h * k} y2={a.y + a.h * k} stroke={p.line} strokeWidth={1}/>)}
          <path d={`${d} L ${a.x + a.w} ${a.y + a.h} L ${a.x} ${a.y + a.h} Z`} fill={`url(#${id})`}/>
          <path d={d} fill="none" stroke={t.primary} strokeWidth={4} strokeLinecap="round" strokeLinejoin="round"/>
        </svg></div>;
    }
    case 'LIST': return <div style={box}>{title}<div style={{marginTop: 12}}>{(c.items ?? []).slice(0, phone ? 5 : 6).map((it, k) => {const [left, right] = it.split('|').map(x => x.trim());
      return <div key={k} style={{display: 'flex', alignItems: 'center', gap: 12, padding: `${phone ? 9 : 11}px 0`, borderTop: k ? `1px solid ${p.line}` : 'none', fontSize: 16 * f}}>
        <span style={{width: 30 * f, height: 30 * f, borderRadius: r * 0.5, background: k % 2 ? p.chip : hexA(t.secondary, 0.18), flex: 'none'}}/><span style={{flex: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: 500}}>{left}</span>{right && <span style={{fontWeight: 700, color: p.muted}}>{right}</span>}</div>;})}</div></div>;
    case 'BUTTON': return <div style={{...box, background: t.primary, border: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#ffffff', fontSize: 18 * f, fontWeight: 700, boxShadow: `0 6px 18px ${hexA(t.primary, 0.35)}`}}>{c.title}</div>;
    case 'TOAST': return <div style={{...box, display: 'flex', alignItems: 'center', gap: 14}}><span style={{width: 40 * f, height: 40 * f, borderRadius: 999, background: t.primary, flex: 'none', boxShadow: `0 0 0 6px ${hexA(t.primary, 0.15)}`}}/>
      <div style={{overflow: 'hidden'}}><div style={{fontSize: 17 * f, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'}}>{c.title}</div>{c.sub && <div style={{fontSize: 14 * f, color: p.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'}}>{c.sub}</div>}</div></div>;
    case 'TEXT': return <div style={box}><div style={{fontSize: (phone ? 22 : 26), fontWeight: 800, letterSpacing: '-0.01em'}}>{c.title}</div>{c.sub && <div style={{fontSize: 15 * f, color: p.muted, marginTop: 8, lineHeight: 1.4}}>{c.sub}</div>}</div>;
    case 'TABS': return <div style={{...box, padding: 6, display: 'flex', gap: 6, background: p.bg}}>{(c.items?.length ? c.items : [c.title]).slice(0, 4).map((it, k) => <div key={k} style={{flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: r * 0.7, fontSize: 15 * f, fontWeight: 700, background: k === 0 ? p.surface : 'transparent', color: k === 0 ? p.text : p.muted, boxShadow: k === 0 ? '0 1px 4px rgba(0,0,0,.08)' : 'none'}}>{it}</div>)}</div>;
    case 'PROGRESS': {const pct = Math.max(0.05, Math.min(1, Number(/(\d+(\.\d+)?)/.exec(c.value ?? '')?.[1] ?? 64) / 100));
      return <div style={box}><div style={{display: 'flex', justifyContent: 'space-between'}}>{title}{c.value && <span style={{fontWeight: 700, fontSize: 15 * f}}>{c.value}</span>}</div>
        <div style={{marginTop: phone ? 16 : 22, height: 12, borderRadius: 999, background: p.line, overflow: 'hidden'}}><div style={{width: `${pct * 100}%`, height: '100%', borderRadius: 999, background: `linear-gradient(90deg, ${t.primary}, ${t.secondary})`}}/></div>
        {c.sub && <div style={{marginTop: 10, fontSize: 13 * f, color: p.muted}}>{c.sub}</div>}</div>;}
    case 'AVATAR': {const initials = c.title.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
      return <div style={{...box, display: 'flex', alignItems: 'center', gap: 14}}><span style={{width: 56 * f, height: 56 * f, borderRadius: 999, background: `linear-gradient(135deg, ${t.primary}, ${t.secondary})`, color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 20 * f, flex: 'none'}}>{initials}</span>
        <div style={{overflow: 'hidden'}}><div style={{fontSize: 17 * f, fontWeight: 700}}>{c.title}</div>{c.sub && <div style={{fontSize: 14 * f, color: p.muted}}>{c.sub}</div>}</div></div>;}
    case 'INPUT': return <div style={box}>{title}<div style={{marginTop: 8, height: phone ? 34 : 38, borderRadius: r * 0.6, border: `1.5px solid ${t.primary}`, display: 'flex', alignItems: 'center', padding: '0 12px', fontSize: 16 * f, color: p.text}}>{c.value ?? c.sub ?? ''}</div></div>;
    case 'TOGGLE': return <div style={{...box, display: 'flex', alignItems: 'center', justifyContent: 'space-between'}}><span style={{fontSize: 16 * f, fontWeight: 600}}>{c.title}</span>
      <span style={{width: 48 * f, height: 28 * f, borderRadius: 999, background: t.primary, position: 'relative', flex: 'none'}}><span style={{position: 'absolute', right: 3, top: 3, width: 22 * f, height: 22 * f, borderRadius: 999, background: '#fff'}}/></span></div>;
    default: return null;
  }
};
/** One screen of the product, at its base size (the render scales it 2-3× for sharp close-ups). */
export const Mockup: React.FC<MockupProps> = ({screen, theme, variant}) => {
  const l = layoutMock(screen, variant), p = palette(theme), phone = l.device === 'PHONE';
  const word = <span style={{fontFamily: theme.font, fontWeight: 800, fontSize: phone ? 20 : 22, letterSpacing: '-0.02em', color: p.text, display: 'flex', alignItems: 'center', gap: 10}}>
    <span style={{width: phone ? 24 : 28, height: phone ? 24 : 28, borderRadius: theme.radius * 0.6, background: `linear-gradient(135deg, ${theme.primary}, ${theme.secondary})`}}/>{theme.name}</span>;
  return <AbsoluteFill style={{background: p.bg, fontFamily: theme.font, color: p.text, overflow: 'hidden'}}>
    {phone ? <>
      <div style={{position: 'absolute', left: 24, top: 12, fontSize: 15, fontWeight: 700}}>9:41</div>
      <div style={{position: 'absolute', left: l.header.x + 16, top: l.header.y, height: l.header.h, right: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between'}}>{word}<span style={{fontSize: 17, fontWeight: 700, color: p.muted}}>{screen.title}</span></div>
      <div style={{position: 'absolute', left: 0, top: l.navBox.y, width: l.W, height: l.navBox.h, background: p.surface, borderTop: `1px solid ${p.line}`}}/>
      {l.nav.map((b, k) => <div key={k} style={{position: 'absolute', left: b.x, top: b.y + 14, width: b.w, textAlign: 'center', fontSize: 12, fontWeight: 700, color: k === 0 ? theme.primary : p.muted}}><div style={{width: 24, height: 24, margin: '0 auto 6px', borderRadius: 8, background: k === 0 ? theme.primary : p.line}}/>{screen.nav[k]}</div>)}
    </> : <>
      <div style={{position: 'absolute', left: l.navBox.x, top: l.navBox.y, width: l.navBox.w, height: l.navBox.h, background: p.surface, borderRight: l.sidebar ? `1px solid ${p.line}` : 'none', borderBottom: l.sidebar ? 'none' : `1px solid ${p.line}`}}/>
      <div style={{position: 'absolute', left: l.sidebar ? 24 : 32, top: l.sidebar ? 24 : 0, height: l.sidebar ? 48 : 72, display: 'flex', alignItems: 'center'}}>{word}</div>
      {l.nav.map((b, k) => <div key={k} style={{position: 'absolute', left: b.x, top: b.y, width: b.w, height: b.h, borderRadius: theme.radius * 0.6, display: 'flex', alignItems: 'center', justifyContent: l.sidebar ? 'flex-start' : 'center', paddingLeft: l.sidebar ? 14 : 0, boxSizing: 'border-box', fontSize: 15, fontWeight: 600, background: k === 0 ? p.chip : 'transparent', color: k === 0 ? (theme.mode === 'LIGHT' ? mixHex(theme.primary, '#000000', 0.3) : '#ffffff') : p.muted}}>{screen.nav[k]}</div>)}
      <div style={{position: 'absolute', left: l.header.x + 32, top: l.header.y + (l.sidebar ? 0 : 72), height: 0}}/>
      {l.sidebar && <div style={{position: 'absolute', left: l.header.x + 32, top: 20, fontSize: 24, fontWeight: 800, letterSpacing: '-0.01em'}}>{screen.title}</div>}
      <div style={{position: 'absolute', right: 32, top: 18, width: 36, height: 36, borderRadius: 999, background: `linear-gradient(135deg, ${theme.secondary}, ${theme.primary})`}}/>
    </>}
    {l.cards.map(pc => <Card key={pc.index} c={pc.card} b={pc.box} t={theme} phone={phone} seed={pc.index + variant * 7 + 1}/>)}
    <div style={{position: 'absolute', right: phone ? 12 : 20, bottom: phone ? (l.H - l.navBox.y) + 8 : 10, fontSize: phone ? 10 : 11, fontWeight: 600, color: hexA(p.muted, 0.8), letterSpacing: '0.04em'}}>ILLUSTRATIVE INTERFACE</div>
  </AbsoluteFill>;
};
