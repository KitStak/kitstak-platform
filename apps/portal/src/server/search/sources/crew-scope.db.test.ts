/**
 * CFG-10, S-6 (CONFIGURATION_MATRIX.md 4.2): the Crew supervisor tied to one site (S-4) finds in the
 * home page search the people Crew lists for them, and nobody of another site or workspace. Runs in
 * one transaction that is rolled back.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, test, vi } from 'vitest';
import { createPgDb } from '@kitstak/db/client-pg';
import type { SearchContext } from '../context';
import { searchCrew } from './crew';

vi.mock('server-only', () => ({}));

const connectionString = process.env.DATABASE_URL;
if (!connectionString && (process.env.CI === 'true' || process.env.REQUIRE_DB === '1'))
  throw new Error('Portal search scope tests require DATABASE_URL');

test.skipIf(!connectionString)(
  'S-6: a site supervisor finds only the people of their own site',
  async () => {
    const pool = new pg.Pool({ connectionString, max: 1, idleTimeoutMillis: 0 });
    const [orgId, otherOrg, userId, mainSite, ks2Site, farSite] = Array.from({ length: 6 }, () =>
      randomUUID(),
    ) as [string, string, string, string, string, string];
    const people: Record<string, string> = {};
    const site = (id: string, org: string, code: string) =>
      pool.query(
        "insert into crew.sites(id,org_id,code,name,timezone,week_start) values ($1,$2,$3,$3,'UTC',0)",
        [id, org, code],
      );
    const person = async (name: string, org: string, siteId: string) => {
      people[name] = randomUUID();
      await pool.query(
        'insert into crew.people(id,org_id,number,first_name,last_name,home_site_id) values ($1,$2,$3,$3,$4,$5)',
        [people[name], org, name, 'Zqxson', siteId],
      );
    };
    try {
      await pool.query('BEGIN');
      for (const id of [orgId, otherOrg])
        await pool.query(
          "insert into core.organization(id,name,slug,created_at) values ($1::uuid,'Test',$1::text,now())",
          [id],
        );
      await pool.query(
        'insert into core."user"(id,name,email,email_verified,created_at,updated_at) values ($1,$2,$3,true,now(),now())',
        [userId, 'Supervisor', userId + '@example.test'],
      );
      await pool.query(
        "insert into core.member(id,organization_id,user_id,role,created_at) values ($1,$2,$3,'member',now())",
        [randomUUID(), orgId, userId],
      );
      await site(mainSite, orgId, 'MAIN');
      await site(ks2Site, orgId, 'KS2');
      await site(farSite, otherOrg, 'FAR');
      await person('Mara', orgId, mainSite);
      await person('Kiran', orgId, ks2Site);
      await person('Fern', otherOrg, farSite);
      await pool.query(
        "insert into crew.member_roles(org_id,user_id,role,site_ids) values ($1,$2,'supervisor',$3)",
        [orgId, userId, [mainSite]],
      );
      const ctx = {
        db: createPgDb(pool),
        orgId,
        orgSlug: orgId,
        userId,
        orgRoleRaw: 'member',
        query: 'Zqxson',
        appUrl: { crew: 'https://crew.example.test' },
      } as unknown as SearchContext;
      const found = async () =>
        (await searchCrew(ctx))
          .filter((row) => row.kind === 'person')
          .map((row) => row.id)
          .sort();

      expect(await found()).toEqual([people.Mara]);
      // Tied to no site at all: nobody.
      await pool.query("update crew.member_roles set site_ids = '{}' where org_id = $1", [orgId]);
      expect(await found()).toEqual([]);
      // Every site: both people of this workspace, still nobody of the other one.
      await pool.query('update crew.member_roles set site_ids = null where org_id = $1', [orgId]);
      expect(await found()).toEqual([people.Mara, people.Kiran].sort());
    } finally {
      await pool.query('ROLLBACK').catch(() => undefined);
      await pool.end();
    }
  },
  60_000,
);
