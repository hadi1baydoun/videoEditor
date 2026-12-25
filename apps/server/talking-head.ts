/**
 * The free local presenter. Registered as the 'local-sadtalker' engine of the AI registry, so the
 * film's existing presenter shot uses it like any presenter model (no second presenter path):
 *   presenter script → the ONE narration voice of Settings → Voice (Kokoro keeps it free) → SadTalker animates the owner's
 *   own presenter photo (Settings → AI → Presenter) → an MP4 with the voice, imported like every generated clip.
 * The photo is uploaded once here; it is stored as an asset and only ever used on this PC.
 */
import type {FastifyInstance} from 'fastify';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {mkdir, open, rm, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {AppError} from '../../packages/core/contracts.js';
import {commitFile, contained, run, tools} from '../../packages/core/media.js';
import type {Store} from '../../packages/core/store.js';
import {registerLocalEngine} from '../../packages/aigen/local.js';
import {sadTalkerInstalled} from '../../packages/aigen/adapters/local-sadtalker.js';
import {ttsProviders, ttsRequestFromSettings} from '../../packages/voice/tts/index.js';
import {currentTtsSettings} from '../../packages/voice/tts/planning.js';
import {aiSettings, saveAiSettings} from './ai-models.js';

const ROOT = resolve('tools', 'sadtalker'), TIMEOUT_MS = 60 * 60_000;

/** The presenter photo's file on disk, or null when none is chosen (or it is gone). */
export async function presenterPhotoPath(store: Store): Promise<string | null> {
  const id = aiSettings(store).presenter.photoAssetId; if (!id) return null;
  try {return await contained(join(store.root, 'assets'), store.asset(id).path);} catch {return null;}
}

/** Runs tools/sadtalker/talk.py; progress lines ("Face Renderer: 40%") become stages. */
function talk(args: string[], ffmpegDir: string, signal: AbortSignal | undefined, onStage: (s: string) => void) {
  return new Promise<void>((done, fail) => {
    const child = spawn(join(ROOT, 'venv', 'Scripts', 'python.exe'), [join(ROOT, 'talk.py'), ...args], {cwd: ROOT, windowsHide: true, env: {...process.env, PATH: `${ffmpegDir};${process.env.PATH ?? ''}`}});
    let tail = '', last = '', out = '';
    const kill = () => child.kill(), timer = setTimeout(kill, TIMEOUT_MS); signal?.addEventListener('abort', kill, {once: true});
    const read = (chunk: Buffer) => {
      const text = chunk.toString(); tail = (tail + text).slice(-4000);
      const m = [...text.matchAll(/(Face Renderer|audio2exp|landmark Det|3DMM Extraction|mel)[^:\r\n]*:\s*(\d{1,3})%/gi)].at(-1);
      if (m) {const line = `${/Face Renderer/i.test(m[1]) ? 'Animating the face' : 'Reading the face and the voice'} · ${m[2]} %`; if (line !== last) {last = line; onStage(line);}}
    };
    child.stdout.on('data', c => {out += c; read(c);}); child.stderr.on('data', read); child.on('error', fail);
    child.on('close', code => {
      clearTimeout(timer); signal?.removeEventListener('abort', kill);
      if (signal?.aborted) return fail(new AppError('CANCELLED', 'The presenter clip was cancelled.'));
      let info: {ok?: boolean; error?: string} = {}; try {info = JSON.parse(out.trim().split(/\r?\n/).at(-1) ?? '');} catch {/* reported below */}
      if (code === 0 && info.ok) return done();
      fail(new AppError('PRESENTER_FAILED', `The local presenter failed: ${info.error ?? (tail.trim().split(/\r?\n/).filter(l => /error|exception/i.test(l)).at(-1) ?? `exit ${code}`)}`.slice(0, 400), 502));
    });
  });
}

export function registerTalkingHead(app: FastifyInstance, store: Store, changed: () => void) {
  registerLocalEngine('local-sadtalker', async (_model, req, r) => {
    if (!sadTalkerInstalled()) throw new AppError('PRESENTER_NOT_INSTALLED', 'The local presenter (SadTalker) is not installed in tools\\sadtalker.', 409);
    const photo = await presenterPhotoPath(store); if (!photo) throw new AppError('PRESENTER_PHOTO_REQUIRED', 'Add your presenter photo in Settings → AI → Presenter.', 409);
    const script = (req.script ?? req.prompt ?? '').trim(); if (!script) throw new AppError('PRESENTER_SCRIPT_REQUIRED', 'The presenter has no lines to say.', 409);
    const settings = currentTtsSettings(store), voice = ttsProviders()[settings.provider];
    const t = await tools(), staging = join(store.root, 'staging'); await contained(store.root, staging);
    const work = join(staging, `presenter-${randomUUID()}`); await mkdir(work, {recursive: true});
    try {
      r.onStage('Speaking the presenter lines in your narration voice');
      const said = await voice.synthesize(ttsRequestFromSettings(settings, script), r.signal), raw = join(work, 'voice.audio'), wav = join(work, 'voice.wav');
      await writeFile(raw, said.audio);
      await run(t.ffmpeg, ['-v', 'error', '-i', raw, '-ac', '1', '-ar', '16000', '-y', wav], {signal: r.signal, timeoutMs: 120_000});
      const out = join(staging, `presenter-${randomUUID()}.mp4`), made = join(work, 'talk.mp4');
      r.onStage('Animating your photo on this PC (about 3 minutes per second of video)');
      await talk(['--image', photo, '--audio', wav, '--out', made, '--still', '--preprocess', 'full', '--size', '512'], dirname(t.ffmpeg), r.signal, r.onStage);
      // Same encode as every generated clip: H.264 + AAC, even dimensions, web-ready.
      await run(t.ffmpeg, ['-v', 'error', '-i', made, '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-y', out], {signal: r.signal, timeoutMs: 600_000});
      store.audit('LOCAL_PRESENTER_MADE', {projectId: r.projectId, voice: `${settings.provider}:${settings.model}:${settings.voice}`, characters: script.length});
      return out;
    } finally {await rm(work, {recursive: true, force: true}).catch(() => {});}
  });

  /** Owner's presenter photo: PNG/JPG/WebP up to 20 MB, stored as a PNG of at most 1600 px (a clear, front-facing face works best). */
  app.post('/api/ai-models/presenter/photo', async req => {
    const upload = await req.file({limits: {fileSize: 20 * 1024 * 1024, files: 1, fields: 0, parts: 1}}); if (!upload) throw new AppError('PHOTO_REQUIRED', 'Choose a PNG, JPG or WebP photo.');
    const staging = await contained(store.root, join(store.root, 'staging')), file = join(staging, `${randomUUID()}.presenter`), out = `${file}.png`;
    try {
      await pipeline(upload.file, createWriteStream(file, {flags: 'wx'})); if (upload.file.truncated) throw new AppError('PHOTO_TOO_LARGE', 'Photos can be up to 20 MB.', 413);
      const h = await open(file, 'r'); let kind = ''; try {const b = Buffer.alloc(12); await h.read(b, 0, 12, 0); kind = b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'png' : b[0] === 255 && b[1] === 216 && b[2] === 255 ? 'jpeg' : b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' ? 'webp' : '';} finally {await h.close();}
      if (!kind) throw new AppError('INVALID_PHOTO', 'Use a PNG, JPG or WebP photo.');
      const t = await tools(), streams = JSON.parse((await run(t.ffprobe, ['-v', 'error', '-show_streams', '-of', 'json', file])).stdout).streams;
      const w0 = streams?.[0]?.width, h0 = streams?.[0]?.height; if (!(w0 > 0 && h0 > 0)) throw new AppError('INVALID_PHOTO', 'This file could not be read as a photo.');
      const k = Math.min(1, 1600 / Math.max(w0, h0)), w = Math.max(2, Math.round(w0 * k / 2) * 2), hh = Math.max(2, Math.round(h0 * k / 2) * 2);
      await run(t.ffmpeg, ['-nostdin', '-v', 'error', '-i', file, '-frames:v', '1', '-vf', `scale=${w}:${hh}:flags=lanczos,format=rgb24`, '-y', out]);
      const asset = await commitFile(store, out, 'image/png', {kind: 'OWNER_PRESENTER_PHOTO', width: w, height: hh});
      const s = aiSettings(store); s.presenter = {...s.presenter, photoAssetId: asset.id}; saveAiSettings(store, s); store.audit('PRESENTER_PHOTO_SET', {assetId: asset.id}); changed();
      return {photoAssetId: asset.id, width: w, height: hh};
    } finally {await rm(file, {force: true}); await rm(out, {force: true}).catch(() => {});}
  });
  app.delete('/api/ai-models/presenter/photo', async () => {const s = aiSettings(store); s.presenter = {...s.presenter, photoAssetId: null}; saveAiSettings(store, s); changed(); return {photoAssetId: null};});
}
