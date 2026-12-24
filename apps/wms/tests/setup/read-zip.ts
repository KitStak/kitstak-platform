/**
 * Test helper: reads a ZIP the way unzip tools do (from the directory at the end), inflates each
 * entry and checks its CRC. Enough for archives the app writes; not a general reader.
 */
import { crc32, inflateRawSync } from 'node:zlib';

export function readZip(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // An archive that is not complete ends with a comment, which must reach exactly to the end.
  const end = Buffer.from(bytes).lastIndexOf('PK\u0005\u0006', undefined, 'latin1');
  if (end < 0 || end + 22 + view.getUint16(end + 20, true) !== bytes.length)
    throw new Error('No end of directory record');
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  // The byte order mark of a CSV file is kept, so tests can check it.
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const files = new Map<string, string>();
  for (let i = 0; i < count; i += 1) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error('Bad directory entry');
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const compressed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    if (view.getUint32(local, true) !== 0x04034b50) throw new Error(`Bad local header for ${name}`);
    const dataAt = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = bytes.subarray(dataAt, dataAt + compressed);
    const data = method === 8 ? inflateRawSync(raw) : raw;
    if (data.length !== size) throw new Error(`Wrong size for ${name}`);
    if (crc32(data) !== crc) throw new Error(`Wrong CRC for ${name}`);
    files.set(name, decoder.decode(data));
    at += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

/** Collects everything a sink receives. */
export function collector(): { readonly sink: (chunk: Uint8Array) => void; bytes(): Uint8Array } {
  const chunks: Uint8Array[] = [];
  return {
    sink: (chunk) => {
      chunks.push(chunk);
    },
    bytes: () => new Uint8Array(Buffer.concat(chunks)),
  };
}
