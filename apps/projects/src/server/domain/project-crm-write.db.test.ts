import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { crmRecord } from '@/test/crm-record';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { createProjectOperation, updateProjectOperation } from '@/server/operations/projects';
import type { DomainContext } from './_shared';
import { addLink } from './links';

const ready = await databaseReady([
  'pm.projects',
  'crm.items',
  'core.entitlements',
  'core.capability_settings',
]);
describe.skipIf(!ready)('project CRM references', () => {
  let org: TestOrg, foreign: TestOrg, owner: DomainContext, deal: string, account: string;
  const create = (name: string, crmItemId?: string, templateId?: string) =>
    createProjectOperation.run({ name, crmItemId, templateId }, owner);
  const change = (projectId: string, crmItemId: string | null, name?: string) =>
    updateProjectOperation.run({ projectId, patch: { name, crmItemId } }, owner);
  const count = () => org.query('select id from pm.projects where org_id=$1', [org.orgId]);
  const plan = async (status: 'active' | 'canceled', source: 'manual' | 'stripe' = 'manual') =>
    org.query("update core.entitlements set status=$2,source=$3 where org_id=$1 and module='crm'", [
      org.orgId,
      status,
      source,
    ]);

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    org = await createTestOrg('crm-write');
    foreign = await createTestOrg('foreign');
    owner = await org.member('owner');
    deal = await crmRecord(org);
    account = await crmRecord(org, 'accounts');
    await org.query(
      "insert into core.entitlements(org_id,module,status,source) values($1,'projects','active','manual'),($1,'crm','active','manual')",
      [org.orgId],
    );
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await foreign?.destroy();
    await org?.destroy();
  });
  it('rejects foreign, deleted and archived records on create and update', async () => {
    const other = await crmRecord(foreign);
    const archived = await crmRecord(org);
    const deleted = await crmRecord(org);
    await org.query('update crm.items set archived_at=now() where id=$1', [archived]);
    await org.query('update crm.items set deleted_at=now() where id=$1', [deleted]);
    const project = await create('Local only');
    const before = await count();
    for (const id of [other, archived, deleted]) {
      await expect(create('Invalid', id)).rejects.toThrow(/CRM record/);
      await expect(change(project.id, id, 'Discarded')).rejects.toThrow(/CRM record/);
    }
    await expect(
      addLink(owner, { projectId: project.id, targetType: 'crm_item', targetId: archived }),
    ).rejects.toThrow(/CRM record/);
    await expect(
      addLink(owner, { projectId: project.id, targetType: 'crm_item', targetId: account }),
    ).rejects.toThrow(/CRM record/);
    expect(
      await org.query('select id from pm.integration_links where project_id=$1', [project.id]),
    ).toHaveLength(0);
    expect(await count()).toHaveLength(before.length);
    expect(await org.query('select crm_item_id,name from pm.projects where id=$1', [project.id])).toEqual([
      { crm_item_id: null, name: 'Local only' },
    ]);
  });
  it('rechecks a warm full plan for create, template, update and the CRM link mirror', async () => {
    const project = await create('Initial', deal);
    expect(project.crmItemId).toBe(deal);
    const template = await create('Template', account, 'builtin:client-onboarding');
    expect(template.crmItemId).toBe(account);
    const plain = await create('Independent');
    const before = await count();
    try {
      await plan('canceled');
      const denied = { code: 'NOT_ENTITLED', status: 402 };
      await expect(create('Canceled', deal)).rejects.toMatchObject(denied);
      await expect(create('Canceled template', deal, 'builtin:client-onboarding')).rejects.toMatchObject(
        denied,
      );
      await expect(change(project.id, account)).rejects.toMatchObject(denied);
      await expect(
        addLink(owner, { projectId: plain.id, targetType: 'crm_item', targetId: deal }),
      ).rejects.toMatchObject(denied);
      await plan('canceled', 'stripe');
      await expect(change(project.id, account)).rejects.toMatchObject(denied);
      expect((await change(project.id, deal, 'Renamed')).name).toBe('Renamed');
      expect((await change(project.id, null)).crmItemId).toBeNull();
      expect(await count()).toHaveLength(before.length);
      expect(
        await org.query('select id from pm.integration_links where project_id=$1', [plain.id]),
      ).toHaveLength(0);
    } finally {
      await plan('active');
    }
    expect((await change(project.id, account)).crmItemId).toBe(account);
    await addLink(owner, { projectId: plain.id, targetType: 'crm_item', targetId: deal });
    expect(await org.query('select crm_item_id from pm.projects where id=$1', [plain.id])).toEqual([
      { crm_item_id: deal },
    ]);
  });
  it.each(['crm.app', 'projects.crm.deals'])(
    'honors the %s switch without blocking standalone creation',
    async (capability) => {
      await org.query('insert into core.capability_settings(org_id,capability,enabled) values($1,$2,false)', [
        org.orgId,
        capability,
      ]);
      try {
        const project = await create('Standalone');
        await expect(change(project.id, deal)).rejects.toMatchObject({ code: 'NOT_ENTITLED' });
        await expect(create('Disabled', account)).rejects.toMatchObject({ code: 'NOT_ENTITLED' });
      } finally {
        await org.query('delete from core.capability_settings where org_id=$1 and capability=$2', [
          org.orgId,
          capability,
        ]);
      }
    },
  );
});
