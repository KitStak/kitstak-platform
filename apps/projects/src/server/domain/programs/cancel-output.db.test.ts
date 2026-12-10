/**
 * Cancelled builds and their output (bug #11): a cancelled build's logged output stops counting on
 * the day's output sheet (and in every reader of the shared loader, so in Pulse), comes back when
 * the build is restored, cannot be changed while the build is cancelled, and a build whose output
 * sits in a closed month keeps its status. Throwaway org, program clock fixed at 2026-11-25.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from '../_shared';

const ready = await databaseReady(['pm.projects', 'pm.builds', 'pm.build_output', 'pm.program_ledger']);

describe.skipIf(!ready)('programs: cancelled builds and their output', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let programs: typeof import('./index');
  let programId = '';
  let buildId = '';

  const DAY = '2026-11-25';

  const category = async (id: string) =>
    (
      await org.query<{ category: string }>(
        `select s.category from pm.tasks t join pm.statuses s on s.id = t.status_id where t.id = $1`,
        [id],
      )
    )[0]!.category;

  beforeAll(async () => {
    programs = await import('./index');
    programs.setProgramClock(() => new Date('2026-11-25T15:00:00Z'));
    org = await createTestOrg('programs-cancel-output');
    owner = await org.member('owner', 'Maya Owner');
    await org.query(
      `insert into pm.org_calendar (org_id, timezone, working_days, holidays) values ($1, 'America/Chicago', '{1,2,3,4,5}', '[]'::jsonb)`,
      [org.orgId],
    );
    const { createFixtureProgram } = await import('./fixture');
    await createFixtureProgram(owner, { key: 'CANC', startDate: DAY });
    programId = (
      await org.query<{ id: string }>(`select id from pm.projects where org_id = $1 and key = 'CANC'`, [
        org.orgId,
      ])
    )[0]!.id;
    buildId = (
      await org.query<{ id: string }>(
        `select b.task_id::text as id from pm.builds b join pm.tasks t on t.id = b.task_id where b.program_id = $1 and b.build_date = $2 order by t.number limit 1`,
        [programId, DAY],
      )
    )[0]!.id;
    await programs.logOutput(owner, 'CANC', { date: DAY, entries: [{ buildId, mode: 'add', qty: '60' }] });
  });

  afterAll(async () => {
    programs?.resetProgramClock();
    await org?.destroy();
  });

  it('leaves the day sheet totals when cancelled and counts again when restored', async () => {
    const before = await programs.getOutputSheet(owner, 'CANC', DAY);
    expect(before.totals.builtUnits).toBe('60.000');
    expect(BigInt(before.totals.revenueCents ?? '0')).toBeGreaterThan(BigInt(0));

    expect((await programs.cancelBuilds(owner, [buildId])).changed).toBe(1);
    const cancelled = await programs.getOutputSheet(owner, 'CANC', DAY);
    expect(cancelled.totals.builtUnits).toBe('0.000');
    expect(cancelled.totals.revenueCents).toBe('0');
    expect(cancelled.rows.find((row) => row.buildId === buildId)?.builtToday ?? '0.000').toBe('0.000');

    expect((await programs.restoreBuilds(owner, [buildId])).changed).toBe(1);
    const restored = await programs.getOutputSheet(owner, 'CANC', DAY);
    expect(restored.totals.builtUnits).toBe('60.000');
    expect(restored.totals.revenueCents).toBe(before.totals.revenueCents);
  });

  it('refuses output on a cancelled build with a clear message, not a concurrency error', async () => {
    await programs.cancelBuilds(owner, [buildId]);
    try {
      expect(await category(buildId)).toBe('cancelled');
      const message = 'This build is cancelled; reopen it to change output.';
      await expect(
        programs.logOutput(owner, 'CANC', {
          date: DAY,
          entries: [{ buildId, mode: 'set', qty: '0', expectedVersion: null }],
        }),
      ).rejects.toThrow(message);
      await expect(
        programs.logOutput(owner, 'CANC', { date: DAY, entries: [{ buildId, mode: 'add', qty: '5' }] }),
      ).rejects.toThrow(message);
      const [row] = await org.query<{ qty: string }>(
        `select qty::text from pm.build_output where build_id = $1 and work_date = $2 and deleted_at is null`,
        [buildId, DAY],
      );
      expect(row?.qty).toBe('60.000');
    } finally {
      await programs.restoreBuilds(owner, [buildId]);
    }
  });

  it('says what to do when a day total is set without the version of the output already there', async () => {
    const message =
      'This build already has output on 2026-11-25. Read the output sheet again and set the total from it.';
    await expect(
      programs.logOutput(owner, 'CANC', { date: DAY, entries: [{ buildId, mode: 'set', qty: '50' }] }),
    ).rejects.toThrow(message);
    const [row] = await org.query<{ version: number }>(
      `select version from pm.build_output where build_id = $1 and work_date = $2 and deleted_at is null`,
      [buildId, DAY],
    );
    await expect(
      programs.logOutput(owner, 'CANC', {
        date: DAY,
        entries: [{ buildId, mode: 'set', qty: '50', expectedVersion: Number(row!.version) + 5 }],
      }),
    ).rejects.toThrow('Someone else changed this. Reload to see their change.');
    await programs.logOutput(owner, 'CANC', {
      date: DAY,
      entries: [{ buildId, mode: 'set', qty: '60', expectedVersion: Number(row!.version) }],
    });
    expect((await programs.getOutputSheet(owner, 'CANC', DAY)).totals.builtUnits).toBe('60.000');
  });

  it('drops the output from the counts when the status is set to Cancelled by hand, and refuses that in a closed month', async () => {
    const tasksDomain = await import('../tasks');
    const statusId = async (cat: string) =>
      (
        await org.query<{ id: string }>(
          `select id::text from pm.statuses where project_id = $1 and category = $2 order by position limit 1`,
          [programId, cat],
        )
      )[0]!.id;
    const cancelledId = await statusId('cancelled');
    const backId = (
      await org.query<{ status_id: string }>(`select status_id::text from pm.tasks where id = $1`, [buildId])
    )[0]!.status_id;
    await tasksDomain.updateTask(owner, buildId, { statusId: cancelledId });
    expect((await programs.getOutputSheet(owner, 'CANC', DAY)).totals.builtUnits).toBe('0.000');
    await tasksDomain.updateTask(owner, buildId, { statusId: backId });
    expect((await programs.getOutputSheet(owner, 'CANC', DAY)).totals.builtUnits).toBe('60.000');

    const [close] = await org.query<{ id: string }>(
      `insert into pm.program_closes (org_id, program_id, month, total_cents, units, checklist, closed_by, closed_at)
       values ($1, $2, '2026-11-01', 0, 0, '{}'::jsonb, $3, now()) returning id`,
      [org.orgId, programId, owner.userId],
    );
    try {
      await expect(tasksDomain.updateTask(owner, buildId, { statusId: cancelledId })).rejects.toThrow(
        'November is closed for CANC',
      );
      expect(await category(buildId)).not.toBe('cancelled');
    } finally {
      await org.query(
        `update pm.program_closes set reopened_at = now(), reopened_by = $2, reopen_reason = 'test' where id = $1`,
        [close!.id, owner.userId],
      );
    }
  });

  it('leaves a cancelled build out of every Projects total, so they all match the output sheet', async () => {
    const { db } = await import('@/server/db');
    const { unitsOn } = await import('./programs');
    const { programMonthStats } = await import('./stats');
    const otherId = (
      await org.query<{ id: string }>(
        `select b.task_id::text as id from pm.builds b join pm.tasks t on t.id = b.task_id where b.program_id = $1 and b.build_date = $2 and b.task_id <> $3 order by t.number limit 1`,
        [programId, DAY, buildId],
      )
    )[0]!.id;
    await programs.logOutput(owner, 'CANC', {
      date: DAY,
      entries: [{ buildId: otherId, mode: 'add', qty: '40' }],
    });
    await programs.cancelBuilds(owner, [buildId]);
    try {
      const sheet = await programs.getOutputSheet(owner, 'CANC', DAY);
      expect(sheet.totals.builtUnits).toBe('40.000');
      const units = sheet.totals.builtUnits;
      const cents = BigInt(sheet.totals.revenueCents ?? '0');
      expect(cents).toBeGreaterThan(BigInt(0));
      const ledger = BigInt(
        (
          await org.query<{ cents: string }>(
            `select coalesce(sum(cents), 0)::text as cents from pm.program_ledger where program_id = $1 and deleted_at is null and month = '2026-11-01'`,
            [programId],
          )
        )[0]!.cents,
      );

      // Program summary: the daily series and the month row.
      const range = await programs.getProgramRange(owner, 'CANC', { from: DAY, to: DAY });
      expect
        .soft(range.days.map((d) => [d.date, d.units, d.workCents]))
        .toEqual([[DAY, units, String(cents)]]);
      expect.soft(range.months[0]?.workCents).toBe(String(cents));

      // Month report rollup (output plus the month's fees).
      const trends = await programs.programTrends(owner, {
        from: '2026-11',
        to: '2026-11',
        groupBy: 'program',
      });
      const cell = trends.rows.find((row) => row.key === 'CANC')!.cells[0]!;
      expect.soft(cell.units).toBe(units);
      expect.soft(cell.revenueCents).toBe(String(cents + ledger));

      // Per variant report of the week: built units and revenue.
      const report = await programs.shareReport(owner, {
        key: 'CANC',
        week: DAY,
        includeCharges: true,
        format: 'csv',
      });
      const lines = String(report.body)
        .trim()
        .split('\n')
        .slice(1)
        .map((line) => line.split(','));
      const toCents = (text: string) => BigInt(Math.round(Number(text.replace(/"/g, '')) * 100));
      expect.soft(lines.reduce((sum, line) => sum + toCents(line.at(-1)!), BigInt(0))).toBe(cents);
      expect
        .soft(lines.reduce((sum, line) => sum + Number(line.at(-3)!.replace(/"/g, '')), 0))
        .toBe(Number(units));

      // Stats: stored output revenue of the month.
      const stats = await programMonthStats(
        db,
        owner,
        { id: programId },
        { timezone: 'America/Chicago', monthlyTargetCents: null, dailyTargetUnits: null },
        '2026-11',
      );
      expect.soft(stats.outputCents).toBe(cents);

      // Trailing units: the directory sparkline and units on a day.
      const item = (await programs.listPrograms(owner)).find((row) => row.key === 'CANC')!;
      expect.soft(item.sparkline.find((point) => point.date === DAY)?.units).toBe(units);
      expect.soft(await unitsOn(db, programId, [DAY])).toBe(units);
      expect.soft(item.today.builtUnits).toBe(units);

      // Runs: the day's run revenue.
      const runs = await programs.listRuns(owner, 'CANC', { from: DAY, to: DAY });
      expect.soft(runs.reduce((sum, run) => sum + BigInt(run.revenueCents ?? '0'), BigInt(0))).toBe(cents);
    } finally {
      await programs.restoreBuilds(owner, [buildId]);
      await programs
        .logOutput(owner, 'CANC', {
          date: DAY,
          entries: [{ buildId: otherId, mode: 'set', qty: '0', expectedVersion: null }],
        })
        .catch(() => undefined);
    }
  });

  it('keeps the status of a build whose output is in a closed month', async () => {
    const [close] = await org.query<{ id: string }>(
      `insert into pm.program_closes (org_id, program_id, month, total_cents, units, checklist, closed_by, closed_at)
       values ($1, $2, '2026-11-01', 0, 0, '{}'::jsonb, $3, now()) returning id`,
      [org.orgId, programId, owner.userId],
    );
    try {
      await expect(programs.cancelBuilds(owner, [buildId])).rejects.toThrow('November is closed for CANC');
      expect(await category(buildId)).not.toBe('cancelled');
    } finally {
      await org.query(
        `update pm.program_closes set reopened_at = now(), reopened_by = $2, reopen_reason = 'test' where id = $1`,
        [close!.id, owner.userId],
      );
    }
  });
});
