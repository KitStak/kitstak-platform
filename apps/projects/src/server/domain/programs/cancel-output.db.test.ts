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
    (await org.query<{ category: string }>(`select s.category from pm.tasks t join pm.statuses s on s.id = t.status_id where t.id = $1`, [id]))[0]!.category;

  beforeAll(async () => {
    programs = await import('./index');
    programs.setProgramClock(() => new Date('2026-11-25T15:00:00Z'));
    org = await createTestOrg('programs-cancel-output');
    owner = await org.member('owner', 'Maya Owner');
    await org.query(`insert into pm.org_calendar (org_id, timezone, working_days, holidays) values ($1, 'America/Chicago', '{1,2,3,4,5}', '[]'::jsonb)`, [org.orgId]);
    const { createFixtureProgram } = await import('./fixture');
    await createFixtureProgram(owner, { key: 'CANC', startDate: DAY });
    programId = (await org.query<{ id: string }>(`select id from pm.projects where org_id = $1 and key = 'CANC'`, [org.orgId]))[0]!.id;
    buildId = (await org.query<{ id: string }>(`select b.task_id::text as id from pm.builds b join pm.tasks t on t.id = b.task_id where b.program_id = $1 and b.build_date = $2 order by t.number limit 1`, [programId, DAY]))[0]!.id;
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
      await expect(programs.logOutput(owner, 'CANC', { date: DAY, entries: [{ buildId, mode: 'set', qty: '0', expectedVersion: null }] })).rejects.toThrow(message);
      await expect(programs.logOutput(owner, 'CANC', { date: DAY, entries: [{ buildId, mode: 'add', qty: '5' }] })).rejects.toThrow(message);
      const [row] = await org.query<{ qty: string }>(`select qty::text from pm.build_output where build_id = $1 and work_date = $2 and deleted_at is null`, [buildId, DAY]);
      expect(row?.qty).toBe('60.000');
    } finally {
      await programs.restoreBuilds(owner, [buildId]);
    }
  });

  it('drops the output from the counts when the status is set to Cancelled by hand, and refuses that in a closed month', async () => {
    const tasksDomain = await import('../tasks');
    const statusId = async (cat: string) => (await org.query<{ id: string }>(`select id::text from pm.statuses where project_id = $1 and category = $2 order by position limit 1`, [programId, cat]))[0]!.id;
    const cancelledId = await statusId('cancelled');
    const backId = (await org.query<{ status_id: string }>(`select status_id::text from pm.tasks where id = $1`, [buildId]))[0]!.status_id;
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
      await expect(tasksDomain.updateTask(owner, buildId, { statusId: cancelledId })).rejects.toThrow('November is closed for CANC');
      expect(await category(buildId)).not.toBe('cancelled');
    } finally {
      await org.query(`update pm.program_closes set reopened_at = now(), reopened_by = $2, reopen_reason = 'test' where id = $1`, [close!.id, owner.userId]);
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
      await org.query(`update pm.program_closes set reopened_at = now(), reopened_by = $2, reopen_reason = 'test' where id = $1`, [close!.id, owner.userId]);
    }
  });
});
