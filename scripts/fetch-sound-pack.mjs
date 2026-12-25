#!/usr/bin/env node
/**
 * Starter sound pack: downloads a small set of licence-checked music tracks and sound effects into assets/,
 * checks each file's quality, normalizes it and records its source and licence in assets/LICENSES.json. Re-runnable: files
 * already kept are skipped, rejected candidates are remembered, partial downloads resume (3 retries each).
 *
 *   node scripts/fetch-sound-pack.mjs            (prints "PROGRESS <0-100> <text>" lines for the app)
 *
 * Sources (whatever works from this PC; a source that blocks is skipped, never bypassed):
 *   music — incompetech.com (Kevin MacLeod, CC BY 4.0), then Openverse → Jamendo (CC0 / CC BY only)
 *   sfx   — Openverse → Freesound (CC0 only), Kenney.nl UI audio (CC0), Mixkit (Mixkit free licence, direct files only)
 * Licence rule: CC0, CC BY, the Mixkit free licence or the Pixabay licence; NC / ND / SA / personal-use / unknown are rejected.
 */
import {createHash} from 'node:crypto';
import {createWriteStream, existsSync} from 'node:fs';
import {mkdir, readFile, readdir, rename, rm, stat, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';

const ROOT = process.cwd(), ASSETS = join(ROOT, 'assets'), LICENSES = join(ASSETS, 'LICENSES.json'), STATE = join(ASSETS, '.sound-pack-state.json');
const BUDGET = 300 * 1024 * 1024, UA = 'AlgonneyVideoFactory/0.1 (local sound pack)';
const MUSIC = {epic: 3, 'motivational-tech': 3, 'dark-cyber': 2, 'calm-corporate': 2, 'uplifting-electronic': 2};
const SFX = {whoosh: 4, impact: 4, riser: 3, sub_drop: 2, reverse_swell: 2, soft_click: 3, glass_lift: 2, shimmer: 2, tick: 2};
const CC_BY4 = 'https://creativecommons.org/licenses/by/4.0/', CC0 = 'https://creativecommons.org/publicdomain/zero/1.0/', MIXKIT = 'https://mixkit.co/license/#sfxFree';
const paths = JSON.parse(await readFile(join(ROOT, 'tools', 'media', 'paths.json'), 'utf8'));
const log = (...a) => console.log(...a), progress = (pct, text) => log(`PROGRESS ${Math.max(0, Math.min(100, Math.round(pct)))} ${text}`);
const slug = t => t.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'file';
const sha = buf => createHash('sha256').update(buf).digest('hex');

// ── state ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const readJson = async (file, fallback) => {try {return JSON.parse(await readFile(file, 'utf8'));} catch {return fallback;}};
const lic = await readJson(LICENSES, {generatedAt: null, entries: []}), state = await readJson(STATE, {rejected: {}, runs: []});
// Tracks checked before this version was published are not downloaded again just to be rejected.
state.rejected = {...(await readJson(join(ROOT, 'config', 'sound-pack-skip.json'), {rejected: {}})).rejected, ...state.rejected};
const run = {startedAt: new Date().toISOString(), downloadedBytes: 0, kept: [], rejected: [], sourcesBlocked: []};
const save = async () => {lic.generatedAt = new Date().toISOString(); await writeFile(LICENSES, JSON.stringify(lic, null, 2)); await writeFile(STATE, JSON.stringify(state, null, 2));};
const have = (kind, group) => lic.entries.filter(e => e.kind === kind && e.group === group && existsSync(join(ROOT, e.file)));
const known = key => lic.entries.some(e => e.key === key) || !!state.rejected[key];
const reject = (key, label, reason) => {state.rejected[key] = {label, reason, at: new Date().toISOString()}; run.rejected.push({label, reason}); log(`REJECT ${label}: ${reason}`);};
const totalBytes = async () => {let n = 0; for (const e of lic.entries) try {n += (await stat(join(ROOT, e.original ?? e.file))).size;} catch {} return n;};

// ── tools ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
function exec(exe, args, binary = false) {
  return new Promise((ok, no) => {const p = spawn(exe, args, {windowsHide: true}); const out = [], err = [];
    p.stdout.on('data', d => out.push(d)); p.stderr.on('data', d => err.push(d));
    p.on('error', no); p.on('close', code => {const o = Buffer.concat(out), e = Buffer.concat(err).toString(); code === 0 ? ok({stdout: binary ? o : o.toString(), stderr: e}) : no(new Error(`${exe.split(/[\\/]/).pop()} exit ${code}: ${e.slice(-300)}`));});});
}
const ffmpeg = args => exec(paths.ffmpeg, ['-hide_banner', '-nostdin', ...args]), ffprobe = args => exec(paths.ffprobe, ['-v', 'error', ...args]);
async function probe(file) {const j = JSON.parse((await ffprobe(['-show_entries', 'format=duration,bit_rate:stream=sample_rate,codec_type,channels', '-of', 'json', file])).stdout), a = (j.streams ?? []).find(s => s.codec_type === 'audio');
  return {duration: Number(j.format?.duration ?? 0), bitRate: Number(j.format?.bit_rate ?? 0), sampleRate: Number(a?.sample_rate ?? 0), channels: Number(a?.channels ?? 0)};}

// ── network: polite, resumable, 3 retries ─────────────────────────────────────────────────────────────────────────────────
const blocked = new Set();
async function get(url, {json = false, text = false, timeout = 30_000} = {}) {
  const host = new URL(url).host; if (blocked.has(host)) throw new Error(`${host} is blocked from this PC`);
  for (let attempt = 1; ; attempt++) {
    try {const r = await fetch(url, {headers: {'user-agent': UA, accept: json ? 'application/json' : '*/*'}, redirect: 'follow', signal: AbortSignal.timeout(timeout)});
      if (r.status === 401 || r.status === 403 || r.status === 429) {if (r.status !== 429) {blocked.add(host); run.sourcesBlocked.push(`${host} (${r.status})`);} throw new Error(`${host} answered ${r.status}`);}
      if (!r.ok) throw new Error(`${url} → ${r.status}`);
      return json ? await r.json() : text ? await r.text() : Buffer.from(await r.arrayBuffer());}
    catch (e) {if (attempt >= 3 || blocked.has(host)) throw e; await new Promise(res => setTimeout(res, 1500 * attempt));}
  }
}
/** One file, resumed from its .part on retry; refuses files over maxBytes. */
async function download(url, file, maxBytes) {
  const part = `${file}.part`; await mkdir(join(file, '..'), {recursive: true});
  for (let attempt = 1; ; attempt++) {
    let have0 = 0; try {have0 = (await stat(part)).size;} catch {}
    try {
      const r = await fetch(url, {headers: {'user-agent': UA, ...(have0 ? {range: `bytes=${have0}-`} : {})}, redirect: 'follow', signal: AbortSignal.timeout(180_000)});
      if (r.status === 403 || r.status === 401) {blocked.add(new URL(url).host); throw new Error(`${new URL(url).host} answered ${r.status}`);}
      if (!r.ok && r.status !== 206) throw new Error(`download ${r.status}`);
      const resumed = r.status === 206, size = Number(r.headers.get('content-length') ?? 0) + (resumed ? have0 : 0);
      if (size > maxBytes) throw Object.assign(new Error(`file is ${(size / 1048576).toFixed(1)} MB (limit ${(maxBytes / 1048576).toFixed(0)} MB)`), {final: true});
      const out = createWriteStream(part, {flags: resumed ? 'a' : 'w'}); let got = resumed ? have0 : 0;
      for await (const chunk of r.body) {got += chunk.length; run.downloadedBytes += chunk.length; if (got > maxBytes) {out.destroy(); throw Object.assign(new Error('file too large'), {final: true});} if (!out.write(chunk)) await new Promise(res => out.once('drain', res));}
      await new Promise((res, rej) => out.end(err => err ? rej(err) : res()));
      await rename(part, file); return;
    } catch (e) {if (e.final || attempt >= 3 || blocked.has(new URL(url).host)) {await rm(part, {force: true}); throw e;} await new Promise(res => setTimeout(res, 2000 * attempt));}
  }
}

// ── quality gates ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Loudness per second (dB RMS), from an 8 kHz mono reduction. */
async function energyCurve(file) {
  const {stderr} = await ffmpeg(['-i', file, '-af', 'aresample=8000,aformat=channel_layouts=mono,asetnsamples=8000,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level', '-f', 'null', '-']);
  return [...stderr.matchAll(/RMS_level=(-?[\d.]+|-inf)/g)].map(m => m[1] === '-inf' ? -100 : Number(m[1]));
}
async function silenceShare(file, duration) {const {stderr} = await ffmpeg(['-i', file, '-af', 'silencedetect=noise=-45dB:d=1.5', '-f', 'null', '-']); return [...stderr.matchAll(/silence_duration: ([\d.]+)/g)].reduce((a, m) => a + Number(m[1]), 0) / Math.max(1, duration);}
async function musicGate(file, mood, tags) {
  const p = await probe(file);
  if (p.bitRate < 128_000) return {ok: false, reason: `bitrate ${Math.round(p.bitRate / 1000)} kbps (< 128)`};
  if (![44100, 48000].includes(p.sampleRate)) return {ok: false, reason: `sample rate ${p.sampleRate} Hz`};
  if (p.duration < 60 || p.duration > 240) return {ok: false, reason: `length ${Math.round(p.duration)} s (60-240 s)`};
  if (/\b(vocals?|singing|singer|lyrics|voice|rap|choir)\b/i.test(tags.join(' '))) return {ok: false, reason: 'vocals in its tags'};
  const silent = await silenceShare(file, p.duration); if (silent > 0.2) return {ok: false, reason: `${Math.round(silent * 100)} % silence`};
  // Real dynamics: the 4-second loudness must rise to at least one strong peak above its quiet parts (flat loops fail).
  const e = await energyCurve(file), sm = e.map((_, i) => {const w = e.slice(Math.max(0, i - 2), i + 2); return w.reduce((a, v) => a + v, 0) / w.length;}), sorted = [...sm].sort((a, b) => a - b);
  const low = sorted[Math.floor(sorted.length * 0.2)] ?? -100, peak = Math.max(...sm), at = sm.indexOf(peak) / Math.max(1, sm.length), rise = peak - low, need = mood === 'epic' ? 8 : 5;
  if (rise < need) return {ok: false, reason: `flat: the energy rises only ${rise.toFixed(1)} dB (needs ${need})`};
  if (mood === 'epic' && at < 0.2) return {ok: false, reason: 'no build: its strongest part is in the first fifth'};
  return {ok: true, quality: {bitrateKbps: Math.round(p.bitRate / 1000), sampleRate: p.sampleRate, seconds: Math.round(p.duration * 10) / 10, silencePct: Math.round(silent * 100), riseDb: Math.round(rise * 10) / 10, peakAt: Math.round(at * 100) / 100}};
}
async function sfxGate(src, out) {
  const p = await probe(src); if (!p.duration) return {ok: false, reason: 'not readable audio'};
  const tmp = `${out}.trim.wav`;
  await ffmpeg(['-y', '-i', src, '-af', 'silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse', '-ar', '48000', '-ac', '2', tmp]);
  const t = await probe(tmp); if (t.duration < 0.1 || t.duration > 4) {await rm(tmp, {force: true}); return {ok: false, reason: `length ${t.duration.toFixed(2)} s after trimming (0.1-4 s)`};}
  const {stderr} = await ffmpeg(['-i', tmp, '-af', 'astats=measure_overall=Flat_factor+Peak_level:measure_perchannel=none,volumedetect', '-f', 'null', '-']);
  const max = Number(/max_volume: (-?[\d.]+) dB/.exec(stderr)?.[1] ?? -99), flat = Number(/Flat factor: ([\d.]+)/.exec(stderr)?.[1] ?? 0);
  if (flat > 2) {await rm(tmp, {force: true}); return {ok: false, reason: `clipped (flat factor ${flat})`};}
  if (max < -60) {await rm(tmp, {force: true}); return {ok: false, reason: 'almost silent'};}
  await ffmpeg(['-y', '-i', tmp, '-af', `volume=${(-1 - max).toFixed(2)}dB`, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', out]); await rm(tmp, {force: true});
  return {ok: true, quality: {seconds: Math.round(t.duration * 100) / 100, gainDb: Math.round((-1 - max) * 10) / 10, peakDbfs: -1}};
}

// ── music sources ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Themes that never fit a modern product film, whatever their feel tags say (seasonal, novelty, period dances). */
const OFF_THEME = /\b(holiday|christmas|xmas|santa|krampus|halloween|easter|ragtime|polka|waltz|march|circus|cartoon|kids|lullaby|medieval|renaissance|tavern|western|hillbilly|silly|funny|comedy|entertainer|rag)\b/i;
const MOOD = {
  epic: {feel: /\b(epic|action|intense|driving|heroic|aggressive)\b/i, not: /\b(medieval|ren faire|humorous|silly|christmas|funny|bouncy|polka)\b/i, q: ['epic cinematic trailer', 'epic orchestral']},
  'motivational-tech': {feel: /\b(uplifting|bright|driving|grooving|hopeful)\b/i, inst: /synth|electronic|electric/i, not: /\b(medieval|christmas|silly)\b/i, q: ['motivational technology', 'inspiring corporate electronic']},
  'dark-cyber': {feel: /\b(dark|mysterious|ominous|suspenseful|eerie|tense)\b/i, inst: /synth|electronic|bass/i, not: /\b(medieval|christmas|silly|horror)\b/i, q: ['dark cyberpunk', 'dark synthwave']},
  'calm-corporate': {feel: /\b(calming|relaxed|peaceful|bright|hopeful)\b/i, inst: /piano|guitar|strings/i, not: /\b(dark|medieval|christmas|silly)\b/i, q: ['calm corporate', 'soft piano background']},
  'uplifting-electronic': {feel: /\b(uplifting|bright|happy|grooving)\b/i, inst: /synth|electronic|electric/i, not: /\b(medieval|christmas|silly)\b/i, q: ['uplifting electronic', 'happy electronic']},
};
const len = t => {const [h, m, s] = (t ?? '0:0:0').split(':').map(Number); return h * 3600 + m * 60 + s;};
let pieces = null;
async function incompetech(mood) {
  pieces ??= await get('https://incompetech.com/music/royalty-free/pieces.json', {json: true}).catch(e => {log(`SOURCE incompetech skipped: ${e.message}`); return [];});
  const m = MOOD[mood];
  return (Array.isArray(pieces) ? pieces : Object.values(pieces)).filter(p => m.feel.test(p.feel ?? '') && !m.not.test(`${p.feel} ${p.description}`) && !OFF_THEME.test(`${p.title} ${p.description} ${p.feel}`) && (!m.inst || m.inst.test(p.instruments ?? '')) && len(p.length) >= 60 && len(p.length) <= 240)
    .sort((a, b) => String(b.uploaded).localeCompare(String(a.uploaded)))
    .map(p => ({key: `incompetech:${p.isrc ?? p.filename}`, title: p.title, author: 'Kevin MacLeod', source: 'incompetech.com', sourceUrl: `https://incompetech.com/music/royalty-free/index.html?isrc=${encodeURIComponent(p.isrc ?? '')}`,
      mediaUrl: `https://incompetech.com/music/royalty-free/mp3-royaltyfree/${encodeURIComponent(p.filename)}`, license: 'CC BY 4.0', licenseUrl: CC_BY4, tags: [p.feel, p.instruments].filter(Boolean).join(', ').split(/,\s*/),
      attribution: `"${p.title}" Kevin MacLeod (incompetech.com) Licensed under Creative Commons: By Attribution 4.0 License ${CC_BY4}`}));
}
/** Openverse result → candidate, only CC0 / CC BY with the canonical licence URL (no NC / ND / SA). */
function openverseItem(r) {
  const l = String(r.license ?? '').toLowerCase(), url = String(r.license_url ?? '');
  if (!((l === 'cc0' && url.startsWith(CC0)) || (l === 'by' && /^https:\/\/creativecommons\.org\/licenses\/by\/[234]\.[05]\/$/.test(url)))) return null;
  return {key: `openverse:${r.id}`, title: r.title || 'Untitled', author: r.creator || 'Unknown', source: `${r.source} via Openverse`, sourceUrl: r.foreign_landing_url, mediaUrl: r.url, license: l === 'cc0' ? 'CC0 1.0' : `CC BY ${r.license_version}`, licenseUrl: url,
    tags: (r.tags ?? []).map(t => t.name), seconds: typeof r.duration === 'number' ? r.duration / 1000 : null, attribution: l === 'cc0' ? `"${r.title}" by ${r.creator} (${r.foreign_landing_url}) — CC0 1.0 public domain dedication` : `"${r.title}" by ${r.creator} (${r.foreign_landing_url}) — licensed under CC BY ${r.license_version} ${url}`};
}
async function openverse(q, {source, license, extra = ''}) {
  const url = `https://api.openverse.org/v1/audio/?q=${encodeURIComponent(q)}&license=${license}&source=${source}&page_size=20${extra}`;
  try {const j = await get(url, {json: true}); await new Promise(r => setTimeout(r, 1200)); return (j.results ?? []).map(openverseItem).filter(Boolean);} catch (e) {log(`SOURCE openverse "${q}" skipped: ${e.message}`); return [];}
}

// ── sfx sources ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Game / UI feedback sounds that never belong in a film score, whatever their category words say. */
const NOT_FILM_SFX = /\b(buzzer|wrong|error|fail(ure)?|alarm|beep|game over|lose|losing|notification|cartoon)\b/i;
const SFX_Q = {whoosh: ['whoosh', 'swoosh transition'], impact: ['cinematic impact', 'trailer hit boom'], riser: ['riser', 'cinematic riser build'], sub_drop: ['sub drop', 'bass drop boom'], reverse_swell: ['reverse swell', 'reverse cymbal'],
  soft_click: ['soft ui click', 'mouse click soft'], glass_lift: ['soft air whoosh', 'glass swoosh'], shimmer: ['shimmer', 'sparkle magic'], tick: ['clock tick', 'ui tick']};
const SFX_WORDS = {whoosh: /whoosh|swoosh|swish|woosh|swipe/i, impact: /impact|hit|boom|slam|thud/i, riser: /rise|riser|build|uplift|tension/i, sub_drop: /sub|drop|bass|boom/i, reverse_swell: /reverse|swell|suck|rewind/i,
  soft_click: /click|tap|press|button/i, glass_lift: /air|soft|whoosh|swoosh|glass|breeze/i, shimmer: /shimmer|sparkle|magic|twinkle|glitter|chime/i, tick: /tick|clock|tock/i};
async function mixkit(type) {
  const pages = {whoosh: ['whoosh'], impact: ['impact', 'hit'], riser: ['discover/riser', 'transition'], sub_drop: ['bass', 'impact'], reverse_swell: ['transition', 'cinematic'], soft_click: ['click'], glass_lift: ['whoosh', 'swoosh'], shimmer: ['magic'], tick: ['click', 'clock']}[type] ?? [];
  const out = [];
  for (const page of pages) {
    let html; try {html = await get(`https://mixkit.co/free-sound-effects/${page}/`, {text: true});} catch (e) {log(`SOURCE mixkit ${page} skipped: ${e.message}`); continue;}
    for (const card of html.split('class="item-grid__item"').slice(1)) {
      const media = /data-audio-player-preview-url-value="(https:\/\/assets\.mixkit\.co\/[^"]+\.mp3)"/.exec(card)?.[1], id = /data-audio-player-item-id-value="(\d+)"/.exec(card)?.[1], title = /item-grid-card__title">\s*([^<]+?)\s*</.exec(card)?.[1];
      if (!media || !id || !title || !SFX_WORDS[type].test(title)) continue;
      out.push({key: `mixkit:${id}`, title, author: 'Mixkit', source: 'mixkit.co', sourceUrl: `https://mixkit.co/free-sound-effects/${page}/`, mediaUrl: media, license: 'Mixkit Sound Effects Free License', licenseUrl: MIXKIT, tags: [type], attribution: `"${title}" from Mixkit (mixkit.co) — Mixkit Sound Effects Free License, no attribution required`});
    }
  }
  return out;
}
let kenneyFiles = null;
async function kenney(type) {
  if (!['soft_click', 'tick'].includes(type)) return [];
  if (!kenneyFiles) {
    kenneyFiles = [];
    try {const page = await get('https://kenney.nl/assets/ui-audio', {text: true}), zip = /https:\/\/kenney\.nl\/media\/pages\/assets\/ui-audio\/[^"' ]+\.zip/.exec(page)?.[0]; if (!zip) throw new Error('no zip link');
      const dir = join(tmpdir(), 'avf-kenney-ui'), file = join(dir, 'ui-audio.zip'); await mkdir(dir, {recursive: true}); await download(zip, file, 20 * 1024 * 1024);
      await exec('tar', ['-xf', file, '-C', dir]);
      const walk = async d => (await Promise.all((await readdir(d, {withFileTypes: true})).map(e => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]))).flat();
      kenneyFiles = (await walk(dir)).filter(f => /\.(ogg|wav|mp3)$/i.test(f));
    } catch (e) {log(`SOURCE kenney skipped: ${e.message}`);}
  }
  const want = type === 'tick' ? /tick|switch/i : /click/i;
  return kenneyFiles.filter(f => want.test(f.split(/[\\/]/).pop())).map(f => {const name = f.split(/[\\/]/).pop().replace(/\.[a-z0-9]+$/i, '');
    return {key: `kenney:ui-audio:${name}`, title: `UI Audio — ${name}`, author: 'Kenney (kenney.nl)', source: 'kenney.nl', sourceUrl: 'https://kenney.nl/assets/ui-audio', localFile: f, license: 'CC0 1.0', licenseUrl: CC0, tags: [type], attribution: `"${name}" from UI Audio by Kenney (kenney.nl) — CC0 1.0 public domain dedication`};});
}

// ── evidence ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const evidenceCache = new Map();
async function evidence(url) {
  if (!url) return null; if (evidenceCache.has(url)) return evidenceCache.get(url);
  let out = null;
  try {const body = await get(url, {text: true, timeout: 20_000}), hash = sha(body), file = join('assets', 'evidence', `${hash.slice(0, 16)}.html`);
    await mkdir(join(ASSETS, 'evidence'), {recursive: true}); await writeFile(join(ROOT, file), body);
    out = {file, sha256: hash, capturedAt: new Date().toISOString(), licenseLinks: [...new Set([...body.matchAll(/https?:\/\/creativecommons\.org\/(licenses\/[a-z-]+\/\d\.\d|publicdomain\/zero\/1\.0)/g)].map(m => m[0]))]};}
  catch (e) {out = {error: e.message.slice(0, 120), capturedAt: new Date().toISOString()};}
  evidenceCache.set(url, out); return out;
}

/** The 48 kHz -16 LUFS copy: only the audio stream (cover art inside an MP3 would become a second stream). */
const musicCopy = (src, out) => ffmpeg(['-y', '-i', src, '-map', '0:a:0', '-vn', '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-ar', '48000', '-c:a', 'flac', out]);
/** Copies made before that rule are rebuilt once (their sha256 changes; the app follows the entry by its key). */
async function dropOffTheme() {
  for (const e of lic.entries.filter(x => x.kind === 'music' && OFF_THEME.test(`${x.title} ${x.tags.join(' ')}`))) {await rm(join(ROOT, e.file), {force: true}); if (e.original) await rm(join(ROOT, e.original), {force: true}); reject(e.key, `${e.group}: ${e.title}`, 'theme does not fit the mood (seasonal / novelty / period piece)');}
  lic.entries = lic.entries.filter(x => !(x.kind === 'music' && OFF_THEME.test(`${x.title} ${x.tags.join(' ')}`)));
}
async function repairCopies() {
  for (const e of lic.entries.filter(x => x.kind === 'music' && x.original && existsSync(join(ROOT, x.original)))) {
    const streams = JSON.parse((await ffprobe(['-show_entries', 'stream=codec_type', '-of', 'json', join(ROOT, e.file)]).catch(() => ({stdout: '{}'}))).stdout).streams ?? [];
    if (streams.length === 1) continue;
    await musicCopy(join(ROOT, e.original), join(ROOT, e.file)); e.sha256 = sha(await readFile(join(ROOT, e.file))); log(`REPAIR ${e.title}: audio-only copy`);
  }
  await save();
}
// ── keep one candidate ───────────────────────────────────────────────────────────────────────────────────────────────────
async function keepMusic(mood, c) {
  if (known(c.key)) return false;
  // Two limits: the kept pack stays under 300 MB, and one run never transfers more than 300 MB (rejected downloads count).
  if (await totalBytes() > BUDGET || run.downloadedBytes > BUDGET) throw Object.assign(new Error(`the 300 MB ${run.downloadedBytes > BUDGET ? 'per-run transfer' : 'pack'} budget is reached`), {budget: true});
  const base = join('assets', 'music', mood, slug(`${c.author}-${c.title}`)), original = `${base}${/\.ogg($|\?)/i.test(c.mediaUrl) ? '.ogg' : '.mp3'}`, copy = `${base}.48k.flac`;
  try {await download(c.mediaUrl, join(ROOT, original), 20 * 1024 * 1024);} catch (e) {reject(c.key, `${mood}: ${c.title}`, `download failed: ${e.message}`); return false;}
  const gate = await musicGate(join(ROOT, original), mood, c.tags).catch(e => ({ok: false, reason: `unreadable: ${e.message.slice(0, 80)}`}));
  if (!gate.ok) {await rm(join(ROOT, original), {force: true}); reject(c.key, `${mood}: ${c.title} (${c.source})`, gate.reason); return false;}
  // Consistent loudness for every track: a 48 kHz copy at -16 LUFS / -1.5 dBTP (the original is kept too).
  await musicCopy(join(ROOT, original), join(ROOT, copy));
  const bytes = await readFile(join(ROOT, copy)), ev = await evidence(c.sourceUrl);
  lic.entries.push({key: c.key, kind: 'music', group: mood, file: copy.replace(/\\/g, '/'), original: original.replace(/\\/g, '/'), sha256: sha(bytes), title: c.title, author: c.author, source: c.source, sourceUrl: c.sourceUrl, mediaUrl: c.mediaUrl, license: c.license, licenseUrl: c.licenseUrl,
    attribution: c.attribution, attributionRequired: !/^CC0/.test(c.license), tags: c.tags.slice(0, 12), downloadedAt: new Date().toISOString(), quality: gate.quality, evidence: ev});
  run.kept.push(`${mood}: ${c.title}`); log(`KEEP music/${mood}: ${c.title} — ${c.license} (${c.source})`); await save(); return true;
}
async function keepSfx(type, c) {
  if (known(c.key)) return false;
  const file = join('assets', 'sfx', type, `${slug(`${c.source}-${c.title}`)}.wav`), raw = join(ROOT, `${file}.src`);
  try {if (c.localFile) await writeFile(raw, await readFile(c.localFile)); else await download(c.mediaUrl, raw, 5 * 1024 * 1024);} catch (e) {reject(c.key, `${type}: ${c.title}`, `download failed: ${e.message}`); return false;}
  await mkdir(join(ROOT, 'assets', 'sfx', type), {recursive: true});
  const gate = await sfxGate(raw, join(ROOT, file)).catch(e => ({ok: false, reason: `unreadable: ${e.message.slice(0, 80)}`})); await rm(raw, {force: true});
  if (!gate.ok) {reject(c.key, `${type}: ${c.title} (${c.source})`, gate.reason); return false;}
  // A tick is one short tick (< 0.6 s), never a continuous clock-ticking loop; every effect carries its weight.
  const secs = Number(gate.quality?.seconds ?? 0);
  if (type === 'tick' && (secs >= 0.6 || /\b(ticking|loop|countdown)\b/i.test(c.title))) {await rm(join(ROOT, file), {force: true}); reject(c.key, `${type}: ${c.title} (${c.source})`, `not a single short tick (${secs.toFixed(2)} s)`); return false;}
  gate.quality = {...gate.quality, weight: secs < 0.6 ? 'light' : secs < 1.5 ? 'medium' : 'heavy'};
  const ev = await evidence(c.sourceUrl);
  lic.entries.push({key: c.key, kind: 'sfx', group: type, file: file.replace(/\\/g, '/'), sha256: sha(await readFile(join(ROOT, file))), title: c.title, author: c.author, source: c.source, sourceUrl: c.sourceUrl, mediaUrl: c.mediaUrl ?? null, license: c.license, licenseUrl: c.licenseUrl,
    attribution: c.attribution, attributionRequired: /^CC BY/.test(c.license), tags: c.tags, downloadedAt: new Date().toISOString(), quality: gate.quality, evidence: ev});
  run.kept.push(`${type}: ${c.title}`); log(`KEEP sfx/${type}: ${c.title} — ${c.license} (${c.source})`); await save(); return true;
}

// ── main ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
await mkdir(ASSETS, {recursive: true});
await dropOffTheme(); await repairCopies();
// Sound effects first: they are tiny, and every film needs them.
const jobs = [...Object.entries(SFX).map(([g, n]) => ['sfx', g, n]), ...Object.entries(MUSIC).map(([g, n]) => ['music', g, n])];
let done = 0, budgetHit = false;
for (const [kind, group, want] of jobs) {
  progress(done / jobs.length * 100, `${kind === 'music' ? 'Music' : 'Sounds'}: ${group.replace(/_/g, ' ')} (${have(kind, group).length} of ${want})`);
  if (have(kind, group).length >= want || budgetHit) {done++; continue;}
  try {
    if (kind === 'music') {
      const lists = [() => incompetech(group), ...MOOD[group].q.map(q => () => openverse(q, {source: 'jamendo', license: 'cc0,by'}))];
      for (const list of lists) {for (const c of (await list()).slice(0, 25)) {if (have(kind, group).length >= want) break; await keepMusic(group, c);} if (have(kind, group).length >= want) break;}
    } else {
      const lists = [() => kenney(group), ...SFX_Q[group].map(q => () => openverse(q, {source: 'freesound', license: 'cc0', extra: '&length=short'})), () => mixkit(group)];
      for (const list of lists) {for (const c of (await list()).filter(x => SFX_WORDS[group].test(`${x.title} ${x.tags.join(' ')}`) && !NOT_FILM_SFX.test(x.title) && !(x.seconds > 6)).slice(0, 15)) {if (have(kind, group).length >= want) break; await keepSfx(group, c);} if (have(kind, group).length >= want) break;}
    }
  } catch (e) {if (e.budget) budgetHit = true; log(`STOP ${group}: ${e.message}`);}
  if (have(kind, group).length < want) log(`SHORT ${kind}/${group}: ${have(kind, group).length} of ${want} (the sources ran out)`);
  done++;
}
state.runs.push({...run, finishedAt: new Date().toISOString()}); state.runs = state.runs.slice(-10); await save();
const counts = Object.fromEntries(jobs.map(([k, g]) => [`${k}/${g}`, have(k, g).length]));
progress(100, `Done — ${run.kept.length} new file${run.kept.length === 1 ? '' : 's'}, ${(run.downloadedBytes / 1048576).toFixed(1)} MB downloaded`);
log(`SUMMARY ${JSON.stringify({counts, keptThisRun: run.kept.length, rejectedThisRun: run.rejected.length, downloadedMB: Math.round(run.downloadedBytes / 1048576 * 10) / 10, totalMB: Math.round(await totalBytes() / 1048576 * 10) / 10, blocked: [...new Set(run.sourcesBlocked)]})}`);
