/** Frames an audio duration occupies. Durations are stored in whole microseconds, so a frame-exact length
 * (e.g. 2168 frames = 72 266 666.67 µs) is persisted rounded up (72 266 667 µs); a plain ceil would count one
 * extra frame. Up to 1 µs of rounding is tolerated; a real overrun of any sub-frame amount still counts. */
export function coveringFrames(durationUs: number, fps: number): number {return Math.max(1, Math.ceil((durationUs - 1) * fps / 1e6));}
