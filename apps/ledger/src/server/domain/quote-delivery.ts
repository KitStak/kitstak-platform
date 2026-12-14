import 'server-only';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { requireRight } from './access';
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

export const pricingPending = scoped(async function pricingPending(ctx: DomainContext, estimate: string) {
  if (process.env.KITSTAK_QUOTE_OUTBOX !== '1' || !(await mayRecordPricing(ctx))) return false;
  const access = await requireRight(ctx, 'money:read');
  if (!access.rights.includes('invoice:write')) return false;
  const result = await db.execute(
    sql`select 1 from core.event_outbox e join core.event_deliveries d on e.org_id=d.org_id and e.id=d.event_id where e.org_id=${ctx.orgId} and e.kind='quote.approved.v1' and e.source='crm' and e.body#>>'{payload,ledgerEstimateId}'=${estimate} and d.consumer='ledger' and d.processed_at is null and d.parked_at is null and d.available_at<=now() limit 1`,
  );
  return result.rows.length > 0;
});
export const collectPricing = scoped(async function collectPricing(ctx: DomainContext, estimate: string) {
  await requireRight(ctx, 'money:read');
  await requireRight(ctx, 'invoice:write');
  if (process.env.KITSTAK_QUOTE_OUTBOX !== '1') return 'held' as const;
  return recordQuoteApproval(db, ctx.orgId, estimate, () => mayRecordPricing(ctx));
});
