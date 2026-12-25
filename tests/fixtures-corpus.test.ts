import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {Store} from '../packages/core/store.js';
import {scenarioCatalogue, scenarioDefinition, scenarioIds} from '../packages/fixtures/catalog.js';
import {generateScenarioFixture} from '../packages/fixtures/generate.js';
import {fixturePlan} from '../packages/core/fixtures.js';
import {compileTimeline} from '../packages/timeline/compile.js';
import {hashFile, validateMediaSignature, run, tools, contained} from '../packages/core/media.js';

test('scenario catalogue covers each mandatory synthetic boundary without claiming inspection', () => {
  assert.equal(scenarioIds.length, 15); const catalogue = scenarioCatalogue();
  assert.equal(new Set(catalogue.map(item => item.id)).size, 15);
  assert.ok(catalogue.every(item => item.requiredObservations.length && item.forbiddenInferences.length));
  assert.equal(scenarioDefinition('static_results').clips[0].scenes.length, 1);
  assert.equal(scenarioDefinition('long_recording').clips[0].scenes[0].durationUs, 600e6);
  assert.deepEqual(scenarioDefinition('repeated_clicks').events.map(event => event.successInferred), [false, false]);
  assert.equal(scenarioDefinition('missing_events').sidecarPresent, false);
  assert.equal(scenarioDefinition('protected_fields').protectedRegions[0].seed, 'TEST_ONLY_SECRET_ALFA');
  assert.throws(() => scenarioDefinition('anything' as never));
});
test('tutorial introduction and strategy fixtures compile distinct treatments without invented facts', () => {
  const source = {id: randomUUID(), name: 'TEST_FIXTURE', sha256: 'a'.repeat(64), durationUs: 6e6, width: 1280, height: 720, mime: 'video/mp4', playbackId: null, thumbnailIds: []};
  const second = {...source, id: randomUUID(), sha256: 'b'.repeat(64)};
  const plans = (['tutorial', 'introduction', 'strategy'] as const).map(style => compileTimeline(fixturePlan(randomUUID(), source, style, [second]), [source, second]));
  assert.equal(new Set(plans.map(value => value.manifest.semanticHash)).size, 3);
  assert.ok(plans[0].effects.some(effect => effect.operation.op === 'text.chapter'));
  assert.ok(plans[1].effects.some(effect => effect.operation.op === 'motion.keyframes'));
  assert.ok(plans[2].map.some(clip => clip.splitPanel && clip.assetId === second.id));
  assert.ok(plans.every(value => value.plan.evidenceClass === 'TEST_FIXTURE' && !value.manifest.claimApprovalIds.length));
});
test('native TEST_FIXTURE mandatory corpus produces labelled decodable sources or explicit malformed bytes', {timeout: 900_000}, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'avf-scenario-corpus-')), store = new Store(root), preserve = process.env.AVF_PRESERVE_SCENARIO_CORPUS === '1';
  try {
    const native = await tools('fixture');
    for (const scenario of scenarioIds) {
      const result = await generateScenarioFixture(store, scenario);
      assert.equal(result.manifest.evidenceClass, 'TEST_FIXTURE'); assert.equal(result.manifest.ownerAcceptance, false);
      assert.equal(result.manifest.observations, 'EXPECTED_TEST_ORACLES_NOT_PROVIDER_INSPECTION');
      for (const media of result.media) {
        assert.equal(await hashFile(media.path), media.sha256);
        if (media.expected === 'REJECT') await assert.rejects(validateMediaSignature(media.path));
        else {await validateMediaSignature(media.path); assert.ok(media.frameCount! > 0);}
      }
      if (scenario === 'nonzero_vfr') {
        const probe = JSON.parse((await run(native.ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_frames', '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'json', result.media[0].path])).stdout);
        const times = probe.frames.map((frame: {best_effort_timestamp_time: string}) => Number(frame.best_effort_timestamp_time));
        assert.equal(times[0], 5); assert.equal(times.length, 10); assert.ok(new Set(times.slice(1).map((time: number, i: number) => Math.round((time - times[i]) * 1e6))).size > 1);
      }
      if (scenario === 'arabic_subtitles') assert.match(await readFile(path.join(result.folderPath, 'arabic.visual-fixture.vtt'), 'utf8'), /راجع السياق/);
      if (scenario === 'resized_dpr') assert.deepEqual(result.media.map(media => [media.width, media.height]), [[640, 360], [1280, 720]]);
      t.diagnostic(JSON.stringify({evidenceClass: 'TEST_FIXTURE', scenario, manifestPath: result.manifestPath, manifestHash: await hashFile(result.manifestPath), files: result.media.map(media => ({name: media.name, sha256: media.sha256, expected: media.expected})), visualInspection: 'PENDING'}));
    }
  } finally {store.close(); if (!preserve) {const verified = await contained(tmpdir(), root); assert.ok(path.basename(verified).startsWith('avf-scenario-corpus-')); await rm(verified, {recursive: true, force: true});}}
});
