/**
 * Recurring invoices (docs/ledger/SPEC.md 4.5.9). A template holds a customer, a cadence, the next
 * run date, an optional end date, terms, a memo and its lines. On each due run date (today in the
 * org time zone) the cron tick makes a DRAFT for a person to check and send (send mode `draft`), or
 * sends it on its own through the usual send path (send mode `send`: number taken at send, the
 * email queued with the template's subject and message, delivered after commit or by the tick's
 * retry). An auto send that fails (no invoice email, an archived item) keeps the draft and writes
 * `last_send_error`, which Home shows. Every draft has
 * `source = 'recurring'` and `source_ref = rec:<templateId>:<runDate>`, so a retry or a second run
 * never makes two. A run that would land in a closed month is skipped and counted, never an error.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { recurringInvoiceLines, recurringInvoices } from '@/server/db/schema';
import { scoped } from '@/server/db/scope';
import { conflict, invalid, isDomainError, notFound } from '@/server/errors';
import {
  cadenceProblem,
  dueRuns,
  firstRunOnOrAfter,
  type Cadence,
  type CadenceRule,
} from '@/lib/calc/recurring';
import { addDays, isIsoDate } from '@/lib/dates';
import { requireRight } from './access';
import { logActivity } from './activity';
import { asDomainError } from './posting';
import {
  boundedTotals,
  customerFacts,
  insertDraft,
  prepareDocument,
  prepareLines,
  type InvoiceLineInput,
} from './invoice-core';
import { orgToday } from './invoices';
import { sendInTx } from './invoice-posting';
import type { EmailWords } from './invoice-email';
import { assertSingleLines, actorUserId, isUuid, textOrNull, type DomainContext } from './_shared';

/** A first run may catch up one quarter. A typo like 2019 would fill Drafts with years of invoices. */
const MAX_BACKDATE_DAYS = 92;

export interface RecurringInput extends CadenceRule {
  readonly customerId: string;
  readonly name: string;
  /** The first run on or after this date. */
  readonly startDate: string;
  readonly endDate: string | null;
  readonly termsId: string | null;
  readonly memo: string | null;
  readonly lines: readonly InvoiceLineInput[];
  /** `draft`: make a draft for a person to check. `send`: send it on its own. */
  readonly sendMode?: SendMode;
  readonly emailSubject?: string | null;
  readonly emailMessage?: string | null;
}

export type SendMode = 'draft' | 'send';

export interface RecurringRow extends CadenceRule {
  readonly id: string;
  readonly name: string;
  readonly customerId: string;
  readonly customerName: string;
  readonly nextRunDate: string;
  readonly endDate: string | null;
  readonly termsId: string | null;
  readonly memo: string | null;
  readonly active: boolean;
  readonly totalCents: string;
  readonly draftsMade: number;
  readonly version: number;
  readonly sendMode: SendMode;
  readonly emailSubject: string | null;
  readonly emailMessage: string | null;
  /** The last auto send that did not go, kept until the next one goes. */
  readonly lastSendError: {
    readonly message: string;
    readonly at: string;
    readonly invoiceId: string | null;
  } | null;
}

type RecurringDbRow = {
  id: string;
  name: string;
  customer_id: string;
  customer_name: string;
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
  drafts: number;
  version: number;
  send_mode: SendMode;
  email_subject: string | null;
  email_message: string | null;
  last_send_error: string | null;
  last_send_error_at: string | null;
  last_send_invoice_id: string | null;
};

const SELECT = sql`select r.id, r.name, r.customer_id, c.name as customer_name, r.cadence, r.weekday, r.day_of_month, r.last_day, r.month_of_quarter,
       r.next_run_date::text, r.end_date::text, r.terms_id, r.memo, r.active, r.version,
       r.send_mode, r.email_subject, r.email_message, r.last_send_error, r.last_send_error_at::text, r.last_send_invoice_id,
       coalesce((select sum(l.amount_cents + l.tax_cents) from ledger.recurring_invoice_lines l where l.org_id = r.org_id and l.recurring_invoice_id = r.id), 0)::text as total,
       (select count(*) from ledger.invoices i where i.org_id = r.org_id and i.recurring_invoice_id = r.id and i.deleted_at is null)::int as drafts
  from ledger.recurring_invoices r join core.customers c on c.id = r.customer_id`;

const toRow = (row: RecurringDbRow): RecurringRow => ({
  id: row.id,
  name: row.name,
  customerId: row.customer_id,
  customerName: row.customer_name,
  cadence: row.cadence,
  weekday: row.weekday,
  dayOfMonth: row.day_of_month,
  lastDay: row.last_day,
  monthOfQuarter: row.month_of_quarter,
  nextRunDate: row.next_run_date,
  endDate: row.end_date,
  termsId: row.terms_id,
  memo: row.memo,
  active: row.active,
  totalCents: row.total,
  draftsMade: row.drafts,
  version: row.version,
  sendMode: row.send_mode,
  emailSubject: row.email_subject,
  emailMessage: row.email_message,
  lastSendError: row.last_send_error
    ? { message: row.last_send_error, at: row.last_send_error_at ?? '', invoiceId: row.last_send_invoice_id }
    : null,
});

export const listRecurring = scoped(async function listRecurring(
  ctx: DomainContext,
): Promise<readonly RecurringRow[]> {
  await requireRight(ctx, 'money:read');
  const result = await db.execute<RecurringDbRow>(
    sql`${SELECT} where r.org_id = ${ctx.orgId}::uuid order by r.active desc, r.next_run_date, lower(r.name)`,
  );
  return result.rows.map(toRow);
});

export interface RecurringDetail extends RecurringRow {
  readonly lines: readonly (InvoiceLineInput & { readonly amountCents: string; readonly taxCents: string })[];
  readonly drafts: readonly {
    readonly id: string;
    readonly number: string | null;
    readonly status: string;
    readonly issueDate: string;
    readonly totalCents: string;
  }[];
}

export const getRecurring = scoped(async function getRecurring(
  ctx: DomainContext,
  id: string,
): Promise<RecurringDetail | null> {
  await requireRight(ctx, 'money:read');
  if (!isUuid(id)) return null;
  const found = await db.execute<RecurringDbRow>(
    sql`${SELECT} where r.org_id = ${ctx.orgId}::uuid and r.id = ${id}::uuid`,
  );
  const row = found.rows[0];
  if (!row) return null;
  const [lines, drafts] = await Promise.all([
    db.execute<{
      item_id: string | null;
      description: string;
      quantity: string;
      unit_price: string;
      account_id: string;
      tax_rate_id: string | null;
      amount: string;
      tax: string;
    }>(
      sql`select item_id, description, quantity::text, unit_price::text, account_id, tax_rate_id, amount_cents::text as amount, tax_cents::text as tax
            from ledger.recurring_invoice_lines where org_id = ${ctx.orgId}::uuid and recurring_invoice_id = ${id}::uuid order by position`,
    ),
    db.execute<{ id: string; number: string | null; status: string; issue_date: string; total: string }>(
      sql`select id, number, status, issue_date::text, total_cents::text as total from ledger.invoices
           where org_id = ${ctx.orgId}::uuid and recurring_invoice_id = ${id}::uuid and deleted_at is null order by issue_date desc limit 50`,
    ),
  ]);
  return {
    ...toRow(row),
    lines: lines.rows.map((line) => ({
      itemId: line.item_id,
      description: line.description,
      quantity: line.quantity,
      unitPrice: line.unit_price,
      accountId: line.account_id,
      taxRateId: line.tax_rate_id,
      serviceDate: null,
      amountCents: line.amount,
      taxCents: line.tax,
    })),
    drafts: drafts.rows.map((draft) => ({
      id: draft.id,
      number: draft.number,
      status: draft.status,
      issueDate: draft.issue_date,
      totalCents: draft.total,
    })),
  };
});

function cleanRule(input: RecurringInput): CadenceRule {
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

async function writeTemplateLines(
  tx: Transaction,
  ctx: DomainContext,
  id: string,
  input: RecurringInput,
): Promise<void> {
  const lines = await prepareLines(tx, ctx, input.lines);
  if (lines.length === 0) throw invalid('A recurring invoice needs at least one line.');
  if (boundedTotals(lines).totalCents <= BigInt(0))
    throw invalid('A recurring invoice needs a total above zero.');
  await tx.execute(
    sql`delete from ledger.recurring_invoice_lines where org_id = ${ctx.orgId}::uuid and recurring_invoice_id = ${id}::uuid`,
  );
  await tx.insert(recurringInvoiceLines).values(
    lines.map((line) => ({
      orgId: ctx.orgId,
      recurringInvoiceId: id,
      position: line.position,
      itemId: line.itemId,
      description: line.description,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      amountCents: line.amountCents,
      accountId: line.accountId,
      taxRateId: line.taxRateId,
      rateMillionths: line.rateMillionths,
      taxCents: line.taxCents,
    })),
  );
}

/** Adds or saves a template. `id` null adds one. */
export const saveRecurring = scoped(async function saveRecurring(
  ctx: DomainContext,
  id: string | null,
  input: RecurringInput,
  version: number | null,
): Promise<string> {
  await requireRight(ctx, 'invoice:write');
  assertSingleLines({ name: input.name });
  const name = input.name.trim();
  if (name === '' || name.length > 200)
    throw invalid('Give the recurring invoice a name.', { name: 'Needed.' });
  if (!isIsoDate(input.startDate)) throw invalid('Pick the first run date.', { startDate: 'Not a date.' });
  if (input.startDate < addDays(await orgToday(ctx), -MAX_BACKDATE_DAYS))
    throw invalid('The first run is too far back. Pick a date in the last 3 months or later.', {
      startDate: 'Too far back.',
    });
  if (input.endDate !== null && (!isIsoDate(input.endDate) || input.endDate < input.startDate))
    throw invalid('The end date is after the first run.', { endDate: 'After the first run.' });
  const rule = cleanRule(input);
  const nextRunDate = firstRunOnOrAfter(rule, input.startDate);
  const sendMode: SendMode = input.sendMode === 'send' ? 'send' : 'draft';
  const emailSubject = textOrNull(input.emailSubject ?? null);
  const emailMessage = textOrNull(input.emailMessage ?? null);
  if (emailSubject !== null) assertSingleLines({ emailSubject });
  if (emailSubject !== null && emailSubject.length > 200)
    throw invalid('Keep the subject under 200 letters.', { emailSubject: 'Too long.' });
  if (emailMessage !== null && emailMessage.length > 4000)
    throw invalid('Keep the message under 4,000 letters.', { emailMessage: 'Too long.' });
  try {
    return await db.transaction(async (tx) => {
      const customer = await customerFacts(tx, ctx, input.customerId);
      if (sendMode === 'send' && customer.billingEmails.length === 0) {
        throw invalid(
          `${customer.name} has no invoice email yet, so Ledger cannot send it on its own. Add one on the customer, or make drafts.`,
          { sendMode: 'Needs an invoice email.' },
        );
      }
      if (input.termsId !== null) {
        const terms = await tx.execute(
          sql`select 1 from ledger.terms where org_id = ${ctx.orgId}::uuid and id = ${input.termsId}::uuid`,
        );
        if (terms.rows.length === 0)
          throw invalid('Those terms are not in this workspace.', { termsId: 'Pick again.' });
      }
      const values = {
        customerId: input.customerId,
        name,
        cadence: rule.cadence,
        weekday: rule.weekday,
        dayOfMonth: rule.dayOfMonth,
        lastDay: rule.lastDay,
        monthOfQuarter: rule.monthOfQuarter,
        nextRunDate,
        endDate: input.endDate,
        termsId: input.termsId,
        memo: textOrNull(input.memo),
        sendMode,
        emailSubject,
        emailMessage,
        updatedBy: actorUserId(ctx),
      };
      let templateId = id;
      if (templateId === null) {
        const [made] = await tx
          .insert(recurringInvoices)
          .values({ ...values, orgId: ctx.orgId, createdBy: actorUserId(ctx) })
          .returning({ id: recurringInvoices.id });
        templateId = made!.id;
      } else {
        if (!isUuid(templateId)) throw notFound('That recurring invoice');
        const updated = await tx.execute(
          sql`update ledger.recurring_invoices set customer_id = ${values.customerId}::uuid, name = ${values.name}, cadence = ${values.cadence}, weekday = ${values.weekday},
                     day_of_month = ${values.dayOfMonth}, last_day = ${values.lastDay}, month_of_quarter = ${values.monthOfQuarter}, next_run_date = ${values.nextRunDate}::date,
                     end_date = ${values.endDate}::date, terms_id = ${values.termsId}::uuid, memo = ${values.memo},
                     send_mode = ${values.sendMode}, email_subject = ${values.emailSubject}, email_message = ${values.emailMessage}, updated_by = ${values.updatedBy}::uuid,
                     version = version + 1, updated_at = now()
               where org_id = ${ctx.orgId}::uuid and id = ${templateId}::uuid ${version === null ? sql`` : sql`and version = ${version}`}`,
        );
        if ((updated.rowCount ?? 0) === 0)
          throw conflict('Someone else changed this recurring invoice. Here is the new one.');
      }
      await writeTemplateLines(tx, ctx, templateId, input);
      await logActivity(tx, ctx, {
        verb: id ? 'recurring.edited' : 'recurring.created',
        entityType: 'recurring_invoice',
        entityId: templateId,
        after: { name, nextRunDate, cadence: rule.cadence, sendMode },
      });
      return templateId;
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

export const setRecurringActive = scoped(async function setRecurringActive(
  ctx: DomainContext,
  id: string,
  active: boolean,
): Promise<void> {
  await requireRight(ctx, 'invoice:write');
  if (!isUuid(id)) throw notFound('That recurring invoice');
  await db.transaction(async (tx) => {
    const updated = await tx.execute(
      sql`update ledger.recurring_invoices set active = ${active}, version = version + 1, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
    );
    if ((updated.rowCount ?? 0) === 0) throw notFound('That recurring invoice');
    await logActivity(tx, ctx, {
      verb: active ? 'recurring.resumed' : 'recurring.paused',
      entityType: 'recurring_invoice',
      entityId: id,
    });
  });
});

export interface RecurringRunResult {
  readonly made: number;
  /** Runs already made before (a retry or a second run). */
  readonly alreadyMade: number;
  /** "Came in after the month was closed": skipped, never an error. */
  readonly closedMonth: number;
  /** Templates that could not run (an archived account or customer). The others still ran. */
  readonly failed: number;
  readonly invoiceIds: readonly string[];
  /** Invoices sent on their own (send mode `send`). */
  readonly sent: number;
  /** Auto sends that did not go: the draft stays for a person. */
  readonly sendFailed: number;
  /** Queued emails to deliver after commit (the tick's retry picks up any left). */
  readonly emails: readonly { readonly emailId: string; readonly token: string | null }[];
}

/**
 * Makes the drafts due on or before `today` for every active template in the workspace, and moves
 * each template's next run date on. No rights check: the cron tick and `runRecurringNow` call it.
 */
export const makeDueRecurringDrafts = scoped(async function makeDueRecurringDrafts(
  ctx: DomainContext,
  today: string,
): Promise<RecurringRunResult> {
  const due = await db.execute<{ id: string }>(
    sql`select id from ledger.recurring_invoices where org_id = ${ctx.orgId}::uuid and active and next_run_date <= ${today}::date
         and (end_date is null or next_run_date <= end_date) order by next_run_date`,
  );
  let made = 0;
  let alreadyMade = 0;
  let closedMonth = 0;
  let failed = 0;
  let sent = 0;
  let sendFailed = 0;
  const invoiceIds: string[] = [];
  const emails: { emailId: string; token: string | null }[] = [];
  for (const { id } of due.rows) {
    const run = await runOneTemplate(ctx, id, today).catch((error: unknown) => {
      console.error('[ledger] recurring run failed', {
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
    made += run.invoiceIds.length;
    alreadyMade += run.alreadyMade;
    closedMonth += run.closedMonth;
    sent += run.sent;
    sendFailed += run.sendFailed;
    invoiceIds.push(...run.invoiceIds);
    emails.push(...run.emails);
  }
  return { made, alreadyMade, closedMonth, failed, invoiceIds, sent, sendFailed, emails };
});

/** One template's due runs, in one transaction: its counts are used only when it commits. */
type TemplateRun = {
  readonly alreadyMade: number;
  readonly closedMonth: number;
  readonly invoiceIds: readonly string[];
  readonly sent: number;
  readonly sendFailed: number;
  readonly emails: readonly { emailId: string; token: string | null }[];
};

async function runOneTemplate(ctx: DomainContext, id: string, today: string): Promise<TemplateRun> {
  return db.transaction(async (tx) => {
    let alreadyMade = 0;
    let closedMonth = 0;
    let sent = 0;
    let sendFailed = 0;
    const invoiceIds: string[] = [];
    const emails: { emailId: string; token: string | null }[] = [];
    const found = await tx.execute<RecurringDbRow & { is_sample: boolean }>(
      sql`select r.id, r.name, r.customer_id, '' as customer_name, r.cadence, r.weekday, r.day_of_month, r.last_day, r.month_of_quarter, r.next_run_date::text,
                 r.end_date::text, r.terms_id, r.memo, r.active, '0' as total, 0 as drafts, r.version, r.is_sample,
                 r.send_mode, r.email_subject, r.email_message, r.last_send_error, r.last_send_error_at::text, r.last_send_invoice_id
            from ledger.recurring_invoices r where r.org_id = ${ctx.orgId}::uuid and r.id = ${id}::uuid and r.active for update`,
    );
    const template = found.rows[0];
    if (!template) return { alreadyMade, closedMonth, invoiceIds, sent, sendFailed, emails };
    const rule = toRow(template);
    const runs = dueRuns(rule, template.next_run_date, today, template.end_date);
    const lines = await tx.execute<{
      item_id: string | null;
      description: string;
      quantity: string;
      unit_price: string;
      account_id: string;
      tax_rate_id: string | null;
    }>(
      sql`select item_id, description, quantity::text, unit_price::text, account_id, tax_rate_id from ledger.recurring_invoice_lines
           where org_id = ${ctx.orgId}::uuid and recurring_invoice_id = ${id}::uuid order by position`,
    );
    const lineInputs: InvoiceLineInput[] = lines.rows.map((line) => ({
      itemId: line.item_id,
      description: line.description,
      quantity: line.quantity,
      unitPrice: line.unit_price,
      accountId: line.account_id,
      taxRateId: line.tax_rate_id,
      serviceDate: null,
    }));
    const keep = [
      ...new Set(lineInputs.map((line) => line.taxRateId).filter((rate): rate is string => rate !== null)),
    ];
    for (const runDate of runs.dates) {
      const closed = await tx.execute(
        sql`select 1 from ledger.periods where org_id = ${ctx.orgId}::uuid and status = 'closed' and period_month = date_trunc('month', ${runDate}::date)::date`,
      );
      if (closed.rows.length > 0) {
        closedMonth += 1;
        continue;
      }
      const sourceRef = `rec:${id}:${runDate}`;
      const doc = await prepareDocument(
        tx,
        ctx,
        {
          customerId: template.customer_id,
          issueDate: runDate,
          termsId: template.terms_id,
          dueDate: null,
          poNumber: null,
          memo: template.memo,
          internalNote: `Made by the recurring invoice ${template.name}.`,
          lines: lineInputs,
        },
        keep,
      );
      const invoiceId = await insertDraft(tx, ctx, 'invoice', doc, {
        source: 'recurring',
        sourceRef,
        recurringInvoiceId: id,
        isSample: template.is_sample,
      });
      if (!invoiceId) {
        alreadyMade += 1;
        continue;
      }
      await tx.execute(
        sql`insert into ledger.invoice_sources (org_id, invoice_id, source_type, source_ref, meta)
            values (${ctx.orgId}::uuid, ${invoiceId}::uuid, 'recurring', ${sourceRef}, ${JSON.stringify({ templateId: id, runDate })}::jsonb)
            on conflict do nothing`,
      );
      await logActivity(tx, ctx, {
        verb: 'invoice.created',
        entityType: 'invoice',
        entityId: invoiceId,
        after: { recurringInvoiceId: id, runDate },
        meta: { recurring: true },
      });
      invoiceIds.push(invoiceId);
      if (template.send_mode === 'send') {
        const outcome = await autoSend(tx, ctx, id, invoiceId, {
          subject: template.email_subject,
          message: template.email_message,
        });
        if (outcome.ok) {
          sent += 1;
          if (outcome.emailId) emails.push({ emailId: outcome.emailId, token: outcome.token });
        } else sendFailed += 1;
      }
    }
    await tx.execute(
      sql`update ledger.recurring_invoices set next_run_date = ${runs.next}::date, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
    );
    return { alreadyMade, closedMonth, invoiceIds, sent, sendFailed, emails };
  });
}

/**
 * Sends one just made draft through the usual send path, inside a savepoint: if the send is refused
 * (no invoice email, an archived account), only the send rolls back, the draft stays, and the template
 * keeps the reason for Home. A send that goes clears an earlier reason.
 */
async function autoSend(
  tx: Transaction,
  ctx: DomainContext,
  templateId: string,
  invoiceId: string,
  words: EmailWords,
): Promise<{ ok: true; emailId: string | null; token: string | null } | { ok: false }> {
  try {
    const result = await tx.transaction((inner) => sendInTx(inner, ctx, invoiceId, { email: true, words }));
    await tx.execute(
      sql`update ledger.recurring_invoices set last_send_error = null, last_send_error_at = null, last_send_invoice_id = ${invoiceId}::uuid
           where org_id = ${ctx.orgId}::uuid and id = ${templateId}::uuid`,
    );
    return { ok: true, emailId: result.emailId, token: result.token };
  } catch (error) {
    const known = asDomainError(error);
    const reason = isDomainError(known) ? known.message : 'Ledger could not send it.';
    if (!isDomainError(known))
      console.error('[ledger] recurring auto send failed', {
        orgId: ctx.orgId,
        templateId,
        invoiceId,
        error: error instanceof Error ? error.message : String(error),
      });
    await tx.execute(
      sql`update ledger.recurring_invoices set last_send_error = ${reason.slice(0, 500)}, last_send_error_at = now(), last_send_invoice_id = ${invoiceId}::uuid
           where org_id = ${ctx.orgId}::uuid and id = ${templateId}::uuid`,
    );
    await logActivity(tx, ctx, {
      verb: 'recurring.send_failed',
      entityType: 'recurring_invoice',
      entityId: templateId,
      after: { invoiceId, reason },
    });
    return { ok: false };
  }
}

/** "Make due drafts now" on the recurring list: the same run the tick does, for today. */
export const runRecurringNow = scoped(async function runRecurringNow(
  ctx: DomainContext,
): Promise<RecurringRunResult> {
  await requireRight(ctx, 'invoice:write');
  try {
    return await makeDueRecurringDrafts(ctx, await orgToday(ctx));
  } catch (error) {
    throw asDomainError(error);
  }
});
