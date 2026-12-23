/**
 * F-162: a printout template limited to some customers is not named, printed or rendered for a
 * person who is assigned to none of them. Through the real route pipeline, for the three routes
 * that take a customer or a template from a person who is not a template designer:
 *
 *  - `GET /api/printouts?typeKeys=...&clientId=...`, the list of the print dialog;
 *  - `POST /api/print` with the picked template;
 *  - `POST /api/printouts/[id]/render`, which a packer may call.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { printoutDefaults, printoutSchema } from '@/lib/grid-defs/admin/printouts';
import * as schema from '@/server/db/schema';
import {
  call,
  closeWorld,
  cookieFor,
  current,
  openWorld,
  removeFilesRoot,
  req,
} from '../foundation-f7/harness';

vi.mock('@/server/api/db', () => {
  const get = async () => current().db;
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});

const ROLE_ID = 'role-template-scope';
const TYPE = 'location-label';
const RECORD = { code: 'A-01-03-2', warehouseCode: 'BNT1' };
const PACKER = ['fulfillment.packing_station.print_packing_slip'];
const DESIGNER = ['settings.printouts_labels.view'];

let admin: string;
let operator: string;
const ids: Record<'open' | 'mine' | 'theirs' | 'both', string> = { open: '', mine: '', theirs: '', both: '' };

/** The operator's one role holds exactly these keys from now on. */
async function hold(keys: readonly string[]): Promise<void> {
  const { db } = current();
  await db.delete(schema.rolePermissions);
  if (keys.length)
    await db
      .insert(schema.rolePermissions)
      .values(keys.map((permission) => ({ roleId: ROLE_ID, permission })));
}

interface Listed {
  readonly id: string;
  readonly name: string;
  readonly clientIds: readonly string[];
}
async function list(cookie: string, clientId?: string) {
  const { GET } = await import('@/app/api/printouts/route');
  const query = `?typeKeys=${TYPE}${clientId === undefined ? '' : `&clientId=${clientId}`}`;
  const made = await call(GET, req('GET', `/api/printouts${query}`, { cookie }));
  return { status: made.status, text: JSON.stringify(made.json), rows: (made.data ?? []) as Listed[] };
}
const mineOnly = (rows: readonly Listed[]) =>
  rows.filter((row) => Object.values(ids).includes(row.id)).map((row) => row.id);

async function print(cookie: string, templateId: string) {
  const { POST } = await import('@/app/api/print/route');
  const body = { typeKey: TYPE, templateId, records: [RECORD], options: { copies: 1 } };
  const made = await call(POST, req('POST', '/api/print', { cookie, body }));
  return { status: made.status, text: JSON.stringify(made.json) };
}

async function render(cookie: string, id: string): Promise<{ status: number; text: string }> {
  const { POST } = await import('@/app/api/printouts/[id]/render/route');
  const response = await POST(
    req('POST', `/api/printouts/${id}/render`, { cookie, body: { orderIds: [] } }),
    {
      params: Promise.resolve({ id }),
    },
  );
  return { status: response.status, text: response.status === 200 ? '' : await response.text() };
}

beforeAll(async () => {
  const w = await openWorld();
  await w.db.insert(schema.roles).values({ id: ROLE_ID, key: 'template-scope', name: 'Template scope' });
  await w.db.insert(schema.userRoles).values({ userId: w.operatorId, roleId: ROLE_ID });
  admin = await cookieFor(w.userId);
  operator = await cookieFor(w.operatorId);
  const { POST } = await import('@/app/api/printouts/route');
  const make = async (name: string, clientIds: readonly string[]) => {
    const body = printoutSchema.parse({
      ...printoutDefaults(TYPE),
      name,
      description: 'Location label',
      allClients: clientIds.length === 0,
      clientIds,
    });
    const made = await call(POST, req('POST', '/api/printouts', { cookie: admin, body }));
    expect(made.status).toBe(201);
    return (made.data as { id: string }).id;
  };
  ids.open = await make('Everyone label', []);
  ids.mine = await make('Mine label', [w.clientId]);
  ids.theirs = await make('Theirs label', [w.otherClientId]);
  ids.both = await make('Both label', [w.clientId, w.otherClientId]);
}, 180_000);
afterAll(() => {
  closeWorld();
  removeFilesRoot();
});

describe('printout templates stay within the caller customers (F-162)', () => {
  it('answers 404 for a customer the person is not assigned to', async () => {
    const w = current();
    await hold([]);
    for (const clientId of [w.otherClientId, 'no-such-client']) {
      const made = await list(operator, clientId);
      expect(made.status).toBe(404);
      expect(made.text).not.toContain('label');
    }
  }, 60_000);

  it('lists only templates open to a customer of the person, and names no other customer', async () => {
    const w = current();
    await hold([]);
    for (const clientId of [w.clientId, undefined, '']) {
      const made = await list(operator, clientId);
      expect(made.status).toBe(200);
      expect(mineOnly(made.rows).sort()).toEqual([ids.open, ids.mine, ids.both].sort());
      expect(made.text).not.toContain('Theirs label');
      expect(made.text).not.toContain(w.otherClientId);
    }
  }, 60_000);

  it('leaves a person who works for every customer as before', async () => {
    const w = current();
    expect(mineOnly((await list(admin)).rows).sort()).toEqual(Object.values(ids).sort());
    const theirs = await list(admin, w.otherClientId);
    expect(mineOnly(theirs.rows).sort()).toEqual([ids.open, ids.theirs, ids.both].sort());
    expect((await print(admin, ids.theirs)).status).toBe(201);
  }, 60_000);

  it('prints with a template of their own customer and not with one of another customer', async () => {
    await hold([]);
    for (const id of [ids.open, ids.mine, ids.both]) expect((await print(operator, id)).status).toBe(201);
    const refused = await print(operator, ids.theirs);
    expect(refused.status).toBe(404);
    expect(refused.text).not.toContain('Theirs label');
    // The same answer as for an id that does not exist.
    expect((await print(operator, '00000000-0000-4000-8000-000000000000')).status).toBe(404);
  }, 60_000);

  it('renders the same way for a packer, and every template for a template designer', async () => {
    await hold(PACKER);
    expect((await render(operator, ids.mine)).status).toBe(200);
    const refused = await render(operator, ids.theirs);
    expect(refused.status).toBe(404);
    expect(refused.text).not.toContain('Theirs label');
    await hold(DESIGNER);
    expect((await render(operator, ids.theirs)).status).toBe(200);
  }, 60_000);
});
