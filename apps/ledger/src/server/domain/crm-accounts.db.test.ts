/**
 * CRM accounts as Ledger customers (docs/ledger/SPEC.md 9.6) on the real database: the picker lists
 * accounts with no customer link and reads their email (own column, else a linked contact) and terms
 * (own column, else a won deal's); "Add from CRM" makes the core customer, its profile with
 * `crm_account_item_id`, and the `crm.customer_links` row; the bridge then maps the account to the
 * customer and the account leaves the picker. Without the CRM tables the picker is not offered.
 * Skipped when no database answers or the crm schema is not migrated here.
 */
import * as linksBridge from '@kitstak/db/crm-customer-links';
import { linkCrmCustomer } from '@kitstak/db/crm-customer-links';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { customersForCrmItems, type BridgeExecutor } from '@kitstak/ledger-bridge';
import { dbGuardStatus } from '@/server/db/system';
import { ensureLedgerSetup } from '@/server/domain/setup';
import {
  addCustomerFromCrm,
  crmAccountsToAdd,
  crmIsReady,
  parseTermsText,
} from '@/server/domain/crm-accounts';
import { connectedApps } from '@/server/domain/connected-apps';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, TEST_DATABASE_URL, type TestOrg } from '@/test/db';

const from = vi.hoisted(() => ({ address: null as string | null }));
vi.mock('@kitstak/auth/request-address', () => ({ requestAddress: async () => from.address }));

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

async function crmHere(org: TestOrg): Promise<boolean> {
  const [row] = await org.query<{ ok: boolean }>(
    "select to_regclass('crm.items') is not null and to_regclass('crm.customer_links') is not null as ok",
  );
  return row?.ok === true;
}

describe('payment terms text from the CRM', () => {
  it('reads Net N and Due on receipt, and nothing else', () => {
    expect(parseTermsText('Net 30')).toEqual({ kind: 'net_days', days: 30 });
    expect(parseTermsText('net45 days')).toEqual({ kind: 'net_days', days: 45 });
    expect(parseTermsText('Due on receipt')).toEqual({ kind: 'due_on_receipt' });
    expect(parseTermsText('whenever')).toBeNull();
    expect(parseTermsText(null)).toBeNull();
  });
});

describe.skipIf(!ready)('CRM accounts become Ledger customers (SPEC 9.6)', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let has: boolean;
  let beacon: string;
  let meridian: string;
  let linked: string;

  beforeAll(async () => {
    org = await createTestOrg('crm accounts');
    owner = await org.member('owner', 'CRM Owner');
    await ensureLedgerSetup(org.orgId);
    has = await crmHere(org);
    if (!has) return;
    const q = async (text: string, values: unknown[]) =>
      (await org.query<{ id: string }>(text, values))[0]!.id;
    const ws = await q(
      "insert into crm.workspaces (org_id, name, position) values ($1, 'Sales', 'a0') returning id",
      [org.orgId],
    );
    const board = async (name: string, kind: string) =>
      q(
        'insert into crm.boards (org_id, workspace_id, name, position, kind) values ($1, $2, $3, $4, $5) returning id',
        [org.orgId, ws, name, `a${kind.length}`, kind],
      );
    const accounts = await board('Accounts', 'accounts');
    const contacts = await board('Contacts', 'contacts');
    const deals = await board('Deals', 'deals');
    const group = async (boardId: string) =>
      q(
        "insert into crm.groups (org_id, board_id, title, position) values ($1, $2, 'All', 'a0') returning id",
        [org.orgId, boardId],
      );
    const column = (boardId: string, key: string, title: string, type: string) =>
      org.query(
        'insert into crm.columns (org_id, board_id, key, title, type, position) values ($1, $2, $3, $4, $5::column_type, $3)',
        [org.orgId, boardId, key, title, type],
      );
    await column(accounts, 'contacts', 'Contacts', 'connect_boards');
    await column(accounts, 'deals', 'Deals', 'connect_boards');
    await column(accounts, 'payment_terms', 'Payment terms', 'text');
    await column(contacts, 'email', 'Email', 'email');
    await column(deals, 'payment_terms', 'Payment terms', 'text');
    const [ga, gc, gd] = [await group(accounts), await group(contacts), await group(deals)];
    const item = (boardId: string, groupId: string, name: string, values: object) =>
      q(
        'insert into crm.items (org_id, board_id, group_id, name, position, values) values ($1, $2, $3, $4, $4, $5::jsonb) returning id',
        [org.orgId, boardId, groupId, name, JSON.stringify(values)],
      );
    const nora = await item(contacts, gc, 'Nora Olsen', { email: { email: 'Nora.Olsen@beacon.example' } });
    const won = await item(deals, gd, 'Beacon renewal', {
      stage: { labelId: 'won' },
      payment_terms: 'Net 45',
    });
    const lost = await item(deals, gd, 'Meridian pilot', {
      stage: { labelId: 'lost' },
      payment_terms: 'Net 60',
    });
    beacon = await item(accounts, ga, 'Beacon Pharma', {
      contacts: { itemIds: [nora] },
      deals: { itemIds: [won] },
    });
    meridian = await item(accounts, ga, 'Meridian Industries', {
      payment_terms: 'Due on receipt',
      deals: { itemIds: [lost] },
    });
    linked = await item(accounts, ga, 'Already Linked', {});
    const customer = await q(
      "insert into core.customers (org_id, code, name) values ($1, 'LNK', 'Already Linked') returning id",
      [org.orgId],
    );
    await org.query(
      'insert into crm.customer_links (org_id, board_id, item_id, core_customer_id) values ($1, $2, $3, $4)',
      [org.orgId, accounts, linked, customer],
    );
  }, 120_000);

  afterAll(async () => org?.destroy());

  it('lists accounts with no customer link, with their email and parsed terms', async () => {
    if (!has) return;
    const found = await crmAccountsToAdd(owner);
    expect(found.available).toBe(true);
    if (!found.available) return;
    expect(found.accounts.map((account) => account.name)).toEqual(['Beacon Pharma', 'Meridian Industries']);
    const [b, m] = found.accounts;
    expect(b).toMatchObject({
      itemId: beacon,
      billingEmail: 'nora.olsen@beacon.example',
      termsText: 'Net 45',
    });
    expect(b!.termsId).not.toBeNull();
    expect(m).toMatchObject({ itemId: meridian, billingEmail: null, termsText: 'Due on receipt' });
    expect(found.accounts.some((account) => account.itemId === linked)).toBe(false);
  }, 60_000);

  it('offers and adds only accounts on boards the person can open and change in the CRM (F-256)', async () => {
    if (!has) return;
    const boardId = async (kind: string) =>
      (
        await org.query<{ id: string }>(
          'select id::text as id from crm.boards where org_id = $1 and kind = $2',
          [org.orgId, kind],
        )
      )[0]!.id;
    const [accounts, contacts, deals] = [
      await boardId('accounts'),
      await boardId('contacts'),
      await boardId('deals'),
    ];
    const books = await org.member('member', 'CRM Books');
    await org.query("insert into ledger.member_roles (org_id, user_id, role) values ($1, $2, 'bookkeeper')", [
      org.orgId,
      books.userId,
    ]);
    const privacy = (id: string, value: string) =>
      org.query('update crm.boards set privacy = $3 where org_id = $1 and id = $2', [org.orgId, id, value]);
    const names = async (ctx: DomainContext) => {
      const found = await crmAccountsToAdd(ctx);
      return found.available ? found.accounts.map((account) => account.name) : null;
    };
    expect(await names(books)).toEqual(['Beacon Pharma', 'Meridian Industries']);
    try {
      // Contacts and deals they cannot open give no email and no terms.
      await privacy(contacts, 'private');
      await privacy(deals, 'private');
      const found = await crmAccountsToAdd(books);
      expect(found.available && found.accounts[0]).toMatchObject({ billingEmail: null, termsText: null });

      // An accounts board they cannot open: nothing is listed, and a known id is not added.
      await privacy(accounts, 'private');
      expect(await names(books)).toEqual([]);
      await expect(addCustomerFromCrm(books, beacon)).rejects.toThrow(/already a customer, or it is gone/);
      expect(await names(owner)).toEqual(['Beacon Pharma', 'Meridian Industries']);

      // On the board with view only access: the link is a change in the CRM, so still nothing.
      await org.query(
        "insert into crm.board_members (org_id, board_id, user_id, role) values ($1, $2, $3, 'viewer')",
        [org.orgId, accounts, books.userId],
      );
      expect(await names(books)).toEqual([]);
      await org.query("update crm.board_members set role = 'editor' where board_id = $1 and user_id = $2", [
        accounts,
        books.userId,
      ]);
      expect(await names(books)).toEqual(['Beacon Pharma', 'Meridian Industries']);
    } finally {
      await org.query('delete from crm.board_members where user_id = $1', [books.userId]);
      for (const id of [accounts, contacts, deals]) await privacy(id, 'main');
    }
  }, 60_000);

  it('offers and adds nothing from an address the CRM turns away (F-258)', async () => {
    if (!has) return;
    const list = JSON.stringify({
      kitstak: { settings: { ipAllowListEnabled: true, ipAllowList: ['203.0.113.0/24'] } },
    });
    const names = async () => {
      const found = await crmAccountsToAdd(owner);
      return found.available ? found.accounts.map((account) => account.name) : null;
    };
    await org.query('update core.organization set metadata = $2 where id = $1', [org.orgId, list]);
    try {
      from.address = '198.51.100.7';
      expect(await names()).toEqual([]);
      await expect(addCustomerFromCrm(owner, beacon)).rejects.toThrow(/already a customer, or it is gone/);
      from.address = '203.0.113.9';
      expect(await names()).toEqual(['Beacon Pharma', 'Meridian Industries']);
    } finally {
      from.address = null;
      await org.query('update core.organization set metadata = null where id = $1', [org.orgId]);
    }
  }, 60_000);

  it('rolls back both customer and profile when a concurrent writer takes the CRM link', async () => {
    if (!has) return;
    const lostRace = vi.spyOn(linksBridge, 'linkCrmCustomer').mockResolvedValueOnce(false);
    try {
      await expect(addCustomerFromCrm(owner, beacon, 'RACEQA')).rejects.toThrow(
        'already linked or unavailable',
      );
      expect(lostRace).toHaveBeenCalledOnce();
      expect(
        await org.query("select id from core.customers where org_id=$1 and code='RACEQA'", [org.orgId]),
      ).toEqual([]);
      expect(
        await org.query(
          'select customer_id from ledger.customer_profiles where org_id=$1 and crm_account_item_id=$2',
          [org.orgId, beacon],
        ),
      ).toEqual([]);
    } finally {
      lostRace.mockRestore();
    }
  }, 60000);

  it('Add from CRM makes the customer, its profile pointer and the CRM link, and the bridge maps it', async () => {
    if (!has) return;
    const id = await addCustomerFromCrm(owner, beacon);
    const [customer] = await org.query<{
      code: string;
      name: string;
      emails: string[];
      crm: string;
      terms: string;
    }>(
      `select c.code, c.name, p.billing_emails as emails, p.crm_account_item_id::text as crm, t.name as terms
         from core.customers c join ledger.customer_profiles p on p.org_id = c.org_id and p.customer_id = c.id left join ledger.terms t on t.id = p.terms_id
        where c.id = $1`,
      [id],
    );
    expect(customer).toMatchObject({
      code: 'BEACONPH',
      name: 'Beacon Pharma',
      emails: ['nora.olsen@beacon.example'],
      crm: beacon,
      terms: 'Net 45',
    });
    const links = await org.query<{ core: string }>(
      'select core_customer_id::text as core from crm.customer_links where org_id = $1 and item_id = $2',
      [org.orgId, beacon],
    );
    expect(links.map((row) => row.core)).toEqual([id]);
    const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 1 });
    try {
      const [item] = await org.query<{ board: string }>(
        'select board_id::text as board from crm.items where org_id=$1 and id=$2',
        [org.orgId, beacon],
      );
      const db = drizzle(pool);
      const link = { orgId: org.orgId, boardId: item!.board, itemId: beacon, customerId: id };
      await db.transaction(async (tx) => {
        expect(await linkCrmCustomer(tx, { ...link, mode: 'create' })).toBe(false);
        expect(await linkCrmCustomer(tx, { ...link, mode: 'replace', orgId: crypto.randomUUID() })).toBe(
          false,
        );
        expect(await linkCrmCustomer(tx, { ...link, mode: 'replace', customerId: crypto.randomUUID() })).toBe(
          false,
        );
        expect(await linkCrmCustomer(tx, { ...link, mode: 'replace' })).toBe(true);
      });
      const mapped = await customersForCrmItems(drizzle(pool) as unknown as BridgeExecutor, org.orgId, {
        itemIds: [beacon, meridian, 'not-an-id'],
      });
      expect(mapped).toEqual({ available: true, byItem: { [beacon]: id } });
    } finally {
      await pool.end();
    }
    const after = await crmAccountsToAdd(owner);
    expect(after.available && after.accounts.map((account) => account.itemId)).toEqual([meridian]);
    await expect(addCustomerFromCrm(owner, beacon)).rejects.toThrow(/already a customer/);
  }, 60_000);

  /** The CRM entitlement row for the run, with the allow-all switch off: none is locked. */
  async function withCrm<T>(status: 'locked' | 'trialing' | 'active', run: () => Promise<T>): Promise<T> {
    const { clearEntitlementsCache } = await import('@kitstak/entitlements');
    await org.query(`delete from core.entitlements where org_id = $1 and module = 'crm'`, [org.orgId]);
    // A trial that ended yesterday is view only (CR-4); an active plan is full access.
    if (status !== 'locked')
      await org.query(
        `insert into core.entitlements (org_id, module, status, source, current_period_end)
         values ($1, 'crm', $2, $3, case when $2 = 'trialing' then now() - interval '1 day' end)`,
        [org.orgId, status, status === 'trialing' ? 'trial' : 'manual'],
      );
    clearEntitlementsCache();
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    try {
      return await run();
    } finally {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
      await org.query(`delete from core.entitlements where org_id = $1 and module = 'crm'`, [org.orgId]);
      clearEntitlementsCache();
    }
  }

  it('offers nothing without the CRM module', async () => {
    await withCrm('locked', async () => {
      expect(await crmIsReady(owner, 'read')).toBe(false);
      expect(await crmAccountsToAdd(owner)).toEqual({ available: false });
      await expect(
        addCustomerFromCrm(owner, meridian ?? '00000000-0000-4000-8000-000000000000'),
      ).rejects.toThrow(/not set up/);
      expect((await connectedApps(owner)).find((app) => app.key === 'crm')?.status).toBe('not_in_plan');
    });
  }, 60_000);

  it('a view only CRM shows as View only, and adding from it waits for full access (CR-4)', async () => {
    if (!has) return;
    await withCrm('trialing', async () => {
      expect(await crmIsReady(owner, 'read')).toBe(true);
      expect(await crmIsReady(owner)).toBe(false);
      expect(await crmAccountsToAdd(owner)).toEqual({ available: false });
      await expect(
        addCustomerFromCrm(owner, meridian ?? '00000000-0000-4000-8000-000000000000'),
      ).rejects.toThrow(/not set up/);
      expect((await connectedApps(owner)).find((app) => app.key === 'crm')?.status).toBe('view_only');
    });
    await withCrm('active', async () => {
      expect(await crmIsReady(owner)).toBe(true);
      expect((await connectedApps(owner)).find((app) => app.key === 'crm')?.status).toBe('on');
    });
  }, 60_000);
});
