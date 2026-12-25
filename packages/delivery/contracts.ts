import {z} from 'zod';
import {regionSchema} from '../timeline/schemas.js';
import type {CompositionProps} from '../renderer/types.js';
import type {TechnicalSubject} from '../approvals/contracts.js';
import type {TimelineClip} from '../timeline/types.js';

export const safeAreaSchema = z.object({left: z.number().min(0).max(0.2), right: z.number().min(0).max(0.2), top: z.number().min(0).max(0.25), bottom: z.number().min(0).max(0.25)}).strict();
export const profileInput = z.object({id: z.string().regex(/^[a-z][a-z0-9_]{0,47}$/), label: z.string().trim().min(1).max(80), width: z.number().int().min(240).max(3840).refine(n => n % 2 === 0), height: z.number().int().min(240).max(3840).refine(n => n % 2 === 0), fps: z.literal(30), videoCodec: z.literal('h264'), audioCodec: z.literal('aac'), maxDurationUs: z.number().int().positive().max(1_800_000_000).nullable(), maxBytes: z.number().int().positive().max(8_000_000_000).nullable(), safeArea: safeAreaSchema}).strict();
export type ProfileInput = z.infer<typeof profileInput>;
export interface OfficialCheck {sourceUrl: string; checkedAt: string; scope: 'PUBLIC_GUIDANCE' | 'PUBLIC_LIMIT' | 'UNAVAILABLE' | 'CONFLICTING_GUIDANCE'; summary: string; maxDurationUs?: number; maxBytes?: number; reviewBy?: string; recordedAt?: string; recordedBy?: 'LOCAL_USER'; verification?: 'USER_RECORDED_PUBLIC_SOURCE'}
export interface DeliveryProfile extends ProfileInput {version: number; profileHash: string; defaultsKind: 'HOUSE_DEFAULT'; policyStatus: 'UNVERIFIED_PROFILE'; uploadReady: false; accountStatus: 'NOT_CHECKED'; checks: OfficialCheck[]}

const focusTrack = z.object({assetId: z.string().uuid(), sourceSha256: z.string().regex(/^[a-f0-9]{64}$/), keys: z.array(z.object({sourceTimeUs: z.number().int().nonnegative(), rect: regionSchema}).strict()).min(1).max(64)}).strict();
export const layoutSchema = z.discriminatedUnion('mode', [z.object({mode: z.literal('FIT_CONTEXT')}).strict(), z.object({mode: z.literal('CONTEXT_DETAIL'), focusTracks: z.array(focusTrack).min(1).max(20)}).strict()]);
export type DeliveryLayout = z.infer<typeof layoutSchema>;
export const previewRequest = z.object({versionId: z.string().uuid(), profileIds: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,47}$/)).min(1).max(8), layout: layoutSchema.default({mode: 'FIT_CONTEXT'})}).strict();
export const exportRequest = z.object({versionId: z.string().uuid(), subjects: z.array(z.object({id: z.string().uuid(), subjectHash: z.string().regex(/^[a-f0-9]{64}$/)}).strict()).min(1).max(12)}).strict();
export interface DerivedMap {schemaVersion: '1.0'; relationship: 'SAME_APPROVED_CONTENT'; masterVersionId: string; masterPlanHash: string; masterAssetHash: string; masterFps: 30; derivedFps: 30; durationInFrames: number; frameMapping: 'IDENTITY'; sources: TimelineClip[]}
export interface DeliveryPreview {
  id: string; projectId: string; versionId: string; profileId: string; profile: DeliveryProfile; layout: DeliveryLayout; encodeKey: string;
  status: 'READY_FOR_TECHNICAL_REVIEW' | 'FAILED' | 'CANCELLED'; error: {code: string; message: string} | null;
  assetId: string | null; assetHash: string | null; technicalSubject: TechnicalSubject | null; map: DerivedMap;
  thumbnailIds: string[]; warnings: string[]; checks: Record<string, unknown>; startedAt: string; completedAt: string;
}
export interface DeliveryCompositionProps extends CompositionProps {delivery: {width: number; height: number; safeArea: ProfileInput['safeArea']; layout: DeliveryLayout}}
export interface ExportRecord {id: string; projectId: string; versionId: string; requestHash: string; status: 'LOCAL_FIXTURE_PACKAGE_READY' | 'LOCAL_OWNER_PACKAGE_READY'; evidenceClass: 'TEST_FIXTURE' | 'REAL_OWNER_MEDIA'; releaseApprovalId?: string | null; relativePath: string; manifestHash: string; fileCount: number; createdAt: string; ownerActiveMinutes: null; machineElapsedMs: number; uploadReady: false; publishingEnabled: false}
