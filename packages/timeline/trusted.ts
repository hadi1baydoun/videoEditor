import {validateCaptionTrack} from '../audio/captions.js';
import {regionSchema} from './schemas.js';
import type {CompileContext, TimelineSource, TrustedCaptionTrack, TrustedPrivacyMask, TrustedSeries} from './types.js';
type Fail = (code: string, message: string) => never;
const digest = /^[a-f0-9]{64}$/i;
const textValid = (s: string, max = 180) => typeof s === 'string' && s.length > 0 && s.length <= max && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s);
export function decimal(value: string) {
  const replaced = value.replace(/[\u0660-\u0669\u06f0-\u06f9]/gu, char => String(char.charCodeAt(0) - (char.charCodeAt(0) >= 0x6f0 ? 0x6f0 : 0x660))).replace('٫', '.');
  if (!/^-?\d+(?:\.\d+)?$/.test(replaced)) return null;
  const [integer, fraction = ''] = replaced.split('.'), negative = integer.startsWith('-'), whole = integer.replace(/^-/, '').replace(/^0+(?=\d)/, ''), tail = fraction.replace(/0+$/, '');
  return `${negative && (whole !== '0' || tail) ? '-' : ''}${whole}${tail ? `.${tail}` : ''}`;
}
export function validateTrustedData(context: CompileContext, sources: TimelineSource[], evidenceClass: 'TEST_FIXTURE' | 'REAL_OWNER_MEDIA', approvedTexts: Map<string, string>, fail: Fail, prohibited: RegExp) {
  const actor = (kind: string) => kind === 'OWNER' || kind === 'TEST' && evidenceClass === 'TEST_FIXTURE';
  const claims = new Map((context.claims ?? []).filter(c => approvedTexts.has(c.claim.id)).map(c => [c.claim.id, c.claim]));
  const series = new Map<string, TrustedSeries>(), captions = new Map<string, TrustedCaptionTrack>();
  if ((context.series?.length ?? 0) > 24 || (context.captionTracks?.length ?? 0) > 100) fail('RESOURCE_LIMIT', 'Too many trusted series or caption tracks.');
  for (const item of context.series ?? []) {
    if (!item.id || series.has(item.id) || !item.approvalId || !actor(item.actorKind) || item.evidenceClass !== evidenceClass || !digest.test(item.artifactSha256) || !item.inspectionRecordId || ![item.label, item.unit, item.scope, item.sourceLabel].every(s => textValid(s) && !prohibited.test(s)) || !item.sourceHashes.length || item.sourceHashes.length > 20 || item.sourceHashes.some(hash => !sources.some(s => s.sha256 === hash)) || item.points.length < 2 || item.points.length > 12) fail('MISSING_EVIDENCE', 'Chart data requires an approved, inspected and bounded source-bound series.');
    for (const point of item.points) {
      const claim = claims.get(point.claimId), number = Number(decimal(point.value));
      if (!textValid(point.label, 40) || prohibited.test(point.label) || decimal(point.value) === null || !Number.isFinite(number) || Math.abs(number) > 1e12 || !claim || claim.unit !== item.unit || claim.scope !== item.scope || decimal(claim.value) !== decimal(point.value)) fail('MISSING_EVIDENCE', 'Every chart point must match a validated claim with the same value, unit and scope.');
    }
    series.set(item.id, {...structuredClone(item), points: item.points.map(point => ({...point, value: decimal(point.value)!}))});
  }
  for (const item of context.captionTracks ?? []) {
    if (!item.id || captions.has(item.id) || !item.approvalId || !actor(item.actorKind) || item.evidenceClass !== evidenceClass || !digest.test(item.audioSha256) || !Number.isSafeInteger(item.audioDurationUs) || item.audioDurationUs < 1 || item.track.audioId !== item.audioAssetId || item.track.audioSha256 !== item.audioSha256 || item.track.audioDurationUs !== item.audioDurationUs || !/^[a-f0-9-]{36}$/i.test(item.audioAssetId)) fail('MISSING_EVIDENCE', 'Captions require exact approved measured audio metadata.');
    try {validateCaptionTrack(item.track);} catch {fail('INVALID_CAPTION_ALIGNMENT', 'The caption track does not pass measured alignment and readability validation.');}
    if (evidenceClass === 'REAL_OWNER_MEDIA' && (item.track.provenance.kind === 'TEST_FIXTURE' || !item.shapingReviewed || item.track.translation && !item.track.translation.approvalId)) fail('MISSING_EVIDENCE', 'Real captions require non-fixture measured timing, reviewed shaping and approved translations.');
    if (item.claimIds.some(id => !claims.has(id)) || prohibited.test(item.track.displayText)) fail('MISSING_EVIDENCE', 'Caption factual references are missing or prohibited.');
    const allowed = new Set(item.claimIds.map(id => decimal(claims.get(id)!.value)));
    const numbers = item.track.cues.flatMap(c => c.text.match(/-?\p{Nd}+(?:[.٫]\p{Nd}+)?/gu) ?? []);
    if (numbers.some(n => !allowed.has(decimal(n)))) fail('MISSING_EVIDENCE', 'Numeric caption text needs matching validated factual claim references.');
    captions.set(item.id, structuredClone(item));
  }
  return {series, captions, claims};
}
export function validateRenderMask(mask: TrustedPrivacyMask, fail: Fail) {
  if (mask.mode !== undefined && mask.mode !== 'OPAQUE' && mask.mode !== 'BLUR') fail('INVALID_PRIVACY_MASK', 'Unknown privacy mode.');
  if (mask.mode === 'BLUR') {if (!Number.isInteger(mask.blurRadiusPx) || mask.blurRadiusPx! < 12 || mask.blurRadiusPx! > 96) fail('INVALID_PRIVACY_MASK', 'An approved blur radius between twelve and ninety-six source pixels is required.');}
  else if (mask.blurRadiusPx !== undefined) fail('INVALID_PRIVACY_MASK', 'An opaque mask cannot carry a blur override.');
  if (!mask.keyframes) return;
  if (mask.keyframes.length < 2 || mask.keyframes.length > 128 || mask.keyframes[0].sourceTimeUs !== mask.startUs || mask.keyframes.at(-1)!.sourceTimeUs !== mask.endUs) fail('INVALID_PRIVACY_TRACK', 'A reviewed privacy path must cover its complete source interval.');
  for (const [index, key] of mask.keyframes.entries()) {
    if (!Number.isSafeInteger(key.sourceTimeUs) || index > 0 && key.sourceTimeUs <= mask.keyframes[index - 1].sourceTimeUs || !regionSchema.safeParse(key.rect).success) fail('INVALID_PRIVACY_TRACK', 'Privacy path times and regions must be strictly ordered and valid.');
    if (key.rect.x < mask.rect.x || key.rect.y < mask.rect.y || key.rect.x + key.rect.w > mask.rect.x + mask.rect.w + 1e-9 || key.rect.y + key.rect.h > mask.rect.y + mask.rect.h + 1e-9) fail('INVALID_PRIVACY_TRACK', 'Every tracked region must stay inside the conservative region used for evidence masking.');
  }
}
