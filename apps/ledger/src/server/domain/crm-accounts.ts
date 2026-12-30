/**
 * CRM accounts as Ledger customers (docs/ledger/SPEC.md 9.6).
 *
 *  - Ledger reads from the CRM: the account's name, a billing email (the account's own email
 *    column, else the first email of a contact linked to it) and payment terms (the account's
 *    `payment_terms` column, else a won deal's, when the text parses: "Net 30", "Due on receipt").
 *  - "Add from CRM" on the customer list: an account with no `core.customers` link becomes a
 *    customer. Ledger makes the `core.customers` row and its profile, sets the profile's
 *    `crm_account_item_id`, and writes the `crm.customer_links` row the same way WMS does, all in one
 *    transaction, so the CRM Money tab finds the customer at once.
 *
 * The crm schema has no Ledger policy, so the reads and the link write run `asSystem`, always with
 * this workspace's own org id. A person is offered, and adds, only an account on a board they can open
 * and change in the CRM, and its email and terms come only from records they can open there (AZ-03,
 * F-256). Fails soft: without the CRM module or its tables the picker is not
 * offered and nothing is read.
 */
import { crmRead, crmWritableBoards } from '@kitstak/db/crm-read';
import { crmVisibleItems, loadCrmViewer } from '@kitstak/db/crm-viewer';
import { linkCrmCustomer } from '@kitstak/db/crm-customer-links';
import { requestAddress } from '@kitstak/auth/request-address';
import { domainAccess } from '@kitstak/capabilities';
import { integration } from '@kitstak/capabilities/registry';
import 'server-only';
import { sql } from 'drizzle-orm';
import { parseOrgRole } from '@/lib/permissions';
import { db, type Transaction } from '@/server/db';
import { asSystem, scoped } from '@/server/db/scope';
import { orgSiblingLevel } from '@/server/entitlements';
import type { SiblingUse } from '@kitstak/entitlements';
import { DomainError, notFound } from '@/server/errors';
import { requireRight } from './access';
import { insertCustomer } from './customers';
import { isUuid, type DomainContext } from './_shared';

const MAX_ACCOUNTS = 200;

export interface CrmAccountToAdd {
  readonly itemId: string;
  readonly name: string;
  readonly billingEmail: string | null;
  /** The terms text as the CRM has it, when it parses. */
  readonly termsText: string | null;
  /** The matching Ledger terms, when one is set up. */
  readonly termsId: string | null;
}

export type CrmAccountsToAdd =
  { readonly available: false } | { readonly available: true; readonly accounts: readonly CrmAccountToAdd[] };

/** "Net 30", "net30", "Due on receipt", "Upon receipt" → a terms shape, else null. */
export function parseTermsText(
  text: string | null | undefined,
): { readonly kind: 'net_days'; readonly days: number } | { readonly kind: 'due_on_receipt' } | null {
  const value = (text ?? '').trim().toLowerCase();
  if (!value) return null;
  if (/^(due\s+(on|upon)\s+receipt|upon\s+receipt|on\s+receipt|cod)$/.test(value))
    return { kind: 'due_on_receipt' };
  const net = /^net\s*(\d{1,3})(\s*days?)?$/.exec(value);
  if (!net) return null;
  const days = Number(net[1]);
  return days > 0 && days <= 365 ? { kind: 'net_days', days } : null;
}

/**
 * Is the CRM here for this workspace (module and tables)? Never throws. "Add from CRM" writes the
 * account link into CRM, so it needs full access (`write`, CR-4); `read` also finds a view only CRM.
 */
async function crmReady(ctx: DomainContext, use: SiblingUse = 'write'): Promise<boolean> {
  try {
    if ((await orgSiblingLevel(ctx.orgId, ...integration('ledger.crm.accounts', use))) === 'off')
      return false;
    const found = await asSystem(
      'sibling read: this workspace own CRM accounts, their email and payment terms (the crm schema has no Ledger policy)',
      () =>
        db.execute<{ ok: boolean }>(
          sql`select (to_regclass('crm.items') is not null and to_regclass('crm.boards') is not null and to_regclass('crm.columns') is not null
                    and to_regclass('crm.customer_links') is not null) as ok`,
        ),
    );
    return found.rows[0]?.ok === true;
  } catch (error) {
    console.error('[ledger] CRM availability read failed', error instanceof Error ? error.message : error);
    return false;
  }
}

type AccountRow = {
  readonly item_id: string;
  readonly board_id: string;
  readonly name: string;
  readonly email: string | null;
  readonly terms: string | null;
  readonly deal_terms: string | null;
};

/** Accounts this person can open and change in the CRM, optionally one, with no customer link yet. */
async function readAccounts(ctx: DomainContext, itemId: string | null): Promise<readonly AccountRow[]> {
  const result = await asSystem(
    'sibling read: the CRM roles of this person, and the CRM accounts of this workspace they can open, with email and payment terms (the crm schema has no Ledger policy)',
    async () => {
      const viewer = await loadCrmViewer(db, ctx, {
        parseOrgRole,
        clientIp: requestAddress,
        can: (who, permission) => domainAccess('crm', who, permission, { orgId: ctx.orgId }).allow,
      });
      const visible = crmVisibleItems(viewer);
      return db.execute<AccountRow>(
        sql`select i.id::text as item_id, i.board_id::text as board_id, i.name,
                 coalesce(
                   (select nullif(trim(i.values -> c.key ->> 'email'), '') from ${crmRead.columns(ctx.orgId)} c
                     where c.board_id = i.board_id and c.org_id = i.org_id and c.type = 'email' and c.deleted_at is null order by c.position limit 1),
                   (select nullif(trim(ct.values -> cc.key ->> 'email'), '')
                      from jsonb_array_elements_text(coalesce((select i.values -> c.key -> 'itemIds' from ${crmRead.columns(ctx.orgId)} c
                                                             where c.board_id = i.board_id and c.org_id = i.org_id and c.type = 'connect_boards' and c.key = 'contacts' and c.deleted_at is null limit 1), '[]'::jsonb)) as link(id)
                      join ${crmRead.items(ctx.orgId)} ct on ct.org_id = i.org_id and ct.id::text = link.id and ct.deleted_at is null
                      join ${crmRead.boards(ctx.orgId)} b on b.id = ct.board_id and ${visible}
                      join ${crmRead.columns(ctx.orgId)} cc on cc.board_id = ct.board_id and cc.org_id = ct.org_id and cc.type = 'email' and cc.deleted_at is null
                     where nullif(trim(ct.values -> cc.key ->> 'email'), '') is not null
                     limit 1)
                 ) as email,
                 (select nullif(trim(i.values ->> c.key), '') from ${crmRead.columns(ctx.orgId)} c
                   where c.board_id = i.board_id and c.org_id = i.org_id and c.deleted_at is null and c.type in ('text', 'dropdown')
                     and (c.key = 'payment_terms' or lower(c.title) = 'payment terms') limit 1) as terms,
                 (select nullif(trim(d.values ->> dc.key), '')
                    from jsonb_array_elements_text(coalesce((select i.values -> c.key -> 'itemIds' from ${crmRead.columns(ctx.orgId)} c
                                                           where c.board_id = i.board_id and c.org_id = i.org_id and c.type = 'connect_boards' and c.key = 'deals' and c.deleted_at is null limit 1), '[]'::jsonb)) as link(id)
                    join ${crmRead.items(ctx.orgId)} d on d.org_id = i.org_id and d.id::text = link.id and d.deleted_at is null and d.values -> 'stage' ->> 'labelId' = 'won'
                    join ${crmRead.boards(ctx.orgId)} b on b.id = d.board_id and ${visible}
                    join ${crmRead.columns(ctx.orgId)} dc on dc.board_id = d.board_id and dc.org_id = d.org_id and dc.deleted_at is null and (dc.key = 'payment_terms' or lower(dc.title) = 'payment terms')
                   where nullif(trim(d.values ->> dc.key), '') is not null
                   limit 1) as deal_terms
            from ${crmRead.items(ctx.orgId)} i
            join ${crmRead.boards(ctx.orgId)} b on b.id = i.board_id and b.org_id = i.org_id and b.kind = 'accounts' and b.deleted_at is null
           where i.org_id = ${ctx.orgId}::uuid and i.parent_item_id is null and i.deleted_at is null and i.archived_at is null
             and ${visible} and ${crmWritableBoards(viewer)}
             ${itemId ? sql`and i.id = ${itemId}::uuid` : sql``}
             and not exists (select 1 from ${crmRead.customer_links(ctx.orgId)} cl where cl.org_id = i.org_id and cl.item_id = i.id)
             and not exists (select 1 from ledger.customer_profiles p where p.org_id = i.org_id and p.crm_account_item_id = i.id)
           order by lower(i.name), i.id
           limit ${MAX_ACCOUNTS}`,
      );
    },
  );
  return result.rows;
}

async function termsMatcher(ctx: DomainContext): Promise<(text: string | null) => string | null> {
  const terms = await db.execute<{ id: string; kind: string; days: number | null }>(
    sql`select id, kind, days from ledger.terms where org_id = ${ctx.orgId}::uuid and active order by is_default desc, name`,
  );
  return (text) => {
    const parsed = parseTermsText(text);
    if (!parsed) return null;
    const found = terms.rows.find(
      (row) => row.kind === parsed.kind && (parsed.kind !== 'net_days' || row.days === parsed.days),
    );
    return found?.id ?? null;
  };
}

function toAccount(row: AccountRow, matchTerms: (text: string | null) => string | null): CrmAccountToAdd {
  const termsText = parseTermsText(row.terms)
    ? row.terms
    : parseTermsText(row.deal_terms)
      ? row.deal_terms
      : null;
  return {
    itemId: row.item_id,
    name: row.name,
    billingEmail: row.email?.toLowerCase() ?? null,
    termsText,
    termsId: matchTerms(termsText),
  };
}

/** CRM accounts that are not customers yet, for "Add from CRM". `available: false` without the CRM. */
/** Whether this workspace may use KitStak CRM this way and its tables are there. */
export const crmIsReady = scoped(async function crmIsReady(
  ctx: DomainContext,
  use: SiblingUse = 'write',
): Promise<boolean> {
  return crmReady(ctx, use);
});

export const crmAccountsToAdd = scoped(async function crmAccountsToAdd(
  ctx: DomainContext,
): Promise<CrmAccountsToAdd> {
  await requireRight(ctx, 'invoice:write');
  if (!(await crmReady(ctx))) return { available: false };
  try {
    const [rows, matchTerms] = await Promise.all([readAccounts(ctx, null), termsMatcher(ctx)]);
    return { available: true, accounts: rows.map((row) => toAccount(row, matchTerms)) };
  } catch (error) {
    console.error('[ledger] CRM accounts read failed', error instanceof Error ? error.message : error);
    return { available: false };
  }
});

/** A short unused code from the name: "Beacon Pharma" → BEACONPH, then BEACONPH2 and on. */
async function freeCode(tx: Transaction, orgId: string, name: string): Promise<string> {
  const base = (
    name
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 8) || 'CRM'
  ).slice(0, 8);
  const taken = await tx.execute<{ code: string }>(
    sql`select upper(code) as code from core.customers where org_id = ${orgId}::uuid and upper(code) like ${`${base}%`}`,
  );
  const used = new Set(taken.rows.map((row) => row.code));
  if (!used.has(base)) return base;
  for (let n = 2; n < 1000; n += 1) if (!used.has(`${base}${n}`)) return `${base}${n}`;
  throw new DomainError('CONFLICT', 'Could not find a free customer code. Type one in.', {
    code: 'Type a code.',
  });
}

/**
 * "Add from CRM": makes the customer for one CRM account. `code` is optional (made from the name
 * when empty). Returns the new core customer id.
 */
export const addCustomerFromCrm = scoped(async function addCustomerFromCrm(
  ctx: DomainContext,
  itemId: string,
  code: string | null = null,
): Promise<string> {
  await requireRight(ctx, 'invoice:write');
  if (!isUuid(itemId)) throw notFound('That CRM account');
  if (!(await crmReady(ctx)))
    throw new DomainError('VALIDATION', 'KitStak CRM is not set up for this workspace.');
  const [row] = await readAccounts(ctx, itemId);
  if (!row)
    throw new DomainError(
      'CONFLICT',
      'That CRM account is already a customer, or it is gone. Refresh the list.',
    );
  const account = toAccount(row, await termsMatcher(ctx));
  return asSystem(
    'sibling write: the CRM account link for the customer Ledger just made (crm.customer_links has no Ledger policy)',
    () =>
      db.transaction(async (tx) => {
        const id = await insertCustomer(
          tx,
          ctx,
          {
            code: code?.trim() || (await freeCode(tx, ctx.orgId, account.name)),
            name: account.name,
            phone: null,
            billingContactName: null,
            billingEmails: account.billingEmail ? [account.billingEmail] : [],
            billingAddress: null,
            termsId: account.termsId,
            defaultTaxRateId: null,
            taxExempt: false,
            exemptionNote: null,
            remindersEnabled: true,
            notes: null,
          },
          { source: 'crm', crmAccountItemId: account.itemId },
        );
        await tx.execute(
          sql`update ledger.customer_profiles set crm_account_item_id = ${account.itemId}::uuid, updated_at = now() where org_id = ${ctx.orgId}::uuid and customer_id = ${id}::uuid`,
        );
        if (
          !(await linkCrmCustomer(tx, {
            orgId: ctx.orgId,
            boardId: row.board_id,
            itemId: account.itemId,
            customerId: id,
            mode: 'create',
          }))
        )
          throw new DomainError(
            'CONFLICT',
            'That CRM account is already linked or unavailable. Refresh the list.',
          );
        return id;
      }),
  );
});
