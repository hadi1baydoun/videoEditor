import {randomUUID} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {Store} from '../../packages/core/store.js';
import {contained, run, tools} from '../../packages/core/media.js';
import {resolveModel} from '../../packages/aigen/registry.js';
import {migrateAi} from './ai-models.js';

/**
 * What picture an image-to-video model accepts — the aspect range
 * and the smallest side — read from the model's own record when its adapter declares it, plus what the model's provider
 * said in a refusal (learned once per model, so the next film fits before it is sent). The screenshot is never stretched:
 * it is padded with the brand's dark stage to the nearest accepted shape, and a strip too thin to hold a card is skipped.
 */
export interface ImageLimits {minAspect: number; maxAspect: number; minWidth: number; minHeight: number}
const DEFAULT: ImageLimits = {minAspect: 0, maxAspect: Infinity, minWidth: 0, minHeight: 0};
const read = (store: Store): Record<string, Partial<ImageLimits>> => {migrateAi(store); const r = store.db.prepare("SELECT json FROM ai_state WHERE key='image-limits'").get() as {json: string} | undefined; return r ? JSON.parse(r.json) : {};};
const write = (store: Store, v: Record<string, Partial<ImageLimits>>) => store.db.prepare("INSERT INTO ai_state VALUES('image-limits',?) ON CONFLICT(key) DO UPDATE SET json=excluded.json").run(JSON.stringify(v));

export async function imageLimits(store: Store, modelId: string | null | undefined): Promise<ImageLimits> {
  if (!modelId) return DEFAULT;
  const own = (await resolveModel(modelId))?.model.imageInput ?? {}, learned = read(store)[modelId] ?? {};
  return {...DEFAULT, ...own, ...learned};
}
/** Reads a provider refusal ("aspect ratio 2.84 is outside 0.40-2.50", "height must be at least 300") into the model's limits. */
export function learnLimits(store: Store, modelId: string, text: string): boolean {
  const t = text.replace(/[–—]/g, '-'), got: Partial<ImageLimits> = {}, low = t.toLowerCase();
  // The range after the word "aspect" ("between 0.40 and 2.50", "0.4-2.5", "from 0.4 to 2.5").
  const at = low.indexOf('aspect'), range = at >= 0 ? /(\d+(?:\.\d+)?)\s*(?:-|to|and)\s*(\d+(?:\.\d+)?)/.exec(low.slice(at, at + 160)) : null;
  if (range) {const a = Number(range[1]), b = Number(range[2]); if (a > 0 && b > a && b < 20) {got.minAspect = a; got.maxAspect = b;}}
  // A smallest side: "<height|width|side> … at least / >= / minimum N" (either order).
  const side = (word: string) => {
    const m = new RegExp(`(?:${word})[^0-9.]{0,40}?(?:at least|>=|≥|minimum(?: of)?|min\\.?)\\s*(\\d{2,5})`).exec(low) ?? new RegExp(`(?:at least|>=|≥|minimum(?: of)?)\\s*(\\d{2,5})\\s*(?:px|pixels)?\\s*(?:in\\s+)?(?:${word})`).exec(low);
    return m ? Number(m[1]) : null;};
  const h = side('height|tall'), w = side('width|wide'), any = side('side|dimension|resolution');
  if (h) got.minHeight = h; if (w) got.minWidth = w; if (any) {got.minHeight = Math.max(got.minHeight ?? 0, any); got.minWidth = Math.max(got.minWidth ?? 0, any);}
  if (!Object.keys(got).length) return false;
  const all = read(store); all[modelId] = {...all[modelId], ...got}; write(store, all);
  store.audit('AI_IMAGE_LIMITS_LEARNED', {model: modelId, ...got});
  return true;
}
const ratio = (a: string) => {const [w, h] = a.split(':').map(Number); return w > 0 && h > 0 ? w / h : 16 / 9;};
/**
 * The padded canvas for a w×h screenshot: the request's aspect when the model accepts it (clamped into its range), and at
 * least its smallest side (the screenshot is scaled up at most 2×, never stretched). fill = the share of the canvas that
 * is the real screen; under 30 % (a toolbar strip) it is not worth a paid plate.
 */
export function plateShape(w: number, h: number, aspect: string, l: ImageLimits): {ok: true; W: number; H: number; scale: number; fill: number} | {ok: false; why: string} {
  if (w < 32 || h < 32) return {ok: false, why: 'the picture is too small'};
  const target = Math.min(Math.max(ratio(aspect), l.minAspect || 0), Number.isFinite(l.maxAspect) ? l.maxAspect : Infinity);
  let W = w, H = h; if (W / H > target) H = Math.round(W / target); else W = Math.round(H * target);
  const up = Math.max(1, (l.minWidth || 0) / W, (l.minHeight || 0) / H);
  if (up > 2.0001) return {ok: false, why: `the screen is too small for this model (it needs at least ${l.minWidth || l.minHeight} px)`};
  const fill = (w * h) / (W * H);
  if (fill < 0.3) return {ok: false, why: `the screen is a thin strip (${w}×${h}) — padded to the model's shape it would fill only ${Math.round(fill * 100)} %`};
  return {ok: true, W: Math.ceil(W * up / 2) * 2, H: Math.ceil(H * up / 2) * 2, scale: up, fill};
}
/** The padded copy (centred on the dark stage colour) in staging, ready for the provider. */
export async function padPlate(store: Store, input: string, shape: {W: number; H: number; scale: number}, stage: string, signal?: AbortSignal): Promise<string> {
  const t = await tools(), dir = join(store.root, 'staging'); await mkdir(dir, {recursive: true}); await contained(store.root, dir);
  const out = join(dir, `plate-in-${randomUUID()}.png`), colour = /^#[0-9a-f]{6}$/i.test(stage) ? `0x${stage.slice(1)}` : '0x070b14';
  await run(t.ffmpeg, ['-v', 'error', '-i', input, '-frames:v', '1', '-vf', `scale=iw*${shape.scale.toFixed(4)}:ih*${shape.scale.toFixed(4)}:flags=lanczos,pad=${shape.W}:${shape.H}:(ow-iw)/2:(oh-ih)/2:color=${colour}`, '-y', out], {signal});
  return out;
}
