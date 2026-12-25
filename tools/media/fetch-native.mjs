import {createHash} from 'node:crypto';
import {mkdir, readFile, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';

// Bounded resumable download from the publisher's npm registry artifact only.
// No installer scripts run, TLS verification remains enabled, and no extracted
// bytes are executable until the complete publisher integrity hash matches.
const packages = {
  compositor: {source: 'https://registry.npmjs.org/@remotion/compositor-win32-x64-msvc/-/compositor-win32-x64-msvc-4.0.529.tgz', integrity: 'sha512-kyg7sG3bRdsKlcwDQ1yNMwDkAKpwlTtTrwbVWKcmii8LvHdMEDGPuteuQn6ULxwIAFqyzNkNAxhKrIjj9r8hZg==', filename: 'remotion-compositor-4.0.529.tgz'},
  rspack: {source: 'https://registry.npmjs.org/@rspack/binding-win32-x64-msvc/-/binding-win32-x64-msvc-1.7.11.tgz', integrity: 'sha512-EeQXayoQk/uBkI3pdoXfQBXNIUrADq56L3s/DFyM2pJeUDrWmhfIw2UFIGkYPTMSCo8F2JcdcGM32FGJrSnU0Q==', filename: 'rspack-binding-1.7.11.tgz'},
  ffmpeg: {source: 'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.0.2-essentials_build.7z', integrity: 'sha256-4705843ccaaf54257c16ad90f3e952ece33c17df964ecf7bfdbb0f49c7171077', filename: 'ffmpeg-9.0.2-essentials_build.7z'},
  studio: {source: 'https://registry.npmjs.org/@remotion/studio/-/studio-4.0.529.tgz', integrity: 'sha512-O+uL9nU8aM3xtPoTR7aFjuwipifwpAWi+RYKaWbL2/+G9bHUE+RHmQnp+3Y9az5VgXE5sR6Sh5tXSnGqPZhK2g==', filename: 'remotion-studio-4.0.529.tgz'},
};
const name = process.argv[2] ?? 'compositor';
if (!Object.hasOwn(packages, name)) throw new Error('Only pinned project native packages are supported.');
const {source, integrity, filename} = packages[name];
const output = path.resolve('tools/media/downloads', filename);
const partsRoot = path.resolve(`tools/media/downloads/${name}-parts`);
await mkdir(partsRoot, {recursive: true});
const head = await fetch(source, {headers: {Range: 'bytes=0-0'}, redirect: 'error', signal: AbortSignal.timeout(15_000)});
const range = /^bytes 0-0\/(\d+)$/.exec(head.headers.get('content-range') ?? '');
const length = Number(range?.[1]);
if (head.status !== 206 || !Number.isSafeInteger(length) || length < 1 || length > 100_000_000) {await head.body?.cancel(); throw new Error(`Registry does not expose bounded byte ranges (HTTP ${head.status}).`);}
await head.arrayBuffer();
const partSize = 256 * 1024;
const count = Math.ceil(length / partSize);
const records = [];
let next = 0;
let completed = 0;
async function worker() {
  while (next < count) {
    const index = next++;
    const start = index * partSize; const end = Math.min(length - 1, start + partSize - 1);
    const filename = path.join(partsRoot, `${String(index).padStart(4, '0')}.part`);
    try {if ((await stat(filename)).size === end - start + 1) {records.push({index, cached: true}); completed++; continue;}} catch {}
    for (let attempt = 1; attempt <= 2; attempt++) {
      const began = Date.now();
      try {
        const response = await fetch(source, {headers: {Range: `bytes=${start}-${end}`}, redirect: 'error', signal: AbortSignal.timeout(45_000)});
        if (response.status !== 206 || response.headers.get('content-range') !== `bytes ${start}-${end}/${length}`) {await response.body?.cancel(); throw new Error(`Unexpected range response ${response.status}`);}
        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length !== end - start + 1) throw new Error('Incomplete range');
        await writeFile(filename, buffer);
        records.push({index, attempt, elapsedMs: Date.now() - began, bytes: buffer.length});
        completed++;
        if (completed % 8 === 0 || completed === count) console.log(JSON.stringify({completed, count, bytes: length}));
        break;
      } catch (error) {
        records.push({index, attempt, error: error.message});
        if (attempt === 2) {await writeFile(path.join(partsRoot, 'attempts.json'), JSON.stringify({source, length, records}, null, 2)); throw error;}
      }
    }
  }
}
// Four bounded connections avoid one throttled transfer holding up the local
// setup while keeping the publisher requests modest. Completed ranges resume.
await Promise.all(Array.from({length: 4}, () => worker()));
const chunks = await Promise.all(Array.from({length: count}, (_, index) => readFile(path.join(partsRoot, `${String(index).padStart(4, '0')}.part`))));
const archive = Buffer.concat(chunks);
const algorithm = integrity.startsWith('sha256-') ? 'sha256' : 'sha512';
const actual = `${algorithm}-${createHash(algorithm).update(archive).digest(algorithm === 'sha256' ? 'hex' : 'base64')}`;
if (archive.length !== length || actual !== integrity) throw new Error('Final archive integrity mismatch; extraction prohibited.');
await writeFile(output, archive);
await writeFile(path.join(partsRoot, 'verified.json'), JSON.stringify({source, length, integrity: actual, verifiedUtc: new Date().toISOString(), output, records}, null, 2));
console.log(JSON.stringify({status: 'VERIFIED', output, length, integrity: actual}));
