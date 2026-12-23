/**
 * Expenses, entered and sent for approval (docs/ledger/SPEC.md 4.8, 5.5). An expense is money already
 * spent: on a company card (or straight from the bank), or by a person the company pays back (a
 * reimbursement). It gets its number when it is entered (EXP-1001), so everyone can name it while it
 * waits. A draft posts nothing and counts for nothing.
 *
 *   one or more lines (category account, amount, client or Pulse job tag, note) that add up to the
 *   amount on the receipt; at least one receipt is needed to submit, unless the amount is under
 *   `settings.receipt_required_above_cents` (default $25.00);
 *   only the person it belongs to (`submitted_by`) changes it, while it is a draft or sent back;
 *   submitting sends it to an approver (someone with `expense:approve`); nobody approves their own
 *   when two or more people can approve expenses and `settings.separate_approval` is on.
 *
 * Approval, rejection and void are in expense-approval.ts; paying people back in reimbursements.ts.
 */
import 'server-only';
import { cutText } from '@kitstak/contracts/cut-text';
import { notifyPeople } from './notifications';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, DomainError, invalid } from '@/server/errors';
import { expenseApproveRefusal, receiptNeeded, receiptRuleWords } from '@/lib/calc/expenses';
import { isIsoDate } from '@/lib/dates';
import { mileageCents, mileageWords, parseMiles } from '@/lib/calc/mileage';
import type { ExpenseKind } from '@/lib/ledger-enums';
import { formatCents, inCentsBounds, ZERO, type Cents } from '@/lib/money';
import { ledgerAccessFor, requireRight } from './access';
import { logActivity } from './activity';
import { expenseApproverCount, expenseSettings, lockExpense, type ExpenseHead } from './expense-core';
import { orgToday } from './invoices';
import { nextNumber } from './numbering';
import { asDomainError } from './posting';
import { pulseJobLabels, pulseJobsAvailable } from './pulse-jobs';
import { actorUserId, assertSingleLines, isUuid, textOrNull, type DomainContext } from './_shared';

export const MAX_EXPENSE_LINES = 50;

export interface ExpenseLineInput {
  readonly accountId: string;
  readonly amountCents: Cents;
  /** A client tag: the line counts as cost for that client (Pulse, 9.4). */
  readonly customerId?: string | null;
  readonly pulseJobId?: string | null;
  readonly memo?: string | null;
}

export interface ExpenseInput {
  readonly kind: ExpenseKind;
  readonly spentOn: string;
  readonly merchant: string | null;
  /** The card or bank account for a card expense; null for a reimbursement. */
  readonly paidFromAccountId: string | null;
  /** The amount on the receipt. The lines must add up to it. */
  readonly amountCents: Cents;
  readonly memo: string | null;
  readonly lines: readonly ExpenseLineInput[];
  /** Receipts uploaded on the new expense screen before it existed (theirs, not linked yet). */
  readonly attachmentIds?: readonly string[];
  /** Miles driven for work: the amount is the miles times the shop's rate, on the mileage account. No receipt needed. */
  readonly mileage?: MileageInput | null;
}

export interface MileageInput {
  /** Typed miles, like "42.5". */
  readonly miles: string;
  readonly tripFrom: string | null;
  readonly tripTo: string | null;
}

interface PreparedMileage {
  readonly miles: string;
  readonly rate: string;
  readonly tripFrom: string | null;
  readonly tripTo: string | null;
}

export interface ExpenseSaveOptions {
  /** Send for approval right after saving, to this person. */
  readonly submit?: { readonly approverId: string | null } | null;
  readonly isSample?: boolean;
  readonly source?: 'manual' | 'csv' | 'sample';
  /** The row key of an import (`expenses.csv` expense_ref) and its batch. */
  readonly sourceRef?: string | null;
  readonly importBatchId?: string | null;
}

export interface SavedExpense {
  readonly id: string;
  readonly number: string;
  readonly status: string;
}

interface PreparedLine {
  readonly accountId: string;
  readonly amountCents: Cents;
  readonly customerId: string | null;
  readonly pulseJobId: string | null;
  readonly memo: string | null;
}

interface Prepared {
  readonly kind: ExpenseKind;
  readonly spentOn: string;
  readonly merchant: string | null;
  readonly paidFromAccountId: string | null;
  readonly amountCents: Cents;
  readonly memo: string | null;
  readonly lines: readonly PreparedLine[];
  readonly mileage: PreparedMileage | null;
}

const LINE_SUBTYPES_REFUSED = [
  'bank',
  'card',
  'undeposited',
  'receivable',
  'payable',
  'unbilled',
  'sales_tax',
];

const uuidList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/** The shop's rate per mile and the account mileage goes to (the travel account, 6700, unless Settings picks another). */
export const mileageSettings = scoped(async function mileageSettings(
  executor: Transaction | typeof db,
  ctx: DomainContext,
): Promise<{ readonly rate: string; readonly accountId: string | null }> {
  const found = await executor.execute<{ rate: string | null; account_id: string | null }>(
    sql`select s.mileage_rate::text as rate,
               coalesce(s.mileage_account_id, (select a.id from ledger.accounts a where a.org_id = ${ctx.orgId}::uuid and a.number = '6700' and a.archived_at is null)) as account_id
          from ledger.settings s where s.org_id = ${ctx.orgId}::uuid`,
  );
  return { rate: found.rows[0]?.rate ?? '0.7000', accountId: found.rows[0]?.account_id ?? null };
}, 1);

/** A mileage expense: one line, miles times the rate, on the mileage account. The client tag of the first typed line stays. */
async function prepareMileage(
  tx: Transaction,
  ctx: DomainContext,
  input: ExpenseInput,
  mileage: MileageInput,
  today: string,
): Promise<Prepared> {
  if (!isIsoDate(input.spentOn)) throw invalid('Pick the day you drove.', { spentOn: 'Pick a date.' });
  if (input.spentOn > today)
    throw invalid('That day is still to come. Pick the day you drove.', { spentOn: 'Not in the future.' });
  const miles = parseMiles(mileage.miles);
  if (!miles)
    throw invalid('Type the miles you drove, like 42.5. One trip is 10,000 miles at most.', {
      miles: 'Type the miles.',
    });
  assertSingleLines({ tripFrom: mileage.tripFrom, tripTo: mileage.tripTo });
  const settings = await mileageSettings(tx, ctx);
  if (!settings.accountId)
    throw invalid('Pick the account for mileage in Settings first.', { miles: 'No mileage account yet.' });
  const amountCents = mileageCents(miles, settings.rate);
  const first = input.lines[0];
  const tripFrom = textOrNull(mileage.tripFrom)?.slice(0, 200) ?? null;
  const tripTo = textOrNull(mileage.tripTo)?.slice(0, 200) ?? null;
  return {
    kind: 'reimbursement',
    spentOn: input.spentOn,
    merchant: 'Mileage',
    paidFromAccountId: null,
    amountCents,
    memo: textOrNull(input.memo)?.slice(0, 2000) ?? null,
    lines: [
      {
        accountId: settings.accountId,
        amountCents,
        customerId: first?.customerId && isUuid(first.customerId) ? first.customerId : null,
        pulseJobId: null,
        memo: mileageWords(miles, settings.rate),
      },
    ],
    mileage: { miles, rate: settings.rate, tripFrom, tripTo },
  };
}

/**
 * `keptJobIds`: the Pulse jobs the expense is already tagged with. They stay while Pulse is view only;
 * a new or changed job tag writes through Pulse (Pulse counts it as job cost), so it needs Pulse at
 * full access (CR-4).
 */
async function prepare(
  tx: Transaction,
  ctx: DomainContext,
  input: ExpenseInput,
  today: string,
  keptJobIds: ReadonlySet<string> = new Set(),
): Promise<Prepared> {
  if (input.mileage) return prepareMileage(tx, ctx, input, input.mileage, today);
  const kind: ExpenseKind = input.kind === 'card' ? 'card' : 'reimbursement';
  if (!isIsoDate(input.spentOn)) throw invalid('Pick the day you spent it.', { spentOn: 'Pick a date.' });
  if (input.spentOn > today)
    throw invalid('That day is still to come. Pick the day on the receipt.', {
      spentOn: 'Not in the future.',
    });
  assertSingleLines({ merchant: input.merchant });
  if (input.lines.length === 0)
    throw invalid('Pick a category for what you bought.', { lines: 'Add a category.' });
  if (input.lines.length > MAX_EXPENSE_LINES)
    throw invalid(`An expense has ${MAX_EXPENSE_LINES} lines at most.`);
  if (input.amountCents < ZERO || !inCentsBounds(input.amountCents))
    throw invalid('Type the amount on the receipt, like 86.40.', { amount: 'Type an amount.' });

  let paidFrom: string | null = null;
  if (kind === 'card') {
    if (!input.paidFromAccountId || !isUuid(input.paidFromAccountId))
      throw invalid('Pick the company card or bank account you paid with.', {
        paidFromAccountId: 'Pick a card.',
      });
    const found = await tx.execute<{ subtype: string; archived: boolean }>(
      sql`select subtype, archived_at is not null as archived from ledger.accounts where org_id = ${ctx.orgId}::uuid and id = ${input.paidFromAccountId}::uuid`,
    );
    const row = found.rows[0];
    if (!row || row.archived || !['card', 'bank'].includes(row.subtype))
      throw invalid('Pick a company card or bank account.', { paidFromAccountId: 'Pick a card.' });
    paidFrom = input.paidFromAccountId;
  }

  const accountIds = [...new Set(input.lines.map((line) => line.accountId))];
  if (accountIds.some((id) => !isUuid(id)))
    throw invalid('Pick a category for every line.', { lines: 'Pick a category.' });
  const accountRows = await tx.execute<{ id: string; subtype: string; type: string; archived: boolean }>(
    sql`select id, subtype, type, archived_at is not null as archived from ledger.accounts where org_id = ${ctx.orgId}::uuid and id in (${uuidList(accountIds)})`,
  );
  const accounts = new Map(accountRows.rows.map((row) => [row.id, row]));
  const customerIds = [
    ...new Set(input.lines.map((line) => line.customerId).filter((id): id is string => Boolean(id))),
  ];
  if (customerIds.some((id) => !isUuid(id)))
    throw invalid('Pick the client again.', { lines: 'Pick the client again.' });
  const customers = customerIds.length
    ? new Set(
        (
          await tx.execute<{ id: string }>(
            sql`select id from core.customers where org_id = ${ctx.orgId}::uuid and deleted_at is null and id in (${uuidList(customerIds)})`,
          )
        ).rows.map((row) => row.id),
      )
    : new Set<string>();
  const jobIds = [
    ...new Set(
      input.lines.map((line) => line.pulseJobId?.toLowerCase()).filter((id): id is string => Boolean(id)),
    ),
  ];
  if (jobIds.some((id) => !isUuid(id)))
    throw invalid('Pick the job again.', { lines: 'Pick the job again.' });
  const jobs = jobIds.length ? await pulseJobLabels(ctx, jobIds) : new Map<string, string>();
  const newJob = jobIds.some((id) => !keptJobIds.has(id));
  const canTagNew = !newJob || (await pulseJobsAvailable(ctx));

  const lines = input.lines.map((line, index): PreparedLine => {
    const field = `lines.${index}`;
    const account = accounts.get(line.accountId);
    if (!account || account.archived)
      throw invalid('Pick a category for this line.', { [`${field}.accountId`]: 'Pick a category.' });
    if (
      LINE_SUBTYPES_REFUSED.includes(account.subtype) ||
      account.type === 'revenue' ||
      account.type === 'equity'
    )
      throw invalid('An expense goes to a cost, like supplies, travel or fuel. Pick another category.', {
        [`${field}.accountId`]: 'Pick a cost category.',
      });
    if (line.amountCents < ZERO || !inCentsBounds(line.amountCents))
      throw invalid('Type an amount for this line.', { [`${field}.amount`]: 'Type an amount.' });
    if (line.customerId && !customers.has(line.customerId))
      throw invalid('That client is not in this workspace.', {
        [`${field}.customerId`]: 'Pick the client again.',
      });
    // Ids come back from Postgres in lower case, so compare in lower case (a uuid is the same either way).
    const jobId = line.pulseJobId ? line.pulseJobId.toLowerCase() : null;
    if (jobId && !jobs.has(jobId))
      throw invalid('That job is not in Pulse for this workspace. Pick the client instead.', {
        [`${field}.pulseJobId`]: 'Pick the job again.',
      });
    if (jobId && !canTagNew && !keptJobIds.has(jobId))
      throw invalid(
        'KitStak Pulse is view only for this workspace, so a new job cannot be tagged. Keep the job it had, or pick the client instead.',
        { [`${field}.pulseJobId`]: 'Pick the client instead.' },
      );
    return {
      accountId: line.accountId,
      amountCents: line.amountCents,
      customerId: line.customerId ?? null,
      pulseJobId: jobId,
      memo: textOrNull(line.memo)?.slice(0, 500) ?? null,
    };
  });
  const sum = lines.reduce((total, line) => total + line.amountCents, ZERO);
  if (sum !== input.amountCents) {
    throw invalid(
      `The lines add up to ${formatCents(sum)}, but the receipt says ${formatCents(input.amountCents)}. Make them match.`,
      { lines: `Off by ${formatCents(input.amountCents - sum)}.` },
    );
  }
  return {
    kind,
    spentOn: input.spentOn,
    merchant: cutText(textOrNull(input.merchant), 120),
    paidFromAccountId: paidFrom,
    amountCents: input.amountCents,
    memo: textOrNull(input.memo)?.slice(0, 2000) ?? null,
    lines,
    mileage: null,
  };
}

async function writeLines(
  tx: Transaction,
  ctx: DomainContext,
  expenseId: string,
  doc: Prepared,
): Promise<void> {
  await tx.execute(
    sql`delete from ledger.expense_lines where org_id = ${ctx.orgId}::uuid and expense_id = ${expenseId}::uuid`,
  );
  for (const [position, line] of doc.lines.entries()) {
    await tx.execute(
      sql`insert into ledger.expense_lines (org_id, expense_id, position, account_id, amount_cents, customer_id, pulse_job_id, memo)
          values (${ctx.orgId}::uuid, ${expenseId}::uuid, ${position}, ${line.accountId}::uuid, ${line.amountCents.toString()}::bigint, ${line.customerId}::uuid, ${line.pulseJobId}::uuid, ${line.memo})`,
    );
  }
}

/** Links receipts uploaded on the new expense screen: only the uploader's, only unlinked ones. */
async function linkAttachments(
  tx: Transaction,
  ctx: DomainContext,
  expenseId: string,
  ids: readonly string[],
): Promise<void> {
  const wanted = ids.filter(isUuid);
  const by = actorUserId(ctx);
  if (wanted.length === 0 || !by) return;
  await tx.execute(
    sql`update ledger.attachments set entity_id = ${expenseId}::uuid, updated_at = now()
         where org_id = ${ctx.orgId}::uuid and entity_type = 'expense' and entity_id is null and uploaded_by = ${by}::uuid and id in (${uuidList(wanted)})`,
  );
}

const snapshot = (doc: Prepared) => ({
  kind: doc.kind,
  spentOn: doc.spentOn,
  merchant: doc.merchant,
  amountCents: doc.amountCents.toString(),
  lines: doc.lines.map((line) => ({ amountCents: line.amountCents.toString() })),
  ...(doc.mileage
    ? {
        miles: doc.mileage.miles,
        mileRate: doc.mileage.rate,
        tripFrom: doc.mileage.tripFrom,
        tripTo: doc.mileage.tripTo,
      }
    : {}),
});

/** The approver to use when none is picked: the last one this person sent to, if they can still approve. */
async function lastApprover(tx: Transaction, ctx: DomainContext): Promise<string | null> {
  const me = actorUserId(ctx);
  if (!me) return null;
  const found = await tx.execute<{ approver_id: string }>(
    sql`select approver_id from ledger.expenses where org_id = ${ctx.orgId}::uuid and submitted_by = ${me}::uuid and approver_id is not null and approver_id <> ${me}::uuid
         order by submitted_at desc nulls last limit 1`,
  );
  return found.rows[0]?.approver_id ?? null;
}

/**
 * Sends a draft or sent back expense to an approver, inside the caller's transaction: the receipt rule,
 * the card rule, the approver's right and the separate approval rule.
 */
export const submitInTx = scoped(async function submitInTx(
  tx: Transaction,
  ctx: DomainContext,
  id: string,
  approverId: string | null,
): Promise<void> {
  const head = await lockExpense(tx, ctx, id);
  assertMine(ctx, head);
  if (head.status !== 'draft' && head.status !== 'rejected')
    throw conflict(`${label(head)} is already sent.`);
  if (head.amountCents <= ZERO)
    throw invalid('An expense needs an amount above zero before it goes for approval.', {
      amount: 'Above zero.',
    });
  if (head.kind === 'card' && !head.paidFromAccountId)
    throw invalid('Pick the company card you paid with.', { paidFromAccountId: 'Pick a card.' });
  const settings = await expenseSettings(tx, ctx);
  const driven = await tx.execute<{ miles: string | null }>(
    sql`select miles::text as miles from ledger.expenses where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
  );
  const isMileage = Boolean(driven.rows[0]?.miles);
  if (!isMileage && receiptNeeded(head.amountCents, settings.receiptLimitCents)) {
    const files = await tx.execute<{ n: number }>(
      sql`select count(*)::int as n from ledger.attachments where org_id = ${ctx.orgId}::uuid and entity_type = 'expense' and entity_id = ${id}::uuid`,
    );
    if ((files.rows[0]?.n ?? 0) === 0) {
      throw invalid(
        `${receiptRuleWords(settings.receiptLimitCents, formatCents)} Take a photo of it, then send it.`,
        { receipt: 'Add a photo of the receipt.' },
      );
    }
  }
  const wanted = approverId ?? head.approverId ?? (await lastApprover(tx, ctx));
  if (!wanted || !isUuid(wanted))
    throw invalid('Pick who approves this expense.', { approverId: 'Pick an approver.' });
  const member = await tx.execute<{ name: string }>(
    sql`select u.name from core.member m join core."user" u on u.id = m.user_id where m.organization_id = ${ctx.orgId}::uuid and m.user_id = ${wanted}::uuid`,
  );
  const name = member.rows[0]?.name;
  if (!name) throw invalid('That person is not in this workspace.', { approverId: 'Pick an approver.' });
  const access = await ledgerAccessFor({ ...ctx, userId: wanted });
  if (!access.rights.includes('expense:approve'))
    throw invalid(`${name} cannot approve expenses. Pick someone else.`, {
      approverId: 'Cannot approve expenses.',
    });
  const refusal = expenseApproveRefusal(
    {
      separateApproval: settings.separateApproval,
      approverCount: await expenseApproverCount(ctx),
      submittedBy: head.submittedBy,
    },
    wanted,
  );
  if (refusal)
    throw invalid('Nobody approves their own expense here. Pick someone else.', {
      approverId: 'Pick someone else.',
    });
  await tx.execute(
    sql`update ledger.expenses set status = 'submitted', approver_id = ${wanted}::uuid, submitted_at = now(), rejected_note = null, rejected_at = null, rejected_by = null,
               updated_by = ${actorUserId(ctx)}::uuid, version = version + 1, updated_at = now()
         where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
  );
  await logActivity(tx, ctx, {
    verb: 'expense.submitted',
    entityType: 'expense',
    entityId: id,
    after: { approverId: wanted, approver: name, amountCents: head.amountCents.toString() },
  });
  if (wanted !== actorUserId(ctx)) {
    await notifyPeople(
      tx,
      ctx.orgId,
      [wanted],
      'expense.approval_requested',
      {
        number: head.number,
        by: ctx.userName,
        merchant: head.merchant,
        amountCents: head.amountCents.toString(),
      },
      `/expenses/${encodeURIComponent(head.number ?? id)}`,
    );
  }
}, 1);

const label = (head: Pick<ExpenseHead, 'number'>): string => head.number ?? 'This expense';

/** Only the person an expense belongs to changes it. Anyone else gets "not found", like a page they cannot see. */
function assertMine(ctx: DomainContext, head: ExpenseHead): void {
  if (!head.submittedBy || head.submittedBy !== actorUserId(ctx))
    throw new DomainError('NOT_FOUND', "That expense doesn't exist or you no longer have access to it.");
}

/** Enters an expense (a draft, or sent for approval when `submit` is given). */
export const createExpense = scoped(async function createExpense(
  ctx: DomainContext,
  input: ExpenseInput,
  options: ExpenseSaveOptions = {},
): Promise<SavedExpense> {
  await requireRight(ctx, 'expense:submit');
  try {
    return await db.transaction((tx) => createExpenseInTx(tx, ctx, input, options));
  } catch (error) {
    throw asDomainError(error);
  }
});

/** The entry inside the caller's transaction (an import brings many expenses in one). Rights are the caller's job. */
export const createExpenseInTx = scoped(async function createExpenseInTx(
  tx: Transaction,
  ctx: DomainContext,
  input: ExpenseInput,
  options: ExpenseSaveOptions = {},
): Promise<SavedExpense> {
  const by = actorUserId(ctx);
  if (!by) throw invalid('An expense belongs to a person. Sign in to add one.');
  const now = await orgToday(ctx);
  const doc = await prepare(tx, ctx, input, now);
  const number = await nextNumber(tx, ctx, 'expense');
  const source = options.source ?? (options.isSample ? 'sample' : 'manual');
  const result = await tx.execute<{ id: string }>(
    sql`insert into ledger.expenses (org_id, number, kind, spent_on, submitted_by, paid_from_account_id, merchant, amount_cents, status, memo, source, source_ref, import_batch_id, is_sample, created_by, updated_by,
                                     miles, mile_rate, trip_from, trip_to)
        values (${ctx.orgId}::uuid, ${number}, ${doc.kind}, ${doc.spentOn}::date, ${by}::uuid, ${doc.paidFromAccountId}::uuid, ${doc.merchant}, ${doc.amountCents.toString()}::bigint,
                'draft', ${doc.memo}, ${source}, ${options.sourceRef ?? null}, ${options.importBatchId ?? null}::uuid, ${options.isSample ?? false}, ${by}::uuid, ${by}::uuid,
                ${doc.mileage?.miles ?? null}::numeric, ${doc.mileage?.rate ?? null}::numeric, ${doc.mileage?.tripFrom ?? null}, ${doc.mileage?.tripTo ?? null})
        returning id`,
  );
  const id = result.rows[0]!.id;
  await writeLines(tx, ctx, id, doc);
  await linkAttachments(tx, ctx, id, input.attachmentIds ?? []);
  await logActivity(tx, ctx, {
    verb: 'expense.created',
    entityType: 'expense',
    entityId: id,
    after: { number, ...snapshot(doc) },
  });
  if (options.submit) await submitInTx(tx, ctx, id, options.submit.approverId);
  return { id, number, status: options.submit ? 'submitted' : 'draft' };
}, 1);

/** Saves a draft or sent back expense. `version` is the version the person saw. */
export const updateExpense = scoped(async function updateExpense(
  ctx: DomainContext,
  id: string,
  input: ExpenseInput,
  version: number,
  options: ExpenseSaveOptions = {},
): Promise<SavedExpense> {
  await requireRight(ctx, 'expense:submit');
  const now = await orgToday(ctx);
  try {
    return await db.transaction(async (tx) => {
      const head = await lockExpense(tx, ctx, id);
      assertMine(ctx, head);
      if (head.status !== 'draft' && head.status !== 'rejected') {
        throw conflict(
          head.status === 'submitted'
            ? `${label(head)} is waiting for approval. Take it back first to change it.`
            : `${label(head)} is ${head.status === 'void' ? 'void' : 'approved'}, so it cannot be changed.`,
        );
      }
      if (head.version !== version)
        throw conflict('This expense changed since you opened it. Here is the new one.');
      const kept = await tx.execute<{ id: string }>(
        sql`select distinct pulse_job_id::text as id from ledger.expense_lines
             where org_id = ${ctx.orgId}::uuid and expense_id = ${id}::uuid and pulse_job_id is not null`,
      );
      const doc = await prepare(tx, ctx, input, now, new Set(kept.rows.map((row) => row.id)));
      await tx.execute(
        sql`update ledger.expenses set kind = ${doc.kind}, spent_on = ${doc.spentOn}::date, paid_from_account_id = ${doc.paidFromAccountId}::uuid, merchant = ${doc.merchant},
                   amount_cents = ${doc.amountCents.toString()}::bigint, memo = ${doc.memo},
                   miles = ${doc.mileage?.miles ?? null}::numeric, mile_rate = ${doc.mileage?.rate ?? null}::numeric, trip_from = ${doc.mileage?.tripFrom ?? null}, trip_to = ${doc.mileage?.tripTo ?? null}, updated_by = ${actorUserId(ctx)}::uuid, version = version + 1, updated_at = now()
             where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
      );
      await writeLines(tx, ctx, id, doc);
      await linkAttachments(tx, ctx, id, input.attachmentIds ?? []);
      await logActivity(tx, ctx, {
        verb: 'expense.edited',
        entityType: 'expense',
        entityId: id,
        before: { amountCents: head.amountCents.toString(), merchant: head.merchant },
        after: snapshot(doc),
      });
      if (options.submit) await submitInTx(tx, ctx, id, options.submit.approverId);
      return { id, number: head.number ?? '', status: options.submit ? 'submitted' : head.status };
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/** Sends a saved draft or sent back expense for approval. */
export const submitExpense = scoped(async function submitExpense(
  ctx: DomainContext,
  id: string,
  approverId: string | null,
): Promise<void> {
  await requireRight(ctx, 'expense:submit');
  try {
    await db.transaction((tx) => submitInTx(tx, ctx, id, approverId));
  } catch (error) {
    throw asDomainError(error);
  }
});

/** Takes an expense back from its approver before they act on it, to change it. */
export const withdrawExpense = scoped(async function withdrawExpense(
  ctx: DomainContext,
  id: string,
): Promise<void> {
  await requireRight(ctx, 'expense:submit');
  await db.transaction(async (tx) => {
    const head = await lockExpense(tx, ctx, id);
    assertMine(ctx, head);
    if (head.status !== 'submitted') throw conflict(`${label(head)} is not waiting for approval.`);
    await tx.execute(
      sql`update ledger.expenses set status = 'draft', submitted_at = null, version = version + 1, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
    );
    await logActivity(tx, ctx, { verb: 'expense.withdrawn', entityType: 'expense', entityId: id });
  });
});

/** Deletes a draft or sent back expense (softly: the history stays). Nothing was ever posted for it. */
export const deleteExpenseDraft = scoped(async function deleteExpenseDraft(
  ctx: DomainContext,
  id: string,
): Promise<void> {
  await requireRight(ctx, 'expense:submit');
  await db.transaction(async (tx) => {
    const head = await lockExpense(tx, ctx, id);
    assertMine(ctx, head);
    if (head.status !== 'draft' && head.status !== 'rejected')
      throw conflict(`${label(head)} is already sent. Take it back first, or ask for it to be voided.`);
    await tx.execute(
      sql`update ledger.expenses set deleted_at = now(), version = version + 1, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
    );
    await logActivity(tx, ctx, {
      verb: 'expense.deleted',
      entityType: 'expense',
      entityId: id,
      before: { number: head.number, amountCents: head.amountCents.toString() },
    });
  });
});
