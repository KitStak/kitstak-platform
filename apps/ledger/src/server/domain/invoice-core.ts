/**
 * The shared steps of invoices and credit notes (docs/ledger/SPEC.md 4.5): checking and stamping
 * lines, resolving terms and the due date, writing the header and lines, taking a number, and the
 * closed month check. Every step runs inside the caller's write transaction. Rights are the
 * caller's job (invoices.ts, invoice-posting.ts, recurring.ts).
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import type { Transaction } from '@/server/db';
import { invoiceLines, invoices } from '@/server/db/schema';
import { scoped } from '@/server/db/scope';
import { DomainError, conflict, invalid, notFound } from '@/server/errors';
import { documentTotals, lineProblem, stampLine, type DocumentTotals } from '@/lib/calc/invoice-math';
import { dueDateFor } from '@/lib/calc/terms';
import { discountFromRef, discountLines, discountWords, type DiscountInput } from '@/lib/calc/discount';
import { isIsoDate } from '@/lib/dates';
import type { InvoiceKind, InvoiceStatus, TermsKind } from '@/lib/ledger-enums';
import { inCentsBounds, type Cents } from '@/lib/money';
import { assertSingleLines, actorUserId, isUuid, textOrNull, type DomainContext } from './_shared';
import { nextNumber } from './numbering';
import { closedMonthMessage } from './posting-rules';

export const MAX_INVOICE_LINES = 500;

export interface InvoiceLineInput {
  readonly itemId: string | null;
  readonly description: string;
  readonly quantity: string;
  readonly unitPrice: string;
  /** The line's income account. Left out, the item's account. */
  readonly accountId: string | null;
  /** Null when the line is not taxed. */
  readonly taxRateId: string | null;
  readonly serviceDate: string | null;
  /** The line's own source key (`wms:line:<id>`, `pulse:job:<id>`), kept across draft saves. */
  readonly sourceRef?: string | null;
  /** The Pulse job this line bills. */
  readonly pulseJobId?: string | null;
  /** True when the amount comes from the source app and is changed there, not here. */
  readonly amountFromSource?: boolean;
}

export interface InvoiceInput {
  readonly customerId: string;
  readonly issueDate: string;
  readonly termsId: string | null;
  /** A typed due date wins over the terms (4.5.3). */
  readonly dueDate: string | null;
  readonly poNumber: string | null;
  readonly memo: string | null;
  readonly internalNote: string | null;
  readonly lines: readonly InvoiceLineInput[];
  /** A discount under the subtotal (4.5.4): stored as negative lines on the Credits and discounts account, one per tax rate. */
  readonly discount?: DiscountInput | null;
}

export interface PreparedLine {
  readonly position: number;
  readonly itemId: string | null;
  readonly description: string;
  readonly quantity: string;
  readonly unitPrice: string;
  readonly accountId: string;
  readonly taxRateId: string | null;
  readonly rateMillionths: number | null;
  readonly taxAccountId: string | null;
  readonly amountCents: Cents;
  readonly taxCents: Cents;
  readonly serviceDate: string | null;
  readonly sourceRef: string | null;
  readonly pulseJobId: string | null;
  readonly amountFromSource: boolean;
}

export interface PreparedDocument {
  readonly customerId: string;
  readonly issueDate: string;
  readonly dueDate: string;
  readonly termsId: string | null;
  readonly poNumber: string | null;
  readonly memo: string | null;
  readonly internalNote: string | null;
  readonly currency: string;
  readonly subtotalCents: Cents;
  readonly taxCents: Cents;
  readonly totalCents: Cents;
  readonly lines: readonly PreparedLine[];
}

/** The header row a posting step reads, locked FOR UPDATE. */
export interface InvoiceHead {
  readonly id: string;
  readonly kind: InvoiceKind;
  readonly number: string | null;
  readonly status: InvoiceStatus;
  readonly customerId: string;
  readonly customerName: string;
  readonly issueDate: string;
  readonly dueDate: string | null;
  readonly totalCents: Cents;
  readonly subtotalCents: Cents;
  readonly taxCents: Cents;
  readonly appliedCents: Cents;
  readonly creditedCents: Cents;
  readonly writtenOffCents: Cents;
  readonly balanceCents: Cents;
  readonly sendCount: number;
  readonly postingSeq: number;
  readonly lastEntryId: string | null;
  readonly creditForInvoiceId: string | null;
  readonly isSample: boolean;
  readonly version: number;
}

type HeadRow = {
  id: string;
  kind: InvoiceKind;
  number: string | null;
  status: InvoiceStatus;
  customer_id: string;
  customer_name: string;
  issue_date: string;
  due_date: string | null;
  total_cents: string;
  subtotal_cents: string;
  tax_cents: string;
  applied_cents: string;
  credited_cents: string;
  written_off_cents: string;
  balance_cents: string;
  send_count: number;
  posting_seq: number;
  last_entry_id: string | null;
  credit_for_invoice_id: string | null;
  is_sample: boolean;
  version: number;
};

/** Locks one live invoice or credit note row and reads it. NOT_FOUND when it is not in the workspace. */
export const lockInvoice = scoped(async function lockInvoice(
  tx: Transaction,
  ctx: DomainContext,
  id: string,
): Promise<InvoiceHead> {
  if (!isUuid(id)) throw notFound('That invoice');
  const result = await tx.execute<HeadRow>(
    sql`select i.id, i.kind, i.number, i.status, i.customer_id, coalesce(i.bill_to_name, c.name) as customer_name, i.issue_date::text, i.due_date::text,
               i.total_cents::text, i.subtotal_cents::text, i.tax_cents::text, i.applied_cents::text, i.credited_cents::text,
               i.written_off_cents::text, i.balance_cents::text, i.send_count, i.posting_seq, i.last_entry_id, i.credit_for_invoice_id, i.is_sample, i.version
          from ledger.invoices i join core.customers c on c.id = i.customer_id
         where i.org_id = ${ctx.orgId}::uuid and i.id = ${id}::uuid and i.deleted_at is null
           for update of i`,
  );
  const row = result.rows[0];
  if (!row) throw notFound('That invoice');
  return {
    id: row.id,
    kind: row.kind,
    number: row.number,
    status: row.status,
    customerId: row.customer_id,
    customerName: row.customer_name,
    issueDate: row.issue_date,
    dueDate: row.due_date,
    totalCents: BigInt(row.total_cents),
    subtotalCents: BigInt(row.subtotal_cents),
    taxCents: BigInt(row.tax_cents),
    appliedCents: BigInt(row.applied_cents),
    creditedCents: BigInt(row.credited_cents),
    writtenOffCents: BigInt(row.written_off_cents),
    balanceCents: BigInt(row.balance_cents),
    sendCount: row.send_count,
    postingSeq: row.posting_seq,
    lastEntryId: row.last_entry_id,
    creditForInvoiceId: row.credit_for_invoice_id,
    isSample: row.is_sample,
    version: row.version,
  };
}, 1);

/** The house sentence when a date sits in a closed month (4.4, 4.11). */
export const assertMonthOpen = scoped(async function assertMonthOpen(
  tx: Transaction,
  ctx: DomainContext,
  date: string,
  message?: string,
): Promise<void> {
  const result = await tx.execute<{ month: string }>(
    sql`select to_char(period_month, 'YYYY-MM') as month from ledger.periods
         where org_id = ${ctx.orgId}::uuid and status = 'closed' and period_month = date_trunc('month', ${date}::date)::date limit 1`,
  );
  const month = result.rows[0]?.month;
  if (month) throw new DomainError('CONFLICT', message ?? closedMonthMessage(month));
}, 1);

interface CustomerFacts {
  readonly name: string;
  readonly termsId: string | null;
  readonly billingEmails: readonly string[];
}

export const customerFacts = scoped(async function customerFacts(
  tx: Transaction,
  ctx: DomainContext,
  customerId: string,
): Promise<CustomerFacts> {
  if (!isUuid(customerId)) throw invalid('Pick a customer.', { customerId: 'Pick a customer.' });
  const result = await tx.execute<{ name: string; terms_id: string | null; billing_emails: string[] | null }>(
    sql`select c.name, p.terms_id, p.billing_emails from core.customers c
          left join ledger.customer_profiles p on p.org_id = c.org_id and p.customer_id = c.id
         where c.org_id = ${ctx.orgId}::uuid and c.id = ${customerId}::uuid and c.deleted_at is null`,
  );
  const row = result.rows[0];
  if (!row) throw invalid('That customer is not in this workspace.', { customerId: 'Pick a customer.' });
  return { name: row.name, termsId: row.terms_id, billingEmails: row.billing_emails ?? [] };
}, 1);

/**
 * Copies who the invoice is made out to onto the invoice (AF-32, 0018): the customer code, name,
 * invoice contact, billing address and invoice emails as they are now. Called when a draft is sent,
 * marked as sent or issued, so later customer edits never rewrite the header of a sent invoice.
 */
export const takeBillTo = scoped(async function takeBillTo(
  tx: Transaction,
  ctx: DomainContext,
  invoiceId: string,
): Promise<void> {
  // The copy of an issued invoice is locked in the database (0032, KL011); this is the one writer.
  await tx.execute(sql`select set_config('ledger.retake_bill_to', 'on', true)`);
  await tx.execute(
    sql`update ledger.invoices i
           set bill_to_code = c.code, bill_to_name = c.name, bill_to_contact = p.billing_contact_name,
               bill_to_emails = coalesce(p.billing_emails, '{}'::text[]), bill_to_address = p.billing_address
          from core.customers c
          left join ledger.customer_profiles p on p.org_id = c.org_id and p.customer_id = c.id
         where i.org_id = ${ctx.orgId}::uuid and i.id = ${invoiceId}::uuid and c.org_id = i.org_id and c.id = i.customer_id`,
  );
  await tx.execute(sql`select set_config('ledger.retake_bill_to', 'off', true)`);
}, 1);

type TermsRow = { id: string; kind: TermsKind; days: number | null; day_of_month: number | null };

async function resolveTerms(
  tx: Transaction,
  orgId: string,
  wanted: string | null,
  customerTerms: string | null,
): Promise<TermsRow | null> {
  if (wanted !== null) {
    if (!isUuid(wanted)) throw invalid('Pick the terms again.', { termsId: 'Pick the terms again.' });
    const found = await tx.execute<TermsRow>(
      sql`select id, kind, days, day_of_month from ledger.terms where org_id = ${orgId}::uuid and id = ${wanted}::uuid`,
    );
    if (!found.rows[0])
      throw invalid('Those terms are not in this workspace.', { termsId: 'Pick the terms again.' });
    return found.rows[0];
  }
  const fallback = await tx.execute<TermsRow>(
    sql`select t.id, t.kind, t.days, t.day_of_month from ledger.terms t
         where t.org_id = ${orgId}::uuid and t.active
           and t.id = coalesce(${customerTerms}::uuid, (select default_terms_id from ledger.settings where org_id = ${orgId}::uuid))`,
  );
  return fallback.rows[0] ?? null;
}

type ItemRow = { id: string; name: string; account_id: string };
type AccountRow = { id: string; type: string; archived: boolean };
type RateRow = { id: string; rate_millionths: number; account_id: string; archived: boolean };

const ids = (values: readonly (string | null)[]): string[] => [
  ...new Set(values.filter((value): value is string => value !== null && isUuid(value))),
];

/**
 * Checks and stamps the lines (4.2, 4.5.4): each line's income account (the item's when left out),
 * its tax rate (an archived rate only when the document already used it), the bounds, and the
 * amounts rounded once per line.
 */
export const prepareLines = scoped(async function prepareLines(
  tx: Transaction,
  ctx: DomainContext,
  lines: readonly InvoiceLineInput[],
  keepRateIds: readonly string[] = [],
): Promise<PreparedLine[]> {
  if (lines.length > MAX_INVOICE_LINES) throw invalid(`An invoice has ${MAX_INVOICE_LINES} lines at most.`);
  const itemIds = ids(lines.map((line) => line.itemId));
  const itemRows = itemIds.length
    ? (
        await tx.execute<ItemRow>(
          sql`select id, name, account_id from ledger.items where org_id = ${ctx.orgId}::uuid and id in (${sql.join(
            itemIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`,
        )
      ).rows
    : [];
  const itemById = new Map(itemRows.map((row) => [row.id, row]));
  const accountIds = ids([...lines.map((line) => line.accountId), ...itemRows.map((row) => row.account_id)]);
  const accountRows = accountIds.length
    ? (
        await tx.execute<AccountRow>(
          sql`select id, type, archived_at is not null as archived from ledger.accounts where org_id = ${ctx.orgId}::uuid and id in (${sql.join(
            accountIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`,
        )
      ).rows
    : [];
  const accountById = new Map(accountRows.map((row) => [row.id, row]));
  const rateIds = ids(lines.map((line) => line.taxRateId));
  const rateRows = rateIds.length
    ? (
        await tx.execute<RateRow>(
          sql`select id, rate_millionths, account_id, (archived_at is not null or not active) as archived from ledger.tax_rates where org_id = ${ctx.orgId}::uuid and id in (${sql.join(
            rateIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`,
        )
      ).rows
    : [];
  const rateById = new Map(rateRows.map((row) => [row.id, row]));
  const keep = new Set(keepRateIds);

  return lines.map((line, index) => {
    const n = index + 1;
    const field = (name: string) => `lines.${index}.${name}`;
    const item = line.itemId ? itemById.get(line.itemId) : undefined;
    if (line.itemId && !item)
      throw invalid(`Line ${n}: that item is not in this workspace.`, {
        [field('itemId')]: 'Pick the item again.',
      });
    const accountId = line.accountId ?? item?.account_id ?? null;
    if (!accountId)
      throw invalid(`Line ${n}: pick an item or an income account.`, {
        [field('accountId')]: 'Pick an income account.',
      });
    const account = accountById.get(accountId);
    if (!account || account.archived)
      throw invalid(`Line ${n}: that account is not in your chart of accounts.`, {
        [field('accountId')]: 'Pick an income account.',
      });
    if (account.type !== 'revenue')
      throw invalid(`Line ${n}: an invoice line goes to an income account.`, {
        [field('accountId')]: 'Pick an income account.',
      });
    const problem = lineProblem(line.quantity, line.unitPrice);
    if (problem) throw invalid(`Line ${n}: ${problem}`, { [field('quantity')]: problem });
    let rate: RateRow | undefined;
    if (line.taxRateId) {
      rate = rateById.get(line.taxRateId);
      if (!rate)
        throw invalid(`Line ${n}: that tax rate is not in this workspace.`, {
          [field('taxRateId')]: 'Pick the rate again.',
        });
      if (rate.archived && !keep.has(rate.id))
        throw invalid(`Line ${n}: that tax rate is archived. Pick a current rate.`, {
          [field('taxRateId')]: 'Pick a current rate.',
        });
    }
    const description = line.description.trim() || item?.name || '';
    if (description === '')
      throw invalid(`Line ${n} needs a description.`, { [field('description')]: 'Needed.' });
    if (description.length > 1000)
      throw invalid(`Line ${n}: the description is too long.`, { [field('description')]: 'Too long.' });
    if (line.serviceDate !== null && !isIsoDate(line.serviceDate))
      throw invalid(`Line ${n}: the service date is not a date.`, { [field('serviceDate')]: 'Not a date.' });
    const rateMillionths = rate ? rate.rate_millionths : null;
    const stamped = stampLine({ quantity: line.quantity, unitPrice: line.unitPrice, rateMillionths });
    if (!inCentsBounds(stamped.amountCents) || !inCentsBounds(stamped.taxCents))
      throw invalid(`Line ${n}: the amount is too large.`, { [field('quantity')]: 'Too large.' });
    return {
      position: index,
      itemId: item?.id ?? null,
      description,
      quantity: line.quantity.trim(),
      unitPrice: line.unitPrice.trim(),
      accountId,
      taxRateId: rate?.id ?? null,
      rateMillionths,
      taxAccountId: rate?.account_id ?? null,
      amountCents: stamped.amountCents,
      taxCents: stamped.taxCents,
      serviceDate: line.serviceDate,
      sourceRef: textOrNull(line.sourceRef ?? null)?.slice(0, 200) ?? null,
      pulseJobId: line.pulseJobId && isUuid(line.pulseJobId) ? line.pulseJobId : null,
      amountFromSource: line.amountFromSource === true && Boolean(line.sourceRef),
    };
  });
}, 1);

/** The document totals, refused with a field when they pass the bounds of 4.2. */
export function boundedTotals(
  lines: readonly Pick<PreparedLine, 'amountCents' | 'taxCents'>[],
): DocumentTotals {
  const totals = documentTotals(lines);
  if (
    !inCentsBounds(totals.subtotalCents) ||
    !inCentsBounds(totals.taxCents) ||
    !inCentsBounds(totals.totalCents)
  )
    throw invalid('The total is too large.', { lines: 'The total is too large.' });
  return totals;
}

/** Checks the header, resolves terms and the due date, and stamps the lines. */
export const prepareDocument = scoped(async function prepareDocument(
  tx: Transaction,
  ctx: DomainContext,
  input: InvoiceInput,
  keepRateIds: readonly string[] = [],
): Promise<PreparedDocument> {
  if (!isIsoDate(input.issueDate)) throw invalid('Give the invoice date.', { issueDate: 'Not a date.' });
  if (input.dueDate !== null && !isIsoDate(input.dueDate))
    throw invalid('The due date is not a date.', { dueDate: 'Not a date.' });
  if (input.dueDate !== null && input.dueDate < input.issueDate)
    throw invalid('The due date is on or after the invoice date.', {
      dueDate: 'On or after the invoice date.',
    });
  assertSingleLines({ poNumber: input.poNumber });
  const customer = await customerFacts(tx, ctx, input.customerId);
  const terms = await resolveTerms(tx, ctx.orgId, input.termsId, customer.termsId);
  const itemLines = await prepareLines(
    tx,
    ctx,
    input.lines.filter((line) => !discountFromRef(line.sourceRef)),
    keepRateIds,
  );
  const lines = input.discount
    ? [...itemLines, ...(await prepareDiscount(tx, ctx, itemLines, input.discount))]
    : itemLines;
  const totals = boundedTotals(lines);
  const settings = await tx.execute<{ currency: string }>(
    sql`select currency from ledger.settings where org_id = ${ctx.orgId}::uuid`,
  );
  if (!settings.rows[0]?.currency) throw invalid('Complete Ledger setup before creating a document.');
  return {
    customerId: input.customerId,
    issueDate: input.issueDate,
    dueDate: dueDateFor(
      terms ? { kind: terms.kind, days: terms.days, dayOfMonth: terms.day_of_month } : null,
      input.issueDate,
      input.dueDate,
    ),
    termsId: terms?.id ?? null,
    poNumber: textOrNull(input.poNumber)?.slice(0, 100) ?? null,
    memo: textOrNull(input.memo)?.slice(0, 2000) ?? null,
    internalNote: textOrNull(input.internalNote)?.slice(0, 2000) ?? null,
    currency: settings.rows[0].currency,
    ...totals,
    lines,
  };
}, 1);

/** The negative discount lines for `discount` over the stamped item lines, on the Credits and discounts account. */
async function prepareDiscount(
  tx: Transaction,
  ctx: DomainContext,
  itemLines: readonly PreparedLine[],
  discount: DiscountInput,
): Promise<PreparedLine[]> {
  let made;
  try {
    made = discountLines(
      itemLines.map((line) => ({ amountCents: line.amountCents, taxRateId: line.taxRateId })),
      discount,
    );
  } catch (error) {
    if (error instanceof RangeError) throw invalid(error.message, { discount: error.message });
    throw error;
  }
  if (made.length === 0) return [];
  const account = await tx.execute<{ id: string }>(
    sql`select id from ledger.accounts where org_id = ${ctx.orgId}::uuid and type = 'revenue' and is_contra and archived_at is null order by number limit 1`,
  );
  const accountId = account.rows[0]?.id;
  if (!accountId)
    throw invalid(
      'A discount goes to a Credits and discounts income account. Add one in Settings, Chart of accounts (mark it as taking money off income).',
      { discount: 'No discounts account.' },
    );
  const rateOf = new Map(itemLines.map((line) => [line.taxRateId ?? '', line]));
  const words = discountWords(discount);
  return made.map((line, index) => {
    const like = rateOf.get(line.taxRateId ?? '');
    const rateMillionths = like?.rateMillionths ?? null;
    const stamped = stampLine({ quantity: line.quantity, unitPrice: line.unitPrice, rateMillionths });
    return {
      position: itemLines.length + index,
      itemId: null,
      description:
        made.length === 1
          ? words
          : `${words} on ${line.taxRateId ? `lines taxed at ${like?.rateMillionths !== null && like?.rateMillionths !== undefined ? `${like.rateMillionths / 10_000}%` : 'their rate'}` : 'untaxed lines'}`,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      accountId,
      taxRateId: line.taxRateId,
      rateMillionths,
      taxAccountId: like?.taxAccountId ?? null,
      amountCents: stamped.amountCents,
      taxCents: stamped.taxCents,
      serviceDate: null,
      sourceRef: line.sourceRef,
      pulseJobId: null,
      amountFromSource: false,
    };
  });
}

export interface DraftSource {
  readonly source?: 'manual' | 'recurring' | 'csv' | 'sample' | 'wms' | 'pulse' | 'program';
  readonly sourceRef?: string | null;
  readonly recurringInvoiceId?: string | null;
  readonly creditForInvoiceId?: string | null;
  readonly isSample?: boolean;
}

/** Inserts a draft header and its lines. Returns null when a draft with the same `sourceRef` exists (a retried run). */
export const insertDraft = scoped(async function insertDraft(
  tx: Transaction,
  ctx: DomainContext,
  kind: InvoiceKind,
  doc: PreparedDocument,
  from: DraftSource = {},
): Promise<string | null> {
  const by = actorUserId(ctx);
  const [row] = await tx
    .insert(invoices)
    .values({
      orgId: ctx.orgId,
      kind,
      status: 'draft',
      customerId: doc.customerId,
      issueDate: doc.issueDate,
      dueDate: doc.dueDate,
      termsId: doc.termsId,
      poNumber: doc.poNumber,
      memo: doc.memo,
      internalNote: doc.internalNote,
      currency: doc.currency,
      subtotalCents: doc.subtotalCents,
      taxCents: doc.taxCents,
      totalCents: doc.totalCents,
      balanceCents: doc.totalCents,
      creditForInvoiceId: from.creditForInvoiceId ?? null,
      recurringInvoiceId: from.recurringInvoiceId ?? null,
      source: from.source ?? 'manual',
      sourceRef: from.sourceRef ?? null,
      isSample: from.isSample ?? false,
      createdBy: by,
      updatedBy: by,
    })
    .onConflictDoNothing()
    .returning({ id: invoices.id });
  if (!row) return null;
  await writeLines(tx, ctx, row.id, doc.lines);
  return row.id;
}, 1);

/**
 * Keeps the source of each line across a draft save. The form sends lines without their source
 * key, so a line keeps the source of the line it replaces when the description is the same. A line
 * whose amount comes from the source app (a warehouse bill line) keeps its quantity and price: the
 * price is changed in that app, and Ledger picks up the change.
 */
export const keepSourceLines = scoped(async function keepSourceLines(
  tx: Transaction,
  ctx: DomainContext,
  invoiceId: string,
  lines: readonly InvoiceLineInput[],
): Promise<InvoiceLineInput[]> {
  const result = await tx.execute<{
    description: string;
    quantity: string;
    unit_price: string;
    source_ref: string;
    pulse_job_id: string | null;
    amount_from_source: boolean;
  }>(
    sql`select description, quantity::text as quantity, unit_price::text as unit_price, source_ref, pulse_job_id::text as pulse_job_id, amount_from_source
          from ledger.invoice_lines where org_id = ${ctx.orgId}::uuid and invoice_id = ${invoiceId}::uuid and source_ref is not null and source_ref not like 'discount:%' order by position`,
  );
  if (result.rows.length === 0) return [...lines];
  const byDescription = new Map(result.rows.map((row) => [row.description.trim(), row]));
  const same = (a: string, b: string) => Number(a) === Number(b);
  return lines.map((line, index) => {
    if (line.sourceRef) return line;
    const was = byDescription.get(line.description.trim());
    if (!was) return line;
    if (
      was.amount_from_source &&
      (!same(was.quantity, line.quantity) || !same(was.unit_price, line.unitPrice))
    ) {
      throw invalid(
        `Line ${index + 1} comes from the warehouse bill. Change its price in WMS, and Ledger picks up the change.`,
        { [`lines.${index}.unitPrice`]: 'Set by the warehouse bill.' },
      );
    }
    return {
      ...line,
      sourceRef: was.source_ref,
      pulseJobId: line.pulseJobId ?? was.pulse_job_id,
      amountFromSource: was.amount_from_source,
    };
  });
}, 1);

/** Replaces the lines of one invoice with stamped lines. */
export const writeLines = scoped(async function writeLines(
  tx: Transaction,
  ctx: DomainContext,
  invoiceId: string,
  lines: readonly PreparedLine[],
): Promise<void> {
  await tx.execute(
    sql`delete from ledger.invoice_lines where org_id = ${ctx.orgId}::uuid and invoice_id = ${invoiceId}::uuid`,
  );
  if (lines.length === 0) return;
  await tx.insert(invoiceLines).values(
    lines.map((line) => ({
      orgId: ctx.orgId,
      invoiceId,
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
      serviceDate: line.serviceDate,
      sourceRef: line.sourceRef,
      pulseJobId: line.pulseJobId,
      amountFromSource: line.amountFromSource,
    })),
  );
}, 1);

/** Writes a new header (money fields, dates and customer) on an existing row and bumps its version. */
export const writeHeader = scoped(async function writeHeader(
  tx: Transaction,
  ctx: DomainContext,
  id: string,
  doc: PreparedDocument,
  version: number | null,
): Promise<void> {
  const result = await tx.execute(
    sql`update ledger.invoices set customer_id = ${doc.customerId}::uuid, issue_date = ${doc.issueDate}::date, due_date = ${doc.dueDate}::date,
               terms_id = ${doc.termsId}::uuid, po_number = ${doc.poNumber}, memo = ${doc.memo}, internal_note = ${doc.internalNote},
               subtotal_cents = ${doc.subtotalCents.toString()}::bigint, tax_cents = ${doc.taxCents.toString()}::bigint, total_cents = ${doc.totalCents.toString()}::bigint,
               balance_cents = ${doc.totalCents.toString()}::bigint - applied_cents - credited_cents - written_off_cents,
               version = version + 1, updated_by = ${actorUserId(ctx)}::uuid, updated_at = now()
         where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid ${version === null ? sql`` : sql`and version = ${version}`}`,
  );
  if ((result.rowCount ?? 0) === 0) throw conflict('Someone else changed this invoice. Here is the new one.');
}, 1);

/**
 * The next invoice or credit note number, taken inside the posting transaction so a rolled back
 * send leaves no gap (4.5.2). A number already used by an imported invoice is skipped.
 */
export const takeDocumentNumber = scoped(async function takeDocumentNumber(
  tx: Transaction,
  ctx: DomainContext,
  kind: InvoiceKind,
): Promise<string> {
  for (let tries = 0; tries < 1000; tries += 1) {
    const number = await nextNumber(tx, ctx, kind === 'invoice' ? 'invoice' : 'credit_note');
    const taken = await tx.execute(
      sql`select 1 from ledger.invoices where org_id = ${ctx.orgId}::uuid and kind = ${kind} and lower(number) = lower(${number}) and deleted_at is null limit 1`,
    );
    if (taken.rows.length === 0) return number;
  }
  throw conflict(
    'Every nearby number is already used. Open Settings, Numbering, and move the next number past them.',
  );
}, 1);

/** The stored lines as the posting rules read them. */
export const postingLines = scoped(async function postingLines(
  tx: Transaction,
  ctx: DomainContext,
  invoiceId: string,
) {
  const result = await tx.execute<{
    account_id: string;
    amount_cents: string;
    tax_cents: string;
    tax_rate_id: string | null;
    tax_account_id: string | null;
    pulse_job_id: string | null;
  }>(
    sql`select l.account_id, l.amount_cents::text, l.tax_cents::text, l.tax_rate_id, r.account_id as tax_account_id, l.pulse_job_id
          from ledger.invoice_lines l left join ledger.tax_rates r on r.org_id = l.org_id and r.id = l.tax_rate_id
         where l.org_id = ${ctx.orgId}::uuid and l.invoice_id = ${invoiceId}::uuid order by l.position`,
  );
  return result.rows.map((row) => ({
    accountId: row.account_id,
    amountCents: BigInt(row.amount_cents),
    taxCents: BigInt(row.tax_cents),
    taxRateId: row.tax_rate_id,
    taxAccountId: row.tax_account_id,
    pulseJobId: row.pulse_job_id,
  }));
}, 1);

/** The tax rates a document's lines already use (kept even when archived since). */
export const ratesInUse = scoped(async function ratesInUse(
  tx: Transaction,
  ctx: DomainContext,
  invoiceId: string,
): Promise<string[]> {
  const result = await tx.execute<{ id: string }>(
    sql`select distinct tax_rate_id as id from ledger.invoice_lines where org_id = ${ctx.orgId}::uuid and invoice_id = ${invoiceId}::uuid and tax_rate_id is not null`,
  );
  return result.rows.map((row) => row.id);
}, 1);

/** The words for a kind: "invoice" or "credit note". */
export const kindWord = (kind: InvoiceKind): string => (kind === 'invoice' ? 'invoice' : 'credit note');
