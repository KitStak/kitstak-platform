import { Suspense } from 'react';
import type { Metadata } from 'next';
import { AuthedShell } from '@/components/layout/authed-shell';
import { ForbiddenFromUrl } from '@/components/layout/forbidden-from-url';

export const metadata: Metadata = { title: 'Access denied' };

/** The shell reads the session, as in the (app) layout. */
export const instant = false;

/**
 * The page must throw outside the signed in shell. The shell waits for the session, so the build
 * never gets past it, and the status would be stored as 200 (F-191).
 */
export default function StatusLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <>
      <Suspense fallback={null}>{children}</Suspense>
      <AuthedShell>
        <ForbiddenFromUrl />
      </AuthedShell>
    </>
  );
}
