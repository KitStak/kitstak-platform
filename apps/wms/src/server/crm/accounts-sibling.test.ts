/**
 * CRM inside the WMS under the sibling rule (CR-4, F-127): the accounts linked to a client are a
 * read, so a view only CRM still shows them, read only. The pickers (search and the "start from"
 * prefill) and the link itself are writes and need CRM at full access; a locked CRM is off.
 */
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@/server/api/db';
import type { AuthContext } from '@/server/auth/context';

type Access = 'full' | 'read_only' | 'locked';
const mocks = vi.hoisted(() => ({ access: 'full' as Access, writes: [] as string[] }));

vi.mock('@/server/auth/credentials', () => ({
  warehouseOrgId: async () => '11111111-1111-4111-8111-111111111111',
}));
vi.mock('@/server/auth/scope', () => ({ assertInScope: () => undefined, hasClient: () => true }));
vi.mock('@/server/auth/entitlements', async () => {
  const { siblingLevel } = await import('@kitstak/entitlements/sibling');
  return {
    wmsSiblingLevel: async (_db: unknown, _org: string, _module: string, use: 'read' | 'write') =>
      siblingLevel(mocks.access, use),
  };
});

const { CRM_VIEW_ONLY_MESSAGE, getClientCrm, linkCrmAccount, searchCrmAccounts } = await import('./accounts');

const CLIENT = '22222222-2222-4222-8222-222222222222';
const ITEM = '33333333-3333-4333-8333-333333333333';
const BOARD = '44444444-4444-4444-8444-444444444444';
const dialect = new PgDialect();
const account = { id: ITEM, board_id: BOARD, name: 'Glow Co.', linked_client_id: CLIENT };

function fakeDb(pairExists = true, role: string | null = 'owner'): AppDb {
  const execute = async (statement: SQL) => {
    const { sql } = dialect.sqlToQuery(statement);
    if (/^\s*(delete|insert)/i.test(sql)) {
      mocks.writes.push(sql);
      return { rows: [] };
    }
    if (sql.includes('for update of i for share of b,c')) return { rows: pairExists ? [{ id: ITEM }] : [] };
    if (/to_regclass\('crm\.customer_links'\)/.test(sql)) return { rows: [{ ok: true }] };
    if (/^select metadata from core\.organization/.test(sql)) return { rows: [{ metadata: null }] };
    if (/from core\.organization o/.test(sql)) return { rows: [{ slug: 'acme', member: true }] };
    if (/^select core_customer_id::text as id from \(select .* from crm\.customer_links/.test(sql))
      return { rows: [{ id: CLIENT }] };
    if (/^select role from core\.member/.test(sql)) return { rows: role ? [{ role }] : [] };
    if (/from core\.customers/.test(sql)) return { rows: [{ id: CLIENT }] };
    if (/select i\.id::text as id, i\.board_id::text as board_id from \(select .*?from crm\.items/.test(sql))
      return { rows: [{ id: ITEM, board_id: BOARD }] };
    if (/from crm\.items where org_id=.*?\) i join \(select .*?from crm\.boards where org_id ?=/.test(sql))
      return { rows: [account] };
    throw new Error(`unexpected statement: ${sql}`);
  };
  const db = {
    execute,
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [{ id: CLIENT, name: 'Glow' }] }) }),
    }),
    transaction: async (run: (tx: unknown) => Promise<unknown>) => run({ execute }),
  };
  return db as unknown as AppDb;
}

const auth = { user: { id: '55555555-5555-4555-8555-555555555555' }, scope: {} } as unknown as AuthContext;

describe('CRM accounts by CRM access', () => {
  beforeEach(() => {
    mocks.access = 'full';
    mocks.writes = [];
  });

  it('a full CRM shows the linked accounts, searches and links', async () => {
    const crm = await getClientCrm(fakeDb(), auth, CLIENT);
    expect(crm).toMatchObject({ available: true, readOnly: false });
    expect(crm.accounts.map((a) => a.name)).toEqual(['Glow Co.']);
    expect((await searchCrmAccounts(fakeDb(), auth, 'glow')).available).toBe(true);
    await linkCrmAccount(fakeDb(), auth, CLIENT, ITEM);
    expect(mocks.writes).toHaveLength(2);
  });

  it('does not replace the link if the locked pair disappeared after preflight', async () => {
    await expect(linkCrmAccount(fakeDb(false), auth, CLIENT, ITEM)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(mocks.writes).toEqual([]);
  });

  it('a view only CRM still shows the linked accounts, read only (AF-18)', async () => {
    mocks.access = 'read_only';
    const crm = await getClientCrm(fakeDb(), auth, CLIENT);
    expect(crm).toMatchObject({ available: true, readOnly: true });
    expect(crm.accounts.map((a) => a.name)).toEqual(['Glow Co.']);
  });

  it('a view only CRM offers no picker and refuses a link, saying why', async () => {
    mocks.access = 'read_only';
    expect(await searchCrmAccounts(fakeDb(), auth, 'glow')).toMatchObject({ available: false, accounts: [] });
    expect(await searchCrmAccounts(fakeDb(), auth, '', ITEM)).toMatchObject({ available: false });
    await expect(linkCrmAccount(fakeDb(), auth, CLIENT, ITEM)).rejects.toMatchObject({
      message: CRM_VIEW_ONLY_MESSAGE,
    });
    expect(mocks.writes).toEqual([]);
  });

  it('a person with no CRM membership gets no accounts and cannot link', async () => {
    const db = () => fakeDb(true, 'deactivated:owner');
    expect(await getClientCrm(db(), auth, CLIENT)).toMatchObject({ available: false, accounts: [] });
    expect(await searchCrmAccounts(db(), auth, 'glow')).toMatchObject({ available: false, accounts: [] });
    await expect(linkCrmAccount(db(), auth, CLIENT, ITEM)).rejects.toThrow('not available');
    expect(mocks.writes).toEqual([]);
  });

  it('a locked CRM hides the accounts and refuses a link', async () => {
    mocks.access = 'locked';
    expect(await getClientCrm(fakeDb(), auth, CLIENT)).toEqual({
      available: false,
      readOnly: false,
      crmUrl: expect.any(String),
      accounts: [],
    });
    await expect(linkCrmAccount(fakeDb(), auth, CLIENT, ITEM)).rejects.toMatchObject({
      message: 'KitStak CRM is not available for this organization.',
    });
    expect(mocks.writes).toEqual([]);
  });
});
