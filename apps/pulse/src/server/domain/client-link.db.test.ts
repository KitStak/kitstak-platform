/**
 * A Pulse client on its own, linked to the shared customer it is (fix list F-29, ADR-025), on a
 * throwaway organization. Skipped when no database answers.
 *
 *  - The New client form lists the workspace's live shared customers, with the client that already
 *    links to each, and only to a person who may manage clients.
 *  - A picked customer links the new client: its code and contact come along. Pulse never keeps two
 *    clients for one customer, and never links a deleted customer or another workspace's.
 *  - A typed name that is exactly a shared customer's links to it too, so no unlinked copy is made.
 *    Two free customers with that name need a pick. A registry that cannot be read stops the save.
 *  - A client made by saving a job with a typed new client name (new job form, quick add) links the
 *    same way, and is refused under the client box when it cannot link to one customer.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ getApiContext: vi.fn() }));
vi.mock('@/server/session', async (original) => ({
  ...(await original<typeof import('@/server/session')>()),
  getApiContext: session.getApiContext,
}));
vi.mock('@/server/plan-gate', async (original) => ({
  ...(await original<typeof import('@/server/plan-gate')>()),
  assertPlanAllows: async () => undefined,
}));

import { GET as sharedCustomersRoute } from '@/app/api/v1/clients/shared-customers/route';
import { siblingDb } from '@/server/integrations/detect';
import { createCrmBoard } from '@/test/crm-records';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { createClient, listLinkableCustomers } from './catalog';
import { createJob, quickAddJob } from './jobs';

const ready = await databaseReady();
const GUARD = { guardLookAlike: true } as const;

describe.skipIf(!ready)('a client linked to a shared customer', () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let viewer: DomainContext;
  let beacon = '';
  let gone = '';
  let elsewhere = '';
  let ridge = '';

  const addCustomer = async (
    on: TestOrg,
    code: string,
    name: string,
    extra: { archived?: boolean; contact?: string; email?: string } = {},
  ): Promise<string> => {
    const [row] = await on.query<{ id: string }>(
      `insert into core.customers (org_id, code, name, contact_name, contact_email, deleted_at)
       values ($1, $2, $3, $4, $5, ${extra.archived ? 'now()' : 'null'}) returning id::text as id`,
      [on.orgId, code, name, extra.contact ?? null, extra.email ?? null],
    );
    return row!.id;
  };

  beforeAll(async () => {
    org = await createTestOrg('pulse-client-link');
    other = await createTestOrg('pulse-client-link-other');
    owner = await org.member('owner', 'Olive Owner');
    viewer = await org.member('viewer', 'Val Viewer');
    beacon = await addCustomer(org, 'BEACON', 'Beacon Supply', {
      contact: 'Bea Contact',
      email: 'bea@beacon.test',
    });
    await addCustomer(org, 'TIDE', 'Tide Goods');
    ridge = await addCustomer(org, 'RIDGE', 'Ridge Logistics');
    gone = await addCustomer(org, 'OLDCO', 'Old Co', { archived: true });
    elsewhere = await addCustomer(other, 'FAR', 'Faraway Foods');
  }, 60_000);
  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });
  afterEach(() => vi.restoreAllMocks());

  /** Calls GET /api/v1/clients/shared-customers as `ctx`. */
  const callRoute = async (ctx: DomainContext): Promise<Response> => {
    session.getApiContext.mockResolvedValueOnce({
      org: { id: ctx.orgId, slug: ctx.orgSlug },
      user: { id: ctx.userId, name: ctx.userName },
      orgRole: ctx.orgRole,
    });
    return sharedCustomersRoute(
      new Request('https://pulse.kitstak.test/api/v1/clients/shared-customers?q=bea'),
      {
        params: Promise.resolve({}),
      },
    );
  };

  it('serializes two submissions of the same won job', async () => {
    const targetId = await (await createCrmBoard(org, 'deals')).item('Cypress');
    const input = {
      name: 'Cypress handoff',
      clientName: 'Cypress',
      links: [{ targetId, targetType: 'crm_deal' as const }],
    };
    const results = await Promise.allSettled([createJob(owner, input), createJob(owner, input)]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const failure = results.find((r) => r.status === 'rejected');
    expect(String(failure?.reason)).toMatch(/already has a job/);
    expect(
      await org.query('select job_id from pulse.job_links where org_id=$1 and target_id=$2', [
        owner.orgId,
        targetId,
      ]),
    ).toHaveLength(1);
    await createJob(owner, { ...input, name: 'Cypress second phase' });
  });
  it('lists the live shared customers of this workspace only, to a person who may manage clients', async () => {
    const list = await listLinkableCustomers(owner);
    expect(list.map((customer) => customer.code)).toEqual(['BEACON', 'RIDGE', 'TIDE']);
    expect(list[0]).toMatchObject({ name: 'Beacon Supply', contactName: 'Bea Contact', clientId: null });
    expect((await listLinkableCustomers(owner, 'tid')).map((customer) => customer.code)).toEqual(['TIDE']);
    await expect(listLinkableCustomers(viewer)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('links a picked customer, with its code and contact', async () => {
    const made = await createClient(owner, { name: 'Beacon Supply', coreCustomerId: beacon }, GUARD);
    expect(made).toMatchObject({
      code: 'BEACON',
      coreCustomerId: beacon,
      contactName: 'Bea Contact',
      contactEmail: 'bea@beacon.test',
    });
    const listed = (await listLinkableCustomers(owner)).find((customer) => customer.id === beacon);
    expect(listed).toMatchObject({ clientId: made.id, clientName: 'Beacon Supply' });
  });

  it('keeps one client per shared customer', async () => {
    await expect(
      createClient(owner, { name: 'Beacon Two', coreCustomerId: beacon, confirmNew: true }, GUARD),
    ).rejects.toMatchObject({
      code: 'VALIDATION',
      message: 'Beacon Supply is already your client Beacon Supply. Use that client.',
      fields: { coreCustomerId: expect.stringContaining('Use that client.') },
    });
  });

  it('never links a deleted customer or one of another workspace', async () => {
    for (const id of [gone, elsewhere])
      await expect(
        createClient(owner, { name: 'Somebody', coreCustomerId: id }, GUARD),
      ).rejects.toMatchObject({
        code: 'VALIDATION',
        message: 'That KitStak customer was deleted or is not in this workspace. Pick another one.',
      });
  });

  it('links a typed name that is exactly a shared customer', async () => {
    const made = await createClient(owner, { name: 'tide goods' }, GUARD);
    expect(made).toMatchObject({ name: 'Tide Goods', code: 'TIDE', coreCustomerId: expect.any(String) });
    const plain = await createClient(owner, { name: 'Tidewater Mills', confirmNew: true }, GUARD);
    expect(plain.coreCustomerId).toBeNull();
  });

  it('gives a linked client a code of its own when another client has the customer code', async () => {
    await createClient(owner, { name: 'Ridge Co', code: 'RIDGE-OLD' });
    await org.query(`update pulse.clients set code = 'RIDGE' where org_id = $1 and name = 'Ridge Co'`, [
      org.orgId,
    ]);
    const made = await createClient(
      owner,
      { name: 'Ridge Logistics', coreCustomerId: ridge, confirmNew: true },
      GUARD,
    );
    expect(made.coreCustomerId).toBe(ridge);
    expect(made.code).not.toBe('RIDGE');
  });

  it('serves the route only to a person who may manage clients', async () => {
    const allowed = await callRoute(owner);
    expect(allowed.status).toBe(200);
    expect((await allowed.json()).data.map((customer: { code: string }) => customer.code)).toEqual([
      'BEACON',
    ]);
    const refused = await callRoute(viewer);
    expect(refused.status).toBe(403);
    expect((await refused.json()).error.code).toBe('FORBIDDEN');
  });

  it('stops the save when the registry cannot be read, picked or typed', async () => {
    const down = new Error('registry down');
    vi.spyOn(siblingDb, 'execute').mockRejectedValueOnce(down);
    await expect(
      createClient(owner, { name: 'Somebody', coreCustomerId: ridge }, GUARD),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'KitStak customers could not be read. Try again.',
    });
    vi.spyOn(siblingDb, 'execute').mockRejectedValueOnce(down);
    await expect(createClient(owner, { name: 'Registry Down Co' }, GUARD)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'KitStak customers could not be read. Try again.',
    });
    const made = await org.query(
      "select 1 from pulse.clients where org_id = $1 and name in ('Somebody', 'Registry Down Co')",
      [org.orgId],
    );
    expect(made).toHaveLength(0);
  });

  it('refuses a typed name of a customer that already has a client', async () => {
    const kelp = await addCustomer(org, 'KELP', 'Kelp Farms');
    await createClient(owner, { name: 'Kelp Co', coreCustomerId: kelp, confirmNew: true }, GUARD);
    await expect(createClient(owner, { name: 'kelp farms', confirmNew: true }, GUARD)).rejects.toMatchObject({
      code: 'VALIDATION',
      message: 'Kelp Farms is already your client Kelp Co. Use that client.',
      fields: { name: expect.stringContaining('Use that client.') },
    });
  });

  it('fills contact from the customer and keeps a typed code when linking by name', async () => {
    await addCustomer(org, 'MARSH', 'Marsh Freight', { contact: 'Mo Marsh', email: 'mo@marsh.test' });
    const made = await createClient(owner, { name: 'marsh freight', code: 'MF-1', phone: '555 0100' }, GUARD);
    expect(made).toMatchObject({
      name: 'Marsh Freight',
      code: 'MF-1',
      contactName: 'Mo Marsh',
      contactEmail: 'mo@marsh.test',
      phone: '555 0100',
      coreCustomerId: expect.any(String),
    });
  });

  it('asks for a pick when two free customers share the name, and prefers the free one', async () => {
    const first = await addCustomer(org, 'ATLAS1', 'Atlas Packaging');
    const second = await addCustomer(org, 'ATLAS2', 'Atlas Packaging');
    await expect(createClient(owner, { name: 'Atlas Packaging' }, GUARD)).rejects.toMatchObject({
      code: 'VALIDATION',
      message:
        'More than one KitStak customer is called Atlas Packaging. Pick the one this client stands for.',
      fields: { coreCustomerId: expect.any(String) },
    });
    const linked = await createClient(owner, { name: 'Atlas Packaging', coreCustomerId: first }, GUARD);
    expect(linked.coreCustomerId).toBe(first);
    // One of the two has its client now: a typed name links to the other one.
    await org.query("update pulse.clients set name = 'Atlas East' where id = $1", [linked.id]);
    const byName = await createClient(owner, { name: 'Atlas Packaging' }, GUARD);
    expect(byName).toMatchObject({ coreCustomerId: second, code: 'ATLAS2' });
  });

  it('turns a second link made at the same moment into the same plain refusal', async () => {
    // Without the guard nothing is read first, so the unique index is what refuses (as in a race).
    await expect(createClient(owner, { name: 'Beacon Again', coreCustomerId: beacon })).rejects.toMatchObject(
      {
        code: 'CONFLICT',
        message: 'That KitStak customer is already one of your clients. Use that client.',
      },
    );
  });

  it('links a client made by saving a job with a typed new client name', async () => {
    const reef = await addCustomer(org, 'REEFCO', 'Reef Outfitters', { contact: 'Ree Reef' });
    const job = await quickAddJob(owner, {
      clientName: 'reef outfitters',
      createClient: true,
      name: 'Reef kits',
    });
    const [client] = await org.query<{
      name: string;
      code: string;
      core_customer_id: string;
      contact_name: string;
    }>(
      `select name, code, core_customer_id::text as core_customer_id, contact_name from pulse.clients where id = $1`,
      [job.clientId],
    );
    expect(client).toEqual({
      name: 'Reef Outfitters',
      code: 'REEFCO',
      core_customer_id: reef,
      contact_name: 'Ree Reef',
    });
    // The same name again finds that client: still one client for the customer.
    const again = await createJob(owner, { name: 'Reef refills', clientName: 'Reef Outfitters' });
    expect(again.clientId).toBe(job.clientId);
  });

  it('refuses a typed job client name it cannot link to one customer, under the client box', async () => {
    const shoal = await addCustomer(org, 'SHOAL', 'Shoal Supply');
    await createClient(owner, { name: 'Shoal Co', coreCustomerId: shoal });
    await expect(
      quickAddJob(owner, { clientName: 'Shoal Supply', createClient: true, name: 'Shoal kits' }),
    ).rejects.toMatchObject({
      code: 'VALIDATION',
      message: 'Shoal Supply is already your client Shoal Co. Use that client.',
      fields: { clientName: expect.stringContaining('Use that client.') },
    });
    await addCustomer(org, 'COVE1', 'Cove Trading');
    await addCustomer(org, 'COVE2', 'Cove Trading');
    await expect(
      createJob(owner, { name: 'Cove kits', clientName: 'Cove Trading', createClient: true }),
    ).rejects.toMatchObject({
      code: 'VALIDATION',
      message:
        'More than one KitStak customer is called Cove Trading. Add the client under Settings, Catalogs first, where you can pick the one it stands for.',
      fields: { clientName: expect.any(String) },
    });
    const made = await org.query(
      `select 1 from pulse.clients where org_id = $1 and lower(name) in ('shoal supply', 'cove trading')`,
      [org.orgId],
    );
    expect(made).toHaveLength(0);
  });

  it('makes a typed job client with no shared customer of that name as before, unlinked', async () => {
    const job = await quickAddJob(owner, {
      clientName: 'Inlet Novelty',
      createClient: true,
      name: 'Inlet kits',
    });
    const [client] = await org.query<{ core_customer_id: string | null }>(
      `select core_customer_id::text as core_customer_id from pulse.clients where id = $1`,
      [job.clientId],
    );
    expect(client?.core_customer_id).toBeNull();
  });
});
