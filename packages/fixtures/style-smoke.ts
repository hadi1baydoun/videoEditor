import assert from 'node:assert/strict';
import {copyFile, mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {Store} from '../core/store.js';
import {fixturePlan} from '../core/fixtures.js';
import {generateScenarioFixture} from './generate.js';
import {ApprovalStore} from '../approvals/store.js';
import {hashFile, importSource, probe, renderDraft, run, tools} from '../core/media.js';

const knownStyles = ['tutorial', 'introduction', 'strategy'] as const, requestedStyles = process.argv[2]?.split(',') ?? [...knownStyles];
assert.ok(requestedStyles.length > 0 && requestedStyles.every(style => (knownStyles as readonly string[]).includes(style)), 'Choose only registered fixture styles.');
const selectedStyles = knownStyles.filter(style => requestedStyles.includes(style));
const command = `node --import tsx packages/fixtures/style-smoke.ts${process.argv[2] ? ` ${selectedStyles.join(',')}` : ''}`;
const startedAt = new Date().toISOString(), began = Date.now();
const root = path.resolve('evidence/local', `style-breadth-${Date.now()}`);
await mkdir(root, {recursive: true}); const store = new Store(path.join(root, 'managed-data'));
const report: Record<string, unknown> = {evidenceClass: 'TEST_FIXTURE', command, startedAt, root, providerInspection: 'NOT_RUN', ownerAcceptance: false, rendererLicenseClaim: 'NONE_LOCAL_ENGINEERING_EVALUATION', measuredOwnerTime: null, outputs: []};
try {
  const t = await tools('fixture'), remotion = JSON.parse(await readFile(path.resolve('node_modules/remotion/package.json'), 'utf8')).version;
  report.engine = {node: process.version, ffmpeg: t.version, remotion};
  const project = store.createProject({title: 'TEST_FIXTURE style breadth', goal: 'Verify distinct local tutorial, introduction and strategy treatments with no real performance or provider claim.'}, 'TEST_FIXTURE');
  const approvals = new ApprovalStore(store);
  console.log(JSON.stringify({stage: 'Generating labelled synthetic sources', root}));
  const tutorial = await generateScenarioFixture(store, 'silent_tutorial'), results = await generateScenarioFixture(store, 'static_results');
  const primary = await importSource(store, project.id, tutorial.media[0].path, 'TEST_FIXTURE silent tutorial'), companion = await importSource(store, project.id, results.media[0].path, 'TEST_FIXTURE static reading');
  report.sources = [{id: primary.id, sha256: primary.sha256, manifest: tutorial.manifestPath}, {id: companion.id, sha256: companion.sha256, manifest: results.manifestPath}];
  for (const style of selectedStyles) {
    const styleStart = Date.now(), plan = fixturePlan(project.id, primary, style, [companion]), version = store.addVersion(project.id, plan);
    const approval = approvals.approve(project.id, {scope: 'PLAN', action: 'APPROVE_EXACT_PLAN', versionId: version.id, planHash: version.hash, expectedLatestVersionId: version.id, expectedRevision: approvals.revision(project.id), requestId: randomUUID()});
    assert.equal(approval.actorKind, 'TEST'); console.log(JSON.stringify({stage: 'Rendering TEST_FIXTURE treatment', style, versionId: version.id}));
    const asset = await renderDraft(store, project.id, version.id), saved = store.version(project.id, version.id), video = path.join(root, `${style}.mp4`);
    await copyFile(asset.path, video); assert.equal(await hashFile(video), asset.sha256);
    const info = await probe(video); assert.equal(info.width, 1280); assert.equal(info.height, 720);
    const frames: Array<{frame: number; path: string; sha256: string}> = [];
    for (const frame of style === 'strategy' ? [15, 75, 210] : [15, 75, 135]) {
      const file = path.join(root, `${style}-frame-${frame}.png`);
      await run(t.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-i', video, '-vf', `select=eq(n\\,${frame})`, '-frames:v', '1', '-update', '1', '-n', file]); frames.push({frame, path: file, sha256: await hashFile(file)});
    }
    const manifestPath = path.join(root, `${style}-manifest.json`), manifest = {evidenceClass: 'TEST_FIXTURE', style, projectId: project.id, versionId: version.id, planHash: version.hash, plan, approval, actualVideo: {path: video, sha256: asset.sha256, width: info.width, height: info.height, durationUs: info.durationUs}, qa: saved.qa, frames, elapsedMs: Date.now() - styleStart, providerInspection: 'NOT_RUN', ownerAcceptance: false};
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2)); (report.outputs as unknown[]).push({style, video, videoHash: asset.sha256, manifestPath, manifestHash: await hashFile(manifestPath), frames, durationUs: info.durationUs, elapsedMs: manifest.elapsedMs});
  }
  assert.equal(await hashFile(store.asset(primary.id).path), primary.sha256); assert.equal(await hashFile(store.asset(companion.id).path), companion.sha256);
  report.status = 'NATIVE_STYLE_RENDER_PROOF_COMPLETE'; report.exitStatus = 0;
} catch (error) {report.status = 'FAILED'; report.exitStatus = 1; report.error = error instanceof Error ? {name: error.name, message: error.message} : 'UNKNOWN'; throw error;}
finally {report.completedAt = new Date().toISOString(); report.elapsedMs = Date.now() - began; store.close(); const reportPath = path.join(root, 'style-report.json'); await writeFile(reportPath, JSON.stringify(report, null, 2)); console.log(JSON.stringify({reportPath, status: report.status, elapsedMs: report.elapsedMs}));}
