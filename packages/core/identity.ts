import { createHash } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ControllerIdentity {
  scheme: 'avf-local-controller-v1';
  fingerprint: string;
}

function canonicalDirectory(directory: string): string {
  // Native realpath resolves Windows junctions and case aliases before hashing.
  const canonical = realpathSync.native(resolve(directory));
  if (!statSync(canonical).isDirectory()) throw new Error('Controller identity requires existing directories.');
  return canonical;
}

/** Bind a controller to its actual data folder and the checkout that launched it. */
export function controllerIdentity(dataRoot: string, checkoutRoot: string): ControllerIdentity {
  const scheme = 'avf-local-controller-v1';
  const input = [scheme, canonicalDirectory(dataRoot), canonicalDirectory(checkoutRoot)];
  return { scheme, fingerprint: createHash('sha256').update(JSON.stringify(input)).digest('hex') };
}

// Start/stop scripts use the same implementation as the server, avoiding two
// different Windows path-normalization or hashing rules. No files are written.
function invokedAsScript() {
  try { return Boolean(process.argv[1]) && realpathSync.native(resolve(process.argv[1])) === realpathSync.native(fileURLToPath(import.meta.url)); }
  catch { return false; }
}
if (invokedAsScript()) {
  try {
    if (process.argv.length !== 5 || process.argv[2] !== '--print') throw new Error('Usage: identity.js --print <data-root> <checkout-root>');
    console.log(JSON.stringify(controllerIdentity(process.argv[3], process.argv[4])));
  } catch {
    console.error('Controller identity could not be verified. Check the configured data folder and checkout.');
    process.exitCode = 1;
  }
}
