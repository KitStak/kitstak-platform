/**
 * Content-Security-Policy for every Ledger page. The builder is shared: `@kitstak/auth/csp` holds
 * the policy, the nonce and the print page policy, the same for CRM, Crew, Ledger and Pulse. This
 * file is Ledger's binding. It stays pure, with no server imports, so `src/proxy.ts` can use it.
 *
 * What Ledger adds is the Portal address it was built with (NEXT_PUBLIC_PORTAL_URL), read here so the
 * shared code never reads the environment.
 */
import { portalConnectSources as portalOriginSources } from '@kitstak/auth/csp';

export {
  buildContentSecurityPolicy,
  createNonce,
  NONCE_HEADER,
  PRINT_PAGE_CONTENT_SECURITY_POLICY,
} from '@kitstak/auth/csp';

/** The Portal origin, for `connect-src` (the app switcher asks the Portal search from this page). */
export function portalConnectSources(
  url: string | undefined = process.env.NEXT_PUBLIC_PORTAL_URL,
): readonly string[] {
  return portalOriginSources(url);
}
