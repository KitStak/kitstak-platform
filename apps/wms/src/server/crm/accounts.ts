/**
 * KitStak CRM accounts inside the WMS (fix list F-68 and F-29): which CRM account a WMS client is
 * linked to, a search over the organization's CRM accounts for the "Link to CRM" picker and the
 * "Start from a CRM account" step of a new client, and the link itself.
 *
 * The link is the one the CRM already keeps: `crm.customer_links` ties a CRM account (a row on a
 * board of kind 'accounts') to a `core.customers` row, and a WMS client id IS its core customer id
 * (write-through sync). Linking here writes the same row the CRM's "Linked WMS client" field writes,
 * with the same rule: one WMS client per CRM account. Both apps share one Postgres.
 *
 * Fails soft: no CRM schema (PGlite tests, standalone installs), no `crm` entitlement, or a person
 * who is not a member of the organization or may read no CRM records all read as `available: false`,
 * and the UI hides the CRM parts. A link write in those cases is refused. Accounts are read, searched
 * and linked only on boards the person can open in the CRM (F-179).
 *
 * The sibling rule (CR-4, F-127): the linked accounts are a read, so a view only CRM still shows
 * them, read only (`readOnly`, no "Link to CRM"). The pickers, the "start from" prefill and the link
 * itself are writes and need CRM at full access.
 */
import { crmRead } from '@kitstak/db/crm-read';
import { linkCrmCustomer } from '@kitstak/db/crm-customer-links';
import { integration, WMS_PROVIDERS } from '@kitstak/capabilities/registry';
import { eq, sql, type SQL } from 'drizzle-orm';
import type { SiblingUse } from '@kitstak/entitlements';
import { buildAppOriginOptions, resolveAppOrigin } from '@kitstak/ui/app-urls';
import type { AppDb } from '@/server/api/db';
import { AppError, notFoundError } from '@/server/api/errors';
import type { AuthContext } from '@/server/auth/context';
import { warehouseOrgId } from '@/server/auth/credentials';
import { wmsSiblingLevel } from '@/server/auth/entitlements';
import { assertInScope } from '@/server/auth/scope';
import { crmBoardsOf } from '@/server/crm/viewer';
import { rowsOf } from '@/server/db/sql';
import * as schema from '@/server/db/schema';

export interface CrmAccountRef {
  readonly id: string;
  readonly name: string;
  /** Opens the account in the CRM. */
  readonly url: string;
  /** The WMS client this account is linked to, or null. */
  readonly linkedClientId: string | null;
}

export interface ClientCrmDto {
  /** CRM is installed, licensed and this person is in the organization. */
  readonly available: boolean;
  /** True when CRM is view only: the linked accounts show, and nothing can be linked from here. */
  readonly readOnly: boolean;
  readonly crmUrl: string;
  /** CRM accounts linked to this client (usually one). */
  readonly accounts: readonly CrmAccountRef[];
}

export interface CrmAccountSearchDto {
  readonly available: boolean;
  readonly crmUrl: string;
  readonly accounts: readonly CrmAccountRef[];
}

const SEARCH_LIMIT = 20;

export function crmUrl(): string {
  return resolveAppOrigin('crm', process.env.NEXT_PUBLIC_CRM_URL, buildAppOriginOptions());
}

/** A CRM account's page: the accounts board with the item panel open (the CRM's own deep link). */
export function crmAccountUrl(base: string, orgSlug: string, boardId: string, itemId: string): string {
  return `${base}/${encodeURIComponent(orgSlug)}/boards/${boardId}?item=${itemId}`;
}

/** The sentence for a link refused because CRM is view only. */
export const CRM_VIEW_ONLY_MESSAGE =
  'KitStak CRM is view only right now, so accounts cannot be linked. Pick a plan in the Portal to link them.';

interface CrmAccess {
  readonly orgId: string;
  readonly orgSlug: string;
  /** CRM is view only: reads only. Never true for the `write` use. */
  readonly readOnly: boolean;
  /** The boards (alias `b`) this person can open in the CRM. */
  readonly visible: SQL;
}

/**
 * The org and its slug when the CRM may be used from here for `use` (CR-4), else null. The
 * default is `write`, full access only; only a display read passes `read`. Never throws.
 */
async function crmAccess(db: AppDb, auth: AuthContext, use: SiblingUse = 'write'): Promise<CrmAccess | null> {
  try {
    const [installed] = rowsOf<{ ok: boolean }>(
      await db.execute(
        sql`select (to_regclass('crm.customer_links') is not null and to_regclass('crm.items') is not null
                    and to_regclass('crm.boards') is not null) as ok`,
      ),
    );
    if (installed?.ok !== true) return null;
    const orgId = await warehouseOrgId(db);
    if (!orgId) return null;
    const level = await wmsSiblingLevel(db, orgId, ...integration(WMS_PROVIDERS.accounts, use));
    if (level === 'off') return null;
    const [org] = rowsOf<{ slug: string | null; member: boolean }>(
      await db.execute(
        sql`select o.slug,
                   exists (select 1 from core.member m where m.organization_id = o.id and m.user_id = ${auth.user.id}::uuid
                           and lower(m.role) !~ '(^|,)[[:space:]]*deactivated:') as member
            from core.organization o where o.id = ${orgId}::uuid`,
      ),
    );
    if (!org?.slug || org.member !== true) return null;
    const visible = await crmBoardsOf(db, { orgId, userId: auth.user.id });
    if (!visible) return null;
    return { orgId, orgSlug: org.slug, readOnly: level === 'read_only', visible };
  } catch (error) {
    console.warn('[crm] accounts unavailable', error);
    return null;
  }
}

async function requireClient(
  db: AppDb,
  auth: AuthContext,
  clientId: string,
): Promise<{ id: string; name: string }> {
  const t = schema.clients;
  const [row] = await db.select({ id: t.id, name: t.name }).from(t).where(eq(t.id, clientId)).limit(1);
  if (!row) throw notFoundError('Client');
  assertInScope(auth.scope, { clientId: row.id }, 'Client');
  return row;
}

type AccountRow = { id: string; board_id: string; name: string; linked_client_id: string | null };

function toRef(base: string, access: CrmAccess, row: AccountRow): CrmAccountRef {
  return {
    id: row.id,
    name: row.name,
    url: crmAccountUrl(base, access.orgSlug, row.board_id, row.id),
    linkedClientId: row.linked_client_id,
  };
}

const ACCOUNT_SELECT = (orgId: string) => sql`
  select i.id::text as id, i.board_id::text as board_id, i.name,
         (select l.core_customer_id::text from ${crmRead.customer_links(orgId)} l
           where l.item_id = i.id and l.org_id = i.org_id limit 1) as linked_client_id
  from ${crmRead.accountRows(orgId)} i join ${crmRead.boards(orgId)} b on b.id = i.board_id`;

const LIVE_ACCOUNT = sql`b.kind::text = 'accounts' and i.deleted_at is null and i.archived_at is null
  and b.deleted_at is null and i.parent_item_id is null`;

/** The CRM accounts linked to this WMS client. A view only CRM still shows them, read only. */
export async function getClientCrm(db: AppDb, auth: AuthContext, clientId: string): Promise<ClientCrmDto> {
  await requireClient(db, auth, clientId);
  const base = crmUrl();
  const access = await crmAccess(db, auth, 'read');
  if (!access) return { available: false, readOnly: false, crmUrl: base, accounts: [] };
  try {
    const rows = rowsOf<AccountRow>(
      await db.execute(sql`${ACCOUNT_SELECT(access.orgId)}
        join ${crmRead.customer_links(access.orgId)} cl on cl.item_id = i.id and cl.org_id = i.org_id
        where i.org_id = ${access.orgId}::uuid and cl.core_customer_id = ${clientId}::uuid and ${LIVE_ACCOUNT} and ${access.visible}
        order by i.name limit 10`),
    );
    return {
      available: true,
      readOnly: access.readOnly,
      crmUrl: base,
      accounts: rows.map((row) => toRef(base, access, row)),
    };
  } catch (error) {
    console.warn('[crm] client accounts skipped', error);
    return { available: false, readOnly: false, crmUrl: base, accounts: [] };
  }
}

function likeTerm(query: string): string {
  return `%${query.trim().replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/**
 * CRM accounts by name, most recently changed first, for the link and "start from" pickers. Both
 * pickers lead to a write, so this needs CRM at full access (the default `write` use).
 */
export async function searchCrmAccounts(
  db: AppDb,
  auth: AuthContext,
  query: string,
  itemId?: string,
): Promise<CrmAccountSearchDto> {
  const base = crmUrl();
  const access = await crmAccess(db, auth);
  if (!access) return { available: false, crmUrl: base, accounts: [] };
  try {
    // `itemId`: the one account a CRM "Add client" link names (F-29), else a name search.
    const match = itemId ? sql`i.id = ${itemId}::uuid` : sql`i.name ilike ${likeTerm(query)}`;
    const rows = rowsOf<AccountRow>(
      await db.execute(sql`${ACCOUNT_SELECT(access.orgId)}
        where i.org_id = ${access.orgId}::uuid and ${LIVE_ACCOUNT} and ${access.visible} and ${match}
        order by i.updated_at desc limit ${SEARCH_LIMIT}`),
    );
    return { available: true, crmUrl: base, accounts: rows.map((row) => toRef(base, access, row)) };
  } catch (error) {
    console.warn('[crm] account search skipped', error);
    return { available: false, crmUrl: base, accounts: [] };
  }
}

/**
 * Links a CRM account to this WMS client: the same row the CRM's "Linked WMS client" field writes.
 * An account links to one WMS client, so a link the account had to another client is replaced.
 */
export async function linkCrmAccount(
  db: AppDb,
  auth: AuthContext,
  clientId: string,
  itemId: string,
): Promise<ClientCrmDto> {
  await requireClient(db, auth, clientId);
  const access = await crmAccess(db, auth);
  if (!access)
    throw new AppError(
      'INVALID_STATE',
      (await crmAccess(db, auth, 'read'))
        ? CRM_VIEW_ONLY_MESSAGE
        : 'KitStak CRM is not available for this organization.',
    );
  const [item] = rowsOf<{ id: string; board_id: string }>(
    await db.execute(sql`select i.id::text as id, i.board_id::text as board_id from ${crmRead.accountRows(access.orgId)} i join ${crmRead.boards(access.orgId)} b on b.id = i.board_id
      where i.id = ${itemId}::uuid and i.org_id = ${access.orgId}::uuid and ${LIVE_ACCOUNT} and ${access.visible}`),
  );
  if (!item) throw notFoundError('CRM account');
  const [customer] = rowsOf<{ id: string }>(
    await db.execute(
      sql`select id::text as id from core.customers where id = ${clientId}::uuid and org_id = ${access.orgId}::uuid and deleted_at is null`,
    ),
  );
  if (!customer)
    throw new AppError(
      'INVALID_STATE',
      'This client is not shared with the other apps yet. Save it once, then try again.',
    );
  await db.transaction(async (tx) => {
    if (
      !(await linkCrmCustomer(tx, {
        orgId: access.orgId,
        boardId: item.board_id,
        itemId: item.id,
        customerId: clientId,
        mode: 'replace',
      }))
    )
      throw notFoundError('CRM account');
  });
  return await getClientCrm(db, auth, clientId);
}
