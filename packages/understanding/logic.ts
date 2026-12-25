export type EvidenceClass = 'TEST_FIXTURE' | 'REAL_OWNER_MEDIA';
export interface Rational {num: number; den: number}
export interface Region {space: 'source_normalized'; transformVersion: '1'; x: number; y: number; w: number; h: number}
export interface Interval {startUs: number; endUs: number}
export interface SourceDescription {
  id: string; sha256: string; path: string; durationUs: number; startTimeUs: number;
  width: number; height: number; timebase: Rational; fps: Rational; hasAudio: boolean; evidenceClass: EvidenceClass;
  timing?: {basis: 'NATIVE_DECODED_FRAME_INVENTORY'; firstPts: string; endPts: string; frameCount: number; inventorySha256: string; durationBasis: 'LAST_FRAME_DURATION' | 'STREAM_END'; variableFrameRate: boolean; frameRateBasis: 'STREAM_AVERAGE' | 'STREAM_NOMINAL' | 'FRAME_COUNT_OVER_DURATION'};
}
export interface PrivacyMask extends Interval {id: string; rect: Region}
export interface PrivacyPolicy {
  id: string; version: number; sourceSha256: string; approvalId: string | null;
  actorKind: 'OWNER' | 'TEST' | 'LOCAL_SYSTEM'; masks: PrivacyMask[]; reviewRequired: boolean;
}
export interface SamplingRequest {timeUs: number; crops?: {id: string; rect: Region}[]}
export interface FrameArtifact {
  id: string; kind: 'FRAME' | 'CROP' | 'CONTACT_SHEET'; sha256: string; bytes: number;
  width: number; height: number; parentId: string | null; requestedTimeUs: number | null;
  sourceTimeUs: number | null; ptsTicks: string | null; maskIds: string[];
  nativeFrame?: {index: number; sourceEndUs: number; selection: 'DISPLAYED_DECODED_FRAME_INTERVAL'; inventorySha256: string};
  crop: Region | null; delivery: 'LOCAL_ONLY' | 'DELIVERED'; inspection: 'NOT_INSPECTED' | 'INSPECTED';
}
export interface InspectionReceipt {
  id: string; artifactId: string; artifactSha256: string; actorKind: 'OWNER' | 'VISION_PROVIDER' | 'TEST';
  observationRef: string; readable: boolean; inspectedAtUtc: string;
}
export interface DeliveryReceipt {
  id: string; providerRequestId: string; providerCapabilityObservationId: string;
  artifactId: string; artifactSha256: string; transportedAs: 'IMAGE_CONTENT'; deliveredAtUtc: string;
}
export interface EvidenceManifest {
  schemaVersion: '1.0'; id: string; createdAtUtc: string; evidenceClass: EvidenceClass;
  source: Omit<SourceDescription, 'path'>; privacyPolicyId: string; privacyPolicyVersion: number;
  privacyApprovalStatus: 'PENDING' | 'APPROVED';
  privacyReviewRequired: boolean; artifacts: FrameArtifact[]; deliveries: DeliveryReceipt[]; inspections: InspectionReceipt[];
  coverage: {sampledFrameTimesUs: number[]; inspectedFrameTimesUs: number[]; uninspectedSpans: Interval[]; statement: string};
}
export class EvidenceError extends Error {
  code: string;
  constructor(code: string, message: string) {super(message); this.name = 'EvidenceError'; this.code = code;}
}
const fail = (code: string, message: string): never => {throw new EvidenceError(code, message);};
export function validateTime(time: number, name = 'timestamp') {
  if (!Number.isSafeInteger(time) || time < 0 || time > 12 * 60 * 60 * 1_000_000) fail('INVALID_TIME', `Invalid ${name}.`);
  return time;
}
export function validateInterval(value: Interval, durationUs: number) {
  validateTime(value.startUs); validateTime(value.endUs);
  if (value.endUs <= value.startUs || value.endUs > durationUs) fail('INVALID_RANGE', 'Expected a nonempty half-open source interval.');
  return value;
}
export function validateRegion(value: Region) {
  if (!value || value.space !== 'source_normalized' || value.transformVersion !== '1') fail('UNCALIBRATED_COORDS', 'A versioned source-normalized region is required.');
  if (![value.x, value.y, value.w, value.h].every(Number.isFinite) || value.x < 0 || value.y < 0 || value.w <= 0 || value.h <= 0 || value.x + value.w > 1 || value.y + value.h > 1) fail('INVALID_REGION', 'Region exceeds the source frame.');
  return value;
}
export function pixelRegion(region: Region, width: number, height: number) {
  validateRegion(region);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > 16384 || height > 16384) fail('INVALID_DIMENSIONS', 'Invalid source dimensions.');
  const x = Math.floor(region.x * width); const y = Math.floor(region.y * height);
  // Outward rounding protects edge pixels rather than shrinking a sensitive mask.
  return {x, y, w: Math.min(width, Math.ceil((region.x + region.w) * width)) - x, h: Math.min(height, Math.ceil((region.y + region.h) * height)) - y};
}
export function validateSource(source: SourceDescription) {
  if (!source.id || !/^[a-f0-9]{64}$/i.test(source.sha256)) fail('INVALID_SOURCE', 'Source ID and SHA-256 are required.');
  validateTime(source.durationUs, 'duration');
  if (source.durationUs < 1 || !Number.isSafeInteger(source.startTimeUs)) fail('INVALID_SOURCE', 'Source duration/start are invalid.');
  pixelRegion({space: 'source_normalized', transformVersion: '1', x: 0, y: 0, w: 1, h: 1}, source.width, source.height);
  for (const rational of [source.timebase, source.fps]) if (!Number.isSafeInteger(rational.num) || !Number.isSafeInteger(rational.den) || rational.num < 1 || rational.den < 1) fail('INVALID_TIMEBASE', 'Positive rational timebase and frame rate are required.');
  if (!['TEST_FIXTURE', 'REAL_OWNER_MEDIA'].includes(source.evidenceClass)) fail('INVALID_SOURCE', 'Evidence classification is required.');
  return source;
}
export function validatePrivacyPolicy(policy: PrivacyPolicy, source: SourceDescription, mode: 'APPROVED' | 'LOCAL_PREVIEW' = 'APPROVED') {
  if (!policy.id || !Number.isSafeInteger(policy.version) || policy.version < 1 || policy.sourceSha256 !== source.sha256) fail('STALE_PRIVACY_APPROVAL', 'Privacy policy must reference this exact source and policy version.');
  if (mode === 'LOCAL_PREVIEW') {
    if (policy.actorKind !== 'LOCAL_SYSTEM' || policy.approvalId !== null || policy.reviewRequired !== true || policy.masks.length !== 0) fail('INVALID_LOCAL_PREVIEW_POLICY', 'Local unredacted previews require LOCAL_SYSTEM, no approval, no approved masks, and mandatory privacy review.');
    return policy;
  }
  if (!policy.approvalId) fail('STALE_PRIVACY_APPROVAL', 'An explicit privacy approval is required.');
  if (policy.actorKind !== 'OWNER' && !(policy.actorKind === 'TEST' && source.evidenceClass === 'TEST_FIXTURE')) fail('INVALID_APPROVAL_ACTOR', 'A test actor cannot approve real owner-media privacy.');
  if (policy.masks.length > 64) fail('MASK_LIMIT', 'At most 64 approved masks are supported per source.');
  const ids = new Set<string>();
  for (const mask of policy.masks) {
    if (!mask.id || ids.has(mask.id)) fail('INVALID_MASK', 'Privacy mask IDs must be unique.');
    ids.add(mask.id); validateInterval(mask, source.durationUs); validateRegion(mask.rect);
  }
  return policy;
}
export function overviewSamples(durationUs: number, maximum = 12): SamplingRequest[] {
  validateTime(durationUs, 'duration');
  if (!Number.isInteger(maximum) || maximum < 1 || maximum > 48 || durationUs === 0) fail('SAMPLING_LIMIT', 'Use 1–48 overview frames of a nonempty source.');
  const count = Math.min(maximum, durationUs);
  return Array.from({length: count}, (_, index) => ({timeUs: Math.floor(index * durationUs / count)}));
}
export function windowSamples(window: Interval, durationUs: number, stepUs: number, maximum = 16): SamplingRequest[] {
  validateInterval(window, durationUs); validateTime(stepUs, 'sampling step');
  if (stepUs < 1 || !Number.isInteger(maximum) || maximum < 1 || maximum > 48) fail('SAMPLING_LIMIT', 'Invalid window sampling bounds.');
  const count = Math.ceil((window.endUs - window.startUs) / stepUs);
  if (count > maximum) fail('SAMPLING_LIMIT', 'Requested window exceeds its frame budget; narrow the window or increase the step.');
  return Array.from({length: count}, (_, i) => ({timeUs: window.startUs + i * stepUs}));
}
export function validateSampling(requests: SamplingRequest[], source: SourceDescription) {
  if (requests.length < 1 || requests.length > 48) fail('SAMPLING_LIMIT', 'Evidence requests must contain 1–48 frames.');
  const seen = new Set<number>();
  for (const request of requests) {
    validateTime(request.timeUs);
    if (request.timeUs >= source.durationUs || seen.has(request.timeUs)) fail('INVALID_TIME', 'Frame timestamps must be unique and within the source.');
    seen.add(request.timeUs);
    if ((request.crops?.length ?? 0) > 4) fail('CROP_LIMIT', 'At most four crops per sampled frame are supported.');
    const ids = new Set<string>();
    for (const crop of request.crops ?? []) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(crop.id) || ids.has(crop.id)) fail('INVALID_CROP', 'Crop IDs must be unique safe identifiers.');
      ids.add(crop.id); validateRegion(crop.rect);
    }
  }
  return [...requests].sort((a, b) => a.timeUs - b.timeUs);
}
export function coverage(durationUs: number, artifacts: FrameArtifact[]): EvidenceManifest['coverage'] {
  const sampled = [...new Set(artifacts.filter(a => a.kind === 'FRAME' && a.sourceTimeUs !== null).map(a => a.sourceTimeUs as number))].sort((a, b) => a - b);
  const inspected = [...new Set(artifacts.filter(a => a.kind === 'FRAME' && a.inspection === 'INSPECTED' && a.sourceTimeUs !== null).map(a => a.sourceTimeUs as number))].sort((a, b) => a - b);
  const gaps: Interval[] = []; let cursor = 0;
  for (const time of inspected) { if (time > cursor) gaps.push({startUs: cursor, endUs: time}); cursor = Math.max(cursor, time + 1); }
  if (cursor < durationUs) gaps.push({startUs: cursor, endUs: durationUs});
  return {sampledFrameTimesUs: sampled, inspectedFrameTimesUs: inspected, uninspectedSpans: gaps, statement: 'Only the listed exact frame points are observed. Sampling, delivery, and inspection are distinct. No intervening video interval is claimed watched; crops do not prove whole-frame inspection.'};
}
export interface EgressAuthorization {id: string; sourceSha256: string; privacyPolicyId: string; privacyPolicyVersion: number; reviewedArtifactHashes: string[]}
export function recordDelivery(manifest: EvidenceManifest, receipt: DeliveryReceipt, authorization: EgressAuthorization): EvidenceManifest {
  if (manifest.privacyApprovalStatus !== 'APPROVED') throw new EvidenceError('EGRESS_PRIVACY_PENDING', 'Local unredacted previews cannot be delivered externally; approve a privacy policy and regenerate sanitized evidence first.');
  const artifact = manifest.artifacts.find(a => a.id === receipt.artifactId);
  if (!artifact) throw new EvidenceError('INVALID_DELIVERY_RECEIPT', 'Delivery references an unknown artifact.');
  if (artifact.sha256 !== receipt.artifactSha256 || receipt.transportedAs !== 'IMAGE_CONTENT' || !receipt.providerRequestId || !receipt.providerCapabilityObservationId || !receipt.id || !Number.isFinite(Date.parse(receipt.deliveredAtUtc))) fail('INVALID_DELIVERY_RECEIPT', 'Delivery must identify actual image transport and the exact staged artifact hash.');
  if (!authorization.id || authorization.sourceSha256 !== manifest.source.sha256 || authorization.privacyPolicyId !== manifest.privacyPolicyId || authorization.privacyPolicyVersion !== manifest.privacyPolicyVersion || (manifest.privacyReviewRequired && !authorization.reviewedArtifactHashes.includes(artifact.sha256))) fail('EGRESS_NOT_APPROVED', 'Current source/privacy consent and any required image review must precede egress.');
  if (manifest.deliveries.some(r => r.id === receipt.id)) fail('DUPLICATE_RECEIPT', 'Receipt already recorded.');
  return {...manifest, artifacts: manifest.artifacts.map(a => a.id === artifact.id ? {...a, delivery: 'DELIVERED'} : a), deliveries: [...manifest.deliveries, receipt]};
}
export function recordInspection(manifest: EvidenceManifest, receipt: InspectionReceipt): EvidenceManifest {
  const artifact = manifest.artifacts.find(a => a.id === receipt.artifactId);
  if (!artifact) throw new EvidenceError('INVALID_INSPECTION_RECEIPT', 'Inspection references an unknown artifact.');
  if (artifact.sha256 !== receipt.artifactSha256 || !receipt.id || !receipt.observationRef || !Number.isFinite(Date.parse(receipt.inspectedAtUtc))) fail('INVALID_INSPECTION_RECEIPT', 'Inspection must identify the exact image hash and its observation record.');
  if (receipt.actorKind === 'TEST' && manifest.evidenceClass !== 'TEST_FIXTURE') fail('INVALID_INSPECTION_ACTOR', 'Test inspection cannot verify real owner media.');
  if (!['OWNER', 'VISION_PROVIDER', 'TEST'].includes(receipt.actorKind)) fail('INVALID_INSPECTION_ACTOR', 'Unknown inspection actor.');
  if (receipt.actorKind === 'VISION_PROVIDER' && artifact.delivery !== 'DELIVERED') fail('IMAGE_NOT_DELIVERED', 'A provider cannot inspect an image that has not been delivered.');
  if (manifest.inspections.some(r => r.id === receipt.id)) fail('DUPLICATE_RECEIPT', 'Receipt already recorded.');
  const artifacts = manifest.artifacts.map(a => a.id === artifact.id ? {...a, inspection: 'INSPECTED' as const} : a);
  return {...manifest, artifacts, inspections: [...manifest.inspections, receipt], coverage: coverage(manifest.source.durationUs, artifacts)};
}
export interface NumericFact {
  id: string; kind: 'IMAGE_OBSERVATION' | 'STRUCTURED_RESULT' | 'CAPTURE_EVENT'; subjectKey: string;
  evidenceClass: EvidenceClass;
  value: string | null; unit: string; scope: string; sourceSha256: string; artifactSha256: string;
  status: 'READABLE' | 'UNREADABLE' | 'NOT_INSPECTED' | 'CONTRADICTORY'; inspectionRecordId: string | null;
}
export interface NumericClaim {id: string; evidenceClass: EvidenceClass; text: string; subjectKey: string; value: string; unit: string; scope: string; evidenceIds: string[]}
function normalizedDecimal(value: string) {
  if (!/^-?\d{1,40}(?:\.\d{1,20})?$/.test(value)) return null;
  let [integer, fraction = ''] = value.split('.'); const negative = integer.startsWith('-');
  integer = integer.replace(/^-/, '').replace(/^0+(?=\d)/, ''); fraction = fraction.replace(/0+$/, '');
  return `${negative && (integer !== '0' || fraction) ? '-' : ''}${integer}${fraction ? `.${fraction}` : ''}`;
}
export function validateNumericClaim(claim: NumericClaim, facts: NumericFact[]) {
  const reasons = new Set<string>(); const value = normalizedDecimal(claim.value);
  if (value === null || !claim.subjectKey || !claim.unit || !claim.scope || !claim.id) reasons.add('MALFORMED_CLAIM');
  const numbers = claim.text.match(/-?\d+(?:\.\d+)?/g) ?? [];
  if (!numbers.length || numbers.some(number => normalizedDecimal(number) !== value)) reasons.add('TEXT_VALUE_MISMATCH');
  if (!claim.evidenceIds.length || new Set(claim.evidenceIds).size !== claim.evidenceIds.length) reasons.add('MISSING_EVIDENCE');
  const referenced = claim.evidenceIds.map(id => facts.find(f => f.id === id));
  for (const fact of referenced) {
    if (!fact) {reasons.add('MISSING_EVIDENCE'); continue;}
    if (fact.kind === 'CAPTURE_EVENT') reasons.add('CLICK_IS_NOT_OUTCOME');
    if (fact.evidenceClass !== claim.evidenceClass) reasons.add('EVIDENCE_CLASS_MISMATCH');
    if (fact.status !== 'READABLE') reasons.add(fact.status === 'CONTRADICTORY' ? 'CONTRADICTORY_EVIDENCE' : 'UNREADABLE_OR_UNINSPECTED');
    if (!/^[a-f0-9]{64}$/i.test(fact.sourceSha256) || !/^[a-f0-9]{64}$/i.test(fact.artifactSha256) || !fact.inspectionRecordId) reasons.add('MISSING_PROVENANCE');
    if (fact.subjectKey !== claim.subjectKey || fact.scope !== claim.scope || fact.unit !== claim.unit) reasons.add('SCOPE_OR_UNIT_MISMATCH');
    if (fact.value === null || normalizedDecimal(fact.value) !== value) reasons.add('VALUE_MISMATCH');
  }
  // Relevant contradictory observations cannot be hidden by omitting their IDs.
  for (const fact of facts.filter(f => f.subjectKey === claim.subjectKey && f.scope === claim.scope && f.kind !== 'CAPTURE_EVENT')) {
    if (fact.status === 'CONTRADICTORY' || (fact.status === 'READABLE' && (fact.unit !== claim.unit || fact.value === null || normalizedDecimal(fact.value) !== value))) reasons.add('CONTRADICTORY_EVIDENCE');
  }
  return {claimId: claim.id, status: reasons.size ? 'BLOCKED' as const : 'SUPPORTED_BY_RECORDED_FACTS' as const, reasons: [...reasons], scope: 'Deterministic fact/provenance consistency only; this validator does not read pixels or establish provider access.'};
}
export interface Candidate extends Interval {kind: 'STATIC' | 'SILENCE' | 'SCENE_CHANGE'; classification: 'HEURISTIC'; action: 'REVIEW_ONLY'; reason: string}
export function conservativeCandidates(durationUs: number, stats: {staticSpans?: Interval[]; silenceSpans?: Interval[]; sceneTimesUs?: number[]; hasAudio: boolean}): Candidate[] {
  const result: Candidate[] = [];
  for (const span of stats.staticSpans ?? []) {validateInterval(span, durationUs); result.push({...span, kind: 'STATIC', classification: 'HEURISTIC', action: 'REVIEW_ONLY', reason: 'Low visual change can be deliberate reading or explanation; no trim is authorized.'});}
  const silences = stats.hasAudio ? stats.silenceSpans ?? [] : [{startUs: 0, endUs: durationUs}];
  for (const span of silences) {validateInterval(span, durationUs); result.push({...span, kind: 'SILENCE', classification: 'HEURISTIC', action: 'REVIEW_ONLY', reason: stats.hasAudio ? 'Audio silence is not evidence of dispensable video.' : 'Source has no audio; silent tutorials remain valid and are never removed automatically.'});}
  for (const time of stats.sceneTimesUs ?? []) {validateTime(time); if (time >= durationUs) fail('INVALID_TIME', 'Scene candidate is outside the source.'); result.push({startUs: time, endUs: Math.min(durationUs, time + 1), kind: 'SCENE_CHANGE', classification: 'HEURISTIC', action: 'REVIEW_ONLY', reason: 'Pixel change does not establish task progress, success, or a mistake.'});}
  return result;
}
