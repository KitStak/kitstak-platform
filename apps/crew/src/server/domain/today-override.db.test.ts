/**
 * The manager override on the today board (docs/crew/SPEC.md 4.6 and 6.1 `/today`) against the local
 * database: a supervisor sees "Clock in" on someone scheduled and not here, saves it through the same
 * punch edit as the time card (who and why on record), and the board then shows the person on the floor,
 * not late, with "Edit time" on their clock in; correcting it supersedes the first fix. A lead and a viewer
 * see no override and the server refuses them. Runs with the database guard on. Skipped with no database.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { weekStartOf } from '@/lib/time/zone';
import { todayInZone, type DomainContext } from './_shared';
import { createPerson } from './people';
import { editPunch } from './punch-edits';
import { publishWeek } from './publish';
import { setMemberRole } from './roles';
import { assignPerson, createShift } from './schedule';
import { ensureSetup } from './settings';
import { readTodayBoard, type TodayPerson, type TodaySite } from './today-board';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const TZ = 'America/New_York';

const notHere = (board: TodaySite) => board.areas.flatMap((area) => area.notHere);
const here = (board: TodaySite) => board.areas.flatMap((area) => area.here);
const find = (rows: readonly TodayPerson[], personId: string) =>
  rows.find((row) => row.personId === personId);

describe.skipIf(!ready)('Crew: manager override on the today board', { timeout: 120_000 }, () => {
  let org: TestOrg;
  let owner: DomainContext;
  let supervisor: DomainContext;
  let lead: DomainContext;
  let viewer: DomainContext;
  let site: string;
  let ana: string;
  let sue: string;
  const today = todayInZone(TZ);

  beforeAll(async () => {
    org = await createTestOrg('crew-today-override');
    owner = await org.member('owner', 'Override Owner');
    supervisor = await org.member('member', 'Sue Supervisor');
    lead = await org.member('member', 'Lou Lead');
    viewer = await org.member('member', 'Vi Viewer');
    site = (await ensureSetup(owner.orgId, { timezone: TZ })).defaultSite.id;
    await setMemberRole(owner, { userId: supervisor.userId, role: 'supervisor' });
    await setMemberRole(owner, { userId: lead.userId, role: 'lead' });
    await setMemberRole(owner, { userId: viewer.userId, role: 'viewer' });
    ana = (
      await createPerson(owner, { number: '6001', firstName: 'Ana', lastName: 'Floor', homeSiteId: site })
    ).id;
    sue = (
      await createPerson(owner, {
        number: '6002',
        firstName: 'Sue',
        lastName: 'Floor',
        homeSiteId: site,
        userId: supervisor.userId,
      })
    ).id;
    const shift = await createShift(owner, {
      siteId: site,
      workDate: today,
      startTime: '00:05',
      endTime: '23:55',
      unpaidBreakMinutes: 30,
      headcount: 2,
    });
    for (const personId of [ana, sue])
      await assignPerson(owner, { shiftId: shift.id, personId, overrideReason: 'test setup' });
    await publishWeek(owner, { siteId: site, weekStart: weekStartOf(today, 0), email: false });
  }, 180_000);

  afterAll(async () => {
    await org?.destroy();
  });

  it('a lead and a viewer see no override, and the server refuses them', async () => {
    for (const reader of [lead, viewer]) {
      const [board] = await readTodayBoard(reader, { siteId: site });
      expect(board!.canEditTime).toBe(false);
      expect(JSON.stringify(board)).not.toContain('"action"');
    }
    for (const reader of [lead, viewer]) {
      await expect(
        editPunch(reader, {
          personId: ana,
          workDate: today,
          action: 'add',
          kind: 'in',
          time: '00:00',
          reasonCode: 'forgot_in',
          reason: 'No badge yet',
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('a supervisor clocks someone in from the board, then corrects it, with who and why on record', async () => {
    // The fix clocks Ana in at 00:00, and an in punch open over 16 hours reads as a forgotten clock out.
    // Read the board at midday UTC (early morning in New York) so the run never depends on the hour.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${today}T12:00:00Z`) });
    const [before] = await readTodayBoard(supervisor, { siteId: site });
    expect(before!.canEditTime).toBe(true);
    const row = find(notHere(before!), ana);
    expect(row?.fix).toMatchObject({ action: 'add', workDate: today });
    // Never on their own row.
    expect(find(notHere(before!), sue)?.fix).toBeNull();

    const added = await editPunch(supervisor, {
      personId: ana,
      workDate: today,
      action: 'add',
      kind: 'in',
      time: '00:00',
      reasonCode: 'forgot_in',
      reason: 'No badge yet, on the floor',
    });
    const [after] = await readTodayBoard(supervisor, { siteId: site });
    expect(find(notHere(after!), ana)).toBeUndefined();
    const onFloor = find(here(after!), ana);
    expect(onFloor?.state).toBe('working');
    expect(onFloor?.lateMinutes).toBeNull();
    expect(onFloor?.fix).toMatchObject({
      action: 'change',
      workDate: today,
      punch: { id: added.newPunchId, clock24: '00:00' },
    });

    vi.setSystemTime(new Date(`${today}T12:01:00Z`)); // the correction lands after the first fix
    const suggested = row!.fix!.action === 'add' ? row!.fix!.suggestedTime : '00:00';
    const fixed = await editPunch(supervisor, {
      personId: ana,
      workDate: today,
      action: 'change',
      punchId: added.newPunchId,
      kind: 'in',
      time: suggested === '00:00' ? '00:01' : suggested,
      reasonCode: 'wrong_time',
      reason: 'Came in later than that',
    });
    const [last] = await readTodayBoard(supervisor, { siteId: site });
    expect(find(here(last!), ana)?.fix).toMatchObject({ action: 'change', punch: { id: fixed.newPunchId } });

    const edits = await org.query<{
      kind: string;
      reason_code: string;
      reason: string;
      edited_by: string;
      old_punch_id: string | null;
    }>(
      'select kind, reason_code, reason, edited_by, old_punch_id from crew.punch_edits where org_id = $1 and person_id = $2 order by edited_at',
      [org.orgId, ana],
    );
    expect(edits).toEqual([
      {
        kind: 'add',
        reason_code: 'forgot_in',
        reason: 'No badge yet, on the floor',
        edited_by: supervisor.userId,
        old_punch_id: null,
      },
      {
        kind: 'change',
        reason_code: 'wrong_time',
        reason: 'Came in later than that',
        edited_by: supervisor.userId,
        old_punch_id: added.newPunchId,
      },
    ]);
  });

  it('a supervisor cannot clock themself in from the board', async () => {
    await expect(
      editPunch(supervisor, {
        personId: sue,
        workDate: today,
        action: 'add',
        kind: 'in',
        time: '00:00',
        reasonCode: 'forgot_in',
        reason: 'Clocking myself in',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
