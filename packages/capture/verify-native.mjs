// Focused fallback for Node 24's native TypeScript stripping when the build tool is unavailable.
// It changes only missing local .js source imports under packages/capture into .ts.
import {registerHooks} from 'node:module';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
registerHooks({resolve(specifier,context,nextResolve){try{return nextResolve(specifier,context);}catch(error){if(error.code!=='ERR_MODULE_NOT_FOUND'||!specifier.endsWith('.js')||!context.parentURL)throw error;const url=new URL(specifier,context.parentURL);if(!url.pathname.includes('/packages/capture/'))throw error;url.pathname=url.pathname.slice(0,-3)+'.ts';if(!existsSync(fileURLToPath(url)))throw error;return nextResolve(url.href,context);}}});
