import { beforeEach, describe, expect, it, vi } from 'vitest';
import { entitlements } from '@kitstak/db/schema';
import { billingStamps } from '@kitstak/db/schema';
import type { EntitlementsDb } from './db';
import { grantModule, releaseModule, revokeModule } from './grant';
import { clearEntitlementsCache, getEntitlements } from './read';

const ORG_ID = '22222222-2222-4222-8222-222222222222';

/** Plain-object mock of `db.insert(...).values(...).onConflictDoUpdate(...)` plus a select chain. */
function mockDb(rows: readonly Record<string, unknown>[] = []) {
  const returning = vi.fn().mockResolvedValue([{ id: 'row' }]);
  // Awaitable on its own (grant, revoke) and with `.returning()` (release).
  const onConflictDoUpdate = vi
    .fn()
    .mockReturnValue(Object.assign(Promise.resolve(undefined), { returning }));
  const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
  const insert = vi.fn().mockReturnValue({ values });
  // Reads of `core.entitlements`. The billing stamp read is answered apart and not counted here.
  const reads = vi.fn().mockResolvedValue([...rows]);
  const from = vi.fn((table: unknown) => ({
    where: table === billingStamps ? vi.fn().mockResolvedValue([{ version: 1 }]) : reads,
  }));
  const select = vi.fn().mockReturnValue({ from });
  return {
    db: { insert, select } as unknown as EntitlementsDb,
    insert,
    values,
    onConflictDoUpdate,
    select: reads,
  };
}

beforeEach(() => {
  clearEntitlementsCache();
});

describe('grantModule', () => {
  it('upserts an active manual entitlement keyed on (org, module)', async () => {
    const { db, insert, values, onConflictDoUpdate } = mockDb();

    await grantModule(db, ORG_ID, 'crm');

    expect(insert).toHaveBeenCalledWith(entitlements);
    expect(values).toHaveBeenCalledWith({
      orgId: ORG_ID,
      module: 'crm',
      status: 'active',
      source: 'manual',
      revokedAt: null,
    });
    const conflict = onConflictDoUpdate.mock.calls[0][0] as {
      target: unknown[];
      set: { status: string; source: string; revokedAt: Date | null; updatedAt: Date };
    };
    expect(conflict.target).toEqual([entitlements.orgId, entitlements.module]);
    expect(conflict.set.status).toBe('active');
    expect(conflict.set.source).toBe('manual');
    // A grant lifts a staff revoke.
    expect(conflict.set.revokedAt).toBeNull();
    expect(conflict.set.updatedAt).toBeInstanceOf(Date);
  });

  it('passes a non-default source through', async () => {
    const { db, values } = mockDb();

    await grantModule(db, ORG_ID, 'wms', 'trial');

    expect(values).toHaveBeenCalledWith({
      orgId: ORG_ID,
      module: 'wms',
      status: 'active',
      source: 'trial',
      revokedAt: null,
    });
  });

  it('invalidates the read cache for the org it wrote', async () => {
    const { db, select } = mockDb();
    await getEntitlements(db, ORG_ID);
    expect(select).toHaveBeenCalledTimes(1);

    await grantModule(db, ORG_ID, 'crm');
    await getEntitlements(db, ORG_ID);

    expect(select).toHaveBeenCalledTimes(2);
  });
});

describe('revokeModule', () => {
  it('upserts a canceled entitlement with the manual source and the revoke date', async () => {
    const { db, values, onConflictDoUpdate } = mockDb();

    await revokeModule(db, ORG_ID, 'wms');

    expect(values).toHaveBeenCalledWith({
      orgId: ORG_ID,
      module: 'wms',
      status: 'canceled',
      source: 'manual',
      revokedAt: expect.any(Date),
    });
    const conflict = onConflictDoUpdate.mock.calls[0][0] as { set: { status: string; revokedAt: unknown } };
    expect(conflict.set.status).toBe('canceled');
    expect(conflict.set.revokedAt).toBeInstanceOf(Date);
  });
});

describe('releaseModule', () => {
  it('turns a revoked or manual row into a manual cancel with no revoke date', async () => {
    for (const row of [
      { source: 'manual', revokedAt: new Date() },
      { source: 'manual', revokedAt: null },
    ]) {
      const { db, values, onConflictDoUpdate } = mockDb([row]);

      await expect(releaseModule(db, ORG_ID, 'crm')).resolves.toBe(true);

      expect(values).toHaveBeenCalledWith({
        orgId: ORG_ID,
        module: 'crm',
        status: 'canceled',
        source: 'manual',
        revokedAt: null,
      });
      const conflict = onConflictDoUpdate.mock.calls[0][0] as { setWhere: unknown };
      expect(conflict.setWhere).toBeDefined();
    }
  });

  it('leaves a row that trials or billing own, and a missing row, alone', async () => {
    for (const rows of [
      [{ source: 'stripe', revokedAt: null }],
      [{ source: 'trial', revokedAt: null }],
      [],
    ]) {
      const { db, insert } = mockDb(rows);

      await expect(releaseModule(db, ORG_ID, 'crm')).resolves.toBe(false);

      expect(insert).not.toHaveBeenCalled();
    }
  });
});
