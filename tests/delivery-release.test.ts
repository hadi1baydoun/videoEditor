import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../packages/core/store.js';
import {contained} from '../packages/core/media.js';
import {licenseInput, ReleaseStore} from '../packages/delivery/release.js';

const input = () => ({expectedLicenseId: null, basis: 'SMALL_FOR_PROFIT', organization: 'TEST simulated organization', employeeCount: 2, statement: 'TEST ONLY: simulated review of local commercial video terms.', remotionEvidenceUrl: 'https://www.remotion.dev/license', ffmpegEvidenceUrl: 'https://ffmpeg.org/legal.html', fontEvidenceUrl: 'https://learn.microsoft.com/en-us/typography/fonts/font-faq', validUntil: new Date(Date.now() + 86400_000).toISOString(), confirmsCurrentOrganizationBasis: true, confirmsCommercialVideoUse: true, confirmsFFmpegAndCodecReview: true, confirmsSystemFontRights: true, noSoftwareOrFontRedistribution: true, action: 'RECORD_OWNER_LOCAL_RELEASE_ELIGIBILITY'});
test('license evidence accepts only official credential-free policy URLs and explicit acknowledgments', () => {
  assert.equal(licenseInput.parse(input()).basis, 'SMALL_FOR_PROFIT');
  for (const url of ['https://www.remotion.dev/license?key=secret', 'https://name:secret@www.remotion.dev/license', 'https://evil.example/license', 'https://www.remotion.dev/private-secret-path']) assert.throws(() => licenseInput.parse({...input(), remotionEvidenceUrl: url}));
  assert.throws(() => licenseInput.parse({...input(), confirmsCommercialVideoUse: false}));
});
test('isolated TEST simulation: owner licensing is version-bound, revocable, and does not grant package approval', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'avf-release-test-')), store = new Store(root), release = new ReleaseStore(store);
  try {
    const fixture = store.createProject({title: 'TEST_FIXTURE eligibility', goal: 'Prove fixture actors cannot authorize real release'}, 'TEST_FIXTURE');
    assert.throws(() => release.recordLicense(fixture.id, input()), {code: 'OWNER_RECORD_REQUIRED'});
    // Empty synthetic project only; this simulates a submitted owner form. No
    // owner media, provider result, purchase or real output is created.
    const simulated = store.createProject({title: 'TEST simulation of owner form', goal: 'Exercise persisted license gates in isolated temporary storage'}, 'REAL_OWNER_MEDIA');
    assert.throws(() => release.recordLicense(simulated.id, {...input(), employeeCount: 4}), {code: 'LICENSE_BASIS_MISMATCH'});
    const record = release.recordLicense(simulated.id, input()); assert.equal(release.requireLicense(simulated.id).id, record.id); assert.equal(record.verification, 'OWNER_RECORDED_APPLICABILITY'); assert.equal(record.allowsPublishing, false); assert.equal(release.records(simulated.id).length, 0);
    assert.throws(() => release.recordLicense(simulated.id, input()), {code: 'STALE_LICENSE_RECORD'});
    release.revoke(simulated.id, record.id); assert.throws(() => release.requireLicense(simulated.id), {code: 'RENDERER_LICENSE_REVIEW_REQUIRED'});
  } finally {store.db.close(); const verified = await contained(tmpdir(), root); if (!path.basename(verified).startsWith('avf-release-test-')) throw new Error('Unexpected test cleanup target'); await rm(verified, {recursive: true, force: true});}
});
