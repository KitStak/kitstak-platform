import { constants, createPublicKey, publicEncrypt } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  newKioskKeyPair,
  openQueuedPin,
  readPersonToken,
  sealText,
  signPersonToken,
  unsealText,
} from './kiosk-keys';

beforeAll(() => {
  process.env.BETTER_AUTH_SECRET ??= 'test-secret-that-is-long-enough-for-hkdf';
});

const seal = (publicKey: string, pin: string) =>
  publicEncrypt(
    {
      key: createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' }),
      padding: constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
    },
    Buffer.from(pin),
  ).toString('base64');

describe('kiosk keys (SPEC 6.2)', () => {
  it('a PIN sealed with the tablet key opens only with that tablet key', () => {
    const one = newKioskKeyPair();
    const two = newKioskKeyPair();
    expect(openQueuedPin(one.privateKeyEnc, seal(one.publicKey, '2468'))).toBe('2468');
    expect(openQueuedPin(two.privateKeyEnc, seal(one.publicKey, '2468'))).toBeNull();
    expect(openQueuedPin(one.privateKeyEnc, 'not base64 at all')).toBeNull();
    expect(openQueuedPin(one.privateKeyEnc, seal(one.publicKey, 'abcd'))).toBeNull();
  });

  it('the private key is sealed, never stored plain', () => {
    const pair = newKioskKeyPair();
    expect(pair.privateKeyEnc).not.toContain('PRIVATE KEY');
    expect(unsealText(sealText('hello'))).toBe('hello');
    const damaged = `${pair.privateKeyEnc.slice(0, -4)}AAAA`;
    expect(() => unsealText(damaged)).toThrow();
  });

  it('a person token works for 2 minutes, on one tablet, for one person', () => {
    const now = new Date('2026-12-01T12:00:00Z');
    const token = signPersonToken('device-a', 'person-1', now);
    expect(readPersonToken(token, 'device-a', new Date(now.getTime() + 60_000))).toBe('person-1');
    expect(readPersonToken(token, 'device-b', now)).toBeNull();
    expect(readPersonToken(token, 'device-a', new Date(now.getTime() + 121_000))).toBeNull();
    expect(readPersonToken(`${token.slice(0, -3)}abc`, 'device-a', now)).toBeNull();
  });
});
