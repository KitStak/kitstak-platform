/**
 * The account panel in the CRM on the real database (UX-09, T-25): each section follows its own app's rule for
 * the person, a person without access gets no section and no number, and an account on a board they cannot
 * open, or of another organization, is not found. Every write is in one transaction that is rolled back, the
 * stand in warehouse schema included. Skipped when no database answers.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { clearEntitlementsCache } from '@kitstak/entitlements';
import { wmsSchemaNameForOrg } from '@kitstak/db/wms-tenants';
import type { ServiceContext } from '../context';
import type { AccountPanel } from '../entity-panel/account';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';

const available = await databaseAvailable();

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

class Rollback extends Error {}
const ids = (panel: AccountPanel) => panel.sections.map((s) => s.id);
const section = (panel: AccountPanel, id: string) => panel.sections.find((s) => s.id === id);
const fact = (panel: AccountPanel, id: string, label: string) =>
  section(panel, id)?.content?.facts.find((f) => f.label === label)?.value;

describe.skipIf(!available)('the account panel in the CRM (integration)', async () => {
  const { sql } = await import('drizzle-orm');
  const { db } = await import('@/server/db');
  const { createWorkspace } = await import('../workspaces');
  const { createBoard } = await import('../boards');
  const { createItem } = await import('../items');
  const { accountPanel } = await import('../entity-panel/account');
  const { getCustomerLink } = await import('../wms-link');
  type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

  const installed = async (table: string) =>
    (await db.execute<{ ok: boolean }>(sql`select to_regclass(${table}) is not null as ok`)).rows[0]?.ok ===
    true;
  const ledgerHere = await installed('ledger.invoices');
  const pulseHere = await installed('pulse.job_stats');
  const projectsHere = await installed('pm.projects');

  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let org: TestOrg;
  let other: TestOrg;
  let boardId: string;
  let privateAccount: string;
  let accountId: string;
  let plainAccount: string;

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    fixture = await createTestOrgs([
      { key: 'panel', users: { owner: 'owner', rep: 'member', viewer: 'viewer', guest: 'guest' } },
      { key: 'panelother', users: { owner: 'owner' } },
    ]);
    org = fixture.orgs.panel as TestOrg;
    other = fixture.orgs.panelother as TestOrg;
    const owner = await ctxFor(org, 'owner');
    const workspace = await createWorkspace(owner, { name: 'Sales', color: 'blue', kind: 'open' });
    const board = (name: string, privacy: 'main' | 'private') =>
      createBoard(owner, {
        workspaceId: workspace.id,
        name,
        templateId: 'crm-accounts',
        privacy,
        withSampleData: false,
      });
    boardId = (await board('Accounts', 'main')).id;
    accountId = (await createItem(owner, boardId, { name: 'Panel Co' })).id;
    plainAccount = (await createItem(owner, boardId, { name: 'Not linked' })).id;
    const hidden = await board('Private accounts', 'private');
    privateAccount = (await createItem(owner, hidden.id, { name: 'Hidden Co' })).id;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    if (org) clearEntitlementsCache(org.orgId);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await fixture?.cleanup();
  });

  interface World {
    readonly tx: Tx;
    readonly customer: string;
    readonly schema: string;
    readonly panel: (key: string, id?: string, over?: Partial<ServiceContext>) => Promise<AccountPanel>;
  }

  /** The account linked to a customer with money, profit, projects and a warehouse. Rolled back after `fn`. */
  async function inWorld(fn: (world: World) => Promise<void>): Promise<void> {
    await db
      .transaction(async (tx) => {
        const one = async (query: ReturnType<typeof sql>) =>
          (await tx.execute<{ id: string }>(query)).rows[0]!.id;
        const customer = await one(
          sql`insert into core.customers (org_id, code, name) values (${org.orgId}, 'PANEL', 'Panel Company') returning id::text as id`,
        );
        await tx.execute(
          sql`insert into crm.customer_links (org_id, board_id, item_id, core_customer_id) values (${org.orgId}, ${boardId}, ${accountId}, ${customer})`,
        );
        if (ledgerHere)
          await tx.execute(
            sql`insert into ledger.invoices (org_id, kind, number, status, customer_id, issue_date, due_date, subtotal_cents, total_cents, balance_cents)
                values (${org.orgId}, 'invoice', 'INV-7001', 'sent', ${customer}, current_date - 70, current_date - 40, 1240000, 1240000, 1240000)`,
          );
        if (pulseHere)
          await tx.execute(
            sql`insert into pulse.clients (org_id, code, name, core_customer_id) values (${org.orgId}, 'PANEL', 'Panel Company', ${customer})`,
          );
        if (projectsHere)
          for (const [key, visibility] of [
            ['OPEN', 'org'],
            ['PRIV', 'private'],
          ] as const) {
            const project = await one(
              sql`insert into pm.projects (org_id, key, name, position, visibility, crm_customer_id, owner_id)
                  values (${org.orgId}, ${key}, ${key + ' work'}, 'a0', ${visibility}, ${customer}, ${org.users.owner!.id}) returning id::text as id`,
            );
            expect(project).toBeTruthy();
          }
        const schema = wmsSchemaNameForOrg(org.orgId);
        const t = (name: string) => sql`${sql.identifier(schema)}.${sql.identifier(name)}`;
        await tx.execute(sql`create schema ${sql.identifier(schema)}`);
        for (const [name, columns] of [
          ['user_profiles', 'user_id text, legacy_role text, all_clients boolean'],
          ['users', 'id text, is_active boolean'],
          ['user_roles', 'user_id text, role_id text'],
          ['roles', 'id text, restrictions jsonb'],
          ['role_permissions', 'role_id text, permission text'],
          ['user_clients', 'user_id text, client_id text'],
          ['user_warehouses', 'user_id text, warehouse_id text'],
          ['warehouses', 'id text'],
          ['clients', 'id text, code text'],
          ['shipment_orders', 'client_id text, warehouse_id text, status text, deleted_at timestamptz'],
          ['inventory', 'client_id text, warehouse_id text, on_hand int'],
        ] as const)
          await tx.execute(sql`create table ${t(name)} (${sql.raw(columns)})`);
        await tx.execute(
          sql`insert into core.wms_tenants (org_id, schema_name, status) values (${org.orgId}, ${schema}, 'active')`,
        );
        await tx.execute(sql`insert into ${t('warehouses')} values ('EAST'), ('WEST')`);
        await tx.execute(sql`insert into ${t('clients')} values (${customer}, 'PANEL')`);
        await tx.execute(
          sql`insert into ${t('shipment_orders')} values (${customer}, 'EAST', 'Open'), (${customer}, 'WEST', 'Open'), (${customer}, 'WEST', 'Shipped'), ('someone-else', 'EAST', 'Open')`,
        );
        // A deleted order keeps its status and never counts.
        await tx.execute(
          sql`insert into ${t('shipment_orders')} values (${customer}, 'EAST', 'Open', now())`,
        );
        await tx.execute(
          sql`insert into ${t('inventory')} values (${customer}, 'EAST', 1200), (${customer}, 'WEST', 300), ('someone-else', 'EAST', 9)`,
        );
        // The owner runs the warehouse. The rep holds a role there with orders but no stock, in one warehouse.
        await tx.execute(
          sql`insert into ${t('user_profiles')} values (${org.users.owner!.id}, 'admin', true), (${org.users.rep!.id}, 'operator', false)`,
        );
        await tx.execute(sql`insert into ${t('roles')} values ('desk', '[]'::jsonb)`);
        await tx.execute(
          sql`insert into ${t('role_permissions')} values ('desk', 'settings.clients.view'), ('desk', 'fulfillment.shipment_orders.view')`,
        );
        await tx.execute(sql`insert into ${t('user_roles')} values (${org.users.rep!.id}, 'desk')`);
        await tx.execute(sql`insert into ${t('user_warehouses')} values (${org.users.rep!.id}, 'EAST')`);
        await tx.execute(sql`insert into ${t('user_clients')} values (${org.users.rep!.id}, ${customer})`);

        const panel: World['panel'] = async (key, id = accountId, over = {}) =>
          accountPanel(
            { ...(await ctxFor(org, key)), db: tx as unknown as ServiceContext['db'], ...over },
            'panel',
            id,
          );
        await fn({ tx, customer, schema, panel });
        throw new Rollback();
      })
      .catch((error: unknown) => {
        if (!(error instanceof Rollback)) throw error;
      });
  }

  it('shows an owner every app that knows the account, with links and actions', async () => {
    await inWorld(async ({ panel, customer }) => {
      const mine = await panel('owner');
      expect(ids(mine)).toEqual([
        'core.customer.overview',
        'crm.customer.relationship',
        'wms.customer.warehouse',
        ...(projectsHere ? ['projects.customer.projects'] : []),
        ...(ledgerHere ? ['ledger.customer.financials'] : []),
        ...(pulseHere ? ['pulse.customer.profit'] : []),
      ]);
      expect(mine.sections.every((s) => s.content !== null)).toBe(true);
      expect(fact(mine, 'core.customer.overview', 'Code')).toBe('PANEL');
      expect(fact(mine, 'crm.customer.relationship', 'Account')).toBe('Panel Co');
      expect(fact(mine, 'wms.customer.warehouse', 'Open orders')).toBe('2');
      expect(fact(mine, 'wms.customer.warehouse', 'Units on hand')).toBe('1,500');
      expect(mine.actionLinks['crm.customer.relationship/edit']).toBe(
        `/panel/boards/${boardId}?item=${accountId}`,
      );
      expect(mine.actionLinks['wms.customer.warehouse/edit']).toContain('/clients/' + customer);
      if (ledgerHere) {
        expect(fact(mine, 'ledger.customer.financials', 'Balance')).toBe('$12,400');
        expect(mine.actionLinks['ledger.customer.financials/invoice']).toContain('customer=' + customer);
      }
      if (projectsHere)
        expect(
          section(mine, 'projects.customer.projects')
            ?.content?.rows?.map((r) => r.title)
            .sort(),
        ).toEqual(['OPEN work', 'PRIV work']);
    });
  });

  it('counts the same open orders on the linked client card, without a deleted one', async () => {
    await inWorld(async ({ tx }) => {
      const ctx = { ...(await ctxFor(org, 'owner')), db: tx as unknown as ServiceContext['db'] };
      expect((await getCustomerLink(ctx, accountId)).ops).toEqual({ openOrders: 2, onHandUnits: 1500 });
    });
  });

  it('shows a member only what each app lets them see', async () => {
    await inWorld(async ({ panel }) => {
      const mine = await panel('rep');
      // No Ledger role and no money right in Pulse: neither section, and no number anywhere.
      expect(ids(mine)).not.toContain('ledger.customer.financials');
      expect(ids(mine)).not.toContain('pulse.customer.profit');
      expect(JSON.stringify(mine)).not.toContain('12,400');
      // The warehouse counts only their own warehouse, and leaves out the stock their role does not read.
      expect(fact(mine, 'wms.customer.warehouse', 'Open orders')).toBe('1');
      expect(fact(mine, 'wms.customer.warehouse', 'Units on hand')).toBeUndefined();
      expect(mine.actionLinks['wms.customer.warehouse/edit']).toBeUndefined();
      if (projectsHere)
        expect(section(mine, 'projects.customer.projects')?.content?.rows?.map((r) => r.title)).toEqual([
          'OPEN work',
        ]);
    });
  });

  it('gives a person with no warehouse profile no warehouse section, and a viewer no edit', async () => {
    await inWorld(async ({ panel }) => {
      const mine = await panel('viewer');
      expect(ids(mine)).toContain('crm.customer.relationship');
      expect(ids(mine)).not.toContain('wms.customer.warehouse');
      expect(section(mine, 'crm.customer.relationship')?.actions).toEqual([]);
      expect(mine.actionLinks).not.toHaveProperty('crm.customer.relationship/edit');
    });
  });

  it('drops the warehouse section for a client outside the list, a stopped user and no warehouse', async () => {
    await inWorld(async ({ panel, tx, schema }) => {
      const has = async () => ids(await panel('rep')).includes('wms.customer.warehouse');
      const t = (name: string) => sql`${sql.identifier(schema)}.${sql.identifier(name)}`;
      expect(await has()).toBe(true);
      await tx.execute(sql`insert into ${t('users')} values (${org.users.rep!.id}, false)`);
      expect(await has()).toBe(false);
      await tx.execute(sql`delete from ${t('users')}`);
      await tx.execute(sql`update ${t('user_warehouses')} set user_id = 'x'`);
      expect(await has()).toBe(false);
      await tx.execute(sql`update ${t('user_warehouses')} set user_id = ${org.users.rep!.id}`);
      expect(await has()).toBe(true);
      await tx.execute(sql`update ${t('user_clients')} set client_id = 'someone-else'`);
      expect(await has()).toBe(false);
    });
  });

  it('asks for the clients right of the warehouse, as the client page it links to does', async () => {
    await inWorld(async ({ panel, tx, schema }) => {
      expect(ids(await panel('rep'))).toContain('wms.customer.warehouse');
      // The ship to customers list is another screen: its right does not open the client.
      await tx.execute(
        sql`update ${sql.identifier(schema)}.role_permissions set permission = 'settings.customers.view' where permission = 'settings.clients.view'`,
      );
      expect(ids(await panel('rep'))).not.toContain('wms.customer.warehouse');
    });
  });

  it('reads warehouse roles from the Core role rows once the WMS is on Core roles', async () => {
    await inWorld(async ({ panel, tx, customer }) => {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'wms');
      const orders = async (key: string) => fact(await panel(key), 'wms.customer.warehouse', 'Open orders');
      // No Core row: the warehouse's own roles no longer count.
      expect(await orders('owner')).toBeUndefined();
      const grant = (scopes: object) =>
        tx.execute(
          sql`insert into core.member_roles (org_id, user_id, app, template, scopes) values (${org.orgId}, ${org.users.owner!.id}, 'wms', 'wms.admin', ${JSON.stringify(scopes)}::jsonb)`,
        );
      await grant({ warehouse: ['EAST'], client: ['someone-else'] });
      expect(await orders('owner')).toBeUndefined();
      await tx.execute(sql`delete from core.member_roles where org_id = ${org.orgId}`);
      await grant({ warehouse: ['EAST'], client: [customer] });
      expect(await orders('owner')).toBe('1');
    });
  });

  it('leaves out what is not linked, locked apps, and everything for a token', async () => {
    await inWorld(async ({ panel, tx }) => {
      expect(ids(await panel('owner', plainAccount))).toEqual(['crm.customer.relationship']);
      expect((await panel('owner', accountId, { viaToken: true })).sections).toEqual([]);
      await tx.execute(
        sql`insert into core.capability_settings (org_id, capability, enabled) values (${org.orgId}, 'crm.wms.client_link', false)`,
      );
      expect(ids(await panel('owner'))).not.toContain('wms.customer.warehouse');
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
      clearEntitlementsCache(org.orgId);
      expect(ids(await panel('owner'))).toEqual(['core.customer.overview']);
    });
  });

  it('does not find an account on a board the person cannot open, or of another organization', async () => {
    await inWorld(async ({ panel }) => {
      expect(ids(await panel('owner', privateAccount))).toContain('crm.customer.relationship');
      await expect(panel('rep', privateAccount)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(panel('guest')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
    await expect(accountPanel(await ctxFor(other, 'owner'), 'x', accountId)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
