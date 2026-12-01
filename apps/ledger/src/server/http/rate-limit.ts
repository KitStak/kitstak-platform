/**
 * A small fixed window rate limit kept in memory, per server instance, for the public invoice
 * page and its PDF (docs/ledger/SPEC.md 4.5.8, "Rate limited"). Good enough to stop a token being
 * guessed by brute force from one address; the token itself has 192 bits.
 */
interface Window {
  start: number;
  count: number;
}

const windows = new Map<string, Window>();
const MAX_KEYS = 10_000;

/** True when this call is allowed. `key` is usually the caller's address and the route. */
export function allowRequest(key: string, max: number, windowMs: number, now: number = Date.now()): boolean {
  const found = windows.get(key);
  if (!found || now - found.start >= windowMs) {
    if (windows.size >= MAX_KEYS) {
      for (const [oldKey, window] of windows) if (now - window.start >= windowMs) windows.delete(oldKey);
      if (windows.size >= MAX_KEYS) windows.clear();
    }
    windows.set(key, { start: now, count: 1 });
    return true;
  }
  found.count += 1;
  return found.count <= max;
}

/** The caller's address from the proxy headers, or `unknown`. */
export function clientAddress(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || headers.get('x-real-ip')?.trim() || 'unknown';
}

/** The public invoice routes: 60 requests every 10 minutes from one address. */
export const PUBLIC_LIMIT = { max: 60, windowMs: 10 * 60 * 1000 } as const;
