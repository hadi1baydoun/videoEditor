import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError, compilePlan, rect } from '../../packages/core/contracts.js';
import { Store, now } from '../../packages/core/store.js';
import {outputFrameToSources} from '../../packages/timeline/compile.js';
import {getStoredVersionCompileContext,restoreVersionTrust} from '../../packages/core/trust.js';
import {registerComparison} from './comparison.js';

const id = z.string().uuid();
const feedback = z.object({
  versionId: id, versionHash: z.string().regex(/^[a-f0-9]{64}$/),
  timeUs: z.number().int().nonnegative(), message: z.string().trim().min(1).max(4000),
  region: rect.optional(),
}).strict();

export function registerReview(app: FastifyInstance, store: Store, changed: () => void) {
  registerComparison(app,store);
  store.db.transaction(() => {
    store.db.exec('CREATE TABLE IF NOT EXISTS review_comments(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), version_id TEXT NOT NULL REFERENCES versions(id), json TEXT NOT NULL)');
    store.db.prepare('INSERT OR IGNORE INTO schema_migrations VALUES(4,?)').run(now());
  })();

  app.get<{Params: {id: string}}>('/api/projects/:id/review-comments', async req => {
    const projectId = id.parse(req.params.id); store.project(projectId);
    return store.db.prepare('SELECT json FROM review_comments WHERE project_id=? ORDER BY rowid').all(projectId)
      .map(row => JSON.parse(String(row.json)));
  });

  app.post<{Params: {id: string}}>('/api/projects/:id/review-comments', async req => {
    const projectId = id.parse(req.params.id), project = store.project(projectId);
    const body = feedback.parse(req.body), version = store.version(projectId, body.versionId);
    if (version.hash !== body.versionHash) throw new AppError('STALE_VERSION', 'The feedback version changed. Reopen the intended version.', 409);
    if (!version.previewId) throw new AppError('PREVIEW_REQUIRED', 'Render this version before leaving timed feedback.', 409);
    const compiled = compilePlan(version.plan, store.sources(projectId),getStoredVersionCompileContext(store,projectId,version.id));
    if (body.timeUs >= compiled.durationUs) throw new AppError('INVALID_COMMENT_TIME', 'The comment is outside this preview.');
    const frame = Math.floor(body.timeUs / 1e6 * version.plan.fps);
    const references = outputFrameToSources(compiled.map,frame,version.plan.fps);
    if (!references.length) throw new AppError('SOURCE_MAP_MISSING', 'This preview point has no verified source mapping.', 409);
    const value = {
      schemaVersion: '1.0', id: randomUUID(), createdAt: now(), projectId,
      actorKind: project.evidenceClass === 'TEST_FIXTURE' ? 'TEST' : 'OWNER',
      ...body, profile: 'draft_720p', clock: 'MASTER_OUTPUT',
      regionSpace: body.region ? 'OUTPUT_NORMALIZED' : null,
      source: references.length===1?{assetId:references[0].assetId,timeUs:references[0].sourceTimeUs}:null,
      sources:references.map(reference=>({assetId:reference.assetId,timeUs:reference.sourceTimeUs,clipId:reference.clipId,kind:reference.kind})),
      mappingStatus:references.length===1?'SINGLE_SOURCE':'MULTIPLE_SOURCE_CONTRIBUTORS',
      state: 'RECORDED', revisionStatus: 'DIRECTOR_REQUIRED',
    };
    store.db.prepare('INSERT INTO review_comments VALUES(?,?,?,?)').run(value.id, projectId, version.id, JSON.stringify(value));
    store.audit('REVIEW_COMMENT_RECORDED', {commentId: value.id, projectId, versionId: version.id, actorKind: value.actorKind});
    changed(); return value;
  });

  app.post<{Params: {id: string; versionId: string}}>('/api/projects/:id/versions/:versionId/restore', async req => {
    const projectId = id.parse(req.params.id), versionId = id.parse(req.params.versionId);
    const body = z.object({expectedLatestVersionId: id}).strict().parse(req.body);
    return store.db.transaction(() => {
      const latest = store.versions(projectId)[0];
      if (latest?.id !== body.expectedLatestVersionId) throw new AppError('STALE_VERSION', 'A newer version exists. Refresh history before restoring.', 409);
      const source = store.version(projectId, versionId);
      const restored = store.addVersion(projectId, source.plan, {restoredFrom: source.id, parentVersionId: latest.id});
      restoreVersionTrust(store,projectId,source.id,restored.id);
      store.audit('VERSION_RESTORED', {projectId, fromVersionId: source.id, toVersionId: restored.id});
      changed(); return restored;
    })();
  });
}
