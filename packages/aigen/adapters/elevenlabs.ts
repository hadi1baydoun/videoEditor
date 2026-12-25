import {ProviderError, jsonCall, keyCheckFrom} from '../http.js';
import type {AiAdapter} from '../types.js';

/**
 * ElevenLabs — narration voices (elevenlabs.io/docs/api-reference). The narration itself runs through the app's voice engine
 * (packages/voice/tts/elevenlabs.ts), which reads this same key; the key check is GET /v1/user (account and character
 * quota) — never a generation.
 */
const API = 'https://api.elevenlabs.io/v1';
const adapter: AiAdapter = {
  id: 'elevenlabs', provider: 'ElevenLabs', roles: ['VOICE'], envKey: 'ELEVENLABS_API_KEY', company: {id: 'elevenlabs', name: 'ElevenLabs'},
  links: {docs: 'https://elevenlabs.io/docs/api-reference', pricing: 'https://elevenlabs.io/pricing/api', terms: 'https://elevenlabs.io/terms-of-use', keys: 'https://elevenlabs.io/app/settings/api-keys'},
  termsNote: 'Voices follow the ElevenLabs terms; use only voices you own or are licensed to use.',
  key: {kind: 'API_KEY', label: 'ElevenLabs API key', hint: 'elevenlabs.io → Settings → API keys.'},
  models: [{id: 'voices', label: 'ElevenLabs voices (narration)', role: 'VOICE', quality: 'PREMIUM', inputs: ['SCRIPT']}],
  async checkKey(ctx) {
    try {
      const out = await jsonCall<{subscription?: {character_count?: number; character_limit?: number}}>(ctx, `${API}/user`, {headers: {'xi-api-key': ctx.key ?? ''}, timeoutMs: 15_000});
      const s = out.subscription, left = s?.character_limit != null && s.character_count != null ? s.character_limit - s.character_count : null;
      return left != null && left <= 0 ? {state: 'NO_CREDIT', detail: 'No characters left this month.'} : {state: 'CONNECTED', credit: left != null ? `${left.toLocaleString()} characters left` : null};
    } catch (error) {return keyCheckFrom(error);}
  },
  async submit() {throw new ProviderError('Narration runs through the voice engine.');},
  async poll() {throw new ProviderError('Narration runs through the voice engine.');},
  async download() {throw new ProviderError('Narration runs through the voice engine.');},
  async cancel() {},
};
export default adapter;
