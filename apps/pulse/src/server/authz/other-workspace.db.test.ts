/**
 * CFG-10, N-1 (CONFIGURATION_MATRIX.md 4.3), the Pulse part: a record id of another workspace reads as
 * missing, takes no change and cannot be put in a link field. Two throwaway workspaces, through the
 * domain functions the routes call.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from '@/server/domain/_shared';
import { createClient, deleteClient, getClient, updateClient } from '@/server/domain/catalog';
import { archiveJob, createJob, deleteJob, getJob, listJobs, updateJob } from '@/server/domain/jobs';

const ready = await databaseReady();
const missing = { code: 'NOT_FOUND' };

describe.skipIf(!ready)("N-1: another workspace's record ids in Pulse", { timeout: 30_000 }, () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let stranger: DomainContext;
  let client: string;
  let job: string;
  let theirClient: string;
  let theirJob: string;

  beforeAll(async () => {
    org = await createTestOrg('pulse-other-a');
    other = await createTestOrg('pulse-other-b');
    owner = await org.member('owner', 'Owner A');
    stranger = await other.member('owner', 'Owner B');
    client = (await createClient(owner, { name: 'My client' })).id;
    job = (await createJob(owner, { name: 'My job', clientId: client, status: 'active' })).id;
    theirClient = (await createClient(stranger, { name: 'Their client' })).id;
    theirJob = (await createJob(stranger, { name: 'Their job', clientId: theirClient, status: 'active' })).id;
  }, 60_000);
  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  it('N-1: reads as missing and is in no list', async () => {
    await expect(getJob(owner, theirJob)).rejects.toMatchObject(missing);
    await expect(getClient(owner, theirClient)).rejects.toMatchObject(missing);
    expect((await listJobs(owner, { tab: 'all' })).map((row) => row.id)).toEqual([job]);
    expect(await listJobs(owner, { tab: 'all', clientId: theirClient })).toEqual([]);
  });

  it('N-1: takes no update and no delete', async () => {
    await expect(updateJob(owner, theirJob, { name: 'Taken' })).rejects.toMatchObject(missing);
    await expect(archiveJob(owner, theirJob)).rejects.toMatchObject(missing);
    await expect(deleteJob(owner, theirJob)).rejects.toMatchObject(missing);
    await expect(updateClient(owner, theirClient, { name: 'Taken' })).rejects.toMatchObject(missing);
    await expect(deleteClient(owner, theirClient)).rejects.toMatchObject(missing);
    expect(await getJob(stranger, theirJob)).toMatchObject({ name: 'Their job', status: 'active' });
    expect((await getClient(stranger, theirClient)).name).toBe('Their client');
  });

  it('N-1: is refused in a link field, and nothing is written', async () => {
    await expect(
      createJob(owner, { name: 'Reaching', clientId: theirClient, status: 'active' }),
    ).rejects.toMatchObject(missing);
    await expect(updateJob(owner, job, { clientId: theirClient })).rejects.toMatchObject(missing);
    expect((await listJobs(owner, { tab: 'all' })).map((row) => row.id)).toEqual([job]);
    expect((await getJob(owner, job)).clientId).toBe(client);
  });
});
