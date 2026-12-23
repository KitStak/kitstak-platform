/**
 * MOD-06. Turning an app off and on, changing the plan, a pause, a cancel, a staff revoke and a trial
 * never remove a stored record or an entitlement row, and full access comes back with the same data.
 * Every step runs the billing function a person or the gateway would run.
 */
import { randomUUID } from 'node:crypto';
import { wmsSchemaNameForOrg } from '@kitstak/db/wms-tenants';
import { createPlanGate, grantModule, revokeModule } from '@kitstak/entitlements';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { PRODUCT_IDS, type PlanSelection, type ProductId } from '../catalog';
import { completeTestCheckout, testRunDue } from '../gateway/test';
import { createTestOrg, openTestDb, removeTestOrg, testRuntime, type TestOrg } from '../testing/db';
import { pausePlan, scheduleCancel } from './cancel';
import { applyPlanChange, previewPlanChange } from './changes';
import { createCheckout } from './checkout';
import type { BillingRuntime } from './db';
import { getPlanState } from './state';
import { changeTrialProducts, startTrial } from './trial';

const { pool, db, available } = await openTestDb();
if (!available && (process.env.CI === 'true' || process.env.REQUIRE_DB === '1')) {
  throw new Error('MOD-06 requires a migrated billing database');
}
afterAll(() => pool.end());
vi.setConfig({ testTimeout: 120_000 });

type Access = 'full' | 'read_only' | 'locked';
const DAY = 86_400_000;
const CARD = {
  cardNumber: '4242 4242 4242 4242',
  expMonth: 12,
  expYear: 2031,
  cvc: '123',
  postalCode: '60601',
};
const all: PlanSelection = {
  products: PRODUCT_IDS,
  seats: 3,
  warehouses: 3,
  people: 7,
  interval: 'monthly',
};
const every = (access: Access) =>
  Object.fromEntries(PRODUCT_IDS.map((id) => [id, access])) as Record<ProductId, Access>;

/** One stored record per app, and the links between apps that hang on one Core customer. */
async function seedRecords(org: TestOrg) {
  const { orgId } = org;
  const schema = wmsSchemaNameForOrg(orgId);
  await pool.query(`create schema "${schema}"`);
  await pool.query(`create table "${schema}".warehouses (id int primary key, is_active boolean not null)`);
  await pool.query(`insert into "${schema}".warehouses values (1,true),(2,true),(3,false)`);
  await pool.query(
    `insert into core.wms_tenants (org_id, schema_name, status, created_at) values ($1, $2, 'active', now())`,
    [orgId, schema],
  );
  const customer = (
    await pool.query<{ id: string }>(
      `insert into core.customers (org_id, code, name) values ($1, 'ACME', 'Acme Supply') returning id`,
      [orgId],
    )
  ).rows[0]!.id;
  await pool.query(`insert into crm.workspaces (org_id, name, position) values ($1, 'Sales', 'a0')`, [orgId]);
  await pool.query(
    `insert into crm.customer_links (core_customer_id, org_id, board_id, item_id) values ($1, $2, $3, $4)`,
    [customer, orgId, randomUUID(), randomUUID()],
  );
  await pool.query(
    `insert into pm.projects (org_id, key, name, position, crm_customer_id) values ($1, 'ACME', 'Acme launch', 'a0', $2)`,
    [orgId, customer],
  );
  await pool.query(
    `insert into pulse.clients (org_id, code, name, core_customer_id) values ($1, 'ACME', 'Acme Supply', $2)`,
    [orgId, customer],
  );
  await pool.query(
    `with site as (
       insert into crew.sites (org_id,code,name,timezone,week_start)
       values ($1,'MAIN','Main','America/Chicago',1) returning id
     )
     insert into crew.people (org_id,number,first_name,last_name,home_site_id)
     select $1, n::text, 'Test', n::text, site.id from site cross join generate_series(1,6) n`,
    [orgId],
  );
  await pool.query(
    `insert into ledger.settings (org_id, default_member_role, timezone) values ($1, 'none', 'UTC')`,
    [orgId],
  );
  await pool.query(
    `insert into ledger.accounts (org_id, number, name, type, subtype) values ($1, '1000', 'Checking', 'asset', 'bank')`,
    [orgId],
  );
}

/** Every seeded record, whole. Billing, entitlement and audit rows are compared apart from these. */
async function records(orgId: string) {
  const schema = wmsSchemaNameForOrg(orgId);
  return (
    await pool.query(
      `select
       (select to_jsonb(t) from core.wms_tenants t where org_id=$1) as wms_tenant,
       (select jsonb_agg(w order by w.id) from "${schema}".warehouses w) as wms_warehouses,
       (select jsonb_agg(c order by c.id) from core.customers c where org_id=$1) as core_customers,
       (select jsonb_agg(w order by w.id) from crm.workspaces w where org_id=$1) as crm_workspaces,
       (select jsonb_agg(l order by l.item_id) from crm.customer_links l where org_id=$1) as crm_links,
       (select jsonb_agg(p order by p.id) from pm.projects p where org_id=$1) as projects,
       (select jsonb_agg(c order by c.id) from pulse.clients c where org_id=$1) as pulse_clients,
       (select jsonb_agg(s order by s.id) from crew.sites s where org_id=$1) as crew_sites,
       (select jsonb_agg(p order by p.id) from crew.people p where org_id=$1) as crew_people,
       (select jsonb_agg(s) from ledger.settings s where org_id=$1) as ledger_settings,
       (select jsonb_agg(a order by a.id) from ledger.accounts a where org_id=$1) as ledger_accounts`,
      [orgId],
    )
  ).rows[0];
}

async function entitlementIds(orgId: string) {
  const { rows } = await pool.query<{ module: ProductId; id: string }>(
    `select module, id from core.entitlements where org_id=$1 order by module`,
    [orgId],
  );
  return Object.fromEntries(rows.map((row) => [row.module, row.id]));
}

/**
 * The gate every app builds from, reading the access billing stored for the app:
 * a read passes in view only, a change needs full access.
 */
async function gate(rt: BillingRuntime, orgId: string, id: ProductId, write: boolean): Promise<string> {
  const planGate = createPlanGate<null, 'locked'>({
    appName: 'App',
    lockedCode: 'locked',
    access: async () => (await getPlanState(rt, orgId)).modules[id].access,
    refuse: (code) => new Error(code),
  });
  return planGate.assertPlanAllows(null, { write }).then(
    () => 'allowed',
    (error: Error) => error.message,
  );
}

async function setUp() {
  const org = await createTestOrg(pool, ['member']);
  const clock = { at: new Date('2026-10-16T00:00:00.000Z') };
  const rt = testRuntime(db, { now: () => clock.at });
  const actor = { userId: org.owner.id, label: org.owner.name };
  await seedRecords(org);
  const before = await records(org.orgId);
  expect(Object.values(before).every((value) => value !== null)).toBe(true);
  let ids: Record<string, string> | null = null;

  /** After each step: the access each app reads, the same records, and the same entitlement rows. */
  async function expectState(step: string, expected: Record<ProductId, Access>) {
    const plan = await getPlanState(rt, org.orgId);
    const got = Object.fromEntries(PRODUCT_IDS.map((id) => [id, plan.modules[id].access]));
    expect(got, step).toEqual(expected);
    expect(await records(org.orgId), step).toEqual(before);
    const now = await entitlementIds(org.orgId);
    ids ??= now;
    expect(now, step).toEqual(ids);
    for (const id of PRODUCT_IDS) {
      const access = expected[id];
      expect(await gate(rt, org.orgId, id, false), `${step}: read ${id}`).toBe(
        access === 'locked' ? 'locked' : 'allowed',
      );
      expect(await gate(rt, org.orgId, id, true), `${step}: change ${id}`).toBe(
        access === 'full' ? 'allowed' : access === 'locked' ? 'locked' : 'plan.read_only',
      );
    }
  }
  async function buy(selection: PlanSelection) {
    const checkout = await createCheckout(rt, {
      orgId: org.orgId,
      orgName: org.name,
      selection,
      actor,
      actorEmail: org.owner.email,
    });
    if (!checkout.ok) throw new Error(checkout.error.message);
    const paid = await completeTestCheckout(rt, {
      sessionId: checkout.data.sessionId,
      name: org.owner.name,
      ...CARD,
    });
    if (!paid.ok) throw new Error(paid.error.message);
  }
  async function change(selection: PlanSelection) {
    const preview = await previewPlanChange(rt, { orgId: org.orgId, selection });
    if (!preview.ok) throw new Error(preview.error.message);
    const applied = await applyPlanChange(rt, {
      orgId: org.orgId,
      selection,
      actor,
      basis: preview.data.basis,
      expectedDueTodayCents: preview.data.dueTodayCents,
    });
    if (!applied.ok) throw new Error(applied.error.message);
  }
  async function cleanUp() {
    await pool.query('delete from core.wms_tenants where org_id=$1', [org.orgId]);
    await pool.query(`drop schema if exists "${wmsSchemaNameForOrg(org.orgId)}" cascade`);
    await removeTestOrg(pool, org);
  }
  return { org, clock, rt, actor, expectState, buy, change, cleanUp };
}

async function runDue(rt: BillingRuntime, orgId: string) {
  await testRunDue(rt, { orgId });
}

describe.skipIf(!available)('MOD-06 records and access through subscription changes', () => {
  it('a paid plan: remove apps, add them back, pause, cancel, buy again and a staff revoke', async () => {
    const s = await setUp();
    const { orgId } = s.org;
    try {
      await s.buy(all);
      await s.expectState('bought', every('full'));

      // Downgrade: two apps leave the plan. Their records stay and can be read.
      const smaller = { ...all, products: PRODUCT_IDS.filter((id) => id !== 'wms' && id !== 'ledger') };
      await s.change(smaller);
      await s.expectState('removed', { ...every('full'), wms: 'read_only', ledger: 'read_only' });

      // Upgrade: the same apps return with what they held.
      await s.change(all);
      await s.expectState('added back', every('full'));

      // Pause for a month: view only from the end of the paid time, full again when it ends.
      const paused = await pausePlan(s.rt, { orgId, months: 1, reason: null, actor: s.actor });
      if (!paused.ok) throw new Error(paused.error.message);
      await s.expectState('pause set', every('full'));
      s.clock.at = new Date(paused.data.pause!.startsAt.getTime() + DAY);
      await runDue(s.rt, orgId);
      await s.expectState('paused', every('read_only'));
      s.clock.at = new Date(paused.data.pause!.resumesAt.getTime() + DAY);
      await runDue(s.rt, orgId);
      await s.expectState('pause over', every('full'));

      // Cancel: the plan runs to the end of the paid time, then every app is view only.
      const cancel = await scheduleCancel(s.rt, { orgId, reason: null, detail: null, actor: s.actor });
      if (!cancel.ok) throw new Error(cancel.error.message);
      await s.expectState('cancel set', every('full'));
      s.clock.at = new Date(cancel.data.cancelAt!.getTime() + DAY);
      await runDue(s.rt, orgId);
      expect((await getPlanState(s.rt, orgId)).phase).toBe('ended');
      await s.expectState('ended', every('read_only'));

      // A new plan after the end.
      await s.buy(all);
      await s.expectState('bought again', every('full'));

      // Staff turn one app off and on again.
      await revokeModule(db as never, orgId, 'pulse');
      await s.expectState('revoked', { ...every('full'), pulse: 'locked' });
      await grantModule(db as never, orgId, 'pulse');
      await s.expectState('granted', every('full'));
    } finally {
      await s.cleanUp();
    }
  });

  it('a free trial: remove an app, add it back, let the trial end, then buy', async () => {
    const s = await setUp();
    const { orgId } = s.org;
    try {
      const trial = await startTrial(s.rt, { orgId, selection: all, actor: s.actor });
      if (!trial.ok) throw new Error(trial.error.message);
      await s.expectState('trial', every('full'));

      const fewer = await changeTrialProducts(s.rt, {
        orgId,
        products: PRODUCT_IDS.filter((id) => id !== 'crew' && id !== 'projects'),
        actor: s.actor,
      });
      if (!fewer.ok) throw new Error(fewer.error.message);
      await s.expectState('trial, two removed', {
        ...every('full'),
        crew: 'read_only',
        projects: 'read_only',
      });

      const again = await changeTrialProducts(s.rt, { orgId, products: PRODUCT_IDS, actor: s.actor });
      if (!again.ok) throw new Error(again.error.message);
      await s.expectState('trial, added back', every('full'));

      // The end date passes. Nothing runs and nothing is written: every app is view only.
      s.clock.at = new Date(s.clock.at.getTime() + 31 * DAY);
      expect((await getPlanState(s.rt, orgId)).phase).toBe('trial_ended');
      await s.expectState('trial ended', every('read_only'));

      await s.buy(all);
      await s.expectState('bought after the trial', every('full'));
    } finally {
      await s.cleanUp();
    }
  });
});
