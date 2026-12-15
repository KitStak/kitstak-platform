import { it, expect, vi } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import { db } from '@/server/db';
import { projects } from '@/server/db/schema';
import { visibleProjectsWhere, requireProject } from '@/server/domain/access';
import { orgAllows } from '@/server/domain/authz';
import { recipeActor } from './recipe-actor';
import { runRecordTriggers } from './record-triggers';

const warehouse = vi.hoisted(() => vi.fn(async () => null));
vi.mock('./detect', async (original) => ({
  ...(await original<typeof import('./detect')>()),
  integrationAvailability: async () => ({ crm: false, wms: true }),
  wmsSchemaFor: warehouse,
}));

it.skipIf(!(await databaseReady(['pm.record_triggers', 'pm.project_members'])))(
  'holds a WMS recipe when its creator loses private destination access but can still create projects',
  async () => {
    const org = await createTestOrg('recipe-private');
    try {
      const owner = await org.member('owner');
      const creator = await org.member('member');
      const [row] = await org.query<{ id: string }>(
        `insert into pm.projects(org_id,key,name,position,visibility,owner_id)
        values($1,'DEST','Private destination','a0','private',$2) returning id`,
        [org.orgId, owner.userId],
      );
      const projectId = row!.id;
      const grant = () =>
        org.query(
          "insert into pm.project_members(org_id,project_id,user_id,role) values($1,$2,$3,'editor')",
          [org.orgId, projectId, creator.userId],
        );
      await grant();
      const trigger = {
        orgId: org.orgId,
        createdBy: creator.userId,
        kind: 'wms_receipt_discrepancy',
      } as const;
      const [recipe] = await org.query<{ id: string }>(
        `insert into pm.record_triggers(org_id,kind,name,config,created_by)
        values($1,$2,'Private task',$3,$4) returning id`,
        [org.orgId, trigger.kind, JSON.stringify({ projectId }), creator.userId],
      );
      const run = () => runRecordTriggers(owner, { triggerId: recipe!.id, force: true, manual: true });
      expect(await run()).toBe(0);
      expect(warehouse).toHaveBeenCalledOnce();
      warehouse.mockClear();
      await org.query('delete from pm.project_members where project_id=$1 and user_id=$2', [
        projectId,
        creator.userId,
      ]);
      const actor = await recipeActor(owner, trigger);
      expect(actor).toMatchObject({ userId: creator.userId, orgRole: 'member', automationDepth: 1 });
      expect(orgAllows(actor!, actor!.orgRole, 'project:create')).toBe(true);
      await expect(run()).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(warehouse).not.toHaveBeenCalled();
      await expect(requireProject(actor!, { id: projectId }, 'task:create')).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      expect(await db.select({ id: projects.id }).from(projects).where(visibleProjectsWhere(actor!))).toEqual(
        [],
      );
      expect(
        await org.query('select 1 from pm.record_trigger_runs where trigger_id=$1', [recipe!.id]),
      ).toEqual([]);
      expect(await org.query('select 1 from pm.tasks where project_id=$1', [projectId])).toEqual([]);
      await grant();
      expect(await run()).toBe(0);
      expect(warehouse).toHaveBeenCalledOnce();
    } finally {
      await org.destroy();
    }
  },
  30000,
);
