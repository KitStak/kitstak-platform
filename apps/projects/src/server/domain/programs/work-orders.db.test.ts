/**
 * Work orders: the outside number joins builds, a split keeps it, the roll up counts each unit
 * once, holds and customer dates save on every open build, and a stale save is refused.
 */
import { describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';

const ready = await databaseReady(['pm.builds', 'pm.build_output']);

describe.skipIf(!ready)('programs: work orders', () => {
  it('keeps one work order across a split and saves holds and dates on it', async () => {
    const programs = await import('./index');
    const { createFixtureProgram } = await import('./fixture');
    const workOrders = await import('./work-orders');
    const org = await createTestOrg('programs-work-orders');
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
      await programs.updateBuild(owner, id, { plannedQty: '1000', priorQty: '400' });
      const before = await workOrders.listWorkOrders(owner, 'MINT');
      const start = before.rows.find((row) => row.buildIds.includes(id))!;
      expect(start.id).toBe(`build:${id}`);

      await expect(
        workOrders.updateWorkOrder(guest, 'MINT', start.id, { workOrderRef: 'WO-001' }),
      ).rejects.toThrow();
      const named = await workOrders.updateWorkOrder(
        owner,
        'MINT',
        start.id,
        { workOrderRef: ' WO-001 ' },
        start.buildIds,
      );
      expect(named.id).toBe('ref:wo-001');

      const { newBuildId } = await programs.splitBuild(owner, id, { toDate: '2026-11-27' });
      expect(
        await org.query('select work_order_ref as ref from pm.builds where task_id=$1', [newBuildId]),
      ).toEqual([{ ref: 'WO-001' }]);
      await programs.logOutput(owner, 'MINT', {
        date: '2026-11-25',
        entries: [{ buildId: newBuildId, mode: 'add', qty: '350' }],
      });

      const rolled = (await workOrders.listWorkOrders(owner, 'MINT')).rows.find(
        (row) => row.id === 'ref:wo-001',
      )!;
      expect(rolled).toMatchObject({
        number: 'WO-001',
        ordered: 1000,
        prior: 400,
        newQty: 350,
        remaining: 250,
        percent: 75,
      });
      expect(rolled.buildIds).toHaveLength(2);

      await expect(
        workOrders.updateWorkOrder(owner, 'MINT', rolled.id, { held: true }, [id]),
      ).rejects.toThrow();
      await workOrders.updateWorkOrder(
        owner,
        'MINT',
        rolled.id,
        { held: true, holdReason: 'Waiting on film', customerDueOn: '2026-12-01' },
        rolled.buildIds,
      );
      const detail = await workOrders.getWorkOrder(owner, 'MINT', rolled.id);
      expect(detail.row).toMatchObject({
        status: 'hold',
        holdReason: 'Waiting on film',
        hasCustomerDate: true,
        dueDate: '2026-12-01',
      });
      expect(detail.history.map((h) => h.qty)).toEqual([350]);
      expect(detail.exceptions.join(' ')).toContain('Waiting on film');
      expect(detail.activity.some((event) => event.field === 'work_order_ref')).toBe(true);
      expect(
        await org.query<{ held: boolean }>('select held from pm.builds where task_id=$1', [newBuildId]),
      ).toEqual([{ held: true }]);

      expect(detail).toMatchObject({ heldFlag: true, statusHold: false });

      const cleared = await workOrders.updateWorkOrder(owner, 'MINT', rolled.id, { workOrderRef: null });
      const afterClear = (await workOrders.listWorkOrders(owner, 'MINT')).rows.find(
        (row) => row.id === cleared.id,
      );
      expect(afterClear?.buildIds).toContain(id);

      const production = await (
        await import('./production')
      ).getProduction(owner, 'MINT', { range: 'today' });
      expect(production.counts.held).toBe(1);
      expect(production.range).toEqual({ kind: 'today', from: date, to: date });
      expect(production.series).toHaveLength(1);
    } finally {
      programs.resetProgramClock();
      await org.destroy();
    }
  }, 60000);
});
