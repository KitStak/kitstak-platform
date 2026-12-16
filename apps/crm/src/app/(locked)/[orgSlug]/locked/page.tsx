import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { PlanLockFrame, PlanLockScreen, billingOnlyLock, warehouseOnlyLock } from '@kitstak/ui/plan-lock';
import { Logo } from '@/features/shell/logo';
import {
  findBillingOnlyOrg,
  findOrgMembership,
  findWarehouseOnlyOrg,
  getSession,
} from '@/server/auth/session';
import { orgCrmAccess } from '@/server/entitlements';
import { getPlanView, portalUrl } from '@/server/plan';
import { LockedSwitcher } from './locked-switcher';

export const metadata: Metadata = { title: 'CRM is not in your plan' };

interface LockedPageProps {
  readonly params: Promise<{ orgSlug: string }>;
}

/**
 * The CRM lock screen (docs/billing/SPEC.md section 9.3): `getPageOrgMembership` sends members of
 * an org whose plan does not include the CRM here. It lives in its own route group, NOT under
 * (app)/[orgSlug], so the gated layout never wraps it (no redirect loop). The words, the price and
 * both links come from `planLockFor` in `@kitstak/billing`, the same in every KitStak app.
 */
export default async function LockedPage({ params }: LockedPageProps) {
  const { orgSlug } = await params;
  const session = await getSession();
  if (!session) redirect(`/login?next=${encodeURIComponent(`/${orgSlug}`)}`);
  const membership = await findOrgMembership(session.user.id, orgSlug, 'membership');
  if (!membership) {
    // A person who only works in the warehouse: no seat here, the WMS and Crew are theirs. The same
    // frame, with a way back to their apps in the Portal.
    const warehouseOrg = await findWarehouseOnlyOrg(session.user.id, orgSlug);
    if (warehouseOrg) {
      const plan = await getPlanView({
        orgId: warehouseOrg.id,
        userId: session.user.id,
        role: 'warehouse',
      }).catch(() => null);
      return (
        <PlanLockFrame
          logo={
            <Link href="/" aria-label="KitStak CRM home">
              <Logo size={24} />
            </Link>
          }
          orgName={warehouseOrg.name}
          switcher={<LockedSwitcher badges={plan?.badges} warehouseOnly />}
        >
          <PlanLockScreen app="crm" lock={warehouseOnlyLock(warehouseOrg.name, portalUrl())} hidePoints />
        </PlanLockFrame>
      );
    }
    // A person who only manages billing: no seat in any app. The same frame, with a way back to Billing.
    const billingOrg = await findBillingOnlyOrg(session.user.id, orgSlug);
    if (!billingOrg) notFound(); // signed in but not a member: do not reveal whether the org exists
    return (
      <PlanLockFrame
        logo={
          <Link href="/" aria-label="KitStak CRM home">
            <Logo size={24} />
          </Link>
        }
        orgName={billingOrg.name}
        switcher={<LockedSwitcher billingOnly />}
      >
        <PlanLockScreen app="crm" lock={billingOnlyLock(billingOrg.name, portalUrl())} hidePoints />
      </PlanLockFrame>
    );
  }

  const plan = await getPlanView({
    orgId: membership.organization.id,
    userId: session.user.id,
    role: membership.roleString,
  });
  // The app layout checks effective access. A billing override or paid plan
  // can coexist with an organization disable, so mirror that gate on return.
  if ((await orgCrmAccess(membership.organization.id)) !== 'locked') {
    redirect(`/${membership.organization.slug}`);
  }
  const lock = plan.lock ?? {
    kind: 'not_in_plan' as const,
    title: 'CRM is turned off for this organization',
    body: 'Contact your organization owner if you need access.',
    priceLine: null,
    primary: null,
    secondary: { label: 'Back to Portal', href: portalUrl() },
    testId: 'plan-lock' as const,
  };

  // The same frame as the WMS, Projects and Pulse lock screens (`PlanLockFrame`).
  return (
    <PlanLockFrame
      logo={
        <Link href="/" aria-label="KitStak CRM home">
          <Logo size={24} />
        </Link>
      }
      orgName={membership.organization.name}
      switcher={<LockedSwitcher badges={plan.badges} />}
    >
      <PlanLockScreen app="crm" lock={lock} hidePoints={!plan.lock} />
    </PlanLockFrame>
  );
}
