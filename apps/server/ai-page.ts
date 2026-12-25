import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {AppError} from '../../packages/core/contracts.js';
import {Store, now} from '../../packages/core/store.js';
import {adapters, globalId, modelsOf} from '../../packages/aigen/registry.js';
import {keyInfo} from '../../packages/aigen/keys.js';
import type {AiAdapter, AiRole} from '../../packages/aigen/types.js';
import {NativeAuthorityStore} from '../../packages/providers/authority.js';
import {ROLE_DEFINITIONS, buildDefaultRegistry, type ProviderDefinition} from '../../packages/providers/registry.js';
import {aiSettings, keyIdOf, monthSpent, priceRows, priceText, round, usableModels} from './ai-models.js';
import {providerConnections} from './provider-connect.js';
import {roleAssignments, saveRoleAssignments} from './director.js';

/**
 * Settings → AI & Models (settings cleanup): ONE page built only from the registries — the media model registry
 * (packages/aigen) and the Director provider registry (packages/providers) — so no provider or model is named in the UI.
 * - One entry per company: its subscription sign-in and its API key(s) are "ways to connect" of the same entry; adapters of
 *   one console share one key.
 * - Every connection has the same status words: Ready · Key problem · No credit · Can't reach (and Checking… while the
 *   first check runs). Keys are checked when saved and quietly once a day; Director sign-ins too (their short test).
 * - "Who does each job" is the single source of truth: project choice (chat bar) > this table > automatic.
 */
type State = 'READY' | 'KEY_PROBLEM' | 'NO_CREDIT' | 'CANT_REACH' | 'CHECKING';
interface Method {id: string; kind: 'API_KEY' | 'SIGN_IN' | 'PLAN_KEY' | 'DIRECTOR_KEY' | 'LOCAL'; billing: 'SUBSCRIPTION' | 'PAY_PER_USE' | 'FREE'; label: string; roles: AiRole[]; connected: boolean;
  state: State | null; detail: string | null; checkedAt: string | null; installed: boolean; installHint: string | null;
  key: {labels: string[]; hint: string | null} | null; saved: {last4: string; savedAt: string} | null; adapterId: string | null; directorId: string | null; transportId: string | null; workspaceId?: string | null;
  models: Array<{id: string; label: string; role: AiRole; price: string; available: boolean; reason: string | null}>; links: {terms: string | null; docs: string | null; keys: string | null}}
interface Entry {id: string; name: string; group: string; roles: AiRole[]; methods: Method[]}
const GROUP_ORDER = ['All-in-one', 'Director', 'Video', 'Image', 'Presenter', 'Voice', 'Free stock', 'On this PC'];
const ROLE_GROUP: Partial<Record<AiRole, string>> = {DIRECTOR: 'Director', VIDEO: 'Video', IMAGE: 'Image', AVATAR: 'Presenter', VOICE: 'Voice', STOCK: 'Free stock'};
const MEDIA_ROLES: AiRole[] = ['VIDEO', 'IMAGE', 'AVATAR', 'VOICE', 'STOCK'];
const stateOf = (s: string | undefined): State | null => s === 'CONNECTED' ? 'READY' : s === 'INVALID_KEY' ? 'KEY_PROBLEM' : s === 'NO_CREDIT' ? 'NO_CREDIT' : s === 'UNREACHABLE' || s === 'UNAVAILABLE' ? 'CANT_REACH' : null;
const companyOfPlan = (id: string) => id.replace(/[-_]?(coding[-_]?plan|for[-_]coding|plan)$/i, '');

// Quiet Director checks: at most one at a time, each provider at most once a day.
let checking: string | null = null; const lastTried = new Map<string, number>();
async function quietDirectorCheck(store: Store, id: string, changed: () => void) {
  if (checking || Date.now() - (lastTried.get(id) ?? 0) < 20 * 3600_000) return;
  checking = id; lastTried.set(id, Date.now());
  try {await new NativeAuthorityStore(store).collectLiveProof(id);} catch {/* the result (or its absence) shows as the row's state */} finally {checking = null; changed();}
}

export async function aiPage(store: Store, changed: () => void) {
  const s = aiSettings(store), saved = await keyInfo(store.root), rows = priceRows(store), list = await adapters(), usable = await usableModels(store);
  const entries = new Map<string, Entry>(), add = (company: {id: string; name: string}, m: Method) => {
    const e = entries.get(company.id) ?? {id: company.id, name: company.name, group: '', roles: [], methods: []}; e.methods.push(m); e.roles = [...new Set([...e.roles, ...m.roles])]; entries.set(company.id, e);
  };
  // 1. Media adapters, merged per console key.
  const byKey = new Map<string, AiAdapter[]>();
  for (const a of list) if (a.id !== 'director') byKey.set(keyIdOf(a), [...(byKey.get(keyIdOf(a)) ?? []), a]);
  for (const [kid, group] of byKey) {
    const a = group[0], local = a.key.kind === 'NONE', models = group.flatMap(x => modelsOf(x).map(m => ({x, m})));
    const ready = local ? (await Promise.all(models.map(({x, m}) => m.available !== false && (x.ready ? x.ready(m) : true)))).some(Boolean) : false;
    const st = s.status[kid], key = a.key.kind === 'API_KEY' ? {labels: [a.key.label ?? 'API key'], hint: a.key.hint ?? null} : a.key.kind === 'KEY_PAIR' ? {labels: a.key.labels, hint: a.key.hint ?? null} : null;
    add(a.company ?? {id: kid, name: a.provider}, {id: `key:${kid}`, kind: local ? 'LOCAL' : 'API_KEY', billing: local || group.every(x => x.free) ? 'FREE' : 'PAY_PER_USE', label: local ? 'On this PC' : group.every(x => x.free) ? 'Free key' : 'Pay per use',
      roles: [...new Set(group.flatMap(x => x.roles))], connected: local ? ready : !!saved[kid], state: local ? (ready ? 'READY' : null) : saved[kid] ? stateOf(st?.state) ?? 'CHECKING' : null, detail: local ? null : st?.state === 'CONNECTED' ? null : st?.detail ?? null,
      checkedAt: st?.checkedAt ?? null, installed: !local || ready, installHint: local && !ready ? (models.find(({m}) => m.reason)?.m.reason ?? (group.some(x => x.roles.includes('VIDEO')) ? 'Install it in Media → AI footage (it shows the model licence first).' : 'Not installed on this PC.')) : null,
      key, saved: saved[kid] ?? null, adapterId: a.id, directorId: null, transportId: null,
      // Prices are editable in the drawer again — the adapter, the model and the unit its price is in.
      models: models.map(({x, m}) => {const own = (rows[x.id] ?? []).filter(r => r.model === m.id), unit = own[0]?.unit ?? (m.role === 'IMAGE' ? 'PER_IMAGE' : m.role === 'VOICE' ? 'PER_1K_CHARS' : 'PER_SECOND');
        return {id: globalId(x, m), label: m.label, role: m.role, price: priceText(rows, x.id, m), available: m.available !== false, reason: m.reason ?? null,
          edit: m.local || x.free ? null : {adapter: x.id, model: m.id, unit, usd: own.length === 1 ? own[0].usd : null, perResolution: own.length > 1, owner: own.some(r => r.source === 'Edited by the owner'), measured: own.some(r => r.source.startsWith('Measured')), missing: !own.length}};}),
      links: {terms: a.links.terms, docs: a.links.docs, keys: a.links.keys ?? null}});
  }
  // 2. Director providers (subscription sign-ins, plan keys, pay-per-use keys) from the Director registry.
  const registry = await buildDefaultRegistry(), conn = await providerConnections(store), native = new NativeAuthorityStore(store), proofs = native.liveProofs();
  for (const p of registry.providers) {
    if (p.transport === 'claude-cli' || p.policyStatus === 'REVIEW_REQUIRED') continue; // no permitted automatic use (provider terms)
    const authority = (await native.authority(p.id).catch(() => null))?.capability ?? null, last = proofs.find(x => x.provider === p.id), connected = directorConnected(p, conn);
    const state: State | null = !connected ? null : authority || last?.status === 'PASSED' ? 'READY' : last ? (/auth|invalid api key|unauthori[sz]ed|401|403|signed out|login/i.test(last.detail) ? 'KEY_PROBLEM' : /credit|quota|balance|402|insufficient/i.test(last.detail) ? 'NO_CREDIT' : 'CANT_REACH') : 'CHECKING';
    if (state === 'CHECKING') void quietDirectorCheck(store, p.id, changed);
    if (state === 'READY' && last && Date.now() - Date.parse((last as {finishedAt?: string}).finishedAt ?? now()) > 24 * 3600_000) void quietDirectorCheck(store, p.id, changed);
    const kind: Method['kind'] = p.transport === 'codex-cli' ? 'SIGN_IN' : p.billing === 'PAY_PER_USE' ? 'DIRECTOR_KEY' : 'PLAN_KEY', models = [...new Set([authority?.model, native.lastModel(p.id), ...proofs.filter(x => x.provider === p.id && x.status === 'PASSED').map(x => x.model)].filter((m): m is string => !!m))];
    const company = p.company ?? {id: companyOfPlan(p.transportProviderId ?? p.id).toLowerCase(), name: p.label.split(' · ')[0]};
    add(company, {id: `director:${p.id}`, kind, billing: p.billing === 'PAY_PER_USE' ? 'PAY_PER_USE' : 'SUBSCRIPTION', label: p.billing === 'PAY_PER_USE' ? 'Pay per use' : 'Subscription', roles: ['DIRECTOR'], connected, state,
      detail: !connected && kind === 'SIGN_IN' && !conn.codex.installed ? 'Install the Codex app first (npm i -g @openai/codex).' : state && state !== 'READY' && state !== 'CHECKING' ? last?.detail?.slice(0, 240) ?? null : null,
      checkedAt: (last as {finishedAt?: string} | undefined)?.finishedAt ?? null, installed: kind === 'SIGN_IN' ? conn.codex.installed : conn.opencode.installed, installHint: kind === 'SIGN_IN' ? (conn.codex.installed ? null : 'Install the Codex app first (npm i -g @openai/codex).') : conn.opencode.installed ? null : 'Install OpenCode first (npm i -g opencode-ai).',
      key: kind === 'SIGN_IN' ? null : {labels: [kind === 'PLAN_KEY' ? 'Plan key' : 'API key'], hint: kind === 'PLAN_KEY' ? `The key of your ${p.label.split(' · ')[1] ?? 'plan'} subscription.` : 'Your own key from the provider console; billed per use to that account.'},
      saved: null, adapterId: null, directorId: p.id, transportId: p.transportProviderId ?? null, workspaceId: conn.api.find(x => x.provider === p.id)?.workspaceId ?? null,
      models: models.map(m => ({id: m, label: m, role: 'DIRECTOR' as const, price: p.billing === 'PAY_PER_USE' ? 'pay per use' : 'subscription', available: true, reason: null})), links: {terms: null, docs: null, keys: null}});
  }
  for (const e of entries.values()) {
    const media = e.roles.filter(r => MEDIA_ROLES.includes(r));
    e.group = e.methods.every(m => m.kind === 'LOCAL') ? 'On this PC' : media.length >= 3 ? 'All-in-one' : e.roles.includes('DIRECTOR') ? 'Director' : ROLE_GROUP[e.roles.find(r => ROLE_GROUP[r]) ?? 'VIDEO'] ?? 'Video';
  }
  // 3. Who does each job.
  const assign = roleAssignments(store), director = assign.director ?? null, reviewer = assign.reviewer ?? null;
  const directorOptions = [...entries.values()].flatMap(e => e.methods.filter(m => m.directorId && m.connected).map(m => ({providerId: m.directorId!, label: `${e.name} · ${m.label}`, models: m.models.map(x => x.id)})));
  const jobs = (['VIDEO', 'IMAGE', 'AVATAR', 'VOICE', 'UPSCALE'] as AiRole[]).map(role => ({role, value: s.defaults[role] ?? null, options: usable.filter(u => u.model.role === role).map(u => ({id: u.id, label: `${u.model.label} · ${u.adapter.company?.name ?? u.adapter.provider}`, price: priceText(rows, u.adapter.id, u.model)}))}));
  return {
    groups: GROUP_ORDER, entries: [...entries.values()].sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || a.name.localeCompare(b.name)),
    director: {value: director, reviewer: reviewer && director && (reviewer.providerId !== director.providerId || reviewer.model !== director.model) ? reviewer : null, options: directorOptions},
    jobs, budget: s.budget, spentThisMonthUsd: round(monthSpent(store)), login: conn.login,
  };
}
function directorConnected(p: ProviderDefinition, conn: Awaited<ReturnType<typeof providerConnections>>) {
  if (p.transport === 'codex-cli') return conn.codex.state === 'CONNECTED';
  if (p.billing === 'PAY_PER_USE') return conn.api.some(a => a.provider === p.id && a.linked);
  const tid = (p.transportProviderId ?? '').toLowerCase();
  return conn.opencode.linked.some(l => (l.id ?? '').toLowerCase() === tid || l.name.toLowerCase().replace(/[^a-z0-9]/g, '').includes(companyOfPlan(tid).replace(/[^a-z0-9]/g, '')));
}

export function registerAiPage(app: FastifyInstance, store: Store, changed: () => void) {
  app.get('/api/ai-page', async () => aiPage(store, changed));
  /** The Director job: the one model that plans, writes and reviews (the old Producer / Writer / Researcher roles follow it); an optional separate reviewer. */
  app.post('/api/ai-page/director', async req => {
    const body = z.object({providerId: z.string().max(64), model: z.string().max(200).nullable(), reviewer: z.object({providerId: z.string().max(64), model: z.string().max(200).nullable()}).strict().nullable().optional()}).strict().parse(req.body);
    const registry = await buildDefaultRegistry(); if (!registry.has(body.providerId)) throw new AppError('PROVIDER_UNKNOWN', 'That Director is not available.', 404);
    const cur = roleAssignments(store), next = Object.fromEntries(ROLE_DEFINITIONS.map(r => [r.id, {providerId: body.providerId, model: body.model}])) as typeof cur;
    const reviewer = body.reviewer === undefined ? (cur.reviewer && cur.director && (cur.reviewer.providerId !== cur.director.providerId || cur.reviewer.model !== cur.director.model) ? cur.reviewer : null) : body.reviewer;
    if (reviewer && 'reviewer' in next) (next as Record<string, {providerId: string; model: string | null}>).reviewer = reviewer;
    saveRoleAssignments(store, next); store.audit('AI_DIRECTOR_JOB_SET', {providerId: body.providerId, model: body.model, reviewer: reviewer?.providerId ?? null}); changed();
    return aiPage(store, changed);
  });
}
