/**
 * Recurring bills (docs/integration/OVERHEAD.md 4, docs/ledger/SPEC.md 4.7.4). A template holds a
 * vendor, a cadence (the same rule as recurring invoices, `lib/calc/recurring.ts`), the next run date,
 * an optional end date, terms, a memo and its lines (description, account, amount). On each due run
 * date (today in the org time zone) the cron tick makes a DRAFT bill through `createBillInTx` with
 * `draftOnly: true`: numbered BILL- like any bill entered, never approved on entry, never posted,
 * never emailed. A person checks it and approves it like any other bill.
 *
 * Every draft has `source = 'recurring'` and `source_ref = rbill:<templateId>:<runDate>`, so a retry
 * or a second tick never makes two (a run already made, even one deleted since, is skipped). A run
 * that would land in a closed month is skipped and counted, never an error. Each template runs in
 * its own transaction with the template row locked, so one bad template never stops the others.
 *
 * A run for a month in which Pulse's own repeating costs already counted a cost of the same company
 * category (made while Ledger was view only, F-130) is still made, so the books stay whole, but its
 * draft carries `checks.pulseRepeat` and the bill page says so: a person decides which one counts
 * before approving it, and nothing is counted twice without a warning.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { COMPANY_COST_CATEGORIES } from '@kitstak/ledger-bridge';
import { db, type Transaction } from '@/server/db';
import { recurringBillLines, recurringBills } from '@/server/db/schema';
import { scoped } from '@/server/db/scope';
import { conflict, invalid, notFound } from '@/server/errors';
import {
  cadenceProblem,
  dueRuns,
  firstRunOnOrAfter,
  type Cadence,
  type CadenceRule,
} from '@/lib/calc/recurring';
import { addMonths } from '@/lib/calc/close';
import { monthlyCents, pulseRepeatFlag } from '@/lib/calc/overhead';
import { addDays, isIsoDate, monthOf } from '@/lib/dates';
import { inCentsBounds, ZERO, type Cents } from '@/lib/money';
import { requireRight } from './access';
import { logActivity } from './activity';
import { createBillInTx, MAX_BILL_LINES } from './bills';
import { orgToday } from './invoices';
import { asDomainError } from './posting';
import { pulseRepeatMonths } from './pulse-jobs';
import { actorUserId, assertSingleLines, isUuid, textOrNull, type DomainContext } from './_shared';

/** A first run may catch up one quarter, like recurring invoices. */
const MAX_BACKDATE_DAYS = 92;

/** Account kinds a bill line never goes to (the same refusal as `bills.ts`). */
const LINE_ACCOUNT_SUBTYPES_REFUSED = ['bank', 'card', 'undeposited', 'receivable', 'payable'];

export interface RecurringBillLineInput {
  readonly description: string;
  readonly accountId: string;
  readonly amountCents: Cents;
}

export interface RecurringBillInput extends CadenceRule {
  readonly vendorId: string;
  readonly name: string;
  /** The first run on or after this date. */
  readonly startDate: string;
  readonly endDate: string | null;
  readonly termsId: string | null;
  readonly memo: string | null;
  readonly lines: readonly RecurringBillLineInput[];
}

export interface RecurringBillRow extends CadenceRule {
  readonly id: string;
  readonly name: string;
  readonly vendorId: string;
  readonly vendorName: string;
  readonly nextRunDate: string;
  readonly endDate: string | null;
  /** True when the end date has passed: nothing more runs. */
  readonly ended: boolean;
  readonly termsId: string | null;
  readonly memo: string | null;
  readonly active: boolean;
  /** Each run. */
  readonly totalCents: string;
  /** What a run comes to in a month (weekly 52 twelfths, quarterly a third). */
  readonly monthlyCents: string;
  readonly billsMade: number;
  readonly version: number;
}

type RecurringBillDbRow = {
  id: string;
  name: string;
  vendor_id: string;
  vendor_name: string;
  cadence: Cadence;
  weekday: number | null;
  day_of_month: number | null;
  last_day: boolean;
  month_of_quarter: number | null;
  next_run_date: string;
  end_date: string | null;
  terms_id: string | null;
  memo: string | null;
  active: boolean;
  total: string;
  made: number;
  version: number;
};

/** The `source_ref` of one run's draft. */
export const runRef = (templateId: string, runDate: string): string => `rbill:${templateId}:${runDate}`;

const SELECT = sql`select r.id, r.name, r.vendor_id, v.name as vendor_name, r.cadence, r.weekday, r.day_of_month, r.last_day, r.month_of_quarter,
       r.next_run_date::text, r.end_date::text, r.terms_id, r.memo, r.active, r.version,
       coalesce((select sum(l.amount_cents) from ledger.recurring_bill_lines l where l.org_id = r.org_id and l.recurring_bill_id = r.id), 0)::text as total,
       (select count(*) from ledger.bills b where b.org_id = r.org_id and b.source = 'recurring' and b.source_ref like 'rbill:' || r.id::text || ':%' and b.deleted_at is null)::int as made
  from ledger.recurring_bills r join core.vendors v on v.id = r.vendor_id`;

const toRow = (row: RecurringBillDbRow): RecurringBillRow => ({
  id: row.id,
  name: row.name,
  vendorId: row.vendor_id,
  vendorName: row.vendor_name,
  cadence: row.cadence,
  weekday: row.weekday,
  dayOfMonth: row.day_of_month,
  lastDay: row.last_day,
  monthOfQuarter: row.month_of_quarter,
  nextRunDate: row.next_run_date,
  endDate: row.end_date,
  ended: row.end_date !== null && row.next_run_date > row.end_date,
  termsId: row.terms_id,
  memo: row.memo,
  active: row.active,
  totalCents: row.total,
  monthlyCents: monthlyCents({ cadence: row.cadence }, BigInt(row.total)).toString(),
  billsMade: row.made,
  version: row.version,
});

/** The recurring bills of the workspace, active first, by next run. */
export const listRecurringBills = scoped(async function listRecurringBills(
  ctx: DomainContext,
): Promise<readonly RecurringBillRow[]> {
  await requireRight(ctx, 'ap:read', 'bill:enter');
  const result = await db.execute<RecurringBillDbRow>(
    sql`${SELECT} where r.org_id = ${ctx.orgId}::uuid order by r.active desc, r.next_run_date, lower(r.name)`,
  );
  return result.rows.map(toRow);
});

export interface RecurringBillDetail extends RecurringBillRow {
  readonly lines: readonly {
    readonly description: string;
    readonly accountId: string;
    readonly amountCents: string;
  }[];
  readonly bills: readonly {
    readonly id: string;
    readonly number: string | null;
    readonly status: string;
    readonly billDate: string;
    readonly totalCents: string;
  }[];
}

export const getRecurringBill = scoped(async function getRecurringBill(
  ctx: DomainContext,
  id: string,
): Promise<RecurringBillDetail | null> {
  await requireRight(ctx, 'ap:read', 'bill:enter');
  if (!isUuid(id)) return null;
  const found = await db.execute<RecurringBillDbRow>(
    sql`${SELECT} where r.org_id = ${ctx.orgId}::uuid and r.id = ${id}::uuid`,
  );
  const row = found.rows[0];
  if (!row) return null;
  const [lines, bills] = await Promise.all([
    db.execute<{ description: string; account_id: string; amount: string }>(
      sql`select description, account_id, amount_cents::text as amount from ledger.recurring_bill_lines
           where org_id = ${ctx.orgId}::uuid and recurring_bill_id = ${id}::uuid order by position`,
    ),
    db.execute<{ id: string; number: string | null; status: string; bill_date: string; total: string }>(
      sql`select id, number, status, bill_date::text, total_cents::text as total from ledger.bills
           where org_id = ${ctx.orgId}::uuid and source = 'recurring' and source_ref like ${`rbill:${id}:%`} and deleted_at is null
           order by bill_date desc limit 50`,
    ),
  ]);
  return {
    ...toRow(row),
    lines: lines.rows.map((line) => ({
      description: line.description,
      accountId: line.account_id,
      amountCents: line.amount,
    })),
    bills: bills.rows.map((bill) => ({
      id: bill.id,
      number: bill.number,
      status: bill.status,
      billDate: bill.bill_date,
      totalCents: bill.total,
    })),
  };
});

function cleanRule(input: CadenceRule): CadenceRule {
  const rule: CadenceRule = {
    cadence: input.cadence,
    weekday: input.cadence === 'weekly' ? input.weekday : null,
    dayOfMonth: input.cadence === 'weekly' || input.lastDay ? null : input.dayOfMonth,
    lastDay: input.cadence !== 'weekly' && input.lastDay,
    monthOfQuarter: input.cadence === 'quarterly' ? input.monthOfQuarter : null,
  };
  const problem = cadenceProblem(rule);
  if (problem) throw invalid(problem, { cadence: problem });
  return rule;
}

/** Checks the vendor is here and live, the way a bill entry does. */
async function checkVendor(tx: Transaction, ctx: DomainContext, vendorId: string): Promise<void> {
  if (!isUuid(vendorId)) throw invalid('Pick the vendor who sends the bill.', { vendorId: 'Pick a vendor.' });
  const found = await tx.execute<{ name: string; archived: boolean }>(
    sql`select name, archived_at is not null as archived from core.vendors where org_id = ${ctx.orgId}::uuid and id = ${vendorId}::uuid and deleted_at is null`,
  );
  const vendor = found.rows[0];
  if (!vendor) throw invalid('That vendor is not in this workspace.', { vendorId: 'Pick a vendor.' });
  if (vendor.archived)
    throw invalid(`${vendor.name} is archived. Bring the vendor back first.`, { vendorId: 'Archived.' });
}

/** Checks each line: an account a bill may use (no bank, card, money owed or owing, revenue or equity) and an amount. */
async function checkLines(
  tx: Transaction,
  ctx: DomainContext,
  lines: readonly RecurringBillLineInput[],
): Promise<void> {
  if (lines.length === 0)
    throw invalid('Add at least one line: what the bill is for and how much.', { lines: 'Add a line.' });
  if (lines.length > MAX_BILL_LINES) throw invalid(`A bill has ${MAX_BILL_LINES} lines at most.`);
  const ids = [...new Set(lines.map((line) => line.accountId))];
  if (ids.some((id) => !isUuid(id)))
    throw invalid('Pick an account for every line.', { lines: 'Pick an account for every line.' });
  const found = await tx.execute<{ id: string; type: string; subtype: string; archived: boolean }>(
    sql`select id, type, subtype, archived_at is not null as archived from ledger.accounts
         where org_id = ${ctx.orgId}::uuid and id in (${sql.join(
           ids.map((id) => sql`${id}::uuid`),
           sql`, `,
         )})`,
  );
  const accounts = new Map(found.rows.map((row) => [row.id, row]));
  let total = ZERO;
  lines.forEach((line, index) => {
    const field = `lines.${index}`;
    const account = accounts.get(line.accountId);
    if (!account || account.archived)
      throw invalid('Pick an account for this line.', { [`${field}.accountId`]: 'Pick an account.' });
    if (
      LINE_ACCOUNT_SUBTYPES_REFUSED.includes(account.subtype) ||
      account.type === 'revenue' ||
      account.type === 'equity'
    )
      throw invalid(
        'A bill line goes to an expense, a cost or something you own, like equipment. Pick another account.',
        { [`${field}.accountId`]: 'Pick an expense account.' },
      );
    if (line.amountCents < ZERO || !inCentsBounds(line.amountCents))
      throw invalid('Type an amount for this line, like 2500.00.', {
        [`${field}.amount`]: 'Type an amount.',
      });
    if (line.description.length > 500)
      throw invalid('Keep the line under 500 letters.', { [`${field}.description`]: 'Too long.' });
    total += line.amountCents;
  });
  if (total <= ZERO) throw invalid('A recurring bill needs a total above zero.', { lines: 'Above zero.' });
}

async function writeLines(
  tx: Transaction,
  ctx: DomainContext,
  id: string,
  lines: readonly RecurringBillLineInput[],
): Promise<void> {
  await tx.execute(
    sql`delete from ledger.recurring_bill_lines where org_id = ${ctx.orgId}::uuid and recurring_bill_id = ${id}::uuid`,
  );
  await tx.insert(recurringBillLines).values(
    lines.map((line, position) => ({
      orgId: ctx.orgId,
      recurringBillId: id,
      position,
      description: line.description.trim(),
      accountId: line.accountId,
      amountCents: line.amountCents,
    })),
  );
}

/** Adds or saves a recurring bill. `id` null adds one; `version` is the version the person saw. */
export const saveRecurringBill = scoped(async function saveRecurringBill(
  ctx: DomainContext,
  id: string | null,
  input: RecurringBillInput,
  version: number | null,
): Promise<string> {
  await requireRight(ctx, 'bill:enter');
  assertSingleLines({ name: input.name });
  const name = input.name.trim();
  if (name === '' || name.length > 200)
    throw invalid('Give the recurring bill a name, like Rent.', { name: 'Needed.' });
  if (!isIsoDate(input.startDate)) throw invalid('Pick the first run date.', { startDate: 'Not a date.' });
  if (input.startDate < addDays(await orgToday(ctx), -MAX_BACKDATE_DAYS))
    throw invalid('The first run is too far back. Pick a date in the last 3 months or later.', {
      startDate: 'Too far back.',
    });
  if (input.endDate !== null && (!isIsoDate(input.endDate) || input.endDate < input.startDate))
    throw invalid('The end date is after the first run.', { endDate: 'After the first run.' });
  const rule = cleanRule(input);
  const nextRunDate = firstRunOnOrAfter(rule, input.startDate);
  const memo = textOrNull(input.memo)?.slice(0, 2000) ?? null;
  try {
    return await db.transaction(async (tx) => {
      await checkVendor(tx, ctx, input.vendorId);
      await checkLines(tx, ctx, input.lines);
      if (input.termsId !== null) {
        const terms = isUuid(input.termsId)
          ? await tx.execute(
              sql`select 1 from ledger.terms where org_id = ${ctx.orgId}::uuid and id = ${input.termsId}::uuid`,
            )
          : { rows: [] };
        if (terms.rows.length === 0)
          throw invalid('Those terms are not in this workspace.', { termsId: 'Pick again.' });
      }
      const by = actorUserId(ctx);
      let templateId = id;
      if (templateId === null) {
        const [made] = await tx
          .insert(recurringBills)
          .values({
            orgId: ctx.orgId,
            vendorId: input.vendorId,
            name,
            cadence: rule.cadence,
            weekday: rule.weekday,
            dayOfMonth: rule.dayOfMonth,
            lastDay: rule.lastDay,
            monthOfQuarter: rule.monthOfQuarter,
            nextRunDate,
            endDate: input.endDate,
            termsId: input.termsId,
            memo,
            createdBy: by,
            updatedBy: by,
          })
          .returning({ id: recurringBills.id });
        templateId = made!.id;
      } else {
        if (!isUuid(templateId)) throw notFound('That recurring bill');
        const updated = await tx.execute(
          sql`update ledger.recurring_bills set vendor_id = ${input.vendorId}::uuid, name = ${name}, cadence = ${rule.cadence}, weekday = ${rule.weekday},
                     day_of_month = ${rule.dayOfMonth}, last_day = ${rule.lastDay}, month_of_quarter = ${rule.monthOfQuarter}, next_run_date = ${nextRunDate}::date,
                     end_date = ${input.endDate}::date, terms_id = ${input.termsId}::uuid, memo = ${memo}, updated_by = ${by}::uuid,
                     version = version + 1, updated_at = now()
               where org_id = ${ctx.orgId}::uuid and id = ${templateId}::uuid ${version === null ? sql`` : sql`and version = ${version}`}`,
        );
        if ((updated.rowCount ?? 0) === 0)
          throw conflict('Someone else changed this recurring bill. Here is the new one.');
      }
      await writeLines(tx, ctx, templateId, input.lines);
      await logActivity(tx, ctx, {
        verb: id ? 'recurring_bill.edited' : 'recurring_bill.created',
        entityType: 'recurring_bill',
        entityId: templateId,
        after: {
          name,
          nextRunDate,
          cadence: rule.cadence,
          totalCents: input.lines.reduce((sum, line) => sum + line.amountCents, ZERO).toString(),
        },
      });
      return templateId;
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/** Pauses or resumes a recurring bill. A paused one makes nothing until it is resumed. */
export const setRecurringBillActive = scoped(async function setRecurringBillActive(
  ctx: DomainContext,
  id: string,
  active: boolean,
): Promise<void> {
  await requireRight(ctx, 'bill:enter');
  if (!isUuid(id)) throw notFound('That recurring bill');
  const today = await orgToday(ctx);
  await db.transaction(async (tx) => {
    const found = await tx.execute<{
      cadence: Cadence;
      weekday: number | null;
      day_of_month: number | null;
      last_day: boolean;
      month_of_quarter: number | null;
      next_run_date: string;
    }>(
      sql`select cadence, weekday, day_of_month, last_day, month_of_quarter, next_run_date::text
            from ledger.recurring_bills where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid for update`,
    );
    const row = found.rows[0];
    if (!row) throw notFound('That recurring bill');
    // Resumed after a pause: start again from today, so the paused months never come back as a pile of backdated drafts.
    const rule: CadenceRule = {
      cadence: row.cadence,
      weekday: row.weekday,
      dayOfMonth: row.day_of_month,
      lastDay: row.last_day,
      monthOfQuarter: row.month_of_quarter,
    };
    const nextRunDate =
      active && row.next_run_date < today ? firstRunOnOrAfter(rule, today) : row.next_run_date;
    await tx.execute(
      sql`update ledger.recurring_bills set active = ${active}, next_run_date = ${nextRunDate}::date, updated_by = ${actorUserId(ctx)}::uuid, version = version + 1, updated_at = now()
           where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
    );
    await logActivity(tx, ctx, {
      verb: active ? 'recurring_bill.resumed' : 'recurring_bill.paused',
      entityType: 'recurring_bill',
      entityId: id,
    });
  });
});

export interface RecurringBillRunResult {
  /** Draft bills made. */
  readonly made: number;
  /** Runs made before (a retry or a second tick). */
  readonly alreadyMade: number;
  /** Runs dated in a closed month: skipped, never an error. */
  readonly closedMonth: number;
  /** Templates that could not run (an archived vendor or account). The others still ran. */
  readonly failed: number;
  /** Drafts made for a month Pulse's own repeating costs already counted, flagged for a person (F-130). */
  readonly pulseCounted: number;
  readonly billIds: readonly string[];
}

/** How far back the Pulse read reaches (the bridge reads at most 36 months). */
const PULSE_REPEAT_MONTHS = 36;

type PulseCounted = ReadonlyMap<string, { readonly amountCents: string }>;

/**
 * Makes the draft bills due on or before `today` for every active recurring bill of the workspace,
 * and moves each one's next run date on. No rights check: the cron tick (as Ledger, no person) and
 * `runRecurringBillsNow` call it. Never approves, never posts, never sends email.
 */
export const makeDueRecurringBills = scoped(async function makeDueRecurringBills(
  ctx: DomainContext,
  today: string,
): Promise<RecurringBillRunResult> {
  const due = await db.execute<{ id: string; next_run_date: string }>(
    sql`select id, next_run_date::text from ledger.recurring_bills where org_id = ${ctx.orgId}::uuid and active and next_run_date <= ${today}::date
         and (end_date is null or next_run_date <= end_date) order by next_run_date`,
  );
  let made = 0;
  let alreadyMade = 0;
  let closedMonth = 0;
  let failed = 0;
  let pulseCounted = 0;
  const billIds: string[] = [];
  // What Pulse already counted over the months these runs fall in: read once, before any template locks.
  const first = due.rows[0]?.next_run_date;
  const lastMonth = monthOf(today);
  const earliest = addMonths(lastMonth, -(PULSE_REPEAT_MONTHS - 1));
  const counted = first
    ? await pulseRepeatMonths(ctx, monthOf(first) < earliest ? earliest : monthOf(first), lastMonth)
    : null;
  for (const { id } of due.rows) {
    const run = await runOneTemplate(ctx, id, today, counted).catch((error: unknown) => {
      console.error('[ledger] recurring bill run failed', {
        orgId: ctx.orgId,
        templateId: id,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    });
    if (!run) {
      failed += 1;
      continue;
    }
    made += run.billIds.length;
    alreadyMade += run.alreadyMade;
    closedMonth += run.closedMonth;
    pulseCounted += run.pulseCounted;
    billIds.push(...run.billIds);
  }
  return { made, alreadyMade, closedMonth, failed, pulseCounted, billIds };
});

type TemplateRun = {
  readonly alreadyMade: number;
  readonly closedMonth: number;
  readonly pulseCounted: number;
  readonly billIds: readonly string[];
};

/** One template's due runs, in one transaction with the template locked: its counts only count when it commits. */
async function runOneTemplate(
  ctx: DomainContext,
  id: string,
  today: string,
  counted: PulseCounted | null,
): Promise<TemplateRun> {
  return db.transaction(async (tx) => {
    let alreadyMade = 0;
    let closedMonth = 0;
    let pulseCounted = 0;
    const billIds: string[] = [];
    const found = await tx.execute<{
      name: string;
      vendor_id: string;
      cadence: Cadence;
      weekday: number | null;
      day_of_month: number | null;
      last_day: boolean;
      month_of_quarter: number | null;
      next_run_date: string;
      end_date: string | null;
      terms_id: string | null;
      memo: string | null;
      is_sample: boolean;
    }>(
      sql`select name, vendor_id, cadence, weekday, day_of_month, last_day, month_of_quarter, next_run_date::text, end_date::text, terms_id, memo, is_sample
            from ledger.recurring_bills where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid and active for update`,
    );
    const template = found.rows[0];
    if (!template) return { alreadyMade, closedMonth, pulseCounted, billIds };
    const rule: CadenceRule = {
      cadence: template.cadence,
      weekday: template.weekday,
      dayOfMonth: template.day_of_month,
      lastDay: template.last_day,
      monthOfQuarter: template.month_of_quarter,
    };
    const runs = dueRuns(rule, template.next_run_date, today, template.end_date);
    const lines = await tx.execute<{ description: string; account_id: string; amount: string }>(
      sql`select description, account_id, amount_cents::text as amount from ledger.recurring_bill_lines
           where org_id = ${ctx.orgId}::uuid and recurring_bill_id = ${id}::uuid order by position`,
    );
    // The company categories its lines reach Pulse under (the feed sends a bill line on a company
    // category account as a company cost). A sample template never reaches Pulse.
    const categories =
      counted && counted.size > 0 && !template.is_sample
        ? (
            await tx.execute<{ category: string }>(
              sql`select distinct a.pulse_cost_category as category from ledger.recurring_bill_lines l
                    join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
                   where l.org_id = ${ctx.orgId}::uuid and l.recurring_bill_id = ${id}::uuid
                     and a.pulse_cost_category in (${sql.join(
                       COMPANY_COST_CATEGORIES.map((category) => sql`${category}`),
                       sql`, `,
                     )})`,
            )
          ).rows.map((row) => row.category)
        : [];
    for (const runDate of runs.dates) {
      const closed = await tx.execute(
        sql`select ledger.closed_month_of(${ctx.orgId}::uuid, ${runDate}::date) is not null as closed`,
      );
      if ((closed.rows[0] as { closed?: boolean } | undefined)?.closed) {
        closedMonth += 1;
        continue;
      }
      const sourceRef = runRef(id, runDate);
      const made = await tx.execute(
        sql`select 1 from ledger.bills where org_id = ${ctx.orgId}::uuid and source = 'recurring' and source_ref = ${sourceRef} limit 1`,
      );
      if (made.rows.length > 0) {
        alreadyMade += 1;
        continue;
      }
      const saved = await createBillInTx(
        tx,
        ctx,
        {
          kind: 'bill',
          vendorId: template.vendor_id,
          vendorRef: null,
          billDate: runDate,
          dueDate: null,
          termsId: template.terms_id,
          memo: template.memo
            ? `${template.memo}\nMade by the recurring bill ${template.name}.`
            : `Made by the recurring bill ${template.name}.`,
          lines: lines.rows.map((line) => ({
            description: line.description,
            accountId: line.account_id,
            quantity: null,
            unitPrice: null,
            amountCents: BigInt(line.amount),
          })),
        },
        // A draft only: never approved on entry, the same vendor and amount each month is expected.
        {
          draftOnly: true,
          allowDuplicate: true,
          source: 'recurring',
          sourceRef,
          isSample: template.is_sample,
        },
      );
      const flag = counted ? pulseRepeatFlag(monthOf(runDate), categories, counted) : null;
      if (flag) {
        await tx.execute(
          sql`update ledger.bills set checks = jsonb_set(checks, '{pulseRepeat}', ${JSON.stringify({ ...flag, checkedAt: new Date().toISOString() })}::jsonb)
               where org_id = ${ctx.orgId}::uuid and id = ${saved.id}::uuid`,
        );
        pulseCounted += 1;
      }
      await logActivity(tx, ctx, {
        verb: 'recurring_bill.ran',
        entityType: 'recurring_bill',
        entityId: id,
        after: { billId: saved.id, number: saved.number, runDate, ...(flag ? { pulseCounted: flag } : {}) },
      });
      billIds.push(saved.id);
    }
    await tx.execute(
      sql`update ledger.recurring_bills set next_run_date = ${runs.next}::date, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
    );
    return { alreadyMade, closedMonth, pulseCounted, billIds };
  });
}

/** "Make due bills now" on the recurring bills list: the same run the tick does, for today. */
export const runRecurringBillsNow = scoped(async function runRecurringBillsNow(
  ctx: DomainContext,
): Promise<RecurringBillRunResult> {
  await requireRight(ctx, 'bill:enter');
  try {
    return await makeDueRecurringBills(ctx, await orgToday(ctx));
  } catch (error) {
    throw asDomainError(error);
  }
});
