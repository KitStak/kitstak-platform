/**
 * What happens to a bill after it is entered (docs/ledger/SPEC.md 3.3, 4.4, 4.7.1):
 *
 *   request approval  the draft goes to its approver (`approver_id`, from the vendor's default
 *                     approver or picked) and they get a notification. It stays a draft.
 *   approve           posts the bill on its bill date (Dr each line's account; Cr Bills to pay), or a
 *                     vendor credit (Dr Bills to pay; Cr each line's account). Needs `bill:approve`; an
 *                     approver (no `ap:read`) approves only the bills sent to them. With
 *                     `settings.separate_approval` on and two or more approvers, the person who
 *                     entered the bill may not approve it.
 *   send back         the approver returns the draft with a note; whoever entered it is told.
 *   void              a posted bill with nothing paid or credited, in an open month: the reversing
 *                     entry on the bill date.
 *   schedule          sets the pay date (`pay_on`); unschedule clears it.
 *   vendor credit     an approved credit is applied to open bills of the same vendor (no entry: both
 *                     sides are Bills to pay), dated the latest of today and both documents.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, forbidden, invalid, notFound } from '@/server/errors';
import { approveRefusal, refusalWords } from '@/lib/calc/bills';
import { isIsoDate } from '@/lib/dates';
import { formatCents, ZERO, type Cents } from '@/lib/money';
import { ledgerAccessFor, requireRight } from './access';
import { notePulseLedgerChange } from './pulse-jobs';
import { logActivity } from './activity';
import { approverCount, billSettings, lockBill, lockBills, refreshBill, type BillHead } from './bill-core';
import { assertMonthOpen } from './invoice-core';
import { orgToday } from './invoices';
import { billApproved, vendorCreditApproved } from './posting-rules';
import { asDomainError, postEntry, reverseEntry } from './posting';
import { enqueueSync } from './sync-outbox';
import { actorUserId, isUuid, type DomainContext } from './_shared';

const label = (head: Pick<BillHead, 'number' | 'kind'>): string =>
  head.number ?? (head.kind === 'bill' ? 'This bill' : 'This vendor credit');

async function notify(
  tx: Transaction,
  ctx: DomainContext,
  userId: string | null,
  kind: string,
  params: Record<string, unknown>,
  url: string,
): Promise<void> {
  if (!userId || userId === actorUserId(ctx)) return;
  await tx.execute(
    sql`insert into ledger.notifications (org_id, user_id, kind, params, url) values (${ctx.orgId}::uuid, ${userId}::uuid, ${kind}, ${JSON.stringify(params)}::jsonb, ${url})`,
  );
}

const billUrl = (head: Pick<BillHead, 'number' | 'id'>) =>
  `/bills/${encodeURIComponent(head.number ?? head.id)}`;

/** An approver without `ap:read` acts only on the bills sent to them; anything else looks like it is not there. */
async function assertInQueue(ctx: DomainContext, head: BillHead): Promise<void> {
  const access = await ledgerAccessFor(ctx);
  if (access.rights.includes('ap:read')) return;
  if (head.approverId !== actorUserId(ctx)) throw notFound('That bill');
}

/** Sends a draft to its approver, inside the caller's transaction. */
export const requestApprovalInTx = scoped(async function requestApprovalInTx(
  tx: Transaction,
  ctx: DomainContext,
  id: string,
  approverId: string | null,
): Promise<void> {
  const head = await lockBill(tx, ctx, id);
  if (head.status !== 'draft') throw conflict(`${label(head)} is already approved.`);
  if (head.totalCents <= ZERO)
    throw invalid('A bill needs an amount above zero before it goes for approval.');
  const wanted = approverId ?? head.approverId;
  if (!wanted || !isUuid(wanted))
    throw invalid('Pick who approves this bill.', { approverId: 'Pick an approver.' });
  const members = await tx.execute<{ name: string }>(
    sql`select u.name from core.member m join core."user" u on u.id = m.user_id where m.organization_id = ${ctx.orgId}::uuid and m.user_id = ${wanted}::uuid`,
  );
  if (!members.rows[0])
    throw invalid('That person is not in this workspace.', { approverId: 'Pick an approver.' });
  const access = await ledgerAccessFor({ ...ctx, userId: wanted });
  if (!access.rights.includes('bill:approve'))
    throw invalid(
      `${members.rows[0].name} cannot approve bills. Give them the approver role, or pick someone else.`,
      { approverId: 'Cannot approve bills.' },
    );
  await tx.execute(
    sql`update ledger.bills set approver_id = ${wanted}::uuid, approval_requested_at = now(), sent_back_note = null, sent_back_at = null, sent_back_by = null,
               version = version + 1, updated_at = now()
         where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
  );
  await logActivity(tx, ctx, {
    verb: 'bill.approval_requested',
    entityType: 'bill',
    entityId: id,
    after: { approverId: wanted, approver: members.rows[0].name },
  });
  await notify(
    tx,
    ctx,
    wanted,
    'bill.approval_requested',
    { number: head.number, vendor: head.vendorName, by: ctx.userName },
    billUrl(head),
  );
}, 1);

/** Sends a draft bill to its approver. */
export const requestApproval = scoped(async function requestApproval(
  ctx: DomainContext,
  id: string,
  approverId: string | null,
): Promise<void> {
  await requireRight(ctx, 'bill:enter');
  try {
    await db.transaction((tx) => requestApprovalInTx(tx, ctx, id, approverId));
  } catch (error) {
    throw asDomainError(error);
  }
});

/** Posts a draft bill or vendor credit, inside the caller's transaction. `auto` is the auto approve rule. */
export const approveInTx = scoped(async function approveInTx(
  tx: Transaction,
  ctx: DomainContext,
  id: string,
  options: { readonly auto?: boolean; readonly isSample?: boolean } = {},
): Promise<{ readonly entryNumber: string }> {
  const head = await lockBill(tx, ctx, id);
  if (head.status !== 'draft')
    throw conflict(`${label(head)} is already ${head.status === 'void' ? 'void' : 'approved'}.`);
  if (head.totalCents <= ZERO) throw invalid('A bill needs an amount above zero to be approved.');
  if (!options.auto) {
    await assertInQueue(ctx, head);
    const settings = await billSettings(tx, ctx);
    const refusal = approveRefusal(
      {
        separateApproval: settings.separateApproval,
        approverCount: await approverCount(ctx),
        enteredBy: head.createdBy,
        approvedBy: null,
      },
      ctx.userId,
    );
    if (refusal) throw forbidden(refusalWords(refusal));
  }
  await assertMonthOpen(tx, ctx, head.billDate);
  const lines = await tx.execute<{
    account_id: string;
    amount: string;
    customer_id: string | null;
    pulse_job_id: string | null;
  }>(
    sql`select account_id, amount_cents::text as amount, customer_id, pulse_job_id from ledger.bill_lines where org_id = ${ctx.orgId}::uuid and bill_id = ${id}::uuid order by position`,
  );
  const doc = {
    id,
    vendorId: head.vendorId,
    date: head.billDate,
    totalCents: head.totalCents,
    lines: lines.rows.map((row) => ({
      accountId: row.account_id,
      amountCents: BigInt(row.amount),
      customerId: row.customer_id,
      pulseJobId: row.pulse_job_id,
    })),
  };
  const by = options.auto ? null : actorUserId(ctx);
  const activityId = await logActivity(tx, ctx, {
    verb: options.auto ? `${head.kind}.auto_approved` : `${head.kind}.approved`,
    entityType: 'bill',
    entityId: id,
    after: { number: head.number, totalCents: head.totalCents.toString(), billDate: head.billDate },
  });
  const posted = await postEntry(
    tx,
    ctx,
    head.kind === 'bill' ? billApproved(doc) : vendorCreditApproved(doc),
    { activityId, isSample: options.isSample },
  );
  await tx.execute(
    sql`update ledger.bills set status = 'approved', approved_at = now(), approved_by = ${by}::uuid, auto_approved = ${options.auto ?? false},
               approval_requested_at = coalesce(approval_requested_at, now()), sent_back_note = null,
               last_entry_id = ${posted.entryId}::uuid, posting_seq = ${posted.postingSeq}, version = version + 1, updated_at = now()
         where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
  );
  await refreshBill(tx, ctx, id);
  if (!options.auto)
    await notify(
      tx,
      ctx,
      head.createdBy,
      'bill.approved',
      { number: head.number, vendor: head.vendorName, by: ctx.userName },
      billUrl(head),
    );
  await notePulseLedgerChange(tx, ctx, id);
  return { entryNumber: posted.number };
}, 1);

/** Approves a draft bill or vendor credit (posts it on its bill date). */
export const approveBill = scoped(async function approveBill(
  ctx: DomainContext,
  id: string,
): Promise<{ readonly entryNumber: string }> {
  await requireRight(ctx, 'bill:approve');
  try {
    return await db.transaction((tx) => approveInTx(tx, ctx, id));
  } catch (error) {
    throw asDomainError(error);
  }
});

/** Returns a draft to whoever entered it, with a note. */
export const sendBackBill = scoped(async function sendBackBill(
  ctx: DomainContext,
  id: string,
  note: string,
): Promise<void> {
  await requireRight(ctx, 'bill:approve');
  const text = note.trim().slice(0, 1000);
  if (text === '') throw invalid('Say what needs to change, so they can fix it.', { note: 'Needed.' });
  await db.transaction(async (tx) => {
    const head = await lockBill(tx, ctx, id);
    if (head.status !== 'draft') throw conflict(`${label(head)} is already approved. Void it instead.`);
    await assertInQueue(ctx, head);
    await tx.execute(
      sql`update ledger.bills set approval_requested_at = null, sent_back_note = ${text}, sent_back_at = now(), sent_back_by = ${actorUserId(ctx)}::uuid,
                 version = version + 1, updated_at = now()
           where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
    );
    await logActivity(tx, ctx, {
      verb: 'bill.sent_back',
      entityType: 'bill',
      entityId: id,
      after: { note: text },
    });
    await notify(
      tx,
      ctx,
      head.createdBy,
      'bill.sent_back',
      { number: head.number, vendor: head.vendorName, by: ctx.userName },
      billUrl(head),
    );
  });
});

/** Voids a posted bill or vendor credit with nothing paid, credited or applied, in an open month. */
export const voidBill = scoped(async function voidBill(
  ctx: DomainContext,
  id: string,
  reason: string,
): Promise<void> {
  await requireRight(ctx, 'bill:enter');
  const why = reason.trim().slice(0, 500);
  if (why === '') throw invalid('Say why it is void.', { reason: 'Needed.' });
  try {
    await db.transaction(async (tx) => {
      const head = await lockBill(tx, ctx, id);
      if (head.status === 'draft') throw conflict(`${label(head)} is a draft. Delete it instead.`);
      if (head.status === 'void') throw conflict(`${label(head)} is already void.`);
      if (head.paidCents > ZERO || head.creditedCents > ZERO)
        throw conflict(
          `${label(head)} has ${formatCents(head.paidCents + head.creditedCents)} paid or applied. Void those payments or credits first.`,
        );
      await assertMonthOpen(tx, ctx, head.billDate);
      const activityId = await logActivity(tx, ctx, {
        verb: 'bill.voided',
        entityType: 'bill',
        entityId: id,
        before: { status: head.status },
        after: { reason: why },
      });
      if (head.lastEntryId)
        await reverseEntry(tx, ctx, head.lastEntryId, { date: head.billDate, activityId });
      await tx.execute(
        sql`update ledger.bills set status = 'void', voided_at = now(), void_reason = ${why}, pay_on = null, version = version + 1, updated_at = now()
             where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
      );
      await notePulseLedgerChange(tx, ctx, id);
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/** Sets or clears the pay date of an approved bill. */
export const scheduleBill = scoped(async function scheduleBill(
  ctx: DomainContext,
  id: string,
  payOn: string | null,
): Promise<void> {
  await requireRight(ctx, 'bill:pay');
  if (payOn !== null && !isIsoDate(payOn))
    throw invalid('Pick the day you plan to pay it.', { payOn: 'Pick a date.' });
  await db.transaction(async (tx) => {
    const head = await lockBill(tx, ctx, id);
    if (head.kind !== 'bill' || !['approved', 'scheduled'].includes(head.status))
      throw conflict(`${label(head)} is not waiting to be paid.`);
    await tx.execute(
      sql`update ledger.bills set pay_on = ${payOn}::date, status = case when ${payOn}::date is null then 'approved' else 'scheduled' end, version = version + 1, updated_at = now()
           where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
    );
    await logActivity(tx, ctx, {
      verb: payOn ? 'bill.scheduled' : 'bill.unscheduled',
      entityType: 'bill',
      entityId: id,
      before: { payOn: head.payOn },
      after: { payOn },
    });
  });
});

/** Applies part of an approved vendor credit to an open bill of the same vendor. */
export const applyVendorCredit = scoped(async function applyVendorCredit(
  ctx: DomainContext,
  creditId: string,
  billId: string,
  amountCents: Cents,
): Promise<void> {
  await requireRight(ctx, 'bill:pay');
  if (amountCents <= ZERO) throw invalid('Apply an amount above zero.', { amount: 'Above zero.' });
  const today = await orgToday(ctx);
  try {
    await db.transaction(async (tx) => {
      const heads = await lockBills(tx, ctx, [creditId, billId]);
      const credit = heads.get(creditId)!;
      const bill = heads.get(billId)!;
      if (credit.kind !== 'vendor_credit' || credit.status !== 'approved')
        throw conflict('Only an approved vendor credit with money left can be applied.');
      if (bill.kind !== 'bill' || !['approved', 'scheduled'].includes(bill.status))
        throw conflict(`${label(bill)} is not open.`);
      if (credit.vendorId !== bill.vendorId)
        throw invalid('A vendor credit is applied to a bill from the same vendor.');
      if (amountCents > credit.balanceCents)
        throw invalid(`Only ${formatCents(credit.balanceCents)} of ${label(credit)} is left.`, {
          amount: 'Too much.',
        });
      if (amountCents > bill.balanceCents)
        throw invalid(`${label(bill)} has ${formatCents(bill.balanceCents)} left to pay.`, {
          amount: 'Too much.',
        });
      const appliedOn = [today, credit.billDate, bill.billDate].sort()[2]!;
      const applied = await tx.execute<{ id: string }>(
        sql`insert into ledger.bill_payment_applications (org_id, vendor_credit_id, bill_id, amount_cents, applied_on, created_by)
            values (${ctx.orgId}::uuid, ${creditId}::uuid, ${billId}::uuid, ${amountCents.toString()}::bigint, ${appliedOn}::date, ${actorUserId(ctx)}::uuid)
            returning id`,
      );
      // No entry posts (both sides are bills to pay); QuickBooks needs a zero amount BillPayment linking them.
      await enqueueSync(tx, ctx, 'vendor_credit_application', applied.rows[0]!.id, appliedOn);
      await refreshBill(tx, ctx, billId);
      await refreshBill(tx, ctx, creditId);
      await logActivity(tx, ctx, {
        verb: 'vendor_credit.applied',
        entityType: 'bill',
        entityId: creditId,
        after: { billId, billNumber: bill.number, amountCents: amountCents.toString(), appliedOn },
      });
      await logActivity(tx, ctx, {
        verb: 'bill.credited',
        entityType: 'bill',
        entityId: billId,
        after: { creditId, creditNumber: credit.number, amountCents: amountCents.toString(), appliedOn },
      });
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/** Removes a vendor credit from a bill (a mistake): the bill is owed again and the credit is back. */
export const removeVendorCreditApplication = scoped(async function removeVendorCreditApplication(
  ctx: DomainContext,
  applicationId: string,
): Promise<void> {
  await requireRight(ctx, 'bill:pay');
  if (!isUuid(applicationId)) throw notFound('That credit');
  await db.transaction(async (tx) => {
    const found = await tx.execute<{
      vendor_credit_id: string | null;
      bill_id: string;
      amount: string;
      removed: boolean;
      applied_on: string;
    }>(
      sql`select vendor_credit_id, bill_id, amount_cents::text as amount, removed_at is not null as removed, applied_on::text from ledger.bill_payment_applications where org_id = ${ctx.orgId}::uuid and id = ${applicationId}::uuid for update`,
    );
    const row = found.rows[0];
    if (!row || !row.vendor_credit_id) throw notFound('That credit');
    if (row.removed) throw conflict('That credit is already removed.');
    await lockBills(tx, ctx, [row.vendor_credit_id, row.bill_id]);
    await tx.execute(
      sql`update ledger.bill_payment_applications set removed_at = now(), removed_by = ${actorUserId(ctx)}::uuid, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${applicationId}::uuid`,
    );
    await refreshBill(tx, ctx, row.bill_id);
    await refreshBill(tx, ctx, row.vendor_credit_id);
    await enqueueSync(tx, ctx, 'vendor_credit_application', applicationId, row.applied_on);
    await logActivity(tx, ctx, {
      verb: 'vendor_credit.removed',
      entityType: 'bill',
      entityId: row.vendor_credit_id,
      after: { billId: row.bill_id, amountCents: row.amount },
    });
  });
});

/** The approver of a draft, changed before it is approved. */
export const setBillApprover = scoped(async function setBillApprover(
  ctx: DomainContext,
  id: string,
  approverId: string,
): Promise<void> {
  await requireRight(ctx, 'bill:enter');
  try {
    await db.transaction((tx) => requestApprovalInTx(tx, ctx, id, approverId));
  } catch (error) {
    throw asDomainError(error);
  }
});
