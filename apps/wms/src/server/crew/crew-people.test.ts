/**
 * KitStak Crew in the warehouse (docs/crew/SPEC.md 8.4): Labor Analytics names associates the way
 * Crew does and falls back to the WMS user name; the who is on site read. Crew is a fake database
 * that answers the bridge statements, so the three states are proven: Crew with linked people,
 * Crew alone (nobody linked to a WMS user), and no crew schema at all.
 */
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { resetAvailabilityCache, type BridgeExecutor } from '@kitstak/crew-bridge';
import { crewNamesForWmsUsers, crewOnSite, withCrewNames, type CrewDbSource } from './crew-people';

const ORG = '11111111-1111-4111-8111-111111111111';
const dialect = new PgDialect();

type Handler = readonly [RegExp, () => unknown[]];
const installed = (yes: boolean): Handler => [/to_regclass\('crew\.people'\)/, () => [{ installed: yes }]];
const tables: Handler = [/to_regclass\(\$1\)/, () => [{ ok: true }]];

function fakeCrew(handlers: readonly Handler[], log: string[] = []): CrewDbSource {
  const db: BridgeExecutor = {
    async execute(statement: SQL) {
      const { sql } = dialect.sqlToQuery(statement);
      log.push(sql);
      for (const [pattern, answer] of handlers) if (pattern.test(sql)) return { rows: answer() };
      throw new Error(`unexpected statement: ${sql}`);
    },
  };
  resetAvailabilityCache(db);
  return async () => db;
}

const person = (wmsUserId: string | null, first: string, last: string, preferred: string | null = null) => ({
  person_id: `p-${first}`,
  number: '1001',
  first_name: first,
  last_name: last,
  preferred_name: preferred,
  kind: 'employee',
  status: 'active',
  site_id: 's1',
  site_name: 'MLT1',
  wms_user_id: wmsUserId,
});

const facts = [
  { userId: 'u1', user: 'ana.ruiz', tasks: 4 },
  { userId: 'u2', user: 'Ben Cole', tasks: 2 },
];

describe('Labor Analytics names from Crew', () => {
  it('with Crew: a linked WMS user shows the Crew name; an unlinked one keeps the WMS name', async () => {
    const source = fakeCrew([
      installed(true),
      [/from crew\.people p/, () => [person('u1', 'Ana', 'Ruiz', 'Annie')]],
    ]);
    const names = await crewNamesForWmsUsers(ORG, ['u1', 'u2'], source);
    expect([...names]).toEqual([['u1', 'Annie Ruiz']]);
    expect(withCrewNames(facts, names)).toEqual([
      { userId: 'u1', user: 'Annie Ruiz', tasks: 4 },
      { userId: 'u2', user: 'Ben Cole', tasks: 2 },
    ]);
  });

  it('Crew alone (nobody linked to a WMS user): every associate keeps the WMS user name', async () => {
    const source = fakeCrew([installed(true), [/from crew\.people p/, () => []]]);
    const names = await crewNamesForWmsUsers(ORG, ['u1', 'u2'], source);
    expect(names.size).toBe(0);
    expect(withCrewNames(facts, names)).toEqual(facts);
  });

  it('no crew schema: no names, and no people query is sent', async () => {
    const log: string[] = [];
    const names = await crewNamesForWmsUsers(ORG, ['u1'], fakeCrew([installed(false)], log));
    expect(names.size).toBe(0);
    expect(log.some((statement) => /from crew\.people p/.test(statement))).toBe(false);
    expect(withCrewNames(facts, names)).toEqual(facts);
  });

  it('a database error or a missing org falls back to the WMS names', async () => {
    const broken = fakeCrew([
      installed(true),
      [
        /from crew\.people p/,
        () => {
          throw new Error('boom');
        },
      ],
    ]);
    expect((await crewNamesForWmsUsers(ORG, ['u1'], broken)).size).toBe(0);
    expect((await crewNamesForWmsUsers(null, ['u1'], broken)).size).toBe(0);
    expect((await crewNamesForWmsUsers(ORG, [], broken)).size).toBe(0);
  });

  it('does not change the rows it is handed', () => {
    const rows = [{ userId: 'u1', user: 'ana.ruiz' }];
    withCrewNames(rows, new Map([['u1', 'Annie Ruiz']]));
    expect(rows[0]!.user).toBe('ana.ruiz');
  });
});

describe('who is on site', () => {
  const onSiteRow = {
    person_id: 'p1',
    number: 'T-1001',
    first_name: 'Ana',
    last_name: 'Ruiz',
    preferred_name: null,
    kind: 'temp',
    wms_user_id: 'u1',
    site_id: 's1',
    site_name: 'MLT1',
    wms_warehouse_id: 'w1',
    punch_kind: 'in',
    area_id: 'a1',
    area_name: 'Receiving',
    pulse_job_id: null,
    punched_at: '2026-12-02T12:00:00Z',
  };

  it('with Crew: the people clocked in at the warehouse site', async () => {
    const result = await crewOnSite(
      ORG,
      'w1',
      fakeCrew([installed(true), tables, [/from crew\.punches pu/, () => [onSiteRow]]]),
    );
    expect(result).toMatchObject({
      available: true,
      people: [{ name: 'Ana Ruiz', areaName: 'Receiving', onBreak: false, wmsUserId: 'u1' }],
    });
  });

  it('Crew alone with nobody clocked in: available and empty', async () => {
    expect(
      await crewOnSite(ORG, 'w1', fakeCrew([installed(true), tables, [/from crew\.punches pu/, () => []]])),
    ).toEqual({ available: true, people: [] });
  });

  it('no crew schema: not available', async () => {
    expect(await crewOnSite(ORG, null, fakeCrew([installed(false)]))).toEqual({ available: false });
  });
});
