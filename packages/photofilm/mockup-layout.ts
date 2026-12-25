/**
 * The UI MOCKUP library's layout — pure TypeScript shared by the React screens (mockup.tsx,
 * rendered by the engine as sharp PNG "screenshots") and the server (which then knows every element's exact box, so the 3D
 * engine's cut-out cards, highlights, counters and chart draws land exactly on them). The Director fills a screen with copy
 * and structure; the layout and the theme (the brand kit) are the engine's. Each version arranges the same kinds differently
 * (variant: card order, sidebar or top navigation, column count).
 */
export const SCREEN_KINDS = ['DASHBOARD', 'CHART', 'ORDER_LIST', 'TRACKING', 'CHECKOUT', 'NOTIFICATIONS', 'PROFILE', 'SETTINGS', 'ONBOARDING'] as const;
export type ScreenKind = typeof SCREEN_KINDS[number];
export const CARD_KINDS = ['STAT', 'CHART', 'LIST', 'ROUTE', 'BUTTON', 'TOAST', 'TEXT', 'TABS', 'PROGRESS', 'AVATAR', 'INPUT', 'TOGGLE'] as const;
export type CardKind = typeof CARD_KINDS[number];
export interface MockCard {kind: CardKind; title: string; value?: string | null; sub?: string | null; items?: string[] | null; series?: number[] | null}
export interface MockScreen {screen: ScreenKind; device: 'LAPTOP' | 'PHONE'; title: string; nav: string[]; cards: MockCard[]}
/** The brand kit as the screens use it (always bright and readable: a light UI, or a lifted dark one). */
export interface MockTheme {mode: 'LIGHT' | 'DARK'; primary: string; secondary: string; name: string; font: string; radius: number}
export type MBox = {x: number; y: number; w: number; h: number};
export interface MockPlaced {card: MockCard; index: number; box: MBox}
export interface MockLayout {W: number; H: number; scale: number; device: 'LAPTOP' | 'PHONE'; sidebar: boolean; header: MBox; navBox: MBox; nav: MBox[]; cards: MockPlaced[]}

const LAPTOP = {W: 1600, H: 1000, scale: 2}, PHONE = {W: 430, H: 932, scale: 3};
/** Columns a card spans (of 4 on a laptop) and its height (px at the base size). */
const SIZE: Record<CardKind, {span: number; h: number; phoneH: number; half?: boolean}> = {
  STAT: {span: 1, h: 150, phoneH: 120, half: true}, CHART: {span: 2, h: 340, phoneH: 250}, LIST: {span: 2, h: 340, phoneH: 290}, ROUTE: {span: 2, h: 380, phoneH: 330},
  BUTTON: {span: 1, h: 76, phoneH: 64}, TOAST: {span: 2, h: 96, phoneH: 88}, TEXT: {span: 2, h: 130, phoneH: 120}, TABS: {span: 4, h: 58, phoneH: 52},
  PROGRESS: {span: 2, h: 116, phoneH: 104}, AVATAR: {span: 1, h: 150, phoneH: 110, half: true}, INPUT: {span: 2, h: 88, phoneH: 84}, TOGGLE: {span: 1, h: 84, phoneH: 72, half: true},
};
/** The screen's layout at its base size; every box is also given as a fraction of the screen (elements of the "screenshot"). */
export function layoutMock(s: MockScreen, variant = 0): MockLayout {
  const phone = s.device === 'PHONE', base = phone ? PHONE : LAPTOP, cards = s.cards.slice(0, 8);
  // Variants: rotate the order (the first card stays first on odd variants), sidebar navigation, a wider chart.
  const order = cards.map((c, i) => ({c, i})), rot = variant % Math.max(1, cards.length);
  const ordered = variant % 2 ? [order[0], ...order.slice(1).map((_, j, a) => a[(j + rot) % a.length])].filter(Boolean) : [...order.slice(rot), ...order.slice(0, rot)];
  const sidebar = !phone && variant % 2 === 1, W = base.W;
  const placed: Array<{c: MockCard; i: number; x: number; y: number; w: number; h: number}> = [];
  let header: MBox, navBox: MBox, nav: MBox[] = [];
  if (phone) {
    header = {x: 0, y: 44, w: W, h: 64}; navBox = {x: 0, y: base.H - 84, w: W, h: 84};
    const n = Math.max(1, Math.min(5, s.nav.length)); nav = Array.from({length: Math.min(5, s.nav.length)}, (_, k) => ({x: k * W / n, y: base.H - 84, w: W / n, h: 84}));
    let y = 124, pending: {c: MockCard; i: number} | null = null; const pad = 16, gap = 12;
    for (const {c, i} of ordered) {
      const sz = SIZE[c.kind];
      if (sz.half) {if (pending) {const w = (W - 2 * pad - gap) / 2; placed.push({c: pending.c, i: pending.i, x: pad, y, w, h: sz.phoneH}, {c, i, x: pad + w + gap, y, w, h: sz.phoneH}); y += sz.phoneH + gap; pending = null;} else pending = {c, i}; continue;}
      if (pending) {placed.push({c: pending.c, i: pending.i, x: pad, y, w: W - 2 * pad, h: SIZE[pending.c.kind].phoneH}); y += SIZE[pending.c.kind].phoneH + gap; pending = null;}
      placed.push({c, i, x: pad, y, w: W - 2 * pad, h: sz.phoneH}); y += sz.phoneH + gap;
    }
    if (pending) {placed.push({c: pending.c, i: pending.i, x: pad, y, w: W - 2 * pad, h: SIZE[pending.c.kind].phoneH}); y += SIZE[pending.c.kind].phoneH + gap;}
    const H = Math.max(base.H, Math.min(1800, y + 96));
    if (H !== base.H) {navBox = {...navBox, y: H - 84}; nav = nav.map(b => ({...b, y: H - 84}));}
    return finish(W, H, base.scale, 'PHONE', false, header, navBox, nav, placed);
  }
  // Laptop: a top bar (wordmark, navigation tabs) or a left sidebar; a masonry grid of 4 (3 with the sidebar) columns.
  header = {x: sidebar ? 240 : 0, y: 0, w: sidebar ? W - 240 : W, h: 72};
  navBox = sidebar ? {x: 0, y: 0, w: 240, h: base.H} : {x: 0, y: 0, w: W, h: 72};
  nav = s.nav.slice(0, 5).map((_, k) => sidebar ? {x: 16, y: 96 + k * 52, w: 208, h: 44} : {x: 300 + k * 128, y: 16, w: 116, h: 40});
  const cols = sidebar ? 3 : 4, left = sidebar ? 240 : 0, pad = 32, gap = 20, colW = (W - left - 2 * pad - (cols - 1) * gap) / cols, heights = new Array(cols).fill(header.y + header.h + 24);
  for (const {c, i} of ordered) {
    const sz = SIZE[c.kind], span = Math.min(cols, c.kind === 'CHART' && variant % 3 === 2 ? 3 : sz.span === 4 ? cols : sz.span);
    let best = 0, bestY = Infinity; for (let k = 0; k + span <= cols; k++) {const y = Math.max(...heights.slice(k, k + span)); if (y < bestY - 0.5) {bestY = y; best = k;}}
    placed.push({c, i, x: left + pad + best * (colW + gap), y: bestY, w: span * colW + (span - 1) * gap, h: sz.h});
    for (let k = best; k < best + span; k++) heights[k] = bestY + sz.h + gap;
  }
  const H = Math.max(base.H, Math.min(1800, Math.max(...heights) + pad));
  if (sidebar) navBox = {...navBox, h: H};
  return finish(W, H, base.scale, 'LAPTOP', sidebar, header, navBox, nav, placed);
}
function finish(W: number, H: number, scale: number, device: 'LAPTOP' | 'PHONE', sidebar: boolean, header: MBox, navBox: MBox, nav: MBox[], placed: Array<{c: MockCard; i: number; x: number; y: number; w: number; h: number}>): MockLayout {
  return {W, H, scale, device, sidebar, header, navBox, nav, cards: placed.map(p => ({card: p.c, index: p.i, box: {x: p.x, y: p.y, w: p.w, h: p.h}}))};
}
/** A box of the layout as a fraction of the screen. */
export const frac = (l: MockLayout, b: MBox): MBox => ({x: b.x / l.W, y: b.y / l.H, w: b.w / l.W, h: b.h / l.H});
/** The chart / route drawing area inside a card (px at the base size). */
export const plotArea = (b: MBox, phone: boolean): MBox => {const p = phone ? 14 : 20, top = phone ? 46 : 58; return {x: b.x + p, y: b.y + top, w: b.w - 2 * p, h: b.h - top - p};};
/** A route's points (0-1 inside its plot area): a deterministic city path from a seed. */
export function routePoints(seed: number): Array<[number, number]> {
  const r = (k: number) => {const v = Math.sin(seed * 12.9898 + k * 78.233) * 43758.5453; return v - Math.floor(v);};
  const pts: Array<[number, number]> = [[0.08, 0.82]]; let x = 0.08, y = 0.82;
  for (let k = 0; k < 6; k++) {if (k % 2 === 0) x = Math.min(0.92, x + 0.1 + r(k) * 0.18); else y = Math.max(0.14, y - 0.08 - r(k) * 0.16); pts.push([x, y]);}
  pts.push([0.9, 0.16]); return pts;
}
/** A chart's normalised series (0-1, higher = up), at least 2 points; a gentle default when the Director gave none. */
export const seriesOf = (c: MockCard) => {const s = (c.series ?? []).filter(Number.isFinite); const v = s.length >= 2 ? s : [3, 4, 3.6, 5, 4.8, 6.2, 6, 7.4]; const lo = Math.min(...v), hi = Math.max(...v); return v.map(n => hi > lo ? (n - lo) / (hi - lo) : 0.5);};
