/**
 * F-118: WEBHOOK_KDF_SECRET can rotate. Decryption tries the current key, then
 * WEBHOOK_KDF_SECRET_PREVIOUS; encryption always uses the current key. The env is validated once
 * per module load, so each case loads the service fresh with its own variables. Also checks that
 * deploy/rekey-secrets.mjs reads and writes exactly what the CRM does.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const OLD = 'old-webhook-kdf-secret-for-tests-00000000';
const NEW = 'new-webhook-kdf-secret-for-tests-11111111';
const OTHER = 'some-other-kdf-secret-for-tests-22222222';
const AUTH = 'test-secret-test-secret-test-secret-1234';

const BASE = {
  BETTER_AUTH_SECRET: AUTH,
  BETTER_AUTH_URL: 'http://localhost:3100',
  DATABASE_URL: 'postgres://test:test@localhost:5544/kitstak_test',
};
const KEYS = ['WEBHOOK_KDF_SECRET', 'WEBHOOK_KDF_SECRET_PREVIOUS', ...Object.keys(BASE)] as const;
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  vi.resetModules();
});

/** The webhooks service under exactly these variables (unset ones removed). */
async function webhooksWith(vars: { WEBHOOK_KDF_SECRET?: string; WEBHOOK_KDF_SECRET_PREVIOUS?: string }) {
  for (const [key, value] of Object.entries(BASE)) process.env[key] = value;
  for (const key of ['WEBHOOK_KDF_SECRET', 'WEBHOOK_KDF_SECRET_PREVIOUS'] as const) {
    const value = vars[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.resetModules();
  return await import('../automations-webhooks');
}

/** The error the CRM throws today for a value its key does not open. */
async function errorUnder(vars: Parameters<typeof webhooksWith>[0], payload: string): Promise<string> {
  const { decryptSecret } = await webhooksWith(vars);
  try {
    decryptSecret(payload);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('expected decryptSecret to throw');
}

describe('webhook secret key rotation (F-118)', () => {
  it('reads a value written under the old key after the rotation', async () => {
    const before = await webhooksWith({ WEBHOOK_KDF_SECRET: OLD });
    const stored = before.encryptSecret('whsec_old');

    const rotating = await webhooksWith({ WEBHOOK_KDF_SECRET: NEW, WEBHOOK_KDF_SECRET_PREVIOUS: OLD });
    expect(rotating.decryptSecret(stored)).toBe('whsec_old');
  });

  it('writes new values with the new key only', async () => {
    const rotating = await webhooksWith({ WEBHOOK_KDF_SECRET: NEW, WEBHOOK_KDF_SECRET_PREVIOUS: OLD });
    const written = rotating.encryptSecret('whsec_new');

    const after = await webhooksWith({ WEBHOOK_KDF_SECRET: NEW });
    expect(after.decryptSecret(written)).toBe('whsec_new');
    const oldOnly = await webhooksWith({ WEBHOOK_KDF_SECRET: OLD });
    expect(() => oldOnly.decryptSecret(written)).toThrow();
  });

  it('still fails, with the same error as before, for a value under neither key', async () => {
    const stranger = (await webhooksWith({ WEBHOOK_KDF_SECRET: OTHER })).encryptSecret('whsec_x');
    const today = await errorUnder({ WEBHOOK_KDF_SECRET: NEW }, stranger);
    const rotating = await errorUnder(
      { WEBHOOK_KDF_SECRET: NEW, WEBHOOK_KDF_SECRET_PREVIOUS: OLD },
      stranger,
    );
    expect(rotating).toBe(today);
    expect(await errorUnder({ WEBHOOK_KDF_SECRET: NEW, WEBHOOK_KDF_SECRET_PREVIOUS: OLD }, 'v2:a:b:c')).toBe(
      'Unsupported webhook secret format',
    );
  });

  it('moves off the legacy BETTER_AUTH_SECRET key with the old value as the previous one', async () => {
    const legacy = (await webhooksWith({})).encryptSecret('whsec_legacy');
    const rotating = await webhooksWith({ WEBHOOK_KDF_SECRET: NEW, WEBHOOK_KDF_SECRET_PREVIOUS: AUTH });
    expect(rotating.decryptSecret(legacy)).toBe('whsec_legacy');
  });

  it('refuses a previous secret shorter than 32 characters', async () => {
    const service = await webhooksWith({ WEBHOOK_KDF_SECRET: NEW, WEBHOOK_KDF_SECRET_PREVIOUS: 'too-short' });
    expect(() => service.encryptSecret('x')).toThrow(/WEBHOOK_KDF_SECRET_PREVIOUS must be at least 32/);
  });

  it('agrees with deploy/rekey-secrets.mjs on the key and the format', async () => {
    interface Codec {
      keyFrom(raw: string, name: string): Buffer;
      seal(key: Buffer, plaintext: string): string;
      open(key: Buffer, payload: string): string;
    }
    const script = new URL('../../../../../../deploy/rekey-secrets.mjs', import.meta.url).href;
    const { crmCodec } = (await import(/* @vite-ignore */ script)) as { crmCodec: Codec };
    const service = await webhooksWith({ WEBHOOK_KDF_SECRET: NEW });
    const key = crmCodec.keyFrom(NEW, 'NEW_WEBHOOK_KDF_SECRET');
    expect(key.equals(service.webhookKeyFor(NEW))).toBe(true);
    expect(crmCodec.open(key, service.encryptSecret('whsec_app'))).toBe('whsec_app');
    expect(service.decryptSecret(crmCodec.seal(key, 'whsec_script'))).toBe('whsec_script');

    // A secret pasted with a trailing line break: the CRM hashes it as given, so the script must too.
    const padded = `${NEW}\n`;
    const paddedService = await webhooksWith({ WEBHOOK_KDF_SECRET: padded });
    const paddedKey = crmCodec.keyFrom(padded, 'NEW_WEBHOOK_KDF_SECRET');
    expect(paddedKey.equals(paddedService.webhookKeyFor(padded))).toBe(true);
    expect(paddedService.decryptSecret(crmCodec.seal(paddedKey, 'whsec_padded'))).toBe('whsec_padded');
  });
});
