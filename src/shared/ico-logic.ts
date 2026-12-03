const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

interface IcoPngEntry {
  width: number;
  height: number;
  size: number;
  offset: number;
}

function matchesPngSignature(bytes: Uint8Array, offset: number): boolean {
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[offset + i] !== PNG_SIGNATURE[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Extrahiert den groessten eingebetteten PNG-Frame (z. B. 256x256) aus einer Windows-.ico-Datei.
 */
export function extractPngFromIcoBuffer(rawBuffer: Buffer | Uint8Array | null | undefined): Buffer | null {
  if (!rawBuffer || rawBuffer.byteLength < 22) return null;
  const bytes = new Uint8Array(rawBuffer.buffer, rawBuffer.byteOffset, rawBuffer.byteLength);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const reserved = view.getUint16(0, true);
  const type = view.getUint16(2, true);
  const count = view.getUint16(4, true);
  if (reserved !== 0 || type !== 1 || count < 1) return null;

  const dirEnd = 6 + count * 16;
  if (dirEnd > bytes.byteLength) return null;

  let best: IcoPngEntry | null = null;

  for (let i = 0; i < count; i++) {
    const entryOffset = 6 + i * 16;
    const width = bytes[entryOffset] || 256;
    const height = bytes[entryOffset + 1] || 256;
    const size = view.getUint32(entryOffset + 8, true);
    const offset = view.getUint32(entryOffset + 12, true);

    if (size < PNG_SIGNATURE.length || offset < dirEnd || offset + size > bytes.byteLength) {
      continue;
    }

    if (!matchesPngSignature(bytes, offset)) {
      continue;
    }

    const area = width * height;
    const bestArea = best ? best.width * best.height : -1;
    if (!best || area > bestArea || (area === bestArea && size > best.size)) {
      best = { width, height, size, offset };
    }
  }

  if (!best) return null;
  return Buffer.from(bytes.subarray(best.offset, best.offset + best.size));
}
