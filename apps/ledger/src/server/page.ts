/**
 * Page helper for server components:
 *   const page = await ledgerPage('/invoices', 'invoices');
 *   if (page.blocked) return <PageBlocked />;
 * Redirects to sign in when signed out (returning to `returnTo`), builds the DomainContext and
 * resolves the person's Ledger role, so a page can hide what the role may not do. The domain
 * layer re-checks every read and write.
 *
 * The plan gate is checked here too (SPEC 3.1): Next renders a page in parallel with its layout,
 * so a page runs even when the (app) layout shows the lock screen. A workspace without Ledger in
 * its plan reads nothing and gets no page content: every page returns null when `page.locked`
 * (page-gate.test.tsx). View only opens every page; the server refuses each change. An org with
 * Ledger in its plan gets its defaults here on the first read, as in the shell.
 */
import 'server-only';
import { NO_ACCESS } from '@kitstak/ledger-bridge';
import { ledgerAllows } from '@kitstak/ledger-bridge/authorize';
import type { LedgerAccess } from '@kitstak/ledger-bridge/types';
import { ledgerAccessFor } from '@/server/domain/access';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { toDomainContext, type DomainContext } from '@/server/domain/_shared';
import { orgLedgerAccess } from '@/server/entitlements';
import { requirePageContext, type LedgerContext } from '@/server/session';
import { NAV, canSee, type NavId } from '@/lib/nav';
import type { LedgerRight } from '@/lib/permissions';

export interface LedgerPage {
  readonly ctx: DomainContext;
  readonly context: LedgerContext;
  readonly access: LedgerAccess;
  /** Ledger is not in the workspace's plan: render nothing. */
  readonly locked: boolean;
  /** True when this person's role does not get this page (for example a submitter on Invoices). */
  readonly blocked: boolean;
  readonly can: (right: LedgerRight) => boolean;
}

export async function ledgerPage(returnTo: string, nav?: NavId): Promise<LedgerPage> {
  const context = await requirePageContext(returnTo);
  const ctx = toDomainContext(context);
  const locked = (await orgLedgerAccess(context.org)) === 'locked';
  if (locked) return { ctx, context, access: NO_ACCESS, locked, blocked: true, can: () => false };
  // The page renders in parallel with the shell, so it makes the org's defaults itself (SPEC 4).
  await ensureLedgerSetup(context.org.id);
  const access = await ledgerAccessFor(ctx);
  const entry = nav ? NAV.find((item) => item.id === nav) : undefined;
  const blocked = access.rights.length === 0 || Boolean(entry && !canSee(entry, access.rights));
  return {
    ctx,
    context,
    access,
    locked,
    blocked,
    can: (right) => ledgerAllows(ctx, access.assignments, right),
  };
}
