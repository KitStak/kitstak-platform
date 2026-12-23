/**
 * Writes that take more than one step are saved together or not at all (DB-05), in a throwaway
 * org: a task with its CRM or WMS link, accepting a Triage request, and a build form answer.
 */
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';

/** Activity verbs whose log line fails, to stop a write at its last step. */
const failing = vi.hoisted(() => ({ verbs: new Set<string>(), lookup: false, automationComment: false }));

vi.mock('@/server/domain/activity', async (original) => {
  const actual = await original<typeof import('@/server/domain/activity')>();
  return {
    ...actual,
    logActivity: (async (tx, ctx, entry) => {
      for (const { verb } of [entry].flat())
        if (failing.verbs.has(verb)) throw new Error(`could not log ${verb}`);
      return actual.logActivity(tx, ctx, entry);
    }) as typeof actual.logActivity,
  };
});

// With `failing.lookup` the record lookup of a link runs a statement the database refuses.
vi.mock('@/server/integrations', async (original) => {
  const actual = await original<typeof import('@/server/integrations')>();
  return {
    ...actual,
    resolveTarget: (async (ctx, type, id) => {
      if (failing.lookup) {
        const { db } = await import('@/server/db');
        await db.execute(sql`select 1 / 0`);
      }
      return actual.resolveTarget(ctx, type, id);
    }) as typeof actual.resolveTarget,
  };
});

// With `failing.automationComment` an automation's comment runs a statement the database refuses.
vi.mock('@/server/domain/comments', async (original) => {
  const actual = await original<typeof import('@/server/domain/comments')>();
  return {
    ...actual,
    addComment: (async (ctx, input) => {
      if (failing.automationComment && ctx.actorKind === 'automation') {
        const { db } = await import('@/server/db');
        await db.execute(sql`select 1 / 0`);
      }
      return actual.addComment(ctx, input);
    }) as typeof actual.addComment,
  };
});

const ready = await databaseReady(['pm.tasks', 'pm.triage_items', 'pm.integration_links', 'pm.builds']);

describe.skipIf(!ready)('multi step writes are atomic', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let helper: DomainContext;
  let tasks: typeof import('./tasks');
  let triage: typeof import('./triage');
  let projectId = '';

  const taskCount = async (project = projectId) =>
    (await org.query('select id from pm.tasks where project_id = $1', [project])).length;
  const linkCount = async () =>
    (await org.query('select id from pm.integration_links where org_id = $1', [org.orgId])).length;
  const itemRow = async (id: string) =>
    (
      await org.query<{ state: string; task_id: string | null }>(
        'select state, task_id from pm.triage_items where id = $1',
        [id],
      )
    )[0]!;

  beforeAll(async () => {
    tasks = await import('./tasks');
    triage = await import('./triage');
    const projects = await import('./projects');
    org = await createTestOrg('atomic-writes');
    owner = await org.member('owner', 'Maya Owner');
    helper = await org.member('admin', 'Ana Helper');
    projectId = (await projects.createProject(owner, { name: 'Requests', key: 'ATOM' })).id;
  }, 60_000);

  beforeEach(() => {
    failing.verbs.clear();
    failing.lookup = false;
    failing.automationComment = false;
  });

  afterAll(async () => {
    await org?.destroy();
  }, 120_000);

  describe('a task made with a link (POST /api/v1/tasks)', () => {
    it('leaves no task behind when the link is refused', async () => {
      const before = await taskCount();
      await expect(
        tasks.createLinkedTask(
          owner,
          { projectId, title: 'Call about the order' },
          { targetType: 'crm_item', targetId: '00000000-0000-4000-8000-000000000000' },
        ),
      ).rejects.toThrow();
      expect(await taskCount()).toBe(before);
      expect(await linkCount()).toBe(0);
    });
  });

  describe('accepting a Triage request', () => {
    it('makes one task when two people accept at once', async () => {
      const before = await taskCount();
      const item = await triage.createTriageItem(owner, { projectId, title: 'Fix the dock door' });
      const results = await Promise.allSettled([
        triage.acceptTriageItem(owner, item.id),
        triage.acceptTriageItem(helper, item.id),
      ]);
      const won = results.filter((result) => result.status === 'fulfilled');
      const lost = results.filter((result) => result.status === 'rejected');
      expect(won).toHaveLength(1);
      expect(lost).toHaveLength(1);
      expect(String((lost[0] as PromiseRejectedResult).reason)).toContain('Someone already handled');
      expect(await taskCount()).toBe(before + 1);
      const row = await itemRow(item.id);
      expect(row.state).toBe('accepted');
      expect(row.task_id).toBe((won[0] as PromiseFulfilledResult<{ task: { id: string } }>).value.task.id);
    });

    it('leaves no task and keeps the request waiting when the last step fails', async () => {
      const before = await taskCount();
      const item = await triage.createTriageItem(owner, { projectId, title: 'Order more tape' });
      failing.verbs.add('triage.accepted');
      await expect(triage.acceptTriageItem(owner, item.id)).rejects.toThrow('could not log');
      expect(await taskCount()).toBe(before);
      expect(await itemRow(item.id)).toEqual({ state: 'pending', task_id: null });
      failing.verbs.clear();
      const accepted = await triage.acceptTriageItem(owner, item.id);
      expect(await taskCount()).toBe(before + 1);
      expect((await itemRow(item.id)).task_id).toBe(accepted.task.id);
    });

    it('still accepts when the link cannot be carried over, even if a statement in it fails', async () => {
      const before = await taskCount();
      const refused = await triage.createTriageItem(owner, {
        projectId,
        title: 'Check the missing deal',
        link: { targetType: 'crm_item', targetId: '00000000-0000-4000-8000-000000000000' },
      });
      const broken = await triage.createTriageItem(owner, {
        projectId,
        title: 'Check the deal again',
        link: { targetType: 'crm_item', targetId: '00000000-0000-4000-8000-000000000001' },
      });
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        for (const item of [refused, broken]) {
          // The second link fails in the database itself, which would end a transaction without a savepoint.
          failing.lookup = item === broken;
          const accepted = await triage.acceptTriageItem(owner, item.id);
          expect(await itemRow(item.id)).toEqual({ state: 'accepted', task_id: accepted.task.id });
        }
        expect(logged).toHaveBeenCalledTimes(2);
        expect(String(logged.mock.calls[1]?.[1])).toContain('select 1 / 0');
      } finally {
        logged.mockRestore();
      }
      expect(await taskCount()).toBe(before + 2);
      expect(await linkCount()).toBe(0);
    });
  });

  describe('an automation set off inside the write', () => {
    it('does not undo the accept when one of its statements fails', async () => {
      const automations = await import('./automations');
      const rule = await automations.createAutomation(owner, {
        projectId,
        name: 'Say thanks',
        trigger: { type: 'task_created' },
        actions: [{ type: 'add_comment', body: 'Thanks, we are on it.' }],
      });
      const before = await taskCount();
      const item = await triage.createTriageItem(owner, { projectId, title: 'Replace the scanner' });
      try {
        failing.automationComment = true;
        const accepted = await triage.acceptTriageItem(owner, item.id);
        expect(await taskCount()).toBe(before + 1);
        expect(await itemRow(item.id)).toEqual({ state: 'accepted', task_id: accepted.task.id });
        const runs = await org.query<{ status: string; summary: string }>(
          'select status, summary from pm.automation_runs where automation_id = $1 and task_id = $2',
          [rule.id, accepted.task.id],
        );
        expect(runs).toHaveLength(1);
        expect(runs[0]?.status).toBe('failed');
        expect(runs[0]?.summary).toContain('select 1 / 0');
      } finally {
        failing.automationComment = false;
        await automations.updateAutomation(owner, rule.id, { enabled: false });
      }
    });
  });

  describe('a build form answer', () => {
    it('leaves no build behind when the answer cannot be saved', async () => {
      const programs = await import('./programs');
      const forms = await import('./forms');
      const { createFixtureProgram } = await import('./programs/fixture');
      const date = '2026-11-25';
      programs.setProgramClock(() => new Date(date + 'T15:00:00Z'));
      try {
        await createFixtureProgram(owner, { key: 'ATOMB', startDate: date });
        const [program] = await org.query<{ id: string }>(
          `select id from pm.projects where org_id = $1 and key = 'ATOMB'`,
          [org.orgId],
        );
        const programId = program!.id;
        const form = await forms.createForm(owner, {
          projectId: programId,
          name: 'Ask for a build',
          isPublic: true,
          fields: [
            { id: 'kit', label: 'Which kit', type: 'short_text', required: true },
            { id: 'qty', label: 'How many', type: 'short_text', required: true },
          ],
          settings: { build: { variantFieldId: 'kit', qtyFieldId: 'qty' } } as never,
        });
        const token = form.publicToken as string;
        const builds = async () =>
          (await org.query('select task_id from pm.builds where program_id = $1', [programId])).length;
        const answers = async () =>
          (await org.query('select id from pm.form_submissions where form_id = $1', [form.id])).length;
        const before = await builds();
        failing.verbs.add('form.submitted');
        await expect(
          forms.submitForm({ token, answers: { kit: 'Small Brown', qty: '40' }, submitterName: 'Pat' }),
        ).rejects.toThrow('could not log');
        expect(await builds()).toBe(before);
        expect(await answers()).toBe(0);
        failing.verbs.clear();
        await forms.submitForm({ token, answers: { kit: 'Small Brown', qty: '40' }, submitterName: 'Pat' });
        expect(await builds()).toBe(before + 1);
        expect(await answers()).toBe(1);
      } finally {
        programs.resetProgramClock();
      }
    }, 60_000);
  });
});
