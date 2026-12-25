import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import type {Quality} from './types.js';

/**
 * PRESETS: named looks the owner picks in one tap (or the Director picks from the brief). Each is a data file
 * in config/presets/: the expert prompt template (camera, lens, light, motion, grade), the model class it needs, the edit
 * grammar and the Round 6 style family it maps to. Adding one = one JSON file.
 */
export interface Preset {
  id: string; label: string; idea: string; family: string;
  prompt: {camera: string; lens: string; light: string; motion: string; grade: string};
  models: {video: Quality; image: Quality};
  grammar: {shotSeconds: number; cuts: string; pace: string; aiShots: string};
  presenter?: boolean;
}
let cache: {at: number; list: Preset[]} | null = null;
export function presets(): Preset[] {
  if (cache && Date.now() - cache.at < 10_000) return cache.list;
  const dir = resolve('config', 'presets'), list: Preset[] = [];
  if (existsSync(dir)) for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.json')) continue;
    try {const p = JSON.parse(readFileSync(join(dir, name), 'utf8')) as Preset; if (p.id && p.label && p.prompt) list.push(p);} catch {/* a broken file is skipped */}
  }
  cache = {at: Date.now(), list}; return list;
}
export const presetById = (id: string | null | undefined) => id ? presets().find(p => p.id === id) ?? null : null;
/** The preset of a style family (the first one mapped to it). */
export const presetForFamily = (family: string | null | undefined) => family ? presets().find(p => p.family === family) ?? null : null;
