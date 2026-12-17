import { runFeedPull } from '@kitstak/db/feed-pulls';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
/**
 * Program cadence invoicing (docs/ledger/SPEC.md 9.5) on the real database: one draft per program
 * period with a line per variant and a line per fee, read from pm.build_output and pm.program_ledger
 * through @kitstak/pm-bridge. Every row is billed once: drafting the same period again finds nothing
 * new, a new row lands on a new draft alone, and deleting a draft frees its rows. A minimum top up
 * waits for the program month to be closed. The scheduled step drafts each finished period once.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { draftFromProgramAction } from '@/server/actions/integrations';
import type { LedgerContext } from '@/server/session';
import { dbGuardStatus } from '@/server/db/system';
import { requireProgramJob } from '@/server/domain/pulse-jobs';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { createCustomer } from '@/server/domain/customers';
import { deleteInvoiceDraft } from '@/server/domain/invoices';
import {
  draftDueProgramInvoices,
  draftFromProgram,
  periodHolding,
  periodRange,
  previewProgramPeriod,
  programsToBill,
  saveProgramBilling,
} from '@/server/domain/program-invoices';
import { isDomainError } from '@/server/errors';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

// Keep the real action, input validation, plan and permissions. Only the request session is synthetic.
let actor: LedgerContext | null = null;
vi.mock('@/server/session', async (original) => ({
  ...(await original<typeof import('@/server/session')>()),
  requireActionContext: async () => actor,
}));

const base = (await databaseReady()) && (await dbGuardStatus()).ready;
const MONTH = '2026-09';

describe('period helpers', () => {
  it('names months and weeks', () => {
    expect(periodRange('2026-02')).toMatchObject({
      from: '2026-02-01',
      to: '2026-02-28',
      label: 'February 2026',
    });
    expect(periodRange('2026-09-07')).toMatchObject({ from: '2026-09-07', to: '2026-09-13' });
    expect(periodRange('nope')).toBeNull();
    expect(periodRange('2027-02-30')).toBeNull();
    // 2026-09-10 is a Thursday; weeks starting Monday hold it from 2026-09-07.
    expect(periodHolding('2026-09-10', 'weekly', 1)).toBe('2026-09-07');
    expect(periodHolding('2026-09-10', 'monthly', 1)).toBe('2026-09');
  });
});

describe.skipIf(!base)('Program cadence invoices', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let viewer: DomainContext;
  let customerId: string;
  let programId: string;
  let ready = false;
  let statusId: string;
  let taskNumber = 0;
  const variants: Record<string, string> = {};

  async function build(program: string, variant: string, day: string): Promise<string> {
    taskNumber += 1;
    // One statement: Projects checks a build task and its build row together when the statement commits.
    const [task] = await org.query<{ id: string }>(
      `with t as (insert into pm.tasks (org_id, project_id, number, title, status_id, position, kind) values ($1, $2, $3, 'Build', $4, $5, 'build') returning id),
            b as (insert into pm.builds (task_id, org_id, container_id, program_id, variant_id, build_date, planned_qty) select t.id, $1, $2, $2, $6, $7, 100 from t)
       select id from t`,
      [org.orgId, program, taskNumber, statusId, `a${taskNumber}`, variant, day],
    );
    return task!.id;
  }

  async function output(
    program: string,
    variant: string,
    day: string,
    qty: string,
    price: string,
    cents: number,
  ): Promise<string> {
    const buildId = await build(program, variant, day);
    const [row] = await org.query<{ id: string }>(
      `insert into pm.build_output (org_id, container_id, program_id, build_id, variant_id, work_date, qty, unit_price, price_source, revenue_cents, posting)
       values ($1, $2, $2, $3, $4, $5, $6, $7, 'variant', $8, 'program') returning id`,
      [org.orgId, program, buildId, variant, day, qty, price, cents],
    );
    return row!.id;
  }

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    org = await createTestOrg('ledger-programs');
    owner = await org.member('owner', 'Programs Owner');
    viewer = await org.member('member', 'Programs Viewer');
    await org.query('insert into ledger.member_roles (org_id, user_id, role) values ($1, $2, $3)', [
      org.orgId,
      viewer.userId,
      'viewer',
    ]);
    await ensureLedgerSetup(org.orgId);
    await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
    customerId = await createCustomer(owner, {
      code: 'NOR',
      name: 'Northwind Kits',
      billingEmails: ['ap@northwind.example'],
      phone: null,
      billingContactName: null,
      billingAddress: null,
      termsId: null,
      defaultTaxRateId: null,
      taxExempt: false,
      exemptionNote: null,
      remindersEnabled: false,
      notes: null,
    });
    const [pm] = await org.query<{ ok: boolean }>(
      `select to_regclass('pm.build_output') is not null and to_regclass('pm.program_ledger') is not null as ok`,
    );
    ready = pm?.ok === true;
    if (!ready) return;
    const [program] = await org.query<{ id: string }>(
      `insert into pm.projects (org_id, key, name, position, kind, crm_customer_id, owner_id) values ($1, 'NWK', 'Northwind gift kits', 'a0', 'program', $2, $3) returning id`,
      [org.orgId, customerId, owner.userId],
    );
    programId = program!.id;
    const [status] = await org.query<{ id: string }>(
      `insert into pm.statuses (org_id, project_id, name, category, position, is_default) values ($1, $2, 'To do', 'todo', 'a0', true) returning id`,
      [org.orgId, programId],
    );
    statusId = status!.id;
    for (const [key, name] of [
      ['RED', 'Red kit'],
      ['BLUE', 'Blue kit'],
    ] as const) {
      const [row] = await org.query<{ id: string }>(
        `insert into pm.program_variants (org_id, program_id, key, name, position) values ($1, $2, $3, $4, $3) returning id`,
        [org.orgId, programId, key, name],
      );
      variants[key.toLowerCase()] = row!.id;
    }
    await output(programId, variants.red!, `${MONTH}-03`, '100', '2.5', 25000);
    await output(programId, variants.red!, `${MONTH}-10`, '40', '2.5', 10000);
    await output(programId, variants.blue!, `${MONTH}-11`, '10', '4', 4000);
    await org.query(
      `insert into pm.program_ledger (org_id, program_id, ref, kind, charge_date, month, cents, quantity, unit_price, label, posting)
       values ($1, $2, $3, 'flat_monthly', $4, $5, 50000, null, null, 'Monthly program fee', 'program'),
              ($1, $2, $6, 'minimum_top_up', $7, $5, 12345, null, null, 'Monthly minimum top up', 'program')`,
      [
        org.orgId,
        programId,
        `pmf:${programId}:flat:${MONTH}`,
        `${MONTH}-01`,
        `${MONTH}-01`,
        `pmf:${programId}:min:${MONTH}`,
        `${MONTH}-30`,
      ],
    );
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
  });

  it('lists the program with its customer and periods', async () => {
    if (!ready) return;
    const found = await programsToBill(owner);
    expect(found.available).toBe(true);
    if (!found.available) return;
    const program = found.programs.find((row) => row.id === programId)!;
    expect(program).toMatchObject({ key: 'NWK', customerId, customerName: 'Northwind Kits' });
    expect(program.periods).toHaveLength(2);
  });

  it('previews a line per variant and price and a line per fee, holding the top up until the month closes', async () => {
    if (!ready) return;
    const preview = await previewProgramPeriod(owner, programId, MONTH);
    expect(
      preview.lines.map((line) => [line.description.replace('Northwind gift kits: ', ''), line.cents]),
    ).toEqual([
      ['Blue kit, 10 units, September 2026', '4000'],
      ['Red kit, 140 units, September 2026', '35000'],
      ['Monthly program fee', '50000'],
    ]);
    expect(preview.totalCents).toBe('89000');
    expect(preview.waitingForClose).toBe(true);
  });

  let firstId: string;

  it('drafts the period once, with stable source refs, and refuses it again', async () => {
    if (!ready) return;
    firstId = await draftFromProgram(owner, programId, MONTH);
    const [invoice] = await org.query<{ total_cents: string; source: string; customer_id: string }>(
      `select total_cents::text, source, customer_id from ledger.invoices where id = $1`,
      [firstId],
    );
    expect(invoice).toEqual({ total_cents: '89000', source: 'program', customer_id: customerId });
    const lines = await org.query<{ source_ref: string; amount_from_source: boolean }>(
      `select source_ref, amount_from_source from ledger.invoice_lines where invoice_id = $1 order by position`,
      [firstId],
    );
    expect(lines).toHaveLength(3);
    expect(lines.every((line) => line.amount_from_source)).toBe(true);
    expect(lines.map((line) => line.source_ref.split(':')[0])).toEqual(['pmv', 'pmv', 'pmf']);
    const sources = await org.query<{
      source_type: string;
      source_ref: string;
      program: string;
      line: string | null;
    }>(
      `select source_type, source_ref, meta->>'programId' as program, invoice_line_id::text as line from ledger.invoice_sources where invoice_id = $1 and active order by source_type, source_ref`,
      [firstId],
    );
    expect(sources.map((row) => row.source_type)).toEqual([
      'program_fee',
      'program_output',
      'program_output',
      'program_output',
    ]);
    expect(sources.every((row) => row.program === programId && row.line !== null)).toBe(true);
    const again = await draftFromProgram(owner, programId, MONTH).catch((error: unknown) => error);
    expect(isDomainError(again) && again.message).toBe(
      'Everything for September 2026 is already on an invoice.',
    );
  });

  it('bills only the new rows on a later draft, and the top up once the month is closed', async () => {
    if (!ready) return;
    await output(programId, variants.blue!, `${MONTH}-20`, '5', '4', 2000);
    await org.query(
      `insert into pm.program_closes (org_id, program_id, month, total_cents, units, checklist, closed_by, closed_at) values ($1, $2, $3, 0, 0, '{}'::jsonb, $4, now())`,
      [org.orgId, programId, `${MONTH}-01`, owner.userId],
    );
    const preview = await previewProgramPeriod(owner, programId, MONTH);
    expect(preview.lines.map((line) => line.cents)).toEqual(['2000', '12345']);
    expect(preview.alreadyInvoiced).toBe(4);
    const secondId = await draftFromProgram(owner, programId, MONTH);
    const [second] = await org.query<{ total_cents: string }>(
      `select total_cents::text from ledger.invoices where id = $1`,
      [secondId],
    );
    expect(second!.total_cents).toBe('14345');
  });

  it('frees the rows of a deleted draft so they can be billed again', async () => {
    if (!ready) return;
    await deleteInvoiceDraft(owner, firstId);
    const preview = await previewProgramPeriod(owner, programId, MONTH);
    expect(preview.totalCents).toBe('89000');
    const [{ n }] = (await org.query<{ n: number }>(
      `select count(*)::int as n from ledger.invoice_sources where org_id = $1 and active and source_type in ('program_output', 'program_fee')`,
      [org.orgId],
    )) as [{ n: number }];
    expect(n).toBe(2);
  });

  it('the scheduled step drafts the last finished period once', async () => {
    if (!ready) return;
    await saveProgramBilling(owner, programId, {
      cadence: 'monthly',
      weekday: 1,
      customerId: null,
      active: true,
    });
    // September was drafted by hand above, so the schedule leaves it alone.
    expect(await draftDueProgramInvoices(owner, '2026-10-02')).toEqual({ made: 0, failed: 0 });
    await org.query(`update ledger.program_billing set last_period_start = null where org_id = $1`, [
      org.orgId,
    ]);
    await org.query(
      "insert into core.entitlements(org_id,module,status,source) values($1,'ledger','active','manual') on conflict do nothing",
      [org.orgId],
    );
    await org.query('update pm.build_output set qty=qty where org_id=$1', [org.orgId]);
    let made = 0;
    const pull = () =>
      withOrg(org.orgId, () =>
        runFeedPull(db, org.orgId, 'ledger', 'projects', async () => {
          const result = await draftDueProgramInvoices(owner, '2026-10-03');
          made += result.made;
          return result.failed ? 'failed' : 'ok';
        }),
      );
    expect(await pull()).toBe(true);
    expect(await pull()).toBe(false);
    expect(made).toBe(1);
    const rerun = await draftDueProgramInvoices(owner, '2026-10-04');
    expect(rerun).toEqual({ made: 0, failed: 0 });
    const [{ n }] = (await org.query<{ n: number }>(
      `select count(*)::int as n from ledger.invoices where org_id = $1 and source = 'program' and deleted_at is null`,
      [org.orgId],
    )) as [{ n: number }];
    expect(n).toBe(2);
  });

  it('refuses a viewer and a program of another workspace', async () => {
    if (!ready) return;
    const refused = await draftFromProgram(viewer, programId, MONTH).catch((error: unknown) => error);
    expect(isDomainError(refused) && refused.code).toBe('FORBIDDEN');
    const foreign = await draftFromProgram(owner, '00000000-0000-4000-8000-000000000001', MONTH).catch(
      (error: unknown) => error,
    );
    expect(isDomainError(foreign) && foreign.code).toBe('NOT_FOUND');
  });

  it('bills only a live customer of this workspace (F-129)', async () => {
    if (!ready) return;
    const other = await createTestOrg('ledger-program-other');
    try {
      const [foreign] = await other.query<{ id: string }>(
        `insert into core.customers (org_id, code, name) values ($1, 'FAR', 'Faraway Foods') returning id::text as id`,
        [other.orgId],
      );
      const [archived] = await org.query<{ id: string }>(
        `insert into core.customers (org_id, code, name, deleted_at) values ($1, 'OLDP', 'Old Program Co', now()) returning id::text as id`,
        [org.orgId],
      );
      for (const id of [foreign!.id, archived!.id]) {
        const refused = await saveProgramBilling(owner, programId, {
          cadence: 'monthly',
          weekday: 1,
          customerId: id,
          active: false,
        }).catch((error: unknown) => error);
        expect(refused).toMatchObject({
          code: 'VALIDATION',
          message: 'That customer was deleted or is not in this workspace. Pick another one.',
        });
      }
      await saveProgramBilling(owner, programId, {
        cadence: 'monthly',
        weekday: 1,
        customerId,
        active: false,
      });
      const [saved] = await org.query<{ customer_id: string }>(
        `select customer_id::text as customer_id from ledger.program_billing where org_id = $1 and program_id = $2`,
        [org.orgId, programId],
      );
      expect(saved?.customer_id).toBe(customerId);
    } finally {
      await other.destroy();
    }
  });

  it('switches off a program whose saved customer was deleted, but never bills that customer (F-129)', async () => {
    if (!ready) return;
    const [gone] = await org.query<{ id: string }>(
      `insert into core.customers (org_id, code, name) values ($1, 'SOONP', 'Soon Gone Program Co') returning id::text as id`,
      [org.orgId],
    );
    const settings = { cadence: 'monthly' as const, weekday: 1, customerId: gone!.id };
    await saveProgramBilling(owner, programId, { ...settings, active: true });
    await org.query(`update core.customers set deleted_at = now() where id = $1`, [gone!.id]);
    // Off, with the saved customer: allowed, and the weekday can still change.
    await saveProgramBilling(owner, programId, { ...settings, weekday: 3, active: false });
    const [saved] = await org.query<{ customer_id: string; weekday: number; active: boolean }>(
      `select customer_id::text as customer_id, weekday, active from ledger.program_billing where org_id = $1 and program_id = $2`,
      [org.orgId, programId],
    );
    expect(saved).toEqual({ customer_id: gone!.id, weekday: 3, active: false });
    // On again with that customer: refused.
    await expect(saveProgramBilling(owner, programId, { ...settings, active: true })).rejects.toMatchObject({
      code: 'VALIDATION',
      message: 'That customer was deleted or is not in this workspace. Pick another one.',
    });
    // Put the program back on its live customer for the tests after this one.
    await saveProgramBilling(owner, programId, { ...settings, customerId, active: false });
  });

  it('without Projects: not available', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    vi.stubEnv('NODE_ENV', 'production');
    try {
      expect(await programsToBill(owner)).toEqual({ available: false });
    } finally {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
      vi.stubEnv('NODE_ENV', 'test');
    }
  });

  async function makeJob(workspace: TestOrg) {
    const [job] = await workspace.query<{ id: string }>(
      `with c as (insert into pulse.clients (org_id, code, name) values ($1, 'NOR', 'Northwind') returning id),
         t as (insert into pulse.job_types (org_id, code, name) values ($1, 'KIT', 'Kitting') returning id),
         s as (insert into pulse.sites (org_id, code, name, timezone) values ($1, 'MAIN', 'Main', 'UTC') returning id)
       insert into pulse.jobs (org_id, number, name, client_id, job_type_id, site_id, status)
       select $1, 'J-1', 'Kit assembly', c.id, t.id, s.id, 'active' from c,t,s returning id`,
      [workspace.orgId],
    );
    return job!.id;
  }

  it('requires full Pulse access to draft program lines tagged to a job, including scheduled drafts', async () => {
    if (!ready) return;
    await output(programId, variants.red!, '2027-01-01', '1', '2.5', 250);
    await saveProgramBilling(owner, programId, { cadence: 'monthly', weekday: 1, customerId, active: true });
    const job = await makeJob(org);
    const [link] = await org.query<{ id: string }>(
      `insert into core.record_links (org_id, from_type, from_id, to_type, to_id, relation)
       values ($1, 'pm_program', $2, 'pulse_job', $3, 'bills_to') returning id`,
      [org.orgId, programId, job],
    );
    await org.query(
      `insert into core.entitlements (org_id, module, status, source, current_period_end)
       values ($1, 'ledger', 'active', 'manual', null), ($1, 'projects', 'active', 'manual', null),
              ($1, 'pulse', 'trialing', 'trial', now() - interval '2 days') on conflict do nothing`,
      [org.orgId],
    );
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    expect((await previewProgramPeriod(owner, programId, '2027-01')).totalCents).toBe('250');
    const draft = () => draftFromProgram(owner, programId, '2027-01');
    actor = {
      session: null,
      user: { id: owner.userId, name: owner.userName, email: 'owner@ledger-test.example', image: null },
      org: {
        id: org.orgId,
        name: 'Test',
        slug: org.slug,
        logo: null,
        role: owner.orgRole,
        roleString: owner.orgRole,
      },
      orgRole: owner.orgRole,
      orgs: [],
    };
    for (const period of ['2027-01', '2027-01-01']) {
      expect(await draftFromProgramAction({ programId, period })).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining('Pulse') },
      });
    }
    expect(await draftFromProgramAction({ programId, period: 'dddd-dd' })).toMatchObject({
      ok: false,
      error: { fields: { period: 'Pick a period.' } },
    });
    expect(await draftDueProgramInvoices(owner, '2027-02-02')).toEqual({ made: 0, failed: 1 });
    await org.query("delete from core.entitlements where org_id=$1 and module='pulse'", [org.orgId]);
    await expect(draft()).rejects.toThrow(/Pulse/);
    await org.query(
      "insert into core.entitlements(org_id,module,status,source) values($1,'pulse','active','manual')",
      [org.orgId],
    );
    const setTarget = (id: string) =>
      org.query('update core.record_links set to_id=$3 where org_id=$1 and id=$2', [org.orgId, link!.id, id]);
    const other = await createTestOrg('ledger-foreign-pulse');
    try {
      await setTarget(await makeJob(other));
      // A preview saw the original, still-live job before the program link changed.
      await expect(requireProgramJob(owner, programId, job)).rejects.toThrow(/Pulse job is unavailable/);
      await expect(draft()).rejects.toThrow(/Pulse job is unavailable/);
    } finally {
      await other.destroy();
    }
    await expect(draft()).rejects.toThrow(/Pulse job is unavailable/);
    await setTarget(job);
    await org.query('update pulse.jobs set deleted_at=now() where org_id=$1 and id=$2', [org.orgId, job]);
    await expect(draft()).rejects.toThrow(/Pulse job is unavailable/);
    await org.query('update pulse.jobs set deleted_at=null, archived_at=now() where org_id=$1 and id=$2', [
      org.orgId,
      job,
    ]);
    await expect(draft()).rejects.toThrow(/Pulse job is unavailable/);
    await org.query('update pulse.jobs set archived_at=null where org_id=$1 and id=$2', [org.orgId, job]);
    const id = await draft();
    expect(
      await org.query('select pulse_job_id from ledger.invoice_lines where org_id=$1 and invoice_id=$2', [
        org.orgId,
        id,
      ]),
    ).toEqual([{ pulse_job_id: job }]);
  });
});
