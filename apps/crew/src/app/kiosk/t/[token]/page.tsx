import type { Metadata, Viewport } from 'next';
import { InactiveLink } from '@/features/phase/inactive-link';
import { KioskApp } from '@/features/kiosk/kiosk-app';
import { lookupDevice } from '@/server/domain/kiosk-public';

const TOKEN_RE = /^[A-Za-z0-9_-]{20,100}$/;

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ token: string }>;
}): Promise<Metadata> {
  const { token } = await params;
  return {
    title: 'Time clock',
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
    ...(TOKEN_RE.test(token)
      ? { manifest: `/kiosk/manifest.webmanifest?t=${encodeURIComponent(token)}` }
      : {}),
    appleWebApp: { capable: true, title: 'Time clock', statusBarStyle: 'default' },
  };
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
};

/**
 * `/kiosk/t/[token]` (docs/crew/SPEC.md 6.2): the time clock, opened from a device link. Public, no
 * login (src/proxy.ts does not gate it). A revoked link or a workspace without Crew in its plan
 * answers "This link is not active." While Crew is view only the time clock still loads, so the
 * tablet keeps its saved punches, and shows that punches are paused (LC-7). The token is never
 * echoed into the page text.
 */
export default async function Page({ params }: { readonly params: Promise<{ token: string }> }) {
  const { token } = await params;
  const found = TOKEN_RE.test(token) ? await lookupDevice(token).catch(() => null) : null;
  if (!found) return <InactiveLink what="time clock link" />;
  return <KioskApp token={token} deviceKey={token.slice(0, 12)} />;
}
