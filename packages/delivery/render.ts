import {createHash} from 'node:crypto';
import {access, mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {AppError} from '../core/contracts.js';
import {managedBundleDirectory, validateLocalAssetUrl, videoCacheBytes} from '../renderer/render.js';
import type {DeliveryCompositionProps} from './contracts.js';

const bundles = new Map<string, Promise<string>>();
type Runtime = {managedRoot?: string; onCacheDirectory?: (directory: string) => void | Promise<void>};
async function localBundle(runtime: Runtime) {
  let directory = path.dirname(fileURLToPath(import.meta.url));
  try {await access(path.join(directory, 'index.tsx'));} catch {directory = path.resolve('packages/delivery');}
  const hash = createHash('sha256').update('delivery-remotion-4.0.529-v1');
  for (const file of ['index.tsx', 'composition.tsx', 'visual.ts', '../renderer/composition.tsx', '../renderer/layers.tsx', '../renderer/visual-state.ts', '../renderer/types.ts', '../renderer/graphics.tsx', '../scenes/scene.tsx', '../ingest/lookup.ts', '../ingest/model.ts']) hash.update(await readFile(path.join(directory, file)));
  const content = hash.digest('hex'), key = `${path.resolve(runtime.managedRoot ?? path.join(process.env.LOCALAPPDATA ?? os.tmpdir(), 'AlgonneyVideoFactory'))}:${content}`;
  let existing = bundles.get(key);
  if (existing) {
    try {await access(path.join(await existing, 'index.html'));}
    catch {bundles.delete(key); existing = undefined;}
  }
  if (!existing) {
    existing = (async () => {
      const {bundle} = await import('@remotion/bundler');
      const cache = await managedBundleDirectory(runtime.managedRoot, 'delivery', content, `process-${process.pid}`);
      await runtime.onCacheDirectory?.(cache);
      const url = await bundle({entryPoint: path.join(directory, 'index.tsx'), outDir: cache, publicDir: null, webpackOverride: config => ({...config, resolve: {...config.resolve, extensionAlias: {...config.resolve?.extensionAlias, '.js': ['.js', '.ts', '.tsx']}}})});
      const htmlPath = path.join(url, 'index.html'), html = await readFile(htmlPath, 'utf8');
      const csp = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http://127.0.0.1:*; media-src 'self' blob: http://127.0.0.1:*; connect-src 'self' http://127.0.0.1:*; font-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
      if (!/<head(?:\s[^>]*)?>/i.test(html)) throw new AppError('RENDER_CSP_FAILED', 'The local delivery bundle could not be restricted.');
      await writeFile(htmlPath, html.replace(/<head(?:\s[^>]*)?>/i, head => `${head}<meta http-equiv="Content-Security-Policy" content="${csp}">`));
      return url;
    })().catch(error => {bundles.delete(key); throw error;});
    bundles.set(key, existing);
  }
  const bundleDirectory = await existing; await runtime.onCacheDirectory?.(bundleDirectory); return bundleDirectory;
}
/**
 * Encoding of the composed frames (2026-10-01): PNG frames (lossless from Chrome; JPEG frames at quality 80 added block and
 * ringing artifacts around small text) tagged and converted as BT.709 limited range, like the master render. FINAL files use
 * CRF 16; INTERMEDIATE files (a cadence conversion follows) use CRF 10 so the one later encode starts from near-lossless frames.
 */
export const DELIVERY_ENCODE = {FINAL: {crf: 21, x264Preset: 'slow' as const}, INTERMEDIATE: {crf: 10, x264Preset: 'veryfast' as const}, imageFormat: 'png' as const, colorSpace: 'bt709' as const, version: 'delivery-encode-v4-crf21-slow'};
export async function renderDerived(props: DeliveryCompositionProps, outputPath: string, signal?: AbortSignal, onProgress?: (n: number) => void, runtime: Runtime = {}, encode: {quality?: 'FINAL' | 'INTERMEDIATE'; frameRange?: [number, number]; concurrency?: number} = {}) {
  if (signal?.aborted) throw new AppError('CANCELLED', 'Delivery preview cancelled.');
  for (const [id, value] of Object.entries(props.assetUrls)) if (new URL(validateLocalAssetUrl(value)).pathname.slice(1) !== id) throw new AppError('INVALID_RENDER_ASSET', 'The source URL does not match its opaque identity.');
  let browserExecutable: string | undefined;
  for (const candidate of ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe']) {try {await access(candidate); browserExecutable = candidate; break;} catch {/* No download fallback. */}}
  if (!browserExecutable) throw new AppError('BROWSER_MISSING', 'A local supported Chrome or Edge is required.', 503);
  // A 16:9 output of the whole master composition renders like the master itself: the 1280×720 canvas at Chrome's device
  // scale (sharp raster at the output size). The CSS-transform path measured ~10 % softer edges than the approved original.
  const d = props.delivery, scale = d.width / 1280;
  if (d.layout.mode === 'FIT_CONTEXT' && Math.abs(d.width * 9 - d.height * 16) <= 16 && Math.round(720 * scale) === d.height && scale >= 1) props = {...props, delivery: {...d, width: 1280, height: 720}, renderSize: {width: d.width, height: d.height}};
  const deviceScale = props.delivery.width === d.width ? 1 : scale;
  const serveUrl = await localBundle(runtime);
  const {selectComposition, renderMedia, makeCancelSignal} = await import('@remotion/renderer');
  const {cancel, cancelSignal} = makeCancelSignal(), abort = () => cancel();
  signal?.addEventListener('abort', abort, {once: true});
  try {
    if (signal?.aborted) throw new AppError('CANCELLED', 'Delivery preview cancelled.');
    const composition = await selectComposition({serveUrl, id: 'DeliveryPreview', inputProps: props, browserExecutable, timeoutInMilliseconds: 60_000});
    await renderMedia({composition, serveUrl, inputProps: props, outputLocation: outputPath, browserExecutable, codec: 'h264', pixelFormat: 'yuv420p', imageFormat: DELIVERY_ENCODE.imageFormat, colorSpace: DELIVERY_ENCODE.colorSpace, ...DELIVERY_ENCODE[encode.quality ?? 'FINAL'], ...(encode.frameRange ? {frameRange: encode.frameRange} : {}), scale: deviceScale, muted: true, concurrency: encode.concurrency ?? 2, offthreadVideoThreads: Math.max(2, Math.min(8, encode.concurrency ?? 2)), mediaCacheSizeInBytes: 128 * 1024 * 1024, offthreadVideoCacheSizeInBytes: videoCacheBytes(Object.values(props.assetSizes ?? {}), encode.concurrency ?? 2), hardwareAcceleration: 'disable', overwrite: false, licenseKey: null, isProduction: false, cancelSignal, timeoutInMilliseconds: 60_000, onProgress: event => onProgress?.(event.progress)});
    return {engineVersion: 'remotion-4.0.529', sourceMode: Object.keys(props.playbackMaps ?? {}).length ? 'VERIFIED_ORIGINAL_SOURCE_PROXIES' as const : 'ORIGINAL_SOURCE_ASSETS' as const};
  } finally {signal?.removeEventListener('abort', abort);}
}
