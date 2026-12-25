import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {Store} from '../../packages/core/store.js';
import {presetById} from '../../packages/aigen/presets.js';
import {resolveModel} from '../../packages/aigen/registry.js';
import {priceOf, priceRows, projectAi, round, usableModels} from './ai-models.js';
import {route, type AiNeed} from './ai-cost.js';
import {preflightById} from './photo-film-preflight.js';

/**
 * "ask me each time, only what changes cost or result". When a request will use a paid model,
 * ONE short card comes first: the number of versions (films), the resolution (only those the chosen model supports, plus
 * a cheaper size + the free upscale on this PC when an upscaler is installed) and the length when it was not given — each
 * with its price. Anything the owner already said ("1 version, 720p, 15 s") or answered in the setup questions is not
 * asked again. The exact cost card follows after the Director's plan.
 */
const RES_WORD = /\b(4k|2160p|1440p|1080p|720p|480p)\b/i, VERSION_WORD = /\b([1-5])\s*(versions?|cuts?|نسخ[ةه]?)\b/i, SECONDS_WORD = /\b(\d{1,3})\s*(s|sec|secs|seconds?|ث|ثانية)\b/i;
export const resolutionFromWords = (t: string | null | undefined) => {const m = RES_WORD.exec(t ?? ''); return m ? m[1].toLowerCase().replace('2160p', '4k') : null;};
const heightOf = (r: string) => {const m = /(\d{3,4})\s*[xX×]\s*(\d{3,4})/.exec(r); if (m) return Math.min(Number(m[1]), Number(m[2])); const p = /(\d{3,4})\s*p/i.exec(r); return p ? Number(p[1]) : /4k/i.test(r) ? 2160 : 720;};
const keyOf = (h: number) => h >= 2160 ? '4k' : `${h}p`, labelOf = (h: number) => h >= 2160 ? '4K' : `${h}p`;
/** Paid-worthy AI shots a film of this length usually has (the exact list comes with the cost card). */
function syntheticNeeds(kind: 'FILM' | 'CLIP', seconds: number, aspect: AiNeed['aspect'], prompt: string): AiNeed[] {
  if (kind === 'CLIP') return [{ref: 'C1', kind: 'VIDEO', label: prompt.slice(0, 60), prompt, seconds, hero: true, subject: prompt, mood: '', aspect}];
  const n = Math.max(1, Math.min(5, Math.round(seconds / 2.4 * 0.35)));
  // The 3-4 hybrid hero shots of a film (image-to-video over the real screens) are part of its estimate.
  const hybrid = Array.from({length: seconds >= 25 ? 4 : 3}, (_, i): AiNeed => ({ref: `H${i + 1}`, kind: 'VIDEO', hybrid: true, label: `Hero motion ${i + 1}`, prompt: 'slow cinematic dolly over a real product interface', seconds: 4, hero: true, subject: 'interface', mood: 'cinematic', aspect}));
  return [...hybrid, ...Array.from({length: n}, (_, i) => ({ref: `F${i + 1}`, kind: 'VIDEO' as const, label: `AI shot ${i + 1}`, prompt: i === 0 ? 'a person using the product in a real place' : 'a real-world scene in a city street', seconds: 3, hero: i === 0, subject: i === 0 ? 'person' : 'city street', mood: '', aspect}))];
}
const Body = z.object({kind: z.enum(['FILM', 'CLIP']), text: z.string().max(20000).nullable().default(null), aspect: z.enum(['16:9', '9:16', '1:1']).default('16:9'), seconds: z.number().min(1).max(120).nullable().default(null),
  preflightId: z.string().uuid().nullable().default(null), auto: z.boolean().default(false), answers: z.array(z.object({key: z.string(), option: z.number()}).passthrough()).max(6).default([])}).strict();
export function registerAiChoices(app: FastifyInstance, store: Store) {
  app.post<{Params: {id: string}}>('/api/projects/:id/ai-choices', async req => {
    const projectId = z.string().uuid().parse(req.params.id), b = Body.parse(req.body); store.project(projectId);
    return aiChoices(store, projectId, b);
  });
}
/**
 * Whether the choices card is needed, and its prices. Every film counts — of the owner's media or from scratch — because
 * either can have paid AI shots. "Decide for me" (auto) answers only the creative setup questions, never money or
 * quality: versions, resolution and length are asked unless the owner's own words already state them.
 */
export async function aiChoices(store: Store, projectId: string, input: z.input<typeof Body>) {
  {const b = Body.parse(input);
    const pa = projectAi(store, projectId), pre = b.preflightId ? preflightById(store, projectId, b.preflightId) : null;
    // The chosen video model is never dropped silently. Not connected → the card says so before anything starts;
    // no price at all (none listed, none on its model page, no priced sibling) → the card asks the owner for it.
    const chosen = pa.mode !== 'FREE' ? pa.models.VIDEO ?? null : null;
    if (chosen) {
      const hit = (await usableModels(store)).find(u => u.id === chosen);
      if (!hit) return {needed: true, ask: {versions: false, resolution: false, length: false}, model: chosen.split('/').slice(1).join('/'), blocked: 'Your chosen video model is not connected now, so it cannot make any shot. Reconnect it in Settings → AI & Models, or continue — missing shots are then made free (reused, free stock or motion graphics).'};
      if (!priceOf(priceRows(store), hit.adapter.id, hit.model.id)) return {needed: true, ask: {versions: false, resolution: false, length: false}, model: `${hit.model.label} (${hit.adapter.provider})`,
        needsPrice: {adapter: hit.adapter.id, model: hit.model.id, label: hit.model.label, provider: hit.adapter.provider, pricing: hit.adapter.links?.pricing ?? null},
        note: `${hit.adapter.provider} lists no price for ${hit.model.label}. Type its price per second (from the provider's price page) to use it — or continue, and missing shots are made free.`};
    }
    const text = [b.text, pre?.instruction].filter(Boolean).join('\n');
    // What the owner already said (message words, or an answered setup question) is not asked again.
    const answered = (key: string) => !b.auto && b.answers.some(a => a.key === key);
    const versionsGiven = b.kind === 'CLIP' ? 1 : VERSION_WORD.exec(text) ? Number(VERSION_WORD.exec(text)![1]) : answered('VERSIONS') ? -1 : null;
    const secondsGiven = SECONDS_WORD.exec(text) ? Number(SECONDS_WORD.exec(text)![1]) : b.kind === 'FILM' && answered('GOAL') ? -1 : b.kind === 'CLIP' && b.seconds ? null : null;
    const resolutionGiven = resolutionFromWords(text);
    const aspect = (pre?.aspect === '9:16' ? '9:16' : pre?.aspect === '1:1' ? '1:1' : b.aspect) as AiNeed['aspect'], prompt = b.text?.slice(0, 300) ?? 'a scene';
    const lengths = b.kind === 'CLIP' ? [2, 3, 5] : [10, 15, 30], baseLen = secondsGiven && secondsGiven > 0 ? secondsGiven : b.kind === 'CLIP' ? (b.seconds ?? 3) : 15;
    const opts = {mode: pa.mode, cheaper: 0, preset: presetById(pa.preset), tags: {}, models: pa.models};
    // Which paid video model this request would use, and the sizes it supports.
    const probe = await route(store, syntheticNeeds(b.kind, baseLen, aspect, prompt), {...opts, resolution: '720p'});
    const paid = probe.items.find(i => i.source === 'PAID'), final = paid?.steps.find(s => s.kind === 'FINAL');
    if (!paid || !final) return {needed: false, given: {versions: versionsGiven, seconds: secondsGiven, resolution: resolutionGiven}, notes: probe.notes};
    const model = (await resolveModel(final.model))!.model, upscaler = (await usableModels(store)).some(u => u.model.role === 'UPSCALE' && u.model.local);
    const heights = [...new Set((model.resolutions?.length ? model.resolutions : ['720p']).map(heightOf))].sort((x, y) => x - y);
    const resolutions = heights.map(h => ({key: keyOf(h), label: labelOf(h), upscaled: false}));
    if (upscaler) for (const h of [1080, 2160]) if (!heights.includes(h) || heights.some(x => x < h)) {const from = [...heights].reverse().find(x => x < h && x >= 720); if (from) resolutions.push({key: `${keyOf(h)}-up`, label: `${labelOf(h)} · made at ${labelOf(from)}, upscaled free on this PC`, upscaled: true});}
    const prices: Record<string, Record<string, number>> = {};
    for (const r of resolutions) {prices[r.key] = {}; for (const L of lengths) {const out = await route(store, syntheticNeeds(b.kind, L, aspect, prompt), {...opts, resolution: r.key}); prices[r.key][String(L)] = round(out.items.reduce((a, i) => a + i.usd, 0));}}
    const ask = {versions: b.kind === 'FILM' && versionsGiven === null, resolution: !resolutionGiven || !resolutions.some(r => r.key === resolutionGiven), length: secondsGiven === null && b.kind === 'FILM'};
    const needed = ask.versions || ask.resolution || ask.length;
    return {needed, ask, given: {versions: versionsGiven, seconds: secondsGiven, resolution: resolutionGiven}, model: final.modelLabel, resolutions, lengths, versions: [1, 2, 3], prices, baseLength: baseLen,
      note: b.kind === 'FILM' ? 'Prices per version are estimates from a typical film of that length; the exact cost card comes after the plan.' : 'The exact cost card comes next.'};
  }
}
