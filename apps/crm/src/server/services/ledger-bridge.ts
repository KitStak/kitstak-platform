/**
 * KitStak Ledger inside the CRM (docs/ledger/SPEC.md 9.6): the item panel Money tab and header
 * line on account items, the read only Balance column on account boards, and the automation
 * trigger "An account is past due by N days" that runs on CRM's own scan.
 *
 * Everything is read through @kitstak/ledger-bridge over the CRM's own executor (one shared
 * Postgres, no browser call to Ledger). Each read fails soft: an org without Ledger in its plan, a
 * database without the ledger schema, a person with no Ledger role or an account that is not a
 * Ledger customer answers `available: false` and the CRM shows nothing about money. Amounts are
 * hidden on the server for people without the money right; they still see days and counts.
 *
 * Sibling rule (CR-4, F-127): a view only Ledger still shows the Money tab, the header line and the
 * Balance column, read only (`readOnly`: no new invoice link, no new Balance column). Adding the
 * column and the past due scan, which runs automations, need full access.
 */
import { runFeedPull } from '@kitstak/db/feed-pulls';
import { integration } from '@kitstak/capabilities/registry';
import 'server-only';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { SiblingUse } from '@kitstak/entitlements';
import {
  getCustomerBalance,
  getCustomerBalances,
  customersForCrmItems,
  getPastDueCustomers,
  LEDGER_STATUS_LABELS,
  ledgerAvailability,
  ledgerUrls,
  listOpenInvoices,
  rowsOf,
  type BridgeExecutor,
  type CustomerBalance,
} from '@kitstak/ledger-bridge';
import { automationRuns, automations, items } from '@/server/db/schema';
import { parseAutomation, runAutomation, type RunResult } from '@/server/automations-engine/engine';
import { orgCrmAccess, orgSiblingLevel } from '@/server/entitlements';
import { env } from '@/server/env';
import { logger } from '@/server/logger';
import { isLedgerBalanceColumn, LEDGER_BALANCE_SOURCE, ledgerHeadline } from '@/lib/ledger-balance';
import { requireBoard, requireItem } from './access';
import { createColumn } from './columns';
import type { ColumnDto } from './contracts/dto';
import type { ServiceContext } from './context';
import { BadRequestError, ConflictError } from '@/server/http/errors';

export type ItemLedgerReason =
  'not_applicable' | 'locked' | 'not_installed' | 'no_access' | 'not_linked' | 'error';

export interface ItemLedgerInvoice {
  readonly number: string;
  readonly issueDate: string;
  readonly dueDate: string | null;
  readonly totalCents: string | null;
  readonly balanceCents: string | null;
  readonly statusLabel: string;
  readonly daysPastDue: number;
  readonly url: string;
}

export interface ItemLedgerDto {
  readonly available: boolean;
  readonly reason: ItemLedgerReason | null;
  /** Ledger origin, for "Open Ledger". */
  readonly ledgerUrl: string;
  readonly moneyHidden: boolean;
  /** Ledger is view only: money shows, with no new invoice link or new Balance column (CR-4). */
  readonly readOnly: boolean;
  /** "Owes $12,400 · 34 days past due", or days and counts only. Null when nothing is open. */
  readonly headline: string | null;
  readonly balance: Omit<CustomerBalance, 'available' | 'coreCustomerId' | 'moneyHidden'> | null;
  readonly invoices: readonly ItemLedgerInvoice[];
  /** The customer page in Ledger (through the CRM link). */
  readonly customerUrl: string | null;
  readonly newInvoiceUrl: string | null;
  /** Where to make this account a Ledger customer, when it is not one yet. */
  readonly customersUrl: string;
  readonly balanceColumn: { readonly exists: boolean; readonly canAdd: boolean };
}

const bridgeDb = (ctx: Pick<ServiceContext, 'db'>) => ctx.db as unknown as BridgeExecutor;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function ledgerBase(): string {
  return env.NEXT_PUBLIC_LEDGER_URL.replace(/\/+$/, '');
}

/**
 * May this org use Ledger from the CRM for `use`? Ledger is a paid app since the launch
 * (docs/ledger/SPEC.md 3.1): the org's `ledger` entitlement and the ledger schema being here. By the
 * sibling rule (CR-4, F-127) `write`, the default, needs full access; `read` (the Money tab, the
 * header line, the Balance column values) also opens a view only Ledger, with `readOnly` set.
 * Never throws.
 */
export async function ledgerOpen(
  ctx: Pick<ServiceContext, 'db' | 'orgId'>,
  use: SiblingUse = 'write',
): Promise<{
  readonly open: boolean;
  readonly readOnly: boolean;
  readonly reason: 'open' | 'locked' | 'not_installed' | 'error';
}> {
  if (!UUID.test(ctx.orgId)) return { open: false, readOnly: false, reason: 'error' };
  try {
    const availability = await ledgerAvailability(bridgeDb(ctx));
    if (!availability.available) return { open: false, readOnly: false, reason: availability.reason };
    const level = await orgSiblingLevel(ctx.orgId, ...integration('crm.ledger.balances', use));
    return level === 'off'
      ? { open: false, readOnly: false, reason: 'locked' }
      : { open: true, readOnly: level === 'read_only', reason: 'open' };
  } catch {
    return { open: false, readOnly: false, reason: 'error' };
  }
}

function unavailable(
  reason: ItemLedgerReason,
  balanceColumn: ItemLedgerDto['balanceColumn'] = { exists: false, canAdd: false },
): ItemLedgerDto {
  return {
    available: false,
    reason,
    ledgerUrl: ledgerBase(),
    moneyHidden: true,
    readOnly: false,
    headline: null,
    balance: null,
    invoices: [],
    customerUrl: null,
    newInvoiceUrl: null,
    customersUrl: `${ledgerBase()}/customers`,
    balanceColumn,
  };
}

/** Does the board already have the Balance column, and may this person add one? */
async function balanceColumnState(
  ctx: ServiceContext,
  boardId: string,
  canEdit: boolean,
): Promise<ItemLedgerDto['balanceColumn']> {
  const rows = rowsOf<{ n: number }>(
    await ctx.db.execute(
      sql`select count(*)::int as n from crm.columns c
           where c.board_id = ${boardId} and c.org_id = ${ctx.orgId} and c.deleted_at is null
             and c.type = 'currency' and c.settings ->> 'source' = ${LEDGER_BALANCE_SOURCE}`,
    ),
  );
  const exists = (rows[0]?.n ?? 0) > 0;
  return { exists, canAdd: !exists && canEdit };
}

/** Money for one CRM account: the Money tab and the header line. Accounts only, top level records. */
export async function getItemLedger(ctx: ServiceContext, itemId: string): Promise<ItemLedgerDto> {
  const { item, board } = await requireItem(ctx, itemId, 'read');
  if (board.kind !== 'accounts' || item.parentItemId !== null) return unavailable('not_applicable');
  // The Money tab is a read: a view only Ledger still shows it, read only (CR-4, F-127).
  const gate = await ledgerOpen(ctx, 'read');
  if (!gate.open) return unavailable(gate.reason === 'open' ? 'error' : gate.reason);
  if (!ctx.userId) return unavailable('no_access');
  // Adding the Balance column sets up a Ledger integration: not while Ledger is view only.
  const canEdit =
    !gate.readOnly &&
    (await requireBoard(ctx, board.id, 'write').then(
      () => true,
      () => false,
    ));
  const columnState = await balanceColumnState(ctx, board.id, canEdit);
  const who = { orgId: ctx.orgId, userId: ctx.userId };
  const balance = await getCustomerBalance(bridgeDb(ctx), who, { crmAccountItemId: item.id });
  if (!balance.available)
    return {
      ...unavailable(balance.reason, balance.reason === 'not_linked' ? columnState : undefined),
      readOnly: gate.readOnly,
    };
  const open = await listOpenInvoices(bridgeDb(ctx), who, {
    coreCustomerId: balance.coreCustomerId,
    limit: 10,
  });
  const urls = ledgerUrls(ledgerBase());
  const { coreCustomerId, moneyHidden } = balance;
  const facts = {
    balanceCents: balance.balanceCents,
    pastDueCents: balance.pastDueCents,
    inDisputeCents: balance.inDisputeCents,
    openCount: balance.openCount,
    oldestOpen: balance.oldestOpen,
    promise: balance.promise,
  };
  return {
    available: true,
    reason: null,
    ledgerUrl: ledgerBase(),
    moneyHidden,
    readOnly: gate.readOnly,
    headline: ledgerHeadline({
      moneyHidden,
      balanceCents: balance.balanceCents,
      openCount: balance.openCount,
      oldestDaysPastDue: balance.oldestOpen?.daysPastDue ?? null,
    }),
    balance: facts,
    invoices: open.available
      ? open.invoices.map((row) => ({
          number: row.number,
          issueDate: row.issueDate,
          dueDate: row.dueDate,
          totalCents: row.totalCents,
          balanceCents: row.balanceCents,
          statusLabel: LEDGER_STATUS_LABELS[row.status],
          daysPastDue: row.daysPastDue,
          url: urls.invoice(row.number),
        }))
      : [],
    customerUrl: urls.customer(coreCustomerId),
    newInvoiceUrl:
      moneyHidden || gate.readOnly
        ? null
        : `${ledgerBase()}/invoices/new?${new URLSearchParams({ customer: coreCustomerId }).toString()}`,
    customersUrl: `${ledgerBase()}/customers`,
    balanceColumn: columnState,
  };
}

/** Adds the read only "Balance" column to the account board this item is on. */
export async function addLedgerBalanceColumn(ctx: ServiceContext, itemId: string): Promise<ColumnDto> {
  const { item, board } = await requireItem(ctx, itemId, 'read');
  if (board.kind !== 'accounts' || item.parentItemId !== null)
    throw new BadRequestError('Only account boards can show a Ledger balance');
  const gate = await ledgerOpen(ctx);
  if (!gate.open) throw new BadRequestError('KitStak Ledger is not open for this workspace');
  const state = await balanceColumnState(ctx, board.id, true);
  if (state.exists) throw new ConflictError('This board already shows the Ledger balance');
  return createColumn(ctx, board.id, {
    title: 'Balance',
    type: 'currency',
    scope: 'item',
    settings: { currency: 'USD', decimals: 0, summary: 'sum', source: LEDGER_BALANCE_SOURCE },
  } as Parameters<typeof createColumn>[2]);
}

/**
 * CRM account item → Ledger customer: the CRM's own `crm.customer_links` first, else Ledger's own
 * pointer read through the bridge (`customersForCrmItems`), never Ledger's tables directly.
 */
async function customersForItems(
  ctx: Pick<ServiceContext, 'db' | 'orgId'>,
  itemIds: readonly string[],
  delivery = false,
): Promise<Map<string, string>> {
  const ids = [...new Set(itemIds.filter((id) => UUID.test(id)))];
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  const own = await customersForCrmItems(bridgeDb(ctx), ctx.orgId, { itemIds: ids });
  if (delivery && !own.available) throw Error('Ledger customer lookup unavailable');
  if (own.available)
    for (const [itemId, customerId] of Object.entries(own.byItem)) out.set(itemId, customerId);
  const list = sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const linked = rowsOf<{ item_id: string; customer_id: string }>(
    await ctx.db.execute(
      sql`select cl.item_id::text as item_id, cl.core_customer_id::text as customer_id from crm.customer_links cl
           where cl.org_id = ${ctx.orgId} and cl.item_id in (${list})`,
    ),
  );
  for (const row of linked) out.set(row.item_id, row.customer_id);
  return out;
}

/**
 * Values for the Balance column, worked out for the person reading the board: item id → column key
 * → currency value, or null where the amount is hidden or the account is not a Ledger customer.
 * Empty when the board has no such column. Never throws.
 */
export async function ledgerBalanceValues(
  ctx: ServiceContext,
  itemIds: readonly string[],
  columns: readonly { readonly key: string; readonly type: string; readonly settings: unknown }[],
): Promise<Map<string, Record<string, unknown>>> {
  const keys = columns.filter(isLedgerBalanceColumn).map((column) => column.key);
  const out = new Map<string, Record<string, unknown>>();
  if (keys.length === 0 || itemIds.length === 0) return out;
  const blank = (id: string) => out.set(id, Object.fromEntries(keys.map((key) => [key, null])));
  try {
    // Balances are a read: a view only Ledger still fills the column (CR-4, F-127).
    const gate = await ledgerOpen(ctx, 'read');
    if (!gate.open || !ctx.userId) {
      itemIds.forEach(blank);
      return out;
    }
    const byItem = await customersForItems(ctx, itemIds);
    const balances = await getCustomerBalances(
      bridgeDb(ctx),
      { orgId: ctx.orgId, userId: ctx.userId },
      { coreCustomerIds: [...new Set(byItem.values())] },
    );
    for (const id of itemIds) {
      const customer = byItem.get(id);
      const found = customer && balances.available ? balances.byCustomer[customer] : undefined;
      const cents = found?.balanceCents ?? null;
      const value = cents === null ? null : { amount: Number(cents) / 100, currency: 'USD' };
      out.set(id, Object.fromEntries(keys.map((key) => [key, value])));
    }
  } catch (error: unknown) {
    logger.warn('ledger.balance_column_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    itemIds.forEach(blank);
  }
  return out;
}

const MAX_ITEMS_PER_AUTOMATION = 500;
/** Account items read per board per scan (the bridge maps at most 2000 ids at a time). */
const MAX_BOARD_ITEMS = 2000;

export interface PastDueScanSummary {
  readonly held?: boolean;
  readonly date: string;
  readonly automationsScanned: number;
  readonly runs: readonly RunResult[];
}

/**
 * The "An account is past due by N days" trigger. For each enabled automation on an account board,
 * finds the accounts whose oldest open invoice is at least N days late and runs the automation for
 * each, at most once per account and day. Reads Ledger as the system (days only, never amounts).
 * Does nothing when Ledger is not open for this org.
 */
export async function runLedgerPastDueScan(
  ctx: ServiceContext,
  today = new Date().toISOString().slice(0, 10),
  delivery = false,
): Promise<PastDueScanSummary> {
  const rows = await ctx.db
    .select()
    .from(automations)
    .where(
      and(
        eq(automations.orgId, ctx.orgId),
        eq(automations.enabled, true),
        isNull(automations.deletedAt),
        sql`${automations.trigger} ->> 'type' = 'account_past_due'`,
      ),
    );
  if (rows.length === 0) return { date: today, automationsScanned: 0, runs: [] };
  // Automations write to the CRM, so they run only with full CRM access, like every other scheduled job.
  if ((await orgCrmAccess(ctx.orgId)) !== 'full')
    return { held: delivery || undefined, date: today, automationsScanned: 0, runs: [] };
  // A scan that runs automations from Ledger data is a background job: full Ledger access only (CR-4).
  const gate = await ledgerOpen(ctx);
  if (delivery && !gate.open && gate.reason !== 'locked') throw Error('Ledger unavailable');
  if (!gate.open) return { held: delivery || undefined, date: today, automationsScanned: 0, runs: [] };
  const runs: RunResult[] = [];
  let scanned = 0;
  for (const row of rows) {
    const automation = parseAutomation(row);
    if (!automation || automation.trigger.type !== 'account_past_due') continue;
    scanned += 1;
    const { days } = automation.trigger.config;
    const late = await getPastDueCustomers(bridgeDb(ctx), ctx.orgId, { minDays: days });
    if (delivery && !late.available) throw Error('Ledger past-due read unavailable');
    if (!late.available || late.customers.length === 0) continue;
    const daysByCustomer = new Map(
      late.customers.map((customer) => [customer.coreCustomerId, customer.daysPastDue]),
    );
    const board = rowsOf<{ id: string }>(
      await ctx.db.execute(
        sql`select i.id::text as id from ${items} i
             where i.board_id = ${row.boardId} and i.org_id = ${ctx.orgId} and i.parent_item_id is null
               and i.deleted_at is null and i.archived_at is null
               and not exists (select 1 from ${automationRuns} r where r.automation_id = ${row.id} and r.item_id = i.id and r.trigger_event ->> 'scanDate' = ${today})
             order by i.created_at, i.id
             limit ${MAX_BOARD_ITEMS}`,
      ),
    );
    const customerOf = await customersForItems(
      ctx,
      board.map((item) => item.id),
      delivery,
    );
    const due = board
      .map((item) => ({ id: item.id, customer_id: customerOf.get(item.id) ?? '' }))
      .filter((item) => daysByCustomer.has(item.customer_id))
      .slice(0, MAX_ITEMS_PER_AUTOMATION);
    for (const item of due) {
      const result = await runAutomation(ctx, automation, item.id, {
        type: 'account_past_due',
        boardId: row.boardId,
        itemId: item.id,
        days,
        daysPastDue: daysByCustomer.get(item.customer_id) ?? days,
        scanDate: today,
      });
      if (result) runs.push(result);
    }
  }
  return { date: today, automationsScanned: scanned, runs };
}

// Enabled rules need a daily clock tick even without new invoices. Feed-only workspaces
// must also run so a removed or never-configured rule becomes a successful no-op.
export async function pastDueWorkspaces(db: ServiceContext['db']) {
  return rowsOf<{ org_id: string }>(
    await db.execute(
      sql`select a.org_id::text as org_id from ${automations} a
           where a.enabled and a.deleted_at is null and a.trigger ->> 'type' = 'account_past_due'
         union select d.org_id::text from core.event_deliveries d join core.event_outbox e
           on (d.org_id,d.event_id)=(e.org_id,e.id)
           where d.consumer='crm' and e.source='ledger' and e.kind='ledger_feed.invalidated.v1'
           and e.body#>>'{payload,table}' in ('invoices','payments','payment_applications')
           and d.processed_at is null and d.parked_at is null and d.available_at<=now()`,
    ),
  );
}
export async function reconcilePastDue(db: ServiceContext['db'], orgId: string, today?: string) {
  if ((await orgCrmAccess(orgId)) !== 'full') return 0;
  let runs = 0;
  const reconcile = async (delivery = false) => {
    const summary = await runLedgerPastDueScan(
      { db, orgId, userId: null, roles: ['owner'] },
      today,
      delivery,
    );
    runs += summary.runs.length;
    return summary.held ? ('skipped' as const) : ('ok' as const);
  };
  if (!(await runFeedPull(db, orgId, 'crm', 'ledger', () => reconcile(true)))) await reconcile();
  return runs;
}
export async function runLedgerPastDueScanAllOrgs(
  db: ServiceContext['db'],
  today?: string,
): Promise<{ readonly orgs: number; readonly runs: number }> {
  const orgs = await pastDueWorkspaces(db);
  let runs = 0;
  for (const { org_id: orgId } of orgs) {
    try {
      runs += await reconcilePastDue(db, orgId, today);
    } catch (error: unknown) {
      logger.error('ledger.past_due_scan_failed', {
        orgId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { orgs: orgs.length, runs };
}
