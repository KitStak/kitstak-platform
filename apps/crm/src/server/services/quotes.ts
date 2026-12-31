import { salesEnabled, lockQuoteCustomer } from '@kitstak/db/sales-workflows';
import { projectsUrl } from './programs-bridge';
import { publishPricing } from '@kitstak/events';
import 'server-only';
import { and, eq, sql } from 'drizzle-orm';
import { dealFacts, type Executor } from '@kitstak/db/crm-deal-facts';
import { acceptedPricing, mayReadPricing, type PricedLine } from '@kitstak/ledger-bridge';
import { integration } from '@kitstak/capabilities/registry';
import { orgSiblingLevel } from '@/server/entitlements';
import { commercialQuotes as quotes } from '@/server/db/schema';
import { BadRequestError } from '@/server/http/errors';
import { requireItem } from './access';
import { inTransaction, type ServiceContext } from './context';

type Approval = {
  customerId: string;
  currency: string;
  totalCents: string;
  title: string;
  estimateNumber?: string;
};
export function quote(ctx: ServiceContext, dealId: string, approval?: Approval) {
  return inTransaction(ctx, async (scope) => {
    const { db, orgId, userId } = scope;
    const unavailable = () =>
      new BadRequestError('Check the linked account, amount, currency and any accepted estimate.');
    if (!userId || !(scope.roles.includes('owner') || scope.roles.includes('admin'))) throw unavailable();
    const { item, board } = await requireItem(scope, dealId, 'write');
    if (board.kind !== 'deals' || item.parentItemId || item.archivedAt || board.archivedAt)
      throw unavailable();
    await db.execute(
      sql`select id from crm.items where org_id=${orgId} and id=${dealId} and archived_at is null and deleted_at is null for update`,
    );
    const facts = await dealFacts(db as unknown as Executor, orgId, dealId);
    if (!facts?.accountItemId || !facts.coreCustomerId) throw unavailable();
    const account = await requireItem(scope, facts.accountItemId);
    if (account.board.kind !== 'accounts' || account.item.archivedAt || account.board.archivedAt)
      throw unavailable();
    const [existing] = await db
      .select()
      .from(quotes)
      .where(and(eq(quotes.orgId, orgId), eq(quotes.dealId, dealId)));
    async function receipt(row: typeof quotes.$inferSelect) {
      if (row.customerId !== facts?.coreCustomerId) throw unavailable();
      const projects =
        row.approvedBy === userId &&
        (await orgSiblingLevel(orgId, ...integration('crm.quotes.projects', 'write'))) === 'full' &&
        (await salesEnabled(db, orgId, 'crm.quotes.projects'));
      return {
        projectUrl: projects ? projectsUrl() + '/projects/from-quote/' + row.id : null,
        id: row.id,
        customer: row.customerName,
        title: row.title,
        totalCents: String(row.totalCents),
        currency: row.currency,
        approvedAt: row.approvedAt.toISOString(),
        priced: !!row.estimateId,
        // Line prices come from Ledger, so they follow its money right. An API token never gets them.
        lines:
          row.lines && !scope.viaToken && (await mayReadPricing(db, { orgId, userId: userId! }))
            ? row.lines
            : null,
      };
    }
    if (existing) return receipt(existing);
    if (!facts.valueCents || facts.valueCents < BigInt(0) || !facts.currency?.match(/^[A-Z]{3}$/))
      throw unavailable();
    const proposal = {
      customerId: facts.coreCustomerId,
      title: facts.name,
      totalCents: String(facts.valueCents),
      currency: facts.currency,
    };
    const ledger = (await orgSiblingLevel(orgId, ...integration('crm.quotes.priced', 'write'))) === 'full';
    if (!approval) return { ...proposal, ledger };
    if (
      approval.title !== proposal.title ||
      approval.customerId !== proposal.customerId ||
      approval.currency !== proposal.currency ||
      approval.totalCents !== proposal.totalCents
    )
      throw unavailable();
    const customerName = await lockQuoteCustomer(db, orgId, dealId, facts.accountItemId, proposal.customerId);
    if (customerName === null) throw unavailable();
    let estimateId: string | null = null;
    let lines: PricedLine[] | null = null;
    if (approval.estimateNumber) {
      if (!ledger) throw unavailable();
      const pricing = await acceptedPricing(
        db,
        { orgId, userId },
        { ...proposal, number: approval.estimateNumber, totalCents: facts.valueCents },
      );
      if (!pricing) throw unavailable();
      ({ id: estimateId, lines } = pricing);
    }
    const [saved] = await db
      .insert(quotes)
      .values({
        ...proposal,
        customerName,
        orgId,
        dealId,
        totalCents: facts.valueCents,
        approvedBy: userId,
        estimateId,
        lines,
      })
      .onConflictDoNothing()
      .returning();
    if (!saved) throw unavailable();
    if (estimateId)
      await publishPricing(db, orgId, userId, {
        quoteId: saved.id,
        dealId,
        customerId: saved.customerId,
        approvedAmountCents: String(saved.totalCents),
        currency: saved.currency,
        ledgerEstimateId: estimateId,
      });
    return receipt(saved);
  });
}
