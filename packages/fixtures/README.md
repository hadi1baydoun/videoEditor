# Labelled local scenario corpus

`scenarioCatalogue()` and `scenarioSchema` enumerate fifteen synthetic cases. `generateScenarioFixture(store,id,{signal,onStage,
onCacheDirectory,onDirectory})` generates meaningful hardcoded UI raster scenes in local
Chrome/Edge, encodes native videos with configured FFmpeg and writes an atomic
completion manifest under one private staging folder. It does not import a
project, grant an approval, inspect with a provider or send media anywhere.

Return shape: `{folderId,folderPath,manifestPath,manifest,media}`. Each media item
contains its local path, hash, dimensions, actual native frame count and
`expected: ACCEPT|REJECT`. Import only ACCEPT media into TEST_FIXTURE projects.
The malformed case deliberately returns rejection bytes; failure of the normal
import validator is its expected test outcome. Multiple source files are
returned for independent clips and resize/DPR scenarios. Generated PNGs and
expected observation descriptions are local test oracles, not vision proof.

All scenes display TEST_FIXTURE. No actual Algonney metrics are fabricated.
Static reading, waiting, repeated clicks and errors have different visible
states; none imply success. Protected fields contain fake seeded values whose
rectangles are recorded for privacy tests. The injection scene is deliberately
untrusted text. No caller-provided HTML, script or arbitrary media filter enters
this generator. Arabic is logical Unicode shaped by the browser; its VTT is
explicitly visual fixture timing and not measured speech alignment.

`fixturePlan(projectId,source,style,additionalSources?)` preserves basic/motion
and adds tutorial/introduction/strategy. Treatments use distinct chapter,
camera and split structures, with no factual claim loophole or required
reference file. Strategy accepts independent companion sources when provided.

`tests/fixtures-corpus.test.ts` authors the full actual generation/decode corpus, native nonzero/VFR assertions and breadth-plan compilation. The long fixture lasts ten minutes but is not an OBS sync or owner-time benchmark. A sanitized actual owner OBS recording and real provider workflow are still separate requirements.

## Native style breadth proof

`node --import tsx packages/fixtures/style-smoke.ts` creates a bounded local three-treatment proof; an optional `introduction,strategy` argument restricts a repair rerun. The 2026-09-26 proof produced actual six-second tutorial and introduction files and an eight-second strategy file, with exact TEST plan approvals, mapped sources, decode results, hashes and frame PNGs. Engineering inspection corrected a clipped strategy detail column and an arbitrary introduction crop. This establishes deterministic local treatment breadth only. Small split-view labels still require owner/portrait review; genuine provider creativity and real strategy evidence remain separate gates. 
