import {createHash, randomUUID} from 'node:crypto';
import {access, mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {Store} from '../core/store.js';
import {AppError} from '../core/contracts.js';
import {contained, hashFile, run, tools} from '../core/media.js';
import {managedBundleDirectory} from '../renderer/render.js';
import {scenarioDefinition, SCENARIO_VERSION, type ScenarioId, type Scene} from './catalog.js';

export interface FixtureMedia {path: string; name: string; sha256: string; expected: 'ACCEPT' | 'REJECT'; width: number; height: number; durationUs: number | null; audio: 'ABSENT'; firstPts: string | null; frameCount: number | null}
export interface ScenarioManifest {schemaVersion: '1.0'; evidenceClass: 'TEST_FIXTURE'; scenarioId: ScenarioId; definitionHash: string; createdAt: string; status: 'LOCAL_SYNTHETIC_SOURCE_GENERATED'; media: Array<Omit<FixtureMedia, 'path'>>; definition: ReturnType<typeof scenarioDefinition>; privacy: 'LOCAL_RAW_FIXTURE_NOT_APPROVED_FOR_EGRESS'; observations: 'EXPECTED_TEST_ORACLES_NOT_PROVIDER_INSPECTION'; ownerAcceptance: false; measuredOwnerTime: null; engine: {node: string; ffmpeg: string; remotion: '4.0.529'}; commands: Array<{executable: 'ffmpeg' | 'ffprobe'; args: string[]; exitStatus: 0}>}
type Options = {signal?: AbortSignal; onStage?: (stage: string) => void; onCacheDirectory?: (path: string) => void | Promise<void>; onDirectory?: (folderId: string) => void | Promise<void>};
const bundlePromises = new Map<string, Promise<string>>(), bundleRun = `process-${process.pid}-${randomUUID()}`;
async function sourceBundle(root: string, onCacheDirectory?: Options['onCacheDirectory']) {
  let directory = path.dirname(fileURLToPath(import.meta.url)); try {await access(path.join(directory, 'index.tsx'));} catch {directory = path.resolve('packages/fixtures');}
  const hash = createHash('sha256').update(`scenario-${SCENARIO_VERSION}-remotion-4.0.529`);
  for (const name of ['index.tsx', 'scene.tsx', 'catalog.ts']) hash.update(await readFile(path.join(directory, name)));
  const content = hash.digest('hex'), key = `${root}:${content}`; let promise = bundlePromises.get(key);
  if (promise) {try {await access(path.join(await promise, 'index.html'));} catch {bundlePromises.delete(key); promise = undefined;}}
  if (!promise) {
    promise = (async () => {
      const {bundle} = await import('@remotion/bundler'), output = await managedBundleDirectory(root, 'scenario-fixtures', content, bundleRun); await onCacheDirectory?.(output);
      const result = await bundle({entryPoint: path.join(directory, 'index.tsx'), publicDir: null, outDir: output, webpackOverride: config => ({...config, resolve: {...config.resolve, extensionAlias: {...config.resolve?.extensionAlias, '.js': ['.js', '.ts', '.tsx']}}})});
      const htmlPath = path.join(result, 'index.html'), html = await readFile(htmlPath, 'utf8');
      const csp = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' http://127.0.0.1:*; font-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
      if (!/<head(?:\s[^>]*)?>/i.test(html)) throw new AppError('FIXTURE_CSP_FAILED', 'Synthetic fixture bundle could not be restricted to local code.');
      await writeFile(htmlPath, html.replace(/<head(?:\s[^>]*)?>/i, head => `${head}<meta http-equiv="Content-Security-Policy" content="${csp}">`)); return result;
    })().catch(error => {bundlePromises.delete(key); throw error;}); bundlePromises.set(key, promise);
  }
  const result = await promise; await onCacheDirectory?.(result); return result;
}
async function localBrowser() {for (const candidate of ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe']) {try {await access(candidate); return candidate;} catch {/* Never download a browser. */}} throw new AppError('BROWSER_MISSING', 'Synthetic interface fixtures need a local Chrome or Edge.');}

/** Creates labelled local originals; no project import, approval, vision call or egress. */
export async function generateScenarioFixture(store: Store, scenario: ScenarioId, options: Options = {}) {
  const definition = scenarioDefinition(scenario), t = await tools('fixture'), folderId = `scenario-${randomUUID()}`;
  const staging = await contained(store.root, path.join(store.root, 'staging')), folderPath = path.join(staging, folderId);
  const media: FixtureMedia[] = [], commands: ScenarioManifest['commands'] = []; let completed = false, created = false;
  const execute = async (executable: 'ffmpeg' | 'ffprobe', args: string[], timeoutMs = 120_000) => {const result = await run(t[executable], args, {signal: options.signal, cwd: folderPath, timeoutMs}); commands.push({executable, args, exitStatus: 0}); return result;};
  try {
    await mkdir(folderPath); created = true; await contained(staging, folderPath);
    await options.onDirectory?.(folderId);
    const accepted = definition.clips.some(clip => clip.expected === 'ACCEPT'), serveUrl = accepted ? await sourceBundle(store.root, options.onCacheDirectory) : '', browserExecutable = accepted ? await localBrowser() : '';
    const {renderStill, selectComposition, makeCancelSignal} = await import('@remotion/renderer'); const stills = new Map<string, string>();
    const still = async (scene: Scene, width: number, height: number) => {
      const key = `${scene}-${width}-${height}`; if (stills.has(key)) return stills.get(key)!; if (options.signal?.aborted) throw new AppError('CANCELLED', 'Fixture generation cancelled.');
      const name = `scene-${key}.png`, props = {scene, width, height}, composition = await selectComposition({serveUrl, id: 'SyntheticSourceScene', inputProps: props, browserExecutable, timeoutInMilliseconds: 60_000});
      const {cancel, cancelSignal} = makeCancelSignal(), abort = () => cancel(); options.signal?.addEventListener('abort', abort, {once: true}); if (options.signal?.aborted) cancel();
      try {await renderStill({composition, serveUrl, inputProps: props, browserExecutable, output: path.join(folderPath, name), imageFormat: 'png', frame: 0, overwrite: false, timeoutInMilliseconds: 60_000, cancelSignal, licenseKey: null, isProduction: false});}
      finally {options.signal?.removeEventListener('abort', abort);}
      if (options.signal?.aborted) throw new AppError('CANCELLED', 'Fixture generation cancelled.'); stills.set(key, name); return name;
    };
    for (const [index, clip] of definition.clips.entries()) {
      options.onStage?.(`Generating TEST_FIXTURE ${definition.label}: source ${index + 1} of ${definition.clips.length}`);
      const name = `${clip.name}.${clip.clock === 'NATIVE_VFR_NONZERO' ? 'mkv' : 'mp4'}`, file = path.join(folderPath, name);
      if (clip.expected === 'REJECT') {await writeFile(file, 'TEST_FIXTURE: this is intentionally malformed media, not a container.\n', {flag: 'wx'}); media.push({path: file, name, sha256: await hashFile(file), expected: 'REJECT', width: clip.width, height: clip.height, durationUs: null, firstPts: null, frameCount: null, audio: 'ABSENT'}); continue;}
      const frames = [];
      for (const scene of clip.scenes) frames.push({name: await still(scene.scene, clip.width, clip.height), durationUs: scene.durationUs});
      if (clip.clock === 'NATIVE_VFR_NONZERO') {
        await execute('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', '-loop', '1', '-framerate', '10', '-i', frames[0].name, '-frames:v', '10', '-vf', 'settb=1/1000,setpts=if(lt(N\\,5)\\,N*100\\,(N-5)*200+500)+5000', '-fps_mode', 'passthrough', '-an', '-c:v', 'ffv1', '-threads', '2', '-n', name]);
      } else {
        const list = `sequence-${index}.txt`; await writeFile(path.join(folderPath, list), frames.map(frame => `file '${frame.name}'\nduration ${(frame.durationUs / 1e6).toFixed(6)}\n`).join('') + `file '${frames.at(-1)!.name}'\n`, {flag: 'wx'});
        await execute('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', '-f', 'concat', '-safe', '1', '-i', list, '-t', String(frames.reduce((n, f) => n + f.durationUs, 0) / 1e6), '-vf', `fps=${clip.fps}`, '-an', '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-map_metadata', '-1', '-movflags', '+faststart', '-n', name], 30 * 60_000);
      }
      const metadata = JSON.parse((await execute('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-count_frames', '-of', 'json', name])).stdout), video = metadata.streams?.find((s: {codec_type: string}) => s.codec_type === 'video');
      if (!video || video.width !== clip.width || video.height !== clip.height || metadata.streams.some((s: {codec_type: string}) => s.codec_type === 'audio')) throw new AppError('FIXTURE_VERIFICATION_FAILED', 'Synthetic source geometry or silence differs from its definition.');
      await execute('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', '-xerror', '-i', name, '-f', 'null', '-'], 30 * 60_000);
      const durationUs = clip.clock === 'CFR_ZERO' ? Math.round(Number(metadata.format.duration) * 1e6) : null;
      if (durationUs !== null && Math.abs(durationUs - frames.reduce((n, f) => n + f.durationUs, 0)) > Math.ceil(1e6 / clip.fps)) throw new AppError('FIXTURE_VERIFICATION_FAILED', 'Synthetic source duration differs from its definition.');
      media.push({path: file, name, sha256: await hashFile(file), expected: 'ACCEPT', width: clip.width, height: clip.height, durationUs, firstPts: video.start_pts === undefined ? null : String(video.start_pts), frameCount: Number(video.nb_read_frames) || null, audio: 'ABSENT'});
    }
    const manifest: ScenarioManifest = {schemaVersion: '1.0', evidenceClass: 'TEST_FIXTURE', scenarioId: definition.id, definitionHash: createHash('sha256').update(JSON.stringify({version: SCENARIO_VERSION, definition})).digest('hex'), createdAt: new Date().toISOString(), status: 'LOCAL_SYNTHETIC_SOURCE_GENERATED', definition, media: media.map(({path: _path, ...file}) => file), privacy: 'LOCAL_RAW_FIXTURE_NOT_APPROVED_FOR_EGRESS', observations: 'EXPECTED_TEST_ORACLES_NOT_PROVIDER_INSPECTION', ownerAcceptance: false, measuredOwnerTime: null, engine: {node: process.version, ffmpeg: t.version, remotion: '4.0.529'}, commands};
    if (definition.sidecarPresent) await writeFile(path.join(folderPath, 'events.json'), JSON.stringify({evidenceClass: 'TEST_FIXTURE', timingKind: 'SYNTHETIC_CONTROLLED_CLOCK', timingPrecision: 'NOMINAL_SCENE_TIMES_NOT_NATIVE_EVENT_CALIBRATION', exactEventTargeting: false, events: definition.events}, null, 2), {flag: 'wx'});
    if (scenario === 'arabic_subtitles') await writeFile(path.join(folderPath, 'arabic.visual-fixture.vtt'), 'WEBVTT\n\nTEST_VISUAL_CUE_NOT_MEASURED_SPEECH\n00:00:00.000 --> 00:00:06.000\nراجع السياق قبل تفسير النتيجة. هذا مثال اصطناعي.\n', {flag: 'wx'});
    await writeFile(path.join(folderPath, 'manifest.partial.json'), JSON.stringify(manifest, null, 2) + '\n', {flag: 'wx'}); const manifestPath = path.join(folderPath, 'manifest.json'); await rename(path.join(folderPath, 'manifest.partial.json'), manifestPath); completed = true;
    return {folderId, folderPath, manifestPath, manifest, media};
  } finally {if (!completed && created) {const verified = await contained(staging, folderPath); if (path.basename(verified) !== folderId) throw new AppError('UNSAFE_PATH', 'Unexpected synthetic fixture cleanup target.'); await rm(verified, {recursive: true, force: true});}}
}
