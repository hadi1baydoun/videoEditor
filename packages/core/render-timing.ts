/**
 * Render timing contract. The video track must match the compiled clock within one frame. The AAC
 * audio track is encoded in 1024-sample frames, so its last frame is padded and the stream may end a little later than
 * the exact mix; it may not end more than one frame early (missing sound) or more than
 * AUDIO_PADDING_US late. The container duration is simply the longer track, so it is reported but is not the contract.
 */
export const AUDIO_PADDING_US = 150_000;
type Probe = {streams?: Array<{codec_type?: string; duration?: string | number; nb_frames?: string | number}>; format?: {duration?: string | number}};
const micros = (value: unknown) => {const n = Number(value); return Number.isFinite(n) && n > 0 ? Math.round(n * 1e6) : null;};
export function renderTiming(raw: Probe, expectedUs: number, fps: number) {
  const frameUs = 1e6 / fps, video = raw.streams?.find(s => s.codec_type === 'video'), audio = raw.streams?.find(s => s.codec_type === 'audio');
  const frames = Number(video?.nb_frames), videoUs = Number.isSafeInteger(frames) && frames > 0 ? Math.round(frames * frameUs) : micros(video?.duration) ?? micros(raw.format?.duration) ?? 0;
  const audioUs = audio ? micros(audio.duration) : null, containerUs = micros(raw.format?.duration);
  const videoOk = Math.abs(videoUs - expectedUs) <= frameUs + 1000;
  const audioOk = audioUs === null || (audioUs >= expectedUs - frameUs - 1000 && audioUs <= expectedUs + AUDIO_PADDING_US);
  const detail = `video ${(videoUs / 1e6).toFixed(3)} s${Number.isSafeInteger(frames) && frames > 0 ? ` (${frames} frames)` : ''}${audioUs !== null ? `, audio ${(audioUs / 1e6).toFixed(3)} s` : ''}, expected ${(expectedUs / 1e6).toFixed(3)} s (${Math.round(expectedUs / frameUs)} frames)`;
  return {videoUs, audioUs, containerUs, videoOk, audioOk, ok: videoOk && audioOk, detail};
}
