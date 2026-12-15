import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { publishWorkflow } from '@kitstak/events';
import { db } from '@/server/db';
import { createTestOrg, databaseReady } from '@/test/db';
import { acceptDealWake } from './deal-inbox';

it.skipIf(!(await databaseReady(['crm.items', 'core.event_deliveries', 'pm.integration_events'])))(
  'F-44 accepts a visible win once and preserves the warehouse receipt',
  async () => {
    const org = await createTestOrg('native-win');
    const id = org.orgId;
    try {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
      vi.stubEnv('KITSTAK_DEAL_WON_PREVIEW_ORG', id);
      vi.stubEnv('VERCEL_ENV', 'production');
      expect(await acceptDealWake(id)).toBe('disabled');
      vi.stubEnv('VERCEL_ENV', undefined);
      expect(await acceptDealWake(randomUUID())).toBe('disabled');
      const caller = await org.member('owner');
      const creator = await org.member('viewer');
      await org.query(
        `insert into core.entitlements(org_id,module,status,source)
        values($1,'crm','active','manual'),($1,'projects','active','manual')`,
        [id],
      );
      const [deal] = await org.query<{ id: string; board_id: string }>(
        `with w as (insert into crm.workspaces(org_id,name,position) values($1,'Test','a0') returning id),
 b as (insert into crm.boards(org_id,workspace_id,name,kind,position) select $1,id,'Test','deals','a0' from w returning id),
 g as (insert into crm.groups(org_id,board_id,title,position) select $1,id,'Test','a0' from b returning id,board_id),
 c as (insert into crm.columns(org_id,board_id,key,title,type,settings,position) select $1,id,'stage','Stage','status','{"labels":[{"id":"won","name":"Won","isDone":true}]}','a0' from b),
 deals as (insert into crm.items(org_id,board_id,group_id,name,position,values,updated_at) select $1,board_id,id,'Sale '||n,'a'||n,'{"stage":{"labelId":"won"}}',now()+n*interval '1 second' from g cross join generate_series(1,1) n returning id,board_id)
select * from deals`,
        [id],
      );
      const eventId = randomUUID();
      await publishWorkflow(db, id, 'crm', {
        type: 'deal.won.v1',
        source: 'crm',
        tenantId: id,
        eventId,
        entityId: deal!.id,
        entityType: 'deal',
        actorId: caller.userId,
        occurredAt: new Date().toISOString(),
        entityVersion: null,
        payload: { dealId: deal!.id, boardId: deal!.board_id, customerId: null },
      });
      expect(await acceptDealWake(id)).toBe('held');
      await org.query(
        `insert into pm.record_triggers(org_id,kind,name,config,created_by)
        values($1,'crm_deal_won','Test','{"templateId":"builtin:sales-handoff"}',$2)`,
        [id, creator.userId],
      );
      expect(await acceptDealWake(id)).toBe('held');
      await org.query("update core.member set role='member' where organization_id=$1 and user_id=$2", [
        id,
        creator.userId,
      ]);
      await org.query("insert into core.capability_settings values($1,'projects.crm.deals',false)", [id]);
      expect(await acceptDealWake(id)).toBe('held');
      await org.query('delete from core.capability_settings where org_id=$1', [id]);
      await org.query("update core.entitlements set status='past_due' where org_id=$1 and module='crm'", [
        id,
      ]);
      expect(await acceptDealWake(id)).toBe('held');
      await org.query("update core.entitlements set status='active' where org_id=$1 and module='crm'", [id]);
      await org.query("update crm.items set values='{}' where org_id=$1", [id]);
      expect(await acceptDealWake(id)).toBe('held');
      await org.query(`update crm.items set values='{"stage":{"labelId":"won"}}' where org_id=$1`, [id]);
      await org.query('update crm.items set archived_at=now() where org_id=$1', [id]);
      expect(await acceptDealWake(id)).toBe('held');
      expect(await org.query('select id from pm.integration_events where org_id=$1', [id])).toEqual([]);
      await org.query('update crm.items set archived_at=null where org_id=$1', [id]);
      await org.query(
        `update crm.columns set settings='{"labels":[{"id":"won","name":"Won","isDone":true},{"id":"lost","name":"Closed lost","isDone":true}]}' where org_id=$1 and key='stage'`,
        [id],
      );
      await org.query(`update crm.items set values='{"stage":{"labelId":"lost"}}' where org_id=$1`, [id]);
      expect.soft(await acceptDealWake(id)).toBe('held');
      await org.query(
        `insert into crm.items(org_id,board_id,group_id,name,position,values,updated_at)
        select org_id,board_id,group_id,'Lost sale','b1',values,now()+interval '1 second'
        from crm.items where org_id=$1 and id=$2`,
        [id, deal!.id],
      );
      await org.query(`update crm.items set values='{"stage":{"labelId":"won"}}' where org_id=$1 and id=$2`, [
        id,
        deal!.id,
      ]);
      expect
        .soft((await Promise.all([acceptDealWake(id), acceptDealWake(id)])).sort())
        .toEqual(['delivered', 'empty']);
      expect(await org.query('select id,title from pm.integration_events where org_id=$1', [id])).toEqual([
        { id: eventId, title: null },
      ]);
      expect(
        await org.query(
          'select consumer from core.event_deliveries where org_id=$1 and processed_at is null',
          [id],
        ),
      ).toEqual([{ consumer: 'wms' }]);
      const { drainIntegrationEvents } = await import('@/server/integrations/events');
      await drainIntegrationEvents(caller, { force: true });
      const { runRecordTriggers } = await import('@/server/integrations/record-triggers');
      expect(await runRecordTriggers(caller, { force: true })).toBe(0);
      expect(await org.query('select name from pm.projects where org_id=$1', [id])).toEqual([
        { name: 'Sale 1' },
      ]);
    } finally {
      vi.unstubAllEnvs();
      await org.destroy();
    }
  },
  30000,
);
