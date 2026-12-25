import {randomUUID} from 'node:crypto';
import {mkdir, readdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import type {Store} from '../../packages/core/store.js';
import {contained, run, tools} from '../../packages/core/media.js';
import {runRestoration} from '../../packages/core/output-media.js';
import {registerLocalEngine} from '../../packages/aigen/local.js';

/**
 * Free upscaling of a generated clip on this PC (rule: a cheaper size + the free local upscale
 * instead of paid high resolution). Registered as the 'local-upscale' engine: model 'realesrgan' restores detail with
 * Real-ESRGAN (the same local backend as recording upscales) and fits the exact height with Lanczos; model 'lanczos' is a
 * sharp enlarge without new detail. Returns the new file path; the input is left as it is.
 */
export function registerUpscaleEngine(store: Store) {
  registerLocalEngine('local-upscale', async (model, _req, r) => {
    if (!r.inputPath || !r.targetHeight) throw new Error('Nothing to upscale.');
    const t = await tools(), work = join(store.root, 'staging', `upscale-${randomUUID()}`); await contained(store.root, join(store.root, 'staging')); await mkdir(work, {recursive: true});
    const out = join(store.root, 'staging', `upscaled-${randomUUID()}.mp4`), h = r.targetHeight, fit = `scale=-2:${h}:flags=lanczos,unsharp=5:5:0.4,format=yuv420p`;
    try {
      r.onStage(`Upscaling to ${h >= 2160 ? '4K' : `${h}p`} free on this PC · 90 %`);
      if (model.id === 'realesrgan') {
        const inDir = join(work, 'in'), outDir = join(work, 'out'); await mkdir(inDir, {recursive: true});
        await run(t.ffmpeg, ['-v', 'error', '-i', r.inputPath, '-vsync', '0', join(inDir, 'f%05d.png')], {signal: r.signal});
        const frames = (await readdir(inDir)).length;
        await runRestoration(inDir, outDir, r.signal, done => r.onStage(`Upscaling on this PC: frame ${done} of ${frames} · 90 %`), h >= 2160 ? 4 : 2);
        const rate = (await run(t.ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate', '-of', 'csv=p=0', r.inputPath])).stdout.trim() || '30';
        await run(t.ffmpeg, ['-v', 'error', '-framerate', rate, '-i', join(outDir, 'f%05d.png'), '-vf', `scale=-2:${h}:flags=lanczos,format=yuv420p`, '-c:v', 'libx264', '-crf', '17', '-preset', 'medium', '-movflags', '+faststart', '-y', out], {signal: r.signal, timeoutMs: 600_000});
      } else await run(t.ffmpeg, ['-v', 'error', '-i', r.inputPath, '-an', '-vf', fit, '-c:v', 'libx264', '-crf', '17', '-preset', 'medium', '-movflags', '+faststart', '-y', out], {signal: r.signal, timeoutMs: 600_000});
      return out;
    } finally {await rm(work, {recursive: true, force: true}).catch(() => {});}
  });
}
