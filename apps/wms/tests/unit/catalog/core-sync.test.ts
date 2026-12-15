/**
 * §2.4 core sync: client and product CRUD in the WMS repositories round-trips into the
 * shared core registry (core.customers / core.items) in the same transaction.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { customers as coreCustomers, items as coreItems } from '@kitstak/db/schema';
import type { AuthContext } from '@/server/auth/context';
import { linkCrmAccount } from '@/server/crm/accounts';
import { upsertCoreIdentity, warehouseOrgId } from '@/server/auth/credentials';
import * as schema from '@/server/db/schema';
import { CLIENT_DEFAULTS, clientSchema } from '@/lib/grid-defs/organization/clients';
import {
  emptyProductForm,
  newPackType,
  type ProductFormValues,
  type ProductInput,
} from '@/lib/grid-defs/products/product-form';
import {
  clientCodeCheck,
  createClient,
  deleteClients,
  restoreClient,
  setClientStatus,
  updateClient,
  updateClientSettings,
} from '@/server/repositories/clients';
import {
  archiveProductInCore,
  syncClientToCore,
  syncAllClientsToCore,
} from '@/server/repositories/core-sync';
import {
  createProductFromWizard,
  deleteProduct,
  setProductStatus,
  updateProductFromWizard,
} from '@/server/repositories/products-commands';
import { createWorld, type World } from '../foundation/domain/fixtures';

let w: World;
let auth: AuthContext;

beforeEach(async () => {
  w = await createWorld();
  const scope = { warehouseIds: [w.warehouseId], clientIds: 'all' as const };
  auth = {
    scope,
    viewScope: scope,
    permissions: new Set<string>(),
    restrictions: [],
    user: { id: w.userId },
    context: { warehouseId: null, clientId: null },
  } as unknown as AuthContext;
});
afterEach(() => w.close());

const actor = () => ({ userId: w.userId, source: 'Web' });
const ctx = () => ({ ...w.ctx, scope: auth.scope });

const clientInput = (extra: Record<string, unknown> = {}) =>
  clientSchema.parse({
    ...CLIENT_DEFAULTS,
    name: 'Core Sync Co',
    code: 'CORE1',
    officialName: 'Core Sync Co LLC',
    contactName: 'Ann Lee',
    contactEmail: 'ann@example.com',
    phone: '(512) 555-0100',
    ...extra,
  });

const coreCustomer = async (id: string) =>
  (await w.db.select().from(coreCustomers).where(eq(coreCustomers.id, id)).limit(1))[0];
const coreItem = async (id: string) =>
  (await w.db.select().from(coreItems).where(eq(coreItems.id, id)).limit(1))[0];
const clientVersion = async (id: string) =>
  (await w.db.select().from(schema.clients).where(eq(schema.clients.id, id)).limit(1))[0].version;

const unit = () => ({
  ...newPackType('Primary', []),
  key: 'u',
  packType: 'Unit',
  length: 10,
  width: 8,
  height: 6,
  weight: 2,
  barcodes: ['0300001234567'],
});
const productInput = (sku: string, extra: Partial<ProductFormValues> = {}): ProductInput =>
  ({
    ...emptyProductForm('Product', w.clientId),
    sku,
    name: `${sku} name`,
    packTypes: [unit()],
    ...extra,
  }) as ProductInput;

describe('client core sync (wms.clients → core.customers)', () => {
  it('create, update, settings edit, status change and delete round-trip into core.customers', async () => {
    const { id } = await createClient(w.db, auth, actor(), clientInput());
    let core = await coreCustomer(id);
    expect(core).toMatchObject({
      code: 'CORE1',
      name: 'Core Sync Co',
      officialName: 'Core Sync Co LLC',
      contactName: 'Ann Lee',
      contactEmail: 'ann@example.com',
      phone: '(512) 555-0100',
      status: 'Active',
      currency: 'USD',
    });
    expect(core.orgId).toBeTruthy();

    await updateClient(
      w.db,
      auth,
      actor(),
      id,
      clientInput({
        name: 'Core Sync Co Renamed',
        contactName: 'Bea Cruz',
        version: await clientVersion(id),
      }),
    );
    core = await coreCustomer(id);
    expect(core).toMatchObject({ name: 'Core Sync Co Renamed', contactName: 'Bea Cruz' });

    await updateClientSettings(w.db, auth, actor(), id, {
      currency: 'EUR',
      settings: clientInput().settings,
      version: await clientVersion(id),
    });
    expect((await coreCustomer(id)).currency).toBe('EUR');

    const bulk = await setClientStatus(w.db, auth, actor(), [id], 'Inactive');
    expect(bulk.succeeded).toEqual([id]);
    expect((await coreCustomer(id)).status).toBe('Inactive');

    const del = await deleteClients(w.db, auth, actor(), [id]);
    expect(del.succeeded).toEqual([id]);
    // Archived, not removed: other apps may still point at it (AF-03).
    const archived = await coreCustomer(id);
    expect(archived).toMatchObject({ code: 'CORE1', name: 'Core Sync Co Renamed' });
    expect(archived.deletedAt).toBeInstanceOf(Date);
  });
});

describe('client core sync with customers other apps made (AF-02, AF-03)', () => {
  /** A customer another app (Ledger) wrote straight into core.customers. */
  const otherAppCustomer = async (code: string, name: string) =>
    (
      await w.db
        .insert(coreCustomers)
        .values({ orgId: await warehouseOrgId(w.db), code, name, contactEmail: 'billing@ledger.example' })
        .returning()
    )[0];

  it('preserves other applications and archives on seed, then restores the original identity exactly once', async () => {
    const other = await otherAppCustomer('LEDG', 'Other company');
    const { id } = await createClient(w.db, auth, actor(), clientInput());
    await deleteClients(w.db, auth, actor(), [id]);
    await syncAllClientsToCore(w.db);
    expect((await coreCustomer(other.id)).code).toBe('LEDG');
    expect((await coreCustomer(id)).deletedAt).toBeTruthy();
    const allowed = {
      ...auth,
      permissions: new Set(['settings.clients.view', 'settings.clients.create', 'settings.clients.edit']),
    } as AuthContext;
    const code = 'core1';
    await expect(restoreClient(w.db, auth, actor(), { code })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      restoreClient(w.db, { ...allowed, scope: { ...auth.scope, clientIds: [] } }, actor(), { code }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const found = await restoreClient(w.db, allowed, actor(), { code });
    expect(found).toMatchObject({ id, code: 'CORE1', restored: false });
    await expect(
      restoreClient(w.db, allowed, actor(), { code, confirm: { id, version: found.version + 1 } }),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
    const input = { code, confirm: { id, version: found.version } };
    expect(await restoreClient(w.db, allowed, actor(), input)).toMatchObject({ id, restored: true });
    expect((await coreCustomer(id)).deletedAt).toBeNull();
    expect(await clientVersion(id)).toBe(1);
    await expect(restoreClient(w.db, allowed, actor(), input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
  it('does not restore unrelated archives or reactivate an archived row during seed', async () => {
    const other = await otherAppCustomer('LEDG', 'Other company');
    const local = await createClient(w.db, auth, actor(), clientInput());
    for (const id of [other.id, local.id])
      await w.db
        .update(coreCustomers)
        .set({ deletedAt: new Date(), billingPlan: 'per-order' })
        .where(eq(coreCustomers.id, id));
    const allowed = {
      ...auth,
      permissions: new Set(['settings.clients.view', 'settings.clients.create', 'settings.clients.edit']),
    } as AuthContext;
    await expect(restoreClient(w.db, allowed, actor(), { code: other.code })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await syncAllClientsToCore(w.db);
    expect((await coreCustomer(local.id)).deletedAt).toBeTruthy();
    await expect(syncClientToCore(w.db, local.id)).rejects.toMatchObject({ code: 'INVALID_STATE' });
  });
  it('refuses a new client whose code another app already uses, and leaves that customer alone', async () => {
    const ledger = await otherAppCustomer('SHARED1', 'Made in Ledger');
    await expect(
      createClient(w.db, auth, actor(), clientInput({ code: 'SHARED1', name: 'Typed in WMS' })),
    ).rejects.toMatchObject({ code: 'DUPLICATE', fieldErrors: { code: expect.any(Array) } });
    expect(await coreCustomer(ledger.id)).toMatchObject({
      name: 'Made in Ledger',
      contactEmail: 'billing@ledger.example',
      deletedAt: null,
    });
    expect(await w.db.select().from(schema.clients).where(eq(schema.clients.code, 'SHARED1'))).toEqual([]);
  });

  it('compares codes without case, as WMS and Ledger do', async () => {
    await otherAppCustomer('mixed1', 'Lower Case Co');
    // The client form upper-cases the code, so the clash is only found case-insensitively.
    await expect(
      createClient(w.db, auth, actor(), clientInput({ code: 'MIXED1', name: 'Upper Case Co' })),
    ).rejects.toMatchObject({ code: 'DUPLICATE' });
  });

  it('the code check shows a code another app uses as taken and suggests a free one', async () => {
    await otherAppCustomer('TAKEN1', 'Taken Co');
    expect(await clientCodeCheck(w.db, 'taken1')).toEqual({
      code: 'TAKEN1',
      available: false,
      suggestion: 'TAKEN12',
    });
  });

  it('the code check answers when the id to skip is not a uuid', async () => {
    await otherAppCustomer('NOTUID1', 'Odd Id Co');
    expect(await clientCodeCheck(w.db, 'NOTUID1', 'not-a-uuid')).toMatchObject({ available: false });
  });

  it('a deleted client keeps its core customer, archived, and its code stays taken', async () => {
    const first = await createClient(w.db, auth, actor(), clientInput({ code: 'AGAIN1', name: 'Again' }));
    await deleteClients(w.db, auth, actor(), [first.id]);
    expect((await coreCustomer(first.id)).deletedAt).toBeInstanceOf(Date);
    await expect(
      createClient(w.db, auth, actor(), clientInput({ code: 'AGAIN1', name: 'Again' })),
    ).rejects.toMatchObject({ code: 'DUPLICATE' });
    expect((await coreCustomer(first.id)).deletedAt).toBeInstanceOf(Date);
  });

  it('never deletes another core customer that holds the code; the save fails instead', async () => {
    // The broken state the old sync repaired by deleting: the client's own core row is gone and a
    // customer another app made holds its code.
    const { id } = await createClient(w.db, auth, actor(), clientInput({ code: 'MINE1', name: 'Mine' }));
    await w.db.delete(coreCustomers).where(eq(coreCustomers.id, id));
    const ledger = await otherAppCustomer('MINE1', 'Made in Ledger');
    await expect(setClientStatus(w.db, auth, actor(), [id], 'Inactive')).resolves.toMatchObject({
      succeeded: [],
    });
    await expect(syncClientToCore(w.db, id)).rejects.toMatchObject({ code: 'DUPLICATE' });
    expect(await coreCustomer(ledger.id)).toMatchObject({ name: 'Made in Ledger', deletedAt: null });
  });

  it('a code that differs only in case from another core customer does not block edits', async () => {
    const { id } = await createClient(w.db, auth, actor(), clientInput({ code: 'CASE1', name: 'Case' }));
    await otherAppCustomer('case1', 'Lower Twin');
    await updateClient(
      w.db,
      auth,
      actor(),
      id,
      clientInput({ code: 'CASE1', name: 'Case Renamed', version: await clientVersion(id) }),
    );
    expect(await coreCustomer(id)).toMatchObject({ name: 'Case Renamed' });
  });
});

describe('product core sync (wms.products → core.items)', () => {
  it('refuses renaming onto an archived identity or rebinding a stale pointer', async () => {
    const original = await createProductFromWizard(w.db, ctx(), productInput('RESERVED'));
    await deleteProduct(w.db, ctx(), original.id);
    const other = await createProductFromWizard(w.db, ctx(), productInput('CURRENT'));
    await expect(
      w.db.transaction(async (tx) => updateProductFromWizard(tx, ctx(), other.id, productInput('RESERVED'))),
    ).rejects.toMatchObject({ code: 'DUPLICATE' });
    expect((await coreItem(original.coreItemId!)).deletedAt).toBeTruthy();
    expect((await coreItem(other.coreItemId!)).sku).toBe('CURRENT');
    await w.db.delete(coreItems).where(eq(coreItems.id, other.coreItemId!));
    await expect(
      w.db.transaction(async (tx) => updateProductFromWizard(tx, ctx(), other.id, productInput('CURRENT'))),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
    await expect(deleteProduct(w.db, ctx(), other.id)).rejects.toMatchObject({ code: 'INVALID_STATE' });
  });
  it('create, update, status change and delete round-trip into core.items', async () => {
    const row = await createProductFromWizard(w.db, ctx(), productInput('CORE-SKU-1'));
    expect(row.coreItemId).toBeTruthy();
    const coreItemId = row.coreItemId as string;

    // The pointer is persisted on wms.products.
    const stored = (
      await w.db.select().from(schema.products).where(eq(schema.products.id, row.id)).limit(1)
    )[0];
    expect(stored.coreItemId).toBe(coreItemId);

    let item = await coreItem(coreItemId);
    expect(item).toMatchObject({
      customerId: w.clientId,
      sku: 'CORE-SKU-1',
      name: 'CORE-SKU-1 name',
      barcode: '0300001234567',
      uom: 'Unit',
      isKit: false,
      status: 'Active',
    });
    // The owning core.customers row was created on demand for a directly-seeded client.
    expect(await coreCustomer(w.clientId)).toMatchObject({ status: 'Active' });

    const updated = await updateProductFromWizard(
      w.db,
      ctx(),
      row.id,
      productInput('CORE-SKU-1', { name: 'Renamed core product' }),
    );
    expect(updated.coreItemId).toBe(coreItemId);
    item = await coreItem(coreItemId);
    expect(item.name).toBe('Renamed core product');

    await setProductStatus(w.db, ctx(), row.id, 'Inactive');
    expect((await coreItem(coreItemId)).status).toBe('Inactive');

    await expect(archiveProductInCore(w.db, coreItemId, crypto.randomUUID())).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
    expect((await coreItem(coreItemId)).deletedAt).toBeNull();
    await deleteProduct(w.db, ctx(), row.id);
    expect((await coreItem(coreItemId)).deletedAt).toBeInstanceOf(Date);
    const again = await createProductFromWizard(w.db, ctx(), productInput(item.sku));
    expect(again.coreItemId).toBe(coreItemId);
    expect((await coreItem(coreItemId)).deletedAt).toBeNull();
  });
});

it('replaces a WMS customer link and preserves it when another organization owns the account', async () => {
  await upsertCoreIdentity(w.db, {
    userId: w.userId,
    email: 'admin@test.io',
    name: 'Admin',
    legacyRole: 'admin',
    userType: 'Operation',
    isApiUser: false,
    allClients: true,
  });
  const org = await warehouseOrgId(w.db);
  const a = await createClient(w.db, auth, actor(), clientInput());
  const b = await createClient(w.db, auth, actor(), clientInput({ code: 'CORE2', name: 'Second' }));
  const pg = w.t.pg;
  await pg.exec(`
 create schema if not exists crm;
 create table crm.workspaces(id uuid primary key,org_id uuid,kind text,name text,deleted_at timestamptz);
 create table crm.workspace_members(org_id uuid,workspace_id uuid,user_id uuid,role text);
 create table crm.boards(id uuid primary key,org_id uuid,workspace_id uuid,name text,kind text,privacy text,
   settings jsonb,archived_at timestamptz,deleted_at timestamptz,created_at timestamptz,updated_at timestamptz,created_by uuid);
 create table crm.board_members(org_id uuid,board_id uuid,user_id uuid,role text);
 create table crm.items(id uuid primary key,org_id uuid,board_id uuid,name text,deleted_at timestamptz,archived_at timestamptz,parent_item_id uuid,updated_at timestamptz);
 create table crm.customer_links(org_id uuid,board_id uuid,item_id uuid,core_customer_id uuid);
 `);
  const item = crypto.randomUUID(),
    board = crypto.randomUUID();
  const workspace = crypto.randomUUID();
  await pg.query("insert into crm.workspaces(id,org_id,kind) values ($1,$2,'open')", [workspace, org]);
  await pg.query(
    "insert into crm.boards(id,org_id,workspace_id,kind,privacy) values ($1,$2,$3,'accounts','main')",
    [board, org, workspace],
  );
  await pg.query("insert into crm.items(id,org_id,board_id,name) values ($1,$2,$3,'Example')", [
    item,
    org,
    board,
  ]);
  // Warehouse access alone cannot see an account on a CRM board.
  await expect(linkCrmAccount(w.db, auth, a.id, item)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await pg.query("update core.member set role='member' where organization_id=$1 and user_id=$2", [
    org,
    w.userId,
  ]);
  await linkCrmAccount(w.db, auth, a.id, item);
  const result = await linkCrmAccount(w.db, auth, b.id, item);
  expect(result.accounts.map((x) => x.id)).toEqual([item]);
  await pg.query('update crm.boards set org_id=$1 where id=$2', [crypto.randomUUID(), board]);
  await expect(linkCrmAccount(w.db, auth, a.id, item)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(
    (
      await pg.query('select core_customer_id from crm.customer_links where org_id=$1 and item_id=$2', [
        org,
        item,
      ])
    ).rows,
  ).toEqual([{ core_customer_id: b.id }]);
}, 30000);
