import type {FastifyInstance} from 'fastify';
import {randomUUID} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import {AppError, type Job} from '../../packages/core/contracts.js';
import {Store, now} from '../../packages/core/store.js';
import {contained} from '../../packages/core/media.js';
import {resolveModel} from '../../packages/aigen/registry.js';
import {runLocal} from '../../packages/aigen/local.js';
import {addGeneratedClip, type Footage} from './photo-film-footage.js';
import {aiJobs, callContext, projectAi, round, usableModels} from './ai-models.js';
import {addMood, awaitCard, card, cardSpent, makeCard, paidStep, publicCard, reuseMood, saveCard, type AiNeed, type CostCard} from './ai-cost.js';

/**
 * One AI clip asked for in the chat ("generate a clip of ocean waves at dusk"). It goes through the same cost
 * router and cost card as a film: reused ($0) → free (this PC / free stock) → paid only after Approve in the chat. The
 * engines are reached through the model registry only; when a paid model is used, the short choices card (resolution and
 * length, each with its price) comes first — see ai-choices.ts.
 */
const Body = z.object({prompt: z.string().trim().min(8).max(600), seconds: z.number().min(1).max(10).default(3), aspect: z.enum(['16:9', '9:16', '1:1']).default('16:9'), resolution: z.string().max(20).nullable().default(null)}).strict();
export function registerAiClip(app: FastifyInstance, store: Store, changed: () => void) {
  app.post<{Params: {id: string}}>('/api/projects/:id/ai-clip', async req => {
    const projectId = z.string().uuid().parse(req.params.id), body = Body.parse(req.body); store.project(projectId);
    const need: AiNeed = {ref: 'C1', kind: 'VIDEO', label: body.prompt.slice(0, 90), prompt: body.prompt, seconds: body.seconds, hero: true, subject: body.prompt, mood: '', aspect: body.aspect};
    const local = (await usableModels(store)).some(u => u.model.role === 'VIDEO' && u.model.local);
    const c = await makeCard(store, {projectId, filmId: null, variant: 0, title: 'AI clip', needs: [need], tags: {brand: store.project(projectId).title ?? '', style: projectAi(store, projectId).preset ?? ''}, localVideo: local, resolution: body.resolution});
    // A single clip asked for in the chat has no draft step (the owner judges the one final take).
    for (const i of c.items) {i.steps = i.steps.filter(x => x.kind !== 'DRAFT'); i.usd = round(i.steps.reduce((a, x) => a + x.usd, 0)); i.detail = i.detail.replace(' · draft first', '');}
    c.totalUsd = round(c.items.reduce((a, i) => a + i.usd, 0)); if (c.totalUsd === 0 && c.status === 'PENDING') c.status = 'AUTO_FREE'; saveCard(store, c);
    const item = c.items[0];
    if (item.source === 'GRAPHIC') {saveCard(store, {...c, status: 'SUPERSEDED'}); return {route: 'NONE', jobId: null, card: null, reason: c.notes[0] ?? 'Nothing can make this clip yet: install the free video engine (Media → AI footage), connect a provider in Settings → AI, or add a free Pexels / Pixabay key.'};}
    const job = store.enqueue(projectId, 'AI_CLIP', {cardId: c.id}, `${projectId}:ai-clip:${c.id}`); changed();
    return {route: item.source, jobId: job.id, card: publicCard(store, c)};
  });
}
export async function executeAiClip(store: Store, job: Job, signal?: AbortSignal, onStage: (s: string) => void = () => {}) {
  let c: CostCard = card(store, String(job.payload.cardId));
  if (c.status === 'PENDING' || c.status === 'NEEDS_MORE') c = await awaitCard(store, c.id, signal, onStage);
  if (c.status === 'CANCELLED') {onStage('Cancelled at the cost card — nothing was paid'); return;}
  if (c.status === 'FREE_ONLY') {const free = await makeCard(store, {projectId: c.projectId, filmId: null, variant: 0, title: c.title, needs: c.needs, tags: c.tags, localVideo: c.localVideo, mode: 'FREE'}); saveCard(store, {...c, status: 'SUPERSEDED'}); c = free;}
  if (c.status === 'APPROVED') {c.status = 'RUNNING'; saveCard(store, c);}
  const item = c.items[0], need = c.needs[0], dir = join(store.root, 'staging'); await contained(store.root, dir); await mkdir(dir, {recursive: true});
  const dest = (ext: string) => join(dir, `ai-${randomUUID()}${ext}`);
  let clip: Footage | null = null;
  if (item.source === 'REUSED' && item.reuseId) {
    const {path, mood} = await reuseMood(store, item.reuseId, c.projectId);
    clip = await addGeneratedClip(store, c.projectId, path, `Reused · ${mood.subject}`.slice(0, 80), {tool: `Mood library (first made with ${mood.model})`, date: now().slice(0, 10), rights: 'Reused from your own earlier film — no new cost.'}, {prompt: mood.prompt, seed: 0, model: mood.model, engine: 'mood library', device: 'reused', tookSeconds: 0, costUsd: 0});
  } else if (item.source === 'LOCAL' && item.localModel) {
    const r = await resolveModel(item.localModel); if (!r) throw new AppError('AI_MODEL_UNKNOWN', 'The free engine on this PC is no longer installed.', 409);
    clip = await runLocal(item.localModel, r.model, {model: r.model.id, prompt: need.prompt, seconds: need.seconds, aspect: need.aspect, seed: null}, {projectId: c.projectId, signal, onStage, tags: c.tags}) as Footage;
  } else if (item.source === 'STOCK' && item.stockModel) {
    const r = await resolveModel(item.stockModel); if (!r) throw new AppError('AI_MODEL_UNKNOWN', 'The stock library is no longer connected.', 409);
    const ctx = await callContext(store, r.adapter.id, signal), q = {model: r.model.id, prompt: need.subject.split(/\s+/).slice(0, 6).join(' '), aspect: need.aspect, seconds: need.seconds}, sub = await r.adapter.submit(ctx, q);
    const res = sub.done ?? await r.adapter.poll(ctx, {providerJobId: sub.providerJobId, model: r.model.id, request: q}); if (res.state !== 'SUCCEEDED') throw new AppError('STOCK_NONE', `No free stock clip matched “${q.prompt}”.`, 404);
    const file = await r.adapter.download(ctx, {providerJobId: sub.providerJobId, model: r.model.id, request: q}, res, dest('.mp4'));
    clip = await addGeneratedClip(store, c.projectId, file.path, `Stock · ${q.prompt}`.slice(0, 80), {tool: `${r.adapter.provider}${res.credit ? ` · ${res.credit.author}` : ''}`, date: now().slice(0, 10), rights: `${res.credit?.licence ?? r.adapter.termsNote}${res.credit?.page ? ` · ${res.credit.page}` : ''}`}, {prompt: q.prompt, seed: 0, model: r.model.id, engine: r.adapter.provider, device: 'stock', tookSeconds: 0, costUsd: 0, providerJobId: sub.providerJobId, licence: res.credit?.licence ?? null});
  } else if (item.source === 'PAID') {
    let frame: string | undefined, got: Awaited<ReturnType<typeof paidStep>> | null = null;
    const base = {cardId: c.id, projectId: c.projectId, filmId: null, itemId: item.id, signal, onStage}, final = item.steps.find(s => s.kind === 'FINAL');
    for (const step of item.steps) {
      if (step.kind === 'FRAME') frame = (await paidStep(store, {...base, step, take: 0, request: {model: step.model, prompt: `${need.prompt}, first frame of a film shot`, aspect: need.aspect, resolution: step.resolution}, dest: dest('.png')})).path;
      else if (step.kind === 'FINAL') got = await paidStep(store, {...base, step, take: 0, request: {model: step.model, prompt: need.prompt, imagePath: frame, aspect: need.aspect, seconds: step.seconds, resolution: step.resolution}, dest: dest('.mp4')});
      else if (step.kind === 'UPSCALE' && got) {const r = await resolveModel(step.model), prev: Awaited<ReturnType<typeof paidStep>> = got; if (r) try {got = {...prev, path: await runLocal(step.model, r.model, {model: r.model.id}, {projectId: c.projectId, signal, onStage, inputPath: prev.path, targetHeight: parseInt(step.resolution ?? "1080", 10)}) as string};} catch (error) {if (signal?.aborted) throw error;}}
    }
    if (got && final) {
      const r = await resolveModel(final.model);
      clip = await addGeneratedClip(store, c.projectId, got.path, `${final.modelLabel.split(' (')[0]} · ${need.subject}`.slice(0, 80), {tool: final.modelLabel, date: now().slice(0, 10), rights: r?.adapter.termsNote ?? 'See the provider terms.'},
        {prompt: need.prompt, seed: got.seed ?? 0, model: final.model, engine: r?.adapter.provider ?? final.model, device: 'cloud', tookSeconds: 0, costUsd: round(got.costUsd), costActual: got.actual, providerJobId: got.providerJobId, resolution: final.resolution ?? null, seconds: final.seconds ?? null, licence: r?.adapter.termsNote ?? null});
    }
  }
  if (clip && item.source !== 'REUSED') addMood(store, {assetId: clip.assetId, projectId: c.projectId, tags: c.tags, subject: need.subject, mood: need.mood, prompt: need.prompt, model: clip.generated?.model ?? 'unknown', costUsd: clip.generated?.costUsd ?? 0, seconds: clip.seconds, aspect: need.aspect});
  const jobs = aiJobs(store, 'card_id=?', c.id).filter(j => j.state === 'SUCCEEDED'), done = card(store, c.id);
  done.status = 'DONE'; done.final = {usd: round(cardSpent(store, c.id)), actual: jobs.length > 0 && jobs.every(j => j.costUsd != null)}; saveCard(store, done);
  onStage(clip ? 'Complete · the clip is in Media → AI footage · 100 %' : 'Complete · 100 %');
}
