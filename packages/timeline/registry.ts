import {z} from 'zod';
import {operationSchemas, REGISTRY_VERSION, type OperationName} from './schemas.js';

const unsupported = {
  'privacy.auto_track': 'Automatic tracking inference is unavailable. privacy.track_region executes a complete externally reviewed source-time path.',
  'execute.shell': 'Runtime plans cannot execute shell commands or arbitrary code.',
} as const;

export function operationRegistry() {
  return {
    version: REGISTRY_VERSION,
    operations: Object.entries(operationSchemas).map(([name, schema]) => ({
      name, version: 1, status: 'IMPLEMENTED' as const,
      verificationStatus: 'AWAITING_CONSOLIDATED_SUITE' as const,
      schema: z.toJSONSchema(schema, {target: 'draft-2020-12'}),
      output: name.startsWith('source.') ? 'SOURCE_MAP' : name.startsWith('transition.') ? 'EXPLICIT_TIMELINE_OVERLAP' : 'COMPOSITION_LAYER',
      costClass: 'LOCAL_CPU', cancellation: 'SHARED_RENDER_ABORT_SIGNAL',
      idempotency: 'SHA256_OF_VERSION_PARAMETERS_DEPENDENCIES_SOURCE_HASHES_AND_TRUSTED_CONTEXT',
      dependencyContract: 'Unique IDs, existing dependencies, acyclic graph, and producer references included in declared dependencies.',
      constraints: ['No code, shell expressions, HTML, remote assets or model-granted approvals.', 'Half-open intervals; bounded duration, output safe area and calibrated source coordinates.', ...(name === 'privacy.mask' ? ['Only policies supplied by trusted controller context can authorize a mask; policy masks are injected even if a plan omits their operation.'] : [])],
      failureCodes: ['INVALID_OPERATION', 'UNSUPPORTED_OPERATION', 'INVALID_DEPENDENCY', 'DEPENDENCY_CYCLE', 'INVALID_SOURCE_RANGE', 'INVALID_OVERLAY_RANGE', 'UNCALIBRATED_COORDS', 'MISSING_EVIDENCE', 'STALE_APPROVAL', 'LAYOUT_OVERFLOW'],
    })),
    unsupported: Object.entries(unsupported).map(([name, reason]) => ({name, status: 'UNSUPPORTED' as const, reason})),
  };
}
export function isOperationName(value: string): value is OperationName {return Object.hasOwn(operationSchemas, value);}
export function unsupportedReason(value: string) {return unsupported[value as keyof typeof unsupported] ?? 'This operation has no registered executable implementation.';}
