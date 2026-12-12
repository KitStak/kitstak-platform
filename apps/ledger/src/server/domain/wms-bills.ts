/**
 * Warehouse bills become Ledger invoice drafts (docs/ledger/SPEC.md 9.3).
 *
 * WMS sends an approved bill with "Send to Ledger", which leaves a `wms_bill_sent` note in
 * `ledger.bridge_events`; an approved bill that changes leaves `wms_bill_changed`. Ledger takes the
 * notes in on the cron tick and when someone opens the invoice list, and with "Draft invoices from
 * approved bills" on (`wms_auto_draft`) it drafts every approved bill not yet on an invoice.
 *
 * A draft carries the bill's exact amounts: one line per consolidated bill line (detail lines are
 * left out), quantity 1 at the line's adjusted price, so the invoice total equals the bill total to
 * the cent. The issue date is the bill's period end. Each line keeps `wms:line:<id>` and its amount
 * belongs to WMS (`amount_from_source`). The invoice is `wms:bill:<id>`, so a retried run never
 * makes a second draft. A bill that changes redraws its draft; a sent invoice gets a plain flag
 * instead. A bill taken back out of Approved deletes its draft.
 *
 * WMS schemas have no Ledger policy, so the reads run `asSystem` with this workspace's own schema
 * (`core.wms_tenants`) and its own org filter. Ledger never writes a warehouse schema. Every read
 * fails soft: no WMS reads as "nothing to draft".
 */
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import { findWmsTenantSchema, isWmsSchemaName, wmsTable } from '@kitstak/db/wms-tenants';
import { db, type Transaction } from '@/server/db';
import { asSystem, scoped } from '@/server/db/scope';
import { orgSiblingLevel } from '@/server/entitlements';
import type { SiblingUse } from '@kitstak/entitlements';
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
  readonly approved: boolean;
  readonly totalCents: bigint;
  readonly lines: readonly WmsBillLine[];
}

export type DraftResult =
  | { readonly kind: 'drafted'; readonly invoiceId: string }
  | { readonly kind: 'redrawn'; readonly invoiceId: string }
  | { readonly kind: 'flagged'; readonly invoiceId: string }
  | { readonly kind: 'removed'; readonly invoiceId: string }
  | { readonly kind: 'already'; readonly invoiceId: string }
  | { readonly kind: 'skipped'; readonly reason: string };

function siblingRead<T extends Record<string, unknown>>(query: SQL) {
  return asSystem(
    'sibling read: this workspace own warehouse bills, drafted as invoices (WMS schemas have no Ledger policy)',
    () => db.execute<T>(query),
  );
}

/**
 * The workspace's warehouse schema when it has the WMS module and bills, else null. Never throws.
 * Drafting from warehouse bills writes through WMS, so it needs full access (`write`, CR-4); `read`
 * also finds a view only WMS, for Connected apps.
 */
export const wmsBillSchema = scoped(async function wmsBillSchema(
  ctx: DomainContext,
  use: SiblingUse = 'write',
): Promise<string | null> {
  try {
    if ((await orgSiblingLevel(ctx.orgId, 'wms', use)) === 'off') return null;
    const exists = await siblingRead<{ ok: boolean }>(
      sql`select to_regclass('core.wms_tenants') is not null as ok`,
    );
    if (!exists.rows[0]?.ok) return null;
    const schema = await asSystem(
      'sibling read: this workspace own warehouse bills, drafted as invoices (WMS schemas have no Ledger policy)',
      () => findWmsTenantSchema(db, ctx.orgId),
    );
    if (!schema || !isWmsSchemaName(schema)) return null;
    const tables = await siblingRead<{ ok: boolean }>(
      sql`select (to_regclass(${`"${schema}"."billing_reports"`}) is not null and to_regclass(${`"${schema}"."billing_report_lines"`}) is not null) as ok`,
    );
    return tables.rows[0]?.ok ? schema : null;
  } catch (error) {
    console.error('[ledger] WMS bill schema read failed', error instanceof Error ? error.message : error);
    return null;
  }
});

/** One warehouse bill with its consolidated lines, or null. Never throws. */
export const readWmsBill = scoped(async function readWmsBill(
  ctx: DomainContext,
  billId: string,
): Promise<WmsBill | null> {
  if (!isUuid(billId)) return null;
  const schema = await wmsBillSchema(ctx);
  if (!schema) return null;
  try {
    const head = await siblingRead<{
      id: string;
      bill_number: string | null;
      customer_id: string | null;
      period_start: string | null;
      period_end: string;
      approved: boolean;
      total: string;
    }>(
      sql`select r.id::text as id, r.bill_number, c.id::text as customer_id,
                 nullif(left(r.period_start::text, 10), '') as period_start,
                 nullif(left(r.period_end::text, 10), '') as period_end,
                 (r.bill_status = 'Approved' and r.calc_status = 'Successful') as approved,
                 round(coalesce(nullif(r.total_price::text, '')::numeric, 0) * 100)::bigint::text as total
            from ${wmsTable(schema, 'billing_reports')} r
            left join core.customers c on c.org_id = ${ctx.orgId}::uuid and c.id::text = r.client_id::text and c.deleted_at is null
           where r.id::text = ${billId}`,
    );
    const bill = head.rows[0];
    if (!bill || !bill.period_end) return null;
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
    );
    return {
      id: bill.id,
      billNumber: bill.bill_number,
      customerId: bill.customer_id,
      periodStart: bill.period_start,
      periodEnd: bill.period_end,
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
    };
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
  readonly version: number;
}

async function liveInvoiceFor(
  tx: Transaction,
  ctx: DomainContext,
  billId: string,
): Promise<LiveInvoice | null> {
  const result = await tx.execute<{ id: string; status: string; version: number }>(
    sql`select id, status, version from ledger.invoices
         where org_id = ${ctx.orgId}::uuid and source = 'wms' and source_ref = ${billRef(billId)} and deleted_at is null and status <> 'void'
         order by created_at desc limit 1 for update`,
  );
  return result.rows[0] ?? null;
}

/**
 * Drafts, redraws, flags or removes the invoice for one warehouse bill, in one transaction with its
 * activity row. No rights check: callers check (`draftWmsBillNow`) or run as the automation.
 */
export const applyWmsBill = scoped(async function applyWmsBill(
  ctx: DomainContext,
  billId: string,
  change: 'sent' | 'changed',
): Promise<DraftResult> {
  const bill = await readWmsBill(ctx, billId);
  if (!bill) return { kind: 'skipped', reason: 'That warehouse bill is not in this workspace.' };
  return db.transaction(async (tx) => {
    const live = await liveInvoiceFor(tx, ctx, bill.id);
    if (!bill.approved) {
      if (!live) return { kind: 'skipped', reason: 'The warehouse bill is not approved.' } as const;
      if (live.status === 'draft') {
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
          meta: { source: 'wms', reason: 'The warehouse bill was taken back out of Approved.' },
        });
        return { kind: 'removed', invoiceId: live.id } as const;
      }
      await flagSent(
        tx,
        ctx,
        live.id,
        'The warehouse bill for this invoice was taken back out of Approved in WMS. Check it and void or credit this invoice if needed.',
      );
      return { kind: 'flagged', invoiceId: live.id } as const;
    }
    if (!bill.customerId)
      return {
        kind: 'skipped',
        reason: 'The warehouse client is not a customer in this workspace.',
      } as const;
    if (bill.lines.length === 0)
      return { kind: 'skipped', reason: 'The warehouse bill has no lines.' } as const;
    const input = {
      customerId: bill.customerId,
      issueDate: bill.periodEnd,
      termsId: null,
      dueDate: null,
      poNumber: null,
      memo: memoFor(bill),
      internalNote: null,
      lines: await linesFor(tx, ctx, bill),
    };
    if (live && live.status !== 'draft') {
      if (change === 'changed') {
        await flagSent(
          tx,
          ctx,
          live.id,
          'The warehouse bill changed in WMS after this invoice was sent. Check the amounts and send a credit note or a new invoice for the difference.',
        );
        return { kind: 'flagged', invoiceId: live.id } as const;
      }
      return { kind: 'already', invoiceId: live.id } as const;
    }
    const doc = await prepareDocument(tx, ctx, input);
    if (live) {
      await writeHeader(tx, ctx, live.id, doc, null);
      await writeLines(tx, ctx, live.id, doc.lines);
      await writeSources(tx, ctx, live.id, bill);
      await logActivity(tx, ctx, {
        verb: 'invoice.edited',
        entityType: 'invoice',
        entityId: live.id,
        meta: { draft: true, source: 'wms', billNumber: bill.billNumber },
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

export interface WmsEventRun {
  readonly drafted: number;
  readonly flagged: number;
  readonly removed: number;
  readonly skipped: number;
  readonly failed: number;
}

/**
 * Takes in the warehouse bill notes WMS left for this workspace, then (with `wms_auto_draft` on)
 * drafts approved bills not yet on an invoice. One bad bill never stops the others: its note keeps
 * the error and is parked after five tries.
 */
export const takeInWmsBills = scoped(async function takeInWmsBills(ctx: DomainContext): Promise<WmsEventRun> {
  const tally = { drafted: 0, flagged: 0, removed: 0, skipped: 0, failed: 0 };
  const count = (result: DraftResult) => {
    if (result.kind === 'drafted' || result.kind === 'redrawn') tally.drafted += 1;
    else if (result.kind === 'flagged') tally.flagged += 1;
    else if (result.kind === 'removed') tally.removed += 1;
    else tally.skipped += 1;
  };
  const events = await db.execute<{ id: string; kind: string; target_id: string }>(
    sql`update ledger.bridge_events set claimed_at = now(), claimed_until = now() + interval '2 minutes', attempts = attempts + 1, updated_at = now()
         where id in (select id from ledger.bridge_events
                       where org_id = ${ctx.orgId}::uuid and kind in ('wms_bill_sent', 'wms_bill_changed') and processed_at is null and parked_at is null
                         and (claimed_until is null or claimed_until < now())
                       order by created_at limit ${MAX_EVENTS} for update skip locked)
       returning id, kind, target_id`,
  );
  for (const event of events.rows) {
    try {
      count(await applyWmsBill(ctx, event.target_id, event.kind === 'wms_bill_changed' ? 'changed' : 'sent'));
      await db.execute(
        sql`update ledger.bridge_events set processed_at = now(), last_error = null, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${event.id}::uuid`,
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
  if (auto.rows[0]?.wms_auto_draft) {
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

/** Approved bills of this workspace with no live Ledger invoice. Empty without WMS. */
export const approvedBillsNotDrafted = scoped(async function approvedBillsNotDrafted(
  ctx: DomainContext,
): Promise<readonly string[]> {
  const schema = await wmsBillSchema(ctx);
  if (!schema) return [];
  try {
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

/** Approved warehouse bills on no live invoice, newest first, for the "From WMS" picker. Null without WMS. */
export const listWmsBillsToDraft = scoped(async function listWmsBillsToDraft(
  ctx: DomainContext,
): Promise<readonly WmsBillToDraft[] | null> {
  await requireRight(ctx, 'invoice:write');
  const schema = await wmsBillSchema(ctx);
  if (!schema) return null;
  try {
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
