/**
 * Provider tokens at rest (docs/ledger/SPEC.md 8.2): AES-256-GCM under `LEDGER_INTEGRATION_KEY`,
 * a fresh 12 byte nonce per seal. The sealed text is `v1.<nonce>.<tag>.<cipher>` in base64url, so a
 * changed byte anywhere fails to open. Tokens never leave the server.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 'v1';

export class SealError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SealError';
  }
}

/** The 32 byte key from base64 or hex text, or an error in plain words. */
export function parseKey(raw: string | undefined | null): Buffer {
  const text = (raw ?? '').trim();
  if (text === '')
    throw new SealError(
      'LEDGER_INTEGRATION_KEY is not set on this server, so QuickBooks cannot be connected.',
    );
  const hex = /^[0-9a-f]{64}$/i.test(text) ? Buffer.from(text, 'hex') : null;
  const key = hex ?? Buffer.from(text, 'base64');
  if (key.length !== 32)
    throw new SealError('LEDGER_INTEGRATION_KEY must be 32 bytes, written as 64 hex characters or base64.');
  return key;
}

export function seal(plain: string, key: Buffer, aad = 'ledger-sync'): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [
    VERSION,
    nonce.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    body.toString('base64url'),
  ].join('.');
}

export function open(sealed: string, key: Buffer, aad = 'ledger-sync'): string {
  const parts = sealed.split('.');
  if (parts.length !== 4 || parts[0] !== VERSION)
    throw new SealError('A stored token is not in a form Ledger can read. Connect QuickBooks again.');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1]!, 'base64url'));
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(Buffer.from(parts[2]!, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(parts[3]!, 'base64url')), decipher.final()]).toString(
      'utf8',
    );
  } catch {
    throw new SealError(
      'A stored token could not be opened (the key changed or the value was altered). Connect QuickBooks again.',
    );
  }
}
