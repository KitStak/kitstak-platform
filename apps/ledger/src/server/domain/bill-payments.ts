/**
 * Paying bills (docs/ledger/SPEC.md 4.4 "Bill payment recorded", 4.7.1 "Paying", 6 `/bills/pay`).
 * Ledger records payments; it does not move money.
 *
 *   record     one payment to one vendor from a bank or card account, applied to one or more of
 *              their approved bills. Dr Bills to pay per bill; Cr the bank or the card. The whole
 *              amount is applied: a vendor payment has no "left over".
 *   pay run    several vendors at once: one payment per vendor for the day, all in one transaction.
 *   void       a payment entered by mistake: its applications are removed and its entry is reversed
 *              on its own date, so the bills are owed again on every date.
 *
 * With `settings.separate_approval` on and two or more approvers, the person who approved a bill
 * may not record its payment (SPEC 3.3).
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, forbidden, invalid, notFound } from '@/server/errors';
import { groupForPayRun, payRefusal, refusalWords } from '@/lib/calc/bills';
import { formatIsoDate } from '@/lib/dates';
import { formatCents, inCentsBounds, ZERO, type Cents } from '@/lib/money';
import { requireRight } from './access';
import { logActivity } from './activity';
import { approverCount, billSettings, lockBills, refreshBill } from './bill-core';
import { assertMonthOpen } from './invoice-core';
import { nextNumber } from './numbering';
import { billPaymentRecorded } from './posting-rules';
import { asDomainError, postEntry, reverseEntry } from './posting';
import { checkAccount, checkDate } from './receivable-core';
import { actorUserId, isUuid, textOrNull, type DomainContext } from './_shared';

export const BILL_PAYMENT_METHODS = ['check', 'ach', 'wire', 'card', 'cash'] as const;
export type BillPaymentMethod = (typeof BILL_PAYMENT_METHODS)[number];

export interface BillApplicationInput {
  readonly billId: string;
  readonly amountCents: Cents;
}

export interface BillPaymentInput {
  readonly vendorId: string;
  readonly paidOn: string;
  /** A bank or card account. */
  readonly accountId: string;
  readonly method: BillPaymentMethod;
  readonly reference: string | null;
  readonly memo: string | null;
  readonly applications: readonly BillApplicationInput[];
}

export interface PayRunInput {
  readonly paidOn: string;
  readonly accountId: string;
  readonly method: BillPaymentMethod;
  /** A check number or reference per vendor, optional. */
  readonly references?: Readonly<Record<string, string>>;
  readonly memo: string | null;
  readonly items: readonly BillApplicationInput[];
}

export interface Separation {
  readonly separate: boolean;
  readonly approvers: number;
}

async function recordInTx(
  tx: Transaction,
  ctx: DomainContext,
  input: BillPaymentInput,
  rule: Separation,
  isSample: boolean,
): Promise<{ id: string; number: string; totalCents: Cents }> {
  if (!isUuid(input.vendorId)) throw invalid('Pick the vendor you paid.', { vendorId: 'Pick a vendor.' });
  if (!BILL_PAYMENT_METHODS.includes(input.method))
    throw invalid('Pick how you paid.', { method: 'Pick how you paid.' });
  const paidOn = checkDate(input.paidOn, 'paidOn');
  await assertMonthOpen(tx, ctx, paidOn);
  const accountId = await checkAccount(
    tx,
    ctx,
    input.accountId,
    { subtypes: ['bank', 'card'] },
    'accountId',
    'the bank or card account the money left from',
  );
  const applications = input.applications.filter((app) => app.amountCents > ZERO);
  if (applications.length === 0)
    throw invalid('Pick at least one bill and how much of it you paid.', { applications: 'Pick a bill.' });
  const heads = await lockBills(
    tx,
    ctx,
    applications.map((app) => app.billId),
  );
  const totals = new Map<string, Cents>();
  for (const app of applications) totals.set(app.billId, (totals.get(app.billId) ?? ZERO) + app.amountCents);
  for (const [billId, amount] of totals) {
    const head = heads.get(billId)!;
    const name = head.number ?? 'That bill';
    if (head.kind !== 'bill' || !['approved', 'scheduled'].includes(head.status))
      throw conflict(`${name} is not waiting to be paid. Refresh and pick again.`);
    if (head.vendorId !== input.vendorId)
      throw invalid(`${name} is from ${head.vendorName}, not this vendor.`);
    if (head.billDate > paidOn)
      throw invalid(
        `${name} is dated ${formatIsoDate(head.billDate)}, after this payment. Date the payment on or after it.`,
      );
    if (amount > head.balanceCents)
      throw invalid(`${name} has ${formatCents(head.balanceCents)} left to pay.`, {
        applications: `At most ${formatCents(head.balanceCents)} on ${name}.`,
      });
    const refusal = payRefusal(
      {
        separateApproval: rule.separate,
        approverCount: rule.approvers,
        enteredBy: head.createdBy,
        approvedBy: head.approvedBy,
      },
      ctx.userId,
    );
    if (refusal) throw forbidden(`${name}: ${refusalWords(refusal)}`);
  }
  const total = [...totals.values()].reduce((sum, value) => sum + value, ZERO);
  if (!inCentsBounds(total)) throw invalid('That payment is too large.');
  const number = await nextNumber(tx, ctx, 'bill_payment');
  const by = actorUserId(ctx);
  const inserted = await tx.execute<{ id: string }>(
    sql`insert into ledger.bill_payments (org_id, number, vendor_id, paid_on, account_id, method, reference, amount_cents, memo, source, is_sample, created_by, updated_by)
        values (${ctx.orgId}::uuid, ${number}, ${input.vendorId}::uuid, ${paidOn}::date, ${accountId}::uuid, ${input.method}, ${textOrNull(input.reference)?.slice(0, 100) ?? null},
                ${total.toString()}::bigint, ${textOrNull(input.memo)?.slice(0, 1000) ?? null}, ${isSample ? 'sample' : 'manual'}, ${isSample}, ${by}::uuid, ${by}::uuid)
        returning id`,
  );
  const id = inserted.rows[0]!.id;
  for (const [billId, amount] of totals) {
    await tx.execute(
      sql`insert into ledger.bill_payment_applications (org_id, bill_payment_id, bill_id, amount_cents, applied_on, created_by)
          values (${ctx.orgId}::uuid, ${id}::uuid, ${billId}::uuid, ${amount.toString()}::bigint, ${paidOn}::date, ${by}::uuid)`,
    );
  }
  const activityId = await logActivity(tx, ctx, {
    verb: 'bill_payment.recorded',
    entityType: 'bill_payment',
    entityId: id,
    after: {
      number,
      amountCents: total.toString(),
      paidOn,
      bills: [...totals].map(([billId, amount]) => ({
        billId,
        number: heads.get(billId)?.number ?? null,
        amountCents: amount.toString(),
      })),
    },
  });
  const posted = await postEntry(
    tx,
    ctx,
    billPaymentRecorded({
      id,
      vendorId: input.vendorId,
      date: paidOn,
      from: { id: accountId },
      bills: [...totals].map(([billId, amountCents]) => ({ billId, amountCents })),
    }),
    { activityId, isSample },
  );
  await tx.execute(
    sql`update ledger.bill_payments set last_entry_id = ${posted.entryId}::uuid, posting_seq = ${posted.postingSeq} where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
  );
  for (const [billId, amount] of totals) {
    await refreshBill(tx, ctx, billId);
    await logActivity(tx, ctx, {
      verb: 'bill.paid',
      entityType: 'bill',
      entityId: billId,
      after: { paymentId: id, paymentNumber: number, amountCents: amount.toString() },
    });
  }
  return { id, number, totalCents: total };
}

async function separation(ctx: DomainContext): Promise<Separation> {
  const settings = await billSettings(db, ctx);
  return { separate: settings.separateApproval, approvers: await approverCount(ctx) };
}

/**
 * One bill payment inside the caller's transaction (bank matching records one from a bank line).
 * The caller checks `bill:pay`; the approve vs pay rule is read here, before the transaction work.
 */
export const recordBillPaymentInTx = scoped(async function recordBillPaymentInTx(
  tx: Transaction,
  ctx: DomainContext,
  input: BillPaymentInput,
  rule: Separation,
): Promise<{ readonly id: string; readonly number: string; readonly totalCents: Cents }> {
  return recordInTx(tx, ctx, input, rule, false);
}, 1);

/** The approve vs pay rule of this workspace, for `recordBillPaymentInTx`. */
export const billPaymentRule = scoped(async function billPaymentRule(
  ctx: DomainContext,
): Promise<Separation> {
  return separation(ctx);
});

/** Records one payment to one vendor, applied to their bills. */
export const recordBillPayment = scoped(async function recordBillPayment(
  ctx: DomainContext,
  input: BillPaymentInput,
  options: { readonly isSample?: boolean } = {},
): Promise<{ readonly id: string; readonly number: string }> {
  await requireRight(ctx, 'bill:pay');
  const rule = await separation(ctx);
  try {
    const made = await db.transaction((tx) => recordInTx(tx, ctx, input, rule, options.isSample ?? false));
    return { id: made.id, number: made.number };
  } catch (error) {
    throw asDomainError(error);
  }
});

export interface PayRunResult {
  readonly payments: readonly {
    readonly id: string;
    readonly number: string;
    readonly vendorId: string;
    readonly amountCents: string;
  }[];
  readonly totalCents: string;
}

/** Pays several bills at once: one payment per vendor for the day, all or nothing. */
export const runPayRun = scoped(async function runPayRun(
  ctx: DomainContext,
  input: PayRunInput,
  options: { readonly isSample?: boolean } = {},
): Promise<PayRunResult> {
  await requireRight(ctx, 'bill:pay');
  const items = input.items.filter((item) => item.amountCents > ZERO && isUuid(item.billId));
  if (items.length === 0) throw invalid('Pick the bills you are paying.', { items: 'Pick a bill.' });
  const rule = await separation(ctx);
  try {
    return await db.transaction(async (tx) => {
      const vendors = await tx.execute<{ id: string; vendor_id: string }>(
        sql`select id, vendor_id from ledger.bills where org_id = ${ctx.orgId}::uuid and id in (${sql.join(
          items.map((item) => sql`${item.billId}::uuid`),
          sql`, `,
        )})`,
      );
      const vendorOf = new Map(vendors.rows.map((row) => [row.id, row.vendor_id]));
      if (vendorOf.size !== new Set(items.map((item) => item.billId)).size)
        throw notFound('One of those bills');
      const groups = groupForPayRun(items.map((item) => ({ ...item, vendorId: vendorOf.get(item.billId)! })));
      const payments: { id: string; number: string; vendorId: string; amountCents: string }[] = [];
      let total = ZERO;
      for (const group of groups) {
        const made = await recordInTx(
          tx,
          ctx,
          {
            vendorId: group.vendorId,
            paidOn: input.paidOn,
            accountId: input.accountId,
            method: input.method,
            reference: input.references?.[group.vendorId] ?? null,
            memo: input.memo,
            applications: group.bills,
          },
          rule,
          options.isSample ?? false,
        );
        payments.push({
          id: made.id,
          number: made.number,
          vendorId: group.vendorId,
          amountCents: made.totalCents.toString(),
        });
        total += made.totalCents;
      }
      return { payments, totalCents: total.toString() };
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/** Voids a bill payment entered by mistake, with a reason. The bills are owed again. */
export const voidBillPayment = scoped(async function voidBillPayment(
  ctx: DomainContext,
  id: string,
  reason: string,
): Promise<void> {
  await requireRight(ctx, 'bill:pay');
  const why = reason.trim().slice(0, 500);
  if (why === '') throw invalid('Say why it is void.', { reason: 'Needed.' });
  if (!isUuid(id)) throw notFound('That payment');
  try {
    await db.transaction(async (tx) => {
      const found = await tx.execute<{
        number: string | null;
        paid_on: string;
        voided: boolean;
        last_entry_id: string | null;
        amount: string;
      }>(
        sql`select number, paid_on::text, voided_at is not null as voided, last_entry_id, amount_cents::text as amount from ledger.bill_payments where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid for update`,
      );
      const payment = found.rows[0];
      if (!payment) throw notFound('That payment');
      if (payment.voided) throw conflict(`${payment.number ?? 'This payment'} is already void.`);
      await assertMonthOpen(tx, ctx, payment.paid_on);
      const apps = await tx.execute<{ bill_id: string }>(
        sql`select bill_id from ledger.bill_payment_applications where org_id = ${ctx.orgId}::uuid and bill_payment_id = ${id}::uuid and removed_at is null`,
      );
      const billIds = apps.rows.map((row) => row.bill_id);
      await lockBills(tx, ctx, billIds);
      const by = actorUserId(ctx);
      await tx.execute(
        sql`update ledger.bill_payment_applications set removed_at = now(), removed_by = ${by}::uuid, updated_at = now() where org_id = ${ctx.orgId}::uuid and bill_payment_id = ${id}::uuid and removed_at is null`,
      );
      const activityId = await logActivity(tx, ctx, {
        verb: 'bill_payment.voided',
        entityType: 'bill_payment',
        entityId: id,
        before: { amountCents: payment.amount },
        after: { reason: why },
      });
      if (payment.last_entry_id)
        await reverseEntry(tx, ctx, payment.last_entry_id, { date: payment.paid_on, activityId });
      await tx.execute(
        sql`update ledger.bill_payments set voided_at = now(), voided_by = ${by}::uuid, void_reason = ${why}, version = version + 1, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
      );
      for (const billId of new Set(billIds)) await refreshBill(tx, ctx, billId);
    });
  } catch (error) {
    throw asDomainError(error);
  }
});
