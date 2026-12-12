/**
 * A Pulse client on its own, linked to the shared customer it is (fix list F-29, ADR-025), on a
 * throwaway organization. Skipped when no database answers.
 *
 *  - The New client form lists the workspace's live shared customers, with the client that already
 *    links to each, and only to a person who may manage clients.
 *  - A picked customer links the new client: its code and contact come along. Pulse never keeps two
 *    clients for one customer, and never links a deleted customer or another workspace's.
 *  - A typed name that is exactly a shared customer's links to it too, so no unlinked copy is made.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { createClient, listLinkableCustomers } from './catalog';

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
});
