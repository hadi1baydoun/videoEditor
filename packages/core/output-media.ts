import {spawn, execFile} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {access, mkdir, readdir, rm, stat, statfs, writeFile} from 'node:fs/promises';
import {cpus, freemem, totalmem} from 'node:os';
import {join} from 'node:path';
import {AppError} from './contracts.js';
import type {Store} from './store.js';
import {commitFile, contained, hashFile, probe, tools, writableDirectory} from './media.js';
import {renderConcurrency, calibrationFor, cadenceOf, ENHANCE_VERSION, enhancementParams, isMasterAspect, readEnhanced, readOutputSettings, resolveOutput, saveCalibration, saveEnhanced, type EnhancedRecord, type EnhancementParams, type OutputSettings, type StageCalibration} from './output-settings.js';
import {compareFrames, readRaw, splitYuv, summarize, temporal, QUALITY_ALGORITHM, QUALITY_LIMITS, type FrameComparison, type Plane, type QualityResult, type Yuv} from './visual-quality.js';

/**
 * Local video enhancement and finishing, v2. Zero AI tokens, no network, nothing uploaded.
 *
 * Order of work, so generated graphics stay crisp and every lossy step happens once:
 * 1. ANALYZE — per recorded source, on frames the edit actually shows, at the size they are shown: measure noise and try
 *    bounded sharpening strengths; keep the strongest one that adds no halos, clipped strokes, changed text structure, color
 *    shift or flicker (none at all if the footage is already sharp). Learned restoration is tried on sample frames and kept
 *    only if it reproduces the original text and numbers when scaled back down.
 * 2. SOURCE — that treatment applied to the recorded footage only (unique 30 fps frames of the playback proxy, before any
 *    caption, logo, highlight, privacy mask or cleanup patch is drawn), encoded near-lossless (CRF 12).
 * 3. RENDER — the composition at the output size from those pixels: captions and graphics are drawn at output resolution on
 *    top and are never filtered (delivery, PNG frames, BT.709).
 * 4. CADENCE — only when another frame rate was chosen: one final encode from the near-lossless render.
 * 5. QUALITY — the finished file compared with the approved original at matching moments; problems are flagged, never hidden.
 * Sharpening and denoising are finishing, not restoration: they make existing edges clearer and cannot recover detail the
 * recording never had. Learned restoration (Real-ESRGAN) can invent plausible detail, which is why it is checked against the
 * original and refused for text and numbers it would change. Missing information cannot be guaranteed recoverable.
 */
const MiB = 1024 * 1024;
export const BT709 = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'] as const;
/** Converts any input (e.g. v1's full-range BT.601 JPEG-sourced files) to BT.709 limited range and drops ICC side data. */
export const TO_BT709 = 'scale=in_range=auto:out_range=tv:in_color_matrix=auto:out_color_matrix=bt709,sidedata=mode=delete:type=ICC_PROFILE';
const threads = () => Math.min(4, Math.max(2, cpus().length - 2));

/** FFmpeg with -progress: reports 0–1 from out_time against the known duration, honours cancellation, keeps the stderr tail. */
export function ffmpegWithProgress(ffmpeg: string, args: string[], durationUs: number, signal: AbortSignal | undefined, onProgress: (p: number) => void) {
  return new Promise<{peakRssBytes: number | null; elapsedMs: number}>((resolve, reject) => {
    const began = Date.now(), child = spawn(ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-progress', 'pipe:1', '-nostats', ...args], {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    let error = '', buffer = '', peak: number | null = null;
    const abort = () => child.kill(); signal?.addEventListener('abort', abort, {once: true});
    // Peak working set of the FFmpeg process, sampled every second where Windows reports it (no admin rights needed).
    const sampler = process.platform === 'win32' ? setInterval(() => {execFile('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${child.pid} -ErrorAction SilentlyContinue).PeakWorkingSet64`], {windowsHide: true, timeout: 4000}, (_e, out) => {const n = Number(String(out).trim()); if (Number.isFinite(n) && n > 0) peak = Math.max(peak ?? 0, n);});}, 1000) : null;
    child.stdout.on('data', (chunk: Buffer) => {buffer += chunk.toString(); const lines = buffer.split(/\r?\n/); buffer = lines.pop() ?? ''; for (const line of lines) {const m = /^out_time_us=(\d+)/.exec(line); if (m && durationUs > 0) onProgress(Math.min(1, Number(m[1]) / durationUs));}});
    child.stderr.on('data', (chunk: Buffer) => {error = (error + chunk.toString()).slice(-1500);});
    child.on('error', reject);
    child.on('close', code => {if (sampler) clearInterval(sampler); signal?.removeEventListener('abort', abort); if (signal?.aborted) reject(new AppError('CANCELLED', 'Cancelled.')); else if (code !== 0) reject(new AppError('FFMPEG_FAILED', `FFmpeg failed: ${error.trim().split(/\r?\n/).slice(-2).join(' ') || `exit code ${code}`}`)); else resolve({peakRssBytes: peak, elapsedMs: Date.now() - began});});
  });
}
function exec(cmd: string, args: string[], timeout = 10_000) {return new Promise<{code: number; out: string; err: string}>(resolve => execFile(cmd, args, {windowsHide: true, timeout, maxBuffer: 8 * MiB}, (e, out, err) => resolve({code: e ? (typeof (e as {code?: unknown}).code === 'number' ? (e as {code: number}).code : 1) : 0, out: String(out ?? ''), err: String(err ?? '')})));}
/** Bytes estimate for disk reserves at a given bits-per-pixel and frame rate. */
const estimateBytes = (width: number, height: number, durationUs: number, bitsPerPixel: number, fps = 30) => Math.ceil(width * height * fps * durationUs / 1e6 * bitsPerPixel / 8);
async function freeBytes(root: string) {const fs = await statfs(root); return fs.bavail * fs.bsize;}
async function requireSpace(root: string, needed: number, what: string) {
  const free = await freeBytes(root), reserve = 1536 * MiB;
  if (free < needed + reserve) throw new AppError('DISK_RESERVE_REQUIRED', `${what} needs about ${Math.ceil(needed / MiB)} MB plus a ${reserve / MiB} MB reserve; ${Math.floor(free / MiB)} MB are free in ${root}. Free disk space or choose a lower resolution.`, 409);
}
async function strictDecode(ffmpeg: string, file: string, signal?: AbortSignal) {
  const r = await new Promise<{code: number | null; e: string}>((resolve, reject) => {const c = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-xerror', '-err_detect', 'explode', '-i', file, '-f', 'null', '-'], {windowsHide: true}); let e = ''; const abort = () => c.kill(); signal?.addEventListener('abort', abort, {once: true}); c.stderr.on('data', d => {e = (e + d).slice(-600);}); c.on('error', reject); c.on('close', code => {signal?.removeEventListener('abort', abort); resolve({code, e});});});
  if (signal?.aborted) throw new AppError('CANCELLED', 'Cancelled.');
  if (r.code !== 0) throw new AppError('DECODE_CHECK_FAILED', `The file did not decode cleanly: ${r.e.trim().slice(-200)}`);
}
/** Exact audio identity: the AAC packets, copied, hashed by FFmpeg (no decode differences). */
async function audioPacketHash(ffmpeg: string, file: string) {const r = await exec(ffmpeg, ['-hide_banner', '-v', 'error', '-i', file, '-map', '0:a:0?', '-vn', '-c:a', 'copy', '-f', 'hash', '-hash', 'sha256', '-'], 600_000); return /SHA256=([a-f0-9]{64})/i.exec(r.out)?.[1]?.toLowerCase() ?? null;}
/** The actual properties of a finished file, as recorded in provenance. */
export async function fileProperties(file: string, signal?: AbortSignal) {
  const info = await probe(file, signal), v = (info.raw.streams as Array<Record<string, unknown>>).find(s => s.codec_type === 'video') ?? {}, a = (info.raw.streams as Array<Record<string, unknown>>).find(s => s.codec_type === 'audio');
  return {width: info.width, height: info.height, durationUs: info.durationUs, codec: String(v.codec_name ?? ''), pixelFormat: String(v.pix_fmt ?? ''), colorRange: String(v.color_range ?? 'unknown'), colorSpace: String(v.color_space ?? 'unknown'), colorPrimaries: String(v.color_primaries ?? 'unknown'), colorTransfer: String(v.color_transfer ?? 'unknown'), frameRate: String(v.avg_frame_rate ?? ''), frames: Number(v.nb_frames ?? NaN), bitRate: Number(v.bit_rate ?? NaN), audio: a ? {codec: String(a.codec_name ?? ''), sampleRate: Number(a.sample_rate ?? NaN), channels: Number(a.channels ?? NaN)} : null, iccProfile: JSON.stringify(v.side_data_list ?? []).includes('ICC')};
}
export type FileProperties = Awaited<ReturnType<typeof fileProperties>>;

// ── Capabilities ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export const RESTORE_BACKEND = {exe: 'tools/restoration/realesrgan-ncnn-vulkan.exe', model: 'realesr-animevideov3', scale: 2, release: 'Real-ESRGAN ncnn-vulkan v0.2.5.0 (20220424)', source: 'https://github.com/xinntao/Real-ESRGAN/releases/tag/v0.2.5.0', license: 'BSD-3-Clause'} as const;
interface Capabilities {checkedAt: string; ffmpeg: {version: string; libx264: boolean; hardwareEncoders: string[]; workingHardwareEncoder: string | null; filters: Record<string, boolean>}; renderer: {engine: string; browser: string | null; hardwareAcceleration: 'disabled (software rendering)'}; gpu: {names: string[]; detected: boolean; note: string}; restoration: {available: boolean; backend: string; model: string; exeSha256: string | null; modelSha256: string | null; note: string}}
let capabilities: {at: number; value: Capabilities} | null = null;
export async function detectCapabilities(): Promise<Capabilities> {
  if (capabilities && Date.now() - capabilities.at < 10 * 60_000) return capabilities.value;
  const t = await tools();
  const [encoders, filters] = await Promise.all([exec(t.ffmpeg, ['-hide_banner', '-encoders']), exec(t.ffmpeg, ['-hide_banner', '-filters'])]);
  let browser: string | null = null; for (const c of ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe']) {try {await access(c); browser = c; break;} catch {/* next */}}
  const gpuOut = process.platform === 'win32' ? (await exec('powershell.exe', ['-NoProfile', '-Command', '(Get-CimInstance Win32_VideoController).Name'])).out : '';
  const names = gpuOut.split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 4);
  const hardware = ['h264_qsv', 'h264_nvenc', 'h264_amf'].filter(e => new RegExp(`\\b${e}\\b`).test(encoders.out));
  // A listed hardware encoder only counts when a 0.2 s test encode actually succeeds on this PC.
  let working: string | null = null; for (const e of hardware) if ((await exec(t.ffmpeg, ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=256x256:d=0.2', '-c:v', e, '-f', 'null', '-'], 15_000)).code === 0) {working = e; break;}
  const exe = join(process.cwd(), RESTORE_BACKEND.exe), model = join(process.cwd(), 'tools', 'restoration', 'models', `${RESTORE_BACKEND.model}-x${RESTORE_BACKEND.scale}.bin`);
  let exeSha: string | null = null, modelSha: string | null = null; try {await access(exe); await access(model); exeSha = await hashFile(exe); modelSha = await hashFile(model);} catch {/* not installed */}
  const value: Capabilities = {checkedAt: new Date().toISOString(),
    ffmpeg: {version: t.version, libx264: /\blibx264\b/.test(encoders.out), hardwareEncoders: hardware, workingHardwareEncoder: working, filters: Object.fromEntries(['scale', 'hqdn3d', 'cas', 'minterpolate', 'sidedata'].map(f => [f, new RegExp(`\\s${f}\\s`).test(filters.out)]))},
    renderer: {engine: 'Remotion 4.0.529 (Chrome, software rendering)', browser, hardwareAcceleration: 'disabled (software rendering)'},
    gpu: {names, detected: names.length > 0, note: working ? `Rendering runs on the CPU (Chrome software rendering). The final encode can use ${working} (GPU) when "GPU" is chosen; learned restoration uses the GPU through Vulkan.` : 'Rendering and encoding run on the CPU; no working hardware encoder was found.'},
    restoration: {available: !!exeSha, backend: RESTORE_BACKEND.release, model: `${RESTORE_BACKEND.model}-x${RESTORE_BACKEND.scale}`, exeSha256: exeSha, modelSha256: modelSha, note: exeSha ? 'Installed locally (tools/restoration). Used only when its result keeps text and numbers intact.' : 'Not installed: place realesrgan-ncnn-vulkan.exe and its models in tools/restoration to enable learned restoration.'}};
  capabilities = {at: Date.now(), value}; return value;
}
/** Encoder arguments. Intermediates always use libx264 (near-lossless); the final encode may use a verified hardware encoder. */
async function encoderArgs(role: 'FINAL' | 'INTERMEDIATE', acceleration: 'CPU' | 'GPU' = 'CPU') {
  if (role === 'FINAL' && acceleration === 'GPU') {const caps = await detectCapabilities(); const e = caps.ffmpeg.workingHardwareEncoder; if (!e) throw new AppError('GPU_ENCODER_UNAVAILABLE', 'No working hardware encoder was found on this PC; choose CPU.', 409);
    return {name: e, args: e === 'h264_qsv' ? ['-c:v', 'h264_qsv', '-preset', 'veryslow', '-global_quality', '23', '-look_ahead', '1'] : e === 'h264_nvenc' ? ['-c:v', 'h264_nvenc', '-preset', 'p6', '-rc', 'vbr', '-cq', '24', '-b:v', '0'] : ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', '23', '-qp_p', '25']};}
  return role === 'FINAL' ? {name: 'libx264', args: ['-c:v', 'libx264', '-preset', 'slow', '-crf', '21', '-threads', String(threads())]} : {name: 'libx264', args: ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '10', '-threads', String(threads())]};
}

// ── Geometry: how large the recorded footage appears in the output ──────────────────────────────────────────────────────────
/**
 * The 1280×720 canvas is semantic (layout, text, the compiler's geometry); pixels follow the output. A source of sw×sh fits the
 * canvas at min(1280/sw, 720/sh) and the canvas fills the output at min(W/1280, H/720), so one source pixel covers
 * `displayScale` output pixels at zoom 1. Enhanced footage is prepared at that raster (Lanczos, at most 2×, never smaller than
 * the source) so Chrome draws it without a further enlargement; coordinates stay semantic.
 */
export function displayRaster(source: {width: number; height: number}, output: {width: number; height: number}) {
  const fit = Math.min(1280 / source.width, 720 / source.height), canvas = Math.min(output.width / 1280, output.height / 720), displayScale = fit * canvas;
  let factor = Math.max(1, Math.min(2, displayScale)); if (factor < 1.05) factor = 1;
  factor = Math.min(factor, Math.sqrt(3840 * 2160 / (source.width * source.height)));
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  return {displayScale: Math.round(displayScale * 1000) / 1000, factor: Math.round(factor * 1000) / 1000, width: factor === 1 ? source.width : even(source.width * factor), height: factor === 1 ? source.height : even(source.height * factor)};
}

// ── Treatment analysis ───────────────────────────────────────────────────────────────────────────────────────────────────────
export const ANALYSIS_ALGORITHM = 'treatment-v1';
export interface SourceDecision {
  assetId: string; proxySha256: string; source: {width: number; height: number}; raster: ReturnType<typeof displayRaster>;
  noise: {sigma: number; threshold: number; decision: 'APPLIED' | 'NOT_NEEDED' | 'OFF' | 'REJECTED'; spatialLuma: number; spatialChroma: number; temporal: number; reason: string};
  sharpen: {limit: number; chosen: number; tried: Array<{strength: number; flags: string[]; edgeChangePct: number | null}>; reason: string};
  restoration: null | {attempted: boolean; accepted: boolean; model: string; reason: string; worstBlockSsim?: number; meanBlockSsim?: number; framesChecked?: number};
  method: 'NONE' | 'FINISH' | 'RESTORE';
  /** Complete FFmpeg filter arguments applied to the footage (after restoration, if any). Empty when nothing is applied. */
  filter: string; patchFilter: string | null; moments: number[];
}
export interface Treatment {algorithm: typeof ANALYSIS_ALGORITHM; quality: typeof QUALITY_ALGORITHM; params: EnhancementParams; output: {width: number; height: number}; sources: SourceDecision[]; analyzedAt: string; elapsedMs: number; engine: {ffmpeg: string; restoration: string | null}}
/** Immerkær noise estimate on low-gradient pixels (text edges excluded): standard deviation in 8-bit levels. */
export function noiseSigma(p: Plane) {
  const {width: W, height: H, data: d} = p; let sum = 0, n = 0;
  for (let y = 1; y < H - 1; y += 2) for (let x = 1; x < W - 1; x += 2) {
    const i = y * W + x, g = Math.abs(d[i + 1] - d[i - 1]) + Math.abs(d[i + W] - d[i - W]); if (g > 12) continue;
    sum += Math.abs(d[i - W - 1] - 2 * d[i - W] + d[i - W + 1] - 2 * d[i - 1] + 4 * d[i] - 2 * d[i + 1] + d[i + W - 1] - 2 * d[i + W] + d[i + W + 1]); n++;
  }
  return n ? Math.round(Math.sqrt(Math.PI / 2) * sum / (6 * n) * 100) / 100 : 0;
}
const NOISE_THRESHOLD = 2.0;
const sharpenFilter = (s: number) => s > 0 ? `cas=strength=${s.toFixed(2)}:planes=1` : '';
const denoiseFilter = (n: SourceDecision['noise']) => n.decision === 'APPLIED' ? `hqdn3d=luma_spatial=${n.spatialLuma}:chroma_spatial=${n.spatialChroma}:luma_tmp=${n.temporal}:chroma_tmp=${n.temporal}` : '';
const scaleFilter = (r: SourceDecision['raster'], s: {width: number; height: number}) => r.width !== s.width || r.height !== s.height ? `scale=${r.width}:${r.height}:flags=lanczos+accurate_rnd+full_chroma_int` : '';
const chain = (...parts: string[]) => parts.filter(Boolean).join(',');
/** Proxy times the edit shows from this source: middle points of its longest clips (up to `count`), spread over the edit. */
function analysisMoments(clips: Array<{assetId: string; inUs: number; outUs: number; kind?: string}>, assetId: string, durationUs: number, count = 6) {
  const own = clips.filter(c => c.assetId === assetId && c.outUs > c.inUs).sort((a, b) => (b.outUs - b.inUs) - (a.outUs - a.inUs)).slice(0, count);
  return [...new Set(own.map(c => Math.max(0, Math.min(durationUs - 400_000, Math.round((c.inUs + c.outUs) / 2)))))].sort((a, b) => a - b);
}
async function proxyFrames(ffmpeg: string, path: string, atUs: number, vf: string, w: number, h: number, n: number, signal?: AbortSignal) {
  return (await readRaw(ffmpeg, ['-ss', (atUs / 1e6).toFixed(3), '-i', path, '-frames:v', String(n), '-vf', chain(vf, 'scale=out_range=pc', 'format=yuv444p')], w * h * 3, signal, n)).map(f => splitYuv(f, w, h));
}
/**
 * Decides, per source the edit uses, what (if anything) to apply. Deterministic for the same proxy, output size, settings and
 * engine versions. The strongest strength that passes every check is kept; the limit is the preset's (or the owner's) maximum.
 */
export async function analyzeTreatment(store: Store, projectId: string, input: {clips: Array<{assetId: string; inUs: number; outUs: number}>; usedAssetIds: string[]; output: {width: number; height: number}; params: EnhancementParams}, signal?: AbortSignal, onStage: (s: string) => void = () => {}): Promise<Treatment> {
  const began = Date.now(), t = await tools(), caps = await detectCapabilities(), sources: SourceDecision[] = [];
  for (const [k, assetId] of input.usedAssetIds.entries()) {
    const source = store.sources(projectId).find(s => s.id === assetId);
    if (!source?.playbackId || !source.normalization) throw new AppError('SOURCE_NORMALIZATION_REQUIRED', 'Prepare the playback proxy of every recording first.', 409);
    const proxy = store.asset(source.playbackId), path = await contained(join(store.root, 'assets'), proxy.path), size = {width: source.normalization.manifest.proxy.width, height: source.normalization.manifest.proxy.height};
    const raster = displayRaster(size, input.output), moments = analysisMoments(input.clips, assetId, source.durationUs);
    const label = `Analyzing recording ${k + 1} of ${input.usedAssetIds.length}`;
    const scale = scaleFilter(raster, size), W = raster.width, H = raster.height;
    const base: Yuv[][] = [];
    for (const [i, at] of moments.entries()) {base.push(await proxyFrames(t.ffmpeg, path, at, scale || 'null', W, H, 3, signal)); onStage(`${label} · reading frames · ${Math.round((i + 1) / moments.length * 30)} %`);}
    // Noise: the median moment's estimate (one noisy scene does not decide for the whole recording).
    const sigmas = base.map(f => noiseSigma(f[0].y)).sort((a, b) => a - b), sigma = sigmas[Math.floor(sigmas.length / 2)] ?? 0;
    const p = input.params, wantDenoise = p.denoise === 'ON' || (p.denoise === 'AUTO' && sigma >= NOISE_THRESHOLD);
    const noise: SourceDecision['noise'] = {sigma, threshold: NOISE_THRESHOLD, decision: p.denoise === 'OFF' ? 'OFF' : wantDenoise ? 'APPLIED' : 'NOT_NEEDED', spatialLuma: 0, spatialChroma: 0, temporal: 0, reason: ''};
    if (wantDenoise) {
      // Spatial only: temporal averaging smears changing numbers, scrolling text and the cursor (trails) and is not reset at cuts.
      noise.spatialLuma = Math.round(Math.min(4, Math.max(1, sigma * 0.8)) * 10) / 10; noise.spatialChroma = Math.round(noise.spatialLuma * 0.75 * 10) / 10;
      const trial: FrameComparison[] = []; for (const [i, at] of moments.entries()) {const out = await proxyFrames(t.ffmpeg, path, at, chain(scale, denoiseFilter(noise)), W, H, 3, signal); trial.push(...base[i].map((b, j) => compareFrames(b, out[j])));}
      const r = summarize(trial, null);
      if (r.flags.includes('STRUCTURE_CHANGED')) {noise.decision = 'REJECTED'; noise.reason = `Denoising at ${noise.spatialLuma} changed text structure (worst block ${r.structure.worstBlockSsim}); not applied.`; noise.spatialLuma = 0; noise.spatialChroma = 0;}
      else noise.reason = p.denoise === 'ON' ? `Denoise requested: spatial ${noise.spatialLuma}/${noise.spatialChroma}, temporal 0 (measured noise ${sigma}).` : `Measured noise ${sigma} ≥ ${NOISE_THRESHOLD}: spatial ${noise.spatialLuma}/${noise.spatialChroma}, temporal 0.`;
    } else noise.reason = p.denoise === 'OFF' ? 'Denoise is off.' : `Measured noise ${sigma} is below ${NOISE_THRESHOLD}: clean screen footage is not denoised.`;
    onStage(`${label} · testing sharpening · 40 %`);
    // Sharpening: strongest bounded strength without artifacts, measured against the untouched frames at the display raster.
    const limit = Math.min(1, p.sharpen), tried: SourceDecision['sharpen']['tried'] = [];
    let chosen = 0, reason = limit > 0 ? '' : 'Sharpening limit is 0.';
    for (const strength of [1, 0.75, 0.5, 0.25].map(f => Math.round(limit * f * 100) / 100).filter((s, i, a) => s >= 0.05 && a.indexOf(s) === i)) {
      const frames: FrameComparison[] = [], before: Plane[] = [], after: Plane[] = [];
      for (const [i, at] of moments.entries()) {const out = await proxyFrames(t.ffmpeg, path, at, chain(scale, denoiseFilter(noise), sharpenFilter(strength)), W, H, 3, signal); frames.push(...base[i].map((b, j) => compareFrames(b, out[j]))); before.push(...base[i].map(f => f.y)); after.push(...out.map(f => f.y));}
      // Without the denoise step the comparison isolates sharpening; with it, flat-area noise is expected to fall.
      const r = summarize(frames, temporal(before, after)), flags = r.flags.filter(f => !(noise.decision === 'APPLIED' && f === 'STRUCTURE_CHANGED' && r.structure.worstBlockSsim > 0.6));
      tried.push({strength, flags, edgeChangePct: r.edgeStatisticChangePct});
      onStage(`${label} · testing sharpening ${strength} · ${40 + tried.length * 12} %`);
      if (!flags.length) {
        if (r.edgeStatisticChangePct !== null && r.edgeStatisticChangePct < 2) {reason = `Already sharp: the strongest clean strength (${strength}) changes the edge statistic by only ${r.edgeStatisticChangePct} %, so no sharpening is applied.`; chosen = 0;}
        else {chosen = strength; reason = strength === limit ? `Strength ${strength} (the limit) passed every check.` : `Lowered from ${limit} to ${strength}: stronger settings caused ${tried.filter(x => x.flags.length).map(x => `${x.flags.join('+').toLowerCase()} at ${x.strength}`).join(', ')}.`;}
        break;
      }
    }
    if (limit > 0 && !reason) reason = `Every strength up to ${limit} caused artifacts (${tried.map(x => `${x.flags.join('+').toLowerCase()} at ${x.strength}`).join(', ')}); no sharpening is applied.`;
    // Learned restoration: tried on three sample frames, accepted only if it reproduces the original when scaled back down.
    let restoration: SourceDecision['restoration'] = null, method: SourceDecision['method'] = chosen > 0 || noise.decision === 'APPLIED' || scale ? 'FINISH' : 'NONE';
    if (p.method === 'RESTORE') {
      if (!caps.restoration.available) restoration = {attempted: false, accepted: false, model: caps.restoration.model, reason: caps.restoration.note};
      else if (raster.displayScale <= 1.05) restoration = {attempted: false, accepted: false, model: caps.restoration.model, reason: `This recording is shown at ${raster.displayScale}× its own pixels at ${input.output.width} × ${input.output.height}; restoration cannot add visible detail here. Finishing is used.`};
      else {onStage(`${label} · checking learned restoration · 85 %`); restoration = await checkRestoration(store, path, moments, size, signal);}
      if (restoration.accepted) method = 'RESTORE';
    }
    const patchFactor = raster.width / size.width;
    const filter = method === 'NONE' ? '' : chain(method === 'RESTORE' ? '' : scale, denoiseFilter(noise), sharpenFilter(chosen));
    sources.push({assetId, proxySha256: proxy.sha256, source: size, raster, noise, sharpen: {limit, chosen, tried, reason}, restoration, method, filter, patchFilter: method === 'NONE' ? null : chain(patchFactor !== 1 ? `scale=iw*${patchFactor.toFixed(4)}:ih*${patchFactor.toFixed(4)}:flags=lanczos+accurate_rnd+full_chroma_int` : '', sharpenFilter(chosen)) || null, moments});
  }
  return {algorithm: ANALYSIS_ALGORITHM, quality: QUALITY_ALGORITHM, params: input.params, output: input.output, sources, analyzedAt: new Date().toISOString(), elapsedMs: Date.now() - began, engine: {ffmpeg: t.version, restoration: caps.restoration.available ? `${caps.restoration.backend} ${caps.restoration.model} exe:${caps.restoration.exeSha256?.slice(0, 16)} model:${caps.restoration.modelSha256?.slice(0, 16)}` : null}};
}

// ── Learned restoration (Real-ESRGAN, local, opt-in) ─────────────────────────────────────────────────────────────────────────
/** Strict consistency limits: restored frames scaled back to the source size must reproduce its text blocks. */
const RESTORE_LIMITS = {worstBlockSsim: 0.9, meanBlockSsim: 0.97} as const;
export async function runRestoration(inDir: string, outDir: string, signal?: AbortSignal, onProgress?: (done: number) => void, scale: 2 | 3 | 4 = RESTORE_BACKEND.scale) {
  const exe = join(process.cwd(), RESTORE_BACKEND.exe), models = join(process.cwd(), 'tools', 'restoration', 'models');
  await mkdir(outDir, {recursive: true});
  return new Promise<void>((resolve, reject) => {
    const child = spawn(exe, ['-i', inDir, '-o', outDir, '-n', RESTORE_BACKEND.model, '-s', String(scale), '-m', models, '-f', 'png', '-j', '1:2:1'], {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    let error = ''; const abort = () => child.kill(); signal?.addEventListener('abort', abort, {once: true});
    const poll = onProgress ? setInterval(() => {void readdir(outDir).then(f => onProgress(f.length), () => {});}, 2000) : null;
    child.stderr.on('data', (c: Buffer) => {error = (error + c.toString()).slice(-800);});
    child.on('error', reject);
    child.on('close', code => {if (poll) clearInterval(poll); signal?.removeEventListener('abort', abort); if (signal?.aborted) reject(new AppError('CANCELLED', 'Cancelled.')); else if (code !== 0) reject(new AppError('RESTORATION_FAILED', `Real-ESRGAN failed: ${error.trim().split(/\r?\n/).filter(l => !/%$/.test(l.trim())).slice(-2).join(' ') || `exit code ${code}`}`)); else resolve();});
  });
}
export async function checkRestoration(store: Store, path: string, moments: number[], size: {width: number; height: number}, signal?: AbortSignal): Promise<NonNullable<SourceDecision['restoration']>> {
  const t = await tools(), caps = await detectCapabilities(), work = join(store.root, 'cache', `restore-check-${randomUUID()}`); await writableDirectory(store, work);
  try {
    const pick = moments.slice(0, 3), inDir = join(work, 'in'), outDir = join(work, 'out'); await mkdir(inDir, {recursive: true});
    for (const [i, at] of pick.entries()) {const r = await exec(t.ffmpeg, ['-hide_banner', '-v', 'error', '-ss', (at / 1e6).toFixed(3), '-i', path, '-frames:v', '1', '-y', join(inDir, `f${i}.png`)], 60_000); if (r.code !== 0) throw new AppError('SAMPLE_FAILED', 'A restoration sample frame could not be read.');}
    await runRestoration(inDir, outDir, signal);
    const frames: FrameComparison[] = [];
    for (const i of pick.keys()) {
      const read = async (file: string, vf: string) => splitYuv((await readRaw(t.ffmpeg, ['-i', file, '-vf', chain(vf, 'scale=out_range=pc', 'format=yuv444p')], size.width * size.height * 3, signal, 1))[0], size.width, size.height);
      frames.push(compareFrames(await read(join(inDir, `f${i}.png`), 'null'), await read(join(outDir, `f${i}.png`), `scale=${size.width}:${size.height}:flags=area`)));
    }
    const r = summarize(frames, null), worst = r.structure.worstBlockSsim, mean = r.structure.meanBlockSsim;
    const accepted = worst >= RESTORE_LIMITS.worstBlockSsim && mean >= RESTORE_LIMITS.meanBlockSsim && !r.flags.includes('COLOR_SHIFT');
    return {attempted: true, accepted, model: caps.restoration.model, worstBlockSsim: worst, meanBlockSsim: mean, framesChecked: pick.length,
      reason: accepted ? `Scaled back down, the restored frames match the recording's text and numbers (worst block ${worst}, mean ${mean}).` : `Refused: scaled back down, the restored frames no longer match the recording's text and numbers (worst block ${worst}, mean ${mean}; required ≥ ${RESTORE_LIMITS.worstBlockSsim} and ≥ ${RESTORE_LIMITS.meanBlockSsim}${r.flags.includes('COLOR_SHIFT') ? '; colors shifted' : ''}). Letters or digits could be changed, so the conservative finishing path is used instead.`};
  } finally {await rm(work, {recursive: true, force: true}).catch(() => {});}
}

// ── Enhanced source footage ──────────────────────────────────────────────────────────────────────────────────────────────────
export interface SourceVariantRef {assetId: string; sha256: string; width: number; height: number; key: string; patchFilter?: string}
export const variantKey = (d: SourceDecision, engine: Treatment['engine'], ranges?: Array<[number, number]>) => `VARIANT:${d.proxySha256}:${d.raster.width}x${d.raster.height}:${d.method}:${createHash('sha256').update(JSON.stringify({filter: d.filter, restoration: d.method === 'RESTORE' ? d.restoration?.model : null, engine, version: ENHANCE_VERSION, ranges: ranges ?? null})).digest('hex').slice(0, 32)}`;
/**
 * Builds the enhanced footage of one source: the playback proxy's frames (same count, same clock), treated, at the display
 * raster, encoded near-lossless. With `ranges` (source µs) only those spans are treated (sample comparisons); outside them the
 * frames are only scaled, so the file still matches the proxy clock exactly. Cached by proxy hash, filter, raster and engine.
 */
export async function buildSourceVariant(store: Store, projectId: string, d: SourceDecision, engine: Treatment['engine'], signal?: AbortSignal, onStage: (s: string) => void = () => {}, options: {ranges?: Array<[number, number]>; preset?: 'medium' | 'superfast'} = {}): Promise<SourceVariantRef & {elapsedMs: number; reused: boolean; record: EnhancedRecord}> {
  if (d.method === 'NONE') throw new AppError('NOTHING_TO_APPLY', 'This recording needs no treatment.');
  const key = variantKey(d, engine, options.ranges), prior = readEnhanced(store, key);
  if (prior) {try {if (await hashFile(await contained(join(store.root, 'assets'), store.asset(prior.assetId).path)) === prior.sha256) return {assetId: prior.assetId, sha256: prior.sha256, width: prior.width, height: prior.height, key, ...(d.patchFilter ? {patchFilter: d.patchFilter} : {}), elapsedMs: 0, reused: true, record: prior};} catch {/* made again */}}
  const source = store.sources(projectId).find(s => s.id === d.assetId); if (!source?.playbackId || !source.normalization) throw new AppError('SOURCE_NORMALIZATION_REQUIRED', 'The playback proxy is missing.', 409);
  const proxy = store.asset(source.playbackId); if (proxy.sha256 !== d.proxySha256) throw new AppError('SOURCE_CHANGED', 'The recording changed since it was analyzed; create the version again.', 409);
  const path = await contained(join(store.root, 'assets'), proxy.path), manifest = source.normalization.manifest.proxy, durationUs = manifest.durationUs;
  await requireSpace(store.root, estimateBytes(d.raster.width, d.raster.height, durationUs, 0.35) * 2, 'Preparing the enhanced recording');
  const t = await tools(), work = join(store.root, 'cache', `variant-${randomUUID()}`); await writableDirectory(store, work);
  const began = Date.now(), output = join(work, 'variant.mp4');
  try {
    let input = path, vf = d.filter;
    if (d.method === 'RESTORE') {input = await restoreFrames(store, path, d, work, signal, onStage); vf = chain(denoiseFilter(d.noise), sharpenFilter(d.sharpen.chosen));}
    if (options.ranges?.length) {const on = options.ranges.map(([a, b]) => `between(t\\,${(a / 1e6).toFixed(3)}\\,${(b / 1e6).toFixed(3)})`).join('+'); vf = vf.split(',').map(f => /^(hqdn3d|cas)=/.test(f) ? `${f}:enable='${on}'` : f).join(',');}
    const measured = await ffmpegWithProgress(t.ffmpeg, ['-i', input, '-map', '0:v:0', '-an', '-sn', '-dn', '-vf', chain(vf, 'format=yuv420p') || 'format=yuv420p', '-fps_mode', 'passthrough', '-c:v', 'libx264', '-preset', options.preset ?? 'medium', '-crf', '12', '-bf', '0', '-threads', String(threads()), '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-y', output], durationUs, signal, p => onStage(`Enhancing the recording · ${Math.round(p * 100)} %`));
    const info = await probe(output, signal), frames = Number(info.raw.streams.find((s: {codec_type: string}) => s.codec_type === 'video')?.nb_frames ?? NaN);
    if (info.width !== d.raster.width || info.height !== d.raster.height || (Number.isFinite(frames) && frames !== manifest.frameCount) || Math.abs(info.durationUs - durationUs) > 1e6 / 30 + 1000) throw new AppError('VARIANT_CHECK_FAILED', `The enhanced recording changed its size, frame count or duration (${info.width} × ${info.height}, ${frames} frames; expected ${d.raster.width} × ${d.raster.height}, ${manifest.frameCount}); it was not used.`);
    const committed = await commitFile(store, output, 'video/mp4', {kind: 'ENHANCED_SOURCE_VARIANT', projectId, sourceId: d.assetId, proxySha256: d.proxySha256, raster: d.raster, method: d.method, filter: d.filter, restoration: d.restoration, ranges: options.ranges ?? null, engine, version: ENHANCE_VERSION, zeroAiTokens: true});
    const record: EnhancedRecord = {key, projectId, kind: 'SOURCE_VARIANT', subjectId: d.assetId, basisSha256: d.proxySha256, assetId: committed.id, sha256: committed.sha256, width: d.raster.width, height: d.raster.height, params: {filter: d.filter, method: d.method}, createdAt: new Date().toISOString(), frames, elapsedMs: Date.now() - began, detail: {peakMemoryBytes: measured.peakRssBytes, ranges: options.ranges ?? null, engine}};
    saveEnhanced(store, record);
    if (!options.ranges) saveCalibration(store, projectId, randomUUID(), {stage: d.method === 'RESTORE' ? 'RESTORE' : 'SOURCE', key: sourceCalibrationKey(d.raster, d.method), measuredAt: record.createdAt, secondsPerUnit: Math.round((Date.now() - began) / 1000 / (durationUs / 1e6) * 1000) / 1000, unit: 'SOURCE_SECOND', peakMemoryBytes: measured.peakRssBytes, sample: `${(durationUs / 1e6).toFixed(0)} s recording at ${d.raster.width} × ${d.raster.height}`});
    return {assetId: committed.id, sha256: committed.sha256, width: d.raster.width, height: d.raster.height, key, ...(d.patchFilter ? {patchFilter: d.patchFilter} : {}), elapsedMs: Date.now() - began, reused: false, record};
  } finally {await rm(work, {recursive: true, force: true}).catch(() => {});}
}
export const sourceCalibrationKey = (raster: {width: number; height: number}, method: string) => `${method}:${raster.width}x${raster.height}:${ENHANCE_VERSION}`;
/**
 * Restoration over the proxy: unique frames only (near-duplicate frames of a still screen are restored once — the threshold
 * is tight so a changed digit counts as a new frame), restored at 2×, scaled to the raster, then put back on the exact proxy
 * clock. Frames outside the edit's clips would be wasted work, but the frame clock must stay complete, so they are scaled only.
 */
async function restoreFrames(store: Store, path: string, d: SourceDecision, work: string, signal?: AbortSignal, onStage: (s: string) => void = () => {}) {
  const t = await tools(), inDir = join(work, 'unique'), outDir = join(work, 'restored'); await mkdir(inDir, {recursive: true});
  onStage('Restoration · finding unique frames');
  await ffmpegWithProgress(t.ffmpeg, ['-i', path, '-map', '0:v:0', '-vf', 'mpdecimate=hi=64*2:lo=64:frac=0', '-fps_mode', 'vfr', '-frame_pts', '1', '-enc_time_base', '1/30', join(inDir, '%08d.png')], 1, signal, () => {});
  const files = (await readdir(inDir)).filter(f => f.endsWith('.png')).sort(), total = files.length;
  onStage(`Restoration · ${total} unique frames · 0 %`);
  await runRestoration(inDir, outDir, signal, done => onStage(`Restoration · ${done} of ${total} frames · ${Math.round(done / Math.max(1, total) * 100)} %`));
  // Rebuild the 30 fps clock: each restored frame lasts until the next unique frame (file names are proxy frame numbers).
  const list = files.map((f, i) => {const n = Number(f.replace('.png', '')), next = i + 1 < files.length ? Number(files[i + 1].replace('.png', '')) : null; return `file '${join(outDir, f).replace(/\\/g, '/')}'\nduration ${next === null ? (1 / 30).toFixed(6) : ((next - n) / 30).toFixed(6)}`;}).join('\n');
  const listFile = join(work, 'restored.txt'); await writeFile(listFile, `ffconcat version 1.0\n${list}\n`);
  const rebuilt = join(work, 'restored.mp4');
  await ffmpegWithProgress(t.ffmpeg, ['-f', 'concat', '-safe', '0', '-i', listFile, '-vf', `scale=${d.raster.width}:${d.raster.height}:flags=lanczos+accurate_rnd+full_chroma_int,fps=30,format=yuv420p`, '-frames:v', String(Number((await probe(path, signal)).raw.streams.find((s: {codec_type: string}) => s.codec_type === 'video')?.nb_frames ?? 0) || 1e9), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '8', '-y', rebuilt], 1, signal, () => {});
  return rebuilt;
}
const patchCache = new Map<string, string>();
/** Cleanup patches drawn over enhanced footage get the same scaling and sharpening, so their edges do not look softer. */
export async function filterCleanupPatches(cleanup: Record<string, import('../ingest/cleanup.js').CleanupPatch[]>, variants: Record<string, SourceVariantRef>, signal?: AbortSignal) {
  const t = await tools(), out: typeof cleanup = {};
  for (const [assetId, patches] of Object.entries(cleanup)) {
    const filter = variants[assetId]?.patchFilter; if (!filter) {out[assetId] = patches; continue;}
    out[assetId] = [];
    for (const p of patches) {
      const key = `${p.hash}:${filter}`; let image = patchCache.get(key);
      if (!image) {
        if (signal?.aborted) throw new AppError('CANCELLED', 'Cancelled.');
        const png = Buffer.from(p.image.replace(/^data:image\/png;base64,/, ''), 'base64');
        image = await new Promise<string>((resolve, reject) => {const c = spawn(t.ffmpeg, ['-hide_banner', '-v', 'error', '-f', 'png_pipe', '-i', 'pipe:0', '-vf', `${filter},format=rgb24`, '-f', 'image2pipe', '-c:v', 'png', 'pipe:1'], {windowsHide: true}); const chunks: Buffer[] = []; c.stdout.on('data', d => chunks.push(d)); c.on('error', reject); c.on('close', code => code === 0 ? resolve(`data:image/png;base64,${Buffer.concat(chunks).toString('base64')}`) : reject(new AppError('PATCH_FILTER_FAILED', 'A cleanup patch could not be prepared.'))); c.stdin.end(png);});
        patchCache.set(key, image); if (patchCache.size > 2000) patchCache.delete(patchCache.keys().next().value!);
      }
      out[assetId].push({...p, image});
    }
  }
  return out;
}

// ── Cadence (frame-rate conversion): one final encode ────────────────────────────────────────────────────────────────────────
export interface CadenceResult {assetId: string; sha256: string; width: number; height: number; fps: number; method: string; filter: string; encoder: string; properties: FileProperties; interpolationCheck: null | {framesChecked: number; warpedBlocks: number; staticBlocks: number; flags: string[]}; elapsedMs: number}
export const cadenceFilter = (fps: number, motion: 'REPEAT' | 'INTERPOLATE') => motion === 'INTERPOLATE' && fps > 30 ? `minterpolate=fps=${fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1:scd=fdiff:scd_threshold=6` : `fps=${fps}`;
/**
 * Converts exactly `input` (a 30 fps render) to the chosen rate in one encode with explicit BT.709 conversion and tags;
 * audio packets are copied and verified identical. Interpolated output is checked for warped static text.
 */
export async function encodeCadence(store: Store, projectId: string, input: {assetId: string; sha256: string}, options: {fps: number; motion: 'REPEAT' | 'INTERPOLATE'; acceleration: 'CPU' | 'GPU'; label?: string}, signal?: AbortSignal, onStage: (s: string) => void = () => {}): Promise<CadenceResult> {
  const t = await tools(), filter = chain(cadenceFilter(options.fps, options.motion), TO_BT709, 'format=yuv420p'), encoder = await encoderArgs('FINAL', options.acceleration);
  const key = `CADENCE:${input.sha256}:${createHash('sha256').update(JSON.stringify({filter, encoder: encoder.args, ffmpeg: t.version})).digest('hex').slice(0, 32)}`, prior = readEnhanced(store, key);
  if (prior) {try {if (await hashFile(await contained(join(store.root, 'assets'), store.asset(prior.assetId).path)) === prior.sha256) return prior.detail as unknown as CadenceResult;} catch {/* made again */}}
  const asset = store.asset(input.assetId), path = await contained(join(store.root, 'assets'), asset.path);
  if (asset.sha256 !== input.sha256 || await hashFile(path) !== input.sha256) throw new AppError('ASSET_CORRUPT', 'The render this conversion needs changed or failed its integrity check.', 409);
  const info = await probe(path, signal), inProps = await fileProperties(path, signal);
  await requireSpace(store.root, estimateBytes(info.width, info.height, info.durationUs, 0.12, options.fps) * 2, 'Converting the frame rate');
  const work = join(store.root, 'cache', `cadence-${randomUUID()}`); await writableDirectory(store, work);
  try {
    const out = join(work, 'final.mp4'), began = Date.now();
    const measured = await ffmpegWithProgress(t.ffmpeg, ['-i', path, '-map', '0:v:0', '-map', '0:a?', '-vf', filter, ...encoder.args, ...BT709, '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-map_metadata', '-1', '-movflags', '+faststart', '-y', out], info.durationUs, signal, p => onStage(`${options.label ?? 'Frame rate'} · ${cadenceOf(options.fps, options.motion).method.toLowerCase()} to ${options.fps} fps · ${Math.round(p * 100)} %`));
    onStage('Verifying · frame rate, duration, colors and audio');
    const props = await fileProperties(out, signal);
    if (props.frameRate !== `${options.fps}/1` || Math.abs(props.durationUs - info.durationUs) > 1e6 / Math.min(30, options.fps) + 1000 || props.width !== info.width || props.height !== info.height || !!props.audio !== !!inProps.audio || props.colorSpace !== 'bt709' || props.colorRange !== 'tv' || props.iccProfile) throw new AppError('CADENCE_CHECK_FAILED', `The converted file changed size, duration, color tagging or audio, or did not reach ${options.fps} fps; it was not kept.`);
    if (inProps.audio && await audioPacketHash(t.ffmpeg, out) !== await audioPacketHash(t.ffmpeg, path)) throw new AppError('CADENCE_AUDIO_CHANGED', 'The converted file’s audio differs from the render’s; it was not kept.');
    await strictDecode(t.ffmpeg, out, signal);
    const interpolationCheck = options.motion === 'INTERPOLATE' && options.fps > 30 ? await checkInterpolation(t.ffmpeg, path, out, info, options.fps, signal) : null;
    const committed = await commitFile(store, out, 'video/mp4', {kind: 'CADENCE', projectId, basisSha256: input.sha256, fps: options.fps, motion: options.motion, filter, encoder: encoder.name, properties: props, interpolationCheck});
    const result: CadenceResult = {assetId: committed.id, sha256: committed.sha256, width: props.width, height: props.height, fps: options.fps, method: cadenceOf(options.fps, options.motion).method, filter, encoder: encoder.args.join(' '), properties: props, interpolationCheck, elapsedMs: Date.now() - began};
    saveEnhanced(store, {key, projectId, kind: 'CADENCE', subjectId: input.assetId, basisSha256: input.sha256, assetId: committed.id, sha256: committed.sha256, width: props.width, height: props.height, params: {fps: options.fps, motion: options.motion}, createdAt: new Date().toISOString(), elapsedMs: result.elapsedMs, detail: result as unknown as Record<string, unknown>});
    saveCalibration(store, projectId, randomUUID(), {stage: 'CADENCE', key: cadenceCalibrationKey(info.width, info.height, options.fps, options.motion, encoder.name), measuredAt: new Date().toISOString(), secondsPerUnit: Math.round(result.elapsedMs / 1000 / (info.durationUs / 1e6) * 1000) / 1000, unit: 'OUTPUT_SECOND', peakMemoryBytes: measured.peakRssBytes, sample: `${(info.durationUs / 1e6).toFixed(0)} s at ${info.width} × ${info.height}`});
    return result;
  } finally {await rm(work, {recursive: true, force: true}).catch(() => {});}
}
/** Joins sample range renders and gives them exactly the final file's encode (cadence, BT.709, encoder), so Before and After
 * are what the full version would contain at those moments. */
export async function encodeSampleClip(inputs: string[], output: string, options: {fps: number; motion: 'REPEAT' | 'INTERPOLATE'; acceleration: 'CPU' | 'GPU'}, signal?: AbortSignal, onProgress?: (p: number) => void) {
  const t = await tools(), encoder = await encoderArgs('FINAL', options.acceleration), list = `${output}.txt`;
  await writeFile(list, `ffconcat version 1.0\n${inputs.map(f => `file '${f.replace(/\\/g, '/')}'`).join('\n')}\n`);
  const durationUs = (await Promise.all(inputs.map(f => probe(f, signal)))).reduce((n, i) => n + i.durationUs, 0);
  const measured = await ffmpegWithProgress(t.ffmpeg, ['-f', 'concat', '-safe', '0', '-i', list, '-map', '0:v:0', '-an', '-vf', chain(cadenceFilter(options.fps, options.motion), TO_BT709, 'format=yuv420p'), ...encoder.args, ...BT709, '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-y', output], durationUs, signal, p => onProgress?.(p));
  await rm(list, {force: true}).catch(() => {});
  return {...measured, durationUs, encoder: encoder.name};
}
export const cadenceCalibrationKey =(w: number, h: number, fps: number, motion: string, encoder: string) => `${w}x${h}:${fps}:${motion}:${encoder}`;
/**
 * Interpolation check: at five moments, each synthesized frame is compared with its two source neighbours. Text blocks that
 * are identical in both neighbours (static) must stay identical in the in-between frame; a block that changes there is warped.
 */
export async function checkInterpolation(ffmpeg: string, source: string, out: string, info: {width: number; height: number; durationUs: number}, fps: number, signal?: AbortSignal) {
  const W = Math.min(960, info.width), H = Math.round(info.height * W / info.width / 2) * 2, gray = (file: string, at: number, n: number, rate: number) => readRaw(ffmpeg, ['-ss', (at / 1e6).toFixed(3), '-i', file, '-frames:v', String(n), '-vf', `fps=${rate},scale=${W}:${H}:flags=area,scale=out_range=pc,format=gray`], W * H, signal, n);
  let warped = 0, statics = 0, frames = 0;
  for (const f of [0.15, 0.35, 0.55, 0.75, 0.9]) {
    const at = Math.round(info.durationUs * f / (1e6 / 30)) * (1e6 / 30);
    const [o, s] = await Promise.all([gray(source, at, 3, 30), gray(out, at, Math.round(3 * fps / 30), fps)]);
    for (let k = 0; k + 1 < o.length; k++) {
      const a: Plane = {width: W, height: H, data: o[k]}, b: Plane = {width: W, height: H, data: o[k + 1]}, mid = s[Math.round((k + 0.5) * fps / 30)]; if (!mid) continue; frames++;
      const m: Plane = {width: W, height: H, data: mid};
      for (let y = 0; y + 16 <= H; y += 16) for (let x = 0; x + 16 <= W; x += 16) {
        let same = true, strong = 0, diff = 0;
        for (let yy = y; yy < y + 16 && same; yy++) for (let xx = x; xx < x + 16; xx++) {const i = yy * W + xx; if (Math.abs(a.data[i] - b.data[i]) > 2) {same = false; break;} if (xx + 1 < W && Math.abs(a.data[i + 1] - a.data[i]) >= 40) strong++; diff += Math.abs(m.data[i] - a.data[i]);}
        if (!same || strong < 6) continue; statics++; if (diff / 256 > 6) warped++;
      }
    }
  }
  return {framesChecked: frames, warpedBlocks: warped, staticBlocks: statics, flags: warped > Math.max(2, statics * 0.01) ? ['WARPED_TEXT'] : []};
}

// ── Moments for comparison and quality checks ────────────────────────────────────────────────────────────────────────────────
export type MomentKind = 'SETUP_TEXT' | 'TEXT_OR_CHART' | 'CHANGING_VALUES' | 'SCROLLING' | 'TRANSITION';
export interface Moment {kind: MomentKind; startUs: number; durationUs: number; score: number}
const MOMENT_LABELS: Record<MomentKind, string> = {SETUP_TEXT: 'setup text', TEXT_OR_CHART: 'text or chart', CHANGING_VALUES: 'changing values', SCROLLING: 'scrolling or movement', TRANSITION: 'transition'};
export const momentLabel = (k: MomentKind) => MOMENT_LABELS[k];
/**
 * Picks short representative windows of an edit from its reference render (2 fps scan at 320×180): setup text early on, the
 * densest text or chart, small localized changes (values updating), broad movement without a cut (scrolling), and a cut or
 * transition. Deterministic; windows never overlap.
 */
export async function pickMoments(file: string, durationUs: number, signal?: AbortSignal, windowUs = 2_000_000): Promise<Moment[]> {
  const t = await tools(), W = 320, H = 180, rate = 2;
  const frames = await readRaw(t.ffmpeg, ['-i', file, '-vf', `fps=${rate},scale=${W}:${H}:flags=area,format=gray`], W * H, signal, Math.ceil(durationUs / 1e6 * rate) + 4);
  const s = frames.map((f, i) => {
    let edges = 0, changed = 0, big = 0;
    for (let y = 8; y < H - 8; y++) for (let x = 8; x < W - 9; x++) {const k = y * W + x; if (Math.abs(f[k + 1] - f[k]) >= 40) edges++; if (i > 0) {const d = Math.abs(f[k] - frames[i - 1][k]); if (d > 12) changed++; if (d > 60) big++;}}
    const n = (W - 17) * (H - 16); return {t: i * 1e6 / rate, edges: edges / n, changed: changed / n, big: big / n};
  });
  const chosen: Moment[] = [], free = (at: number) => at >= 0 && at + windowUs <= durationUs && chosen.every(m => at + windowUs <= m.startUs || at >= m.startUs + m.durationUs);
  const take = (kind: MomentKind, score: (x: typeof s[number], i: number) => number, filter: (x: typeof s[number], i: number) => boolean = () => true, lead = 0) => {
    let best: {at: number; v: number} | null = null;
    for (const [i, x] of s.entries()) {if (!filter(x, i)) continue; const at = Math.round(Math.max(0, x.t - lead) / (1e6 / 30)) * (1e6 / 30); const v = score(x, i); if (v > 0 && free(at) && (!best || v > best.v)) best = {at, v};}
    if (best) chosen.push({kind, startUs: best.at, durationUs: windowUs, score: Math.round(best.v * 1000) / 1000});
  };
  take('SETUP_TEXT', x => x.changed < 0.02 ? x.edges : 0, x => x.t < durationUs * 0.25);
  take('TEXT_OR_CHART', x => x.changed < 0.02 ? x.edges : 0);
  take('CHANGING_VALUES', x => x.changed > 0.0005 && x.changed < 0.05 ? x.changed * x.edges * 100 : 0, () => true, 500_000);
  take('SCROLLING', x => x.changed >= 0.05 && x.big < 0.5 ? x.changed : 0, () => true, 500_000);
  take('TRANSITION', x => x.big >= 0.25 ? x.big : 0, () => true, 1_000_000);
  return chosen.sort((a, b) => a.startUs - b.startUs);
}

// ── Quality of a finished file against a reference ───────────────────────────────────────────────────────────────────────────
export interface FileQuality extends QualityResult {comparedTo: 'ORIGINAL' | 'OFF_SAMPLE'; comparedAt: {width: number; height: number}; moments: Array<{kind: MomentKind; label: string; startUs: number; result: QualityResult}>}
/**
 * Compares a candidate with a reference at matching timestamps (30 fps sampling, so a repeated-frame 60 fps file is compared
 * frame for frame), both scaled to the smaller of the two sizes. Only for the same framing (both the 16:9 master geometry).
 */
export async function compareFiles(reference: string, candidate: string, moments: Moment[], comparedTo: FileQuality['comparedTo'], signal?: AbortSignal, onProgress?: (p: number) => void): Promise<FileQuality | null> {
  const t = await tools(), [a, b] = await Promise.all([probe(reference, signal), probe(candidate, signal)]);
  if (!isMasterAspect(a.width, a.height) || !isMasterAspect(b.width, b.height)) return null;
  const W = Math.min(a.width, b.width, 1920), H = Math.round(W * 9 / 16 / 2) * 2, n = 4;
  const read = (file: string, at: number) => readRaw(t.ffmpeg, ['-ss', (at / 1e6).toFixed(3), '-i', file, '-frames:v', String(n), '-vf', `fps=30,scale=${W}:${H}:flags=area,scale=out_range=pc,format=yuv444p`], W * H * 3, signal, n).then(f => f.map(x => splitYuv(x, W, H)));
  const all: FrameComparison[] = [], before: Plane[] = [], after: Plane[] = [], per: FileQuality['moments'] = [];
  for (const [i, m] of moments.entries()) {
    const at = m.startUs + Math.round(m.durationUs / 2 / (1e6 / 30)) * (1e6 / 30);
    const [x, y] = await Promise.all([read(reference, at), read(candidate, at)]), k = Math.min(x.length, y.length);
    const frames = Array.from({length: k}, (_, j) => compareFrames(x[j], y[j])); all.push(...frames);
    before.push(...x.slice(0, k).map(f => f.y)); after.push(...y.slice(0, k).map(f => f.y));
    per.push({kind: m.kind, label: momentLabel(m.kind), startUs: m.startUs, result: summarize(frames, temporal(x.slice(0, k).map(f => f.y), y.slice(0, k).map(f => f.y)))});
    onProgress?.((i + 1) / moments.length);
  }
  const overall = summarize(all, null), times = per.map(p => p.result.temporal).filter(Boolean) as NonNullable<QualityResult['temporal']>[];
  // Temporal flags come from each moment's consecutive frames (frames of different moments are not consecutive).
  const flags = [...new Set([...overall.flags, ...per.flatMap(p => p.result.flags.filter(f => f === 'SHIMMER' || f === 'GHOSTING'))])];
  const result: QualityResult = {...overall, flags, verdict: flags.length ? 'ARTIFACTS_DETECTED' : overall.verdict, temporal: times.length ? {shimmerRatio: Math.max(...times.map(x => x.shimmerRatio)), ghostPct: Math.max(...times.map(x => x.ghostPct)), staticSamples: times.reduce((s, x) => s + x.staticSamples, 0), movingSamples: times.reduce((s, x) => s + x.movingSamples, 0)} : null};
  if (flags.length !== overall.flags.length) result.summary = summarize(all, {staticPx: result.temporal!.staticSamples, shimmerRatio: result.temporal!.shimmerRatio, movingPx: result.temporal!.movingSamples, ghostPct: result.temporal!.ghostPct}).summary;
  return {...result, comparedTo, comparedAt: {width: W, height: H}, moments: per};
}
export {QUALITY_LIMITS};

// ── Resource assessment (per stage) ─────────────────────────────────────────────────────────────────────────────────────────
export type Verdict = 'WITHIN_BUDGET' | 'DEMANDING' | 'BLOCKED';
export interface StageEstimate {stage: 'ANALYZE' | 'SOURCE' | 'RESTORE' | 'RENDER' | 'CADENCE' | 'QUALITY'; label: string; backend: string; settings: string; memoryBytes: number; diskBytes: number; projectedSeconds: number | null; calibration: null | {measuredAt: string; secondsPerUnit: number; unit: string; sample: string; peakMemoryBytes: number | null}}
export interface Assessment {
  purpose: 'RENDER' | 'EXPORT' | 'OUTPUT_VERSION' | 'PRODUCTION'; timeNote: string;
  assessedAt: string; verdict: Verdict; reasons: string[]; recommendations: string[]; uncertainty: string;
  machine: {cpu: string; logicalCores: number; totalMemoryBytes: number; freeMemoryBytes: number; dataFolder: string; freeDiskBytes: number; diskReserveBytes: number};
  capabilities: Capabilities;
  selection: {width: number; height: number; fps: number; cadence: string; preview: {width: number; height: number}; pixelsVs1080p: number; enhancement: string; method: string; acceleration: string; durationUs: number; concurrency: number};
  stages: StageEstimate[];
  estimates: {renderMemoryBytes: number; diskBytes: number; label: 'ESTIMATE'};
  totalProjectedSeconds: number | null;
}
export type Purpose = Assessment['purpose'];
export const renderCalibrationKey = (w: number, h: number, quality: string) => `${w}x${h}:${quality}:delivery-encode-v3`;
/**
 * Before processing: is this work within this PC's budget, demanding but feasible, or blocked? Estimated per stage on its own
 * backend. Memory and disk are heuristic models (labelled ESTIMATE); time is projected only from a measurement of the same
 * stage, size and settings on this PC (a sample comparison or an earlier version), never invented.
 */
export async function assessResources(store: Store, projectId: string, options: {purpose?: string; durationUs?: number; settings?: OutputSettings} = {}): Promise<Assessment> {
  const purpose: Purpose = (['RENDER', 'EXPORT', 'OUTPUT_VERSION'] as const).find(p => p === options.purpose) ?? 'PRODUCTION';
  const settings = options.settings ?? readOutputSettings(store, projectId), out = resolveOutput(settings), params = enhancementParams(settings);
  const sources = store.sources(projectId), durationUs = options.durationUs ?? Math.max(1e6, sources.reduce((n, s) => n + s.durationUs, 0));
  const caps = await detectCapabilities(), total = totalmem(), free = freemem(), disk = await freeBytes(store.root), reserve = 1536 * MiB, cores = cpus().length;
  const concurrency = purpose === 'RENDER' ? renderConcurrency(settings, out.preview.width, out.preview.height) : renderConcurrency(settings, out.width, out.height);
  const chromeMemory = (w: number, h: number, c: number) => 700 * MiB + c * (300 * MiB + w * h * 4 * 16);
  const ffmpegMemory = (w: number, h: number, extra = 0) => 250 * MiB + Math.round(w * h * 1.5 * (48 + extra));
  const cal = (stage: StageCalibration['stage'], key: string, units: number) => {const c = calibrationFor(store, projectId, stage, key); return c ? {projected: Math.round(c.secondsPerUnit * units), info: {measuredAt: c.measuredAt, secondsPerUnit: c.secondsPerUnit, unit: c.unit, sample: c.sample, peakMemoryBytes: c.peakMemoryBytes}} : null;};
  const stages: StageEstimate[] = [], seconds = durationUs / 1e6, cadence = out.fps !== 30;
  if (purpose === 'RENDER' || purpose === 'PRODUCTION') {
    const c = cal('RENDER', renderCalibrationKey(out.preview.width, out.preview.height, 'FINAL'), seconds);
    stages.push({stage: 'RENDER', label: 'Preview render', backend: 'Chrome (CPU, software) + libx264', settings: `${out.preview.width} × ${out.preview.height}, 30 fps, PNG frames, BT.709`, memoryBytes: chromeMemory(out.preview.width, out.preview.height, concurrency), diskBytes: estimateBytes(out.preview.width, out.preview.height, durationUs, 0.1) * 3, projectedSeconds: c?.projected ?? null, calibration: c?.info ?? null});
  }
  if (purpose !== 'RENDER') {
    if (params) {
      stages.push({stage: 'ANALYZE', label: 'Analysis', backend: 'FFmpeg (CPU)', settings: `noise and sharpening tests on up to 6 moments per recording${params.method === 'RESTORE' ? ', restoration check on 3 frames' : ''}`, memoryBytes: 400 * MiB, diskBytes: 50 * MiB, projectedSeconds: null, calibration: null});
      for (const s of sources.filter(x => x.normalization)) {
        const raster = displayRaster({width: s.normalization!.manifest.proxy.width, height: s.normalization!.manifest.proxy.height}, out);
        const method = params.method === 'RESTORE' && caps.restoration.available && raster.displayScale > 1.05 ? 'RESTORE' : 'FINISH';
        const c = cal(method === 'RESTORE' ? 'RESTORE' : 'SOURCE', sourceCalibrationKey(raster, method), s.durationUs / 1e6);
        stages.push({stage: method === 'RESTORE' ? 'RESTORE' : 'SOURCE', label: `Enhancing "${s.name}"`, backend: method === 'RESTORE' ? `${caps.restoration.backend} (GPU via Vulkan) + libx264` : 'FFmpeg cas/hqdn3d + libx264 (CPU)', settings: `${raster.width} × ${raster.height} (${raster.factor}×), ${params.preset.toLowerCase()}, sharpening ≤ ${params.sharpen}, denoise ${params.denoise.toLowerCase()}`, memoryBytes: method === 'RESTORE' ? 1800 * MiB : ffmpegMemory(raster.width, raster.height), diskBytes: estimateBytes(raster.width, raster.height, s.durationUs, 0.35) * 2 + (method === 'RESTORE' ? raster.width * raster.height * 3 * Math.ceil(s.durationUs / 1e6 * 30) : 0), projectedSeconds: c?.projected ?? null, calibration: c?.info ?? null});
      }
    }
    const quality = cadence ? 'INTERMEDIATE' : 'FINAL', c = cal('RENDER', renderCalibrationKey(out.width, out.height, quality), seconds);
    stages.push({stage: 'RENDER', label: 'Render', backend: 'Chrome (CPU, software) + libx264', settings: `${out.width} × ${out.height}, 30 fps, PNG frames, BT.709, CRF ${cadence ? 10 : 16}`, memoryBytes: chromeMemory(out.width, out.height, concurrency), diskBytes: estimateBytes(out.width, out.height, durationUs, cadence ? 0.3 : 0.12) * 2, projectedSeconds: c?.projected ?? null, calibration: c?.info ?? null});
    if (cadence) {
      const encoder = settings.acceleration === 'GPU' ? caps.ffmpeg.workingHardwareEncoder ?? 'libx264' : 'libx264', c2 = cal('CADENCE', cadenceCalibrationKey(out.width, out.height, out.fps, settings.motion, encoder), seconds);
      stages.push({stage: 'CADENCE', label: 'Frame rate', backend: `FFmpeg ${settings.motion === 'INTERPOLATE' ? 'minterpolate (single-threaded, slow)' : 'fps'} + ${encoder}`, settings: out.cadence.label, memoryBytes: ffmpegMemory(out.width, out.height, settings.motion === 'INTERPOLATE' ? 24 : 0), diskBytes: estimateBytes(out.width, out.height, durationUs, 0.12, out.fps) * 2, projectedSeconds: c2?.projected ?? null, calibration: c2?.info ?? null});
    }
    stages.push({stage: 'QUALITY', label: 'Quality check', backend: 'FFmpeg + local measurements (CPU)', settings: '5 moments compared with the original', memoryBytes: 300 * MiB, diskBytes: 0, projectedSeconds: null, calibration: null});
  }
  const memory = Math.max(...stages.map(s => s.memoryBytes)), diskNeeded = stages.reduce((n, s) => n + s.diskBytes, 0);
  const reasons: string[] = [], recommendations: string[] = [];
  let verdict: Verdict = 'WITHIN_BUDGET';
  const block = (r: string) => {verdict = 'BLOCKED'; reasons.push(r);}, demand = (r: string) => {if (verdict !== 'BLOCKED') verdict = 'DEMANDING'; reasons.push(r);};
  for (const p of out.problems) block(p);
  if (!caps.ffmpeg.libx264) block('The installed FFmpeg has no libx264 encoder.');
  if (params) for (const f of ['scale', 'cas', ...(params.denoise !== 'OFF' ? ['hqdn3d'] : [])]) if (!caps.ffmpeg.filters[f]) block(`The installed FFmpeg lacks the ${f} filter needed for enhancement.`);
  if (cadence && settings.motion === 'INTERPOLATE' && !caps.ffmpeg.filters.minterpolate) block('The installed FFmpeg lacks the minterpolate filter.');
  if (settings.acceleration === 'GPU' && !caps.ffmpeg.workingHardwareEncoder) block('No working hardware encoder was found on this PC; choose CPU.');
  if (params?.method === 'RESTORE' && !caps.restoration.available) demand(`Learned restoration is not installed; finishing will be used instead. ${caps.restoration.note}`);
  if (!caps.renderer.browser) block('No local Chrome or Edge was found for rendering.');
  if (disk < diskNeeded + reserve) block(`About ${Math.ceil(diskNeeded / MiB)} MB of working space plus a ${reserve / MiB} MB reserve is needed; ${Math.floor(disk / MiB)} MB are free in the data folder.`);
  else if (disk < diskNeeded * 2 + reserve) demand(`Disk space is tight: about ${Math.ceil(diskNeeded / MiB)} MB needed, ${Math.floor(disk / MiB)} MB free.`);
  if (total < memory) block(`The heaviest stage is estimated to need about ${Math.ceil(memory / MiB)} MB of memory; this PC has ${Math.floor(total / MiB)} MB in total.`);
  else if (free < memory) demand(`The heaviest stage is estimated to need about ${Math.ceil(memory / MiB)} MB of memory; ${Math.floor(free / MiB)} MB are free right now. Closing other applications helps.`);
  if (out.width * out.height > 1920 * 1080 * 2 && cores < 8) demand(`${out.width} × ${out.height} on ${cores} logical cores will render slowly (slow is not unsupported).`);
  if (cadence && settings.motion === 'INTERPOLATE') demand('Motion interpolation runs single-threaded and is much slower than the render itself.');
  if (verdict !== 'WITHIN_BUDGET') {
    if (out.width * out.height > 1920 * 1080) recommendations.push('Consider a lower final resolution (for example 1440p or 1080p) if the time or disk use is too high.');
    if (cadence && settings.motion === 'INTERPOLATE') recommendations.push('Use frame repetition, or keep 30 fps (the edit’s native rate).');
  }
  const known = stages.filter(s => s.projectedSeconds !== null), unknown = stages.filter(s => s.projectedSeconds === null && s.stage !== 'ANALYZE' && s.stage !== 'QUALITY');
  const totalProjectedSeconds = stages.length && !unknown.length ? known.reduce((n, s) => n + s.projectedSeconds!, 0) : null;
  const timeNote = totalProjectedSeconds !== null ? '' : known.length ? `Time is projected for ${known.map(s => s.label.toLowerCase()).join(', ')} from measurements on this PC; ${unknown.map(s => s.label.toLowerCase()).join(', ')} not measured yet.` : 'No time is projected until these stages have been measured on this PC (Try on a sample, or one finished version, measures them).';
  return {assessedAt: new Date().toISOString(), verdict, reasons, recommendations, purpose, timeNote,
    uncertainty: `Memory and disk are estimates, not measurements: 4K (3840 × 2160) has four times the pixels of 1080p, which does not mean exactly four times the memory or time. ${timeNote}`.trim(),
    machine: {cpu: cpus()[0]?.model?.trim() ?? 'unknown', logicalCores: cores, totalMemoryBytes: total, freeMemoryBytes: free, dataFolder: store.root, freeDiskBytes: disk, diskReserveBytes: reserve},
    capabilities: caps, selection: {width: out.width, height: out.height, fps: out.fps, cadence: out.cadence.label, preview: {width: out.preview.width, height: out.preview.height}, pixelsVs1080p: out.pixelsVs1080p, enhancement: params ? `${params.preset.toLowerCase()}, sharpening ≤ ${params.sharpen}, denoise ${params.denoise.toLowerCase()}` : 'off', method: params ? params.method : 'NONE', acceleration: settings.acceleration, durationUs, concurrency},
    stages, estimates: {renderMemoryBytes: memory, diskBytes: diskNeeded, label: 'ESTIMATE'}, totalProjectedSeconds};
}

export async function sizeOf(path: string) {return (await stat(path)).size;}
