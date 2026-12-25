import { spawn } from 'node:child_process';
import { mkdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { BUILTIN_PROVIDERS, PAY_PER_USE_OPENCODE, builtinRegistry, isPayPerUse, type ProviderDefinition, type ProviderTransport } from './registry.js';

export type AuthMode = 'SUBSCRIPTION' | 'API_KEY' | 'UNKNOWN' | 'LOGGED_OUT';
/** Registry-era provider ids are plain strings; the historic three remain valid alongside any configured adapter. */
export type ProviderName = string;
/** GLM runs only through OpenCode's Z.AI Coding Plan provider; the metered `zai` provider is never selected. */
export const GLM_PROVIDER_ID = 'zai-coding-plan';
export interface ProviderStatus {
  name: ProviderName;
  transport: ProviderTransport;
  cliVersion: string | null;
  authMode: AuthMode;
  policyStatus: 'PERMITTED' | 'REVIEW_REQUIRED';
  visionStatus: 'NOT_RUN';
  blocker: string;
}

export interface NativeStatusResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  failure?: 'TIMEOUT' | 'OUTPUT_LIMIT' | 'SPAWN_FAILED';
}
export type NativeStatusRunner = (executable: string, args: readonly string[], options: {
  cwd: string;
  env: NodeJS.ProcessEnv;
}) => Promise<NativeStatusResult>;

// Authentication remains in the native executable. Never inspect auth/config files.
// An allowlist also removes unknown future billing keys, endpoint overrides, parent
// app tool pipes, Node preload options, cloud credentials and unrelated secrets.
const environmentAllowlist = new Set([
  'systemroot', 'windir', 'comspec', 'temp', 'tmp', 'userprofile', 'homedrive',
  'homepath', 'home', 'appdata', 'localappdata', 'path', 'pathext', 'programdata',
  'programfiles', 'programfiles(x86)', 'number_of_processors', 'os',
]);

export function scrubProviderEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && environmentAllowlist.has(name.toLowerCase())) clean[name] = value;
  }
  return clean;
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  return Object.entries(env).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
}

function plain(text: string): string {
  return text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').trim();
}

export function parseCodexAuth(result: NativeStatusResult): AuthMode {
  if (result.failure) return 'UNKNOWN';
  const output = plain(`${result.stdout}\n${result.stderr}`);
  // API mode takes precedence even if an unexpected response contains both labels.
  if (/\b(?:using (?:an? )?api[ -]?key|api[ -]?key authentication)\b/i.test(output)) return 'API_KEY';
  if (/^Not logged in\.?$/im.test(output)) return 'LOGGED_OUT';
  if (result.exitCode === 0 && /^Logged in using ChatGPT\.?$/m.test(output)) return 'SUBSCRIPTION';
  return 'UNKNOWN';
}

export function parseClaudeAuth(result: NativeStatusResult): AuthMode {
  if (result.failure) return 'UNKNOWN';
  let value: unknown;
  try { value = JSON.parse(result.stdout); } catch { return 'UNKNOWN'; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'UNKNOWN';
  const auth = value as Record<string, unknown>;
  if (typeof auth.authMethod === 'string' && /api[ _-]?key|console|auth[ _-]?token/i.test(auth.authMethod)) return 'API_KEY';
  if (auth.loggedIn === false) return 'LOGGED_OUT';
  if (result.exitCode === 0 && auth.loggedIn === true && auth.authMethod === 'claude.ai' && auth.apiProvider === 'firstParty') return 'SUBSCRIPTION';
  return 'UNKNOWN';
}

/** OpenCode lists credential labels only. A Coding Plan credential is required; a pay-as-you-go
 * "Z.AI" credential may coexist but is never routed, because the transport pins GLM_PROVIDER_ID. */
export function parseOpenCodeAuth(result: NativeStatusResult, providerId: string = GLM_PROVIDER_ID): AuthMode {
  if (result.failure || result.exitCode !== 0) return 'UNKNOWN';
  const output = plain(`${result.stdout}\n${result.stderr}`);
  if (providerId === GLM_PROVIDER_ID) {
    if (/^\W*Z\.AI Coding Plan\b/im.test(output)) return 'SUBSCRIPTION';
  } else {
    // OpenCode prints the provider's display name (models.dev), e.g. "●  Anthropic api".
    const label = OPENCODE_CREDENTIAL_LABELS[providerId] ?? providerId, escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`^\\W*${escaped}\\s+(?:api|oauth|wellknown)\\s*$`, 'im').test(output)) return PAY_PER_USE_OPENCODE.has(providerId) ? 'API_KEY' : 'SUBSCRIPTION';
  }
  if (/\bcredentials?\b/i.test(output)) return 'LOGGED_OUT';
  return 'UNKNOWN';
}
/** Credential names `opencode auth list` prints for API-key providers. */
export const OPENCODE_CREDENTIAL_LABELS: Record<string, string> = { anthropic: 'Anthropic' };
/** A credential the provider may run on: a subscription, or an owner API key for a pay-per-use provider. */
export function credentialReady(mode: AuthMode, providerName: string) {
  return mode === 'SUBSCRIPTION' || (mode === 'API_KEY' && isPayPerUse(providerName));
}

/** Transport for a provider id: registry lookup with a historic-name fallback so parsing stays usable before config load. */
export function transportForName(name: ProviderName): ProviderTransport {
  if (builtinRegistry().has(name)) return builtinRegistry().get(name).transport;
  if (name === 'Codex') return 'codex-cli';
  if (name === 'Claude') return 'claude-cli';
  return 'opencode';
}

export function parseNativeVersion(name: ProviderName, result: NativeStatusResult): string | null {
  if (result.failure || result.exitCode !== 0) return null;
  const transport = transportForName(name);
  const expression = transport === 'codex-cli'
    ? /^codex-cli (\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?)$/m
    : transport === 'claude-cli' ? /^(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?) \(Claude Code\)$/m
    : /^(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?)$/m;
  return expression.exec(plain(result.stdout))?.[1] ?? null;
}

export async function resolveNativeExecutable(name: ProviderName, env: NodeJS.ProcessEnv): Promise<string | null> {
  const transport = transportForName(name);
  const appData = envValue(env, 'APPDATA');
  const user = envValue(env, 'USERPROFILE') ?? homedir();
  const pathDirectories = (envValue(env, 'PATH') ?? '').split(delimiter).filter(path => isAbsolute(path));
  const npmRoots = [...(appData ? [join(appData, 'npm')] : []), ...pathDirectories];
  const candidates: string[] = [];
  if (process.platform === 'win32') {
    for (const root of npmRoots) {
      if (transport === 'claude-cli') candidates.push(join(root, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'));
      else if (transport === 'opencode') candidates.push(join(root, 'node_modules', 'opencode-ai', 'bin', 'opencode.exe'));
      else {
        const architecture = process.arch === 'arm64' ? 'arm64' : 'x64';
        const target = architecture === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
        candidates.push(join(root, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', `codex-win32-${architecture}`, 'vendor', target, 'bin', 'codex.exe'));
        candidates.push(join(root, 'node_modules', '@openai', 'codex', 'vendor', target, 'bin', 'codex.exe'));
      }
    }
    const binary = transport === 'opencode' ? 'opencode' : transport === 'claude-cli' ? 'claude' : 'codex';
    candidates.push(join(user, '.local', 'bin', `${binary}.exe`));
    candidates.push(...pathDirectories.map(path => join(path, `${binary}.exe`)));
  } else candidates.push(...pathDirectories.map(path => join(path, transport === 'opencode' ? 'opencode' : transport === 'claude-cli' ? 'claude' : 'codex')));
  // Resolve native executables only. Never invoke .cmd/.ps1 shims through a shell.
  for (const candidate of new Set(candidates)) {
    try { const resolved = await realpath(candidate); if ((await stat(resolved)).isFile()) return resolved; } catch { /* next installed location */ }
  }
  return null;
}

export const runNativeStatus: NativeStatusRunner = (executable, args, options) => new Promise(resolve => {
  const child = spawn(executable, [...args], { ...options, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '', settled = false;
  const finish = (result: NativeStatusResult) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve(result);
  };
  const stopOwnedChild = () => {
    // These read-only native status commands have no authorized descendants/tools.
    // Terminate only the exact child started here; never kill by process name.
    if (child.pid) child.kill();
  };
  const timer = setTimeout(() => {
    stopOwnedChild();
    finish({ exitCode: null, stdout: '', stderr: '', failure: 'TIMEOUT' });
  }, 12_000);
  const receive = (channel: 'stdout' | 'stderr', data: Buffer) => {
    if (settled) return;
    if (channel === 'stdout') stdout += data.toString('utf8'); else stderr += data.toString('utf8');
    if (Buffer.byteLength(stdout) + Buffer.byteLength(stderr) > 64 * 1024) {
      stopOwnedChild();
      finish({ exitCode: null, stdout: '', stderr: '', failure: 'OUTPUT_LIMIT' });
    }
  };
  child.stdout.on('data', data => receive('stdout', data));
  child.stderr.on('data', data => receive('stderr', data));
  child.on('error', () => finish({ exitCode: null, stdout: '', stderr: '', failure: 'SPAWN_FAILED' }));
  child.on('close', exitCode => finish({ exitCode, stdout, stderr }));
});

interface DiscoveryOptions {
  /** App-owned runtime data directory. No provider prompts or media are submitted. */
  dataRoot?: string;
  /** Injectable native boundaries for fixture tests; not accepted by the HTTP API. */
  environment?: NodeJS.ProcessEnv;
  runner?: NativeStatusRunner;
  resolver?: (name: ProviderName, env: NodeJS.ProcessEnv) => Promise<string | null>;
  /** Registry definitions to discover; defaults to the built-in equal-provider set. */
  providers?: readonly ProviderDefinition[];
}

function authBlocker(authMode: AuthMode): string | null {
  if (authMode === 'API_KEY') return 'API-key authentication is prohibited. Use the provider’s native subscription login. No generation was attempted.';
  if (authMode === 'LOGGED_OUT') return 'Sign in through the provider’s native CLI. No account connection or visual capability is assumed.';
  if (authMode === 'UNKNOWN') return 'Native authentication could not be verified. Director execution remains disabled.';
  return null;
}

/** Safe discovery only: no prompt, model generation, media egress, or billing route. Every registry provider is an equal peer. */
export async function discoverProviders(options: DiscoveryOptions = {}): Promise<ProviderStatus[]> {
  const env = scrubProviderEnvironment(options.environment ?? process.env);
  const dataRoot = options.dataRoot ?? join(envValue(env, 'LOCALAPPDATA') ?? join(homedir(), 'AppData', 'Local'), 'AlgonneyVideoFactory');
  const cwd = join(dataRoot, 'provider-status');
  await mkdir(cwd, { recursive: true });
  const runner = options.runner ?? runNativeStatus;
  const resolver = options.resolver ?? resolveNativeExecutable;
  const definitions = options.providers ?? BUILTIN_PROVIDERS;
  return Promise.all(definitions.map(async definition => {
    const base: ProviderStatus = { name: definition.id, transport: definition.transport, cliVersion: null, authMode: 'UNKNOWN', policyStatus: definition.policyStatus, visionStatus: 'NOT_RUN', blocker: 'Native CLI was not found. Install and sign in through the provider’s own tooling.' };
    try {
      const executable = await resolver(definition.id, env);
      if (!executable) return base;
      const version = await runner(executable, ['--version'], { cwd, env });
      base.cliVersion = parseNativeVersion(definition.id, version);
      if (!base.cliVersion) return { ...base, blocker: 'Installed executable did not return a recognized native version. Authentication was not attempted.' };
      const auth = await runner(executable, definition.transport === 'codex-cli' ? ['login', 'status'] : definition.transport === 'opencode' ? ['auth', 'list'] : ['--safe-mode', '--restricted', 'auth', 'status', '--json'], { cwd, env });
      base.authMode = definition.transport === 'codex-cli' ? parseCodexAuth(auth) : definition.transport === 'opencode' ? parseOpenCodeAuth(auth, definition.transportProviderId) : parseClaudeAuth(auth);
      base.blocker = (credentialReady(base.authMode, definition.id) ? null : authBlocker(base.authMode)) ?? (definition.billing === 'PAY_PER_USE' ? `${definition.label}: your API key is saved in OpenCode (billed per use to you). Runs only through OpenCode with every tool denied. Requires a current live isolation, image and schema proof.` : null) ?? (definition.transport === 'codex-cli'
        ? 'Native subscription login verified. Director execution requires a current live isolation, image and schema proof.'
        : definition.transport === 'opencode'
          ? `${definition.label}: subscription credential present in OpenCode. Runs only through OpenCode with every tool denied${definition.id==='GLM'?'':''}. Requires a current live isolation, image and schema proof.`
          : 'Native subscription login verified. Automatic application use requires policy review; runtime isolation and image/schema proof remain unverified.');
      return base;
    } catch {
      return { ...base, blocker: 'Native provider discovery failed. No generation was attempted; inspect local installation and retry.' };
    }
  }));
}
