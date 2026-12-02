import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { previewAccess, type Module } from '@kitstak/entitlements';
import { getPortalSummary, type BridgeExecutor as CrewBridgeExecutor } from '@kitstak/crew-bridge';
import { formatDayShort } from '@kitstak/billing/catalog';
import { DashboardFrame, DashboardHeader } from '@kitstak/ui/dashboard';
import { db } from '@/server/db';
import { env } from '@/server/env';
import { CREW_TILE_NAME, crewTileTagline } from '@/lib/crew-tile';
import { getMoneyTiles, ledgerOpenFor, type BridgeExecutor as LedgerBridgeExecutor } from '@kitstak/ledger-bridge';
import { LEDGER_TILE_NAME, LEDGER_TILE_TAGLINE, ledgerTileStat, moneyHomeTiles, type LedgerTileCounts, type MoneyHomeTile } from '@/lib/ledger-tile';
import { requirePageSession } from '@/server/session';
import { listUserOrgs, resolveActiveOrg } from '@/server/orgs';
import { getBillingContext } from '@/server/billing/context';
import { getOrgPlan, type ModuleState } from '@/server/entitlements';
import { wasInOrganization } from '@/server/signup';
import { plural, viewOnlyAsk, viewOnlyFix } from '@/features/billing/format';
import { AppLauncher, type LauncherApp, type LauncherPlanNote } from '@/features/launcher/app-launcher';
import { getProjectsCardCounts } from '@/server/onboarding';
import { CreateOrgForm } from '@/features/launcher/create-org-form';
import { LogoMark } from '@/features/shell/logo';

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
  }
}

/**
 * The Crew tile (docs/crew/SPEC.md 8.7): only for an org the preview gate lets in, and only when Crew
 * is installed in this database. People on site now and weeks to approve come through the bridge;
 * when they cannot be read the tile still opens Crew with its plain description.
 */
async function crewTile(orgId: string): Promise<LauncherApp | null> {
  if (previewAccess('crew', orgId) !== 'full') return null;
  const summary = await getPortalSummary(db as unknown as CrewBridgeExecutor, { orgId });
  if (!summary.available && summary.reason === 'not_installed') return null;
  return {
    module: 'crew',
    name: CREW_TILE_NAME,
    tagline: crewTileTagline(summary.available ? summary : null),
    href: env.NEXT_PUBLIC_CREW_URL.replace(/\/+$/, ''),
    planNote: null,
  };
}

/**
 * The Ledger tile and the home money tiles (docs/ledger/SPEC.md 9.7): only for an org the preview
 * gate lets in, and only when Ledger is installed here. The numbers come through the bridge with the
 * person's own Ledger rights, so each side is hidden from someone who may not see it. When they
 * cannot be read the tile still opens Ledger with its tagline.
 */
async function ledgerHome(orgId: string, userId: string): Promise<{ readonly tile: LauncherApp; readonly money: readonly MoneyHomeTile[] } | null> {
  const ledgerDb = db as unknown as LedgerBridgeExecutor;
  const opened = await ledgerOpenFor(ledgerDb, orgId, (id) => previewAccess('ledger', id));
  if (!opened.open) return null;
  const tiles = await getMoneyTiles(ledgerDb, { orgId, userId });
  const counts: LedgerTileCounts | null = tiles.available ? tiles : null;
  return {
    tile: { module: 'ledger', name: LEDGER_TILE_NAME, tagline: LEDGER_TILE_TAGLINE, stat: ledgerTileStat(counts), href: env.NEXT_PUBLIC_LEDGER_URL.replace(/\/+$/, ''), planNote: null },
    money: moneyHomeTiles(counts),
  };
}

/** The two money tiles under the apps: each opens its Ledger page. */
function MoneyTiles({ tiles }: { readonly tiles: readonly MoneyHomeTile[] }) {
  const base = env.NEXT_PUBLIC_LEDGER_URL.replace(/\/+$/, '');
  return (
    <section aria-label="Money" className="mt-6 grid gap-5 sm:grid-cols-2" data-testid="home-money">
      {tiles.map((tile) => (
        <a
          key={tile.key}
          href={`${base}${tile.path}`}
          target="_blank"
          rel="noopener"
          data-testid={`home-money-${tile.key}`}
          className="flex flex-col rounded-2xl border border-border-default bg-panel p-5 transition-[border-color,box-shadow] duration-[var(--duration-fast)] ease-out hover:border-border-strong hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          <span className="text-sm font-medium text-fg-secondary">{tile.label}</span>
          <span className="mt-1 text-2xl font-semibold tabular-nums text-fg">{tile.value}</span>
          <span className="mt-1 text-xs text-fg-muted">{tile.caption}</span>
          <span className="sr-only">(opens KitStak Ledger in a new tab)</span>
        </a>
      ))}
    </section>
  );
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
      <h1 className="mt-8 text-2xl font-semibold tracking-[-0.02em] text-balance text-fg">You are no longer in an organization</h1>
      <p className="mt-2 max-w-md text-md text-pretty text-fg-secondary">
        Your account still works, but you are not on a team right now. Ask a teammate to invite you again. Or start your own organization below.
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
function NoAppsOnPlan({ canSeeBilling, canStartTrial, askWho }: { readonly canSeeBilling: boolean; readonly canStartTrial: boolean; readonly askWho: string }) {
  return (
    <div data-testid="launcher-no-apps" className="rounded-2xl border border-dashed border-border-default px-6 py-12 text-center">
      <p className="text-md font-semibold text-fg">No apps on your plan yet</p>
      <p className="mt-1 text-sm text-fg-secondary">
        {canSeeBilling
          ? 'Add CRM, WMS, Projects or Pulse to start using them here.'
          : `Ask ${askWho} to add CRM, WMS, Projects or Pulse. They will show up here.`}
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
  if (activeOrg.role === 'billing') redirect('/billing');

  // The billing context is cached per request: the shell notices read the same one.
  const [billing, { modules, state: plan }] = await Promise.all([getBillingContext(), getOrgPlan(activeOrg.id)]);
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
          text: plan.pastDue ? `Payment past due. Open until ${formatDayShort(plan.pastDue.accessChangesAt, timeZone)}.` : 'Payment past due',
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

  // The Projects card says what is in it ("9 projects · 4 programs") once anything is.
  const projectsCounts = modules.some((state) => state.module === 'projects' && state.entitled)
    ? await getProjectsCardCounts(activeOrg.id)
    : null;

  // Apps that are not on the plan are left out; Billing lists them. A view only app still opens.
  const planApps: readonly LauncherApp[] = modules
    .filter((state) => state.entitled)
    .map((state) => ({
      module: state.module,
      ...PRODUCTS[state.module],
      ...(state.module === 'projects' && projectsCounts ? { tagline: projectsCounts.label } : {}),
      href: productUrl(state.module),
      planNote: planNoteFor(state),
    }));
  const [crew, ledger] = await Promise.all([crewTile(activeOrg.id), ledgerHome(activeOrg.id, session.user.id)]);
  const apps: readonly LauncherApp[] = [...planApps, ...(crew ? [crew] : []), ...(ledger ? [ledger.tile] : [])];

  return (
    <DashboardFrame app="portal" className="mx-auto w-full max-w-[1110px]">
      <DashboardHeader title="Your apps" />
      {apps.length > 0 ? (
        <>
          <AppLauncher apps={apps} />
          {ledger && ledger.money.length > 0 ? <MoneyTiles tiles={ledger.money} /> : null}
        </>
      ) : (
        <NoAppsOnPlan
          canSeeBilling={access?.canView ?? false}
          canStartTrial={(access?.canStartTrial ?? false) && plan.phase === 'none' && plan.trialEligible}
          askWho={askWho}
        />
      )}
    </DashboardFrame>
  );
}
