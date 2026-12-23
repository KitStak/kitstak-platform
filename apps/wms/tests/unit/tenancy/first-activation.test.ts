/**
 * First activation (LIFE-01): an organization that already exists, with an owner, an admin and a
 * plain member, gets the WMS later. Nothing is made when the plan changes: the warehouse is made
 * when an owner or admin sets it up (provision.ts, covered in tenancy.test.ts). This file follows
 * what each person is shown on the way, through the real session resolution (`resolveSession`),
 * the landing gate and the lock screen rule, on a real (in-memory PGlite) database with real
 * `core.entitlements` rows. Only the sign in itself is stubbed.
 *
 *   before the WMS is in the plan   nobody has a warehouse or an offer: the lock screen
 *   in the plan, no warehouse yet   owner and admin are offered setup; the member is sent to the
 *                                   setup page too, which names nobody to set up and tells them to ask
 *   after the owner sets it up      the same resolution opens the warehouse for the owner; the
 *                                   admin and the member have no warehouse profile yet and are
 *                                   sent to the lock screen ("Ask an admin for warehouse access")
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { grantModule, type EntitlementsDb } from '@kitstak/entitlements';
import { member, organization, user, userProfiles, wmsTenants } from '@kitstak/db/schema';
import type { AppDb } from '@/server/api/db';
import { users } from '@/server/db/schema';
import { dbAll } from '@/server/db/sql';
import { createTestDb, type TestDb } from '../../setup/test-db';

const WAREHOUSE = {
  name: 'Acme Main',
  code: 'ACME1',
  addressLine: '100 Dock St',
  city: 'Dallas',
  state: 'TX',
  postalCode: '75201',
  country: 'United States',
  contactName: 'Olive Owner',
  contactPhone: '214-555-0100',
  timezone: 'America/Chicago',
};

let t: TestDb;
let platform: AppDb;
let tenants: Map<string, AppDb>;
/** The person the stubbed sign in answers for, and the organization they are in right now. */
let signedIn: { userId: string; email: string; orgId: string } | null = null;

const tenantDb = async (schema: string): Promise<AppDb> => {
  let db = tenants.get(schema);
  if (!db) {
    const { buildTenantDb } = await import('@/server/db/tenant');
    db = await buildTenantDb({ kind: 'pglite', client: t.pg }, schema);
    tenants.set(schema, db);
  }
  return db;
};

vi.mock('@/server/api/db', async (original) => ({
  ...(await original<typeof import('@/server/api/db')>()),
  getAppDb: async () => platform,
  getPlatformDb: async () => platform,
  getTenantDbFor: (schema: string) => tenantDb(schema),
}));
vi.mock('@/server/auth/auth', async (original) => ({
  ...(await original<typeof import('@/server/auth/auth')>()),
  getWmsAuth: async () => ({
    api: {
      getSession: async () =>
        signedIn
          ? {
              user: { id: signedIn.userId, email: signedIn.email, name: 'Test Person' },
              session: {
                id: `session-${signedIn.userId}`,
                expiresAt: new Date(Date.now() + 3_600_000),
                activeOrganizationId: signedIn.orgId,
              },
            }
          : null,
    },
  }),
}));

const { resolveSession, loadWarehouseAccess } = await import('@/server/auth/session-store');
const { ensurePlatformOrg } = await import('@/server/auth/credentials');
const { landingRedirectFor, LOCKED_PATH, SETUP_PATH } = await import('@/server/http/landing-gate');
const { restingView } = await import('@/server/tenancy/lock-view');
const { provisionWarehouse } = await import('@/server/tenancy/provision');
const { listWmsOrgs, openableOrgs, scopeToActiveOrg, setupCandidates } =
  await import('@/server/tenancy/registry');

interface Org {
  readonly orgId: string;
  readonly owner: string;
  readonly admin: string;
  readonly member: string;
}

async function addUser(orgId: string, role: string): Promise<string> {
  const id = randomUUID();
  await platform.insert(user).values({
    id,
    name: `Test ${role}`,
    email: `${role}-${id.slice(0, 8)}@acme.example`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await platform
    .insert(member)
    .values({ id: randomUUID(), organizationId: orgId, userId: id, role, createdAt: new Date() });
  return id;
}

/** An organization with three people that has no WMS in its plan and no warehouse. */
async function existingOrg(): Promise<Org> {
  await ensurePlatformOrg(platform);
  const orgId = randomUUID();
  await platform
    .insert(organization)
    .values({ id: orgId, name: 'Acme Inc', slug: 'acme', createdAt: new Date() });
  return {
    orgId,
    owner: await addUser(orgId, 'owner'),
    admin: await addUser(orgId, 'admin'),
    member: await addUser(orgId, 'member'),
  };
}

const addWmsToPlan = (orgId: string) => grantModule(platform as unknown as EntitlementsDb, orgId, 'wms');

/** What one person is shown: the session answer, where the landing gate sends "/", and the lock screen rule. */
async function open(org: Org, userId: string) {
  signedIn = { userId, email: `${userId}@acme.example`, orgId: org.orgId };
  const session = await resolveSession(platform, new Headers());
  const choices = scopeToActiveOrg(await listWmsOrgs(platform, userId), org.orgId);
  return {
    session,
    landing: await landingRedirectFor('/', new Headers()),
    lockScreen: restingView(choices).kind,
    offers: setupCandidates(choices).map((choice) => choice.orgId),
    // The setup page's "ask an owner or admin" list (setup-offers.ts): in the plan, no warehouse, not theirs to set up.
    waitingOn: choices
      .filter((choice) => choice.entitled && !choice.schemaName && !setupCandidates(choices).includes(choice))
      .map((choice) => choice.name),
    openable: openableOrgs(choices).length,
  };
}

async function warehouseSchemas(): Promise<string[]> {
  const found = await dbAll<{ s: string }>(
    platform,
    sql`SELECT nspname AS s FROM pg_namespace WHERE nspname ~ '^wms_[0-9a-f]{32}$'`,
  );
  return found.map((row) => row.s);
}

beforeEach(async () => {
  t = await createTestDb();
  platform = t.db;
  tenants = new Map();
  signedIn = null;
  // The real plan gate: access comes from core.entitlements, not from the test bypass.
  vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const schema of await warehouseSchemas()) await t.pg.exec(`DROP SCHEMA "${schema}" CASCADE`);
  await t.close();
});

describe('an organization that gets the WMS after it was made', () => {
  it('shows nobody a warehouse or a setup offer before the WMS is in the plan', async () => {
    const org = await existingOrg();
    for (const person of [org.owner, org.admin, org.member]) {
      const seen = await open(org, person);
      expect(seen.session).toEqual({ ok: false, reason: 'no_warehouse' });
      expect(seen.landing).toBe(LOCKED_PATH);
      expect(seen).toMatchObject({ offers: [], waitingOn: [], openable: 0, lockScreen: 'no_warehouse' });
    }
    expect(await warehouseSchemas()).toEqual([]);
    expect(await platform.select().from(wmsTenants).where(eq(wmsTenants.orgId, org.orgId))).toEqual([]);
  });

  it('makes nothing when the WMS is added to the plan, and offers setup to the owner and the admin', async () => {
    const org = await existingOrg();
    await addWmsToPlan(org.orgId);
    // Adding the app makes no warehouse and no registry row: that waits for a person.
    expect(await warehouseSchemas()).toEqual([]);
    expect(await platform.select().from(wmsTenants).where(eq(wmsTenants.orgId, org.orgId))).toEqual([]);

    for (const person of [org.owner, org.admin]) {
      const seen = await open(org, person);
      expect(seen.session).toEqual({
        ok: false,
        reason: 'no_warehouse',
        setup: [{ orgId: org.orgId, orgName: 'Acme Inc' }],
      });
      expect(seen.landing).toBe(SETUP_PATH);
      expect(seen).toMatchObject({ offers: [org.orgId], waitingOn: [], lockScreen: 'setup' });
    }
  });

  it('tells a plain member to ask an owner or admin while there is no warehouse', async () => {
    const org = await existingOrg();
    await addWmsToPlan(org.orgId);
    const seen = await open(org, org.member);
    // No offer rides along, and the setup page names the organization they wait on.
    expect(seen.session).toEqual({ ok: false, reason: 'no_warehouse' });
    expect(seen.landing).toBe(SETUP_PATH);
    expect(seen).toMatchObject({ offers: [], waitingOn: ['Acme Inc'], openable: 0, lockScreen: 'setup' });
    // And the setup call itself refuses them.
    await expect(
      provisionWarehouse(
        platform,
        { tenantDb },
        { orgId: org.orgId, userId: org.member, warehouse: WAREHOUSE },
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await warehouseSchemas()).toEqual([]);
  });

  it('opens the warehouse for the owner once they set it up, through the same resolution', async () => {
    const org = await existingOrg();
    await addWmsToPlan(org.orgId);
    expect((await open(org, org.owner)).session.ok).toBe(false);
    const made = await provisionWarehouse(
      platform,
      { tenantDb },
      { orgId: org.orgId, userId: org.owner, warehouse: WAREHOUSE },
    );

    const seen = await open(org, org.owner);
    expect(seen.session).toMatchObject({
      ok: true,
      user: { id: org.owner, role: 'admin', orgId: org.orgId, tenantSchema: made.schemaName },
    });
    // "/" goes on to the dashboard; nothing is left to set up.
    expect(seen.landing).toBe('/dashboard');
    expect(seen).toMatchObject({ offers: [], waitingOn: [], openable: 1, lockScreen: 'open' });
  });

  it('does not open the new warehouse for people who have no profile in it yet', async () => {
    const org = await existingOrg();
    await addWmsToPlan(org.orgId);
    const made = await provisionWarehouse(
      platform,
      { tenantDb },
      { orgId: org.orgId, userId: org.owner, warehouse: WAREHOUSE },
    );
    // The starter seed makes one profile: the person who set the warehouse up.
    const tenant = await tenantDb(made.schemaName);
    expect((await tenant.select({ id: users.id }).from(users)).map((row) => row.id)).toEqual([org.owner]);
    expect(
      (await tenant.select({ id: userProfiles.userId }).from(userProfiles)).map((row) => row.id),
    ).toEqual([org.owner]);

    // The org admin is not a warehouse user either: being an admin of the org is not a profile.
    for (const person of [org.admin, org.member]) {
      const seen = await open(org, person);
      expect(seen.session).toEqual({ ok: false, reason: 'no_profile' });
      // The lock screen, which says "Ask an admin for warehouse access" for this answer.
      expect(seen.landing).toBe(LOCKED_PATH);
      // No second setup is offered, and the setup page has nobody waiting.
      expect(seen).toMatchObject({ offers: [], waitingOn: [], openable: 1, lockScreen: 'open' });
      expect(await loadWarehouseAccess(platform, made.schemaName, person, tenantDb)).toEqual({
        ok: false,
        reason: 'no_profile',
      });
    }
    await expect(
      provisionWarehouse(
        platform,
        { tenantDb },
        { orgId: org.orgId, userId: org.admin, warehouse: WAREHOUSE },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
  });
});
