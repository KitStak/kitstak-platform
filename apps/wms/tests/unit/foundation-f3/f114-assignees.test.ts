/**
 * F-114 (AF-26): the assignee pickers follow the warehouse scope rule. A non-admin with no
 * warehouse links is not offered for, and cannot be given, work in a warehouse.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { COUNT_EXECUTE_PERMISSIONS } from '@/lib/grid-defs/counts/count-grids';
import * as schema from '@/server/db/schema';
import { assertUserInWarehouse } from '@/server/domain/jobs';
import { countAssignees } from '@/server/repositories/counts-assignees';
import { assertEligibleAssignee, searchAssignees } from '@/server/repositories/wave-rules-options';
import { createWorld, type World } from '../foundation/domain/fixtures';

let w: World;
let linked: string;
let unlinked: string;

beforeEach(async () => {
  w = await createWorld();
  const role = (
    await w.db.insert(schema.roles).values({ key: 'clerk', name: 'Clerk', category: 'Operation' }).returning()
  )[0].id;
  await w.db.insert(schema.rolePermissions).values(
    ['fulfillment.task_details.execute_task', ...COUNT_EXECUTE_PERMISSIONS].map((permission) => ({
      roleId: role,
      permission,
    })),
  );
  const user = async (email: string, name: string, link: boolean) => {
    const id = (
      await w.db.insert(schema.users).values({ email, name, passwordHash: 'x', role: 'operator' }).returning()
    )[0].id;
    await w.db.insert(schema.userRoles).values({ userId: id, roleId: role });
    if (link) await w.db.insert(schema.userWarehouses).values({ userId: id, warehouseId: w.warehouseId });
    return id;
  };
  linked = await user('thao@x.io', 'Thao Nguyen', true);
  unlinked = await user('theo@x.io', 'Theo Unlinked', false);
});
afterEach(() => w.close());

describe('F-114: no warehouse links means no assignments', () => {
  it('the job and task Assign picker offers only linked people', async () => {
    const offered = (await searchAssignees(w.db, w.warehouseId, 'the')).map((u) => u.id);
    expect(offered).not.toContain(unlinked);
    expect((await searchAssignees(w.db, w.warehouseId, 'tha')).map((u) => u.id)).toEqual([linked]);
  });

  it('a warehouse nobody is linked to offers nobody but admins', async () => {
    await w.db.delete(schema.userWarehouses);
    expect(await searchAssignees(w.db, w.warehouseId, 'the')).toEqual([]);
  });

  it('the server refuses to give an unlinked person a job or task', async () => {
    await expect(assertEligibleAssignee(w.db, unlinked, [w.warehouseId])).rejects.toThrow(
      /can't be assigned/,
    );
    await expect(assertEligibleAssignee(w.db, linked, [w.warehouseId])).resolves.toBeUndefined();
    await expect(assertUserInWarehouse(w.db, unlinked, w.warehouseId)).rejects.toThrow(/not assigned/);
    await expect(assertUserInWarehouse(w.db, linked, w.warehouseId)).resolves.toBeUndefined();
  });

  it('the count assignee list leaves out unlinked people', async () => {
    const scope = { warehouseIds: [w.warehouseId], clientIds: 'all' as const };
    const ids = (await countAssignees(w.db, scope, w.warehouseId)).map((u) => u.id);
    expect(ids).toContain(linked);
    expect(ids).not.toContain(unlinked);
  });
});
