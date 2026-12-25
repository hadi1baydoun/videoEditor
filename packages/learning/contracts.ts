import { z } from 'zod';

export const platform = z.enum(['YOUTUBE', 'FACEBOOK', 'INSTAGRAM', 'TIKTOK', 'X']);
export type Platform = z.infer<typeof platform>;
export const contentType = z.enum(['TUTORIAL', 'INTRODUCTION', 'STRATEGY_DEMO', 'OTHER']);
const uuid = z.string().uuid(), hash = z.string().regex(/^[a-f0-9]{64}$/), timestamp = z.string().datetime({ offset: true });
export const metricNames = ['views', 'impressions', 'watchTimeSeconds', 'averageViewDurationSeconds', 'clicks', 'ctr', 'likes', 'comments', 'shares', 'saves'] as const;
export type MetricName = typeof metricNames[number];
const numeric = z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const definition = z.object({ id: z.string().trim().min(1).max(100), version: z.string().trim().min(1).max(80),
  description: z.string().trim().min(5).max(1000), unit: z.enum(['COUNT', 'SECONDS', 'FRACTION']),
  denominator: z.string().trim().min(1).max(200).nullable(), source: z.string().trim().min(1).max(500) }).strict();
export type MetricDefinition = z.infer<typeof definition>;
const count = numeric.int().nullable().default(null), seconds = numeric.nullable().default(null);
const baseObservation = z.object({
  schemaVersion: z.literal('1.0'), platform, postId: z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/), publicationId: uuid,
  exportId: uuid, exportHash: hash, versionId: uuid, publishedAt: timestamp,
  windowStart: timestamp, windowEnd: timestamp, observedAt: timestamp, sourceReport: z.string().trim().min(1).max(200),
  views: count, impressions: count, watchTimeSeconds: seconds, averageViewDurationSeconds: seconds,
  clicks: count, ctr: numeric.max(1).nullable().default(null), likes: count, comments: count, shares: count, saves: count,
  definitions: z.partialRecord(z.enum(metricNames), definition),
  denominators: z.partialRecord(z.enum(metricNames), numeric.int().nullable()).default({}),
  retentionPoints: z.array(z.object({ positionSeconds: numeric, ratio: numeric.max(100), denominator: numeric.int().positive().nullable() }).strict()).max(200).default([]),
  retentionDefinition: definition.nullable().default(null),
}).strict();
export const observationInput = baseObservation.superRefine((value, ctx) => {
  for (const metric of metricNames) {
    const expected = metric === 'ctr' ? 'FRACTION' : metric.endsWith('Seconds') ? 'SECONDS' : 'COUNT';
    if (value[metric] !== null && !value.definitions[metric]) ctx.addIssue({ code: 'custom', path: ['definitions', metric], message: `A source-specific definition is required for ${metric}` });
    if (value.definitions[metric] && value.definitions[metric]?.unit !== expected) ctx.addIssue({ code: 'custom', path: ['definitions', metric, 'unit'], message: `Use ${expected} for ${metric}` });
    if (value.denominators[metric] !== undefined && value.denominators[metric] !== null && !value.definitions[metric]?.denominator) ctx.addIssue({ code: 'custom', path: ['denominators', metric], message: 'Name the source denominator before supplying its sample size' });
  }
  if (value.retentionPoints.length && (!value.retentionDefinition || value.retentionDefinition.unit !== 'FRACTION' || !value.retentionDefinition.denominator)) ctx.addIssue({ code: 'custom', path: ['retentionDefinition'], message: 'Retention needs its own ratio definition and denominator' });
  if (value.retentionPoints.some((item, index) => index > 0 && item.positionSeconds <= value.retentionPoints[index - 1].positionSeconds)) ctx.addIssue({ code: 'custom', path: ['retentionPoints'], message: 'Retention positions must be unique and increasing' });
});
export type ObservationInput = z.infer<typeof observationInput>;
export const importRequest = z.object({ format: z.enum(['CSV', 'JSON']), content: z.string().min(1).max(900_000) }).strict();
export const publicationRequest = z.object({ exportId: uuid, exportHash: hash, versionId: uuid, profileId: z.string().min(1).max(64), manifestHash: hash,
  platform, postId: z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/), url: z.string().url().max(1000), publishedAt: timestamp,
  titleVariant: z.string().trim().min(1).max(200), thumbnailVariant: z.string().trim().min(1).max(200).nullable(),
  platformChanges: z.string().trim().max(2000), platformMediaChanged: z.boolean(), contentType, action: z.literal('LINK_MANUAL_PUBLICATION') }).strict();
export type PublicationInput = z.infer<typeof publicationRequest>;
export interface VerifiedExport {
  exportId: string; projectId: string; versionId: string; planHash: string; manifestHash: string; evidenceClass: 'TEST_FIXTURE' | 'REAL_OWNER_MEDIA'; approved: true;
  files: Array<{ assetId: string; assetHash: string; profileId: string; durationUs: number }>; title: string; thumbnailVariants: string[];
}
export interface Publication extends PublicationInput { id: string; projectId: string; evidenceClass: 'TEST_FIXTURE' | 'REAL_OWNER_MEDIA'; actorKind: 'TEST' | 'OWNER'; assetId: string; durationUs: number; planHash: string; createdAt: string; active: boolean; unlinkedAt: string | null }
export interface Observation extends ObservationInput { id: string; projectId: string; evidenceClass: 'TEST_FIXTURE' | 'REAL_OWNER_MEDIA'; importedAt: string; importId: string; rowHash: string; definitionHash: string; observationKey: string; provenance: 'LOCAL_IMPORT' | 'YOUTUBE_AUTHORIZED_API' }

export const creativeChoice = z.discriminatedUnion('key', [
  z.object({ key: z.literal('PACING'), value: z.enum(['SLOWER', 'BALANCED', 'FASTER']) }).strict(),
  z.object({ key: z.literal('INTRO_LENGTH'), value: z.enum(['SHORTER', 'BALANCED', 'MORE_CONTEXT']) }).strict(),
  z.object({ key: z.literal('CONTEXT_DENSITY'), value: z.enum(['LESS', 'BALANCED', 'MORE']) }).strict(),
  z.object({ key: z.literal('MOTION_AMOUNT'), value: z.enum(['RESTRAINED', 'BALANCED', 'MORE']) }).strict(),
]);
export type CreativeChoice = z.infer<typeof creativeChoice>;
export const preferenceScope = z.object({ kind: z.enum(['PROJECT', 'CONTENT_TYPE']), platform: platform.nullable(), contentType: contentType.nullable() }).strict().refine(value => value.kind !== 'CONTENT_TYPE' || value.contentType !== null, 'Choose a content type for a cross-project preference');
export const preferenceInput = z.object({ choice: creativeChoice, scope: preferenceScope, note: z.string().trim().min(1).max(1000), expiresAt: timestamp, action: z.literal('SAVE_EXPLICIT_PREFERENCE') }).strict();
export const preferenceEdit = preferenceInput.omit({ action: true }).extend({ expectedRevision: z.number().int().positive(), action: z.literal('EDIT_PREFERENCE') }).strict();
export const preferenceAction = z.discriminatedUnion('action', [
  z.object({ action: z.enum(['DISABLE', 'REACTIVATE', 'ADOPT_HYPOTHESIS']), expectedRevision: z.number().int().positive() }).strict(),
  z.object({ action: z.literal('RESTORE_REVISION'), expectedRevision: z.number().int().positive(), targetRevision: z.number().int().positive() }).strict(),
]);
export interface Preference {
  id: string; projectId: string; evidenceClass: 'TEST_FIXTURE' | 'REAL_OWNER_MEDIA'; actorKind: 'TEST' | 'OWNER'; revision: number;
  choice: CreativeChoice; scope: z.infer<typeof preferenceScope>; note: string; expiresAt: string; createdAt: string; updatedAt: string;
  origin: 'EXPLICIT' | 'INFERRED'; confidence: 'OWNER_STATED' | 'LOW'; state: 'ACTIVE' | 'SUGGESTED' | 'DISABLED';
  evidenceIds: string[]; hypothesisId: string | null; action: string; restoredFromRevision: number | null;
}
export interface Hypothesis { id: string; projectId: string; evidenceClass: 'TEST_FIXTURE' | 'REAL_OWNER_MEDIA'; kind: 'HYPOTHESIS'; statement: string; limitation: string; evidenceIds: string[]; sampleSize: number; createdAt: string; expiresAt: string; confidence: 'LOW'; preferenceId: string }
