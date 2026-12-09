/**
 * Site scope, undo rights and races found by the independent review of Phases 0 to 2. Each test
 * failed before its fix. Runs with the database guard on. No mail leaves: `fetch` is stubbed.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { mapHeaders } from '@/lib/csv/headers';
import { parseCsv } from '@/lib/csv/parse';
import { PEOPLE_COLUMNS } from '@/lib/csv/people';
import { toCsv } from '@/lib/csv/write';
import { addDays } from '@/lib/dates';
import { weekStartOf } from '@/lib/time/zone';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import {
  archiveAgency,
  createAgency,
  createAgencyLink,
  getAgency,
  listAgencies,
  rejectSubmissions,
  revokeAgencyLink,
  updateAgency,
} from './agencies';
import { submitAgencyRows } from './agency-public';
import {
  addImportRows,
  checkImport,
  commitImport,
  createImportBatch,
  getImportBatch,
  importErrorReport,
  listImportBatches,
  undoImport,
} from './imports';
import { deliverScheduleEmail } from './notices';
import {
  createPerson,
  getPerson,
  personFormOptions,
  setPersonPrivate,
  setWage,
  updatePerson,
} from './people';
import { publishWeek } from './publish';
import { setMemberRole } from './roles';
import { addShiftsFromTemplates, assignPerson, getScheduleWeek, removeShift, updateShift } from './schedule';
import { ensureSetup } from './settings';
import { answerSwap, decideShiftRequest, requestPickup, requestSwap } from './shift-requests';
import { createSite } from './sites';
import { createTemplate } from './templates';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

describe.skipIf(!ready)('review fixes: scope, undo and races', { timeout: 30_000 }, () => {
  let org: TestOrg;
  let owner: DomainContext;
  let payroll: DomainContext;
  let boss: DomainContext;
  let mainSup: DomainContext;
  let otherSup: DomainContext;
  let lead: DomainContext;
  let mainSite: string;
  let otherSite: string;
  let leadPerson: string;

  const header = ['employee_number', 'first_name', 'last_name', 'site_code'];
  async function load(ctx: DomainContext, columns: string[], rows: string[][]) {
    const parsed = parseCsv(toCsv(columns, rows));
    const { id } = await createImportBatch(ctx, {
      stream: 'people',
      fileName: 'p.csv',
      fileSize: 1,
      headers: parsed.headers,
      columns: mapHeaders(parsed.headers, PEOPLE_COLUMNS).columns,
      options: { mode: 'skip' },
    });
    await addImportRows(
      ctx,
      id,
      parsed.rows.map((cells, index) => ({ rowNumber: parsed.rowNumbers[index]!, cells })),
    );
    await checkImport(ctx, id);
    return id;
  }
  async function bringIn(ctx: DomainContext, columns: string[], rows: string[][]) {
    const id = await load(ctx, columns, rows);
    await commitImport(ctx, id);
    return id;
  }
  const personBy = async (number: string) =>
    (
      await org.query<{ id: string; deleted_at: Date | null; first_name: string }>(
        'select id, deleted_at, first_name from crew.people where org_id = $1 and number = $2 order by created_at desc limit 1',
        [org.orgId, number],
      )
    )[0]!;

  beforeAll(async () => {
    org = await createTestOrg('crew-review');
    owner = await org.member('owner', 'Review Owner');
    payroll = await org.member('member', 'Review Payroll');
    boss = await org.member('member', 'Review Every Site');
    mainSup = await org.member('member', 'Review Main');
    otherSup = await org.member('member', 'Review Other');
    lead = await org.member('member', 'Review Lead');
    mainSite = (await ensureSetup(owner.orgId, { timezone: 'America/New_York' })).defaultSite.id;
    otherSite = (
      await createSite(owner, { code: 'KS2', name: 'KS2', timezone: 'America/New_York', weekStart: 0 })
    ).id;
    await setMemberRole(owner, { userId: payroll.userId, role: 'payroll' });
    await setMemberRole(owner, { userId: boss.userId, role: 'supervisor' });
    await setMemberRole(owner, { userId: mainSup.userId, role: 'supervisor', siteIds: [mainSite] });
    await setMemberRole(owner, { userId: otherSup.userId, role: 'supervisor', siteIds: [otherSite] });
    await setMemberRole(owner, { userId: lead.userId, role: 'lead' });
    leadPerson = (
      await createPerson(owner, {
        number: 'L1',
        firstName: 'Lena',
        lastName: 'Lead',
        homeSiteId: mainSite,
        userId: lead.userId,
      })
    ).id;
    await createPerson(owner, {
      number: 'C1',
      firstName: 'Cory',
      lastName: 'Crew',
      homeSiteId: mainSite,
      leadPersonId: leadPerson,
    });
    await createPerson(owner, {
      number: 'K1',
      firstName: 'Kiara',
      lastName: 'Hidden',
      homeSiteId: otherSite,
    });
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    await org?.destroy();
  });

  describe('M2 undo of an import', () => {
    it('refuses the whole undo when it would put pay back and the role may not manage pay', async () => {
      await createPerson(
        owner,
        { number: 'P1', firstName: 'Pay', lastName: 'One', homeSiteId: mainSite },
        { pay: { wageCents: 1500 } },
      );
      const id = await bringIn(
        payroll,
        [...header, 'wage_per_hour'],
        [
          ['P1', 'Pay', 'One', '', '21.00'],
          ['P2', 'New', 'Two', 'MAIN', ''],
        ],
      );
      await expect(undoImport(boss, id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      const p1 = await personBy('P1');
      expect((await getPerson(payroll, p1.id)).person.wageCents).toBe(2100);
      expect((await personBy('P2')).deleted_at).toBeNull();
      expect(await undoImport(payroll, id)).toEqual({ removed: 1, restored: 1 });
      expect((await getPerson(payroll, p1.id)).person.wageCents).toBe(1500);
    });

    it('leaves pay and private rows alone when the import did not touch them, and takes away ones it made', async () => {
      const made = await createPerson(owner, {
        number: 'P5',
        firstName: 'Five',
        lastName: 'Keep',
        homeSiteId: mainSite,
      });
      const id = await bringIn(payroll, [...header, 'emergency_name'], [['P5', 'Fivo', 'Keep', '', 'Aunt']]);
      await undoImport(boss, id);
      const after = (await getPerson(payroll, made.id)).person;
      expect(after).toMatchObject({ firstName: 'Five', emergencyName: null });
    });

    it('a supervisor with sites cannot open, list or undo an import they did not make', async () => {
      const id = await bringIn(owner, header, [['K7', 'Kay', 'Seven', 'KS2']]);
      await expect(undoImport(mainSup, id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(getImportBatch(mainSup, id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(importErrorReport(mainSup, id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect((await listImportBatches(mainSup)).map((batch) => batch.id)).not.toContain(id);
      expect((await listImportBatches(boss)).map((batch) => batch.id)).toContain(id);
      const open = await load(owner, header, [['K8', 'Kay', 'Eight', 'KS2']]);
      await expect(checkImport(mainSup, open)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(commitImport(mainSup, open)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('refuses when a person left the sites of the person who undoes', async () => {
      const id = await bringIn(mainSup, header, [['M1', 'Mia', 'Moves', 'MAIN']]);
      const person = await personBy('M1');
      await updatePerson(owner, person.id, 1, { firstName: 'Mia', lastName: 'Moves', homeSiteId: otherSite });
      await expect(undoImport(mainSup, id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect((await personBy('M1')).deleted_at).toBeNull();
    });

    it('refuses when a row changed since, in the person, the private details or the wages', async () => {
      const first = await bringIn(mainSup, header, [['E1', 'Ed', 'Edited', 'MAIN']]);
      const e1 = await personBy('E1');
      await updatePerson(mainSup, e1.id, 1, { firstName: 'Edward', lastName: 'Edited' });
      await expect(undoImport(mainSup, first)).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(await personBy('E1')).toMatchObject({ deleted_at: null, first_name: 'Edward' });

      const second = await bringIn(mainSup, header, [['E2', 'Eva', 'Edited', 'MAIN']]);
      await setPersonPrivate(mainSup, (await personBy('E2')).id, { emergencyName: 'Mum' });
      await expect(undoImport(mainSup, second)).rejects.toMatchObject({ code: 'CONFLICT' });

      const third = await bringIn(mainSup, header, [['E3', 'Eli', 'Edited', 'MAIN']]);
      await setWage(payroll, (await personBy('E3')).id, { effectiveFrom: '2026-12-01', wageCents: 2000 });
      await expect(undoImport(mainSup, third)).rejects.toMatchObject({ code: 'CONFLICT' });
      expect((await personBy('E3')).deleted_at).toBeNull();
    });

    it('refuses when a made person is on the schedule or leads someone', async () => {
      const id = await bringIn(mainSup, header, [['S1', 'Sam', 'Scheduled', 'MAIN']]);
      const s1 = await personBy('S1');
      const template = await createTemplate(owner, {
        siteId: mainSite,
        code: 'UNDO',
        name: 'Undo',
        startTime: '06:00',
        endTime: '14:30',
        weekdays: [2],
      });
      await addShiftsFromTemplates(owner, {
        siteId: mainSite,
        weekStart: '2027-02-07',
        templateIds: [template.id],
      });
      const [shift] = (await getScheduleWeek(owner, { siteId: mainSite, week: '2027-02-07' })).shifts;
      await assignPerson(mainSup, { shiftId: shift!.id, personId: s1.id });
      await expect(undoImport(mainSup, id)).rejects.toMatchObject({ code: 'CONFLICT' });
      expect((await personBy('S1')).deleted_at).toBeNull();

      const leads = await bringIn(mainSup, header, [['S2', 'Sia', 'Leads', 'MAIN']]);
      const s2 = await personBy('S2');
      const follower = await createPerson(owner, {
        number: 'S3',
        firstName: 'Fay',
        lastName: 'Follows',
        homeSiteId: mainSite,
        leadPersonId: s2.id,
      });
      await expect(undoImport(mainSup, leads)).rejects.toMatchObject({ code: 'CONFLICT' });
      expect((await getPerson(owner, follower.id)).person.leadPersonId).toBe(s2.id);
    });

    it('still undoes a file whose own people lead each other', async () => {
      const id = await bringIn(
        mainSup,
        [...header, 'lead_employee_number'],
        [
          ['F1', 'Fin', 'Follower', 'MAIN', 'F2'],
          ['F2', 'Flo', 'Leader', 'MAIN', ''],
        ],
      );
      expect(await undoImport(mainSup, id)).toEqual({ removed: 2, restored: 0 });
    });
  });

  describe('M1 and M4: no names from outside the scope', () => {
    it('the lead picker holds only people the reader may see', async () => {
      expect((await personFormOptions(mainSup)).leads.map((option) => option.label).join()).not.toMatch(
        /Hidden/,
      );
      expect((await personFormOptions(lead)).leads.map((option) => option.label).join()).toMatch(/Cory Crew/);
      expect((await personFormOptions(lead)).leads).toHaveLength(1);
      expect((await personFormOptions(owner)).leads.map((option) => option.label).join()).toMatch(
        /Kiara Hidden/,
      );
    });

    it('check messages and the error file name nobody from another site', async () => {
      const id = await load(
        mainSup,
        [...header, 'lead_employee_number'],
        [
          ['', 'Kiara', 'Hidden', 'MAIN', ''],
          ['K1', 'Typed', 'Name', '', ''],
          ['Z1', 'Zed', 'One', 'MAIN', 'K1'],
          ['Z2', 'Zed', 'Two', 'MAIN', 'NOBODY'],
        ],
      );
      const { rows } = await getImportBatch(mainSup, id);
      const text = rows.flatMap((row) => row.messages.map((issue) => issue.message)).join(' ');
      expect(rows[0]!.action).toBe('lookalike');
      expect(text).not.toMatch(/K1\)/);
      expect(text).not.toMatch(/Kiara/);
      expect(rows.map((row) => row.personId)).toEqual([null, null, null, null]);
      // A lead at another site and a lead that does not exist read the same.
      expect(rows[2]!.messages[0]!.message.replace('K1', 'X')).toBe(
        rows[3]!.messages[0]!.message.replace('NOBODY', 'X'),
      );
      expect((await importErrorReport(mainSup, id)).csv).not.toMatch(/Looks the same as Kiara|\(K1\)/);
      const asOwner = await load(owner, header, [['', 'Kiara', 'Hidden', 'MAIN']]);
      expect(
        (await getImportBatch(owner, asOwner)).rows[0]!.messages.map((issue) => issue.message).join(),
      ).toMatch(/Kiara Hidden \(K1\)/);
    });
  });

  describe('M3 agencies', () => {
    it('keeps a supervisor with sites to the links and submissions of those sites, and off the shared vendor row', async () => {
      const agency = await createAgency(owner, { name: 'Scope Staffing', email: 'jobs@scope.example' });
      await createPerson(owner, {
        number: 'T-9001',
        firstName: 'Tia',
        lastName: 'Temp',
        kind: 'temp',
        homeSiteId: otherSite,
        agencyVendorId: agency.id,
      });
      const link = await createAgencyLink(otherSup, agency.id, { siteId: otherSite });
      await submitAgencyRows(link.token, [{ firstName: 'Sub', lastName: 'Mission' }], '10.0.0.9');
      const theirs = await getAgency(otherSup, agency.id);
      expect(theirs.submissions).toHaveLength(1);
      const mine = await getAgency(mainSup, agency.id);
      expect(mine.links).toEqual([]);
      expect(mine.submissions).toEqual([]);
      expect(mine.agency).toMatchObject({
        activePeople: 0,
        pendingSubmissions: 0,
        canArchive: false,
        canEdit: false,
      });
      expect((await listAgencies(mainSup)).find((row) => row.id === agency.id)).toMatchObject({
        activePeople: 0,
        pendingSubmissions: 0,
      });
      expect((await listAgencies(owner)).find((row) => row.id === agency.id)).toMatchObject({
        activePeople: 1,
        pendingSubmissions: 1,
      });
      await expect(rejectSubmissions(mainSup, [theirs.submissions[0]!.id])).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await expect(revokeAgencyLink(mainSup, link.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(updateAgency(mainSup, agency.id, { name: 'Renamed' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(archiveAgency(mainSup, agency.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await createAgency(mainSup, { name: 'scope staffing', phone: '555-0100', notes: 'mine' });
      expect((await getAgency(owner, agency.id)).agency).toMatchObject({
        name: 'Scope Staffing',
        phone: null,
        notes: null,
      });
      await rejectSubmissions(otherSup, [theirs.submissions[0]!.id]);
      await revokeAgencyLink(otherSup, link.id);
      await updateAgency(boss, agency.id, { name: 'Scope Staffing', phone: '555-0101' });
    });
  });

  it('L3 two owners demoting each other at once leave one owner', async () => {
    const pair = await createTestOrg('crew-owners');
    try {
      const a = await pair.member('owner', 'Owner A');
      const b = await pair.member('owner', 'Owner B');
      await ensureSetup(a.orgId);
      const done = await Promise.allSettled([
        setMemberRole(a, { userId: b.userId, role: 'admin' }),
        setMemberRole(b, { userId: a.userId, role: 'admin' }),
      ]);
      expect(done.filter((entry) => entry.status === 'fulfilled')).toHaveLength(1);
    } finally {
      await pair.destroy();
    }
  });

  describe('L4 shift requests', () => {
    let worker: DomainContext;
    let workerPerson: string;
    let mate: DomainContext;
    let matePerson: string;
    let template: string;
    const weekA = weekStartOf(addDays(new Date().toISOString().slice(0, 10), 8), 0);
    const weekB = addDays(weekA, 7);

    beforeAll(async () => {
      worker = await org.member('member', 'Review Worker');
      mate = await org.member('member', 'Review Mate');
      workerPerson = (
        await createPerson(owner, {
          number: 'W1',
          firstName: 'Wes',
          lastName: 'Worker',
          homeSiteId: mainSite,
          userId: worker.userId,
          email: 'wes@crew-test.example',
        })
      ).id;
      matePerson = (
        await createPerson(owner, {
          number: 'W2',
          firstName: 'Max',
          lastName: 'Mate',
          homeSiteId: mainSite,
          userId: mate.userId,
          email: 'max@crew-test.example',
        })
      ).id;
      template = (
        await createTemplate(owner, {
          siteId: mainSite,
          code: 'RACE',
          name: 'Race',
          startTime: '06:00',
          endTime: '14:30',
          weekdays: [1, 2, 3, 4, 5, 6],
          defaultHeadcount: 2,
        })
      ).id;
      for (const week of [weekA, weekB]) {
        await addShiftsFromTemplates(owner, { siteId: mainSite, weekStart: week, templateIds: [template] });
        await publishWeek(owner, { siteId: mainSite, weekStart: week, email: false });
      }
    }, 60_000);

    const shiftOn = async (date: string) =>
      (await getScheduleWeek(owner, { siteId: mainSite, week: date })).shifts.find(
        (shift) => shift.workDate === date && shift.templateId === template,
      )!;

    it('the same ask sent twice at once is one request and one plain refusal', async () => {
      const shift = await shiftOn(addDays(weekA, 6));
      const done = await Promise.allSettled([
        requestPickup(worker, { shiftId: shift.id }),
        requestPickup(worker, { shiftId: shift.id }),
      ]);
      expect(done.filter((entry) => entry.status === 'fulfilled')).toHaveLength(1);
      const refused = done.find((entry): entry is PromiseRejectedResult => entry.status === 'rejected')!;
      expect(refused.reason).toMatchObject({
        code: 'CONFLICT',
        message: 'You already asked about this shift. Your supervisor will decide soon.',
      });
      expect(
        await org.query(
          "select 1 from crew.shift_requests where org_id = $1 and shift_id = $2 and status = 'pending'",
          [org.orgId, shift.id],
        ),
      ).toHaveLength(1);
    });

    it('opposite swaps across weeks, and a decision beside a removal, never deadlock', async () => {
      const reasons: string[] = [];
      const note = (done: PromiseSettledResult<unknown>[]) =>
        done.forEach(
          (entry) =>
            entry.status === 'rejected' && reasons.push(String((entry.reason as { name?: string }).name)),
        );
      for (const offset of [1, 2, 3, 4]) {
        const s = await shiftOn(addDays(weekA, offset));
        const t = await shiftOn(addDays(weekB, offset));
        await assignPerson(owner, { shiftId: s.id, personId: workerPerson });
        await assignPerson(owner, { shiftId: t.id, personId: matePerson });
        for (const week of [weekA, weekB])
          await publishWeek(owner, { siteId: mainSite, weekStart: week, email: false });
        const one = await requestSwap(worker, { shiftId: s.id, toShiftId: t.id, toPersonId: matePerson });
        const two = await requestSwap(mate, { shiftId: t.id, toShiftId: s.id, toPersonId: workerPerson });
        await answerSwap(mate, { requestId: one.id, agree: true });
        await answerSwap(worker, { requestId: two.id, agree: true });
        note(
          await Promise.allSettled([
            decideShiftRequest(owner, { requestId: one.id, approve: true }),
            decideShiftRequest(boss, { requestId: two.id, approve: true }),
          ]),
        );
      }
      for (const offset of [1, 2, 3, 4]) {
        const s = await shiftOn(addDays(weekA, offset));
        if (s.openSlots === 0) await updateShift(owner, s.id, s.version, { headcount: s.headcount + 1 });
        const third = (
          await createPerson(owner, {
            number: `R${offset}`,
            firstName: 'Rae',
            lastName: `No${offset}`,
            homeSiteId: mainSite,
          })
        ).id;
        await org.query(
          "insert into crew.shift_requests (org_id, kind, shift_id, to_person_id) values ($1, 'pickup', $2, $3)",
          [org.orgId, s.id, third],
        );
        const [request] = await org.query<{ id: string }>(
          'select id from crew.shift_requests where org_id = $1 and shift_id = $2 and to_person_id = $3',
          [org.orgId, s.id, third],
        );
        note(
          await Promise.allSettled([
            decideShiftRequest(owner, { requestId: request!.id, approve: true }),
            removeShift(boss, s.id),
          ]),
        );
      }
      expect(reasons.filter((name) => name !== 'DomainError')).toEqual([]);
    }, 60_000);
  });

  it('L5 does not mail a person who ended or was removed after the publish', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      calls.push(...([] as string[]).concat((JSON.parse(init.body) as { to: string | string[] }).to));
      return { status: 200, text: async () => '{"id":"fake"}' };
    });
    const make = async (number: string) =>
      (
        await createPerson(owner, {
          number,
          firstName: number,
          lastName: 'Mail',
          homeSiteId: mainSite,
          email: `${number}@crew-test.example`,
        })
      ).id;
    const [stays, ended, removed] = [await make('X1'), await make('X2'), await make('X3')];
    for (const personId of [stays, ended, removed])
      await org.query(
        "insert into crew.outbox_email (org_id, person_id, kind, params, idempotency_key) values ($1, $2, 'schedule_published', '{}', $3)",
        [org.orgId, personId, `review:${personId}`],
      );
    await org.query("update crew.people set status = 'ended', end_date = current_date where id = $1", [
      ended,
    ]);
    await org.query('update crew.people set deleted_at = now() where id = $1', [removed]);
    const result = await deliverScheduleEmail(org.orgId, {
      env: {
        NODE_ENV: 'test',
        RESEND_API_KEY: 'fake',
        EMAIL_FROM: 'crew@crew-test.example',
      } as NodeJS.ProcessEnv,
    });
    expect(calls).toEqual(['x1@crew-test.example']);
    expect(result.sent).toBe(1);
  });
});
