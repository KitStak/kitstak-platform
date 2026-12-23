/**
 * Team1 program DUDE, the shape that returned INTERNAL from programs_plan_builds on 2026-12-02.
 *
 * settledThrough is the ledger watermark (months already posted), not a planning lock. A build on
 * or before it is inserted. A month in pm.program_closes is skipped with a closed-month message.
 * A null variant is a real build with no kit. Quantity may be a number or a numeric string.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db';
import { runUnitOfWork } from '@/server/db/unit-of-work';
import { isDomainError } from '@/server/errors';
import { crmRecord } from '@/test/crm-record';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from '../_shared';
import type { ProgramWizardPayload } from '@/lib/program-types';

const ready = await databaseReady([
  'pm.projects',
  'pm.builds',
  'pm.program_variants',
  'pm.program_settings',
  'core.record_links',
]);
const PULSE_JOB_NAME = 'DUDE kits';

/** Kit SKUs and the variant keys stored without hyphens. */
const KITS: readonly (readonly [string, string])[] = [
  ['DW-PP-M-6-2', 'DWPPM62'],
  ['DW-PP-6-2', 'DWPP62'],
  ['DW-FP-M-18-6', 'DWFPM186'],
  ['DW-CE-3-3-TT', 'DWCE33TT'],
  ['DW-30-2', 'DW302'],
  ['DW-CE-DB-6-A', 'DWCEDB6A'],
  ['DW-FP-18-6', 'DWFP186'],
  ['DW-FP-18-10', 'DWFP1810'],
  ['DW-S-30-M-2', 'DWS30M2'],
  ['DW-PP-MIX-6-2-TT', 'DWPPMIX62T'],
  ['DW-CE-MX-6-A', 'DWCEMX6A'],
  ['QDS-FP-08-3', 'QDSFP083'],
  ['DW-CE-PS-6', 'DWCEPS6'],
  ['DW-CE-DS-6-A', 'DWCEDS6A'],
];

const HISTORY = ['HIST1', 'HIST2', 'HIST3', 'HIST4'] as const;

function payload(ownerId: string, accountId: string): ProgramWizardPayload {
  return {
    start: { mode: 'scratch' },
    basics: {
      name: 'DUDE',
      key: 'DUDE',
      description: 'Team1 production shape.',
      customer: { kind: 'crm_account', id: accountId },
      ownerId,
      startDate: '2026-11-25',
      endDate: null,
      unit: { singular: 'kit', plural: 'kits' },
      timezone: 'America/Chicago',
      calendar: { useWorkspace: true, workingDays: null, extraDaysOff: [], extraWorkDays: [] },
      color: 'amber',
      icon: 'repeat',
      monthlyTargetCents: null,
    },
    variants: {
      mode: 'list',
      axes: [],
      patterns: { name: '{name}', key: '{key}', sku: '{sku}' },
      rows: [],
      manual: [
        ...KITS.map(([sku, key]) => ({ name: sku, key, sku, defaultQty: null, unitPrice: null })),
        ...HISTORY.map((key) => ({ name: key, key, sku: null, defaultQty: null, unitPrice: null })),
      ],
    },
    priceCard: {
      later: false,
      effectiveFrom: '2026-11-25',
      lines: [{ kind: 'per_unit', variantKey: null, unitPrice: '1.9500' }],
      rules: [],
      oneTime: [],
    },
    schedule: {
      enabled: false,
      name: '',
      pattern: 'weekdays',
      days: [],
      intervalWeeks: 1,
      startsOn: '2026-11-25',
      endsOn: null,
      leadDays: 0,
      lines: [],
    },
    links: { crmDealId: null, crmAccountId: accountId, pulseJobId: null, projectIds: [], members: [] },
  };
}

describe.skipIf(!ready)('DUDE plan shape', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let programs: typeof import('./index');
  let programId = '';
  let pulse = false;
  const variant: Record<string, string> = {};

  beforeAll(async () => {
    programs = await import('./index');
    programs.setProgramClock(() => new Date('2026-12-02T20:49:00Z'));
    org = await createTestOrg('dude-plan');
    owner = await org.member('owner', 'Michael');
    await org.query(
      `insert into pm.org_calendar (org_id, timezone, working_days, holidays) values ($1, 'America/Chicago', '{1,2,3,4,5}', '[]'::jsonb)`,
      [org.orgId],
    );
    const accountId = await crmRecord(org, 'accounts');
    await org.query(`update crm.items set name = 'DUDE account' where id = $1`, [accountId]);
    const jobId = randomUUID();
    // With Pulse installed, a link to a job that does not exist reads as dangling, so the job must be
    // real. Without Pulse the link keeps its cached title. Either way the overview shows J-26137.
    pulse =
      (
        await org.query<{ ok: boolean }>(
          `select to_regclass('pulse.jobs') is not null and to_regclass('pulse.job_types') is not null as ok`,
        )
      )[0]?.ok === true;
    if (pulse) {
      const [site, client, type] = [randomUUID(), randomUUID(), randomUUID()];
      await org.query(
        `insert into pulse.sites (id, org_id, code, name, timezone) values ($1, $2, 'DUDE', 'Main', 'America/Chicago')`,
        [site, org.orgId],
      );
      await org.query(
        `insert into pulse.clients (id, org_id, code, name) values ($1, $2, 'DUDE', 'DUDE account')`,
        [client, org.orgId],
      );
      await org.query(
        `insert into pulse.job_types (id, org_id, code, name) values ($1, $2, 'KIT', 'Kitting')`,
        [type, org.orgId],
      );
      await org.query(
        `insert into pulse.jobs (id, org_id, number, name, client_id, job_type_id, site_id, kind, status, pricing_model, unit_label)
         values ($1, $2, 'J-26137', $3, $4, $5, $6, 'ongoing', 'active', 'per_unit', 'kits')`,
        [jobId, org.orgId, PULSE_JOB_NAME, client, type, site],
      );
    }
    await programs.createProgram(owner, payload(owner.userId, accountId));
    programId = (
      await org.query<{ id: string }>(`select id from pm.projects where org_id = $1 and key = 'DUDE'`, [
        org.orgId,
      ])
    )[0]!.id;
    await org.query(`update pm.projects set created_at = '2026-11-25 18:14:00+00' where id = $1`, [
      programId,
    ]);
    await org.query(`update pm.program_settings set settled_through = '2026-11-30' where program_id = $1`, [
      programId,
    ]);
    await org.query(
      `insert into core.record_links (org_id, from_type, from_id, to_type, to_id, relation, cached_title)
       values ($1, 'pm_program', $2, 'crm_account', $3, 'belongs_to', 'DUDE account')
       on conflict do nothing`,
      [org.orgId, programId, accountId],
    );
    await org.query(
      `insert into core.record_links (org_id, from_type, from_id, to_type, to_id, relation, cached_title)
       values ($1, 'pm_program', $2, 'pulse_job', $3, 'bills_to', 'J-26137')
       on conflict do nothing`,
      [org.orgId, programId, jobId],
    );
    for (const row of await org.query<{ id: string; key: string; sku: string | null; wms: string | null }>(
      `select id, key, sku, wms_product_id::text as wms from pm.program_variants where program_id = $1`,
      [programId],
    )) {
      variant[row.key] = row.id;
    }
    const imported = [
      ['DW302', '2026-10-21', '216'],
      ['DW302', '2026-10-22', '100'],
      ['DWCE33TT', '2026-10-23', '50'],
      ['DWFP186', '2026-10-26', '80'],
      ['DWCEMX6A', '2026-10-27', '40'],
      ['DWS30M2', '2026-10-28', '24'],
      ['DWFP1810', '2026-10-29', '400'],
      ['DWFPM186', '2026-10-30', '12'],
      ['DW302', '2026-11-02', '200'],
      ['DWFP186', '2026-11-02', '648'],
      ['DWCE33TT', '2026-11-03', '90'],
      ['DWCEMX6A', '2026-11-04', '30'],
      ['DW302', '2026-11-05', '110'],
      ['DWFP186', '2026-11-06', '70'],
      ['DWCE33TT', '2026-11-09', '60'],
      ['DWS30M2', '2026-11-10', '36'],
      ['DW302', '2026-11-12', '150'],
      ['DWFP1810', '2026-11-13', '200'],
      ['DWCEMX6A', '2026-11-16', '44'],
      ['DW302', '2026-11-18', '180'],
      ['DWCE33TT', '2026-11-19', '55'],
      ['DWFP186', '2026-11-20', '90'],
      ['DW302', '2026-11-30', '216'],
    ] as const;
    await programs.createBuilds(
      owner,
      'DUDE',
      imported.map(([key, date, qty]) => ({ variantId: variant[key]!, buildDate: date, plannedQty: qty })),
      { plannedFrom: 'import' },
    );
  });

  afterAll(async () => {
    programs?.resetProgramClock();
    await org?.destroy();
  });

  it('stores the 18 variants, long keys and null SKUs, with no WMS product', async () => {
    const rows = await org.query<{ key: string; sku: string | null; wms: string | null }>(
      `select key, sku, wms_product_id::text as wms from pm.program_variants where program_id = $1 order by key`,
      [programId],
    );
    expect(rows).toHaveLength(18);
    expect(rows.every((row) => row.wms === null)).toBe(true);
    expect(
      rows
        .filter((row) => row.sku === null)
        .map((row) => row.key)
        .sort(),
    ).toEqual([...HISTORY]);
    expect(rows.find((row) => row.key === 'DWPPMIX62T')?.sku).toBe('DW-PP-MIX-6-2-TT');
    expect(
      await org.query<{ n: number }>(
        `select count(*)::int as n from pm.builds where program_id = $1 and planned_from = 'import'`,
        [programId],
      ),
    ).toEqual([{ n: 23 }]);
    const settings = await org.query<{ settled: string }>(
      `select settled_through::text as settled from pm.program_settings where program_id = $1`,
      [programId],
    );
    expect(settings[0]?.settled).toBe('2026-11-30');
  });

  it('loads the program overview as JSON, including the CRM account and Pulse job', async () => {
    const detail = await programs.getProgramDetail(owner, 'DUDE');
    expect(detail.customer?.kind).toBe('crm_account');
    expect(detail.links.pulseJob?.dangling).toBe(false);
    expect(detail.links.pulseJob?.title).toBe(pulse ? `J-26137 ${PULSE_JOB_NAME}` : 'J-26137');
    expect(() => JSON.stringify(detail)).not.toThrow();
    const variants = await programs.listVariants(owner, 'DUDE', { includeRetired: true });
    expect(variants.every((row) => row.wmsProduct === null)).toBe(true);
    expect(() => JSON.stringify({ variants, cards: detail.currentVersion })).not.toThrow();
  });

  it('plans one build on a settled day, a string qty, a null variant, and two builds the same day', async () => {
    const settled = await programs.createBuilds(owner, 'DUDE', [
      {
        variantId: variant.DW302!,
        buildDate: '2026-10-21',
        plannedQty: '216',
        title: 'DW-30-2 · WO1001 · 10/21',
      },
    ]);
    expect(settled.createdIds).toHaveLength(1);
    expect(settled.skipped).toEqual([]);

    const stringQty = await programs.createBuilds(owner, 'DUDE', [
      { variantId: variant.DWFP1810!, buildDate: '2026-12-01', plannedQty: '400' },
    ]);
    expect(stringQty.createdIds).toHaveLength(1);
    // The 20:50 attempt sent qty 216 as a JSON number, not a string.
    const numericQty = await programs.createBuilds(owner, 'DUDE', [
      { variantId: variant.DW302!, buildDate: '2026-12-01', plannedQty: 216 },
    ]);
    expect(numericQty.createdIds).toHaveLength(1);

    const open = await programs.createBuilds(owner, 'DUDE', [
      { variantId: null, buildDate: '2026-12-03', plannedQty: '1' },
    ]);
    expect(open.createdIds).toHaveLength(1);

    const pair = await programs.createBuilds(owner, 'DUDE', [
      {
        variantId: variant.DWFP186!,
        buildDate: '2026-11-02',
        plannedQty: '648',
        title: 'DW-FP-18-6 · WO1434 · 11/02',
      },
      {
        variantId: variant.DWFP186!,
        buildDate: '2026-11-02',
        plannedQty: '324',
        title: 'DW-FP-18-6 · WO1455 · 11/02',
      },
    ]);
    expect(pair.createdIds).toHaveLength(2);
    const sameDay = await org.query<{ n: number }>(
      `select count(*)::int as n from pm.builds where program_id = $1 and variant_id = $2 and build_date = '2026-11-02'`,
      [programId, variant.DWFP186],
    );
    expect(sameDay[0]?.n).toBeGreaterThanOrEqual(3);
  });

  it('dry-runs the same plan through the agent transaction', async () => {
    const before = await org.query<{ n: number }>(
      `select count(*)::int as n from pm.builds where program_id = $1`,
      [programId],
    );
    const result = await runUnitOfWork(
      getDb(),
      () =>
        programs.createBuilds(owner, 'DUDE', [
          { variantId: variant.DW302!, buildDate: '2026-12-01', plannedQty: '216' },
          { variantId: null, buildDate: '2026-12-03', plannedQty: '1' },
        ]),
      { dryRun: true, beforeCommit: async () => undefined },
    );
    expect(result.createdIds).toHaveLength(2);
    expect(result.skipped).toEqual([]);
    const after = await org.query<{ n: number }>(
      `select count(*)::int as n from pm.builds where program_id = $1`,
      [programId],
    );
    expect(after[0]?.n).toBe(before[0]?.n);
  });

  it('plans through the per-row insert the agent used in production, including a numeric qty', async () => {
    const { insertBuild, requireContainer } = await import('./builds');
    const { db } = await import('@/server/db');
    const container = await requireContainer(owner, 'DUDE', 'build:plan');
    const result = await runUnitOfWork(
      getDb(),
      () =>
        db.transaction(async (tx) => {
          const created = await insertBuild(tx, owner, container, {
            variantId: variant.DW302!,
            buildDate: '2026-12-01',
            plannedQty: '216',
            title: 'DW-30-2 · WO2001 · 12/01',
            plannedFrom: 'planner',
          });
          const numeric = await insertBuild(tx, owner, container, {
            variantId: variant.DWFP1810!,
            buildDate: '2026-12-01',
            plannedQty: String(400),
            plannedFrom: 'planner',
          });
          const emptyVariant = await insertBuild(tx, owner, container, {
            variantId: null,
            buildDate: '2026-12-03',
            plannedQty: '1',
            plannedFrom: 'planner',
          });
          return [created.taskId, numeric.taskId, emptyVariant.taskId];
        }),
      { dryRun: true, beforeCommit: async () => undefined },
    );
    expect(result).toHaveLength(3);
    const [cards, charges, schedules, attributes] = await Promise.all([
      programs.listCardVersions(owner, 'DUDE'),
      programs.listOneTimeCharges(owner, 'DUDE'),
      programs.listSchedules(owner, 'DUDE'),
      programs.listAttributes(owner, 'DUDE'),
    ]);
    expect(() => JSON.stringify({ cards, charges, schedules, attributes })).not.toThrow();
  });

  it('reports a closed month as a skip, not an internal error', async () => {
    await org.query(
      `insert into pm.program_closes (org_id, program_id, month, total_cents, units, checklist, closed_by, closed_at)
       values ($1, $2, '2026-10-01', 0, 0, '{}'::jsonb, $3, now())`,
      [org.orgId, programId, owner.userId],
    );
    const result = await programs.createBuilds(owner, 'DUDE', [
      { variantId: variant.DW302!, buildDate: '2026-10-21', plannedQty: '10' },
    ]);
    expect(result.createdIds).toEqual([]);
    expect(result.skipped[0]?.reason).toMatch(/closed/i);
    expect(isDomainError(result)).toBe(false);
  });

  it('refuses a date that does not exist with a named message, not an internal error', async () => {
    const error = await programs
      .createBuilds(owner, 'DUDE', [{ variantId: variant.DW302!, buildDate: '2026-02-31', plannedQty: '10' }])
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );
    expect(isDomainError(error)).toBe(true);
    expect((error as Error).message).toMatch(/2026-02-31 is not a real date/);
  });

  it('skips a qty that is not a number with its own reason', async () => {
    const result = await programs.createBuilds(owner, 'DUDE', [
      { variantId: variant.DW302!, buildDate: '2026-12-04', plannedQty: 'ten' },
    ]);
    expect(result.createdIds).toEqual([]);
    expect(result.skipped[0]?.reason).toMatch(/ten is not a quantity/);
  });

  // Quick add sends the WO as a title note: it goes after the variant, like the titles the agent
  // and Mike wrote by hand ("DW-FP-18-10 · WO1462 · Dec 4").
  it('keeps a quick add work order in the build title', async () => {
    const plain = await programs.createBuild(owner, 'DUDE', {
      variantId: variant.DWFP1810!,
      buildDate: '2026-12-04',
      plannedQty: '817',
      title: null,
      titleNote: 'WO1462',
    });
    expect(plain.title).toBe('DW-FP-18-10 · WO1462 · Dec 4');
    const typed = await programs.createBuild(owner, 'DUDE', {
      variantId: variant.DWFP1810!,
      buildDate: '2026-12-04',
      plannedQty: '10',
      title: 'Rush reorder',
      titleNote: 'WO1462',
    });
    expect(typed.title).toBe('Rush reorder · WO1462');
    const already = await programs.createBuild(owner, 'DUDE', {
      variantId: variant.DWFP1810!,
      buildDate: '2026-12-04',
      plannedQty: '10',
      title: 'DW-FP-18-10 · WO1462 · 12/4',
      titleNote: 'WO1462',
    });
    expect(already.title).toBe('DW-FP-18-10 · WO1462 · 12/4');
  });

  // Plan builds has a Title note too, so a WO goes on planned builds without a rename.
  it('keeps the planner title note in every planned build title', async () => {
    const result = await programs.createBuilds(owner, 'DUDE', [
      { variantId: variant.DWFP1810!, buildDate: '2026-12-04', plannedQty: '817', titleNote: 'WO1462' },
      { variantId: variant.DW302!, buildDate: '2026-12-03', plannedQty: '10', titleNote: 'WO1462' },
    ]);
    expect(result.createdIds).toHaveLength(2);
    const titles = (
      await org.query<{ title: string }>(`select title from pm.tasks where id = any($1::uuid[])`, [
        result.createdIds,
      ])
    ).map((row) => row.title);
    expect(titles).toContain('DW-FP-18-10 · WO1462 · Dec 4');
    expect(titles.every((title) => title.includes('WO1462'))).toBe(true);
  });

  // Production DUDE: the last task's position is 'z00023', which is not a valid rank key.
  // "invalid order key: z00023" made every Create build return INTERNAL (2026-12-03).
  it('creates builds after a task whose position is not a valid rank key', async () => {
    await org.query(
      `update pm.tasks set position = 'z00023'
        where id = (select id from pm.tasks where project_id = $1 and parent_task_id is null and deleted_at is null
                     order by position collate "C" desc limit 1)`,
      [programId],
    );
    const one = await programs.createBuild(owner, 'DUDE', {
      variantId: variant.DWFP186!,
      buildDate: '2026-12-04',
      plannedQty: '2160',
      title: 'DW-FP-18-6 · WO1436 · Dec 4',
    });
    expect(one.build.plannedQty).toMatch(/^2160/);
    expect(one.position > 'z00023').toBe(true);
    const many = await programs.createBuilds(owner, 'DUDE', [
      { variantId: variant.DW302!, buildDate: '2026-12-05', plannedQty: '10' },
      { variantId: variant.DW302!, buildDate: '2026-12-08', plannedQty: '10' },
    ]);
    expect(many.createdIds).toHaveLength(2);
    const positions = await org.query<{ position: string }>(
      `select position from pm.tasks where project_id = $1 and parent_task_id is null and deleted_at is null order by position collate "C" desc limit 3`,
      [programId],
    );
    expect(positions.every((row) => row.position > 'z00023' || row.position === 'z00023')).toBe(true);
  });
});
