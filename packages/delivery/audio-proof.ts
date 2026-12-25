import {z} from 'zod';
import {AppError} from '../core/contracts.js';
import {hashJson} from '../core/store.js';
import type {DeliveryAudioProof} from './audio.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const proofSchema = z.object({schemaVersion: z.literal('1.0'), mode: z.enum(['EXACT_APPROVED_MASTER_AAC', 'SILENT_APPROVED_CONTENT']), masterSha256: digest, outputSha256: digest, measuredAt: z.string().datetime(), ffmpegVersion: z.string().min(1).max(200), stream: z.object({codec: z.literal('aac'), sampleRate: z.literal(48000), channels: z.number().int().min(1).max(2), startUs: z.number().int(), durationUs: z.number().int().positive()}).strict().optional(), packetSha256: digest.optional(), pcmSha256: digest.optional(), measurement: z.object({integratedLufs: z.number().finite().nullable(), truePeakDbtp: z.number().finite().nullable(), samplePeakDbfs: z.number().finite().nullable(), loudnessRangeLu: z.number().finite().nullable(), scope: z.enum(['SHORT_CLIP_LIMITED', 'INTEGRATED_MEASUREMENT']), silenceOrUnmeasurable: z.boolean(), listeningReview: z.literal('INHERITED_EXACT_MASTER_AUDIO'), targetIntegratedLufs: z.literal(-16), truePeakCeilingDbtp: z.literal(-1)}).strict().optional()}).strict();
export function requireDeliveryAudioProof(value: unknown, expected: {masterHash: string; outputHash: string; audio: boolean}): DeliveryAudioProof {
  const result = proofSchema.safeParse(value);
  if (!result.success) throw new AppError('DELIVERY_AUDIO_REVIEW_REQUIRED', 'Prepare a current delivery preview with measured final audio verification before release.', 409);
  const proof = result.data;
  if (proof.masterSha256 !== expected.masterHash || proof.outputSha256 !== expected.outputHash || (proof.mode === 'EXACT_APPROVED_MASTER_AAC') !== expected.audio) throw new AppError('DELIVERY_AUDIO_CHANGED', 'The delivery audio proof belongs to different master or output bytes.', 409);
  if (expected.audio && (!proof.stream || !proof.packetSha256 || !proof.pcmSha256 || !proof.measurement || proof.measurement.silenceOrUnmeasurable || proof.measurement.integratedLufs === null || proof.measurement.truePeakDbtp === null || proof.measurement.samplePeakDbfs === null || proof.measurement.truePeakDbtp > -1 || proof.measurement.samplePeakDbfs >= 0)) throw new AppError('DELIVERY_AUDIO_REVIEW_REQUIRED', 'Final audio must have exact packet/sample evidence and measurable unclipped levels.', 409);
  if (!expected.audio && (proof.stream || proof.packetSha256 || proof.pcmSha256 || proof.measurement)) throw new AppError('DELIVERY_AUDIO_CHANGED', 'A silent delivery cannot carry an audio-stream proof.', 409);
  return proof;
}
export function audioByteIdentity(proof: DeliveryAudioProof) {return hashJson({mode: proof.mode, masterSha256: proof.masterSha256, outputSha256: proof.outputSha256, stream: proof.stream ?? null, packetSha256: proof.packetSha256 ?? null, pcmSha256: proof.pcmSha256 ?? null});}
