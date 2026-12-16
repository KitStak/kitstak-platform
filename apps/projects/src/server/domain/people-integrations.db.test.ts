import { expect, it } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import {
  deleteRecordTrigger,
  listRecordTriggers,
  updateRecordTrigger,
} from '../integrations/record-triggers';
import { getPeople, listOrgPeople } from './people';
import { search } from './search';
import { searchFull } from './search-full';
import { addProjectMembers, createProject, listProjectMembers } from './projects';
import { createTask } from './tasks';
import { integrationLinkSummary } from './integration-summary';

const ready = await databaseReady();

it.skipIf(!ready)(
  'T-08 Projects keeps guest collaborators and excludes suspended, outside and revoked directory lookups',
  async () => {
    const org = await createTestOrg('people-visibility');
    const other = await createTestOrg('people-outside');
    try {
      const owner = await org.member('owner', 'Directory Owner');
      const guest = await org.member('guest', 'Directory Guest');
      const suspended = await org.member('member', 'Directory Suspended');
      const outsider = await other.member('member', 'Directory Outside');
      const p = await createProject(owner, { key: 'VIS', name: 'Visible', visibility: 'private' });
      await addProjectMembers(owner, p.id, [
        { userId: guest.userId, role: 'viewer' },
        { userId: suspended.userId, role: 'commenter' },
      ]);
      await org.query(
        "update core.member set role='member, DeAcTiVaTeD:member' where organization_id=$1 and user_id=$2",
        [org.orgId, suspended.userId],
      );
      const ctx = {
        ...guest,
        assignments: [
          { app: 'projects', role: 'projects.guest', permissions: [], scopes: { project: [p.id] } },
        ] as const,
      };
      const expected = [guest.userId, owner.userId].sort();
      expect((await listOrgPeople(ctx)).map((p) => p.id).sort()).toEqual(expected);
      expect((await listProjectMembers(ctx, p.id)).map((p) => p.userId).sort()).toEqual(expected);
      const refs = await getPeople(ctx, [...expected, outsider.userId, suspended.userId]);
      expect([...refs.keys()].sort()).toEqual(expected);
      expect(refs.get(owner.userId)).not.toHaveProperty('role');
      expect((await search(ctx, 'Directory')).people.map((p) => p.id).sort()).toEqual(expected);
      expect((await searchFull(ctx, 'Directory', { type: 'people' })).people.map((p) => p.id).sort()).toEqual(
        expected,
      );
      expect((await getPeople({ ...ctx, assignments: [] }, expected)).size).toBe(0);
      expect(await listOrgPeople({ ...ctx, assignments: [] })).toEqual([]);
      expect(await listOrgPeople({ ...ctx, userId: suspended.userId })).toEqual([]);
    } finally {
      await org.destroy();
      await other.destroy();
    }
  },
);

it.skipIf(!ready)(
  'T-08 Projects counts only visible live links, deals, rules and recipe results in Settings',
  async () => {
    const org = await createTestOrg('integration-scope');
    try {
      const owner = await org.member('owner');
      const member = await org.member('member');
      const visible = await createProject(owner, { key: 'SEE', name: 'Visible', visibility: 'org' });
      const hidden = await createProject(owner, { key: 'HID', name: 'Hidden', visibility: 'private' });
      const other = await createProject(owner, { key: 'OUT', name: 'Unassigned', visibility: 'org' });
      const task = await createTask(owner, { projectId: visible.id, title: 'Task' });
      const scoped = {
        ...member,
        orgRole: 'guest' as const,
        assignments: [
          { app: 'projects', role: 'projects.member', permissions: [], scopes: { project: [visible.id] } },
        ] as const,
      };
      for (const p of [visible, hidden, other]) {
        await org.query('update pm.projects set crm_item_id=gen_random_uuid() where id=$1', [p.id]);
        await org.query(
          "insert into pm.integration_links(org_id,project_id,target_type,target_id) values($1,$2,'crm_item',gen_random_uuid()::text)",
          [org.orgId, p.id],
        );
        await org.query(
          `insert into pm.record_triggers(org_id,name,kind,config) values ($1,$2,'wms_count_variance',jsonb_build_object('projectId',$3::text,'thresholdPercent',1))`,
          [org.orgId, p.name, p.id],
        );
      }
      for (const id of [visible.id, hidden.id, other.id, null]) {
        await org.query(
          `insert into pm.automations (org_id,project_id,name,trigger) values($1,$2,'Alert','{"type":"crm_stage_changed"}')`,
          [org.orgId, id],
        );
      }
      await org.query(
        "insert into pm.integration_links(org_id,task_id,target_type,target_id) values($1,$2,'crm_item',gen_random_uuid()::text)",
        [org.orgId, task.id],
      );
      await org.query(
        `insert into pm.automations (org_id,project_id,name,trigger,conditions)
          values($1,$2,'Hidden reference','{"type":"crm_stage_changed"}',
            jsonb_build_array(jsonb_build_object('field','project','value',$3::text)))`,
        [org.orgId, visible.id, hidden.id],
      );
      for (const [ctx, links, deals, rules] of [
        [owner, 4, 3, 5],
        [member, 3, 2, 3],
        [scoped, 2, 1, 1],
        [{ ...member, assignments: [] }, 0, 0, 0],
      ] as const) {
        expect(await integrationLinkSummary(ctx)).toEqual({
          links: links ? { crm_item: links } : {},
          projectsWithDeal: deals,
          projectsWithClient: 0,
          automationsUsingApps: rules,
        });
      }
      const [recipe] = await listRecordTriggers(scoped);
      expect(recipe?.name).toBe('Visible');
      for (const url of ['/p/SEE/' + task.number, '/p/HID', '/p/OUT']) {
        await org.query(
          "insert into pm.record_trigger_runs(org_id,trigger_id,record_type,record_id,status,message,result_url) values($1,$2,'wms_count',gen_random_uuid()::text,'created','Started',$3)",
          [org.orgId, recipe!.id, url],
        );
      }
      expect(await listRecordTriggers(scoped)).toMatchObject([
        { name: 'Visible', runCount: 1, recentRuns: [{ resultUrl: '/p/SEE/' + task.number }] },
      ]);
      const privateRule = (await listRecordTriggers(owner)).find((r) => r.name === 'Hidden')!;
      await expect(updateRecordTrigger(member, privateRule.id, { enabled: false })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await expect(deleteRecordTrigger(member, privateRule.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await updateRecordTrigger(member, recipe!.id, { enabled: false });
      expect((await listRecordTriggers(scoped))[0]?.enabled).toBe(false);
      await org.query('update pm.tasks set deleted_at=now() where id=$1', [task.id]);
      expect(await listRecordTriggers(scoped)).toMatchObject([{ runCount: 0, recentRuns: [] }]);
      expect((await integrationLinkSummary(scoped)).links).toEqual({ crm_item: 1 });
      await deleteRecordTrigger(member, recipe!.id);
      expect(await listRecordTriggers(scoped)).toEqual([]);
    } finally {
      await org.destroy();
    }
  },
);
