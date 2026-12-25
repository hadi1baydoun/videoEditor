import type {RenderBrand} from './types.js';

/**
 * One visual language for every overlay: the same accent, panel, type, corner radius, safe margins and
 * motion timing for the opening title, step labels, captions, highlights, callouts, speed badge and end card. Sizes are in
 * composition pixels (1280×720, rendered at 1.5× scale).
 */
export const STYLE = {
  /** Report 2026-10-13 #4: one reviewed system typeface (Segoe UI Variable / Segoe UI ship with Windows, where the renderer runs),
   * with a clear hierarchy: headline 600, step label 600 with a small tracked kicker, explanations 500. */
  font: '"Segoe UI Variable Text", "Segoe UI", system-ui, Arial, sans-serif',
  displayFont: '"Segoe UI Variable Display", "Segoe UI", system-ui, Arial, sans-serif',
  ink: '#f6f8fb',
  muted: '#aab6c4',
  panel: 'rgba(14, 18, 26, 0.86)',
  panelBorder: 'rgba(255, 255, 255, 0.10)',
  /** Soft depth instead of coloured edges: panels read as titles and labels, not as UI notifications. */
  shadow: '0 6px 22px rgba(0, 0, 0, 0.28), 0 1px 2px rgba(0, 0, 0, 0.25)',
  accent: '#34dbc0',
  radius: 12,
  /** Title-safe margins: text never sits closer than this to the frame edges. */
  safeX: 56,
  safeY: 36,
  /** Overlay fade in/out, frames at 30 fps. */
  fadeFrames: 8,
  /** Surroundings dim of a highlight spotlight: light, the target untouched. */
  spotlightDim: 0.14,
  outline: 2,
} as const;

/** The one accent: the reviewed brand's primary colour, else the Algonney default. */
export const accentOf = (brand?: RenderBrand) => brand?.primary ?? STYLE.accent;

/** 0 → 1 over the first fadeFrames of an overlay and back to 0 over its last ones, eased (controlled, not linear blinking). */
export function fade(frame: number, startFrame: number, endFrame: number, frames: number = STYLE.fadeFrames) {
  const length = Math.max(1, endFrame - startFrame), n = Math.max(1, Math.min(frames, Math.floor(length / 3)));
  const inP = (frame - startFrame + 1) / n, outP = (endFrame - frame) / n, p = Math.max(0, Math.min(1, inP, outP));
  return p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
}
