import {existsSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {localAdapter} from '../local.js';
/** The local video engine (apps/server/videogen.ts registers it): OpenVINO GenAI + LTX-Video 2B int8, installed by the owner in Media → AI footage. */
const root = resolve('tools', 'videogen');
export default localAdapter({id: 'local-ltx', provider: 'This PC · LTX-Video', roles: ['VIDEO'],
  links: {docs: 'https://huggingface.co/Lightricks/LTX-Video', pricing: 'https://huggingface.co/Lightricks/LTX-Video', terms: 'https://huggingface.co/Lightricks/LTX-Video'},
  termsNote: 'Made on this PC with LTX-Video (Lightricks). LTXV licence: AI-generated content must be labelled as such.',
  ready: () => existsSync(join(root, 'venv', 'Scripts', 'python.exe')) && existsSync(join(root, 'models', 'ltx-video-int8', 'model_index.json')),
  models: [{id: 'ltx-video-2b', label: 'LTX-Video 2B (this PC, free)', role: 'VIDEO', quality: 'BASIC', inputs: ['TEXT'], seconds: [2, 3, 4, 5], maxSeconds: 5, resolutions: ['512x288', '768x448'], aspects: ['16:9', '9:16', '1:1'], local: true}]});
