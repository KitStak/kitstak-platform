import 'server-only';
import { sql } from 'drizzle-orm';
import { receivePricing, type Executor } from '@kitstak/events';
import { orgLedgerAccess, orgSiblingLevel } from '@/server/entitlements';
import type { DomainContext } from './_shared';

/** Only record the already accepted terms. No estimate revision, email, invoice or posting. */
export function recordQuoteApproval(
  db: Executor,
  orgId: string,
  estimate: string,
  permit: () => Promise<boolean>,
) {
  return receivePricing(db, orgId, estimate, permit, async (tx, event) => {
    const p = event.payload;
    const valid = (await tx.execute(
      sql`select id from ledger.estimates where org_id=${orgId} and id=${estimate} and customer_id=${p.customerId} and currency=${p.currency} and total_cents=${p.approvedAmountCents}::bigint and status in ('accepted','invoiced') and deleted_at is null for share`,
    )) as { rows: unknown[] };
    if (!valid.rows.length) throw new Error('Estimate terms changed');
    await tx.execute(sql`insert into ledger.activity(org_id,entity_id,entity_type,actor_kind,verb,meta)
 values(${orgId},${estimate},'estimate','integration','estimate.quote_approved',${JSON.stringify({ quoteId: p.quoteId, eventId: event.eventId })}::jsonb)
 on conflict(org_id,entity_id) where verb='estimate.quote_approved' and entity_type='estimate' do nothing`);
  });
}
export async function mayRecordPricing(ctx: DomainContext) {
  return (
    ctx.actorKind === 'user' &&
    (await orgLedgerAccess({ id: ctx.orgId })) === 'full' &&
    (await orgSiblingLevel(ctx.orgId, 'crm', 'write', 'crm.quotes.priced')) === 'full'
  );
}
