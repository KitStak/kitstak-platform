/**
 * Client codes and the shared customer registry (fix list F-29, ADR-009), on a throwaway
 * organization. Skipped when no database answers.
 *
 *  - A new client's code is made from the name (Pulse's rule, HARBOR then HARBOR-2) and is free
 *    among Pulse clients and the shared customers of the workspace, archived ones included.
 *  - A code a person types is refused when another client or another KitStak customer holds it,
 *    unless it is the code of the shared customer the client links to.
 *  - Imports and sample data are not refused: without a typed code they still get a free one.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { createClient, listClients, suggestClientCode } from './catalog';
import { quickAddJob } from './jobs';

const ready = await databaseReady();
const GUARD = { guardLookAlike: true } as const;

describe.skipIf(!ready)('client codes and shared customers', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let viewer: DomainContext;
  let harborId: string;

  const addCustomer = async (code: string, name: string, archived = false): Promise<string> => {
    const [row] = await org.query<{ id: string }>(
      `insert into core.customers (org_id, code, name, deleted_at) values ($1, $2, $3, ${archived ? 'now()' : 'null'}) returning id::text as id`,
      [org.orgId, code, name],
    );
    return row!.id;
  };

  beforeAll(async () => {
    org = await createTestOrg('pulse-client-codes');
    owner = await org.member('owner', 'Olive Owner');
    viewer = await org.member('viewer', 'Val Viewer');
    harborId = await addCustomer('HARBOR', 'Harbor Roast Collective');
    await addCustomer('harbor-2', 'Harbor Lights', true);
    await createClient(owner, { name: 'Harbor Freight', code: 'HARBOR-3' });
  }, 60_000);
  afterAll(async () => {
    await org?.destroy();
  });

  it('suggests a code free in Pulse and among shared customers, archived ones included', async () => {
    expect(await suggestClientCode(owner, 'Harbor')).toEqual({ code: 'HARBOR-4' });
    expect(await suggestClientCode(owner, 'Summit Supply')).toEqual({ code: 'SUMMIT-SUPPLY' });
    expect(await suggestClientCode(owner, '   ')).toEqual({ code: '' });
  });

  it('asks for the right to manage clients', async () => {
    await expect(suggestClientCode(viewer, 'Summit Supply')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('gives a new client with no typed code the suggested code', async () => {
    const made = await createClient(owner, { name: 'Harbor!' });
    expect(made.code).toBe('HARBOR-4');
  });

  it('refuses a typed code another KitStak customer holds, live or deleted', async () => {
    await expect(createClient(owner, { name: 'Summit Supply', code: 'harbor' }, GUARD)).rejects.toMatchObject(
      {
        code: 'VALIDATION',
        message:
          'The code HARBOR is already used by Harbor Roast Collective in another KitStak app. Use another code.',
        fields: { code: expect.stringContaining('Use another code.') },
      },
    );
    await expect(
      createClient(owner, { name: 'Summit Supply', code: 'HARBOR-2' }, GUARD),
    ).rejects.toMatchObject({
      code: 'VALIDATION',
      message: 'The code harbor-2 belonged to Harbor Lights, which was deleted. Use another code.',
    });
  });

  it('refuses a typed code another Pulse client holds', async () => {
    await expect(
      createClient(owner, { name: 'Summit Supply', code: 'harbor-3' }, GUARD),
    ).rejects.toMatchObject({
      code: 'VALIDATION',
      message: 'The code harbor-3 is already used by your client Harbor Freight. Use another code.',
      fields: { code: expect.stringContaining('Use another code.') },
    });
  });

  it('lets a client take the code of the shared customer it links to', async () => {
    const linked = await createClient(
      owner,
      { name: 'Harbor Roast Collective', code: 'HARBOR', coreCustomerId: harborId, confirmNew: true },
      GUARD,
    );
    expect(linked.code).toBe('HARBOR');
  });

  it('gives a client made by saving a job a free code too (quick add)', async () => {
    await quickAddJob(owner, { clientName: 'Harbor?', createClient: true, name: 'Dock job' });
    const made = (await listClients(owner, {})).find((c) => c.name === 'Harbor?');
    expect(made?.code).toBe('HARBOR-5');
  });
});
