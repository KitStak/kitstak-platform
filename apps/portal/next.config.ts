import type { NextConfig } from 'next';
import { PHASE_PRODUCTION_BUILD } from 'next/constants';

const isProd = process.env.NODE_ENV === 'production';

// The attested revision belongs to the verified consumer, not subsequent Portal changes.
function verifyConsumer() {
  let login: string;
  try {
    const target = new URL(process.env.DATABASE_URL ?? '');
    if (!['postgresql:', 'postgres:'].includes(target.protocol) || !target.hostname) throw Error();
    login = decodeURIComponent(target.username).split('.')[0] ?? '';
  } catch {
    throw Error('Billing cutover requires a valid database target');
  }
  const expected = login === 'kitstak_portal' ? 'worker' : 'legacy';
  if (
    !login ||
    (expected === 'legacy' && login.startsWith('kitstak_')) ||
    process.env.BILLING_CONSUMER !== expected ||
    !new RegExp('^' + expected + ':[a-f0-9]{40}$').test(process.env.BILLING_CUTOVER_VERIFIED ?? '')
  )
    throw Error('Billing consumer cutover must be verified for this release');
}

/** Static security headers for every response (same set as apps/crm, minus its per-request CSP). */
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
  },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
  { key: 'X-DNS-Prefetch-Control', value: 'off' },
  ...(isProd
    ? [{ key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' }]
    : []),
];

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
  poweredByHeader: false,
  reactStrictMode: true,
  // Workspace packages are shipped as TypeScript source; Next transpiles them.
  transpilePackages: [
    '@kitstak/auth',
    '@kitstak/billing',
    '@kitstak/contracts',
    '@kitstak/mail',
    '@kitstak/db',
    '@kitstak/entitlements',
    '@kitstak/events',
    '@kitstak/log',
    '@kitstak/pulse-bridge',
    '@kitstak/ledger-bridge',
    '@kitstak/permissions',
    '@kitstak/crew-bridge',
    '@kitstak/pm-bridge',
    '@kitstak/ui',
  ],
  serverExternalPackages: ['pg', 'stripe'],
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
      { source: '/:path*', headers: securityHeaders },
      { source: '/api/:path*', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
    ];
  },
};

export default function configuration(phase: string): NextConfig {
  if (phase === PHASE_PRODUCTION_BUILD && process.env.VERCEL_ENV === 'production') verifyConsumer();
  return nextConfig;
}
