/**
 * F-262: linking a client to a CRM account leaves its own row in the audit log, and a refused link leaves none.
 * The link itself is tested on the real database in `client-reads.db.test.ts`, so it is supplied here.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { auditLog } from '@/server/db/schema';
import type { AppDb } from '@/server/api/db';
import { seededDb, type SeededDb } from '../foundation-f3/fixtures';

vi.mock('@kitstak/db/forbidden', () => ({ auditForbidden: async () => undefined }));
let current: SeededDb;
vi.mock('@/server/api/db', () => {
  const get = async (): Promise<AppDb> => current.db;
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});
const link = vi.fn();
vi.mock('@/server/crm/accounts', async (original) => ({
  ...(await original<typeof import('@/server/crm/accounts')>()),
  linkCrmAccount: link,
}));

const { signInCookieForUser, forgetSignInCookies } = await import('../../setup/auth-session');
const { POST } = await import('@/app/api/clients/[id]/crm/route');

const BASE = 'http://localhost:3000';
const CLIENT = '11111111-1111-4111-8111-111111111111';
const ITEM = '22222222-2222-4222-8222-222222222222';

async function send(userId: string) {
  const cookie = await signInCookieForUser(current.db, userId);
  const request = new NextRequest(`${BASE}/api/clients/${CLIENT}/crm`, {
    method: 'POST',
    headers: new Headers({
      host: 'localhost:3000',
      origin: BASE,
      cookie,
      'content-type': 'application/json',
      'x-requested-with': 'fetch',
    }),
    body: JSON.stringify({ itemId: ITEM }),
  });
  return (await POST(request, { params: Promise.resolve({ id: CLIENT }) })).status;
}
const rows = () => current.db.select().from(auditLog).where(eq(auditLog.action, 'client.crm_linked'));

beforeEach(async () => {
  current = await seededDb();
  link.mockReset().mockResolvedValue({ linked: true });
});
afterEach(async () => {
  forgetSignInCookies(current.db);
  await current.close();
});

it('records who linked which account to which client', { timeout: 120_000 }, async () => {
  expect(await send(current.ids.viewer)).toBe(403);
  expect(await rows()).toEqual([]);
  expect(await send(current.ids.admin)).toBe(200);
  const [row, ...more] = await rows();
  expect(more).toEqual([]);
  expect(row).toMatchObject({ entity: 'client', entityId: CLIENT, userId: current.ids.admin });
  expect(String(row!.detail)).toContain(ITEM);
});
