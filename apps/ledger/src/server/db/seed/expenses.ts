/**
 * Seed step 6 (docs/ledger/SPEC.md 11, 4.8): expenses for the kitstak org, through the domain layer,
 * as the people who would do them. j.okafor@ (submitter) and ops.manager@ (approver) spend their own
 * money and are paid back; finance@ (bookkeeper) spends on the company card. With four people who
 * can approve expenses, nobody approves their own.
 *
 *   waiting for approval: j.okafor's Home Depot receipt ($86.40) split across two clients (one line on
 *     a Pulse job when Pulse has one), and finance's Shell fuel on the card ($61.30) waiting for the owner;
 *   paid back: j.okafor's Uline tape ($42.15) and ops.manager's client lunch ($68.20) in one payment,
 *     RP-1001 ($110.35) from Checking;
 *   to pay back: j.okafor's parking ($14.50, under the receipt limit, no photo) and ops.manager's
 *     Lowe's run ($37.25), so Owed to people is $51.75;
 *   sent back: j.okafor's fuel ($55.00), "Use the fuel card next time";
 *   approved on the card: Amazon packaging ($129.99) and the label software ($59.99);
 *   a draft: j.okafor's Walmart run ($23.80), not sent yet.
 * Dates are relative to today, so a second run ends the same.
 */
import { sql } from 'drizzle-orm';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';
import { orgToday } from '@/server/domain/invoices';
import { createExpense, type ExpenseInput, type ExpenseLineInput } from '@/server/domain/expenses';
import { approveExpense, rejectExpense } from '@/server/domain/expense-approval';
import { payReimbursements } from '@/server/domain/reimbursements';
import { uploadExpenseFile } from '@/server/domain/attachments';
import { listExpenses } from '@/server/domain/expense-reads';
import { pulseJobOptions } from '@/server/domain/pulse-jobs';
import { addDays } from '@/lib/dates';
import { formatCents } from '@/lib/money';

export interface ExpensesSeedResult {
  readonly expenses: number;
  readonly waiting: number;
  readonly toPayBack: number;
  readonly paidBack: number;
  readonly owedToPeopleCents: string;
  readonly payment: string | null;
  readonly checks: Readonly<Record<string, boolean>>;
}

async function receiptPdf(
  store: string,
  date: string,
  lines: readonly [string, bigint][],
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([260, 360]);
  const font = await doc.embedFont(StandardFonts.Courier);
  const bold = await doc.embedFont(StandardFonts.CourierBold);
  page.drawText(store.toUpperCase(), { x: 24, y: 320, size: 14, font: bold });
  page.drawText(date, { x: 24, y: 300, size: 10, font });
  let y = 270;
  for (const [what, cents] of lines) {
    page.drawText(what.slice(0, 22), { x: 24, y, size: 10, font });
    page.drawText(formatCents(cents), { x: 170, y, size: 10, font });
    y -= 16;
  }
  const total = lines.reduce((sum, [, cents]) => sum + cents, BigInt(0));
  page.drawText('TOTAL', { x: 24, y: y - 10, size: 11, font: bold });
  page.drawText(formatCents(total), { x: 170, y: y - 10, size: 11, font: bold });
  page.drawText('THANK YOU', { x: 24, y: 30, size: 10, font });
  return doc.save();
}

export async function seedExpenses(
  owner: DomainContext,
  bookkeeper: DomainContext,
  approver: DomainContext,
  submitter: DomainContext,
): Promise<ExpensesSeedResult> {
  return withOrg(owner.orgId, async () => {
    const orgId = owner.orgId;
    const today = await orgToday(owner);
    const rows = await db.execute<{ key: string; id: string }>(
      sql`select number as key, id from ledger.accounts where org_id = ${orgId}::uuid`,
    );
    const account = new Map(rows.rows.map((row) => [row.key, row.id]));
    const acct = (number: string) => {
      const found = account.get(number);
      if (!found) throw new Error(`Seed account ${number} is missing. Run the setup step first.`);
      return found;
    };
    const customers = await db.execute<{ id: string; name: string }>(
      sql`select id, name from core.customers where org_id = ${orgId}::uuid and deleted_at is null order by lower(name) limit 2`,
    );
    const [first, second] = customers.rows;
    const jobs = await pulseJobOptions(owner);
    const job = jobs.find((row) => row.customerId) ?? null;
    await db.execute(
      sql`update ledger.settings set receipt_required_above_cents = 2500 where org_id = ${orgId}::uuid`,
    );

    const B = (n: number) => BigInt(n);
    const enter = async (
      who: DomainContext,
      input: Omit<ExpenseInput, 'attachmentIds'>,
      options: { readonly receipt?: boolean; readonly approver?: DomainContext | null } = {},
    ) => {
      const files: string[] = [];
      if (options.receipt !== false) {
        const bytes = await receiptPdf(
          input.merchant ?? 'Store',
          input.spentOn,
          input.lines.map((line, index) => [`Item ${index + 1}`, line.amountCents] as [string, bigint]),
        );
        files.push(
          (
            await uploadExpenseFile(who, {
              expenseId: null,
              name: `receipt-${(input.merchant ?? 'store').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.pdf`,
              contentType: 'application/pdf',
              bytes,
            })
          ).id,
        );
      }
      return createExpense(
        who,
        { ...input, attachmentIds: files },
        {
          submit: options.approver === null ? null : { approverId: (options.approver ?? approver).userId },
          isSample: false,
        },
      );
    };
    const line = (
      number: string,
      cents: number,
      extra: Partial<ExpenseLineInput> = {},
    ): ExpenseLineInput => ({ accountId: acct(number), amountCents: B(cents), ...extra });

    // Waiting for approval: one receipt split across two clients, one line on a Pulse job when Pulse has one.
    const splitLines: ExpenseLineInput[] = [
      line(
        '5200',
        4320,
        job
          ? { pulseJobId: job.id, customerId: job.customerId, memo: 'Bubble wrap for the kit run' }
          : { customerId: first?.id ?? null, memo: 'Bubble wrap for the kit run' },
      ),
      line('5200', 4320, { customerId: second?.id ?? null, memo: 'Corner boards' }),
    ];
    const split = await enter(submitter, {
      kind: 'reimbursement',
      spentOn: addDays(today, -1),
      merchant: 'Home Depot',
      paidFromAccountId: null,
      amountCents: B(8640),
      memo: 'Ran out of packing supplies on second shift.',
      lines: splitLines,
    });
    const fuelCard = await enter(
      bookkeeper,
      {
        kind: 'card',
        spentOn: addDays(today, -2),
        merchant: 'Shell',
        paidFromAccountId: acct('2100'),
        amountCents: B(6130),
        memo: 'Box truck fuel for the Friday delivery.',
        lines: [line('6700', 6130)],
      },
      { approver: owner },
    );

    // Paid back together in one payment.
    const tape = await enter(submitter, {
      kind: 'reimbursement',
      spentOn: addDays(today, -12),
      merchant: 'Uline',
      paidFromAccountId: null,
      amountCents: B(4215),
      memo: null,
      lines: [line('5200', 4215, { customerId: first?.id ?? null })],
    });
    const lunch = await enter(
      approver,
      {
        kind: 'reimbursement',
        spentOn: addDays(today, -10),
        merchant: 'Harbor Grill',
        paidFromAccountId: null,
        amountCents: B(6820),
        memo: 'Lunch with the Harbor Roast buyer.',
        lines: [line('6700', 6820)],
      },
      { approver: owner },
    );
    await approveExpense(approver, tape.id);
    await approveExpense(owner, lunch.id);
    const payment = await payReimbursements(bookkeeper, {
      expenseIds: [tape.id, lunch.id],
      paidOn: addDays(today, -6),
      accountId: acct('1000'),
      method: 'ach',
      reference: 'ACH 30412',
      memo: null,
    });

    // Approved, waiting to be paid back.
    const parking = await enter(
      submitter,
      {
        kind: 'reimbursement',
        spentOn: addDays(today, -4),
        merchant: 'City parking',
        paidFromAccountId: null,
        amountCents: B(1450),
        memo: 'Parking at the customer audit.',
        lines: [line('6700', 1450)],
      },
      { receipt: false },
    );
    const lowes = await enter(
      approver,
      {
        kind: 'reimbursement',
        spentOn: addDays(today, -5),
        merchant: "Lowe's",
        paidFromAccountId: null,
        amountCents: B(3725),
        memo: null,
        lines: [line('6200', 3725, { memo: 'Pallet jack wheel' })],
      },
      { approver: owner },
    );
    await approveExpense(approver, parking.id);
    await approveExpense(owner, lowes.id);

    // Sent back with a note.
    const fuel = await enter(submitter, {
      kind: 'reimbursement',
      spentOn: addDays(today, -3),
      merchant: 'Speedway',
      paidFromAccountId: null,
      amountCents: B(5500),
      memo: null,
      lines: [line('6700', 5500)],
    });
    await rejectExpense(
      approver,
      fuel.id,
      'Use the fuel card next time. Add the job it was for and send it again.',
    );

    // On the company card, approved.
    const amazon = await enter(bookkeeper, {
      kind: 'card',
      spentOn: addDays(today, -8),
      merchant: 'Amazon Business',
      paidFromAccountId: acct('2100'),
      amountCents: B(12999),
      memo: null,
      lines: [line('5200', 12999)],
    });
    const labels = await enter(bookkeeper, {
      kind: 'card',
      spentOn: addDays(today, -15),
      merchant: 'LabelPro software',
      paidFromAccountId: acct('2100'),
      amountCents: B(5999),
      memo: 'Monthly label printing plan.',
      lines: [line('6500', 5999)],
    });
    await approveExpense(approver, amazon.id);
    await approveExpense(approver, labels.id);

    // A draft not sent yet.
    await enter(
      submitter,
      {
        kind: 'reimbursement',
        spentOn: today,
        merchant: 'Walmart',
        paidFromAccountId: null,
        amountCents: B(2380),
        memo: null,
        lines: [line('6600', 2380)],
      },
      { receipt: false, approver: null },
    );

    const owed = await db.execute<{ net: string }>(
      sql`select coalesce(sum(l.credit_cents - l.debit_cents), 0)::text as net from ledger.journal_lines l join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
           where l.org_id = ${orgId}::uuid and a.system_key = 'reimbursements'`,
    );
    const counts = await db.execute<{
      total: number;
      waiting: number;
      to_pay: number;
      paid: number;
      to_pay_cents: string;
    }>(
      sql`select count(*)::int as total, count(*) filter (where status = 'submitted')::int as waiting,
                 count(*) filter (where kind = 'reimbursement' and status = 'approved')::int as to_pay, count(*) filter (where status = 'paid')::int as paid,
                 coalesce(sum(amount_cents) filter (where kind = 'reimbursement' and status = 'approved'), 0)::text as to_pay_cents
            from ledger.expenses where org_id = ${orgId}::uuid and deleted_at is null`,
    );
    const c = counts.rows[0]!;
    const mine = await listExpenses(submitter, { tab: 'all' });
    const owedCents = owed.rows[0]?.net ?? '0';
    return {
      expenses: c.total,
      waiting: c.waiting,
      toPayBack: c.to_pay,
      paidBack: c.paid,
      owedToPeopleCents: owedCents,
      payment: payment.number,
      checks: {
        owedToPeopleIs5175: owedCents === '5175',
        owedEqualsApprovedUnpaid: owedCents === c.to_pay_cents,
        paymentIs11035: payment.amountCents === '11035',
        twoWaiting:
          c.waiting === 2 && [split.status, fuelCard.status].every((status) => status === 'submitted'),
        submitterSeesOnlyOwn:
          mine.tabs.length === 1 && mine.rows.length === 5 && mine.rows.every((row) => row.isMine),
      },
    };
  });
}
