/**
 * F-183: what changes the hours of a week, and the approval of that week, wait for each other (Crew 0026).
 * The approval then holds the hours the other save left behind, or the other save is refused (KC005).
 */
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import { dbGuardStatus } from '@/server/db/system';
import { addDays } from '@/lib/dates';
import { FEDERAL } from '@/lib/time/presets';
import { weekStartOf } from '@/lib/time/zone';
import {
  createTestOrg,
  databaseReady,
  TEST_DATABASE_URL,
  waitsForApprovalLock,
  waitsForLock,
  type TestOrg,
} from '@/test/db';
import { todayInZone, type DomainContext } from './_shared';
import { approveWeek } from './approvals';
import { saveLaborRules } from './labor-rules';
import { createPerson, setWage } from './people';
import { editPunch } from './punch-edits';
import { recordPunch } from './punches';
import { clearSampleData, loadSampleData } from './sample-data';
import { ensureSetup } from './settings';
import { cancelTimeOff, decideTimeOff, requestTimeOff } from './time-off';
import { ensureTimeOffTypes } from './time-off-core';
import { hoursHash, siteWeekDays, waitForHoursBeingSaved } from './week-hours';

vi.mock('./week-hours', async (original) => {
  const real = await original<typeof import('./week-hours')>();
  return { ...real, waitForHoursBeingSaved: vi.fn(real.waitForHoursBeingSaved) };
});

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

describe.skipIf(!ready)('a week approval and another save at once (F-183)', { timeout: 60_000 }, () => {
  let org: TestOrg;
  let owner: DomainContext;
  let site: string;
  let person: string;
  let other: pg.Client;
  let number = 7100;
  /** Two weeks ago, Sunday: a week that is over. */
  const WEEK = addDays(weekStartOf(todayInZone('UTC'), 0), -14);
  const day = (index: number) => addDays(WEEK, index);

  const approve = () => approveWeek(owner, { siteId: site, weekStart: WEEK, accepted: [] });
  const approveOpen = () =>
    other.query(
      `insert into crew.week_approvals (org_id, site_id, week_start, hours_hash) values ($1, $2, $3, 'test')`,
      [org.orgId, site, WEEK],
    );
  const punchOpen = () =>
    other.query(
      `insert into crew.punches (org_id, person_id, site_id, kind, punched_at, work_date, week_start, source)
       values ($1, $2, $3, 'in', $4, $5, $6, 'web')`,
      [org.orgId, person, site, `${day(1)}T07:00:00Z`, day(1), WEEK],
    );
  const overtimeOpen = () =>
    other.query('update crew.time_days set regular_minutes = 480, ot_minutes = 120 where org_id = $1', [
      org.orgId,
    ]);
  const tap = (at: string) =>
    withOrg(org.orgId, () =>
      db.transaction((tx) =>
        recordPunch(tx, org.orgId, {
          personId: person,
          siteId: site,
          kind: 'in',
          at: new Date(at),
          source: 'web',
          createdBy: owner.userId,
        }),
      ),
    );
  const expectApprovedHours = async () => {
    const [approval] = await org.query<{ hash: string }>(
      'select hours_hash as hash from crew.week_approvals where org_id = $1',
      [org.orgId],
    );
    const days = await withOrg(org.orgId, () => siteWeekDays(db, org.orgId, site, WEEK));
    expect(days).toMatchObject([{ regularMinutes: 480, otMinutes: 120 }]);
    expect(approval!.hash).toBe(hoursHash(days));
  };

  beforeAll(async () => {
    org = await createTestOrg('crew-approval-race');
    owner = await org.member('owner', 'Race Owner');
    site = (await ensureSetup(owner.orgId, { timezone: 'UTC' })).defaultSite.id;
  }, 60_000);

  afterAll(async () => {
    await org?.destroy();
  });

  // One person with ten hours on the Monday of a week that is over, and a second connection in a transaction.
  beforeEach(async () => {
    await org.query('delete from crew.week_approvals where org_id = $1', [org.orgId]);
    await org.query('delete from crew.time_days where org_id = $1', [org.orgId]);
    number += 1;
    person = (
      await createPerson(owner, {
        number: String(number),
        firstName: 'Race',
        lastName: 'Tester',
        homeSiteId: site,
      })
    ).id;
    await org.query(
      'insert into crew.time_days (org_id, person_id, work_date, site_id, week_start, worked_minutes, regular_minutes) values ($1, $2, $3, $4, $5, 600, 600)',
      [org.orgId, person, day(1), site, WEEK],
    );
    other = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await other.connect();
    await other.query('begin');
  });
  afterEach(async () => {
    await other.end();
  });

  it('approves the hours a running rule save leaves behind', async () => {
    await other.query('insert into crew.site_rules (org_id, site_id, effective_from) values ($1, $2, $3)', [
      org.orgId,
      site,
      WEEK,
    ]);
    const approval = approve();
    await waitsForApprovalLock(org, approval, WEEK);
    await overtimeOpen();
    await other.query('commit');
    await approval;
    await expectApprovedHours();
  });

  it('holds a rule until the approval is saved, then refuses it', async () => {
    await approveOpen();
    const save = saveLaborRules(owner, { siteId: site, effectiveFrom: WEEK, rules: FEDERAL });
    const refused = expect(save).rejects.toMatchObject({ code: 'CONFLICT' });
    await waitsForApprovalLock(org, save, WEEK);
    await other.query('commit');
    await refused;
  });

  it('approves the hours a running punch leaves behind', async () => {
    await punchOpen();
    const approval = approve();
    await waitsForApprovalLock(org, approval, WEEK);
    await overtimeOpen();
    await other.query('commit');
    await approval;
    await expectApprovedHours();
  });

  it('holds a punch until the approval is saved, then refuses it', async () => {
    await approveOpen();
    const late = tap(`${day(2)}T07:00:00Z`);
    await waitsForApprovalLock(org, late, WEEK);
    await other.query('commit');
    // Refused with a trace in the log, not lost in an error.
    expect(await late).toMatchObject({ status: 'refused', reason: 'week_locked' });
  });

  it('holds a punch fix until the approval is saved, then refuses it', async () => {
    await approveOpen();
    const fix = editPunch(owner, {
      personId: person,
      workDate: day(3),
      action: 'add',
      kind: 'in',
      time: '07:00',
      reasonCode: 'other',
      reason: 'Forgot to clock in',
    });
    const refused = expect(fix).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('locked'),
    });
    await waitsForApprovalLock(org, fix, WEEK);
    await other.query('commit');
    await refused;
  });

  const askTimeOff = async (approveNow: boolean) => {
    const [type] = await withOrg(org.orgId, () => ensureTimeOffTypes(db, org.orgId));
    return requestTimeOff(owner, {
      personId: person,
      typeId: type!.id,
      startDate: day(4),
      endDate: day(4),
      approveNow,
    });
  };
  it.each([
    ['entered and approved at once', async () => () => askTimeOff(true)],
    [
      'decided',
      async () => {
        const { id } = await askTimeOff(false);
        return () => decideTimeOff(owner, { requestId: id, approve: true });
      },
    ],
    [
      'cancelled',
      async () => {
        const { id } = await askTimeOff(true);
        return () => cancelTimeOff(owner, { requestId: id, reason: 'Came in after all' });
      },
    ],
  ])('holds time off %s until the approval is saved, then refuses it', async (_name, prepare) => {
    const run = await prepare();
    await approveOpen();
    const save = run();
    const refused = expect(save).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('approved for payroll'),
    });
    await waitsForApprovalLock(org, save, WEEK);
    await other.query('commit');
    await refused;
  });

  it('holds the clearing of sample data until the approval is saved', async () => {
    await approveOpen();
    const clear = clearSampleData(owner);
    await waitsForApprovalLock(org, clear, WEEK);
    await other.query('commit');
    await clear;
  });

  /** A punch that is saved but not committed until `finish` is called. */
  const heldPunch = async (kind: 'in' | 'out', at: string, who = { personId: person, siteId: site }) => {
    let release = () => {};
    let saved = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const ready = new Promise<void>((resolve) => (saved = resolve));
    const done = withOrg(org.orgId, () =>
      db.transaction(async (tx) => {
        const result = await recordPunch(tx, org.orgId, {
          ...who,
          kind,
          at: new Date(at),
          source: 'web',
          createdBy: owner.userId,
        });
        expect(result.status).toBe('saved');
        saved();
        await held;
      }),
    );
    await Promise.race([ready, done]);
    return () => {
      release();
      return done;
    };
  };
  /** The punches and rules of the tests before, so a count tells what a clearing left behind. */
  const purgeClock = async () => {
    await other.query(`select set_config('crew.allow_purge', 'on', true)`);
    for (const table of ['punches', 'time_segments', 'time_days', 'site_rules'])
      await other.query(`delete from crew.${table} where org_id = $1`, [org.orgId]);
    await other.query('commit');
    await other.query('begin');
  };
  /** Until a save waits for a row that another transaction holds. */
  const waitsForRow = async (save: Promise<unknown>) => {
    let done = false;
    void save.then(
      () => (done = true),
      () => (done = true),
    );
    for (let tries = 0; tries < 200 && !done; tries += 1) {
      const [row] = await org.query<{ waiting: boolean }>(
        `select exists (select 1 from pg_locks where locktype = 'transactionid' and not granted) as waiting`,
      );
      if (row!.waiting) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('Nothing waited for a row.');
  };
  const rulesOfCard = (date: string) =>
    org.query<{ rulesId: string | null }>(
      'select rules_id as "rulesId" from crew.time_days where org_id = $1 and person_id = $2 and work_date = $3',
      [org.orgId, person, date],
    );
  /** Until the rule is committed, or the save waits for the punch: then the punch can finish. */
  const ruleCommitted = async (save: Promise<unknown>) => {
    let done = false;
    void save.then(
      () => (done = true),
      () => (done = true),
    );
    for (let tries = 0; tries < 400 && !done; tries += 1) {
      const [row] = await org.query<{ saved: boolean }>(
        'select exists (select 1 from crew.site_rules where org_id = $1) as saved',
        [org.orgId],
      );
      if (row!.saved) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (!done) throw new Error('The rule was not saved in time.');
  };

  it('rebuilds the card of a first punch that was still being saved when the rule was (F-187)', async () => {
    await org.query('delete from crew.site_rules where org_id = $1', [org.orgId]);
    const finish = await heldPunch('in', `${day(2)}T07:00:00Z`);
    const save = saveLaborRules(owner, { siteId: site, effectiveFrom: WEEK, rules: FEDERAL });
    await ruleCommitted(save);
    await finish();
    const { id } = await save;
    expect(await rulesOfCard(day(2))).toEqual([{ rulesId: id }]);
  });

  const waitsForTable = async (table: string) => {
    for (let tries = 0; tries < 200; tries += 1) {
      const [row] = await org.query<{ waiting: boolean }>(
        `select exists (select 1 from pg_locks where not granted and relation = ('crew.' || $1)::regclass) as waiting`,
        [table],
      );
      if (row!.waiting) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`Nothing waited for ${table}.`);
  };
  const waitsForPersonLock = (save: Promise<unknown>) => waitsForLock(org, save, [`crew-punch:${person}`]);

  it('gives a card that a punch was changing the new rule as well (F-187)', async () => {
    await org.query('delete from crew.site_rules where org_id = $1', [org.orgId]);
    await tap(`${day(2)}T07:00:00Z`);
    const finish = await heldPunch('out', `${day(2)}T15:00:00Z`);
    const save = saveLaborRules(owner, { siteId: site, effectiveFrom: WEEK, rules: FEDERAL });
    await waitsForPersonLock(save);
    await finish();
    const { id } = await save;
    expect(await rulesOfCard(day(2))).toEqual([{ rulesId: id }]);
  });

  it('gives a card that time off was changing the new rule as well (F-187)', async () => {
    await org.query('delete from crew.site_rules where org_id = $1', [org.orgId]);
    await tap(`${day(2)}T07:00:00Z`);
    // Another connection holds the time off ledger, so the time off stops halfway with its locks taken.
    await other.query('lock table crew.time_off_ledger in share mode');
    const off = askTimeOff(true);
    await waitsForTable('time_off_ledger');
    const save = saveLaborRules(owner, { siteId: site, effectiveFrom: WEEK, rules: FEDERAL });
    await waitsForPersonLock(save);
    await other.query('commit');
    await off;
    const { id } = await save;
    expect(await rulesOfCard(day(2))).toEqual([{ rulesId: id }]);
    expect(await rulesOfCard(day(4))).toEqual([{ rulesId: id }]);
  });

  it('says the rules are saved when only the second look at the cards fails (F-187)', async () => {
    await org.query('delete from crew.site_rules where org_id = $1', [org.orgId]);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(waitForHoursBeingSaved).mockRejectedValueOnce(new Error('connection lost'));
    const save = () => saveLaborRules(owner, { siteId: site, effectiveFrom: WEEK, rules: FEDERAL });
    await expect(save()).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('The rules are saved'),
    });
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
    const rules = await org.query('select id from crew.site_rules where org_id = $1', [org.orgId]);
    expect(rules).toHaveLength(1);
    await expect(save()).resolves.toMatchObject({ id: (rules[0] as { id: string }).id });
  });

  const sampleLeft = async () =>
    (
      await org.query<{ sites: number; people: number; punches: number; rules: number }>(
        `select (select count(*)::int from crew.sites where org_id = $1 and is_sample) as sites,
                (select count(*)::int from crew.people where org_id = $1 and is_sample) as people,
                (select count(*)::int from crew.punches where org_id = $1) as punches,
                (select count(*)::int from crew.site_rules where org_id = $1) as rules`,
        [org.orgId],
      )
    )[0];
  const NOTHING_LEFT = { sites: 0, people: 0, punches: 0, rules: 0 };

  it('lets a sample person finish a punch, then clears it with the rest (F-189)', async () => {
    await purgeClock();
    const { siteId } = await loadSampleData(owner);
    const [sample] = await org.query<{ id: string }>(
      'select id from crew.people where org_id = $1 and is_sample order by id limit 1',
      [org.orgId],
    );
    const finish = await heldPunch('in', `${day(2)}T07:00:00Z`, { personId: sample!.id, siteId: siteId! });
    const clear = clearSampleData(owner);
    await waitsForLock(org, clear, [`crew-punch:${sample!.id}`]);
    await finish();
    await clear;
    expect(await sampleLeft()).toEqual(NOTHING_LEFT);
  });

  it('lets your own person finish a first punch at the sample site, then clears it (F-189)', async () => {
    await purgeClock();
    const { siteId } = await loadSampleData(owner);
    const finish = await heldPunch('in', `${day(2)}T07:00:00Z`, { personId: person, siteId: siteId! });
    const clear = clearSampleData(owner);
    await waitsForRow(clear);
    await finish();
    await clear;
    expect(await sampleLeft()).toEqual(NOTHING_LEFT);
  });

  it('lets a rule save of the sample site finish, then clears the rule with the rest (F-189)', async () => {
    await purgeClock();
    const { siteId } = await loadSampleData(owner);
    await other.query('select pg_advisory_xact_lock_shared(hashtext($1))', [`crew-rules:${org.orgId}`]);
    await other.query(
      `insert into crew.site_rules (org_id, site_id, effective_from, preset) values ($1, $2, $3, 'federal')`,
      [org.orgId, siteId, WEEK],
    );
    const clear = clearSampleData(owner);
    await waitsForLock(org, clear, [`crew-rules:${org.orgId}`]);
    await other.query('commit');
    await clear;
    expect(await sampleLeft()).toEqual(NOTHING_LEFT);
  });

  it('does not hold a punch of another week', async () => {
    await approveOpen();
    await expect(tap(`${day(7)}T07:00:00Z`)).resolves.toMatchObject({ status: 'saved' });
    await other.query('commit');
  });

  it('does not deadlock a punch, an approval, and a wage of the same person', async () => {
    await punchOpen();
    const approval = approve();
    await waitsForApprovalLock(org, approval, WEEK);
    // The approval waits for the punch. A wage goes through meanwhile, it does not queue behind the approval.
    await setWage(owner, person, { effectiveFrom: addDays(WEEK, 30), wageCents: 2100 });
    await other.query('update crew.people set updated_at = now() where id = $1', [person]);
    await overtimeOpen();
    await other.query('commit');
    await approval;
    await expectApprovedHours();
  });
});
