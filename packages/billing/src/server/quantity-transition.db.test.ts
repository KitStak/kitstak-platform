/** T-07 TC-7. Each quantity starts one above usage on a paid six-app plan. */
import { wmsSchemaNameForOrg } from '@kitstak/db/wms-tenants';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { PRODUCT_IDS, type PlanSelection } from '../catalog';
import { completeTestCheckout } from '../gateway/test';
import { createTestOrg, openTestDb, removeTestOrg, testRuntime } from '../testing/db';
import { applyPlanChange, previewPlanChange } from './changes';
import { createCheckout } from './checkout';
import { getPlanState } from './state';

const { pool, db, available } = await openTestDb();
if (!available && (process.env.CI === 'true' || process.env.REQUIRE_DB === '1')) {
  throw new Error('TC-7 requires a migrated billing database');
}
afterAll(() => pool.end());
vi.setConfig({ testTimeout: 60_000 });

const initial: PlanSelection = {
  products: PRODUCT_IDS,
  seats: 3,
  warehouses: 3,
  people: 7, // Both the requested 5 and actual 6 reach Crew's five-person minimum.
  interval: 'monthly',
};

async function seedUsage(orgId: string) {
  const schema = wmsSchemaNameForOrg(orgId);
  await pool.query(`create table "${schema}".warehouses (id int primary key, is_active boolean not null)`);
  await pool.query(`insert into "${schema}".warehouses values (1,true),(2,true),(3,false)`);
  await pool.query(
    `insert into core.wms_tenants (org_id, schema_name, status, created_at) values ($1, $2, 'active', now())`,
    [orgId, schema],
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
}

// Compare every seeded business row, including inactive records. Billing and audit rows can change.
async function records(orgId: string) {
  const schema = wmsSchemaNameForOrg(orgId);
  return (
    await pool.query(
      `select
       (select to_jsonb(o) from core.organization o where id=$1) as organization,
       (select to_jsonb(t) from core.wms_tenants t where org_id=$1) as tenant,
       (select jsonb_agg(m order by m.id) from core.member m where organization_id=$1) as members,
       (select jsonb_agg(u order by u.id) from core."user" u join core.member m on m.user_id=u.id
        where m.organization_id=$1) as users,
       (select jsonb_agg(w order by w.id) from "${schema}".warehouses w) as warehouses,
       (select jsonb_agg(p order by p.id) from crew.people p where org_id=$1) as people,
       (select jsonb_agg(s order by s.id) from crew.sites s where org_id=$1) as sites`,
      [orgId],
    )
  ).rows[0];
}

describe.skipIf(!available)('TC-7 lowering a quantity on C-63', () => {
  it.each(['seats', 'warehouses', 'people'] as const)(
    'refuses %s below usage and accepts the exact count',
    async (key) => {
      const org = await createTestOrg(pool, ['member']);
      const { orgId, owner } = org;
      const schema = wmsSchemaNameForOrg(orgId);
      const actor = { userId: owner.id, label: owner.name };
      const rt = testRuntime(db, { now: () => new Date('2026-12-18T00:00:00Z') });
      let createdSchema = false;
      try {
        expect(rt.gateway?.kind).toBe('test');
        await pool.query(`create schema "${schema}"`);
        createdSchema = true;
        await seedUsage(orgId);
        const checkout = await createCheckout(rt, {
          orgId,
          orgName: org.name,
          selection: initial,
          actor,
          actorEmail: owner.email,
        });
        if (!checkout.ok) throw new Error(checkout.error.message);
        const paid = await completeTestCheckout(rt, {
          sessionId: checkout.data.sessionId,
          cardNumber: '4242 4242 4242 4242',
          expMonth: 12,
          expYear: 2031,
          cvc: '123',
          name: owner.name,
          postalCode: '60601',
        });
        expect(paid.ok).toBe(true);
        const before = await records(orgId);
        async function verify(selection: PlanSelection) {
          const plan = await getPlanState(rt, orgId);
          expect(plan.selection).toEqual(selection);
          expect(plan.usage).toMatchObject({ seatsUsed: 2, warehousesUsed: 2, peopleUsed: 6 });
          for (const id of PRODUCT_IDS) {
            expect(plan.modules[id]).toMatchObject({ access: 'full', inPlan: true, source: 'paid' });
          }
          expect(await records(orgId)).toEqual(before);
        }
        await verify(initial);
        const smaller = { ...initial, [key]: initial[key] - 2 };
        const refusal = { ok: false, error: { code: 'below_usage' } };
        expect(await previewPlanChange(rt, { orgId, selection: smaller })).toMatchObject(refusal);
        expect(
          await applyPlanChange(rt, {
            orgId,
            selection: smaller,
            basis: 'unused',
            expectedDueTodayCents: 0,
            actor,
          }),
        ).toMatchObject(refusal);
        await verify(initial);

        const exact = { ...initial, [key]: initial[key] - 1 };
        const preview = await previewPlanChange(rt, { orgId, selection: exact });
        if (!preview.ok) throw new Error(preview.error.message);
        const applied = await applyPlanChange(rt, {
          orgId,
          selection: exact,
          actor,
          basis: preview.data.basis,
          expectedDueTodayCents: preview.data.dueTodayCents,
        });
        if (!applied.ok) throw new Error(applied.error.message);
        await verify(exact);
      } finally {
        await pool.query('delete from core.wms_tenants where org_id=$1', [orgId]);
        if (createdSchema) await pool.query(`drop schema "${schema}" cascade`);
        await removeTestOrg(pool, org);
      }
    },
  );
});
