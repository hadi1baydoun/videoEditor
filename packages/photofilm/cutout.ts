/**
 * Where a cut-out shot puts its hero card and its sibling cards on the frame. Pure (no
 * React), shared by the renderer, the server's checks (hero text height, red figures on screen) and the tests.
 *
 * The hero is the crop of its own element box, 45-70 % of the frame width (tune: heroW; Round 9), never taller than the picture area
 * (above the caption band); siblings are smaller crops on mid planes beside it. Only these crops are drawn sharp — the rest of
 * the screen is a blurred, darkened far background — so anything outside the crops (a red figure next to the card) is simply
 * not part of the picture.
 */
import type {Box} from './types.js';

export interface Placed {x: number; y: number; w: number; h: number; k: number; box: Box}
export interface CutoutLayout {hero: Placed; sibs: Placed[]; area: {x0: number; y0: number; x1: number; y1: number}}
/** Default hero width (fraction of the frame width) and the allowed band. Round 9: 45-70 % (a bigger card read as a crop of
 * a screenshot, a smaller one as a thumbnail); never under HERO_FLOOR on screen — a bigger element is chosen instead. */
export const HERO_W = 0.62, HERO_MIN = 0.45, HERO_MAX = 0.7, HERO_FLOOR = 0.35;
/** The most a hero crop may be enlarged when it was first made sharper (text-safe AI upscale, else Lanczos + sharpen). */
export const MAX_ENLARGED = 2;

export function cutoutArea(W: number, H: number, caption: boolean) {
  if (H > W) return {x0: W * 0.06, x1: W * 0.94, y0: H * 0.15, y1: H * (caption ? 0.66 : 0.72)};
  return {x0: W * 0.04, x1: W * 0.96, y0: H * 0.06, y1: H * (caption ? 0.8 : 0.93)};
}
/** A crop's size fitted into maxW × maxH at its real aspect ratio, never enlarged past maxK (layout px per source px). */
export const fitCrop = (photoW: number, photoH: number, box: Box, maxW: number, maxH: number, maxK = Infinity) => {const a = (box.w * photoW) / Math.max(1, box.h * photoH), w = Math.min(maxW, maxH * a, box.w * photoW * maxK); return {w, h: w / a, k: w / Math.max(1, box.w * photoW)};};
/** The sharpness rule: a crop is never shown larger than 1.25× its source pixels. */
export const MAX_UPSCALE = 1.25;
/** The frame placement of a cut-out shot's hero and siblings (frame px; k = frame px per photo px). */
export function cutoutLayout(W: number, H: number, photoW: number, photoH: number, c: {hero: Box; sibs: Box[]; heroW?: number; side?: 1 | -1; maxK?: number; heroMaxK?: number}, caption: boolean): CutoutLayout {
  const area = cutoutArea(W, H, caption), aw = area.x1 - area.x0, ah = area.y1 - area.y0, portrait = H > W;
  const want = Math.min(HERO_MAX, Math.max(HERO_MIN, c.heroW ?? HERO_W)) * (portrait ? 1.1 : 1), ratio = (c.hero.w * photoW) / Math.max(1, c.hero.h * photoH);
  // A hero made sharper first (heroMaxK) may be enlarged up to 2×; siblings keep the 1.25× rule.
  let w = Math.min(aw, W * want, c.hero.w * photoW * (c.heroMaxK ?? c.maxK ?? Infinity)), h = w / ratio;
  if (h > ah * 0.94) {h = ah * 0.94; w = h * ratio;}
  const side = c.sibs.length ? c.side ?? 1 : 0, cx = (area.x0 + area.x1) / 2 + side * W * (portrait ? 0 : 0.035), cy = (area.y0 + area.y1) / 2;
  const hero: Placed = {x: cx - w / 2, y: cy - h / 2, w, h, k: w / Math.max(1, c.hero.w * photoW), box: c.hero};
  const sibs = c.sibs.slice(0, 2).map((b, i): Placed => {
    const r = (b.w * photoW) / Math.max(1, b.h * photoH); let sw = Math.min(W * (portrait ? 0.5 : 0.26), b.w * photoW * (c.maxK ?? Infinity)), sh = sw / r;
    if (sh > ah * 0.42) {sh = ah * 0.42; sw = sh * r;}
    // The first sibling sits on the side away from the hero's offset, the second on the other side; both peek out from behind it.
    const left = i === 0 ? side >= 0 : side < 0, x = left ? Math.max(area.x0 - sw * 0.12, hero.x - sw * 0.62) : Math.min(area.x1 - sw * 0.88, hero.x + hero.w - sw * 0.38);
    const y = i === 0 ? Math.max(area.y0, hero.y - sh * 0.35) : Math.min(area.y1 - sh, hero.y + hero.h - sh * 0.6);
    return {x, y, w: sw, h: sh, k: sw / Math.max(1, b.w * photoW), box: b};
  });
  return {hero, sibs, area};
}
/** The hero's tallest text line on screen, as a fraction of the frame height (null when its text height is unknown). */
export const heroTextHeight = (layout: CutoutLayout, textH: number | null | undefined, photoH: number, H: number) => textH ? textH * photoH * layout.hero.k / H : null;
