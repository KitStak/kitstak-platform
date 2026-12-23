/**
 * Phase 2 against the local database (docs/crew/SPEC.md 12 Phase 2 and 13): templates, the week grid,
 * overlap and hours warnings, the 40 person week from templates, copy last week, clear the draft,
 * publish once per publish with notices and email in the outbox, "changed since publish", pickups,
 * swaps and drops with who may do each, the lead and viewer sight rules, and sample data load and
 * exact clear. Runs with the database guard on (the plain role crew_app). Skipped with no database.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { addDays } from '@/lib/dates';
import { weekStartOf } from '@/lib/time/zone';
import type { DomainContext } from './_shared';
import { deliverScheduleEmail, listMyNotices } from './notices';
import { createPerson, removePerson } from './people';
import { publishPreview, publishWeek } from './publish';
import { setMemberRole } from './roles';
import { clearSampleData, loadSampleData, sampleStatus } from './sample-data';
import {
  addShiftsFromTemplates,
  assignPeopleToTemplate,
  assignPerson,
  clearDraft,
  copyLastWeek,
  createShift,
  getScheduleWeek,
  removeShift,
  unassignPerson,
  updateShift,
} from './schedule';
import { ensureSetup } from './settings';
import {
  answerSwap,
  cancelRequest,
  decideShiftRequest,
  listShiftRequests,
  requestDrop,
  requestPickup,
  requestSwap,
} from './shift-requests';
import { getMyWork, swapOptions } from './my-work';
import { createSite } from './sites';
import { archiveTemplate, createTemplate, listTemplates } from './templates';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const TZ = 'America/New_York';

// Some tests write hundreds of assignments, and other files share the database: give them time.
describe.skipIf(!ready)('Crew Phase 2: schedule', { timeout: 30_000 }, () => {
  let org: TestOrg;
  let owner: DomainContext;
  let supervisor: DomainContext;
  let otherSupervisor: DomainContext;
  let lead: DomainContext;
  let viewer: DomainContext;
  let worker: DomainContext;
  let coworker: DomainContext;
  let site: string;
  let otherSite: string;
  let first: string;
  let second: string;
  let week: string;
  let leadPerson: string;
  let workerPerson: string;
  let coworkerPerson: string;
  const crew: string[] = [];

  const shiftsOf = async (ctx: DomainContext, weekStart = week, siteId = site) =>
    (await getScheduleWeek(ctx, { siteId, week: weekStart })).shifts;
  const firstOn = async (date: string, ctx: DomainContext = owner) =>
    (await shiftsOf(ctx)).find((shift) => shift.templateId === first && shift.workDate === date)!;

  beforeAll(async () => {
    org = await createTestOrg('crew-schedule');
    owner = await org.member('owner', 'Sched Owner');
    supervisor = await org.member('member', 'Sched Supervisor');
    otherSupervisor = await org.member('member', 'Other Supervisor');
    lead = await org.member('member', 'Sched Lead');
    viewer = await org.member('member', 'Sched Viewer');
    worker = await org.member('member', 'Sched Worker');
    coworker = await org.member('member', 'Sched Coworker');
    site = (await ensureSetup(owner.orgId, { timezone: TZ })).defaultSite.id;
    otherSite = (await createSite(owner, { code: 'KS2', name: 'KS2', timezone: TZ, weekStart: 0 })).id;
    await setMemberRole(owner, { userId: supervisor.userId, role: 'supervisor', siteIds: [site] });
    await setMemberRole(owner, { userId: otherSupervisor.userId, role: 'supervisor', siteIds: [otherSite] });
    await setMemberRole(owner, { userId: lead.userId, role: 'lead' });
    await setMemberRole(owner, { userId: viewer.userId, role: 'viewer' });
    leadPerson = (
      await createPerson(owner, {
        number: '900',
        firstName: 'Lena',
        lastName: 'Lead',
        homeSiteId: site,
        userId: lead.userId,
      })
    ).id;
    workerPerson = (
      await createPerson(owner, {
        number: '901',
        firstName: 'Wes',
        lastName: 'Worker',
        homeSiteId: site,
        leadPersonId: leadPerson,
        userId: worker.userId,
        email: 'wes@crew-test.example',
      })
    ).id;
    coworkerPerson = (
      await createPerson(owner, {
        number: '902',
        firstName: 'Cora',
        lastName: 'Coworker',
        homeSiteId: site,
        userId: coworker.userId,
      })
    ).id;
    for (let i = 0; i < 40; i += 1)
      crew.push(
        (
          await createPerson(owner, {
            number: String(1000 + i),
            firstName: `Crew${i}`,
            lastName: 'Member',
            homeSiteId: site,
          })
        ).id,
      );
    first = (
      await createTemplate(owner, {
        siteId: site,
        code: 'FIRST',
        name: 'First',
        startTime: '06:00',
        endTime: '14:30',
        unpaidBreakMinutes: 30,
        weekdays: [1, 2, 3, 4, 5],
        defaultHeadcount: 2,
        isDefault: true,
      })
    ).id;
    second = (
      await createTemplate(owner, {
        siteId: site,
        code: 'SECOND',
        name: 'Second',
        startTime: '14:30',
        endTime: '23:00',
        unpaidBreakMinutes: 30,
        weekdays: [1, 2, 3, 4, 5],
        defaultHeadcount: 2,
      })
    ).id;
    // A week or two out (inside the 3 week open shift window on every weekday), so nothing has started yet.
    week = weekStartOf(addDays(new Date().toISOString().slice(0, 10), 14), 0);
  }, 180_000);

  afterAll(async () => {
    await org?.destroy();
  });

  describe('templates (SPEC 5.3)', () => {
    it('lists by site with paid minutes, refuses bad input and duplicate codes, archives', async () => {
      const rows = await listTemplates(owner, { siteId: site });
      expect(rows.map((row) => [row.code, row.paidMinutes, row.isDefault])).toEqual([
        ['FIRST', 480, true],
        ['SECOND', 480, false],
      ]);
      await expect(
        createTemplate(owner, {
          siteId: site,
          code: 'first',
          name: 'Dup',
          startTime: '06:00',
          endTime: '14:00',
        }),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      await expect(
        createTemplate(owner, {
          siteId: site,
          code: 'BAD',
          name: 'Bad',
          startTime: '06:00',
          endTime: '06:00',
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION' });
      await expect(
        createTemplate(owner, {
          siteId: site,
          code: 'BRK',
          name: 'Break',
          startTime: '06:00',
          endTime: '06:20',
          unpaidBreakMinutes: 30,
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION' });
      const night = await createTemplate(owner, {
        siteId: site,
        code: 'NIGHT',
        name: 'Night',
        startTime: '22:00',
        endTime: '06:00',
        weekdays: [6],
      });
      expect(
        (await listTemplates(owner, { siteId: site })).find((row) => row.id === night.id)?.paidMinutes,
      ).toBe(450);
      await archiveTemplate(owner, night.id);
      expect((await listTemplates(owner, { siteId: site })).map((row) => row.code)).toEqual([
        'FIRST',
        'SECOND',
      ]);
    });

    it('lets a supervisor edit only their own sites, and a lead never', async () => {
      await expect(
        createTemplate(otherSupervisor, {
          siteId: site,
          code: 'X',
          name: 'X',
          startTime: '07:00',
          endTime: '15:00',
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        createTemplate(lead, { siteId: site, code: 'X', name: 'X', startTime: '07:00', endTime: '15:00' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });
  });

  describe('building the week', () => {
    it('adds shifts from templates once, at site local times', async () => {
      expect(await addShiftsFromTemplates(supervisor, { siteId: site, weekStart: week })).toEqual({
        added: 10,
        skipped: 0,
      });
      expect(await addShiftsFromTemplates(supervisor, { siteId: site, weekStart: week })).toEqual({
        added: 0,
        skipped: 10,
      });
      const monday = await firstOn(addDays(week, 1));
      expect(monday.timeLabel).toBe('6:00 AM to 2:30 PM');
      expect(monday.openSlots).toBe(2);
      expect(monday.paidMinutes).toBe(480);
    });

    it('puts 40 people on a template for the whole week in one step, growing the headcount', async () => {
      const started = Date.now();
      const result = await assignPeopleToTemplate(supervisor, {
        siteId: site,
        weekStart: week,
        templateId: first,
        personIds: crew.slice(0, 24),
      });
      const more = await assignPeopleToTemplate(supervisor, {
        siteId: site,
        weekStart: week,
        templateId: second,
        personIds: crew.slice(24, 40),
      });
      expect(result).toMatchObject({ assigned: 120, needReason: 0, shifts: 5 });
      expect(more).toMatchObject({ assigned: 80, needReason: 0 });
      expect(Date.now() - started).toBeLessThan(60_000);
      const grid = await getScheduleWeek(supervisor, { siteId: site, week });
      const monday = grid.shifts.find(
        (shift) => shift.templateId === first && shift.workDate === addDays(week, 1),
      )!;
      expect(monday.headcount).toBe(24);
      expect(monday.assignments).toHaveLength(24);
      expect(grid.days[1]).toMatchObject({ people: 40, minutes: 40 * 480 });
      expect(grid.state.status).toBe('draft');
    });

    it('warns on an overlap and on over 40 hours, and refuses a full shift and a second assignment', async () => {
      const tuesday = addDays(week, 2);
      const extra = await createShift(supervisor, {
        siteId: site,
        workDate: tuesday,
        startTime: '12:00',
        endTime: '20:00',
        unpaidBreakMinutes: 0,
        headcount: 1,
      });
      const made = await assignPerson(supervisor, { shiftId: extra.id, personId: crew[0]! });
      expect(made.warnings.map((warning) => warning.kind).sort()).toEqual(['over_hours', 'overlap']);
      const grid = await getScheduleWeek(supervisor, { siteId: site, week });
      const chip = grid.shifts.find((shift) => shift.id === extra.id)!.assignments[0]!;
      expect(chip.warnings?.map((warning) => warning.kind).sort()).toEqual(['over_hours', 'overlap']);
      await expect(assignPerson(supervisor, { shiftId: extra.id, personId: crew[1]! })).rejects.toMatchObject(
        { code: 'CONFLICT' },
      );
      await expect(
        assignPerson(supervisor, { shiftId: (await firstOn(addDays(week, 1))).id, personId: crew[0]! }),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      await removeShift(supervisor, extra.id);
    });

    it('makes each template shift once when two people click at the same moment', async () => {
      const raceWeek = addDays(week, 35);
      const both = await Promise.all([
        addShiftsFromTemplates(supervisor, { siteId: site, weekStart: raceWeek }),
        addShiftsFromTemplates(owner, { siteId: site, weekStart: raceWeek }),
      ]);
      expect(both.map((result) => result.added).sort((a, b) => a - b)).toEqual([0, 10]);
      await clearDraft(supervisor, { siteId: site, weekStart: raceWeek });
    });

    it('keeps a supervisor with sites to the people of those sites', async () => {
      const stranger = (
        await createPerson(owner, {
          number: '990',
          firstName: 'Kai',
          lastName: 'Elsewhere',
          homeSiteId: otherSite,
        })
      ).id;
      const friday = await firstOn(addDays(week, 5));
      await expect(
        assignPerson(supervisor, { shiftId: friday.id, personId: stranger }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        assignPeopleToTemplate(supervisor, {
          siteId: site,
          weekStart: week,
          templateId: first,
          personIds: [stranger],
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('does not let a scheduled person be removed', async () => {
      await expect(removePerson(owner, crew[0]!)).rejects.toMatchObject({ code: 'CONFLICT' });
    });

    it('edits a shift with its version and refuses a stale one or a headcount below the people on it', async () => {
      const friday = await firstOn(addDays(week, 5));
      const after = await updateShift(supervisor, friday.id, friday.version, { headcount: 26 });
      expect(after.version).toBe(friday.version + 1);
      await expect(
        updateShift(supervisor, friday.id, friday.version, { headcount: 27 }),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      await expect(updateShift(supervisor, friday.id, after.version, { headcount: 3 })).rejects.toMatchObject(
        { code: 'VALIDATION' },
      );
      await expect(
        updateShift(otherSupervisor, friday.id, after.version, { headcount: 30 }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });
  });

  describe('sight rules on the schedule (SPEC 3.2)', () => {
    it('hides a draft week from a lead and a viewer', async () => {
      const asViewer = await getScheduleWeek(viewer, { siteId: site, week });
      const asLead = await getScheduleWeek(lead, { siteId: site, week });
      for (const view of [asViewer, asLead]) {
        expect(view.visible).toBe(false);
        expect(view.shifts).toEqual([]);
        expect(view.people).toEqual([]);
        expect(view.canEdit).toBe(false);
      }
    });
  });

  describe('publish (notices once per publish)', () => {
    it('counts what changes, publishes, and tells each person once', async () => {
      await assignPeopleToTemplate(supervisor, {
        siteId: site,
        weekStart: week,
        templateId: first,
        personIds: [workerPerson],
        dates: [addDays(week, 1)],
      });
      const before = await publishPreview(supervisor, { siteId: site, weekStart: week });
      expect(before).toMatchObject({ firstPublish: true, people: 41, toTell: 41, upToDate: false });
      const result = await publishWeek(supervisor, { siteId: site, weekStart: week });
      expect(result).toMatchObject({ publishCount: 1, unchanged: false, told: 41, notices: 1, emails: 1 });
      const again = await publishWeek(supervisor, { siteId: site, weekStart: week });
      expect(again).toMatchObject({ publishCount: 1, unchanged: true, told: 0, notices: 0, emails: 0 });
      const notices = await listMyNotices(worker);
      expect(notices.items).toHaveLength(1);
      expect(notices.items[0]!.title).toMatch(/^Your schedule for the week of .+ is out$/);
      expect(notices.unread).toBe(1);
      const outbox = await org.query<{ status: string; idempotency_key: string }>(
        'select status, idempotency_key from crew.outbox_email where org_id = $1',
        [org.orgId],
      );
      expect(outbox).toHaveLength(1);
      expect(outbox[0]!.status).toBe('pending');
    });

    it('publishes once when two supervisors press Publish at the same moment', async () => {
      const raceWeek = addDays(week, 28);
      await addShiftsFromTemplates(supervisor, { siteId: site, weekStart: raceWeek, templateIds: [first] });
      await assignPeopleToTemplate(supervisor, {
        siteId: site,
        weekStart: raceWeek,
        templateId: first,
        personIds: [coworkerPerson],
        dates: [addDays(raceWeek, 1)],
      });
      const both = await Promise.all([
        publishWeek(supervisor, { siteId: site, weekStart: raceWeek }),
        publishWeek(owner, { siteId: site, weekStart: raceWeek }),
      ]);
      expect(both.map((result) => result.notices).sort()).toEqual([0, 1]);
      expect((await listMyNotices(coworker)).items).toHaveLength(1);
      await org.query(
        "delete from core.notification_items where app = 'crew' and org_id = $1 and user_id = $2",
        [org.orgId, coworker.userId],
      );
    });

    it('keeps email in the local outbox when no mail key is set, and never sends it twice', async () => {
      const kept = await deliverScheduleEmail(owner.orgId, {
        env: { NODE_ENV: 'test' } as NodeJS.ProcessEnv,
      });
      expect(kept).toMatchObject({ provider: 'outbox', sent: 0, kept: 1 });
      const again = await deliverScheduleEmail(owner.orgId, {
        env: { NODE_ENV: 'test' } as NodeJS.ProcessEnv,
      });
      expect(again.kept).toBe(0);
      const [row] = await org.query<{ status: string }>(
        'select status from crew.outbox_email where org_id = $1',
        [org.orgId],
      );
      expect(row!.status).toBe('skipped');
    });

    it('shows the published week to a viewer, and to a lead only their crew and open slots', async () => {
      const asViewer = await getScheduleWeek(viewer, { siteId: site, week });
      expect(asViewer.visible).toBe(true);
      expect(asViewer.detailsHidden).toBe(true);
      expect(
        asViewer.shifts
          .flatMap((shift) => shift.assignments)
          .every((chip) => chip.warnings === null && chip.overrideReason === null),
      ).toBe(true);
      const asLead = await getScheduleWeek(lead, { siteId: site, week });
      const seen = new Set(asLead.shifts.flatMap((shift) => shift.assignments.map((chip) => chip.personId)));
      expect([...seen]).toEqual([workerPerson]);
      expect(asLead.people.map((person) => person.id)).toEqual([workerPerson]);
      expect(asLead.shifts.every((shift) => shift.assignments.length > 0 || shift.openSlots > 0)).toBe(true);
    });

    it('marks the week changed after an edit, and Send changes tells only who changed', async () => {
      const monday = await firstOn(addDays(week, 1));
      const chip = monday.assignments.find((entry) => entry.personId === crew[3])!;
      await unassignPerson(supervisor, chip.id);
      const grid = await getScheduleWeek(supervisor, { siteId: site, week });
      expect(grid.state.changedSincePublish).toBe(true);
      const preview = await publishPreview(supervisor, { siteId: site, weekStart: week });
      expect(preview.toTell).toBe(1);
      const sent = await publishWeek(supervisor, {
        siteId: site,
        weekStart: week,
        version: grid.state.version,
      });
      expect(sent).toMatchObject({ publishCount: 2, told: 1, notices: 0 });
      expect((await getScheduleWeek(supervisor, { siteId: site, week })).state.changedSincePublish).toBe(
        false,
      );
      expect((await listMyNotices(worker)).items).toHaveLength(1);
      await expect(
        publishWeek(supervisor, { siteId: site, weekStart: week, version: grid.state.version }),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
    });

    it('refuses clearing a week that was published', async () => {
      await expect(clearDraft(supervisor, { siteId: site, weekStart: week })).rejects.toMatchObject({
        code: 'CONFLICT',
      });
    });
  });

  describe('pickups, swaps and drops (SPEC 5.3)', () => {
    it('a linked person picks up an open slot and a supervisor approves it', async () => {
      const friday = await firstOn(addDays(week, 5));
      const before = await getMyWork(coworker);
      const offer = before.open.find((shift) => shift.id === friday.id);
      expect(offer?.openSlots).toBe(2);
      const { id } = await requestPickup(coworker, { shiftId: friday.id, note: 'I can do mornings' });
      await expect(requestPickup(coworker, { shiftId: friday.id })).rejects.toMatchObject({
        code: 'CONFLICT',
      });
      const waiting = await listShiftRequests(supervisor);
      expect(waiting.pending.map((request) => [request.id, request.kind, request.toName])).toEqual([
        [id, 'pickup', 'Cora Coworker'],
      ]);
      expect((await listShiftRequests(otherSupervisor)).pending).toEqual([]);
      await expect(
        decideShiftRequest(otherSupervisor, { requestId: id, approve: true }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(decideShiftRequest(lead, { requestId: id, approve: true })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(decideShiftRequest(viewer, { requestId: id, approve: true })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      expect(await decideShiftRequest(supervisor, { requestId: id, approve: true, note: 'Thanks' })).toEqual({
        status: 'approved',
      });
      const after = await firstOn(addDays(week, 5));
      expect(after.assignments.some((chip) => chip.personId === coworkerPerson)).toBe(true);
      expect(after.openSlots).toBe(1);
      const mine = await getMyWork(coworker);
      expect(mine.shifts.map((shift) => shift.id)).toContain(friday.id);
      expect(mine.notices[0]!.title).toBe('Your ask to pick up a shift was approved');
      // The approval was sent as it was made (published.db.test.ts), so nothing waits to be sent.
      expect((await getScheduleWeek(supervisor, { siteId: site, week })).state.changedSincePublish).toBe(
        false,
      );
      await expect(decideShiftRequest(supervisor, { requestId: id, approve: false })).rejects.toMatchObject({
        code: 'CONFLICT',
      });
    });

    it('refuses asking for someone else, a draft week, a full shift or another site', async () => {
      await expect(
        requestPickup(viewer, { shiftId: (await firstOn(addDays(week, 4))).id }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      const draftWeek = addDays(week, 7);
      await addShiftsFromTemplates(supervisor, { siteId: site, weekStart: draftWeek, templateIds: [first] });
      const draftShift = (await shiftsOf(supervisor, draftWeek))[0]!;
      await expect(requestPickup(coworker, { shiftId: draftShift.id })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      const full = await createShift(supervisor, {
        siteId: site,
        workDate: addDays(week, 6),
        startTime: '07:00',
        endTime: '11:00',
        unpaidBreakMinutes: 0,
        headcount: 1,
      });
      await assignPerson(supervisor, { shiftId: full.id, personId: crew[5]! });
      await publishWeek(supervisor, { siteId: site, weekStart: week });
      await expect(requestPickup(coworker, { shiftId: full.id })).rejects.toMatchObject({ code: 'CONFLICT' });
      await createTemplate(owner, {
        siteId: otherSite,
        code: 'K',
        name: 'K',
        startTime: '06:00',
        endTime: '14:30',
        weekdays: [2],
      });
      await addShiftsFromTemplates(owner, { siteId: otherSite, weekStart: week });
      await publishWeek(owner, { siteId: otherSite, weekStart: week });
      const elsewhere = (await shiftsOf(owner, week, otherSite))[0]!;
      await expect(requestPickup(coworker, { shiftId: elsewhere.id })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    });

    it('a drop is approved and the slot opens; the asker may cancel only their own', async () => {
      const monday = await firstOn(addDays(week, 1));
      const { id } = await requestDrop(worker, { shiftId: monday.id, note: 'Doctor' });
      await expect(cancelRequest(coworker, id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await decideShiftRequest(supervisor, { requestId: id, approve: true });
      expect(
        (await firstOn(addDays(week, 1))).assignments.some((chip) => chip.personId === workerPerson),
      ).toBe(false);
      const second = await requestDrop(coworker, { shiftId: (await firstOn(addDays(week, 5))).id });
      await cancelRequest(coworker, second.id);
      await expect(cancelRequest(coworker, second.id)).rejects.toMatchObject({ code: 'CONFLICT' });
    });

    it('a swap trades two people, and nobody decides their own request', async () => {
      const friday = await firstOn(addDays(week, 5));
      const thursday = (await shiftsOf(owner)).find(
        (shift) => shift.templateId === second && shift.workDate === addDays(week, 4),
      )!;
      const target = thursday.assignments.find((chip) => chip.personId === crew[30])!;
      const partner = await org.member('member', 'Swap Partner');
      await org.query('update crew.people set user_id = $2 where id = $1', [crew[30], partner.userId]);
      expect((await swapOptions(coworker, friday.id)).some((option) => option.personId === crew[2])).toBe(
        false,
      );
      const options = await swapOptions(coworker, friday.id);
      expect(options.some((option) => option.shiftId === thursday.id && option.personId === crew[30])).toBe(
        true,
      );
      await expect(swapOptions(worker, friday.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      const { id } = await requestSwap(coworker, {
        shiftId: friday.id,
        toShiftId: thursday.id,
        toPersonId: target.personId,
      });
      await answerSwap(partner, { requestId: id, agree: true });
      // The coworker gets a supervisor role: still may not approve their own swap.
      await setMemberRole(owner, { userId: coworker.userId, role: 'supervisor', siteIds: [site] });
      await expect(decideShiftRequest(coworker, { requestId: id, approve: true })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await setMemberRole(owner, { userId: coworker.userId, role: 'none' });
      await decideShiftRequest(supervisor, { requestId: id, approve: true });
      expect((await firstOn(addDays(week, 5))).assignments.some((chip) => chip.personId === crew[30])).toBe(
        true,
      );
      expect(
        (await shiftsOf(owner))
          .find((shift) => shift.id === thursday.id)!
          .assignments.some((chip) => chip.personId === coworkerPerson),
      ).toBe(true);
      expect(
        (await firstOn(addDays(week, 5))).assignments.some((chip) => chip.personId === coworkerPerson),
      ).toBe(false);
    });

    it('a decline leaves the schedule as it was', async () => {
      const friday = await firstOn(addDays(week, 5));
      const { id } = await requestPickup(worker, { shiftId: friday.id });
      await decideShiftRequest(supervisor, { requestId: id, approve: false, note: 'Full crew' });
      expect(
        (await firstOn(addDays(week, 5))).assignments.some((chip) => chip.personId === workerPerson),
      ).toBe(false);
      expect((await listMyNotices(worker)).items[0]!.title).toBe('Your ask to pick up a shift was declined');
    });
  });

  describe('copy last week and clear the draft', () => {
    it('copies shifts and people into an empty week at the same local times, then clears it', async () => {
      const next = addDays(week, 14);
      await clearDraft(supervisor, { siteId: site, weekStart: addDays(week, 7) });
      await expect(
        copyLastWeek(supervisor, { siteId: site, weekStart: addDays(week, 7) }),
      ).resolves.toBeTruthy();
      await expect(
        copyLastWeek(supervisor, { siteId: site, weekStart: addDays(week, 7) }),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      const source = await getScheduleWeek(supervisor, { siteId: site, week: addDays(week, 7) });
      const copied = await copyLastWeek(supervisor, { siteId: site, weekStart: next });
      expect(copied.shifts).toBe(source.shifts.filter((shift) => shift.status === 'active').length);
      const target = await getScheduleWeek(supervisor, { siteId: site, week: next });
      expect(target.state.status).toBe('draft');
      expect(target.shifts.map((shift) => shift.timeLabel)).toEqual(
        source.shifts.map((shift) => shift.timeLabel),
      );
      expect(target.shifts.reduce((sum, shift) => sum + shift.assignments.length, 0)).toBe(copied.people);
      expect(await clearDraft(supervisor, { siteId: site, weekStart: next })).toEqual({
        shifts: copied.shifts,
      });
      expect((await getScheduleWeek(supervisor, { siteId: site, week: next })).shifts).toEqual([]);
    });
  });

  describe('sample data (SPEC 10)', () => {
    const counts = async () =>
      (
        await org.query<{ t: string; n: number }>(
          `select t, n from (
             select 'people' t, count(*)::int n from crew.people where org_id = $1 union all
             select 'sites', count(*)::int from crew.sites where org_id = $1 union all
             select 'areas', count(*)::int from crew.areas where org_id = $1 union all
             select 'templates', count(*)::int from crew.shift_templates where org_id = $1 union all
             select 'weeks', count(*)::int from crew.schedule_weeks where org_id = $1 union all
             select 'shifts', count(*)::int from crew.shifts where org_id = $1 union all
             select 'assignments', count(*)::int from crew.shift_assignments where org_id = $1 union all
             select 'requests', count(*)::int from crew.shift_requests where org_id = $1 union all
             select 'notices', count(*)::int from core.notification_items where app = 'crew' and org_id = $1 union all
             select 'outbox', count(*)::int from crew.outbox_email where org_id = $1) x order by t`,
          [org.orgId],
        )
      ).map((row) => `${row.t}=${row.n}`);

    it('loads 1 site, 10 people and 2 weeks, and clear removes exactly those rows', async () => {
      const before = await counts();
      await expect(loadSampleData(supervisor)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      const loaded = await loadSampleData(owner);
      expect(loaded.people).toBe(10);
      expect(loaded.shifts).toBe(20);
      expect(await sampleStatus(owner)).toMatchObject({ loaded: true, people: 10 });
      await expect(loadSampleData(owner)).rejects.toMatchObject({ code: 'CONFLICT' });
      const thisWeek = await getScheduleWeek(owner, { siteId: loaded.siteId });
      expect(thisWeek.state.status).toBe('published');
      expect(thisWeek.shifts.some((shift) => shift.openSlots > 0)).toBe(true);
      const nextWeek = await getScheduleWeek(owner, {
        siteId: loaded.siteId,
        week: addDays(thisWeek.weekStart, 7),
      });
      expect(nextWeek.state.status).toBe('draft');
      const flagged = await org.query<{ n: number }>(
        'select count(*)::int n from crew.shifts where org_id = $1 and is_sample and site_id = $2',
        [org.orgId, loaded.siteId],
      );
      expect(flagged[0]!.n).toBe(20);
      const signal = await org.query<{ n: number }>(
        "select count(*)::int n from crew.schedule_weeks where org_id = $1 and status = 'published' and is_sample = false",
        [org.orgId],
      );
      expect(signal[0]!.n).toBe(3);
      expect(await clearSampleData(owner)).toEqual({ people: 10, shifts: 20 });
      expect(await counts()).toEqual(before);
      expect(await sampleStatus(owner)).toMatchObject({ loaded: false, people: 0 });
    });
  });
});
