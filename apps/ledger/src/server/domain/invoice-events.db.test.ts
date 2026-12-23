/**
 * `invoice.paid.v1` from Ledger (EVT-06): a payment publishes the invoice as it stands afterwards, in
 * the payment's own transaction, addressed to Pulse only. Runs as the plain role with the guard on,
 * so it also proves what Ledger 0034 allows and refuses. Skipped when no database answers.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { workflowContracts } from '@kitstak/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { addDays, todayInZone } from '@/lib/dates';
import { db } from '@/server/db';
import { dbGuardRefusals, withOrg } from '@/server/db/scope';
import { dbGuardStatus } from '@/server/db/system';
import { createCustomer } from '@/server/domain/customers';
import { createInvoiceDraft } from '@/server/domain/invoices';
import { sendInvoice } from '@/server/domain/invoice-posting';
import {
  applyPaymentCredit,
  recordPayment,
  recordPaymentInTx,
  voidPayment,
  type PaymentInput,
} from '@/server/domain/payments';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const KIND = 'invoice.paid.v1';
const today = todayInZone('UTC');

interface World {
  org: TestOrg;
  owner: DomainContext;
  customer: string;
  revenue: string;
}

describe.skipIf(!ready)('invoice.paid.v1 from Ledger', () => {
  let withPulse: World;
  let alone: World;

  async function world(label: string, pulse: boolean): Promise<World> {
    const org = await createTestOrg(label);
    const owner = await org.member('owner', 'Payments Owner');
    await ensureLedgerSetup(org.orgId);
    await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
    await org.query(`delete from core.entitlements where org_id = $1 and module = 'pulse'`, [org.orgId]);
    if (pulse)
      await org.query(
        `insert into core.entitlements(id,org_id,module,status,source) values($1,$2,'pulse','active','manual')`,
        [randomUUID(), org.orgId],
      );
    const customer = await createCustomer(owner, {
      code: 'PAY',
      name: 'Paying Customer',
      billingEmails: ['ap@pay.example'],
      phone: null,
      billingContactName: null,
      billingAddress: null,
      termsId: null,
      defaultTaxRateId: null,
      taxExempt: false,
      exemptionNote: null,
      remindersEnabled: true,
      notes: null,
    });
    const [account] = await org.query<{ id: string }>(
      `select id from ledger.accounts where org_id = $1 and number = '4100'`,
      [org.orgId],
    );
    return { org, owner, customer, revenue: account!.id };
  }

  async function invoice(w: World, amount: string): Promise<string> {
    const id = await createInvoiceDraft(w.owner, 'invoice', {
      customerId: w.customer,
      issueDate: addDays(today, -5),
      termsId: null,
      dueDate: null,
      poNumber: null,
      memo: null,
      internalNote: null,
      lines: [
        {
          itemId: null,
          description: 'Storage',
          quantity: '1',
          unitPrice: amount,
          accountId: w.revenue,
          taxRateId: null,
          serviceDate: null,
        },
      ],
    });
    await sendInvoice(w.owner, id, { email: false });
    return id;
  }

  const payment = (w: World, amount: number, applied: readonly [string, number][]): PaymentInput => ({
    customerId: w.customer,
    receivedOn: addDays(today, -1),
    method: 'ach',
    reference: null,
    amountCents: BigInt(amount),
    depositToAccountId: null,
    memo: null,
    applications: applied.map(([invoiceId, cents]) => ({ invoiceId, amountCents: BigInt(cents) })),
  });

  const events = async (w: World, invoiceId?: string) =>
    (
      await w.org.query<{ id: string; body: unknown; consumers: string[] }>(
        `select e.id::text, e.body,
                coalesce(array_agg(d.consumer order by d.consumer) filter (where d.consumer is not null), '{}') as consumers
           from core.event_outbox e left join core.event_deliveries d on d.event_id = e.id
          where e.org_id = $1 and e.kind = $2 and ($3::text is null or e.entity_id = $3)
          group by e.id, e.sequence_no order by e.sequence_no`,
        [w.org.orgId, KIND, invoiceId ?? null],
      )
    ).map((row) => ({ ...row, event: workflowContracts[KIND].schema.parse(row.body) }));

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    vi.stubEnv('RESEND_API_KEY', '');
    withPulse = await world('ledger-paid-evt', true);
    alone = await world('ledger-paid-alone', false);
  }, 120_000);

  afterAll(async () => {
    for (const w of [withPulse, alone]) {
      if (!w) continue;
      await w.org.query('delete from core.event_outbox where org_id = $1', [w.org.orgId]);
      await w.org.destroy();
    }
  });

  it('a payment publishes what each invoice collected so far, and a credit applied later does too', async () => {
    const w = withPulse;
    const [a, b] = [await invoice(w, '300.00'), await invoice(w, '200.00')];
    const paid = await recordPayment(
      w.owner,
      payment(w, 45_000, [
        [a, 30_000],
        [b, 5_000],
      ]),
    );
    const [onA] = await events(w, a);
    expect(onA!.consumers).toEqual(['pulse']);
    expect(onA!.event).toMatchObject({ tenantId: w.org.orgId, actorId: w.owner.userId, entityId: a });
    expect(onA!.event.payload).toEqual({
      invoiceId: a,
      customerId: w.customer,
      amountPaidCents: '30000',
      balanceCents: '0',
      currency: 'USD',
      paidAt: `${addDays(today, -1)}T00:00:00.000Z`,
      sourceRefs: [paid.id],
    });
    await applyPaymentCredit(w.owner, paid.id, [{ invoiceId: b, amountCents: BigInt(10_000) }], today);
    const onB = await events(w, b);
    expect(onB.map((row) => [row.event.payload.amountPaidCents, row.event.payload.balanceCents])).toEqual([
      ['5000', '15000'],
      ['15000', '5000'],
    ]);
    expect(onB[1]!.event.payload.paidAt).toBe(`${today}T00:00:00.000Z`);
    expect(onB[1]!.event.entityVersion).toBeGreaterThan(onB[0]!.event.entityVersion ?? 0);

    // Money taken back is not a payment.
    await voidPayment(w.owner, paid.id, 'The transfer bounced');
    expect(await events(w, a)).toHaveLength(1);
    expect(await events(w, b)).toHaveLength(2);
  });

  it('a payment that rolls back publishes nothing, and one with no invoice publishes nothing', async () => {
    const w = withPulse;
    const id = await invoice(w, '10.00');
    await expect(
      withOrg(w.org.orgId, () =>
        db.transaction(async (tx) => {
          await recordPaymentInTx(tx, w.owner, payment(w, 1_000, [[id, 1_000]]));
          throw new Error('later step failed');
        }),
      ),
    ).rejects.toThrow('later step failed');
    expect(await events(w, id)).toEqual([]);
    const before = (await events(w)).length;
    await recordPayment(w.owner, payment(w, 1_000, []));
    expect(await events(w)).toHaveLength(before);
  });

  it('publishes nothing for a workspace without Pulse, and the payment still saves', async () => {
    const id = await invoice(alone, '10.00');
    await recordPayment(alone.owner, payment(alone, 1_000, [[id, 1_000]]));
    const [row] = await alone.org.query<{ status: string }>(
      'select status from ledger.invoices where org_id = $1 and id = $2',
      [alone.org.orgId, id],
    );
    expect(row!.status).toBe('paid');
    expect(await events(alone)).toEqual([]);
  });

  it('refuses every other kind, source, consumer and workspace from the Ledger login', async () => {
    const org = withPulse.org.orgId;
    const [own] = await events(withPulse);
    const add = (target: string, source: string, kind: string) =>
      withOrg(org, () =>
        db.execute(
          sql`insert into core.event_outbox(id,org_id,source,kind,entity_id,body)
              values(${randomUUID()},${target}::uuid,${source},${kind},'x','{}'::jsonb)`,
        ),
      );
    await expect(add(org, 'ledger', 'time_entry.approved.v1')).rejects.toThrow();
    await expect(add(org, 'crew', KIND)).rejects.toThrow();
    await expect(add(alone.org.orgId, 'ledger', KIND)).rejects.toThrow();
    const deliver = (target: string, consumer: string) =>
      withOrg(org, () =>
        db.execute(
          sql`insert into core.event_deliveries(org_id,event_id,consumer)
              values(${target}::uuid,${own!.id}::uuid,${consumer})`,
        ),
      );
    await expect(deliver(org, 'crm')).rejects.toThrow();
    await expect(deliver(org, 'projects')).rejects.toThrow();
    await expect(deliver(alone.org.orgId, 'pulse')).rejects.toThrow();
    // The six refusals above are the point of this test; any other one still fails the file.
    expect(dbGuardRefusals(true)).toHaveLength(6);
  });
});
