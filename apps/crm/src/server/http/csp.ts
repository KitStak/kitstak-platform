/**
 * Content-Security-Policy for every CRM page (nonce based, `strict-dynamic`). The builder is
 * shared: `@kitstak/auth/csp` holds the policy and the nonce, the same for CRM, Crew, Ledger and
 * Pulse. This file is CRM's binding. It stays pure, so `src/proxy.ts` can use it.
 *
 * What CRM adds is the Portal address it was built with (NEXT_PUBLIC_PORTAL_URL), read here so the
 * shared code never reads the environment. CRM has no print page policy, and its proxy writes the
 * `x-nonce` header by name, so neither is exported here.
 */
import { portalConnectSources as portalOriginSources } from '@kitstak/auth/csp';

export { buildContentSecurityPolicy, createNonce } from '@kitstak/auth/csp';

/** The Portal origin, for `connect-src` (the app switcher asks the Portal search from this page). */
export function portalConnectSources(
  url: string | undefined = process.env.NEXT_PUBLIC_PORTAL_URL,
): readonly string[] {
  return portalOriginSources(url);
}
