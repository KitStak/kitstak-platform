/**
 * A Pulse client points only at a live shared customer of its own workspace (fix list F-129), on
 * throwaway organizations. Skipped when no database answers.
 *
 * Creating or updating a client with another workspace's customer id, or a deleted customer's, is
 * refused before anything uses the id (the code check included), through the domain and through the
 * operation the screen and the agent endpoint run. The workspace's own live customer is accepted,
 * and an unchanged link is kept.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { siblingDb } from '@/server/integrations/detect';
import { createClientOperation, updateClientOperation } from '@/server/operations/catalog';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { createClient, updateClient } from './catalog';

const ready = await databaseReady();
const REFUSED = {
  code: 'VALIDATION',
  message: 'That KitStak customer was deleted or is not in this workspace. Pick another one.',
  fields: { coreCustomerId: expect.any(String) },
};

describe.skipIf(!ready)('a client points only at a customer of its own workspace', () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let own = '';
  let second = '';
  let archived = '';
  let foreign = '';

  const addCustomer = async (on: TestOrg, code: string, name: string, deleted = false): Promise<string> => {
    const [row] = await on.query<{ id: string }>(
      `insert into core.customers (org_id, code, name, deleted_at) values ($1, $2, $3, ${deleted ? 'now()' : 'null'})
       returning id::text as id`,
      [on.orgId, code, name],
    );
    return row!.id;
  };
  const linkOf = async (clientId: string): Promise<string | null> => {
    const [row] = await org.query<{ core_customer_id: string | null }>(
      `select core_customer_id::text as core_customer_id from pulse.clients where id = $1`,
      [clientId],
    );
    return row?.core_customer_id ?? null;
  };

  beforeAll(async () => {
    org = await createTestOrg('pulse-f129');
    other = await createTestOrg('pulse-f129-other');
    owner = await org.member('owner', 'Sam Scope');
    own = await addCustomer(org, 'OWNCO', 'Own Co');
    second = await addCustomer(org, 'SECOND', 'Second Co');
    archived = await addCustomer(org, 'GONECO', 'Gone Co', true);
    foreign = await addCustomer(other, 'FARCO', 'Far Co');
  }, 60_000);
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  it('refuses a customer of another workspace or a deleted one on create, and makes no client', async () => {
    await expect(createClient(owner, { name: 'Far Copy', coreCustomerId: foreign })).rejects.toMatchObject(
      REFUSED,
    );
    await expect(createClient(owner, { name: 'Gone Copy', coreCustomerId: archived })).rejects.toMatchObject(
      REFUSED,
    );
    // Through the operation the screen runs, with a typed code: the customer is checked first.
    await expect(
      createClientOperation.run(
        createClientOperation.schema.parse({ name: 'Far Again', code: 'FARCO', coreCustomerId: foreign }),
        owner,
      ),
    ).rejects.toMatchObject(REFUSED);
    const made = await org.query(`select 1 from pulse.clients where org_id = $1 and name like '% Copy'`, [
      org.orgId,
    ]);
    expect(made).toHaveLength(0);
  });

  it('links a live customer of its own workspace on create', async () => {
    const client = await createClient(owner, { name: 'Own Co', coreCustomerId: own });
    expect(client.coreCustomerId).toBe(own);
  });

  it('refuses a customer of another workspace or a deleted one on update, and keeps the old link', async () => {
    const client = await createClient(owner, { name: 'Plain Client' });
    await expect(updateClient(owner, client.id, { coreCustomerId: foreign })).rejects.toMatchObject(REFUSED);
    await expect(updateClient(owner, client.id, { coreCustomerId: archived })).rejects.toMatchObject(REFUSED);
    // The code check trusted the link it was given; a foreign link is now refused before it (F-29 code check).
    await expect(
      updateClientOperation.run(
        updateClientOperation.schema.parse({
          clientId: client.id,
          patch: { code: 'FARCO', coreCustomerId: foreign },
        }),
        owner,
      ),
    ).rejects.toMatchObject(REFUSED);
    expect(await linkOf(client.id)).toBeNull();

    const linked = await updateClient(owner, client.id, { coreCustomerId: second });
    expect(linked.coreCustomerId).toBe(second);
  });

  it('keeps an unchanged link, even to a customer deleted since, without reading the registry', async () => {
    const client = await createClient(owner, {
      name: 'Soon Gone',
      coreCustomerId: await addCustomer(org, 'SOON', 'Soon Gone'),
    });
    await org.query(`update core.customers set deleted_at = now() where id = $1`, [client.coreCustomerId]);
    const read = vi.spyOn(siblingDb, 'execute');
    const saved = await updateClient(owner, client.id, {
      coreCustomerId: client.coreCustomerId,
      notes: 'Still ours',
    });
    expect(saved).toMatchObject({ coreCustomerId: client.coreCustomerId, notes: 'Still ours' });
    // The same id in upper case is the same link.
    const again = await updateClient(owner, client.id, {
      coreCustomerId: client.coreCustomerId!.toUpperCase(),
      notes: 'Still ours, again',
    });
    expect(again).toMatchObject({ coreCustomerId: client.coreCustomerId, notes: 'Still ours, again' });
    expect(read).not.toHaveBeenCalled();
  });

  it('stops the save when the registry cannot be read', async () => {
    const client = await createClient(owner, { name: 'Registry Away' });
    vi.spyOn(siblingDb, 'execute').mockRejectedValueOnce(new Error('registry away'));
    await expect(updateClient(owner, client.id, { coreCustomerId: own })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'KitStak customers could not be read. Try again.',
    });
    expect(await linkOf(client.id)).toBeNull();
  });
});
