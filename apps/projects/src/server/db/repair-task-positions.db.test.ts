/**
 * Projects 0009 (fix list F-71): task positions that are not valid fractional-indexing keys, such
 * as production DUDE's `z00022` and `z00023`, are rewritten into valid keys with the same order.
 * The migration body runs inside a transaction that is rolled back, so the shared database keeps
 * its rows; the throwaway org holds the cases.
 */
import fs from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isRank, rankAfter, rankBefore, rankBetween } from '@kitstak/db/rank';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = await databaseReady(['pm.projects', 'pm.tasks', 'core.organization']);
const MIGRATION = path.resolve(__dirname, '../../../drizzle/0009_repair_task_positions.sql');
const statements = fs
  .readFileSync(MIGRATION, 'utf8')
  .split(/^\s*-->\s*statement-breakpoint\s*$/m)
  .map((statement) => statement.trim())
  .filter(Boolean);

/** Stored positions as they were found in production and in older fixtures, plus valid keys around them. */
const AFTER_BAD = rankAfter('z00023');
const STORED = [
  'a0',
  'a0V',
  'a1',
  'a10',
  'a1V0',
  rankBetween('a1', 'z00022'),
  'y00001',
  'z00022',
  'z00023',
  AFTER_BAD,
  rankAfter(AFTER_BAD),
  '000007',
];

describe.skipIf(!ready)('Projects 0009 repairs task positions', () => {
  let org: TestOrg;
  let projectId: string;

  const runMigration = async (client: pg.PoolClient) => {
    for (const statement of statements) await client.query(statement);
  };
  const ordered = async (client: pg.PoolClient) =>
    (
      await client.query<{ id: string; position: string }>(
        `select id::text, position from pm.tasks where project_id = $1 order by position collate "C", id`,
        [projectId],
      )
    ).rows;

  beforeAll(async () => {
    org = await createTestOrg('rank-repair');
    const owner = await org.member('owner', 'Rank Owner');
    const [project] = await org.query<{ id: string }>(
      `insert into pm.projects (org_id, key, name, position, created_by) values ($1, 'RNK', 'Ranks', 'a0', $2) returning id`,
      [org.orgId, owner.userId],
    );
    projectId = project!.id;
    const [status] = await org.query<{ id: string }>(
      `insert into pm.statuses (org_id, project_id, name, category, position) values ($1, $2, 'To do', 'todo', 'a0') returning id`,
      [org.orgId, projectId],
    );
    for (const [index, position] of STORED.entries()) {
      await org.query(
        `insert into pm.tasks (org_id, project_id, number, title, status_id, position) values ($1, $2, $3, $4, $5, $6)`,
        [org.orgId, projectId, index + 1, `Task ${position}`, status!.id, position],
      );
    }
  }, 60_000);

  afterAll(async () => {
    await org?.destroy();
  });

  it('rewrites letter head keys into valid ones, keeps the order, and changes nothing on a second run', async () => {
    const client = await org.pool.connect();
    try {
      await client.query('begin');
      const before = await ordered(client);
      expect(
        before
          .map((row) => row.position)
          .filter((position) => !isRank(position))
          .sort(),
      ).toEqual(['000007', 'a10', 'a1V0', 'y00001', 'z00022', 'z00023']);

      await runMigration(client);
      const after = await ordered(client);
      expect(after.map((row) => row.id)).toEqual(before.map((row) => row.id));
      const byOld = new Map(before.map((row, index) => [row.position, after[index]!.position]));
      expect(byOld.get('z00022')).toBe(`z00022${'0'.repeat(21)}`);
      expect(byOld.get('z00023')).toBe(`z00023${'0'.repeat(21)}`);
      expect(byOld.get('y00001')).toBe(`y00001${'0'.repeat(20)}`);
      expect(byOld.get('a1V0')).toBe('a1V');
      // 'a10' would become 'a1', which another task holds: left alone rather than tied.
      expect(byOld.get('a10')).toBe('a10');
      expect(byOld.get('000007')).toBe('000007');
      for (const row of after.filter((item) => !['000007', 'a10'].includes(item.position)))
        expect(isRank(row.position), row.position).toBe(true);
      // Valid keys are never touched.
      for (const position of STORED.filter(isRank)) expect(byOld.get(position)).toBe(position);
      // New ranks next to the rewritten rows go where they used to.
      expect(rankAfter(byOld.get('z00023')) > byOld.get('z00023')!).toBe(true);
      expect(rankBefore(byOld.get('z00022')) < byOld.get('z00022')!).toBe(true);

      await runMigration(client);
      expect(await ordered(client)).toEqual(after);
    } finally {
      await client.query('rollback').catch(() => undefined);
      client.release();
    }
  });
});
