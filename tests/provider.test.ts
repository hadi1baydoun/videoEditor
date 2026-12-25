import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverProviders, parseClaudeAuth, parseCodexAuth, parseNativeVersion, parseOpenCodeAuth, scrubProviderEnvironment, type NativeStatusResult } from '../packages/providers/status.js';

const result = (stdout: string, exitCode = 0, stderr = ''): NativeStatusResult => ({ stdout, stderr, exitCode });

test('Codex distinguishes native subscription, API credentials, logout and ambiguous failures', () => {
  assert.equal(parseCodexAuth(result('', 0, 'Logged in using ChatGPT\n')), 'SUBSCRIPTION');
  assert.equal(parseCodexAuth(result('Logged in using an API key - NEVER_EXPOSE_THIS')), 'API_KEY');
  assert.equal(parseCodexAuth(result('Logged in using ChatGPT\nLogged in using API key')), 'API_KEY');
  assert.equal(parseCodexAuth(result('Not logged in', 1)), 'LOGGED_OUT');
  assert.equal(parseCodexAuth(result('Logged in using ChatGPT', 1)), 'UNKNOWN');
  assert.equal(parseCodexAuth({ ...result('Logged in using ChatGPT'), failure: 'TIMEOUT' }), 'UNKNOWN');
  assert.equal(parseCodexAuth(result('ChatGPT is available')), 'UNKNOWN');
});

test('Claude accepts only explicit native first-party subscription status and never guesses from a plan label', () => {
  assert.equal(parseClaudeAuth(result(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max', email: 'PRIVATE' }))), 'SUBSCRIPTION');
  assert.equal(parseClaudeAuth(result(JSON.stringify({ loggedIn: true, authMethod: 'api_key', subscriptionType: 'max' }))), 'API_KEY');
  assert.equal(parseClaudeAuth(result(JSON.stringify({ loggedIn: false }), 1)), 'LOGGED_OUT');
  assert.equal(parseClaudeAuth(result(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'bedrock' }))), 'UNKNOWN');
  assert.equal(parseClaudeAuth(result(JSON.stringify({ subscriptionType: 'max' }))), 'UNKNOWN');
  assert.equal(parseClaudeAuth(result('not JSON')), 'UNKNOWN');
});

test('provider child environment removes paid routing, app control pipes, loader injection and unrelated secrets case-insensitively', () => {
  const source = { PATH: 'trusted/path', SystemRoot: 'C:\\Windows', USERPROFILE: 'user-home', LOCALAPPDATA: 'local-app-data', OPENAI_API_KEY: 'secret', openai_base_url: 'https://other.invalid', CODEX_API_KEY: 'secret', CODEX_HOME: 'alternate-account', CODEX_APP_TOOLS_PIPE_PATH: 'private-pipe', ANTHROPIC_AUTH_TOKEN: 'secret', CLAUDE_CODE_USE_BEDROCK: '1', NODE_OPTIONS: '--require attacker', ELEVENLABS_API_KEY: 'secret', AWS_SECRET_ACCESS_KEY: 'secret', FUTURE_VENDOR_KEY: 'secret' };
  const clean = scrubProviderEnvironment(source);
  assert.deepEqual(clean, { PATH: 'trusted/path', SystemRoot: 'C:\\Windows', USERPROFILE: 'user-home', LOCALAPPDATA: 'local-app-data' });
  assert.equal(source.OPENAI_API_KEY, 'secret');
});

test('version parsing accepts observed native formats and rejects unrelated executables or failed output', () => {
  assert.equal(parseNativeVersion('Codex', result('codex-cli 0.157.0\n')), '0.157.0');
  assert.equal(parseNativeVersion('Claude', result('2.1.283 (Claude Code)')), '2.1.283');
  assert.equal(parseNativeVersion('Codex', result('0.157.0')), null);
  assert.equal(parseNativeVersion('Claude', result('2.1.283 (Claude Code)', 1)), null);
});

test('discovery uses status-only argument arrays and never promotes authentication to visual readiness', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'avf-provider-'));
  const calls: Array<{ executable: string; args: readonly string[] }> = [];
  try {
    const providers = await discoverProviders({ dataRoot, environment: { PATH: 'safe', OPENAI_API_KEY: 'HOST_SECRET' }, resolver: async name => name, runner: async (executable, args, options) => {
      calls.push({ executable, args });
      assert.equal(options.env.OPENAI_API_KEY, undefined);
      assert.equal(options.cwd, join(dataRoot, 'provider-status'));
      if (args[0] === '--version') return result(executable === 'Codex' ? 'codex-cli 0.157.0' : ['GLM', 'ClaudeAPI'].includes(executable) ? '1.18.32' : '2.1.283 (Claude Code)');
      if (['GLM', 'ClaudeAPI'].includes(executable)) return result('Credentials ~/.local/share/opencode/auth.json\n●  Z.AI api\n●  Z.AI Coding Plan api\n●  Anthropic api\n3 credentials');
      return executable === 'Codex' ? result('Logged in using ChatGPT') : result(JSON.stringify({ loggedIn: true, authMethod: 'api_key', email: 'PRIVATE_ACCOUNT', apiKey: 'PRIVATE_SECRET' }));
    } });
    // ClaudeAPI is a fourth peer: the owner's Anthropic API key through OpenCode.
    assert.equal(calls.length, 8);
    assert.deepEqual(calls.find(call => call.executable === 'GLM' && call.args[0] !== '--version')?.args, ['auth', 'list']);
    assert.deepEqual(calls.find(call => call.executable === 'Codex' && call.args[0] !== '--version')?.args, ['login', 'status']);
    assert.deepEqual(calls.find(call => call.executable === 'Claude' && call.args[0] !== '--version')?.args, ['--safe-mode', '--restricted', 'auth', 'status', '--json']);
    assert.equal(providers[0].authMode, 'SUBSCRIPTION');
    assert.match(providers[0].blocker, /live isolation, image and schema proof/);
    assert.equal(providers[2].name, 'GLM');
    assert.equal(providers[2].cliVersion, '1.18.32');
    assert.equal(providers[2].authMode, 'SUBSCRIPTION');
    assert.match(providers[2].blocker, /ADR-021/); assert.equal(providers[3].name, 'ClaudeAPI'); assert.equal(providers[3].authMode, 'API_KEY'); assert.match(providers[3].blocker, /billed per use to you/);
    assert.equal(providers[1].authMode, 'API_KEY');
    assert.equal(providers[1].policyStatus, 'REVIEW_REQUIRED');
    assert.ok(providers.every(provider => provider.visionStatus === 'NOT_RUN' && provider.blocker.length > 0));
    assert.doesNotMatch(JSON.stringify(providers), /PRIVATE_|HOST_SECRET/);
  } finally { await rm(dataRoot, { recursive: true, force: true }); }
});

test('missing executable, timeout and invalid version stay visibly unverified without a generation fallback', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'avf-provider-'));
  try {
    let calls = 0;
    const missing = await discoverProviders({ dataRoot, resolver: async () => null, runner: async () => { calls++; throw new Error('must not run'); } });
    assert.equal(calls, 0);
    assert.ok(missing.every(provider => provider.authMode === 'UNKNOWN' && provider.cliVersion === null));
    const timedOut = await discoverProviders({ dataRoot, resolver: async name => name, runner: async () => ({ ...result(''), exitCode: null, failure: 'TIMEOUT' }) });
    assert.ok(timedOut.every(provider => provider.authMode === 'UNKNOWN' && provider.visionStatus === 'NOT_RUN'));
  } finally { await rm(dataRoot, { recursive: true, force: true }); }
});

test('OpenCode auth requires the Z.AI Coding Plan credential; a metered Z.AI credential alone is not a subscription', () => {
  assert.equal(parseOpenCodeAuth(result('●  Z.AI Coding Plan api\n1 credentials')), 'SUBSCRIPTION');
  assert.equal(parseOpenCodeAuth(result('●  Z.AI api\n1 credentials')), 'LOGGED_OUT');
  assert.equal(parseOpenCodeAuth(result('0 credentials')), 'LOGGED_OUT');
  assert.equal(parseOpenCodeAuth(result('●  Z.AI Coding Plan api', 1)), 'UNKNOWN');
  assert.equal(parseNativeVersion('GLM', result('1.18.32\n')), '1.18.32');
  assert.equal(parseNativeVersion('GLM', result('codex-cli 0.157.0')), null);
});
