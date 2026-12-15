import { it, expect } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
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
      for (const role of ['viewer', 'deactivated:owner', 'member,deactivated:admin']) {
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
 insert into pm.record_trigger_runs(org_id,trigger_id,record_type,record_id,status,message) select $1,$2,'crm_item',id::text,'skipped','Existing' from deals where name<>'Sale 51'`,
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
      await org.query(
        "update pm.record_triggers set config=jsonb_set(config,'{ownerId}',to_jsonb(gen_random_uuid()::text)) where org_id=$1",
        [org.orgId],
      );
      await expect(run()).rejects.toThrow(/owner/);
      expect(
        await org.query("select id from pm.record_trigger_runs where org_id=$1 and status<>'skipped'", [
          org.orgId,
        ]),
      ).toEqual([]);
      await org.query("update pm.record_triggers set config=config-'ownerId' where org_id=$1", [org.orgId]);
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
