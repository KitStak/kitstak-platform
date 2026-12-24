/** Reads a ZIP back into its files from the directory at its end: checks each entry's size and CRC. */
import { crc32, inflateRawSync } from 'node:zlib';

export function readZip(bytes: Uint8Array): { files: Map<string, string>; comment: string } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // An archive that is not complete ends with a comment, which must reach exactly to the end.
  const end = Buffer.from(bytes).lastIndexOf('PK\u0005\u0006', undefined, 'latin1');
  if (end < 0 || end + 22 + view.getUint16(end + 20, true) !== bytes.length)
    throw new Error('The archive does not end with its end record.');
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const files = new Map<string, string>();
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0; left -= 1) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error('Broken directory entry.');
    const compressed = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    if (view.getUint32(local, true) !== 0x04034b50) throw new Error(`${name}: broken header.`);
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = bytes.subarray(start, start + compressed);
    const data = view.getUint16(at + 10, true) === 8 ? inflateRawSync(raw) : raw;
    if (data.length !== view.getUint32(at + 24, true) || crc32(data) !== view.getUint32(at + 16, true))
      throw new Error(`${name}: wrong size or CRC.`);
    files.set(name, decoder.decode(data));
    at += 46 + nameLength;
  }
  return { files, comment: decoder.decode(bytes.subarray(end + 22)) };
}

export async function readZipStream(body: ReadableStream<Uint8Array>) {
  return readZip(new Uint8Array(await new Response(body).arrayBuffer()));
}
