/**
 * Seed step 7 (docs/ledger/SPEC.md 11 "Bank", 4.9): last month's statements for the kitstak org, made
 * from what Ledger recorded that month, then brought in and matched through the domain layer as
 * finance@ (the bookkeeper), the way a person would.
 *
 *   Checking (CSV): the deposits already recorded, two checks that went to the bank together
 *     (Bluebird & Main 1,903.50 and Voltbyte 750.00, one 2,653.50 deposit made when the set is
 *     confirmed), a card settlement with a 17.70 fee, ACH payments straight to the bank, bill
 *     payments by check (clearing 2 days later) and by ACH (rent), the payment to people, a transfer
 *     paying the card, and 2 lines with nothing behind them: CHECK 1187 (a refund nobody recorded)
 *     and the MONTHLY SERVICE FEE (a rule fills it in, a person still creates it).
 *   Company card (OFX): the approved card expenses, the power bill paid on the card, the payment
 *     from checking, and 1 line with nothing behind it: an Amazon charge with no receipt.
 *   Both statements start from the book balance the day before last month, so once the 3 lines are
 *     dealt with, the books vs bank check ties out to the cent too.
 *
 * Every line but those 3 gets a suggestion and is confirmed; the 3 wait and block last month's
 * close. Each file is brought in twice: the second time adds nothing. The files are written to
 * the e2e results folder (`seed-statements/`, see `./output-dir.ts`, outside the repo) for the import flow. Dates are relative to today.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';
import { orgToday } from '@/server/domain/invoices';
import { recordPayment } from '@/server/domain/payments';
import { makeDeposit } from '@/server/domain/deposits';
import { importStatement } from '@/server/domain/bank-import';
import { confirmMatch, type MatchChoice } from '@/server/domain/bank-match';
import { bankAccountView, bankOverview, type MatchChoiceDto } from '@/server/domain/bank-reads';
import { seedStatementsDir } from './output-dir';
import { saveBankAccountDetails, saveBankRule } from '@/server/domain/bank-settings';
import { saveReconciliation } from '@/server/domain/reconciliations';
import { suggestAllocation } from '@/lib/calc/allocation';
import { rawCell, toCsv } from '@/lib/csv';
import { addDays, daysInMonth, isoOf } from '@/lib/dates';
import { centsToInput, type Cents } from '@/lib/money';
import { writeOfx } from '@/lib/ofx';

export interface BankSeedResult {
  readonly checkingLines: number;
  readonly cardLines: number;
  readonly matched: number;
  readonly unmatched: readonly string[];
  readonly files: readonly string[];
  readonly checks: Readonly<Record<string, boolean>>;
}

interface Line {
  readonly postedOn: string;
  readonly amountCents: Cents;
  readonly description: string;
  readonly checkNumber?: string | null;
  /** The day the record behind the line is dated in Ledger, when the bank shows it later. */
  readonly bookedOn?: string;
}

export const PLANNED_UNMATCHED = [
  'CHECK 1187',
  'MONTHLY SERVICE FEE',
  'AMZN MKTP US*2K4 SEATTLE WA',
] as const;

const B = (n: number | string) => BigInt(n);

function toChoice(choice: MatchChoiceDto): MatchChoice {
  if (choice.kind === 'payments')
    return { kind: 'payments', paymentIds: choice.paymentIds, feeCents: B(choice.feeCents) };
  return choice;
}

export async function seedBank(bookkeeper: DomainContext): Promise<BankSeedResult> {
  return withOrg(bookkeeper.orgId, async () => {
    const orgId = bookkeeper.orgId;
    const today = await orgToday(bookkeeper);
    const [year, month] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
    const lastYear = month === 1 ? year - 1 : year;
    const lastMonth = month === 1 ? 12 : month - 1;
    const start = isoOf(lastYear, lastMonth, 1);
    const end = isoOf(lastYear, lastMonth, daysInMonth(lastYear, lastMonth));
    const day = (n: number) => isoOf(lastYear, lastMonth, Math.min(n, daysInMonth(lastYear, lastMonth)));
    const within = (date: string) => date >= start && date <= end;

    const overview = await bankOverview(bookkeeper);
    const checking = overview.accounts.find((row) => row.number === '1000')!;
    const card = overview.accounts.find((row) => row.number === '2100')!;
    const accounts = new Map(
      (
        await db.execute<{ number: string; id: string }>(
          sql`select number, id from ledger.accounts where org_id = ${orgId}::uuid`,
        )
      ).rows.map((row) => [row.number, row.id]),
    );
    const customers = new Map(
      (
        await db.execute<{ code: string; id: string }>(
          sql`select code, id from core.customers where org_id = ${orgId}::uuid and deleted_at is null`,
        )
      ).rows.map((row) => [row.code, row.id]),
    );

    // The story's own money in, dated last month.
    const openFor = async (customerId: string, date: string) =>
      (
        await db.execute<{ id: string; number: string; due_date: string | null; balance: string }>(
          sql`select id, number, due_date::text, balance_cents::text as balance from ledger.invoices
               where org_id = ${orgId}::uuid and customer_id = ${customerId}::uuid and kind = 'invoice' and status in ('sent', 'partially_paid') and deleted_at is null and issue_date <= ${date}::date
                 and number not in ('INV-1030', 'INV-1031', 'INV-1040', 'INV-1042')`,
        )
      ).rows.map((row) => ({
        id: row.id,
        number: row.number,
        dueDate: row.due_date,
        balanceCents: B(row.balance),
        disputedCents: B(0),
      }));
    const blue = customers.get('BLB');
    const volt = customers.get('VLT');
    const storySet: string[] = [];
    if (blue && volt) {
      const bluePay = await recordPayment(bookkeeper, {
        customerId: blue,
        receivedOn: day(12),
        method: 'check',
        reference: '4471',
        amountCents: B(190350),
        depositToAccountId: null,
        memo: 'Half of the October invoice, as agreed.',
        applications: suggestAllocation(B(190350), await openFor(blue, day(12))).applications,
      });
      const voltPay = await recordPayment(bookkeeper, {
        customerId: volt,
        receivedOn: day(12),
        method: 'check',
        reference: '2290',
        amountCents: B(75000),
        depositToAccountId: null,
        memo: 'Paid ahead.',
        applications: [],
      });
      storySet.push(bluePay.id, voltPay.id);
      const cardPay = await recordPayment(bookkeeper, {
        customerId: volt,
        receivedOn: day(18),
        method: 'card',
        reference: 'VISA 0442',
        amountCents: B(60000),
        depositToAccountId: null,
        memo: null,
        applications: [],
      });
      await makeDeposit(bookkeeper, {
        paymentIds: [cardPay.id],
        depositedOn: day(19),
        bankAccountId: accounts.get('1000')!,
        feeCents: B(1770),
        feeAccountId: accounts.get('6800')!,
        memo: 'Card settlement less the processing fee',
      });
    }
    await saveBankRule(bookkeeper, null, {
      bankAccountId: null,
      contains: 'SERVICE FEE',
      accountId: accounts.get('6800')!,
      vendorId: null,
      memo: 'Monthly bank fee',
      active: true,
    });

    // Checking: what Ledger recorded last month, as the bank shows it.
    const checkingLines: Line[] = [];
    const deposits = await db.execute<{ id: string; date: string; net: string; fee: string }>(
      sql`select id, deposited_on::text as date, (total_cents - fee_cents)::text as net, fee_cents::text as fee from ledger.deposits where org_id = ${orgId}::uuid and bank_account_id = ${checking.id}::uuid order by deposited_on`,
    );
    for (const row of deposits.rows)
      checkingLines.push({
        postedOn: addDays(row.date, 1),
        bookedOn: row.date,
        amountCents: B(row.net),
        description: B(row.fee) > B(0) ? 'MERCHANT SETTLEMENT VISA MC' : 'BRANCH DEPOSIT',
      });
    if (storySet.length === 2)
      checkingLines.push({ postedOn: day(13), amountCents: B(265350), description: 'DEPOSIT' });
    const straight = await db.execute<{
      date: string;
      amount: string;
      kind: string;
      name: string;
      reference: string | null;
    }>(
      sql`select p.received_on::text as date, p.amount_cents::text as amount, p.kind, upper(c.name) as name, p.reference from ledger.payments p join core.customers c on c.id = p.customer_id
           where p.org_id = ${orgId}::uuid and p.deposit_to_account_id = ${checking.accountId}::uuid order by p.received_on`,
    );
    for (const row of straight.rows)
      checkingLines.push({
        postedOn: row.date,
        amountCents: row.kind === 'refund' ? -B(row.amount) : B(row.amount),
        description: `${row.kind === 'refund' ? 'ACH DEBIT REFUND' : 'ACH CREDIT'} ${row.name}`.slice(0, 60),
      });
    let check = 5100;
    const billPayments = await db.execute<{
      date: string;
      amount: string;
      method: string;
      vendor: string;
      account: string;
    }>(
      sql`select bp.paid_on::text as date, bp.amount_cents::text as amount, bp.method, upper(v.name) as vendor, a.number as account from ledger.bill_payments bp join core.vendors v on v.id = bp.vendor_id join ledger.accounts a on a.id = bp.account_id
           where bp.org_id = ${orgId}::uuid and bp.voided_at is null order by bp.paid_on, bp.number`,
    );
    const cardLines: Line[] = [];
    for (const row of billPayments.rows) {
      if (row.account === '2100')
        cardLines.push({
          postedOn: addDays(row.date, 1),
          bookedOn: row.date,
          amountCents: -B(row.amount),
          description: `${row.vendor} AUTOPAY`.slice(0, 60),
        });
      else if (row.method === 'check') {
        check += 1;
        checkingLines.push({
          postedOn: addDays(row.date, 2),
          bookedOn: row.date,
          amountCents: -B(row.amount),
          description: `CHECK ${check}`,
          checkNumber: String(check),
        });
      } else
        checkingLines.push({
          postedOn: row.date,
          amountCents: -B(row.amount),
          description: `ACH DEBIT ${row.vendor}`.slice(0, 60),
        });
    }
    const paidBack = await db.execute<{ date: string; amount: string }>(
      sql`select paid_on::text as date, amount_cents::text as amount from ledger.reimbursement_payments where org_id = ${orgId}::uuid and account_id = ${checking.accountId}::uuid and voided_at is null`,
    );
    for (const row of paidBack.rows)
      checkingLines.push({
        postedOn: addDays(row.date, 1),
        bookedOn: row.date,
        amountCents: -B(row.amount),
        description: 'ACH DEBIT EMPLOYEE REIMBURSEMENT',
      });
    checkingLines.push({
      postedOn: day(25),
      amountCents: B(-150000),
      description: 'ONLINE PAYMENT TO CARD 4417',
    });
    checkingLines.push({
      postedOn: day(22),
      amountCents: B(-18500),
      description: 'CHECK 1187',
      checkNumber: '1187',
    });
    checkingLines.push({ postedOn: end, amountCents: B(-2500), description: 'MONTHLY SERVICE FEE' });

    // The card: approved card expenses, the card payment and a charge nobody kept a receipt for.
    const cardExpenses = await db.execute<{ date: string; amount: string; merchant: string | null }>(
      sql`select spent_on::text as date, amount_cents::text as amount, upper(merchant) as merchant from ledger.expenses where org_id = ${orgId}::uuid and kind = 'card' and status = 'approved' and paid_from_account_id = ${card.accountId}::uuid order by spent_on`,
    );
    for (const row of cardExpenses.rows)
      cardLines.push({
        postedOn: addDays(row.date, 1),
        bookedOn: row.date,
        amountCents: -B(row.amount),
        description: row.merchant ?? 'CARD PURCHASE',
      });
    cardLines.push({ postedOn: day(26), amountCents: B(150000), description: 'PAYMENT THANK YOU' });
    cardLines.push({ postedOn: day(21), amountCents: B(-6418), description: 'AMZN MKTP US*2K4 SEATTLE WA' });

    // Each statement starts where the books stood the day before last month: the bank and Ledger
    // agree on the starting day, so the books vs bank check of the reconciliation ties out.
    const bookBalance = async (accountId: string, through: string) =>
      B(
        (
          await db.execute<{ net: string }>(
            sql`select coalesce(sum(debit_cents - credit_cents), 0)::text as net from ledger.journal_lines where org_id = ${orgId}::uuid and account_id = ${accountId}::uuid and entry_date <= ${through}::date`,
          )
        ).rows[0]?.net ?? '0',
      );
    // A record dated on or before that day that the bank shows only last month (a check cashed on the
    // 2nd) was not in the bank yet: the bank's starting balance leaves it out.
    const openingDay = addDays(start, -1);
    const notInBankYet = (lines: readonly Line[]) =>
      lines
        .filter((line) => line.bookedOn !== undefined && line.bookedOn <= openingDay && within(line.postedOn))
        .reduce((sum, line) => sum + line.amountCents, B(0));
    const CHECKING_OPENING =
      (await bookBalance(checking.accountId, openingDay)) - notInBankYet(checkingLines);
    const CARD_OPENING = (await bookBalance(card.accountId, openingDay)) - notInBankYet(cardLines);

    const onStatement = (lines: Line[]) =>
      lines
        .filter((line) => within(line.postedOn))
        .sort((a, b) => a.postedOn.localeCompare(b.postedOn) || (a.amountCents > b.amountCents ? -1 : 1));
    const checkingRows = onStatement(checkingLines);
    const cardRows = onStatement(cardLines);
    const checkingEnd = checkingRows.reduce((sum, line) => sum + line.amountCents, CHECKING_OPENING);
    const cardEnd = cardRows.reduce((sum, line) => sum + line.amountCents, CARD_OPENING);

    let running = CHECKING_OPENING;
    const csv = toCsv(
      ['Date', 'Description', 'Amount', 'Balance', 'Check Number'],
      checkingRows.map((line) => {
        running += line.amountCents;
        return [
          `${line.postedOn.slice(5, 7)}/${line.postedOn.slice(8, 10)}/${line.postedOn.slice(0, 4)}`,
          line.description,
          rawCell(centsToInput(line.amountCents)),
          rawCell(centsToInput(running)),
          line.checkNumber ?? '',
        ];
      }),
      { bom: false },
    );
    const ofx = writeOfx({
      kind: 'card',
      accountId: '4111000000004417',
      currency: 'USD',
      start,
      end,
      endBalanceCents: cardEnd,
      lines: cardRows.map((line, index) => ({
        postedOn: line.postedOn,
        amountCents: line.amountCents,
        name: line.description,
        fitid: `KS4417${start.replaceAll('-', '').slice(0, 6)}${String(index + 1).padStart(3, '0')}`,
      })),
    });
    const dir = seedStatementsDir();
    mkdirSync(dir, { recursive: true });
    const period = start.slice(0, 7);
    const csvPath = path.join(dir, `kitstak-checking-${period}.csv`);
    const ofxPath = path.join(dir, `kitstak-card-${period}.ofx`);
    writeFileSync(csvPath, csv);
    writeFileSync(ofxPath, ofx);

    // The statements start from last month's opening balances.
    await saveBankAccountDetails(bookkeeper, checking.id, {
      last4: '7781',
      openingBalanceCents: CHECKING_OPENING,
      openingDate: addDays(start, -1),
    });
    await saveBankAccountDetails(bookkeeper, card.id, {
      last4: '4417',
      openingBalanceCents: CARD_OPENING,
      openingDate: addDays(start, -1),
    });

    const first = [
      await importStatement(bookkeeper, {
        bankAccountId: checking.id,
        fileName: path.basename(csvPath),
        text: csv,
      }),
      await importStatement(bookkeeper, {
        bankAccountId: card.id,
        fileName: path.basename(ofxPath),
        text: ofx,
      }),
    ];
    const again = [
      await importStatement(bookkeeper, {
        bankAccountId: checking.id,
        fileName: path.basename(csvPath),
        text: csv,
      }),
      await importStatement(bookkeeper, {
        bankAccountId: card.id,
        fileName: path.basename(ofxPath),
        text: ofx,
      }),
    ];

    // Ledger suggests; finance@ reads each suggestion and confirms it.
    const without: string[] = [];
    let matched = 0;
    for (const account of [checking, card]) {
      const view = await bankAccountView(bookkeeper, account.id, { view: 'to_match' });
      for (const line of view.lines) {
        if (line.status !== 'unmatched') continue;
        if (!line.best) {
          without.push(line.description);
          continue;
        }
        await confirmMatch(bookkeeper, line.id, toChoice(line.best.choice));
        matched += line.best.kind === 'transfer_pair' ? 2 : 1;
      }
    }
    const left = await db.execute<{ description: string }>(
      sql`select description from ledger.bank_lines where org_id = ${orgId}::uuid and status = 'unmatched' order by posted_on`,
    );
    const unmatched = left.rows.map((row) => row.description);
    // Reconciliations to the statement end, saved and waiting for the 3 lines.
    await saveReconciliation(bookkeeper, {
      bankAccountId: checking.id,
      endDate: end,
      endBalanceCents: checkingEnd,
      finish: false,
    });
    await saveReconciliation(bookkeeper, {
      bankAccountId: card.id,
      endDate: end,
      endBalanceCents: cardEnd,
      finish: false,
    });

    const planned = new Set<string>(PLANNED_UNMATCHED);
    return {
      checkingLines: checkingRows.length,
      cardLines: cardRows.length,
      matched,
      unmatched,
      files: [path.relative(process.cwd(), csvPath), path.relative(process.cwd(), ofxPath)],
      checks: {
        sameFileTwiceAddsNothing:
          again.every((result) => result.newCount === 0) &&
          first.every((result) => result.newCount === result.lineCount),
        onlyPlannedWithoutSuggestion:
          without.length === planned.size && without.every((description) => planned.has(description)),
        allButThreeMatched:
          unmatched.length === 3 && unmatched.every((description) => planned.has(description)),
        everyLineIn: first[0]!.lineCount === checkingRows.length && first[1]!.lineCount === cardRows.length,
      },
    };
  });
}
