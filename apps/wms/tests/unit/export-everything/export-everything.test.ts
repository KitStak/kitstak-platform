/**
 * "Export everything" (T-26, LIFE-04) on a real (in-memory PGlite) database with the committed
 * migrations: the archive holds the session org's rows and none of another org's, only a full
 * access admin may download it, and a view only org can still export while a locked one cannot.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { member, organization, user, userProfiles } from '@kitstak/db/schema';
import {
  clearEntitlementsCache,
  revokeModule,
  setEntitlement,
  type EntitlementsDb,
} from '@kitstak/entitlements';
import type { AppDb } from '@/server/api/db';
import { auditLog, companySettings, customers, entityTags, tags, users } from '@/server/db/schema';
import { dbAll, dbRun } from '@/server/db/sql';
import { buildTenantDb } from '@/server/db/tenant';
import { writeEverything } from '@/server/exports/everything/export-everything';
import { EXCLUDED_TABLES, EXPORT_TABLES, exportColumnsOf } from '@/server/exports/everything/tables';
import { applyTenantMigrations } from '@/server/tenancy/migrations';
import { provisionWarehouse } from '@/server/tenancy/provision';
import { collector, readZip } from '../../setup/read-zip';
import { assignRole, seededDb, type SeededDb } from '../foundation-f3/fixtures';

let current: SeededDb;
vi.mock('@/server/api/db', () => {
  const get = async (): Promise<AppDb> => current.db;
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});

const { ensurePlatformOrg } = await import('@/server/auth/credentials');
const { signInCookieForUser, forgetSignInCookies } = await import('../../setup/auth-session');
const route = await import('@/app/api/exports/everything.zip/route');

/** The shape `encryptCredentials` writes (src/server/integrations/crypto.ts). */
const SEALED = `v1.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(48)}`;

const BASE = 'http://localhost:3000';
const PATH = '/api/exports/everything.zip';

/** The header "Working context" selection, as the cookies the browser sends. */
interface Selection {
  readonly warehouseId?: string;
  readonly clientId?: string;
}

function request(cookie?: string, selection: Selection = {}): NextRequest {
  const headers = new Headers({ host: 'localhost:3000', origin: BASE });
  const cookies = [
    cookie,
    selection.warehouseId && `ks_ctx_wh=${selection.warehouseId}`,
    selection.clientId && `ks_ctx_client=${selection.clientId}`,
  ].filter(Boolean);
  if (cookies.length) headers.set('cookie', cookies.join('; '));
  return new NextRequest(`${BASE}${PATH}`, { method: 'GET', headers });
}

async function archive(db: AppDb, options: Partial<Parameters<typeof writeEverything>[2]> = {}) {
  const out = collector();
  const summary = await writeEverything(db, out.sink, { madeBy: 'test@example.invalid', ...options });
  return { summary, files: readZip(out.bytes()) };
}

async function addCustomer(db: AppDb, clientId: string, lastName: string, firstName = 'Pat'): Promise<void> {
  await db.insert(customers).values({
    clientId,
    firstName,
    lastName,
    email: `${lastName.toLowerCase()}@example.invalid`,
    phone: '1',
  });
}

beforeEach(async () => {
  current = await seededDb();
  clearEntitlementsCache();
}, 180_000);

afterEach(async () => {
  vi.unstubAllEnvs();
  clearEntitlementsCache();
  forgetSignInCookies(current.db);
  const schemas = await dbAll<{ s: string }>(
    current.db,
    sql`SELECT nspname AS s FROM pg_namespace WHERE nspname ~ '^wms_[0-9a-f]{32}$'`,
  );
  for (const { s } of schemas) await current.pg.exec(`DROP SCHEMA "${s}" CASCADE`);
  await current.close();
});

describe('the table list against the migrated database', () => {
  it('names every table of the warehouse schema: exported, or left out with a reason', async () => {
    // Every migration stream, so a table made by plain SQL counts as much as one in the schema file.
    await applyTenantMigrations(current.db);
    const rows = await dbAll<{ name: string }>(
      current.db,
      sql`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'wms' ORDER BY 1`,
    );
    const inDatabase = rows.map((r) => r.name);
    const listed = [...EXPORT_TABLES.map((t) => exportColumnsOf(t).name), ...Object.keys(EXCLUDED_TABLES)];
    expect(inDatabase.filter((name) => !listed.includes(name))).toEqual([]);
    expect(listed.filter((name) => !inDatabase.includes(name))).toEqual([]);
  }, 60_000);

  it('exports every column of the two tables the schema file does not define', async () => {
    for (const file of ['end_of_day_auto_close_rules.csv', 'packing_in_progress.csv']) {
      const { name, columns } = exportColumnsOf(EXPORT_TABLES.find((t) => t.file === file)!);
      const rows = await dbAll<{ name: string }>(
        current.db,
        sql`SELECT column_name AS name FROM information_schema.columns
            WHERE table_schema = 'wms' AND table_name = ${name} ORDER BY ordinal_position`,
      );
      expect(Object.keys(columns), name).toEqual(rows.map((r) => r.name));
    }
  }, 60_000);
});

describe('writeEverything', () => {
  it('holds end of day auto close rules and packing in progress (F-148)', async () => {
    const at = '2026-12-23T09:00:00.000Z';
    const state = JSON.stringify({ boxes: [{ seq: 1, items: { line1: 3 } }], active: 0 });
    await dbRun(
      current.db,
      sql`INSERT INTO wms.eod_auto_close_rules (id, warehouse_id, carrier_connection_id, cutoff_time, updated_at, updated_by)
          VALUES ('rule1', ${current.ids.wh1}, 'setup1', '17:30', ${at}, ${current.ids.admin})`,
    );
    await dbRun(
      current.db,
      sql`INSERT INTO wms.pack_drafts (order_id, station_id, state, updated_by, updated_at)
          VALUES ('order1', 'station1', ${state}, ${current.ids.admin}, ${at})`,
    );
    const { files } = await archive(current.db);
    const body = (name: string) => files.get(name)!.trim().split('\r\n').slice(1);
    expect(body('end_of_day_auto_close_rules.csv')).toEqual([
      `rule1,${current.ids.wh1},setup1,17:30,1,,,,${at},${current.ids.admin}`,
    ]);
    expect(body('packing_in_progress.csv')).toEqual([
      `order1,station1,"${state.replaceAll('"', '""')}",${current.ids.admin},${at}`,
    ]);
  }, 60_000);

  it('holds one CSV per listed table plus README.txt, with this warehouse rows', async () => {
    await addCustomer(current.db, current.ids.c1, 'Rivera');
    await addCustomer(current.db, current.ids.c1, '=HYPERLINK("http://x")', 'Eve, "the" tester');
    await current.db.insert(companySettings).values({
      displayName: 'Acme',
      fullName: 'Acme Inc',
      defaults: {
        currency: 'USD',
        mail: { transport: 'smtp', host: 'smtp.example.invalid', username: 'ada', secret: SEALED },
      } as never,
    });
    const { summary, files } = await archive(current.db);

    expect([...files.keys()]).toEqual([...EXPORT_TABLES.map((t) => t.file), 'README.txt']);
    expect(summary.complete).toBe(true);
    for (const text of files.values())
      if (text !== files.get('README.txt')) expect(text.startsWith('\uFEFF')).toBe(true);

    const customersCsv = files.get('customers.csv')!;
    expect(customersCsv.split('\r\n')[0]).toBe(
      '\uFEFFid,client_id,first_name,last_name,email,phone,is_active,created_at,created_by,updated_at,updated_by,version',
    );
    expect(customersCsv).toContain(',Pat,Rivera,');
    // Formula text is neutralised; commas and quotes are quoted.
    expect(customersCsv).toContain(',"Eve, ""the"" tester","\'=HYPERLINK(""http://x"")",');
    expect(files.get('warehouses.csv')).toContain('Dallas');
    expect(files.get('clients.csv')).toContain('Acme');

    // People are listed without anything that signs them in.
    const usersCsv = files.get('users.csv')!;
    expect(usersCsv).toContain('admin@kitstak.io');
    expect(usersCsv.split('\r\n')[0]).not.toMatch(/password|session|locked/);
    const [admin] = await current.db.select().from(users).where(eq(users.id, current.ids.admin));
    for (const text of files.values()) expect(text).not.toContain(admin!.passwordHash);

    // The mail password lives sealed inside the company defaults JSON: it stays behind.
    const company = files.get('company_settings.csv')!;
    expect(company).toContain('smtp.example.invalid');
    expect(company).not.toContain('secret');
    for (const text of files.values()) expect(text).not.toContain(SEALED);

    const readme = files.get('README.txt')!;
    expect(readme).toContain('customers.csv · Customers · 2 rows');
    expect(readme).toContain('This export is complete');
    expect(readme).toContain('Made by: test@example.invalid');
  }, 60_000);

  it('pages by primary key, single and composite, without losing or repeating a row', async () => {
    for (let i = 0; i < 7; i += 1) await addCustomer(current.db, current.ids.c1, `Name${i}`);
    const tagIds = Array.from({ length: 3 }, () => randomUUID());
    await current.db.insert(tags).values(tagIds.map((id, i) => ({ id, name: `tag ${i}`, color: 'blue' })));
    const links = tagIds.flatMap((tagId) =>
      ['order', 'product'].flatMap((entityType) =>
        ['e1', 'e2'].map((entityId) => ({ tagId, entityType, entityId })),
      ),
    );
    await current.db.insert(entityTags).values(links);

    const tables = EXPORT_TABLES.filter((t) => ['customers.csv', 'tag_links.csv'].includes(t.file));
    const { summary, files } = await archive(current.db, { tables, pageRows: 2 });
    expect(summary.files.map((f) => [f.file, f.rows, f.state])).toEqual([
      ['customers.csv', 7, 'complete'],
      ['tag_links.csv', 12, 'complete'],
    ]);
    const body = (name: string) => files.get(name)!.trim().split('\r\n').slice(1);
    const names = body('customers.csv').map((line) => line.split(',')[3]);
    expect([...names].sort()).toEqual(Array.from({ length: 7 }, (_, i) => `Name${i}`));
    const keys = body('tag_links.csv').map((line) => line.split(',').slice(0, 3).join('|'));
    expect(new Set(keys).size).toBe(12);
    expect([...keys].sort()).toEqual(links.map((l) => `${l.tagId}|${l.entityType}|${l.entityId}`).sort());
  }, 60_000);

  it('says so in README.txt when a limit stops the export', async () => {
    for (let i = 0; i < 5; i += 1) await addCustomer(current.db, current.ids.c1, `Name${i}`);
    const tables = EXPORT_TABLES.filter((t) =>
      ['warehouses.csv', 'customers.csv', 'vendors.csv'].includes(t.file),
    );
    // Reading time is already over: each file stops after its first full page.
    const { summary, files } = await archive(current.db, { tables, pageRows: 2, maxMs: -1 });
    expect(summary.complete).toBe(false);
    expect(summary.files.map((f) => f.state)).toEqual(['cut', 'skipped', 'skipped']);
    expect([...files.keys()]).toEqual(['warehouses.csv', 'README.txt']);
    const readme = files.get('README.txt')!;
    expect(readme).toContain('THIS EXPORT IS NOT COMPLETE.');
    expect(readme).toContain('warehouses.csv · Warehouses · CUT SHORT after 2 rows');
    expect(readme).toContain('customers.csv · Customers · NOT EXPORTED');
  }, 60_000);

  it('closes a table that cannot be read to its end, names it and goes on (F-138)', async () => {
    for (let i = 0; i < 5; i += 1) await addCustomer(current.db, current.ids.c1, `Name${i}`);
    const tables = EXPORT_TABLES.filter((t) =>
      ['warehouses.csv', 'customers.csv', 'vendors.csv'].includes(t.file),
    );
    let pages = 0;
    const failing = new Proxy(current.db, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key, target);
        if (key !== 'select') return typeof value === 'function' ? value.bind(target) : value;
        return (...args: Parameters<typeof target.select>) => {
          const builder = target.select(...args);
          const from = builder.from.bind(builder) as (table: unknown) => unknown;
          return Object.assign(builder, {
            from: (table: unknown) => {
              if (table === customers && (pages += 1) === 2) throw new Error('read failed in the test');
              return from(table);
            },
          });
        };
      },
    });
    const onFileError = vi.fn();
    const { summary, files } = await archive(failing, { tables, pageRows: 2, onFileError });
    expect(summary.complete).toBe(false);
    expect(Object.fromEntries(summary.files.map((f) => [f.file, f.state]))).toEqual({
      'warehouses.csv': 'complete',
      'customers.csv': 'failed',
      'vendors.csv': 'complete',
    });
    // `archive` reads the ZIP back, so it opens and every entry is whole.
    expect(files.get('customers.csv')!.trim().split('\r\n')).toHaveLength(1 + 2);
    expect(files.has('vendors.csv')).toBe(true);
    const readme = files.get('README.txt')!;
    expect(readme).toContain('THIS EXPORT IS NOT COMPLETE.');
    expect(readme).toContain('customers.csv · Customers · NOT COMPLETE because of an error, holds 2 rows');
    expect(readme).not.toMatch(/3\.5 GB|[\u2013\u2014]|--/);
    expect(onFileError).toHaveBeenCalledExactlyOnceWith('customers.csv', expect.any(Error));
  }, 60_000);

  it('holds the rows of the session org and none of another org', async () => {
    await ensurePlatformOrg(current.db);
    const orgId = randomUUID();
    const ownerId = randomUUID();
    await current.db
      .insert(organization)
      .values({ id: orgId, name: 'Other Inc', slug: 'other', createdAt: new Date() });
    await current.db.insert(user).values({
      id: ownerId,
      name: 'Olive Other',
      email: 'olive@other.example',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await current.db.insert(member).values({
      id: randomUUID(),
      organizationId: orgId,
      userId: ownerId,
      role: 'owner',
      createdAt: new Date(),
    });
    const tenants = new Map<string, AppDb>();
    const tenantDb = async (name: string): Promise<AppDb> => {
      const known = tenants.get(name);
      if (known) return known;
      const built = await buildTenantDb({ kind: 'pglite', client: current.pg }, name);
      tenants.set(name, built);
      return built;
    };
    const provisioned = await provisionWarehouse(
      current.db,
      { tenantDb },
      {
        orgId,
        userId: ownerId,
        warehouse: {
          name: 'Other Main',
          code: 'OTHR1',
          addressLine: '100 Dock St',
          city: 'Austin',
          state: 'TX',
          postalCode: '73301',
          country: 'United States',
          contactName: 'Olive Other',
          contactPhone: '512-555-0100',
          timezone: 'America/Chicago',
        },
      },
    );
    const other = await tenantDb(provisioned.schemaName);
    const [otherClient] = await dbAll<{ id: string }>(other, sql`SELECT id FROM clients LIMIT 1`);
    const otherClientId =
      otherClient?.id ??
      (
        await dbAll<{ id: string }>(
          other,
          sql`INSERT INTO clients (id, code, name, contact_name, contact_email, phone, billing_plan, status, created_at, updated_at)
              VALUES (${randomUUID()}, 'OC', 'Other Client', 'O', 'o@other.example', '1', 'monthly', 'Active', now()::text, now()::text)
              RETURNING id`,
        )
      )[0]!.id;
    await addCustomer(other, otherClientId, 'OtherOrgOnly');
    await addCustomer(current.db, current.ids.c1, 'PlatformOrgOnly');

    const mine = await archive(current.db);
    const theirs = await archive(other);
    const all = (files: Map<string, string>) => [...files.values()].join('\n');

    expect(mine.files.get('customers.csv')).toContain('PlatformOrgOnly');
    expect(all(mine.files)).not.toContain('OtherOrgOnly');
    expect(all(mine.files)).not.toContain('Other Main');
    expect(all(mine.files)).not.toContain('olive@other.example');

    expect(theirs.files.get('customers.csv')).toContain('OtherOrgOnly');
    expect(theirs.files.get('warehouses.csv')).toContain('Other Main');
    expect(all(theirs.files)).not.toContain('PlatformOrgOnly');
    expect(all(theirs.files)).not.toContain('Dallas');
    expect(all(theirs.files)).not.toContain('admin@kitstak.io');
  }, 120_000);
});

describe('GET /api/exports/everything.zip', () => {
  const entitlementsDb = (): EntitlementsDb => current.db as unknown as EntitlementsDb;

  /** A free trial that ended yesterday: the WMS is view only (docs/billing/SPEC.md P14). */
  async function endTrial(orgId: string): Promise<void> {
    await setEntitlement(entitlementsDb(), {
      orgId,
      module: 'wms',
      status: 'trialing',
      source: 'trial',
      periodEnd: new Date(Date.now() - 24 * 60 * 60 * 1000),
      seats: null,
      stripeSubscriptionId: null,
      stripePriceId: null,
    });
    clearEntitlementsCache();
  }

  it('sends an admin the ZIP as a download that is never cached, and records it', async () => {
    await addCustomer(current.db, current.ids.c1, 'Rivera');
    const cookie = await signInCookieForUser(current.db, current.ids.admin);
    const response = await route.GET(request(cookie));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/zip');
    expect(response.headers.get('content-disposition')).toMatch(
      /^attachment; filename="kitstak-wms-export-\d{4}-\d{2}-\d{2}\.zip"$/,
    );
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    const files = readZip(new Uint8Array(await response.arrayBuffer()));
    expect(files.get('customers.csv')).toContain('Rivera');
    expect(files.get('README.txt')).toContain('Made by: admin@kitstak.io');

    const audits = await current.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'data.export_everything'));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ userId: current.ids.admin, outcome: 'success' });
  }, 60_000);

  it('refuses a signed out request and people without the admin right with 401 and 403', async () => {
    expect((await route.GET(request())).status).toBe(401);
    for (const id of [current.ids.viewer, current.ids.operator]) {
      const response = await route.GET(request(await signInCookieForUser(current.db, id)));
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ success: false, code: 'FORBIDDEN' });
    }
  }, 60_000);

  it('refuses a person who holds the settings right but does not see all of the data', async () => {
    // The company settings right through a role, on a profile that is not the admin role.
    await assignRole(current, current.ids.operator, 'settings-editor', ['settings.company_settings.update']);
    const response = await route.GET(request(await signInCookieForUser(current.db, current.ids.operator)));
    expect(response.status).toBe(403);
    expect(response.headers.get('content-type')).toContain('application/json');
  }, 60_000);

  it('view only: the export still works. Locked: it does not', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    const orgId = await ensurePlatformOrg(current.db);
    await addCustomer(current.db, current.ids.c1, 'Rivera');
    await endTrial(orgId);
    const cookie = await signInCookieForUser(current.db, current.ids.admin);

    const viewOnly = await route.GET(request(cookie));
    expect(viewOnly.status).toBe(200);
    const files = readZip(new Uint8Array(await viewOnly.arrayBuffer()));
    expect(files.get('customers.csv')).toContain('Rivera');
    // Still view only for everyone else's purposes: a person without the right stays refused.
    const viewer = await route.GET(request(await signInCookieForUser(current.db, current.ids.viewer)));
    expect(viewer.status).toBe(403);

    await revokeModule(entitlementsDb(), orgId, 'wms');
    clearEntitlementsCache();
    const locked = await route.GET(request(cookie));
    expect(locked.status).toBe(402);
    expect(await locked.json()).toMatchObject({ success: false, code: 'ENTITLEMENT_MISSING' });
  }, 60_000);

  /**
   * The archive is the whole warehouse, so the rule reads what the person is granted. What they
   * have selected in the header neither refuses a full access admin nor lets anyone else in.
   */
  describe.each(['local', 'core'] as const)('with a working context selected (%s roles)', (mode) => {
    const selections = (): readonly Selection[] => [
      {},
      { warehouseId: current.ids.wh1 },
      { clientId: current.ids.c1 },
      { warehouseId: current.ids.wh1, clientId: current.ids.c1 },
    ];

    /** Gives the seeded admin the Core admin role over `scopes`, replacing any earlier grant. */
    async function grantCoreAdmin(scopes: Record<'warehouse' | 'client', 'all' | readonly string[]>) {
      await current.pg.query("DELETE FROM core.member_roles WHERE user_id=$1 AND app='wms'", [
        current.ids.admin,
      ]);
      await current.pg.query(
        `INSERT INTO core.member_roles(org_id,user_id,app,template,scopes)
         SELECT organization_id,user_id,'wms','wms.admin',$2 FROM core.member WHERE user_id=$1`,
        [current.ids.admin, scopes],
      );
    }

    async function signInAdmin(): Promise<string> {
      const cookie = await signInCookieForUser(current.db, current.ids.admin);
      if (mode === 'core') {
        await current.pg.exec(readFileSync('../../packages/db/drizzle/0022_core_roles.sql', 'utf8'));
        await grantCoreAdmin({ warehouse: 'all', client: 'all' });
        vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'wms');
      }
      return cookie;
    }

    async function statuses(cookie: string): Promise<number[]> {
      const seen: number[] = [];
      for (const selection of selections()) {
        const response = await route.GET(request(cookie, selection));
        await response.arrayBuffer();
        seen.push(response.status);
      }
      return seen;
    }

    it('lets a full access admin export whatever is selected, and the archive is still whole', async () => {
      await addCustomer(current.db, current.ids.c1, 'Rivera');
      await addCustomer(current.db, current.ids.c2, 'Okafor');
      const cookie = await signInAdmin();
      expect(await statuses(cookie)).toEqual([200, 200, 200, 200]);

      const narrowed = { warehouseId: current.ids.wh1, clientId: current.ids.c1 };
      const response = await route.GET(request(cookie, narrowed));
      const files = readZip(new Uint8Array(await response.arrayBuffer()));
      expect(files.get('customers.csv')).toContain('Rivera');
      expect(files.get('customers.csv')).toContain('Okafor');
      expect(files.get('warehouses.csv')).toContain('Dallas');
      expect(files.get('warehouses.csv')).toContain('Reno');
    }, 120_000);

    it('still refuses an admin limited to some clients, selected or not', async () => {
      const cookie = await signInAdmin();
      if (mode === 'core') await grantCoreAdmin({ warehouse: 'all', client: [current.ids.c1] });
      else
        await current.db
          .update(userProfiles)
          .set({ allClients: false })
          .where(eq(userProfiles.userId, current.ids.admin));
      expect(await statuses(cookie)).toEqual([403, 403, 403, 403]);
    }, 120_000);

    // Without Core roles the admin role reaches every warehouse by rule, so this is a Core case.
    it.runIf(mode === 'core')(
      'still refuses an admin limited to some warehouses, selected or not',
      async () => {
        const cookie = await signInAdmin();
        // Selecting the one warehouse they hold makes them admin of all that is selected.
        await grantCoreAdmin({ warehouse: [current.ids.wh1], client: 'all' });
        expect(await statuses(cookie)).toEqual([403, 403, 403, 403]);
        const outside = await route.GET(request(cookie, { warehouseId: current.ids.wh2 }));
        expect(outside.status).toBe(403);
      },
      120_000,
    );

    it('still refuses people who are not admins when a working context is selected', async () => {
      await signInAdmin();
      for (const id of [current.ids.viewer, current.ids.operator]) {
        const cookie = await signInCookieForUser(current.db, id);
        expect(await statuses(cookie)).toEqual([403, 403, 403, 403]);
      }
    }, 120_000);
  });
});
