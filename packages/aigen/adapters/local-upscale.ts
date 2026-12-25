import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {RESTORE_BACKEND} from '../../core/output-media.js';
import {localAdapter} from '../local.js';
/** Free upscaling on this PC (apps/server/ai-upscale.ts registers it): Real-ESRGAN through Vulkan when installed, else Lanczos. */
export default localAdapter({id: 'local-upscale', provider: 'This PC · Upscaler', roles: ['UPSCALE'],
  links: {docs: 'https://github.com/xinntao/Real-ESRGAN', pricing: 'https://github.com/xinntao/Real-ESRGAN', terms: 'https://github.com/xinntao/Real-ESRGAN/blob/master/LICENSE'},
  termsNote: 'Upscaled on this PC (Real-ESRGAN, BSD-3-Clause; or Lanczos).',
  ready: m => m.id === 'lanczos' || existsSync(resolve(RESTORE_BACKEND.exe)),
  models: [{id: 'realesrgan', label: 'Real-ESRGAN AI upscale (this PC, free)', role: 'UPSCALE', quality: 'GOOD', inputs: ['VIDEO'], resolutions: ['1080p', '1440p', '2160p'], local: true},
    {id: 'lanczos', label: 'Sharp enlarge (this PC, free, no new detail)', role: 'UPSCALE', quality: 'BASIC', inputs: ['VIDEO'], resolutions: ['1080p', '1440p', '2160p'], local: true}]});
