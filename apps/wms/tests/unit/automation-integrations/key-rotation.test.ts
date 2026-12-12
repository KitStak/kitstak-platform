/**
 * F-118: INTEGRATION_KEY can rotate. Decryption tries the current key, then
 * INTEGRATION_KEY_PREVIOUS; encryption always uses the current key. The vault reads the
 * environment on every call. Also checks that deploy/rekey-secrets.mjs reads and writes exactly
 * what the WMS does.
 */
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { decryptCredentials, encryptCredentials } from '@/server/integrations/crypto';

const OLD = randomBytes(32).toString('hex');
const NEW = randomBytes(32).toString('base64');
const OTHER = randomBytes(32).toString('hex');

const KEYS = ['INTEGRATION_KEY', 'INTEGRATION_KEY_PREVIOUS'] as const;
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

function keys(current: string, previous?: string): void {
  process.env.INTEGRATION_KEY = current;
  if (previous === undefined) delete process.env.INTEGRATION_KEY_PREVIOUS;
  else process.env.INTEGRATION_KEY_PREVIOUS = previous;
}

describe('integration key rotation (F-118)', () => {
  it('reads a value written under the old key after the rotation', () => {
    keys(OLD);
    const stored = encryptCredentials({ accessToken: 'shpat_old' });
    keys(NEW, OLD);
    expect(decryptCredentials(stored)).toEqual({ accessToken: 'shpat_old' });
  });

  it('writes new values with the new key only', () => {
    keys(NEW, OLD);
    const written = encryptCredentials({ password: 'pw' });
    keys(NEW);
    expect(decryptCredentials(written)).toEqual({ password: 'pw' });
    keys(OLD);
    expect(decryptCredentials(written)).toBeNull();
  });

  it('still returns null for a value under neither key', () => {
    keys(OTHER);
    const stranger = encryptCredentials({ apiKey: 'k' });
    keys(NEW, OLD);
    expect(decryptCredentials(stranger)).toBeNull();
    expect(decryptCredentials('v1.bad.token.x')).toBeNull();
  });

  it('never lets a malformed previous key hide a value under the current key', () => {
    keys(NEW, 'not-32-bytes');
    const written = encryptCredentials({ apiKey: 'k' });
    expect(decryptCredentials(written)).toEqual({ apiKey: 'k' });
  });

  it('agrees with deploy/rekey-secrets.mjs on the key and the format', async () => {
    interface Codec {
      keyFrom(raw: string, name: string): Buffer;
      seal(key: Buffer, plaintext: string): string;
      open(key: Buffer, payload: string): string;
    }
    const script = new URL('../../../../../deploy/rekey-secrets.mjs', import.meta.url).href;
    const { wmsCodec } = (await import(/* @vite-ignore */ script)) as { wmsCodec: Codec };
    const key = wmsCodec.keyFrom(NEW, 'NEW_INTEGRATION_KEY');
    keys(NEW);
    expect(JSON.parse(wmsCodec.open(key, encryptCredentials({ accessToken: 'app' })))).toEqual({
      accessToken: 'app',
    });
    expect(decryptCredentials(wmsCodec.seal(key, JSON.stringify({ accessToken: 'script' })))).toEqual({
      accessToken: 'script',
    });
  });
});
