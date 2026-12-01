/**
 * Who sent a public request, for rate limits. The same trust rule as sign in (`TRUST_PROXY` through
 * `ipAddressFromTrustProxy`, resolved by Better Auth): a forwarded header a client can write is never
 * believed. When no trustworthy address resolves, every such sender shares one bucket.
 */
import { getIP } from 'better-auth/api';
import { ipAddressFromTrustProxy } from '@kitstak/auth';

export function senderAddress(request: Request, trustProxy: string | undefined): string {
  const ipAddress = ipAddressFromTrustProxy(trustProxy);
  return getIP(request, { advanced: ipAddress ? { ipAddress } : {} }) ?? 'unknown';
}
