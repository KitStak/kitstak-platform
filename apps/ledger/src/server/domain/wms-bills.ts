/**
 * Warehouse bills become Ledger invoice drafts (docs/ledger/SPEC.md 9.3).
 *
 * WMS sends an approved bill with "Send to Ledger", which leaves a `wms_bill_sent` note in
 * `ledger.bridge_events`; every later change to the bill (approved, moved back to Draft,
 * recalculated, canceled, deleted) leaves `wms_bill_changed` in the same transaction as the change
 * (F-119). Ledger takes the notes in on the cron tick and when someone opens the invoice list, and
 * with "Draft invoices from approved bills" on (`wms_auto_draft`) it drafts every approved bill not
 * yet on an invoice.
 *
 * A draft carries the bill's exact amounts: one line per consolidated bill line (detail lines are
 * left out), quantity 1 at the line's adjusted price, so the invoice total equals the bill total to
 * the cent. The issue date is the bill's period end. Each line keeps `wms:line:<id>` and its amount
 * belongs to WMS (`amount_from_source`). The invoice is `wms:bill:<id>`, so a retried run never
 * makes a second draft.
 *
 * A change reads the bill as it is now (the latest state wins), for the invoice Ledger holds:
 *   bill approved           the draft is redrawn from the bill's current amounts
 *   bill back in Draft      the draft stays but waits for the bill (`source_flag`); it cannot be sent
 *   bill canceled, deleted  the draft is deleted
 *   any change, sent        the invoice is never changed: it is flagged with the bill number and what
 *                           changed, listed under Connected apps and on Home, until a person marks it
 *                           handled (after a credit note or a new invoice)
 * A bill on no invoice is left alone by a change. Sending a draft from WMS also checks the bill live
 * (`holdWmsBillForSend`, `wmsSendBlock`), so a change Ledger has not taken in yet still stops the send.
 *
 * Where the bills are (`findWarehouse`): a workspace with no warehouse (no `core.wms_tenants` row)
 * has none, and a note for it is done. A warehouse Ledger may not read now (WMS in view only or not in
 * the plan, or its entitlement could not be read) leaves the note pending without spending a try, so
 * it runs when WMS is back. Any other failed read throws: the note is tried again and parked after
 * five tries. Only take in runs, and only with Ledger itself in full access (view only changes
 * nothing).
 *
 * WMS schemas have no Ledger policy (the plain role has no grant on them), so the reads run
 * `asSystem` with this workspace's own schema (`core.wms_tenants`) and its own org filter. Ledger
 * never writes a warehouse schema.
 */
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import { findWmsTenantSchema, isWmsSchemaName, wmsTable } from '@kitstak/db/wms-tenants';
import { db, type Executor, type Transaction } from '@/server/db';
import { asSystem, scoped, withOrg } from '@/server/db/scope';
import { conflict, notFound } from '@/server/errors';
import { formatCents } from '@/lib/money';
import { orgLedgerAccess, orgWmsAccess } from '@/server/entitlements';
import { requireRight } from './access';
import { logActivity } from './activity';
import { insertDraft, prepareDocument, writeHeader, writeLines, type InvoiceLineInput } from './invoice-core';
import { isUuid, type DomainContext } from './_shared';

const MAX_EVENTS = 50;
const MAX_AUTO = 50;

export interface WmsBillLine {
  readonly id: string;
  readonly operationType: string;
  readonly feeName: string;
  readonly priceText: string;
}

export interface WmsBill {
  readonly id: string;
  readonly billNumber: string | null;
  readonly customerId: string | null;
  readonly periodStart: string | null;
  readonly periodEnd: string;
  /** `Draft`, `Approved` or `Canceled` in WMS. */
  readonly status: string;
  readonly approved: boolean;
  readonly totalCents: bigint;
  readonly lines: readonly WmsBillLine[];
}

/**
 * A bill as Ledger finds it: there, gone from a warehouse that is there, no warehouse at all, or a
 * warehouse Ledger may not read now (WMS view only or not in the plan).
 */
type WmsBillState =
  | { readonly kind: 'found'; readonly bill: WmsBill }
  | { readonly kind: 'missing' }
  | { readonly kind: 'no_wms' }
  | { readonly kind: 'unavailable' };

export type DraftResult =
  | { readonly kind: 'drafted'; readonly invoiceId: string }
  | { readonly kind: 'redrawn'; readonly invoiceId: string }
  | { readonly kind: 'waiting'; readonly invoiceId: string }
  | { readonly kind: 'flagged'; readonly invoiceId: string }
  | { readonly kind: 'removed'; readonly invoiceId: string }
  | { readonly kind: 'already'; readonly invoiceId: string }
  | { readonly kind: 'skipped'; readonly reason: string }
  /** WMS is not open to Ledger now: nothing changed, and the note waits for it. */
  | { readonly kind: 'deferred'; readonly reason: string };

/** What WMS said changed (`payload.changes` of the note), oldest first. */
export type WmsBillChange = 'approved' | 'moved_to_draft' | 'recalculated' | 'canceled' | 'deleted';
const CHANGE_WORDS: Readonly<Record<WmsBillChange, string>> = {
  approved: 'approved',
  moved_to_draft: 'moved back to Draft',
  recalculated: 'recalculated',
  canceled: 'canceled',
  deleted: 'deleted',
};

export interface WmsChangeNote {
  readonly billNumber: string | null;
  readonly changes: readonly WmsBillChange[];
}

const NO_NOTE: WmsChangeNote = { billNumber: null, changes: [] };

/** The bill number and the changes a note carries; anything else in the payload is ignored. */
export function changeNoteOf(payload: unknown): WmsChangeNote {
  const body = (payload ?? {}) as { billNumber?: unknown; changes?: unknown };
  const billNumber =
    typeof body.billNumber === 'string' && body.billNumber.trim()
      ? body.billNumber.trim().slice(0, 64)
      : null;
  const changes = Array.isArray(body.changes)
    ? body.changes
        .map((entry) => (entry as { change?: unknown } | null)?.change)
        .filter((change): change is WmsBillChange => typeof change === 'string' && change in CHANGE_WORDS)
    : [];
  return { billNumber, changes };
}

/** "moved back to Draft, recalculated and approved", each change once, in order. */
function changeWords(changes: readonly WmsBillChange[]): string | null {
  const words = [...new Set(changes)].map((change) => CHANGE_WORDS[change]);
  if (words.length === 0) return null;
  if (words.length === 1) return words[0]!;
  return `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

/** A read of this workspace's own warehouse schema, on `on` (a system transaction) or the pool. */
function siblingRead<T extends Record<string, unknown>>(query: SQL, on?: Executor) {
  return asSystem(
    'sibling read: this workspace own warehouse bills, drafted as invoices (WMS schemas have no Ledger policy)',
    () => (on ?? db).execute<T>(query),
  );
}

/** Where this workspace's warehouse bills are. */
type Warehouse =
  | { readonly kind: 'none' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'ready'; readonly schema: string };

/**
 * The workspace's warehouse: `none` without a `core.wms_tenants` row, `unavailable` when `access`
 * is asked for and WMS is not in full access (view only, not in the plan, or the entitlement read
 * failed) or its bill tables are not there yet, else its schema. Throws when a read fails. The send
 * check reads the bill without `access`: a draft from a WMS that went view only still goes out only
 * as the bill says.
 */
async function findWarehouse(ctx: DomainContext, access: boolean): Promise<Warehouse> {
  const exists = await siblingRead<{ ok: boolean }>(
    sql`select to_regclass('core.wms_tenants') is not null as ok`,
  );
  if (!exists.rows[0]?.ok) return { kind: 'none' };
  const schema = await asSystem(
    'sibling read: where this workspace keeps its warehouse bills (core.wms_tenants)',
    () => findWmsTenantSchema(db, ctx.orgId),
  );
  if (!schema || !isWmsSchemaName(schema)) return { kind: 'none' };
  if (access) {
    let level: string;
    try {
      level = await orgWmsAccess({ id: ctx.orgId });
    } catch (error) {
      console.error('[ledger] WMS entitlement read failed', error instanceof Error ? error.message : error);
      return { kind: 'unavailable' };
    }
    if (level !== 'full') return { kind: 'unavailable' };
  }
  const tables = await siblingRead<{ ok: boolean }>(
    sql`select (to_regclass(${`"${schema}"."billing_reports"`}) is not null and to_regclass(${`"${schema}"."billing_report_lines"`}) is not null) as ok`,
  );
  return tables.rows[0]?.ok ? { kind: 'ready', schema } : { kind: 'unavailable' };
}

/**
 * The workspace's warehouse schema when it has a warehouse with bills and WMS in full access, else
 * null. Throws when a read fails.
 */
export const wmsBillSchema = scoped(async function wmsBillSchema(ctx: DomainContext): Promise<string | null> {
  const found = await findWarehouse(ctx, true);
  return found.kind === 'ready' ? found.schema : null;
});

interface LoadOptions {
  /** Ask for WMS in full access (take in, drafting); the send check reads without it. */
  readonly access: boolean;
  /** A system transaction to read on, with the bill row held `FOR SHARE` until it ends. */
  readonly holdOn?: Executor;
}

/**
 * One warehouse bill with its consolidated lines, `missing` when the warehouse is there but the bill
 * is not (deleted, or not this workspace's), `no_wms` without a warehouse, `unavailable` while WMS is
 * not open to Ledger. A failed read throws, so the note that asked is tried again instead of being
 * taken as done.
 */
const loadWmsBill = scoped(async function loadWmsBill(
  ctx: DomainContext,
  billId: string,
  options: LoadOptions = { access: true },
): Promise<WmsBillState> {
  const warehouse = await findWarehouse(ctx, options.access);
  if (warehouse.kind === 'none') return { kind: 'no_wms' };
  if (warehouse.kind === 'unavailable') return { kind: 'unavailable' };
  const schema = warehouse.schema;
  if (!isUuid(billId)) return { kind: 'missing' };
  const head = await siblingRead<{
    id: string;
    bill_number: string | null;
    customer_id: string | null;
    period_start: string | null;
    period_end: string;
    status: string;
    approved: boolean;
    total: string;
  }>(
    sql`select r.id::text as id, r.bill_number, c.id::text as customer_id,
               nullif(left(r.period_start::text, 10), '') as period_start,
               nullif(left(r.period_end::text, 10), '') as period_end,
               r.bill_status as status,
               (r.bill_status = 'Approved' and r.calc_status = 'Successful') as approved,
               round(coalesce(nullif(r.total_price::text, '')::numeric, 0) * 100)::bigint::text as total
          from ${wmsTable(schema, 'billing_reports')} r
          left join core.customers c on c.org_id = ${ctx.orgId}::uuid and c.id::text = r.client_id::text and c.deleted_at is null
         where r.id::text = ${billId}${options.holdOn ? sql` for share of r` : sql``}`,
    options.holdOn,
  );
  const bill = head.rows[0];
  if (!bill || !bill.period_end) return { kind: 'missing' };
  const lines = await siblingRead<{
    id: string;
    operation_type: string | null;
    fee_name: string | null;
    price: string;
  }>(
    sql`select l.id::text as id, l.operation_type, l.fee_name,
               round(coalesce(nullif(l.adjusted_price::text, '')::numeric, nullif(l.total_price::text, '')::numeric, 0), 2)::text as price
          from ${wmsTable(schema, 'billing_report_lines')} l
         where l.report_id::text = ${billId} and not coalesce(l.is_detail, false)
         order by l.operation_type, l.fee_name, l.id`,
    options.holdOn,
  );
  return {
    kind: 'found',
    bill: {
      id: bill.id,
      billNumber: bill.bill_number,
      customerId: bill.customer_id,
      periodStart: bill.period_start,
      periodEnd: bill.period_end,
      status: bill.status,
      approved: bill.approved,
      totalCents: BigInt(bill.total),
      lines: lines.rows
        .filter((line) => Number(line.price) !== 0)
        .map((line) => ({
          id: line.id,
          operationType: (line.operation_type ?? '').trim() || 'Warehouse',
          feeName: (line.fee_name ?? '').trim(),
          priceText: line.price,
        })),
    },
  };
});

/** One warehouse bill with its consolidated lines, or null. Never throws. */
export const readWmsBill = scoped(async function readWmsBill(
  ctx: DomainContext,
  billId: string,
): Promise<WmsBill | null> {
  if (!isUuid(billId)) return null;
  try {
    const state = await loadWmsBill(ctx, billId);
    return state.kind === 'found' ? state.bill : null;
  } catch (error) {
    console.error('[ledger] WMS bill read failed', error instanceof Error ? error.message : error);
    return null;
  }
});

/** WMS writes "Pick & Pack"; the mapping keys say "Pick and Pack". */
const mappingKey = (operationType: string): string =>
  operationType
    .replace(/\s*&\s*/g, ' and ')
    .replace(/\s+/g, ' ')
    .trim();

const billRef = (billId: string) => `wms:bill:${billId}`;
const lineRef = (lineId: string) => `wms:line:${lineId}`;

async function linesFor(tx: Transaction, ctx: DomainContext, bill: WmsBill): Promise<InvoiceLineInput[]> {
  const mapped = await tx.execute<{ key: string; item_id: string }>(
    sql`select key, item_id from ledger.source_mappings where org_id = ${ctx.orgId}::uuid and source = 'wms_operation'`,
  );
  const itemByKey = new Map(mapped.rows.map((row) => [row.key.toLowerCase(), row.item_id]));
  const fallback = await tx.execute<{ id: string }>(
    sql`select id from ledger.accounts where org_id = ${ctx.orgId}::uuid and type = 'revenue' and archived_at is null order by number nulls last, name limit 1`,
  );
  const fallbackAccount = fallback.rows[0]?.id ?? null;
  return bill.lines.map((line) => {
    const itemId = itemByKey.get(mappingKey(line.operationType).toLowerCase()) ?? null;
    return {
      itemId,
      description: line.feeName || line.operationType,
      quantity: '1',
      unitPrice: line.priceText,
      accountId: itemId ? null : fallbackAccount,
      taxRateId: null,
      serviceDate: bill.periodEnd,
      sourceRef: lineRef(line.id),
      pulseJobId: null,
      amountFromSource: true,
    };
  });
}

function memoFor(bill: WmsBill): string {
  const period = bill.periodStart
    ? `${bill.periodStart} through ${bill.periodEnd}`
    : `through ${bill.periodEnd}`;
  return `Warehouse services ${period}${bill.billNumber ? `, WMS bill ${bill.billNumber}` : ''}.`;
}

async function writeSources(
  tx: Transaction,
  ctx: DomainContext,
  invoiceId: string,
  bill: WmsBill,
): Promise<void> {
  await tx.execute(
    sql`update ledger.invoice_sources set active = false, updated_at = now() where org_id = ${ctx.orgId}::uuid and invoice_id = ${invoiceId}::uuid and active`,
  );
  await tx.execute(
    sql`insert into ledger.invoice_sources (org_id, invoice_id, source_type, source_ref, meta)
        values (${ctx.orgId}::uuid, ${invoiceId}::uuid, 'wms_bill', ${billRef(bill.id)}, ${JSON.stringify({ billNumber: bill.billNumber, periodEnd: bill.periodEnd, totalCents: bill.totalCents.toString() })}::jsonb)`,
  );
  for (const line of bill.lines) {
    await tx.execute(
      sql`insert into ledger.invoice_sources (org_id, invoice_id, invoice_line_id, source_type, source_ref, meta)
          select ${ctx.orgId}::uuid, ${invoiceId}::uuid, l.id, 'wms_bill_line', ${lineRef(line.id)},
                 ${JSON.stringify({ lineRef: lineRef(line.id), operationType: line.operationType, billId: bill.id })}::jsonb
            from ledger.invoice_lines l where l.org_id = ${ctx.orgId}::uuid and l.invoice_id = ${invoiceId}::uuid and l.source_ref = ${lineRef(line.id)} limit 1`,
    );
  }
}

interface LiveInvoice {
  readonly id: string;
  readonly status: string;
  readonly number: string | null;
  readonly version: number;
  readonly totalCents: string;
  /** The bill number and total the invoice was last drawn from (its active `wms_bill` source). */
  readonly drawnBillNumber: string | null;
  readonly drawnTotalCents: string | null;
}

async function liveInvoiceFor(
  tx: Transaction,
  ctx: DomainContext,
  billId: string,
): Promise<LiveInvoice | null> {
  const result = await tx.execute<{
    id: string;
    status: string;
    number: string | null;
    version: number;
    total_cents: string;
    bill_number: string | null;
    drawn_total: string | null;
  }>(
    sql`select i.id, i.status, i.number, i.version, i.total_cents::text,
               s.meta ->> 'billNumber' as bill_number, s.meta ->> 'totalCents' as drawn_total
          from ledger.invoices i
          left join lateral (select meta from ledger.invoice_sources s
                              where s.org_id = i.org_id and s.invoice_id = i.id and s.source_type = 'wms_bill' and s.active
                              order by s.created_at desc limit 1) s on true
         where i.org_id = ${ctx.orgId}::uuid and i.source = 'wms' and i.source_ref = ${billRef(billId)} and i.deleted_at is null and i.status <> 'void'
         order by i.created_at desc limit 1 for update of i`,
  );
  const row = result.rows[0];
  return row
    ? {
        id: row.id,
        status: row.status,
        number: row.number,
        version: row.version,
        totalCents: row.total_cents,
        drawnBillNumber: row.bill_number,
        drawnTotalCents: row.drawn_total,
      }
    : null;
}

const billLabel = (billNumber: string | null) => (billNumber ? `WMS bill ${billNumber}` : 'The WMS bill');

/** The sentence a sent invoice is flagged with: the bill, what changed, and what to do. */
function sentFlagText(live: LiveInvoice, state: WmsBillState, note: WmsChangeNote, currency: string): string {
  const bill = state.kind === 'found' ? state.bill : null;
  const label = billLabel(bill?.billNumber ?? note.billNumber ?? live.drawnBillNumber);
  const invoice = live.number ? `invoice ${live.number}` : 'this invoice';
  const said = changeWords(note.changes);
  let now: string;
  if (state.kind === 'missing') now = `${label} was deleted in WMS after ${invoice} was sent.`;
  else if (bill?.status === 'Canceled') now = `${label} was canceled in WMS after ${invoice} was sent.`;
  else if (bill && !bill.approved) now = `${label} was moved back to Draft in WMS after ${invoice} was sent.`;
  else if (bill && bill.totalCents.toString() !== live.totalCents)
    now = `${label} changed in WMS after ${invoice} was sent: the bill total is now ${formatCents(bill.totalCents, currency)}, the invoice says ${formatCents(live.totalCents, currency)}.`;
  else
    now = `${label} changed in WMS after ${invoice} was sent. The total is still ${formatCents(live.totalCents, currency)}; check the lines.`;
  const history = said ? ` In WMS it was ${said}.` : '';
  return `${now}${history} The invoice was not changed. Send a credit note or a new invoice for the difference, then mark this handled.`;
}

/** The sentence a draft waits with while its bill is not approved in WMS. */
function waitingText(
  bill: WmsBill | null,
  billNumber: string | null,
  why: 'draft' | 'no_lines' | 'no_customer',
) {
  const label = billLabel(bill?.billNumber ?? billNumber);
  if (why === 'no_lines') return `${label} has nothing to invoice now. Check the bill in WMS.`;
  if (why === 'no_customer')
    return `${label} is for a warehouse client that is not a customer here. Check the bill in WMS.`;
  return `${label} was moved back to Draft in WMS. This draft waits for it: approve the bill in WMS and Ledger redraws this invoice from it.`;
}

async function currencyOf(tx: Transaction, ctx: DomainContext, invoiceId: string): Promise<string> {
  const result = await tx.execute<{ currency: string }>(
    sql`select currency from ledger.invoices where org_id = ${ctx.orgId}::uuid and id = ${invoiceId}::uuid`,
  );
  return result.rows[0]?.currency ?? 'USD';
}

/** Removes the draft of a bill that was canceled or deleted in WMS. */
async function removeDraft(
  tx: Transaction,
  ctx: DomainContext,
  live: LiveInvoice,
  why: string,
): Promise<void> {
  await tx.execute(
    sql`update ledger.invoices set deleted_at = now(), updated_at = now(), version = version + 1 where org_id = ${ctx.orgId}::uuid and id = ${live.id}::uuid`,
  );
  await tx.execute(
    sql`update ledger.invoice_sources set active = false, updated_at = now() where org_id = ${ctx.orgId}::uuid and invoice_id = ${live.id}::uuid`,
  );
  await logActivity(tx, ctx, {
    verb: 'invoice.deleted',
    entityType: 'invoice',
    entityId: live.id,
    meta: { source: 'wms', reason: why },
  });
}

/** Holds a draft whose bill is not approved in WMS: it stays, and it cannot be sent. */
async function holdDraft(
  tx: Transaction,
  ctx: DomainContext,
  live: LiveInvoice,
  text: string,
): Promise<void> {
  await tx.execute(
    sql`update ledger.invoices set source_flag = ${text}, source_flagged_at = now(), source_flag_cleared_at = null, source_flag_cleared_by = null,
               version = version + 1, updated_at = now()
         where org_id = ${ctx.orgId}::uuid and id = ${live.id}::uuid`,
  );
  await logActivity(tx, ctx, {
    verb: 'invoice.source_waiting',
    entityType: 'invoice',
    entityId: live.id,
    meta: { source: 'wms', flag: text },
  });
}

/**
 * Drafts, redraws, holds, flags or removes the invoice for one warehouse bill, in one transaction
 * with its activity row, from the bill as it is now. `sent` is "Send to Ledger" (or the automatic
 * draft): it drafts an approved bill on no invoice. `changed` is any later change in WMS: it acts
 * only on the invoice Ledger already holds. No rights check: callers check (`draftWmsBillNow`) or run
 * as the automation.
 */
export const applyWmsBill = scoped(async function applyWmsBill(
  ctx: DomainContext,
  billId: string,
  change: 'sent' | 'changed',
  note: WmsChangeNote = NO_NOTE,
): Promise<DraftResult> {
  const state = await loadWmsBill(ctx, billId);
  if (state.kind === 'unavailable')
    return {
      kind: 'deferred',
      reason: 'KitStak WMS is not open to Ledger right now. Ledger takes this bill in once it is.',
    };
  if (state.kind === 'no_wms' || (state.kind === 'missing' && change === 'sent'))
    return { kind: 'skipped', reason: 'That warehouse bill is not in this workspace.' };
  const bill = state.kind === 'found' ? state.bill : null;
  return db.transaction(async (tx) => {
    const live = await liveInvoiceFor(tx, ctx, billId);
    if (!live) {
      if (change === 'changed')
        return { kind: 'skipped', reason: 'The warehouse bill is not on an invoice here.' } as const;
      if (!bill?.approved) return { kind: 'skipped', reason: 'The warehouse bill is not approved.' } as const;
    }
    const billNumber = bill?.billNumber ?? note.billNumber ?? live?.drawnBillNumber ?? null;
    if (live && live.status !== 'draft') {
      if (change === 'sent') return { kind: 'already', invoiceId: live.id } as const;
      await flagSent(tx, ctx, live.id, sentFlagText(live, state, note, await currencyOf(tx, ctx, live.id)));
      return { kind: 'flagged', invoiceId: live.id } as const;
    }
    if (live && (!bill || bill.status === 'Canceled')) {
      await removeDraft(
        tx,
        ctx,
        live,
        `${billLabel(billNumber)} was ${bill ? 'canceled' : 'deleted'} in WMS.`,
      );
      return { kind: 'removed', invoiceId: live.id } as const;
    }
    if (!bill) return { kind: 'skipped', reason: 'That warehouse bill is not in this workspace.' } as const;
    const hold = !bill.approved
      ? 'draft'
      : !bill.customerId
        ? 'no_customer'
        : bill.lines.length === 0
          ? 'no_lines'
          : null;
    if (hold) {
      if (live) {
        await holdDraft(tx, ctx, live, waitingText(bill, billNumber, hold));
        return { kind: 'waiting', invoiceId: live.id } as const;
      }
      return {
        kind: 'skipped',
        reason:
          hold === 'no_customer'
            ? 'The warehouse client is not a customer in this workspace.'
            : hold === 'no_lines'
              ? 'The warehouse bill has no lines.'
              : 'The warehouse bill is not approved.',
      } as const;
    }
    const input = {
      customerId: bill.customerId!,
      issueDate: bill.periodEnd,
      termsId: null,
      dueDate: null,
      poNumber: null,
      memo: memoFor(bill),
      internalNote: null,
      lines: await linesFor(tx, ctx, bill),
    };
    const doc = await prepareDocument(tx, ctx, input);
    if (live) {
      await writeHeader(tx, ctx, live.id, doc, null);
      await writeLines(tx, ctx, live.id, doc.lines);
      await writeSources(tx, ctx, live.id, bill);
      await tx.execute(
        sql`update ledger.invoices set source_flag = null, source_flagged_at = null, source_flag_cleared_at = null, source_flag_cleared_by = null
             where org_id = ${ctx.orgId}::uuid and id = ${live.id}::uuid and source_flag is not null`,
      );
      await logActivity(tx, ctx, {
        verb: 'invoice.edited',
        entityType: 'invoice',
        entityId: live.id,
        before: { totalCents: live.totalCents },
        after: { totalCents: doc.totalCents.toString() },
        meta: { draft: true, source: 'wms', billNumber: bill.billNumber, changes: note.changes },
      });
      return { kind: 'redrawn', invoiceId: live.id } as const;
    }
    const id = await insertDraft(tx, ctx, 'invoice', doc, { source: 'wms', sourceRef: billRef(bill.id) });
    if (!id) return { kind: 'skipped', reason: 'This warehouse bill is already on an invoice.' } as const;
    await writeSources(tx, ctx, id, bill);
    await logActivity(tx, ctx, {
      verb: 'invoice.created',
      entityType: 'invoice',
      entityId: id,
      meta: { source: 'wms', billNumber: bill.billNumber, totalCents: bill.totalCents.toString() },
    });
    return { kind: 'drafted', invoiceId: id } as const;
  });
});

async function flagSent(tx: Transaction, ctx: DomainContext, invoiceId: string, text: string): Promise<void> {
  await tx.execute(
    sql`update ledger.invoices set source_flag = ${text}, source_flagged_at = now(), source_flag_cleared_at = null, source_flag_cleared_by = null, updated_at = now()
         where org_id = ${ctx.orgId}::uuid and id = ${invoiceId}::uuid`,
  );
  await logActivity(tx, ctx, {
    verb: 'invoice.source_flagged',
    entityType: 'invoice',
    entityId: invoiceId,
    meta: { source: 'wms', flag: text },
  });
}

/** "Draft invoice" on one approved bill (the Ledger "From WMS" picker). */
export const draftWmsBillNow = scoped(async function draftWmsBillNow(
  ctx: DomainContext,
  billId: string,
): Promise<DraftResult> {
  await requireRight(ctx, 'invoice:write');
  return applyWmsBill(ctx, billId, 'sent');
});

const cannotRead = (label: string) =>
  `Ledger could not read ${label} in WMS just now, so this draft is not sent. Try again in a minute.`;

/** The WMS bill a draft was made from, with the bill number it was drawn with, or null. */
async function draftBillOf(
  on: Executor,
  ctx: DomainContext,
  invoiceId: string,
): Promise<{
  readonly billId: string;
  readonly billNumber: string | null;
  readonly drawnTotal: string | null;
  readonly flag: string | null;
} | null> {
  const head = await on.execute<{
    source: string;
    source_ref: string | null;
    status: string;
    source_flag: string | null;
    cleared: boolean;
    bill_number: string | null;
    drawn_total: string | null;
  }>(
    sql`select i.source, i.source_ref, i.status, i.source_flag, i.source_flag_cleared_at is not null as cleared,
               s.meta ->> 'billNumber' as bill_number, s.meta ->> 'totalCents' as drawn_total
          from ledger.invoices i
          left join lateral (select meta from ledger.invoice_sources s
                              where s.org_id = i.org_id and s.invoice_id = i.id and s.source_type = 'wms_bill' and s.active
                              order by s.created_at desc limit 1) s on true
         where i.org_id = ${ctx.orgId}::uuid and i.id = ${invoiceId}::uuid`,
  );
  const row = head.rows[0];
  if (!row || row.source !== 'wms' || row.status !== 'draft' || !row.source_ref?.startsWith('wms:bill:'))
    return null;
  return {
    billId: row.source_ref.slice('wms:bill:'.length),
    billNumber: row.bill_number,
    drawnTotal: row.drawn_total,
    flag: row.source_flag && !row.cleared ? row.source_flag : null,
  };
}

/**
 * Runs the send of one draft with its WMS bill held. The bill row is read `FOR SHARE` on a system
 * transaction that stays open until `send` (the send transaction) has committed, so WMS cannot
 * change the bill between the check and the send: its write waits, and its note then finds the
 * invoice sent and flags it. The hold is a transaction of its own because the plain role of the send
 * transaction has no grant on warehouse schemas. A bill that cannot be read stops the send. A draft
 * not from WMS just runs `send`.
 */
export const holdWmsBillForSend = scoped(async function holdWmsBillForSend<T>(
  ctx: DomainContext,
  invoiceId: string,
  send: () => Promise<T>,
): Promise<T> {
  const draft = await draftBillOf(db, ctx, invoiceId);
  if (!draft) return send();
  return asSystem('sibling read: holds this workspace own warehouse bill while its invoice is sent', () =>
    db.transaction(async (hold) => {
      try {
        await loadWmsBill(ctx, draft.billId, { access: false, holdOn: hold });
      } catch (error) {
        console.error('[ledger] WMS bill read failed', error instanceof Error ? error.message : error);
        throw conflict(cannotRead(billLabel(draft.billNumber)));
      }
      return withOrg(ctx.orgId, send);
    }),
  );
});

/**
 * Why a draft from a WMS bill may not be sent now, or null when it may. Runs inside the send
 * transaction: the draft waits for its bill (back in Draft in WMS), or the bill as WMS has it now is
 * gone, not approved, or has another total than the draft (a change Ledger has not taken in yet). A
 * bill that cannot be read stops the send. Without a warehouse (no `core.wms_tenants` row), only
 * the draft's own mark counts. `sendInvoice` holds the bill (`holdWmsBillForSend`) while this runs.
 */
export const wmsSendBlock = scoped(async function wmsSendBlock(
  tx: Transaction,
  ctx: DomainContext,
  invoiceId: string,
): Promise<string | null> {
  const draft = await draftBillOf(tx, ctx, invoiceId);
  if (!draft) return null;
  if (draft.flag) return `This draft is not sent. ${draft.flag}`;
  let state: WmsBillState;
  try {
    state = await loadWmsBill(ctx, draft.billId, { access: false });
  } catch (error) {
    console.error('[ledger] WMS bill read failed', error instanceof Error ? error.message : error);
    return cannotRead(billLabel(draft.billNumber));
  }
  if (state.kind === 'no_wms') return null;
  if (state.kind === 'unavailable') return cannotRead(billLabel(draft.billNumber));
  const label = billLabel(state.kind === 'found' ? state.bill.billNumber : draft.billNumber);
  if (state.kind === 'missing')
    return `${label} was deleted in WMS, so this draft is not sent. Delete the draft, or make the invoice by hand.`;
  if (state.bill.status === 'Canceled')
    return `${label} was canceled in WMS, so this draft is not sent. Delete the draft, or make the invoice by hand.`;
  if (!state.bill.approved)
    return `This draft is not sent. ${waitingText(state.bill, draft.billNumber, 'draft')}`;
  if (draft.drawnTotal !== null && draft.drawnTotal !== state.bill.totalCents.toString())
    return `${label} changed in WMS since this draft was made, so it is not sent. Ledger redraws this draft from the approved bill when it takes the change in. Open it again then, and send it.`;
  return null;
}, 1);

export interface WmsEventRun {
  readonly drafted: number;
  readonly waiting: number;
  readonly flagged: number;
  readonly removed: number;
  readonly skipped: number;
  /** Notes left for later because WMS is not open to Ledger now (no try spent). */
  readonly deferred: number;
  readonly failed: number;
}

const NOTHING_TAKEN_IN: WmsEventRun = {
  drafted: 0,
  waiting: 0,
  flagged: 0,
  removed: 0,
  skipped: 0,
  deferred: 0,
  failed: 0,
};

/**
 * Takes in the warehouse bill notes WMS left for this workspace, then (with `wms_auto_draft` on)
 * drafts approved bills not yet on an invoice. Only with Ledger in full access: in view only it
 * changes nothing and the notes wait. One bad bill never stops the others: its note keeps the error
 * and is parked after five tries.
 *
 * A note is marked processed only when its `attempts` is still the value this claim set. WMS noting
 * another change to the same bill while Ledger worked on it resets `attempts` to 0, so that note
 * stays pending (claim released) and the next run reads the bill again: a later change is never
 * dropped, and the latest state wins. A note whose warehouse is not open to Ledger now is released
 * with its try given back, so it runs once WMS is back.
 */
export const takeInWmsBills = scoped(async function takeInWmsBills(ctx: DomainContext): Promise<WmsEventRun> {
  if ((await orgLedgerAccess({ id: ctx.orgId })) !== 'full') return NOTHING_TAKEN_IN;
  const tally = { ...NOTHING_TAKEN_IN };
  const count = (result: DraftResult) => {
    if (result.kind === 'drafted' || result.kind === 'redrawn') tally.drafted += 1;
    else if (result.kind === 'deferred') tally.deferred += 1;
    else if (result.kind === 'waiting') tally.waiting += 1;
    else if (result.kind === 'flagged') tally.flagged += 1;
    else if (result.kind === 'removed') tally.removed += 1;
    else tally.skipped += 1;
  };
  const events = await db.execute<{
    id: string;
    kind: string;
    target_id: string;
    payload: unknown;
    attempts: number;
  }>(
    sql`update ledger.bridge_events set claimed_at = now(), claimed_until = now() + interval '2 minutes', attempts = attempts + 1, updated_at = now()
         where id in (select id from ledger.bridge_events
                       where org_id = ${ctx.orgId}::uuid and kind in ('wms_bill_sent', 'wms_bill_changed') and processed_at is null and parked_at is null
                         and (claimed_until is null or claimed_until < now())
                       order by created_at limit ${MAX_EVENTS} for update skip locked)
       returning id, kind, target_id, payload, attempts`,
  );
  for (const event of events.rows) {
    try {
      const result = await applyWmsBill(
        ctx,
        event.target_id,
        event.kind === 'wms_bill_changed' ? 'changed' : 'sent',
        changeNoteOf(event.payload),
      );
      count(result);
      if (result.kind === 'deferred') {
        await db.execute(
          sql`update ledger.bridge_events set claimed_until = null, updated_at = now(),
                     attempts = case when attempts = ${event.attempts} then greatest(attempts - 1, 0) else attempts end
               where org_id = ${ctx.orgId}::uuid and id = ${event.id}::uuid and processed_at is null`,
        );
        continue;
      }
      const done = await db.execute(
        sql`update ledger.bridge_events set processed_at = now(), last_error = null, updated_at = now()
             where org_id = ${ctx.orgId}::uuid and id = ${event.id}::uuid and attempts = ${event.attempts}`,
      );
      if ((done.rowCount ?? 0) === 0)
        await db.execute(
          sql`update ledger.bridge_events set claimed_until = null, updated_at = now()
               where org_id = ${ctx.orgId}::uuid and id = ${event.id}::uuid and processed_at is null`,
        );
    } catch (error) {
      tally.failed += 1;
      const message = error instanceof Error ? error.message.slice(0, 500) : 'Unknown error';
      await db.execute(
        sql`update ledger.bridge_events set last_error = ${message}, claimed_until = null, parked_at = case when attempts >= 5 then now() else null end, updated_at = now()
             where org_id = ${ctx.orgId}::uuid and id = ${event.id}::uuid`,
      );
    }
  }
  const auto = await db.execute<{ wms_auto_draft: boolean }>(
    sql`select wms_auto_draft from ledger.settings where org_id = ${ctx.orgId}::uuid`,
  );
  if (auto.rows[0]?.wms_auto_draft && tally.deferred === 0) {
    for (const billId of await approvedBillsNotDrafted(ctx)) {
      try {
        count(await applyWmsBill(ctx, billId, 'sent'));
      } catch (error) {
        tally.failed += 1;
        console.error('[ledger] WMS auto draft failed', {
          orgId: ctx.orgId,
          billId,
          error: error instanceof Error ? error.message : error,
        });
      }
    }
  }
  return tally;
});

export interface WmsChangeAfterSending {
  readonly invoiceId: string;
  readonly invoiceNumber: string | null;
  readonly customerName: string;
  readonly billNumber: string | null;
  /** The plain sentence: the bill, what changed, and what to do. */
  readonly text: string;
  /** The day it was flagged, in the workspace's time zone. */
  readonly flaggedOn: string | null;
}

/**
 * Sent invoices whose WMS bill changed after sending and that nobody marked handled yet, newest
 * first (Connected apps, Home). Empty when there are none.
 */
export const wmsChangesAfterSending = scoped(async function wmsChangesAfterSending(
  ctx: DomainContext,
): Promise<readonly WmsChangeAfterSending[]> {
  const rows = await db.execute<{
    id: string;
    number: string | null;
    customer: string;
    bill_number: string | null;
    flag: string;
    flagged_on: string | null;
  }>(
    sql`select i.id, i.number, c.name as customer, s.meta ->> 'billNumber' as bill_number, i.source_flag as flag,
               (i.source_flagged_at at time zone coalesce((select timezone from ledger.settings where org_id = ${ctx.orgId}::uuid), 'UTC'))::date::text as flagged_on
          from ledger.invoices i
          join core.customers c on c.id = i.customer_id
          left join lateral (select meta from ledger.invoice_sources s
                              where s.org_id = i.org_id and s.invoice_id = i.id and s.source_type = 'wms_bill'
                              order by s.active desc, s.created_at desc limit 1) s on true
         where i.org_id = ${ctx.orgId}::uuid and i.source = 'wms' and i.status <> 'draft' and i.deleted_at is null
           and i.source_flag is not null and i.source_flag_cleared_at is null
         order by i.source_flagged_at desc nulls last limit 100`,
  );
  return rows.rows.map((row) => ({
    invoiceId: row.id,
    invoiceNumber: row.number,
    customerName: row.customer,
    billNumber: row.bill_number,
    text: row.flag,
    flaggedOn: row.flagged_on,
  }));
});

/** "Mark handled" on a sent invoice whose WMS bill changed: a person issued the credit note or new invoice. */
export const markWmsChangeHandled = scoped(async function markWmsChangeHandled(
  ctx: DomainContext,
  invoiceId: string,
): Promise<void> {
  await requireRight(ctx, 'invoice:write');
  if (!isUuid(invoiceId)) throw notFound('That invoice');
  await db.transaction(async (tx) => {
    const result = await tx.execute<{ id: string }>(
      sql`update ledger.invoices set source_flag_cleared_at = now(), source_flag_cleared_by = ${ctx.actorKind === 'user' ? ctx.userId : null}::uuid, updated_at = now()
           where org_id = ${ctx.orgId}::uuid and id = ${invoiceId}::uuid and status <> 'draft' and deleted_at is null
             and source_flag is not null and source_flag_cleared_at is null
         returning id`,
    );
    if (result.rows.length === 0) throw notFound('That change');
    await logActivity(tx, ctx, {
      verb: 'invoice.source_handled',
      entityType: 'invoice',
      entityId: invoiceId,
      meta: { source: 'wms' },
    });
  });
});

/** Approved bills of this workspace with no live Ledger invoice. Empty without WMS or when it cannot be read. */
export const approvedBillsNotDrafted = scoped(async function approvedBillsNotDrafted(
  ctx: DomainContext,
): Promise<readonly string[]> {
  try {
    const schema = await wmsBillSchema(ctx);
    if (!schema) return [];
    const bills = await siblingRead<{ id: string }>(
      sql`select r.id::text as id from ${wmsTable(schema, 'billing_reports')} r
           where r.bill_status = 'Approved' and r.calc_status = 'Successful'
             and not exists (select 1 from ledger.invoices i where i.org_id = ${ctx.orgId}::uuid and i.source = 'wms' and i.source_ref = 'wms:bill:' || r.id::text and i.deleted_at is null and i.status <> 'void')
           order by r.period_end limit ${MAX_AUTO}`,
    );
    return bills.rows.map((row) => row.id);
  } catch (error) {
    console.error('[ledger] WMS bills read failed', error instanceof Error ? error.message : error);
    return [];
  }
});

export interface WmsBillToDraft {
  readonly id: string;
  readonly billNumber: string | null;
  readonly clientName: string | null;
  readonly periodEnd: string;
  readonly totalCents: string;
}

/** Approved warehouse bills on no live invoice, newest first, for the "From WMS" picker. Null without WMS or when it cannot be read. */
export const listWmsBillsToDraft = scoped(async function listWmsBillsToDraft(
  ctx: DomainContext,
): Promise<readonly WmsBillToDraft[] | null> {
  await requireRight(ctx, 'invoice:write');
  try {
    const schema = await wmsBillSchema(ctx);
    if (!schema) return null;
    const bills = await siblingRead<{
      id: string;
      bill_number: string | null;
      client: string | null;
      period_end: string;
      total: string;
    }>(
      sql`select r.id::text as id, r.bill_number, c.name as client, left(r.period_end::text, 10) as period_end,
                 round(coalesce(nullif(r.total_price::text, '')::numeric, 0) * 100)::bigint::text as total
            from ${wmsTable(schema, 'billing_reports')} r
            left join core.customers c on c.org_id = ${ctx.orgId}::uuid and c.id::text = r.client_id::text
           where r.bill_status = 'Approved' and r.calc_status = 'Successful'
             and not exists (select 1 from ledger.invoices i where i.org_id = ${ctx.orgId}::uuid and i.source = 'wms' and i.source_ref = 'wms:bill:' || r.id::text and i.deleted_at is null and i.status <> 'void')
           order by r.period_end desc, r.bill_number limit 200`,
    );
    return bills.rows.map((row) => ({
      id: row.id,
      billNumber: row.bill_number,
      clientName: row.client,
      periodEnd: row.period_end,
      totalCents: row.total,
    }));
  } catch (error) {
    console.error('[ledger] WMS bills read failed', error instanceof Error ? error.message : error);
    return null;
  }
});
