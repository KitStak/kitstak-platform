/**
 * Warehouse bills become Ledger invoice drafts (docs/ledger/SPEC.md 9.3).
 *
 * WMS sends an approved bill with "Send to Ledger", which leaves a `wms_bill_sent` note in
 * `ledger.bridge_events`; every later change to the bill (approved, moved back to Draft,
 * recalculated, renumbered, canceled, deleted) leaves `wms_bill_changed` in the same transaction as
 * the change (F-119). Ledger takes the notes in on the cron tick and when someone opens the invoice list, and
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
 *   bill approved           the draft is redrawn from the bill's current amounts, keeping what a
 *                           person did in Ledger (header, their own lines, discount, tax on a bill
 *                           line); a bill that is what the draft was drawn from redraws nothing
 *   bill back in Draft      the draft stays but waits for the bill (`source_flag`); it cannot be sent
 *   bill renumbered         the draft takes the new number: its source, and the memo where it still
 *                           reads "WMS bill <old number>" (a memo a person rewrote is left alone)
 *   bill canceled, deleted  the draft is deleted
 *   any change, sent        the invoice is never changed: when the bill now differs from what it was
 *                           drawn from (the `wms_bill` source keeps the client, period, total and
 *                           lines) it is flagged with the bill number and what changed, listed under
 *                           Connected apps and on Home, until a person marks it handled (after a
 *                           credit note or a new invoice); a bill renumbered with nothing else
 *                           changed is flagged only when the memo printed on the invoice shows the
 *                           old number
 * A bill on no invoice is left alone by a change. Sending a draft from WMS also checks the bill live,
 * on the send's own transaction with the bill row held (`holdWmsBillForSend`, `wmsSendBlock`), so a
 * change Ledger has not taken in yet still stops the send and a send uses one connection.
 *
 * A bill is invoiced in one place only; the first destination wins (F-125, owner review OR-75). A bill
 * WMS exported to accounting (`exported_to_integration`) is never drafted or redrawn here: the picker
 * lists it as "Exported to accounting" with no action, the automatic draft and a manual draft skip it,
 * a draft Ledger still holds is removed and cannot be sent, and a sent invoice is flagged for a person.
 * WMS refuses to export a bill Ledger holds (`wmsBillsInLedger` in @kitstak/ledger-bridge).
 *
 * Where the bills are (`findWarehouse`): a workspace with no warehouse (no `core.wms_tenants` row)
 * has none, and a note for it is done. Drafting, redrawing and sending from a bill are writes into
 * Ledger from WMS, so each asks for the CR-4 `write` use (F-127): WMS in full access. A warehouse
 * below that (view only, not in the plan, or its entitlement could not be read) leaves the note
 * pending without spending a try, so it runs when WMS is back, and stops the send of a draft from
 * it. Display reads (Connected apps) use `read`, which also finds a view only WMS. Any other failed
 * read throws: the note is tried again and parked after five tries. Only take in runs, and only with
 * Ledger itself in full access (view only changes nothing).
 *
 * WMS schemas have no Ledger policy (the plain role has no grant on them), so the reads run
 * `asSystem` with this workspace's own schema (`core.wms_tenants`) and its own org filter. The bills
 * themselves (one bill with its lines, and the approved bills the picker and the automatic drafts
 * list) are read through @kitstak/db/wms-bills, never by Ledger SQL on a WMS table; "on no live
 * invoice here" is Ledger's own condition on its own tables, handed to that read. Ledger never
 * writes a warehouse schema. WMS leaves its notes for any org that has or had Ledger, so notes left
 * while Ledger was view only or lapsed are taken in once it is back in full.
 */
import { integration } from '@kitstak/capabilities/registry';
import 'server-only';
import { deliverBill } from '@kitstak/events';
import { emitLedgerEvent } from '@kitstak/ledger-bridge';
import { sql, type SQL } from 'drizzle-orm';
import { findWmsTenantSchema, isWmsSchemaName } from '@kitstak/db/wms-tenants';
import { listApprovedWmsBills, readWmsBillRecord, wmsBillTablesExist } from '@kitstak/db/wms-bills';
import type { SiblingLevel, SiblingUse } from '@kitstak/entitlements';
import { db, narrowToWorkspace, type Executor, type Transaction } from '@/server/db';
import { asSystem, scoped, withOrg } from '@/server/db/scope';
import { currentUnitOfWork } from '@/server/db/unit-of-work';
import { invalid, notFound } from '@/server/errors';
import { formatCents, mulQuantityPrice } from '@/lib/money';
import { discountFromRef } from '@/lib/calc/discount';
import { orgLedgerAccess, orgSiblingLevel } from '@/server/entitlements';
import { requireRight } from './access';
import { logActivity } from './activity';
import {
  insertDraft,
  prepareDocument,
  ratesInUse,
  writeHeader,
  writeLines,
  type InvoiceInput,
  type InvoiceLineInput,
} from './invoice-core';
import { isUuid, type DomainContext } from './_shared';

const MAX_EVENTS = 50;
const MAX_ATTEMPTS = 5;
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
  /** Exported to accounting from WMS: invoiced there, so never here (F-125). */
  readonly exported: boolean;
  readonly totalCents: bigint;
  readonly lines: readonly WmsBillLine[];
}

/**
 * A bill as Ledger finds it: there, gone from a warehouse that is there, no warehouse at all, or a
 * warehouse Ledger may not draft or send from now (WMS view only or not in the plan, or no bill
 * tables yet).
 */
type WmsBillState =
  | { readonly kind: 'found'; readonly bill: WmsBill }
  | { readonly kind: 'missing' }
  | { readonly kind: 'no_wms' }
  | { readonly kind: 'unavailable'; readonly why: Unavailable };

export type DraftResult =
  | { readonly kind: 'drafted'; readonly invoiceId: string }
  | { readonly kind: 'redrawn'; readonly invoiceId: string }
  | { readonly kind: 'waiting'; readonly invoiceId: string }
  | { readonly kind: 'flagged'; readonly invoiceId: string }
  | { readonly kind: 'removed'; readonly invoiceId: string }
  | { readonly kind: 'already'; readonly invoiceId: string }
  /** The bill is what the invoice was drawn from: nothing to redraw or flag (a draft that waited is let go). */
  | { readonly kind: 'unchanged'; readonly invoiceId: string }
  | { readonly kind: 'skipped'; readonly reason: string }
  /** WMS is not open to Ledger now: nothing changed, and the note waits for it. */
  | { readonly kind: 'deferred'; readonly reason: string };

/** What WMS said changed (`payload.changes` of the note), oldest first. */
export type WmsBillChange =
  'approved' | 'moved_to_draft' | 'recalculated' | 'renumbered' | 'canceled' | 'deleted' | 'exported';
const CHANGE_WORDS: Readonly<Record<WmsBillChange, string>> = {
  approved: 'approved',
  moved_to_draft: 'moved back to Draft',
  recalculated: 'recalculated',
  renumbered: 'renumbered',
  canceled: 'canceled',
  deleted: 'deleted',
  exported: 'exported to accounting',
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
  | { readonly kind: 'unavailable'; readonly why: Unavailable }
  | { readonly kind: 'ready'; readonly schema: string };

/** Why a warehouse is there but not open: WMS below full access (`plan`), or no bill tables yet. */
type Unavailable = 'plan' | 'tables';

/**
 * The workspace's warehouse: `none` without a `core.wms_tenants` row, `unavailable` when `write` is
 * asked for and WMS is not open to writes from its bills (the CR-4 `write` use, full access only:
 * view only, not in the plan, or the entitlement read failed) or its bill tables are not there yet,
 * else its schema. Every path that drafts, redraws or sends from a bill asks for `write`, so a view
 * only WMS never puts a bill into Ledger. Throws when a read fails. `on` is a system transaction to
 * read on (the send's or the draft's own), else the pool. `known` is WMS's `write` level read before
 * that transaction opened (`wmsWriteLevel`), so the entitlement read never waits for a second
 * connection while `on` holds one; a `write` read on a transaction must pass it.
 */
async function findWarehouse(
  ctx: DomainContext,
  write: boolean,
  on?: Executor,
  known?: SiblingLevel,
): Promise<Warehouse> {
  if (write && on && known === undefined)
    throw new Error('Read the WMS level before the transaction that holds the bill (wmsWriteLevel).');
  const exists = await siblingRead<{ ok: boolean }>(
    sql`select to_regclass('core.wms_tenants') is not null as ok`,
    on,
  );
  if (!exists.rows[0]?.ok) return { kind: 'none' };
  const schema = await asSystem(
    'sibling read: where this workspace keeps its warehouse bills (core.wms_tenants)',
    () => findWmsTenantSchema(on ?? db, ctx.orgId),
  );
  if (!schema || !isWmsSchemaName(schema)) return { kind: 'none' };
  if (write && (known ?? (await wmsWriteLevel(ctx))) !== 'full') return { kind: 'unavailable', why: 'plan' };
  const tables = await asSystem(
    'sibling read: whether this workspace own warehouse has its bill tables yet (@kitstak/db/wms-bills)',
    () => wmsBillTablesExist(on ?? db, schema),
  );
  return tables ? { kind: 'ready', schema } : { kind: 'unavailable', why: 'tables' };
}

/**
 * WMS's level for the CR-4 `write` use here (drafting, redrawing and sending from its bills): `full`
 * only at full access; `off` in view only, not in the plan, or when the entitlement read failed.
 * Never throws.
 */
function wmsWriteLevel(ctx: DomainContext): Promise<SiblingLevel> {
  return orgSiblingLevel(ctx.orgId, ...integration('ledger.wms.bills', 'write'));
}

/**
 * The workspace's warehouse schema when it has a warehouse with bills that Ledger may use this way
 * (CR-4, F-127), else null. `write` (the default: the From WMS picker, drafting) needs WMS in full
 * access; `read` (Connected apps and other display reads) also finds a view only WMS. A locked WMS is
 * null for both, before anything is read. Never throws.
 */
export const wmsBillSchema = scoped(async function wmsBillSchema(
  ctx: DomainContext,
  use: SiblingUse = 'write',
): Promise<string | null> {
  try {
    const level = await orgSiblingLevel(ctx.orgId, ...integration('ledger.wms.bills', use));
    if (level === 'off' || (use !== 'read' && level !== 'full')) return null;
    const found = await findWarehouse(ctx, false);
    return found.kind === 'ready' ? found.schema : null;
  } catch (error) {
    console.error('[ledger] WMS bill schema read failed', error instanceof Error ? error.message : error);
    return null;
  }
});

interface LoadOptions {
  /** WMS's `write` level read before `holdOn` opened (`wmsWriteLevel`); left out, it is read when asked for. */
  readonly wmsLevel?: SiblingLevel;
  /**
   * A system transaction to do every read on, with the bill row held `FOR SHARE` until it ends (the
   * send's own transaction). Left out, the reads use the pool and hold nothing.
   */
  readonly holdOn?: Executor;
}

/**
 * One warehouse bill with its consolidated lines, `missing` when the warehouse is there but the bill
 * is not (deleted, or not this workspace's), `no_wms` without a warehouse, `unavailable` while WMS is
 * not open to Ledger. A failed read throws, so the note that asked is tried again instead of being
 * taken as done. The bill itself is read through @kitstak/db/wms-bills (apps never read each other's
 * schema themselves, ROADMAP T-22).
 */
const loadWmsBill = scoped(async function loadWmsBill(
  ctx: DomainContext,
  billId: string,
  options: LoadOptions = {},
): Promise<WmsBillState> {
  const warehouse = await findWarehouse(ctx, true, options.holdOn, options.wmsLevel);
  if (warehouse.kind === 'none') return { kind: 'no_wms' };
  if (warehouse.kind === 'unavailable') return { kind: 'unavailable', why: warehouse.why };
  if (!isUuid(billId)) return { kind: 'missing' };
  const found = await asSystem(
    'sibling read: this workspace own warehouse bill and its lines (@kitstak/db/wms-bills)',
    () =>
      readWmsBillRecord(
        options.holdOn ?? db,
        { schemaName: warehouse.schema, orgId: ctx.orgId, billId },
        options.holdOn ? { lock: 'share' } : {},
      ),
  );
  if (!found) return { kind: 'missing' };
  return {
    kind: 'found',
    bill: {
      id: found.id,
      billNumber: found.billNumber,
      customerId: found.customerId,
      periodStart: found.periodStart,
      periodEnd: found.periodEnd,
      status: found.status,
      approved: found.approved,
      exported: found.exported,
      totalCents: found.totalCents,
      lines: found.lines
        .filter((line) => Number(line.priceText) !== 0)
        .map((line) => ({
          id: line.id,
          operationType: (line.operationType ?? '').trim() || 'Warehouse',
          feeName: (line.feeName ?? '').trim(),
          priceText: line.priceText,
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

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** "WMS bill <number>" as a whole number in a memo: "WMS bill 12" never matches "WMS bill 123". */
const billRefIn = (billNumber: string) =>
  new RegExp(`WMS bill ${escapeRegExp(billNumber)}(?![0-9A-Za-z])`, 'g');

/** Whether a memo shows this bill number the way `memoFor` writes it. */
const memoShows = (memo: string | null, billNumber: string | null): boolean =>
  Boolean(memo && billNumber && billRefIn(billNumber).test(memo));

/**
 * The memo with "WMS bill <from>" read as "WMS bill <to>" (F-119: a bill renumbered in WMS). A memo
 * that does not show the old number (a person rewrote it) is kept as it is.
 */
function renumberedMemo(memo: string | null, from: string | null, to: string | null): string | null {
  if (!memo || !from || !to || from === to) return memo;
  return memo.replace(billRefIn(from), () => `WMS bill ${to}`);
}

/** The number the bill had when the invoice was drawn, when WMS has renumbered it since; else null. */
function renumberedFrom(drawn: DrawnBill, bill: WmsBill): string | null {
  return drawn.billNumber && bill.billNumber && drawn.billNumber !== bill.billNumber
    ? drawn.billNumber
    : null;
}

/** One bill line as an invoice is drawn from it: what it is for and its amount in cents. */
interface DrawnLine {
  readonly operationType: string;
  readonly feeName: string;
  readonly cents: string;
}

/**
 * What an invoice was last drawn from (the `meta` of its active `wms_bill` source). `lines` and
 * `customerId` are null on a source written before F-119 kept them.
 */
interface DrawnBill {
  readonly billNumber: string | null;
  readonly periodEnd: string | null;
  readonly totalCents: string | null;
  readonly customerId: string | null;
  readonly lines: readonly DrawnLine[] | null;
}

const drawnLinesOf = (bill: WmsBill): DrawnLine[] =>
  bill.lines.map((line) => ({
    operationType: line.operationType,
    feeName: line.feeName,
    cents: mulQuantityPrice('1', line.priceText).toString(),
  }));

/** The `meta` of a `wms_bill` source as a DrawnBill; anything it does not carry reads as null. */
function drawnOf(meta: unknown): DrawnBill {
  const body = (meta ?? {}) as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === 'string' ? value : null);
  const lines = Array.isArray(body.lines)
    ? body.lines.flatMap((entry) => {
        const line = (entry ?? {}) as Record<string, unknown>;
        const cents = text(line.cents);
        return cents === null
          ? []
          : [{ operationType: text(line.operationType) ?? '', feeName: text(line.feeName) ?? '', cents }];
      })
    : null;
  return {
    billNumber: text(body.billNumber),
    periodEnd: text(body.periodEnd),
    totalCents: text(body.totalCents),
    customerId: lines === null ? null : text(body.customerId),
    lines,
  };
}

/** Lines compared as a set with repeats, whatever their order. */
const printOf = (lines: readonly DrawnLine[]): string =>
  JSON.stringify(lines.map((line) => [line.operationType, line.feeName, line.cents]).sort());

const centsPrint = (cents: readonly string[]): string =>
  [...cents].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0)).join(',');

/**
 * Whether the bill as WMS has it now differs from what the invoice was drawn from: not approved,
 * another total, client, period end or lines. Null when the source does not say which lines it was
 * drawn from (written before F-119) and the totals agree: `differsFromInvoice` then reads the
 * invoice's own lines.
 */
function billDiffersFromDrawn(bill: WmsBill, drawn: DrawnBill): boolean | null {
  if (!bill.approved) return true;
  if (drawn.totalCents === null || drawn.totalCents !== bill.totalCents.toString()) return true;
  if (drawn.lines === null) return null;
  if (drawn.customerId !== bill.customerId || drawn.periodEnd !== bill.periodEnd) return true;
  return printOf(drawn.lines) !== printOf(drawnLinesOf(bill));
}

/**
 * Whether the bill differs from what the invoice holds. A source written before F-119 has no lines,
 * so the amounts of the invoice's own warehouse lines are compared (Ledger never changes those:
 * their amount belongs to WMS, `amount_from_source`).
 */
async function differsFromInvoice(
  tx: Transaction,
  ctx: DomainContext,
  invoiceId: string,
  bill: WmsBill,
  drawn: DrawnBill,
): Promise<boolean> {
  const found = billDiffersFromDrawn(bill, drawn);
  if (found !== null) return found;
  const held = await tx.execute<{ cents: string }>(
    sql`select amount_cents::text as cents from ledger.invoice_lines
         where org_id = ${ctx.orgId}::uuid and invoice_id = ${invoiceId}::uuid and source_ref like 'wms:line:%'`,
  );
  return (
    centsPrint(held.rows.map((row) => row.cents)) !== centsPrint(drawnLinesOf(bill).map((line) => line.cents))
  );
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
        values (${ctx.orgId}::uuid, ${invoiceId}::uuid, 'wms_bill', ${billRef(bill.id)}, ${JSON.stringify({ billNumber: bill.billNumber, periodEnd: bill.periodEnd, totalCents: bill.totalCents.toString(), customerId: bill.customerId, lines: drawnLinesOf(bill) })}::jsonb)`,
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
  /** Everything the invoice was last drawn from. */
  readonly drawn: DrawnBill;
  /** A draft waiting for its bill (a source flag nobody cleared). */
  readonly waiting: boolean;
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
    meta: unknown;
    flagged: boolean;
  }>(
    sql`select i.id, i.status, i.number, i.version, i.total_cents::text, s.meta,
               (i.source_flag is not null and i.source_flag_cleared_at is null) as flagged
          from ledger.invoices i
          left join lateral (select meta from ledger.invoice_sources s
                              where s.org_id = i.org_id and s.invoice_id = i.id and s.source_type = 'wms_bill' and s.active
                              order by s.created_at desc limit 1) s on true
         where i.org_id = ${ctx.orgId}::uuid and i.source = 'wms' and i.source_ref = ${billRef(billId)} and i.deleted_at is null and i.status <> 'void'
         order by i.created_at desc limit 1 for update of i`,
  );
  const row = result.rows[0];
  if (!row) return null;
  const drawn = drawnOf(row.meta);
  return {
    id: row.id,
    status: row.status,
    number: row.number,
    version: row.version,
    totalCents: row.total_cents,
    drawnBillNumber: drawn.billNumber,
    drawnTotalCents: drawn.totalCents,
    drawn,
    waiting: row.status === 'draft' && row.flagged,
  };
}

const billLabel = (billNumber: string | null) => (billNumber ? `WMS bill ${billNumber}` : 'The WMS bill');

/** The sentence a sent invoice is flagged with: the bill, what changed, and what to do. */
function sentFlagText(live: LiveInvoice, state: WmsBillState, note: WmsChangeNote, currency: string): string {
  const bill = state.kind === 'found' ? state.bill : null;
  const label = billLabel(bill?.billNumber ?? note.billNumber ?? live.drawnBillNumber);
  const invoice = live.number ? `invoice ${live.number}` : 'this invoice';
  const said = changeWords(note.changes);
  if (bill?.exported)
    return `${label} was exported to accounting in WMS after ${invoice} was sent, so it may be invoiced twice. The invoice was not changed. Credit this invoice or take the bill out of the accounting system, then mark this handled.`;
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

/** The sentence a sent invoice is flagged with when its bill was renumbered and nothing else changed. */
function renumberFlagText(live: LiveInvoice, from: string, to: string): string {
  const invoice = live.number ? `invoice ${live.number}` : 'this invoice';
  return `WMS bill ${from} was renumbered ${to} in WMS after ${invoice} was sent, and the invoice still shows ${from}. The amounts did not change, so there is nothing to credit. Tell the customer the new number if they match payments to it, then mark this handled.`;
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
  if (!result.rows[0]?.currency) throw invalid('Complete Ledger setup before importing.');
  return result.rows[0].currency;
}

/** Why Ledger does not draft a bill WMS exported to accounting (F-125, OR-75). */
const exportedText = (billNumber: string | null) =>
  `${billLabel(billNumber)} was exported to accounting in WMS, so Ledger does not draft it. A bill is invoiced in one place only.`;

/** Removes the draft of a bill that was canceled, deleted or exported to accounting in WMS. */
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
 * with its activity row, from the bill as it is now. The bill row is read `FOR SHARE` on a system
 * transaction that stays open until that write has committed (F-125), so a WMS export, which locks
 * the bill before it asks Ledger, either waits and then sees the draft, or goes first and the draft
 * reads the bill exported. `sent` is "Send to Ledger" (or the automatic draft): it drafts an
 * approved bill on no invoice. `changed` is any later change in WMS: it acts only on the invoice
 * Ledger already holds. No rights check: callers check (`draftWmsBillNow`) or run as the automation.
 *
 * ONE transaction and one connection, like a send (`holdWmsBillForSend`): the bill is read as the
 * owner (WMS schemas have no Ledger policy), then the transaction narrows to this workspace's plain
 * role (`narrowToWorkspace`) and the draft is written on it. WMS's `write` level is read before the
 * transaction opens. So a draft never holds one connection while it waits for another, and drafts
 * at once (the take in loop, the automatic drafts on opening the invoice list, a draft by hand) go
 * through on a pool of one.
 */
export const applyWmsBill = scoped(async function applyWmsBill(
  ctx: DomainContext,
  billId: string,
  change: 'sent' | 'changed',
  note: WmsChangeNote = NO_NOTE,
): Promise<DraftResult> {
  return applyBillWithReceipt(ctx, billId, change, note);
});

class BillClaimLost extends Error {}

/** A claimed bill's invoice, activity and exact inbox receipt must commit together. */
async function applyBillWithReceipt(
  ctx: DomainContext,
  billId: string,
  change: 'sent' | 'changed',
  note: WmsChangeNote,
  claim?: SQL,
): Promise<DraftResult> {
  // An agent write is one transaction of the plain role, which cannot read WMS. Agents never draft
  // from WMS; were one to, it must not commit a draft outside its write.
  if (currentUnitOfWork()) throw new Error('A WMS bill is not drafted inside an agent write.');
  const wmsLevel = await wmsWriteLevel(ctx);
  return asSystem('sibling read: holds this workspace own warehouse bill while Ledger drafts from it', () =>
    db.transaction(async (hold) => {
      const state = await loadWmsBill(ctx, billId, { wmsLevel, holdOn: hold });
      if (state.kind === 'unavailable')
        return {
          kind: 'deferred',
          reason: 'KitStak WMS is not open to Ledger right now. Ledger takes this bill in once it is.',
        } as const;
      await narrowToWorkspace(hold, ctx.orgId);
      return withOrg(ctx.orgId, async () => {
        const result: DraftResult =
          state.kind === 'no_wms' || (state.kind === 'missing' && change === 'sent')
            ? { kind: 'skipped', reason: 'That warehouse bill is not in this workspace.' }
            : await writeFromBill(hold, ctx, billId, change, note, state);
        if (claim) {
          const done = await hold.execute(
            sql`update ledger.bridge_events set claimed_until = null, last_error = null,
                     processed_at = clock_timestamp(), updated_at = clock_timestamp()
                 where ${claim} returning id`,
          );
          if (done.rows.length !== 1) throw new BillClaimLost();
        }
        return result;
      });
    }),
  );
}

/** The write half of `applyWmsBill`, on the transaction that holds the bill row (narrowed to the workspace). */
async function writeFromBill(
  tx: Transaction,
  ctx: DomainContext,
  billId: string,
  change: 'sent' | 'changed',
  note: WmsChangeNote,
  state: WmsBillState,
): Promise<DraftResult> {
  const bill = state.kind === 'found' ? state.bill : null;
  const live = await liveInvoiceFor(tx, ctx, billId);
  if (!live) {
    if (change === 'changed')
      return { kind: 'skipped', reason: 'The warehouse bill is not on an invoice here.' } as const;
    if (bill?.exported) return { kind: 'skipped', reason: exportedText(bill.billNumber) } as const;
    if (!bill?.approved) return { kind: 'skipped', reason: 'The warehouse bill is not approved.' } as const;
  }
  const billNumber = bill?.billNumber ?? note.billNumber ?? live?.drawnBillNumber ?? null;
  if (live && live.status !== 'draft') {
    if (change === 'sent') return { kind: 'already', invoiceId: live.id } as const;
    // Only a real difference is flagged: a note for the state the invoice was drawn from (the
    // approval of a bill drafted from the picker and sent before the tick) asks for no credit.
    // A bill exported to accounting is always flagged, amounts unchanged or not: the customer
    // may be billed twice (F-125, OR-75).
    if (bill && !bill.exported && !(await differsFromInvoice(tx, ctx, live.id, bill, live.drawn))) {
      // A bill renumbered with nothing else changed asks for no credit: it is flagged only when the
      // invoice the customer has shows the old number (in its memo).
      const from = renumberedFrom(live.drawn, bill);
      if (!from || !memoShows(await memoOf(tx, ctx, live.id), from))
        return { kind: 'unchanged', invoiceId: live.id } as const;
      await flagSent(tx, ctx, live.id, renumberFlagText(live, from, bill.billNumber!));
      return { kind: 'flagged', invoiceId: live.id } as const;
    }
    await flagSent(tx, ctx, live.id, sentFlagText(live, state, note, await currencyOf(tx, ctx, live.id)));
    return { kind: 'flagged', invoiceId: live.id } as const;
  }
  if (live && (!bill || bill.status === 'Canceled')) {
    await removeDraft(tx, ctx, live, `${billLabel(billNumber)} was ${bill ? 'canceled' : 'deleted'} in WMS.`);
    return { kind: 'removed', invoiceId: live.id } as const;
  }
  if (live && bill?.exported) {
    await removeDraft(tx, ctx, live, `${billLabel(billNumber)} was exported to accounting in WMS.`);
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
  if (live) {
    // A note that brings nothing new changes nothing: a draft is redrawn only when the bill differs
    // from what it was drawn from. A draft that waited for its bill is let go.
    if (!(await differsFromInvoice(tx, ctx, live.id, bill, live.drawn))) {
      const from = renumberedFrom(live.drawn, bill);
      if (live.waiting || from) await releaseDraft(tx, ctx, live, bill, note, from);
      return from
        ? ({ kind: 'redrawn', invoiceId: live.id } as const)
        : ({ kind: 'unchanged', invoiceId: live.id } as const);
    }
    const doc = await redrawDraft(tx, ctx, live, bill);
    await logActivity(tx, ctx, {
      verb: 'invoice.edited',
      entityType: 'invoice',
      entityId: live.id,
      before: { totalCents: live.totalCents },
      after: { totalCents: doc.totalCents.toString() },
      meta: {
        draft: true,
        source: 'wms',
        billNumber: bill.billNumber,
        changes: note.changes,
        ...(renumberedFrom(live.drawn, bill) ? { renumberedFrom: live.drawn.billNumber } : {}),
      },
    });
    return { kind: 'redrawn', invoiceId: live.id } as const;
  }
  const doc = await prepareDocument(tx, ctx, {
    customerId: bill.customerId!,
    issueDate: bill.periodEnd,
    termsId: null,
    dueDate: null,
    poNumber: null,
    memo: memoFor(bill),
    internalNote: null,
    lines: await linesFor(tx, ctx, bill),
  });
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
}

type DraftLineRow = {
  item_id: string | null;
  description: string;
  quantity: string;
  unit_price: string;
  account_id: string;
  tax_rate_id: string | null;
  service_date: string | null;
  source_ref: string | null;
  pulse_job_id: string | null;
  amount_from_source: boolean;
};

const isBillLine = (sourceRef: string | null) => Boolean(sourceRef?.startsWith('wms:line:'));

/**
 * Redraws a draft from its bill, keeping what a person did in Ledger: the header (date, terms, due
 * date, PO number, memo, internal note), the lines that did not come from the bill (a surcharge, a
 * Pulse job) in their place, the discount, and on each bill line the tax rate, item and income
 * account of the line with the same description before. Only the bill's lines and amounts change.
 */
async function redrawDraft(tx: Transaction, ctx: DomainContext, live: LiveInvoice, bill: WmsBill) {
  const head = await tx.execute<{
    issue_date: string;
    due_date: string | null;
    terms_id: string | null;
    po_number: string | null;
    memo: string | null;
    internal_note: string | null;
  }>(
    sql`select issue_date::text as issue_date, due_date::text as due_date, terms_id, po_number, memo, internal_note
          from ledger.invoices where org_id = ${ctx.orgId}::uuid and id = ${live.id}::uuid`,
  );
  const was = head.rows[0]!;
  const rows = await tx.execute<DraftLineRow>(
    sql`select item_id, description, quantity::text as quantity, unit_price::text as unit_price, account_id, tax_rate_id,
               service_date::text as service_date, source_ref, pulse_job_id::text as pulse_job_id, amount_from_source
          from ledger.invoice_lines where org_id = ${ctx.orgId}::uuid and invoice_id = ${live.id}::uuid order by position`,
  );
  const before = new Map<string, DraftLineRow>();
  for (const row of rows.rows)
    if (isBillLine(row.source_ref) && !before.has(row.description.trim()))
      before.set(row.description.trim(), row);
  const billLines = (await linesFor(tx, ctx, bill)).map((line): InvoiceLineInput => {
    const kept = before.get(line.description.trim());
    return kept
      ? { ...line, itemId: kept.item_id, accountId: kept.account_id, taxRateId: kept.tax_rate_id }
      : line;
  });
  const lines: InvoiceLineInput[] = [];
  let placed = false;
  for (const row of rows.rows) {
    if (discountFromRef(row.source_ref)) continue;
    if (isBillLine(row.source_ref)) {
      if (!placed) lines.push(...billLines);
      placed = true;
      continue;
    }
    lines.push({
      itemId: row.item_id,
      description: row.description,
      quantity: row.quantity,
      unitPrice: row.unit_price,
      accountId: row.account_id,
      taxRateId: row.tax_rate_id,
      serviceDate: row.service_date,
      sourceRef: row.source_ref,
      pulseJobId: row.pulse_job_id,
      amountFromSource: row.amount_from_source,
    });
  }
  if (!placed) lines.unshift(...billLines);
  const discountRow = rows.rows.find((row) => discountFromRef(row.source_ref) !== null);
  const input: InvoiceInput = {
    customerId: bill.customerId!,
    issueDate: was.issue_date,
    termsId: was.terms_id,
    dueDate: was.due_date,
    poNumber: was.po_number,
    memo: renumberedMemo(was.memo, live.drawn.billNumber, bill.billNumber),
    internalNote: was.internal_note,
    lines,
    discount: discountRow ? discountFromRef(discountRow.source_ref) : null,
  };
  const doc = await prepareDocument(tx, ctx, input, await ratesInUse(tx, ctx, live.id));
  await writeHeader(tx, ctx, live.id, doc, null);
  await writeLines(tx, ctx, live.id, doc.lines);
  await writeSources(tx, ctx, live.id, bill);
  await tx.execute(
    sql`update ledger.invoices set source_flag = null, source_flagged_at = null, source_flag_cleared_at = null, source_flag_cleared_by = null
         where org_id = ${ctx.orgId}::uuid and id = ${live.id}::uuid and source_flag is not null`,
  );
  return doc;
}

/**
 * Lets a draft whose bill is approved as it was drawn go on: a waiting draft is let go, and a bill
 * renumbered in WMS (`renumberedFrom`) gives the draft its new number, on its `wms_bill` source and
 * in the memo where it still shows the old one. No redraw: nothing else changes.
 */
async function releaseDraft(
  tx: Transaction,
  ctx: DomainContext,
  live: LiveInvoice,
  bill: WmsBill,
  note: WmsChangeNote,
  oldNumber: string | null,
): Promise<void> {
  await tx.execute(
    sql`update ledger.invoices set source_flag = null, source_flagged_at = null, source_flag_cleared_at = null, source_flag_cleared_by = null,
               version = version + 1, updated_at = now()
         where org_id = ${ctx.orgId}::uuid and id = ${live.id}::uuid`,
  );
  if (oldNumber) {
    const memo = renumberedMemo(await memoOf(tx, ctx, live.id), oldNumber, bill.billNumber);
    await tx.execute(
      sql`update ledger.invoices set memo = ${memo} where org_id = ${ctx.orgId}::uuid and id = ${live.id}::uuid`,
    );
    await tx.execute(
      sql`update ledger.invoice_sources set meta = jsonb_set(meta, '{billNumber}', to_jsonb(${bill.billNumber}::text)), updated_at = now()
           where org_id = ${ctx.orgId}::uuid and invoice_id = ${live.id}::uuid and source_type = 'wms_bill' and active`,
    );
  }
  await logActivity(tx, ctx, {
    verb: 'invoice.edited',
    entityType: 'invoice',
    entityId: live.id,
    meta: {
      draft: true,
      source: 'wms',
      billNumber: bill.billNumber,
      changes: note.changes,
      ...(live.waiting ? { released: true } : {}),
      ...(oldNumber ? { renumberedFrom: oldNumber } : {}),
    },
  });
}

async function memoOf(tx: Transaction, ctx: DomainContext, invoiceId: string): Promise<string | null> {
  const result = await tx.execute<{ memo: string | null }>(
    sql`select memo from ledger.invoices where org_id = ${ctx.orgId}::uuid and id = ${invoiceId}::uuid`,
  );
  return result.rows[0]?.memo ?? null;
}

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
const WMS_NOT_FULL =
  'This draft was made from a WMS bill, and KitStak WMS is not in full access for this workspace now (view only or not in the plan), so Ledger does not send it. Send it once WMS is back in full access, or delete the draft and make the invoice by hand.';

/** The WMS bill a draft was made from, with what it was drawn from, or null. */
async function draftBillOf(
  on: Executor,
  ctx: DomainContext,
  invoiceId: string,
): Promise<{
  readonly billId: string;
  readonly drawn: DrawnBill;
  readonly flag: string | null;
} | null> {
  const head = await on.execute<{
    source: string;
    source_ref: string | null;
    status: string;
    source_flag: string | null;
    cleared: boolean;
    meta: unknown;
  }>(
    sql`select i.source, i.source_ref, i.status, i.source_flag, i.source_flag_cleared_at is not null as cleared, s.meta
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
    drawn: drawnOf(row.meta),
    flag: row.source_flag && !row.cleared ? row.source_flag : null,
  };
}

/** The WMS bill of a draft as the send read it, with the bill row held until the send ends. */
export interface HeldWmsBill {
  readonly billId: string;
  /** Null when the read failed: the send is refused. */
  readonly state: WmsBillState | null;
}

/**
 * Runs the send of one draft on ONE transaction and one connection. For a draft from a WMS bill the
 * transaction starts as the owner (WMS schemas have no Ledger policy), reads the bill with its row
 * `FOR SHARE`, then narrows to this workspace's plain role (`narrowToWorkspace`) and runs `send` on
 * it with the bill it read. WMS cannot change the bill until the send commits: its write waits, and
 * its note then finds the invoice sent. Every read of the send runs on that transaction, so a send
 * never waits for a second connection while it holds the first. A draft not from WMS runs `send` in
 * a plain transaction with no bill.
 */
export const holdWmsBillForSend = scoped(async function holdWmsBillForSend<T>(
  ctx: DomainContext,
  invoiceId: string,
  send: (tx: Transaction, held: HeldWmsBill | null) => Promise<T>,
): Promise<T> {
  const draft = isUuid(invoiceId) ? await draftBillOf(db, ctx, invoiceId) : null;
  if (!draft) return db.transaction((tx) => send(tx, null));
  // An agent write is one transaction of the plain role, which cannot read WMS. Agents never send
  // (agent/actions.ts); were one to, it must not commit a send outside its write.
  if (currentUnitOfWork()) throw new Error('A draft from a WMS bill is not sent inside an agent write.');
  // Read before the transaction opens, so the send never holds one connection while it waits for another.
  const wmsLevel = await wmsWriteLevel(ctx);
  return asSystem('sibling read: holds this workspace own warehouse bill while its invoice is sent', () =>
    db.transaction(async (hold) => {
      let state: WmsBillState | null;
      try {
        // A savepoint: a failed read leaves the transaction usable, and the send refuses with words.
        state = await hold.transaction((read) => loadWmsBill(ctx, draft.billId, { holdOn: read, wmsLevel }));
      } catch (error) {
        console.error('[ledger] WMS bill read failed', error instanceof Error ? error.message : error);
        state = null;
      }
      await narrowToWorkspace(hold, ctx.orgId);
      return withOrg(ctx.orgId, () => send(hold, { billId: draft.billId, state }));
    }),
  );
});

/**
 * Why a draft from a WMS bill may not be sent now, or null when it may. Runs inside the send
 * transaction with the bill `holdWmsBillForSend` read and holds: the draft waits for its bill (back
 * in Draft in WMS), or the bill as WMS has it now is gone, not approved, or differs from what the
 * draft was drawn from (a change Ledger has not taken in yet). A bill that was not read, or could not
 * be, stops the send. Without a warehouse (no `core.wms_tenants` row), only the draft's own mark
 * counts.
 */
export const wmsSendBlock = scoped(async function wmsSendBlock(
  tx: Transaction,
  ctx: DomainContext,
  invoiceId: string,
  held: HeldWmsBill | null = null,
): Promise<string | null> {
  const draft = await draftBillOf(tx, ctx, invoiceId);
  if (!draft) return null;
  if (draft.flag) return `This draft is not sent. ${draft.flag}`;
  const label0 = billLabel(draft.drawn.billNumber);
  // Sent only with the bill held: a send that did not read it (or read another bill) cannot go out.
  if (!held || held.billId !== draft.billId || held.state === null) return cannotRead(label0);
  const state = held.state;
  if (state.kind === 'no_wms') return null;
  if (state.kind === 'unavailable') return state.why === 'plan' ? WMS_NOT_FULL : cannotRead(label0);
  const label = billLabel(state.kind === 'found' ? state.bill.billNumber : draft.drawn.billNumber);
  if (state.kind === 'missing')
    return `${label} was deleted in WMS, so this draft is not sent. Delete the draft, or make the invoice by hand.`;
  if (state.bill.status === 'Canceled')
    return `${label} was canceled in WMS, so this draft is not sent. Delete the draft, or make the invoice by hand.`;
  if (state.bill.exported)
    return `${label} was exported to accounting in WMS, so this draft is not sent. A bill is invoiced in one place only: delete this draft.`;
  if (!state.bill.approved)
    return `This draft is not sent. ${waitingText(state.bill, draft.drawn.billNumber, 'draft')}`;
  if (await differsFromInvoice(tx, ctx, invoiceId, state.bill, draft.drawn))
    return (await noteWaitingFor(tx, ctx, draft.billId))
      ? `${label} changed in WMS since this draft was made, so it is not sent. Ledger redraws this draft from the approved bill when it takes the change in. Open it again then, and send it.`
      : `${label} changed in WMS since this draft was made, so it is not sent. ${draftAgain}`;
  const from = renumberedFrom(draft.drawn, state.bill);
  if (from)
    return (await noteWaitingFor(tx, ctx, draft.billId))
      ? `WMS bill ${from} was renumbered ${state.bill.billNumber} in WMS since this draft was made, so it is not sent. Ledger puts the new number on this draft when it takes the change in. Open it again then, and send it.`
      : `WMS bill ${from} was renumbered ${state.bill.billNumber} in WMS since this draft was made, so it is not sent. ${draftAgain}`;
  return null;
}, 1);

/** The way out when no note from WMS will bring the change to this draft. */
const draftAgain =
  'Delete this draft, then draft the bill again with From WMS on the Invoices page, so the invoice says what the bill says now.';

/**
 * Whether a note from WMS for this bill is waiting to be taken in (not processed, not parked): only
 * then does a later tick redraw the draft. A bill changed in WMS without a note (an old row whose
 * period end the WMS clean up moved) gets no redraw, so the send says how to draft it again.
 */
async function noteWaitingFor(tx: Transaction, ctx: DomainContext, billId: string): Promise<boolean> {
  const found = await tx.execute<{ ok: boolean }>(
    sql`select exists (select 1 from ledger.bridge_events
                        where org_id = ${ctx.orgId}::uuid and kind in ('wms_bill_sent', 'wms_bill_changed')
                          and target_id = ${billId} and processed_at is null and parked_at is null) as ok`,
  );
  return Boolean(found.rows[0]?.ok);
}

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
 * Only the live holder can settle a note, and only at its original attempt number. WMS noting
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
  // Transfer into the existing idempotent inbox under the delivery lock.
  // A retry never recreates a processed receipt. Invoice drafting still reads the live bill.
  {
    const level = await wmsWriteLevel(ctx);
    for (let n = 0; n < MAX_EVENTS; n++) {
      const result = await deliverBill(
        db,
        ctx.orgId,
        async () => level === 'full',
        async (tx, event) => {
          const queued = await emitLedgerEvent(tx, {
            orgId: ctx.orgId,
            kind: event.type === 'warehouse_bill.sent.v1' ? 'wms_bill_sent' : 'wms_bill_changed',
            targetId: event.entityId,
            payload: {
              billNumber: event.payload.billNumber,
              eventId: event.eventId,
              ...('change' in event.payload
                ? {
                    change: event.payload.change,
                    changes: [{ change: event.payload.change, at: event.occurredAt }],
                  }
                : {}),
            },
          });
          if (!queued) throw new Error('Ledger inbox unavailable');
        },
      );
      if (result === 'empty' || result === 'held') break;
      if (result === 'retry' || result === 'parked') tally.failed++;
    }
  }
  const waiting = sql`org_id = ${ctx.orgId}::uuid and kind in ('wms_bill_sent', 'wms_bill_changed')
    and processed_at is null and parked_at is null and (claimed_until is null or claimed_until < now())`;
  // A worker that crashed on its last try could not park the note itself.
  const parked = await db.execute<{ id: string }>(
    sql`update ledger.bridge_events set parked_at = now(), claimed_until = null, updated_at = now(),
          last_error = coalesce(last_error, 'The final delivery attempt expired.')
        where id in (select id from ledger.bridge_events where ${waiting} and attempts >= ${MAX_ATTEMPTS}
                     order by created_at limit ${MAX_EVENTS} for update skip locked)
        returning id`,
  );
  tally.failed += parked.rows.length;
  const events = await db.execute<{
    id: string;
    kind: string;
    target_id: string;
    payload: unknown;
    attempts: number;
    lease: string;
  }>(
    sql`update ledger.bridge_events set claimed_at = now(), claimed_until = now() + interval '2 minutes', attempts = attempts + 1, updated_at = now()
         where id in (select id from ledger.bridge_events where ${waiting} and attempts < ${MAX_ATTEMPTS}
                       order by created_at limit ${MAX_EVENTS} for update skip locked)
       returning id, kind, target_id, payload, attempts, claimed_at::text as lease`,
  );
  for (const event of events.rows) {
    // A replacement can have the same attempt number. Keep all PostgreSQL timestamp digits.
    const ownsClaim = sql`org_id = ${ctx.orgId}::uuid and id = ${event.id}::uuid
      and processed_at is null and parked_at is null
      and claimed_at = ${event.lease}::timestamptz and claimed_until > clock_timestamp()`;
    try {
      const result = await applyBillWithReceipt(
        ctx,
        event.target_id,
        event.kind === 'wms_bill_changed' ? 'changed' : 'sent',
        changeNoteOf(event.payload),
        sql`${ownsClaim} and attempts = ${event.attempts}`,
      );
      count(result);
      if (result.kind === 'deferred') {
        await db.execute(
          sql`update ledger.bridge_events set claimed_until = null, updated_at = now(),
                     attempts = case when attempts = ${event.attempts} then greatest(attempts - 1, 0) else attempts end
               where ${ownsClaim}`,
        );
      }
    } catch (error) {
      if (error instanceof BillClaimLost) {
        // WMS can replace a note under our lease by resetting its attempts. Drop
        // only that lease after rollback. A successor owns its own timestamp.
        await db.execute(
          sql`update ledger.bridge_events set claimed_until = null, updated_at = now()
               where ${ownsClaim} and attempts = 0`,
        );
        continue;
      }
      tally.failed += 1;
      const message = error instanceof Error ? error.message.slice(0, 500) : 'Unknown error';
      await db.execute(
        sql`update ledger.bridge_events set claimed_until = null, updated_at = now(),
                   last_error = case when attempts = ${event.attempts} then ${message} else last_error end,
                   parked_at = case when attempts = ${event.attempts} and attempts >= ${MAX_ATTEMPTS} then now() end
             where ${ownsClaim}`,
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
           where org_id = ${ctx.orgId}::uuid and id = ${invoiceId}::uuid and source = 'wms' and status <> 'draft' and deleted_at is null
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

/** Ledger's own condition on a WMS bill (its id as text): on no live invoice of this workspace. */
const notOnLiveInvoice =
  (ctx: DomainContext) =>
  (billId: SQL): SQL =>
    sql`not exists (select 1 from ledger.invoices i where i.org_id = ${ctx.orgId}::uuid and i.source = 'wms' and i.source_ref = 'wms:bill:' || ${billId} and i.deleted_at is null and i.status <> 'void')`;

/**
 * Approved bills of this workspace with no live Ledger invoice and not exported to accounting. Empty
 * without WMS or when it cannot be read.
 */
export const approvedBillsNotDrafted = scoped(async function approvedBillsNotDrafted(
  ctx: DomainContext,
): Promise<readonly string[]> {
  try {
    const schema = await wmsBillSchema(ctx);
    if (!schema) return [];
    const bills = await asSystem(
      'sibling read: this workspace own approved warehouse bills to draft (@kitstak/db/wms-bills)',
      () =>
        listApprovedWmsBills(db, {
          schemaName: schema,
          orgId: ctx.orgId,
          withoutExported: true,
          where: notOnLiveInvoice(ctx),
          order: 'period_end',
          limit: MAX_AUTO,
        }),
    );
    return (bills ?? []).map((bill) => bill.id);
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
  /** Exported to accounting from WMS: listed with no action, never drafted here (F-125). */
  readonly exported: boolean;
}

/**
 * Approved warehouse bills on no live invoice for the "From WMS" picker: the ones Ledger may draft
 * first, then the ones WMS exported to accounting, newest first in each. Null without WMS or when it
 * cannot be read.
 */
export const listWmsBillsToDraft = scoped(async function listWmsBillsToDraft(
  ctx: DomainContext,
): Promise<readonly WmsBillToDraft[] | null> {
  await requireRight(ctx, 'invoice:write');
  try {
    const schema = await wmsBillSchema(ctx);
    if (!schema) return null;
    const bills = await asSystem(
      'sibling read: this workspace own approved warehouse bills for the picker (@kitstak/db/wms-bills)',
      () =>
        listApprovedWmsBills(db, {
          schemaName: schema,
          orgId: ctx.orgId,
          where: notOnLiveInvoice(ctx),
          order: 'picker',
          limit: 200,
        }),
    );
    return bills;
  } catch (error) {
    console.error('[ledger] WMS bills read failed', error instanceof Error ? error.message : error);
    return null;
  }
});
