/** Local screenshot harness only. Never accept an organization or user id from the CLI. */
import { ok, deepStrictEqual } from 'node:assert/strict';
import {
  assignRole,
  createCustomRole,
  getCustomRole,
  listMemberRoles,
  templateFor,
  templateAssignment,
  type Executor,
  type RoleApp,
  type StoredScopes,
} from '@kitstak/db/member-roles';
import { GRACE_DAYS, MODULES, setEntitlement, type EntitlementsDb, type Module } from '@kitstak/entitlements';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  configurationById,
  moduleBit,
  appSetVector,
  uniformVector,
  type MatrixApp,
  type AppState,
} from './configurations';
import { matrixPool, writeState } from './fixtures';

const northwind = {
  slug: 'northwind-robotics',
  owner: 'maya@northwind-robotics.example',
  viewer: 'aisha@northwind-robotics.example',
  custom: 'sofia@northwind-robotics.example',
};
const warehouse = {
  slug: 'kitstak',
  owner: 'admin@kitstak.io',
  viewer: 'cs.team@kitstak.io',
  custom: 'finance@kitstak.io',
};

type PlanState = AppState | 'T' | 'E' | 'D' | 'P' | 'U' | 'C';
export function scenario(args: string[]) {
  const [app, plan] = args as [MatrixApp, string];
  ok(args.length === 2 && (app === 'portal' || MODULES.includes(app)) && plan, 'Expected an app and a plan');
  const accounts = app === 'wms' || app === 'ledger' ? warehouse : northwind;
  const states: Record<Module, PlanState> =
    plan === 'standalone-view' && app !== 'portal'
      ? { ...uniformVector('A'), [app]: 'V' }
      : plan === 'standalone'
        ? appSetVector(app === 'portal' ? 0 : moduleBit(app))
        : plan === 'integrated'
          ? uniformVector('F')
          : /^[FVLATEDPUC]{6}$/.test(plan)
            ? (Object.fromEntries(MODULES.map((product, i) => [product, plan[i]])) as Record<
                Module,
                PlanState
              >)
            : configurationById(plan).states;
  return { app, accounts, states };
}

export function localTarget(env: NodeJS.ProcessEnv) {
  const url = env.DATABASE_URL;
  const match = url?.match(
    /^postgres:\/\/postgres:[a-zA-Z0-9_-]+@127\.0\.0\.1:(\d{1,5})\/(kitstak|kitstak_screens)$/,
  );
  ok(
    url &&
      match &&
      Number(match[1]) > 0 &&
      Number(match[1]) <= 65535 &&
      !env.VERCEL &&
      !env.VERCEL_ENV &&
      env.NODE_ENV !== 'production',
    'Expected a disposable local seed database',
  );
  return { url, database: match[2] };
}

export async function writePlan(db: EntitlementsDb, orgId: string, states: Record<Module, PlanState>) {
  const now = new Date();
  const days = (n: number) => new Date(now.getTime() + 86400000 * n);
  for (const module of MODULES) {
    const state = states[module];
    switch (state) {
      case 'F':
      case 'L':
      case 'V':
      case 'A':
        await writeState(db, orgId, module, state, now);
        break;
      default: {
        const trial = state === 'T' || state === 'E';
        ok(
          await setEntitlement(db, {
            orgId,
            module,
            status: trial ? 'trialing' : state === 'C' ? 'canceled' : 'past_due',
            source: trial ? 'trial' : 'stripe',
            periodEnd:
              state === 'U'
                ? null
                : days(state === 'P' ? -GRACE_DAYS - 1 : state === 'E' || state === 'D' ? -1 : 7),
            seats: null,
            stripeSubscriptionId: null,
            stripePriceId: null,
          }),
        );
      }
    }
  }
}

type Members = Record<'owner' | 'viewer' | 'custom', string>;
async function seedRoles(tx: Executor, orgId: string, members: Members, app: RoleApp, ownerOnly = false) {
  const owner = app === 'wms' ? 'wms.admin' : app + '.owner';
  const scopes: StoredScopes =
    app === 'wms'
      ? { warehouse: 'all', client: 'all' }
      : app === 'crew'
        ? { site: 'all' }
        : app === 'projects'
          ? { project: 'all' }
          : {};
  const authority = templateAssignment(app, owner, scopes);
  const viewer = templateFor(app, app + '.viewer');
  ok(authority && viewer);
  const grantor = {
    principal: { kind: 'session' as const, orgId, userId: members.owner, assignments: [authority] },
    orgOwnerOrAdmin: true,
    appOwner: true,
    freshSession: true,
  };
  for (const key of ['owner', 'viewer', 'custom'] as const) {
    if (ownerOnly && key !== 'owner') continue;
    const userId = members[key];
    const existing = (await listMemberRoles(tx, orgId, userId)).filter((row) => row.app === app);
    ok(existing.length <= 1);
    const row = existing[0];
    if (row) deepStrictEqual(row.scopes, scopes);
    const input = { orgId, userId, app, scopes, grantor };
    if (key === 'custom') {
      const label = 'Screenshot reader';
      const permissions = viewer.permissions.filter((id) => /\.(read|view)$/.test(id)).sort();
      ok(permissions.length > 0);
      if (row) {
        ok(row.roleId);
        const custom = await getCustomRole(tx, orgId, row.roleId);
        ok(custom && custom.label === label && custom.app === app && !custom.denies.length);
        deepStrictEqual(custom.permissions, permissions);
      } else {
        const custom = await createCustomRole(tx, { orgId, app, label, permissions, grantor });
        await assignRole(tx, { ...input, roleId: custom.id });
      }
    } else {
      const template = key === 'owner' ? owner : viewer.id;
      if (row) ok(row.template === template);
      else await assignRole(tx, { ...input, template });
    }
  }
}

export async function prepare(args: string[]) {
  const { app, accounts, states } = scenario(args);
  const { url, database } = localTarget(process.env);
  const pool = matrixPool(url);
  try {
    await drizzle(pool).transaction(async (tx) => {
      const seeded = await tx.execute<{ id: string }>(sql`
        select o.id from core.organization o
        where current_database()=${database} and o.slug=${accounts.slug}
        and (current_database()='kitstak_screens' or current_setting('kitstak.dev_seeded',true)='1')
        and not exists(select from core.stripe_customers s where s.org_id=o.id)
        and not exists(select from core.entitlements e where e.org_id=o.id
            and (e.stripe_subscription_id is not null or e.stripe_price_id is not null))
        and ((o.slug='northwind-robotics' and o.id='0c4a7d2e-5b1f-4e8a-9d3c-6f2b8a1e4c70' and o.metadata::jsonb->>'demo'='true')
         or (o.slug='kitstak' and exists(select from core.wms_tenants t where t.org_id=o.id and t.schema_name='wms' and t.status='active')))
        for update`);
      ok(seeded.rowCount === 1);
      const orgId = seeded.rows[0].id;
      const people = await tx.execute<{ id: string; email: string; role: string }>(sql`
        select u.id,u.email,m.role from core."user" u join core.member m on u.id=m.user_id
        where m.organization_id=${orgId} and u.email in (${accounts.owner},${accounts.viewer},${accounts.custom})
        for share of m,u`);
      const member = (email: string, role: string) => {
        const row = people.rows.find((r) => r.email === email && r.role === role);
        ok(row);
        return row.id;
      };
      const actors = {
        owner: member(accounts.owner, 'owner'),
        viewer: member(accounts.viewer, 'viewer'),
        custom: member(accounts.custom, accounts === warehouse ? 'viewer' : 'member'),
      };
      // Portal needs a linked app role. Production Next builds also check the cutover marker.
      // Mark only these readers in the disposable screenshot database, never in a dev workspace.
      // The CI owner must have a real assignment for every launcher tile. Keep
      // custom/viewer checks on the original linked product and dev roles unchanged.
      const allTiles = app === 'portal' && database === 'kitstak_screens';
      const readers: RoleApp[] = allTiles ? ['core', ...MODULES] : ['core', app === 'portal' ? 'crm' : app];
      for (const reader of readers) {
        await seedRoles(tx, orgId, actors, reader, allTiles && reader !== 'core' && reader !== 'crm');
        if (database === 'kitstak_screens') {
          await tx.execute(
            sql`insert into core.role_cutover(org_id,app) values(${orgId},${reader}) on conflict do nothing`,
          );
        }
      }
      await tx.execute(sql`delete from core.entitlements where org_id=${orgId}`);
      await writePlan(tx as unknown as EntitlementsDb, orgId, states);
    });
    return { ...accounts, states };
  } finally {
    await pool.end();
  }
}
