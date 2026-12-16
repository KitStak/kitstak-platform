import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import type { AuthContext } from '@/server/auth/context';
import { changeLog, lookupValues, shipmentPlans, workflows } from '@/server/db/schema';
import { authorizeChangeLog } from '@/server/repositories/platform-change-log';
import { requireEntity } from '@/server/repositories/platform-entities';
import { pickerQuerySchema, runNamedPicker } from '@/server/repositories/platform-pickers';
import { vasTypes } from '@/server/repositories/vas';
import { createWorld } from '../foundation/domain/fixtures';

it('keeps shared catalogs and warehouse-only history available without opening customer records', async () => {
  const w = await createWorld();
  try {
    const { db, warehouseId, clientId, otherClientId } = w;
    const asUser = (warehouseIds: string[], clientIds: string[] | 'all') => {
      const scope = { warehouseIds, clientIds };
      return {
        scope,
        viewScope: scope,
        permissions: new Set([
          'settings.locations.view',
          'settings.locations.change_log',
          'fulfillment.shipment_plan.view',
          'automation.workflows.view',
        ]),
      } as unknown as AuthContext;
    };
    const assigned = asUser([warehouseId], [clientId]);
    const outside = asUser([], [clientId]);
    const none = asUser([warehouseId], []);
    const denied = { code: 'NOT_FOUND' };
    const location = w.loc.storageA;
    await expect(requireEntity(db, assigned, 'location', location, 'view')).resolves.toMatchObject({
      warehouseId,
    });
    await expect(requireEntity(db, outside, 'location', location, 'view')).rejects.toMatchObject(denied);
    await expect(authorizeChangeLog(db, assigned, 'location', location)).resolves.toBeUndefined();
    await expect(authorizeChangeLog(db, outside, 'location', location)).rejects.toMatchObject(denied);
    const deleted = randomUUID();
    for (const entityType of ['location', 'shipment_plan']) {
      await db.insert(changeLog).values({
        entityType,
        entityId: deleted,
        type: 'Delete',
        parentEntityType: 'warehouse',
        parentEntityId: warehouseId,
        source: 'Scheduler',
        message: 'Removed',
      });
    }
    await expect(authorizeChangeLog(db, assigned, 'location', deleted)).resolves.toBeUndefined();
    await expect(authorizeChangeLog(db, outside, 'location', deleted)).rejects.toMatchObject(denied);
    await expect(authorizeChangeLog(db, assigned, 'shipment_plan', deleted)).rejects.toMatchObject(denied);
    const allCustomers = asUser([warehouseId], 'all');
    await expect(authorizeChangeLog(db, allCustomers, 'location', deleted)).resolves.toBeUndefined();
    const missingParent = randomUUID();
    await db.insert(changeLog).values({
      entityType: 'location',
      entityId: missingParent,
      type: 'Delete',
      source: 'Scheduler',
      message: 'Removed',
    });
    await expect(authorizeChangeLog(db, allCustomers, 'location', missingParent)).rejects.toMatchObject(
      denied,
    );
    const [plan] = await db
      .insert(shipmentPlans)
      .values({ code: 'No client', warehouseId, clientId: null })
      .returning();
    await expect(requireEntity(db, assigned, 'shipment_plan', plan.id, 'view')).rejects.toMatchObject(denied);
    await expect(authorizeChangeLog(db, assigned, 'shipment_plan', plan.id)).rejects.toMatchObject(denied);
    const [shared] = await db
      .insert(workflows)
      .values({ name: 'Global', trigger: 'Shipment Order Created', actions: [] })
      .returning();
    await expect(requireEntity(db, assigned, 'workflow', shared.id, 'view')).resolves.toMatchObject({
      entityId: shared.id,
    });
    await db.insert(lookupValues).values([
      { type: 'vas_type', name: 'Global' },
      { type: 'vas_type', name: 'Warehouse', warehouseId },
      { type: 'vas_type', name: 'Assigned', clientId },
      { type: 'vas_type', name: 'Other', clientId: otherClientId },
    ]);
    const types = async (auth: AuthContext) => (await vasTypes(db, auth)).map((r) => r.name).sort();
    expect(await types(assigned)).toEqual(['Assigned', 'Global', 'Warehouse']);
    expect(await types(none)).toEqual(['Global', 'Warehouse']);
    expect(await types(outside)).toEqual(['Assigned', 'Global']);
    const services = async (auth: AuthContext) =>
      runNamedPicker(db, 'carrier-services', auth.scope, pickerQuerySchema.parse({}), {});
    expect((await services(assigned)).map((r) => r.id)).toContain(w.serviceIds.ground);
    expect(await services(outside)).toEqual([]);
  } finally {
    await w.close();
  }
}, 60000);
