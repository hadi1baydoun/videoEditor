// Development launcher. `npm run dev` used to run tsx, whose node child kept port 4317 after the npm
// wrapper was stopped. This launcher:
//  1. if the port is held by THIS app (same data folder + checkout identity), asks it to shut down gracefully through
//     its own local API and waits for the port; any other listener is left alone (no process is ever killed);
//  2. runs the server as one owned child (`node --import tsx apps/server/main.ts`) and forwards Ctrl+C / SIGTERM;
//  3. sets AVF_PARENT_PID so the server exits on its own if this launcher disappears (IDE stop, closed terminal);
//  4. copies the server's output to <data>/logs/server.log (timestamped, errors marked) for `npm run logs`.
import {spawn} from 'node:child_process';
import {mkdirSync, createWriteStream, existsSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {homedir} from 'node:os';
import {pathToFileURL} from 'node:url';

const root = resolve(import.meta.dirname, '..');
const dataRoot = resolve(process.env.AVF_DATA_DIR ?? join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'AlgonneyVideoFactory'));
const port = Number(process.env.AVF_PORT ?? 4317), base = `http://127.0.0.1:${port}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function health() {try {const response = await fetch(`${base}/api/health`, {signal: AbortSignal.timeout(2000)}); return response.ok ? await response.json() : {foreign: true};} catch (error) {return error?.cause?.code === 'ECONNREFUSED' ? null : {unknown: true};}}

async function stopPrevious() {
  const current = await health(); if (!current) return;
  if (current.application !== 'AlgonneyVideoFactory') throw new Error(`Port ${port} is used by another program. Nothing was stopped; choose AVF_PORT or close that program.`);
  const {controllerIdentity} = await import(pathToFileURL(join(root, 'packages/core/identity.ts')).href);
  const mine = controllerIdentity(dataRoot, root);
  if (current.identity?.fingerprint !== mine.fingerprint) throw new Error(`Port ${port} is used by another Algonney Video Factory controller (different data folder or checkout). Nothing was stopped.`);
  console.log(`[dev] Stopping the previous controller on ${base} gracefully…`);
  const session = await fetch(`${base}/api/session`), cookie = session.headers.get('set-cookie')?.split(';')[0], {csrfToken} = await session.json();
  await fetch(`${base}/api/system/shutdown`, {method: 'POST', headers: {'content-type': 'application/json', 'x-csrf-token': csrfToken, origin: base, cookie}, body: '{}'});
  // The port closes before the old process exits and releases its lock file: wait for both.
  for (let i = 0; i < 60; i++) {await sleep(500); if (!(await health())) {for (let j = 0; j < 40 && existsSync(join(dataRoot, 'controller.lock')); j++) await sleep(250); return;}}
  throw new Error('The previous controller did not stop within 30 s. Inspect its console; no process was terminated.');
}

await stopPrevious();
mkdirSync(join(dataRoot, 'logs'), {recursive: true});
const logFile = createWriteStream(join(dataRoot, 'logs', 'server.log'), {flags: 'a'});
const stamp = (label, text) => logFile.write(`${new Date().toISOString()} [${label}] ${text}\n`);
stamp('launcher', `starting controller (pid ${process.pid})`);
const child = spawn(process.execPath, ['--import', 'tsx', 'apps/server/main.ts'], {cwd: root, stdio: ['inherit', 'pipe', 'pipe'], env: {...process.env, AVF_PARENT_PID: String(process.pid)}, windowsHide: true});
const tee = (stream, out, label) => {let rest = ''; stream.on('data', chunk => {out.write(chunk); const lines = (rest + chunk.toString()).split(/\r?\n/); rest = lines.pop() ?? ''; for (const text of lines) if (text.trim()) stamp(label, text);});};
tee(child.stdout, process.stdout, 'out'); tee(child.stderr, process.stderr, 'err');
let stopping = false;
const forward = signal => {if (stopping) return; stopping = true; if (child.exitCode === null) child.kill(signal);};
for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) process.on(signal, () => forward(signal === 'SIGBREAK' || signal === 'SIGHUP' ? 'SIGTERM' : signal));
child.on('exit', (code, signal) => {stamp('launcher', `controller exited (code ${code ?? '—'}${signal ? `, signal ${signal}` : ''})`); logFile.end(() => process.exit(code ?? (signal ? 1 : 0)));});
