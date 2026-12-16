import 'server-only';
import { AppShell } from './app-shell';
import type { ShellContextValue, ShellProductId, ShellSwitcherProps } from './shell-context';
import { canClaimLedger, ensureLedgerSetup, ledgerAccessFor, toDomainContext } from '@/server/domain';
import { orgLedgerAccess, orgModuleFlags } from '@/server/entitlements';
import { appUrls } from '@/server/env';
import { getPlanView, planAddLinks, planLockFallback } from '@/server/plan';
import type { LedgerContext } from '@/server/session';
import { overdueCount } from '@/server/domain/aging-reads';
import { listNotifications } from '@/server/domain/notifications';
import { billsWaitingCount } from '@/server/domain/payables-reads';
import { expensesWaitingCount } from '@/server/domain/expense-reads';
import { unmatchedCount } from '@/server/domain/bank-reads';

/**
 * Everything the signed in shell needs: the plan gate (SPEC 3.1), the person's Ledger role and
 * rights, the claim step, sibling app flags, plan badges and URLs. Shared by the (app) layout and
 * the root not found page, so a 404 keeps the shell. Makes the org's defaults on the first read
 * (SPEC 4). View only opens the app with the banner on top; the server refuses every change.
 */
export async function loadShell(context: LedgerContext) {
  const ctx = toDomainContext(context);
  const urls = appUrls();
  const [gate, flags, plan] = await Promise.all([
    orgLedgerAccess(context.org),
    orgModuleFlags(context.org.id),
    getPlanView({ orgId: context.org.id, userId: context.user.id, role: context.org.roleString }),
  ]);
  const switcher: ShellSwitcherProps = {
    urls,
    modules: { ...flags, ledger: gate !== 'locked' },
    planBadges: plan.badges,
    addHrefs: planAddLinks(context.org.id) as Record<ShellProductId, string>,
  };
  if (gate === 'locked') {
    const lock = plan.lock ?? planLockFallback(context.org.id);
    return { ctx, gate, urls, access: null, claimable: false, shellContext: null, switcher, lock };
  }
  await ensureLedgerSetup(context.org.id);
  const [access, claimable] = await Promise.all([ledgerAccessFor(ctx), canClaimLedger(ctx)]);
  const seesMoney = access.rights.includes('money:read');
  const canApprove = access.rights.includes('bill:approve');
  const canApproveExpenses = access.rights.includes('expense:approve');
  const [overdue, notifications, billsWaiting, expensesWaiting, unmatched] =
    access.rights.length === 0
      ? [null, { rows: [], unread: 0 }, null, null, null]
      : await Promise.all([
          overdueCount(ctx, seesMoney),
          listNotifications(ctx, seesMoney),
          billsWaitingCount(ctx, canApprove),
          expensesWaitingCount(ctx, canApproveExpenses),
          unmatchedCount(ctx, seesMoney),
        ]);
  const shellContext: ShellContextValue = {
    user: context.user,
    org: context.org,
    orgRole: context.orgRole,
    orgs: context.orgs,
    ledgerRole: access.role,
    rights: access.rights,
    appUrls: urls,
    modules: switcher.modules,
    planBadges: switcher.planBadges,
    addHrefs: switcher.addHrefs,
    plan: { access: gate === 'read_only' ? 'read_only' : 'full', notice: plan.notice },
    badges: {
      ...(overdue === null ? {} : { overdue }),
      ...(billsWaiting === null ? {} : { billsWaiting }),
      ...(expensesWaiting === null ? {} : { expensesWaiting }),
      ...(unmatched === null ? {} : { unmatched }),
    },
    notifications,
  };
  return { ctx, gate, urls, access, claimable, shellContext, switcher, lock: null };
}

/** The signed in shell around arbitrary content (falls back to the bare content when locked). */
export async function ShellFrame({
  context,
  children,
}: {
  readonly context: LedgerContext;
  readonly children: React.ReactNode;
}) {
  const shell = await loadShell(context);
  if (!shell.shellContext) return <>{children}</>;
  return <AppShell context={shell.shellContext}>{children}</AppShell>;
}
