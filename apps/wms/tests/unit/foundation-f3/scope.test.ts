import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { userProfiles } from '@kitstak/db/schema';
import { clients, userWarehouses, warehouses } from '@/server/db/schema';
import { assertInScope, getScope, narrowScope, scopedWhere, type Scope } from '@/server/auth/scope';
import { seededDb, type SeededDb } from './fixtures';

describe('scope', () => {
  let t: SeededDb;
  afterEach(async () => await t.close());

  it('admin sees all warehouses; a linked user only theirs; allClients => all', async () => {
    t = await seededDb();
    const admin = await getScope(t.db, { id: t.ids.admin, role: 'admin', allClients: true });
    expect([...admin.warehouseIds].sort()).toEqual([t.ids.wh1, t.ids.wh2]);
    expect(admin.clientIds).toBe('all');
    expect(await getScope(t.db, { id: t.ids.viewer, role: 'viewer', allClients: false })).toEqual({
      warehouseIds: [t.ids.wh1],
      clientIds: [t.ids.c1],
    });
    // An unlinked non-admin sees no warehouse, even with a WMS profile (F-114).
    expect(
      (await getScope(t.db, { id: t.ids.operator, role: 'operator', allClients: true })).warehouseIds,
    ).toEqual([]);
  });

  describe('F-114: no warehouse links means no warehouses', () => {
    it('a non-admin with a WMS profile and no links reads no warehouse rows', async () => {
      t = await seededDb();
      const profile = await t.db
        .select({ userId: userProfiles.userId })
        .from(userProfiles)
        .where(eq(userProfiles.userId, t.ids.operator));
      expect(profile).toHaveLength(1);

      const scope = await getScope(t.db, { id: t.ids.operator, role: 'operator', allClients: true });
      expect(scope).toEqual({ warehouseIds: [], clientIds: 'all' });
      const rows = await t.db
        .select({ id: warehouses.id })
        .from(warehouses)
        .where(scopedWhere(warehouses, scope, { warehouseId: warehouses.id }));
      expect(rows).toEqual([]);
      expect(() => assertInScope(scope, { warehouseId: t.ids.wh1 }, 'Order')).toThrow(
        expect.objectContaining({ code: 'NOT_FOUND' }),
      );
    });

    it('a user restricted to one warehouse does not widen to every warehouse when the link goes', async () => {
      t = await seededDb();
      const user = { id: t.ids.viewer, role: 'viewer', allClients: false } as const;
      expect((await getScope(t.db, user)).warehouseIds).toEqual([t.ids.wh1]);

      await t.db.delete(userWarehouses).where(eq(userWarehouses.userId, t.ids.viewer));

      expect((await getScope(t.db, user)).warehouseIds).toEqual([]);
    });

    it('every role but admin follows its links', async () => {
      t = await seededDb();
      for (const role of ['manager', 'operator', 'viewer'] as const) {
        const scope = await getScope(t.db, { id: t.ids.operator, role, allClients: true });
        expect(scope.warehouseIds).toEqual([]);
      }
    });
  });

  describe('F-114: people who should keep working still do', () => {
    it('an admin with no links still sees every warehouse', async () => {
      t = await seededDb();
      const links = await t.db.select().from(userWarehouses).where(eq(userWarehouses.userId, t.ids.admin));
      expect(links).toEqual([]);
      const scope = await getScope(t.db, { id: t.ids.admin, role: 'admin', allClients: true });
      expect([...scope.warehouseIds].sort()).toEqual([t.ids.wh1, t.ids.wh2]);
    });

    it('an admin linked to one warehouse still sees every warehouse', async () => {
      t = await seededDb();
      await t.db.insert(userWarehouses).values({ userId: t.ids.admin, warehouseId: t.ids.wh1 });
      const scope = await getScope(t.db, { id: t.ids.admin, role: 'admin', allClients: true });
      expect([...scope.warehouseIds].sort()).toEqual([t.ids.wh1, t.ids.wh2]);
    });

    it('a linked user of a one warehouse org sees that warehouse', async () => {
      t = await seededDb();
      await t.db.delete(warehouses).where(eq(warehouses.id, t.ids.wh2));
      await t.db.insert(userWarehouses).values({ userId: t.ids.operator, warehouseId: t.ids.wh1 });
      const scope = await getScope(t.db, { id: t.ids.operator, role: 'operator', allClients: true });
      expect(scope.warehouseIds).toEqual([t.ids.wh1]);
    });

    it('a user linked to every warehouse sees every warehouse, a switched off one included', async () => {
      t = await seededDb();
      await t.db.update(warehouses).set({ isActive: false }).where(eq(warehouses.id, t.ids.wh2));
      await t.db.insert(userWarehouses).values([
        { userId: t.ids.operator, warehouseId: t.ids.wh1 },
        { userId: t.ids.operator, warehouseId: t.ids.wh2 },
      ]);
      const scope = await getScope(t.db, { id: t.ids.operator, role: 'operator', allClients: true });
      expect([...scope.warehouseIds].sort()).toEqual([t.ids.wh1, t.ids.wh2]);
    });
  });

  it('scopedWhere filters by warehouse and client columns', async () => {
    t = await seededDb();
    const scope: Scope = { warehouseIds: [t.ids.wh2], clientIds: [t.ids.c1] };
    const whRows = await t.db
      .select({ id: warehouses.id })
      .from(warehouses)
      .where(scopedWhere(warehouses, scope, { warehouseId: warehouses.id }));
    expect(whRows.map((r) => r.id)).toEqual([t.ids.wh2]);
    const cRows = await t.db
      .select({ id: clients.id })
      .from(clients)
      .where(scopedWhere(clients, scope, { clientId: clients.id }));
    expect(cRows.map((r) => r.id)).toEqual([t.ids.c1]);
    expect(
      scopedWhere(clients, { warehouseIds: [], clientIds: 'all' }, { clientId: clients.id }),
    ).toBeUndefined();
    const none = await t.db
      .select({ id: warehouses.id })
      .from(warehouses)
      .where(scopedWhere(warehouses, { warehouseIds: [], clientIds: 'all' }, { warehouseId: warehouses.id }));
    expect(none).toEqual([]);
  });

  it('narrowScope never widens', () => {
    const scope: Scope = { warehouseIds: ['a', 'b'], clientIds: ['c1'] };
    expect(narrowScope(scope, 'a', 'c1')).toEqual({ warehouseIds: ['a'], clientIds: ['c1'] });
    expect(narrowScope(scope, 'zzz', 'c9')).toEqual(scope);
    expect(narrowScope({ warehouseIds: ['a'], clientIds: 'all' }, null, 'c5')).toEqual({
      warehouseIds: ['a'],
      clientIds: ['c5'],
    });
  });

  it('assertInScope throws NOT_FOUND (not FORBIDDEN) across scope', () => {
    const scope: Scope = { warehouseIds: ['a'], clientIds: ['c1'] };
    expect(() => assertInScope(scope, { warehouseId: 'a', clientId: 'c1' })).not.toThrow();
    expect(() =>
      assertInScope({ ...scope, clientIds: 'all' }, { warehouseId: 'a', clientId: null }),
    ).not.toThrow();
    for (const record of [
      null,
      { warehouseId: 'a', clientId: null },
      { warehouseId: 'b' },
      { clientId: 'c2' },
    ]) {
      expect(() => assertInScope(scope, record, 'Order')).toThrow(
        expect.objectContaining({ code: 'NOT_FOUND', message: 'Order not found' }),
      );
    }
  });
});
