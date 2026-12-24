import fs from 'node:fs';
import path from 'node:path';
import type { NextConfig } from 'next';

type Redirect = Awaited<ReturnType<NonNullable<NextConfig['redirects']>>>[number];
type HeaderEntry = { key: string; value: string };

const isDev = process.env.NODE_ENV !== 'production';

/** The Portal origin: the shared app switcher asks the Portal search from every page. */
function portalOrigin(): string {
  try {
    return new URL(process.env.NEXT_PUBLIC_PORTAL_URL ?? 'http://localhost:3300').origin;
  } catch {
    return '';
  }
}

/**
 * Content Security Policy — dev/prod aware.
 * Dev requires 'unsafe-eval' for React Fast Refresh; production does not get it.
 */
const cspDirectives = (frameAncestors: string): string =>
  [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "frame-src 'self' blob:",
    // http://127.0.0.1:9101 = the workstation's Direct Print agent (header Printers popover).
    `connect-src 'self' http://127.0.0.1:9101${portalOrigin() ? ` ${portalOrigin()}` : ''}`,
    `frame-ancestors ${frameAncestors}`,
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self'",
  ].join('; ');
const contentSecurityPolicy = cspDirectives("'none'");

/** Stored files and printout previews are shown in same-origin iframes (print preview). */
export const FRAMEABLE_PATHS: readonly string[] = [
  '/api/files/:path*',
  '/api/printouts/preview/:path*',
  '/api/printouts/preview',
];
export function buildFrameableHeaders(): readonly HeaderEntry[] {
  return [
    { key: 'Content-Security-Policy', value: cspDirectives("'self'") },
    { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  ];
}

export const HSTS_VALUE = 'max-age=63072000; includeSubDomains; preload';

/** Security headers. HSTS only in production (it would pin localhost to HTTPS in dev). */
export function buildSecurityHeaders(production: boolean): readonly HeaderEntry[] {
  const base: readonly HeaderEntry[] = [
    { key: 'Content-Security-Policy', value: contentSecurityPolicy },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  ];
  return production ? [...base, { key: 'Strict-Transport-Security', value: HSTS_VALUE }] : base;
}

/** Legacy query-tab URLs (`/orders?tab=shipped`) mapped to their real routes. */
export interface LegacyTabRedirect {
  readonly source: string;
  readonly tab: string;
  readonly destination: string;
}

export const LEGACY_TAB_REDIRECTS: readonly LegacyTabRedirect[] = [
  { source: '/orders', tab: 'shipped', destination: '/orders/shipped' },
  { source: '/orders', tab: 'returns', destination: '/orders/returns' },
  { source: '/receiving', tab: 'history', destination: '/receiving/history' },
  { source: '/receiving', tab: 'vendors', destination: '/receiving/vendors' },
  { source: '/inventory', tab: 'by-location', destination: '/inventory/by-location' },
  { source: '/inventory', tab: 'atp', destination: '/inventory/atp' },
  { source: '/products', tab: 'listings', destination: '/products/listings' },
  { source: '/jobs', tab: 'exceptions', destination: '/jobs/allocation-exceptions' },
  { source: '/settings', tab: 'warehouses', destination: '/settings/warehouses' },
  { source: '/settings', tab: 'carriers', destination: '/integrations/carriers' },
  { source: '/settings', tab: 'audit', destination: '/settings/audit' },
];

/**
 * The menu calls the section Fulfillment, so people type `/fulfillment/orders`. Shipment orders live
 * at `/orders` (F-59). Temporary, so a real Fulfillment route can take the path later.
 */
export const FULFILLMENT_REDIRECTS: readonly Redirect[] = [
  { source: '/fulfillment', destination: '/orders', permanent: false },
  { source: '/fulfillment/orders', destination: '/orders', permanent: false },
  { source: '/fulfillment/orders/:path*', destination: '/orders/:path*', permanent: false },
];

const APP_DIR = path.join(process.cwd(), 'src', 'app');
const ROUTE_ROOTS = [APP_DIR, path.join(APP_DIR, '(app)')];
const PAGE_FILES = ['page.tsx', 'page.ts', 'page.jsx', 'page.js'];

/** True when `src/app[/(app)]/<route>/page.*` exists. */
export function routeExists(route: string, roots: readonly string[] = ROUTE_ROOTS): boolean {
  const segments = route.split('/').filter(Boolean);
  return roots.some((root) => PAGE_FILES.some((file) => fs.existsSync(path.join(root, ...segments, file))));
}

/**
 * Short paths people type that have no page of their own. `/returns` returned 404 in the Nov 28
 * E2E (F-46, KS-18): returns live under Orders. Like the tab redirects, each one only applies once
 * its destination page exists.
 */
export const PATH_ALIASES: readonly { readonly source: string; readonly destination: string }[] = [
  { source: '/returns', destination: '/orders/returns' },
  { source: '/returns/:path*', destination: '/orders/returns/:path*' },
];

export function buildAliasRedirects(
  entries: readonly { readonly source: string; readonly destination: string }[] = PATH_ALIASES,
  exists: (route: string) => boolean = routeExists,
): Redirect[] {
  return entries
    .filter((entry) => exists(entry.destination.replace(/\/:path\*$/, '')))
    .map((entry) => ({ source: entry.source, destination: entry.destination, permanent: false }));
}

/**
 * Builds the redirect list. A legacy URL only redirects once its destination
 * route is implemented, so the current query-tab pages keep working while
 * modules land their real routes. Destinations are re-checked on every build
 * and dev-server start.
 */
export function buildLegacyRedirects(
  entries: readonly LegacyTabRedirect[] = LEGACY_TAB_REDIRECTS,
  exists: (route: string) => boolean = routeExists,
): Redirect[] {
  return entries
    .filter((entry) => exists(entry.destination))
    .map((entry) => ({
      source: entry.source,
      has: [{ type: 'query', key: 'tab', value: entry.tab }],
      destination: entry.destination,
      permanent: true,
    }));
}

/**
 * A dist dir from NEXT_DIST_DIR (the Ledger e2e runs production builds beside the dev server): it lives
 * INSIDE `.next/` so Turbopack ignores it, and `.next-<name>` maps to `.next/<name>` (same rule as apps/ledger).
 */
function distDir(): string {
  const requested = process.env.NEXT_DIST_DIR?.trim();
  if (!requested) return '.next';
  if (requested.startsWith('.next-')) return `.next/${requested.slice('.next-'.length)}`;
  return requested;
}

const nextConfig: NextConfig = {
  distDir: distDir(),
  devIndicators: false,
  // @kitstak/* packages are source-shipped TypeScript (no build step); Next compiles them with the app.
  transpilePackages: [
    '@kitstak/auth',
    '@kitstak/billing',
    '@kitstak/contracts',
    '@kitstak/db',
    '@kitstak/entitlements',
    '@kitstak/export-archive',
    '@kitstak/log',
    '@kitstak/mail',
    '@kitstak/permissions',
    '@kitstak/pm-bridge',
    '@kitstak/programs-engine',
    '@kitstak/pulse-bridge',
    '@kitstak/ui',
    '@kitstak/workflow',
  ],
  // Database drivers stay outside the server bundle: PGlite loads its WASM + data files from
  // its own package directory at runtime (docs/POSTGRES_MIGRATION.md).
  serverExternalPackages: ['@electric-sql/pglite', 'postgres'],
  // Local runtime state (PGlite database, stored files, Playwright auth states) is written
  // under .data/ via process.cwd() paths, which the file tracer would otherwise copy into
  // every server function bundle on a deploy from a working copy. Never ship it.
  outputFileTracingExcludes: {
    '/*': ['.data/**/*'],
    '/**': ['.data/**/*'],
  },
  // The migration SQL is read from disk at runtime (src/server/db/migrate.ts), so ship it with
  // the routes that migrate: the one-off bootstrap and the health check that reports it.
  outputFileTracingIncludes: {
    '/api/admin/bootstrap': ['./drizzle/**/*', './seed-snapshot/**/*'],
    '/api/health': ['./drizzle/**/*'],
  },
  cacheComponents: true,
  // `forbidden()`, for the one page the build stores with a 403: `(status)/access-denied`.
  experimental: { authInterrupts: true },
  partialPrefetching: true,
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [...buildSecurityHeaders(!isDev)],
      },
      // Later entries override the same header keys for these paths.
      ...FRAMEABLE_PATHS.map((source) => ({ source, headers: [...buildFrameableHeaders()] })),
    ];
  },
  async redirects() {
    return [...buildLegacyRedirects(), ...FULFILLMENT_REDIRECTS, ...buildAliasRedirects()];
  },
};

export default nextConfig;
