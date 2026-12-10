/**
 * Keys for the kiosk (docs/crew/SPEC.md 6.2). Each tablet has its own RSA OAEP key pair: the tablet
 * gets the public key and encrypts a PIN it queues while offline; the server keeps the private key
 * sealed with AES-256-GCM under a key derived (HKDF) from its secret (`CREW_KIOSK_PRIVATE_KEY`, else
 * `BETTER_AUTH_SECRET`). No PIN hash ever leaves the server. Also the short person token the kiosk
 * gets after a good PIN (2 minutes, one tablet, one person), signed with HMAC. Pure (node:crypto).
 */
import {
  constants,
  createCipheriv,
  createDecipheriv,
  createHmac,
  generateKeyPairSync,
  hkdfSync,
  privateDecrypt,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

function secret(): string {
  const value = process.env.CREW_KIOSK_PRIVATE_KEY?.trim() || process.env.BETTER_AUTH_SECRET?.trim();
  if (!value || value.length < 16)
    throw new Error('The kiosk needs CREW_KIOSK_PRIVATE_KEY or BETTER_AUTH_SECRET to be set.');
  return value;
}

const sealKey = (): Buffer => Buffer.from(hkdfSync('sha256', secret(), 'kitstak-crew-kiosk', 'seal-v1', 32));
const tokenKey = (): Buffer =>
  Buffer.from(hkdfSync('sha256', secret(), 'kitstak-crew-kiosk', 'person-token-v1', 32));

export interface KioskKeyPair {
  /** SPKI DER, base64: what the tablet imports with WebCrypto. */
  readonly publicKey: string;
  /** The PKCS8 private key, sealed. */
  readonly privateKeyEnc: string;
}

export function sealText(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sealKey(), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join(
    '.',
  );
}

export function unsealText(sealed: string): string {
  const [version, iv, tag, body] = sealed.split('.');
  if (version !== 'v1' || !iv || !tag || !body) throw new Error('A sealed kiosk key is damaged.');
  const decipher = createDecipheriv('aes-256-gcm', sealKey(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8');
}

export function newKioskKeyPair(): KioskKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publicKey: Buffer.from(publicKey).toString('base64'), privateKeyEnc: sealText(privateKey) };
}

/** The PIN a tablet encrypted with RSA OAEP (SHA-256), or null when it does not open. Never throws. */
export function openQueuedPin(privateKeyEnc: string, cipherBase64: string): string | null {
  try {
    const plain = privateDecrypt(
      { key: unsealText(privateKeyEnc), padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      Buffer.from(cipherBase64, 'base64'),
    ).toString('utf8');
    return /^\d{4,6}$/.test(plain) ? plain : null;
  } catch {
    return null;
  }
}

/** How long a person token lasts after a good PIN (SPEC 6.2: 2 minutes). */
export const PERSON_TOKEN_SECONDS = 120;

export function signPersonToken(deviceId: string, personId: string, now: Date = new Date()): string {
  const exp = Math.floor(now.getTime() / 1000) + PERSON_TOKEN_SECONDS;
  const payload = `${deviceId}.${personId}.${exp}`;
  const mac = createHmac('sha256', tokenKey()).update(payload).digest('base64url');
  return `${Buffer.from(payload).toString('base64url')}.${mac}`;
}

/** The person a token was made for, when it is for this tablet and not expired. */
export function readPersonToken(token: string, deviceId: string, now: Date = new Date()): string | null {
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  let payload: string;
  try {
    payload = Buffer.from(body, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  const expected = createHmac('sha256', tokenKey()).update(payload).digest();
  const given = Buffer.from(mac, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const [device, personId, exp] = payload.split('.');
  if (device !== deviceId || !personId || Number(exp) < Math.floor(now.getTime() / 1000)) return null;
  return personId;
}
