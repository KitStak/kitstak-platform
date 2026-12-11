/**
 * The Phase 8 reads of the bridge (SPEC 8.1): `available: false` without the schema, on bad input and
 * on any error; the hours rule of SPEC 4.1 (converted once per person, day and bucket); system DTOs
 * carry no pay, private or attendance field.
 */
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  certStatusOn,
  getAgencyHours,
  getClearances,
  getPortalSummary,
  getSuggestedJobHours,
  getTimeOff,
  getWhoIsOnSite,
  hours100Text,
  listApprovedHours,
  minutesToHours100,
  resetAvailabilityCache,
  type BridgeExecutor,
} from './index';

const ORG = '11111111-1111-4111-8111-111111111111';
const PULSE_SITE = '44444444-4444-4444-8444-444444444444';
const dialect = new PgDialect();

function fakeDb(
  handlers: readonly [RegExp, (params: unknown[]) => unknown[]][],
  log: string[] = [],
): BridgeExecutor {
  const db: BridgeExecutor = {
    async execute(statement: SQL) {
      const { sql, params } = dialect.sqlToQuery(statement);
      log.push(sql);
      for (const [pattern, answer] of handlers) if (pattern.test(sql)) return { rows: answer(params) };
      throw new Error(`unexpected statement: ${sql}`);
    },
  };
  resetAvailabilityCache(db);
  return db;
}
const installed = (yes: boolean): [RegExp, () => unknown[]] => [
  /to_regclass\('crew\.people'\)/,
  () => [{ installed: yes }],
];
const tables = (yes: boolean): [RegExp, () => unknown[]] => [/to_regclass\(\$1\)/, () => [{ ok: yes }]];
const failing = (pattern: RegExp): [RegExp, () => unknown[]] => [
  pattern,
  () => {
    throw new Error('down');
  },
];

const FORBIDDEN =
  /wage|pay|salary|exempt|emergency|address|phone|email|private|notes|attendance|late|no_call|reason|type_?id/i;
function walkKeys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((item) => walkKeys(item, out));
  else if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      out.push(key);
      walkKeys(inner, out);
    }
  }
  return out;
}

describe('hours rule (SPEC 4.1)', () => {
  it('converts minutes to hundredths once, rounding half away from zero', () => {
    expect(minutesToHours100(510)).toBe(850);
    expect(minutesToHours100(1)).toBe(2);
    expect(minutesToHours100(20)).toBe(33);
    expect(minutesToHours100(0)).toBe(0);
    expect(hours100Text(850)).toBe('8.50');
    expect(hours100Text(4650)).toBe('46.50');
  });

  it('a card is Good, Ending soon or Expired by its last valid day', () => {
    expect(certStatusOn(null, '2026-12-02', 30)).toBe('good');
    expect(certStatusOn('2026-12-01', '2026-12-02', 30)).toBe('expired');
    expect(certStatusOn('2026-12-02', '2026-12-02', 30)).toBe('ending_soon');
    expect(certStatusOn('2027-01-01', '2026-12-02', 30)).toBe('ending_soon');
    expect(certStatusOn('2027-01-02', '2026-12-02', 30)).toBe('good');
  });
});

describe('every Phase 8 read answers available: false', () => {
  const calls = (db: BridgeExecutor) => [
    listApprovedHours(db, { orgId: ORG, from: '2026-11-22', to: '2026-11-28' }),
    getSuggestedJobHours(db, { orgId: ORG, pulseSiteId: PULSE_SITE, date: '2026-12-02' }),
    getAgencyHours(db, { orgId: ORG, weekStart: '2026-11-22' }),
    getWhoIsOnSite(db, { orgId: ORG }),
    getClearances(db, { orgId: ORG, personIds: [PULSE_SITE], onDate: '2026-12-02' }),
    getTimeOff(db, { orgId: ORG, personIds: [PULSE_SITE], from: '2026-12-01', to: '2026-12-31' }),
  ];

  it('without the crew schema', async () => {
    for (const result of await Promise.all(calls(fakeDb([installed(false)]))))
      expect(result).toEqual({ available: false, reason: 'not_installed' });
  });

  it('without the phase tables', async () => {
    for (const result of await Promise.all(calls(fakeDb([installed(true), tables(false)]))))
      expect(result).toEqual({ available: false, reason: 'not_installed' });
  });

  it('on any database error', async () => {
    for (const result of await Promise.all(calls(fakeDb([installed(true), tables(true), failing(/select/)]))))
      expect(result.available).toBe(false);
  });

  it('on bad input, before touching the database', async () => {
    const db = fakeDb([]);
    expect(await listApprovedHours(db, { orgId: 'nope', from: '2026-11-22', to: '2026-11-28' })).toEqual({
      available: false,
      reason: 'bad_input',
    });
    expect(await listApprovedHours(db, { orgId: ORG, from: '2026-11-28', to: '2026-11-22' })).toMatchObject({
      reason: 'bad_input',
    });
    expect(await listApprovedHours(db, { orgId: ORG, from: '2026-01-01', to: '2026-12-31' })).toMatchObject({
      reason: 'bad_input',
    });
    expect(
      await getSuggestedJobHours(db, { orgId: ORG, pulseSiteId: 'x', date: '2026-12-02' }),
    ).toMatchObject({ reason: 'bad_input' });
    expect(await getClearances(db, { orgId: ORG, onDate: '2026-12-02' })).toMatchObject({
      reason: 'bad_input',
    });
    expect(await getTimeOff(db, { orgId: ORG, from: '2026-12-01', to: '2026-12-31' })).toMatchObject({
      reason: 'bad_input',
    });
    expect(await getAgencyHours(db, { orgId: ORG, weekStart: '22/11/2026' })).toMatchObject({
      reason: 'bad_input',
    });
  });
});

describe('listApprovedHours', () => {
  it('converts each bucket once and adds; only approved weeks; the DTO has no pay field', async () => {
    const log: string[] = [];
    const db = fakeDb(
      [
        installed(true),
        tables(true),
        [
          /from crew\.time_days d/,
          () => [
            {
              person_id: 'p1',
              number: '1001',
              first_name: 'Maria',
              last_name: 'Lopez',
              preferred_name: null,
              site_id: 's1',
              site_code: 'KS2',
              pulse_site_id: PULSE_SITE,
              week_start: '2026-11-22',
              work_date: '2026-11-24',
              labor_class_id: 'c1',
              labor_class_code: 'PACK',
              pulse_labor_class_id: 'pc1',
              regular_minutes: 480,
              ot_minutes: 20,
              dt_minutes: 1,
              approved_at: new Date('2026-11-29T15:00:00Z'),
              wage_cents: 2100,
            },
          ],
        ],
        [
          /from crew\.week_approvals a/,
          () => [
            {
              site_id: 's1',
              pulse_site_id: PULSE_SITE,
              week_start: '2026-11-22',
              status: 'approved',
              at: '2026-11-29T15:00:00Z',
            },
          ],
        ],
        [
          /from crew\.time_segments seg/,
          () => [
            { person_id: 'p1', site_id: 's1', work_date: '2026-11-24', pulse_job_id: 'j2', minutes: 60 },
            { person_id: 'p1', site_id: 's1', work_date: '2026-11-24', pulse_job_id: null, minutes: 150 },
            { person_id: 'p1', site_id: 's1', work_date: '2026-11-24', pulse_job_id: 'j1', minutes: '300' },
            { person_id: 'p1', site_id: 's2', work_date: '2026-11-24', pulse_job_id: 'j1', minutes: 45 },
            { person_id: 'p9', site_id: 's1', work_date: '2026-11-24', pulse_job_id: 'j1', minutes: 480 },
          ],
        ],
      ],
      log,
    );
    const result = await listApprovedHours(db, { orgId: ORG, from: '2026-11-22', to: '2026-11-28' });
    expect(result.available).toBe(true);
    if (!result.available) return;
    expect(result.rows[0]).toMatchObject({
      name: 'Maria Lopez',
      regularHours: '8.00',
      overtimeHours: '0.33',
      doubleTimeHours: '0.02',
      totalHours: '8.35',
      pulseLaborClassId: 'pc1',
      // Paid segment minutes of that person, site and day only: on a job or not, then per job.
      segmentMinutes: 510,
      jobMinutes: [
        { pulseJobId: 'j1', minutes: 300 },
        { pulseJobId: 'j2', minutes: 60 },
      ],
    });
    expect(log.find((text) => /crew\.time_segments seg/.test(text))).toMatch(
      /kind in \('work', 'paid_break'\)/,
    );
    expect(result.weeks).toEqual([
      {
        siteId: 's1',
        pulseSiteId: PULSE_SITE,
        weekStart: '2026-11-22',
        status: 'approved',
        at: '2026-11-29T15:00:00.000Z',
      },
    ]);
    expect(log.find((text) => /crew\.time_days d/.test(text))).toMatch(/status = 'approved'/);
    expect(walkKeys(result).filter((key) => FORBIDDEN.test(key))).toEqual([]);
  });
});

describe('getSuggestedJobHours (SPEC 8.2 flow out 2)', () => {
  it('adds closed segments and the run still going, per person once, and counts people', async () => {
    const now = new Date('2026-12-02T18:00:00Z');
    const db = fakeDb([
      installed(true),
      tables(true),
      [
        /from crew\.time_segments seg/,
        () => [
          { pulse_job_id: 'j1', person_id: 'p1', pulse_labor_class_id: 'c1', minutes: 240 },
          { pulse_job_id: 'j1', person_id: 'p2', pulse_labor_class_id: 'c1', minutes: 100 },
        ],
      ],
      [
        /from crew\.punches pu/,
        () => [
          {
            person_id: 'p2',
            kind: 'switch',
            pulse_job_id: 'j1',
            punched_at: '2026-12-02T17:00:00Z',
            pulse_labor_class_id: 'c1',
          },
          {
            person_id: 'p3',
            kind: 'out',
            pulse_job_id: null,
            punched_at: '2026-12-02T16:00:00Z',
            pulse_labor_class_id: 'c1',
          },
        ],
      ],
    ]);
    const result = await getSuggestedJobHours(db, {
      orgId: ORG,
      pulseSiteId: PULSE_SITE,
      date: '2026-12-02',
      now,
    });
    // p1 240 min = 4.00; p2 100 + 60 open = 160 min = 2.67 → 6.67 hours, 2 people, 1 still working.
    expect(result).toEqual({
      available: true,
      rows: [{ pulseJobId: 'j1', pulseLaborClassId: 'c1', laborHours: '6.67', people: 2, stillWorking: 1 }],
    });
  });
});

describe('getWhoIsOnSite, getClearances, getTimeOff, getAgencyHours', () => {
  it('who is on site: names, area, break state, no private field', async () => {
    const db = fakeDb([
      installed(true),
      tables(true),
      [
        /from crew\.punches pu/,
        () => [
          {
            person_id: 'p1',
            number: 'T-1001',
            first_name: 'Ana',
            last_name: 'Ruiz',
            preferred_name: 'Annie',
            kind: 'temp',
            wms_user_id: 'u1',
            site_id: 's1',
            site_name: 'MLT1',
            wms_warehouse_id: 'w1',
            punch_kind: 'break_start',
            area_id: 'a1',
            area_name: 'Receiving',
            pulse_job_id: null,
            punched_at: '2026-12-02T12:00:00Z',
            phone: '555',
          },
        ],
      ],
    ]);
    const result = await getWhoIsOnSite(db, { orgId: ORG, wmsWarehouseId: 'w1' });
    expect(result).toMatchObject({
      available: true,
      rows: [{ name: 'Annie Ruiz', onBreak: true, areaName: 'Receiving', wmsUserId: 'u1' }],
    });
    expect(walkKeys(result).filter((key) => FORBIDDEN.test(key))).toEqual([]);
  });

  it('clearances: the longest card counts, status by date, skills with levels', async () => {
    const db = fakeDb([
      installed(true),
      tables(true),
      [
        /from crew\.people p where/,
        () => [
          {
            person_id: 'p1',
            number: 'S-3001',
            first_name: 'Sam',
            last_name: 'Hill',
            preferred_name: null,
            wms_user_id: 'u9',
          },
        ],
      ],
      [
        /from crew\.person_certifications pc/,
        () => [
          { person_id: 'p1', code: 'FORKLIFT', name: 'Forklift', warn_days: 30, expires_on: '2026-11-20' },
        ],
      ],
      [/from crew\.person_skills ps/, () => [{ person_id: 'p1', name: 'Kit A100', kind: 'kit', level: 2 }]],
    ]);
    const result = await getClearances(db, {
      orgId: ORG,
      wmsUserIds: ['u9'],
      certCodes: ['forklift'],
      onDate: '2026-12-02',
    });
    expect(result).toEqual({
      available: true,
      rows: [
        {
          personId: 'p1',
          number: 'S-3001',
          name: 'Sam Hill',
          wmsUserId: 'u9',
          certs: [{ code: 'FORKLIFT', name: 'Forklift', status: 'expired', expiresOn: '2026-11-20' }],
          skills: [{ name: 'Kit A100', kind: 'kit', level: 2 }],
        },
      ],
    });
  });

  it('time off: days in range only, full or part day, no type or reason', async () => {
    const db = fakeDb([
      installed(true),
      tables(true),
      [
        /from crew\.time_off_requests r/,
        () => [
          {
            person_id: 'p1',
            user_id: 'u1',
            minutes_per_day: null,
            days: [
              { date: '2026-11-30', minutes: 480 },
              { date: '2026-12-01', minutes: 480 },
            ],
            type_id: 't',
            reason: 'Trip',
          },
          {
            person_id: 'p2',
            user_id: null,
            minutes_per_day: 240,
            days: JSON.stringify([{ date: '2026-12-03', minutes: 240 }]),
          },
        ],
      ],
    ]);
    const result = await getTimeOff(db, {
      orgId: ORG,
      personIds: [PULSE_SITE],
      from: '2026-12-01',
      to: '2026-12-31',
    });
    expect(result).toEqual({
      available: true,
      rows: [
        { personId: 'p1', userId: 'u1', date: '2026-12-01', fullDay: true },
        { personId: 'p2', userId: null, date: '2026-12-03', fullDay: false },
      ],
    });
    expect(walkKeys(result).filter((key) => FORBIDDEN.test(key))).toEqual([]);
  });

  it('agency hours: approved days only, waiting weeks counted apart', async () => {
    const db = fakeDb([
      installed(true),
      tables(true),
      [
        /from crew\.time_days d/,
        () => [
          {
            vendor_id: 'v1',
            vendor_name: 'Brightway Staffing',
            person_id: 'p1',
            number: 'T-1',
            first_name: 'A',
            last_name: 'B',
            preferred_name: null,
            agency_ref: 'BW-7',
            site_id: 's1',
            approved: true,
            regular_minutes: 480,
            ot_minutes: 0,
            dt_minutes: 0,
          },
          {
            vendor_id: 'v1',
            vendor_name: 'Brightway Staffing',
            person_id: 'p1',
            number: 'T-1',
            first_name: 'A',
            last_name: 'B',
            preferred_name: null,
            agency_ref: 'BW-7',
            site_id: 's1',
            approved: true,
            regular_minutes: 470,
            ot_minutes: 10,
            dt_minutes: 0,
          },
          {
            vendor_id: 'v1',
            vendor_name: 'Brightway Staffing',
            person_id: 'p2',
            number: 'T-2',
            first_name: 'C',
            last_name: 'D',
            preferred_name: null,
            agency_ref: null,
            site_id: 's2',
            approved: false,
            regular_minutes: 480,
            ot_minutes: 0,
            dt_minutes: 0,
          },
        ],
      ],
    ]);
    const result = await getAgencyHours(db, { orgId: ORG, weekStart: '2026-11-22' });
    expect(result).toEqual({
      available: true,
      rows: [
        {
          vendorId: 'v1',
          vendorName: 'Brightway Staffing',
          weekStart: '2026-11-22',
          hours: '16.00',
          people: [{ personId: 'p1', number: 'T-1', name: 'A B', agencyRef: 'BW-7', hours: '16.00' }],
          weeksWaiting: 1,
        },
      ],
    });
  });
});

describe('getPortalSummary (the Portal tile, SPEC 8.7)', () => {
  it('counts people on site now and site weeks waiting, nothing else', async () => {
    const log: string[] = [];
    const db = fakeDb(
      [
        installed(true),
        tables(true),
        [
          /from crew\.punches pu/,
          () => [
            {
              person_id: 'p1',
              number: 'T-1',
              first_name: 'Ana',
              last_name: 'Ruiz',
              preferred_name: null,
              kind: 'temp',
              wms_user_id: null,
              site_id: 's1',
              site_name: 'MLT1',
              wms_warehouse_id: null,
              punch_kind: 'in',
              area_id: null,
              area_name: null,
              pulse_job_id: null,
              punched_at: '2026-12-02T12:00:00Z',
            },
            {
              person_id: 'p2',
              number: 'T-2',
              first_name: 'Bo',
              last_name: 'Li',
              preferred_name: null,
              kind: 'employee',
              wms_user_id: null,
              site_id: 's1',
              site_name: 'MLT1',
              wms_warehouse_id: null,
              punch_kind: 'break_start',
              area_id: null,
              area_name: null,
              pulse_job_id: null,
              punched_at: '2026-12-02T12:30:00Z',
            },
          ],
        ],
        [/from crew\.time_days d/, () => [{ n: 3 }]],
      ],
      log,
    );
    expect(await getPortalSummary(db, { orgId: ORG, now: new Date('2026-12-02T15:00:00Z') })).toEqual({
      available: true,
      onSiteNow: 2,
      weeksToApprove: 3,
    });
    expect(
      log.some((statement) => /week_approvals/.test(statement) && /status <> 'approved'/.test(statement)),
    ).toBe(true);
  });

  it('answers available: false without Crew, on bad input and on any error', async () => {
    expect(await getPortalSummary(fakeDb([installed(false)]), { orgId: ORG })).toEqual({
      available: false,
      reason: 'not_installed',
    });
    expect(await getPortalSummary(fakeDb([]), { orgId: 'nope' })).toEqual({
      available: false,
      reason: 'bad_input',
    });
    expect(
      (await getPortalSummary(fakeDb([installed(true), tables(true), failing(/count/)]), { orgId: ORG }))
        .available,
    ).toBe(false);
  });

  it('counts nothing waiting before the approval tables exist', async () => {
    expect(await getPortalSummary(fakeDb([installed(true), tables(false)]), { orgId: ORG })).toEqual({
      available: true,
      onSiteNow: 0,
      weeksToApprove: 0,
    });
  });
});
