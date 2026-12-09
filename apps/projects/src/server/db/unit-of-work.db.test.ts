/** The unit of work against the live database: one transaction, savepoints in turn, nothing after it closes. */
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = await databaseReady(['pm.spaces']);

describe.skipIf(!ready)('unit of work', async () => {
  const { db, getDb } = await import('@/server/db');
  const { currentUnitOfWork, runUnitOfWork } = await import('./unit-of-work');
  let org: TestOrg;
  const none = async () => undefined;

  const add = (name: string, executor: Pick<typeof db, 'execute'> = db) =>
    executor.execute(
      sql`insert into pm.spaces (org_id, name, position) values (${org.orgId}::uuid, ${name}, 'a0')`,
    );
  const names = async () =>
    (
      await org.query<{ name: string }>('select name from pm.spaces where org_id = $1 order by name', [
        org.orgId,
      ])
    ).map((row) => row.name);

  beforeAll(async () => {
    org = await createTestOrg('unit-of-work');
  });
  afterAll(() => org?.destroy(), 120_000);

  it('the shared handle joins it, and a dry run leaves nothing', async () => {
    const seen = await runUnitOfWork(
      getDb(),
      async () => {
        await add('dry');
        await db.transaction(async (tx) => {
          await add('dry nested', tx);
          // The shared handle inside the callback is the same savepoint, not another connection.
          await add('dry shared');
        });
        return (
          (await db.execute(sql`select count(*)::int as n from pm.spaces where org_id = ${org.orgId}::uuid`))
            .rows[0] as { n: number }
        ).n;
      },
      { dryRun: true, beforeCommit: none },
    );
    expect(seen).toBe(3);
    expect(await names()).toEqual([]);
    expect(currentUnitOfWork()).toBeNull();
  });

  it('commits together with what runs last, or not at all', async () => {
    await runUnitOfWork(getDb(), () => add('kept'), { dryRun: false, beforeCommit: none });
    const failing = runUnitOfWork(getDb(), () => add('lost'), {
      dryRun: false,
      beforeCommit: async () => {
        throw new Error('no log');
      },
    });
    await expect(failing).rejects.toThrow('no log');
    expect(await names()).toEqual(['kept']);
  });

  it('runs transactions started together one after the other, and keeps a failed one to itself', async () => {
    const results = await runUnitOfWork(
      getDb(),
      () =>
        Promise.allSettled([
          db.transaction(async () => {
            await add('one');
            await new Promise((resolve) => setTimeout(resolve, 30));
            await add('one again');
          }),
          db.transaction(async () => {
            await add('two');
            throw new Error('undo two');
          }),
          db.transaction(() => add('three')),
        ]),
      { dryRun: false, beforeCommit: none },
    );
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(await names()).toEqual(['kept', 'one', 'one again', 'three']);
  });

  it('fails when a statement failed and was swallowed, dry run or not', async () => {
    const swallow = async () => {
      await add('broken');
      await db.execute(sql`select 1 / 0`).catch(() => undefined);
    };
    const check = async (tx: Pick<typeof db, 'execute'>) => {
      await tx.execute(sql`select 1`);
    };
    await expect(runUnitOfWork(getDb(), swallow, { dryRun: true, beforeCommit: none })).rejects.toThrow();
    await expect(runUnitOfWork(getDb(), swallow, { dryRun: false, beforeCommit: check })).rejects.toThrow();
    expect(await names()).not.toContain('broken');
  });

  it('work that outlives it uses the pool, never the finished transaction', async () => {
    let late: Promise<unknown> = Promise.resolve();
    await runUnitOfWork(
      getDb(),
      async () => {
        late = new Promise((resolve) => setTimeout(resolve, 50)).then(() => add('late'));
      },
      { dryRun: true, beforeCommit: none },
    );
    await late;
    expect(await names()).toContain('late');
  });
});
