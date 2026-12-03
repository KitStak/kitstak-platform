/**
 * Seed step 4, the Phase 2 part (docs/ledger/SPEC.md 11): invoices across recent weeks (INV-1042 for
 * Harbor Roast is the 4.2 worked example), a void, a credit note applied to the next invoice, two
 * drafts and two recurring templates with the draft one of them made. Everything goes through the
 * domain layer, so the seed proves the posting rules. Nothing is emailed: every send is "Mark as
 * sent". Runs after step 1 wiped the org's rows, so a second run ends with the same rows.
 */
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';
import { createInvoiceDraft, creditInvoiceLine, orgToday, type InvoiceInput } from '@/server/domain/invoices';
import { readInvoiceDocument } from '@/server/domain/invoice-document';
import { applyCreditNote, sendInvoice, voidInvoice } from '@/server/domain/invoice-posting';
import { makeDueRecurringDrafts, saveRecurring } from '@/server/domain/recurring';
import { createEstimate, decideEstimate, sendEstimate } from '@/server/domain/estimates';
import { trialBalance } from '@/server/domain/reports';
import { addDays } from '@/lib/dates';

type SeedLine = readonly [item: string, quantity: string, price?: string];
interface SeedInvoice {
  readonly daysAgo: number;
  readonly customer: string;
  readonly po?: string;
  readonly lines: readonly SeedLine[];
  readonly voidReason?: string;
}

/** The first number the seed uses, so the thirteenth invoice sent is INV-1042. */
const FIRST_INVOICE_NUMBER = 1030;

/** Oldest first: numbers follow the dates. */
const SENT: readonly SeedInvoice[] = [
  {
    daysAgo: 98,
    customer: 'PXP',
    lines: [
      ['STOR', '46'],
      ['PICK', '180'],
    ],
  },
  {
    daysAgo: 73,
    customer: 'SMT',
    po: 'STG-4410',
    lines: [
      ['STOR', '118'],
      ['KIT', '640'],
    ],
  },
  {
    daysAgo: 66,
    customer: 'APX',
    po: 'APX-2207',
    lines: [
      ['RECV', '320'],
      ['PICK', '1480'],
      ['STOR', '96'],
    ],
  },
  {
    daysAgo: 60,
    customer: 'NVF',
    lines: [
      ['KIT', '1200', '3.1000'],
      ['VAS', '1200'],
    ],
  },
  {
    daysAgo: 52,
    customer: 'VLT',
    lines: [
      ['STOR', '64'],
      ['PICK', '410'],
    ],
  },
  {
    daysAgo: 45,
    customer: 'BLB',
    po: 'BM-118',
    lines: [
      ['KIT', '900'],
      ['STOR', '72'],
    ],
  },
  {
    daysAgo: 38,
    customer: 'CPL',
    lines: [
      ['STOR', '140'],
      ['RECV', '210'],
      ['VAS', '2400', '0.3500'],
    ],
  },
  {
    daysAgo: 31,
    customer: 'APX',
    po: 'APX-2231',
    lines: [
      ['PICK', '1612'],
      ['STOR', '101'],
    ],
  },
  {
    daysAgo: 24,
    customer: 'NVF',
    lines: [['KIT', '800', '3.1000']],
    voidReason: 'Made twice for the same order',
  },
  {
    daysAgo: 23,
    customer: 'NVF',
    lines: [
      ['KIT', '800', '3.1000'],
      ['VAS', '800'],
    ],
  },
  {
    daysAgo: 18,
    customer: 'SMT',
    po: 'STG-4467',
    lines: [
      ['STOR', '121'],
      ['PICK', '520'],
    ],
  },
  {
    daysAgo: 14,
    customer: 'BLB',
    lines: [
      ['KIT', '450'],
      ['STOR', '75'],
    ],
  },
  {
    daysAgo: 10,
    customer: 'HRB',
    po: 'HRC-5521',
    lines: [
      ['STOR', '412'],
      ['KIT', '3000'],
      ['LABEL', '3000'],
    ],
  },
  {
    daysAgo: 7,
    customer: 'VLT',
    lines: [
      ['STOR', '66'],
      ['SHIP', '4', '185.0000'],
    ],
  },
  {
    daysAgo: 3,
    customer: 'CPL',
    lines: [
      ['STOR', '144'],
      ['PICK', '960'],
    ],
  },
  {
    daysAgo: 1,
    customer: 'APX',
    po: 'APX-2260',
    lines: [
      ['PICK', '1540'],
      ['RECV', '300'],
    ],
  },
];

const DRAFTS: readonly SeedInvoice[] = [
  {
    daysAgo: 0,
    customer: 'SMT',
    lines: [
      ['KIT', '300'],
      ['VAS', '300'],
    ],
  },
  {
    daysAgo: 0,
    customer: 'HRB',
    lines: [
      ['STOR', '415'],
      ['LABEL', '1500'],
    ],
  },
];

interface SeedEstimate extends SeedInvoice {
  readonly state: 'draft' | 'sent' | 'accepted';
  readonly memo: string;
}

const ESTIMATES: readonly SeedEstimate[] = [
  {
    daysAgo: 12,
    customer: 'HRB',
    po: 'HRC-5600',
    state: 'accepted',
    memo: 'Spring promo kits, priced for 5,000 units.',
    lines: [
      ['KIT', '5000'],
      ['LABEL', '5000'],
    ],
  },
  {
    daysAgo: 4,
    customer: 'SMT',
    state: 'sent',
    memo: 'Holiday returns processing for January.',
    lines: [
      ['RECV', '600'],
      ['VAS', '600'],
    ],
  },
  {
    daysAgo: 0,
    customer: 'CPL',
    state: 'draft',
    memo: 'Extra storage for the new line.',
    lines: [['STOR', '60']],
  },
];

const SETTINGS = {
  company: 'KitStak Fulfillment',
  address: { line1: '100 Dock Street', city: 'Austin', region: 'TX', postalCode: '78744', country: 'US' },
  remit: 'Pay by ACH or check to KitStak Fulfillment. Put the invoice number on your payment.',
} as const;

async function mapOf(query: ReturnType<typeof sql>): Promise<Map<string, string>> {
  const result = await db.execute<{ key: string; id: string }>(query);
  return new Map(result.rows.map((row) => [row.key, row.id]));
}

function need(map: Map<string, string>, key: string, what: string): string {
  const id = map.get(key);
  if (!id) throw new Error(`The seed needs ${what} ${key}, which is not in this workspace.`);
  return id;
}

export interface InvoiceSeedResult {
  readonly sent: number;
  readonly drafts: number;
  readonly worked: string | null;
  readonly checks: Readonly<Record<string, boolean>>;
}

export async function seedInvoices(ctx: DomainContext): Promise<InvoiceSeedResult> {
  return withOrg(ctx.orgId, async () => {
    const orgId = ctx.orgId;
    await db.execute(
      sql`update ledger.settings set company_name = ${SETTINGS.company}, company_address = ${JSON.stringify(SETTINGS.address)}::jsonb, remit_text = ${SETTINGS.remit}
           where org_id = ${orgId}::uuid`,
    );
    await db.execute(
      sql`update ledger.number_sequences set next_value = ${FIRST_INVOICE_NUMBER} where org_id = ${orgId}::uuid and doc_type = 'invoice'`,
    );
    const customers = await mapOf(
      sql`select code as key, id from core.customers where org_id = ${orgId}::uuid and deleted_at is null`,
    );
    const itemRows = await db.execute<{
      code: string;
      id: string;
      name: string;
      price: string;
      account_id: string;
      tax_rate_id: string | null;
    }>(
      sql`select code, id, name, default_price::text as price, account_id, tax_rate_id from ledger.items where org_id = ${orgId}::uuid`,
    );
    const items = new Map(itemRows.rows.map((row) => [row.code, row]));
    const today = await orgToday(ctx);

    const inputOf = (invoice: SeedInvoice): InvoiceInput => ({
      customerId: need(customers, invoice.customer, 'customer'),
      issueDate: addDays(today, -invoice.daysAgo),
      termsId: null,
      dueDate: null,
      poNumber: invoice.po ?? null,
      memo: null,
      internalNote: null,
      lines: invoice.lines.map(([code, quantity, price]) => {
        const item = items.get(code);
        if (!item) throw new Error(`The seed needs item ${code}.`);
        return {
          itemId: item.id,
          description: item.name,
          quantity,
          unitPrice: price ?? item.price,
          accountId: item.account_id,
          taxRateId: item.tax_rate_id,
          serviceDate: null,
        };
      }),
    });

    let worked: string | null = null;
    const ids: string[] = [];
    for (const invoice of SENT) {
      const id = await createInvoiceDraft(ctx, 'invoice', inputOf(invoice));
      const { number } = await sendInvoice(ctx, id, { email: false });
      ids.push(id);
      if (invoice.customer === 'HRB') worked = number;
      if (invoice.voidReason) await voidInvoice(ctx, id, invoice.voidReason);
    }

    // Copperline: a credit note for one wrong line, applied to its next invoice.
    const copperline = SENT.map((invoice, index) => ({ invoice, id: ids[index]! })).filter(
      (entry) => entry.invoice.customer === 'CPL',
    );
    const [first, next] = [copperline[0]!, copperline[1]!];
    const receiving = (await readInvoiceDocument(ctx, first.id)).lines.find(
      (line) => line.itemCode === 'RECV',
    )!;
    const noteId = await creditInvoiceLine(ctx, first.id, receiving.id);
    await sendInvoice(ctx, noteId, { email: false });
    await applyCreditNote(ctx, noteId, next.id, BigInt((await readInvoiceDocument(ctx, noteId)).totalCents));

    for (const draft of DRAFTS) await createInvoiceDraft(ctx, 'invoice', inputOf(draft));

    // Estimates: one Harbor accepted, one Summit waiting on an answer, one Copperline still a draft. They post nothing.
    for (const estimate of ESTIMATES) {
      const base = inputOf(estimate);
      const id = await createEstimate(ctx, {
        customerId: base.customerId,
        issueDate: base.issueDate,
        expiresOn: addDays(base.issueDate, 30),
        poNumber: base.poNumber,
        memo: estimate.memo,
        internalNote: null,
        lines: base.lines,
      });
      if (estimate.state === 'draft') continue;
      await sendEstimate(ctx, id, { email: false });
      if (estimate.state === 'accepted') await decideEstimate(ctx, id, 'accepted', 'Said yes on the phone.');
    }

    // Recurring: the monthly storage minimum (its draft for this month is made) and a flat account fee.
    const line = (code: string, description: string, unitPrice: string) => {
      const item = items.get(code)!;
      return {
        itemId: item.id,
        description,
        quantity: '1',
        unitPrice,
        accountId: item.account_id,
        taxRateId: null,
        serviceDate: null,
      };
    };
    const monthly = {
      cadence: 'monthly' as const,
      weekday: null,
      monthOfQuarter: null,
      endDate: null,
      termsId: null,
    };
    await saveRecurring(
      ctx,
      null,
      {
        ...monthly,
        customerId: need(customers, 'BLB', 'customer'),
        name: 'Monthly storage minimum',
        dayOfMonth: 1,
        lastDay: false,
        startDate: `${today.slice(0, 7)}-01`,
        memo: 'Storage minimum for the month.',
        lines: [line('STOR', 'Storage minimum', '1250.0000')],
      },
      null,
    );
    await saveRecurring(
      ctx,
      null,
      {
        ...monthly,
        customerId: need(customers, 'VLT', 'customer'),
        name: 'Account fee',
        dayOfMonth: null,
        lastDay: true,
        startDate: addDays(today, 1),
        memo: null,
        lines: [line('PROG', 'Account fee', '350.0000')],
      },
      null,
    );
    const run = await makeDueRecurringDrafts(ctx, today);

    const books = await trialBalance(ctx, today);
    const facts = await db.execute<{ open: string; ar: string; off: number; lines_off: number }>(
      sql`select
            (select coalesce(sum(case when kind = 'invoice' then balance_cents else -balance_cents end), 0) from ledger.invoices
              where org_id = ${orgId}::uuid and deleted_at is null and status in ('sent', 'partially_paid', 'open'))::text as open,
            (select coalesce(sum(l.debit_cents - l.credit_cents), 0) from ledger.journal_lines l join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
              where l.org_id = ${orgId}::uuid and a.system_key = 'ar')::text as ar,
            (select count(*) from (select account_id, period_month, sum(debit_cents) d, sum(credit_cents) c from ledger.journal_lines where org_id = ${orgId}::uuid group by 1, 2) l
              full join (select * from ledger.account_month_totals where org_id = ${orgId}::uuid) t on t.account_id = l.account_id and t.period_month = l.period_month
              where l.d is distinct from t.debit_cents or l.c is distinct from t.credit_cents)::int as off,
            (select count(*) from ledger.invoices i where i.org_id = ${orgId}::uuid and i.deleted_at is null
              and i.subtotal_cents <> (select coalesce(sum(amount_cents), 0) from ledger.invoice_lines l where l.org_id = i.org_id and l.invoice_id = i.id))::int as lines_off`,
    );
    const fact = facts.rows[0]!;
    return {
      sent: SENT.length,
      drafts: DRAFTS.length + run.made,
      worked,
      checks: {
        trialBalanceBalances: books.balanced,
        arEqualsOpenInvoices: fact.open === fact.ar,
        monthTotalsEqualLines: fact.off === 0,
        totalsEqualLines: fact.lines_off === 0,
        workedExampleIsInv1042: worked === 'INV-1042',
      },
    };
  });
}
