/**
 * One set of typography tokens for every word the film draws. Captions are Inter 600
 * white with one soft dark shadow; key words take the accent colour without glow; hero / montage words are 700 with light
 * tracking; numbers carry a dark shadow only. Neon glow exists only in the NEON_FLICKER style, used when the owner asks.
 */
export const FONT_FALLBACK = '"Segoe UI", Arial, Helvetica, sans-serif';
export const TYPE_TOKENS = {
  // A tight dark contour under the soft shadow.
  caption: {family: `"AVF Inter", Inter, ${FONT_FALLBACK}`, weight: 600, track: 0, upper: false, color: '#FFFFFF', shadow: '0 0 2px rgba(0,0,0,.7), 0 2px 12px rgba(0,0,0,.65)'},
  /** The accent word inside a line: colour only. */ key: {shadow: '0 2px 12px rgba(0,0,0,.6)'},
  /** Montage / hero / button words. */ hero: {weight: 700, track: 0.02, shadow: '0 2px 14px rgba(0,0,0,.55)'},
  /** Big numbers (NumberScene, counters). */ number: {shadow: '0 4px 24px rgba(0,0,0,.65)'},
  /** Kinetic type lines (TYPE scenes, cards). */ line: {shadow: '0 2px 12px rgba(0,0,0,.6)'},
  /** The soft band under captions over a screen. */ band: 'linear-gradient(to top, rgba(3,7,18,0.62) 0%, rgba(3,7,18,0.3) 45%, rgba(3,7,18,0) 100%)',
} as const;
/** Never smaller than 3.2 % of the frame height, never tracked wider than 0.06 em. */
export const CAPTION_MIN_H = 0.032, CAPTION_MAX_TRACK = 0.06;
/** A caption's size (px): the style's own size, never under CAPTION_MIN_H of the frame height. */
export const captionSize = (H: number, size: number) => Math.max(H * CAPTION_MIN_H, size);
export const captionFont = () => ({family: TYPE_TOKENS.caption.family, weight: TYPE_TOKENS.caption.weight, upper: TYPE_TOKENS.caption.upper, track: TYPE_TOKENS.caption.track});
