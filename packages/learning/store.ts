import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../core/contracts.js';
import { Store, now } from '../core/store.js';
import { approvalTransaction } from '../approvals/store.js';
import { importRequest, publicationRequest, preferenceInput, preferenceEdit, preferenceAction, type VerifiedExport, type Publication, type Observation, type ObservationInput, type Preference, type Hypothesis, type Platform } from './contracts.js';
import { parseImport, stableHash, template } from './import.js';
import { comparableGroups, freshnessDays, latestObservations, inferenceObservations, openingHypotheses } from './summary.js';

const parse = <T>(row: unknown): T => JSON.parse(String((row as { json: string }).json));
const iso = (value: string) => new Date(value).toISOString();
const domains: Record<Platform, string[]> = { YOUTUBE: ['youtube.com', 'youtu.be'], FACEBOOK: ['facebook.com', 'fb.watch'], INSTAGRAM: ['instagram.com'], TIKTOK: ['tiktok.com'], X: ['x.com', 'twitter.com'] };
export interface LearningOptions { resolveExport?: (projectId: string, exportId: string) => Promise<VerifiedExport>; clock?: () => Date }
export class LearningStore {
  constructor(public store: Store, private options: LearningOptions = {}) {
    approvalTransaction(store, () => {
      store.db.exec(`
        CREATE TABLE IF NOT EXISTS learning_publications(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),evidence_class TEXT NOT NULL,platform TEXT NOT NULL,post_id TEXT NOT NULL,active INTEGER NOT NULL,json TEXT NOT NULL);
        CREATE UNIQUE INDEX IF NOT EXISTS learning_active_publication ON learning_publications(evidence_class,platform,post_id) WHERE active=1;
        CREATE TABLE IF NOT EXISTS learning_imports(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS learning_observations(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),publication_id TEXT NOT NULL REFERENCES learning_publications(id),observation_key TEXT NOT NULL,observed_at TEXT NOT NULL,row_hash TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(publication_id,observation_key,observed_at));
        CREATE TABLE IF NOT EXISTS learning_preferences(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS learning_preference_history(id TEXT NOT NULL REFERENCES learning_preferences(id),revision INTEGER NOT NULL,json TEXT NOT NULL,PRIMARY KEY(id,revision));
        CREATE TABLE IF NOT EXISTS learning_hypotheses(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),dedupe_key TEXT NOT NULL UNIQUE,json TEXT NOT NULL);
      `);
      store.db.prepare('INSERT OR IGNORE INTO schema_migrations VALUES(13,?)').run(now());
    })();
  }
  private clock() { return this.options.clock?.() ?? new Date(); }
  private timestamp() { return this.clock().toISOString(); }
  private actor(projectId: string) { return this.store.project(projectId).evidenceClass === 'TEST_FIXTURE' ? 'TEST' as const : 'OWNER' as const; }
  publications(projectId: string): Publication[] { this.store.project(projectId); return this.store.db.prepare('SELECT json FROM learning_publications WHERE project_id=? ORDER BY rowid DESC').all(projectId).map(row => parse<Publication>(row)); }
  observations(projectId: string): Observation[] { this.store.project(projectId); return this.store.db.prepare('SELECT json FROM learning_observations WHERE project_id=? ORDER BY rowid DESC').all(projectId).map(row => parse<Observation>(row)); }
  private publication(projectId: string, id: string) { const item = this.publications(projectId).find(item => item.id === id); if (!item) throw new AppError('PUBLICATION_NOT_FOUND', 'The publication is not linked to this project.', 404); return item; }
  async verifiedExport(projectId: string, exportId: string): Promise<VerifiedExport> {
    const project = this.store.project(projectId);
    if (!this.options.resolveExport) throw new AppError('EXPORT_VERIFICATION_UNAVAILABLE', 'Publication mapping requires a verified approved export. The export integration is not available yet.', 409);
    const value = await this.options.resolveExport(projectId, exportId);
    if (!value || value.approved !== true || value.projectId !== projectId || value.exportId !== exportId || value.evidenceClass !== project.evidenceClass || !value.files.length) throw new AppError('APPROVED_EXPORT_REQUIRED', 'The trusted export record does not match this project or an approved completed package.', 409);
    return value;
  }
  async link(projectId: string, input: unknown) {
    const body = publicationRequest.parse(input), exported = await this.verifiedExport(projectId, body.exportId);
    const file = exported.files.find(file => file.assetHash === body.exportHash && file.profileId === body.profileId);
    if (!file || exported.versionId !== body.versionId || exported.manifestHash !== body.manifestHash) throw new AppError('EXPORT_MAPPING_MISMATCH', 'Choose the exact verified export version, profile, file hash and package manifest.', 409);
    const url = new URL(body.url);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !domains[body.platform].some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`))) throw new AppError('PUBLICATION_URL_MISMATCH', 'Enter an HTTPS post URL on the selected platform. No login or publishing is performed.');
    if (Date.parse(body.publishedAt) > this.clock().getTime()) throw new AppError('FUTURE_PUBLICATION', 'Record a publication that has already happened. This is not a scheduling tool.');
    return approvalTransaction(this.store, () => {
      const project = this.store.project(projectId), prior = this.store.db.prepare('SELECT json FROM learning_publications WHERE evidence_class=? AND platform=? AND post_id=? AND active=1').get(project.evidenceClass, body.platform, body.postId);
      if (prior) throw new AppError('PUBLICATION_ALREADY_LINKED', 'This platform post is already linked. Unlink the incorrect mapping before creating a replacement; its history will be retained.', 409);
      const value: Publication = { ...body, publishedAt: iso(body.publishedAt), id: randomUUID(), projectId, evidenceClass: project.evidenceClass, actorKind: this.actor(projectId), assetId: file.assetId, durationUs: file.durationUs, planHash: exported.planHash, createdAt: this.timestamp(), active: true, unlinkedAt: null };
      this.store.db.prepare('INSERT INTO learning_publications VALUES(?,?,?,?,?,?,?)').run(value.id, projectId, value.evidenceClass, value.platform, value.postId, 1, JSON.stringify(value));
      this.store.audit('PUBLICATION_LINK_RECORDED', { publicationId: value.id, projectId, actorKind: value.actorKind, exportId: body.exportId, exportHash: body.exportHash }); return value;
    })();
  }
  unlink(projectId: string, id: string, input: unknown) {
    z.object({ action: z.literal('UNLINK_PUBLICATION') }).strict().parse(input);
    return approvalTransaction(this.store, () => { const value = this.publication(projectId, id); if (!value.active) return value; const result = { ...value, active: false, unlinkedAt: this.timestamp() }; this.store.db.prepare('UPDATE learning_publications SET active=0,json=? WHERE id=?').run(JSON.stringify(result), id); this.store.audit('PUBLICATION_UNLINKED', { projectId, publicationId: id }); return result; })();
  }
  template(projectId: string, publicationId: string, format: 'CSV' | 'JSON') { const value = this.publication(projectId, publicationId); if (!value.active) throw new AppError('PUBLICATION_UNLINKED', 'Choose an active publication mapping.', 409); return template(value, format); }
  private validateRow(projectId: string, row: ObservationInput) {
    const publication = this.publication(projectId, row.publicationId);
    if (publication.platformMediaChanged) throw new AppError('PLATFORM_MEDIA_CHANGED', 'The platform changed this video. Create and verify the exact changed export before assigning analytics to it.', 409);
    if (!publication.active) throw new AppError('PUBLICATION_UNLINKED', 'This observation refers to an unlinked publication. Its history is preserved, but it cannot receive new observations.', 409);
    if (row.platform !== publication.platform || row.postId !== publication.postId || row.exportId !== publication.exportId || row.exportHash !== publication.exportHash || row.versionId !== publication.versionId || Date.parse(row.publishedAt) !== Date.parse(publication.publishedAt)) throw new AppError('OBSERVATION_MAPPING_MISMATCH', 'The observation does not match its exact publication, export file and version.', 409);
    const start = Date.parse(row.windowStart), end = Date.parse(row.windowEnd), observed = Date.parse(row.observedAt);
    if (start < Date.parse(publication.publishedAt) || end <= start || end - start > 730 * 86400_000 || observed < end || observed > this.clock().getTime()) throw new AppError('INVALID_OBSERVATION_WINDOW', 'Use a positive observation window after publication, up to 730 days; the report time must follow the window and cannot be in the future.');
    if (row.retentionPoints.some(point => point.positionSeconds > publication.durationUs / 1e6)) throw new AppError('RETENTION_OUTSIDE_VIDEO', 'A retention point is outside the exact exported video duration.');
    return publication;
  }
  async import(projectId: string, input: unknown) {
    return this.ingest(projectId, input, 'LOCAL_IMPORT');
  }
  /** Trusted connector only; no client route accepts a provenance override. */
  async ingestYouTube(projectId: string, rows: ObservationInput[]) {
    if (rows.some(row => row.platform !== 'YOUTUBE')) throw new AppError('CONNECTOR_PLATFORM_MISMATCH', 'YouTube reports cannot create another platform’s observations.');
    return this.ingest(projectId, { format: 'JSON', content: JSON.stringify(rows) }, 'YOUTUBE_AUTHORIZED_API');
  }
  private async ingest(projectId: string, input: unknown, provenance: Observation['provenance']) {
    const body = importRequest.parse(input), rows = parseImport(body.format, body.content), verified = new Map<string, VerifiedExport>();
    for (const row of rows) {
      const publication = this.validateRow(projectId, row);
      if (!verified.has(publication.exportId)) verified.set(publication.exportId, await this.verifiedExport(projectId, publication.exportId));
      const exported = verified.get(publication.exportId)!;
      if (exported.manifestHash !== publication.manifestHash || exported.versionId !== publication.versionId || !exported.files.some(file => file.assetHash === publication.exportHash && file.assetId === publication.assetId && file.profileId === publication.profileId && file.durationUs === publication.durationUs)) throw new AppError('EXPORT_MAPPING_STALE', 'The approved exported file no longer matches this publication. Import is blocked.', 409);
    }
    return approvalTransaction(this.store, () => {
      const importId = randomUUID(), added: string[] = []; let duplicates = 0;
      for (const source of rows) {
        const publication = this.validateRow(projectId, source);
        const row = { ...source, publishedAt: iso(source.publishedAt), windowStart: iso(source.windowStart), windowEnd: iso(source.windowEnd), observedAt: iso(source.observedAt) };
        const definitionHash = stableHash({ platform: row.platform, metrics: row.definitions, retention: row.retentionDefinition });
        const observationKey = stableHash({ publicationId: row.publicationId, windowStart: row.windowStart, windowEnd: row.windowEnd, definitionHash });
        const rowHash = stableHash(row), prior = this.store.db.prepare('SELECT row_hash FROM learning_observations WHERE publication_id=? AND observation_key=? AND observed_at=?').get(row.publicationId, observationKey, row.observedAt);
        if (prior) { if (prior.row_hash !== rowHash) throw new AppError('OBSERVATION_CONFLICT', 'Two reports for the same publication, definitions, window and report time contain different values. Correct the source report instead of overwriting history.', 409); duplicates++; continue; }
        const value: Observation = { ...row, id: randomUUID(), projectId, evidenceClass: publication.evidenceClass, importedAt: this.timestamp(), importId, rowHash, definitionHash, observationKey, provenance };
        this.store.db.prepare('INSERT INTO learning_observations VALUES(?,?,?,?,?,?,?)').run(value.id, projectId, row.publicationId, observationKey, row.observedAt, rowHash, JSON.stringify(value)); added.push(value.id);
      }
      const result = { id: importId, projectId, createdAt: this.timestamp(), source: provenance, format: body.format, contentHash: stableHash(body.content), rowCount: rows.length, addedCount: added.length, duplicateCount: duplicates, observationIds: added, evidenceClass: this.store.project(projectId).evidenceClass };
      this.store.db.prepare('INSERT INTO learning_imports VALUES(?,?,?)').run(importId, projectId, JSON.stringify(result));
      if (added.length) this.generateHypotheses(projectId);
      this.store.audit('ANALYTICS_IMPORTED', { importId, projectId, addedCount: added.length, duplicateCount: duplicates, evidenceClass: result.evidenceClass }); return result;
    })();
  }
  preferences(projectId: string): Preference[] {
    const project = this.store.project(projectId);
    return this.store.db.prepare('SELECT json FROM learning_preferences ORDER BY rowid DESC').all().map(row => parse<Preference>(row)).filter(item => item.evidenceClass === project.evidenceClass && (item.projectId === projectId || item.scope.kind === 'CONTENT_TYPE'));
  }
  private preference(projectId: string, id: string) { const value = this.preferences(projectId).find(item => item.id === id && item.projectId === projectId); if (!value) throw new AppError('PREFERENCE_NOT_FOUND', 'Edit this preference from the project where it was recorded.', 404); return value; }
  history(projectId: string, id: string) { this.preference(projectId, id); return this.store.db.prepare('SELECT json FROM learning_preference_history WHERE id=? ORDER BY revision DESC').all(id).map(row => parse<Preference>(row)); }
  private inferenceCurrent(value: Preference) {
    if (value.origin !== 'INFERRED') return true;
    const publications = this.publications(value.projectId), current = inferenceObservations(this.observations(value.projectId)).filter(row => publications.some(item => item.id === row.publicationId && item.active) && this.clock().getTime() - Date.parse(row.observedAt) <= freshnessDays * 86400_000);
    return value.evidenceIds.length >= 3 && value.evidenceIds.every(id => current.some(row => row.id === id));
  }
  private expiry(expiresAt: string) { const delta = Date.parse(expiresAt) - this.clock().getTime(); if (delta <= 0 || delta > 366 * 86400_000) throw new AppError('INVALID_PREFERENCE_EXPIRY', 'Choose an expiry within the next year.'); }
  private writePreference(value: Preference) { this.store.db.prepare('INSERT INTO learning_preferences VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(value.id, value.projectId, JSON.stringify(value)); this.store.db.prepare('INSERT INTO learning_preference_history VALUES(?,?,?)').run(value.id, value.revision, JSON.stringify(value)); this.store.audit('PREFERENCE_ACTION_RECORDED', { preferenceId: value.id, projectId: value.projectId, revision: value.revision, actorKind: value.actorKind, action: value.action }); return value; }
  createPreference(projectId: string, input: unknown) {
    const body = preferenceInput.parse(input); this.expiry(body.expiresAt);
    return approvalTransaction(this.store, () => this.writePreference({ ...body, expiresAt: iso(body.expiresAt), id: randomUUID(), projectId, evidenceClass: this.store.project(projectId).evidenceClass, actorKind: this.actor(projectId), revision: 1, createdAt: this.timestamp(), updatedAt: this.timestamp(), origin: 'EXPLICIT', confidence: 'OWNER_STATED', state: 'ACTIVE', evidenceIds: [], hypothesisId: null, restoredFromRevision: null }))();
  }
  editPreference(projectId: string, id: string, input: unknown) {
    const body = preferenceEdit.parse(input); this.expiry(body.expiresAt);
    return approvalTransaction(this.store, () => { const value = this.preference(projectId, id); if (value.revision !== body.expectedRevision) throw new AppError('STALE_PREFERENCE', 'The preference changed. Refresh before editing.', 409); return this.writePreference({ ...value, choice: body.choice, scope: body.scope, note: body.note, expiresAt: iso(body.expiresAt), revision: value.revision + 1, updatedAt: this.timestamp(), action: body.action, restoredFromRevision: null }); })();
  }
  actOnPreference(projectId: string, id: string, input: unknown) {
    const body = preferenceAction.parse(input);
    return approvalTransaction(this.store, () => {
      const value = this.preference(projectId, id);
      if (value.revision !== body.expectedRevision) throw new AppError('STALE_PREFERENCE', 'The preference changed. Refresh before another action.', 409);
      let result = value;
      if (body.action === 'RESTORE_REVISION') { const prior = this.history(projectId, id).find(item => item.revision === body.targetRevision); if (!prior) throw new AppError('PREFERENCE_REVISION_NOT_FOUND', 'That preference revision does not exist.', 404); result = { ...prior, restoredFromRevision: prior.revision }; }
      else if (body.action === 'DISABLE') result = { ...value, state: 'DISABLED' };
      else {
        if (body.action === 'ADOPT_HYPOTHESIS' && (value.origin !== 'INFERRED' || !['SUGGESTED', 'DISABLED'].includes(value.state))) throw new AppError('HYPOTHESIS_NOT_PENDING', 'This hypothesis is not awaiting adoption.', 409);
        if (body.action === 'REACTIVATE' && (value.state !== 'DISABLED' || value.origin === 'INFERRED' && !this.history(projectId, id).some(item => item.action === 'ADOPT_HYPOTHESIS'))) throw new AppError('EXPLICIT_ADOPTION_REQUIRED', 'An inferred hypothesis needs its separate explicit adoption action.', 409);
        this.expiry(value.expiresAt); if (!this.inferenceCurrent(value)) throw new AppError('HYPOTHESIS_EVIDENCE_STALE', 'These observations are stale, superseded or unlinked. Review newer data before adopting this hypothesis.', 409); result = { ...value, state: 'ACTIVE' };
      }
      return this.writePreference({ ...result, revision: value.revision + 1, action: body.action, updatedAt: this.timestamp() });
    })();
  }
  private generateHypotheses(projectId: string) {
    const observations = this.observations(projectId), groups = comparableGroups(this.publications(projectId), observations, this.clock());
    for (const item of openingHypotheses(groups, observations, this.clock())) {
      if (this.store.db.prepare('SELECT id FROM learning_hypotheses WHERE dedupe_key=?').get(item.key)) continue;
      const hypothesisId = randomUUID(), preferenceId = randomUUID(), expiresAt = new Date(this.clock().getTime() + 30 * 86400_000).toISOString();
      const publication = this.publication(projectId, observations.find(row => row.id === item.evidenceIds[0])!.publicationId);
      const value: Hypothesis = { id: hypothesisId, projectId, evidenceClass: this.store.project(projectId).evidenceClass, kind: 'HYPOTHESIS', statement: item.statement, limitation: item.limitation, evidenceIds: item.evidenceIds, sampleSize: item.sampleSize, createdAt: this.timestamp(), expiresAt, confidence: 'LOW', preferenceId };
      this.store.db.prepare('INSERT INTO learning_hypotheses VALUES(?,?,?,?)').run(value.id, projectId, item.key, JSON.stringify(value));
      this.writePreference({ id: preferenceId, projectId, evidenceClass: value.evidenceClass, actorKind: this.actor(projectId), revision: 1, choice: { key: 'INTRO_LENGTH', value: 'SHORTER' }, scope: { kind: 'CONTENT_TYPE', platform: publication.platform, contentType: publication.contentType }, note: value.statement, expiresAt, createdAt: value.createdAt, updatedAt: value.createdAt, origin: 'INFERRED', confidence: 'LOW', state: 'SUGGESTED', evidenceIds: value.evidenceIds, hypothesisId, action: 'BATCH_HYPOTHESIS_RECORDED', restoredFromRevision: null });
    }
  }
  activePreferences(projectId: string, context: { platform: Platform; contentType: Publication['contentType'] }) {
    const specific = (value: Preference) => Number(value.scope.kind === 'PROJECT') * 4 + Number(value.scope.platform !== null) + Number(value.scope.contentType !== null);
    return this.preferences(projectId).filter(item => item.state === 'ACTIVE' && Date.parse(item.expiresAt) > this.clock().getTime() && this.inferenceCurrent(item) && (item.scope.platform === null || item.scope.platform === context.platform) && (item.scope.contentType === null || item.scope.contentType === context.contentType))
      .sort((a, b) => Number(b.origin === 'EXPLICIT') - Number(a.origin === 'EXPLICIT') || specific(b) - specific(a) || b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id))
      .filter((item, index, values) => values.findIndex(other => other.choice.key === item.choice.key) === index);
  }
  state(projectId: string) {
    const project = this.store.project(projectId), publications = this.publications(projectId), all = this.observations(projectId), observations = latestObservations(all).filter(row => publications.some(item => item.id === row.publicationId && item.active));
    const stale = (row: Observation) => this.clock().getTime() - Date.parse(row.observedAt) > freshnessDays * 86400_000;
    const hypotheses = this.store.db.prepare('SELECT json FROM learning_hypotheses WHERE project_id=? ORDER BY rowid DESC').all(projectId).map(row => parse<Hypothesis>(row));
    return { projectId, evidenceClass: project.evidenceClass, status: observations.length ? observations.every(stale) ? 'STALE_DATA' : new Set(observations.map(row => row.publicationId)).size < 3 ? 'SPARSE_DATA' : 'OBSERVATIONS_AVAILABLE' : 'NO_DATA',
      publications, observations: observations.map(row => ({ ...row, freshness: stale(row) ? 'STALE' : 'RECENT', ageDays: Math.max(0, (this.clock().getTime() - Date.parse(row.observedAt)) / 86400_000) })),
      totalStoredObservations: all.length, groups: comparableGroups(publications, all, this.clock()), freshnessDays,
      preferences: this.preferences(projectId).map(item => ({ ...item, effectiveState: Date.parse(item.expiresAt) <= this.clock().getTime() ? 'EXPIRED' : !this.inferenceCurrent(item) ? 'EVIDENCE_STALE' : item.state })), hypotheses: hypotheses.map(item => ({ ...item, current: Date.parse(item.expiresAt) > this.clock().getTime() && this.inferenceCurrent(this.preference(projectId, item.preferenceId)) })),
      youtube: { status: 'NOT_CONNECTED', adapterStatus: 'IMPLEMENTED', scheduledRefresh: false },
      safeguards: { protectedSettings: ['VOICE', 'BRAND', 'RIGHTS', 'BUDGETS', 'FACTS', 'APPROVALS'], automaticPreferenceChanges: false, automaticPublishing: false } };
  }
}
export type LearningState = ReturnType<LearningStore['state']>;
