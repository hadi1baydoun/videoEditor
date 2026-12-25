/**
 * Which live component re-creates an element, from its reads only — a verified value (number /
 * KPI, ring when it is a share in a square element), the real traced chart path (line / area), the screen's own rows (table /
 * list), a status pill or a button. The style is sampled from the screenshot (background, text colour, radius, the value's own
 * line box and alignment). No read, no widget: nothing is invented.
 */
import {mixHex} from './shared.js';
import {WIDGET_TYPES, type Box, type WidgetSpec, type WidgetType} from './types.js';

export interface WidgetReads {
  /** The element in the photo (fractions) and the photo's pixel size. */ box: Box; photoW: number; photoH: number;
  /** A verified value with its own line box (fractions of the element) and colours. */ value?: {text: string; line: Box | null; bg?: string | null; fg?: string | null} | null;
  /** The traced chart line (fractions of the element) and whether it was traced confidently. */ path?: number[] | null; tip?: boolean;
  /** The element's sampled background and rows. */ bg?: string | null; rows?: Array<[number, number]>;
  shows?: string | null; label?: string | null; radius?: number | null; bar?: boolean;
  /** The Director's choice from the library (used when the reads allow it). */ wish?: string | null;
}
const square = (r: WidgetReads) => {const ar = (r.box.w * r.photoW) / Math.max(1, r.box.h * r.photoH); return ar >= 0.8 && ar <= 1.25;};
const percentOf = (t: string) => {const m = /(-?\d+(?:\.\d+)?)\s*%/.exec(t); return m ? Number(m[1]) : null;};

export function widgetFor(r: WidgetReads): WidgetSpec | null {
  const can = (t: WidgetType): boolean => {
    switch (t) {
      case 'NUMBER': case 'KPI': return !!r.value;
      case 'RING': return !!r.value && square(r);
      case 'LINE': case 'AREA': return !!r.path && r.path.length >= 8 && r.tip !== false;
      case 'BARS': return !!r.bar;
      case 'TABLE': case 'LIST': return (r.rows?.length ?? 0) >= 2;
      case 'STATUS': return r.shows === 'STATUS';
      case 'BUTTON': return r.shows === 'ACTION';
    }
  };
  const wish = r.wish && (WIDGET_TYPES as readonly string[]).includes(r.wish) ? r.wish as WidgetType : null;
  const auto: WidgetType[] = [r.bar ? 'BARS' : null, r.path ? (r.tip ? 'AREA' : 'LINE') : null, r.value && square(r) && percentOf(r.value.text) != null ? 'RING' : null, r.value ? (r.label ? 'KPI' : 'NUMBER') : null,
    r.shows === 'ACTION' ? 'BUTTON' : null, r.shows === 'STATUS' ? 'STATUS' : null, (r.rows?.length ?? 0) >= 2 ? ((r.box.w * r.photoW) / Math.max(1, r.box.h * r.photoH) > 2.2 ? 'TABLE' : 'LIST') : null].filter((t): t is WidgetType => !!t);
  const type = wish && can(wish) ? wish : auto.find(can); if (!type) return null;
  // The surface must be the screen's own sampled colour: without one the element is not re-created (never a guessed patch).
  const bg = r.value?.bg ?? r.bg ?? null, fg = r.value?.fg ?? '#ffffff', line = r.value?.line ?? null; if (!bg) return null;
  const align = line ? (Math.abs(line.x + line.w / 2 - 0.5) < 0.12 ? 'center' : line.x + line.w > 0.88 ? 'right' : 'left') : 'left';
  const pct = r.value ? percentOf(r.value.text) : null;
  return {type, value: r.value?.text ?? null, label: r.label ?? null, percent: type === 'RING' ? pct : null, ...(r.path && (type === 'LINE' || type === 'AREA') ? {path: r.path, area: type === 'AREA'} : {}), ...(r.rows?.length ? {rows: r.rows} : {}),
    style: {bg, fg, sub: mixHex(fg, bg, 0.42), radius: Math.min(0.5, Math.max(0.01, r.radius ?? 0.06)), weight: 700, align, valueBox: line, labelBox: null}};
}
