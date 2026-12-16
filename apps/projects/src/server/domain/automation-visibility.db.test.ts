import { expect, it } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import { db } from '@/server/db';
import { automationRuns, labels, sections, statuses } from '@/server/db/schema';
import {
  createAutomation,
  describeAutomationRule,
  listAutomationRuns,
  listAutomations,
  listRecentAutomationRuns,
  updateAutomation,
} from './automations';
import { createProject } from './projects';
import { createTask, moveTaskToProject } from './tasks';

const ready = await databaseReady(['pm.automation_runs', 'pm.activity']);
const config = {
  trigger: { type: 'task_created' },
  actions: [{ type: 'set_priority', priority: 'high' }],
} as const;

it.skipIf(!ready)(
  'T-08 filters global and project histories before limits and aggregates, including moved and deleted tasks',
  async () => {
    const org = await createTestOrg('automation-history');
    try {
      const owner = await org.member('owner');
      const actor = await org.member('member');
      const shared = await createProject(owner, { key: 'PUB', name: 'Shared', visibility: 'org' });
      const hidden = await createProject(owner, { key: 'PVT', name: 'Secret', visibility: 'private' });
      const scoped = {
        ...actor,
        assignments: [
          { app: 'projects', role: 'projects.member', permissions: [], scopes: { project: [shared.id] } },
        ] as const,
      };
      const revoked = { ...actor, assignments: [] };
      const live = await createTask(owner, { projectId: shared.id, title: 'Allowed' });
      const outbound = await createTask(owner, { projectId: shared.id, title: 'Moved out' });
      const inbound = await createTask(owner, { projectId: hidden.id, title: 'Moved in' });
      const secret = await createTask(owner, { projectId: hidden.id, title: 'Private' });
      const removed = await createTask(owner, { projectId: shared.id, title: 'Deleted' });
      const global = await createAutomation(owner, {
        ...config,
        projectId: null,
        name: 'Workspace configuration',
        enabled: false,
      });
      const local = await createAutomation(owner, {
        ...config,
        projectId: shared.id,
        name: 'Project configuration',
        enabled: false,
      });
      const privateRule = await createAutomation(owner, {
        ...config,
        projectId: hidden.id,
        name: 'Private rule',
        enabled: false,
      });
      const first = new Date('2026-01-01T00:00:00.000Z');
      for (const rule of [global, local]) {
        const add = (taskId: string | null, detail: Record<string, unknown> = {}, createdAt = new Date()) =>
          db.insert(automationRuns).values({
            orgId: org.orgId,
            automationId: rule.id,
            taskId,
            status: 'success',
            summary: createdAt === first ? 'Visible' : 'Secret',
            detail,
            createdAt,
          });
        await add(live.id, {}, first);
        await add(outbound.id, { projectId: shared.id });
        await add(secret.id);
        await add(inbound.id, { projectId: hidden.id });
        await add(live.id, { projectId: shared.id, targetProjectIds: [hidden.id] });
        await add(removed.id);
        await add(null);
        if (rule === global) await add(inbound.id);
      }
      await org.query('update pm.tasks set deleted_at=now() where id=$1', [removed.id]);
      await moveTaskToProject(owner, outbound.id, hidden.id);
      await moveTaskToProject(owner, inbound.id, shared.id);
      for (const rule of [global, local]) {
        for (const ctx of [actor, scoped]) {
          expect(await listAutomationRuns(ctx, rule.id)).toMatchObject([
            { taskId: live.id, summary: 'Visible' },
          ]);
          expect(await listAutomationRuns(ctx, rule.id, 1)).toMatchObject([{ taskId: live.id }]);
          expect(
            await listRecentAutomationRuns(ctx, { automationId: rule.id, status: 'success', limit: 1 }),
          ).toMatchObject([{ taskId: live.id, taskTitle: 'Allowed', summary: 'Visible' }]);
        }
        expect(await listAutomationRuns(owner, rule.id)).toHaveLength(5);
      }
      expect(await listRecentAutomationRuns(scoped)).toHaveLength(2);
      expect(JSON.stringify(await listRecentAutomationRuns(scoped))).not.toContain(global.name);
      await expect(listAutomationRuns(actor, privateRule.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(await listAutomations(revoked)).toEqual([]);
      expect(await listRecentAutomationRuns(revoked)).toEqual([]);
      expect(await listRecentAutomationRuns(actor, { automationId: 'not-a-valid-id' })).toEqual([]);
      expect(await listAutomationRuns(revoked, global.id)).toEqual([]);
      for (const id of [undefined, shared.id]) {
        expect(await listAutomations(scoped, id)).toMatchObject([
          { id: local.id, runCount: 1, lastRunAt: first.toISOString() },
        ]);
        const visible = await listAutomations(actor, id);
        expect(visible).toHaveLength(2);
        for (const row of visible) expect(row).toMatchObject({ runCount: 1, lastRunAt: first.toISOString() });
      }
      // Legacy follow-up summaries can contain a private destination task key.
      await org.query(
        `update pm.automation_runs set detail='{"actions":["create_follow_up"]}',
        summary='Private destination' where automation_id=$1 and task_id=$2 and summary='Visible'`,
        [global.id, live.id],
      );
      expect(await listAutomationRuns(actor, global.id)).toMatchObject([{ taskId: live.id, summary: null }]);
      expect(await updateAutomation(actor, local.id, { enabled: false })).toMatchObject({
        runCount: 1,
        lastRunAt: first.toISOString(),
      });
      // An unpaired historical run cannot safely infer the source after a build transfer.
      await org.query(
        `insert into pm.activity(org_id,task_id,project_id,verb,entity_type,entity_id)
         values ($1,$2,$3,'build.moved','task',$2)`,
        [org.orgId, live.id, shared.id],
      );
      expect(await listAutomationRuns(actor, global.id)).toEqual([]);
      expect(await listRecentAutomationRuns(actor, { automationId: global.id })).toEqual([]);
    } finally {
      await org.destroy();
    }
  },
);

it.skipIf(!ready)(
  'T-08 preserves paired legacy and new runs only for readers of both source and current project',
  async () => {
    const org = await createTestOrg('automation-original');
    try {
      const owner = await org.member('owner');
      const actor = await org.member('member');
      const shared = await createProject(owner, { key: 'PUB', name: 'Shared', visibility: 'org' });
      const hidden = await createProject(owner, { key: 'PVT', name: 'Private', visibility: 'private' });
      const global = await createAutomation(owner, { ...config, projectId: null, name: 'Create' });
      const task = await createTask(owner, { projectId: hidden.id, title: 'Transferred' });
      await moveTaskToProject(owner, task.id, shared.id);
      const runs = await org.query(
        "select detail->>'projectId' as source from pm.automation_runs where automation_id=$1",
        [global.id],
      );
      expect(runs).toEqual([{ source: hidden.id }]);
      for (const legacy of [false, true]) {
        if (legacy)
          await org.query("update pm.automation_runs set detail=detail-'projectId' where automation_id=$1", [
            global.id,
          ]);
        expect(await listAutomationRuns(actor, global.id)).toEqual([]);
        expect(await listRecentAutomationRuns(actor)).toEqual([]);
        expect(await listAutomationRuns(owner, global.id)).toMatchObject([{ taskId: task.id }]);
        expect(await listRecentAutomationRuns(owner)).toMatchObject([{ taskId: task.id }]);
      }
    } finally {
      await org.destroy();
    }
  },
);

it.skipIf(!ready)(
  'T-08 hides private rule configuration and resolves previews only inside visible projects and active organization membership',
  async () => {
    const org = await createTestOrg('automation-preview');
    const other = await createTestOrg('automation-other');
    try {
      const owner = await org.member('owner');
      const actor = await org.member('member');
      const outside = await other.member('owner', 'Outside Person');
      const hidden = await createProject(owner, {
        key: 'PVT',
        name: 'Private project',
        visibility: 'private',
      });
      const common = { orgId: org.orgId, projectId: hidden.id };
      const [label] = await db
        .insert(labels)
        .values({ ...common, name: 'Private label' })
        .returning();
      const [section] = await db
        .insert(sections)
        .values({ ...common, name: 'Private section', position: 'z' })
        .returning();
      const [status] = await db
        .insert(statuses)
        .values({ ...common, name: 'Private status', category: 'done', position: 'z' })
        .returning();
      const rule = {
        trigger: config.trigger,
        conditions: [{ field: 'project', op: 'is', value: hidden.id }],
        actions: [
          { type: 'set_status', statusId: status.id },
          { type: 'move_to_section', sectionId: section.id },
          { type: 'add_label', labelId: label.id },
          { type: 'set_assignee', target: 'user', userId: outside.userId },
        ],
      } as const;
      const description = await describeAutomationRule(actor, rule);
      expect(description).not.toContain('Private');
      expect(description).not.toContain('Outside Person');
      const all = await describeAutomationRule(owner, rule);
      for (const item of [hidden, label, status, section]) expect(all).toContain(item.name);
      expect(all).not.toContain('Outside Person');
      await createAutomation(owner, {
        ...config,
        name: 'Secret config',
        projectId: null,
        conditions: rule.conditions,
      });
      expect(await listAutomations(actor)).toEqual([]);
      expect(await listAutomations(owner)).toMatchObject([{ name: 'Secret config' }]);
    } finally {
      await other.destroy();
      await org.destroy();
    }
  },
);
