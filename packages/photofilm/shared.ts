/** Small helpers shared by the photo-film renderer pieces (colours, numbers, looks, tune per item). */
import {FONT_FAMILIES, FONT_PAIRS, GRADE_FILTERS, resolveTune, type FontId, type Tune} from './catalog.js';
import {ARCHETYPE, type FilmItem, type FilmProps, type FilmStyle} from './types.js';

export const hexA = (hex: string, a: number) => {const h = hex.replace('#', ''), n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${Math.max(0, Math.min(1, a))})`;};
export const mixHex = (a: string, b: string, t: number) => {const p = (h: string) => {const n = parseInt(h.replace('#', ''), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255];}, x = p(a), y = p(b);
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;};
/** "$1,625.95" → its parts, so a counter can roll up to exactly the number the photo shows. */
export const parseCount = (value: string) => {const m = /^([^\d-]*)(-?[\d,]*\.?\d+)(.*)$/.exec(value.trim()); if (!m) return null; const digits = m[2].replace(/,/g, ''), n = Number(digits); if (!Number.isFinite(n)) return null;
  return {prefix: m[1], suffix: m[3], n, decimals: digits.includes('.') ? digits.split('.')[1].length : 0, grouped: m[2].includes(',')};};
export const formatCount = (c: NonNullable<ReturnType<typeof parseCount>>, v: number) => {const [i, d] = Math.abs(v).toFixed(c.decimals).split('.'); return `${c.prefix}${v < 0 ? '-' : ''}${c.grouped ? i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : i}${d ? `.${d}` : ''}${c.suffix}`;};
/**
 * Count-ups. Every counter in every film uses these:
 * the count is squeezed so it always LANDS before its scene ends (with a hold of at least 0.5 s on the real value), the value
 * shown is always a whole number of the source's own decimals (never a half-rolled digit), and the last frames show exactly
 * the value read from the source (the source string itself, so its own formatting is kept).
 */
export const countProgress = (f: number, start: number, countFrames: number, sceneFrames: number | null, fps: number) => {
  const room = sceneFrames == null ? countFrames : Math.max(1, Math.min(countFrames, sceneFrames - start - Math.round(0.5 * fps)));
  return Math.max(0, Math.min(1, (f - start) / room));
};
export const countText = (value: string, c: NonNullable<ReturnType<typeof parseCount>> | null, from: number, eased: number) => {
  if (!c || eased >= 0.985) return value;
  const step = 10 ** -c.decimals, raw = c.n * (from + (1 - from) * Math.max(0, eased)), v = Math.round(raw / step) * step;
  return formatCount(c, Math.abs(v) > Math.abs(c.n) ? c.n : v);
};

/** The film's tune for one item: defaults ← film ← scene. */
export const tuneOf = (p: FilmProps, item?: FilmItem | null): Tune => resolveTune(p.tune, (item as {tune?: FilmProps['tune']} | null | undefined)?.tune);
/** Trailers are graded in the brand palette: navy void, white type, the brand colour for all light. */
export function lookOf(style: FilmStyle, tune?: Tune) {
  const grade = tune && tune.grade !== 'AUTO' ? tune.grade : null;
  // Brand-locked trailers keep the brand colours; a chosen grade (bleach bypass, noir…) changes only the overall filter.
  if (grade && GRADE_FILTERS[grade] && style.brand) return {bg: style.brand.background, haze: style.brand.backgroundTo, text: style.brand.text, sub: '#b6c3da', filter: GRADE_FILTERS[grade].filter, dark: true};
  if (grade && GRADE_FILTERS[grade]) return GRADE_FILTERS[grade];
  if (style.brand && (style.grade === 'BLEACH_BYPASS' || style.grade === 'NOIR' || style.grade === 'COLD_STEEL')) return {bg: style.brand.background, haze: style.brand.backgroundTo, text: style.brand.text, sub: '#b6c3da', filter: GRADE_FILTERS[style.grade].filter, dark: true};
  return style.brand ? {bg: style.brand.background, haze: style.brand.backgroundTo, text: style.brand.text, sub: '#b6c3da', filter: 'contrast(1.06) saturate(1.04) brightness(1.03)', dark: true} : GRADE_FILTERS[style.grade] ?? GRADE_FILTERS.NEON_DARK;
}
export const accentOf = (style: FilmStyle, tune?: Tune) => tune && /^#[0-9a-f]{6}$/i.test(tune.accent) ? tune.accent : style.brand?.primary ?? style.accent;
/** The lighter second brand colour (e.g. #38BDF8 for Algonney), derived when the brand has none. */
export const secondOf = (style: FilmStyle, tune?: Tune) => style.brand?.secondary ?? mixHex(accentOf(style, tune), '#ffffff', 0.25);
export const archOf = (style: FilmStyle) => style.archetype ? ARCHETYPE[style.archetype] : null;
type Font = {family: string; weight: number; upper: boolean; track: number; italic?: boolean};
const LEGACY: Record<FilmStyle['titleFont'], FontId> = {BOLD: 'BAHNSCHRIFT', WIDE: 'BAHNSCHRIFT', SERIF: 'GEORGIA', LIGHT: 'BAHNSCHRIFT'};
/** The display font of a film: the tune's choice, else the style's pairing (archetype / voice), else the legacy title font. */
export function displayFont(style: FilmStyle, tune?: Tune): Font {
  const id = (tune && tune.font !== 'AUTO' ? tune.font : style.font ?? (style.voice ? FONT_PAIRS[style.voice]?.[0] : null) ?? (style.archetype ? FONT_PAIRS[style.archetype][0] : null) ?? LEGACY[style.titleFont]) as FontId;
  const f = FONT_FAMILIES[id] ?? FONT_FAMILIES.BAHNSCHRIFT;
  // No text style is ever tracked wider than 0.06 em (titles, captions, CTA, labels alike).
  const g = style.titleFont === 'WIDE' && id === 'BAHNSCHRIFT' ? {...f, weight: 600, track: 0.06} : f;
  return {...g, track: Math.min(0.06, g.track)};
}
export function bodyFont(style: FilmStyle): Font {
  const id = (style.bodyFont ?? (style.voice ? FONT_PAIRS[style.voice]?.[1] : null) ?? (style.archetype ? FONT_PAIRS[style.archetype][1] : null) ?? 'BAHNSCHRIFT') as FontId;
  return FONT_FAMILIES[id] ?? FONT_FAMILIES.BAHNSCHRIFT;
}
export const UI_FONT = 'Bahnschrift, "Segoe UI", Arial, sans-serif';
/** The served URL of an asset id (plates, logo, footage) or null. */
export const urlOf = (p: FilmProps, id: string | null | undefined) => id ? p.urls?.[id] ?? null : null;
/** The music's loudness at a film frame (0-1; 0.5 = neutral when there is no music), for lights that breathe with it (never the camera). */
export const pulseAt = (p: FilmProps, g: number) => {const a = p.pulse; if (!a?.length) return 0.5; const i = Math.max(0, Math.min(a.length - 1, Math.round(g))); return a[i] ?? 0;};
/** Letterbox bars of a film (only in landscape). */
export const barsOf = (p: FilmProps, tune: Tune) => {const on = tune.letterbox === 'ON' ? true : tune.letterbox === 'OFF' ? false : p.style.letterbox; return on && p.width > p.height ? (p.height - p.width / 2.39) / 2 : 0;};
/**
 * The safe area for text and framing (§13): in 9:16 the platforms' buttons cover the top 15 %, the sides 10-15 % and the bottom
 * 25-35 %, so captions, CTA and logo stay inside; 4:5 and 1:1 keep a smaller margin; landscape keeps the letterbox.
 */
export function safeZone(W: number, H: number, bars: number) {
  if (H / W > 1.6) return {top: H * 0.15, bottom: H * 0.3, left: W * 0.11, right: W * 0.13};
  if (H > W) return {top: H * 0.06, bottom: H * 0.1, left: W * 0.07, right: W * 0.07};
  if (H === W) return {top: H * 0.06, bottom: H * 0.08, left: W * 0.07, right: W * 0.07};
  return {top: bars + (H - 2 * bars) * 0.05, bottom: bars + (H - 2 * bars) * 0.05, left: W * 0.06, right: W * 0.06};
}
export const sec = (p: {fps: number}, s: number) => Math.round(s * p.fps);
