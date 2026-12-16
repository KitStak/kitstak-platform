import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { AppShell, LockedFrame, NoAccessScreen } from '@/features/shell';
import { routeMissing } from '@/features/routes/route-missing';
import { loadShell } from '@/features/shell/shell-frame';
import { requirePageContext } from '@/server/session';

/**
 * Signed in frame: session and active org, then two gates before any page renders.
 *  1. The plan gate (SPEC 3.1): Ledger must be in the org's plan (else the lock screen with the
 *     Portal billing link, no navigation). View only opens the app with the banner on top.
 *  2. The Ledger role (SPEC 3.2): the person must have one (else "Ask an admin for access").
 * The shell also makes the org's defaults on the first read (chart, terms, numbering, settings).
 */
export default async function AppLayout({ children }: { readonly children: React.ReactNode }) {
  const path = (await headers()).get('x-ks-path') ?? '/';
  const context = await requirePageContext(path);
  const shell = await loadShell(context);
  if (shell.shellContext === null)
    return <LockedFrame orgName={context.org.name} lock={shell.lock} {...shell.switcher} />;
  // No Ledger role: a friendly screen, never a money page. (An admin always has a role, so the claim step is on Home and Welcome.)
  if (shell.access.rights.length === 0) {
    return (
      <AppShell context={shell.shellContext}>
        <NoAccessScreen orgName={context.org.name} portalUrl={shell.urls.portal} />
      </AppShell>
    );
  }
  // Unknown records, reports, sections and months answer a real 404. The (app) loading boundary
  // starts streaming (status 200) before the page runs, so check here, before any Suspense.
  if (await routeMissing(shell.ctx, path, shell.access.rights)) notFound();
  return <AppShell context={shell.shellContext}>{children}</AppShell>;
}
