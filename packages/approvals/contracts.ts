import { z } from 'zod';
import type { Operation } from '../timeline/schemas.js';

export const uuid = z.string().uuid();
export const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const credits = z.number().int().nonnegative().max(1_000_000_000);
const expected = {
  versionId: uuid, planHash: digest, expectedLatestVersionId: uuid,
  expectedRevision: z.number().int().nonnegative(), requestId: uuid,
};
export const ApprovalRequest = z.discriminatedUnion('scope', [
  z.object({ ...expected, scope: z.literal('PLAN'), action: z.literal('APPROVE_EXACT_PLAN') }).strict(),
  // APPROVE_EXACT_OUTPUT_VARIANT (owner, 2026-10-01): the owner watched and approved an output version of this exact edit
  // (another size/frame rate/enhancement of the same timeline and audio): assetId/assetHash name that variant file.
  z.object({ ...expected, scope: z.literal('CONTENT'), action: z.enum(['APPROVE_EXACT_RENDER', 'APPROVE_EXACT_OUTPUT_VARIANT']), assetId: uuid, assetHash: digest, outputVersionId: uuid.optional() }).strict(),
  z.object({ ...expected, scope: z.literal('TECHNICAL_FORMAT'), action: z.literal('APPROVE_REVIEWED_FORMATS'), contentApprovalId: uuid,
    profiles: z.array(z.object({ id: uuid, subjectHash: digest }).strict()).min(1).max(12),
  }).strict(),
]);
export type ApprovalRequest = z.infer<typeof ApprovalRequest>;
export type ActorKind = 'TEST' | 'OWNER';
export type ApprovalScope = ApprovalRequest['scope'];
export interface ApprovalRecord {
  schemaVersion: '1.0'; id: string; projectId: string; versionId: string; planHash: string;
  scope: ApprovalScope; actorKind: ActorKind; createdAt: string; subjectHash: string;
  action: ApprovalRequest['action'];
  /** OWNER_STANDING_PREVIEW_AUTHORIZATION: the owner's single "Produce preview" action authorized rendering a preview of
   * the plan the Director and edit compiler produce (render permission only; content approval stays explicit, ADR-029). */
  actionSource: 'LOCAL_EXPLICIT_ACTION' | 'OWNER_STANDING_PREVIEW_AUTHORIZATION'; standingAuthorizationId?: string; requestId: string;
  revision: number; assetId: string | null; assetHash: string | null;
  contentApprovalId: string | null; profiles: TechnicalSubject[];
  /** Set when the content approval was given on an output version of this edit: the exact file the owner approved. */
  outputVariant?: { outputVersionId: string; assetId: string; assetHash: string };
  authorizedCredits: null; permitsPublishing: false;
}
export const ProfileDefinition = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/), version: z.string().regex(/^[0-9]+\.[0-9]+$/),
  width: z.number().int().positive().max(8192), height: z.number().int().positive().max(8192),
  fps: z.number().int().positive().max(120), policyStatus: z.enum(['UNVERIFIED_PROFILE', 'VERIFIED']),
}).strict();
export type ProfileDefinition = z.infer<typeof ProfileDefinition>;
export interface TechnicalSubject {
  id: string; versionId: string; planHash: string; masterAssetId: string; masterAssetHash: string;
  profile: ProfileDefinition; profileHash: string; assetId: string; assetHash: string; subjectHash: string;
}
export interface ApprovalVersion {
  id: string; number: number; planHash: string; title: string; durationUs: number;
  sourceNames: string[]; segmentCount: number; highlightCount: number;
  segments: Array<{ sourceName: string; inUs: number; outUs: number; rate: number; kind: 'VIDEO' | 'HOLD'; outputStartUs: number; outputEndUs: number }>;
  highlights: Array<{ startUs: number; endUs: number; rect: { x: number; y: number; w: number; h: number }; color: string }>;
  operations: Operation[];
  production?:{voiceId:string|null;segments:{id:string;text:string;claimIds:string[];outputStartUs:number;outputEndUs:number}[];musicCandidateId:string|null;musicCues?:{id:string;musicCandidateId:string;outputStartUs:number;outputEndUs:number;sourceOffsetUs:number;gainDb:number;fadeInUs:number;fadeOutUs:number}[];proposalHash:string}|null;
  musicTitles?: Record<string, string>;
  render: { assetId: string; assetHash: string; qaReady: boolean } | null;
  profiles: TechnicalSubject[]; approved: Partial<Record<ApprovalScope, string>>;
}
export interface ApprovalWorkspaceState {
  projectId: string; actorKind: ActorKind; evidenceClass: 'TEST_FIXTURE' | 'REAL_OWNER_MEDIA';
  revision: number; latestVersionId: string | null; versions: ApprovalVersion[]; records: ApprovalRecord[];
  blocker: { code: string; message: string } | null;
  paidVoice: { status: 'LOCKED'; allowance: null; generationEnabled: false };
  rightsStatus: 'UNVERIFIED'; publishingEnabled: false;
}

export const MonthlyPolicyRequest = z.object({
  ceilingCredits: credits.positive(), expectedRevision: z.number().int().nonnegative(),
  action: z.enum(['AUTHORIZE_TEST_MONTHLY_CEILING','AUTHORIZE_MONTHLY_CEILING']),
}).strict();
export const PermitRequest = z.object({
  planApprovalId: uuid, versionId: uuid, planHash: digest, expectedLatestVersionId: uuid,
  requestHash: digest, limitCredits: credits.positive(), expiresAt: z.string().datetime(), action: z.enum(['AUTHORIZE_TEST_CREDIT_PERMIT','AUTHORIZE_CREDIT_PERMIT']),
}).strict();
export const ReservationRequest = z.object({
  permitId: uuid, operationId: uuid, requestHash: digest, estimatedCredits: credits,
  reservedCredits: credits.positive(), retryOf: uuid.optional(),
}).strict().refine(value => value.estimatedCredits <= value.reservedCredits, 'Estimate exceeds the reserved upper bound');
export type ReservationState = 'PREPARED' | 'SENT' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN';
export interface CreditPolicy {
  schemaVersion: '1.0'; service: 'ELEVENLABS'; actorKind: ActorKind; ceilingCredits: number;
  revision: number; createdAt: string; action: 'AUTHORIZE_TEST_MONTHLY_CEILING'|'AUTHORIZE_MONTHLY_CEILING'; calendar: 'UTC';
}
export interface CreditPermit {
  schemaVersion: '1.0'; id: string; projectId: string; versionId: string; planHash: string;
  planApprovalId: string; actorKind: ActorKind; service: 'ELEVENLABS'; unit: 'CREDITS';
  requestHash: string; limitCredits: number; createdAt: string; expiresAt: string; action: 'AUTHORIZE_TEST_CREDIT_PERMIT'|'AUTHORIZE_CREDIT_PERMIT';
}
export interface CreditReservation {
  schemaVersion: '1.0'; id: string; permitId: string; projectId: string; versionId: string; planHash: string;
  actorKind: ActorKind; service: 'ELEVENLABS'; unit: 'CREDITS'; operationId: string; requestHash: string;
  estimatedCredits: number; reservedCredits: number; actualCredits: number | null;
  state: ReservationState; month: string; createdAt: string; updatedAt: string; revision: number;
  providerRequestId: string | null; receiptHash: string | null; retryOf: string | null; overrun: boolean;
}
