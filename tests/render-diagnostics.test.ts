import {test} from 'node:test';
import assert from 'node:assert/strict';
import {failureDiagnostic} from '../packages/core/media.js';
import {calloutPlacement, CALLOUT_LABEL_MAX_HEIGHT} from '../packages/renderer/layers.js';

// Diagnostics carry the message's first lines and the cause chain, sanitized, ≤ 1000 chars.
test('opaque job failures keep a sanitized diagnostic line without local paths or URLs', () => {
  const error = new Error('LAYOUT_OVERFLOW: measured 238×76 exceeds 238×62 at C:/Users/owner/AppData/clip.mp4 via http://127.0.0.1:5000/a?token=secret\nsecond line\nstack line');
  const line = failureDiagnostic(error);
  assert.equal(line, 'Error: LAYOUT_OVERFLOW: measured 238×76 exceeds 238×62 at <PATH> via <URL> second line');
  assert.doesNotMatch(line, /Users|token|secret|stack line|127\.0\.0\.1|\n/);
  assert.ok(failureDiagnostic(new Error('x'.repeat(5000))).length <= 1000);
  assert.equal(failureDiagnostic('plain'), 'string: plain');
});

test('callout labels sit above the region when room exists, else below, never outside the source box', () => {
  assert.deepEqual(calloutPlacement(400, 100, 720), {bottom: 720 - 396});
  assert.deepEqual(calloutPlacement(20, 100, 720), {top: 124});
  assert.deepEqual(calloutPlacement(20, 650, 720), {top: 0});
  assert.ok(CALLOUT_LABEL_MAX_HEIGHT >= 3 * 23 + 16, 'three wrapped lines must fit');
});
