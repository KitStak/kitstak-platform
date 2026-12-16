/** `listPlannedBuilds` (docs/crew/SPEC.md 8.3): never throws, `available: false` without the program tables, what is left to build. */
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { listPlannedBuilds, resetAvailabilityCache, type BridgeExecutor } from './index';

const ORG = '11111111-1111-4111-8111-111111111111';
const JOB = '55555555-5555-4555-8555-555555555555';
const dialect = new PgDialect();

function fakeDb(handlers: readonly [RegExp, () => unknown[]][]): BridgeExecutor {
  const db: BridgeExecutor = {
    async execute(statement: SQL) {
      const { sql } = dialect.sqlToQuery(statement);
      for (const [pattern, answer] of handlers) if (pattern.test(sql)) return { rows: answer() };
      throw new Error(`unexpected statement: ${sql}`);
    },
    transaction: (fn) => fn(db),
  };
  resetAvailabilityCache(db);
  return db;
}
const available = (programs: boolean): [RegExp, () => unknown[]] => [
  /to_regclass\('pm\.tasks'\)/,
  () => [{ installed: true, events: true, kinds: true, programs }],
];

describe('listPlannedBuilds', () => {
  it('answers not_installed without the program tables and bad_input on a bad range', async () => {
    expect(
      await listPlannedBuilds(fakeDb([available(false)]), {
        orgId: ORG,
        from: '2026-12-01',
        to: '2026-12-14',
      }),
    ).toEqual({ available: false, reason: 'not_installed' });
    expect(await listPlannedBuilds(fakeDb([]), { orgId: ORG, from: '2026-12-14', to: '2026-12-01' })).toEqual(
      { available: false, reason: 'bad_input' },
    );
    expect(await listPlannedBuilds(fakeDb([]), { orgId: ORG, from: '2026-01-01', to: '2026-12-31' })).toEqual(
      { available: false, reason: 'bad_input' },
    );
  });

  it('never throws on a database error', async () => {
    const db = fakeDb([
      available(true),
      [
        /record_links/,
        () => {
          throw new Error('down');
        },
      ],
    ]);
    expect(await listPlannedBuilds(db, { orgId: ORG, from: '2026-12-01', to: '2026-12-14' })).toEqual({
      available: false,
      reason: 'failed',
    });
  });

  it('gives what is left to build and the Pulse job the program bills to', async () => {
    const db = fakeDb([
      available(true),
      [/to_regclass\('core\.record_links'\)/, () => [{ ok: true }]],
      [
        /from pm\.builds b/,
        () => [
          {
            task_id: 't1',
            title: 'Tee bundle L · Dec 3',
            build_date: '2026-12-03',
            program_id: 'p1',
            program_name: 'Tee bundle kitting',
            variant_id: 'v1',
            variant_name: 'Tee bundle L',
            planned: '150.000',
            built: '40.000',
            prior: '10.000',
            finished: false,
            pulse_job_id: JOB,
          },
          {
            task_id: 't2',
            title: 'Tee bundle M · Dec 3',
            build_date: '2026-12-03',
            program_id: 'p1',
            program_name: 'Tee bundle kitting',
            variant_id: null,
            variant_name: null,
            planned: '100.000',
            built: '120.000',
            prior: '0.000',
            finished: true,
            pulse_job_id: 'not-a-uuid',
          },
        ],
      ],
    ]);
    const result = await listPlannedBuilds(db, { orgId: ORG, from: '2026-12-01', to: '2026-12-14' });
    expect(result).toMatchObject({
      available: true,
      rows: [
        { taskId: 't1', remainingQty: '100', builtQty: '40', pulseJobId: JOB, finished: false },
        { taskId: 't2', remainingQty: '0', pulseJobId: null, finished: true },
      ],
    });
  });
});
