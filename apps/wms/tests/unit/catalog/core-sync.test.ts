/**
 * §2.4 core sync: client and product CRUD in the WMS repositories round-trips into the
 * shared core registry (core.customers / core.items) in the same transaction.
 */
import { editCustomer } from '@kitstak/db/master-data';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { customers as coreCustomers, items as coreItems } from '@kitstak/db/schema';
import type { AuthContext } from '@/server/auth/context';
import { linkCrmAccount } from '@/server/crm/accounts';
import { upsertCoreIdentity, warehouseOrgId } from '@/server/auth/credentials';
import * as schema from '@/server/db/schema';
import { CLIENT_DEFAULTS, clientPatchSchema, clientSchema } from '@/lib/grid-defs/organization/clients';
import {
  emptyProductForm,
  newPackType,
  type ProductFormValues,
  type ProductInput,
} from '@/lib/grid-defs/products/product-form';
import {
  clientOptions,
  clientCodeCheck,
  createClient,
  getClient,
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
import { getGridOptions } from '@/server/repositories/products-options';
import { orderFormOptions } from '@/server/repositories/orders-options';
import { provider as clientSearch } from '@/server/search/providers/clients';
import { provider as productSearch } from '@/server/search/providers/products';
import { provider as orderSearch } from '@/server/search/providers/orders';
import { createOrder } from '@/server/domain/orders';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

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
  it('resolves a Ledger rename in scoped options, record labels, search and counts without rewriting local names', async () => {
    const db = w.db;
    const [local] = await db.select().from(schema.clients).where(eq(schema.clients.id, w.clientId));
    const [product] = await db.select().from(schema.products).where(eq(schema.products.id, w.productId));
    await syncClientToCore(db, w.clientId);
    const orgId = await warehouseOrgId(db);
    const q = 'Ledger Renamed';
    await editCustomer(db, orgId, w.clientId, null, { name: q, phone: local.phone });
    const ctx = { db, auth, q, limit: 10 };
    expect((await clientOptions(db, auth)).find((c) => c.id === w.clientId)?.name).toBe(q);
    expect((await getGridOptions(db, auth.scope)).clients.find((c) => c.value === w.clientId)?.label).toBe(q);
    expect(
      (await orderFormOptions(db, auth.scope, {})).clients.find((c) => c.value === w.clientId)?.label,
    ).toBe(q);
    expect(await clientSearch.count!(ctx)).toBe(1);
    expect(await clientSearch.search(ctx)).toMatchObject([{ id: w.clientId, title: q }]);
    expect(await clientSearch.search({ ...ctx, q: local.name })).not.toContainEqual(
      expect.objectContaining({ id: w.clientId }),
    );
    expect(
      (await productSearch.search({ ...ctx, q: product.sku })).find((r) => r.id === w.productId)?.subtitle,
    ).toContain(q);
    await createOrder(db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 1 }]));
    expect(await orderSearch.count!(ctx)).toBe(1);
    expect((await orderSearch.search(ctx))[0].subtitle).toContain(q);
    const blocked = { ...ctx, auth: { ...auth, scope: { ...auth.scope, clientIds: [w.otherClientId] } } };
    expect(await clientSearch.count!(blocked)).toBe(0);
    expect(await clientSearch.search(blocked)).toEqual([]);
    expect(await orderSearch.search(blocked)).toEqual([]);
    expect((await db.select().from(schema.clients).where(eq(schema.clients.id, w.clientId)))[0].name).toBe(
      local.name,
    );
  });
  it('allows a full WMS edit to revert the Ledger name and phone to their original values', async () => {
    const original = clientInput();
    expect(clientPatchSchema.safeParse(original).success).toBe(false);
    expect(clientPatchSchema.parse({ ...original, coreVersion: null }).coreVersion).toBeNull();
    const { id } = await createClient(w.db, auth, actor(), original);
    // Even if both copies agree, a caller missing the Core version must reload.
    await expect(
      updateClient(w.db, auth, actor(), id, clientInput({ version: await clientVersion(id) })),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await editCustomer(w.db, await warehouseOrgId(w.db), id, null, { name: 'Ledger B', phone: null });
    const shown = await getClient(w.db, auth, id);
    expect(shown).toMatchObject({ name: 'Ledger B', phone: '' });
    const input = clientPatchSchema.parse({
      ...original,
      version: shown.version,
      coreVersion: shown.coreVersion,
    });
    await updateClient(w.db, auth, actor(), id, input);
    const expected = { name: original.name, phone: original.phone };
    expect(await coreCustomer(id)).toMatchObject(expected);
    expect(await getClient(w.db, auth, id)).toMatchObject(expected);
  });
  it('rejects a stale full WMS edit without overwriting a newer Ledger identity', async () => {
    const { id } = await createClient(w.db, auth, actor(), clientInput());
    const orgId = await warehouseOrgId(w.db);
    await editCustomer(w.db, orgId, id, null, { name: 'Ledger B', phone: '555-0101' });
    const shown = await getClient(w.db, auth, id);
    const newer = { name: 'Ledger C', phone: '555-0102' };
    await editCustomer(w.db, orgId, id, null, newer);
    for (const coreVersion of [shown.coreVersion, undefined]) {
      const input = clientInput({
        name: shown.name,
        phone: shown.phone,
        currency: 'EUR',
        version: shown.version,
        coreVersion,
      });
      await expect(updateClient(w.db, auth, actor(), id, input)).rejects.toMatchObject({ code: 'CONFLICT' });
    }
    expect(await coreCustomer(id)).toMatchObject(newer);
    expect(await getClient(w.db, auth, id)).toMatchObject({
      ...newer,
      version: shown.version,
      currency: 'USD',
    });
  });
  it('shows changes from Ledger and keeps them when WMS edits settings', async () => {
    const { id } = await createClient(w.db, auth, actor(), clientInput());
    const shared = { name: 'Ledger identity', phone: '(512) 555-0101' };
    await editCustomer(w.db, await warehouseOrgId(w.db), id, null, shared);
    await updateClientSettings(w.db, auth, actor(), id, {
      currency: 'EUR',
      settings: clientInput().settings,
      version: await clientVersion(id),
    });
    expect(await getClient(w.db, auth, id)).toMatchObject({ ...shared, currency: 'EUR' });
    expect(await coreCustomer(id)).toMatchObject(shared);
  });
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
        coreVersion: core.version,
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

  it('leaves the shared customer untouched when WMS products block deletion', async () => {
    await syncClientToCore(w.db, w.clientId);
    const before = await coreCustomer(w.clientId);
    expect(before.deletedAt).toBeNull();
    const result = await deleteClients(w.db, auth, actor(), [w.clientId]);
    expect(result.succeeded).toEqual([]);
    expect(result.failed).toMatchObject([
      { id: w.clientId, code: 'INVALID_STATE', message: expect.stringContaining('products') },
    ]);
    expect(await coreCustomer(w.clientId)).toEqual(before);
  });

  it('deletes only clients with matching live Core identities in a mixed batch', async () => {
    const create = async (code: string) =>
      (await createClient(w.db, auth, actor(), clientInput({ code, name: code }))).id;
    const stale = await create('STALE');
    const missing = await create('MISSING');
    const archived = await create('ARCH');
    const valid = await create('VALID');
    await w.db.update(coreCustomers).set({ code: 'OTHER' }).where(eq(coreCustomers.id, stale));
    await w.db.delete(coreCustomers).where(eq(coreCustomers.id, missing));
    await w.db.update(coreCustomers).set({ deletedAt: new Date() }).where(eq(coreCustomers.id, archived));
    const blocked = [stale, missing, archived];
    const before = await Promise.all(blocked.map(coreCustomer));

    const result = await deleteClients(w.db, auth, actor(), [...blocked, valid]);
    expect(result.succeeded).toEqual([valid]);
    expect(result.failed).toMatchObject(blocked.map((id) => ({ id, code: 'INVALID_STATE' })));
    expect(await Promise.all(blocked.map(coreCustomer))).toEqual(before);
    for (const id of blocked) expect(await clientVersion(id)).toBe(1);
    expect((await coreCustomer(valid)).deletedAt).toBeInstanceOf(Date);
    expect(await w.db.select().from(schema.clients).where(eq(schema.clients.id, valid))).toEqual([]);
  });

  it('reserves padded Core codes in both the wizard and the create command', async () => {
    const other = await otherAppCustomer(' pad1 ', 'Padded code');
    expect(await clientCodeCheck(w.db, 'PAD1')).toMatchObject({ available: false, suggestion: 'PAD12' });
    await expect(createClient(w.db, auth, actor(), clientInput({ code: 'PAD1' }))).rejects.toMatchObject({
      code: 'DUPLICATE',
    });
    expect(await coreCustomer(other.id)).toEqual(other);
  });

  it('keeps mixed-case warehouse UUIDs in scope while reading the canonical customer label', async () => {
    const orgId = await warehouseOrgId(w.db);
    const id = 'ABCD1234-5678-4DEF-8123-112233445566';
    const code = 'UPPER';
    await w.db.insert(schema.clients).values({
      id,
      code,
      name: 'Old local name',
      contactName: 'C',
      contactEmail: 'user@example.test',
      phone: '1',
      billingPlan: 'per-order',
      status: 'Active',
    });
    await w.db.insert(coreCustomers).values({ id: id.toLowerCase(), orgId, code, name: 'Current label' });
    const scoped = { ...auth, scope: { ...auth.scope, clientIds: [id] } };
    const ctx = { db: w.db, auth: scoped, q: 'Current label', limit: 10 };
    expect(await clientSearch.count!(ctx)).toBe(1);
    expect(await clientSearch.search(ctx)).toMatchObject([{ id, title: ctx.q }]);
    expect(await clientOptions(w.db, scoped)).toMatchObject([{ id, name: ctx.q }]);
    expect(await getClient(w.db, scoped, id)).toMatchObject({ id, name: ctx.q });
  });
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
      clientInput({
        code: 'CASE1',
        name: 'Case Renamed',
        version: await clientVersion(id),
        coreVersion: (await coreCustomer(id)).version,
      }),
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
 create table crm.boards(id uuid primary key,org_id uuid,kind text,deleted_at timestamptz,workspace_id uuid,name text,privacy text,settings jsonb,archived_at timestamptz,created_at timestamptz,updated_at timestamptz,created_by uuid);
 create table crm.items(id uuid primary key,org_id uuid,board_id uuid,name text,deleted_at timestamptz,archived_at timestamptz,parent_item_id uuid,updated_at timestamptz);
 create table crm.board_members(org_id uuid,board_id uuid,user_id uuid,role text);
 create table crm.customer_links(org_id uuid,board_id uuid,item_id uuid,core_customer_id uuid);
 `);
  const item = crypto.randomUUID(),
    board = crypto.randomUUID();
  await pg.query("insert into crm.boards(id,org_id,kind) values ($1,$2,'accounts')", [board, org]);
  await pg.query("insert into crm.items(id,org_id,board_id,name) values ($1,$2,$3,'Example')", [
    item,
    org,
    board,
  ]);
  // A warehouse only member has no CRM, so they can link nothing (F-179).
  await expect(linkCrmAccount(w.db, auth, a.id, item)).rejects.toThrow('not available');
  await pg.query("update core.member set role='admin' where organization_id=$1 and user_id=$2", [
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
