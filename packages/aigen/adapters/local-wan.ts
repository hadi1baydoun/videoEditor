import {localAdapter} from '../local.js';
/** Wan (Alibaba, Apache-2.0 open weights) on this PC: not installed by this app yet — listed so the owner sees it, never called. */
export default localAdapter({id: 'local-wan', provider: 'This PC · Wan', roles: ['VIDEO'],
  links: {docs: 'https://github.com/Wan-Video/Wan2.1', pricing: 'https://github.com/Wan-Video/Wan2.1', terms: 'https://github.com/Wan-Video/Wan2.1/blob/main/LICENSE.txt'},
  termsNote: 'Wan open weights (Apache-2.0).',
  models: [{id: 'wan-2-1-1-3b', label: 'Wan 2.1 1.3B (this PC, free)', role: 'VIDEO', quality: 'BASIC', inputs: ['TEXT'], seconds: [3, 5], resolutions: ['832x480'], aspects: ['16:9', '9:16'], local: true, available: false,
    reason: 'Not installed on this PC. The app installs only LTX-Video today (Media → AI footage); Wan needs a CUDA graphics card this app does not set up.'}]});
