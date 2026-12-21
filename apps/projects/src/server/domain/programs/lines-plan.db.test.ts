/**
 * Production lines and the day plan: lines save with their limits, a work order goes on a line
 * that can build it, auto spread fills each day to capacity, carry forward moves a shortfall onto
 * open days without rewriting past days, and the original plan stays readable.
 */
import { describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';

const ready = await databaseReady(['pm.production_lines', 'pm.plan_days', 'pm.plan_revisions']);

const sum = (rows: readonly { qty: number }[]) => rows.reduce((total, row) => total + row.qty, 0);

describe.skipIf(!ready)('programs: production lines and plan', () => {
  it('saves lines, assigns work, spreads and carries forward the plan', async () => {
    const programs = await import('./index');
    const { createFixtureProgram } = await import('./fixture');
    const lines = await import('./lines');
    const plan = await import('./plan');
    const workOrders = await import('./work-orders');
    const org = await createTestOrg('programs-lines-plan');
    const start = '2026-11-23'; // a Monday
    programs.setProgramClock(() => new Date(start + 'T15:00:00Z'));
    try {
      const owner = await org.member('owner', 'Planner');
      const guest = await org.member('guest', 'Visitor');
      await createFixtureProgram(owner, { key: 'LINE', startDate: start });
      const [build] = await org.query<{ id: string; variantId: string; programId: string }>(
        `select task_id as id, variant_id as "variantId", program_id as "programId" from pm.builds
         where org_id=$1 and build_date=$2 and variant_id is not null order by task_id limit 1`,
        [org.orgId, start],
      );
      const [other] = await org.query<{ id: string }>(
        'select id from pm.program_variants where org_id=$1 and program_id=$2 and id<>$3 limit 1',
        [org.orgId, build!.programId, build!.variantId],
      );
      await programs.updateBuild(owner, build!.id, { plannedQty: '1000', priorQty: '0' });

      const base = {
        workingDays: null,
        daysOff: [],
        downRanges: [],
        ratePerHour: 50,
        hoursPerDay: 8,
        downtimeMinutes: 30,
        changeoverMinutes: 20,
      };
      await expect(
        lines.saveLine(guest, 'LINE', { ...base, name: 'Line A', variantIds: [] }),
      ).rejects.toThrow();
      const lineA = await lines.saveLine(owner, 'LINE', {
        ...base,
        name: ' Line  A ',
        variantIds: [build!.variantId],
      });
      expect(lineA).toMatchObject({ name: 'Line A', dailyCapacity: 375, status: 'active' });
      await expect(
        lines.saveLine(owner, 'LINE', { ...base, name: 'line a', variantIds: [] }),
      ).rejects.toThrow('Another line has that name.');
      const lineB = await lines.saveLine(owner, 'LINE', { ...base, name: 'Line B', variantIds: [other!.id] });
      await expect(
        lines.saveLine(
          owner,
          'LINE',
          { ...base, name: 'Line A', variantIds: [] },
          { id: lineA.id, version: 99 },
        ),
      ).rejects.toThrow();

      const order = (await workOrders.listWorkOrders(owner, 'LINE')).rows.find((r) =>
        r.buildIds.includes(build!.id),
      )!;
      await expect(workOrders.updateWorkOrder(owner, 'LINE', order.id, { lineId: lineB.id })).rejects.toThrow(
        'cannot build',
      );
      await workOrders.updateWorkOrder(owner, 'LINE', order.id, { lineId: lineA.id });
      const detail = await workOrders.getWorkOrder(owner, 'LINE', order.id);
      expect(detail.line).toEqual({ id: lineA.id, name: 'Line A' });
      expect(detail.lines.find((l) => l.id === lineB.id)?.canBuild).toBe(false);

      const spread = await plan.autoPlan(owner, 'LINE', [build!.id]);
      expect(spread).toMatchObject({ revision: 1, unplaced: 0, skipped: 0 });
      const programId = build!.programId;
      const first = await plan.loadCurrentPlan((await import('@/server/db')).db, owner, programId, {
        buildIds: [build!.id],
      });
      expect(sum(first)).toBe(1000);
      expect(first.every((row) => row.qty <= 375 && row.lineId === lineA.id)).toBe(true);
      expect(first[0]).toMatchObject({ day: start, qty: 375, source: 'auto' });
      expect(await plan.savePlan(owner, 'LINE', [{ buildId: build!.id, days: first }])).toEqual({
        revision: null,
      });
      await expect(
        plan.savePlan(owner, 'LINE', [{ buildId: build!.id, days: [{ day: start, qty: 2000 }] }]),
      ).rejects.toThrow('more than the build quantity');

      await programs.logOutput(owner, 'LINE', {
        date: start,
        entries: [{ buildId: build!.id, mode: 'add', qty: '300' }],
      });
      // Today's output counts against today's planned units, so planning again changes nothing.
      expect(await plan.autoPlan(owner, 'LINE', [build!.id])).toMatchObject({ revision: null, unplaced: 0 });
      const later = '2026-11-25';
      programs.setProgramClock(() => new Date(later + 'T15:00:00Z'));
      await expect(
        plan.savePlan(owner, 'LINE', [{ buildId: build!.id, days: [{ day: start, qty: 10 }] }]),
      ).rejects.toThrow('Days before today cannot be changed.');

      const carried = await plan.carryForwardPlan(owner, 'LINE', [build!.id]);
      expect(carried.revision).toBe(2);
      expect(carried.carried).toBe(450);
      const { db } = await import('@/server/db');
      const now = await plan.loadCurrentPlan(db, owner, programId, { buildIds: [build!.id] });
      const past = now.filter((row) => row.day < later);
      expect(past.map((row) => [row.day, row.qty])).toEqual([
        [start, 375],
        ['2026-11-24', 375],
      ]);
      expect(sum(now.filter((row) => row.day >= later))).toBe(700);
      expect(now.filter((row) => row.day >= later).every((row) => row.qty <= 375)).toBe(true);
      const original = (await plan.loadOriginalPlan(db, owner, programId)).filter(
        (r) => r.buildId === build!.id,
      );
      expect(sum(original)).toBe(1000);
      expect(original.every((row) => row.revision === 1)).toBe(true);
      expect(await plan.carryForwardPlan(owner, 'LINE', [build!.id])).toMatchObject({
        revision: null,
        carried: 0,
      });
      await expect(
        lines.saveLine(
          owner,
          'LINE',
          { ...base, name: 'Line A', variantIds: [other!.id] },
          { id: lineA.id, version: lineA.version },
        ),
      ).rejects.toThrow('would no longer build');

      // A partly planned build: 100 of 1,000 planned on a past day, nothing built. Carry moves it once.
      const [second] = await org.query<{ id: string }>(
        `select task_id as id from pm.builds where org_id=$1 and task_id<>$2 and build_date>=$3
          order by build_date, task_id limit 1`,
        [org.orgId, build!.id, later],
      );
      programs.setProgramClock(() => new Date(start + 'T15:00:00Z'));
      await programs.updateBuild(owner, second!.id, { plannedQty: '1000', priorQty: '0' });
      await plan.savePlan(owner, 'LINE', [{ buildId: second!.id, days: [{ day: start, qty: 100 }] }]);
      programs.setProgramClock(() => new Date(later + 'T15:00:00Z'));
      expect((await plan.carryForwardPlan(owner, 'LINE', [second!.id])).carried).toBe(100);
      expect((await plan.carryForwardPlan(owner, 'LINE', [second!.id])).carried).toBe(0);
      const secondPlan = await plan.loadCurrentPlan(db, owner, programId, { buildIds: [second!.id] });
      expect(sum(secondPlan.filter((r) => r.day >= later))).toBe(100);

      // The Schedule read: open work left from today, the current and first plans, and output.
      const view = await import('./plan-view');
      const read = await view.getProductionPlan(owner, 'LINE', { from: start, to: '2026-12-06' });
      expect(read.today).toBe(later);
      expect(read.lines.map((l) => l.name)).toContain('Line A');
      expect(read.builds.find((b) => b.id === build!.id)).toMatchObject({ lineId: lineA.id, open: 700 });
      expect(sum(read.plan.filter((r) => r.buildId === build!.id && r.day >= later))).toBe(700);
      expect(sum(read.original.filter((r) => r.buildId === build!.id))).toBe(1000);
      expect(read.actual).toContainEqual({ buildId: build!.id, day: start, qty: 300 });
      expect(read.revision?.number).toBeGreaterThanOrEqual(3);
      expect(read.retiredLines).toEqual([]);
      await expect(view.getProductionPlan(owner, 'LINE', { from: start, to: '2027-03-01' })).rejects.toThrow(
        'days or fewer',
      );

      const lineC = await lines.saveLine(owner, 'LINE', { ...base, name: 'Line C', variantIds: [] });
      await workOrders.updateWorkOrder(owner, 'LINE', order.id, { lineId: lineC.id });
      const lineOf = async () =>
        org.query<{ day: string; lineId: string | null }>(
          `select day::text as day, line_id::text as "lineId" from pm.plan_days
            where build_id=$1 and superseded_in is null order by day`,
          [build!.id],
        );
      const moved = await lineOf();
      expect(moved.filter((r) => r.day < later).every((r) => r.lineId === lineA.id)).toBe(true);
      expect(moved.filter((r) => r.day >= later).every((r) => r.lineId === lineC.id)).toBe(true);

      const retired = await lines.retireLine(owner, 'LINE', lineC.id, lineC.version);
      expect(retired.unassigned).toBeGreaterThanOrEqual(1);
      expect(
        await org.query('select line_id as "lineId" from pm.builds where task_id=$1', [build!.id]),
      ).toEqual([{ lineId: null }]);
      expect((await lineOf()).filter((r) => r.day >= later).every((r) => r.lineId === null)).toBe(true);

      // A finished build with output in the range and no plan rows, on a line that is then retired.
      const [third] = await org.query<{ id: string }>(
        `select task_id as id from pm.builds where org_id=$1 and build_date=$2 and task_id not in ($3, $4)
          order by task_id limit 1`,
        [org.orgId, start, build!.id, second!.id],
      );
      programs.setProgramClock(() => new Date(start + 'T15:00:00Z'));
      await org.query('update pm.builds set line_id=$1 where task_id=$2', [lineB.id, third!.id]);
      await programs.logOutput(owner, 'LINE', {
        date: start,
        entries: [{ buildId: third!.id, mode: 'add', qty: '1' }],
      });
      await programs.finishBuild(owner, third!.id, { chargeOn: 'first_finished' });
      programs.setProgramClock(() => new Date(later + 'T15:00:00Z'));
      await lines.retireLine(owner, 'LINE', lineB.id, lineB.version);
      const history = await view.getProductionPlan(owner, 'LINE', { from: start, to: '2026-12-06' });
      expect(history.plan.some((r) => r.buildId === third!.id)).toBe(false);
      expect(history.builds.find((b) => b.id === third!.id)).toMatchObject({
        finished: true,
        lineId: lineB.id,
      });
      expect(history.actual).toContainEqual({ buildId: third!.id, day: start, qty: 1 });
      expect(history.lines.map((l) => l.id)).not.toContain(lineB.id);
      expect(history.retiredLines).toEqual([{ id: lineB.id, name: 'Line B (retired)' }]);
    } finally {
      programs.resetProgramClock();
      await org.destroy();
    }
  }, 90000);

  it('plans the first day at least as high as what was built on it', async () => {
    const programs = await import('./index');
    const { createFixtureProgram } = await import('./fixture');
    const lines = await import('./lines');
    const plan = await import('./plan');
    const org = await createTestOrg('programs-plan-built-today');
    const start = '2026-11-23'; // a Monday
    programs.setProgramClock(() => new Date(start + 'T15:00:00Z'));
    try {
      const owner = await org.member('owner', 'Planner');
      await createFixtureProgram(owner, { key: 'OVER', startDate: start });
      const [build] = await org.query<{ id: string; programId: string }>(
        `select task_id as id, program_id as "programId" from pm.builds
         where org_id=$1 and build_date=$2 and variant_id is not null order by task_id limit 1`,
        [org.orgId, start],
      );
      await programs.updateBuild(owner, build!.id, { plannedQty: '1000', priorQty: '0' });
      const line = await lines.saveLine(owner, 'OVER', {
        workingDays: null,
        daysOff: [],
        downRanges: [],
        ratePerHour: 50,
        hoursPerDay: 8,
        downtimeMinutes: 30,
        changeoverMinutes: 20,
        name: 'Line A',
        variantIds: [],
      });
      await org.query('update pm.builds set line_id=$1 where task_id=$2', [line.id, build!.id]);
      // More than the line's daily limit of 375 was built today.
      await programs.logOutput(owner, 'OVER', {
        date: start,
        entries: [{ buildId: build!.id, mode: 'add', qty: '500' }],
      });
      expect(await plan.autoPlan(owner, 'OVER', [build!.id])).toMatchObject({ unplaced: 0, skipped: 0 });
      const { db } = await import('@/server/db');
      const rows = await plan.loadCurrentPlan(db, owner, build!.programId, { buildIds: [build!.id] });
      expect(rows[0]).toMatchObject({ day: start, qty: 500 });
      expect(sum(rows)).toBe(1000);
      expect(rows.slice(1).every((row) => row.qty <= 375)).toBe(true);
    } finally {
      programs.resetProgramClock();
      await org.destroy();
    }
  }, 60000);
});
