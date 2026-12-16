import { canCrew } from '@/lib/permissions';
import { headers } from 'next/headers';
import { AppShell, LockedFrame, NoAccessScreen } from '@/features/shell';
import { loadShell } from '@/features/shell/shell-frame';
import { requirePageContext } from '@/server/session';

/** Pages a person with role none may still open: their own work, the phone clock and the claim step. */
const OPEN_TO_EVERY_MEMBER = /^\/(me|clock|welcome)(\/|\?|$)/;

/**
 * Signed in frame: session and active org, then two gates before any page renders.
 *  1. Plan: Crew must be in the org's plan (docs/crew/SPEC.md 3.4), else the lock screen with the
 *     Portal billing link. View only opens the app with the banner; the server refuses changes.
 *  2. Crew role: the person must have one, else "Ask an admin for access". A linked person with
 *     role none still gets My work and the phone clock, and anyone may open the claim step.
 */
export default async function AppLayout({ children }: { readonly children: React.ReactNode }) {
  const path = (await headers()).get('x-ks-path') ?? '/';
  const context = await requirePageContext(path);
  const shell = await loadShell(context);
  if (shell.lock) return <LockedFrame lock={shell.lock} context={shell.shellContext} />;
  if (!canCrew(shell.access, 'crew:read') && !OPEN_TO_EVERY_MEMBER.test(path)) {
    return (
      <AppShell context={shell.shellContext}>
        <NoAccessScreen orgName={context.org.name} portalUrl={shell.urls.portal} />
      </AppShell>
    );
  }
  return <AppShell context={shell.shellContext}>{children}</AppShell>;
}
