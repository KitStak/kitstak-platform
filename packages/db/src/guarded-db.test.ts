/**
 * The names a binding hands the shared guard reach SQL text, so the guard refuses anything that is
 * not a plain identifier. What the guard sends and says is pinned per app in
 * `apps/<app>/src/server/db.pinned.test.ts`, and proven against a database in the apps' guard tests.
 */
import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { createGuardedDb, type GuardedDbOptions } from './guarded-db';

function options(over: Partial<GuardedDbOptions<Record<string, never>>> = {}) {
  return {
    app: 'crew',
    label: 'Crew',
    globalPrefix: '__kitstakGuardedDbTest',
    schema: {},
    guardRole: () => 'crew_app',
    probeTable: 'crew.people',
    missingRoleHint: 'Run the migrations.',
    grantsFile: 'drizzle/0000_crew_init.sql',
    databaseUrl: () => 'postgres://app:secret@127.0.0.1:5432/kitstak',
    ownerDatabaseUrl: () => undefined,
    poolMax: () => 1,
    assertPool: () => undefined,
    scope: {
      guardSetup: () => null,
      dbGuardOn: () => true,
      dbGuardRequired: () => false,
      notePermissionDenied: () => undefined,
      systemOrg: () => undefined,
      currentDbScope: () => null,
    },
    units: { current: () => null, nestedTransaction: () => undefined },
    ...over,
  } satisfies GuardedDbOptions<Record<string, never>>;
}

describe('createGuardedDb', () => {
  it('refuses a schema or probe table name that is not a plain identifier', () => {
    expect(() => createGuardedDb(options({ app: "crew'; drop" as 'crew' }))).toThrow('plain schema name');
    for (const probeTable of ['people', 'crew.people; drop table x', 'crew."people"', "crew.people' or '1"])
      expect(() => createGuardedDb(options({ probeTable })), probeTable).toThrow('plain probe table name');
  });

  it('refuses a role name that is not a plain identifier on each check, without a query', async () => {
    let connects = 0;
    const pool = {
      connect: async () => Promise.reject(new Error(`connect ${++connects}`)),
    } as unknown as pg.Pool;
    const guard = createGuardedDb(options({ guardRole: () => 'crew_app"; reset role; --' }));
    await expect(guard.checkGuardRole(pool)).resolves.toMatchObject({
      ready: false,
      definite: true,
      reason: 'The role name is not valid.',
    });
    expect(connects).toBe(0);
  });

  it('makes nothing and reads no setting until it is used', () => {
    const boom = (): never => {
      throw new Error('read too early');
    };
    expect(() =>
      createGuardedDb(options({ guardRole: boom, databaseUrl: boom, ownerDatabaseUrl: boom, poolMax: boom })),
    ).not.toThrow();
  });
});
