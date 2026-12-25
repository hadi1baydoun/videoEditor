import { z } from 'zod';

const uuid = z.string().uuid(), hash = z.string().regex(/^[a-f0-9]{64}$/);
/** Registry provider ids. Historic consents keep their ids; new providers are valid too. */
export const providers = ['Codex', 'Claude', 'GLM'] as const;
export const providerSchema = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
export const platforms = ['YOUTUBE', 'FACEBOOK', 'INSTAGRAM', 'TIKTOK', 'X'] as const;
export const contentTypes = ['TUTORIAL', 'INTRODUCTION', 'STRATEGY_DEMO', 'OTHER'] as const;
export const shotSchema = z.object({ id: uuid, purpose: z.string().trim().min(1).max(300), whatToCapture: z.string().trim().min(1).max(1200), privacyNotes: z.string().trim().max(600), optional: z.boolean() }).strict();
export const briefFields = z.object({ goal: z.string().trim().min(3).max(2000), audience: z.string().trim().min(1).max(500), targetPlatforms: z.array(z.enum(platforms)).min(1).max(5), contentType: z.enum(contentTypes), shotList: z.array(shotSchema).max(12), referenceIds: z.array(uuid).max(8) }).strict().superRefine((value, ctx) => {
  if (new Set(value.shotList.map(shot => shot.id)).size !== value.shotList.length || new Set(value.referenceIds).size !== value.referenceIds.length || new Set(value.targetPlatforms).size !== value.targetPlatforms.length) ctx.addIssue({ code: 'custom', message: 'Shot IDs, references and platforms must be unique.' });
});
export type BriefFields = z.infer<typeof briefFields>;
export const saveRequest = z.object({ requestId: uuid, expectedLatestBriefId: uuid.nullable(), brief: briefFields, action: z.literal('SAVE_LOCAL_BRIEF') }).strict();
export const reviewRequest = z.object({ requestId: uuid, briefId: uuid, hash, action: z.literal('REVIEW_EXACT_BRIEF') }).strict();
export const consentRequest = z.object({ requestId: uuid, briefId: uuid, hash, provider: providerSchema, referenceIds: z.array(uuid).max(8), action: z.literal('ALLOW_REVIEWED_BRIEF_TEXT_FOR_PROVIDER') }).strict();
export const hostRequest = z.object({ hostname: z.string().trim().min(3).max(253), action: z.literal('ALLOW_EXACT_PUBLIC_REFERENCE_HOST') }).strict();
export const fetchRequest = z.object({ requestId: uuid, url: z.string().url().max(2000), action: z.literal('FETCH_PUBLIC_REFERENCE_TEXT') }).strict();
export const referenceEvidenceSchema = z.object({ id: uuid, url: z.string().url().max(2000), title: z.string().max(300), excerpt: z.string().max(4000), retrievedAt: z.string().datetime(), publishedAt: z.string().datetime().nullable(), bodyHash: hash, status: z.literal('PUBLIC_TEXT_UNVERIFIED') }).strict();
export const ReviewedBriefContextSchema = z.object({ briefId: uuid, hash, goal: z.string().min(3).max(2000), audience: z.string().min(1).max(500), targetPlatforms: z.array(z.enum(platforms)).min(1).max(5), contentType: z.enum(contentTypes), shotList: z.array(shotSchema).max(12), referenceEvidence: z.array(referenceEvidenceSchema).max(8) }).strict();
export type ReviewedBriefContext = z.infer<typeof ReviewedBriefContextSchema>;
export interface BriefVersion extends BriefFields { id: string; projectId: string; revision: number; hash: string; previousId: string | null; requestId: string; requestHash: string; actorKind: 'TEST' | 'OWNER'; createdAt: string; origin: 'LOCAL_EDIT' }
export interface BriefReview { id: string; projectId: string; briefId: string; hash: string; requestId: string; requestHash: string; actorKind: 'TEST' | 'OWNER'; createdAt: string }
export interface BriefConsent { id: string; projectId: string; briefId: string; hash: string; provider: string; referenceIds: string[]; referenceHash: string; requestId: string; requestHash: string; actorKind: 'TEST' | 'OWNER'; createdAt: string; expiresAt: string; revokedAt: string | null }
export interface PublicReference extends z.infer<typeof referenceEvidenceSchema> { projectId: string; requestId: string; requestHash: string; hostname: string; textHash: string; contentType: string; evidenceClass: 'TEST_FIXTURE' | 'REAL_OWNER_MEDIA'; publicationDateBasis: 'SOURCE_METADATA_UNVERIFIED' | 'NOT_AVAILABLE'; fetchedBytes: number }
export interface ReferenceHost { id: string; projectId: string; hostname: string; actorKind: 'TEST' | 'OWNER'; createdAt: string; revokedAt: string | null }
export interface BriefState { latest: BriefVersion | null; history: BriefVersion[]; reviews: BriefReview[]; consents: BriefConsent[]; references: PublicReference[]; hosts: ReferenceHost[]; suggested: BriefFields; suggestionKind: 'LOCAL_CAPTURE_CHECKLIST'; actorKind: 'TEST' | 'OWNER'; nativeStatus: 'SEPARATE_CAPABILITY_GATE'; statement: string }
