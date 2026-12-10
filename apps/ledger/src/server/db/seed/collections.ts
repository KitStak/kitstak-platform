/**
 * Seed step 4, the Phase 3 part (docs/ledger/SPEC.md 11, 4.6): money coming in on the invoices of
 * step 4. The 4.4 worked example (800000 to undeposited funds on INV-1042, 798566 left), a payment
 * across two invoices with the rest kept as a credit, a deposit, a write off, an open dispute, a
 * pending promise and a missed one, and reminders. Everything goes through the domain layer.
 * Nothing is emailed (the outbox). Runs after the invoices step, so a second run ends the same.
 */
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';
import { orgToday } from '@/server/domain/invoices';
import { readInvoiceDocument } from '@/server/domain/invoice-document';
import { recordPayment } from '@/server/domain/payments';
import { makeDeposit } from '@/server/domain/deposits';
import { checkPromises, makePromise, openDispute, writeOffInvoice } from '@/server/domain/collections';
import { runReminders, sendReminderNow } from '@/server/domain/reminders';
import { agingAsOf } from '@/server/domain/aging-reads';
import { addDays } from '@/lib/dates';

export interface CollectionsSeedResult {
  readonly payments: number;
  readonly reminders: number;
  readonly checks: Readonly<Record<string, boolean>>;
}

/**
 * `bookkeeper` is the seeded bookkeeper (no `writeoff:approve`), so the Pixel & Pine write off they
 * propose above the limit waits for an admin (SPEC 11 collections story). Without one it is skipped.
 */
export async function seedCollections(
  ctx: DomainContext,
  bookkeeper: DomainContext | null = null,
): Promise<CollectionsSeedResult> {
  return withOrg(ctx.orgId, async () => {
    const orgId = ctx.orgId;
    const today = await orgToday(ctx);
    const rows = await db.execute<{
      code: string;
      id: string;
      number: string;
      customer_id: string;
      balance: string;
      issue_date: string;
    }>(
      sql`select c.code, i.id, i.number, i.customer_id, i.balance_cents::text as balance, i.issue_date::text from ledger.invoices i join core.customers c on c.id = i.customer_id
           where i.org_id = ${orgId}::uuid and i.kind = 'invoice' and i.status in ('sent', 'partially_paid') and i.deleted_at is null order by i.issue_date, i.number`,
    );
    const of = (code: string) => rows.rows.filter((row) => row.code === code);
    const accounts = await db.execute<{ number: string; id: string }>(
      sql`select number, id from ledger.accounts where org_id = ${orgId}::uuid`,
    );
    const account = new Map(accounts.rows.map((row) => [row.number, row.id]));
    let payments = 0;

    // The 4.4 worked example: 800000 to undeposited funds on INV-1042.
    const harbor = rows.rows.find((row) => row.number === 'INV-1042');
    if (harbor) {
      await recordPayment(ctx, {
        customerId: harbor.customer_id,
        receivedOn: addDays(today, -5),
        method: 'check',
        reference: '10482',
        amountCents: BigInt(800000),
        depositToAccountId: null,
        memo: 'First half, as agreed on the phone.',
        applications: [{ invoiceId: harbor.id, amountCents: BigInt(800000) }],
      });
      payments += 1;
    }

    // Apex: one ACH pays the older invoice in full and part of the next; the rest is their credit.
    const [apexOld, apexNext] = of('APX');
    if (apexOld && apexNext) {
      const amount = BigInt(apexOld.balance) + BigInt(50000) + BigInt(25000);
      await recordPayment(ctx, {
        customerId: apexOld.customer_id,
        receivedOn: addDays(today, -3),
        method: 'ach',
        reference: 'APX-ACH-7781',
        amountCents: amount,
        depositToAccountId: account.get('1000') ?? null,
        memo: null,
        applications: [
          { invoiceId: apexOld.id, amountCents: BigInt(apexOld.balance) },
          { invoiceId: apexNext.id, amountCents: BigInt(50000) },
        ],
      });
      payments += 1;
    }

    // Copperline pays its older invoice by check; it went to the bank with a deposit.
    const [copper] = of('CPL');
    if (copper) {
      const paid = await recordPayment(ctx, {
        customerId: copper.customer_id,
        receivedOn: addDays(today, -8),
        method: 'check',
        reference: '5512',
        amountCents: BigInt(copper.balance),
        depositToAccountId: null,
        memo: null,
        applications: [{ invoiceId: copper.id, amountCents: BigInt(copper.balance) }],
      });
      payments += 1;
      await makeDeposit(ctx, {
        paymentIds: [paid.id],
        depositedOn: addDays(today, -7),
        bankAccountId: account.get('1000')!,
        feeCents: BigInt(0),
        feeAccountId: null,
        memo: 'Branch deposit',
      });
    }

    // Voltbyte: a small amount written off after a damaged pallet.
    const [volt] = of('VLT');
    if (volt)
      await writeOffInvoice(ctx, {
        invoiceId: volt.id,
        amountCents: BigInt(10000),
        date: addDays(today, -2),
        accountId: null,
        reason: 'Pallet damaged in our care; agreed to take it off.',
      });

    // Pixel & Pine, over 90 days: the bookkeeper proposes a write off above the limit; it waits for an admin.
    const [pixel] = of('PXP');
    if (pixel && bookkeeper) {
      await writeOffInvoice(bookkeeper, {
        invoiceId: pixel.id,
        amountCents: BigInt(60000),
        date: addDays(today, -1),
        accountId: null,
        reason: 'Store closed and stopped answering. Six months of calls.',
      });
    }

    // Bluebird and Main disputes part of the storage line.
    const [bluebird] = of('BLB');
    if (bluebird) {
      const storage = (await readInvoiceDocument(ctx, bluebird.id)).lines.find(
        (line) => line.itemCode === 'STOR',
      );
      if (storage)
        await openDispute(ctx, {
          invoiceLineId: storage.id,
          amountCents: BigInt(20000),
          reason: 'Says 8 pallets left before the month began.',
          openedOn: addDays(today, -6),
        });
    }

    // Summit Trail promises to pay their oldest invoice in 4 days; reminders pause.
    const [summit] = of('SMT');
    if (summit)
      await makePromise(ctx, {
        customerId: summit.customer_id,
        invoiceIds: [summit.id],
        promisedDate: addDays(today, 4),
        amountCents: null,
        note: 'Jess said the check goes out Friday.',
      });

    // NovaForge promised last week and missed it: the tick marks it and tells the owner.
    const [nova] = of('NVF');
    if (nova) {
      await db.execute(
        sql`insert into ledger.promises (org_id, customer_id, invoice_ids, promised_date, note, created_by, created_at)
            values (${orgId}::uuid, ${nova.customer_id}::uuid, ${sql.raw(`'{${nova.id}}'::uuid[]`)}, ${addDays(today, -6)}::date, 'Marcus promised payment by the end of last week.', ${ctx.userId}::uuid, now() - interval '12 days')`,
      );
      await checkPromises(ctx, today);
    }

    // Reminders: the scheduled run at 10:00 today (none on a weekend), and one sent by hand.
    const run = await runReminders(ctx, new Date(`${today}T16:00:00Z`));
    let reminders = run.emails;
    if (volt) {
      try {
        await sendReminderNow(ctx, volt.customer_id);
        reminders += 1;
      } catch {
        // Nothing due in the next 3 days: no reminder by hand.
      }
    }

    const aging = await agingAsOf(ctx, today);
    const books = await db.execute<{ ar: string; credits: string; worked: string | null }>(
      sql`select
            (select coalesce(sum(l.debit_cents - l.credit_cents), 0) from ledger.journal_lines l join ledger.accounts a on a.id = l.account_id where l.org_id = ${orgId}::uuid and a.system_key = 'ar')::text as ar,
            (select coalesce(sum(l.credit_cents - l.debit_cents), 0) from ledger.journal_lines l join ledger.accounts a on a.id = l.account_id where l.org_id = ${orgId}::uuid and a.system_key = 'customer_credit')::text as credits,
            (select balance_cents::text from ledger.invoices where org_id = ${orgId}::uuid and number = 'INV-1042') as worked`,
    );
    const fact = books.rows[0]!;
    return {
      payments,
      reminders,
      checks: {
        agingEqualsAr: (aging.openCents - aging.creditNoteCents).toString() === fact.ar,
        unappliedEqualsCustomerCredits: aging.unappliedCents.toString() === fact.credits,
        writeOffWaits:
          !bookkeeper ||
          !pixel ||
          (
            await db.execute<{ n: number }>(
              sql`select count(*)::int as n from ledger.write_offs where org_id = ${orgId}::uuid and status = 'waiting_approval'`,
            )
          ).rows[0]!.n === 1,
        workedExampleLeaves798566: fact.worked === null || fact.worked === '798566',
      },
    };
  });
}
