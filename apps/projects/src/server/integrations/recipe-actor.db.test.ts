import { runFeedPull } from '@kitstak/db/feed-pulls';
import { db } from '@/server/db';
import { it, expect, vi } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import { crmRecord } from '@/test/crm-record';
import { recipeActor } from './recipe-actor';
it.skipIf(!(await databaseReady(['core.member', 'pm.record_triggers'])))(
  'reloads creator rights on each sweep and ignores the owner running it',
  async () => {
    const org = await createTestOrg('recipe-check');
    try {
      const caller = await org.member('owner'),
        creator = await org.member('member');
      const check = () =>
        recipeActor(caller, { orgId: org.orgId, createdBy: creator.userId, kind: 'crm_deal_won' });
      expect(await check()).toMatchObject({ orgRole: 'member', userId: creator.userId });
      for (const role of [
        'viewer',
        'deactivated:owner',
        'member,deactivated:admin',
        'owner, DeAcTiVaTeD:member',
        'constructor',
        '__proto__',
        'toString',
      ]) {
        await org.query('update core.member set role=$3 where organization_id=$1 and user_id=$2', [
          org.orgId,
          creator.userId,
          role,
        ]);
        expect(await check()).toBeNull();
      }
    } finally {
      await org.destroy();
    }
  },
);

it.skipIf(!(await databaseReady(['pm.record_trigger_runs'])))(
  'keeps historical failures visible without returning their stored exception details',
  async () => {
    const { listRecordTriggers } = await import('./record-triggers');
    const org = await createTestOrg('recipe-history');
    try {
      const caller = await org.member('owner');
      await org.query(
        `with recipe as (
          insert into pm.record_triggers(org_id,kind,name,config,created_by)
          values($1,'crm_deal_won','Test','{"templateId":"builtin:sales-handoff"}',$2) returning id
        ) insert into pm.record_trigger_runs(org_id,trigger_id,record_type,record_id,status,message)
          select $1,id,'crm_item',gen_random_uuid()::text,'failed','Private exception details' from recipe`,
        [org.orgId, caller.userId],
      );
      const history = await listRecordTriggers(caller);
      expect(history).toMatchObject([
        {
          runCount: 0,
          recentRuns: [
            {
              status: 'failed',
              message: 'This earlier check failed. Review the work before starting it manually.',
            },
          ],
        },
      ]);
      expect(JSON.stringify(history)).not.toContain('Private exception details');
    } finally {
      await org.destroy();
    }
  },
  60_000,
);

it.skipIf(!(await databaseReady(['crm.items', 'pm.record_trigger_runs']))).each(['manual', 'scheduled'])(
  '%s recipe failure after project creation rolls back the claim and lets the outbox retry exactly once',
  async (mode) => {
    const { runRecordTriggers } = await import('./record-triggers');
    const { queueDealWonCheck } = await import('@kitstak/pm-bridge');
    const { drainIntegrationEvents } = await import('./events');
    const templates = await import('@/server/domain/templates');
    const org = await createTestOrg('recipe-retry');
    const diagnostics = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const instantiate = templates.instantiateTemplate;
    const fail = vi.spyOn(templates, 'instantiateTemplate').mockImplementationOnce(async (...args) => {
      await instantiate(...args);
      throw new Error('Private query or customer details', {
        cause: { code: '40P01', detail: 'Confidential row data' },
      });
    });
    try {
      const caller = await org.member('owner');
      await org.query(
        `insert into core.entitlements(org_id,module,status,source) values($1,'projects','active','manual') on conflict do nothing`,
        [org.orgId],
      );
      await org.query(
        `insert into pm.record_triggers(org_id,kind,name,config,created_by) values($1,'crm_deal_won','Test','{"templateId":"builtin:sales-handoff"}',$2)`,
        [org.orgId, caller.userId],
      );
      const dealId = await crmRecord(org);
      await org.query(
        `insert into crm.columns(org_id,board_id,key,title,type,settings,position)
          select org_id,board_id,'stage','Stage','status','{"labels":[{"id":"won","name":"Won","isDone":true}]}','a0'
          from crm.items where org_id=$1 and id=$2`,
        [org.orgId, dealId],
      );
      await org.query(`update crm.items set values='{"stage":{"labelId":"won"}}' where org_id=$1 and id=$2`, [
        org.orgId,
        dealId,
      ]);
      const [next] = await org.query<{ id: string }>(
        `insert into crm.items(org_id,board_id,group_id,name,position,values,updated_at)
         select org_id,board_id,group_id,'Second deal','a1',values,updated_at+interval '1 second'
         from crm.items where org_id=$1 and id=$2 returning id`,
        [org.orgId, dealId],
      );
      const claims = () =>
        org.query('select status from pm.record_trigger_runs where org_id=$1', [org.orgId]);
      const projects = () => org.query('select crm_item_id from pm.projects where org_id=$1', [org.orgId]);
      const attempt = runRecordTriggers(caller, { force: true, manual: mode === 'manual' });
      if (mode === 'manual')
        await expect(attempt).rejects.toThrow('Some records could not be processed. Try checking again.');
      else expect(await attempt).toBe(1);
      expect(fail).toHaveBeenCalledTimes(2);
      expect(diagnostics.mock.calls).toEqual([
        ['[projects] recipe record pending retry', { kind: 'crm_deal_won', reason: 'deadlock' }],
      ]);
      expect(await claims()).toEqual([{ status: 'created' }]);
      expect(await projects()).toEqual([{ crm_item_id: next!.id }]);
      expect(await queueDealWonCheck(db, { orgId: org.orgId, dealId })).toBe(true);
      expect(await drainIntegrationEvents(caller, { force: true })).toBe(1);
      expect(await runRecordTriggers(caller, { force: true, manual: true })).toBe(0);
      expect(await claims()).toEqual([{ status: 'created' }, { status: 'created' }]);
      expect((await projects()).map((row) => row.crm_item_id).sort()).toEqual([dealId, next!.id].sort());
    } finally {
      diagnostics.mockRestore();
      fail.mockRestore();
      await org.destroy();
    }
  },
  60000,
);

it.skipIf(!(await databaseReady(['crm.items', 'pm.record_trigger_runs'])))(
  'reaches a new deal behind 50 claims, denies demotion and resists replay',
  async () => {
    const { runRecordTriggers } = await import('./record-triggers');
    const org = await createTestOrg('recipe-batch');
    try {
      const caller = await org.member('owner'),
        creator = await org.member('member');
      const [recipe] = await org.query<{ id: string }>(
        `insert into pm.record_triggers(org_id,kind,name,config,created_by) values($1,'crm_deal_won','Test','{"templateId":"builtin:sales-handoff"}',$2) returning id`,
        [org.orgId, creator.userId],
      );
      const triggerId = recipe!.id;
      await org.query(
        `with w as (insert into crm.workspaces(org_id,name,position) values($1,'Test','a0') returning id),
 b as (insert into crm.boards(org_id,workspace_id,name,kind,position) select $1,id,'Test','deals','a0' from w returning id),
 g as (insert into crm.groups(org_id,board_id,title,position) select $1,id,'Test','a0' from b returning id,board_id),
 c as (insert into crm.columns(org_id,board_id,key,title,type,settings,position) select $1,id,'stage','Stage','status','{"labels":[{"id":"won","name":"Won","isDone":true}]}','a0' from b),
 deals as (insert into crm.items(org_id,board_id,group_id,name,position,values,updated_at) select $1,board_id,id,'Sale '||n,'a'||n,'{"stage":{"labelId":"won"}}',now()+n*interval '1 second' from g cross join generate_series(1,51) n returning id,name)
 insert into pm.record_trigger_runs(org_id,trigger_id,record_type,record_id,status,message) select $1,$2,'crm_item',id::text,
   case when name='Sale 1' then 'failed' else 'skipped' end,
   case when name='Sale 2' then 'Working on it' else 'Existing' end from deals where name<>'Sale 51'`,
        [org.orgId, triggerId],
      );
      const run = () => runRecordTriggers(caller, { triggerId, force: true, manual: true });
      await org.query("update core.member set role='viewer' where organization_id=$1 and user_id=$2", [
        org.orgId,
        creator.userId,
      ]);
      await expect(run()).rejects.toThrow(/access/);
      await org.query("update core.member set role='member' where organization_id=$1 and user_id=$2", [
        org.orgId,
        creator.userId,
      ]);
      expect(await run()).toBe(1);
      expect(await run()).toBe(0);
      expect(await org.query('select name from pm.projects where org_id=$1', [org.orgId])).toEqual([
        { name: 'Sale 51' },
      ]);
    } finally {
      await org.destroy();
    }
  },
);

it.skipIf(!(await databaseReady(['pm.projects', 'pm.record_triggers'])))(
  'holds a private WMS target before reading candidates after the recipe creator loses project access',
  async () => {
    const { runRecordTriggers } = await import('./record-triggers');
    const { createProject, addProjectMembers, removeProjectMember } =
      await import('@/server/domain/projects');
    const detect = await import('./detect');
    const org = await createTestOrg('recipe-target');
    const available = vi.spyOn(detect, 'integrationAvailability').mockResolvedValue({
      crm: false,
      wms: true,
      readOnly: { crm: false, wms: false },
    });
    const candidates = vi.spyOn(detect, 'wmsSchemaFor').mockResolvedValue(null);
    try {
      const caller = await org.member('owner');
      const creator = await org.member('member');
      const target = await createProject(caller, { key: 'PVT', name: 'Private', visibility: 'private' });
      const grant = () => addProjectMembers(caller, target.id, [{ userId: creator.userId, role: 'editor' }]);
      await grant();
      const [recipe] = await org.query<{ id: string }>(
        `insert into pm.record_triggers(org_id,kind,name,config,created_by)
          values ($1,'wms_count_variance','Test',jsonb_build_object('projectId',$2::text,'thresholdPercent',1),$3) returning id`,
        [org.orgId, target.id, creator.userId],
      );
      const run = () => runRecordTriggers(caller, { triggerId: recipe!.id, force: true, manual: true });
      await org.query(
        `with e as (insert into core.event_outbox(id,org_id,source,kind,entity_id,body)
select id,$1::uuid,'wms','wms_feed.invalidated.v1',$1::uuid::text,
jsonb_build_object('eventId',id,'actorId',null,'tenantId',$1::uuid,'entityId',$1::uuid,'entityVersion',null,'type','wms_feed.invalidated.v1',
'entityType','wms_feed','source','wms','occurredAt','2026-01-01T00:00:00Z','payload',jsonb_build_object('operation','UPDATE','table','count_plans'))
from (select gen_random_uuid() id) seed returning id,org_id)
insert into core.event_deliveries(event_id,org_id,consumer) select id,org_id,'projects' from e`,
        [org.orgId],
      );
      const pull = () =>
        runFeedPull(db, org.orgId, 'projects', 'wms', async () => {
          await runRecordTriggers(caller, { force: true, delivery: true, wmsDelivery: true });
          return 'ok';
        });
      expect(await pull()).toBe(true);
      expect(await pull()).toBe(false);
      expect(candidates).toHaveBeenCalledTimes(1);
      await removeProjectMember(caller, target.id, creator.userId);
      await expect(run()).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(candidates).toHaveBeenCalledTimes(1);
      await grant();
      expect(await run()).toBe(0);
      expect(candidates).toHaveBeenCalledTimes(2);
    } finally {
      available.mockRestore();
      candidates.mockRestore();
      await org.destroy();
    }
  },
);
