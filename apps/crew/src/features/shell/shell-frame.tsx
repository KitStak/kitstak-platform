import { canCrew, CREW_ACTION_MIN, type CrewAction } from '@/lib/permissions';
import 'server-only';
import { isWarehouseOnlyRole } from '@kitstak/auth/access-control';
import type { PlanLock } from '@kitstak/billing/plan-state';
import { AppShell } from './app-shell';
import type { ShellContextValue, ShellProductId } from './shell-context';
import { crewAccessFor, type CrewAccess } from '@/server/domain/access';
import { unreadNoticeCount } from '@/server/domain/notices';
import { ensureSetupOnOpen } from '@/server/domain/roles';
import { readNeedsFix } from '@/server/domain/today-board';
import { countTimeOffWaiting } from '@/server/domain/time-off-reads';
import { toDomainContext } from '@/server/domain/_shared';
import { orgCrewAccess, orgSiblingFlags } from '@/server/entitlements';
import { appUrls } from '@/server/env';
import { crewBillingLink, getPlanView } from '@/server/plan';
import type { CrewContext } from '@/server/session';

export interface LoadedShell {
  /** False when Crew is not in the org's plan: the layout shows the lock screen (SPEC 3.4). */
  readonly entitled: boolean;
  /** The lock screen's words and links from `@kitstak/billing`: set exactly when `entitled` is false. */
  readonly lock: PlanLock | null;
  readonly access: CrewAccess;
  readonly urls: ReturnType<typeof appUrls>;
  readonly shellContext: ShellContextValue;
}

const PRODUCTS: readonly ShellProductId[] = ['crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'];

/**
 * Everything the signed in shell needs: the plan gate, the person's Crew access, sibling flags,
 * plan badges and URLs. Shared by the (app) layout and the root not-found page, so a 404 keeps the
 * shell.
 */
export async function loadShell(context: CrewContext): Promise<LoadedShell> {
  const ctx = toDomainContext(context);
  const [gate, modules, plan] = await Promise.all([
    orgCrewAccess(context.org),
    orgSiblingFlags(context.org.id),
    getPlanView({ orgId: context.org.id, userId: context.user.id, role: context.org.roleString }),
  ]);
  // Not in the plan: the lock screen. View only (trial over, payment late, paused, plan ended)
  // still opens the app, with the banner on top; the server refuses every change.
  const entitled = gate !== 'locked';
  // A locked workspace never reads crew tables.
  const access = entitled
    ? await crewAccessFor(ctx)
    : {
        role: 'none' as const,
        siteIds: null,
        canSeePay: false,
        canSeePrivate: false,
        source: 'org' as const,
        linkedPersonId: null,
      };
  // First open by someone who may manage Crew: the default site is there before a page needs it.
  // Only on a plan that allows changes: a view only workspace is never written to on open.
  // A failure here must not take the shell down; the screens that need a site say so themselves.
  if (gate === 'full')
    await ensureSetupOnOpen(ctx, access).catch((error: unknown) => {
      console.error('[crew] default site not made', { orgId: ctx.orgId, error });
    });
  const urls = appUrls();
  const unreadNotices = entitled ? await unreadNoticeCount(ctx).catch(() => 0) : 0;
  // Nav badges: time cards that need a fix (Time) and time off waiting (Time off). A failed count shows no badge.
  const hasRole = entitled && canCrew(access, 'crew:read');
  const [needsFix, timeOff] = hasRole
    ? await Promise.all([
        readNeedsFix(ctx, { limit: 1 })
          .then((result) => result.total)
          .catch(() => undefined),
        countTimeOffWaiting(ctx)
          .then((result) => result.count)
          .catch(() => undefined),
      ])
    : [undefined, undefined];
  const shellContext: ShellContextValue = {
    user: context.user,
    org: context.org,
    orgRole: context.orgRole,
    orgs: context.orgs,
    crewRole: access.role,
    grantedActions: (Object.keys(CREW_ACTION_MIN) as CrewAction[]).filter((action) =>
      canCrew(access, action),
    ),
    canSeePay: access.canSeePay,
    linkedPersonId: access.linkedPersonId,
    appUrls: urls,
    modules: { ...modules, crew: entitled },
    planBadges: plan.badges,
    // Floor staff with the warehouse only role: the switcher offers the WMS and Crew, nothing else.
    warehouseOnly: isWarehouseOnlyRole(context.org.roleString),
    addHrefs: Object.fromEntries(
      PRODUCTS.map((product) => [product, crewBillingLink({ to: 'add', product }, context.org.id)]),
    ) as Record<ShellProductId, string>,
    plan: { access: gate === 'read_only' ? 'read_only' : 'full', notice: plan.notice },
    unreadNotices,
    badges: { needsFix, timeOff },
  };
  const lock = entitled ? null : (plan.lock ?? fallbackLock(context.org.id, urls.portal));
  return { entitled, lock, access, urls, shellContext };
}

/**
 * The lock screen when the plan view has none to give (allow all off, but the plan read said
 * full while the entitlement row says locked, for example a grant ended a moment ago).
 */
function fallbackLock(orgId: string, portal: string): PlanLock {
  return {
    kind: 'not_in_plan',
    title: 'Crew is not in your plan yet',
    body: 'Add Crew to your plan in the Portal to use it.',
    priceLine: null,
    primary: { label: 'Add Crew to your plan', href: crewBillingLink({ to: 'add', product: 'crew' }, orgId) },
    secondary: { label: 'Back to Portal', href: portal },
    testId: 'plan-lock',
  };
}

/** The signed in shell around arbitrary content. */
export async function ShellFrame({
  context,
  children,
}: {
  readonly context: CrewContext;
  readonly children: React.ReactNode;
}) {
  const shell = await loadShell(context);
  return <AppShell context={shell.shellContext}>{children}</AppShell>;
}
