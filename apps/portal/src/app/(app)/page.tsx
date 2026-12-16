import { portalAllows } from '@/server/portal-permissions';
import { isBillingOnlyRole } from '@kitstak/billing/server';
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Module } from '@kitstak/entitlements';
import { WAREHOUSE_ONLY_APPS, isWarehouseOnlyRole } from '@kitstak/auth/access-control';
import { formatDayShort } from '@kitstak/billing/catalog';
import { getPortalSummary, type BridgeExecutor as CrewBridgeExecutor } from '@kitstak/crew-bridge';
import { parseOrgRole as parseProjectsOrgRole } from '@kitstak/pm-bridge/permissions';
import { getMoneyTiles, type BridgeExecutor as LedgerBridgeExecutor } from '@kitstak/ledger-bridge';
import { db } from '@/server/db';
import { env } from '@/server/env';
import { requirePageSession } from '@/server/session';
import { listUserOrgs, resolveActiveOrg } from '@/server/orgs';
import { getBillingContext } from '@/server/billing/context';
import { getOrgPlan, type ModuleState } from '@/server/entitlements';
import { wasInOrganization } from '@/server/signup';
import { plural, viewOnlyAsk, viewOnlyFix } from '@/features/billing/format';
import {
  AppLauncher,
  type LauncherAction,
  type LauncherApp,
  type LauncherPlanNote,
  type LauncherShortcut,
} from '@/features/launcher/app-launcher';
import { getProjectsCardCounts } from '@/server/onboarding';
import { CreateOrgForm } from '@/features/launcher/create-org-form';
import { LogoMark } from '@/features/shell/logo';
import { firstNameOf, pickGreeting } from '@/lib/greetings';
import { buildSearchHints } from '@/lib/search-hints';
import { getSearchHintNames } from '@/server/search-hints';
import { crewTileTagline } from '@/lib/crew-tile';
import { crewShowsWeeksToApprove, launcherTileAccess } from '@/lib/launcher-access';
import { launcherGrants, readLauncherAppRoles } from '@/server/app-access';
import { ledgerTileStat, type LedgerTileCounts } from '@/lib/ledger-tile';

export const metadata: Metadata = { title: 'Apps' };

interface ProductCopy {
  readonly name: string;
  readonly tagline: string;
}

const PRODUCTS: Readonly<Record<Module, ProductCopy>> = {
  crm: { name: 'KitStak CRM', tagline: 'Deals and pipelines' },
  wms: { name: 'KitStak WMS', tagline: 'Warehouse operations' },
  projects: { name: 'KitStak Projects', tagline: 'Projects, programs and tasks' },
  pulse: { name: 'KitStak Pulse', tagline: 'Job performance and profitability' },
  crew: { name: 'KitStak Crew', tagline: 'People, shifts and the time clock' },
  ledger: { name: 'KitStak Ledger', tagline: 'Invoices, bills and month end close' },
};

function productUrl(module: Module): string {
  switch (module) {
    case 'crm':
      return env.NEXT_PUBLIC_CRM_URL;
    case 'wms':
      return env.NEXT_PUBLIC_WMS_URL;
    case 'projects':
      return env.NEXT_PUBLIC_PROJECTS_URL;
    case 'pulse':
      return env.NEXT_PUBLIC_PULSE_URL;
    case 'crew':
      return env.NEXT_PUBLIC_CREW_URL;
    case 'ledger':
      return env.NEXT_PUBLIC_LEDGER_URL;
  }
}

/**
 * The live words on the Crew tile (docs/crew/SPEC.md 8.7): people on site now and weeks to approve,
 * read through the bridge. The counts are org wide, so they are read only for a person Crew lets
 * see every site; weeks to approve only for one who may approve them. null when they cannot be
 * read: the tile keeps its plain tagline.
 */
async function crewTagline(orgId: string, withWeeks: boolean): Promise<string | null> {
  const summary = await getPortalSummary(db as unknown as CrewBridgeExecutor, { orgId });
  return summary.available ? crewTileTagline(summary, withWeeks) : null;
}

/**
 * The Ledger numbers for this person (docs/ledger/SPEC.md 9.7), read with their own Ledger rights,
 * so a side they may not see is never shown. null when they cannot be read (Ledger not installed
 * here, or an error): the Ledger tile still opens, with no numbers.
 */
async function ledgerCounts(orgId: string, userId: string): Promise<LedgerTileCounts | null> {
  const tiles = await getMoneyTiles(db as unknown as LedgerBridgeExecutor, { orgId, userId });
  return tiles.available ? tiles : null;
}

/**
 * A person who was in an organization before (removed, or left) and is in none now. They are told
 * so in the same words wherever they land: Billing and every signup step send them here (review
 * round 4). A person who never had one is not shown this screen: they name their organization on
 * the signup step, the one screen for that (review round 5).
 */
function NoOrganization() {
  return (
    <section data-testid="no-org-former" className="flex flex-col items-center py-20 text-center">
      <LogoMark size={40} />
      <h1 className="mt-8 text-2xl font-semibold tracking-[-0.02em] text-balance text-fg">
        You are no longer in an organization
      </h1>
      <p className="mt-2 max-w-md text-md text-pretty text-fg-secondary">
        Your account still works, but you are not on a team right now. Ask a teammate to invite you again. Or
        start your own organization below.
      </p>
      <div className="mt-8 flex w-full justify-center">
        <CreateOrgForm />
      </div>
    </section>
  );
}

/**
 * No app opens for this organization: no trial or plan yet, or none of its apps is left. A person
 * who can see billing gets the way to plans. A member is told who to ask, because Billing is closed
 * to them.
 */
function NoAppsOnPlan({
  canSeeBilling,
  canStartTrial,
  askWho,
  appNames = 'CRM, WMS, Projects, Pulse, Crew or Ledger',
}: {
  readonly canSeeBilling: boolean;
  readonly canStartTrial: boolean;
  readonly askWho: string;
  /** The apps this person could use. A warehouse only person: the WMS or Crew. */
  readonly appNames?: string;
}) {
  return (
    <div
      data-testid="launcher-no-apps"
      className="rounded-2xl border border-dashed border-border-default px-6 py-12 text-center"
    >
      <p className="text-md font-semibold text-fg">No apps on your plan yet</p>
      <p className="mt-1 text-sm text-fg-secondary">
        {canSeeBilling
          ? `Add ${appNames} to start using them here.`
          : `Ask ${askWho} to add ${appNames}. They will show up here.`}
      </p>
      {canSeeBilling ? (
        <Link
          href="/billing"
          data-testid="launcher-see-plans"
          className="mt-5 inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-fg hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          {canStartTrial ? 'Start free trial' : 'See plans'}
        </Link>
      ) : (
        // A member cannot add an app. Billing is where they ask for one, with one click (review round 5).
        <Link
          href="/billing"
          data-testid="launcher-ask"
          className="mt-5 inline-flex h-9 items-center rounded-md border border-border-default bg-panel px-4 text-sm font-medium text-fg hover:border-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus pointer-coarse:h-11"
        >
          Ask for an app
        </Link>
      )}
    </div>
  );
}

/**
 * The plan opens apps, but this person may open none of them: no role in any yet. Only an owner or
 * admin of the workspace can give one, so that is who they are told to ask.
 */
function NoAppAccess() {
  return (
    <div
      data-testid="launcher-no-access"
      className="rounded-2xl border border-dashed border-border-default px-6 py-12 text-center"
    >
      <p className="text-md font-semibold text-fg">You do not have access to any apps yet</p>
      <p className="mt-1 text-sm text-fg-secondary">
        Ask an owner or admin of this workspace to give you a role.
      </p>
    </div>
  );
}

/** The launcher: the apps this organization can open, and a search box (BLUEPRINT.md §6). */
export default async function LauncherPage() {
  const session = await requirePageSession('/');
  const orgs = await listUserOrgs(session.user.id);
  const activeOrg = await resolveActiveOrg(session, orgs);
  if (!activeOrg) {
    // Never had an organization: the signup step names it (docs/billing/SPEC.md 5.6), so this
    // person sees one screen and one word for that step, whichever page they opened.
    if (!(await wasInOrganization(session.user.id, session.user.email))) redirect('/signup/company');
    return <NoOrganization />;
  }

  // A person who only manages billing has no apps to open (review round 2). Billing is their home.
  if (isBillingOnlyRole(activeOrg.roleString)) redirect('/billing');
  // A person who only works in the warehouse opens the WMS and Crew, nothing else (pricing 2026-12).
  // With `billing` as well (`warehouse,billing`) they also see Billing, like any billing manager.
  const warehouseOnly = isWarehouseOnlyRole(activeOrg.roleString);
  const warehouseApps: readonly Module[] = WAREHOUSE_ONLY_APPS;

  // The billing context is cached per request: the shell notices read the same one.
  const [billing, { modules, state: plan, devAllowAll }] = await Promise.all([
    getBillingContext(),
    getOrgPlan(activeOrg.id),
  ]);
  const access = billing?.access ?? null;
  const timeZone = billing?.timeZone ?? 'UTC';
  const askWho = access?.ownerName ?? 'your organization owner';

  /**
   * The one quiet line under an app's tagline (docs/billing/SPEC.md 9.5). The same PlanState drives
   * billing home and the plan notice above the page, so the words never disagree. An app that is
   * simply on and paid for says nothing.
   */
  const planNoteFor = (state: ModuleState): LauncherPlanNote | null => {
    switch (state.badge) {
      case 'trial':
        if (!plan.trial) return null;
        return {
          tone: 'muted',
          text:
            plan.phase === 'active'
              ? `Free trial. First payment on ${formatDayShort(plan.nextCharge?.at ?? plan.trial.endsAt, timeZone)}.`
              : `${plural(plan.trial.daysLeft, 'day', 'days')} left in your free trial`,
        };
      case 'past_due':
        return {
          tone: 'warning',
          text: plan.pastDue
            ? `Payment past due. Open until ${formatDayShort(plan.pastDue.accessChangesAt, timeZone)}.`
            : 'Payment past due',
        };
      case 'view_only':
        // The same fix the plan notice names for this state ("Pick a plan", "Update card", "Start again now").
        // A person who can pay reads the fix. An admin, who can see billing but cannot pay, reads who to ask.
        return {
          tone: 'danger',
          text: access?.canManage
            ? `View only. ${viewOnlyFix(plan.phase)}`
            : access?.canView
              ? `View only. ${viewOnlyAsk(plan.phase, askWho)}`
              : `View only. Ask ${askWho} to pick a plan.`,
        };
      case 'not_in_plan':
      case 'included':
      case 'active':
        return null;
    }
  };

  // A tile shows only for an app the plan opens and this person may open, by the app's own role
  // (CFG-01): never a tile that leads to "Ask an admin for access". A role that cannot be read
  // hides the tile. A warehouse only person sees only the WMS and Crew, whatever else the plan holds.
  const entitledTo = (module: Module): boolean =>
    modules.some((state) => state.module === module && state.entitled);
  const offered = (module: Module): boolean =>
    entitledTo(module) && (!warehouseOnly || warehouseApps.includes(module));
  // View only as the WMS reads it: the dev switch opens it in full (wmsAccessForOrg).
  const wmsViewOnly =
    !devAllowAll && modules.some((state) => state.module === 'wms' && state.plan.access === 'read_only');
  const roles = await readLauncherAppRoles(
    { orgId: activeOrg.id, userId: session.user.id, roleString: activeOrg.roleString, wmsViewOnly },
    offered,
  );
  const grants = await launcherGrants(activeOrg.id, session.user.id, offered);
  const tileFor = (module: Module) => {
    const hidden = { opens: false } as const;
    if (!offered(module)) return hidden;
    const tile = launcherTileAccess(module, roles);
    const rows = grants.get(module);
    if (!rows) return tile;
    if (module === 'crew' && tile.opens && tile.path === '/me' && !rows.length) return tile;
    if (!rows.length) return hidden;
    if (module === 'wms') return tile;
    if (
      module === 'projects' &&
      !rows.some(
        (row) =>
          row.scopes?.project === 'all' &&
          row.role === 'projects.' + parseProjectsOrgRole(activeOrg.roleString),
      )
    )
      return { opens: true, path: '/', live: false } as const;
    return tile.opens ? tile : ({ opens: true, path: '/', live: false } as const);
  };
  const live = (module: Module): boolean => {
    const tile = tileFor(module);
    return tile.opens && tile.live;
  };

  // The Projects card says what is in it ("9 projects · 4 programs") once anything is, counting only
  // the projects this person may see. The Crew and Ledger tiles carry live numbers, read only for a
  // tile that shows with its numbers.
  const projectsRole = parseProjectsOrgRole(activeOrg.roleString);
  const [projectsCounts, hintNames, crewLive, ledger] = await Promise.all([
    live('projects') && projectsRole
      ? getProjectsCardCounts(activeOrg.id, { role: projectsRole, userId: session.user.id })
      : null,
    getSearchHintNames(activeOrg.id, {
      directory: await portalAllows(activeOrg, session.user.id, 'core.org.update'),
      pulse:
        live('pulse') &&
        (grants.get('pulse')?.some((a) => a.permissions.includes('pulse.workspace.read')) ?? true),
    }),
    live('crew') ? crewTagline(activeOrg.id, crewShowsWeeksToApprove(roles)) : null,
    live('ledger') ? ledgerCounts(activeOrg.id, session.user.id) : null,
  ]);

  // Apps that are not on the plan are left out; Billing lists them. A view only app still opens.
  const apps: readonly LauncherApp[] = modules.flatMap((state) => {
    const tile = tileFor(state.module);
    if (!tile.opens) return [];
    return [
      {
        module: state.module,
        ...PRODUCTS[state.module],
        ...(state.module === 'projects' && projectsCounts ? { tagline: projectsCounts.label } : {}),
        ...(state.module === 'crew' && crewLive ? { tagline: crewLive } : {}),
        ...(state.module === 'ledger' ? { stat: ledgerTileStat(ledger) } : {}),
        href:
          tile.path === '/'
            ? productUrl(state.module)
            : `${productUrl(state.module).replace(/\/+$/, '')}${tile.path}`,
        planNote: planNoteFor(state),
      },
    ];
  });

  // Quick action pills under the search box. Inviting is for owners and admins; Billing for whoever can see it.
  const canInvite = await portalAllows(activeOrg, session.user.id, 'core.invitations.create');
  const actions: readonly LauncherAction[] = [
    ...(canInvite ? [{ id: 'invite', label: 'Invite a teammate', href: '/settings/organization' }] : []),
    ...(access?.canView ? [{ id: 'billing', label: 'Plan and billing', href: '/billing' }] : []),
    { id: 'api-tokens', label: 'API tokens', href: '/settings/api-tokens' },
    { id: 'account', label: 'Your account', href: '/settings/account' },
  ];
  // The last icon in the row adds more apps. Billing is where an owner adds one and a member asks for one.
  // A warehouse only person adds no apps, unless they also manage billing.
  const shortcut: LauncherShortcut | null =
    warehouseOnly && !access?.canView ? null : { label: 'Add more', href: '/billing' };

  if (apps.length === 0) {
    // The plan opens apps for this person, but they have no role in any of them yet.
    if (modules.some((state) => offered(state.module))) {
      return (
        <section className="mx-auto w-full max-w-[720px]">
          <h1 className="mb-6 text-2xl font-semibold tracking-[-0.02em] text-fg">Your apps</h1>
          <NoAppAccess />
        </section>
      );
    }
    return (
      <section className="mx-auto w-full max-w-[720px]">
        <h1 className="mb-6 text-2xl font-semibold tracking-[-0.02em] text-fg">Your apps</h1>
        <NoAppsOnPlan
          canSeeBilling={access?.canView ?? false}
          canStartTrial={(access?.canStartTrial ?? false) && plan.phase === 'none' && plan.trialEligible}
          askWho={askWho}
          {...(warehouseOnly ? { appNames: 'the WMS or Crew' } : {})}
        />
      </section>
    );
  }

  // A new greeting each visit, in the person's own time zone ("Good morning" only in the morning).
  const greeting = pickGreeting(new Date(), timeZone);

  // Questions about the team's own customers and job types, picked on the server like the greeting.
  const searchHints = buildSearchHints(hintNames);

  return (
    <AppLauncher
      greeting={greeting}
      firstName={firstNameOf(session.user.name)}
      searchHints={searchHints}
      apps={apps}
      actions={actions}
      shortcut={shortcut}
    />
  );
}
