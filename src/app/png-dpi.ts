// Writes a physical-size (pHYs) chunk into a PNG so print software knows its
// DPI. The pixels are untouched: 800 × 2000 at 300 DPI prints at 2.67 × 6.67 in.

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export async function setPngDpi(png: Blob, dpi: number): Promise<Blob> {
  const bytes = new Uint8Array(await png.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const pixelsPerMeter = Math.round(dpi / 0.0254);

  const chunk = new Uint8Array(21);
  const chunkView = new DataView(chunk.buffer);
  chunkView.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4); // "pHYs"
  chunkView.setUint32(8, pixelsPerMeter);
  chunkView.setUint32(12, pixelsPerMeter);
  chunk[16] = 1; // unit: metre
  chunkView.setUint32(17, crc32(chunk.subarray(4, 17)));

  // Keep the signature and IHDR, drop any existing pHYs, insert ours after IHDR.
  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  let offset = 8;
  while (offset < bytes.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const end = offset + 12 + length;
    if (type !== "pHYs") parts.push(bytes.subarray(offset, end));
    if (type === "IHDR") parts.push(chunk);
    offset = end;
  }
  return new Blob(parts as BlobPart[], { type: "image/png" });
}
