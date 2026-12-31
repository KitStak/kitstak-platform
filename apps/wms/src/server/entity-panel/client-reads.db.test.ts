/**
 * What the WMS client panel reads from CRM and Ledger on the real database (UX-09, T-25): a CRM account shows
 * only to a person who can open its board in the CRM, never across organizations, and a balance only with a
 * Ledger role. Every write is in one transaction that is rolled back. Needs DATABASE_URL; without one it skips
 * locally and fails in CI.
 */
import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@/server/api/db';
import type { AuthContext } from '@/server/auth/context';
import { getClientCrm, linkCrmAccount, searchCrmAccounts } from '@/server/crm/accounts';
import { crmRoles, financials, ledgerRoles, relationship } from './client-reads';

const warehouse = vi.hoisted(() => ({ org: '' }));
vi.mock('@/server/auth/credentials', () => ({ warehouseOrgId: async () => warehouse.org }));
const from = vi.hoisted(() => ({ address: null as string | null }));
vi.mock('@kitstak/auth/request-address', () => ({ requestAddress: async () => from.address }));
vi.mock('@/server/auth/entitlements', () => ({ wmsSiblingLevel: async () => 'full' }));

const url = process.env.DATABASE_URL ?? '';
const run = url !== '' || process.env.CI === 'true';
class Rollback extends Error {}

describe.skipIf(!run)('the client panel reads on the real database', () => {
  const client = postgres(url, { max: 1, onnotice: () => undefined });
  const root = drizzle(client);
  afterAll(async () => {
    await client.end();
  });

  interface World {
    readonly db: AppDb;
    readonly org: string;
    readonly customer: string;
    readonly people: Readonly<Record<'owner' | 'member' | 'guest' | 'stopped' | 'outsider', string>>;
    readonly write: (query: SQL) => Promise<unknown>;
  }

  async function inWorld(fn: (world: World) => Promise<void>): Promise<void> {
    await root
      .transaction(async (tx) => {
        const tag = randomUUID().slice(0, 8);
        const one = async (query: SQL) => String((await tx.execute(query))[0]!.id);
        const orgOf = (name: string) =>
          one(
            sql`insert into core.organization (name, slug, created_at) values (${name}, ${`${name}-${tag}`}, now()) returning id`,
          );
        const org = await orgOf('panel');
        const other = await orgOf('panel-other');
        const person = async (name: string, organization: string, role: string) => {
          const id = await one(
            sql`insert into core."user" (name, email) values (${name}, ${`${name}-${tag}@example.com`}) returning id`,
          );
          await tx.execute(
            sql`insert into core.member (organization_id, user_id, role, created_at) values (${organization}::uuid, ${id}::uuid, ${role}, now())`,
          );
          return id;
        };
        const people = {
          owner: await person('owner', org, 'owner'),
          member: await person('member', org, 'member'),
          guest: await person('guest', org, 'guest'),
          stopped: await person('stopped', org, 'deactivated:owner'),
          outsider: await person('outsider', other, 'owner'),
        };
        const customer = await one(
          sql`insert into core.customers (org_id, code, name) values (${org}::uuid, 'PANEL', 'Panel Client') returning id`,
        );
        const space = await one(
          sql`insert into crm.workspaces (org_id, name, kind, position) values (${org}::uuid, 'Sales', 'open', 'a0') returning id`,
        );
        for (const [name, privacy] of [
          ['Open account', 'main'],
          ['Private account', 'private'],
        ] as const) {
          const board = await one(
            sql`insert into crm.boards (org_id, workspace_id, name, kind, privacy, position) values (${org}::uuid, ${space}::uuid, ${name}, 'accounts', ${privacy}, 'a0') returning id`,
          );
          const group = await one(
            sql`insert into crm.groups (org_id, board_id, title, position) values (${org}::uuid, ${board}::uuid, 'All', 'a0') returning id`,
          );
          const item = await one(
            sql`insert into crm.items (org_id, board_id, group_id, name, position, values) values (${org}::uuid, ${board}::uuid, ${group}::uuid, ${name}, 'a0', '{}'::jsonb) returning id`,
          );
          await tx.execute(
            sql`insert into crm.customer_links (org_id, board_id, item_id, core_customer_id) values (${org}::uuid, ${board}::uuid, ${item}::uuid, ${customer}::uuid)`,
          );
        }
        await tx.execute(
          sql`insert into ledger.invoices (org_id, kind, number, status, customer_id, issue_date, due_date, subtotal_cents, total_cents, balance_cents)
              values (${org}::uuid, 'invoice', 'INV-7001', 'sent', ${customer}::uuid, current_date - 70, current_date - 40, 1240000, 1240000, 1240000)`,
        );
        await fn({
          db: tx as unknown as AppDb,
          org,
          customer,
          people,
          write: (query) => tx.execute(query),
        });
        throw new Rollback();
      })
      .catch((error: unknown) => {
        if (!(error instanceof Rollback)) throw error;
      });
  }

  const names = (found: Awaited<ReturnType<typeof relationship>>) =>
    found && (found.content.rows?.map((row) => row.title) ?? found.content.facts.map((fact) => fact.value));

  it('shows a CRM account only to a person who can open its board', async () => {
    await inWorld(async ({ db, org, customer, people, write }) => {
      const seen = async (userId: string) => names(await relationship(db, { orgId: org, userId }, customer));
      expect(await seen(people.owner)).toEqual(['Open account', 'Private account']);
      expect(await seen(people.member)).toEqual(['Open account']);
      expect(await seen(people.guest)).toBeNull();
      expect(await seen(people.stopped)).toBeNull();
      expect(await seen(people.outsider)).toBeNull();
      await write(
        sql`insert into crm.board_members (org_id, board_id, user_id, role)
            select org_id, id, ${people.guest}::uuid, 'viewer' from crm.boards where org_id = ${org}::uuid and name = 'Private account'`,
      );
      expect(await seen(people.guest)).toEqual(['Private account']);
      await write(sql`update crm.boards set archived_at = now() where org_id = ${org}::uuid`);
      expect(await seen(people.owner)).toBeNull();
    });
  });

  it('shows no CRM account from an address the CRM turns away (F-258)', async () => {
    const list = JSON.stringify({
      kitstak: { settings: { ipAllowListEnabled: true, ipAllowList: ['203.0.113.0/24'] } },
    });
    await inWorld(async ({ db, org, customer, people, write }) => {
      const who = { orgId: org, userId: people.owner };
      await write(sql`update core.organization set metadata = ${list} where id = ${org}::uuid`);
      from.address = '198.51.100.7';
      expect(await relationship(db, who, customer)).toBeNull();
      expect(await crmRoles(db, who)).toEqual([]);
      from.address = '203.0.113.9';
      expect(names(await relationship(db, who, customer))).toEqual(['Open account', 'Private account']);
    }).finally(() => {
      from.address = null;
    });
  });

  it('shows the same linked records as the CRM card: accounts, and no other linked record', async () => {
    await inWorld(async ({ db, org, customer, people, write }) => {
      warehouse.org = org;
      await write(
        sql`insert into wms.clients (id, code, name, contact_name, contact_email, phone, billing_plan, status, created_at, updated_at)
            values (${customer}, 'PANEL', 'Panel Client', '', '', '', '', 'Active', '2026-01-01', '2026-01-01')`,
      );
      await write(
        sql`update crm.boards set kind = 'deals' where org_id = ${org}::uuid and name = 'Private account'`,
      );
      const owner = { orgId: org, userId: people.owner };
      expect(names(await relationship(db, owner, customer))).toEqual(['Open account']);
      const auth = { user: { id: people.owner, orgId: org }, scope: { clientIds: 'all' } };
      const card = await getClientCrm(db, auth as unknown as AuthContext, customer);
      expect(card.accounts.map((account) => account.name)).toEqual(['Open account']);
    });
  });

  it('the CRM card, its search and linking leave out an account on an archived board, as the panel does', async () => {
    await inWorld(async ({ db, org, customer, people, write }) => {
      warehouse.org = org;
      await write(
        sql`insert into wms.clients (id, code, name, contact_name, contact_email, phone, billing_plan, status, created_at, updated_at)
            values (${customer}, 'PANEL', 'Panel Client', '', '', '', '', 'Active', '2026-01-01', '2026-01-01')`,
      );
      await write(
        sql`update crm.boards set archived_at = now() where org_id = ${org}::uuid and name = 'Private account'`,
      );
      const auth = {
        user: { id: people.owner, orgId: org },
        scope: { clientIds: 'all' },
      } as unknown as AuthContext;
      expect(names(await relationship(db, { orgId: org, userId: people.owner }, customer))).toEqual([
        'Open account',
      ]);
      expect((await getClientCrm(db, auth, customer)).accounts.map((a) => a.name)).toEqual(['Open account']);
      expect((await searchCrmAccounts(db, auth, 'account')).accounts.map((a) => a.name)).toEqual([
        'Open account',
      ]);
      const [archived] = (await write(
        sql`select id::text as id from crm.items where org_id = ${org}::uuid and name = 'Private account'`,
      )) as { id: string }[];
      await expect(linkCrmAccount(db, auth, customer, archived!.id)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });
  });

  it('the CRM card and its pickers follow the same board rule (F-179)', async () => {
    await inWorld(async ({ db, org, customer, people, write }) => {
      warehouse.org = org;
      await write(
        sql`insert into wms.clients (id, code, name, contact_name, contact_email, phone, billing_plan, status, created_at, updated_at)
            values (${customer}, 'PANEL', 'Panel Client', '', '', '', '', 'Active', '2026-01-01', '2026-01-01')`,
      );
      const as = (id: string) =>
        ({ user: { id, orgId: org }, scope: { clientIds: 'all' } }) as unknown as AuthContext;
      const card = async (id: string) =>
        (await getClientCrm(db, as(id), customer)).accounts.map((a) => a.name);
      const search = async (id: string) =>
        (await searchCrmAccounts(db, as(id), 'account')).accounts.map((a) => a.name).sort();
      for (const read of [card, search]) {
        expect(await read(people.owner)).toEqual(['Open account', 'Private account']);
        expect(await read(people.member)).toEqual(['Open account']);
        expect(await read(people.guest)).toEqual([]);
        expect(await read(people.stopped)).toEqual([]);
        expect(await read(people.outsider)).toEqual([]);
      }
      const [hidden] = (await write(
        sql`select id::text as id from crm.items where org_id = ${org}::uuid and name = 'Private account'`,
      )) as { id: string }[];
      expect((await searchCrmAccounts(db, as(people.member), '', hidden!.id)).accounts).toEqual([]);
      await expect(linkCrmAccount(db, as(people.member), customer, hidden!.id)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      expect((await linkCrmAccount(db, as(people.owner), customer, hidden!.id)).accounts).toHaveLength(2);
    });
  });

  it('linking asks for the write access the CRM asks for (F-179)', async () => {
    await inWorld(async ({ db, org, customer, people, write }) => {
      warehouse.org = org;
      await write(sql`insert into wms.clients (id, code, name, contact_name, contact_email, phone, billing_plan, status, created_at, updated_at)
            values (${customer}, 'PANEL', 'Panel Client', '', '', '', '', 'Active', '2026-01-01', '2026-01-01')`);
      const as = (id: string) =>
        ({ user: { id, orgId: org }, scope: { clientIds: 'all' } }) as unknown as AuthContext;
      const [open] = (await write(
        sql`select id::text as id from crm.items where org_id = ${org}::uuid and name = 'Open account'`,
      )) as { id: string }[];
      const link = (id: string) => linkCrmAccount(db, as(id), customer, open!.id);
      expect((await link(people.member)).accounts).toHaveLength(1);
      // View only on the board: the account shows, and the link is refused.
      await write(
        sql`insert into crm.board_members (org_id, board_id, user_id, role)
            select org_id, id, ${people.member}::uuid, 'viewer' from crm.boards where org_id = ${org}::uuid and name = 'Open account'`,
      );
      await expect(link(people.member)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      // A CRM viewer may change nothing in the CRM: the card is read only and there is no picker.
      await write(
        sql`delete from crm.board_members where org_id = ${org}::uuid and user_id = ${people.member}::uuid`,
      );
      await write(
        sql`update core.member set role = 'viewer' where organization_id = ${org}::uuid and user_id = ${people.member}::uuid`,
      );
      await expect(link(people.member)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(await getClientCrm(db, as(people.member), customer)).toMatchObject({
        available: true,
        readOnly: true,
        accounts: [{ name: 'Open account' }],
      });
      expect((await searchCrmAccounts(db, as(people.member), 'account')).available).toBe(false);
    });
  });

  it('never moves an account away from a client outside the scope of the person (F-179)', async () => {
    await inWorld(async ({ db, org, customer, people, write }) => {
      warehouse.org = org;
      const [mine] = (await write(
        sql`insert into core.customers (org_id, code, name) values (${org}::uuid, 'MINE', 'My Client') returning id::text as id`,
      )) as { id: string }[];
      await write(sql`insert into wms.clients (id, code, name, contact_name, contact_email, phone, billing_plan, status, created_at, updated_at)
            values (${mine!.id}, 'MINE', 'My Client', '', '', '', '', 'Active', '2026-01-01', '2026-01-01')`);
      const as = (clientIds: 'all' | string[]) =>
        ({ user: { id: people.owner, orgId: org }, scope: { clientIds } }) as unknown as AuthContext;
      const limited = as([mine!.id]);
      const found = (await searchCrmAccounts(db, limited, 'Open account')).accounts[0]!;
      expect(found).toMatchObject({ linked: true, linkedClientId: null });
      await expect(linkCrmAccount(db, limited, mine!.id, found.id)).rejects.toMatchObject({
        code: 'INVALID_STATE',
      });
      const linkedTo = async () =>
        (
          (await write(
            sql`select core_customer_id::text as id from crm.customer_links where item_id = ${found.id}::uuid`,
          )) as { id: string }[]
        ).map((row) => row.id);
      expect(await linkedTo()).toEqual([customer]);
      expect((await searchCrmAccounts(db, as('all'), 'Open account')).accounts[0]).toMatchObject({
        linked: true,
        linkedClientId: customer,
      });
      await linkCrmAccount(db, as('all'), mine!.id, found.id);
      expect(await linkedTo()).toEqual([mine!.id]);
    });
  });

  it('never answers for another organization', async () => {
    await inWorld(async ({ db, customer, people, write }) => {
      const mine = await write(
        sql`select organization_id::text as id from core.member where user_id = ${people.outsider}::uuid`,
      );
      const orgId = (mine as { id: string }[])[0]!.id;
      const who = { orgId, userId: people.outsider };
      expect(await relationship(db, who, customer)).toBeNull();
      expect((await financials(db, who, customer))?.facts ?? []).not.toContainEqual({
        label: 'Balance',
        value: '$12,400.00',
      });
    });
  });

  it('gives a suspended person no CRM role', async () => {
    await inWorld(async ({ db, org, people }) => {
      expect(await crmRoles(db, { orgId: org, userId: people.stopped })).toEqual([]);
      expect((await crmRoles(db, { orgId: org, userId: people.member })).map((r) => r.app)).toEqual(['crm']);
    });
  });

  it('shows the balance only with a Ledger role', async () => {
    await inWorld(async ({ db, org, customer, people, write }) => {
      const owner = { orgId: org, userId: people.owner };
      expect((await financials(db, owner, customer))?.facts).toEqual([
        { label: 'Balance', value: '$12,400.00' },
        { label: 'Past due', value: '$12,400.00' },
        { label: 'Open invoices', value: '1' },
      ]);
      const member = { orgId: org, userId: people.member };
      expect(await ledgerRoles(db, member)).toEqual([]);
      expect(await financials(db, member, customer)).toBeNull();
      await write(
        sql`insert into ledger.member_roles (org_id, user_id, role) values (${org}::uuid, ${people.member}::uuid, 'viewer')`,
      );
      expect((await ledgerRoles(db, member)).length).toBeGreaterThan(0);
      expect((await financials(db, member, customer))?.facts).toHaveLength(3);
    });
  });
});
