import type {AiAdapter, AiModel, GenRequest, KeyCheck} from './types.js';
/**
 * Adapters whose work runs on this PC through the app's own engines. The server registers each engine once at start
 * (registerLocalEngine); the film logic only ever calls runLocal(model id, …) — no engine is named in it.
 */
export function localAdapter(o: Omit<AiAdapter, 'checkKey' | 'submit' | 'poll' | 'download' | 'cancel' | 'key' | 'free'> & {models: AiModel[]}): AiAdapter {
  const local = (): never => {throw new Error('This model runs on this PC through the app itself.');};
  return {key: {kind: 'NONE'}, free: true, checkKey: async (): Promise<KeyCheck> => ({state: 'CONNECTED', detail: 'Runs on this PC'}), submit: async () => local(), poll: async () => local(), download: async () => local(), cancel: async () => {}, ...o};
}
export interface LocalRun {projectId: string; signal?: AbortSignal; onStage: (s: string) => void; tags?: Record<string, string>; inputPath?: string; targetHeight?: number}
/** A local engine: makes the result and returns it (video engines: the imported footage record; upscalers: the new file path). */
export type LocalEngine = (model: AiModel, req: GenRequest, run: LocalRun) => Promise<unknown>;
const engines = new Map<string, LocalEngine>();
export const registerLocalEngine = (adapterId: string, engine: LocalEngine) => {engines.set(adapterId, engine);};
export async function runLocal(globalId: string, model: AiModel, req: GenRequest, run: LocalRun): Promise<unknown> {
  const engine = engines.get(globalId.split('/')[0]); if (!engine) throw new Error(`${model.label} is not set up on this PC.`);
  return engine(model, req, run);
}
