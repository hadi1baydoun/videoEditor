import type {FastifyInstance} from 'fastify';
import {randomUUID} from 'node:crypto';
import {copyFile, mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import {AppError} from '../../packages/core/contracts.js';
import {Store, now} from '../../packages/core/store.js';
import {contained} from '../../packages/core/media.js';
import {resolveModel} from '../../packages/aigen/registry.js';
import {ProviderError} from '../../packages/aigen/http.js';
import {presetById, type Preset} from '../../packages/aigen/presets.js';
import type {AiModel, GenRequest, PollResult, Quality} from '../../packages/aigen/types.js';
import {aiJobs, aiSettings, callContext, costOf, migrateAi, monthSpent, priceOf, priceRows, projectAi, recordMeasuredPrice, round, spentOf, stale, usableModels, type AiJobRow, type Mode} from './ai-models.js';
import {learnLimits} from './ai-plate-fit.js';

/**
 * THE COST ROUTER and the COST CARD ("ask before any penny").
 * 1. route(): for every AI shot of a film, the cheapest way that meets its need — reused from the MOOD LIBRARY ($0) →
 *    the free local engine / free stock footage → a paid model only where the mode allows it (FREE: never; SMART: the 2-4
 *    shots that need it — people, real-world scenes, the hero mood shot; BEST: every AI shot, still capped by the budget).
 *    Always on: 2-3 s paid shots, a cheap first frame before animating (image-first), a draft on the provider's cheap tier
 *    when it has one, ONE paid final take, 720p + the free local upscale instead of paid high resolution (SMART), the
 *    cheapest connected model whose quality class meets the shot (abstract light → basic; faces → premium).
 * 2. The card is shown in the chat with every paid item, the free/reused items at $0, the total and the remaining budget.
 *    [Approve $X] [Make it cheaper] [Free only] [Cancel]. Nothing paid starts before Approve.
 * 3. paidStep(): one provider call, idempotent — the provider's job id is saved before polling, so a restart resumes the
 *    same job and never pays twice; at most one automatic retry and only when the provider says it did not charge; any
 *    call that would pass the approved amount stops and asks again.
 */
export interface AiNeed {ref: string; kind: 'VIDEO' | 'STILL' | 'PRESENTER'; label: string; prompt: string; script?: string | null; seconds: number; hero: boolean; subject: string; mood: string; aspect: '16:9' | '9:16' | '1:1';
  /** Image-to-video from the owner's REAL screenshot (its path) — a moving plate the engine draws the sharp real card over. */ imagePath?: string; hybrid?: boolean; photoId?: string;
  /** The real screenshot's size (the plate is padded to the model's accepted shape) and the brand's dark stage colour. */ imageSize?: {w: number; h: number}; stage?: string;
  /** The brand clip library — the clip's use (intro, logo background) and "make a new one" (skip the library). */ brandUse?: string; fresh?: boolean}
export interface CardStep {kind: 'FRAME' | 'DRAFT' | 'FINAL' | 'IMAGE' | 'PRESENTER' | 'UPSCALE'; model: string; modelLabel: string; seconds?: number; resolution?: string; usd: number; stale: boolean}
export interface CardItem {id: string; ref: string; label: string; kind: AiNeed['kind']; source: 'REUSED' | 'LOCAL' | 'STOCK' | 'PAID' | 'GRAPHIC'; detail: string; usd: number; steps: CardStep[]; reuseId?: string | null; stockModel?: string | null; localModel?: string | null;
  /** What really happened to this line once the work ran ("made · $0.31", "failed — not charged"). */ outcome?: string | null}
export type CardStatus = 'PENDING' | 'APPROVED' | 'FREE_ONLY' | 'CANCELLED' | 'SUPERSEDED' | 'NEEDS_MORE' | 'RUNNING' | 'DONE' | 'AUTO_FREE';
export interface CostCard {id: string; projectId: string; filmId: string | null; variant: number; title: string; createdAt: string; updatedAt: string; status: CardStatus; mode: Mode; cheaper: number;
  items: CardItem[]; totalUsd: number; approvedUsd: number; budgetLeftUsd: number; perFilmUsd: number; overBudget: boolean; notes: string[];
  /** Asking for more than was approved (a needed retry or a second take): shown on the card with its own Approve. */ extra: {usd: number; reason: string} | null;
  /** The real cost when finished: the providers' amounts when their APIs return them, else the estimate (actual = false). */ final: {usd: number; actual: boolean} | null;
  /** A card with nothing paid: why, in plain words (shown as one chat line). */ freeReason?: string | null;
  needs: AiNeed[]; tags: Record<string, string>; preset: string | null; localVideo: boolean; resolution?: string | null;
  /** The Director's plan this card belongs to (reused on resume, so the Director is not asked again). */ plan?: unknown}

const QUALITY: Quality[] = ['BASIC', 'GOOD', 'PREMIUM'];
const atLeast = (q: Quality, need: Quality) => QUALITY.indexOf(q) >= QUALITY.indexOf(need);
const lower = (q: Quality): Quality => QUALITY[Math.max(0, QUALITY.indexOf(q) - 1)];
const PEOPLE = /\b(person|people|man|men|woman|women|girl|boy|child|children|kids?|face|faces|portrait|hands?|team|crowd|chef|athlete|runner|customer|worker|presenter|couple|family|doctor|student|courier|driver|friends?)\b/i;
const WORLD = /\b(city|street|office|kitchen|restaurant|store|shop|market|road|car|traffic|home|room|desk|cafe|café|warehouse|factory|beach|mountain|forest|park|gym|stadium|airport|building|skyline|food|meal|coffee|bike|scooter|delivery|house|garden|studio|classroom|hospital)\b/i;
/** The quality a shot needs: people/faces → PREMIUM, real-world scenes → GOOD, abstract light/particles/textures → BASIC. */
export const needOf = (n: Pick<AiNeed, 'subject' | 'prompt' | 'kind'>): Quality => n.kind === 'PRESENTER' ? 'PREMIUM' : PEOPLE.test(`${n.subject} ${n.prompt}`) ? 'PREMIUM' : WORLD.test(`${n.subject} ${n.prompt}`) ? 'GOOD' : 'BASIC';
/** '720p' → 720, '1280x720' → 720, '768P' → 768. */
const heightOf = (r: string) => {const m = /(\d{3,4})\s*[xX×]\s*(\d{3,4})/.exec(r); if (m) return Math.min(Number(m[1]), Number(m[2])); const p = /(\d{3,4})\s*p/i.exec(r); return p ? Number(p[1]) : 720;};

function migrate(store: Store) {migrateAi(store);}
export function card(store: Store, id: string): CostCard {migrate(store); const r = store.db.prepare('SELECT json FROM ai_cards WHERE id=?').get(id) as {json: string} | undefined; if (!r) throw new AppError('COST_CARD_NOT_FOUND', 'That cost card does not exist.', 404); return JSON.parse(r.json);}
export function saveCard(store: Store, c: CostCard) {migrate(store); c.updatedAt = now(); store.db.prepare('INSERT INTO ai_cards VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(c.id, c.projectId, c.filmId, c.createdAt, JSON.stringify(c)); return c;}
export function cards(store: Store, projectId: string): CostCard[] {migrate(store); return (store.db.prepare('SELECT json FROM ai_cards WHERE project_id=? ORDER BY created_at').all(projectId) as Array<{json: string}>).map(r => JSON.parse(r.json));}
/** The live card of one film version (the newest that is not superseded). */
export const filmCard = (store: Store, projectId: string, filmId: string, variant: number) => cards(store, projectId).filter(c => c.filmId === filmId && c.variant === variant && c.status !== 'SUPERSEDED').pop() ?? null;
export const cardSpent = (store: Store, cardId: string) => aiJobs(store, 'card_id=?', cardId).reduce((s, j) => s + spentOf(j), 0);

// ── Mood library ──────────────────────────────────────────────────────────────────────────────────────────────────
interface Mood {id: string; assetId: string; projectId: string; createdAt: string; tags: Record<string, string>; subject: string; mood: string; prompt: string; model: string; costUsd: number; seconds: number; aspect: string; reuses: Array<{at: string; projectId: string; savedUsd: number}>}
const moods = (store: Store): Mood[] => {migrate(store); return (store.db.prepare('SELECT json FROM ai_moods ORDER BY created_at DESC').all() as Array<{json: string}>).map(r => JSON.parse(r.json));};
const saveMood = (store: Store, m: Mood) => {migrate(store); store.db.prepare('INSERT INTO ai_moods VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(m.id, m.createdAt, JSON.stringify(m));};
const wordsOf = (t: string) => new Set(t.toLowerCase().match(/[a-z]{3,}/g) ?? []);
/** A kept shot that fits this need: same aspect, same brand or style, and mostly the same subject words (or the same prompt). */
export function findMood(store: Store, need: AiNeed, tags: Record<string, string>): Mood | null {
  const want = wordsOf(`${need.subject} ${need.mood}`);
  return moods(store).find(m => m.aspect === need.aspect && (m.prompt === need.prompt || ((m.tags.brand?.toLowerCase() === tags.brand?.toLowerCase() || m.tags.style === tags.style) &&
    (() => {const have = wordsOf(`${m.subject} ${m.mood}`); const common = [...want].filter(w => have.has(w)).length; return want.size > 0 && common / want.size >= 0.6;})()))) ?? null;
}
/** Every kept AI shot (paid or local) joins the library, tagged brand / mood / subject / style. */
export function addMood(store: Store, m: Omit<Mood, 'id' | 'createdAt' | 'reuses'>) {saveMood(store, {...m, id: randomUUID(), createdAt: now(), reuses: []});}
/** Copies a library shot to a staging file so it enters this project through the usual footage checks; records the saving. */
export async function reuseMood(store: Store, moodId: string, projectId: string): Promise<{path: string; mood: Mood}> {
  const m = moods(store).find(x => x.id === moodId); if (!m) throw new AppError('MOOD_NOT_FOUND', 'That library shot is gone.', 404);
  const dir = join(store.root, 'staging'); await contained(store.root, dir); await mkdir(dir, {recursive: true});
  const path = join(dir, `mood-${randomUUID()}.mp4`); await copyFile(store.asset(m.assetId).path, path);
  m.reuses.push({at: now(), projectId, savedUsd: m.costUsd}); saveMood(store, m); return {path, mood: m};
}

// ── Routing ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** A chosen resolution: '720p', '1080p', '4k' (made at that size) or '1080p-up' / '4k-up' (made smaller, then upscaled free on this PC). */
export function parseResolution(key: string | null | undefined): {gen: number; up: number | null} {
  const k = (key ?? '720p').toLowerCase(), h = /4k|2160/.test(k) ? 2160 : /1440/.test(k) ? 1440 : /1080/.test(k) ? 1080 : /480/.test(k) ? 480 : 720;
  return k.endsWith('-up') ? {gen: h >= 2160 ? 1080 : 720, up: h} : {gen: h, up: null};
}
interface Opts {mode: Mode; cheaper: number; preset: Preset | null; tags: Record<string, string>; models?: Partial<Record<AiModel['role'], string | null>>; resolution?: string | null}
type Usable = Awaited<ReturnType<typeof usableModels>>[number];
export async function route(store: Store, needs: AiNeed[], o: Opts): Promise<{items: CardItem[]; notes: string[]; paidVideo: boolean}> {
  const usable = await usableModels(store), rows = priceRows(store), s = aiSettings(store), notes: string[] = [];
  const free = (u: Usable) => !!u.model.local || u.adapter.free === true;
  // The owner's exact choice per role is used as it is — never swapped silently; a choice that is not connected is said.
  const pool = (role: AiModel['role']): Usable[] => {
    const all = usable.filter(u => u.model.role === role && !free(u) && priceOf(rows, u.adapter.id, u.model.id) && !u.model.draftOf), chosen = o.models?.[role];
    if (!chosen) return all;
    const hit = usable.find(u => u.id === chosen);
    if (!hit) {notes.push(`Your chosen ${role.toLowerCase()} model is not connected now, so nothing paid is planned for it — reconnect it in Settings → AI, or pick another in the chat.`); return [];}
    if (!priceOf(rows, hit.adapter.id, hit.model.id)) {notes.push(`${hit.model.label} has no price yet, so it cannot be used — type its price on the choices card or in Settings → AI & Models.`); return [];}
    if (priceOf(rows, hit.adapter.id, hit.model.id)?.estimate) notes.push(`${hit.model.label}: the provider lists no price, so its price is estimated from ${priceOf(rows, hit.adapter.id, hit.model.id)!.estimate} — the real charge is shown after.`);
    return [hit];
  };
  const pinned = (role: AiModel['role']) => !!o.models?.[role];
  const stock = usable.filter(u => u.model.role === 'STOCK'), localVideo = usable.find(u => u.model.role === 'VIDEO' && u.model.local) ?? null;
  const upscaler = usable.filter(u => u.model.role === 'UPSCALE' && u.model.local).sort((a, b) => QUALITY.indexOf(b.model.quality) - QUALITY.indexOf(a.model.quality))[0] ?? null;
  const videoModels = pool('VIDEO'), imageModels = pool('IMAGE'), avatarModels = pool('AVATAR');
  const res = parseResolution(o.resolution), upTo = res.up && upscaler ? res.up : null, genTarget = upTo ? res.gen : res.up ?? res.gen;
  // Which shots may be paid (mode, cheaper level); the cost-saving rules below are the same on every request.
  // Missing material: reused → the paid model → free stock → motion graphics. A video model the owner CHOSE for this project
  // makes every missing shot in Smart / Best (the owner approves the total on the card; "Make it cheaper" still lowers it);
  // automatic keeps to the few shots that need it.
  const cap = o.mode === 'FREE' || o.cheaper >= 4 ? 0 : o.cheaper >= 3 ? 1 : o.cheaper >= 2 ? 2 : o.mode === 'BEST' || (pinned('VIDEO') && !o.cheaper) ? 99 : 4;
  const videoNeeds = needs.filter(n => n.kind === 'VIDEO' && !n.hybrid), rank = (n: AiNeed) => (n.hero ? 10 : 0) + QUALITY.indexOf(needOf(n));
  const eligible = o.mode === 'BEST' || pinned('VIDEO') ? videoNeeds : videoNeeds.filter(n => n.hero || needOf(n) !== 'BASIC');
  const paidRefs = new Set([...eligible].sort((a, b) => rank(b) - rank(a)).slice(0, cap).map(n => n.ref));
  if (paidRefs.size && !videoModels.length && !o.models?.VIDEO) notes.push('No paid video model is connected. Connect one in Settings → AI, or the free alternative is used.');
  const items: CardItem[] = [];
  for (const n of needs) {
    const id = randomUUID(), base = {id, ref: n.ref, label: n.label, kind: n.kind} as const;
    // 1. The mood library first: $0.
    const reuse = n.kind === 'VIDEO' && !n.fresh ? findMood(store, n, o.tags) : null;
    if (reuse) {items.push({...base, source: 'REUSED', detail: 'Reused from your library', usd: 0, steps: [], reuseId: reuse.id}); continue;}
    // Only a paid image-to-video model can animate the real screenshot; in Free mode (or with no
    // such model) the engine draws the same living-UI look itself, free. Never reused, never stock: it is the owner's own screen.
    if (n.hybrid) {
      const i2v = videoModels.filter(u => u.model.inputs.includes('IMAGE'));
      const m = cap > 0 && o.cheaper < 3 && i2v.length ? (o.mode === 'BEST' && !pinned('VIDEO') ? best(i2v, rows, 'GOOD', n.seconds, genTarget, s.defaults.VIDEO) : pick(i2v, rows, 'BASIC', n.seconds, genTarget, s.defaults.VIDEO, pinned('VIDEO'))) : null;
      if (!m) {items.push({...base, source: 'GRAPHIC', detail: o.mode === 'FREE' ? 'Free: the engine moves your real screen in 3D itself' : videoModels.length ? 'The chosen video model cannot start from a picture — the engine moves your real screen itself (free)' : 'The engine moves your real screen in 3D itself (free)', usd: 0, steps: []}); continue;}
      items.push({...base, source: 'PAID', detail: `${m.label} · ${m.seconds} s · motion over your real screen (its text and numbers are drawn sharp by the engine on top)`, usd: m.usd, steps: [{kind: 'FINAL', model: m.id, modelLabel: m.label, seconds: m.seconds, resolution: m.resolution, usd: m.usd, stale: m.stale}]});
      continue;
    }
    if (n.kind === 'PRESENTER') {
      // The free presenter on this PC (SadTalker, owner's own photo): used when chosen, in Free mode, or when no paid presenter is connected.
      const localAvatar = usable.find(u => u.model.role === 'AVATAR' && u.model.local) ?? null, chosen = o.models?.AVATAR ?? s.defaults.AVATAR ?? null;
      if (localAvatar && (chosen === localAvatar.id || cap === 0 || !avatarModels.length)) {
        if (s.presenter.photoAssetId) {items.push({...base, source: 'LOCAL', detail: 'Presenter made on this PC from your photo, in your narration voice (free, about 3 minutes per second of video)', usd: 0, steps: [], localModel: localAvatar.id}); continue;}
        notes.push('Add your presenter photo in Settings → AI → Presenter and the presenter is made free on this PC; until then its lines become kinetic type.');
      }
      const m = cap > 0 ? pick(avatarModels, rows, 'PREMIUM', n.seconds, genTarget, s.defaults.AVATAR, pinned('AVATAR')) : null;
      if (!m) {items.push({...base, source: 'GRAPHIC', detail: o.mode === 'FREE' ? 'Free: the presenter lines become kinetic type' : 'No presenter provider is connected (Settings → AI) — the lines become kinetic type', usd: 0, steps: []}); continue;}
      if (!s.presenter.avatarId && !(await resolveModel(m.id))?.model.inputs.includes('TEXT')) notes.push('Choose your presenter avatar in Settings → AI (your own or a stock avatar), or the presenter lines become kinetic type and nothing is paid.');
      items.push({...base, source: 'PAID', detail: `Presenter clip · ${m.label}`, usd: m.usd, steps: [{kind: 'PRESENTER', model: m.id, modelLabel: m.label, seconds: m.seconds, resolution: m.resolution, usd: m.usd, stale: m.stale}]}); continue;
    }
    if (n.kind === 'STILL') {
      const m = cap > 0 && o.cheaper < 3 ? pick(imageModels, rows, o.cheaper ? 'BASIC' : 'GOOD', 0, null, s.defaults.IMAGE, pinned('IMAGE')) : null;
      items.push(m ? {...base, source: 'PAID', detail: `Image · ${m.label}`, usd: m.usd, steps: [{kind: 'IMAGE', model: m.id, modelLabel: m.label, resolution: m.resolution, usd: m.usd, stale: m.stale}]}
        : {...base, source: 'GRAPHIC', detail: 'Drawn as a motion graphic (free)', usd: 0, steps: []});
      continue;
    }
    // 2. A paid video shot (one of the few that need it): fewest paid seconds, first frame, draft, one final take.
    if (paidRefs.has(n.ref) && videoModels.length) {
      const need = o.cheaper >= 1 ? lower(needOf(n)) : needOf(n), seconds = o.cheaper >= 1 ? 2 : Math.min(3, Math.max(2, Math.round(n.seconds)));
      const m = o.mode === 'BEST' && !pinned('VIDEO') ? best(videoModels, rows, need, seconds, genTarget, s.defaults.VIDEO) : pick(videoModels, rows, need, seconds, genTarget, s.defaults.VIDEO, pinned('VIDEO'));
      if (m) {
        const steps: CardStep[] = [], final = (await resolveModel(m.id))!.model;
        const frame = final.inputs.includes('IMAGE') ? pick(imageModels, rows, need === 'PREMIUM' ? 'GOOD' : 'BASIC', 0, null, s.defaults.IMAGE, pinned('IMAGE')) : null;
        if (frame) steps.push({kind: 'FRAME', model: frame.id, modelLabel: frame.label, resolution: frame.resolution, usd: frame.usd, stale: frame.stale});
        const draft = o.cheaper === 0 ? draftOf(usable, rows, m.id, m.seconds) : null;
        if (draft) steps.push({kind: 'DRAFT', model: draft.id, modelLabel: draft.label, seconds: draft.seconds, resolution: draft.resolution, usd: draft.usd, stale: draft.stale});
        steps.push({kind: 'FINAL', model: m.id, modelLabel: m.label, seconds: m.seconds, resolution: m.resolution, usd: m.usd, stale: m.stale});
        if (upTo && upscaler && heightOf(m.resolution ?? '720p') < upTo) steps.push({kind: 'UPSCALE', model: upscaler.id, modelLabel: upscaler.model.label, resolution: `${upTo}p`, usd: 0, stale: false});
        const up = steps.some(x => x.kind === 'UPSCALE') ? ` · upscaled to ${upTo === 2160 ? '4K' : `${upTo}p`} free on this PC` : '';
        items.push({...base, source: 'PAID', detail: `${m.label} · ${m.seconds} s · ${m.resolution ?? 'default size'} · 1 take${frame ? ' · first frame checked first' : ''}${draft ? ' · draft first' : ''}${up}`, usd: round(steps.reduce((a, x) => a + x.usd, 0)), steps});
        continue;
      }
    }
    // 3. Free: free stock footage for real-world shots, the engine on this PC, else a motion graphic.
    const realWorld = needOf(n) !== 'BASIC';
    if (stock.length && (realWorld || !localVideo)) {items.push({...base, source: 'STOCK', detail: `Free stock footage (${stock[0].adapter.provider}, licence recorded)`, usd: 0, steps: [], stockModel: stock[0].id}); continue;}
    if (localVideo) {items.push({...base, source: 'LOCAL', detail: `Made on this PC with ${localVideo.model.label.replace(/ \(.*\)$/, '')} (free, a few minutes)`, usd: 0, steps: [], localModel: localVideo.id}); continue;}
    items.push({...base, source: 'GRAPHIC', detail: 'Drawn as a motion graphic (free)', usd: 0, steps: []});
  }
  if (!stock.length && needs.some(n => n.kind === 'VIDEO' && needOf(n) !== 'BASIC') && o.mode !== 'BEST') notes.push('Tip: a free Pexels or Pixabay key in Settings → AI adds free real-world footage.');
  return {items, notes, paidVideo: cap > 0 && videoModels.length > 0};
}
interface Choice {id: string; label: string; usd: number; seconds?: number; resolution?: string; stale: boolean; quality: Quality}
function priced(u: {adapter: {id: string; provider: string}; model: AiModel; id: string}, rows: Record<string, import('../../packages/aigen/types.js').PriceRow[]>, seconds: number, target: number | null): Choice | null {
  const secs = u.model.seconds?.length ? [...u.model.seconds].sort((a, b) => a - b).find(x => x >= seconds) ?? Math.max(...u.model.seconds) : seconds || undefined;
  const res = u.model.resolutions?.length ? (target ? [...u.model.resolutions].sort((a, b) => heightOf(a) - heightOf(b)).find(r => heightOf(r) >= target) ?? u.model.resolutions[u.model.resolutions.length - 1] : u.model.resolutions[0]) : undefined;
  const row = priceOf(rows, u.adapter.id, u.model.id, res), usd = costOf(row, {seconds: secs, images: 1});
  return usd == null ? null : {id: u.id, label: `${u.model.label} (${u.adapter.provider})${row?.estimate ? ' · estimated price' : ''}`, usd: round(usd), seconds: secs, resolution: res, stale: stale(row), quality: u.model.quality};
}
/** The owner's pinned model as it is; otherwise the cheapest whose quality meets the need (the default model when it fits). */
function pick(list: Array<{adapter: {id: string; provider: string}; model: AiModel; id: string}>, rows: any, need: Quality, seconds: number, target: number | null, preferred: string | null | undefined, pinnedRole: boolean): Choice | null {
  if (pinnedRole) return list[0] ? priced(list[0], rows, seconds, target) : null;
  return cheapest(list, rows, need, seconds, target, preferred);
}
function cheapest(list: Array<{adapter: {id: string; provider: string}; model: AiModel; id: string}>, rows: any, need: Quality, seconds: number, target: number | null, preferred?: string | null): Choice | null {
  const all = list.map(u => priced(u, rows, seconds, target)).filter((p): p is Choice => !!p), fit = all.filter(p => atLeast(p.quality, need));
  const pref = fit.find(p => p.id === preferred); if (pref) return pref;
  return (fit.length ? fit : all).sort((a, b) => a.usd - b.usd)[0] ?? null;
}
function best(list: Array<{adapter: {id: string; provider: string}; model: AiModel; id: string}>, rows: any, need: Quality, seconds: number, target: number | null, preferred?: string | null): Choice | null {
  const all = list.map(u => priced(u, rows, seconds, target)).filter((p): p is Choice => !!p), pref = all.find(p => p.id === preferred && atLeast(p.quality, need)); if (pref) return pref;
  return all.sort((a, b) => QUALITY.indexOf(b.quality) - QUALITY.indexOf(a.quality) || a.usd - b.usd)[0] ?? null;
}
function draftOf(usable: Array<{adapter: {id: string; provider: string}; model: AiModel; id: string}>, rows: any, finalId: string, seconds?: number): Choice | null {
  const [aid, ...rest] = finalId.split('/'), mid = rest.join('/'), d = usable.find(u => u.adapter.id === aid && u.model.draftOf === mid);
  return d ? priced(d, rows, seconds ?? 2, 480) : null;
}

/** Builds (or rebuilds) the card for one film version. A card with no paid item needs no approval (AUTO_FREE). */
export async function makeCard(store: Store, o: {projectId: string; filmId: string | null; variant: number; title: string; needs: AiNeed[]; tags: Record<string, string>; localVideo: boolean; plan?: unknown; cheaper?: number; mode?: Mode; preset?: string | null; resolution?: string | null; reason?: string | null; notes?: string[]}): Promise<CostCard> {
  const pa = projectAi(store, o.projectId), mode = o.mode ?? pa.mode, cheaper = o.cheaper ?? 0, preset = o.preset ?? pa.preset, resolution = o.resolution ?? pa.resolution;
  const {items, notes, paidVideo} = await route(store, o.needs, {mode, cheaper, preset: presetById(preset), tags: o.tags, models: pa.models, resolution});
  const s = aiSettings(store), total = round(items.reduce((a, i) => a + i.usd, 0)), left = round(Math.max(0, s.budget.monthlyUsd - monthSpent(store)));
  const c: CostCard = {id: randomUUID(), projectId: o.projectId, filmId: o.filmId, variant: o.variant, title: o.title, createdAt: now(), updatedAt: now(), status: total > 0 ? 'PENDING' : 'AUTO_FREE', mode, cheaper,
    items, totalUsd: total, approvedUsd: 0, budgetLeftUsd: left, perFilmUsd: s.budget.perFilmUsd, overBudget: total > Math.min(left, s.budget.perFilmUsd), notes: [...(o.notes ?? []), ...notes], extra: null, final: null, needs: o.needs, tags: o.tags, preset, localVideo: o.localVideo, resolution, plan: o.plan};
  if (total <= 0) c.freeReason = freeReason(o.reason ?? null, mode, items, paidVideo);
  if (c.overBudget) c.notes.push(`This is over your ${total > left ? `remaining monthly budget ($${left.toFixed(2)})` : `per-film limit ($${s.budget.perFilmUsd.toFixed(2)})`} — make it cheaper, use free only, or raise the budget in Settings → AI.`);
  return saveCard(store, c);
}
/** Why a version needs nothing paid, in plain words: the mode, nothing missing, or what covers each gap for free. */
function freeReason(given: string | null, mode: Mode, items: CardItem[], paidVideo: boolean): string {
  if (mode === 'FREE') return 'Free mode is on';
  if (!items.length) return given ?? 'your media cover every scene';
  const how: Record<CardItem['source'], string> = {REUSED: 'shots reused from your library', STOCK: 'free stock footage', LOCAL: 'the free engine on this PC', GRAPHIC: 'motion graphics', PAID: ''};
  const used = [...new Set(items.map(i => how[i.source]).filter(Boolean))];
  return `${given ? `${given}; ` : ''}the missing shots are covered by ${used.join(', ')}${paidVideo ? '' : ' (no paid video model is connected or chosen)'}`;
}
/** Waits (inside the film job) until the owner answers the card; returns its final state. */
export async function awaitCard(store: Store, id: string, signal: AbortSignal | undefined, onStage: (s: string) => void, what = 'the cost card'): Promise<CostCard> {
  for (;;) {
    if (signal?.aborted) throw new AppError('CANCELLED', 'Cancelled.', 409);
    const c = card(store, id);
    if (c.status === 'SUPERSEDED') {const next = cards(store, c.projectId).filter(x => x.filmId === c.filmId && x.variant === c.variant && x.status !== 'SUPERSEDED').pop(); if (next) {id = next.id; continue;}}
    if (!['PENDING', 'NEEDS_MORE'].includes(c.status)) return c;
    onStage(`Waiting for your OK on ${what} in the chat ($${(c.extra?.usd ?? c.totalUsd).toFixed(2)}) · 12 %`);
    await new Promise(r => setTimeout(r, 1500));
  }
}

// ── One paid provider step ────────────────────────────────────────────────────────────────────────────────────────
export class NotApproved extends AppError {constructor(reason: string) {super('AI_NOT_APPROVED', reason, 409);}}
const saveJob = (store: Store, j: AiJobRow) => {migrate(store); j.updatedAt = now(); store.db.prepare('INSERT INTO ai_jobs VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(j.id, j.idem, j.projectId, j.filmId, j.cardId, j.createdAt, JSON.stringify(j));};
/** Asks the owner for more than the card approved (stops the work until answered). */
async function askMore(store: Store, cardId: string, usd: number, reason: string, signal: AbortSignal | undefined, onStage: (s: string) => void) {
  const c = card(store, cardId), before = c.approvedUsd; c.status = 'NEEDS_MORE'; c.extra = {usd: round(usd), reason}; saveCard(store, c);
  const after = await awaitCard(store, cardId, signal, onStage, 'the extra cost');
  // Approved only when the approved amount actually grew by the asked amount ("Free only" / Cancel leave it unchanged).
  if (after.approvedUsd < before + usd - 0.005) throw new NotApproved(`Not approved: ${reason}`);
}
export async function paidStep(store: Store, o: {cardId: string; projectId: string; filmId: string | null; itemId: string; step: CardStep; take: number; request: GenRequest; dest: string; signal?: AbortSignal; onStage: (s: string) => void}): Promise<{path: string; mime: string; costUsd: number; actual: boolean; providerJobId: string; seed: number | null; credit: PollResult['credit']}> {
  const r = await resolveModel(o.step.model); if (!r) throw new AppError('AI_MODEL_UNKNOWN', `The model ${o.step.modelLabel} is no longer available.`, 409);
  const {adapter, model} = r, idem = `${o.cardId}:${o.itemId}:${o.step.kind}:${o.take}`;
  let j = aiJobs(store, 'idem=?', idem)[0];
  if (!j) {
    // The money guard: this step must fit inside what the owner approved.
    const spent = cardSpent(store, o.cardId), c = card(store, o.cardId);
    if (spent + o.step.usd > c.approvedUsd + 0.005) await askMore(store, o.cardId, spent + o.step.usd - c.approvedUsd, `${o.step.kind === 'FINAL' && o.take > 0 ? 'a second take' : 'one more step'} for “${o.request.prompt?.slice(0, 60) ?? 'a shot'}” (${o.step.modelLabel})`, o.signal, o.onStage);
    j = {id: randomUUID(), idem, projectId: o.projectId, filmId: o.filmId, cardId: o.cardId, createdAt: now(), adapter: adapter.id, model: model.id, label: model.label, state: 'SUBMITTING', providerJobId: null, estimateUsd: o.step.usd, costUsd: null, actual: false, attempts: 0, notCharged: false, error: null, updatedAt: now()};
    saveJob(store, j);
  }
  const ctx = await callContext(store, adapter.id, o.signal), ref = () => ({providerJobId: j.providerJobId!, model: model.id, request: o.request});
  for (;;) {
    if (j.state === 'SUCCEEDED' && j.providerJobId) {
      // Finished before (e.g. the app restarted during the download): fetch the result again, never resubmit.
      const res = await adapter.poll(ctx, ref());
      if (res.state === 'SUCCEEDED') {const file = await adapter.download(ctx, ref(), res, o.dest); return {...file, costUsd: j.costUsd ?? j.estimateUsd, actual: j.costUsd != null, providerJobId: j.providerJobId, seed: res.seed ?? null, credit: res.credit ?? null};}
    }
    if (!j.providerJobId) {
      o.onStage(`Sending “${o.request.prompt?.slice(0, 50) ?? 'the shot'}” to ${adapter.provider} · 14 %`);
      j.attempts++; saveJob(store, j);
      let sub; try {sub = await adapter.submit(ctx, {...o.request, model: model.id});}
      catch (error) {j.state = 'FAILED'; j.error = error instanceof Error ? error.message.slice(0, 300) : 'Failed'; j.notCharged = true; saveJob(store, j);
        // A refused picture teaches the model's accepted shape, so the next plate is padded to fit before it is sent.
        if (o.request.imagePath) learnLimits(store, o.step.model, error instanceof Error ? error.message : '');
        throw new AppError('AI_PROVIDER_FAILED', `${adapter.provider}: ${j.error}`, 502);}
      j.providerJobId = sub.providerJobId; j.state = 'QUEUED'; saveJob(store, j);
      if (sub.done) {const out = await finish(sub.done); if (out) return out;}
    }
    // Poll until the provider finishes (the job id is saved, so a restart resumes here).
    const started = Date.now();
    for (;;) {
      if (o.signal?.aborted) {await adapter.cancel(ctx, ref()).catch(() => {}); throw new AppError('CANCELLED', 'Cancelled.', 409);}
      let res: PollResult; try {res = await adapter.poll(ctx, ref());} catch (error) {if (error instanceof ProviderError && error.status && error.status < 500) throw new AppError('AI_PROVIDER_FAILED', `${adapter.provider}: ${error.message}`, 502); await new Promise(r => setTimeout(r, 5000)); continue;}
      if (res.state === 'QUEUED' || res.state === 'RUNNING') {
        j.state = res.state; saveJob(store, j);
        o.onStage(`${adapter.provider} is making “${o.request.prompt?.slice(0, 40) ?? 'the shot'}”${res.progress != null ? ` (${Math.round(res.progress * 100)} %)` : ''} · 15 %`);
        if (Date.now() - started > 30 * 60_000) throw new AppError('AI_PROVIDER_TIMEOUT', `${adapter.provider} did not finish within 30 minutes. It resumes from the same job if you try again (no second charge).`, 504);
        await new Promise(r => setTimeout(r, 5000)); continue;
      }
      const out = await finish(res); if (out) return out; break;
    }
  }
  async function finish(res: PollResult) {
    if (res.state === 'SUCCEEDED') {
      j.state = 'SUCCEEDED'; j.costUsd = res.costUsd ?? null; j.actual = res.costUsd != null; saveJob(store, j);
      // A real charge the provider reported becomes the model's measured price (the next card is right).
      if (j.actual && j.costUsd) {const m = recordMeasuredPrice(store, adapter.id, model.id, {usd: j.costUsd, seconds: o.request.seconds ?? o.step.seconds ?? null}); if (m && m.was != null && Math.abs(m.usd - m.was) / Math.max(m.was, 1e-6) > 0.05) o.onStage(`${model.label}: price updated from the real charge ($${m.usd} vs $${m.was}) · 15 %`);}
      const file = await adapter.download(ctx, ref(), res, o.dest);
      store.audit('AI_STEP_DONE', {projectId: o.projectId, adapter: adapter.id, model: model.id, providerJobId: j.providerJobId, usd: j.costUsd ?? j.estimateUsd, actual: j.actual});
      return {...file, costUsd: j.costUsd ?? j.estimateUsd, actual: j.actual, providerJobId: j.providerJobId!, seed: res.seed ?? o.request.seed ?? null, credit: res.credit ?? null};
    }
    j.state = res.state === 'CANCELLED' ? 'CANCELLED' : 'FAILED'; j.error = res.error?.slice(0, 300) ?? 'The provider could not make it.'; j.notCharged = !!res.notCharged; saveJob(store, j);
    // At most one automatic retry, and only when the provider did not charge.
    if (res.notCharged && j.attempts < 2) {j.providerJobId = null; j.state = 'SUBMITTING'; saveJob(store, j); return null;}
    throw new AppError('AI_PROVIDER_FAILED', `${adapter.provider}: ${j.error}`, 502);
  }
}

// ── Routes: the card's buttons ────────────────────────────────────────────────────────────────────────────────────
export const publicCard = (store: Store, c: CostCard) => ({id: c.id, filmId: c.filmId, variant: c.variant, title: c.title, status: c.status, mode: c.mode, cheaper: c.cheaper, createdAt: c.createdAt,
  items: c.items.map(i => ({id: i.id, label: i.label, kind: i.kind, source: i.source, detail: i.detail, usd: i.usd, stale: i.steps.some(s => s.stale), outcome: i.outcome ?? null})), totalUsd: c.totalUsd, approvedUsd: c.approvedUsd,
  spentUsd: round(cardSpent(store, c.id)), budgetLeftUsd: c.budgetLeftUsd, perFilmUsd: c.perFilmUsd, overBudget: c.overBudget, notes: c.notes, extra: c.extra, final: c.final, freeReason: c.freeReason ?? null});
export function registerCostCards(app: FastifyInstance, store: Store, changed: () => void) {
  const uuid = z.string().uuid();
  app.get<{Params: {id: string}}>('/api/projects/:id/cost-cards', async req => {
    const projectId = uuid.parse(req.params.id); store.project(projectId);
    const list = cards(store, projectId).filter(c => c.status !== 'SUPERSEDED' && (c.status !== 'DONE' && c.status !== 'CANCELLED' && c.status !== 'AUTO_FREE' || Date.now() - Date.parse(c.updatedAt) < 6 * 3600_000));
    return {cards: list.slice(-6).map(c => publicCard(store, c)), ...projectAi(store, projectId)};
  });
  const act = (name: string, fn: (c: CostCard) => Promise<CostCard | void> | CostCard | void) => app.post<{Params: {id: string}}>(`/api/cost-cards/:id/${name}`, async req => {
    const c = card(store, uuid.parse(req.params.id)); const out = (await fn(c)) ?? c; changed(); return publicCard(store, out);
  });
  act('approve', c => {
    if (c.status === 'NEEDS_MORE' && c.extra) {c.approvedUsd = round(c.approvedUsd + c.extra.usd); c.extra = null; c.status = 'RUNNING'; store.audit('AI_COST_EXTRA_APPROVED', {cardId: c.id, approvedUsd: c.approvedUsd}); return saveCard(store, c);}
    if (c.status !== 'PENDING') throw new AppError('COST_CARD_ANSWERED', 'This cost card was already answered.', 409);
    if (c.overBudget) throw new AppError('AI_OVER_BUDGET', 'This is over your budget. Make it cheaper, use free only, or raise the budget in Settings → AI.', 409);
    c.status = 'APPROVED'; c.approvedUsd = c.totalUsd; store.audit('AI_COST_APPROVED', {cardId: c.id, projectId: c.projectId, usd: c.totalUsd}); return saveCard(store, c);
  });
  act('cheaper', async c => {
    if (c.status !== 'PENDING') throw new AppError('COST_CARD_ANSWERED', 'This cost card was already answered.', 409);
    const next = await makeCard(store, {projectId: c.projectId, filmId: c.filmId, variant: c.variant, title: c.title, needs: c.needs, tags: c.tags, localVideo: c.localVideo, plan: c.plan, cheaper: c.cheaper + 1, mode: c.mode, preset: c.preset, resolution: c.resolution});
    c.status = 'SUPERSEDED'; saveCard(store, c); return next;
  });
  act('free', c => {if (c.status === 'NEEDS_MORE') {c.status = 'RUNNING'; c.extra = null; c.notes.push('Extra step declined — the free alternative was used.');} else {if (c.status !== 'PENDING') throw new AppError('COST_CARD_ANSWERED', 'This cost card was already answered.', 409); c.status = 'FREE_ONLY';} return saveCard(store, c);});
  act('cancel', c => {if (!['PENDING', 'NEEDS_MORE'].includes(c.status)) throw new AppError('COST_CARD_ANSWERED', 'This cost card was already answered.', 409); c.status = 'CANCELLED'; return saveCard(store, c);});
}
