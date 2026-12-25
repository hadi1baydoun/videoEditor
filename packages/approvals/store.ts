import { randomUUID } from 'node:crypto';
import { Store, hashJson, now } from '../core/store.js';
import { AppError, compilePlan } from '../core/contracts.js';
import {assertVersionTrustCurrent,getStoredVersionCompileContext} from '../core/trust.js';
import {trustedNarrationForVersion,productionMusicTrackIds,type TrustedNarration} from '../director/records.js';
import {resolveApprovedMusic} from '../../apps/server/music.js';
import type { Operation } from '../timeline/schemas.js';
import { ApprovalRequest, ProfileDefinition, type ApprovalRecord, type ApprovalScope, type ApprovalWorkspaceState, type ActorKind, type TechnicalSubject } from './contracts.js';

const parse = <T>(row: unknown): T => JSON.parse(String((row as { json: string }).json));
const locked = () => new AppError('DIRECTOR_PROVENANCE_REQUIRED', 'Real-media approval requires a trusted Director proposal, verified visual evidence and source rights. That integration is not available yet.', 409);

/** Acquire SQLite's write lock before checking an approval/budget head. */
export function approvalTransaction<T>(store: Store, work: () => T): () => T {
  return () => {
    if (store.db.isTransaction) return store.db.transaction(work)();
    store.db.exec('BEGIN IMMEDIATE');
    try { const result = work(); store.db.exec('COMMIT'); return result; }
    catch (error) { if (store.db.isTransaction) store.db.exec('ROLLBACK'); throw error; }
  };
}

export function migrateApprovals(store: Store) {
  store.db.transaction(() => {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS approval_heads(project_id TEXT PRIMARY KEY REFERENCES projects(id), revision INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS approvals(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), version_id TEXT NOT NULL REFERENCES versions(id), request_id TEXT NOT NULL, request_hash TEXT NOT NULL, json TEXT NOT NULL, UNIQUE(project_id,request_id));
      CREATE INDEX IF NOT EXISTS approvals_project_version ON approvals(project_id,version_id);
      CREATE TABLE IF NOT EXISTS approval_requests(project_id TEXT NOT NULL REFERENCES projects(id), request_id TEXT NOT NULL, request_hash TEXT NOT NULL, approval_id TEXT NOT NULL REFERENCES approvals(id), PRIMARY KEY(project_id,request_id));
      INSERT OR IGNORE INTO approval_requests SELECT project_id,request_id,request_hash,id FROM approvals;
      CREATE TABLE IF NOT EXISTS approval_technical_previews(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), version_id TEXT NOT NULL REFERENCES versions(id), asset_id TEXT NOT NULL REFERENCES assets(id), json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS credit_policies(actor_kind TEXT PRIMARY KEY CHECK(actor_kind IN('TEST','OWNER')), json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS credit_permits(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), approval_id TEXT NOT NULL REFERENCES approvals(id), json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS credit_reservations(id TEXT PRIMARY KEY, permit_id TEXT NOT NULL REFERENCES credit_permits(id), project_id TEXT NOT NULL REFERENCES projects(id), actor_kind TEXT NOT NULL, operation_id TEXT NOT NULL, request_hash TEXT NOT NULL, json TEXT NOT NULL, UNIQUE(permit_id,operation_id));
      CREATE INDEX IF NOT EXISTS credit_reservations_actor_request ON credit_reservations(actor_kind,request_hash);
    `);
    store.db.prepare('INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(8,?)').run(now());
  })();
}

export class ApprovalStore {
  constructor(public store: Store) { migrateApprovals(store); }
  actor(projectId: string): ActorKind { return this.store.project(projectId).evidenceClass === 'TEST_FIXTURE' ? 'TEST' : 'OWNER'; }
  revision(projectId: string) { this.store.project(projectId); return Number(this.store.db.prepare('SELECT revision FROM approval_heads WHERE project_id=?').get(projectId)?.revision ?? 0); }
  records(projectId: string): ApprovalRecord[] { this.store.project(projectId); return this.store.db.prepare('SELECT json FROM approvals WHERE project_id=? ORDER BY rowid').all(projectId).map(row => parse<ApprovalRecord>(row)); }
  record(projectId: string, id: string) { const value = this.records(projectId).find(item => item.id === id); if (!value) throw new AppError('APPROVAL_NOT_FOUND', 'Approval does not belong to this project.', 404); return value; }
  currentVersion(projectId: string, versionId: string, planHash: string, expectedLatestVersionId = versionId) {
    const latest = this.store.versions(projectId)[0];
    if (!latest || latest.id !== expectedLatestVersionId || latest.id !== versionId) throw new AppError('STALE_VERSION', 'A newer version exists. Select and review the latest version before approving or preparing work.', 409);
    const version = this.store.version(projectId, versionId);
    if (version.hash !== planHash || hashJson(version.plan) !== planHash) throw new AppError('STALE_PLAN', 'The plan hash no longer matches this exact version.', 409);
    if (version.plan.evidenceClass !== this.store.project(projectId).evidenceClass) throw new AppError('EVIDENCE_CLASS_MISMATCH', 'Plan and project evidence classes do not match.', 409);
    return version;
  }
  private requireTrustedProposal(projectId: string) {
    // No client/model flag, hand-written version, or TEST approval can stand in
    // for trusted native-Director provenance. There is no bypass option here.
    const latest=this.store.versions(projectId)[0];
    if(!latest)throw locked();
    assertVersionTrustCurrent(this.store,projectId,latest.id);
  }
  render(projectId: string, versionId: string) {
    const version = this.store.version(projectId, versionId);
    if (!version.previewId) return null;
    const asset = this.store.asset(version.previewId);
    const qa = version.qa as { status?: string; planHash?: string } | null;
    return { assetId: asset.id, assetHash: asset.sha256, qaReady: version.status === 'REVIEW_READY' && qa?.status === 'LOCAL_DRAFT_CHECKED' && qa.planHash === version.hash };
  }
  profiles(projectId: string, versionId: string): TechnicalSubject[] {
    const version = this.store.version(projectId, versionId), render = this.render(projectId, versionId);
    if (!render?.qaReady) return [];
    const profile = ProfileDefinition.parse({ id: 'draft_720p', version: '1.0', width: 1280, height: 720, fps: 30, policyStatus: 'UNVERIFIED_PROFILE' });
    const base = { id: version.id, versionId, planHash: version.hash, masterAssetId: render.assetId, masterAssetHash: render.assetHash, profile, profileHash: hashJson(profile), assetId: render.assetId, assetHash: render.assetHash };
    const master = { ...base, subjectHash: hashJson(base) };
    const extra = this.store.db.prepare('SELECT json FROM approval_technical_previews WHERE project_id=? AND version_id=? ORDER BY rowid').all(projectId, versionId).map(row => parse<TechnicalSubject>(row));
    return [master, ...extra.filter(item => item.planHash === version.hash && item.masterAssetId === render.assetId && item.masterAssetHash === render.assetHash && this.store.asset(item.assetId).sha256 === item.assetHash)];
  }
  /** Server-owned render registration only; there is deliberately no HTTP writer. */
  registerTechnicalPreview(projectId: string, versionId: string, profileInput: unknown, assetId: string) {
    this.requireTrustedProposal(projectId);
    const version = this.store.version(projectId, versionId), master = this.render(projectId, versionId);
    if (!master?.qaReady) throw new AppError('PREVIEW_REQUIRED', 'A technically checked master preview is required.', 409);
    const profile = ProfileDefinition.parse(profileInput), asset = this.store.asset(assetId);
    if (profile.id === 'draft_720p') throw new AppError('RESERVED_PROFILE', 'The master draft profile is registered from the checked render.', 409);
    const base = { id: randomUUID(), versionId, planHash: version.hash, masterAssetId: master.assetId, masterAssetHash: master.assetHash, profile, profileHash: hashJson(profile), assetId, assetHash: asset.sha256 };
    const value = { ...base, subjectHash: hashJson(base) };
    this.store.db.prepare('INSERT INTO approval_technical_previews VALUES(?,?,?,?,?)').run(value.id, projectId, versionId, assetId, JSON.stringify(value));
    return value;
  }
  require(projectId: string, versionId: string, scope: ApprovalScope): ApprovalRecord {
    const version = this.store.version(projectId, versionId);
    this.currentVersion(projectId, versionId, version.hash);
    this.requireTrustedProposal(projectId);
    const actor = this.actor(projectId), render = this.render(projectId, versionId);
    const result = this.records(projectId).find(record => record.versionId === versionId && record.planHash === version.hash && record.scope === scope && record.actorKind === actor && (scope === 'PLAN' || (render?.qaReady && record.assetId === render.assetId && record.assetHash === render.assetHash)));
    if (!result) throw new AppError('APPROVAL_REQUIRED', `Explicit ${scope.toLowerCase().replaceAll('_', ' ')} approval is required for this exact version.`, 409);
    return result;
  }
  /** Export gates must request the exact reviewed profile subjects, not just a scope. */
  requireTechnical(projectId: string, versionId: string, subjects: Array<{ id: string; subjectHash: string }>) {
    if (!subjects.length || new Set(subjects.map(item => item.id)).size !== subjects.length) throw new AppError('INVALID_PROFILE_GROUP', 'Choose a nonempty group of unique reviewed profiles.');
    const content = this.require(projectId, versionId, 'CONTENT'), available = this.profiles(projectId, versionId);
    const records = this.records(projectId).filter(item => item.scope === 'TECHNICAL_FORMAT' && item.versionId === versionId && item.planHash === content.planHash && item.actorKind === content.actorKind && item.contentApprovalId === content.id);
    for (const subject of subjects) {
      if (!available.some(item => item.id === subject.id && item.subjectHash === subject.subjectHash) || !records.some(record => record.profiles.some(item => item.id === subject.id && item.subjectHash === subject.subjectHash))) throw new AppError('FORMAT_APPROVAL_REQUIRED', 'This exact file and format have not been explicitly reviewed and approved.', 409);
    }
    return { contentApproval: content, profiles: subjects.map(subject => available.find(item => item.id === subject.id && item.subjectHash === subject.subjectHash)!) };
  }
  approve(projectId: string, input: unknown): ApprovalRecord {
    const body = ApprovalRequest.parse(input), requestHash = hashJson(body);
    return approvalTransaction(this.store, () => {
      const prior = this.store.db.prepare('SELECT r.request_hash,a.json FROM approval_requests r JOIN approvals a ON a.id=r.approval_id WHERE r.project_id=? AND r.request_id=?').get(projectId, body.requestId);
      if (prior) { if (prior.request_hash !== requestHash) throw new AppError('APPROVAL_REQUEST_CONFLICT', 'This approval request ID was already used for a different action.', 409); return parse<ApprovalRecord>(prior); }
      const version = this.currentVersion(projectId, body.versionId, body.planHash, body.expectedLatestVersionId);
      this.requireTrustedProposal(projectId);
      const revision = this.revision(projectId);
      if (revision !== body.expectedRevision) throw new AppError('STALE_APPROVAL_STATE', 'Another approval changed this review. Refresh and review the current state.', 409);
      let assetId: string | null = null, assetHash: string | null = null, contentApprovalId: string | null = null;
      let profiles: TechnicalSubject[] = [];
      let outputVariant: ApprovalRecord['outputVariant'];
      if (body.scope !== 'PLAN') {
        this.require(projectId, version.id, 'PLAN');
        const render = this.render(projectId, version.id);
        if (!render?.qaReady) throw new AppError('PREVIEW_REQUIRED', 'Render and pass the technical checks before approving content or formats.', 409);
        assetId = render.assetId; assetHash = render.assetHash;
        if (body.scope === 'CONTENT' && body.action === 'APPROVE_EXACT_OUTPUT_VARIANT') {
          // The approved file is an output version of this exact edit; the record keeps the edit's master render identity (the
          // same timeline and audio) and names the variant file the owner watched. The variant must exist with that hash.
          if (!body.outputVersionId) throw new AppError('OUTPUT_VERSION_REQUIRED', 'Name the output version you approved.', 400);
          if (this.store.asset(body.assetId).sha256 !== body.assetHash) throw new AppError('STALE_RENDER', 'The approved version file changed. Reopen it.', 409);
          outputVariant = { outputVersionId: body.outputVersionId, assetId: body.assetId, assetHash: body.assetHash };
        } else if (body.scope === 'CONTENT' && (body.assetId !== assetId || body.assetHash !== assetHash)) throw new AppError('STALE_RENDER', 'This action refers to a different rendered file. Reopen the exact preview.', 409);
        if (body.scope === 'CONTENT') this.requireMixListened(projectId, version.id);
        if (body.scope === 'TECHNICAL_FORMAT') {
          const content = this.require(projectId, version.id, 'CONTENT');
          if (content.id !== body.contentApprovalId) throw new AppError('STALE_CONTENT_APPROVAL', 'Review the current content approval before approving formats.', 409);
          contentApprovalId = content.id;
          if (new Set(body.profiles.map(item => item.id)).size !== body.profiles.length) throw new AppError('DUPLICATE_PROFILE', 'Choose each format preview once.');
          const available = this.profiles(projectId, version.id);
          profiles = body.profiles.map(reference => {
            const subject = available.find(item => item.id === reference.id && item.subjectHash === reference.subjectHash);
            if (!subject) throw new AppError('STALE_PROFILE', 'A reviewed format, layout or file hash changed. Reopen its preview.', 409);
            return subject;
          }).sort((a, b) => a.id.localeCompare(b.id));
        }
      }
      const subjectHash = hashJson({ scope: body.scope, versionId: version.id, planHash: version.hash, assetId, assetHash, contentApprovalId, profiles, ...(outputVariant ? { outputVariant } : {}) });
      const duplicate = this.records(projectId).find(record => record.subjectHash === subjectHash && record.actorKind === this.actor(projectId));
      if (duplicate) {
        this.store.db.prepare('INSERT INTO approval_requests VALUES(?,?,?,?)').run(projectId, body.requestId, requestHash, duplicate.id);
        return duplicate;
      }
      const value: ApprovalRecord = { schemaVersion: '1.0', id: randomUUID(), projectId, versionId: version.id, planHash: version.hash,
        scope: body.scope, actorKind: this.actor(projectId), createdAt: now(), subjectHash, action: body.action,
        actionSource: 'LOCAL_EXPLICIT_ACTION', requestId: body.requestId, revision: revision + 1,
        assetId, assetHash, contentApprovalId, profiles, ...(outputVariant ? { outputVariant } : {}), authorizedCredits: null, permitsPublishing: false };
      this.store.db.prepare('INSERT INTO approvals VALUES(?,?,?,?,?,?)').run(value.id, projectId, version.id, body.requestId, requestHash, JSON.stringify(value));
      this.store.db.prepare('INSERT INTO approval_requests VALUES(?,?,?,?)').run(projectId, body.requestId, requestHash, value.id);
      this.store.db.prepare('INSERT INTO approval_heads VALUES(?,?) ON CONFLICT(project_id) DO UPDATE SET revision=excluded.revision').run(projectId, value.revision);
      this.store.audit('EXPLICIT_APPROVAL_RECORDED', { approvalId: value.id, actorKind: value.actorKind, projectId, versionId: version.id, planHash: version.hash, scope: body.scope, subjectHash });
      return value;
    })();
  }
  /** Auto-produced previews render before the owner listens; content approval then needs the exact mix listening review. */
  private requireMixListened(projectId: string, versionId: string) {
    if (!this.store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='production_audio'").get()) return;
    const row = this.store.db.prepare('SELECT json FROM production_audio WHERE project_id=? AND version_id=?').get(projectId, versionId);
    if (!row) return; const mixed = JSON.parse(String(row.json));
    if (mixed.listeningStatus !== 'REVIEWED' || mixed.review?.audioSha256 !== mixed.sha256) throw new AppError('MIX_REVIEW_REQUIRED', 'Watch and listen to the preview, then record the listening review of its exact mix before approving content.', 409);
  }
  /** Server-only (no HTTP writer): the PLAN (render permission) record for an auto production the owner explicitly started.
   * It never approves content, formats, spending beyond the configured TTS provider, or publishing. */
  approveStandingPreview(projectId: string, versionId: string, authorization: {autoProductionId: string; authorizedAt: string}): ApprovalRecord {
    return approvalTransaction(this.store, () => {
      const version = this.currentVersion(projectId, versionId, this.store.version(projectId, versionId).hash);
      this.requireTrustedProposal(projectId);
      const existing = this.records(projectId).find(record => record.versionId === versionId && record.planHash === version.hash && record.scope === 'PLAN' && record.actorKind === this.actor(projectId));
      if (existing) return existing;
      const revision = this.revision(projectId), requestId = randomUUID(), subjectHash = hashJson({scope: 'PLAN', versionId: version.id, planHash: version.hash, assetId: null, assetHash: null, contentApprovalId: null, profiles: []});
      const value: ApprovalRecord = {schemaVersion: '1.0', id: randomUUID(), projectId, versionId: version.id, planHash: version.hash, scope: 'PLAN', actorKind: this.actor(projectId), createdAt: now(), subjectHash, action: 'APPROVE_EXACT_PLAN', actionSource: 'OWNER_STANDING_PREVIEW_AUTHORIZATION', standingAuthorizationId: authorization.autoProductionId, requestId, revision: revision + 1, assetId: null, assetHash: null, contentApprovalId: null, profiles: [], authorizedCredits: null, permitsPublishing: false};
      const requestHash = hashJson({standing: authorization});
      this.store.db.prepare('INSERT INTO approvals VALUES(?,?,?,?,?,?)').run(value.id, projectId, version.id, requestId, requestHash, JSON.stringify(value));
      this.store.db.prepare('INSERT INTO approval_requests VALUES(?,?,?,?)').run(projectId, requestId, requestHash, value.id);
      this.store.db.prepare('INSERT INTO approval_heads VALUES(?,?) ON CONFLICT(project_id) DO UPDATE SET revision=excluded.revision').run(projectId, value.revision);
      this.store.audit('STANDING_PREVIEW_AUTHORIZATION_APPLIED', {approvalId: value.id, projectId, versionId: version.id, planHash: version.hash, autoProductionId: authorization.autoProductionId, authorizedAt: authorization.authorizedAt, scope: 'PLAN', permitsPublishing: false});
      return value;
    })();
  }
  /** Local display labels for the tracks a production plays; a track whose rights lapsed shows its opaque id. */
  private musicTitles(projectId: string, production: TrustedNarration | null): Record<string, string> {const titles: Record<string, string> = {}; for (const id of production ? productionMusicTrackIds(production) : []) {try {titles[id] = resolveApprovedMusic(this.store, projectId, id).title;} catch {/* unresolved tracks are shown by id */}} return titles;}
  state(projectId: string): ApprovalWorkspaceState {
    const project = this.store.project(projectId), records = this.records(projectId), versions = this.store.versions(projectId);
    let blocker:ApprovalWorkspaceState['blocker']=null;
    try{if(versions[0])this.requireTrustedProposal(projectId);else if(project.evidenceClass==='REAL_OWNER_MEDIA')throw locked();}catch(error){blocker={code:error instanceof AppError?error.code:'TRUST_REVIEW_REQUIRED',message:error instanceof AppError?error.message:'Refresh the source permissions and proposal before approval.'};}
    return { projectId, actorKind: this.actor(projectId), evidenceClass: project.evidenceClass, revision: this.revision(projectId), latestVersionId: versions[0]?.id ?? null,
      versions: versions.map(version => {
        const compiled = compilePlan(version.plan, this.store.sources(projectId),getStoredVersionCompileContext(this.store,projectId,version.id)), render = this.render(projectId, version.id);
        const matching = records.filter(record => record.versionId === version.id && record.planHash === version.hash && (record.scope === 'PLAN' || (render?.qaReady && record.assetId === render.assetId && record.assetHash === render.assetHash)));
        return { id: version.id, number: version.number, planHash: version.hash, title: version.plan.title, durationUs: compiled.durationUs,
          sourceNames: [...new Set(compiled.map.map(segment => this.store.sources(projectId).find(source => source.id === segment.assetId)?.name ?? 'Source unavailable'))],
          segments: compiled.map.map(segment => ({ sourceName: this.store.sources(projectId).find(source => source.id === segment.assetId)?.name ?? 'Source unavailable', inUs: segment.inUs, outUs: segment.outUs, rate: segment.rate,
            kind: (segment as { kind?: 'VIDEO' | 'HOLD' }).kind ?? 'VIDEO', outputStartUs: Math.round(segment.outputStartFrame / version.plan.fps * 1e6), outputEndUs: Math.round(segment.outputEndFrame / version.plan.fps * 1e6) })),
          highlights: version.plan.highlights,
          operations: (version.plan as { operations?: Operation[] }).operations ?? [],
          ...(production => ({production, musicTitles: this.musicTitles(projectId, production)}))(trustedNarrationForVersion(this.store,projectId,version.id)),
          segmentCount: compiled.map.length, highlightCount: version.plan.highlights.length, render, profiles: this.profiles(projectId, version.id),
          approved: Object.fromEntries(matching.map(record => [record.scope, record.id])) };
      }), records,
      blocker,
      paidVoice: { status: 'LOCKED', allowance: null, generationEnabled: false }, rightsStatus: 'UNVERIFIED', publishingEnabled: false,
    };
  }
}
