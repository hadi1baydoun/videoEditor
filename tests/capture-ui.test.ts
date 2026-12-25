import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CaptureSessionDetails, type CaptureSession } from '../apps/web/CaptureSettings.js';

const base: CaptureSession = { id: 'TEST_FIXTURE', projectId: 'TEST_FIXTURE', state: 'RECORDING', syncStatus: 'UNVERIFIED', lastSequence: 262, droppedEvents: 7 };
const render = (session: CaptureSession) => renderToStaticMarkup(createElement(CaptureSessionDetails, { session }));

test('capture UI preserves total gaps when details are capped and explains delivery limits', () => {
  const gaps = Array.from({ length: 128 }, (_, index) => ({ after: index * 2 + 6, before: index * 2 + 8 }));
  const html = render({ ...base, gaps, gapCount: 131, missingSequences: 131, gapDetailsTruncated: true, deliveryStatus: 'LIMIT_REACHED', storageLimit: 'per-session event' });
  assert.match(html, /Sequence gaps<\/dt><dd>131<\/dd>/);
  assert.match(html, /Missing sequences<\/dt><dd>131<\/dd>/);
  assert.match(html, /Last delivery<\/dt><dd>Limit reached<\/dd>/);
  assert.match(html, /Only the most recent 128 gap records/);
  assert.match(html, /Local delivery is paused/);
  assert.match(html, /Per-session event storage limit reached/);
  assert.match(html, /Unverified/);
});

test('capture UI keeps absent observations unknown and labels incomplete legacy totals', () => {
  const unknown = render(base);
  assert.match(unknown, /Sequence gaps<\/dt><dd>Not reported<\/dd>/);
  assert.match(unknown, /Missing sequences<\/dt><dd>Not reported<\/dd>/);
  assert.match(unknown, /Last delivery<\/dt><dd>Not reported<\/dd>/);
  const legacy = render({ ...base, gaps: [{ after: 0, before: 3 }] });
  assert.match(legacy, /Sequence gaps<\/dt><dd>1<\/dd>/);
  const truncated = render({ ...base, gaps: [{ after: 0, before: 3 }], gapDetailsTruncated: true });
  assert.match(truncated, /Sequence gaps<\/dt><dd>At least 1<\/dd>/);
});

test('TEST_FIXTURE sync summary shows marker verification, confidence and that a click is not an outcome', async () => {
  const { SyncSummary } = await import('../apps/web/CaptureSync.js');
  const record = { id: 'TEST_FIXTURE', sessionId: 'TEST_FIXTURE', sourceId: 'TEST_FIXTURE', createdAt: '2026-09-28T00:00:00.000Z',
    result: { status: 'PARTIAL', provenance: 'TEST_FIXTURE', scan: { scannedUs: 8_000_000, decodedFrames: 240 },
      markers: [{ markerId: 'm1', position: 'start', found: true, videoUs: 500_000, uncertaintyUs: 16_000, samples: 45, residualPixels: 0.5, estimateErrorUs: -120_000 }, { markerId: 'm2', position: 'end', found: false, videoUs: null, uncertaintyUs: null, samples: 0, residualPixels: null, estimateErrorUs: null }],
      intervals: [{ intervalId: 'i1', status: 'APPROXIMATE', reason: 'Only one visible marker was found for this interval, so clock drift is unmeasured.' }], limitations: ['1 of 2 markers were not found in the video.'] },
    evidence: [{ sequence: 3, kind: 'click', sessionUs: 31_110_000, videoUs: 31_140_000, confidence: 'APPROXIMATE', uncertaintyUs: 40_000, detail: 'CLICK on run (button)', point: { x: 812, y: 441, space: 'SOURCE_PIXELS' }, outcome: { status: 'VISIBLE_CHANGE_AFTER_CLICK', changeAtUs: 32_000_000, verifyWindowUs: { startUs: 31_140_000, endUs: 35_140_000 }, note: '' } }] };
  const html = renderToStaticMarkup(createElement(SyncSummary, { record }));
  assert.match(html, /Markers found<\/dt><dd>1 of 2<\/dd>/);
  assert.match(html, /Approximate<\/span> Only one visible marker/);
  assert.match(html, /31\.14s<small> ±40 ms<\/small>/);
  assert.match(html, /x812 y441/);
  assert.match(html, /Visible change after click at 32\.00s/);
  assert.match(html, /A click proves only that the user clicked/);
  assert.match(html, /Test fixture/);
});
