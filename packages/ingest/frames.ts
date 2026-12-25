/**
 * Splits a raw-video byte stream into fixed-size frames. Each chunk is copied once, straight into the frame being filled.
 * (Concatenating every chunk onto a pending buffer copied a 2560×1270 RGB frame ~150 times: 10× slower on a 1440p source.)
 * Every emitted frame is a fresh array, so consumers may keep it.
 */
export function frameSplitter(frameBytes: number, onFrame: (frame: Uint8Array) => void): (chunk: Buffer) => void {
  let frame = new Uint8Array(frameBytes), fill = 0;
  return chunk => {
    for (let offset = 0; offset < chunk.length;) {
      const n = Math.min(frameBytes - fill, chunk.length - offset);
      frame.set(chunk.subarray(offset, offset + n), fill); fill += n; offset += n;
      if (fill === frameBytes) {onFrame(frame); frame = new Uint8Array(frameBytes); fill = 0;}
    }
  };
}
