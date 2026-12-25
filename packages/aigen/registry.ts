import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import type {AiAdapter, AiModel, PriceFile, PriceRow} from './types.js';

/**
 * The model registry. Every file in packages/aigen/adapters/ is one provider (its default export is an
 * AiAdapter) and every config/ai-prices/<adapter>.json is its default price table. Nothing else lists providers, so a new
 * model is one adapter file + one price row.
 */
let loaded: Promise<AiAdapter[]> | null = null;
export function adapters(): Promise<AiAdapter[]> {
  loaded ??= (async () => {
    const dir = join(import.meta.dirname, 'adapters'), list: AiAdapter[] = [];
    if (!existsSync(dir)) return list;
    for (const name of readdirSync(dir).sort()) {
      if (!/\.(js|ts)$/.test(name) || name.endsWith('.d.ts') || name.endsWith('.test.ts')) continue;
      try {
        const mod = await import(pathToFileURL(join(dir, name)).href) as {default?: AiAdapter};
        if (mod.default?.id && Array.isArray(mod.default.models)) list.push(mod.default);
      } catch (error) {console.warn(`[aigen] adapter ${name} could not be loaded: ${error instanceof Error ? error.message : error}`);}
    }
    return list;
  })();
  return loaded;
}
export async function adapter(id: string) {return (await adapters()).find(a => a.id === id) ?? null;}
/** Models a provider's API reported for the owner's account (read with the key check), on top of the adapter's own list. */
const discovered = new Map<string, AiModel[]>();
export const setDiscovered = (adapterId: string, models: AiModel[]) => {discovered.set(adapterId, models);};
export const modelsOf = (a: AiAdapter): AiModel[] => [...a.models, ...(discovered.get(a.id) ?? []).filter(m => !a.models.some(x => x.id === m.id))];
/** 'kling/kling-v2-1-master' → the adapter and the model. */
export async function resolveModel(globalId: string): Promise<{adapter: AiAdapter; model: AiModel} | null> {
  const [aid, ...rest] = globalId.split('/'), a = await adapter(aid), model = a ? modelsOf(a).find(m => m.id === rest.join('/')) : undefined;
  return a && model ? {adapter: a, model} : null;
}
export const globalId = (a: AiAdapter, m: AiModel) => `${a.id}/${m.id}`;

/** The default price rows shipped in config/ai-prices (the owner's edits are stored separately and win). */
export function defaultPrices(): Record<string, PriceRow[]> {
  const dir = resolve('config', 'ai-prices'), out: Record<string, PriceRow[]> = {};
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try {const f = JSON.parse(readFileSync(join(dir, name), 'utf8')) as PriceFile; if (f.adapter && Array.isArray(f.rows)) out[f.adapter] = f.rows;} catch {/* a broken file is skipped, shown as "no price" */}
  }
  return out;
}
