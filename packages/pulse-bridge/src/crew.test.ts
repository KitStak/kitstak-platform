/** The Crew reads of the Pulse bridge (docs/crew/SPEC.md 8.2): never throw, `available: false` without Pulse, money only for wage readers. */
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  getIndirectShare,
  getLoadedRate,
  getTargetPace,
  listFloorJobs,
  listLaborClasses,
  resetAvailabilityCache,
  type BridgeExecutor,
} from './index';

const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const SITE = '33333333-3333-4333-8333-333333333333';
const JOB = '44444444-4444-4444-8444-444444444444';
const dialect = new PgDialect();

function fakeDb(handlers: readonly [RegExp, (params: unknown[]) => unknown[]][]): BridgeExecutor {
  const db: BridgeExecutor = {
    async execute(statement: SQL) {
      const { sql, params } = dialect.sqlToQuery(statement);
      for (const [pattern, answer] of handlers) if (pattern.test(sql)) return { rows: answer(params) };
      throw new Error(`unexpected statement: ${sql}`);
    },
    transaction: (fn) => fn(db),
  };
  resetAvailabilityCache(db);
  return db;
}
const installed = (yes: boolean): [RegExp, () => unknown[]] => [
  /to_regclass\('pulse\.jobs'\)/,
  () => [{ installed: yes, events: yes }],
];

describe('Crew reads of Pulse', () => {
  it('answer not_installed without the pulse schema', async () => {
    const db = fakeDb([installed(false)]);
    expect(await listLaborClasses(db, { orgId: ORG })).toEqual({ available: false, reason: 'not_installed' });
    expect(await getTargetPace(db, { orgId: ORG, pulseJobIds: [JOB] })).toEqual({
      available: false,
      reason: 'not_installed',
    });
    expect(await listFloorJobs(db, { orgId: ORG, pulseSiteId: SITE })).toEqual({
      available: false,
      reason: 'not_installed',
    });
    expect(await getIndirectShare(db, { orgId: ORG, from: '2026-09-01', to: '2026-11-30' })).toEqual({
      available: false,
      reason: 'not_installed',
    });
    expect(
      await getLoadedRate(
        db,
        { orgId: ORG, userId: USER },
        { laborClassId: null, pulseSiteId: null, date: '2026-12-01' },
      ),
    ).toEqual({ available: false, reason: 'not_installed' });
  });

  it('never throw on a database error', async () => {
    const db = fakeDb([
      installed(true),
      [
        /pulse\./,
        () => {
          throw new Error('down');
        },
      ],
    ]);
    expect((await listLaborClasses(db, { orgId: ORG })).available).toBe(false);
    expect((await listFloorJobs(db, { orgId: ORG, pulseSiteId: SITE })).available).toBe(false);
  });

  it('floor jobs carry number and name only', async () => {
    const db = fakeDb([
      installed(true),
      [
        /from pulse\.jobs/,
        () => [{ id: JOB, number: 'J-1042', name: 'Holiday kits', client_name: 'Acme', unit_price: '2.50' }],
      ],
    ]);
    expect(await listFloorJobs(db, { orgId: ORG, pulseSiteId: SITE })).toEqual({
      available: true,
      rows: [{ id: JOB, number: 'J-1042', name: 'Holiday kits' }],
    });
  });

  it('indirect share is time not on a job over paid hours, in basis points', async () => {
    const db = fakeDb([installed(true), [/pulse\.paid_hours/, () => [{ paid: '400', indirect: '30' }]]]);
    expect(await getIndirectShare(db, { orgId: ORG, from: '2026-09-01', to: '2026-11-30' })).toEqual({
      available: true,
      paidHours: '400.00',
      notOnJobHours: '30.00',
      shareBp: 750,
    });
  });

  it('the loaded rate needs a person who may see wages', async () => {
    const access = (role: string, wages: boolean): [RegExp, () => unknown[]] => [
      /pulse\.member_roles|core\.member/,
      () => [{ org_role: 'member', pulse_role: role, sees_money: wages, default_member_role: 'none' }],
    ];
    const viewer = fakeDb([
      installed(true),
      access('viewer', false),
      [/rate_for/, () => [{ found: true, rate_cents: 2800, wage_cents: 1950, source: 'class' }]],
    ]);
    expect(
      await getLoadedRate(
        viewer,
        { orgId: ORG, userId: USER },
        { laborClassId: null, pulseSiteId: SITE, date: '2026-12-01' },
      ),
    ).toEqual({ available: false, reason: 'no_access' });
  });
});
