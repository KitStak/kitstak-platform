/**
 * F-162: a printout template limited to some customers is not named, printed or rendered for a
 * person who is assigned to none of them. Through the real route pipeline, for the three routes
 * that take a customer or a template from a person who is not a template designer:
 *
 *  - `GET /api/printouts?typeKeys=...&clientId=...`, the list of the print dialog;
 *  - `POST /api/print` with the picked template;
 *  - `POST /api/printouts/[id]/render`, which a packer may call.
 *
 * F-169: `GET /api/printouts/[id]/change-log` follows the same rule, and names only the reader's
 * customers in the history of a template that several customers share.
 *
 * F-171: `GET /api/audit` names a template to its reader by the same rule.
 *
 * F-172: the rule holds for template designers too. They read a template open to one of their
 * customers, and change, copy or delete it only when every customer it is open to is theirs.
 */
import { eq } from 'drizzle-orm';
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
const LOG_READER = ['settings.printouts_labels.change_log'];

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

  it('gives a person with no customer only the templates open to everyone', async () => {
    const { assertTemplateInScope, printTemplatesFor } = await import('@/server/repositories/printouts');
    const { db } = current();
    const nobody = { warehouseIds: [], clientIds: [] };
    expect(mineOnly(await printTemplatesFor(db, nobody, [TYPE], null))).toEqual([ids.open]);
    await expect(assertTemplateInScope(db, nobody, ids.open)).resolves.toBeUndefined();
    await expect(assertTemplateInScope(db, nobody, ids.mine)).rejects.toMatchObject({ code: 'NOT_FOUND' });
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

  it('renders the same way for a packer and for a template designer', async () => {
    for (const keys of [PACKER, DESIGNER]) {
      await hold(keys);
      expect((await render(operator, ids.mine)).status).toBe(200);
      const refused = await render(operator, ids.theirs);
      expect(refused.status).toBe(404);
      expect(refused.text).not.toContain('Theirs label');
    }
  }, 60_000);
});

describe('printout change log stays within the caller customers (F-169)', () => {
  const THEIR_NAME = 'Hidden, Customer Co';
  interface Logged {
    readonly field: string | null;
    readonly fromValue: string | null;
    readonly toValue: string | null;
    readonly message: string | null;
  }
  async function log(cookie: string, id: string) {
    const { GET } = await import('@/app/api/printouts/[id]/change-log/route');
    const response = await GET(req('GET', `/api/printouts/${id}/change-log?ps=100`, { cookie }), {
      params: Promise.resolve({ id }),
    });
    const text = await response.text();
    const rows = ((JSON.parse(text) as { data?: Logged[] }).data ?? []) as Logged[];
    return { status: response.status, text, access: rows.filter((row) => row.field === 'clientAccess') };
  }
  /** Saves the template again, open to these customers, through the real route. */
  async function openTo(id: string, clientIds: readonly string[]): Promise<void> {
    const { GET, PATCH } = await import('@/app/api/printouts/[id]/route');
    const params = Promise.resolve({ id });
    const now = (await (
      await GET(req('GET', `/api/printouts/${id}`, { cookie: admin }), { params })
    ).json()) as {
      data: Record<string, unknown>;
    };
    const body = { ...now.data, allClients: clientIds.length === 0, clientIds };
    const saved = await PATCH(req('PATCH', `/api/printouts/${id}`, { cookie: admin, body }), { params });
    expect(saved.status, await saved.clone().text()).toBe(200);
  }

  beforeAll(async () => {
    const w = current();
    await w.db.update(schema.clients).set({ name: THEIR_NAME }).where(eq(schema.clients.id, w.otherClientId));
    await openTo(ids.both, [w.clientId]);
    await openTo(ids.both, [w.clientId, w.otherClientId]);
    await openTo(ids.theirs, []);
    await openTo(ids.theirs, [w.otherClientId]);
  }, 60_000);

  it('answers 404 for a template of another customer, as for an unknown id', async () => {
    await hold([...LOG_READER, ...DESIGNER]);
    for (const id of [ids.theirs, '00000000-0000-4000-8000-000000000000']) {
      const made = await log(operator, id);
      expect(made.status).toBe(404);
      expect(made.text).not.toContain('Theirs label');
      expect(made.text).not.toContain('Hidden');
    }
    for (const id of [ids.open, ids.mine, ids.both]) expect((await log(operator, id)).status).toBe(200);
  }, 60_000);

  it('names only their own customers in the history of a shared template', async () => {
    const w = current();
    const [mine] = await w.db
      .select({ name: schema.clients.name })
      .from(schema.clients)
      .where(eq(schema.clients.id, w.clientId));
    await hold(LOG_READER);
    const made = await log(operator, ids.both);
    expect(made.text).not.toContain('Hidden');
    expect(made.text).not.toContain('Customer Co');
    expect(made.access.length).toBeGreaterThanOrEqual(2);
    for (const row of made.access) {
      const sides = [row.fromValue, row.toValue];
      expect(sides).toContain(mine!.name);
      expect(sides).toContain(`${mine!.name}, other clients`);
      expect(row.message).toContain('other clients');
    }
  }, 60_000);

  it('leaves the whole history to a person with every customer', async () => {
    for (const made of [await log(admin, ids.theirs), await log(admin, ids.both)]) {
      expect(made.status).toBe(200);
      expect(made.access.some((row) => row.toValue?.includes(THEIR_NAME))).toBe(true);
    }
  }, 60_000);
});

describe('the audit log names a template by the same rule (F-171)', () => {
  const READER = ['settings.users.view'];
  interface Event {
    readonly entityLabel: string | null;
    readonly detail: string | null;
  }
  async function audit(cookie: string, query: string) {
    const { GET } = await import('@/app/api/audit/route');
    const made = await call(GET, req('GET', `/api/audit?group=0&ps=100${query}`, { cookie }));
    expect(made.status, JSON.stringify(made.json)).toBe(200);
    return { text: JSON.stringify(made.json), rows: (made.data ?? []) as Event[] };
  }
  const labelOf = async (cookie: string, id: string) =>
    (await audit(cookie, `&entity=printout&entityId=${id}`)).rows.map((row) => row.entityLabel);

  it('keeps the event and hides the name of a template of another customer', async () => {
    await hold(READER);
    const made = await audit(operator, '&entity=printout');
    expect(made.text).not.toContain('Theirs label');
    expect(await labelOf(operator, ids.theirs)).toEqual(['Printout template']);
    expect(await labelOf(operator, ids.open)).toEqual(['Everyone label']);
    expect(await labelOf(operator, ids.mine)).toEqual(['Mine label']);
    expect(await labelOf(operator, ids.both)).toEqual(['Both label']);
  }, 60_000);

  it('does not find the hidden name by search', async () => {
    await hold(READER);
    expect((await audit(operator, '&q=Theirs')).rows).toEqual([]);
    expect((await audit(operator, '&q=Mine%20label')).rows.length).toBe(1);
  }, 60_000);

  it('hides the name of a deleted template, whose customers are no longer known', async () => {
    const w = current();
    await hold(READER);
    const row = (await w.db.select().from(schema.auditLog)).find((r) => r.entityId === ids.theirs)!;
    await w.db.insert(schema.auditLog).values({
      action: row.action,
      entity: 'printout',
      entityId: 'gone-template',
      outcome: 'success',
      userId: w.userId,
      at: row.at,
      detail: JSON.stringify({ name: 'Gone label' }),
    });
    const made = await audit(operator, '&entityId=gone-template');
    expect(made.rows.map((r) => r.entityLabel)).toEqual(['Printout template']);
    expect(made.text).not.toContain('Gone label');
    expect((await audit(operator, '&q=Gone')).rows).toEqual([]);
    expect(await labelOf(admin, 'gone-template')).toEqual(['Gone label']);
  }, 60_000);

  it('exports the audit log with the same names', async () => {
    const w = current();
    const { auditExport } = await import('@/server/repositories/users-export');
    const { EMPTY_GRID_QUERY } = await import('@/server/query/grid-query');
    const labels = async (clientIds: 'all' | readonly string[]) => {
      const scope = { warehouseIds: [], clientIds };
      const auth = { scope, viewScope: scope, permissions: new Set(READER) };
      const context = { db: w.db, auth, query: EMPTY_GRID_QUERY } as unknown as Parameters<
        typeof auditExport.fetchPage
      >[0];
      return JSON.stringify((await auditExport.fetchPage(context, 1, 100)).rows);
    };
    const limited = await labels([w.clientId]);
    expect(limited).toContain('Mine label');
    expect(limited).not.toContain('Theirs label');
    expect(await labels('all')).toContain('Theirs label');
  }, 60_000);

  it('names every template to a person with every customer, and not to a template designer', async () => {
    expect(await labelOf(admin, ids.theirs)).toEqual(['Theirs label']);
    await hold([...READER, ...DESIGNER]);
    expect(await labelOf(operator, ids.theirs)).toEqual(['Printout template']);
  }, 60_000);
});

describe('template designers stay within their customers (F-172)', () => {
  const ALL_KEYS = ['view', 'create', 'edit', 'delete', 'duplicate'].map(
    (action) => `settings.printouts_labels.${action}`,
  );
  const UNKNOWN = '00000000-0000-4000-8000-000000000000';
  type Row = Listed & { readonly editable: boolean; readonly version: number };
  type Handler = Parameters<typeof call>[0];

  async function send(
    handler: unknown,
    method: string,
    path: string,
    cookie: string,
    id = '',
    body?: unknown,
  ) {
    const made = await call(handler as Handler, req(method, path, { cookie, body }), { id });
    return { status: made.status, text: JSON.stringify(made.json), data: made.data };
  }
  const one = async () => await import('@/app/api/printouts/[id]/route');
  const read = async (cookie: string, id: string) => {
    const made = await send((await one()).GET, 'GET', `/api/printouts/${id}`, cookie, id);
    return { ...made, row: made.data as Row };
  };
  const remove = async (cookie: string, id: string) =>
    await send((await one()).DELETE, 'DELETE', `/api/printouts/${id}`, cookie, id);
  const copy = async (cookie: string, id: string) => {
    const { POST } = await import('@/app/api/printouts/[id]/duplicate/route');
    return await send(POST, 'POST', `/api/printouts/${id}/duplicate`, cookie, id);
  };
  const grid = async (cookie: string, query = '') => {
    const { GET } = await import('@/app/api/printouts/route');
    const made = await send(GET, 'GET', `/api/printouts?typeKey=${TYPE}&ps=100${query}`, cookie);
    return { ...made, rows: (made.data ?? []) as Row[] };
  };
  const form = (name: string, clientIds: readonly string[], version?: number) =>
    printoutSchema.parse({
      ...printoutDefaults(TYPE),
      name,
      description: 'Location label',
      allClients: clientIds.length === 0,
      clientIds,
      version,
    });
  const save = async (cookie: string, id: string, name: string, clientIds: readonly string[]) => {
    const { version } = (await read(admin, id)).row;
    const body = form(name, clientIds, version);
    return await send((await one()).PATCH, 'PATCH', `/api/printouts/${id}`, cookie, id, body);
  };
  const create = async (cookie: string, name: string, clientIds: readonly string[]) => {
    const { POST } = await import('@/app/api/printouts/route');
    return await send(POST, 'POST', '/api/printouts', cookie, '', form(name, clientIds));
  };
  const exists = async (name: string) =>
    (
      await current()
        .db.select({ id: schema.printoutTemplates.id })
        .from(schema.printoutTemplates)
        .where(eq(schema.printoutTemplates.name, name))
    ).length > 0;

  it('lists and counts only templates open to one of their customers', async () => {
    await hold(ALL_KEYS);
    const made = await grid(operator);
    expect(mineOnly(made.rows).sort()).toEqual([ids.open, ids.mine, ids.both].sort());
    expect(made.text).not.toContain('Theirs label');
    expect((await grid(operator, '&q=Theirs')).rows).toEqual([]);
    const { GET } = await import('@/app/api/printouts/types/route');
    const count = async (cookie: string) =>
      (
        (await send(GET, 'GET', '/api/printouts/types', cookie)).data as { key: string; count: number }[]
      ).find((type) => type.key === TYPE)!.count;
    expect(await count(operator)).toBe(made.rows.length);
    expect(await count(admin)).toBe((await grid(admin)).rows.length);
    expect(await count(admin)).toBe((await count(operator)) + 1);
  }, 60_000);

  it('opens a shared template without the other customers, and says which ones can be changed', async () => {
    const w = current();
    await hold(ALL_KEYS);
    expect((await read(operator, ids.theirs)).status).toBe(404);
    const shared = await read(operator, ids.both);
    expect(shared.row.clientIds).toEqual([w.clientId]);
    expect(shared.text).not.toContain(w.otherClientId);
    const editable = async (cookie: string) =>
      Object.fromEntries((await grid(cookie)).rows.map((row) => [row.id, row.editable]));
    expect(await editable(operator)).toMatchObject({
      [ids.open]: false,
      [ids.mine]: true,
      [ids.both]: false,
    });
    expect(Object.values(await editable(admin)).every(Boolean)).toBe(true);
    for (const id of [ids.open, ids.both]) expect((await read(operator, id)).row.editable).toBe(false);
    expect((await read(operator, ids.mine)).row.editable).toBe(true);
    expect((await read(admin, ids.both)).row.clientIds.length).toBe(2);
  }, 60_000);

  it('refuses to change, copy or delete a template open to a customer that is not theirs', async () => {
    const w = current();
    const { POST: bulk } = await import('@/app/api/printouts/bulk-delete/route');
    // Each permission alone, so that none of them is a way around the rule.
    for (const [id, status] of [
      [ids.theirs, 404],
      [UNKNOWN, 404],
      [ids.both, 403],
      [ids.open, 403],
    ] as const) {
      await hold(['settings.printouts_labels.duplicate']);
      const copied = await copy(operator, id);
      await hold(['settings.printouts_labels.delete']);
      const removed = await remove(operator, id);
      const inBulk = await send(bulk, 'POST', '/api/printouts/bulk-delete', operator, '', { ids: [id] });
      expect([copied.status, removed.status]).toEqual([status, status]);
      expect(inBulk.data).toMatchObject({ succeeded: [], failed: [{ id }] });
      for (const made of [copied, removed, inBulk]) expect(made.text).not.toContain('Theirs label');
      if (id === UNKNOWN) continue;
      await hold(['settings.printouts_labels.edit']);
      expect((await save(operator, id, 'Taken over', [w.clientId])).status).toBe(status);
      expect((await read(admin, id)).status).toBe(200);
    }
    expect(await exists('Taken over')).toBe(false);
    expect(await exists('Both label (copy)')).toBe(false);
  }, 60_000);

  it('opens a template only to their own customers', async () => {
    const w = current();
    await hold(ALL_KEYS);
    for (const clientIds of [[], [w.otherClientId], [w.clientId, w.otherClientId], ['no-such-client']]) {
      expect((await create(operator, 'Too wide', clientIds)).status).toBe(400);
      expect((await save(operator, ids.mine, 'Too wide', clientIds)).status).toBe(400);
    }
    expect(await exists('Too wide')).toBe(false);
    expect((await read(admin, ids.mine)).row.clientIds).toEqual([w.clientId]);
  }, 60_000);

  it('lets them create, change, copy and delete within their customers', async () => {
    const w = current();
    await hold(ALL_KEYS);
    const made = await create(operator, 'Own label', [w.clientId]);
    expect(made.status).toBe(201);
    const { id } = made.data as { id: string };
    expect((await save(operator, id, 'Own label 2', [w.clientId])).status).toBe(200);
    const copied = await copy(operator, id);
    expect(copied.status).toBe(201);
    for (const own of [id, (copied.data as { id: string }).id])
      expect((await remove(operator, own)).status).toBe(200);
  }, 60_000);

  it('gives a person who may only create templates their customers to pick from, and nothing else', async () => {
    const w = current();
    const { GET } = await import('@/app/api/users/options/route');
    const options = async () => {
      const made = await send(GET, 'GET', '/api/users/options', operator);
      return { status: made.status, data: made.data as Record<string, { readonly id: string }[]> };
    };
    await hold(['settings.printouts_labels.create']);
    const creator = await options();
    expect(creator.status).toBe(200);
    expect(creator.data.clients!.map((client) => client.id)).toEqual([w.clientId]);
    expect(creator.data).toMatchObject({ everyClient: false, roles: [], warehouses: [], users: [] });
    const made = await create(operator, 'Creator label', [w.clientId]);
    expect(made.status).toBe(201);
    expect((await remove(admin, (made.data as { id: string }).id)).status).toBe(200);

    await hold(DESIGNER);
    const designer = await options();
    expect(designer.data.users!.length).toBeGreaterThan(0);
    expect(designer.data.roles!.length).toBeGreaterThan(0);
    await hold([]);
    expect((await options()).status).toBe(403);
  }, 60_000);

  it('leaves a person with every customer as before', async () => {
    const copied = await copy(admin, ids.both);
    expect(copied.status).toBe(201);
    expect((await remove(admin, (copied.data as { id: string }).id)).status).toBe(200);
    expect((await save(admin, ids.open, 'Everyone label', [])).status).toBe(200);
  }, 60_000);
});
