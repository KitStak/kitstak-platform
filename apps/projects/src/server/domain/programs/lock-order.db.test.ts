/**
 * F-242: every write that finishes, closes, splits or reopens a build locks the program's settings
 * row before the build (docs/programs/SPEC.md 8.4), as the output log does. In the other order two
 * people on one program can wait for each other, and Postgres refuses one of them.
 *
 * Each case holds the settings row on another connection, starts the write, waits until it stands at
 * a lock, and then reads whether it already holds a build or a task.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from '../_shared';

const ready = await databaseReady(['pm.projects', 'pm.builds', 'pm.program_settings', 'pm.program_ledger']);

describe.skipIf(!ready)('programs: the settings row is locked before a build', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let programs: typeof import('./index');
  let programId = '';
  let ids: string[] = [];

  /** True when `write` waits for the settings row without a lock on any build or task of the program. */
  const waitsWithNothingLocked = async (write: () => Promise<unknown>): Promise<boolean> => {
    let running: Promise<unknown> = Promise.resolve();
    const free = await org.tx(async (client) => {
      await client.query('select 1 from pm.program_settings where program_id = $1 for update', [programId]);
      const { rows } = await client.query<{ pid: number }>('select pg_backend_pid() as pid');
      running = write();
      running.catch(() => undefined);
      for (let tries = 0; ; tries += 1) {
        const waiting = await org.query<{ n: number }>(
          'select count(*)::int as n from pg_stat_activity where $1::int = any(pg_blocking_pids(pid))',
          [rows[0]!.pid],
        );
        if (waiting[0]!.n > 0) break;
        if (tries > 200) throw new Error('The write never waited for the settings row.');
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      const all = await org.query<{ n: number }>(
        `select (select count(*) from pm.builds where program_id = $1)::int
              + (select count(*) from pm.tasks where project_id = $1)::int as n`,
        [programId],
      );
      const builds = await org.query('select 1 from pm.builds where program_id = $1 for update skip locked', [
        programId,
      ]);
      const tasks = await org.query('select 1 from pm.tasks where project_id = $1 for update skip locked', [
        programId,
      ]);
      return builds.length + tasks.length === all[0]!.n;
    });
    await running;
    return free;
  };

  beforeAll(async () => {
    programs = await import('./index');
    programs.setProgramClock(() => new Date('2026-11-25T15:00:00Z'));
    org = await createTestOrg('programs-locks');
    owner = await org.member('owner', 'Maya Owner');
    const { createFixtureProgram } = await import('./fixture');
    await createFixtureProgram(owner, { key: 'LOCKS', startDate: '2026-11-25' });
    programId = (
      await org.query<{ id: string }>(`select id from pm.projects where org_id = $1 and key = 'LOCKS'`, [
        org.orgId,
      ])
    )[0]!.id;
    ids = (
      await org.query<{ id: string }>(
        `select b.task_id::text as id from pm.builds b join pm.tasks t on t.id = b.task_id
          where b.program_id = $1 order by b.build_date, t.number`,
        [programId],
      )
    ).map((row) => row.id);
    expect(ids.length).toBeGreaterThanOrEqual(6);
  });

  afterAll(async () => {
    programs?.resetProgramClock();
    await org?.destroy();
  });

  it('when a build is marked done', async () => {
    expect(
      await waitsWithNothingLocked(() =>
        programs.finishBuild(owner, ids[0]!, { chargeOn: 'first_finished' }),
      ),
    ).toBe(true);
  });

  it('when its status or its date changes on the board', async () => {
    const [open] = await org.query<{ id: string }>(
      `select id from pm.statuses where project_id = $1 and category = 'todo' order by position limit 1`,
      [programId],
    );
    const { updateTask } = await import('../tasks');
    expect(await waitsWithNothingLocked(() => updateTask(owner, ids[0]!, { statusId: open!.id }))).toBe(true);
    expect(await waitsWithNothingLocked(() => updateTask(owner, ids[0]!, { dueDate: '2026-11-30' }))).toBe(
      true,
    );
  });

  it('when a build closes short', async () => {
    expect(
      await waitsWithNothingLocked(() => programs.closeShort(owner, ids[1]!, { reason: 'Out of parts' })),
    ).toBe(true);
  });

  it('when the rest moves to another day, and when that is undone', async () => {
    let moved: string[] = [];
    expect(
      await waitsWithNothingLocked(() => programs.splitBuild(owner, ids[2]!, { toDate: '2026-11-27' })),
    ).toBe(true);
    expect(
      await waitsWithNothingLocked(async () => {
        moved = (await programs.splitBuilds(owner, [ids[3]!, ids[4]!], { toDate: '2026-11-27' })).newBuildIds;
      }),
    ).toBe(true);
    expect(moved).toHaveLength(2);
    expect(await waitsWithNothingLocked(() => programs.undoSplitBuilds(owner, moved))).toBe(true);
  });

  it('when a run closes', async () => {
    const { runId } = (await programs.getBuild(owner, ids[5]!)).build;
    expect(
      await waitsWithNothingLocked(() =>
        programs.closeRun(owner, runId, {
          key: 'LOCKS',
          decisions: [{ buildId: ids[5]!, action: 'close_short', reason: 'Out of parts' }],
        }),
      ),
    ).toBe(true);
  });
});
