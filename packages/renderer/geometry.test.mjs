import assert from 'node:assert/strict';
import test from 'node:test';
import {fitSource} from './types.ts';

test('portrait source remains fully inside the landscape video area', () => {
  const rect = fitSource(1080, 1920, 1280, 720);
  assert.ok(rect.x >= 0 && rect.y >= 0);
  assert.ok(rect.x + rect.width <= 1280 && rect.y + rect.height <= 720);
  assert.ok(Math.abs(rect.width / rect.height - 1080 / 1920) < 1e-9);
});

test('ultrawide source keeps labels instead of center cropping', () => {
  const rect = fitSource(3440, 1440, 1280, 720);
  assert.ok(rect.x >= 0 && rect.y > 0);
  assert.ok(rect.x + rect.width <= 1280 && rect.y + rect.height <= 720);
  assert.ok(Math.abs(rect.width / rect.height - 3440 / 1440) < 1e-9);
});

test('a same-aspect source fills the whole output; nothing is reserved for a header', () => {
  assert.deepEqual(fitSource(1920, 1080, 1280, 720), {x: 0, y: 0, width: 1280, height: 720});
});

test('normalized highlight corner maps to the visible source edge', () => {
  const rect = fitSource(1920, 1080, 1280, 720);
  const highlight = {x: 0.75, y: 0.6, w: 0.25, h: 0.4};
  assert.equal(rect.x + (highlight.x + highlight.w) * rect.width, rect.x + rect.width);
  assert.equal(rect.y + (highlight.y + highlight.h) * rect.height, 720);
});
