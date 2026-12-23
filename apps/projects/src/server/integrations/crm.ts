/**
 * Read-only access to KitStak CRM records (crm.boards / crm.items / crm.columns) through the
 * shared database. Deals live on `kind='deals'` boards, accounts on `kind='accounts'` boards;
 * the deal stage label comes from the board's `stage` status column settings.
 *
 * Every read here follows the CRM board rule for the reader (AZ-03, F-137, `crm-viewer.ts`): a
 * record on a board the CRM would not show this person is not found, searched or linked.
 */
import { crmRead } from '@kitstak/db/crm-read';
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { integration } from '@kitstak/capabilities/registry';
import { DomainError, invalid } from '@/server/errors';
import { env } from '@/server/env';
import type { DomainContext } from '@/server/domain/_shared';
import {
  getEntitlementsFresh,
  getModuleAccess,
  isDevAllowAll,
  moduleAccess,
  siblingLevel,
  type EntitlementsDb,
  type SiblingUse,
} from '@kitstak/entitlements';
import { crmItemsVisible, visibleCrmItemIds } from './crm-viewer';
import { integrationAvailability } from './detect';

export type CrmItemKind = 'deals' | 'accounts';

export interface CrmItemRef {
  readonly id: string;
  readonly boardId: string;
  readonly kind: string;
  readonly name: string;
  /** Human status/stage label ("Proposal"), or null. */
  readonly status: string | null;
  readonly statusColor: string | null;
  readonly url: string;
}

export function crmItemUrl(orgSlug: string, boardId: string, itemId: string): string {
  return `${env.NEXT_PUBLIC_CRM_URL.replace(/\/+$/, '')}/${orgSlug}/boards/${boardId}?item=${itemId}`;
}

type Row = {
  id: string;
  board_id: string;
  kind: string;
  name: string;
  status_id: string | null;
  labels: unknown;
};

function toRef(ctx: DomainContext, row: Row): CrmItemRef {
  const labels = Array.isArray(row.labels)
    ? (row.labels as { id: string; name: string; color?: string }[])
    : [];
  const label = row.status_id ? labels.find((entry) => entry.id === row.status_id) : undefined;
  return {
    id: row.id,
    boardId: row.board_id,
    kind: row.kind,
    name: row.name,
    status: label?.name ?? null,
    statusColor: label?.color ?? null,
    url: crmItemUrl(ctx.orgSlug, row.board_id, row.id),
  };
}

const SELECT = (orgId: string) => sql`
  select i.id, i.board_id, b.kind, i.name,
         coalesce(i.values #>> '{stage,labelId}', i.values #>> '{status,labelId}', i.values #>> '{health,labelId}') as status_id,
         (select c.settings -> 'labels' from ${crmRead.columns(orgId)} c
            where c.board_id = b.id and c.key in ('stage', 'status', 'health') and c.deleted_at is null
            order by case c.key when 'stage' then 0 when 'status' then 1 else 2 end limit 1) as labels
  from ${crmRead.items(orgId)} i join ${crmRead.boards(orgId)} b on b.id = i.board_id`;

/** Search deals/accounts by name (link pickers). Returns [] when CRM is unavailable. */
export async function searchCrmItems(
  ctx: DomainContext,
  options: { readonly kinds?: readonly CrmItemKind[]; readonly query?: string; readonly limit?: number } = {},
): Promise<CrmItemRef[]> {
  if (!(await integrationAvailability(ctx)).crm) return [];
  const kinds = options.kinds?.length ? [...options.kinds] : ['deals', 'accounts'];
  const term = `%${(options.query ?? '').trim().replace(/[%_]/g, (m) => `\\${m}`)}%`;
  try {
    const visible = await crmItemsVisible(ctx);
    const result = await db.execute<Row>(sql`${SELECT(ctx.orgId)}
      where i.org_id = ${ctx.orgId} and b.kind::text = any(${sql.param(kinds)}::text[]) and i.deleted_at is null and i.archived_at is null
        and b.deleted_at is null and i.parent_item_id is null and i.name ilike ${term}
        and ${visible}
      order by i.updated_at desc limit ${Math.min(options.limit ?? 20, 50)}`);
    return result.rows.map((row) => toRef(ctx, row));
  } catch (error) {
    console.error('[projects] CRM search failed', error);
    return [];
  }
}

/**
 * A new reference needs a live deal or account and full CRM access at write time.
 * Read through the transaction, bypassing any positive plan cached by a picker.
 */
export async function assertCrmReference(
  tx: Executor,
  ctx: DomainContext,
  itemId: string,
  type?: 'crm_item' | 'crm_account',
): Promise<void> {
  const reader = tx as unknown as EntitlementsDb;
  const [provider, use, capability] = integration('projects.crm.deals', 'write');
  const access = isDevAllowAll()
    ? await getModuleAccess(reader, ctx.orgId, provider, capability)
    : moduleAccess((await getEntitlementsFresh(reader, ctx.orgId, { [provider]: capability }))[provider]);
  if (siblingLevel(access, use) !== 'full')
    throw new DomainError('NOT_ENTITLED', 'Full CRM access is needed to link a CRM record.');
  await assertCrmRecordVisible(tx, ctx, itemId, type);
}

/**
 * The record is a live deal or account of this workspace on a board this person may be shown.
 * For a link that needs no CRM write access of its own, such as the client of a new program.
 */
export async function assertCrmRecordVisible(
  tx: Executor,
  ctx: DomainContext,
  itemId: string,
  type?: 'crm_item' | 'crm_account',
): Promise<void> {
  const { dealFacts } = await import('@kitstak/db/crm-deal-facts');
  const facts = await dealFacts(tx, ctx.orgId, itemId);
  if (!facts || (type && facts.boardKind !== (type === 'crm_item' ? 'deal' : 'account')))
    throw invalid('That CRM record is not available in this workspace.');
  // The same answer as a record that does not exist: a hidden board is not confirmed.
  if (!(await visibleCrmItemIds(ctx, [itemId], tx as unknown as Pick<typeof db, 'execute'>)).has(itemId))
    throw invalid('That CRM record is not available in this workspace.');
}

/** Resolve CRM items by id (chips, link refresh). Missing/foreign ids are omitted. */
export async function getCrmItems(
  ctx: DomainContext,
  ids: readonly string[],
  /**
   * `write` (the default) for anything that links, refreshes link caches or runs automations;
   * `read` only for display, which a view only CRM still serves (CR-4, F-127).
   */
  use: SiblingUse = 'write',
): Promise<Map<string, CrmItemRef>> {
  const valid = ids.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (valid.length === 0 || !(await integrationAvailability(ctx, use)).crm) return new Map();
  try {
    const visible = await crmItemsVisible(ctx);
    const result = await db.execute<Row>(sql`${SELECT(ctx.orgId)}
      where i.org_id = ${ctx.orgId} and i.id = any(${sql.param(valid)}::uuid[]) and i.deleted_at is null
        and ${visible}`);
    return new Map(result.rows.map((row) => [row.id, toRef(ctx, row)]));
  } catch (error) {
    console.error('[projects] CRM lookup failed', error);
    return new Map();
  }
}

/**
 * Deal facts for the program wizard (docs/programs/SPEC.md 6.2): value, currency, won flag,
 * account and the rates read from the deal's columns, through the shared reader in
 * `@kitstak/db/crm-deal-facts`. Null when CRM is not installed, the deal is not in this org, or
 * the reader may not see its board. A deal whose account is on a board the reader may not see comes
 * back without the account and its client.
 */
export async function dealFactsFor(
  ctx: DomainContext,
  itemId: string,
): Promise<import('@kitstak/db/crm-deal-facts').CrmDealFacts | null> {
  const { dealFacts } = await import('@kitstak/db/crm-deal-facts');
  try {
    if (!(await visibleCrmItemIds(ctx, [itemId])).has(itemId)) return null;
    const facts = await dealFacts(
      db as unknown as import('@kitstak/db/crm-deal-facts').Executor,
      ctx.orgId,
      itemId,
    );
    // A deal's account sits on another board. Its name and client are part of that board.
    const account = facts?.accountItemId;
    if (!facts || !account || account === itemId || (await visibleCrmItemIds(ctx, [account])).has(account))
      return facts;
    return { ...facts, accountItemId: null, accountName: null, coreCustomerId: null };
  } catch {
    return null;
  }
}

/** What a new project can take from a CRM deal or account (fix list F-29). */
export interface CrmRecordPrefill {
  readonly customerIssue?: 'inactive' | 'unavailable';
  /** The deal or account name. */
  readonly name: string;
  /** The client (core customer) the account is linked to, with its name. Null when it has none. */
  readonly customer: { readonly id: string; readonly title: string } | null;
}

/**
 * The name and linked client of a CRM deal or account, so a project started from it does not need
 * them typed again: a deal's account, and that account's linked WMS client (`crm.customer_links`).
 * Null when CRM is not available or the record is not in this org.
 */
export async function crmRecordPrefill(ctx: DomainContext, itemId: string): Promise<CrmRecordPrefill | null> {
  if (!(await integrationAvailability(ctx)).crm) return null;
  const facts = await dealFactsFor(ctx, itemId);
  if (!facts) return null;
  let customer: CrmRecordPrefill['customer'] = null;
  if (facts.coreCustomerId) {
    try {
      const result = await db.execute<{ name: string }>(
        sql`select name from core.customers where id = ${facts.coreCustomerId}::uuid and org_id = ${ctx.orgId}::uuid and deleted_at is null`,
      );
      const name = result.rows[0]?.name;
      if (name) customer = { id: facts.coreCustomerId, title: name };
      else return { name: facts.name, customer: null, customerIssue: 'inactive' };
    } catch (error) {
      console.error('[projects] CRM client lookup failed', error);
      return { name: facts.name, customer: null, customerIssue: 'unavailable' };
    }
  }
  return { name: facts.name, customer };
}
