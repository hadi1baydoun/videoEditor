import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {AppError} from '../../packages/core/contracts.js';
import {Store, now} from '../../packages/core/store.js';
import {adapter, adapters, defaultPrices, globalId, modelsOf, resolveModel, setDiscovered} from '../../packages/aigen/registry.js';
import {copyKey, hasKey, keyInfo, loadKey, removeKey, saveKey} from '../../packages/aigen/keys.js';
import {loadLocalSecret, setSecretFallback} from '../../packages/voice/tts/env.js';
import {presets} from '../../packages/aigen/presets.js';
import {directorCalls} from './director-usage.js';
import {ProviderError, keyCheckFrom, scrub} from '../../packages/aigen/http.js';
import type {AiAdapter, AiModel, AiRole, CallContext, KeyCheck, PriceRow} from '../../packages/aigen/types.js';

/**
 * Settings → AI: the owner's API keys (encrypted, packages/aigen/keys.ts), the default model per role,
 * the editable price table, the budget, the FREE · SMART · BEST mode per chat, and the spending ledger.
 * Money rule: nothing paid ever starts without an approved cost card (apps/server/ai-cost.ts); "Always ask before paying"
 * cannot be turned off for any amount above $0, so there is no setting for it.
 */
export type Mode = 'FREE' | 'SMART' | 'BEST';
export const ROLES: AiRole[] = ['VIDEO', 'IMAGE', 'AVATAR', 'VOICE', 'UPSCALE', 'STOCK'];
interface Settings {
  defaults: Partial<Record<AiRole, string | null>>;
  budget: {monthlyUsd: number; perFilmUsd: number};
  /** The owner's price edits: adapter → rows (they win over config/ai-prices). */
  prices: Record<string, PriceRow[]>;
  /** Last key check per adapter. */
  status: Record<string, {state: KeyCheck['state']; detail: string | null; checkedAt: string}>;
  /** The owner's own (or the provider's stock) presenter avatar and voice ids. */
  presenter: {avatarId: string | null; voiceId: string | null; /** The owner's own face photo for the free local presenter (SadTalker, talking-head.ts). */ photoAssetId: string | null};
  /** Models a provider's API reported for the owner's account (read with the key check). */
  discovered: Record<string, AiModel[]>;
}
const DEFAULTS: Settings = {defaults: {}, discovered: {}, budget: {monthlyUsd: 20, perFilmUsd: 3}, prices: {}, status: {}, presenter: {avatarId: null, voiceId: null, photoAssetId: null}};
export function migrateAi(store: Store) {
  store.db.exec(`CREATE TABLE IF NOT EXISTS ai_state(key TEXT PRIMARY KEY,json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ai_project(project_id TEXT PRIMARY KEY,json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ai_jobs(id TEXT PRIMARY KEY,idem TEXT NOT NULL UNIQUE,project_id TEXT NOT NULL,film_id TEXT,card_id TEXT,created_at TEXT NOT NULL,json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ai_cards(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,film_id TEXT,created_at TEXT NOT NULL,json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ai_moods(id TEXT PRIMARY KEY,created_at TEXT NOT NULL,json TEXT NOT NULL);`);
}
export function aiSettings(store: Store): Settings {
  migrateAi(store); const row = store.db.prepare("SELECT json FROM ai_state WHERE key='settings'").get() as {json: string} | undefined;
  const kept = row ? JSON.parse(row.json) as Partial<Settings> : {};
  return {...DEFAULTS, ...kept, defaults: {...DEFAULTS.defaults, ...kept.defaults}, budget: {...DEFAULTS.budget, ...kept.budget}, presenter: {...DEFAULTS.presenter, ...kept.presenter}};
}
export const saveAiSettings = (store: Store, s: Settings) => saveSettings(store, s);
const saveSettings = (store: Store, s: Settings) => {migrateAi(store); store.db.prepare("INSERT INTO ai_state VALUES('settings',?) ON CONFLICT(key) DO UPDATE SET json=excluded.json").run(JSON.stringify(s));};
/** Per project (chat): the mode, the look preset, the owner's exact model per role, and the last chosen resolution. */
export interface ProjectAi {mode: Mode; preset: string | null; models: Partial<Record<AiRole, string | null>>; resolution: string | null}
export function projectAi(store: Store, projectId: string): ProjectAi {
  migrateAi(store); const row = store.db.prepare('SELECT json FROM ai_project WHERE project_id=?').get(projectId) as {json: string} | undefined;
  return {mode: 'FREE', preset: null, models: {}, resolution: null, ...(row ? JSON.parse(row.json) : {})};
}
export const saveProjectAi = (store: Store, projectId: string, v: ProjectAi) => {migrateAi(store); store.db.prepare('INSERT INTO ai_project VALUES(?,?) ON CONFLICT(project_id) DO UPDATE SET json=excluded.json').run(projectId, JSON.stringify(v));};

// ── Prices ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export function priceRows(store: Store): Record<string, PriceRow[]> {
  const base = defaultPrices(), edits = aiSettings(store).prices, out: Record<string, PriceRow[]> = {};
  for (const id of new Set([...Object.keys(base), ...Object.keys(edits)])) {
    const rows = [...(base[id] ?? [])];
    for (const e of edits[id] ?? []) {const i = rows.findIndex(r => r.model === e.model && r.resolution === e.resolution); if (i >= 0) rows[i] = e; else rows.push(e);}
    out[id] = rows;
  }
  return out;
}
/** The row for one model at one resolution ('*' rows match any). */
export function priceOf(rows: Record<string, PriceRow[]>, adapterId: string, modelId: string, resolution?: string | null): PriceRow | null {
  const pick = (list: PriceRow[]) => list.find(r => resolution && r.resolution === resolution) ?? list.find(r => r.resolution === '*') ?? list[0] ?? null;
  return pick((rows[adapterId] ?? []).filter(r => r.model === modelId)) ?? siblingPrice(rows[adapterId] ?? [], modelId, resolution, pick);
}
/**
 * A model with no price of
 * its own borrows the price of its closest priced sibling of the same family (the same id without its tier word, then the
 * same name stem) — the HIGHER sibling price when several fit, so the estimate never under-states the cost. It is marked
 * "estimate" on every card; the owner can type the real price in Settings or on the choices card.
 */
const TIER = /[-_.]?(mini|lite|fast|turbo|flash|nano|small|std|standard|pro|plus|max|ultra|preview)$/i;
function siblingPrice(list: PriceRow[], modelId: string, resolution: string | null | undefined, pick: (l: PriceRow[]) => PriceRow | null): PriceRow | null {
  const stems = [modelId.replace(TIER, ''), modelId.replace(TIER, '').replace(/[-_.]?v?\d+(\.\d+)*$/i, '')].filter((x, i, a) => x && x.length >= 4 && a.indexOf(x) === i);
  for (const stem of stems) {
    const fam = list.filter(r => r.model !== modelId && !r.estimate && (r.model === stem || r.model.replace(TIER, '') === stem || r.model.startsWith(`${stem}-`) || r.model.startsWith(`${stem}.`)));
    const byModel = new Map<string, PriceRow | null>(); for (const r of fam) if (!byModel.has(r.model)) byModel.set(r.model, pick(fam.filter(x => x.model === r.model)));
    const best = [...byModel.values()].filter((r): r is PriceRow => !!r && r.unit !== 'FREE').sort((a, b) => b.usd - a.usd)[0];
    if (best) return {...best, model: modelId, estimate: best.model, source: `Estimate from ${best.model} (the provider lists no price for this model)`};
  }
  return null;
}
/** The price of one piece of work in USD (null when the model has no price row: it cannot be offered as paid). */
export function costOf(row: PriceRow | null, o: {seconds?: number; images?: number; chars?: number}): number | null {
  if (!row) return null;
  switch (row.unit) {
    case 'FREE': return 0;
    case 'PER_SECOND': return row.usd * (o.seconds ?? 0);
    case 'PER_MINUTE': return row.usd * (o.seconds ?? 0) / 60;
    case 'PER_IMAGE': return row.usd * (o.images ?? 1);
    case 'PER_1K_CHARS': return row.usd * (o.chars ?? 0) / 1000;
    case 'PER_REQUEST': return row.usd;
  }
}
/** A price row learned from a real charge ("measured"); the provider's list never overwrites it. */
export const MEASURED = 'Measured from a real charge';
/**
 * After a real charge the provider reported, that model's price becomes the
 * measured one — per second for a timed clip, per image / request otherwise — one row for every size.
 */
export function recordMeasuredPrice(store: Store, adapterId: string, modelId: string, o: {usd: number; seconds?: number | null}) {
  if (!(o.usd > 0)) return null;
  const s = aiSettings(store), rows = priceRows(store), was = priceOf(rows, adapterId, modelId), unit = was?.unit && was.unit !== 'FREE' ? was.unit : o.seconds ? 'PER_SECOND' : 'PER_REQUEST';
  const per = unit === 'PER_SECOND' ? (o.seconds ? o.usd / o.seconds : null) : unit === 'PER_MINUTE' ? (o.seconds ? o.usd * 60 / o.seconds : null) : unit === 'PER_IMAGE' || unit === 'PER_REQUEST' ? o.usd : null;
  if (per == null) return null;
  const usd = Math.round(per * 10_000) / 10_000;
  s.prices[adapterId] = [...(s.prices[adapterId] ?? []).filter(r => r.model !== modelId), {model: modelId, resolution: '*', unit, usd, source: `${MEASURED} (${now().slice(0, 10)})`, updated: now().slice(0, 10)}];
  saveSettings(store, s); store.audit('AI_PRICE_MEASURED', {adapter: adapterId, model: modelId, unit, usd, was: was?.usd ?? null});
  return {usd, unit, was: was?.usd ?? null};
}
export const stale = (row: PriceRow | null) => !!row && row.unit !== 'FREE' && (!!row.estimate || Date.now() - Date.parse(row.updated) > 30 * 86_400_000);

// ── Connection state ──────────────────────────────────────────────────────────────────────────────────────────────
/** Whether a model can be used now: local engines when installed, a paid provider when its key is saved and checked. */
export async function usableModels(store: Store): Promise<Array<{adapter: AiAdapter; model: AiModel; id: string}>> {
  const s = aiSettings(store), saved = await keyInfo(store.root), out: Array<{adapter: AiAdapter; model: AiModel; id: string}> = [];
  for (const a of await adapters()) for (const m of modelsOf(a)) {
    if (m.available === false || m.role === 'DIRECTOR') continue;
    if (await connected(a, m, s, saved)) out.push({adapter: a, model: m, id: globalId(a, m)});
  }
  return out;
}
/** Read from the registry data only: keyless adapters say themselves whether they can run; key adapters need a checked key. */
async function connected(a: AiAdapter, m: AiModel, s: Settings, saved: Record<string, unknown>): Promise<boolean> {
  if (a.key.kind === 'NONE') return a.ready ? !!(await a.ready(m)) : true;
  return !!saved[keyIdOf(a)] && s.status[keyIdOf(a)]?.state === 'CONNECTED';
}
/** The call context for a server-side provider call; the key is decrypted here and goes nowhere else. */
export async function callContext(store: Store, adapterId: string, signal?: AbortSignal): Promise<CallContext> {
  const a = await adapter(adapterId);
  if (a?.key.kind === 'NONE') return {key: null, signal, http: httpFor(signal)};
  const k = await loadKey(store.root, a ? keyIdOf(a) : adapterId);
  if (!k) throw new AppError('AI_KEY_MISSING', `${a?.provider ?? adapterId} is not connected. Connect it in Settings → AI, or use a free alternative.`, 409);
  return {key: k.key, secret: k.secret, signal, http: httpFor(signal)};
}
const httpFor = (signal?: AbortSignal) => (url: string, init: RequestInit & {timeoutMs?: number} = {}) => {
  const {timeoutMs, ...rest} = init, t = AbortSignal.timeout(timeoutMs ?? 60_000);
  return fetch(url, {...rest, signal: signal ? AbortSignal.any([signal, t]) : t});
};

// ── Spending ──────────────────────────────────────────────────────────────────────────────────────────────────────
export interface AiJobRow {id: string; idem: string; projectId: string; filmId: string | null; cardId: string | null; createdAt: string; adapter: string; model: string; label: string;
  state: 'SUBMITTING' | 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED'; providerJobId: string | null; estimateUsd: number; costUsd: number | null; actual: boolean; attempts: number;
  /** True when the provider stated it did not charge for the failure. */ notCharged: boolean; error: string | null; updatedAt: string}
export function aiJobs(store: Store, where = '1=1', ...args: Array<string | number | null>): AiJobRow[] {migrateAi(store); return (store.db.prepare(`SELECT json FROM ai_jobs WHERE ${where} ORDER BY created_at`).all(...args) as Array<{json: string}>).map(r => JSON.parse(r.json));}
/** What a job counts as spent: the provider's amount when known, else the estimate — a failed job the provider did not charge counts $0. */
export const spentOf = (j: AiJobRow) => j.state === 'FAILED' && j.notCharged ? 0 : j.state === 'SUBMITTING' ? 0 : j.costUsd ?? j.estimateUsd;
export function monthSpent(store: Store, at = new Date()) {const month = at.toISOString().slice(0, 7); return aiJobs(store, 'created_at LIKE ?', `${month}%`).reduce((s, j) => s + spentOf(j), 0);}
async function spending(store: Store) {
  const names = new Map((await adapters()).map(a => [a.id, a.company?.name ?? a.provider]));
  const month = new Date().toISOString().slice(0, 7), jobs = aiJobs(store, 'created_at LIKE ?', `${month}%`), s = aiSettings(store);
  const films = new Map<string, {projectId: string; filmId: string | null; usd: number; actual: boolean; title: string}>();
  for (const j of jobs) {const k = j.filmId ?? `clip:${j.projectId}`, f = films.get(k) ?? {projectId: j.projectId, filmId: j.filmId, usd: 0, actual: true, title: titleOf(store, j.projectId)}; f.usd += spentOf(j); f.actual &&= j.costUsd != null; films.set(k, f);}
  const providers = new Map<string, number>(); for (const j of jobs) providers.set(j.adapter, (providers.get(j.adapter) ?? 0) + spentOf(j));
  migrateAi(store); const moods = (store.db.prepare('SELECT json FROM ai_moods').all() as Array<{json: string}>).map(r => JSON.parse(r.json) as {reuses?: Array<{at: string; savedUsd: number}>});
  const saved = moods.flatMap(m => m.reuses ?? []).filter(r => r.at.startsWith(month)).reduce((a, r) => a + r.savedUsd, 0);
  return {month, totalUsd: round(jobs.reduce((a, j) => a + spentOf(j), 0)), budgetUsd: s.budget.monthlyUsd, perFilmUsd: s.budget.perFilmUsd, films: [...films.values()].map(f => ({...f, usd: round(f.usd)})),
    providers: [...providers].map(([id, usd]) => ({id: names.get(id) ?? id, usd: round(usd)})), reusedSavingsUsd: round(saved), director: directorSpending(store, month), jobs: jobs.map(j => ({at: j.createdAt, project: titleOf(store, j.projectId), filmId: j.filmId, provider: names.get(j.adapter) ?? j.adapter, model: j.label, state: j.state, usd: round(spentOf(j)), actual: j.costUsd != null}))};
}
/**
 * What the Director's planning cost this month — the provider's own tokens and amounts — per stage and per film
 * (a film's setup counts with it). Calls on a subscription route report tokens without an amount ("subscription").
 */
function directorSpending(store: Store, month: string) {
  const calls = directorCalls(store, month), filmsOf = new Map<string, {title: string; batchId: string}>();
  try {for (const r of store.db.prepare('SELECT project_id, json FROM photo_films').all() as Array<{project_id: string; json: string}>) {const f = JSON.parse(r.json) as {id: string; batchId?: string; preflightId?: string; concept?: string}; const b = f.batchId ?? f.id, t = `${titleOf(store, r.project_id)}${f.concept ? ` · ${f.concept}` : ''}`; filmsOf.set(b, {title: t, batchId: b}); if (f.preflightId && !filmsOf.has(`pre:${f.preflightId}`)) filmsOf.set(`pre:${f.preflightId}`, {title: t, batchId: b});}} catch {/* no films yet */}
  const sum = (list: typeof calls) => ({calls: list.length, inputTokens: list.reduce((n, c) => n + (c.inputTokens ?? 0), 0), cachedInputTokens: list.reduce((n, c) => n + (c.cachedInputTokens ?? 0), 0), outputTokens: list.reduce((n, c) => n + (c.outputTokens ?? 0), 0),
    usd: round(list.reduce((n, c) => n + (c.costUsd ?? 0), 0)), subscription: list.filter(c => c.costUsd == null).length, failed: list.filter(c => !c.ok).length});
  const group = <K extends string>(key: (c: (typeof calls)[number]) => K) => {const m = new Map<K, typeof calls>(); for (const c of calls) {const k = key(c); m.set(k, [...(m.get(k) ?? []), c]);} return m;};
  const filmKey = (c: (typeof calls)[number]) => c.batchId ? filmsOf.get(c.batchId)?.batchId ?? c.batchId : c.preflightId ? filmsOf.get(`pre:${c.preflightId}`)?.batchId ?? `pre:${c.preflightId}` : `chat:${c.projectId}`;
  const byFilm = [...group(filmKey)].map(([k, list]) => ({title: filmsOf.get(k)?.title ?? (k.startsWith('chat:') ? `${titleOf(store, k.slice(5))} · chat` : `${titleOf(store, list[0].projectId)} · film setup`), ...sum(list),
    stages: [...group(c => c.stage)].filter(([, l]) => l.some(c => filmKey(c) === k)).map(([stage, l]) => ({stage, ...sum(l.filter(c => filmKey(c) === k))}))}));
  return {...sum(calls), byStage: [...group(c => c.stage)].map(([stage, list]) => ({stage, ...sum(list)})), byFilm};
}
const titleOf = (store: Store, projectId: string) => {try {return store.project(projectId).title ?? projectId;} catch {return projectId;}};
export const round = (n: number) => Math.round(n * 100) / 100;

// ── Routes ────────────────────────────────────────────────────────────────────────────────────────────────────────
async function view(store: Store) {
  const s = aiSettings(store), saved = await keyInfo(store.root), rows = priceRows(store), list = await adapters(), usable = await usableModels(store);
  const statusOf = async (a: AiAdapter) => {
    if (a.managedBy) return {state: 'CONNECTED', detail: `Connected through ${a.managedBy}`, checkedAt: null};
    if (a.key.kind !== 'NONE') return s.status[keyIdOf(a)] ?? null;
    const ok = await Promise.all(modelsOf(a).map(m => m.available !== false && (a.ready ? a.ready(m) : true)));
    return ok.some(Boolean) ? {state: 'CONNECTED', detail: 'Runs on this PC', checkedAt: null} : {state: 'UNAVAILABLE', detail: modelsOf(a).find(m => m.reason)?.reason ?? 'Not installed on this PC yet', checkedAt: null};
  };
  return {
    providers: await Promise.all(list.map(async a => ({id: a.id, provider: a.provider, roles: a.roles, links: a.links, termsNote: a.termsNote, key: a.key, free: !!a.free, managedBy: a.managedBy ?? null,
      saved: saved[keyIdOf(a)] ? {last4: saved[keyIdOf(a)].last4, savedAt: saved[keyIdOf(a)].savedAt} : null, status: await statusOf(a),
      models: modelsOf(a).map(m => ({id: globalId(a, m), label: m.label, role: m.role, quality: m.quality, available: m.available !== false, reason: m.reason ?? null, seconds: m.seconds ?? null, maxSeconds: m.maxSeconds ?? null, resolutions: m.resolutions ?? null, local: !!m.local, draft: !!m.draftOf,
        discovered: !a.models.some(x => x.id === m.id), prices: (rows[a.id] ?? []).filter(r => r.model === m.id).map(r => ({...r, stale: stale(r)}))}))}))),
    usable: usable.map(u => ({id: u.id, role: u.model.role, label: `${u.model.label} · ${u.adapter.provider}`, short: u.model.label, quality: u.model.quality, free: !!u.model.local || !!u.adapter.free, price: priceText(rows, u.adapter.id, u.model), resolutions: u.model.resolutions ?? null, draft: !!u.model.draftOf})),
    defaults: s.defaults, budget: s.budget, presenter: s.presenter, spentThisMonthUsd: round(monthSpent(store)), presets: presets().map(p => ({id: p.id, label: p.label, idea: p.idea, family: p.family})),
  };
}
/** "$0.07 / s", "$0.04 / image", "free" — the cheapest row of a model, for the pickers. */
export function priceText(rows: Record<string, PriceRow[]>, adapterId: string, m: AiModel): string {
  const list = (rows[adapterId] ?? []).filter(r => r.model === m.id); if (m.local || list.every(r => r.unit === 'FREE') && list.length) return 'free';
  // A model priced only by its sibling shows that estimate (the owner can type the real price in its row).
  const est = !list.length ? priceOf(rows, adapterId, m.id) : null;
  if (est) return `≈ $${est.usd < 0.1 ? est.usd.toFixed(3).replace(/0$/, '') : est.usd.toFixed(2)} ${({PER_SECOND: '/ s', PER_IMAGE: '/ image', PER_MINUTE: '/ min', PER_1K_CHARS: '/ 1k chars', PER_REQUEST: '/ request', FREE: ''} as const)[est.unit]} (estimate)`.trim();
  const r = [...list].sort((a, b) => a.usd - b.usd)[0]; if (!r) return 'no price yet';
  const unit = {PER_SECOND: '/ s', PER_IMAGE: '/ image', PER_MINUTE: '/ min', PER_1K_CHARS: '/ 1k chars', PER_REQUEST: '/ request', FREE: ''}[r.unit];
  return `${list.length > 1 ? 'from ' : ''}$${r.usd < 0.1 ? r.usd.toFixed(3).replace(/0$/, '') : r.usd.toFixed(2)} ${unit}`.trim();
}
export function registerAiModels(app: FastifyInstance, store: Store, changed: () => void) {
  for (const [id, models] of Object.entries(aiSettings(store).discovered)) setDiscovered(id, models);
  void bridgeKeys(store).then(changed).catch(() => {});
  refreshLists(store, changed);
  const aid = z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/), uuid = z.string().uuid();
  app.get('/api/ai-models', async () => view(store));
  /** The pickers next to the chat's Director selector: connected models per role with their price, and this chat's choices. */
  app.get<{Params: {id: string}}>('/api/projects/:id/ai-pickers', async req => {
    const projectId = uuid.parse(req.params.id); store.project(projectId); const v = await view(store), pa = projectAi(store, projectId);
    return {...pa, usable: v.usable, defaults: v.defaults, presets: v.presets};
  });
  /** Saves (encrypts) a key, then checks it once with a free metadata call. The key is never returned. */
  app.post<{Params: {id: string}}>('/api/ai-models/:id/key', async req => {
    const id = aid.parse(req.params.id), a = await adapter(id); if (!a || a.key.kind === 'NONE') throw new AppError('AI_PROVIDER_UNKNOWN', 'That provider has no key to save.', 404);
    const body = z.object({key: z.string().max(4000), secret: z.string().max(4000).optional()}).strict().parse(req.body);
    const clean = (k: string) => k.trim().replace(/^["']|["']$/g, ''), key = clean(body.key), secret = body.secret ? clean(body.secret) : null;
    if (key.length < 8 || /\s/.test(key)) throw new AppError('AI_KEY_INVALID', 'That does not look like a complete key. Copy the whole key again and paste it.', 400);
    if (a.key.kind === 'KEY_PAIR' && (!secret || secret.length < 8)) throw new AppError('AI_KEY_INVALID', `${a.provider} needs both parts: ${a.key.labels.join(' and ')}.`, 400);
    if (a.key.pattern && !new RegExp(a.key.pattern).test(key)) throw new AppError('AI_KEY_WRONG_KIND', `This does not look like ${a.key.kind === "API_KEY" && a.key.label ? a.key.label : `a ${a.provider} key`}${/\^/.test(a.key.pattern) ? ` (it starts with ${a.key.pattern.replace(/^\^/, '').replace(/\\/g, '')})` : ''}. Copy the key itself, not an ID or a name.`, 400);
    const wrong = wrongKind(key); if (wrong) throw new AppError('AI_KEY_WRONG_KIND', wrong, 400);
    await saveKey(store.root, keyIdOf(a), key, secret); store.audit('AI_KEY_SAVED', {adapter: id});
    const status = await check(store, a); changed(); return {status, ...(await view(store))};
  });
  app.post<{Params: {id: string}}>('/api/ai-models/:id/check', async req => {const a = await adapter(aid.parse(req.params.id)); if (!a) throw new AppError('AI_PROVIDER_UNKNOWN', 'Unknown provider.', 404); const status = await check(store, a); changed(); return {status, ...(await view(store))};});
  app.post<{Params: {id: string}}>('/api/ai-models/:id/remove', async req => {
    const id = aid.parse(req.params.id), a = await adapter(id), kid = a ? keyIdOf(a) : id; await removeKey(store.root, kid); const s = aiSettings(store); delete s.status[kid];
    for (const r of ROLES) if (s.defaults[r]?.startsWith(`${id}/`)) s.defaults[r] = null; saveSettings(store, s); store.audit('AI_KEY_REMOVED', {adapter: id}); changed(); return view(store);
  });
  app.post('/api/ai-models/defaults', async req => {
    const body = z.object({role: z.enum(ROLES as [AiRole, ...AiRole[]]), model: z.string().max(120).nullable()}).strict().parse(req.body), s = aiSettings(store);
    if (body.model && !(await usableModels(store)).some(u => u.id === body.model && u.model.role === body.role)) throw new AppError('AI_MODEL_NOT_CONNECTED', 'Only a connected model can be the default. Connect its provider first.', 409);
    s.defaults[body.role] = body.model; saveSettings(store, s); changed(); return view(store);
  });
  app.post('/api/ai-models/prices', async req => {
    const body = z.object({adapter: aid, model: z.string().max(120), resolution: z.string().max(40), unit: z.enum(['PER_SECOND', 'PER_IMAGE', 'PER_MINUTE', 'PER_1K_CHARS', 'PER_REQUEST', 'FREE']), usd: z.number().min(0).max(1000)}).strict().parse(req.body), s = aiSettings(store);
    // One price for every size ('*') replaces that model's per-size rows, so the owner's price is the one used.
    const rows = (s.prices[body.adapter] ?? []).filter(r => !(r.model === body.model && (r.resolution === body.resolution || body.resolution === '*')));
    s.prices[body.adapter] = [...rows, {model: body.model, resolution: body.resolution, unit: body.unit, usd: body.usd, source: 'Edited by the owner', updated: now().slice(0, 10)}];
    saveSettings(store, s); changed(); return view(store);
  });
  app.post('/api/ai-models/budget', async req => {
    const body = z.object({monthlyUsd: z.number().min(0).max(100_000), perFilmUsd: z.number().min(0).max(100_000)}).strict().parse(req.body), s = aiSettings(store);
    s.budget = body; saveSettings(store, s); store.audit('AI_BUDGET_SET', body); changed(); return view(store);
  });
  app.post('/api/ai-models/presenter', async req => {
    const body = z.object({avatarId: z.string().trim().max(200).nullable(), voiceId: z.string().trim().max(200).nullable()}).strict().parse(req.body), s = aiSettings(store);
    s.presenter = {...s.presenter, avatarId: body.avatarId || null, voiceId: body.voiceId || null}; saveSettings(store, s); changed(); return view(store);
  });
  /** The presenter provider's own list of the owner's / stock avatars and voices (one free metadata call each). */
  app.get<{Params: {id: string}}>('/api/ai-models/:id/avatars', async req => {
    const a = await adapter(aid.parse(req.params.id)) as (AiAdapter & {listAvatars?: (c: CallContext) => Promise<Array<{id: string; name: string}>>; listVoices?: (c: CallContext) => Promise<Array<{id: string; name: string}>>}) | null;
    if (!a?.listAvatars) return {avatars: [], voices: []};
    const ctx = await callContext(store, a.id);
    return {avatars: (await a.listAvatars(ctx).catch(() => [])).slice(0, 300), voices: (await a.listVoices?.(ctx).catch(() => []) ?? []).slice(0, 300)};
  });
  app.get<{Params: {id: string}}>('/api/projects/:id/ai-mode', async req => {const projectId = uuid.parse(req.params.id); store.project(projectId); return projectAi(store, projectId);});
  app.post<{Params: {id: string}}>('/api/projects/:id/ai-mode', async req => {
    const projectId = uuid.parse(req.params.id); store.project(projectId);
    const body = z.object({mode: z.enum(['FREE', 'SMART', 'BEST']).optional(), preset: z.string().max(60).nullable().optional(),
      model: z.object({role: z.enum(ROLES as [AiRole, ...AiRole[]]), id: z.string().max(160).nullable()}).strict().optional()}).strict().parse(req.body), cur = projectAi(store, projectId);
    if (body.preset && !presets().some(p => p.id === body.preset)) throw new AppError('PRESET_UNKNOWN', 'That preset does not exist.', 404);
    // The owner's model choice is used exactly (never swapped silently); only connected models can be chosen.
    if (body.model?.id && !(await usableModels(store)).some(u => u.id === body.model!.id && u.model.role === body.model!.role)) throw new AppError('AI_MODEL_NOT_CONNECTED', 'That model is not connected. Add its key in Settings → AI first.', 409);
    const next: ProjectAi = {...cur, mode: body.mode ?? cur.mode, preset: body.preset === undefined ? cur.preset : body.preset, models: body.model ? {...cur.models, [body.model.role]: body.model.id} : cur.models};
    saveProjectAi(store, projectId, next); if (body.model) store.audit('AI_MODEL_CHOSEN', {projectId, role: body.model.role, model: body.model.id}); changed(); return next;
  });
  app.get('/api/ai-spending', async () => spending(store));
  app.get('/api/ai-spending.csv', async (_req, reply) => {
    const s = await spending(store), q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = ['date,project,film,provider,model,state,usd,amount', ...s.jobs.map(j => [j.at, j.project, j.filmId ?? '', j.provider, j.model, j.state, j.usd.toFixed(2), j.actual ? 'charged' : 'estimate'].map(q).join(',')),
      // The Director's planning calls, per film and stage (tokens as the provider reported them).
      '', 'director film,stage,calls,input tokens,cached input tokens,output tokens,usd', ...s.director.byFilm.flatMap(f => f.stages.map(g => [f.title, g.stage, g.calls, g.inputTokens, g.cachedInputTokens, g.outputTokens, g.usd.toFixed(2)].map(q).join(',')))].join('\r\n');
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="ai-spending-${s.month}.csv"`); return csv;
  });
}
/** Reads a provider's model list and prices from its API into the registry (the owner's own price edits are kept). */
async function discover(store: Store, a: AiAdapter, s: Settings) {
  try {
    const found = await a.listModels!(await callContext(store, a.id)), models = found.map(({prices: _p, ...m}) => m);
    s.discovered[a.id] = models; setDiscovered(a.id, models);
    const reported = found.flatMap(m => (m.prices ?? []).map(p => ({model: m.id, resolution: p.resolution, unit: p.unit, usd: p.usd, source: `Reported by ${a.provider}'s API`, updated: now().slice(0, 10)})));
    const mine = (s.prices[a.id] ?? []).filter(r => r.source === 'Edited by the owner' || r.source.startsWith(MEASURED));
    s.prices[a.id] = [...mine, ...reported.filter(r => !mine.some(x => x.model === r.model && (x.resolution === r.resolution || x.resolution === '*')))];
    store.audit('AI_MODELS_LISTED', {adapter: a.id, models: models.length, prices: reported.length});
  } catch {/* the last list stays */}
}
/**
 * Keys other parts of the app read from the environment / .env (e.g. the narration voices) also come from Settings, and
 * keys already in .env appear in Settings (copied encrypted; .env is left as it is). Two entries of one console that used
 * to have separate keys share the first saved one.
 */
async function bridgeKeys(store: Store) {
  const list = await adapters(), byEnv = new Map(list.filter(a => a.envKey).map(a => [a.envKey!, keyIdOf(a)]));
  setSecretFallback({present: n => byEnv.has(n) && hasKey(store.root, byEnv.get(n)!), load: async n => byEnv.has(n) ? (await loadKey(store.root, byEnv.get(n)!))?.key ?? null : null});
  for (const a of list) {
    const kid = keyIdOf(a);
    if (kid !== a.id && await copyKey(store.root, a.id, kid)) {const s = aiSettings(store); if (s.status[a.id]) {s.status[kid] = s.status[a.id]; saveSettings(store, s);}}
    if (a.envKey && !hasKey(store.root, kid)) {const v = await loadLocalSecret(a.envKey, process.cwd()).catch(() => null); if (v) {await saveKey(store.root, kid, v, null); await check(store, a); store.audit('AI_KEY_MIGRATED', {adapter: a.id, from: 'env'});}}
  }
}
/** New models appear by themselves: each connected provider that can list its models is read again once a day. */
function refreshLists(store: Store, changed: () => void) {
  const run = async () => {
    const saved = await keyInfo(store.root);
    for (const a of await adapters()) {
      const s = aiSettings(store);
      if (a.key.kind === 'NONE' || !saved[keyIdOf(a)]) continue;
      // Every saved key is checked again quietly once a day (one free call), then its model list is read.
      if (Date.now() - Date.parse(s.status[keyIdOf(a)]?.checkedAt ?? '1970') > 20 * 3600_000) await check(store, a);
      const fresh = aiSettings(store); if (!a.listModels || fresh.status[keyIdOf(a)]?.state !== 'CONNECTED') continue;
      await discover(store, a, fresh); saveSettings(store, fresh); changed();
    }
  };
  setTimeout(() => void run().catch(() => {}), 20_000).unref?.();
  setInterval(() => void run().catch(() => {}), 24 * 3600_000).unref?.();
}
/** The id a key is stored under: one key per console (adapters of one console share it). */
export const keyIdOf = (a: AiAdapter) => a.keyId ?? a.id;
/** Plain words for a value that is clearly not a key (an ID, an e-mail, a link, a name). */
export function wrongKind(v: string): string | null {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) return 'This looks like an ID, not a key. Copy the secret key from the provider\'s API keys page.';
  if (/^(wrkspc|org|proj|user|acct|workspace|account)[-_]/i.test(v)) return 'This looks like a workspace, organization or account ID, not a key.';
  if (/@/.test(v) && !/[:]/.test(v)) return 'This looks like an e-mail address, not a key.';
  if (/^https?:\/\//i.test(v)) return 'This is a web address, not a key.';
  if (/^\d+$/.test(v)) return 'This is only a number — a key is a long code of letters and numbers.';
  return null;
}
export async function check(store: Store, a: AiAdapter) {
  let result: KeyCheck;
  try {const ctx = await callContext(store, a.id); result = await a.checkKey(ctx); if (result.state !== 'CONNECTED') result = {...result, detail: scrub(ctx, result.detail)};}
  catch (error) {result = error instanceof ProviderError ? keyCheckFrom(error) : {state: 'UNREACHABLE', detail: error instanceof AppError ? error.message : 'The provider could not be reached.'};}
  const s = aiSettings(store); s.status[keyIdOf(a)] = {state: result.state, detail: result.detail ?? null, checkedAt: now()};
  // The account's own model list (and prices, when the API reports them): free metadata calls, never a generation.
  if (result.state === 'CONNECTED' && a.listModels) await discover(store, a, s);
  saveSettings(store, s);
  store.audit('AI_KEY_CHECKED', {adapter: a.id, state: result.state}); return s.status[keyIdOf(a)];
}
export {resolveModel};

/**
 * The LIVE AI setup of one project, as the Director sees it on every chat turn and in every film plan: the chat bar's
 * mode, the model chosen per role (or automatic), what is connected, the budget, and how missing material is made.
 * Read now from the registry, the keys and the project — never a snapshot. Names only (no keys, ids of secrets or prices
 * the owner has not seen on a card).
 */
export async function aiSetup(store: Store, projectId: string) {
  const pa = projectAi(store, projectId), s = aiSettings(store), usable = await usableModels(store), rows = priceRows(store);
  const isFree = (u: (typeof usable)[number]) => !!u.model.local || u.adapter.free === true;
  const roles = ['VIDEO', 'IMAGE', 'AVATAR', 'VOICE'] as const satisfies readonly AiRole[];
  const chosen: Record<string, string> = {}, paidRoles: string[] = [];
  for (const role of roles) {
    const id = pa.models[role], hit = id ? usable.find(u => u.id === id) : null;
    const priced = (u: (typeof usable)[number]) => isFree(u) || !!priceOf(rows, u.adapter.id, u.model.id);
    // A chosen model the router cannot use (no price) is never reported as usable — the chat must not promise it.
    chosen[role] = id ? hit ? priced(hit) ? `${hit.model.label} (${hit.adapter.provider}) — chosen for this project${priceOf(rows, hit.adapter.id, hit.model.id)?.estimate ? ' (estimated price)' : ''}` : `${hit.model.label} — chosen, but it has NO PRICE yet, so it cannot be used until the owner types its price (the choices card asks)` : 'chosen for this project but NOT connected now (nothing paid is planned for it)' : 'automatic (the cheapest connected model that fits)';
    if (pa.mode !== 'FREE' && (id ? !!hit && !isFree(hit) && priced(hit) : usable.some(u => u.model.role === role && !isFree(u) && priced(u)))) paidRoles.push(role);
  }
  const byProvider = new Map<string, Set<string>>();
  for (const u of usable) {const k = `${u.adapter.provider}${isFree(u) ? ' (free)' : ''}`; if (!byProvider.has(k)) byProvider.set(k, new Set()); byProvider.get(k)!.add(u.model.role);}
  const has = (role: AiRole) => usable.some(u => u.model.role === role);
  const order = ['a matching shot reused from the owner\'s library ($0)',
    ...(paidRoles.includes('VIDEO') ? [pa.models.VIDEO ? `the chosen video model (${chosen.VIDEO.split(' — ')[0]}), only after the owner approves the cost card` : 'a connected paid video model (the cheapest that fits), only after the owner approves the cost card'] : []),
    ...(has('STOCK') ? ['free stock footage'] : []), ...(usable.some(u => u.model.role === 'VIDEO' && u.model.local) ? ['the free video engine on this PC'] : []), 'a motion graphic'];
  const left = round(Math.max(0, s.budget.monthlyUsd - monthSpent(store)));
  return {
    mode: pa.mode, modeMeans: pa.mode === 'FREE' ? 'nothing is paid; gaps are reused, free stock or motion graphics' : pa.mode === 'BEST' ? 'the best quality that fits, every paid step through the cost card' : 'the fewest paid shots that make the film work, every paid step through the cost card',
    lookPreset: pa.preset, resolution: pa.resolution, chosenModels: chosen, connected: [...byProvider].map(([provider, r]) => ({provider, makes: [...r].map(x => x.toLowerCase())})),
    budget: {monthlyUsd: s.budget.monthlyUsd, perFilmUsd: s.budget.perFilmUsd, leftThisMonthUsd: left},
    canPay: paidRoles.map(r => r.toLowerCase()), missingMaterial: order.join(' → '),
    rule: 'Missing material (a shot the owner\'s media do not cover) is made in this order. In Smart / Best, the 3-4 most important screens also get a hybrid hero shot: the chosen video model moves the REAL screenshot (image-to-video) and the engine draws its real text and numbers sharp on top. A paid step never starts before the owner approves its price on the cost card. Never say a price yourself.'};
}
export type AiSetup = Awaited<ReturnType<typeof aiSetup>>;
