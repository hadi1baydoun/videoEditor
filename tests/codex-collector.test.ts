import {test} from 'node:test';
import assert from 'node:assert/strict';
import {codexToolFeaturesDisabled,parseCodexFeatures,summarizeCodexEvents} from '../packages/providers/codex-collector.js';

test('Codex feature parsing requires shell_tool false and no enabled tool-bearing feature', () => {
  const listed = ['shell_tool                               stable             false', 'unified_exec                             stable             true', 'view_image                               stable             false', 'apps                                     stable             false'].join('\n');
  const features = parseCodexFeatures(listed);
  assert.deepEqual(features, {shell_tool: false, unified_exec: true, view_image: false, apps: false});
  assert.equal(codexToolFeaturesDisabled(features), true);
  assert.equal(codexToolFeaturesDisabled({...features, shell_tool: true}), false);
  assert.equal(codexToolFeaturesDisabled({...features, computer_use: true}), false);
  assert.equal(codexToolFeaturesDisabled({view_image: false}), false, 'shell_tool must be observed, not assumed');
});

test('Codex event summary counts every non-message item as a tool attempt and ignores config notices', () => {
  const events = [
    {type: 'thread.started'}, {type: 'item.completed', item: {type: 'error', message: 'config notice'}},
    {type: 'item.completed', item: {type: 'reasoning'}}, {type: 'item.completed', item: {type: 'agent_message', text: '{}'}},
    {type: 'turn.completed', usage: {input_tokens: 900, output_tokens: 20}},
  ].map(e => JSON.stringify(e)).join('\n');
  const clean = summarizeCodexEvents(events);
  assert.equal(clean.toolItems, 0); assert.equal(clean.completed, true); assert.deepEqual(clean.usage, {inputTokens: 900, outputTokens: 20});
  const attempted = summarizeCodexEvents(events + '\n' + JSON.stringify({type: 'item.started', item: {type: 'command_execution', command: 'echo'}}));
  assert.equal(attempted.toolItems, 1);
  assert.equal(summarizeCodexEvents('not json\n').completed, false);
});

test('native status keeps the 64 KB default cap but allows a larger bounded cap for large catalogs', async () => {
  const {nativeStatus} = await import('../packages/director/transport.js');
  const args = ['-e', 'process.stdout.write("x".repeat(200000))'];
  const capped = await nativeStatus(process.execPath, args, process.cwd(), process.env);
  assert.equal(capped.failure, 'OUTPUT_LIMIT');
  assert.equal(capped.stdout, '');
  const catalog = await nativeStatus(process.execPath, args, process.cwd(), process.env, 1024 * 1024);
  assert.equal(catalog.failure, undefined);
  assert.equal(catalog.stdout.length, 200000);
});

test('Codex gets --output-schema only for OpenAI strict-compatible schemas; the Director envelope goes in the prompt', async () => {
  const {strictOutputSchemaCompatible} = await import('../packages/director/transport.js');
  const {responseJsonSchema} = await import('../packages/director/schemas.js');
  const {AnswerJsonSchema} = await import('../packages/providers/collector.js');
  assert.equal(strictOutputSchemaCompatible(AnswerJsonSchema), true);
  assert.equal(strictOutputSchemaCompatible(responseJsonSchema), false, 'root oneOf is rejected by OpenAI strict mode');
  const closed = {type: 'object', properties: {a: {type: 'string'}}, required: ['a'], additionalProperties: false};
  assert.equal(strictOutputSchemaCompatible(closed), true);
  assert.equal(strictOutputSchemaCompatible({...closed, required: []}), false, 'optional properties are not strict');
  assert.equal(strictOutputSchemaCompatible({...closed, additionalProperties: true}), false);
  assert.equal(strictOutputSchemaCompatible({...closed, properties: {a: {type: 'string', default: 'x'}}}), false);
});

test('provider failure summary unwraps the nested API error so failed runs explain themselves', async () => {
  const {providerFailureSummary} = await import('../packages/director/transport.js');
  const nested = JSON.stringify({type: 'error', error: {type: 'invalid_request_error', code: 'invalid_json_schema', message: "Invalid schema for response_format 'codex_output_schema': In context=(), 'oneOf' is not permitted."}, status: 400});
  assert.equal(providerFailureSummary({type: 'turn.failed', error: {message: nested}} as never), "invalid_json_schema: Invalid schema for response_format 'codex_output_schema': In context=(), 'oneOf' is not permitted.");
  assert.equal(providerFailureSummary({message: 'stream   closed\nunexpectedly'}), 'stream closed unexpectedly');
  assert.equal(providerFailureSummary({message: 'x'.repeat(900)}).length, 300);
});

test('Codex stream reconnect notices are not treated as a failed turn', async () => {
  const {isTransientReconnect} = await import('../packages/director/transport.js');
  assert.equal(isTransientReconnect({message: 'Reconnecting... 2/5 (stream disconnected before completion: websocket closed by server before response.completed)'}), true);
  assert.equal(isTransientReconnect({message: "invalid_json_schema: 'oneOf' is not permitted"}), false);
  assert.equal(isTransientReconnect({}), false);
});
