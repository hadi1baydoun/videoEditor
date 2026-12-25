#!/usr/bin/env node
/**
 * One-command setup for Windows (used by setup.cmd). Safe to run again: finished steps are skipped.
 *
 *   node scripts/setup.mjs             packages + FFmpeg + build
 *   node scripts/setup.mjs --voice     also installs the free offline narration voice (Kokoro, ~100 MB + Python packages)
 *   node scripts/setup.mjs --sounds    also downloads the starter music and sound effects (up to 300 MB)
 *   node scripts/setup.mjs --all       everything above
 *
 * Everything stays inside this folder: no administrator rights, no PATH or registry changes.
 */
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';

const ROOT = resolve(import.meta.dirname, '..'), args = new Set(process.argv.slice(2)), all = args.has('--all');
process.chdir(ROOT);
const step = text => console.log(`\n=== ${text}`);
const stop = text => {console.error(`\nSetup stopped: ${text}`); process.exit(1);};
const run = (exe, list, options = {}) => spawnSync(exe, list, {stdio: 'inherit', windowsHide: true, ...options}).status === 0;
const read = (exe, list) => {const r = spawnSync(exe, list, {encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024}); return r.status === 0 ? `${r.stdout}${r.stderr}` : null;};

if (process.platform !== 'win32' || process.arch !== 'x64') stop('this app supports 64-bit Windows 10 and 11 only.');
const [major, minor, patch] = process.versions.node.split('.').map(Number);
if (major !== 24 || minor < 11 || (minor === 11 && patch < 1)) stop(`Node.js 24 (24.11.1 or newer) is needed; this is ${process.version}. Install it from https://nodejs.org or run: winget install OpenJS.NodeJS.LTS`);

async function packages() {
  step('1/3  Installing packages');
  if (!run('npm ci --ignore-scripts --no-audit --no-fund', [], {shell: true})) stop('the packages could not be installed. Check your internet connection and run setup again.');
}

// The pinned FFmpeg build: downloaded from its publisher, checked against its SHA-256, unpacked into tools/media.
const FFMPEG = '9.0.2', MEDIA = join(ROOT, 'tools', 'media'), PATHS = join(MEDIA, 'paths.json');
const EVIDENCE_FILTERS = ['drawbox', 'showinfo', 'crop', 'scale', 'pad', 'format', 'xstack', 'freezedetect', 'select', 'silencedetect', 'setpts', 'asetpts', 'null'];
const FIXTURE_FILTERS = ['testsrc2', 'drawbox', 'drawtext', 'trim', 'setpts', 'concat'];
async function ffmpeg() {
  step('2/3  Installing FFmpeg');
  const bin = join(MEDIA, `ffmpeg-${FFMPEG}-essentials_build`, 'bin'), exe = join(bin, 'ffmpeg.exe'), probe = join(bin, 'ffprobe.exe');
  if (!existsSync(exe) || !existsSync(probe)) {
    if (!run(process.execPath, [join(MEDIA, 'fetch-native.mjs'), 'ffmpeg'])) stop('FFmpeg could not be downloaded. Run setup again: the download continues where it stopped.');
    // Windows' own tar reads .7z; another tar on PATH (Git's) does not.
    const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), archive = join(MEDIA, 'downloads', `ffmpeg-${FFMPEG}-essentials_build.7z`);
    if (!run(tar, ['-xf', archive, '-C', MEDIA])) stop('FFmpeg could not be unpacked.');
  }
  const version = read(exe, ['-version']), filterText = read(exe, ['-hide_banner', '-filters']), encoders = read(exe, ['-hide_banner', '-encoders']);
  if (!version || !filterText || !encoders || !read(probe, ['-version'])) stop('FFmpeg was installed but does not start on this PC.');
  const filters = new Set([...filterText.matchAll(/^\s*[T.SC|]{2,3}\s+(\w+)\s/gm)].map(m => m[1])), missing = list => list.filter(f => !filters.has(f));
  const h264 = /^\s*V\S*\s+libx264\s/m.test(encoders);
  await writeFile(PATHS, JSON.stringify({ffmpeg: exe, ffprobe: probe, version: version.split('\n')[0].trim().split(' ')[2], source: 'gyan-standalone',
    capabilities: {ingest: true, evidence: !missing(EVIDENCE_FILTERS).length, fixture: h264 && !missing(FIXTURE_FILTERS).length, h264Encoder: h264},
    missingFilters: missing([...new Set([...EVIDENCE_FILTERS, ...FIXTURE_FILTERS])])}, null, 2));
  console.log(`FFmpeg ${FFMPEG} is ready.`);
}

async function build() {
  step('3/3  Building the app');
  if (!run('npm run build', [], {shell: true})) stop('the build failed. Please open an issue with the text above.');
}

// Kokoro-82M (Apache-2.0), pinned files with their SHA-256.
const KOKORO = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/';
const VOICE_FILES = {
  'onnx/model_quantized.onnx': 'fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478',
  'voices/am_fenrir.bin': 'c27989f741f7ee34d273a39d8a595cc0837d35f5ced9a29b7cc162614616df43',
  'voices/am_michael.bin': '1d1f21dd8da39c30705cd4c75d039d265e9bc4a2a93ed09bc9e1b1225eb95ba1',
  'voices/am_puck.bin': 'fcf73c989033e9233e0b98713eca600c8c74dcc1614b37009d5450ff4a2274a0',
  'voices/af_heart.bin': 'd583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b',
  'voices/af_bella.bin': 'f69d836209b78eb8c66e75e3cda491e26ea838a3674257e9d4e5703cbaf55c8b',
  'voices/bf_emma.bin': '669fe0647f9dd04fcab92f1439a40eeb4c8b4ab1f82e4996fe3d918ce4a63b73',
  'voices/bm_george.bin': 'c4b235a4c1f2cd3b939fed08b899ce9385638b763f7b73a59616c4fc9bd6c9bc'
};
async function voice() {
  step('Free narration voice (Kokoro)');
  const folder = join(ROOT, 'tools', 'kokoro'), python = join(folder, 'venv', 'Scripts', 'python.exe');
  const sha = data => createHash('sha256').update(data).digest('hex');
  if (!existsSync(python)) {
    const good = text => /Python 3\.1[0-3]\./.test(text ?? '');
    const found = [['py', ['-3.12']], ['py', ['-3.13']], ['py', ['-3.11']], ['py', ['-3.10']], ['python', []]].find(([exe, pre]) => good(read(exe, [...pre, '--version'])));
    if (!found) stop('the free voice needs Python 3.10 to 3.13. Run: winget install Python.Python.3.12   and then run setup again.');
    if (!run(found[0], [...found[1], '-m', 'venv', join(folder, 'venv')])) stop('the Python environment could not be created.');
  }
  if (!run(python, ['-m', 'pip', 'install', '--disable-pip-version-check', '--quiet', '-r', join(folder, 'requirements.txt')])) stop('the voice packages could not be installed.');
  await mkdir(folder, {recursive: true});
  for (const [path, hash] of Object.entries(VOICE_FILES)) {
    const file = join(folder, path.split('/').pop());
    if (existsSync(file) && sha(await readFile(file)) === hash) continue;
    console.log(`Downloading ${path}`);
    let data = null;
    for (let attempt = 1; attempt <= 3 && !data; attempt++) {
      try {const r = await fetch(KOKORO + path, {signal: AbortSignal.timeout(15 * 60_000)}); if (!r.ok) throw new Error(`HTTP ${r.status}`); data = Buffer.from(await r.arrayBuffer());}
      catch (error) {if (attempt === 3) stop(`${path} could not be downloaded (${error.message}). Run setup again.`);}
    }
    if (sha(data) !== hash) stop(`${path} did not match its checksum, so it was not used.`);
    await writeFile(`${file}.part`, data); await rename(`${file}.part`, file);
  }
  console.log('The free voice is ready. It is the default voice in Settings.');
}

async function sounds() {
  step('Starter music and sound effects');
  if (!run(process.execPath, [join(ROOT, 'scripts', 'fetch-sound-pack.mjs')])) console.warn('Some sounds could not be downloaded. You can try again in the app: Music > Starter pack.');
}

if (!args.has('--only-extras')) {await packages(); await ffmpeg(); await build();}
if (all || args.has('--voice')) await voice();
if (all || args.has('--sounds')) await sounds();
console.log(`\nSetup is complete. Start the app with start.cmd (or: npm run app).${all || args.has('--voice') ? '' : '\nOptional: "setup.cmd --voice" adds the free offline voice, "setup.cmd --sounds" adds music and sound effects.'}`);
