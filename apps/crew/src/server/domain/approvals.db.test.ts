/**
 * Phase 4 against the local database (docs/crew/SPEC.md 12 Phase 4 and 13): an edit keeps the original
 * and shows who, when and why; approving needs no blocking exception and every warning ticked; an
 * approved week refuses every write in the domain and in the database (trigger KC005, OLD and NEW),
 * while the purge, an org delete and a login delete still work; reopen is payroll only, needs a reason,
 * is logged and says when the week was sent; an exported file's totals equal the timesheet to the cent
 * of an hour, with the Federal example numbers; the export log tells a week that changed after export;
 * time cards rebuilt exactly after any edit sequence. Runs with the database guard on. Skipped with no database.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { addDays } from '@/lib/dates';
import { hours100Text } from '@/lib/time/hours';
import { weekStartOf, zonedToUtc } from '@/lib/time/zone';
import { todayInZone, type DomainContext } from './_shared';
import { approveWeek, readTimesheet, readWeeksToApprove, reopenWeek } from './approvals';
import { saveLaborRules } from './labor-rules';
import { readPayrollCodes, savePayrollCodes } from './payroll-codes';
import {
  createPayrollExport,
  downloadPayrollExport,
  exportHoursCsv,
  exportPunchesCsv,
  previewPayrollExport,
  readExportCenter,
} from './payroll-export';
import { createPerson } from './people';
import { editPunch } from './punch-edits';
import { recordPunch } from './punches';
import { setMemberRole } from './roles';
import { ensureSetup } from './settings';
import { readTimeCard } from './time-card-view';
import { readFixes } from './time-fixes';
import { computeWeekCard, personWeekBasis } from './time-cards';
import { FEDERAL } from '@/lib/time/presets';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const TZ = 'America/New_York';

describe.skipIf(!ready)('Crew Phase 4: approve hours and export', { timeout: 120_000 }, () => {
  let org: TestOrg;
  let owner: DomainContext;
  let supervisor: DomainContext;
  let payroll: DomainContext;
  let lead: DomainContext;
  let site: string;
  const ids: Record<string, string> = {};
  const today = todayInZone(TZ);
  /** Two weeks ago, Sunday: a week that is over. */
  const W = addDays(weekStartOf(today, 0), -14);
  /** Last week: for the edit property test. */
  const W2 = addDays(W, 7);
  const at = (date: string, time: string) => zonedToUtc(date, time, TZ);
  const punch = (personId: string, kind: 'in' | 'out' | 'break_start' | 'break_end', when: Date) =>
    withOrg(owner.orgId, () =>
      db.transaction((tx) =>
        recordPunch(tx, owner.orgId, {
          personId,
          siteId: site,
          kind,
          breakKind: kind === 'break_start' ? 'meal' : null,
          at: when,
          source: 'web',
          createdBy: supervisor.userId,
        }),
      ),
    );
  const day = async (
    personId: string,
    date: string,
    plan: { in?: string; meal?: [string, string]; out?: string },
  ) => {
    if (plan.in) await punch(personId, 'in', at(date, plan.in));
    if (plan.meal) {
      await punch(personId, 'break_start', at(date, plan.meal[0]));
      await punch(personId, 'break_end', at(date, plan.meal[1]));
    }
    if (plan.out) await punch(personId, 'out', at(date, plan.out));
  };
  const livePunches = (personId: string, date: string) =>
    org.query<{
      id: string;
      kind: string;
      source: string;
      superseded_at: Date | null;
      superseded_by_edit_id: string | null;
    }>(
      'select id, kind, source, superseded_at, superseded_by_edit_id from crew.punches where org_id = $1 and person_id = $2 and work_date = $3 order by punched_at',
      [org.orgId, personId, date],
    );
  const sheet = () => readTimesheet(owner, { siteId: site, week: W });
  const tickAll = async () =>
    (await sheet()).warnings.map((issue) => ({ personId: issue.personId, workDate: issue.workDate }));

  beforeAll(async () => {
    org = await createTestOrg('crew-approve');
    owner = await org.member('owner', 'Approve Owner');
    supervisor = await org.member('member', 'Sam Supervisor');
    payroll = await org.member('member', 'Pat Payroll');
    lead = await org.member('member', 'Lee Lead');
    site = (await ensureSetup(owner.orgId, { timezone: TZ })).defaultSite.id;
    await setMemberRole(owner, { userId: supervisor.userId, role: 'supervisor' });
    await setMemberRole(owner, { userId: payroll.userId, role: 'payroll' });
    await setMemberRole(owner, { userId: lead.userId, role: 'lead' });
    for (const [key, number, first] of [
      ['a', '4001', 'Maria'],
      ['b', '4002', 'Ben'],
      ['d', '4004', 'Dee'],
    ] as const) {
      ids[key] = (
        await createPerson(owner, { number, firstName: first, lastName: 'Tester', homeSiteId: site })
      ).id;
    }
    // Federal example: Monday to Friday 8.5 hours each (7:00 to 16:00 with a 30 minute meal).
    for (let i = 1; i <= 5; i += 1)
      await day(ids.a!, addDays(W, i), { in: '07:00', meal: ['11:00', '11:30'], out: '16:00' });
    // Ben: Monday and Tuesday fine, Wednesday no clock out.
    await day(ids.b!, addDays(W, 1), { in: '07:00', out: '15:00' });
    await day(ids.b!, addDays(W, 2), { in: '07:00', out: '15:00' });
    await day(ids.b!, addDays(W, 3), { in: '07:00' });
    // Dee works last week, for the edit sequence property.
    for (let i = 1; i <= 4; i += 1)
      await day(ids.d!, addDays(W2, i), { in: '08:00', meal: ['12:00', '12:30'], out: '16:30' });
  }, 240_000);

  afterAll(async () => {
    await org?.destroy();
  });

  it('the timesheet lists each person with the Federal example split, and the week is blocked by the missing clock out', async () => {
    const view = await sheet();
    expect(view.state).toBe('blocked');
    const maria = view.rows.find((row) => row.personId === ids.a)!;
    expect([
      hours100Text(maria.regular100),
      hours100Text(maria.overtime100),
      hours100Text(maria.total100),
    ]).toEqual(['40.00', '2.50', '42.50']);
    expect(view.blockers.map((issue) => [issue.personId, issue.workDate, issue.codes])).toEqual([
      [ids.b, addDays(W, 3), ['missing_out']],
    ]);
    // No shift was published: each worked day is a warning, not a block.
    expect(view.warnings.length).toBeGreaterThan(0);
    expect(view.warnings.every((issue) => issue.codes.includes('no_shift'))).toBe(true);
    await expect(
      approveWeek(supervisor, { siteId: site, weekStart: W, accepted: await tickAll() }),
    ).rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringContaining('needs a fix') });
    expect(
      (await readFixes(supervisor)).rows.some((row) => row.personId === ids.b && row.quickFix === 'out'),
    ).toBe(true);
    expect(
      (await readWeeksToApprove(supervisor)).some((week) => week.weekStart === W && week.blocking === 1),
    ).toBe(true);
  });

  it('a lead sees the week read only and cannot fix or approve', async () => {
    const view = await readTimesheet(lead, { siteId: site, week: W });
    expect(view.readOnly).toBe(true);
    expect(view.can.approve).toBe(false);
    await expect(approveWeek(lead, { siteId: site, weekStart: W, accepted: [] })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(
      editPunch(lead, {
        personId: ids.b!,
        workDate: addDays(W, 3),
        action: 'add',
        kind: 'out',
        time: '15:00',
        reasonCode: 'forgot_out',
        reason: 'Left at three',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('an edit keeps the original and shows who, when and why', async () => {
    await expect(
      editPunch(supervisor, {
        personId: ids.b!,
        workDate: addDays(W, 3),
        action: 'add',
        kind: 'out',
        time: '15:00',
        reasonCode: 'forgot_out',
        reason: '  ',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    const added = await editPunch(supervisor, {
      personId: ids.b!,
      workDate: addDays(W, 3),
      action: 'add',
      kind: 'out',
      time: '15:30',
      reasonCode: 'forgot_out',
      reason: 'Left at 3:30, the lead saw it',
    });
    expect(added.newPunchId).toBeTruthy();
    // Change Maria's Monday clock in from 7:00 to 6:55: the old punch stays, superseded by the edit.
    const monday = addDays(W, 1);
    const before = await livePunches(ids.a!, monday);
    const firstIn = before.find((row) => row.kind === 'in')!;
    const changed = await editPunch(supervisor, {
      personId: ids.a!,
      workDate: monday,
      action: 'change',
      punchId: firstIn.id,
      time: '06:55',
      reasonCode: 'wrong_time',
      reason: 'Badge reader was slow',
    });
    const after = await livePunches(ids.a!, monday);
    const old = after.find((row) => row.id === firstIn.id)!;
    expect(old.superseded_at).not.toBeNull();
    expect(old.superseded_by_edit_id).toBe(changed.editId);
    expect(after.find((row) => row.id === changed.newPunchId)?.source).toBe('edit');
    const [edit] = await org.query<{
      kind: string;
      reason_code: string;
      reason: string;
      edited_by: string;
      before: { time: string };
      after: { time: string };
    }>('select kind, reason_code, reason, edited_by, before, after from crew.punch_edits where id = $1', [
      changed.editId,
    ]);
    expect(edit).toMatchObject({
      kind: 'change',
      reason_code: 'wrong_time',
      reason: 'Badge reader was slow',
      edited_by: supervisor.userId,
      before: { time: '7:00 AM' },
      after: { time: '6:55 AM' },
    });
    const card = await readTimeCard(owner, ids.a!, monday);
    const entry = card.history.find((item) => item.id === changed.editId)!;
    expect(entry).toMatchObject({
      editedBy: 'Sam Supervisor',
      reasonLabel: 'Wrong time',
      reason: 'Badge reader was slow',
      before: 'Clock in 7:00 AM',
      after: 'Clock in 6:55 AM',
    });
    const shown = card.days.find((item) => item.date === monday)!.punches;
    expect(shown.find((item) => item.id === firstIn.id)).toMatchObject({
      superseded: true,
      fixedNote: expect.stringContaining('Sam Supervisor'),
    });
    expect(shown.find((item) => item.id === changed.newPunchId)).toMatchObject({
      superseded: false,
      fromFix: true,
    });
    // Put Maria back to 7:00 so the Federal example holds: a second change, the history keeps both.
    await editPunch(supervisor, {
      personId: ids.a!,
      workDate: monday,
      action: 'change',
      punchId: changed.newPunchId!,
      time: '07:00',
      reasonCode: 'wrong_time',
      reason: 'Checked the camera, it was 7:00',
    });
    expect(
      (await readTimeCard(owner, ids.a!, monday)).history.filter((item) => item.workDate === monday),
    ).toHaveLength(2);
    // Remove a duplicate: void keeps the punch on record.
    const dup = await punch(ids.b!, 'in', at(addDays(W, 4), '07:00'));
    const dupId = dup.status === 'saved' ? dup.punch.id : '';
    await editPunch(supervisor, {
      personId: ids.b!,
      workDate: addDays(W, 4),
      action: 'void',
      punchId: dupId,
      reasonCode: 'duplicate',
      reason: 'Was off that day, test tap',
    });
    expect(
      (await org.query('select superseded_at from crew.punches where id = $1', [dupId]))[0]?.superseded_at,
    ).not.toBeNull();
    expect((await sheet()).state).toBe('ready');
  });

  it('approving refuses a week that is not over and unticked warnings, then locks the week', async () => {
    const thisWeek = weekStartOf(today, 0);
    await expect(
      approveWeek(supervisor, { siteId: site, weekStart: thisWeek, accepted: [] }),
    ).rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringContaining('not over') });
    await expect(approveWeek(supervisor, { siteId: site, weekStart: W, accepted: [] })).rejects.toMatchObject(
      { code: 'VALIDATION', message: expect.stringContaining('OK as is') },
    );
    await expect(
      approveWeek(supervisor, { siteId: site, weekStart: W, accepted: await tickAll(), hoursHash: 'stale' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    const view = await sheet();
    const result = await approveWeek(supervisor, {
      siteId: site,
      weekStart: W,
      accepted: await tickAll(),
      hoursHash: view.hoursHash,
    });
    expect(result.approveCount).toBe(1);
    expect(hours100Text(result.hours100)).toBe(hours100Text(view.totals.total100));
    const locked = await sheet();
    expect(locked.state).toBe('approved');
    expect(locked.approval).toMatchObject({
      status: 'approved',
      approvedBy: 'Sam Supervisor',
      changedSinceApproval: false,
    });
    await expect(approveWeek(supervisor, { siteId: site, weekStart: W, accepted: [] })).rejects.toMatchObject(
      { code: 'CONFLICT' },
    );
    const [notice] = await org.query<{ kind: string }>(
      "select kind from core.notification_items where app = 'crew' and org_id = $1 and user_id = $2 and kind = 'week_approved'",
      [org.orgId, payroll.userId],
    );
    expect(notice?.kind).toBe('week_approved');
    expect((await readTimeCard(owner, ids.a!, W)).locked?.approvedBy).toBe('Sam Supervisor');
  });

  it('an approved week refuses every write in the domain and in the database (OLD and NEW)', async () => {
    const monday = addDays(W, 1);
    const [live] = await org.query<{ id: string }>(
      'select id from crew.punches where org_id = $1 and person_id = $2 and work_date = $3 and superseded_at is null order by punched_at limit 1',
      [org.orgId, ids.a, monday],
    );
    // Domain: a fix, a punch from the clock, a rule change from before the week.
    await expect(
      editPunch(owner, {
        personId: ids.a!,
        workDate: monday,
        action: 'void',
        punchId: live!.id,
        reasonCode: 'other',
        reason: 'Trying to change a locked week',
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('locked') });
    const late = await punch(ids.b!, 'in', at(addDays(W, 5), '07:00'));
    expect(late).toMatchObject({ status: 'refused', reason: 'week_locked' });
    expect(
      await org.query(
        "select 1 from crew.activity where org_id = $1 and verb = 'punch.refused_week_locked'",
        [org.orgId],
      ),
    ).toHaveLength(1);
    await expect(
      saveLaborRules(owner, { siteId: site, effectiveFrom: W, rules: FEDERAL }),
    ).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('approved') });
    // Database: NEW (an insert into the week), OLD (an update of a punch in it), and punch edits.
    await expect(
      org.query(
        "insert into crew.punches (org_id, person_id, site_id, kind, punched_at, work_date, week_start, source) values ($1, $2, $3, 'in', $4, $5, $6, 'web')",
        [org.orgId, ids.b, site, at(addDays(W, 6), '07:00'), addDays(W, 6), W],
      ),
    ).rejects.toMatchObject({ code: 'KC005' });
    await expect(
      org.query('update crew.punches set superseded_at = now() where id = $1', [live!.id]),
    ).rejects.toMatchObject({ code: 'KC005' });
    await expect(
      org.query(
        "insert into crew.punch_edits (org_id, person_id, site_id, work_date, week_start, kind, old_punch_id, reason_code, reason) values ($1, $2, $3, $4, $5, 'void', $6, 'other', 'Not allowed')",
        [org.orgId, ids.a, site, monday, W, live!.id],
      ),
    ).rejects.toMatchObject({ code: 'KC005' });
    const [edit] = await org.query<{ id: string }>(
      'select id from crew.punch_edits where org_id = $1 and week_start = $2 limit 1',
      [org.orgId, W],
    );
    await expect(
      org.query("update crew.punch_edits set reason = 'changed' where id = $1", [edit!.id]),
    ).rejects.toMatchObject({ code: expect.stringMatching(/KC00[45]/) });
    await expect(
      org.query('insert into crew.site_rules (org_id, site_id, effective_from) values ($1, $2, $3)', [
        org.orgId,
        site,
        W,
      ]),
    ).rejects.toMatchObject({ code: 'KC005' });
    // A seed that re-inserts an existing rule row with ON CONFLICT DO NOTHING changes nothing, so it passes.
    await expect(
      org.query(
        'insert into crew.site_rules (org_id, site_id, effective_from) select org_id, site_id, effective_from from crew.site_rules where org_id = $1 on conflict do nothing',
        [org.orgId],
      ),
    ).resolves.toBeDefined();
    // A rule from a later week is fine.
    await expect(
      saveLaborRules(owner, { siteId: site, effectiveFrom: addDays(W, 7), rules: FEDERAL }),
    ).resolves.toMatchObject({ id: expect.any(String) });
    // The purge still works: it throws on a refusal (rolled back here, so the week keeps its punches).
    await org.query(
      `begin; set local crew.allow_purge = 'on'; delete from crew.time_segments where org_id = '${org.orgId}'; update crew.punches set superseded_at = now() where id = '${live!.id}'; rollback;`,
    );
    expect(
      await org.query('select 1 from crew.punches where id = $1 and superseded_at is null', [live!.id]),
    ).toHaveLength(1);
    // Stored hours did not move.
    expect((await sheet()).approval?.changedSinceApproval).toBe(false);
  });

  it("an exported file's totals equal the timesheet to the cent of an hour", async () => {
    await expect(
      createPayrollExport(supervisor, { weeks: [{ siteId: site, weekStart: W }], layout: 'generic_week' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      createPayrollExport(payroll, { weeks: [{ siteId: site, weekStart: W2 }], layout: 'generic_week' }),
    ).rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringContaining('not approved') });
    const view = await sheet();
    for (const layout of ['generic_week', 'generic_day'] as const) {
      const preview = await previewPayrollExport(payroll, {
        weeks: [{ siteId: site, weekStart: W }],
        layout,
      });
      expect(preview.totals.total).toBe(hours100Text(view.totals.total100));
      expect(preview.totals.regular).toBe(hours100Text(view.totals.regular100));
      expect(preview.totals.overtime).toBe(hours100Text(view.totals.overtime100));
    }
    // Payroll provider files: ADP waits for the company code, then every provider adds up to the same week.
    await expect(
      previewPayrollExport(payroll, { weeks: [{ siteId: site, weekStart: W }], layout: 'adp_wfn' }),
    ).rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringContaining('ADP company code') });
    await expect(savePayrollCodes(supervisor, { adpCompanyCode: '3AB' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    const codes = await savePayrollCodes(payroll, {
      adpCompanyCode: ' 3AB ',
      paychexClientId: '12345678',
      overtime: 'OT1',
    });
    expect(codes.effective.adp_wfn).toMatchObject({ adpCompanyCode: '3AB', overtime: 'OT1', regular: 'REG' });
    expect((await readPayrollCodes(payroll)).saved.overtime).toBe('OT1');
    for (const layout of ['adp_wfn', 'paychex_flex', 'gusto', 'qbo_payroll'] as const) {
      const preview = await previewPayrollExport(payroll, {
        weeks: [{ siteId: site, weekStart: W }],
        layout,
      });
      expect(preview.totals.total).toBe(hours100Text(view.totals.total100));
      expect(preview.totals.overtime).toBe(hours100Text(view.totals.overtime100));
    }
    const adp = await previewPayrollExport(payroll, {
      weeks: [{ siteId: site, weekStart: W }],
      layout: 'adp_wfn',
    });
    expect(adp.columns[0]).toBe('Co Code');
    expect(adp.rows.every((row) => row[0] === '3AB')).toBe(true);
    const made = await createPayrollExport(payroll, {
      weeks: [{ siteId: site, weekStart: W }],
      layout: 'generic_week',
    });
    const file = await downloadPayrollExport(payroll, made.exportId);
    const lines = file.csv.replace(/^﻿/, '').trim().split('\r\n');
    const header = lines[0]!.split(',');
    const rows = lines
      .slice(1)
      .map((line) => Object.fromEntries(line.split(',').map((cell, index) => [header[index], cell])));
    const sum = (column: string) =>
      rows.reduce((total, row) => total + Math.round(Number(row[column]) * 100), 0);
    expect(sum('total_hours')).toBe(view.totals.total100);
    expect(sum('regular_hours')).toBe(view.totals.regular100);
    expect(sum('overtime_hours')).toBe(view.totals.overtime100);
    const maria = rows.find((row) => row.employee_number === '4001')!;
    expect([maria.regular_hours, maria.overtime_hours, maria.total_hours]).toEqual([
      '40.00',
      '2.50',
      '42.50',
    ]);
    expect(header).not.toContain('wage_per_hour');
    expect(file.fileName).toMatch(
      /^crew-hours-by-week-crew-approve-[a-z0-9-]+-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/,
    );
    // The /export streams of the same week: hours (no pay type for a supervisor) and punches.
    const hours = await exportHoursCsv(supervisor, { siteId: site, from: W, to: addDays(W, 6) });
    expect(hours.csv.split('\r\n')[0]).not.toContain('pay_type');
    expect(hours.rows).toBe(rows.length);
    const punchesFile = await exportPunchesCsv(supervisor, { siteId: site, from: W, to: addDays(W, 6) });
    expect(punchesFile.csv).toContain('edited');
    expect(punchesFile.rows).toBeGreaterThan(10);
  });

  it('DYN-27 a payroll file drops pay_type for a reader who may not see pay', async () => {
    // Only a custom role holds the payroll export without pay sight: every built in role with one has both.
    const custom = await org.member('member', 'Cory Custom');
    const { orgId } = org;
    const [role] = await org.query<{ id: string }>(
      "insert into core.roles(org_id,app,label) values ($1,'crew','Export without pay') returning id",
      [orgId],
    );
    for (const permission of ['crew.workspace.read', 'crew.payroll.export'])
      await org.query("insert into core.role_permissions(role_id,permission,effect) values($1,$2,'grant')", [
        role!.id,
        permission,
      ]);
    const scopes = { site: 'all' };
    await org.query(
      "insert into core.member_roles(org_id,user_id,app,role_id,scopes) values($1,$2,'crew',$3,$4)",
      [orgId, custom.userId, role!.id, scopes],
    );
    await org.query(
      "insert into core.member_roles(org_id,user_id,app,template,scopes) values($1,$2,'crew','crew.payroll',$3)",
      [orgId, payroll.userId, scopes],
    );
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'crew');
    try {
      const weeks = [{ siteId: site, weekStart: W }];
      const header = (csv: string) =>
        csv
          .replace(/^\uFEFF/, '')
          .split('\r\n')[0]!
          .split(',');
      for (const layout of ['generic_week', 'generic_day'] as const) {
        const seen = await previewPayrollExport(payroll, { weeks, layout });
        const blind = await previewPayrollExport(custom, { weeks, layout });
        expect(seen.columns).toContain('pay_type');
        expect(blind.columns).toEqual(seen.columns.filter((column) => column !== 'pay_type'));
        expect(blind.rowCount).toBe(seen.rowCount);
        expect(blind.totals).toEqual(seen.totals);
        const at = seen.columns.indexOf('pay_type');
        expect(blind.rows).toEqual(seen.rows.map((row) => row.filter((_, index) => index !== at)));
      }
      // A file the reader makes, and a stored file made by someone who sees pay.
      const own = await createPayrollExport(custom, { weeks, layout: 'generic_week' });
      const ownFile = await downloadPayrollExport(custom, own.exportId);
      expect(header(ownFile.csv)).not.toContain('pay_type');
      const full = await createPayrollExport(payroll, { weeks, layout: 'generic_week' });
      const fullFile = await downloadPayrollExport(payroll, full.exportId);
      expect(header(fullFile.csv)).toContain('pay_type');
      expect(fullFile.csv).toMatch(/,hourly,/);
      const masked = await downloadPayrollExport(custom, full.exportId);
      expect(header(masked.csv)).toEqual(header(fullFile.csv).filter((column) => column !== 'pay_type'));
      expect(masked.csv).toBe(ownFile.csv);
      expect(masked.rows).toBe(fullFile.rows);
      // Unchanged for payroll: the stored file of the reader without pay sight is served as it is.
      expect((await downloadPayrollExport(payroll, own.exportId)).csv).toBe(ownFile.csv);
    } finally {
      vi.unstubAllEnvs();
      await org.query("delete from core.member_roles where org_id=$1 and app='crew'", [orgId]);
      await org.query('delete from core.roles where id=$1', [role!.id]);
    }
  });

  it('reopen is payroll only, needs a reason, is logged and says when the week was sent', async () => {
    await expect(
      reopenWeek(supervisor, { siteId: site, weekStart: W, reason: 'Wrong hours' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(reopenWeek(payroll, { siteId: site, weekStart: W, reason: ' ' })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    const result = await reopenWeek(payroll, { siteId: site, weekStart: W, reason: 'Ben worked Friday too' });
    expect(result.exportedOn).toBe(todayInZone(TZ));
    expect(result.message).toMatch(
      /^This week was sent to payroll on [A-Z][a-z]{2} \d{1,2}, \d{4}\. You will need a new export\.$/,
    );
    const [logged] = await org.query<{ after: { reason: string } }>(
      "select after from crew.activity where org_id = $1 and verb = 'week.reopened'",
      [org.orgId],
    );
    expect(logged?.after.reason).toBe('Ben worked Friday too');
    expect(
      await org.query(
        "select 1 from core.notification_items where app = 'crew' and org_id = $1 and user_id = $2 and kind = 'week_reopened'",
        [org.orgId, supervisor.userId],
      ),
    ).toHaveLength(1);
    expect((await sheet()).approval).toMatchObject({
      status: 'reopened',
      reopenReason: 'Ben worked Friday too',
      reopenedBy: 'Pat Payroll',
    });
    // Open again: a fix works, then a new approval counts twice and the export page tells the change.
    await editPunch(supervisor, {
      personId: ids.b!,
      workDate: addDays(W, 5),
      action: 'add',
      kind: 'in',
      time: '08:00',
      reasonCode: 'forgot_in',
      reason: 'Worked Friday, paper sheet',
    });
    await editPunch(supervisor, {
      personId: ids.b!,
      workDate: addDays(W, 5),
      action: 'add',
      kind: 'out',
      time: '12:00',
      reasonCode: 'forgot_out',
      reason: 'Worked Friday, paper sheet',
    });
    const again = await approveWeek(supervisor, { siteId: site, weekStart: W, accepted: await tickAll() });
    expect(again.approveCount).toBe(2);
    const center = await readExportCenter(payroll);
    expect(center.weeks.find((week) => week.siteId === site && week.weekStart === W)).toMatchObject({
      status: 'approved',
      changedSinceExport: true,
    });
    expect(center.past[0]?.weeks[0]?.changedSince).toBe(true);
    const preview = await previewPayrollExport(payroll, {
      weeks: [{ siteId: site, weekStart: W }],
      layout: 'generic_week',
    });
    expect(preview.warnings[0]).toContain('changed after it was exported');
    const second = await createPayrollExport(payroll, {
      weeks: [{ siteId: site, weekStart: W }],
      layout: 'generic_day',
    });
    const repeat = await previewPayrollExport(payroll, {
      weeks: [{ siteId: site, weekStart: W }],
      layout: 'generic_week',
    });
    expect(repeat.warnings[0]).toContain('you exported this week on');
    expect(second.rowCount).toBeGreaterThan(5);
  });

  it('property: time cards are rebuilt exactly after any edit sequence', async () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let step = 0; step < 10; step += 1) {
      const date = addDays(W2, 1 + Math.floor(random() * 4));
      const live = (await livePunches(ids.d!, date)).filter((row) => !row.superseded_at);
      const choice = random();
      const target = live[Math.floor(random() * live.length)];
      try {
        if (choice < 0.4 && target)
          await editPunch(owner, {
            personId: ids.d!,
            workDate: date,
            action: 'change',
            punchId: target.id,
            time: `${String(7 + Math.floor(random() * 10)).padStart(2, '0')}:${String(Math.floor(random() * 60)).padStart(2, '0')}`,
            reasonCode: 'wrong_time',
            reason: `Step ${step}`,
          });
        else if (choice < 0.7 && target)
          await editPunch(owner, {
            personId: ids.d!,
            workDate: date,
            action: 'void',
            punchId: target.id,
            reasonCode: 'duplicate',
            reason: `Step ${step}`,
          });
        else
          await editPunch(owner, {
            personId: ids.d!,
            workDate: date,
            action: 'add',
            kind: random() < 0.5 ? 'out' : 'in',
            time: `${String(9 + Math.floor(random() * 8)).padStart(2, '0')}:15`,
            reasonCode: 'other',
            reason: `Step ${step}`,
          });
      } catch {
        // A refused fix (nothing changed) is fine: the stored card must still match.
      }
    }
    const basis = await withOrg(owner.orgId, () => personWeekBasis(db, owner.orgId, ids.d!, W2));
    const fresh = await withOrg(owner.orgId, () => computeWeekCard(db, owner.orgId, basis!));
    const stored = await org.query<{
      work_date: string;
      worked_minutes: number;
      regular_minutes: number;
      ot_minutes: number;
      dt_minutes: number;
      exceptions: string[];
    }>(
      "select to_char(work_date, 'YYYY-MM-DD') as work_date, worked_minutes, regular_minutes, ot_minutes, dt_minutes, exceptions from crew.time_days where org_id = $1 and person_id = $2 and week_start = $3 order by work_date",
      [org.orgId, ids.d, W2],
    );
    expect(stored).toEqual(
      fresh.card.days.map((item) => ({
        work_date: item.workDate,
        worked_minutes: item.workedMinutes,
        regular_minutes: item.regularMinutes,
        ot_minutes: item.otMinutes,
        dt_minutes: item.dtMinutes,
        exceptions: [...item.exceptions],
      })),
    );
  });

  it('a login delete and an org delete still work with a locked week', async () => {
    // The supervisor made punches and edits in the approved week: deleting the login blanks the name only.
    await org.query('delete from core."user" where id = $1', [supervisor.userId]);
    const [left] = await org.query<{ edited_by: string | null }>(
      'select edited_by from crew.punch_edits where org_id = $1 and week_start = $2 limit 1',
      [org.orgId, W],
    );
    expect(left?.edited_by).toBeNull();
    expect((await sheet()).approval?.approvedBy).toBe('A former member');
    // A second org with an approved week is deleted whole (the cascade passes the lock).
    const other = await createTestOrg('crew-approve-del');
    const otherOwner = await other.member('owner');
    const otherSite = (await ensureSetup(otherOwner.orgId, { timezone: TZ })).defaultSite.id;
    const person = (
      await createPerson(otherOwner, {
        number: '1',
        firstName: 'Only',
        lastName: 'One',
        homeSiteId: otherSite,
      })
    ).id;
    await withOrg(otherOwner.orgId, () =>
      db.transaction((tx) =>
        recordPunch(tx, otherOwner.orgId, {
          personId: person,
          siteId: otherSite,
          kind: 'in',
          at: at(addDays(W, 1), '07:00'),
          source: 'web',
        }),
      ),
    );
    await other.query(
      "insert into crew.week_approvals (org_id, site_id, week_start, hours_hash) values ($1, $2, $3, 'x')",
      [other.orgId, otherSite, W],
    );
    await other.query('delete from core.organization where id = $1', [other.orgId]);
    expect(await other.query('select 1 from crew.punches where org_id = $1', [other.orgId])).toHaveLength(0);
    await other.destroy();
  });
});
