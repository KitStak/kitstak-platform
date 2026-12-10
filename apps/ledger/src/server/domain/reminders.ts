/**
 * Payment reminders (docs/ledger/SPEC.md 4.6.2): the tick step, "Send a reminder now", delivery,
 * and the rules editor.
 *
 * The tick plans with `src/lib/calc/reminders.ts`, then for each customer writes one
 * `ledger.emails` row (dedupe key `reminder:<customer>:<day>`, so two ticks on one day make one
 * email) and one `ledger.reminder_sends` row per invoice and offset. That table is unique per
 * invoice and offset, so an offset is never sent twice, whatever runs at once. Every reminder is an
 * activity row on the invoice timeline. Delivery runs after commit; local dev keeps the email in
 * the outbox and nothing leaves the machine. A view link token is made at delivery, never stored.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { resolveEmailProvider, resendReady, sendWithResend } from '@kitstak/mail';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, invalid, notFound } from '@/server/errors';
import { daysBetween, hourInZone, todayInZone } from '@/lib/dates';
import { currentOffset, planReminders, type ReminderCandidate } from '@/lib/calc/reminders';
import { renderReminderEmail, type ReminderFacts } from '@/server/mail/collections-email';
import { requireRight } from './access';
import { logActivity } from './activity';
import { appOrigin, textArray } from './invoice-email';
import { issuePublicLink, publicInvoicePath } from './public-links';
import { isUuid, type DomainContext } from './_shared';

const LINK = '{link}';

export interface ReminderRuleRow {
  readonly id: string;
  readonly offsetDays: number;
  readonly repeatEveryDays: number | null;
  readonly maxCount: number | null;
  readonly subject: string;
  readonly body: string;
  readonly active: boolean;
}

async function readRules(executor: Transaction | typeof db, orgId: string): Promise<ReminderRuleRow[]> {
  const result = await executor.execute<{
    id: string;
    offset_days: number;
    repeat_every_days: number | null;
    max_count: number | null;
    subject: string;
    body: string;
    active: boolean;
  }>(
    sql`select id, offset_days, repeat_every_days, max_count, subject, body, active from ledger.reminder_rules where org_id = ${orgId}::uuid order by offset_days`,
  );
  return result.rows.map((row) => ({
    id: row.id,
    offsetDays: row.offset_days,
    repeatEveryDays: row.repeat_every_days,
    maxCount: row.max_count,
    subject: row.subject,
    body: row.body,
    active: row.active,
  }));
}

type CandidateRow = {
  invoice_id: string;
  number: string;
  customer_id: string;
  due_date: string;
  balance: string;
  disputed: string;
  invoice_on: boolean;
  customer_on: boolean | null;
  emails: string[] | null;
  promise: boolean;
  sent: number[] | null;
};

async function candidates(
  tx: Transaction,
  orgId: string,
  customerId: string | null,
): Promise<CandidateRow[]> {
  const customer = customerId ? sql`and i.customer_id = ${customerId}::uuid` : sql``;
  const result = await tx.execute<CandidateRow>(
    sql`select i.id as invoice_id, i.number, i.customer_id, coalesce(i.due_date, i.issue_date)::text as due_date, i.balance_cents::text as balance,
               coalesce((select sum(d.amount_cents) from ledger.disputes d where d.org_id = i.org_id and d.invoice_id = i.id and d.status = 'open'), 0)::text as disputed,
               i.reminders_enabled as invoice_on, p.reminders_enabled as customer_on, p.billing_emails as emails,
               exists (select 1 from ledger.promises pr where pr.org_id = i.org_id and pr.status = 'pending' and i.id = any(pr.invoice_ids)) as promise,
               (select array_agg(s.rule_offset) from ledger.reminder_sends s where s.org_id = i.org_id and s.invoice_id = i.id) as sent
          from ledger.invoices i
          left join ledger.customer_profiles p on p.org_id = i.org_id and p.customer_id = i.customer_id
         where i.org_id = ${orgId}::uuid and i.kind = 'invoice' and i.status in ('sent', 'partially_paid') and i.deleted_at is null and i.balance_cents > 0 ${customer}
         order by i.due_date, i.number
           for update of i`,
  );
  return result.rows;
}

const undisputed = (row: CandidateRow): bigint => {
  const value = BigInt(row.balance) - BigInt(row.disputed);
  return value > BigInt(0) ? value : BigInt(0);
};

function toCandidate(row: CandidateRow): ReminderCandidate {
  return {
    invoiceId: row.invoice_id,
    customerId: row.customer_id,
    dueDate: row.due_date,
    undisputedCents: undisputed(row),
    invoiceRemindersOn: row.invoice_on,
    customerRemindersOn: (row.customer_on ?? true) && (row.emails ?? []).length > 0,
    promisePending: row.promise,
    sentOffsets: row.sent ?? [],
  };
}

interface QueuedReminder {
  readonly emailId: string;
  readonly customerId: string;
}

async function writeEmail(
  tx: Transaction,
  ctx: DomainContext,
  input: {
    customerId: string;
    to: readonly string[];
    subject: string;
    dedupeKey: string;
    invoices: readonly { id: string; number: string; offset: number | null; daysPastDue: number }[];
    manual: boolean;
    ruleId: string | null;
    today: string;
  },
): Promise<string | null> {
  const inserted = await tx.execute<{ id: string }>(
    sql`insert into ledger.emails (org_id, kind, "to", subject, entity_type, entity_id, dedupe_key, status, body_text)
        values (${ctx.orgId}::uuid, 'reminder', ${textArray(input.to)}, ${input.subject.slice(0, 300)}, 'customer', ${input.customerId}::uuid, ${input.dedupeKey}, 'queued',
                ${input.invoices.map((invoice) => `${invoice.number}: ${LINK}`).join('\n')})
        on conflict (org_id, dedupe_key) do nothing returning id`,
  );
  const emailId = inserted.rows[0]?.id ?? null;
  if (!emailId) return null;
  for (const invoice of input.invoices) {
    if (invoice.offset !== null) {
      await tx.execute(
        sql`insert into ledger.reminder_sends (org_id, invoice_id, rule_offset, sent_on, email_id)
            values (${ctx.orgId}::uuid, ${invoice.id}::uuid, ${invoice.offset}, ${input.today}::date, ${emailId}::uuid)`,
      );
    }
    await logActivity(tx, ctx, {
      verb: 'reminder.sent',
      entityType: 'invoice',
      entityId: invoice.id,
      after: {
        emailId,
        to: input.to,
        offset: invoice.offset,
        daysPastDue: invoice.daysPastDue,
        manual: input.manual,
      },
    });
  }
  await logActivity(tx, ctx, {
    verb: 'reminder.sent',
    entityType: 'customer',
    entityId: input.customerId,
    after: {
      emailId,
      to: input.to,
      invoiceIds: input.invoices.map((invoice) => invoice.id),
      numbers: input.invoices.map((invoice) => invoice.number),
      manual: input.manual,
      ruleId: input.ruleId,
    },
  });
  return emailId;
}

export interface ReminderRun {
  readonly emails: number;
  readonly invoices: number;
  readonly skipped: string | null;
  readonly queued: readonly QueuedReminder[];
}

/**
 * The tick step for one workspace: plans today's reminders and writes them. Runs as Ledger itself.
 * `now` is for tests. Delivery is the caller's next step (`deliverReminders`).
 */
export const runReminders = scoped(async function runReminders(
  ctx: DomainContext,
  now: Date = new Date(),
): Promise<ReminderRun> {
  return db.transaction(async (tx) => {
    // One tick per workspace at a time plans reminders.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ledger:reminders:${ctx.orgId}`}))`);
    const settings = await tx.execute<{ timezone: string; working_days: number[]; on: boolean }>(
      sql`select timezone, working_days, reminders_enabled as on from ledger.settings where org_id = ${ctx.orgId}::uuid`,
    );
    const setting = settings.rows[0];
    if (!setting) return { emails: 0, invoices: 0, skipped: 'Ledger is not set up here yet.', queued: [] };
    if (!setting.on)
      return { emails: 0, invoices: 0, skipped: 'Reminders are switched off in Settings.', queued: [] };
    const today = todayInZone(setting.timezone, now);
    const rules = await readRules(tx, ctx.orgId);
    const rows = await candidates(tx, ctx.orgId, null);
    const sentTodayRows = await tx.execute<{ id: string }>(
      sql`select distinct entity_id as id from ledger.emails
           where org_id = ${ctx.orgId}::uuid and kind = 'reminder' and entity_type = 'customer' and (created_at at time zone ${setting.timezone})::date = ${today}::date`,
    );
    const plan = planReminders({
      today,
      hour: hourInZone(setting.timezone, now),
      workingDays: setting.working_days,
      rules,
      candidates: rows.map(toCandidate),
      sentToday: new Set(sentTodayRows.rows.map((row) => row.id)),
    });
    const byInvoice = new Map(rows.map((row) => [row.invoice_id, row]));
    const queued: QueuedReminder[] = [];
    let invoices = 0;
    for (const [customerId, planned] of plan) {
      const first = byInvoice.get(planned[0]!.invoiceId)!;
      const worst = planned.reduce((best, item) => (item.offset > best.offset ? item : best));
      const emailId = await writeEmail(tx, ctx, {
        customerId,
        to: first.emails ?? [],
        subject: worst.rule.subject,
        dedupeKey: `reminder:${customerId}:${today}`,
        invoices: planned.map((item) => ({
          id: item.invoiceId,
          number: byInvoice.get(item.invoiceId)!.number,
          offset: item.offset,
          daysPastDue: item.daysPastDue,
        })),
        manual: false,
        ruleId: worst.rule.id,
        today,
      });
      if (!emailId) continue;
      queued.push({ emailId, customerId });
      invoices += planned.length;
    }
    return { emails: queued.length, invoices, skipped: null, queued };
  });
});

/** "Send a reminder now" for one customer: one email listing every open invoice due within 3 days or past due. Counts toward no offset. */
export const sendReminderNow = scoped(async function sendReminderNow(
  ctx: DomainContext,
  customerId: string,
): Promise<QueuedReminder & { readonly invoices: number }> {
  await requireRight(ctx, 'collections:manage');
  if (!isUuid(customerId)) throw notFound('That customer');
  return db.transaction(async (tx) => {
    const settings = await tx.execute<{ timezone: string }>(
      sql`select timezone from ledger.settings where org_id = ${ctx.orgId}::uuid`,
    );
    const today = todayInZone(settings.rows[0]?.timezone ?? 'UTC');
    const rows = (await candidates(tx, ctx.orgId, customerId)).filter(
      (row) => undisputed(row) > BigInt(0) && daysBetween(row.due_date, today) >= -3,
    );
    if (rows.length === 0)
      throw conflict(
        'Nothing is due from this customer in the next 3 days or past due, so there is nothing to remind them of.',
      );
    const emails = rows[0]!.emails ?? [];
    if (emails.length === 0)
      throw invalid('This customer has no invoice email yet. Add one on the customer first.');
    const rules = await readRules(tx, ctx.orgId);
    const worstDays = Math.max(...rows.map((row) => daysBetween(row.due_date, today)));
    const rule = currentOffset(rules, worstDays)?.rule ?? rules.find((item) => item.active) ?? null;
    const count = await tx.execute<{ n: number }>(
      sql`select count(*)::int as n from ledger.emails where org_id = ${ctx.orgId}::uuid and kind = 'reminder' and entity_id = ${customerId}::uuid`,
    );
    const emailId = await writeEmail(tx, ctx, {
      customerId,
      to: emails,
      subject: rule?.subject ?? 'A reminder about your invoices',
      dedupeKey: `reminder:${customerId}:${today}:manual:${(count.rows[0]?.n ?? 0) + 1}`,
      invoices: rows.map((row) => ({
        id: row.invoice_id,
        number: row.number,
        offset: null,
        daysPastDue: daysBetween(row.due_date, today),
      })),
      manual: true,
      ruleId: rule?.id ?? null,
      today,
    });
    if (!emailId) throw conflict('A reminder is already on its way. Try again in a minute.');
    return { emailId, customerId, invoices: rows.length };
  });
});

/* ------------------------------------------------------------------ delivery */

const DEFAULT_BODY =
  'Hello {customer},\n\n{invoices}\n\nYou can see each invoice and download a PDF here: {link}\n\nThank you.';

/** The facts of one queued reminder, read fresh: today's balances, the rule's wording. `link` makes the view link of one invoice. */
async function reminderFacts(
  ctx: DomainContext,
  emailId: string,
  link: (invoiceId: string) => Promise<string>,
): Promise<{ facts: ReminderFacts; to: string[]; dedupeKey: string } | null> {
  const email = await db.execute<{
    subject: string;
    to: string[];
    dedupe_key: string;
    entity_id: string;
    status: string;
  }>(
    sql`select subject, "to", dedupe_key, entity_id, status from ledger.emails where org_id = ${ctx.orgId}::uuid and id = ${emailId}::uuid and kind = 'reminder'`,
  );
  const row = email.rows[0];
  if (!row || row.status !== 'queued') return null;
  const meta = await db.execute<{ invoice_ids: string[]; rule_id: string | null }>(
    sql`select array(select jsonb_array_elements_text(after->'invoiceIds')) as invoice_ids, after->>'ruleId' as rule_id from ledger.activity
         where org_id = ${ctx.orgId}::uuid and verb = 'reminder.sent' and entity_type = 'customer' and after->>'emailId' = ${emailId} limit 1`,
  );
  const ids = meta.rows[0]?.invoice_ids ?? [];
  const ruleId = meta.rows[0]?.rule_id ?? null;
  const facts = await db.execute<{
    shop: string | null;
    org: string;
    currency: string;
    remit: string | null;
    customer: string;
    contact: string | null;
    timezone: string;
    body: string | null;
  }>(
    sql`select s.company_name as shop, o.name as org, s.currency, s.remit_text as remit, c.name as customer, p.billing_contact_name as contact, s.timezone,
               (select body from ledger.reminder_rules r where r.org_id = s.org_id and r.id = ${ruleId}::uuid) as body
          from ledger.settings s join core.organization o on o.id = s.org_id
          join core.customers c on c.id = ${row.entity_id}::uuid
          left join ledger.customer_profiles p on p.org_id = s.org_id and p.customer_id = c.id
         where s.org_id = ${ctx.orgId}::uuid`,
  );
  const fact = facts.rows[0];
  if (!fact || ids.length === 0) return null;
  const today = todayInZone(fact.timezone);
  const invoices = await db.execute<{
    id: string;
    number: string;
    due: string;
    balance: string;
    disputed: string;
  }>(
    sql`select i.id, i.number, coalesce(i.due_date, i.issue_date)::text as due, i.balance_cents::text as balance,
               coalesce((select sum(d.amount_cents) from ledger.disputes d where d.org_id = i.org_id and d.invoice_id = i.id and d.status = 'open'), 0)::text as disputed
          from ledger.invoices i where i.org_id = ${ctx.orgId}::uuid and i.id in (${sql.join(
            ids.filter(isUuid).map((id) => sql`${id}::uuid`),
            sql`, `,
          )}) order by i.due_date, i.number`,
  );
  const list = [];
  for (const invoice of invoices.rows) {
    const due = BigInt(invoice.balance) - BigInt(invoice.disputed);
    list.push({
      number: invoice.number,
      dueCents: (due > BigInt(0) ? due : BigInt(0)).toString(),
      dueDate: invoice.due,
      daysPastDue: daysBetween(invoice.due, today),
      link: await link(invoice.id),
    });
  }
  return {
    to: row.to,
    dedupeKey: row.dedupe_key,
    facts: {
      shopName: fact.shop || fact.org,
      customerName: fact.contact || fact.customer,
      subject: row.subject,
      body: fact.body ?? DEFAULT_BODY,
      currency: fact.currency,
      remitText: fact.remit,
      invoices: list,
    },
  };
}

/** Sends one queued reminder. Never throws for a mail problem; the row keeps the outcome. */
export const deliverReminder = scoped(async function deliverReminder(
  ctx: DomainContext,
  emailId: string,
): Promise<'sent' | 'queued' | 'failed' | null> {
  const provider = resolveEmailProvider();
  if (provider === 'none' || (provider === 'resend' && !resendReady())) return null;
  if (provider === 'outbox') {
    const kept = await reminderFacts(ctx, emailId, async () => LINK);
    if (!kept) return null;
    await db.execute(
      sql`update ledger.emails set provider = 'outbox', body_text = ${renderReminderEmail(kept.facts).text}, attempts = attempts + 1, updated_at = now()
           where org_id = ${ctx.orgId}::uuid and id = ${emailId}::uuid`,
    );
    console.info(
      `[ledger] outbox: kept reminder ${emailId} (${kept.to.length} recipient(s)). No mail left this machine.`,
    );
    return 'queued';
  }
  const ready = await reminderFacts(
    ctx,
    emailId,
    async (invoiceId) =>
      `${appOrigin()}${publicInvoicePath(await db.transaction((tx) => issuePublicLink(tx, ctx, invoiceId)))}`,
  );
  if (!ready) return null;
  const rendered = renderReminderEmail(ready.facts);
  let error: string | null = null;
  let providerId: string | null = null;
  for (const to of ready.to) {
    const sent = await sendWithResend({
      to,
      audience: 'customer',
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
      dedupeKey: `${ready.dedupeKey}:${to.toLowerCase()}`,
    });
    if (sent.ok) providerId ??= sent.messageId;
    else if (!/^Resend answered 409[.]/.test(sent.error)) error = sent.error;
  }
  const status = error ? 'failed' : 'sent';
  await db.execute(
    sql`update ledger.emails set provider = 'resend', status = ${status}, error = ${error}, provider_id = ${providerId}, attempts = attempts + 1,
               sent_at = case when ${status}::text = 'sent' then now() else sent_at end, updated_at = now()
         where org_id = ${ctx.orgId}::uuid and id = ${emailId}::uuid`,
  );
  if (error) console.error(`[ledger] reminder ${emailId} not sent: ${error}`);
  return status;
});

/** Delivers several queued reminders; one failure never stops the rest. */
export const deliverReminders = scoped(async function deliverReminders(
  ctx: DomainContext,
  emailIds: readonly string[],
): Promise<number> {
  let failures = 0;
  for (const id of emailIds) {
    try {
      await deliverReminder(ctx, id);
    } catch (error) {
      failures += 1;
      console.error('[ledger] reminder could not be made', {
        orgId: ctx.orgId,
        emailId: id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return failures;
});

/** What the reminder for one invoice says if it went out today: the asked amount leaves out what is in dispute. */
export interface InvoiceReminderPreview {
  readonly to: readonly string[];
  readonly subject: string;
  readonly text: string;
  readonly askCents: string;
  readonly disputedCents: string;
  readonly balanceCents: string;
}

/** The invoice page's "Preview the reminder": the current rule's wording filled with today's facts. Nothing is sent or stored. */
export const previewInvoiceReminder = scoped(async function previewInvoiceReminder(
  ctx: DomainContext,
  invoiceId: string,
): Promise<InvoiceReminderPreview> {
  await requireRight(ctx, 'money:read');
  if (!isUuid(invoiceId)) throw notFound('That invoice');
  const found = await db.execute<{
    number: string | null;
    due: string;
    balance: string;
    disputed: string;
    status: string;
    kind: string;
    shop: string | null;
    org: string;
    currency: string;
    remit: string | null;
    customer: string;
    contact: string | null;
    timezone: string;
    emails: string[] | null;
  }>(
    sql`select i.number, coalesce(i.due_date, i.issue_date)::text as due, i.balance_cents::text as balance, i.status, i.kind,
               coalesce((select sum(d.amount_cents) from ledger.disputes d where d.org_id = i.org_id and d.invoice_id = i.id and d.status = 'open'), 0)::text as disputed,
               s.company_name as shop, o.name as org, s.currency, s.remit_text as remit, c.name as customer, p.billing_contact_name as contact, s.timezone, p.billing_emails as emails
          from ledger.invoices i
          join ledger.settings s on s.org_id = i.org_id
          join core.organization o on o.id = i.org_id
          join core.customers c on c.id = i.customer_id
          left join ledger.customer_profiles p on p.org_id = i.org_id and p.customer_id = i.customer_id
         where i.org_id = ${ctx.orgId}::uuid and i.id = ${invoiceId}::uuid and i.deleted_at is null`,
  );
  const row = found.rows[0];
  if (!row || row.kind !== 'invoice') throw notFound('That invoice');
  if (row.status !== 'sent' && row.status !== 'partially_paid')
    throw conflict('Only an open invoice gets reminders.');
  const today = todayInZone(row.timezone);
  const days = daysBetween(row.due, today);
  const rules = await readRules(db, ctx.orgId);
  const rule = currentOffset(rules, days)?.rule ?? rules.find((item) => item.active) ?? null;
  const ask = BigInt(row.balance) - BigInt(row.disputed);
  const askCents = (ask > BigInt(0) ? ask : BigInt(0)).toString();
  const rendered = renderReminderEmail({
    shopName: row.shop || row.org,
    customerName: row.contact || row.customer,
    subject: rule?.subject ?? 'A reminder about your invoices',
    body: rule?.body ?? DEFAULT_BODY,
    currency: row.currency,
    remitText: row.remit,
    invoices: [
      {
        number: row.number ?? 'Invoice',
        dueCents: askCents,
        dueDate: row.due,
        daysPastDue: days,
        link: 'the view link',
      },
    ],
  });
  return {
    to: row.emails ?? [],
    subject: rendered.subject,
    text: rendered.text,
    askCents,
    disputedCents: row.disputed,
    balanceCents: row.balance,
  };
});

/* ------------------------------------------------------------------ rules */

export interface ReminderRuleInput {
  readonly offsetDays: number;
  readonly repeatEveryDays: number | null;
  readonly maxCount: number | null;
  readonly subject: string;
  readonly body: string;
  readonly active: boolean;
}

export const MAX_REMINDER_RULES = 10;

/** The reminder schedule and its switches, for Settings. */
export const reminderSetup = scoped(async function reminderSetup(ctx: DomainContext): Promise<{
  readonly rules: readonly ReminderRuleRow[];
  readonly enabled: boolean;
  readonly graceDays: number;
}> {
  await requireRight(ctx, 'money:read', 'settings:manage');
  const settings = await db.execute<{ on: boolean; grace: number }>(
    sql`select reminders_enabled as on, promise_grace_days as grace from ledger.settings where org_id = ${ctx.orgId}::uuid`,
  );
  return {
    rules: await readRules(db, ctx.orgId),
    enabled: settings.rows[0]?.on ?? true,
    graceDays: settings.rows[0]?.grace ?? 2,
  };
});

/** Replaces the reminder schedule (Settings, Reminders). Offsets are unique; wording is plain text. */
export const saveReminderSetup = scoped(async function saveReminderSetup(
  ctx: DomainContext,
  input: {
    readonly enabled: boolean;
    readonly graceDays: number;
    readonly rules: readonly ReminderRuleInput[];
  },
): Promise<void> {
  await requireRight(ctx, 'settings:manage');
  if (input.rules.length > MAX_REMINDER_RULES)
    throw invalid(`Keep ${MAX_REMINDER_RULES} reminders or fewer.`);
  if (!Number.isInteger(input.graceDays) || input.graceDays < 0 || input.graceDays > 60)
    throw invalid('Grace days are 0 to 60.', { graceDays: '0 to 60.' });
  const offsets = new Set<number>();
  input.rules.forEach((rule, index) => {
    const field = (name: string) => `rules.${index}.${name}`;
    if (!Number.isInteger(rule.offsetDays) || rule.offsetDays < -60 || rule.offsetDays > 365)
      throw invalid(`Reminder ${index + 1}: days are 60 before to 365 after the due date.`, {
        [field('offsetDays')]: '60 before to 365 after.',
      });
    if (offsets.has(rule.offsetDays))
      throw invalid(`Two reminders are set for the same day (${rule.offsetDays}). Change one.`, {
        [field('offsetDays')]: 'Already used.',
      });
    offsets.add(rule.offsetDays);
    if (
      rule.repeatEveryDays !== null &&
      (!Number.isInteger(rule.repeatEveryDays) || rule.repeatEveryDays < 1 || rule.repeatEveryDays > 365)
    )
      throw invalid(`Reminder ${index + 1}: repeat every 1 to 365 days.`, {
        [field('repeatEveryDays')]: '1 to 365.',
      });
    if (
      rule.maxCount !== null &&
      (!Number.isInteger(rule.maxCount) || rule.maxCount < 1 || rule.maxCount > 20)
    )
      throw invalid(`Reminder ${index + 1}: send it 1 to 20 times.`, { [field('maxCount')]: '1 to 20.' });
    if (rule.subject.trim() === '' || rule.subject.length > 300)
      throw invalid(`Reminder ${index + 1} needs a subject.`, { [field('subject')]: 'Needed.' });
    if (rule.body.trim() === '' || rule.body.length > 4000)
      throw invalid(`Reminder ${index + 1} needs its wording.`, { [field('body')]: 'Needed.' });
  });
  await db.transaction(async (tx) => {
    const before = await readRules(tx, ctx.orgId);
    await tx.execute(
      sql`update ledger.settings set reminders_enabled = ${input.enabled}, promise_grace_days = ${input.graceDays}, version = version + 1, updated_at = now() where org_id = ${ctx.orgId}::uuid`,
    );
    await tx.execute(sql`delete from ledger.reminder_rules where org_id = ${ctx.orgId}::uuid`);
    for (const rule of input.rules) {
      await tx.execute(
        sql`insert into ledger.reminder_rules (org_id, offset_days, repeat_every_days, max_count, subject, body, active)
            values (${ctx.orgId}::uuid, ${rule.offsetDays}, ${rule.repeatEveryDays}, ${rule.maxCount}, ${rule.subject.trim()}, ${rule.body.trim()}, ${rule.active})`,
      );
    }
    await logActivity(tx, ctx, {
      verb: 'settings.changed',
      entityType: 'reminders',
      before: {
        rules: before.map((rule) => ({
          offsetDays: rule.offsetDays,
          repeatEveryDays: rule.repeatEveryDays,
          active: rule.active,
        })),
      },
      after: {
        enabled: input.enabled,
        graceDays: input.graceDays,
        rules: input.rules.map((rule) => ({
          offsetDays: rule.offsetDays,
          repeatEveryDays: rule.repeatEveryDays,
          active: rule.active,
        })),
      },
    });
  });
});
