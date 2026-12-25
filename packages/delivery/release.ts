import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {z} from 'zod';
import {AppError} from '../core/contracts.js';
import {Store, hashJson, now} from '../core/store.js';
import {TrustStore, assertVersionTrustCurrent} from '../core/trust.js';
import {getApprovedMusicAttribution, getApprovedSubtitleTracks, assertProductionRightsCurrent, assertGenericTtsPublishable} from '../core/production.js';
import {ApprovalStore} from '../approvals/store.js';
import {exportRequest} from './contracts.js';
import {compileDeliveryVersion} from './version.js';
import {QaService} from '../qa/service.js';
import {requireReviewedMetadata} from './metadata.js';
import {requireCurrentDeliveryProfiles} from './profile-checks.js';
import {requireDeliveryAudioProof} from './audio-proof.js';
import type {DeliveryPreview} from './contracts.js';
import {projectOperatingMode} from '../core/policy.js';

const safeText = z.string().trim().min(10).max(2000).refine(s => !/[\u0000-\u001f\u007f]/u.test(s));
const officialUrl = (service: 'remotion' | 'ffmpeg' | 'fonts') => z.string().url().max(500).refine(raw => {
  const url = new URL(raw); if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.port) return false;
  if (service === 'remotion') return ['www.remotion.dev', 'remotion.dev', 'www.remotion.pro', 'remotion.pro'].includes(url.hostname) && ['/license', '/license/', '/docs/licensing', '/pricing', '/pricing/'].includes(url.pathname) || url.hostname === 'github.com' && /^\/remotion-dev\/remotion\/blob\/(?:main|v?4\.0\.529)\/LICENSE\.md$/.test(url.pathname);
  if (service === 'ffmpeg') return ['ffmpeg.org', 'www.ffmpeg.org'].includes(url.hostname) && url.pathname === '/legal.html';
  return url.hostname === 'learn.microsoft.com' && url.pathname === '/en-us/typography/fonts/font-faq';
}, 'Use an official public licensing URL with no credentials, query, fragment or secret.');
export const licenseInput = z.object({expectedLicenseId: z.string().uuid().nullable(), basis: z.enum(['INDIVIDUAL', 'SMALL_FOR_PROFIT', 'NON_PROFIT', 'COMPANY_LICENSE']), organization: z.string().trim().min(1).max(160), employeeCount: z.number().int().min(0).max(1_000_000), statement: safeText, remotionEvidenceUrl: officialUrl('remotion'), ffmpegEvidenceUrl: officialUrl('ffmpeg'), fontEvidenceUrl: officialUrl('fonts'), validUntil: z.string().datetime(), confirmsCurrentOrganizationBasis: z.literal(true), confirmsCommercialVideoUse: z.literal(true), confirmsFFmpegAndCodecReview: z.literal(true), confirmsSystemFontRights: z.literal(true), noSoftwareOrFontRedistribution: z.literal(true), action: z.literal('RECORD_OWNER_LOCAL_RELEASE_ELIGIBILITY')}).strict();
export interface LicenseRecord extends z.infer<typeof licenseInput> {id: string; projectId: string; actorKind: 'OWNER'; createdAt: string; revokedAt: string | null; inventory: ReturnType<typeof rendererInventory>; inventoryHash: string; verification: 'OWNER_RECORDED_APPLICABILITY'; allowsPublishing: false}
export interface LocalReleaseRecord {id: string; projectId: string; versionId: string; eligibilityHash: string; licenseId: string | null; contentApprovalId: string; subjects: Array<{id: string; subjectHash: string}>; actorKind: 'OWNER'; createdAt: string; confirmation: 'APPROVE_EXACT_LOCAL_PACKAGE'; permitsPublishing: false}
export const releaseInput = exportRequest.extend({eligibilityHash: z.string().regex(/^[a-f0-9]{64}$/), confirmed: z.literal(true), action: z.literal('APPROVE_EXACT_LOCAL_PACKAGE')}).strict();
const decode = <T>(row: unknown): T => JSON.parse(String((row as {json: string}).json));
export function rendererInventory() {
  const read = (file: string) => JSON.parse(readFileSync(path.resolve(file), 'utf8'));
  const remotion = read('node_modules/remotion/package.json').version as string, renderer = read('node_modules/@remotion/renderer/package.json').version as string, media = read('tools/media/paths.json');
  if (remotion !== '4.0.529' || renderer !== remotion || typeof media.version !== 'string') throw new AppError('LICENSE_VERSION_REVIEW_REQUIRED', 'Renderer versions changed; applicable license guidance needs an engineering review.', 409);
  return {remotion, renderer, ffmpeg: media.version as string, ffmpegConfigurationHash: hashJson(media), fonts: 'Installed Windows Arial/sans-serif rasterized text; no font-file export', scope: 'LOCAL_VIDEO_FILES_ONLY', checkedGuidanceDate: '2026-09-26'};
}
export class ReleaseStore {
  constructor(readonly store: Store) {store.db.exec('CREATE TABLE IF NOT EXISTS delivery_licenses(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS delivery_release_approvals(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),version_id TEXT NOT NULL REFERENCES versions(id),json TEXT NOT NULL);');}
  private owner(projectId: string) {if (this.store.project(projectId).evidenceClass !== 'REAL_OWNER_MEDIA') throw new AppError('OWNER_RECORD_REQUIRED', 'Fixture actors cannot record owner license or release eligibility.', 403);}
  licenses(projectId: string): LicenseRecord[] {this.store.project(projectId); return this.store.db.prepare('SELECT json FROM delivery_licenses WHERE project_id=? ORDER BY rowid DESC').all(projectId).map(decode<LicenseRecord>);}
  records(projectId: string): LocalReleaseRecord[] {return this.store.db.prepare('SELECT json FROM delivery_release_approvals WHERE project_id=? ORDER BY rowid DESC').all(projectId).map(decode<LocalReleaseRecord>);}
  recordLicense(projectId: string, input: unknown) {
    this.owner(projectId); const body = licenseInput.parse(input), current = this.licenses(projectId)[0];
    if ((current?.id ?? null) !== body.expectedLicenseId) throw new AppError('STALE_LICENSE_RECORD', 'License settings changed. Refresh before recording another owner statement.', 409);
    if (body.basis === 'SMALL_FOR_PROFIT' && body.employeeCount > 3 || body.basis === 'INDIVIDUAL' && body.employeeCount !== 0) throw new AppError('LICENSE_BASIS_MISMATCH', 'The declared organization size does not fit this Remotion licensing basis.', 409);
    const until = Date.parse(body.validUntil); if (until <= Date.now() || until > Date.now() + 366 * 86400_000) throw new AppError('LICENSE_REVIEW_DATE', 'Choose a future review date within one year.');
    const inventory = rendererInventory(), record: LicenseRecord = {...body, id: randomUUID(), projectId, actorKind: 'OWNER', createdAt: now(), revokedAt: null, inventory, inventoryHash: hashJson(inventory), verification: 'OWNER_RECORDED_APPLICABILITY', allowsPublishing: false};
    this.store.db.prepare('INSERT INTO delivery_licenses VALUES(?,?,?)').run(record.id, projectId, JSON.stringify(record)); this.store.audit('OWNER_RENDERER_LICENSE_RECORDED', {projectId, id: record.id, inventoryHash: record.inventoryHash, basis: record.basis}); return record;
  }
  revoke(projectId: string, id: string) {this.owner(projectId); const record = this.licenses(projectId).find(r => r.id === id); if (!record) throw new AppError('LICENSE_NOT_FOUND', 'This license record is unavailable.', 404); this.store.db.prepare('UPDATE delivery_licenses SET json=? WHERE id=?').run(JSON.stringify({...record, revokedAt: now()}), id); this.store.audit('OWNER_RENDERER_LICENSE_REVOKED', {projectId, id});}
  requireLicense(projectId: string) {
    this.owner(projectId); const record = this.licenses(projectId)[0];
    if (!record || record.revokedAt || Date.parse(record.validUntil) <= Date.now() || record.inventoryHash !== hashJson(rendererInventory())) throw new AppError('RENDERER_LICENSE_REVIEW_REQUIRED', 'Record current owner licensing applicability for Remotion, FFmpeg/codecs and the installed fonts before real local export.', 409);
    return record;
  }
  /** Current valid license record or null. In development_personal its absence is informational, never a gate. */
  licenseOrNull(projectId: string): LicenseRecord | null {
    try {return this.requireLicense(projectId);} catch {return null;}
  }
  async eligibility(projectId: string, input: unknown) {
    const request = exportRequest.parse(input), approvals = new ApprovalStore(this.store), checked = approvals.requireTechnical(projectId, request.versionId, request.subjects);
    assertVersionTrustCurrent(this.store, projectId, request.versionId);
    const {version, compiled} = compileDeliveryVersion(this.store, projectId, request.versionId);
    const qa = await new QaService(this.store).requireReady(projectId, request.versionId);
    const metadata = await requireReviewedMetadata(this.store,projectId,request.versionId);
    const deliveryProfiles = requireCurrentDeliveryProfiles(this.store,projectId,request.subjects);
    const previews = this.store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='delivery_previews'").get()?this.store.db.prepare('SELECT json FROM delivery_previews WHERE project_id=? AND version_id=?').all(projectId,version.id).map(row=>decode<DeliveryPreview>(row)):[];
    const deliveryAudio = checked.profiles.flatMap(subject=>{if(subject.profile.id==='draft_720p')return[];const preview=previews.find(item=>item.technicalSubject?.id===subject.id&&item.technicalSubject.subjectHash===subject.subjectHash);return[{subjectId:subject.id,proof:requireDeliveryAudioProof(preview?.checks.audioVerification,{masterHash:qa.previewHash,outputHash:subject.assetHash,audio:compiled.audioTracks.length>0})}];});
    if (qa.actorKind !== (version.plan.evidenceClass === 'TEST_FIXTURE' ? 'TEST' : 'OWNER')) throw new AppError('QA_ACTOR_MISMATCH', 'The final-media review actor does not match the source evidence class.', 409);
    if (version.plan.evidenceClass === 'TEST_FIXTURE') return {status: 'TEST_FIXTURE_ONLY' as const, eligibilityHash: hashJson({request, contentApprovalId: checked.contentApproval.id, qa,metadata,deliveryProfiles,deliveryAudio}), licenseId: null, contentApprovalId: checked.contentApproval.id, subjects: request.subjects, qa,metadata};
    const license = this.licenseOrNull(projectId);
    if (!license && projectOperatingMode(this.store, projectId) !== 'development_personal') this.requireLicense(projectId);
    if (checked.contentApproval.actorKind !== 'OWNER') throw new AppError('OWNER_RECORD_REQUIRED', 'Owner content and technical approvals are required.', 403);
    const trust = new TrustStore(this.store); trust.requireSourceRights(projectId, compiled.usedAssetIds);
    if (compiled.usedAssetIds.some(id => !compiled.privacyPolicies.some(policy => policy.sourceId === id && policy.actorKind === 'OWNER'))) throw new AppError('PRIVACY_REVIEW_REQUIRED', 'Each original source needs a current owner privacy review, including an explicit empty-mask review when appropriate.', 409);
    const voiceRights = assertProductionRightsCurrent(this.store, projectId, request.versionId); assertGenericTtsPublishable(this.store, projectId, request.versionId);
    const music = getApprovedMusicAttribution(this.store, projectId, request.versionId), subtitles = getApprovedSubtitleTracks(this.store, projectId, request.versionId);
    const eligibilityHash = hashJson({versionId: version.id, planHash: version.hash, contentApprovalId: checked.contentApproval.id, subjects: [...request.subjects].sort((a, b) => a.id.localeCompare(b.id)), semanticHash: compiled.manifest.semanticHash, productionArtifactHash: compiled.manifest.productionArtifactHash ?? null, licenseId: license?.id ?? null, licenseHash: license ? hashJson(license) : 'DEVELOPMENT_PERSONAL_INFORMATIONAL', sourceRights: trust.rights(projectId), voiceRights, music, subtitles, qa,metadata,deliveryProfiles,deliveryAudio});
    return {status: 'READY_FOR_OWNER_LOCAL_RELEASE' as const, eligibilityHash, licenseId: license?.id ?? null, contentApprovalId: checked.contentApproval.id, subjects: request.subjects, qa,metadata};
  }
  async approve(projectId: string, input: unknown) {
    this.owner(projectId); const body = releaseInput.parse(input), value = await this.eligibility(projectId, {versionId: body.versionId, subjects: body.subjects});
    if (value.eligibilityHash !== body.eligibilityHash || !value.licenseId && projectOperatingMode(this.store, projectId) !== 'development_personal') throw new AppError('STALE_RELEASE_REVIEW', 'The exact release inputs changed. Refresh and review them again.', 409);
    const record: LocalReleaseRecord = {id: randomUUID(), projectId, versionId: body.versionId, eligibilityHash: value.eligibilityHash, licenseId: value.licenseId, contentApprovalId: value.contentApprovalId, subjects: value.subjects, actorKind: 'OWNER', createdAt: now(), confirmation: body.action, permitsPublishing: false};
    this.store.db.prepare('INSERT INTO delivery_release_approvals VALUES(?,?,?,?)').run(record.id, projectId, body.versionId, JSON.stringify(record)); this.store.audit('OWNER_LOCAL_PACKAGE_APPROVED', {projectId, releaseId: record.id, eligibilityHash: record.eligibilityHash}); return record;
  }
  async authorizePackage(projectId: string, input: unknown) {
    const request = exportRequest.parse(input), value = await this.eligibility(projectId, request);
    if (value.status === 'TEST_FIXTURE_ONLY') return {eligibility: value, approval: null};
    const record = this.records(projectId).find(r => r.versionId === request.versionId && r.eligibilityHash === value.eligibilityHash);
    if (!record) throw new AppError('OWNER_LOCAL_RELEASE_REQUIRED', 'Review and explicitly approve this exact local package after all current eligibility gates pass.', 409);
    return {eligibility: value, approval: record};
  }
  async require(projectId: string, input: unknown) {return (await this.authorizePackage(projectId, input)).approval;}
  state(projectId: string) {
    const fixture = this.store.project(projectId).evidenceClass === 'TEST_FIXTURE'; let blocker: {code: string; message: string} | null = null;
    if (!fixture && projectOperatingMode(this.store, projectId) === 'commercial_publish') try {this.requireLicense(projectId);} catch (e) {blocker = {code: e instanceof AppError ? e.code : 'LICENSE_INVENTORY_UNAVAILABLE', message: e instanceof AppError ? e.message : 'The installed renderer inventory could not be read.'};}
    return {scope: 'LOCAL_PACKAGING_ONLY', licenses: this.licenses(projectId), records: this.records(projectId), licenseReady: !fixture && !blocker, blocker, publishingEnabled: false, officialGuidance: {checkedAt: '2026-09-26', remotion: 'https://www.remotion.dev/license', ffmpeg: 'https://ffmpeg.org/legal.html', fonts: 'https://learn.microsoft.com/en-us/typography/fonts/font-faq'}};
  }
}
