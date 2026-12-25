import type {FastifyInstance} from 'fastify';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, readdir, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {z} from 'zod';
import {AppError, type Job} from '../../packages/core/contracts.js';
import {Store, now} from '../../packages/core/store.js';
import {contained, run, tools} from '../../packages/core/media.js';
import {addGeneratedClip} from './photo-film-footage.js';
import {registerLocalEngine} from '../../packages/aigen/local.js';

/**
 * The video-generation engine: new moving scenes and objects made ON THIS PC, used only as AI
 * footage (backgrounds and atmosphere scenes, never the product's screens) — the editing engine (media understanding, story,
 * layers, review) stays separate. Why local (research 2026-10-15): no subscription
 * video generator with official tooling allows use from inside this app (Sora's API is shut down, Veo has no subscription
 * CLI, Runway / Luma / Kling bill API credits, MiniMax's plan is for interactive use), and metered APIs are not allowed.
 * Engine: OpenVINO GenAI (Apache-2.0) running LTX-Video 2B (Lightricks) exported to OpenVINO int8, on the Intel GPU (else
 * the CPU). Installing it downloads several GB and needs the owner to accept the model's licence first; every generated clip
 * is labelled AI-generated in its provenance and on the film's end card. Its speed on this PC is measured, never assumed.
 */
const ROOT = resolve('tools/videogen'), VENV = join(ROOT, 'venv'), PY = join(VENV, 'Scripts', 'python.exe'), MODEL = join(ROOT, 'models', 'ltx-video-int8'), HF = join(ROOT, 'hf-cache');
export const VIDEOGEN_MODEL = {repo: 'Lightricks/LTX-Video', name: 'LTX-Video 2B (Lightricks), OpenVINO int8', engine: 'OpenVINO GenAI 2026.4.1.0',
  licence: 'LTX-Video model licence (Open RAIL-M for the 0.9.0-0.9.5 weights; the LTXV Open Weights License for later weights: free for companies under $10M yearly revenue, and AI-generated content must be labelled as such). OpenVINO GenAI: Apache-2.0.', url: 'https://huggingface.co/Lightricks/LTX-Video'} as const;
interface Engine {state: 'NOT_INSTALLED' | 'INSTALLING' | 'READY' | 'FAILED'; stage: string | null; error: string | null; acceptedAt: string | null; installedAt: string | null; packages: string[];
  /** Measured speed on this PC: the last generations (seconds of video, size, seconds it took, device). */ runs: Array<{at: string; seconds: number; width: number; height: number; tookSeconds: number; device: string}>}
function migrate(store: Store) {store.db.exec('CREATE TABLE IF NOT EXISTS videogen_engine(key TEXT PRIMARY KEY,json TEXT NOT NULL)');}
function engine(store: Store): Engine {
  migrate(store); const row = store.db.prepare("SELECT json FROM videogen_engine WHERE key='ltx'").get() as {json: string} | undefined, kept = row ? JSON.parse(row.json) as Engine : null;
  const ready = existsSync(PY) && existsSync(join(MODEL, 'model_index.json'));
  if (kept?.state === 'INSTALLING' && !installing) return {...kept, state: ready ? 'READY' : 'FAILED', error: ready ? null : 'The installation stopped (the app closed). Install again.'};
  return kept ? {...kept, state: kept.state === 'INSTALLING' ? 'INSTALLING' : ready ? 'READY' : kept.state === 'READY' ? 'NOT_INSTALLED' : kept.state} : {state: ready ? 'READY' : 'NOT_INSTALLED', stage: null, error: null, acceptedAt: null, installedAt: null, packages: [], runs: []};
}
const saveEngine = (store: Store, e: Engine) => {migrate(store); store.db.prepare("INSERT INTO videogen_engine VALUES('ltx',?) ON CONFLICT(key) DO UPDATE SET json=excluded.json").run(JSON.stringify(e));};
let installing = false;
/** Runs one step of the installation (or a generation), streaming its output lines; the full environment, caches inside tools/videogen. */
function step(exe: string, args: string[], onLine: (line: string) => void, signal?: AbortSignal) {
  return new Promise<void>((ok, fail) => {
    const child = spawn(exe, args, {cwd: ROOT, windowsHide: true, env: {...process.env, HF_HOME: HF, PIP_DISABLE_PIP_VERSION_CHECK: '1', PYTHONIOENCODING: 'utf-8'}});
    const lines = (b: Buffer) => b.toString('utf8').split(/\r?\n|\r/).map(l => l.trim()).filter(Boolean).forEach(onLine);
    child.stdout.on('data', lines); child.stderr.on('data', lines); child.on('error', fail);
    const stop = () => {if (child.pid) spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {windowsHide: true, stdio: 'ignore'});};
    signal?.addEventListener('abort', stop, {once: true});
    child.on('close', code => {signal?.removeEventListener('abort', stop); code === 0 ? ok() : fail(new AppError('VIDEOGEN_STEP_FAILED', `${args.slice(0, 3).join(' ')} failed (exit ${code}).`));});
  });
}
/** Installs the engine in tools/videogen (a project-local Python environment, the pinned packages, the converted model). */
async function install(store: Store) {
  installing = true; let last = '';
  const set = (patch: Partial<Engine>) => saveEngine(store, {...engine(store), ...patch});
  try {
    await mkdir(join(ROOT, 'models'), {recursive: true});
    set({state: 'INSTALLING', stage: 'Creating the Python environment', error: null});
    if (!existsSync(PY)) await step('python', ['-m', 'venv', VENV], l => {last = l;});
    set({stage: 'Installing OpenVINO GenAI and the model converter (a few hundred MB)'});
    await step(PY, ['-m', 'pip', 'install', '--no-input', 'openvino-genai==2026.4.1.0', 'optimum-intel[openvino]', 'diffusers', 'transformers', 'sentencepiece', 'pillow', 'numpy', 'torch', '--extra-index-url', 'https://download.pytorch.org/whl/cpu'], l => {last = l; if (/^(Collecting|Downloading|Installing)/.test(l)) set({stage: `Installing: ${l.slice(0, 120)}`});});
    set({stage: 'Downloading LTX-Video and converting it for this PC (several GB, can take an hour)'});
    await step(join(VENV, 'Scripts', 'optimum-cli.exe'), ['export', 'openvino', '--model', VIDEOGEN_MODEL.repo, '--weight-format', 'int8', '--task', 'text-to-video', MODEL], l => {last = l; if (/%|Downloading|Export|Applying|Saving/i.test(l)) set({stage: `Converting: ${l.slice(0, 120)}`});});
    let packages: string[] = [];
    await step(PY, ['-m', 'pip', 'freeze'], l => {if (/^(openvino|optimum|diffusers|transformers|torch)[^=]*==/i.test(l)) packages.push(l);});
    packages = [...new Set(packages)];
    if (!existsSync(join(MODEL, 'model_index.json'))) throw new AppError('VIDEOGEN_MODEL_MISSING', 'The converted model is incomplete.');
    set({state: 'READY', stage: null, installedAt: now(), packages}); store.audit('VIDEOGEN_INSTALLED', {model: VIDEOGEN_MODEL.repo, packages});
  } catch (error) {
    set({state: 'FAILED', stage: null, error: `${error instanceof Error ? error.message : 'The installation failed.'}${last ? ` Last output: ${last.slice(0, 300)}` : ''}`}); store.audit('VIDEOGEN_INSTALL_FAILED', {reason: error instanceof AppError ? error.code : 'UNEXPECTED'});
  } finally {installing = false;}
}

const SIZES = {WIDE: [768, 448], WIDE_SMALL: [512, 288], VERTICAL: [448, 768], SQUARE: [512, 512]} as const;
const NEGATIVE = 'text, letters, words, numbers, logo, watermark, user interface, screen, low quality, blurry, distorted, deformed';
export const GenerateSchema = z.object({prompt: z.string().trim().min(8).max(600), seconds: z.number().min(1).max(5).default(3), size: z.enum(['WIDE', 'WIDE_SMALL', 'VERTICAL', 'SQUARE']).default('WIDE_SMALL'), seed: z.number().int().min(0).max(2_147_483_647).nullable().default(null), steps: z.number().int().min(8).max(50).default(20)}).strict();
/** Whether the engine can generate now, and a time estimate from its measured runs on this PC (seconds). */
export const videogenReady = (store: Store) => engine(store).state === 'READY';
export function generationEstimate(store: Store, seconds: number, size: keyof typeof SIZES = 'WIDE_SMALL'): {perClip: number; measured: boolean} {
  const runs = engine(store).runs, [w, h] = SIZES[size], px = w * h * seconds;
  if (!runs.length) return {perClip: Math.round(seconds * 240), measured: false};
  const rate = runs.reduce((a, r) => a + r.tookSeconds / Math.max(1, r.width * r.height * r.seconds), 0) / runs.length;
  return {perClip: Math.round(rate * px), measured: true};
}
/** Worker: one generation on this PC → frames → an MP4 → AI footage of the project (checked for text like every clip). */
export async function executeVideoGen(store: Store, job: Job, signal?: AbortSignal, onStage: (s: string) => void = () => {}) {
  await generateFootage(store, job.projectId, GenerateSchema.parse(job.payload), signal, onStage);
}
/** One generation (also called by the from-scratch film worker); returns the new AI footage clip. */
export async function generateFootage(store: Store, projectId: string, body: z.infer<typeof GenerateSchema>, signal?: AbortSignal, onStage: (s: string) => void = () => {}, tags?: Record<string, string>) {
  const e = engine(store);
  if (e.state !== 'READY') throw new AppError('VIDEOGEN_NOT_INSTALLED', 'The video generator is not installed on this PC yet (Media → AI footage → Install).', 409);
  const fps = 24, frames = Math.round(body.seconds * fps / 8) * 8 + 1, [width, height] = SIZES[body.size], seed = body.seed ?? Math.floor(Math.random() * 2_000_000_000);
  const work = join(store.root, 'staging', `videogen-${randomUUID()}`); await contained(store.root, join(store.root, 'staging')); await mkdir(work, {recursive: true});
  const began = Date.now(); let device = 'GPU', error = '';
  try {
    onStage('Loading the video model on this PC · 2 %');
    await step(PY, [join(ROOT, 'generate.py'), JSON.stringify({model: MODEL, prompt: body.prompt, negative: NEGATIVE, width, height, frames, fps, steps: body.steps, guidance: 3, seed, out: join(work, 'frames'), device: 'GPU'})], line => {
      let msg: {step?: number; total?: number; device?: string; error?: string} | null = null; try {msg = JSON.parse(line);} catch {return;}
      if (msg?.device) device = msg.device; if (msg?.error) error = msg.error;
      if (msg?.step && msg.total) onStage(`Generating on this PC (${device}): step ${msg.step} of ${msg.total} · ${Math.round(5 + msg.step / msg.total * 85)} %`);
    }, signal).catch(failure => {throw new AppError('VIDEOGEN_FAILED', error || (failure instanceof Error ? failure.message : 'The generation failed.'));});
    onStage('Encoding the clip · 92 %');
    const t = await tools(), mp4 = join(work, 'clip.mp4');
    if (!(await readdir(join(work, 'frames'))).some(f => f.endsWith('.png'))) throw new AppError('VIDEOGEN_FAILED', 'The generator returned no frames.');
    await run(t.ffmpeg, ['-v', 'error', '-framerate', String(fps), '-i', join(work, 'frames', 'f%05d.png'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'medium', '-movflags', '+faststart', '-y', mp4], {signal, timeoutMs: 300_000});
    const took = Math.round((Date.now() - began) / 1000), name = `Generated · ${body.prompt.slice(0, 60)}`;
    onStage('Checking the clip for text (Windows OCR) · 96 %');
    const clip = await addGeneratedClip(store, projectId, mp4, name, {tool: `${VIDEOGEN_MODEL.name} on this PC (${device})`, date: now().slice(0, 10), rights: `Generated on this PC from the owner's prompt. ${VIDEOGEN_MODEL.licence}`}, {prompt: body.prompt, seed, model: VIDEOGEN_MODEL.repo, engine: VIDEOGEN_MODEL.engine, device, tookSeconds: took, ...(tags ? {tags} : {})});
    const latest = engine(store); saveEngine(store, {...latest, runs: [{at: now(), seconds: Math.round((frames / fps) * 10) / 10, width, height, tookSeconds: took, device}, ...latest.runs].slice(0, 10)});
    store.audit('VIDEOGEN_CLIP', {projectId, seconds: frames / fps, width, height, tookSeconds: took, device, seed});
    onStage('Complete · 100 %');
    return clip;
  } finally {await rm(work, {recursive: true, force: true}).catch(() => {});}
}

export function registerVideoGen(app: FastifyInstance, store: Store, changed: () => void) {
  // This engine is reached through the model registry (packages/aigen/adapters/local-ltx.ts), never by name.
  registerLocalEngine('local-ltx', async (_model, req, r) => generateFootage(store, r.projectId, GenerateSchema.parse({prompt: req.prompt, seconds: Math.min(5, Math.max(1, Math.round(req.seconds ?? 3))),
    size: req.aspect === '9:16' ? 'VERTICAL' : req.aspect === '1:1' ? 'SQUARE' : req.resolution === '512x288' ? 'WIDE_SMALL' : 'WIDE', seed: req.seed ?? null}), r.signal, r.onStage, r.tags));
  const uuid = z.string().uuid();
  const view = () => {const e = engine(store), r = e.runs[0]; return {...e, model: VIDEOGEN_MODEL, sizes: Object.keys(SIZES), speed: r ? `${r.tookSeconds} s for ${r.seconds} s of video at ${r.width}×${r.height} on the ${r.device}` : null};};
  app.get('/api/videogen', async () => view());
  // Installing needs the owner to accept the model's licence (the install downloads several GB into tools/videogen).
  app.post('/api/videogen/install', async req => {
    const {acceptLicence} = z.object({acceptLicence: z.literal(true)}).strict().parse(req.body);
    if (installing || engine(store).state === 'INSTALLING') throw new AppError('VIDEOGEN_INSTALLING', 'The video generator is already being installed.', 409);
    saveEngine(store, {...engine(store), state: 'INSTALLING', stage: 'Starting', error: null, acceptedAt: acceptLicence ? now() : null});
    store.audit('VIDEOGEN_LICENCE_ACCEPTED', {model: VIDEOGEN_MODEL.repo, licence: VIDEOGEN_MODEL.licence});
    void install(store).finally(changed); changed(); return view();
  });
  app.post<{Params: {id: string}}>('/api/projects/:id/footage/generate', async req => {
    const projectId = uuid.parse(req.params.id), body = GenerateSchema.parse(req.body); store.project(projectId);
    if (engine(store).state !== 'READY') throw new AppError('VIDEOGEN_NOT_INSTALLED', 'Install the video generator first (Media → AI footage).', 409);
    const job = store.enqueue(projectId, 'VIDEOGEN', body, `${projectId}:videogen:${randomUUID()}`);
    store.audit('VIDEOGEN_REQUESTED', {projectId, jobId: job.id, seconds: body.seconds, size: body.size}); changed();
    return {jobId: job.id, ...view()};
  });
}
