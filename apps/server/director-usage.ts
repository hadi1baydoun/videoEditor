import {AsyncLocalStorage} from 'node:async_hooks';
import {randomUUID} from 'node:crypto';
import {Store, now} from '../../packages/core/store.js';
import type {NativeCompletion} from '../../packages/director/transport.js';

/**
 * Every Director call's real usage — the provider's own token counts and, when the provider reports
 * it, the charged amount — kept per project, per film and per stage, so the Spending page shows what planning costs.
 * A subscription route (a plan or a sign-in) reports tokens but no amount: it is listed as "subscription", never priced.
 * Prompts, answers and images are never stored here: only counts, the model and the step.
 */
export interface DirectorCall {id: string; projectId: string; at: string; tag: string; stage: string; provider: string; model: string | null; batchId: string | null; preflightId: string | null;
  inputTokens: number | null; outputTokens: number | null; cachedInputTokens: number | null; cacheWriteTokens: number | null; costUsd: number | null; images: number; seconds: number; ok: boolean}
function migrate(store: Store) {store.db.exec('CREATE TABLE IF NOT EXISTS director_calls(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,created_at TEXT NOT NULL,json TEXT NOT NULL)');}
/** Which film a Director call belongs to: set once where a film job (batch) or its setup (preflight) runs. */
export const directorScope = new AsyncLocalStorage<{batchId?: string | null; preflightId?: string | null}>();
/** The step a request tag belongs to, in the owner's words. */
export function stageOf(tag: string): string {
  const t = tag.toLowerCase();
  return t === 'chat' ? 'chat' : t.startsWith('analysis') || t.startsWith('clip') ? 'media reading' : t.startsWith('preflight') || t.startsWith('scratch-preflight') ? 'setup' : t.startsWith('review') ? 'review'
    : t.startsWith('studio') ? 'studio check' : /^(plan|variety|scratch-plan)/.test(t) ? 'plan' : t.startsWith('revise') || t.startsWith('patch') ? 'revise' : t.startsWith('rank') ? 'ranking' : /frame-check|footage-check/.test(t) ? 'AI shot checks' : 'other';
}
export function recordDirectorCall(store: Store, o: {projectId: string; tag: string; provider: string; model: string | null; usage: NativeCompletion['usage'] | null; images: number; startedAt: number; ok: boolean}) {
  try {
    migrate(store); const scope = directorScope.getStore() ?? {}, u = o.usage;
    const row: DirectorCall = {id: randomUUID(), projectId: o.projectId, at: now(), tag: o.tag.slice(0, 60), stage: stageOf(o.tag), provider: o.provider, model: o.model, batchId: scope.batchId ?? null, preflightId: scope.preflightId ?? null,
      inputTokens: u?.inputTokens ?? null, outputTokens: u?.outputTokens ?? null, cachedInputTokens: u?.cachedInputTokens ?? null, cacheWriteTokens: u?.cacheWriteTokens ?? null, costUsd: u?.costUsd ?? null, images: o.images, seconds: Math.round((Date.now() - o.startedAt) / 100) / 10, ok: o.ok};
    store.db.prepare('INSERT INTO director_calls VALUES(?,?,?,?)').run(row.id, row.projectId, row.at, JSON.stringify(row));
  } catch {/* usage logging never stops a film */}
}
export function directorCalls(store: Store, month: string): DirectorCall[] {
  migrate(store); return (store.db.prepare('SELECT json FROM director_calls WHERE created_at LIKE ? ORDER BY created_at').all(`${month}%`) as Array<{json: string}>).map(r => JSON.parse(r.json) as DirectorCall);
}
