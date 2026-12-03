"use strict";

// A partial SSE frame may span thousands of chunks. Scan each newly read byte
// once and join fragments only when their frame is complete. An interrupted
// tool JSON frame must never be forwarded as a complete event.
const MAX_FRAME = 32 * 1024 * 1024;

async function* readFrames(reader, allowTrailing, onChunk) {
  let parts = [];
  let bytes = 0;
  let lineBytes = 0;
  let lastByte = -1;

  function append(part) {
    if (part.length === 0) return;
    bytes += part.length;
    if (bytes > MAX_FRAME) throw new Error("oversize event");
    parts.push(part);
  }

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onChunk?.(value);
    const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    let start = 0;
    let frameStart = 0;
    while (start < chunk.length) {
      const lf = chunk.indexOf(10, start);
      const end = lf < 0 ? chunk.length : lf;
      if (end > start) {
        lineBytes += end - start;
        lastByte = chunk[end - 1];
      }
      if (lf < 0) break;
      if (lineBytes === 0 || (lineBytes === 1 && lastByte === 13)) {
        append(chunk.subarray(frameStart, lf + 1));
        const frame = parts.length === 1 ? parts[0] : Buffer.concat(parts, bytes);
        parts = [];
        bytes = 0;
        frameStart = lf + 1;
        yield frame;
      }
      lineBytes = 0;
      lastByte = -1;
      start = lf + 1;
    }
    append(chunk.subarray(frameStart));
  }
  // Preserve trailing bytes on ordinary pass-through. A reconnectable child
  // still requires a complete message_stop before accepting a successful end.
  if (allowTrailing && bytes) yield parts.length === 1 ? parts[0] : Buffer.concat(parts, bytes);
}

module.exports = { readFrames, MAX_FRAME };
