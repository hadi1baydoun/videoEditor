import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inflateSync} from 'node:zlib';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {extractJsonText,glmEnvironment,isTransportModel,opencodeJobConfig,GLM_AGENT,GLM_ARGUMENT_PROFILE_HASH,GLM_DIRECTOR_TURN_TIMEOUT_MS,GLM_PROVIDER_ID} from '../packages/director/opencode.js';
// GLM runs through the shared OpenCode transport with the Coding Plan provider and the Director agent.
const glmJobConfig=(model:string,systemInstructions:string,options:{reasoning?:boolean}={})=>opencodeJobConfig({providerId:GLM_PROVIDER_ID,agent:GLM_AGENT,model,systemInstructions,...options});
const isCodingPlanModel=(model:string)=>isTransportModel(GLM_PROVIDER_ID,model);
import {NATIVE_ARGUMENT_PROFILE_HASH} from '../packages/director/transport.js';
import {createChallengeSequence,gradeChallenge,renderChallenge,CHALLENGE_ALPHABET} from '../packages/providers/challenge.js';

test('GLM job config pins the Coding Plan provider and removes every tool, MCP server, plugin and instruction file', () => {
  const config = glmJobConfig('zai-coding-plan/glm-5.3-flash', 'SYSTEM');
  assert.deepEqual(config.enabled_providers, ['zai-coding-plan']);
  assert.deepEqual(config.mcp, {}); assert.deepEqual(config.plugin, []); assert.deepEqual(config.instructions, []);
  assert.deepEqual(config.permission, {'*': 'deny'});
  for (const tools of [config.tools, config.agent['avf-director'].tools]) { assert.equal(tools['*'], false); for (const name of ['bash', 'read', 'edit', 'write', 'webfetch', 'task', 'skill']) assert.equal(tools[name], false); }
  assert.equal(config.agent['avf-director'].prompt, 'SYSTEM');
  assert.equal(GLM_ARGUMENT_PROFILE_HASH === NATIVE_ARGUMENT_PROFILE_HASH, false);
});

test('GLM transport refuses the metered Z.AI provider and any non Coding Plan model', () => {
  for (const model of ['zai/glm-5.3', 'openai/gpt-5.5', 'zai-coding-plan/', 'zai-coding-plan/glm 5', 'zai-coding-plan/../x']) {
    assert.equal(isCodingPlanModel(model), false, model);
    assert.throws(() => glmJobConfig(model, 'x'), /Coding Plan/);
  }
  assert.equal(isCodingPlanModel('zai-coding-plan/glm-5.3-flash'), true);
});

test('GLM environment isolates global OpenCode configuration and drops host secrets', () => {
  const previous = process.env.OPENAI_API_KEY; process.env.OPENAI_API_KEY = 'HOST_SECRET';
  try {
    const job = join(tmpdir(), 'avf-glm-job');
    const env = glmEnvironment(job);
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.XDG_CONFIG_HOME, join(job, 'xdg-config'));
    assert.equal(env.OPENCODE_CONFIG, join(job, 'opencode.json'));
    assert.equal(env.OPENCODE_DISABLE_CLAUDE_CODE, '1');
    assert.equal(env.OPENCODE_DISABLE_DEFAULT_PLUGINS, '1');
  } finally { if (previous === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous; }
});

test('response extraction accepts plain JSON or exactly one fenced json block only', () => {
  assert.equal(extractJsonText('{"a":1}'), '{"a":1}');
  assert.equal(extractJsonText('```json\n{"a":1}\n```'), '{"a":1}');
  assert.equal(extractJsonText('Sure! ```json\n{"a":1}\n```'), 'Sure! ```json\n{"a":1}\n```');
});

test('vision challenge renders valid PNG pixels and grades exact codes, quadrants and change frame', () => {
  const png = renderChallenge('AC234', 'TOP_LEFT');
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const idat = png.indexOf('IDAT'); const length = png.readUInt32BE(idat - 4);
  const raw = inflateSync(png.subarray(idat + 4, idat + 4 + length));
  assert.equal(raw.length, (960 + 1) * 540);
  assert.ok(raw.includes(0), 'glyph pixels present');
  const sequence = createChallengeSequence();
  assert.equal(sequence[0].code, sequence[1].code); assert.notEqual(sequence[1].code, sequence[2].code); assert.notEqual(sequence[0].quadrant, sequence[1].quadrant);
  for (const frame of sequence) assert.ok([...frame.code].every(ch => CHALLENGE_ALPHABET.includes(ch)));
  const right = {frames: sequence.map((f, i) => ({index: i + 1, code: f.code, quadrant: f.quadrant})), codeChangedAtFrame: 3};
  assert.equal(gradeChallenge(sequence, right).passed, true);
  assert.equal(gradeChallenge(sequence, {...right, codeChangedAtFrame: 2}).passed, false);
  assert.equal(gradeChallenge(sequence, {...right, frames: right.frames.map((f, i) => i === 2 ? {...f, code: 'XXXXX'} : f)}).passed, false);
});

test('permission invariant: the final wildcard must deny and only denies or external-directory entries may follow', async () => {
  const {wildcardDenyIsFinal} = await import('../packages/providers/collector.js');
  const deny = {permission: '*', action: 'deny', pattern: '*'};
  assert.equal(wildcardDenyIsFinal([{permission: '*', action: 'allow'}, deny, {permission: 'bash', action: 'deny'}, {permission: 'external_directory', action: 'allow'}]), true);
  assert.equal(wildcardDenyIsFinal([deny, {permission: 'read', action: 'allow'}]), false);
  assert.equal(wildcardDenyIsFinal([deny, {permission: 'bash', action: 'ask'}]), false);
  assert.equal(wildcardDenyIsFinal([{permission: '*', action: 'allow'}]), false);
  assert.equal(wildcardDenyIsFinal([]), false);
});

test('GLM Director turns keep a finite timeout that covers measured live twelve-image turns', () => {
  // Live GLM Director turns measured 130-180 s with twelve images; a 180 s cap cut one off.
  assert.ok(GLM_DIRECTOR_TURN_TIMEOUT_MS >= 300_000);
  assert.ok(GLM_DIRECTOR_TURN_TIMEOUT_MS <= 600_000);
});

test('plan-writing turns run GLM without hidden reasoning; understanding and proposal turns keep it', () => {
  const plain = glmJobConfig('zai-coding-plan/glm-5.3-flash', 'x') as Record<string, unknown>, off = glmJobConfig('zai-coding-plan/glm-5.3-flash', 'x', {reasoning: false}) as {provider?: Record<string, {models: Record<string, {options: unknown}>}>};
  assert.equal(plain.provider, undefined);
  assert.deepEqual(off.provider, {'zai-coding-plan': {models: {'glm-5.3-flash': {options: {thinking: {type: 'disabled'}}}}}});
});
