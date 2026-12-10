/**
 * GET /kiosk/manifest.webmanifest?t=<token> (docs/crew/SPEC.md 6.2): installs the time clock as a
 * home screen web app (`display: standalone`, scope `/kiosk/`) that opens straight on its device link.
 */
const TOKEN_RE = /^[A-Za-z0-9_-]{20,100}$/;

export const dynamic = 'force-dynamic';

export function GET(request: Request): Response {
  const token = new URL(request.url).searchParams.get('t') ?? '';
  const startUrl = TOKEN_RE.test(token) ? `/kiosk/t/${token}` : '/kiosk/';
  const manifest = {
    name: 'KitStak Crew time clock',
    short_name: 'Time clock',
    description: 'Clock in and out at the door.',
    start_url: startUrl,
    scope: '/kiosk/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#0b0d12',
    theme_color: '#0b0d12',
    icons: [
      { src: '/icon.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/apple-icon.png', sizes: '180x180', type: 'image/png' },
    ],
  };
  return new Response(JSON.stringify(manifest), {
    headers: {
      'content-type': 'application/manifest+json',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex',
    },
  });
}
