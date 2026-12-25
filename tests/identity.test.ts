import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile, copyFile, symlink, rm, access } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { stripTypeScriptTypes } from 'node:module';
import { promisify } from 'node:util';
import { controllerIdentity, type ControllerIdentity } from '../packages/core/identity.js';
import { createApp } from '../apps/server/app.js';

const execFileAsync = promisify(execFile);
const repository = resolve(import.meta.dirname, '..');
const fixturePrefix = 'avf-identity-test-';
async function removeFixture(root: string) {
  assert.equal(dirname(resolve(root)), resolve(tmpdir()));
  assert.ok(basename(root).startsWith(fixturePrefix));
  await rm(root, { recursive: true, force: true });
}

test('controller identity follows canonical directories and distinguishes both data root and checkout', async () => {
  const root = await mkdtemp(join(tmpdir(), fixturePrefix));
  try {
    const data = join(root, 'Data Folder'), checkout = join(root, 'Checkout Folder');
    const otherData = join(root, 'Other Data'), otherCheckout = join(root, 'Other Checkout');
    for (const directory of [data, checkout, otherData, otherCheckout]) await mkdir(directory);
    const identity = controllerIdentity(data, checkout);
    assert.match(identity.fingerprint, /^[a-f0-9]{64}$/);
    assert.equal(JSON.stringify(identity).includes(root), false);
    assert.deepEqual(controllerIdentity(join(data, '.'), join(checkout, '.')), identity);
    await symlink(data, join(root, 'Data Alias'), process.platform === 'win32' ? 'junction' : 'dir');
    await symlink(checkout, join(root, 'Checkout Alias'), process.platform === 'win32' ? 'junction' : 'dir');
    assert.deepEqual(controllerIdentity(join(root, 'Data Alias'), join(root, 'Checkout Alias')), identity);
    if (process.platform === 'win32') assert.deepEqual(controllerIdentity(data.toUpperCase(), checkout.toUpperCase()), identity);
    assert.notDeepEqual(controllerIdentity(otherData, checkout), identity);
    assert.notDeepEqual(controllerIdentity(data, otherCheckout), identity);
    assert.throws(() => controllerIdentity(join(root, 'Missing'), checkout));
    await writeFile(join(root, 'file'), 'TEST_FIXTURE');
    assert.throws(() => controllerIdentity(join(root, 'file'), checkout), /directories/);
  } finally { await removeFixture(root); }
});

test('health publishes the same controller identity without revealing directory paths', async () => {
  const root = await mkdtemp(join(tmpdir(), fixturePrefix));
  const { app, store } = await createApp({ dataRoot: root, worker: false });
  try {
    const response = await app.inject({ url: '/api/health', headers: { host: '127.0.0.1:4317' } });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().identity, controllerIdentity(store.root, process.cwd()));
    assert.equal(response.headers['set-cookie'], undefined);
    assert.equal(response.body.includes(root), false);
    assert.equal(response.body.includes(repository), false);
  } finally { await app.close(); await removeFixture(root); }
});

async function scriptFixture() {
  const root = await mkdtemp(join(tmpdir(), fixturePrefix));
  const checkout = join(root, 'Checkout With Spaces'), data = join(root, 'Data With Spaces');
  await mkdir(join(checkout, 'scripts'), { recursive: true });
  await mkdir(join(checkout, 'dist', 'packages', 'core'), { recursive: true });
  await mkdir(join(checkout, 'dist', 'apps', 'server'), { recursive: true });
  await mkdir(data);
  await writeFile(join(checkout, 'package.json'), '{"type":"module"}');
  const source = await readFile(join(repository, 'packages', 'core', 'identity.ts'), 'utf8');
  await writeFile(join(checkout, 'dist', 'packages', 'core', 'identity.js'), stripTypeScriptTypes(source));
  // If an already-running or mismatched controller triggers startup, the test
  // detects the unexpected child rather than running the actual application.
  await writeFile(join(checkout, 'dist', 'apps', 'server', 'main.js'), "import {writeFileSync} from 'node:fs'; writeFileSync('unexpected-start.txt','TEST_FIXTURE');");
  for (const name of ['start.ps1', 'stop.ps1']) await copyFile(join(repository, 'scripts', name), join(checkout, 'scripts', name));
  return { root, checkout, data };
}

async function healthServer(identity?: ControllerIdentity) {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/api/health') response.end(JSON.stringify({ application: 'AlgonneyVideoFactory', build: 'TEST_FIXTURE', identity }));
    else if (request.url === '/api/session') {
      response.setHeader('Set-Cookie', 'avf_session=test-session; HttpOnly; SameSite=Strict; Path=/');
      response.end(JSON.stringify({ csrfToken: 'test-csrf' }));
    } else if (request.url === '/api/system/shutdown' && request.method === 'POST') {
      if (request.headers['x-csrf-token'] !== 'test-csrf' || !request.headers.cookie?.includes('avf_session=test-session')) { response.statusCode = 403; response.end('{}'); return; }
      response.end('{"status":"STOPPING"}', () => server.close());
    } else { response.statusCode = 404; response.end('{}'); }
  });
  await new Promise<void>((resolveListening, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolveListening); });
  const address = server.address(); assert.ok(address && typeof address === 'object');
  return { server, requests, port: address.port };
}
async function closeServer(server: Server) {
  if (!server.listening) return;
  server.closeAllConnections();
  await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
}
/** PowerShell 7 when installed, otherwise the Windows PowerShell 5.1 that ships with Windows and runs the documented launchers. */
let shellPath: Promise<string> | undefined;
function powershellExecutable() {
  shellPath ??= execFileAsync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'], { windowsHide: true, timeout: 15000 }).then(() => 'pwsh.exe', () => 'powershell.exe');
  return shellPath;
}
async function runScript(checkout: string, data: string, port: number, script: 'start.ps1' | 'stop.ps1') {
  const env: NodeJS.ProcessEnv = {};
  const allowed = new Set(['path', 'pathext', 'systemroot', 'windir', 'temp', 'tmp', 'localappdata', 'appdata', 'userprofile']);
  for (const [key, value] of Object.entries(process.env)) if (allowed.has(key.toLowerCase())) env[key] = value;
  env.AVF_DATA_DIR = data; env.AVF_PORT = String(port);
  try {
    const output = await execFileAsync(await powershellExecutable(), ['-NoProfile', '-NonInteractive', '-File', join(checkout, 'scripts', script), ...(script === 'start.ps1' ? ['-NoBrowser'] : [])], { cwd: checkout, env, windowsHide: true, timeout: 15000 });
    return { code: 0, output: `${output.stdout}${output.stderr}` };
  } catch (error) {
    const failure = error as Error & { code?: number | string; stdout?: string; stderr?: string; killed?: boolean };
    assert.equal(failure.killed, false, failure.message);
    return { code: failure.code, output: `${failure.stdout ?? ''}${failure.stderr ?? ''}` };
  }
}

test('Windows scripts reuse and gracefully stop only the matching canonical controller', { skip: process.platform !== 'win32' }, async () => {
  const fixture = await scriptFixture();
  const local = await healthServer(controllerIdentity(fixture.data, fixture.checkout));
  try {
    const alias = join(fixture.root, 'Aliased Data'), checkoutAlias = join(fixture.root, 'Aliased Checkout');
    await symlink(fixture.data, alias, 'junction'); await symlink(fixture.checkout, checkoutAlias, 'junction');
    const start = await runScript(checkoutAlias, alias, local.port, 'start.ps1');
    assert.equal(start.code, 0, start.output); assert.match(start.output, /Already running/);
    assert.deepEqual(local.requests, ['GET /api/health']);
    const stop = await runScript(checkoutAlias, alias, local.port, 'stop.ps1');
    assert.equal(stop.code, 0, stop.output); assert.match(stop.output, /Stopped gracefully/);
    assert.equal(local.requests.filter(value => value === 'POST /api/system/shutdown').length, 1);
    await assert.rejects(access(join(fixture.checkout, 'unexpected-start.txt')));
  } finally { await closeServer(local.server); await removeFixture(fixture.root); }
});

test('Windows start/stop reject another data folder, checkout, or legacy health response before mutation', { skip: process.platform !== 'win32' }, async () => {
  const fixture = await scriptFixture();
  try {
    const otherData = join(fixture.root, 'Other Data'), otherCheckout = join(fixture.root, 'Other Checkout');
    await mkdir(otherData); await mkdir(otherCheckout);
    const identities = [controllerIdentity(otherData, fixture.checkout), controllerIdentity(fixture.data, otherCheckout), undefined];
    for (const identity of identities) {
      const local = await healthServer(identity);
      try {
        for (const script of ['start.ps1', 'stop.ps1'] as const) {
          const result = await runScript(fixture.checkout, fixture.data, local.port, script);
          assert.notEqual(result.code, 0, `${script} unexpectedly accepted ${JSON.stringify(identity)}`);
          assert.match(result.output, /different|older|identity/);
        }
        assert.deepEqual(local.requests, ['GET /api/health', 'GET /api/health']);
        await assert.rejects(access(join(fixture.checkout, 'unexpected-start.txt')));
        await assert.rejects(access(join(fixture.data, 'instance.json')));
      } finally { await closeServer(local.server); }
    }
  } finally { await removeFixture(fixture.root); }
});
