/**
 * Owner decisions of 2026-12-01 against the local database: an edit to a published week reaches
 * leads, viewers and My work only with Send changes; a swap needs the coworker's yes before a
 * supervisor may approve it; a pickup is for the home site only. Runs with the database guard on.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { addDays } from '@/lib/dates';
import { weekStartOf } from '@/lib/time/zone';
import type { DomainContext } from './_shared';
import { getMyWork, swapOptions } from './my-work';
import { listMyNotices } from './notices';
import { createPerson, removePerson } from './people';
import { publishPreview, publishWeek } from './publish';
import { setMemberRole } from './roles';
import {
  addShiftsFromTemplates,
  assignPerson,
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
import { createSite } from './sites';
import { createTemplate } from './templates';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

describe.skipIf(!ready)('what people see and agree to', { timeout: 60_000 }, () => {
  let org: TestOrg;
  let owner: DomainContext;
  let viewer: DomainContext;
  let lead: DomainContext;
  let ann: DomainContext;
  let ben: DomainContext;
  let site: string;
  let otherSite: string;
  let template: string;
  let annId: string;
  let benId: string;
  let noLogin: string;
  let week: string;
  const day = (n: number) => addDays(week, n);

  const see = async (ctx: DomainContext) => (await getScheduleWeek(ctx, { siteId: site, week })).shifts;
  const shiftOn = async (n: number, ctx: DomainContext = owner) =>
    (await see(ctx)).find((shift) => shift.workDate === day(n) && shift.templateId === template)!;
  const send = () => publishWeek(owner, { siteId: site, weekStart: week, email: false });
  const names = (shift: { assignments: readonly { personId: string }[] } | undefined) =>
    (shift?.assignments ?? []).map((chip) => chip.personId).sort();
  const titles = async (ctx: DomainContext) => (await listMyNotices(ctx)).items.map((notice) => notice.title);

  beforeAll(async () => {
    org = await createTestOrg('crew-published');
    owner = await org.member('owner', 'Pub Owner');
    viewer = await org.member('member', 'Pub Viewer');
    lead = await org.member('member', 'Pub Lead');
    ann = await org.member('member', 'Ann');
    ben = await org.member('member', 'Ben');
    site = (await ensureSetup(owner.orgId, { timezone: 'America/New_York' })).defaultSite.id;
    otherSite = (
      await createSite(owner, { code: 'KS2', name: 'KS2', timezone: 'America/New_York', weekStart: 0 })
    ).id;
    await setMemberRole(owner, { userId: viewer.userId, role: 'viewer' });
    await setMemberRole(owner, { userId: lead.userId, role: 'lead' });
    const leadId = (
      await createPerson(owner, {
        number: '1',
        firstName: 'Lena',
        lastName: 'Lead',
        homeSiteId: site,
        userId: lead.userId,
      })
    ).id;
    annId = (
      await createPerson(owner, {
        number: '2',
        firstName: 'Ann',
        lastName: 'Able',
        homeSiteId: site,
        leadPersonId: leadId,
        userId: ann.userId,
      })
    ).id;
    benId = (
      await createPerson(owner, {
        number: '3',
        firstName: 'Ben',
        lastName: 'Best',
        homeSiteId: site,
        leadPersonId: leadId,
        userId: ben.userId,
      })
    ).id;
    noLogin = (
      await createPerson(owner, {
        number: '4',
        firstName: 'Nia',
        lastName: 'Nologin',
        homeSiteId: site,
        leadPersonId: leadId,
      })
    ).id;
    template = (
      await createTemplate(owner, {
        siteId: site,
        code: 'DAY',
        name: 'Day',
        startTime: '06:00',
        endTime: '14:30',
        weekdays: [1, 2, 3, 4, 5],
        defaultHeadcount: 3,
      })
    ).id;
    // Every day of it is in the future and inside the 3 week open shift window, whatever today is.
    week = weekStartOf(addDays(new Date().toISOString().slice(0, 10), 10), 0);
    await addShiftsFromTemplates(owner, { siteId: site, weekStart: week });
    await assignPerson(owner, { shiftId: (await shiftOn(1)).id, personId: annId });
    await assignPerson(owner, { shiftId: (await shiftOn(2)).id, personId: benId });
    await assignPerson(owner, { shiftId: (await shiftOn(3)).id, personId: noLogin });
    await send();
  }, 120_000);

  afterAll(async () => {
    await org?.destroy();
  });

  describe('edits wait for Send changes', () => {
    it('holds back a new time, a new person, a new shift, a removed shift and a bigger headcount', async () => {
      const monday = await shiftOn(1);
      await updateShift(owner, monday.id, monday.version, { startTime: '09:00', endTime: '17:30' });
      await assignPerson(owner, { shiftId: monday.id, personId: benId });
      const tuesday = await shiftOn(2);
      await unassignPerson(owner, tuesday.assignments[0]!.id);
      const friday = await shiftOn(5);
      await removeShift(owner, friday.id);
      const thursday = await shiftOn(4);
      await updateShift(owner, thursday.id, thursday.version, { headcount: 9 });
      const extra = await createShift(owner, {
        siteId: site,
        workDate: day(6),
        startTime: '07:00',
        endTime: '11:00',
        unpaidBreakMinutes: 0,
        headcount: 2,
      });

      expect((await shiftOn(1)).timeLabel).toBe('9:00 AM to 5:30 PM');
      for (const ctx of [viewer, lead]) {
        const shown = await getScheduleWeek(ctx, { siteId: site, week });
        const at = (n: number) => shown.shifts.find((shift) => shift.workDate === day(n));
        expect(at(1)!.timeLabel).toBe('6:00 AM to 2:30 PM');
        expect(names(at(1))).toEqual([annId]);
        expect(names(at(2))).toEqual([benId]);
        expect(at(4)!.openSlots).toBe(3);
        expect(shown.shifts.some((shift) => shift.id === friday.id)).toBe(true);
        expect(shown.shifts.some((shift) => shift.id === extra.id)).toBe(false);
        // Nor that anything is being changed.
        expect(shown.state.changedSincePublish).toBe(false);
      }
      expect((await getMyWork(ann)).shifts.map((shift) => [shift.workDate, shift.time])).toEqual([
        [day(1), '6:00 AM to 2:30 PM'],
      ]);
      const bens = await getMyWork(ben);
      expect(bens.shifts.map((shift) => shift.workDate)).toEqual([day(2)]);
      expect(bens.open.map((shift) => shift.id)).toContain(friday.id);
      expect(bens.open.map((shift) => shift.id)).not.toContain(extra.id);
      // Warnings on an open shift come from what Ben was sent: an unsent shift that overlaps it is not counted.
      const clash = await createShift(owner, {
        siteId: site,
        workDate: day(4),
        startTime: '08:00',
        endTime: '10:00',
        unpaidBreakMinutes: 0,
        headcount: 1,
      });
      await assignPerson(owner, { shiftId: clash.id, personId: benId });
      expect((await getMyWork(ben)).open.find((shift) => shift.workDate === day(4))!.warnings).toEqual([]);
      await removeShift(owner, clash.id);
      // The unsent shift is not there to ask about.
      await expect(requestPickup(ben, { shiftId: extra.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('does not let someone be removed while people still see them on the schedule', async () => {
      const wednesday = await shiftOn(3);
      await unassignPerson(owner, wednesday.assignments[0]!.id);
      await expect(removePerson(owner, noLogin)).rejects.toMatchObject({ code: 'CONFLICT' });
      await assignPerson(owner, { shiftId: wednesday.id, personId: noLogin });
    });

    it('keeps a request on a shift with unsent changes from being approved', async () => {
      const friday = (await getMyWork(ben)).open.find((shift) => shift.workDate === day(5))!;
      const pick = await requestPickup(ben, { shiftId: friday.id });
      const drop = await requestDrop(ann, { shiftId: (await shiftOn(1)).id });
      expect(
        (await listShiftRequests(owner)).pending.find((request) => request.id === pick.id),
      ).toMatchObject({ unsent: true });
      await expect(decideShiftRequest(owner, { requestId: pick.id, approve: true })).rejects.toMatchObject({
        code: 'CONFLICT',
      });
      expect((await getMyWork(ann)).requests[0]!.shift.time).toBe('6:00 AM to 2:30 PM');
      await cancelRequest(ann, drop.id);
    });

    it('shows everything after Send changes and closes requests on shifts that are gone', async () => {
      expect(await publishPreview(owner, { siteId: site, weekStart: week })).toMatchObject({
        toTell: 2,
        upToDate: false,
      });
      expect(await send()).toMatchObject({ unchanged: false, told: 2 });
      for (const ctx of [viewer, lead]) {
        const shown = await see(ctx);
        expect(shown.find((shift) => shift.workDate === day(1))!.timeLabel).toBe('9:00 AM to 5:30 PM');
        expect(shown.some((shift) => shift.workDate === day(5))).toBe(false);
        expect(shown.find((shift) => shift.workDate === day(4))!.openSlots).toBe(9);
      }
      const bens = await getMyWork(ben);
      expect(bens.shifts.map((shift) => shift.workDate)).toEqual([day(1)]);
      expect(bens.requests.find((request) => request.kind === 'pickup')).toMatchObject({
        status: 'cancelled',
      });
    });

    it('sends a headcount change that touches nobody, and then has nothing left to send', async () => {
      const thursday = await shiftOn(4);
      await updateShift(owner, thursday.id, thursday.version, { headcount: 4 });
      expect((await publishPreview(owner, { siteId: site, weekStart: week })).upToDate).toBe(false);
      expect(await send()).toMatchObject({ unchanged: false, told: 0, notices: 0 });
      expect((await shiftOn(4, viewer)).openSlots).toBe(4);
      expect(await send()).toMatchObject({ unchanged: true });
    });

    it('an approved request is sent by the approval itself, and nobody is told twice', async () => {
      const thursday = await shiftOn(4);
      const { id } = await requestPickup(ben, { shiftId: thursday.id });
      const { version } = (await getScheduleWeek(owner, { siteId: site, week })).state;
      await decideShiftRequest(owner, { requestId: id, approve: true });
      // A publish dialog that was open before the approval is stale.
      expect((await getScheduleWeek(owner, { siteId: site, week })).state.version).toBe(version + 1);
      expect((await getMyWork(ben)).shifts.map((shift) => shift.workDate)).toEqual([day(1), day(4)]);
      expect(names(await shiftOn(4, viewer))).toEqual([benId]);
      expect((await getScheduleWeek(owner, { siteId: site, week })).state.changedSincePublish).toBe(false);
      expect(await send()).toMatchObject({ unchanged: true, told: 0 });
      const drop = await requestDrop(ben, { shiftId: thursday.id });
      await decideShiftRequest(owner, { requestId: drop.id, approve: true });
      expect((await getMyWork(ben)).shifts.map((shift) => shift.workDate)).toEqual([day(1)]);
      expect(await send()).toMatchObject({ unchanged: true });
    });
  });

  describe('a swap needs the coworker', () => {
    const askSwap = async (ctx: DomainContext, from: number, to: number, toPersonId: string) =>
      requestSwap(ctx, { shiftId: (await shiftOn(from)).id, toShiftId: (await shiftOn(to)).id, toPersonId });

    beforeAll(async () => {
      const monday = await shiftOn(1);
      await unassignPerson(owner, monday.assignments.find((chip) => chip.personId === benId)!.id);
      await assignPerson(owner, { shiftId: (await shiftOn(2)).id, personId: benId });
      await send();
    });

    it('cannot be approved before they say yes; a no ends it and tells the asker', async () => {
      const { id } = await askSwap(ann, 1, 2, benId);
      expect((await titles(ben))[0]).toBe('Ann Able asks to swap shifts with you');
      expect((await listShiftRequests(owner)).pending.find((request) => request.id === id)).toMatchObject({
        peerAnswer: 'waiting',
      });
      expect((await getScheduleWeek(owner, { siteId: site, week })).pendingRequests).toBe(0);
      await expect(decideShiftRequest(owner, { requestId: id, approve: true })).rejects.toMatchObject({
        code: 'CONFLICT',
      });
      expect((await getMyWork(ben)).asks.map((request) => request.id)).toEqual([id]);
      for (const other of [ann, viewer])
        await expect(answerSwap(other, { requestId: id, agree: true })).rejects.toMatchObject({
          code: expect.stringMatching(/NOT_FOUND|FORBIDDEN/),
        });
      expect(await answerSwap(ben, { requestId: id, agree: false })).toEqual({ status: 'declined' });
      expect((await titles(ann))[0]).toBe('Ben Best said no to your swap');
      await expect(answerSwap(ben, { requestId: id, agree: true })).rejects.toMatchObject({
        code: 'CONFLICT',
      });
      expect((await getMyWork(ben)).asks).toEqual([]);
    });

    it('a yes lets the supervisor approve, and both people are told', async () => {
      const { id } = await askSwap(ann, 1, 2, benId);
      expect(await answerSwap(ben, { requestId: id, agree: true })).toEqual({ status: 'pending' });
      expect((await getScheduleWeek(owner, { siteId: site, week })).pendingRequests).toBe(1);
      // Pressing twice is safe and tells nobody twice.
      const before = (await titles(ann)).length;
      expect(await answerSwap(ben, { requestId: id, agree: true })).toEqual({ status: 'pending' });
      expect(await titles(ann)).toHaveLength(before);
      await decideShiftRequest(owner, { requestId: id, approve: true });
      expect((await getMyWork(ann)).shifts.map((shift) => shift.workDate)).toEqual([day(2)]);
      expect((await getMyWork(ben)).shifts.map((shift) => shift.workDate)).toEqual([day(1)]);
      expect((await titles(ann))[0]).toBe('Your ask to swap a shift was approved');
      expect((await titles(ben))[0]).toBe('A swap you agreed to was approved');
      expect(await send()).toMatchObject({ unchanged: true });
    });

    it('a yes can be taken back until a supervisor decides', async () => {
      const { id } = await askSwap(ann, 2, 1, benId);
      await answerSwap(ben, { requestId: id, agree: true });
      expect(await answerSwap(ben, { requestId: id, agree: false })).toEqual({ status: 'declined' });
      await expect(decideShiftRequest(owner, { requestId: id, approve: true })).rejects.toMatchObject({
        code: 'CONFLICT',
      });
    });

    it('the coworker may not approve it as a supervisor', async () => {
      const { id } = await askSwap(ann, 2, 1, benId);
      await answerSwap(ben, { requestId: id, agree: true });
      await setMemberRole(owner, { userId: ben.userId, role: 'supervisor', siteIds: [site] });
      await expect(decideShiftRequest(ben, { requestId: id, approve: true })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await setMemberRole(owner, { userId: ben.userId, role: 'none' });
      await cancelRequest(ann, id);
    });

    it('asks again when a send changes one of the shifts they agreed to', async () => {
      const { id } = await askSwap(ann, 2, 1, benId);
      await answerSwap(ben, { requestId: id, agree: true });
      const tuesday = await shiftOn(2);
      await updateShift(owner, tuesday.id, tuesday.version, { startTime: '20:00', endTime: '23:30' });
      await expect(decideShiftRequest(owner, { requestId: id, approve: true })).rejects.toMatchObject({
        code: 'CONFLICT',
      });
      await send();
      expect((await listShiftRequests(owner)).pending.find((request) => request.id === id)).toMatchObject({
        peerAnswer: 'waiting',
        unsent: false,
      });
      expect(
        (await listMyNotices(ben)).items.some(
          (notice) =>
            notice.title === 'Ann Able asks to swap shifts with you' && notice.body.includes('8:00 PM'),
        ),
      ).toBe(true);
      await expect(decideShiftRequest(owner, { requestId: id, approve: true })).rejects.toMatchObject({
        code: 'CONFLICT',
      });
      await cancelRequest(ann, id);
    });

    it('offers only coworkers who can answer', async () => {
      const options = await swapOptions(ann, (await shiftOn(2)).id);
      expect(options.map((option) => option.personId)).toEqual([benId]);
      await expect(askSwap(ann, 2, 3, noLogin)).rejects.toMatchObject({ code: 'CONFLICT' });
    });

    it('is kept by the database too: an approved swap must have an answer', async () => {
      const { id } = await askSwap(ann, 2, 1, benId);
      await expect(
        org.query("update crew.shift_requests set status = 'approved', decided_at = now() where id = $1", [
          id,
        ]),
      ).rejects.toMatchObject({ code: '23514' });
      await cancelRequest(ann, id);
    });
  });

  describe('requests beside unsent changes to who is on a shift (review, 2026-12-01)', () => {
    let tight: string;

    beforeAll(async () => {
      tight = (
        await createShift(owner, {
          siteId: site,
          workDate: day(6),
          startTime: '12:00',
          endTime: '16:00',
          unpaidBreakMinutes: 0,
          headcount: 2,
        })
      ).id;
      await assignPerson(owner, { shiftId: tight, personId: noLogin });
      await send();
    });

    it('never puts more people on the sent shift than it has slots', async () => {
      const one = await requestPickup(ann, { shiftId: tight });
      const two = await requestPickup(ben, { shiftId: tight });
      const chip = (await see(owner)).find((shift) => shift.id === tight)!.assignments[0]!;
      await unassignPerson(owner, chip.id);
      await decideShiftRequest(owner, { requestId: one.id, approve: true });
      await expect(decideShiftRequest(owner, { requestId: two.id, approve: true })).rejects.toMatchObject({
        code: 'CONFLICT',
        message: expect.stringContaining('not sent'),
      });
      expect((await see(viewer)).find((shift) => shift.id === tight)!.assignments).toHaveLength(2);
      await send();
      await decideShiftRequest(owner, { requestId: two.id, approve: true });
      expect(names((await see(viewer)).find((shift) => shift.id === tight))).toEqual([annId, benId].sort());
    });

    it('refuses a swap in plain words when an unsent change already put one of them on the other shift', async () => {
      const monday = await shiftOn(1);
      const { id } = await requestSwap(ann, {
        shiftId: (await shiftOn(2)).id,
        toShiftId: monday.id,
        toPersonId: benId,
      });
      await answerSwap(ben, { requestId: id, agree: true });
      await assignPerson(owner, { shiftId: monday.id, personId: annId });
      await expect(decideShiftRequest(owner, { requestId: id, approve: true })).rejects.toMatchObject({
        code: 'CONFLICT',
        message: expect.stringContaining('not sent'),
      });
      await unassignPerson(owner, (await shiftOn(1)).assignments.find((chip) => chip.personId === annId)!.id);
      await cancelRequest(ann, id);
    });

    it('says why a drop cannot be approved when its shift was removed and not sent', async () => {
      const { id } = await requestDrop(ann, { shiftId: tight });
      await removeShift(owner, tight);
      await expect(decideShiftRequest(owner, { requestId: id, approve: true })).rejects.toMatchObject({
        code: 'CONFLICT',
        message: expect.stringContaining('not sent'),
      });
    });
  });

  it('a notice lists the earliest shift first, in whatever order people were put on', async () => {
    const later = addDays(week, 7);
    await addShiftsFromTemplates(owner, { siteId: site, weekStart: later, templateIds: [template] });
    const shifts = (await getScheduleWeek(owner, { siteId: site, week: later })).shifts;
    for (const shift of [...shifts].reverse())
      await assignPerson(owner, { shiftId: shift.id, personId: annId });
    await publishWeek(owner, { siteId: site, weekStart: later, email: false });
    const { params } = (
      await org.query<{ params: { shifts: { date: string }[] } }>(
        "select params from core.notification_items where app = 'crew' and org_id = $1 and user_id = $2 order by created_at desc limit 1",
        [org.orgId, ann.userId],
      )
    )[0]!;
    expect(params.shifts.map((shift) => shift.date)).toEqual([1, 2, 3, 4, 5].map((n) => addDays(later, n)));
  });

  it('a pickup away from the home site is refused and not offered', async () => {
    const away = (
      await createTemplate(owner, {
        siteId: otherSite,
        code: 'AWAY',
        name: 'Away',
        startTime: '06:00',
        endTime: '14:30',
        weekdays: [3],
      })
    ).id;
    await addShiftsFromTemplates(owner, { siteId: otherSite, weekStart: week, templateIds: [away] });
    await publishWeek(owner, { siteId: otherSite, weekStart: week, email: false });
    const shift = (await getScheduleWeek(owner, { siteId: otherSite, week })).shifts[0]!;
    expect((await getMyWork(ann)).open.map((open) => open.id)).not.toContain(shift.id);
    await expect(requestPickup(ann, { shiftId: shift.id })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
