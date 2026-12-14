/**
 * Client codes and the shared customer registry (fix list F-29, ADR-009), on a throwaway
 * organization. Skipped when no database answers.
 *
 *  - A new client's code is made from the name (Pulse's rule, HARBOR then HARBOR-2) and is free
 *    among Pulse clients and the shared customers of the workspace, archived ones included.
 *  - A code a person types is refused when another client or another KitStak customer holds it,
 *    unless it is the code of the shared customer the client links to.
 *  - Sample data and quick add are not refused: without a typed code they still get a free one.
 *  - An import may use a shared customer's code for that same customer, but not a deleted
 *    customer's code, nor a code another customer holds.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseCsv } from '@/lib/csv/parse';
import type { ImportBatchDTO, ImportOptions } from '@/features/imports/types';
import type { StreamId } from '@/lib/streams';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { createClient, listClients, suggestClientCode, updateClient } from './catalog';
import {
  appendImportRows,
  checkImportBatch,
  commitImportBatch,
  createImportBatch,
  discardImportBatch,
  listImportRows,
} from './imports';
import { quickAddJob } from './jobs';

const ready = await databaseReady();
const GUARD = { guardLookAlike: true } as const;

async function upload(
  ctx: DomainContext,
  stream: StreamId,
  csv: string,
  options: Partial<ImportOptions> = {},
): Promise<ImportBatchDTO> {
  const parsed = parseCsv(csv);
  const start = await createImportBatch(ctx, {
    stream,
    fileName: `${stream}.csv`,
    fileSize: csv.length,
    headers: parsed.headers,
    delimiter: parsed.delimiter,
  });
  await appendImportRows(
    ctx,
    start.batch.id,
    parsed.rows.map((cells, index) => ({ n: parsed.rowNumbers[index] as number, cells })),
    { done: true },
  );
  return checkImportBatch(ctx, start.batch.id, { options });
}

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

  it('reports duplicate claims before commit, including an existing client with a different name', async () => {
    const id = await addCustomer('BASIN', 'Basin Goods');
    await createClient(owner, { name: 'Local Basin', code: 'LOCALB', coreCustomerId: id });
    const jobs = await upload(owner, 'jobs', 'job_number,name,client_code\nJ-9981,Existing client,BASIN', {
      createMissing: true,
    });
    expect(jobs.willCreate).toEqual([]);
    await commitImportBatch(owner, jobs.id);
    const rows = await org.query(
      "select 1 from pulse.jobs j join pulse.clients c on c.id=j.client_id where j.org_id=$1 and j.number='J-9981' and c.core_customer_id=$2",
      [org.orgId, id],
    );
    expect(rows).toHaveLength(1);
    await addCustomer('RIVER', 'River Goods');
    const batch = await upload(
      owner,
      'clients',
      'client_code,name\nBASIN,Basin Goods\nRIV1,River Goods\nRIV2,River Goods',
    );
    expect(batch.counts).toMatchObject({ create: 1, error: 2 });
    await discardImportBatch(owner, batch.id);
  });

  it('links a clients file by unique name and a missing job client by code', async () => {
    const id = await addCustomer('JETTY', 'Jetty Supply');
    const other = await addCustomer('INLET', 'Inlet Warehouse');
    const batch = await upload(owner, 'clients', 'client_code,name\nLOCALJET,Jetty Supply');
    await commitImportBatch(owner, batch.id);
    const jobs = await upload(owner, 'jobs', 'job_number,name,client_code\nJ-9011,Dock build,INLET', {
      createMissing: true,
    });
    await commitImportBatch(owner, jobs.id);
    const all = await listClients(owner, {});
    expect(all.find((c) => c.code === 'LOCALJET')?.coreCustomerId).toBe(id);
    expect(all.find((c) => c.code === 'INLET')).toMatchObject({
      name: 'Inlet Warehouse',
      coreCustomerId: other,
    });
  });

  it('lets a clients file use a shared code for the same customer only', async () => {
    await addCustomer('DOCK', 'Dockside Goods');
    await addCustomer('PIERS', 'Pier Partners');
    const csv = [
      'client_code,name',
      'DOCK,Dockside Goods',
      'harbor-2,Harbor Lights Again',
      'piers,Pier Supply',
      'NEWCO,New Co',
    ].join('\n');
    const checked = await upload(owner, 'clients', csv);
    expect(checked.counts).toMatchObject({ create: 2, error: 2 });
    const problems = await listImportRows(owner, checked.id, { action: 'error' });
    expect(problems.rows.map((row) => row.messages[0]?.text)).toEqual([
      'The code harbor-2 belonged to Harbor Lights, which was deleted. Use another code.',
      'The code PIERS is already used by Pier Partners in another KitStak app. Use another code.',
    ]);
    expect(problems.rows[0]?.messages[0]).toMatchObject({ level: 'error', column: 'client_code' });
    await discardImportBatch(owner, checked.id);
  });

  it('does not add a missing client with a deleted customer code', async () => {
    await addCustomer('QUAY', 'Quay Foods');
    const csv = ['job_number,name,client_code', 'J-3001,Dock build,HARBOR-2', 'J-3002,Pier build,QUAY'].join(
      '\n',
    );
    const checked = await upload(owner, 'jobs', csv, { createMissing: true });
    expect(checked.counts).toMatchObject({ create: 1, error: 1 });
    const problems = await listImportRows(owner, checked.id, { action: 'error' });
    expect(problems.rows[0]?.messages[0]?.text).toBe(
      'The code harbor-2 belonged to Harbor Lights, which was deleted. Use another code.',
    );
    expect(checked.willCreate).toEqual([{ kind: 'client', code: 'QUAY' }]);
    await discardImportBatch(owner, checked.id);
  });

  it('checks a new code typed for an existing client the same way', async () => {
    const cove = await createClient(owner, { name: 'Cove Traders', code: 'COVE' });
    await expect(updateClient(owner, cove.id, { code: 'HARBOR-2' }, null, GUARD)).rejects.toMatchObject({
      code: 'VALIDATION',
      message: 'The code harbor-2 belonged to Harbor Lights, which was deleted. Use another code.',
      fields: { code: expect.stringContaining('Use another code.') },
    });
    await addCustomer('REEF', 'Reef Supply');
    await expect(updateClient(owner, cove.id, { code: 'reef' }, null, GUARD)).rejects.toMatchObject({
      code: 'VALIDATION',
      message: 'The code REEF is already used by Reef Supply in another KitStak app. Use another code.',
    });
    // Its own linked customer's code is fine.
    const lagoon = await addCustomer('LAGOON', 'Lagoon Co');
    const linked = await createClient(owner, { name: 'Lagoon Co', code: 'LAG-P', coreCustomerId: lagoon });
    expect((await updateClient(owner, linked.id, { code: 'lagoon' }, null, GUARD)).code).toBe('lagoon');
    // An unchanged code stays, even one a shared customer holds (made before the check).
    await addCustomer('MOORING', 'Mooring Supply');
    const old = await createClient(owner, { name: 'Mooring Old', code: 'MOORING' });
    const kept = await updateClient(owner, old.id, { code: 'MOORING', notes: 'Still here' }, null, GUARD);
    expect(kept).toMatchObject({ code: 'MOORING', notes: 'Still here' });
  });
});
