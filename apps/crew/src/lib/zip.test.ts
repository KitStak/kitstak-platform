/** The store only ZIP behind "Export everything" (T-26), the Ledger test with Crew file names. */
import { describe, expect, it } from 'vitest';
import { buildZip, crc32 } from './zip';

const text = (value: string) => new TextEncoder().encode(value);
const u32 = (bytes: Uint8Array, at: number) =>
  new DataView(bytes.buffer, bytes.byteOffset).getUint32(at, true);
const u16 = (bytes: Uint8Array, at: number) =>
  new DataView(bytes.buffer, bytes.byteOffset).getUint16(at, true);

describe('crc32', () => {
  it('matches the published check values', () => {
    expect(crc32(text('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
    expect(crc32(text('The quick brown fox jumps over the lazy dog'))).toBe(0x414fa339);
  });
});

describe('buildZip', () => {
  const at = new Date(Date.UTC(2026, 11, 2, 14, 30, 10));
  const body = 'number,first_name\n1001,Ana\n';
  const zip = buildZip(
    [
      { name: 'people.csv', data: body },
      { name: 'café.csv', data: text('a') },
    ],
    at,
  );

  it('starts with a local header and ends with the central directory record for both files', () => {
    expect(u32(zip, 0)).toBe(0x04034b50);
    const end = zip.length - 22;
    expect(u32(zip, end)).toBe(0x06054b50);
    expect(u16(zip, end + 8)).toBe(2);
    expect(u16(zip, end + 10)).toBe(2);
    expect(u32(zip, u32(zip, end + 16))).toBe(0x02014b50);
  });

  it('stores each file as is, with its CRC, size, UTF-8 flag and DOS time', () => {
    expect(u16(zip, 6) & 0x0800).toBe(0x0800);
    expect(u16(zip, 8)).toBe(0);
    expect(u32(zip, 14)).toBe(crc32(text(body)));
    expect(u32(zip, 18)).toBe(body.length);
    expect(u32(zip, 22)).toBe(body.length);
    const nameLength = u16(zip, 26);
    expect(new TextDecoder().decode(zip.slice(30, 30 + nameLength))).toBe('people.csv');
    expect(new TextDecoder().decode(zip.slice(30 + nameLength, 30 + nameLength + body.length))).toBe(body);
    expect(u16(zip, 12)).toBe(((2026 - 1980) << 9) | (12 << 5) | 2);
    expect(u16(zip, 10)).toBe((14 << 11) | (30 << 5) | 5);
  });
});
