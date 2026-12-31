/**
 * What the kiosk keeps on the tablet (docs/crew/SPEC.md 6.2): the last roster (no PIN hash ever),
 * and the queue of punches made while offline, in IndexedDB, each with a `client_ref` made once on
 * the tablet so a retry never makes a second punch. A queued PIN is encrypted with the tablet's
 * public key (RSA OAEP, WebCrypto) before it is stored. Browser only.
 */
import { ApiStatusError } from '@kitstak/contracts/api-client';
import type { KioskState } from '@/server/domain/kiosk-public';

export interface QueuedPunch {
  readonly clientRef: string;
  readonly personId: string;
  readonly kind: 'in' | 'out' | 'break_start' | 'break_end' | 'switch';
  readonly breakKind: 'meal' | 'rest' | null;
  readonly areaId: string | null;
  readonly pulseJobId?: string | null;
  readonly deviceTime: string;
  readonly via: 'badge' | 'number';
  readonly pinCipher: string | null;
  readonly keyVersion: number;
  /** A small JPEG (base64) taken with the punch, sent after it. */
  readonly photo: string | null;
  readonly attempts: number;
  readonly createdAt: number;
}

const DB_NAME = 'kitstak-crew-kiosk';
const STORE = 'queue';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'clientRef' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('The tablet storage did not open.'));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T> | null,
): Promise<T | null> {
  const db = await openDb();
  try {
    return await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = work(tx.objectStore(STORE));
      let result: T | null = null;
      if (request) request.onsuccess = () => (result = request.result);
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error ?? new Error('The tablet storage failed.'));
      tx.onabort = () => reject(tx.error ?? new Error('The tablet storage failed.'));
    });
  } finally {
    db.close();
  }
}

/** Every queued punch for one tablet link, oldest first. */
export async function readQueue(device: string): Promise<QueuedPunch[]> {
  const all = (
    (await withStore<(QueuedPunch & { device: string })[]>(
      'readonly',
      (store) => store.getAll() as IDBRequest<(QueuedPunch & { device: string })[]>,
    )) ?? []
  ).filter((row) => row.device === device);
  return all.sort((a, b) => a.createdAt - b.createdAt || a.deviceTime.localeCompare(b.deviceTime));
}

export async function addToQueue(device: string, punch: QueuedPunch): Promise<void> {
  await withStore('readwrite', (store) => store.put({ ...punch, device }));
}

export async function removeFromQueue(clientRef: string): Promise<void> {
  await withStore('readwrite', (store) => store.delete(clientRef));
}

export async function bumpAttempts(device: string, punch: QueuedPunch): Promise<void> {
  await withStore('readwrite', (store) => store.put({ ...punch, attempts: punch.attempts + 1, device }));
}

/** A new client_ref: made once on the tablet, kept with the punch until the server has it. */
export function newClientRef(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `k-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** The roster and areas from the last good refresh, so a reload with no network still knows people. */
export function cacheState(device: string, state: KioskState): void {
  try {
    localStorage.setItem(`crew-kiosk:${device}:state`, JSON.stringify(state));
  } catch {
    // Storage full or blocked: the kiosk still works online.
  }
}

export function cachedState(device: string): KioskState | null {
  try {
    const raw = localStorage.getItem(`crew-kiosk:${device}:state`);
    return raw ? (JSON.parse(raw) as KioskState) : null;
  } catch {
    return null;
  }
}

/** SHA-256 hex of what the badge scanner typed (the same hash the server keeps). */
export async function hashBadgeText(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value.trim()));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The PIN sealed with the tablet's public key (RSA OAEP, SHA-256), base64. */
export async function sealPin(publicKeyBase64: string, pin: string): Promise<string> {
  const der = Uint8Array.from(atob(publicKeyBase64), (char) => char.charCodeAt(0));
  const key = await crypto.subtle.importKey('spki', der, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, [
    'encrypt',
  ]);
  const sealed = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, key, new TextEncoder().encode(pin));
  let text = '';
  for (const byte of new Uint8Array(sealed)) text += String.fromCharCode(byte);
  return btoa(text);
}

/** The shared base says what a status means (`kind`) and whether the same punch may work later (`temporary`). */
export class KioskHttpError extends ApiStatusError {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** POST to a kiosk endpoint. Throws `TypeError` when there is no network, `KioskHttpError` when the server says no. */
export async function kioskPost<T>(token: string, path: string, body: unknown, timeoutMs = 8000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`/api/v1/kiosk/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Kiosk ${token}` },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: controller.signal,
    });
    const json = (await response.json().catch(() => null)) as {
      data?: T;
      error?: { code: string; message: string };
    } | null;
    if (!response.ok || !json || json.error)
      throw new KioskHttpError(
        response.status,
        json?.error?.code ?? 'INTERNAL',
        json?.error?.message ?? 'Something went wrong.',
      );
    return json.data as T;
  } catch (error) {
    if (error instanceof KioskHttpError) throw error;
    throw new TypeError('offline');
  } finally {
    clearTimeout(timer);
  }
}
