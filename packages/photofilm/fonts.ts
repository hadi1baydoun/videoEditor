/**
 * Bundled open-licence fonts (§12, OFL 1.1, @fontsource/*): loaded from the bundle's own files with @remotion/fonts — no
 * network while rendering. Families are registered under "AVF …" names so a system font never stands in silently.
 */
import {loadFont} from '@remotion/fonts';
import {FONT_FALLBACK} from './type-tokens.js';
import inter4 from '@fontsource/inter/files/inter-latin-400-normal.woff2';
import inter7 from '@fontsource/inter/files/inter-latin-700-normal.woff2';
import inter8 from '@fontsource/inter/files/inter-latin-800-normal.woff2';
import grotesk5 from '@fontsource/space-grotesk/files/space-grotesk-latin-500-normal.woff2';
import grotesk7 from '@fontsource/space-grotesk/files/space-grotesk-latin-700-normal.woff2';
import sora4 from '@fontsource/sora/files/sora-latin-400-normal.woff2';
import sora7 from '@fontsource/sora/files/sora-latin-700-normal.woff2';
import archivo5 from '@fontsource/archivo/files/archivo-latin-500-normal.woff2';
import archivo8 from '@fontsource/archivo/files/archivo-latin-800-normal.woff2';
import archivoBlack from '@fontsource/archivo-black/files/archivo-black-latin-400-normal.woff2';
import bebas from '@fontsource/bebas-neue/files/bebas-neue-latin-400-normal.woff2';
import manrope5 from '@fontsource/manrope/files/manrope-latin-500-normal.woff2';
import manrope7 from '@fontsource/manrope/files/manrope-latin-700-normal.woff2';
import playfair6 from '@fontsource/playfair-display/files/playfair-display-latin-600-normal.woff2';
import playfair7 from '@fontsource/playfair-display/files/playfair-display-latin-700-normal.woff2';
import mono5 from '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-500-normal.woff2';
import mono7 from '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2';

const FILES: Array<[string, string, string]> = [
  ['AVF Inter', inter4, '400'], ['AVF Inter', inter7, '700'], ['AVF Inter', inter8, '800'],
  ['AVF Space Grotesk', grotesk5, '500'], ['AVF Space Grotesk', grotesk7, '700'],
  ['AVF Sora', sora4, '400'], ['AVF Sora', sora7, '700'],
  ['AVF Archivo', archivo5, '500'], ['AVF Archivo', archivo8, '800'], ['AVF Archivo Black', archivoBlack, '400'],
  ['AVF Bebas Neue', bebas, '400'], ['AVF Manrope', manrope5, '500'], ['AVF Manrope', manrope7, '700'],
  ['AVF Playfair Display', playfair6, '600'], ['AVF Playfair Display', playfair7, '700'],
  ['AVF JetBrains Mono', mono5, '500'], ['AVF JetBrains Mono', mono7, '700'],
];
let started = false;
/** Registers every bundled face once (the render waits for them through delayRender inside loadFont). */
export function ensureFonts() {
  if (started || typeof document === 'undefined') return; started = true;
  // A face that fails is logged (the render log shows the browser console) and the text uses the defined
  // fallback stack (FONT_FALLBACK) — never a silent change of typography.
  for (const [family, url, weight] of FILES) void loadFont({family, url, weight}).catch((error: unknown) => {console.error(`[photo-film fonts] ${family} ${weight} failed to load (${error instanceof Error ? error.message : String(error)}); text falls back to ${FONT_FALLBACK}`);});
}
