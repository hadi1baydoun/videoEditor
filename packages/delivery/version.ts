import {AppError, compilePlan} from '../core/contracts.js';
import {getApprovedProduction} from '../core/production.js';
import {getVersionCompileContext} from '../core/trust.js';
import type {Store} from '../core/store.js';
import {applyApprovedProduction} from '../timeline/production.js';
import {getVersionBrand} from '../core/brand.js';
import {contentHash} from '../timeline/compile.js';

export function compileDeliveryVersion(store: Store, projectId: string, versionId: string) {
  const version = store.version(projectId, versionId), sources = store.sources(projectId);
  const context = getVersionCompileContext(store, projectId, versionId), production = getApprovedProduction(store, projectId, versionId);
  const compiled = applyApprovedProduction(compilePlan(version.plan, sources, context), production, sources, context);
  const brand = getVersionBrand(store, projectId, versionId);
  const masterManifest = (version.qa as {operationManifest?: {productionArtifactHash?: string; brandHash?: string}} | null)?.operationManifest;
  if ((masterManifest?.productionArtifactHash ?? null) !== (compiled.manifest.productionArtifactHash ?? null)) throw new AppError('STALE_PRODUCTION', 'Production audio or captions differ from the exact approved master. Render and review a new version before deriving delivery files.', 409);
  if ((masterManifest?.brandHash ?? null) !== (brand ? contentHash((({badge: _badge, ...identity}) => identity)(brand)) : null)) throw new AppError('STALE_BRAND_RENDER', 'The exact approved master does not match its version-bound brand snapshot.', 409);
  return {version, sources, compiled, production, brand};
}
