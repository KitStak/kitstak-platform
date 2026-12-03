/**
 * Polish round 3 against the local database: when people can work (set, cleared, checked), the
 * schedule asking for a reason outside those hours, the one click fill that skips people it does
 * not fit, and "Link my login to a person" on My work. Skipped with no database.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { addDays } from '@/lib/dates';
import { weekStartOf } from '@/lib/time/zone';
import type { DomainContext } from './_shared';
import { readAvailability, setAvailability } from './availability';
import { createMyPerson, linkMeToPerson, readLinkMeOptions } from './link-me';
import { createPerson } from './people';
import { setMemberRole } from './roles';
import { assignPerson, createShift, getScheduleWeek } from './schedule';
import { fillOpenSpots } from './schedule-fill';
import { ensureSetup } from './settings';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const TZ = 'America/New_York';

describe.skipIf(!ready)('Crew polish round 3', { timeout: 30_000 }, () => {
  let org: TestOrg;
  let owner: DomainContext;
  let supervisor: DomainContext;
  let worker: DomainContext;
  let site: string;
  let week: string;
  let ana: string;
  let ben: string;
  let cy: string;
  let workerPerson: string;

  beforeAll(async () => {
    org = await createTestOrg('crew-round3');
    owner = await org.member('owner', 'Round Owner');
    supervisor = await org.member('member', 'Round Supervisor');
    worker = await org.member('member', 'Round Worker');
    site = (await ensureSetup(owner.orgId, { timezone: TZ })).defaultSite.id;
    await setMemberRole(owner, { userId: supervisor.userId, role: 'supervisor', siteIds: [site] });
    ana = (await createPerson(owner, { number: '1', firstName: 'Ana', lastName: 'Able', homeSiteId: site }))
      .id;
    ben = (await createPerson(owner, { number: '2', firstName: 'Ben', lastName: 'Baker', homeSiteId: site }))
      .id;
    cy = (await createPerson(owner, { number: '3', firstName: 'Cy', lastName: 'Cole', homeSiteId: site })).id;
    workerPerson = (
      await createPerson(owner, {
        number: '4',
        firstName: 'Wes',
        lastName: 'Worker',
        homeSiteId: site,
        userId: worker.userId,
      })
    ).id;
    week = weekStartOf(addDays(new Date().toISOString().slice(0, 10), 14), 0);
  }, 180_000);

  afterAll(async () => {
    await org?.destroy();
  });

  it('saves, reads and clears when someone can work, and checks the hours', async () => {
    const saved = await setAvailability(owner, ana, {
      days: [
        { weekday: 1, available: true, fromMinute: 360, toMinute: 840 },
        { weekday: 6, available: false, fromMinute: null, toMinute: null },
      ],
    });
    expect(saved.days).toHaveLength(2);
    expect((await readAvailability(owner, ana)).days.map((day) => day.weekday)).toEqual([1, 6]);
    await expect(
      setAvailability(owner, ana, {
        days: [{ weekday: 2, available: true, fromMinute: 600, toMinute: 500 }],
      }),
    ).rejects.toThrow(/after the start/i);
    await expect(
      setAvailability(owner, ana, {
        days: [
          { weekday: 2, available: true, fromMinute: null, toMinute: null },
          { weekday: 2, available: false, fromMinute: null, toMinute: null },
        ],
      }),
    ).rejects.toThrow(/once/i);
    // A worker sets their own, and may not set someone else's.
    await setAvailability(worker, workerPerson, {
      days: [{ weekday: 0, available: false, fromMinute: null, toMinute: null }],
    });
    expect((await readAvailability(worker, workerPerson)).days).toHaveLength(1);
    await expect(setAvailability(worker, ben, { days: [] })).rejects.toThrow();
    await setAvailability(worker, workerPerson, { days: [] });
    expect((await readAvailability(owner, workerPerson)).days).toHaveLength(0);
  });

  it('asks for a reason before a shift outside the hours someone gave', async () => {
    await setAvailability(owner, cy, {
      days: [{ weekday: 2, available: false, fromMinute: null, toMinute: null }],
    });
    const tuesday = addDays(week, 2);
    const shift = await createShift(owner, {
      siteId: site,
      workDate: tuesday,
      startTime: '06:00',
      endTime: '10:00',
      unpaidBreakMinutes: 0,
      headcount: 1,
    });
    await expect(assignPerson(owner, { shiftId: shift.id, personId: cy })).rejects.toThrow(/tuesday/i);
    const made = await assignPerson(owner, { shiftId: shift.id, personId: cy, overrideReason: 'Cy offered' });
    expect(made.warnings.map((warning) => warning.kind)).toContain('unavailable');
    await setAvailability(owner, cy, { days: [] });
  });

  it('fills open spots only with people who fit, and leaves the rest open', async () => {
    // Monday: Ana gave 6:00 AM to 2:00 PM, so a 2:00 PM shift skips her.
    const monday = addDays(week, 1);
    const late = await createShift(owner, {
      siteId: site,
      workDate: monday,
      startTime: '14:00',
      endTime: '18:00',
      unpaidBreakMinutes: 0,
      headcount: 5,
    });
    const result = await fillOpenSpots(supervisor, { siteId: site, weekStart: week, date: monday });
    expect(result.filled).toBeGreaterThan(0);
    const after = (await getScheduleWeek(owner, { siteId: site, week })).shifts.find(
      (shift) => shift.id === late.id,
    )!;
    const onIt = after.assignments.map((row) => row.personId);
    expect(onIt).not.toContain(ana);
    expect(onIt).toContain(ben);
    expect(result.stillOpen).toBe(5 - onIt.length);
    // Running it again adds nobody new.
    expect((await fillOpenSpots(supervisor, { siteId: site, weekStart: week, date: monday })).filled).toBe(0);
    await expect(fillOpenSpots(worker, { siteId: site, weekStart: week })).rejects.toThrow();
  });

  it('links a supervisor login to a person, or makes one', async () => {
    const options = await readLinkMeOptions(supervisor);
    expect(options.canLink).toBe(true);
    expect(options.candidates.map((row) => row.id)).toContain(ben);
    expect(options.candidates.map((row) => row.id)).not.toContain(workerPerson);
    expect((await readLinkMeOptions(worker)).canLink).toBe(false);
    await expect(linkMeToPerson(supervisor, workerPerson)).rejects.toThrow(/already has a login/i);
    await linkMeToPerson(supervisor, ben);
    expect((await readLinkMeOptions(supervisor)).canLink).toBe(false);
    await expect(linkMeToPerson(supervisor, cy)).rejects.toThrow(/already linked/i);
    const made = await createMyPerson(owner, { firstName: 'Round', lastName: 'Owner' });
    expect(made.personId).toBeTruthy();
    await expect(createMyPerson(owner, { firstName: 'Round', lastName: 'Owner' })).rejects.toThrow(
      /already linked/i,
    );
    await expect(createMyPerson(worker, { firstName: 'Wes', lastName: 'Two' })).rejects.toThrow();
  });
});
