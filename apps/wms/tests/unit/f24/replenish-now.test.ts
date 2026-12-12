/**
 * F-24: Replenish now. Runs replenishment on demand for chosen pick face locations, scoped to the
 * person's warehouses, and never adds a task beside an open one for the same pick face.
 */
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jobTypeSettingsSchema } from '@/lib/domain-types';
import { NOT_A_PICK_FACE, NOTHING_NEEDED, replenishNowSummary } from '@/lib/replenish-now';
import type { AppDb } from '@/server/api/db';
import { upsertCoreIdentity } from '@/server/auth/credentials';
import * as schema from '@/server/db/schema';
import { ledger } from '@/server/domain/ledger';
import { OPEN_TASK_REASON } from '@/server/domain/task-handlers/replenishment';
import { replenishNow } from '@/server/repositories/replenish-now';
import { POST } from '@/app/api/replenishment/run/route';
import { locationRow } from '../foundation/domain/fixtures';
import { testHash } from '../foundation-f3/fixtures';
import {
  call,
  closeWorld,
  cookieFor,
  current,
  openWorld,
  removeFilesRoot,
  req,
} from '../foundation-f7/harness';

vi.mock('@/server/api/db', () => {
  const get = async () => current().db;
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});

beforeEach(async () => {
  await openWorld();
});
afterEach(() => closeWorld());
afterAll(() => removeFilesRoot());

async function location(code: string, warehouseId = current().warehouseId, pickFace = true) {
  const w = current();
  const extra = pickFace ? ({ areaType: 'Picking', replenishmentType: 'Target' } as const) : {};
  return (
    await w.db
      .insert(schema.locations)
      .values(locationRow(warehouseId, code, extra))
      .returning()
  )[0].id;
}

async function stock(locationId: string, qty: number) {
  const w = current();
  await ledger.add(w.db, w.ctx, {
    warehouseId: w.warehouseId,
    clientId: w.clientId,
    productId: w.productId,
    locationId,
    qty,
    packType: 'Each',
  });
}

async function capacity(locationId: string, minQty: number, maxQty: number) {
  await current().db.insert(schema.locationProductCapacity).values({
    locationId,
    clientId: current().clientId,
    productId: current().productId,
    packType: 'Each',
    minQty,
    maxQty,
  });
}

async function replenishmentType(warehouseId = current().warehouseId) {
  return (
    await current()
      .db.insert(schema.jobTypes)
      .values({
        code: 'REPLEN-DIRECT',
        description: 'Direct put',
        warehouseId,
        operationType: 'Replenishment',
        settings: jobTypeSettingsSchema.parse({ replenishment: { type: 'Dynamic', flow: 'Direct Put' } }),
      })
      .returning()
  )[0].id;
}

const tasksInto = async (locationId: string) =>
  await current().db.select().from(schema.tasks).where(eq(schema.tasks.targetLocationId, locationId));

/** A Supervisor (manager) signed in, linked to `warehouseIds` only. */
async function manager(warehouseIds: readonly string[]): Promise<string> {
  const w = current();
  const id = (
    await w.db
      .insert(schema.users)
      .values({ email: 'super@test.io', name: 'Super', passwordHash: 'x', role: 'manager', allClients: true })
      .returning()
  )[0].id;
  for (const warehouseId of warehouseIds)
    await w.db.insert(schema.userWarehouses).values({ userId: id, warehouseId });
  await upsertCoreIdentity(w.db as AppDb, {
    userId: id,
    email: 'super@test.io',
    name: 'Super',
    legacyRole: 'manager',
    allClients: true,
    passwordHash: testHash(),
    userType: 'Operation',
    isApiUser: false,
  });
  return id;
}

describe('F-24 replenishNow (domain)', () => {
  it('fills only the chosen pick face', async () => {
    const w = current();
    await replenishmentType();
    const p01 = await location('P01');
    const p02 = await location('P02');
    await capacity(p01, 5, 20);
    await capacity(p02, 5, 20);
    await stock(w.loc.storageA, 100);

    const res = await replenishNow(w.db, w.ctx, { locationIds: [p01] });
    expect(res.taskCount).toBe(1);
    expect(res.jobCode).toBeTruthy();
    expect(res.locations).toEqual([{ locationId: p01, code: 'P01', taskCount: 1, reasons: [] }]);
    expect((await tasksInto(p01)).map((t) => t.plannedQty)).toEqual([20]);
    expect(await tasksInto(p02)).toEqual([]);
  });

  it('a second run never adds a task beside the open one, even when the face is still short', async () => {
    const w = current();
    await replenishmentType();
    const p01 = await location('P01');
    await capacity(p01, 10, 20);
    // Only 3 in reserve: the first task leaves the face below its min.
    await stock(w.loc.storageA, 3);
    const first = await replenishNow(w.db, w.ctx, { locationIds: [p01] });
    expect(first.taskCount).toBe(1);

    await stock(w.loc.storageB, 50);
    const again = await replenishNow(w.db, w.ctx, { locationIds: [p01] });
    expect(again.taskCount).toBe(0);
    expect(again.jobId).toBeNull();
    expect(again.locations[0]!.reasons.join(' ')).toContain(OPEN_TASK_REASON);
    expect(await tasksInto(p01)).toHaveLength(1);
  });

  it('says why a location got nothing: not a pick face, or at its min', async () => {
    const w = current();
    await replenishmentType();
    const full = await location('P01');
    await capacity(full, 5, 20);
    await stock(full, 8);
    await stock(w.loc.storageA, 100);

    const bulk = await location('BULK-01', w.warehouseId, false);
    const res = await replenishNow(w.db, w.ctx, { locationIds: [full, bulk] });
    expect(res.taskCount).toBe(0);
    expect(res.locations.map((l) => l.reasons)).toEqual([[NOTHING_NEEDED], [NOT_A_PICK_FACE]]);
    expect(replenishNowSummary(res).title).toBe('No replenishment needed');
  });

  it('refuses a location in a warehouse outside the scope, and none at all with no warehouse links', async () => {
    const w = current();
    await replenishmentType();
    const p01 = await location('P01');
    await capacity(p01, 5, 20);
    await stock(w.loc.storageA, 100);

    const otherOnly = { ...w.ctx, scope: { warehouseIds: [w.otherWarehouseId], clientIds: 'all' as const } };
    await expect(replenishNow(w.db, otherOnly, { locationIds: [p01] })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const noLinks = { ...w.ctx, scope: { warehouseIds: [], clientIds: 'all' as const } };
    await expect(replenishNow(w.db, noLinks, { locationIds: [p01] })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(await tasksInto(p01)).toEqual([]);
  });

  it('refuses locations from two warehouses and a warehouse with no replenishment job type', async () => {
    const w = current();
    const p01 = await location('P01');
    const reno = await location('RNO-P01', w.otherWarehouseId);
    await expect(replenishNow(w.db, w.ctx, { locationIds: [p01] })).rejects.toMatchObject({
      code: 'VALIDATION',
      message: expect.stringContaining('no active replenishment job type'),
    });
    await replenishmentType();
    await expect(replenishNow(w.db, w.ctx, { locationIds: [p01, reno] })).rejects.toMatchObject({
      code: 'VALIDATION',
      message: expect.stringContaining('different warehouses'),
    });
  });
});

describe('F-24 POST /api/replenishment/run', () => {
  it('runs for a person who may run wave rules and refuses one who may not', async () => {
    const w = current();
    await replenishmentType();
    const p01 = await location('P01');
    await capacity(p01, 5, 20);
    await stock(w.loc.storageA, 100);
    const body = { locationIds: [p01] };

    // A Warehouse Clerk (operator) has read-only automation: no wave rule Run.
    const clerk = await call(
      POST,
      req('POST', '/api/replenishment/run', { cookie: await cookieFor(w.operatorId), body }),
    );
    expect(clerk.status).toBe(403);
    expect(await tasksInto(p01)).toEqual([]);

    const ok = await call(
      POST,
      req('POST', '/api/replenishment/run', { cookie: await cookieFor(w.userId), body }),
    );
    expect(ok.status).toBe(200);
    expect(ok.data).toMatchObject({ taskCount: 1, locations: [{ code: 'P01', taskCount: 1 }] });

    const twice = await call(
      POST,
      req('POST', '/api/replenishment/run', { cookie: await cookieFor(w.userId), body }),
    );
    expect(twice.status).toBe(200);
    expect(twice.data).toMatchObject({ taskCount: 0 });
    expect(await tasksInto(p01)).toHaveLength(1);
  });

  it('a Supervisor reaches only the warehouses they are linked to; none linked reaches none', async () => {
    const w = current();
    await replenishmentType(w.otherWarehouseId);
    const reno = await location('RNO-P01', w.otherWarehouseId);
    const linked = await manager([w.warehouseId]);
    const res = await call(
      POST,
      req('POST', '/api/replenishment/run', {
        cookie: await cookieFor(linked),
        body: { locationIds: [reno] },
      }),
    );
    expect(res.status).toBe(404);

    await w.db.delete(schema.userWarehouses).where(eq(schema.userWarehouses.userId, linked));
    await replenishmentType();
    const p01 = await location('P01');
    const none = await call(
      POST,
      req('POST', '/api/replenishment/run', {
        cookie: await cookieFor(linked),
        body: { locationIds: [p01] },
      }),
    );
    expect(none.status).toBe(404);
  });

  it('validates the body (400) instead of failing', async () => {
    const res = await call(
      POST,
      req('POST', '/api/replenishment/run', {
        cookie: await cookieFor(current().userId),
        body: { locationIds: [] },
      }),
    );
    expect(res.status).toBe(400);
  });
});

describe('F-24 replenishNowSummary', () => {
  it('names the job, the locations and the skipped ones', () => {
    expect(
      replenishNowSummary({
        jobId: 'j',
        jobCode: 'JOB-7',
        jobTypeCode: 'REPLEN',
        taskCount: 2,
        locations: [
          { locationId: 'a', code: 'P01', taskCount: 2, reasons: [] },
          { locationId: 'b', code: 'P02', taskCount: 0, reasons: [OPEN_TASK_REASON] },
        ],
      }),
    ).toEqual({
      title: 'Replenishment started',
      message: `2 replenishment tasks in job JOB-7 · P01 · 1 skipped · P02: ${OPEN_TASK_REASON}`,
    });
  });

  it('groups skipped faces by reason and says when nothing was needed', () => {
    const none = (code: string, reasons: string[]) => ({ locationId: code, code, taskCount: 0, reasons });
    expect(
      replenishNowSummary({
        jobId: null,
        jobCode: null,
        jobTypeCode: 'REPLEN',
        taskCount: 0,
        locations: [
          none('P01', []),
          none('P02', [NOTHING_NEEDED]),
          none('P03', [NOTHING_NEEDED]),
          none('P04', [NOTHING_NEEDED]),
          none('P05', [OPEN_TASK_REASON]),
        ],
      }),
    ).toEqual({
      title: 'No replenishment needed',
      message: `5 skipped · P01, P02, P03 and 1 more: ${NOTHING_NEEDED} · P05: ${OPEN_TASK_REASON}`,
    });
  });
});
