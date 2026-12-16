import { describe, it, expect } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import { progress } from '@/lib/production-progress';

describe.skipIf(!(await databaseReady(['pm.build_output'])))('production setup', () => {
  it('counts prior production once and posts only new output', async () => {
    const programs = await import('./index');
    const { createFixtureProgram } = await import('./fixture');
    const { getProduction } = await import('./production');
    const org = await createTestOrg('production-progress');
    const date = '2026-11-25';
    programs.setProgramClock(() => new Date(date + 'T15:00:00Z'));
    try {
      const owner = await org.member('owner', 'Planner');
      const guest = await org.member('guest', 'Visitor');
      await createFixtureProgram(owner, { key: 'MINT', startDate: date });
      const { id } = (
        await org.query<{ id: string }>(
          'select task_id as id from pm.builds where org_id=$1 and build_date=$2 limit 1',
          [org.orgId, date],
        )
      )[0]!;
      const initial = await getProduction(owner, 'MINT');
      await expect(programs.updateBuild(guest, id, { priorQty: '50' })).rejects.toThrow();
      await expect(programs.updateBuild(owner, id, { priorQty: '101' })).rejects.toThrow();
      await expect(programs.updateBuild(owner, id, { priorQty: '-1' })).rejects.toThrow();
      const beforeBilling = await programs.getProgramSummary(owner, 'MINT');
      await programs.updateBuild(owner, id, { plannedQty: '247' });
      const forecast = (await programs.getProgramSummary(owner, 'MINT')).forecast;
      const order = await programs.updateBuild(owner, id, { plannedQty: '990', priorQty: '743' });
      expect(progress(order.build)).toMatchObject({ label: '75.1%', remaining: '247.000' });
      expect(order.build.remainingQty).toBe('247.000');
      expect(await org.query('select id from pm.build_output where build_id=$1', [id])).toEqual([]);
      const setup = await getProduction(owner, 'MINT');
      expect(setup.schedule).toHaveLength(14);
      expect(setup.schedule[0]?.orders.find((entry) => entry.key === order.key)?.remaining).toBe(247);
      expect(setup.schedule.at(-1)?.day).toBe('2026-12-08');
      expect(setup.week).toBe(0);
      expect(setup.built - initial.built).toBe(743);
      expect(setup.remaining - initial.remaining).toBe(147);
      const summary = await programs.getProgramSummary(owner, 'MINT');
      expect(Number(summary.orderTotals?.remaining)).toBe(setup.remaining);
      expect(summary.forecast.plannedCents).toBe(forecast.plannedCents);
      expect(summary.result.totalCents).toBe(beforeBilling.result.totalCents);
      expect(summary.result.units).toEqual(beforeBilling.result.units);
      expect(summary.openOrders?.find((row) => row.key === order.key)?.priorQty).toBe('743.000');
      await programs.logOutput(owner, 'MINT', { date, entries: [{ buildId: id, mode: 'add', qty: '7' }] });
      const after = await programs.getBuild(owner, id);
      expect(after.build).toMatchObject({
        builtQty: '7.000',
        priorQty: '743.000',
        remainingQty: '240.000',
        setupOpen: false,
      });
      expect((await getProduction(owner, 'MINT')).week).toBe(7);
      await expect(programs.updateBuild(owner, id, { priorQty: '10' })).rejects.toThrow();
      await programs.logOutput(owner, 'MINT', { date, entries: [{ buildId: id, mode: 'add', qty: '240' }] });
      expect(
        (await getProduction(owner, 'MINT')).schedule[0]?.orders.some((entry) => entry.key === order.key),
      ).toBe(false);
      expect((await programs.getBuild(owner, id)).build.remainingQty).toBe('0.000');
      expect(
        await org.query('select sum(qty)::text as qty from pm.build_output where build_id=$1', [id]),
      ).toEqual([{ qty: '247.000' }]);
    } finally {
      programs.resetProgramClock();
      await org.destroy();
    }
  }, 30000);
});
