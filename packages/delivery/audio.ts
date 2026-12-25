import {AppError} from '../core/contracts.js';
import {hashFile, run} from '../core/media.js';
import {parseLoudness} from '../audio/processor.js';

type AudioTools = {ffmpeg: string; ffprobe: string; version: string};
type Options = {masterPath: string; outputPath: string; expectedAudio: boolean; tools: AudioTools; signal?: AbortSignal};
export interface DeliveryAudioProof {
  schemaVersion: '1.0'; mode: 'EXACT_APPROVED_MASTER_AAC' | 'SILENT_APPROVED_CONTENT';
  masterSha256: string; outputSha256: string; measuredAt: string; ffmpegVersion: string;
  stream?: {codec: 'aac'; sampleRate: 48000; channels: number; startUs: number; durationUs: number};
  packetSha256?: string; pcmSha256?: string;
  measurement?: {integratedLufs: number | null; truePeakDbtp: number | null; samplePeakDbfs: number | null; loudnessRangeLu: number | null; scope: 'SHORT_CLIP_LIMITED' | 'INTEGRATED_MEASUREMENT'; silenceOrUnmeasurable: boolean; listeningReview: 'INHERITED_EXACT_MASTER_AUDIO'; targetIntegratedLufs: -16; truePeakCeilingDbtp: -1};
}
async function audioStream(file: string, tools: AudioTools, signal?: AbortSignal) {
  const raw = JSON.parse((await run(tools.ffprobe, ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_streams', '-of', 'json', file], {signal})).stdout);
  const streams = raw.streams.filter((stream: {codec_type: string}) => stream.codec_type === 'audio');
  if (streams.length > 1) throw new AppError('DELIVERY_AUDIO_AMBIGUOUS', 'A delivery must have at most one exact approved master mix.');
  if (!streams.length) return null;
  const value = streams[0], sampleRate = Number(value.sample_rate), startUs = Math.round(Number(value.start_time ?? 0) * 1e6), durationUs = Math.round(Number(value.duration) * 1e6);
  if (value.codec_name !== 'aac' || sampleRate !== 48000 || ![1, 2].includes(value.channels) || !Number.isSafeInteger(startUs) || !Number.isSafeInteger(durationUs) || durationUs <= 0) throw new AppError('DELIVERY_AUDIO_PROFILE_REQUIRED', 'The approved master must contain one measured 48 kHz mono/stereo AAC track before exact-copy delivery.');
  return {codec: 'aac' as const, sampleRate: 48000 as const, channels: value.channels as number, startUs, durationUs};
}
async function audioHash(file: string, tools: AudioTools, codec: 'copy' | 'pcm_s24le', signal?: AbortSignal) {
  const result = await run(tools.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'file,pipe', '-i', file, '-map', '0:a:0', '-vn', '-c:a', codec, '-f', 'hash', '-hash', 'sha256', '-'], {signal, timeoutMs: 30 * 60_000});
  const match = /^SHA256=([a-f0-9]{64})\s*$/i.exec(result.stdout.trim());
  if (!match) throw new AppError('DELIVERY_AUDIO_HASH_MISSING', 'Native audio verification did not return an exact digest.');
  return match[1].toLowerCase();
}
export async function verifyDeliveryAudio(options: Options): Promise<DeliveryAudioProof> {
  const {masterPath, outputPath, tools, signal} = options;
  const masterSha256 = await hashFile(masterPath), outputSha256 = await hashFile(outputPath);
  const master = await audioStream(masterPath, tools, signal), derived = await audioStream(outputPath, tools, signal);
  if (Boolean(master) !== options.expectedAudio || Boolean(derived) !== options.expectedAudio) throw new AppError('DELIVERY_AUDIO_MISSING', 'The final delivery audio presence differs from approved content.');
  const proof: DeliveryAudioProof = {schemaVersion: '1.0', mode: options.expectedAudio ? 'EXACT_APPROVED_MASTER_AAC' : 'SILENT_APPROVED_CONTENT', masterSha256, outputSha256, measuredAt: new Date().toISOString(), ffmpegVersion: tools.version};
  if (master && derived) {
    if (master.channels !== derived.channels || Math.abs(master.startUs - derived.startUs) > 21 || Math.abs(master.durationUs - derived.durationUs) > 21) throw new AppError('DELIVERY_AUDIO_TIMING_CHANGED', 'Delivery changed the approved master audio clock or channel layout.');
    const packetSha256 = await audioHash(outputPath, tools, 'copy', signal), pcmSha256 = await audioHash(outputPath, tools, 'pcm_s24le', signal);
    if (packetSha256 !== await audioHash(masterPath, tools, 'copy', signal) || pcmSha256 !== await audioHash(masterPath, tools, 'pcm_s24le', signal)) throw new AppError('DELIVERY_AUDIO_CHANGED', 'Derived audio packets or decoded samples differ from the exact approved master.');
    const measured = await run(tools.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'info', '-protocol_whitelist', 'file,pipe', '-i', outputPath, '-map', '0:a:0', '-vn', '-filter_threads', '2', '-af', 'aformat=sample_rates=48000:channel_layouts=stereo,astats=metadata=0:reset=0:measure_perchannel=none:measure_overall=Peak_level,loudnorm=I=-16:TP=-1:LRA=7:print_format=json', '-f', 'null', '-'], {signal, timeoutMs: 30 * 60_000});
    const levels = parseLoudness(measured.stderr);
    if (levels.samplePeakDbfs === null && levels.integratedLufs !== null) throw new AppError('DELIVERY_AUDIO_MEASUREMENT_MISSING', 'The derived audio sample peak was not measured.');
    if (levels.truePeakDbtp !== null && levels.truePeakDbtp > -1 || levels.samplePeakDbfs !== null && levels.samplePeakDbfs >= 0) throw new AppError('DELIVERY_AUDIO_PEAK_REVIEW', 'The final approved-master audio exceeds the −1 dBTP ceiling. Correct and review a new master before deriving formats.');
    proof.stream = derived; proof.packetSha256 = packetSha256; proof.pcmSha256 = pcmSha256;
    proof.measurement = {integratedLufs: levels.integratedLufs, truePeakDbtp: levels.truePeakDbtp, samplePeakDbfs: levels.samplePeakDbfs, loudnessRangeLu: levels.loudnessRangeLu, scope: derived.durationUs < 10e6 ? 'SHORT_CLIP_LIMITED' : 'INTEGRATED_MEASUREMENT', silenceOrUnmeasurable: levels.integratedLufs === null || levels.truePeakDbtp === null, listeningReview: 'INHERITED_EXACT_MASTER_AUDIO', targetIntegratedLufs: -16, truePeakCeilingDbtp: -1};
  }
  if (await hashFile(masterPath) !== masterSha256 || await hashFile(outputPath) !== outputSha256) throw new AppError('DELIVERY_AUDIO_CHANGED', 'Media changed during final audio verification.');
  return proof;
}
export async function attachApprovedMasterAudio(options: Options & {visualPath: string}) {
  const master = await audioStream(options.masterPath, options.tools, options.signal);
  if (Boolean(master) !== options.expectedAudio) throw new AppError('DELIVERY_AUDIO_MISSING', 'Approved content audio presence changed before assembly.');
  const args = ['-hide_banner', '-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-i', options.visualPath,
    ...(options.expectedAudio ? ['-protocol_whitelist', 'file,pipe', '-i', options.masterPath] : []), '-map', '0:v:0',
    ...(options.expectedAudio ? ['-map', '1:a:0', '-c:a', 'copy'] : ['-an']), '-c:v', 'copy', '-map_metadata', '-1', '-map_chapters', '-1', '-movflags', '+faststart', '-n', options.outputPath];
  // Keep the AAC edit list: removing it can add encoder priming or shift speech.
  await run(options.tools.ffmpeg, args, {signal: options.signal, timeoutMs: 30 * 60_000});
  return verifyDeliveryAudio(options);
}
