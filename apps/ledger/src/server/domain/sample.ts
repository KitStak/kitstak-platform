/**
 * Sample data (docs/ledger/SPEC.md 11): "Load sample data" makes a small set to try Ledger on
 * (3 customers, 6 sent invoices, a payment, 2 vendors, 4 bills and a bank statement), every
 * document flagged `is_sample`. "Clear sample data" removes exactly those rows and their journal
 * entries under the purge switch, then rebuilds the month totals from the journal, so the books
 * balance after it as before. The activity log keeps its rows: it records that this happened.
 */
import { restoreCustomer, archiveSampleCustomer, archiveSampleVendor } from '@kitstak/db/master-data';
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, invalid } from '@/server/errors';
import { addDays } from '@/lib/dates';
import { requireRight } from './access';
import { logActivity } from './activity';
import { purgeFilesOf } from './attachments';
import { ensureBankAccounts } from './bank-core';
import { importStatement } from './bank-import';
import { createBill } from './bills';
import { insertCustomer } from './customers';
import { insertDraft, prepareDocument } from './invoice-core';
import { sendInvoice } from './invoice-posting';
import { orgToday } from './invoices';
import { recordPayment } from './payments';
import { insertVendor } from './vendors';
import type { DomainContext } from './_shared';

export interface SampleState {
  readonly loadedAt: Date | null;
  readonly invoices: number;
  readonly bills: number;
  readonly payments: number;
}

const SAMPLE_CUSTOMERS = [
  { code: 'SAMPLE-HARBOR', name: 'Harbor Roast (sample)', email: 'ap@harborroast.example' },
  { code: 'SAMPLE-BLUEBIRD', name: 'Bluebird and Main (sample)', email: 'pay@bluebird.example' },
  { code: 'SAMPLE-SUMMIT', name: 'Summit Trail Gear (sample)', email: 'accounts@summittrail.example' },
] as const;

const SAMPLE_VENDORS = [
  { name: 'Ridgeway Packaging (sample)', kind: 'supplier' },
  { name: 'City Power and Light (sample)', kind: 'utility' },
] as const;

/** Customer, days ago issued, lines of [description, quantity, unit price]. */
const SAMPLE_INVOICES: readonly {
  readonly customer: number;
  readonly daysAgo: number;
  readonly lines: readonly (readonly [string, string, string])[];
}[] = [
  {
    customer: 0,
    daysAgo: 70,
    lines: [
      ['Pallet storage, October', '42', '18.00'],
      ['Pick and pack orders', '310', '1.25'],
    ],
  },
  { customer: 1, daysAgo: 48, lines: [['Kitting, holiday bundles', '600', '0.85']] },
  {
    customer: 2,
    daysAgo: 38,
    lines: [
      ['Pallet storage, November', '18', '18.00'],
      ['Receiving, per pallet', '12', '9.50'],
    ],
  },
  {
    customer: 0,
    daysAgo: 20,
    lines: [
      ['Pallet storage, November', '40', '18.00'],
      ['Pick and pack orders', '288', '1.25'],
    ],
  },
  { customer: 1, daysAgo: 10, lines: [['Returns processing', '45', '3.00']] },
  { customer: 2, daysAgo: 3, lines: [['Labels and cartons', '1', '214.60']] },
];

export const sampleState = scoped(async function sampleState(ctx: DomainContext): Promise<SampleState> {
  await requireRight(ctx, 'settings:manage');
  const result = await db.execute<{
    loaded: Date | string | null;
    invoices: number;
    bills: number;
    payments: number;
  }>(
    sql`select s.sample_loaded_at as loaded,
               (select count(*)::int from ledger.invoices where org_id = s.org_id and is_sample) as invoices,
               (select count(*)::int from ledger.bills where org_id = s.org_id and is_sample) as bills,
               (select count(*)::int from ledger.payments where org_id = s.org_id and is_sample) as payments
          from ledger.settings s where s.org_id = ${ctx.orgId}::uuid`,
  );
  const row = result.rows[0];
  return {
    loadedAt: row?.loaded ? new Date(row.loaded) : null,
    invoices: row?.invoices ?? 0,
    bills: row?.bills ?? 0,
    payments: row?.payments ?? 0,
  };
});

/** The first day not in a closed month, so a sample date never lands in one. */
async function firstOpenDay(ctx: DomainContext): Promise<string | null> {
  const result = await db.execute<{ day: string | null }>(
    sql`select to_char(max(period_month) + interval '1 month', 'YYYY-MM-DD') as day from ledger.periods where org_id = ${ctx.orgId}::uuid and status = 'closed'`,
  );
  return result.rows[0]?.day ?? null;
}

async function accountByType(
  tx: Transaction,
  ctx: DomainContext,
  type: 'revenue' | 'expense',
): Promise<string> {
  const found = await tx.execute<{ id: string }>(
    sql`select id from ledger.accounts where org_id = ${ctx.orgId}::uuid and type = ${type} and archived_at is null and system_key is null order by number limit 1`,
  );
  if (!found.rows[0])
    throw invalid(
      `Your chart of accounts needs ${type === 'revenue' ? 'an income' : 'an expense'} account first.`,
    );
  return found.rows[0].id;
}

/** A sample customer: the same code comes back if it was cleared before (codes are kept for good). */
async function sampleCustomer(
  tx: Transaction,
  ctx: DomainContext,
  spec: (typeof SAMPLE_CUSTOMERS)[number],
): Promise<string> {
  const found = await tx.execute<{ id: string; code: string; version: number; archived: boolean }>(
    sql`select c.id,c.code,c.version,c.deleted_at is not null as archived from core.customers c
      where c.org_id=${ctx.orgId}::uuid and c.code=${spec.code}
      and exists(select 1 from ledger.activity a where a.org_id=c.org_id and a.entity_id=c.id
        and a.verb='customer.created' and a.meta @> '{"sample":true}'::jsonb) for update`,
  );
  const row = found.rows[0];
  if (row) {
    if (row.archived && !(await restoreCustomer(tx, ctx.orgId, row)))
      throw conflict('The sample customer changed. Try again.');
    return row.id;
  }
  return insertCustomer(
    tx,
    ctx,
    {
      code: spec.code,
      name: spec.name,
      phone: null,
      billingContactName: null,
      billingEmails: [spec.email],
      billingAddress: null,
      termsId: null,
      defaultTaxRateId: null,
      taxExempt: false,
      exemptionNote: null,
      remindersEnabled: false,
      notes: 'Sample data. Clear it in Settings, Sample data.',
    },
    { sample: true },
  );
}

async function sampleVendor(
  tx: Transaction,
  ctx: DomainContext,
  spec: (typeof SAMPLE_VENDORS)[number],
): Promise<string> {
  const found = await tx.execute<{ id: string }>(
    sql`select id from core.vendors v where org_id = ${ctx.orgId}::uuid and lower(name) = lower(${spec.name}) and deleted_at is null and archived_at is null
      and exists(select 1 from ledger.activity a where a.org_id=v.org_id and a.entity_id=v.id
        and a.verb='vendor.created' and a.meta @> '{"sample":true}'::jsonb)`,
  );
  if (found.rows[0]) return found.rows[0].id;
  return insertVendor(
    tx,
    ctx,
    {
      name: spec.name,
      kinds: [spec.kind],
      email: null,
      phone: null,
      address: null,
      notes: 'Sample data.',
      termsId: null,
      defaultAccountId: null,
      tracks1099: false,
      w9OnFile: false,
    },
    { sample: true },
  );
}

/** Loads the sample. Refused while a sample is loaded. If a step fails, what came in is cleared again. */
export const loadSample = scoped(async function loadSample(ctx: DomainContext): Promise<SampleState> {
  await requireRight(ctx, 'settings:manage');
  const state = await sampleState(ctx);
  if (state.loadedAt) throw conflict('Sample data is already loaded. Clear it first to load it again.');
  const today = await orgToday(ctx);
  const open = await firstOpenDay(ctx);
  const day = (daysAgo: number): string => {
    const date = addDays(today, -daysAgo);
    return open && date < open ? (open > today ? today : open) : date;
  };
  try {
    const parties = await db.transaction(async (tx) => {
      const customers: string[] = [];
      for (const spec of SAMPLE_CUSTOMERS) customers.push(await sampleCustomer(tx, ctx, spec));
      const vendors: string[] = [];
      for (const spec of SAMPLE_VENDORS) vendors.push(await sampleVendor(tx, ctx, spec));
      await tx.execute(
        sql`update ledger.settings set onboarding = onboarding || ${JSON.stringify({ sample: { customerIds: customers, vendorIds: vendors } })}::jsonb, sample_loaded_at = now(), updated_at = now()
             where org_id = ${ctx.orgId}::uuid`,
      );
      return { customers, vendors };
    });
    const income = await db.transaction((tx) => accountByType(tx, ctx, 'revenue'));
    const invoiceIds: string[] = [];
    for (const spec of SAMPLE_INVOICES) {
      const id = await db.transaction(async (tx) => {
        const doc = await prepareDocument(tx, ctx, {
          customerId: parties.customers[spec.customer]!,
          issueDate: day(spec.daysAgo),
          termsId: null,
          dueDate: addDays(day(spec.daysAgo), 30),
          poNumber: null,
          memo: null,
          internalNote: null,
          lines: spec.lines.map(([description, quantity, unitPrice]) => ({
            itemId: null,
            description,
            quantity,
            unitPrice,
            accountId: income,
            taxRateId: null,
            serviceDate: null,
          })),
        });
        return insertDraft(tx, ctx, 'invoice', doc, { source: 'sample', isSample: true });
      });
      if (!id) continue;
      await sendInvoice(ctx, id, { email: false });
      invoiceIds.push(id);
    }
    const first = await db.execute<{ total: string }>(
      sql`select total_cents::text as total from ledger.invoices where org_id = ${ctx.orgId}::uuid and id = ${invoiceIds[0]!}::uuid`,
    );
    const paidCents = BigInt(first.rows[0]!.total);
    await recordPayment(
      ctx,
      {
        customerId: parties.customers[0]!,
        receivedOn: day(40),
        method: 'ach',
        reference: 'SAMPLE ACH',
        amountCents: paidCents,
        depositToAccountId: null,
        memo: 'Sample payment',
        applications: [{ invoiceId: invoiceIds[0]!, amountCents: paidCents }],
      },
      { isSample: true },
    );
    const expense = await db.transaction((tx) => accountByType(tx, ctx, 'expense'));
    const bills: readonly [number, number, string, bigint][] = [
      [0, 45, 'Cartons and tape', BigInt(84200)],
      [1, 32, 'Power, October', BigInt(61875)],
      [0, 15, 'Stretch wrap', BigInt(23950)],
      [1, 2, 'Power, November', BigInt(64310)],
    ];
    for (const [vendor, daysAgo, description, cents] of bills) {
      await createBill(
        ctx,
        {
          kind: 'bill',
          vendorId: parties.vendors[vendor]!,
          vendorRef: `S${daysAgo}${vendor}`,
          billDate: day(daysAgo),
          dueDate: addDays(day(daysAgo), 30),
          termsId: null,
          memo: null,
          lines: [{ description, accountId: expense, quantity: null, unitPrice: null, amountCents: cents }],
        },
        { isSample: true, source: 'sample' },
      );
    }
    await ensureBankAccounts(db, ctx);
    const bank = await db.execute<{ id: string }>(
      sql`select id from ledger.bank_accounts where org_id = ${ctx.orgId}::uuid and kind = 'bank' and archived_at is null order by created_at limit 1`,
    );
    if (bank.rows[0]) {
      const money = (cents: bigint): string =>
        `${cents / BigInt(100)}.${(cents % BigInt(100)).toString().padStart(2, '0')}`;
      const text = [
        'Date,Description,Amount',
        `${day(39)},DEPOSIT HARBOR ROAST SAMPLE,${money(paidCents)}`,
        `${day(30)},MONTHLY SERVICE FEE,-12.00`,
        `${day(25)},CITY POWER AND LIGHT,-618.75`,
      ].join('\n');
      await importStatement(
        ctx,
        { bankAccountId: bank.rows[0].id, fileName: 'sample-statement.csv', text },
        { isSample: true },
      );
    }
    await logActivity(db, ctx, {
      verb: 'sample.loaded',
      entityType: 'settings',
      after: { customers: 3, invoices: invoiceIds.length, bills: bills.length },
    });
  } catch (error) {
    await clearSampleRows(ctx, { quiet: true }).catch(() => undefined);
    throw error;
  }
  return sampleState(ctx);
});

/** Removes the sample rows and their entries. `quiet` skips the activity row (a failed load). */
async function clearSampleRows(
  ctx: DomainContext,
  options: { readonly quiet?: boolean } = {},
): Promise<{ readonly removed: number }> {
  const org = ctx.orgId;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ledger:sample:${org}`}))`);
    const mixed = await tx.execute<{ n: number }>(
      sql`select count(*)::int as n from ledger.payment_applications a
            join ledger.invoices i on i.org_id = a.org_id and i.id = a.invoice_id
            left join ledger.payments p on p.org_id = a.org_id and p.id = a.payment_id
           where a.org_id = ${org}::uuid and a.removed_at is null and i.is_sample and p.id is not null and not p.is_sample`,
    );
    if ((mixed.rows[0]?.n ?? 0) > 0)
      throw conflict(
        'A real payment is applied to a sample invoice. Remove that application first, then clear the sample.',
      );
    const mixedBills = await tx.execute<{ n: number }>(
      sql`select count(*)::int as n from ledger.bill_payment_applications a
            join ledger.bills b on b.org_id = a.org_id and b.id = a.bill_id
            join ledger.bill_payments p on p.org_id = a.org_id and p.id = a.bill_payment_id
           where a.org_id = ${org}::uuid and b.is_sample and not p.is_sample`,
    );
    if ((mixedBills.rows[0]?.n ?? 0) > 0)
      throw conflict(
        'A real bill payment pays a sample bill. Void that payment first, then clear the sample.',
      );
    await tx.execute(sql`select set_config('ledger.allow_purge', 'on', true)`);
    // The sample documents and the entries that post them (flagged, or pointing at a sample document).
    await tx.execute(sql`create temporary table sample_ids on commit drop as
      select id from ledger.invoices where org_id = ${org}::uuid and is_sample
      union all select id from ledger.payments where org_id = ${org}::uuid and is_sample
      union all select id from ledger.bills where org_id = ${org}::uuid and is_sample
      union all select id from ledger.bill_payments where org_id = ${org}::uuid and is_sample
      union all select id from ledger.expenses where org_id = ${org}::uuid and is_sample
      union all select id from ledger.deposits where org_id = ${org}::uuid and is_sample
      union all select id from ledger.transfers where org_id = ${org}::uuid and is_sample
      union all select id from ledger.write_offs where org_id = ${org}::uuid and is_sample
      union all select id from ledger.reimbursement_payments where org_id = ${org}::uuid and is_sample`);
    await tx.execute(sql`create temporary table sample_entries on commit drop as
      select id from ledger.journal_entries where org_id = ${org}::uuid and (is_sample or source_id in (select id from sample_ids))`);
    await tx.execute(sql`create temporary table sample_lines on commit drop as
      select l.id from ledger.bank_lines l join ledger.bank_imports i on i.org_id = l.org_id and i.id = l.import_id where l.org_id = ${org}::uuid and i.is_sample`);
    const statements = [
      sql`delete from ledger.bank_matches where org_id = ${org}::uuid and (bank_line_id in (select id from sample_lines) or entity_id in (select id from sample_ids) or entity_id in (select id from sample_entries))`,
      sql`update ledger.bank_lines l set status = 'unmatched', decided_by = null, decided_at = null
            where l.org_id = ${org}::uuid and l.status = 'matched' and not exists (select 1 from ledger.bank_matches m where m.org_id = l.org_id and m.bank_line_id = l.id and m.removed_at is null)`,
      sql`update ledger.invoices set last_entry_id = null where org_id = ${org}::uuid and last_entry_id in (select id from sample_entries)`,
      sql`delete from ledger.accruals where org_id = ${org}::uuid and (entry_id in (select id from sample_entries) or reversal_entry_id in (select id from sample_entries))`,
      sql`delete from ledger.payment_applications where org_id = ${org}::uuid and (payment_id in (select id from sample_ids) or invoice_id in (select id from sample_ids))`,
      sql`delete from ledger.bill_payment_applications where org_id = ${org}::uuid and (bill_payment_id in (select id from sample_ids) or bill_id in (select id from sample_ids))`,
      sql`delete from ledger.write_offs where org_id = ${org}::uuid and (is_sample or invoice_id in (select id from sample_ids))`,
      sql`delete from ledger.disputes where org_id = ${org}::uuid and (is_sample or invoice_id in (select id from sample_ids))`,
      sql`delete from ledger.promises where org_id = ${org}::uuid and is_sample`,
      sql`delete from ledger.emails where org_id = ${org}::uuid and entity_id in (select id from sample_ids)`,
      sql`delete from ledger.sync_queue where org_id = ${org}::uuid and local_id in (select id from sample_ids)`,
      sql`delete from ledger.sync_objects where org_id = ${org}::uuid and local_id in (select id from sample_ids)`,
      sql`update ledger.expenses set reimbursement_payment_id = null where org_id = ${org}::uuid and reimbursement_payment_id in (select id from sample_ids)`,
      sql`update ledger.payments set deposit_id = null where org_id = ${org}::uuid and deposit_id in (select id from sample_ids)`,
      sql`delete from ledger.journal_lines where org_id = ${org}::uuid and entry_id in (select id from sample_entries)`,
      sql`delete from ledger.payments where org_id = ${org}::uuid and is_sample`,
      sql`delete from ledger.invoices where org_id = ${org}::uuid and is_sample`,
      sql`delete from ledger.recurring_invoices where org_id = ${org}::uuid and is_sample`,
      sql`delete from ledger.recurring_bills where org_id = ${org}::uuid and is_sample`,
      sql`delete from ledger.bill_payments where org_id = ${org}::uuid and is_sample`,
      sql`delete from ledger.bills where org_id = ${org}::uuid and is_sample`,
      sql`delete from ledger.expenses where org_id = ${org}::uuid and is_sample`,
      sql`delete from ledger.reimbursement_payments where org_id = ${org}::uuid and is_sample`,
      sql`delete from ledger.deposits where org_id = ${org}::uuid and is_sample`,
      sql`delete from ledger.transfers where org_id = ${org}::uuid and is_sample`,
      sql`delete from ledger.bank_lines where org_id = ${org}::uuid and id in (select id from sample_lines)`,
      sql`delete from ledger.bank_imports where org_id = ${org}::uuid and is_sample`,
      sql`delete from ledger.journal_entries where org_id = ${org}::uuid and id in (select id from sample_entries)`,
    ];
    const sampleIds = await tx.execute<{ id: string }>(sql`select id from sample_ids`);
    let removed = await purgeFilesOf(
      tx,
      org,
      sampleIds.rows.map((row) => row.id),
    );
    for (const statement of statements) removed += (await tx.execute(statement)).rowCount ?? 0;
    // The month totals follow the journal again.
    await tx.execute(sql`delete from ledger.account_month_totals where org_id = ${org}::uuid`);
    await tx.execute(
      sql`insert into ledger.account_month_totals (org_id, account_id, period_month, debit_cents, credit_cents)
          select org_id, account_id, period_month, sum(debit_cents), sum(credit_cents) from ledger.journal_lines where org_id = ${org}::uuid group by org_id, account_id, period_month`,
    );
    const parties = await tx.execute<{ customers: string[] | null; vendors: string[] | null }>(
      sql`select array(select jsonb_array_elements_text(onboarding #> '{sample,customerIds}')) as customers, array(select jsonb_array_elements_text(onboarding #> '{sample,vendorIds}')) as vendors
            from ledger.settings where org_id = ${org}::uuid`,
    );
    const customers = parties.rows[0]?.customers ?? [];
    const vendors = parties.rows[0]?.vendors ?? [];
    // A sample customer or vendor leaves the lists unless a real document uses it now.
    for (const id of customers) await archiveSampleCustomer(tx, org, id);
    for (const id of vendors) await archiveSampleVendor(tx, org, id);
    await tx.execute(
      sql`update ledger.settings set sample_loaded_at = null, onboarding = onboarding - 'sample', updated_at = now() where org_id = ${org}::uuid`,
    );
    await tx.execute(sql`select set_config('ledger.allow_purge', 'off', true)`);
    if (!options.quiet)
      await logActivity(tx, ctx, { verb: 'sample.cleared', entityType: 'settings', meta: { removed } });
    return { removed };
  });
}

/** Clears the sample: exactly the sample rows and their journal entries. Real work is never touched. */
export const clearSample = scoped(async function clearSample(
  ctx: DomainContext,
): Promise<{ readonly removed: number }> {
  await requireRight(ctx, 'settings:manage');
  return clearSampleRows(ctx);
});
