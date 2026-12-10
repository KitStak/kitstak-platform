/**
 * Content-Security-Policy builder (nonce-based, `strict-dynamic`). Pure; used by `src/proxy.ts`.
 * `style-src 'unsafe-inline'` is required for inline `style` attributes emitted by Radix,
 * dnd-kit, TanStack Virtual and motion; scripts remain nonce-locked.
 */

export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

/**
 * The Portal origin, for `connect-src`: the shared app switcher (`@kitstak/ui/app-switcher`) asks
 * the Portal search from this page. Same default as NEXT_PUBLIC_PORTAL_URL in the env schema.
 */
export function portalConnectSources(
  url: string | undefined = process.env.NEXT_PUBLIC_PORTAL_URL,
): readonly string[] {
  try {
    return [new URL(url ?? 'http://localhost:3300').origin];
  } catch {
    return [];
  }
}

export function buildContentSecurityPolicy(
  nonce: string,
  isDev: boolean,
  connectSources: readonly string[] = [],
): string {
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(isDev ? ["'unsafe-eval'"] : [])],
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'blob:', 'data:', 'https:'],
    'font-src': ["'self'", 'data:'],
    'connect-src': ["'self'", ...connectSources, ...(isDev ? ['ws:', 'wss:'] : [])],
    'media-src': ["'self'", 'blob:'],
    'worker-src': ["'self'", 'blob:'],
    'frame-src': ["'none'"],
    'frame-ancestors': ["'none'"],
    'form-action': ["'self'"],
    'base-uri': ["'self'"],
    'object-src': ["'none'"],
    'manifest-src': ["'self'"],
  };
  const parts = Object.entries(directives).map(([name, values]) => `${name} ${values.join(' ')}`);
  if (!isDev) parts.push('upgrade-insecure-requests');
  return parts.join('; ');
}
