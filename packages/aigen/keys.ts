import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {readFile, rename, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

/**
 * The AI-model key vault. Keys pasted in Settings → AI Models are encrypted at rest with Windows DPAPI
 * (CurrentUser scope: only this Windows account on this PC can decrypt them) and kept in <data>/ai-keys.json.
 * - The key travels to PowerShell on stdin, never on a command line (command lines are visible to other programs).
 * - Decrypted keys live only in this server process's memory; they are never logged, never sent to the browser in full
 *   (only the last 4 characters), never given to the Director, and never written to diagnostics, renders or exports.
 */
interface Entry {blob: string; secretBlob?: string | null; last4: string; savedAt: string}
type Vault = Record<string, Entry>;
const file = (root: string) => join(root, 'ai-keys.json');
const memory = new Map<string, {key: string; secret: string | null}>();

function dpapi(mode: 'Protect' | 'Unprotect', input: string): Promise<string> {
  if (process.platform !== 'win32') return Promise.reject(new Error('Encrypted key storage needs Windows (DPAPI).'));
  const script = mode === 'Protect'
    ? "Add-Type -AssemblyName System.Security;$i=[Console]::In.ReadToEnd();[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($i),$null,'CurrentUser')))"
    : "Add-Type -AssemblyName System.Security;$i=[Console]::In.ReadToEnd();[Console]::Out.Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($i),$null,'CurrentUser')))";
  return new Promise((ok, fail) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']});
    let out = '', err = '';
    child.stdout.on('data', b => {out += b.toString('utf8');}); child.stderr.on('data', b => {err += b.toString('utf8');});
    child.on('error', fail);
    // The error text never includes the input.
    child.on('close', code => code === 0 ? ok(out) : fail(new Error(`Windows could not ${mode === 'Protect' ? 'encrypt' : 'decrypt'} the key${err.includes('CryptographicException') ? ' (it was saved by another Windows account)' : ''}.`)));
    child.stdin.end(input, 'utf8');
  });
}
async function read(root: string): Promise<Vault> {try {return JSON.parse(await readFile(file(root), 'utf8')) as Vault;} catch {return {};}}
async function write(root: string, vault: Vault) {const temp = `${file(root)}.${randomUUID()}.tmp`; try {await writeFile(temp, JSON.stringify(vault, null, 1), {encoding: 'utf8', mode: 0o600}); await rename(temp, file(root));} finally {await rm(temp, {force: true});}}

export async function saveKey(root: string, adapter: string, key: string, secret: string | null) {
  const vault = await read(root);
  vault[adapter] = {blob: await dpapi('Protect', key), secretBlob: secret ? await dpapi('Protect', secret) : null, last4: key.slice(-4), savedAt: new Date().toISOString()};
  await write(root, vault); memory.set(adapter, {key, secret});
}
export async function removeKey(root: string, adapter: string) {const vault = await read(root); delete vault[adapter]; await write(root, vault); memory.delete(adapter);}
/** The decrypted key for a server-side call (memory first). Never pass the result anywhere but an adapter's CallContext. */
export async function loadKey(root: string, adapter: string): Promise<{key: string; secret: string | null} | null> {
  const cached = memory.get(adapter); if (cached) return cached;
  const entry = (await read(root))[adapter]; if (!entry) return null;
  const value = {key: await dpapi('Unprotect', entry.blob), secret: entry.secretBlob ? await dpapi('Unprotect', entry.secretBlob) : null};
  memory.set(adapter, value); return value;
}
/** What the browser may see: whether a key is saved, its last 4 characters and when. */
export async function keyInfo(root: string): Promise<Record<string, {last4: string; savedAt: string}>> {
  const vault = await read(root); return Object.fromEntries(Object.entries(vault).map(([id, e]) => [id, {last4: e.last4, savedAt: e.savedAt}]));
}
/** Whether a key is saved (synchronous, never decrypts). */
export function hasKey(root: string, id: string): boolean {try {return !!(JSON.parse(readFileSync(file(root), 'utf8')) as Vault)[id];} catch {return false;}}
/** Copies one saved key to another id (merging two entries of one console into one key). */
export async function copyKey(root: string, from: string, to: string) {const vault = await read(root); if (!vault[from] || vault[to]) return false; vault[to] = vault[from]; await write(root, vault); return true;}
