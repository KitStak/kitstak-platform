/**
 * DB-09: a wage does not change under a week that is approved for payroll (Crew 0025, KC006). A wage with a
 * later start date still saves, and reopening the week lets the old one be corrected.
 */
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady, TEST_DATABASE_URL, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { reopenWeek } from './approvals';
import { createPerson, removeWage, setWage } from './people';
import { ensureSetup } from './settings';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

describe.skipIf(!ready)('wages under an approved week (DB-09)', { timeout: 60_000 }, () => {
  let org: TestOrg;
  let owner: DomainContext;
  let site: string;
  let person: string;
  let number = 7000;
  const WEEK = '2026-10-04';
  const LOCKED = {
    code: 'CONFLICT',
    message:
      'This wage covers a week that is approved for payroll. Pick a later start date, or ask payroll to reopen the week first.',
  };

  const wages = async (id = person) =>
    (
      await org.query<{ from: string; cents: number }>(
        'select effective_from::text as "from", wage_cents as cents from crew.person_wages where org_id = $1 and person_id = $2 order by 1',
        [org.orgId, id],
      )
    ).map((row) => [row.from, row.cents]);
  const wageId = async (from: string) =>
    (
      await org.query<{ id: string }>(
        'select id from crew.person_wages where org_id = $1 and person_id = $2 and effective_from = $3',
        [org.orgId, person, from],
      )
    )[0]!.id;
  const worked = (id: string, date: string) =>
    org.query(
      'insert into crew.time_days (org_id, person_id, work_date, site_id, week_start, worked_minutes, regular_minutes) values ($1, $2, $3, $4, $5, 480, 480)',
      [org.orgId, id, date, site, WEEK],
    );
  const add = async () => {
    number += 1;
    const { id } = await createPerson(owner, {
      number: String(number),
      firstName: 'Wage',
      lastName: `Tester ${number}`,
      homeSiteId: site,
    });
    return id;
  };

  beforeAll(async () => {
    org = await createTestOrg('crew-wage-lock');
    owner = await org.member('owner', 'Wage Owner');
    site = (await ensureSetup(owner.orgId, { timezone: 'UTC' })).defaultSite.id;
  }, 60_000);

  afterAll(async () => {
    await org?.destroy();
  });

  // One person with a wage from September who worked Monday and Tuesday of an approved week.
  beforeEach(async () => {
    person = await add();
    await setWage(owner, person, { effectiveFrom: '2026-09-01', wageCents: 2000 });
    await worked(person, '2026-10-05');
    await worked(person, '2026-10-06');
    await org.query('delete from crew.week_approvals where org_id = $1', [org.orgId]);
    await org.query(
      `insert into crew.week_approvals (org_id, site_id, week_start, hours_hash) values ($1, $2, $3, 'test')`,
      [org.orgId, site, WEEK],
    );
  });

  it('refuses to change, remove or add a wage that covers an approved day', async () => {
    await expect(
      setWage(owner, person, { effectiveFrom: '2026-09-01', wageCents: 2500 }),
    ).rejects.toMatchObject(LOCKED);
    await expect(removeWage(owner, person, await wageId('2026-09-01'))).rejects.toMatchObject(LOCKED);
    // A new row before the days, or between them, would take over from the wage they were approved with.
    for (const effectiveFrom of ['2026-09-20', '2026-10-06'])
      await expect(setWage(owner, person, { effectiveFrom, wageCents: 2500 })).rejects.toMatchObject(LOCKED);
    // Moving the start date past the days leaves them with no wage.
    await expect(
      org.query('update crew.person_wages set effective_from = $2 where person_id = $1', [
        person,
        '2026-10-20',
      ]),
    ).rejects.toMatchObject({ code: 'KC006' });
    expect(await wages()).toEqual([['2026-09-01', 2000]]);
  });

  it('takes a later start date, and still corrects or removes that later wage', async () => {
    await setWage(owner, person, { effectiveFrom: '2026-10-07', wageCents: 2500 });
    await setWage(owner, person, { effectiveFrom: '2026-10-07', wageCents: 2600 });
    // A wage that ended before the days is free too: they fall under the next one.
    await setWage(owner, person, { effectiveFrom: '2026-08-01', wageCents: 1800 });
    expect(await wages()).toEqual([
      ['2026-08-01', 1800],
      ['2026-09-01', 2000],
      ['2026-10-07', 2600],
    ]);
    await removeWage(owner, person, await wageId('2026-10-07'));
    expect(await wages()).toHaveLength(2);
  });

  it('lets the wage be corrected after the week is reopened', async () => {
    await reopenWeek(owner, { siteId: site, weekStart: WEEK, reason: 'Wrong wage' });
    await setWage(owner, person, { effectiveFrom: '2026-09-01', wageCents: 2500 });
    expect(await wages()).toEqual([['2026-09-01', 2500]]);
  });

  it('leaves alone people with no day on the week, and changes that are not the wage', async () => {
    const other = await add();
    await setWage(owner, other, { effectiveFrom: '2026-09-01', wageCents: 1900 });
    await setWage(owner, other, { effectiveFrom: '2026-09-01', wageCents: 2100 });
    expect(await wages(other)).toEqual([['2026-09-01', 2100]]);

    await setWage(owner, person, { effectiveFrom: '2026-09-01', wageCents: 2000, note: 'Start pay' });
    await org.query('update crew.person_wages set sent_to_pulse_at = now() where person_id = $1', [person]);
    expect(
      await org.query(
        'select note, sent_to_pulse_at is not null as sent from crew.person_wages where person_id = $1',
        [person],
      ),
    ).toEqual([{ note: 'Start pay', sent: true }]);
  });

  describe('while payroll approves the week at the same moment', () => {
    const APPROVE = `insert into crew.week_approvals (org_id, site_id, week_start, hours_hash) values ($1, $2, $3, 'test')`;
    const RAISE = 'update crew.person_wages set wage_cents = 2500 where org_id = $1 and person_id = $2';
    let first: pg.Client;
    let second: pg.Client;

    beforeEach(async () => {
      await org.query('delete from crew.week_approvals where org_id = $1', [org.orgId]);
      first = new pg.Client({ connectionString: TEST_DATABASE_URL });
      second = new pg.Client({ connectionString: TEST_DATABASE_URL });
      await Promise.all([first.connect(), second.connect()]);
      await first.query('begin');
      await second.query('begin');
    });
    afterEach(async () => {
      await Promise.all([first.end(), second.end()]);
    });

    /** Resolves once `client` waits for a lock; fails when its statement went through without waiting. */
    const waits = async (client: pg.Client, statement: Promise<unknown>) => {
      const pid = (client as unknown as { processID: number }).processID;
      let done = false;
      void statement.then(
        () => (done = true),
        () => (done = true),
      );
      for (let tries = 0; tries < 200; tries += 1) {
        const [row] = await org.query<{ waiting: boolean }>(
          `select exists (select 1 from pg_locks where pid = $1 and locktype = 'advisory' and not granted) as waiting`,
          [pid],
        );
        if (row!.waiting) return;
        if (done) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error('The second save did not wait for the first one.');
    };

    it('holds the wage until the approval is saved, then refuses it', async () => {
      await first.query(APPROVE, [org.orgId, site, WEEK]);
      const raise = second.query(RAISE, [org.orgId, person]);
      const refused = expect(raise).rejects.toMatchObject({ code: 'KC006' });
      await waits(second, raise);
      await first.query('commit');
      await refused;
      await second.query('rollback');
      expect(await wages()).toEqual([['2026-09-01', 2000]]);
    });

    it('holds the approval until the wage is saved', async () => {
      await first.query(RAISE, [org.orgId, person]);
      const approve = second.query(APPROVE, [org.orgId, site, WEEK]);
      await waits(second, approve);
      await first.query('commit');
      await approve;
      await second.query('commit');
      expect(await wages()).toEqual([['2026-09-01', 2500]]);
      await expect(
        setWage(owner, person, { effectiveFrom: '2026-09-01', wageCents: 2600 }),
      ).rejects.toMatchObject(LOCKED);
    });
  });

  it('does not stop a person from being deleted', async () => {
    await org.query('delete from crew.people where id = $1', [person]);
    expect(await wages()).toEqual([]);
  });
});
