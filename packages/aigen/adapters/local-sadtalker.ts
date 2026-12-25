import {existsSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {localAdapter} from '../local.js';
/**
 * The free local presenter: SadTalker (Apache-2.0) animates ONE photo of the owner's own face so
 * it speaks the presenter script in the narration voice (Settings → Voice; Kokoro keeps it free). apps/server/talking-head.ts
 * registers the engine; the photo is chosen in Settings → AI → Presenter. Runs on this PC's CPU (about 3 minutes per second of video at 512 px).
 */
const root = resolve('tools', 'sadtalker');
export const sadTalkerInstalled = () => existsSync(join(root, 'venv', 'Scripts', 'python.exe')) && existsSync(join(root, 'talk.py')) && existsSync(join(root, 'source', 'inference.py'))
  && existsSync(join(root, 'models', 'SadTalker_V0.0.2_512.safetensors')) && existsSync(join(root, 'models', 'mapping_00109-model.pth.tar'));
export default localAdapter({id: 'local-sadtalker', provider: 'This PC · SadTalker', roles: ['AVATAR'],
  links: {docs: 'https://github.com/OpenTalker/SadTalker', pricing: 'https://github.com/OpenTalker/SadTalker', terms: 'https://github.com/OpenTalker/SadTalker/blob/main/LICENSE'},
  termsNote: 'Presenter made on this PC with SadTalker (Apache-2.0) from the owner’s own photo. Label it as AI-animated where platforms require.',
  ready: () => sadTalkerInstalled(),
  models: [{id: 'sadtalker-512', label: 'SadTalker presenter from your photo (this PC, free)', role: 'AVATAR', quality: 'GOOD', inputs: ['SCRIPT', 'IMAGE'], maxSeconds: 60, aspects: ['16:9', '9:16', '1:1'], local: true}]});
