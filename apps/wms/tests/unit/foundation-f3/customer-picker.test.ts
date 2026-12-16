import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { NAMES } from '@kitstak/permissions/apps/wms';
import type { AppDb } from '@/server/api/db';
import { customers, userClients } from '@/server/db/schema';
import { CLIENT_ROLE_PERMISSIONS } from '@/server/db/seed/access';
import { assignRole, seededDb, type SeededDb } from './fixtures';
import { forgetSignInCookies, signInCookieForUser } from '../../setup/auth-session';

let fixture: SeededDb;
vi.mock('@/server/api/db', () => {
  const get = async (): Promise<AppDb> => fixture.db;
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});
const { GET } = await import('@/app/api/pickers/customers/route');
const { GET: orders } = await import('@/app/api/pickers/orders/route');
const roleId = randomUUID();
let cookie: string;

beforeAll(async () => {
  vi.stubEnv('KITSTAK_CORE_ROLE_APPS', '');
  fixture = await seededDb();
  const { db, ids, pg } = fixture;
  await db.insert(customers).values([
    {
      id: 'own',
      clientId: ids.c1,
      firstName: 'One',
      lastName: 'Buyer',
      email: 'one@example.test',
      phone: '1',
    },
    {
      id: 'other',
      clientId: ids.c2,
      firstName: 'Two',
      lastName: 'Buyer',
      email: 'two@example.test',
      phone: '2',
    },
  ]);
  // The Client seed pairs a legacy viewer profile with a narrower assigned role.
  await assignRole(fixture, ids.viewer, 'client', CLIENT_ROLE_PERMISSIONS);
  cookie = await signInCookieForUser(db, ids.viewer);
  await pg.exec(readFileSync('../../packages/db/drizzle/0022_core_roles.sql', 'utf8'));
  await pg.query(
    `insert into core.roles(id, org_id, app, label)
      select $1,organization_id,'wms','Client' from core.member where user_id=$2`,
    [roleId, ids.viewer],
  );
  await pg.query(
    `insert into core.role_permissions(role_id,permission,effect)
      select $1,unnest($2::text[]),'grant'`,
    [roleId, CLIENT_ROLE_PERMISSIONS.map((k) => NAMES[k])],
  );
  await pg.query(
    `insert into core.member_roles(org_id,user_id,app,role_id,scopes)
      select organization_id,user_id,'wms',$1,$2 from core.member where user_id=$3`,
    [roleId, { warehouse: [ids.wh1], client: [ids.c1] }, ids.viewer],
  );
}, 90_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  if (fixture) {
    forgetSignInCookies(fixture.db);
    await fixture.close();
  }
});

function pick(query = '') {
  return GET(
    new NextRequest('http://localhost:3000/api/pickers/customers' + query, {
      headers: { cookie, host: 'localhost:3000' },
    }),
  );
}

it.each(['local', 'core'])(
  'requires Customers view inside the assigned client despite shipment order access (%s roles)',
  async (mode) => {
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', mode === 'core' ? 'wms' : '');
    expect(CLIENT_ROLE_PERMISSIONS).toContain('fulfillment.shipment_orders.view');
    expect(CLIENT_ROLE_PERMISSIONS).not.toContain('settings.customers.view');
    const control = await orders(
      new NextRequest('http://localhost:3000/api/pickers/orders', {
        headers: { cookie, host: 'localhost:3000' },
      }),
    );
    expect(control.status).toBe(200);
    for (const query of ['', '?clientId=c-1&q=one%40example.test', '?ids=own,other&includeInactive=true']) {
      const response = await pick(query);
      expect(response.status).toBe(403);
      const result = await response.json();
      expect(result).toMatchObject({ success: false, code: 'FORBIDDEN' });
      expect(result).not.toHaveProperty('data');
    }
  },
);

it('limits email search and ID resolution to the Core client grant and observes revocation on the same session', async () => {
  vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'wms');
  const { db, ids, pg } = fixture;
  // The local profile now covers both clients. Core still grants only client one.
  await db.insert(userClients).values({ userId: ids.viewer, clientId: ids.c2 });
  await pg.query(
    "insert into core.role_permissions(role_id,permission,effect) values($1,'wms.customers.view','grant')",
    [roleId],
  );
  for (const query of ['', '?q=one%40example.test', '?ids=own,other']) {
    const response = await pick(query);
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual([
      { id: 'own', label: 'One Buyer', sublabel: 'one@example.test', meta: { clientId: ids.c1 } },
    ]);
  }
  expect((await (await pick('?q=two%40example.test')).json()).data).toEqual([]);
  expect((await pick('?clientId=c-2')).status).toBe(400);
  await pg.query("delete from core.role_permissions where role_id=$1 and permission='wms.customers.view'", [
    roleId,
  ]);
  expect((await pick('?ids=own')).status).toBe(403);
});
