import 'server-only';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { publishWorkflow } from '@kitstak/events';
import type { Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import type { DomainContext } from './_shared';

/** The caller holds the invoice lock and has just applied a received payment.
 * Write-offs and credit notes alone never represent a receipt of cash. */
export const publishPaidInvoice = scoped(async function publishPaidInvoice(
  ctx: DomainContext,
  tx: Transaction,
  invoiceId: string,
) {
  if (
    ctx.actorKind !== 'user' ||
    !ctx.orgId ||
    process.env.KITSTAK_INVOICE_PREVIEW_ORG !== ctx.orgId ||
    !(process.env.VERCEL_ENV === 'preview' || (!process.env.VERCEL_ENV && process.env.NODE_ENV === 'test'))
  )
    return;
  const result = await tx.execute<{
    customer_id: string;
    currency: string;
    version: number;
    amount: string;
    refs: string[];
  }>(
    sql`select i.customer_id,i.currency,i.version,i.applied_cents::text as amount,
    array(select distinct s.source_ref from ledger.invoice_sources s
      where s.org_id=i.org_id and s.invoice_id=i.id and s.active order by s.source_ref) as refs
    from ledger.invoices i where i.org_id=${ctx.orgId}::uuid and i.id=${invoiceId}::uuid
      and i.kind='invoice' and i.status='paid' and i.balance_cents=0 and i.applied_cents>0 and not i.is_sample`,
  );
  const row = result.rows[0];
  if (!row) return;
  await publishWorkflow(tx, ctx.orgId, 'ledger', {
    eventId: randomUUID(),
    type: 'invoice.paid.v1',
    entityType: 'invoice',
    entityId: invoiceId,
    tenantId: ctx.orgId,
    actorId: ctx.userId,
    entityVersion: row.version,
    source: 'ledger',
    occurredAt: new Date().toISOString(),
    payload: {
      invoiceId,
      customerId: row.customer_id,
      amountPaidCents: row.amount,
      balanceCents: '0',
      currency: row.currency,
      paidAt: new Date().toISOString(),
      sourceRefs: row.refs,
    },
  });
});
