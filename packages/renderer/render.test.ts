import assert from 'node:assert/strict';
import test from 'node:test';
import {renderComposition, validateLocalAssetUrl} from './render.js';
import type {EditPlan} from '../core/contracts.js';

test('renderer rejects remote, filesystem, credentials and nonopaque URLs', () => {
  for (const value of [
    'https://example.com/private.mp4', 'file:///C:/private.mp4',
    'http://localhost:3456/media/id', 'http://127.0.0.1/media/id',
    'http://user:password@127.0.0.1:3456/media/id',
    'http://127.0.0.1:3456/media/id?path=C:/private.mp4',
    'http://127.0.0.1:3456/media/%2e%2e%2fsecret',
  ]) assert.throws(() => validateLocalAssetUrl(value), /loopback|opaque|scoped render token/);
});

test('scoped application asset URL is accepted without rewriting its token', () => {
  const value = `http://127.0.0.1:3456/18c5e808-5fcf-437b-957c-ddc8c54fe508?token=${'a'.repeat(64)}`;
  assert.equal(validateLocalAssetUrl(value), value);
});

const assetId = '18c5e808-5fcf-437b-957c-ddc8c54fe508';
const plan: EditPlan = {
  schemaVersion: '1.0', evidenceClass: 'TEST_FIXTURE',
  projectId: 'daefc8ad-1347-4054-9ebf-8ce53c0b759f', title: 'Synthetic validation fixture',
  segments: [{assetId, inUs: 0, outUs: 1_000_000, rate: 1}], highlights: [],
  width: 1280, height: 720, fps: 30,
};

test('tampered compiled duration fails before a browser or source is opened', async () => {
  await assert.rejects(renderComposition({
    plan, map: [{...plan.segments[0], outputStartFrame: 0, outputEndFrame: 90}],
    durationInFrames: 90, assetUrls: {[assetId]: `http://127.0.0.1:3456/${assetId}?token=${'a'.repeat(64)}`},
    outputPath: 'unused-render-test.mp4',
  }), /does not match its plan/);
});

test('an already cancelled render does not bundle or launch a browser', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(renderComposition({
    plan, map: [{...plan.segments[0], outputStartFrame: 0, outputEndFrame: 30}],
    durationInFrames: 30, assetUrls: {[assetId]: `http://127.0.0.1:3456/${assetId}?token=${'a'.repeat(64)}`},
    outputPath: 'unused-render-test.mp4', signal: controller.signal,
  }), /cancelled/);
});
