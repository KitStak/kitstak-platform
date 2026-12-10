import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getAccountFacts } from '@/server/account';
import { env } from '@/server/env';
import { mustChangePassword } from '@/server/password-change';
import { requirePageSession } from '@/server/session';
import { safeReturnUrl } from '@/lib/routes';
import { ChangePasswordForm } from './change-password-form';
import { changePasswordMode } from './mode';

export const metadata: Metadata = { title: 'Change password' };

/**
 * Changes the signed-in user's password with their current one, so this session stays signed in.
 * Forced for a password an administrator set (the portal and CRM guards send them here until it is
 * changed); voluntary from Account, "Change my password". Without a password there is nothing to
 * change here: the Account page sets one.
 */
export default async function ChangePasswordPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const next = typeof params.next === 'string' ? params.next : null;
  // Only sibling KitStak apps may be returned to; anything else falls back to the launcher.
  const returnTo = safeReturnUrl(next, [env.NEXT_PUBLIC_CRM_URL, env.NEXT_PUBLIC_WMS_URL], '/');

  const session = await requirePageSession('/change-password');
  const [mustChange, facts] = await Promise.all([
    mustChangePassword(session.user.id),
    getAccountFacts(session.user.id),
  ]);
  const mode = changePasswordMode({ mustChange, hasPassword: facts?.hasPassword ?? false });
  if (!mode) redirect('/settings/account#password');

  return <ChangePasswordForm email={session.user.email} returnTo={returnTo} mode={mode} />;
}
