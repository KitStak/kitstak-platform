/**
 * The CRM board rule on the CRM links of Pulse (AZ-03, F-173): a person links, finds and reads a CRM
 * deal or account here only when the CRM would show them its board. Skipped when no database answers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { listJobSources } from '@/features/jobs/server/job-sources';
import { clientSiblingLinks } from '@/features/clients/server/sibling-links';
import { resolveRecords, searchRecords } from '@/server/integrations';
import { createCrmBoard, type CrmBoard } from '@/test/crm-records';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { appendImportRows, checkImportBatch, createImportBatch, listImportRows } from './imports';
import { addJobLink, createClient, createJob, getJob, listLinkedJobs, updateClient } from './test-exports';

const from = vi.hoisted(() => ({ address: null as string | null }));
vi.mock('@kitstak/auth/request-address', () => ({ requestAddress: async () => from.address }));

const ready = await databaseReady();
const REFUSED = /That CRM record is not available in this workspace/;
const CRM_ON = {
  crm: true,
  wms: false,
  projects: false,
  readOnly: { crm: false, wms: false, projects: false },
};

describe.skipIf(!ready)('F-173: CRM links follow the CRM board rule', () => {
  let org: TestOrg;
  let owner: DomainContext, manager: DomainContext;
  let privateDeals: CrmBoard;
  let hiddenDeal: string, hiddenAccount: string, openDeal: string, openAccount: string, mixedDeal: string;
  let clientId: string, jobId: string;

  const won = (account?: string) => ({
    stage: { labelId: 'won' },
    deal_value: { amount: 420000, currency: 'USD' },
    ...(account ? { account: { itemIds: [account] } } : {}),
  });
  const titles = (links: readonly { title: string | null }[]) => links.map((link) => link.title).sort();

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    org = await createTestOrg('pulse-crm-access');
    owner = await org.member('owner', 'Board Owner');
    // Manages jobs and clients in Pulse; a plain member in the CRM, on none of the private boards.
    manager = await org.member('member', 'Job Manager');
    await org.query("insert into pulse.member_roles (org_id, user_id, role) values ($1, $2, 'manager')", [
      org.orgId,
      manager.userId,
    ]);
    await org.query(
      "insert into core.entitlements (org_id, module, status, source) values ($1, 'pulse', 'active', 'manual'), ($1, 'crm', 'active', 'manual')",
      [org.orgId],
    );
    privateDeals = await createCrmBoard(org, 'deals');
    const privateAccounts = await createCrmBoard(org, 'accounts');
    const openDeals = await createCrmBoard(org, 'deals', 'main');
    const openAccounts = await createCrmBoard(org, 'accounts', 'main');
    hiddenAccount = await privateAccounts.item('Quiet Harbor Holdings');
    openAccount = await openAccounts.item('Open Account');
    hiddenDeal = await privateDeals.item('Quiet Harbor merger', won(hiddenAccount));
    openDeal = await openDeals.item('Open deal', won(openAccount));
    mixedDeal = await openDeals.item('Mixed deal', won(hiddenAccount));
    clientId = (await createClient(owner, { name: 'Access Client' })).id;
    jobId = (await createJob(owner, { name: 'Access job', clientId, status: 'active' })).id;
    await addJobLink(owner, jobId, {
      targetType: 'crm_deal',
      targetId: hiddenDeal,
      title: 'Quiet Harbor merger',
    });
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
  });

  it('refuses a new link to a record the person may not see, the same as one that is not there', async () => {
    for (const targetId of [hiddenDeal, randomUUID()]) {
      const link = { targetType: 'crm_deal' as const, targetId, title: 'Typed title' };
      const own = await createJob(manager, { name: `Own job ${targetId}`, clientId });
      await expect(addJobLink(manager, own.id, link)).rejects.toThrow(REFUSED);
      await expect(createJob(manager, { name: 'Access job', clientId, links: [link] })).rejects.toThrow(
        REFUSED,
      );
    }
    await expect(
      addJobLink(manager, jobId, { targetType: 'crm_account', targetId: hiddenAccount }),
    ).rejects.toThrow(REFUSED);
  });

  it('refuses a client that names an account the person may not see, on create and on update', async () => {
    for (const crmAccountItemId of [hiddenAccount, randomUUID(), openDeal]) {
      await expect(createClient(manager, { name: 'New Client', crmAccountItemId })).rejects.toThrow(REFUSED);
      await expect(updateClient(manager, clientId, { crmAccountItemId })).rejects.toThrow(REFUSED);
    }
    const kept = await createClient(owner, { name: 'Owner Client', crmAccountItemId: hiddenAccount });
    // A form that sends the account back unchanged still saves.
    await expect(
      updateClient(manager, kept.id, { crmAccountItemId: hiddenAccount, notes: 'Call first' }),
    ).resolves.toMatchObject({ notes: 'Call first' });
    expect(await clientSiblingLinks(manager, kept, CRM_ON)).toEqual([]);
    expect(await clientSiblingLinks(owner, kept, CRM_ON)).toHaveLength(1);
  });

  it('marks a job file row bad when it names a deal the person may not see', async () => {
    const headers = ['job_number', 'name', 'client_code', 'crm_deal_id'];
    const { code } = await createClient(owner, { name: 'File Client' });
    const { batch } = await createImportBatch(manager, {
      stream: 'jobs',
      fileName: 'jobs.csv',
      fileSize: 200,
      headers,
      delimiter: ',',
    });
    const cells = [hiddenDeal, randomUUID(), openDeal].map((id, index) => [
      `FILE-${index}`,
      `File job ${index}`,
      code,
      id,
    ]);
    await appendImportRows(
      manager,
      batch.id,
      cells.map((row, index) => ({ n: index + 2, cells: row })),
      { done: true },
    );
    const checked = await checkImportBatch(manager, batch.id, { options: { mode: 'skip_bad_rows' } });
    expect(checked.counts).toMatchObject({ create: 1, error: 2 });
    const bad = await listImportRows(manager, batch.id, { action: 'error' });
    for (const row of bad.rows)
      expect(row.messages).toEqual([
        expect.objectContaining({ column: 'crm_deal_id', text: expect.stringMatching(REFUSED) }),
      ]);
  });

  it('leaves a stored link out for a person who may not see its record', async () => {
    expect((await getJob(manager, jobId)).links).toEqual([]);
    expect(await listLinkedJobs(manager)).toEqual([]);
    const added = await addJobLink(manager, jobId, {
      targetType: 'crm_deal',
      targetId: openDeal,
      title: 'Open deal',
    });
    expect(titles(added)).toEqual(['Open deal']);
    expect(titles((await getJob(owner, jobId)).links)).toEqual(['Open deal', 'Quiet Harbor merger']);
    expect(titles(await listLinkedJobs(owner))).toEqual(['Open deal', 'Quiet Harbor merger']);
  });

  it('fills the list of linked jobs past the links a person may not see', async () => {
    await org.query(
      "update pulse.job_links set created_at = now() + interval '1 minute' where org_id = $1 and target_id = $2",
      [org.orgId, hiddenDeal],
    );
    expect(titles(await listLinkedJobs(owner, { limit: 1 }))).toEqual(['Quiet Harbor merger']);
    expect(titles(await listLinkedJobs(manager, { limit: 1 }))).toEqual(['Open deal']);
  });

  it('shows and links nothing from an address the CRM turns away (F-258)', async () => {
    const list = JSON.stringify({
      kitstak: { settings: { ipAllowListEnabled: true, ipAllowList: ['203.0.113.0/24'] } },
    });
    await org.query('update core.organization set metadata = $2 where id = $1', [org.orgId, list]);
    try {
      from.address = '198.51.100.7';
      expect((await getJob({ ...owner }, jobId)).links).toEqual([]);
      const link = { targetType: 'crm_deal', targetId: openDeal, title: 'Open deal' } as const;
      await expect(addJobLink({ ...owner }, jobId, link)).rejects.toThrow(REFUSED);
      from.address = '203.0.113.9';
      expect(titles((await getJob({ ...owner }, jobId)).links)).toEqual(['Open deal', 'Quiet Harbor merger']);
    } finally {
      from.address = null;
      await org.query('update core.organization set metadata = null where id = $1', [org.orgId]);
    }
  });

  it('hides CRM links when the look for the CRM tables fails', async () => {
    const detect = await import('@/server/integrations/detect');
    const failed = vi.spyOn(detect, 'tableExists').mockResolvedValue(false);
    try {
      expect(await listLinkedJobs(manager)).toEqual([]);
      expect((await getJob(manager, jobId)).links).toEqual([]);
      expect(titles(await listLinkedJobs(owner))).toEqual(
        expect.arrayContaining(['Open deal', 'Quiet Harbor merger']),
      );
      expect(failed).toHaveBeenCalled();
    } finally {
      failed.mockRestore();
    }
  });

  it('keeps hidden records out of live records, the link dialog and the new job page', async () => {
    const targets = [
      { type: 'crm_deal' as const, id: hiddenDeal },
      { type: 'crm_account' as const, id: hiddenAccount },
      { type: 'crm_deal' as const, id: mixedDeal },
    ];
    const live = await resolveRecords(manager, targets);
    expect(live.map((record) => record.state)).toEqual(['gone', 'gone', 'live']);
    const seen = [
      live,
      await searchRecords(manager, 'crm_deal', ''),
      await searchRecords(manager, 'crm_deal', 'Quiet'),
      await listJobSources(manager, 'USD'),
    ];
    expect(JSON.stringify(seen)).not.toContain('Quiet Harbor');
    // The live records echo the ids asked for; nothing else may name the hidden account.
    expect(JSON.stringify(seen.slice(1))).not.toContain(hiddenAccount);
    expect(JSON.stringify(seen)).toContain('Mixed deal');
    // A text that matches only the hidden account finds nothing: the search does not confirm its name.
    expect(await searchRecords(manager, 'crm_deal', 'Quiet')).toEqual([]);
    const all = await resolveRecords(owner, targets);
    expect(all.map((record) => record.title)).toEqual([
      'Quiet Harbor merger',
      'Quiet Harbor Holdings',
      'Mixed deal',
    ]);
    expect(all[2]?.detail).toBe('Quiet Harbor Holdings');
    expect(await searchRecords(owner, 'crm_deal', 'Quiet')).toHaveLength(2);
  });

  it('suggests a job for a deal with two accounts without picking one of them (F-248)', async () => {
    const board = await createCrmBoard(org, 'deals', 'main');
    const one = await board.item('One account', won(openAccount));
    const two = await board.item('Two accounts', {
      ...won(),
      account: { itemIds: [openAccount, hiddenAccount] },
    });
    const { deals } = await listJobSources(owner, 'USD');
    expect(deals.find((deal) => deal.id === one)).toMatchObject({
      accountItemId: openAccount,
      accountName: 'Open Account',
    });
    expect(deals.find((deal) => deal.id === two)).toMatchObject({ accountItemId: null, accountName: null });
  });

  it('shows a private board to its members', async () => {
    const teammate = await org.member('member', 'Board Member');
    await org.query("insert into pulse.member_roles (org_id, user_id, role) values ($1, $2, 'viewer')", [
      org.orgId,
      teammate.userId,
    ]);
    await org.query('insert into crm.board_members (org_id, board_id, user_id) values ($1, $2, $3)', [
      org.orgId,
      privateDeals.id,
      teammate.userId,
    ]);
    expect(titles((await getJob(teammate, jobId)).links)).toContain('Quiet Harbor merger');
  });

  it('keeps the link to the CRM account on a client while the CRM is view only', async () => {
    const kept = await createClient(owner, { name: 'View Only Client', crmAccountItemId: openAccount });
    await org.query(
      "update core.entitlements set status = 'trialing', source = 'trial', current_period_end = now() - interval '2 days' where org_id = $1 and module = 'crm'",
      [org.orgId],
    );
    expect(await clientSiblingLinks(owner, kept, CRM_ON)).toMatchObject([{ app: 'crm' }]);
  });
});
