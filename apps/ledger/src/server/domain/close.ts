/**
 * Month end close (docs/ledger/SPEC.md 4.10, 4.11): the months, the checklist, warnings ticked by
 * name, the accrual review, the org's own close tasks, Close and Reopen.
 *
 * Close (`period:close`) runs in one transaction: lock the month row, check the order (months close
 * in order from the first month with books, only after they end), re check every Ledger step, post
 * the accrual and its reversal (replacing the one of an earlier close of the same month), store the
 * snapshot (trial balance, profit and loss, balance sheet, AR and AP aging as of the month end) and
 * the checklist, set `closed` and write `period.closed`. If any step fails, nothing is closed.
 * From then on the database refuses every money change dated in the month (0009, KL003).
 *
 * Reopen (`period:reopen`, owner): only the latest closed month, a reason is required and logged.
 * The posted accrual stays; the next close replaces it. Ticks and the accrual review are cleared
 * so the next close looks again.
 *
 * With Pulse, Close also closes the Pulse month and Reopen opens it, in the same transaction
 * (`@kitstak/pulse-bridge` lockMonthForLedger / reopenMonthForLedger, SPEC 9.4): a failure in either
 * rolls back both.
 */
import 'server-only';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db, type Executor, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, forbidden, invalid, notFound } from '@/server/errors';
import { appUrls } from '@/server/env';
import {
  accrualRowsFromPulse,
  monthEnd,
  planAccrual,
  reversalDate,
  type SuggestedAccrualRow,
} from '@/lib/calc/accrual';
import {
  addMonths,
  CLOSE_STEP_KEYS,
  isMonth,
  latestClosed,
  monthsBetween,
  monthState,
  nextToClose,
  readiness,
  type CloseStepKey,
  type MonthFacts,
  type MonthState,
  type Readiness,
  type Tick,
} from '@/lib/calc/close';
import { formatIsoDate } from '@/lib/dates';
import { formatCents, inCentsBounds } from '@/lib/money';
import { monthLabel } from '@/features/close/months';
import { lockMonthForLedger, reopenMonthForLedger, type BridgeExecutor } from '@kitstak/pulse-bridge';
import { ledgerAllows } from '@kitstak/ledger-bridge/authorize';
import { requireRight } from './access';
import { closeTaskLinks, type MadeTask } from './projects-tasks';
import { logActivity } from './activity';
import { readAging, type AgingReport } from './aging-reads';
import { readApAging, type ApAgingReport } from './payables-reads';
import { pulseEarnedBilled, pulseMonthState } from './pulse-jobs';
import { seesPayables } from './payables-view';
import { closeSteps, siblingFacts, type AccrualReviewState, type CloseStepView } from './close-checks';
import { accrualPosted, accrualReversed } from './posting-rules';
import { asDomainError, postEntry, reverseEntry } from './posting';
import { orgToday } from './invoices';
import {
  balanceSheetWith,
  profitAndLossWith,
  trialBalanceWith,
  type BalanceSheet,
  type ProfitAndLoss,
  type TrialBalance,
} from './financial-statements';
import { actorUserId, isUuid, textOrNull, type DomainContext } from './_shared';

export type { AccrualReviewState, CloseStepView } from './close-checks';

interface ChecklistJson {
  readonly ticks?: Record<string, Tick>;
  readonly accrual?: AccrualReviewState | null;
  readonly steps?: readonly CloseStepView[];
  readonly tasks?: readonly CloseTaskView[];
}

export interface CloseSnapshot {
  readonly asOf: string;
  readonly takenAt: string;
  readonly trialBalance: TrialBalance;
  readonly profitAndLoss: ProfitAndLoss;
  readonly balanceSheet: BalanceSheet;
  readonly arAging: AgingReport;
  readonly apAging: ApAgingReport;
}

export interface CloseTaskView {
  readonly id: string;
  readonly title: string;
  readonly ownerId: string | null;
  readonly ownerName: string | null;
  readonly dueDate: string | null;
  readonly doneAt: string | null;
  readonly doneByName: string | null;
  readonly fromTemplate: boolean;
  /** The Projects task made from this close task (SPEC 9.5), or null. */
  readonly pmTaskId?: string | null;
  readonly pmTask?: MadeTask;
  readonly canLinkProjectTask?: boolean;
}

type PeriodRow = {
  id: string;
  month: string;
  status: 'open' | 'closed';
  closed_at: string | null;
  closed_by: string | null;
  reopened_at: string | null;
  reopened_by: string | null;
  reopen_reason: string | null;
  before_ledger: boolean;
  checklist: ChecklistJson | null;
  snapshot: CloseSnapshot | null;
};

const PERIOD_COLUMNS = sql`p.id, to_char(p.period_month, 'YYYY-MM') as month, p.status, p.closed_at::text, cu.name as closed_by, p.reopened_at::text, ru.name as reopened_by, p.reopen_reason, p.checklist, p.snapshot, p.before_ledger`;

async function periodRow(
  exec: Executor,
  orgId: string,
  month: string,
  lock = false,
): Promise<PeriodRow | null> {
  const result = await exec.execute<PeriodRow>(
    sql`select ${PERIOD_COLUMNS} from ledger.periods p
          left join core."user" cu on cu.id = p.closed_by left join core."user" ru on ru.id = p.reopened_by
         where p.org_id = ${orgId}::uuid and p.period_month = ${`${month}-01`}::date ${lock ? sql`for update of p` : sql``}`,
  );
  return result.rows[0] ?? null;
}

async function monthFacts(exec: Executor, ctx: DomainContext): Promise<MonthFacts> {
  const [first, closed, today] = await Promise.all([
    exec.execute<{ month: string | null }>(
      sql`select to_char(least((select min(entry_date) from ledger.journal_entries where org_id = ${ctx.orgId}::uuid),
                               (select opening_date from ledger.settings where org_id = ${ctx.orgId}::uuid)), 'YYYY-MM') as month`,
    ),
    exec.execute<{ month: string }>(
      sql`select to_char(period_month, 'YYYY-MM') as month from ledger.periods where org_id = ${ctx.orgId}::uuid and status = 'closed'`,
    ),
    orgToday(ctx),
  ]);
  return {
    firstMonth: first.rows[0]?.month ?? null,
    closed: new Set(closed.rows.map((row) => row.month)),
    currentMonth: today.slice(0, 7),
  };
}

const checklistOf = (row: PeriodRow | null): ChecklistJson =>
  row?.checklist && typeof row.checklist === 'object' ? row.checklist : {};

/* ------------------------------------------------------------------ the months */

export interface CloseMonthSummary {
  readonly month: string;
  readonly label: string;
  readonly state: MonthState;
  readonly closedAt: string | null;
  readonly closedBy: string | null;
  readonly reopenReason: string | null;
  readonly netProfitCents: string | null;
  readonly incomeCents: string | null;
  readonly accrualCents: string | null;
  /** The opening month (SPEC 7.2): closed for good, with every month before it. */
  readonly beforeLedger: boolean;
}

export interface CloseOverview {
  readonly today: string;
  readonly firstMonth: string | null;
  readonly next: string | null;
  readonly latestClosed: string | null;
  readonly months: readonly CloseMonthSummary[];
  /** The checklist count of the month that closes next. */
  readonly nextReadiness: Readiness | null;
}

export const closeOverview = scoped(async function closeOverview(ctx: DomainContext): Promise<CloseOverview> {
  await requireRight(ctx, 'money:read');
  const facts = await monthFacts(db, ctx);
  const today = await orgToday(ctx);
  const next = nextToClose(facts);
  if (!facts.firstMonth)
    return { today, firstMonth: null, next: null, latestClosed: null, months: [], nextReadiness: null };
  const rows = await db.execute<PeriodRow & { accrual: string | null }>(
    sql`select ${PERIOD_COLUMNS},
               (select a.total_cents::text from ledger.accruals a where a.org_id = p.org_id and a.period_month = p.period_month and a.replaced_at is null) as accrual
          from ledger.periods p left join core."user" cu on cu.id = p.closed_by left join core."user" ru on ru.id = p.reopened_by
         where p.org_id = ${ctx.orgId}::uuid`,
  );
  const byMonth = new Map(rows.rows.map((row) => [row.month, row]));
  const months = monthsBetween(facts.firstMonth, facts.currentMonth)
    .reverse()
    .map((month): CloseMonthSummary => {
      const row = byMonth.get(month);
      const closed = row?.status === 'closed';
      const snap = closed ? row?.snapshot : null;
      return {
        month,
        label: monthLabel(month),
        state: monthState(month, facts),
        closedAt: closed ? (row?.closed_at ?? null) : null,
        closedBy: closed ? (row?.closed_by ?? null) : null,
        reopenReason: row?.reopened_at ? row.reopen_reason : null,
        netProfitCents: snap?.profitAndLoss?.netProfitCents ?? null,
        incomeCents: snap?.profitAndLoss?.income?.totalCents ?? null,
        accrualCents: closed ? (row?.accrual ?? null) : null,
        beforeLedger: row?.before_ledger ?? false,
      };
    });
  let nextReadiness: Readiness | null = null;
  if (next) {
    const view = await closeMonthView(ctx, next);
    nextReadiness = view.readiness;
  }
  return {
    today,
    firstMonth: facts.firstMonth,
    next,
    latestClosed: latestClosed(facts.closed),
    months,
    nextReadiness,
  };
});

/* ------------------------------------------------------------------ one month */

export interface CloseMonthView {
  readonly month: string;
  readonly label: string;
  readonly monthEnd: string;
  readonly state: MonthState;
  readonly next: string | null;
  readonly latestClosed: string | null;
  readonly closedAt: string | null;
  readonly closedBy: string | null;
  readonly reopenedAt: string | null;
  readonly reopenedBy: string | null;
  readonly reopenReason: string | null;
  readonly steps: readonly CloseStepView[];
  readonly tasks: readonly CloseTaskView[];
  readonly readiness: Readiness;
  readonly accrual: AccrualReviewState | null;
  /** The accrual the last close of this month posted, still in the books. */
  readonly postedAccrual: {
    readonly totalCents: string;
    readonly entryNumber: string | null;
    readonly reversalNumber: string | null;
    readonly note: string | null;
  } | null;
  readonly snapshot: CloseSnapshot | null;
  readonly customers: readonly { readonly id: string; readonly name: string }[];
  /** Starting rows of the accrual review from Pulse (earned and billed per customer), when none is saved. */
  readonly suggestedAccrual: readonly SuggestedAccrualRow[];
  readonly people: readonly { readonly id: string; readonly name: string }[];
}

async function taskRows(exec: Executor, orgId: string, month: string): Promise<CloseTaskView[]> {
  const result = await exec.execute<{
    id: string;
    title: string;
    owner_id: string | null;
    owner: string | null;
    due_date: string | null;
    done_at: string | null;
    done_by: string | null;
    template_id: string | null;
    pm_task_id: string | null;
  }>(
    sql`select t.id, t.title, t.owner_id, o.name as owner, t.due_date::text, t.done_at::text, d.name as done_by, t.template_id, t.pm_task_id
          from ledger.close_tasks t left join core."user" o on o.id = t.owner_id left join core."user" d on d.id = t.done_by
         where t.org_id = ${orgId}::uuid and t.period_month = ${`${month}-01`}::date
         order by (select tt.position from ledger.close_task_templates tt where tt.id = t.template_id) nulls last, t.created_at`,
  );
  return result.rows.map((row) => ({
    id: row.id,
    title: row.title,
    ownerId: row.owner_id,
    ownerName: row.owner,
    dueDate: row.due_date,
    doneAt: row.done_at,
    doneByName: row.done_by,
    fromTemplate: row.template_id !== null,
    pmTaskId: row.pm_task_id,
  }));
}

/** Makes this month's tasks from the template, once per template row (idempotent). */
async function ensureMonthTasks(tx: Transaction, orgId: string, month: string): Promise<void> {
  const next = addMonths(month, 1);
  await tx.execute(
    sql`insert into ledger.close_tasks (org_id, period_month, template_id, title, owner_id, due_date)
        select t.org_id, ${`${month}-01`}::date, t.id, t.title, t.owner_id, (${`${next}-01`}::date + (t.due_day - 1))
          from ledger.close_task_templates t
         where t.org_id = ${orgId}::uuid and t.active
        on conflict (org_id, period_month, template_id) where template_id is not null do nothing`,
  );
}

/** The bill and expense steps keep their count and state, without the documents behind them. */
const withoutPayables = (step: CloseStepView): CloseStepView =>
  step.key === 'bills_entered' || step.key === 'expenses_done'
    ? { ...step, items: [], fixHref: null, fixLabel: null }
    : step;

export const closeMonthView = scoped(async function closeMonthView(
  ctx: DomainContext,
  month: string,
): Promise<CloseMonthView> {
  await requireRight(ctx, 'money:read');
  if (!isMonth(month)) throw notFound('That month');
  const facts = await monthFacts(db, ctx);
  const state = monthState(month, facts);
  if (state !== 'closed' && state !== 'future')
    await db.transaction((tx) => ensureMonthTasks(tx, ctx.orgId, month));
  const [row, tasks, customers, people, posted] = await Promise.all([
    periodRow(db, ctx.orgId, month),
    taskRows(db, ctx.orgId, month),
    db.execute<{ id: string; name: string }>(
      sql`select id, name from core.customers where org_id = ${ctx.orgId}::uuid and deleted_at is null order by name limit 500`,
    ),
    db.execute<{ id: string; name: string }>(
      sql`select u.id, u.name from core.member m join core."user" u on u.id = m.user_id where m.organization_id = ${ctx.orgId}::uuid and lower(m.role) !~ '(^|,)[[:space:]]*deactivated:' order by u.name`,
    ),
    db.execute<{ total: string; entry: string | null; reversal: string | null; note: string | null }>(
      sql`select a.total_cents::text as total, e.number as entry, r.number as reversal, a.note from ledger.accruals a
            left join ledger.journal_entries e on e.org_id = a.org_id and e.id = a.entry_id
            left join ledger.journal_entries r on r.org_id = a.org_id and r.id = a.reversal_entry_id
           where a.org_id = ${ctx.orgId}::uuid and a.period_month = ${`${month}-01`}::date and a.replaced_at is null`,
    ),
  ]);
  const checklist = checklistOf(row);
  const closed = row?.status === 'closed';
  const payables = await seesPayables(ctx);
  let steps: readonly CloseStepView[];
  if (closed && checklist.steps) steps = checklist.steps;
  else if (state === 'future') steps = [];
  else
    steps = await closeSteps(db, ctx, month, {
      ticks: checklist.ticks ?? {},
      accrual: checklist.accrual ?? null,
      siblings: await siblingFacts(ctx, month, appUrls().pulse),
    });
  const shownTasks = closed && checklist.tasks ? checklist.tasks : tasks;
  // Recheck both live and frozen checklist links. Never serialize an inaccessible
  // task ID, and do not offer a second task when the first is hidden.
  const links = await closeTaskLinks(
    ctx,
    shownTasks.flatMap((task) => (task.pmTaskId ? [task.pmTaskId] : [])),
  );
  const p = posted.rows[0];
  return {
    month,
    label: monthLabel(month),
    monthEnd: monthEnd(month),
    state,
    next: nextToClose(facts),
    latestClosed: latestClosed(facts.closed),
    closedAt: closed ? row.closed_at : null,
    closedBy: closed ? row.closed_by : null,
    reopenedAt: row?.reopened_at ?? null,
    reopenedBy: row?.reopened_by ?? null,
    reopenReason: row?.reopen_reason ?? null,
    steps: payables ? steps : steps.map(withoutPayables),
    tasks: shownTasks.map((task) => {
      const pmTask = task.pmTaskId ? links.get(task.pmTaskId) : undefined;
      return { ...task, pmTask, pmTaskId: pmTask ? task.pmTaskId : null, canLinkProjectTask: !task.pmTaskId };
    }),
    readiness: readiness(
      steps.map((s) => ({ key: s.key, status: s.status, ticked: s.ticked })),
      shownTasks.map((task) => ({ id: task.id, title: task.title, done: task.doneAt !== null })),
    ),
    accrual: checklist.accrual ?? null,
    postedAccrual: p
      ? { totalCents: p.total, entryNumber: p.entry, reversalNumber: p.reversal, note: p.note }
      : null,
    snapshot:
      closed && row.snapshot && !payables
        ? { ...row.snapshot, apAging: { ...row.snapshot.apAging, vendors: [] } }
        : closed
          ? row.snapshot
          : null,
    customers: customers.rows,
    suggestedAccrual:
      checklist.accrual || closed
        ? []
        : accrualRowsFromPulse(
            (await pulseEarnedBilled(ctx, monthEnd(month))) ?? [],
            new Map(customers.rows.map((c) => [c.id, c.name])),
          ),
    people: people.rows,
  };
});

/* ------------------------------------------------------------------ writes before the close */

async function openMonthForEdit(tx: Transaction, ctx: DomainContext, month: string): Promise<PeriodRow> {
  await tx.execute(
    sql`insert into ledger.periods (org_id, period_month) values (${ctx.orgId}::uuid, ${`${month}-01`}::date) on conflict (org_id, period_month) do nothing`,
  );
  const row = await periodRow(tx, ctx.orgId, month, true);
  if (!row) throw notFound('That month');
  if (row.status === 'closed') throw conflict(`${monthLabel(month)} is closed. Reopen it first.`);
  return row;
}

const TICKABLE = new Set<CloseStepKey>(['bank_matched', 'wms_billed', 'pulse_checks', 'payroll_booked']);

/** "I checked this" on a warning step, stored with the person's name; or taken back. */
export const tickCloseStep = scoped(async function tickCloseStep(
  ctx: DomainContext,
  month: string,
  key: string,
  checked: boolean,
): Promise<void> {
  await requireRight(ctx, 'period:close');
  if (!isMonth(month)) throw notFound('That month');
  if (!(CLOSE_STEP_KEYS as readonly string[]).includes(key) || !TICKABLE.has(key as CloseStepKey))
    throw invalid('That step does not take a tick.');
  await db.transaction(async (tx) => {
    const row = await openMonthForEdit(tx, ctx, month);
    const checklist = checklistOf(row);
    const ticks = { ...(checklist.ticks ?? {}) };
    if (checked) ticks[key] = { by: actorUserId(ctx), name: ctx.userName, at: new Date().toISOString() };
    else delete ticks[key];
    await tx.execute(
      sql`update ledger.periods set checklist = ${JSON.stringify({ ...checklist, ticks })}::jsonb, updated_at = now() where id = ${row.id}::uuid`,
    );
    await logActivity(tx, ctx, {
      verb: checked ? 'close.ticked' : 'close.unticked',
      entityType: 'period',
      entityId: row.id,
      meta: { month, step: key },
    });
  });
});

export interface AccrualRowInputText {
  readonly customerId: string | null;
  readonly label: string;
  readonly earnedCents: bigint;
  readonly billedCents: bigint;
}

/** The accrual review: work done and billed per customer through the month end; the positive gaps are booked at close. */
export const saveAccrualReview = scoped(async function saveAccrualReview(
  ctx: DomainContext,
  month: string,
  input: { readonly rows: readonly AccrualRowInputText[]; readonly note: string | null },
): Promise<AccrualReviewState> {
  await requireRight(ctx, 'period:close');
  if (!isMonth(month)) throw notFound('That month');
  if (input.rows.length > 200) throw invalid('Keep it to 200 rows.');
  const rows = input.rows.filter((row) => row.earnedCents !== BigInt(0) || row.billedCents !== BigInt(0));
  for (const row of rows) {
    if (
      row.earnedCents < BigInt(0) ||
      row.billedCents < BigInt(0) ||
      !inCentsBounds(row.earnedCents) ||
      !inCentsBounds(row.billedCents)
    )
      throw invalid('Earned and billed are zero or more.');
    if (row.customerId !== null && !isUuid(row.customerId)) throw invalid('Pick the customer again.');
  }
  const plan = planAccrual(
    rows.map((row) => ({
      customerId: row.customerId,
      label: row.label.trim().slice(0, 120) || 'Other work',
      earnedCents: row.earnedCents,
      billedCents: row.billedCents,
    })),
  );
  const review: AccrualReviewState = {
    rows: plan.lines.map((line) => ({
      customerId: line.customerId,
      label: line.label,
      earnedCents: line.earnedCents.toString(),
      billedCents: line.billedCents.toString(),
    })),
    totalCents: plan.totalCents.toString(),
    note: textOrNull(input.note)?.slice(0, 500) ?? null,
    by: actorUserId(ctx),
    name: ctx.userName,
    at: new Date().toISOString(),
  };
  await db.transaction(async (tx) => {
    if (rows.some((row) => row.customerId)) {
      const ids = [...new Set(rows.flatMap((row) => (row.customerId ? [row.customerId] : [])))];
      const found = await tx.execute<{ n: number }>(
        sql`select count(*)::int as n from core.customers where org_id = ${ctx.orgId}::uuid and id = any(${`{${ids.join(',')}}`}::uuid[])`,
      );
      if ((found.rows[0]?.n ?? 0) !== ids.length)
        throw invalid('A customer on the review is not in this workspace.');
    }
    const row = await openMonthForEdit(tx, ctx, month);
    const checklist = checklistOf(row);
    await tx.execute(
      sql`update ledger.periods set checklist = ${JSON.stringify({ ...checklist, accrual: review })}::jsonb, updated_at = now() where id = ${row.id}::uuid`,
    );
    await logActivity(tx, ctx, {
      verb: 'close.accrual_reviewed',
      entityType: 'period',
      entityId: row.id,
      after: { month, totalCents: review.totalCents, rows: review.rows.length },
    });
  });
  return review;
});

/** Takes the review back (the step blocks again). */
export const clearAccrualReview = scoped(async function clearAccrualReview(
  ctx: DomainContext,
  month: string,
): Promise<void> {
  await requireRight(ctx, 'period:close');
  if (!isMonth(month)) throw notFound('That month');
  await db.transaction(async (tx) => {
    const row = await openMonthForEdit(tx, ctx, month);
    const checklist = checklistOf(row);
    await tx.execute(
      sql`update ledger.periods set checklist = ${JSON.stringify({ ...checklist, accrual: null })}::jsonb, updated_at = now() where id = ${row.id}::uuid`,
    );
    await logActivity(tx, ctx, {
      verb: 'close.accrual_cleared',
      entityType: 'period',
      entityId: row.id,
      after: { month },
    });
  });
});

/* ------------------------------------------------------------------ tasks */

async function personInOrg(exec: Executor, orgId: string, userId: string): Promise<boolean> {
  const found = await exec.execute<{ ok: boolean }>(
    sql`select exists (select 1 from core.member where organization_id = ${orgId}::uuid and user_id = ${userId}::uuid) as ok`,
  );
  return Boolean(found.rows[0]?.ok);
}

export const addCloseTask = scoped(async function addCloseTask(
  ctx: DomainContext,
  month: string,
  input: { readonly title: string; readonly ownerId: string | null; readonly dueDate: string | null },
): Promise<string> {
  await requireRight(ctx, 'period:close');
  if (!isMonth(month)) throw notFound('That month');
  const title = input.title.trim();
  if (!title || title.length > 160)
    throw invalid('Give the task a short title.', { title: 'Needed, up to 160 letters.' });
  if (input.ownerId && !isUuid(input.ownerId))
    throw invalid('Pick the owner again.', { ownerId: 'Pick someone.' });
  return db.transaction(async (tx) => {
    if (input.ownerId && !(await personInOrg(tx, ctx.orgId, input.ownerId)))
      throw invalid('That person is not in this workspace.', { ownerId: 'Pick someone here.' });
    const row = await openMonthForEdit(tx, ctx, month);
    const id = randomUUID();
    await tx.execute(
      sql`insert into ledger.close_tasks (id, org_id, period_month, title, owner_id, due_date) values (${id}::uuid, ${ctx.orgId}::uuid, ${`${month}-01`}::date, ${title}, ${input.ownerId}, ${input.dueDate})`,
    );
    await logActivity(tx, ctx, {
      verb: 'close.task_added',
      entityType: 'period',
      entityId: row.id,
      after: { month, title },
    });
    return id;
  });
});

/** Ticks a task done (its owner, or anyone who closes months), or takes the tick back. */
export const setCloseTaskDone = scoped(async function setCloseTaskDone(
  ctx: DomainContext,
  taskId: string,
  done: boolean,
): Promise<void> {
  if (!isUuid(taskId)) throw notFound('That task');
  const access = await requireRight(ctx, 'money:read');
  await db.transaction(async (tx) => {
    const found = await tx.execute<{
      id: string;
      owner_id: string | null;
      month: string;
      done_at: string | null;
      title: string;
    }>(
      sql`select id, owner_id, to_char(period_month, 'YYYY-MM') as month, done_at::text, title from ledger.close_tasks where org_id = ${ctx.orgId}::uuid and id = ${taskId}::uuid for update`,
    );
    const task = found.rows[0];
    if (!task) throw notFound('That task');
    const isOwner = task.owner_id !== null && task.owner_id === actorUserId(ctx);
    if (!isOwner && !ledgerAllows(ctx, access.assignments, 'period:close'))
      throw forbidden('Only the person the task is for, or someone who closes months, can tick it.');
    await openMonthForEdit(tx, ctx, task.month);
    await tx.execute(
      done
        ? sql`update ledger.close_tasks set done_at = coalesce(done_at, now()), done_by = coalesce(done_by, ${actorUserId(ctx)}), updated_at = now() where id = ${task.id}::uuid`
        : sql`update ledger.close_tasks set done_at = null, done_by = null, updated_at = now() where id = ${task.id}::uuid`,
    );
    await logActivity(tx, ctx, {
      verb: done ? 'close.task_done' : 'close.task_undone',
      entityType: 'close_task',
      entityId: task.id,
      meta: { month: task.month, title: task.title },
    });
  });
});

/** Removes a task added for this month only (template tasks are switched off in Settings instead). */
export const removeCloseTask = scoped(async function removeCloseTask(
  ctx: DomainContext,
  taskId: string,
): Promise<void> {
  await requireRight(ctx, 'period:close');
  if (!isUuid(taskId)) throw notFound('That task');
  await db.transaction(async (tx) => {
    const found = await tx.execute<{ id: string; month: string; template_id: string | null; title: string }>(
      sql`select id, to_char(period_month, 'YYYY-MM') as month, template_id, title from ledger.close_tasks where org_id = ${ctx.orgId}::uuid and id = ${taskId}::uuid for update`,
    );
    const task = found.rows[0];
    if (!task) throw notFound('That task');
    if (task.template_id)
      throw conflict(
        'This task comes from your close checklist in Settings. Tick it done, or turn it off there.',
      );
    await openMonthForEdit(tx, ctx, task.month);
    await tx.execute(sql`delete from ledger.close_tasks where id = ${task.id}::uuid`);
    await logActivity(tx, ctx, {
      verb: 'close.task_removed',
      entityType: 'close_task',
      entityId: task.id,
      meta: { month: task.month, title: task.title },
    });
  });
});

/* ------------------------------------------------------------------ close and reopen */

/** Posts the month's accrual and its reversal, replacing what an earlier close of the month posted. */
async function bookAccrual(
  tx: Transaction,
  ctx: DomainContext,
  month: string,
  review: AccrualReviewState,
  activityId: string,
): Promise<void> {
  const total = BigInt(review.totalCents);
  const live = await tx.execute<{
    id: string;
    total: string;
    entry_id: string | null;
    reversal_entry_id: string | null;
  }>(
    sql`select id, total_cents::text as total, entry_id, reversal_entry_id from ledger.accruals
         where org_id = ${ctx.orgId}::uuid and period_month = ${`${month}-01`}::date and replaced_at is null for update`,
  );
  const old = live.rows[0];
  if (old && BigInt(old.total) === total) {
    await tx.execute(
      sql`update ledger.accruals set lines = ${JSON.stringify(review.rows)}::jsonb, note = ${review.note}, updated_at = now() where id = ${old.id}::uuid`,
    );
    return;
  }
  if (old) {
    if (old.entry_id) await reverseEntry(tx, ctx, old.entry_id, { activityId });
    if (old.reversal_entry_id) await reverseEntry(tx, ctx, old.reversal_entry_id, { activityId });
    await tx.execute(
      sql`update ledger.accruals set replaced_at = now(), replaced_by = ${actorUserId(ctx)}, updated_at = now() where id = ${old.id}::uuid`,
    );
  }
  const id = randomUUID();
  await tx.execute(
    sql`insert into ledger.accruals (id, org_id, period_month, total_cents, lines, source, created_by, note)
        values (${id}::uuid, ${ctx.orgId}::uuid, ${`${month}-01`}::date, ${total.toString()}::bigint, ${JSON.stringify(review.rows)}::jsonb, 'manual', ${actorUserId(ctx)}, ${review.note})`,
  );
  if (total > BigInt(0)) {
    const end = monthEnd(month);
    const posted = await postEntry(
      tx,
      ctx,
      {
        ...accrualPosted({ id, monthEnd: end, totalCents: total }),
        memo: `Work done, not billed yet, ${monthLabel(month)}`,
      },
      { activityId },
    );
    const reversed = await postEntry(
      tx,
      ctx,
      {
        ...accrualReversed({ id, monthEnd: end, totalCents: total, reversesEntryId: posted.entryId }),
        memo: `Reverses the ${monthLabel(month)} accrual`,
      },
      { activityId },
    );
    await tx.execute(
      sql`update ledger.accruals set entry_id = ${posted.entryId}::uuid, reversal_entry_id = ${reversed.entryId}::uuid where id = ${id}::uuid`,
    );
  }
}

export interface CloseResult {
  readonly month: string;
  readonly accrualCents: string;
}

export const closeMonth = scoped(async function closeMonth(
  ctx: DomainContext,
  month: string,
): Promise<CloseResult> {
  await requireRight(ctx, 'period:close');
  if (!isMonth(month)) throw notFound('That month');
  const end = monthEnd(month);
  // Read outside the transaction: the sibling steps (fail soft) and the aging reports, which the
  // close itself never changes (the accrual touches neither AR nor AP). They go into the snapshot and
  // not to this person, so `period:close` is enough (F-220).
  const [siblings, arAging, apAging] = await Promise.all([
    siblingFacts(ctx, month, appUrls().pulse),
    readAging(ctx, end),
    readApAging(ctx, end),
  ]);
  try {
    return await db.transaction(async (tx) => {
      const row = await openMonthForEdit(tx, ctx, month);
      const facts = await monthFacts(tx, ctx);
      const state = monthState(month, facts);
      if (state === 'in_progress' || state === 'future')
        throw conflict(
          `${monthLabel(month)} has not ended yet. Close it from ${formatIsoDate(reversalDate(month))}.`,
        );
      if (state === 'waiting')
        throw conflict(`Months close in order. Close ${monthLabel(nextToClose(facts) ?? month)} first.`);
      await ensureMonthTasks(tx, ctx.orgId, month);
      const checklist = checklistOf(row);
      const accrual = checklist.accrual ?? null;
      const steps = await closeSteps(tx, ctx, month, { ticks: checklist.ticks ?? {}, accrual, siblings });
      const tasks = await taskRows(tx, ctx.orgId, month);
      const ready = readiness(
        steps.map((s) => ({ key: s.key, status: s.status, ticked: s.ticked })),
        tasks.map((task) => ({ id: task.id, title: task.title, done: task.doneAt !== null })),
      );
      if (!ready.ready) {
        const words = [
          ...steps.filter((s) => ready.waitingSteps.includes(s.key)).map((s) => s.title),
          ...tasks.filter((t) => ready.waitingTasks.includes(t.id)).map((t) => t.title),
        ];
        throw conflict(`${monthLabel(month)} cannot close yet. Still to do: ${words.join('; ')}.`);
      }
      const activityId = await logActivity(tx, ctx, {
        verb: 'period.closed',
        entityType: 'period',
        entityId: row.id,
        after: { month, accrualCents: accrual?.totalCents ?? '0' },
      });
      if (accrual) await bookAccrual(tx, ctx, month, accrual, activityId);
      const [trialBalance, profitAndLoss, balanceSheet] = await Promise.all([
        trialBalanceWith(tx, ctx.orgId, end),
        profitAndLossWith(tx, ctx.orgId, month, month),
        balanceSheetWith(tx, ctx.orgId, end),
      ]);
      const snapshot: CloseSnapshot = {
        asOf: end,
        takenAt: new Date().toISOString(),
        trialBalance,
        profitAndLoss,
        balanceSheet,
        arAging,
        apAging,
      };
      const saved: ChecklistJson = { ...checklist, steps, tasks };
      await tx.execute(
        sql`update ledger.periods set status = 'closed', closed_at = now(), closed_by = ${actorUserId(ctx)}, checklist = ${JSON.stringify(saved)}::jsonb,
                   snapshot = ${JSON.stringify(snapshot)}::jsonb, updated_at = now() where id = ${row.id}::uuid`,
      );
      // Pulse closes in this same transaction (SPEC 9.4): a failure here undoes Ledger's close too.
      if (siblings.pulse !== null)
        await lockMonthForLedger(
          tx as unknown as BridgeExecutor,
          { orgId: ctx.orgId, userId: actorUserId(ctx) },
          { month },
        );
      return { month, accrualCents: accrual?.totalCents ?? '0' };
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

export const reopenMonth = scoped(async function reopenMonth(
  ctx: DomainContext,
  month: string,
  reason: string,
): Promise<void> {
  await requireRight(ctx, 'period:reopen');
  if (!isMonth(month)) throw notFound('That month');
  const why = reason.trim();
  if (why.length < 3 || why.length > 500)
    throw invalid('Say why the month is reopened.', { reason: 'Needed, up to 500 letters.' });
  const usesPulse = (await pulseMonthState(ctx, month)) !== null;
  try {
    await db.transaction(async (tx) => {
      const row = await periodRow(tx, ctx.orgId, month, true);
      if (!row || row.status !== 'closed') throw conflict(`${monthLabel(month)} is not closed.`);
      if (row.before_ledger)
        throw conflict(`${monthLabel(month)} holds your books from before Ledger. It stays closed for good.`);
      const facts = await monthFacts(tx, ctx);
      const latest = latestClosed(facts.closed);
      if (latest !== month)
        throw conflict(
          `Only the latest closed month can be reopened. Reopen ${monthLabel(latest ?? month)} first.`,
        );
      await tx.execute(
        sql`update ledger.periods set status = 'open', reopened_at = now(), reopened_by = ${actorUserId(ctx)}, reopen_reason = ${why},
                   checklist = '{}'::jsonb, updated_at = now() where id = ${row.id}::uuid`,
      );
      await logActivity(tx, ctx, {
        verb: 'period.reopened',
        entityType: 'period',
        entityId: row.id,
        before: { status: 'closed', closedAt: row.closed_at },
        after: { status: 'open' },
        meta: { month, reason: why },
      });
      // Pulse opens with it, in the same transaction, when this workspace uses Pulse.
      if (usesPulse)
        await reopenMonthForLedger(
          tx as unknown as BridgeExecutor,
          { orgId: ctx.orgId, userId: actorUserId(ctx) },
          { month, reason: why },
        );
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/* ------------------------------------------------------------------ for other screens */

/** Closed months as `YYYY-MM` (closed month banners on documents). */
export const closedMonths = scoped(async function closedMonths(
  ctx: DomainContext,
): Promise<ReadonlySet<string>> {
  const result = await db.execute<{ month: string }>(
    sql`select to_char(period_month, 'YYYY-MM') as month from ledger.periods where org_id = ${ctx.orgId}::uuid and status = 'closed'`,
  );
  return new Set(result.rows.map((row) => row.month));
});

export interface CloseHome {
  readonly myTasksDue: number;
  /** The month waiting to close, when it ended more than 5 days ago and the reader can close. */
  readonly monthToClose: string | null;
}

/** Home "Needs you": the reader's close tasks due within 3 days, and last month still open. */
export const closeHome = scoped(async function closeHome(
  ctx: DomainContext,
  canClose: boolean,
): Promise<CloseHome> {
  const today = await orgToday(ctx);
  const tasks = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from ledger.close_tasks t
         where t.org_id = ${ctx.orgId}::uuid and t.owner_id = ${actorUserId(ctx)} and t.done_at is null and t.due_date <= ${today}::date + 3
           and not exists (select 1 from ledger.periods p where p.org_id = t.org_id and p.period_month = t.period_month and p.status = 'closed')`,
  );
  let monthToClose: string | null = null;
  if (canClose && Number(today.slice(8, 10)) > 5) {
    const facts = await monthFacts(db, ctx);
    const next = nextToClose(facts);
    if (next) monthToClose = next;
  }
  return { myTasksDue: tasks.rows[0]?.n ?? 0, monthToClose };
});

/** The month's accrual words for the confirm step. */
export function accrualWords(month: string, totalCents: string | null): string {
  if (!totalCents || BigInt(totalCents) === BigInt(0)) return 'No accrual is booked.';
  return `Ledger books ${formatCents(totalCents)} of work done, not billed yet, on ${formatIsoDate(monthEnd(month))} and reverses it on ${formatIsoDate(reversalDate(month))}.`;
}

export interface ClosePack {
  readonly view: CloseMonthView;
  /** True when today's books, read as of the month end, still equal the saved trial balance. */
  readonly stillMatches: boolean;
  readonly closedMonths: readonly string[];
}

/** The close pack report (SPEC 4.13): a closed month's saved snapshot, and whether the books still agree with it. */
export const closePack = scoped(async function closePack(
  ctx: DomainContext,
  month: string | null,
): Promise<ClosePack | { readonly view: null; readonly closedMonths: readonly string[] }> {
  await requireRight(ctx, 'money:read');
  const closed = [...(await closedMonths(ctx))].sort().reverse();
  const pick = month && isMonth(month) && closed.includes(month) ? month : (closed[0] ?? null);
  if (!pick) return { view: null, closedMonths: closed };
  const view = await closeMonthView(ctx, pick);
  const live = await trialBalanceWith(db, ctx.orgId, monthEnd(pick));
  const stillMatches = sameTrialBalance(live, view.snapshot?.trialBalance ?? null);
  return { view, stillMatches, closedMonths: closed };
});

/** Two trial balances with the same accounts, sides and totals (key order aside). */
export function sameTrialBalance(a: TrialBalance, b: TrialBalance | null): boolean {
  if (!b) return false;
  const key = (tb: TrialBalance) =>
    [...tb.rows]
      .map((row) => `${row.accountId}:${row.debitCents}:${row.creditCents}`)
      .sort()
      .join('|') + `#${tb.totalDebitCents}:${tb.totalCreditCents}`;
  return key(a) === key(b);
}
