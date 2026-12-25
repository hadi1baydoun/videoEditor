import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {BUILTIN_PROVIDERS, parseProviderConfig, type ProviderDefinition} from '../../providers/registry.js';
import {localAdapter} from '../local.js';
/**
 * The Director LLMs in the same registry, read from the Director provider registry
 * (packages/providers/registry.ts + config/providers.json). They sign in through the Director section of the same
 * Settings page (subscriptions / plan keys), so this entry has no key field of its own.
 */
let extra: ProviderDefinition[] = []; try {extra = parseProviderConfig(JSON.parse(readFileSync(resolve('config', 'providers.json'), 'utf8')));} catch {/* no extra providers */}
const all = new Map<string, ProviderDefinition>([...BUILTIN_PROVIDERS, ...extra].map(p => [p.id, p]));
export default localAdapter({id: 'director', provider: 'Director (planning and review)', roles: ['DIRECTOR'], managedBy: 'the Director sign-ins above',
  links: {docs: 'https://opencode.ai/docs', pricing: 'https://opencode.ai/docs', terms: 'https://opencode.ai/docs'},
  termsNote: 'Directors run on your own subscriptions or plan keys; per-use API keys are labelled as such.',
  ready: () => true,
  models: [...all.values()].map(p => ({id: p.id, label: p.label, role: 'DIRECTOR' as const, quality: 'PREMIUM' as const, inputs: p.capabilities.vision ? ['TEXT' as const, 'IMAGE' as const] : ['TEXT' as const]}))});
