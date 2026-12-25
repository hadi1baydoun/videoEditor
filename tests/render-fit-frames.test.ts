import test from 'node:test';
import assert from 'node:assert/strict';
import {coveringFrames} from '../packages/timeline/frames.js';

// A 2168-frame mix persisted as 72 266 667 µs (rounded up from 72 266 666.67) must still count as 2168 frames.
test('frame-exact durations rounded to whole microseconds do not gain a frame', () => {
  assert.equal(coveringFrames(72_266_667, 30), 2168);
  assert.equal(coveringFrames(72_266_666, 30), 2168);
  assert.equal(coveringFrames(1_000_000, 30), 30);
  assert.equal(coveringFrames(1_001_000, 30), 31, 'a real sub-frame overrun still counts');
  assert.equal(coveringFrames(1, 30), 1);
});
