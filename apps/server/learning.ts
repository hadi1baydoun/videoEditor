import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Store } from '../../packages/core/store.js';
import { DeliveryService } from '../../packages/delivery/service.js';
import { LearningStore, type LearningOptions } from '../../packages/learning/store.js';
import { YouTubeAnalytics, type YouTubeOptions } from '../../packages/learning/youtube.js';
import { AppError } from '../../packages/core/contracts.js';

const uuid = z.string().uuid();
/** Uses the existing controller's session, Origin and CSRF hooks. No network adapter. */
export function registerLearning(app: FastifyInstance, store: Store, changed: () => void, options: LearningOptions & { youtube?: Pick<YouTubeOptions, 'clientId' | 'clientSecret' | 'testTransport'> } = {}) {
  const delivery = new DeliveryService(store);
  const learning = new LearningStore(store, { resolveExport: (projectId, exportId) => delivery.resolveExport(projectId, exportId), ...options });
  const youtube = new YouTubeAnalytics({ clientId: process.env.AVF_YOUTUBE_CLIENT_ID, clientSecret: process.env.AVF_YOUTUBE_CLIENT_SECRET, ...options.youtube, clock: options.clock,
    publication: (projectId, id) => { const value = learning.publications(projectId).find(item => item.id === id); if (!value) throw new AppError('PUBLICATION_NOT_FOUND', 'The publication is not linked to this project.', 404); return value; },
    persist: async (projectId, rows) => { const result = await learning.ingestYouTube(projectId, rows); changed(); return result; } });
  app.addHook('onClose', async () => youtube.close());
  app.get<{ Params: { id: string } }>('/api/projects/:id/learning', async req => ({ ...learning.state(uuid.parse(req.params.id)), youtube: youtube.status() }));
  app.get('/api/learning/youtube', async () => youtube.status());
  app.post('/api/learning/youtube/connect', async req => youtube.beginConsent(req.body));
  app.post('/api/learning/youtube/disconnect', async req => { const result = await youtube.disconnect(req.body); changed(); return result; });
  app.post<{ Params: { id: string } }>('/api/projects/:id/learning/youtube/read', async req => youtube.read(uuid.parse(req.params.id), req.body));
  app.post<{ Params: { id: string } }>('/api/projects/:id/learning/youtube/schedule', async req => youtube.configureSchedule(uuid.parse(req.params.id), req.body));
  app.get<{ Params: { id: string; exportId: string } }>('/api/projects/:id/learning/exports/:exportId', async req => learning.verifiedExport(uuid.parse(req.params.id), uuid.parse(req.params.exportId)));
  app.post<{ Params: { id: string } }>('/api/projects/:id/publications', async req => { const result = await learning.link(uuid.parse(req.params.id), req.body); changed(); return result; });
  app.post<{ Params: { id: string; publicationId: string } }>('/api/projects/:id/publications/:publicationId/unlink', async req => { const result = learning.unlink(uuid.parse(req.params.id), uuid.parse(req.params.publicationId), req.body); changed(); return result; });
  app.get<{ Params: { id: string; publicationId: string }; Querystring: { format?: string } }>('/api/projects/:id/publications/:publicationId/import-template', async req => {
    const format = z.enum(['CSV', 'JSON']).parse(req.query.format ?? 'JSON'); return { format, content: learning.template(uuid.parse(req.params.id), uuid.parse(req.params.publicationId), format) };
  });
  app.post<{ Params: { id: string } }>('/api/projects/:id/analytics/import', async req => { const result = await learning.import(uuid.parse(req.params.id), req.body); changed(); return result; });
  app.post<{ Params: { id: string } }>('/api/projects/:id/preferences', async req => { const result = learning.createPreference(uuid.parse(req.params.id), req.body); changed(); return result; });
  app.get<{ Params: { id: string; preferenceId: string } }>('/api/projects/:id/preferences/:preferenceId/history', async req => learning.history(uuid.parse(req.params.id), uuid.parse(req.params.preferenceId)));
  app.post<{ Params: { id: string; preferenceId: string } }>('/api/projects/:id/preferences/:preferenceId/edit', async req => { const result = learning.editPreference(uuid.parse(req.params.id), uuid.parse(req.params.preferenceId), req.body); changed(); return result; });
  app.post<{ Params: { id: string; preferenceId: string } }>('/api/projects/:id/preferences/:preferenceId/action', async req => { const result = learning.actOnPreference(uuid.parse(req.params.id), uuid.parse(req.params.preferenceId), req.body); changed(); return result; });
  return { learning, youtube };
}
