import { randomUUID } from 'node:crypto';
import { Store, hashJson, now } from '../core/store.js';
import { AppError, projectGoal } from '../core/contracts.js';
import { approvalTransaction } from '../approvals/store.js';
import { briefFields, saveRequest, reviewRequest, consentRequest, hostRequest, fetchRequest, ReviewedBriefContextSchema, type BriefFields, type BriefVersion, type BriefReview, type BriefConsent, type PublicReference, type ReferenceHost, type BriefState, type ReviewedBriefContext, type providers } from './contracts.js';
import { referenceHostname, referenceUrl, fetchPublicReference, extractReference } from './reference.js';
import type { PublicResponse } from '../music/network.js';

const parse = <T>(row: unknown): T => JSON.parse(String((row as { json: string }).json));
export interface BriefOptions { clock?: () => Date; testFetch?: (url: string) => Promise<PublicResponse> }
export class BriefStore {
  private fetching = new Set<string>();
  constructor(public store: Store, private options: BriefOptions = {}) {
    approvalTransaction(store, () => {
      store.db.exec(`CREATE TABLE IF NOT EXISTS brief_versions(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),request_id TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(project_id,request_id));
        CREATE TABLE IF NOT EXISTS brief_reviews(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),brief_id TEXT NOT NULL REFERENCES brief_versions(id),request_id TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(project_id,request_id));
        CREATE TABLE IF NOT EXISTS brief_consents(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),brief_id TEXT NOT NULL REFERENCES brief_versions(id),request_id TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(project_id,request_id));
        CREATE TABLE IF NOT EXISTS brief_references(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),request_id TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(project_id,request_id));
        CREATE TABLE IF NOT EXISTS brief_hosts(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),json TEXT NOT NULL);`);
      store.db.prepare('INSERT OR IGNORE INTO schema_migrations VALUES(20,?)').run(now());
    })();
  }
  private clock() { return this.options.clock?.() ?? new Date(); }
  private timestamp() { return this.clock().toISOString(); }
  private actor(projectId: string) { return this.store.project(projectId).evidenceClass === 'TEST_FIXTURE' ? 'TEST' as const : 'OWNER' as const; }
  private rows<T>(table: 'brief_versions' | 'brief_reviews' | 'brief_consents' | 'brief_references' | 'brief_hosts', projectId: string): T[] { this.store.project(projectId); return this.store.db.prepare(`SELECT json FROM ${table} WHERE project_id=? ORDER BY rowid DESC`).all(projectId).map(row => parse<T>(row)); }
  latest(projectId: string) { return this.rows<BriefVersion>('brief_versions',projectId)[0] ?? null; }
  private exact(projectId: string, briefId: string, hash: string) { const value = this.latest(projectId); if (!value || value.id !== briefId || value.hash !== hash || hashJson(briefFields.parse(valueFields(value))) !== value.hash) throw new AppError('BRIEF_STALE','The brief changed. Reopen its current text before reviewing or sharing it.',409); return value; }
  private idempotent<T extends { requestId: string; requestHash: string }>(values: T[], requestId: string, requestHash: string) { const prior = values.find(value => value.requestId === requestId); if (prior && prior.requestHash !== requestHash) throw new AppError('BRIEF_REQUEST_CONFLICT','This action ID was already used with different content.',409); return prior; }
  suggested(projectId: string): BriefFields {
    return { goal: projectGoal(this.store.project(projectId)), audience: 'General viewers', targetPlatforms: ['YOUTUBE'], contentType: 'OTHER', referenceIds: [], shotList: [
      { id: randomUUID(), purpose: 'Orient the viewer', whatToCapture: 'Capture a clear starting state and the task you intend to demonstrate. Edit or remove this suggestion to suit your story.', privacyNotes: 'Hide account identifiers and private windows before recording.', optional: true },
      { id: randomUUID(), purpose: 'Show the actual process', whatToCapture: 'Record the relevant actions at a readable scale, including the state before and after an important step.', privacyNotes: 'Avoid exposing credentials, personal messages or unrelated data.', optional: true },
      { id: randomUUID(), purpose: 'Keep the evidence and limitations', whatToCapture: 'Capture the actual result, its date and scope where relevant, including failures or uncertainty. Do not stage performance claims.', privacyNotes: 'Keep an unmodified local original; approve masking separately.', optional: true },
    ] };
  }
  state(projectId: string): BriefState { const history = this.rows<BriefVersion>('brief_versions',projectId); return { latest: history[0] ?? null, history, reviews: this.rows<BriefReview>('brief_reviews',projectId), consents: this.rows<BriefConsent>('brief_consents',projectId), references: this.rows<PublicReference>('brief_references',projectId), hosts: this.rows<ReferenceHost>('brief_hosts',projectId), suggested: this.suggested(projectId), suggestionKind: 'LOCAL_CAPTURE_CHECKLIST', actorKind: this.actor(projectId), nativeStatus: 'SEPARATE_CAPABILITY_GATE', statement: 'A local checklist is not a Director proposal or proof of current popularity. Reference text is untrusted evidence; a reference or fixed story order is never required.' }; }
  save(projectId: string, input: unknown) {
    const body = saveRequest.parse(input), requestHash = hashJson(body);
    return approvalTransaction(this.store, () => {
      const prior = this.idempotent(this.rows<BriefVersion>('brief_versions',projectId),body.requestId,requestHash); if (prior) return prior;
      const latest = this.latest(projectId); if ((latest?.id ?? null) !== body.expectedLatestBriefId) throw new AppError('BRIEF_STALE','Another brief revision was saved. Reload it before saving your edits.',409);
      const references = this.rows<PublicReference>('brief_references',projectId); if (body.brief.referenceIds.some(id => !references.some(item => item.id === id))) throw new AppError('REFERENCE_NOT_FOUND','A selected public reference is not in this project.',404);
      const value: BriefVersion = { ...body.brief, id: randomUUID(), projectId, revision: (latest?.revision ?? 0)+1, hash: hashJson(body.brief), previousId: latest?.id ?? null, requestId: body.requestId, requestHash, actorKind: this.actor(projectId), createdAt: this.timestamp(), origin: 'LOCAL_EDIT' };
      this.store.db.prepare('INSERT INTO brief_versions VALUES(?,?,?,?)').run(value.id,projectId,body.requestId,JSON.stringify(value)); this.store.audit('BRIEF_SAVED',{projectId,briefId:value.id,actorKind:value.actorKind}); return value;
    })();
  }
  review(projectId: string, input: unknown) {
    const body = reviewRequest.parse(input), requestHash = hashJson(body);
    return approvalTransaction(this.store, () => { const prior = this.idempotent(this.rows<BriefReview>('brief_reviews',projectId),body.requestId,requestHash); if (prior) return prior; this.exact(projectId,body.briefId,body.hash);
      const value: BriefReview = { ...body, id: randomUUID(), projectId, requestHash, actorKind: this.actor(projectId), createdAt: this.timestamp() };
      this.store.db.prepare('INSERT INTO brief_reviews VALUES(?,?,?,?,?)').run(value.id,projectId,body.briefId,body.requestId,JSON.stringify(value)); return value;
    })();
  }
  consent(projectId: string, input: unknown) {
    const body = consentRequest.parse(input), requestHash = hashJson(body);
    return approvalTransaction(this.store, () => {
      const records = this.rows<BriefConsent>('brief_consents',projectId), prior = this.idempotent(records,body.requestId,requestHash); if (prior) return prior;
      const brief = this.exact(projectId,body.briefId,body.hash);
      if (!this.rows<BriefReview>('brief_reviews',projectId).some(item => item.briefId === brief.id && item.hash === brief.hash)) throw new AppError('BRIEF_REVIEW_REQUIRED','Review this exact local brief before allowing provider access.',409);
      if (new Set(body.referenceIds).size !== body.referenceIds.length || body.referenceIds.some(id => !brief.referenceIds.includes(id))) throw new AppError('REFERENCE_SELECTION_INVALID','Only references saved in this exact reviewed brief may be shared.',409);
      const references = this.referenceEvidence(projectId,body.referenceIds), createdAt = this.timestamp();
      const value: BriefConsent = { ...body, id: randomUUID(), projectId, referenceIds: references.map(item => item.id), referenceHash: hashJson(references), requestHash, actorKind: this.actor(projectId), createdAt, expiresAt: new Date(this.clock().getTime()+7*86400_000).toISOString(), revokedAt: null };
      // A newer selection supersedes old selections; revocation must not reveal an older grant.
      for (const record of records.filter(item => item.provider === body.provider && !item.revokedAt)) this.store.db.prepare('UPDATE brief_consents SET json=? WHERE id=?').run(JSON.stringify({...record,revokedAt:createdAt}),record.id);
      this.store.db.prepare('INSERT INTO brief_consents VALUES(?,?,?,?,?)').run(value.id,projectId,value.briefId,value.requestId,JSON.stringify(value)); this.store.audit('BRIEF_TEXT_CONSENT',{projectId,briefId:brief.id,provider:body.provider,referenceCount:references.length,actorKind:value.actorKind,mediaSent:false}); return value;
    })();
  }
  revokeConsent(projectId: string, id: string) { return approvalTransaction(this.store,() => { const value = this.rows<BriefConsent>('brief_consents',projectId).find(item => item.id === id); if (!value) throw new AppError('CONSENT_NOT_FOUND','This brief permission is not in the project.',404); if (value.revokedAt) return value; const result = {...value,revokedAt:this.timestamp()}; this.store.db.prepare('UPDATE brief_consents SET json=? WHERE id=?').run(JSON.stringify(result),id); return result; })(); }
  allowHost(projectId: string, input: unknown) { const body = hostRequest.parse(input), hostname = referenceHostname(body.hostname); return approvalTransaction(this.store,() => { const prior = this.rows<ReferenceHost>('brief_hosts',projectId).find(item => item.hostname === hostname && !item.revokedAt); if (prior) return prior; const value: ReferenceHost = {id:randomUUID(),projectId,hostname,actorKind:this.actor(projectId),createdAt:this.timestamp(),revokedAt:null}; this.store.db.prepare('INSERT INTO brief_hosts VALUES(?,?,?)').run(value.id,projectId,JSON.stringify(value)); return value; })(); }
  revokeHost(projectId: string, id: string) { return approvalTransaction(this.store,() => { const value = this.rows<ReferenceHost>('brief_hosts',projectId).find(item => item.id === id); if (!value) throw new AppError('REFERENCE_HOST_NOT_FOUND','This host permission is not in the project.',404); const result = {...value,revokedAt:value.revokedAt??this.timestamp()}; this.store.db.prepare('UPDATE brief_hosts SET json=? WHERE id=?').run(JSON.stringify(result),id); return result; })(); }
  private allowedHost(projectId: string, hostname: string) { const value = this.rows<ReferenceHost>('brief_hosts',projectId).find(item => item.hostname === hostname && !item.revokedAt); if (!value) throw new AppError('REFERENCE_HOST_REVIEW_REQUIRED','Review and allow this exact public host before retrieving a reference.',409); return value; }
  async fetchReference(projectId: string, input: unknown) {
    const body = fetchRequest.parse(input), requestHash = hashJson(body), url = referenceUrl(body.url), project = this.store.project(projectId);
    const prior = this.idempotent(this.rows<PublicReference>('brief_references',projectId),body.requestId,requestHash); if (prior) return prior;
    const host = this.allowedHost(projectId,url.hostname);
    if (this.rows<PublicReference>('brief_references',projectId).length >= 40) throw new AppError('REFERENCE_LIMIT','This project has reached its 40-reference retrieval limit. Reuse an existing source; the brief itself accepts up to eight.',409);
    if (this.fetching.size >= 2 || this.fetching.has(projectId)) throw new AppError('REFERENCE_BUSY','A bounded public reference retrieval is already running. Wait for it before starting another.',409);
    if (this.options.testFetch && project.evidenceClass !== 'TEST_FIXTURE') throw new AppError('TEST_TRANSPORT_DENIED','The injected reference transport is limited to explicit TEST fixtures.',403);
    this.fetching.add(projectId);
    try {
      const text = this.options.testFetch ? extractReference(await this.options.testFetch(url.href)) : await fetchPublicReference(url.href,host.hostname);
      return approvalTransaction(this.store,() => {
        const repeat = this.idempotent(this.rows<PublicReference>('brief_references',projectId),body.requestId,requestHash); if (repeat) return repeat;
        if (this.allowedHost(projectId,url.hostname).id !== host.id) throw new AppError('REFERENCE_HOST_CHANGED','Reference host permission changed during retrieval; the response was discarded.',409);
        const value: PublicReference = { ...text, id:randomUUID(),projectId,requestId:body.requestId,requestHash,url:url.href,hostname:url.hostname,retrievedAt:this.timestamp(),status:'PUBLIC_TEXT_UNVERIFIED',evidenceClass:project.evidenceClass,publicationDateBasis:text.publishedAt?'SOURCE_METADATA_UNVERIFIED':'NOT_AVAILABLE' };
        this.store.db.prepare('INSERT INTO brief_references VALUES(?,?,?,?)').run(value.id,projectId,body.requestId,JSON.stringify(value)); return value;
      })();
    } finally { this.fetching.delete(projectId); }
  }
  private referenceEvidence(projectId: string, ids: string[]) { const values = this.rows<PublicReference>('brief_references',projectId); return ids.map(id => { const reference = values.find(item => item.id === id); if (!reference) throw new AppError('REFERENCE_NOT_FOUND','A shared reference is missing.',409); const {url,title,excerpt,retrievedAt,publishedAt,bodyHash,status} = reference; return {id,url,title,excerpt,retrievedAt,publishedAt,bodyHash,status}; }); }
  context(projectId: string, provider: string): ReviewedBriefContext | null {
    const latest = this.latest(projectId); if (!latest) return null;
    this.exact(projectId,latest.id,latest.hash);
    const consent = this.rows<BriefConsent>('brief_consents',projectId).find(item => item.provider === provider);
    if (!consent || consent.revokedAt || Date.parse(consent.expiresAt) <= this.clock().getTime() || consent.briefId !== latest.id || consent.hash !== latest.hash || !this.rows<BriefReview>('brief_reviews',projectId).some(item => item.briefId === latest.id && item.hash === latest.hash)) return null;
    const referenceEvidence = this.referenceEvidence(projectId,consent.referenceIds); if (hashJson(referenceEvidence) !== consent.referenceHash) throw new AppError('REFERENCE_CHANGED','The referenced text differs from the exact consented snapshot.',409);
    return ReviewedBriefContextSchema.parse({briefId:latest.id,hash:latest.hash,goal:latest.goal,audience:latest.audience,targetPlatforms:latest.targetPlatforms,contentType:latest.contentType,shotList:latest.shotList,referenceEvidence});
  }
}
function valueFields(value: BriefVersion): BriefFields { const {goal,audience,targetPlatforms,contentType,shotList,referenceIds}=value; return {goal,audience,targetPlatforms,contentType,shotList,referenceIds}; }
export function reviewedBriefContext(store: Store, projectId: string, provider: string): ReviewedBriefContext | null { return new BriefStore(store).context(projectId,provider); }
