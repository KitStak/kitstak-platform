/**
 * `invoice.paid.v1` (EVT-06, docs/architecture/INTEGRATION_MATRIX.md section 9): published in the
 * transaction that applies money to an invoice, after its balance is refreshed. It carries the state
 * after that payment, the total collected so far and what is still open, so a part payment is an
 * event too and a later one replaces it. Pulse answers by reading Ledger again.
 *
 * Taking money back (a void, a removed application) is not a payment and publishes nothing: Pulse's
 * timed Ledger pull lowers the amount.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { publishFact, type Executor as EventExecutor } from '@kitstak/events';
import type { Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { actorUserId, type DomainContext } from './_shared';

export const publishInvoicePaid = scoped(async function publishInvoicePaid(
  tx: Transaction,
  ctx: DomainContext,
  paid: { readonly invoiceId: string; readonly paymentId: string; readonly on: string },
): Promise<void> {
  const found = await tx.execute<{
    customer_id: string;
    collected: string;
    balance: string;
    currency: string;
    version: number;
  }>(
    sql`select customer_id::text, applied_cents::text as collected, balance_cents::text as balance, currency, version
          from ledger.invoices
         where org_id = ${ctx.orgId}::uuid and id = ${paid.invoiceId}::uuid and kind = 'invoice' and not is_sample`,
  );
  const invoice = found.rows[0];
  if (!invoice) return;
  const result = await publishFact(tx as unknown as EventExecutor, ctx.orgId, 'invoice.paid.v1', {
    actorId: actorUserId(ctx),
    entityId: paid.invoiceId,
    entityVersion: Number(invoice.version),
    payload: {
      invoiceId: paid.invoiceId,
      customerId: invoice.customer_id,
      amountPaidCents: invoice.collected,
      balanceCents: invoice.balance,
      currency: invoice.currency,
      paidAt: `${paid.on}T00:00:00.000Z`,
      sourceRefs: [paid.paymentId],
    },
  });
  if (result === 'invalid')
    console.error('[ledger] workflow event skipped', {
      orgId: ctx.orgId,
      kind: 'invoice.paid.v1',
      invoiceId: paid.invoiceId,
    });
}, 1);
