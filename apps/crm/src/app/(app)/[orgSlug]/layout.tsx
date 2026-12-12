import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import {
  findBillingOnlyOrg,
  findWarehouseOnlyOrg,
  getPageOrgMembership,
  getSession,
} from '@/server/auth/session';
import { passwordChangeRedirect } from '@/server/auth/password-change';
import type { OrgContextValue } from '@/features/shell/org-context';
import { orgModuleAccess } from '@/server/entitlements';
import { siblingShows } from '@kitstak/entitlements/sibling';
import { env } from '@/server/env';
import { ledgerBase } from '@/server/services/ledger-bridge';
import { crmBillingLink, getPlanView, portalUrl } from '@/server/plan';
import { buildAppOriginOptions, resolveAppOrigin } from '@kitstak/ui/app-urls';
import { ShellClient } from './shell-client';

interface OrgLayoutProps {
  readonly children: React.ReactNode;
  readonly params: Promise<{ orgSlug: string }>;
}

export async function generateMetadata({ params }: OrgLayoutProps): Promise<Metadata> {
  const { orgSlug } = await params;
  const result = await getPageOrgMembership(orgSlug);
  return {
    title: {
      default: result ? `${result.membership.organization.name} · KitStak CRM` : 'KitStak CRM',
      template: '%s · KitStak CRM',
    },
  };
}

/**
 * Authenticated org frame. Validates the session and org membership on the server (the proxy's
 * cookie check is only optimistic), then renders the client shell with the caller's permissions.
 */
export default async function OrgLayout({ children, params }: OrgLayoutProps) {
  const { orgSlug } = await params;
  const result = await getPageOrgMembership(orgSlug);
  if (!result) {
    const session = await getSession();
    if (!session) redirect(`/login?next=${encodeURIComponent(`/${orgSlug}`)}`);
    // A person who only manages billing has no seat here: the lock screen says so, with a way back.
    const billingOrg = await findBillingOnlyOrg(session.user.id, orgSlug);
    if (billingOrg) redirect(`/${billingOrg.slug}/locked`);
    // A person who only works in the warehouse has no seat here either: the same lock screen.
    const warehouseOrg = await findWarehouseOnlyOrg(session.user.id, orgSlug);
    if (warehouseOrg) redirect(`/${warehouseOrg.slug}/locked`);
    notFound(); // signed in but not a member: do not reveal whether the org exists
  }

  const { session, membership } = result;
  // An administrator-set password has to be replaced first; the portal hosts that screen.
  const changePasswordUrl = await passwordChangeRedirect(session.user.id, membership.organization.slug);
  if (changePasswordUrl) redirect(changePasswordUrl);
  const [access, plan] = await Promise.all([
    orgModuleAccess(membership.organization.id),
    getPlanView({ orgId: membership.organization.id, userId: session.user.id, role: membership.roleString }),
  ]);
  const context: OrgContextValue = {
    org: {
      id: membership.organization.id,
      slug: membership.organization.slug,
      name: membership.organization.name,
      logo: membership.organization.logo,
    },
    user: {
      id: session.user.id,
      name: session.user.name,
      email: session.user.email,
      image: session.user.image ?? null,
      timeZone: session.user.timezone ?? null,
    },
    role: membership.role,
    permissions: membership.permissions,
    apps: {
      // A production build never falls back to localhost, and a Vercel production deployment never
      // links to a vercel.app host (F-70).
      urls: {
        portal: portalUrl(),
        crm: resolveAppOrigin('crm', env.NEXT_PUBLIC_APP_URL, buildAppOriginOptions()),
        wms: resolveAppOrigin('wms', process.env.NEXT_PUBLIC_WMS_URL, buildAppOriginOptions()),
        projects: resolveAppOrigin('projects', env.NEXT_PUBLIC_PROJECTS_URL, buildAppOriginOptions()),
        pulse: resolveAppOrigin('pulse', env.NEXT_PUBLIC_PULSE_URL, buildAppOriginOptions()),
        // Crew and Ledger are paid apps: always listed, and `entitled` plus the plan badges say whether they open.
        crew: resolveAppOrigin('crew', env.NEXT_PUBLIC_CREW_URL, buildAppOriginOptions()),
        ledger: resolveAppOrigin('ledger', ledgerBase(), buildAppOriginOptions()),
      },
      // Full access: the app switcher, and every action that writes into a sibling.
      entitled: {
        crm: access.crm === 'full',
        wms: access.wms === 'full',
        projects: access.projects === 'full',
        pulse: access.pulse === 'full',
        crew: access.crew === 'full',
        ledger: access.ledger === 'full',
      },
      // Not locked: the sibling's data still shows in the CRM's panels, read only when it is view
      // only (CR-4, F-127). The server decides what each panel may do.
      readable: {
        crm: siblingShows(access.crm),
        wms: siblingShows(access.wms),
        projects: siblingShows(access.projects),
        pulse: siblingShows(access.pulse),
        crew: siblingShows(access.crew),
        ledger: siblingShows(access.ledger),
      },
      // Plan state per app (Trial, Active, Payment due, View only, Not in your plan, Included).
      // A row that is not in the plan opens the plan picker with that app turned on.
      planBadges: plan.badges,
      addHrefs: {
        crm: crmBillingLink({ to: 'add', product: 'crm' }),
        wms: crmBillingLink({ to: 'add', product: 'wms' }),
        projects: crmBillingLink({ to: 'add', product: 'projects' }),
        pulse: crmBillingLink({ to: 'add', product: 'pulse' }),
        crew: crmBillingLink({ to: 'add', product: 'crew' }),
        ledger: crmBillingLink({ to: 'add', product: 'ledger' }),
      },
    },
    plan: { access: plan.access === 'read_only' ? 'read_only' : 'full', notice: plan.notice },
  };

  return <ShellClient context={context}>{children}</ShellClient>;
}
