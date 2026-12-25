import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {AppError, type Job} from '../../packages/core/contracts.js';
import {Store, hashJson} from '../../packages/core/store.js';
import {ApprovalStore} from '../../packages/approvals/store.js';
import {assertVersionTrustCurrent} from '../../packages/core/trust.js';
import {DeliveryService} from '../../packages/delivery/service.js';
import {exportRequest, previewRequest} from '../../packages/delivery/contracts.js';
import {registerMetadata} from './metadata.js';

const uuid = z.string().uuid();
const previewJob = z.object({request: previewRequest, profileHashes: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)), contentApprovalId: uuid}).strict();
const exportJob=z.object({request:exportRequest,eligibilityHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export function registerDelivery(app: FastifyInstance, store: Store, changed: () => void) {
  registerMetadata(app,store,changed);
  const approvals = new ApprovalStore(store), service = new DeliveryService(store, approvals);
  app.get<{Params: {id: string}}>('/api/projects/:id/delivery', async req => {const id = uuid.parse(req.params.id); return {...service.state(id), attempts: service.attempts(id)};});
  app.get('/api/delivery/profiles', async () => ({profiles: service.profiles()}));
  app.post('/api/delivery/profiles', async req => {const profile = service.saveProfile(req.body); changed(); return profile;});
  app.post<{Params: {profileId: string}}>('/api/delivery/profiles/:profileId/checks', async req => {const profile = service.recordProfileCheck(z.string().regex(/^[a-z][a-z0-9_]{0,47}$/).parse(req.params.profileId), req.body); changed(); return profile;});
  app.post<{Params: {id: string}}>('/api/projects/:id/delivery/license', async req => {const record = service.release.recordLicense(uuid.parse(req.params.id), req.body); changed(); return record;});
  app.post<{Params: {id: string; licenseId: string}}>('/api/projects/:id/delivery/license/:licenseId/revoke', async req => {z.object({confirmed: z.literal(true)}).strict().parse(req.body); service.release.revoke(uuid.parse(req.params.id), uuid.parse(req.params.licenseId)); changed(); return {status: 'REVOKED'};});
  app.post<{Params: {id: string}}>('/api/projects/:id/delivery/release/eligibility', async req => service.release.eligibility(uuid.parse(req.params.id), req.body));
  app.post<{Params: {id: string}}>('/api/projects/:id/delivery/release/approve', async req => {const record = await service.release.approve(uuid.parse(req.params.id), req.body); changed(); return record;});
  app.post<{Params: {id: string}}>('/api/projects/:id/delivery/previews', async req => {
    const projectId = uuid.parse(req.params.id), body = previewRequest.parse(req.body);
    const content = approvals.require(projectId, body.versionId, 'CONTENT'); assertVersionTrustCurrent(store, projectId, body.versionId);
    if (new Set(body.profileIds).size !== body.profileIds.length) throw new AppError('DUPLICATE_PROFILE', 'Choose each profile once.');
    const profileHashes = Object.fromEntries(body.profileIds.map(id => {const p = service.profiles().find(p => p.id === id); if (!p) throw new AppError('UNKNOWN_PROFILE', 'A requested profile is unavailable.'); return [id, p.profileHash];}));
    const payload = previewJob.parse({request: body, profileHashes, contentApprovalId: content.id});
    const job = store.enqueue(projectId, 'DELIVERY_PREVIEW', payload, `${projectId}:delivery-preview:${hashJson(payload)}`);
    changed(); return {job};
  });
  app.post<{Params: {id: string}}>('/api/projects/:id/delivery/exports', async req => {
    const projectId = uuid.parse(req.params.id), body = exportRequest.parse(req.body);
    const approved = approvals.requireTechnical(projectId, body.versionId, body.subjects); assertVersionTrustCurrent(store, projectId, body.versionId);
    const release = await service.release.authorizePackage(projectId, body);
    const payload=exportJob.parse({request:body,eligibilityHash:release.eligibility.eligibilityHash});
    const job = store.enqueue(projectId, 'DELIVERY_EXPORT', payload, `${projectId}:delivery-export:${hashJson({body, contentApprovalId: approved.contentApproval.id, releaseHash: release.eligibility.eligibilityHash})}`);
    changed(); return {job};
  });
  app.get<{Params: {id: string; exportId: string}}>('/api/projects/:id/delivery/exports/:exportId', async req => service.resolveExport(uuid.parse(req.params.id), uuid.parse(req.params.exportId)));
}
/** Called only by the durable worker after it claims the matching job. */
export async function executeDeliveryJob(store: Store, job: Job, signal?: AbortSignal, onStage?: (stage: string) => void) {
  const claimed = store.job(job.id);
  if (claimed.projectId !== job.projectId || claimed.type !== job.type || claimed.status !== 'RUNNING' || hashJson(claimed.payload) !== hashJson(job.payload)) throw new AppError('DELIVERY_JOB_NOT_CLAIMED', 'The delivery worker requires its exact claimed durable request.', 409);
  const service = new DeliveryService(store);
  if (job.type === 'DELIVERY_PREVIEW') {
    const payload = previewJob.parse(job.payload), profiles = service.profiles();
    if (Object.keys(payload.profileHashes).length !== payload.request.profileIds.length || payload.request.profileIds.some(id => profiles.find(p => p.id === id)?.profileHash !== payload.profileHashes[id]) || service.approvals.require(job.projectId, payload.request.versionId, 'CONTENT').id !== payload.contentApprovalId) throw new AppError('STALE_DELIVERY_REQUEST', 'The reviewed content or house profile changed after this job was queued. Queue a new preview request.', 409);
    const result = await service.previewBatch(job.projectId, payload.request, signal, onStage);
    if (result.status !== 'PREVIEWS_READY') throw new AppError('DELIVERY_PARTIAL_FAILURE', 'One or more requested profiles failed. Successful previews are preserved; resuming retries failed profiles.');
    onStage?.('Derived previews ready for exact technical review'); return result;
  }
  if (job.type === 'DELIVERY_EXPORT') {const payload=exportJob.parse(job.payload);if((await service.release.authorizePackage(job.projectId,payload.request)).eligibility.eligibilityHash!==payload.eligibilityHash)throw new AppError('STALE_DELIVERY_REQUEST','Metadata, QA or package approvals changed after this export was queued. Review and queue a new request.',409);onStage?.('Checking reviewed files and assembling local package'); const result = await service.exportPackage(job.projectId, payload.request, signal); onStage?.(result.evidenceClass === 'TEST_FIXTURE' ? 'Verified local fixture package created' : 'Owner-approved local package created'); return result;}
  throw new AppError('UNKNOWN_JOB', 'Unsupported delivery job type.');
}
