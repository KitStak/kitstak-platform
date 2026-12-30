/**
 * Form answers by access level (architecture decisions LC-7 and LC-2, owner review OR-46 and OR-73,
 * docs/architecture/SUBSCRIPTION_LIFECYCLE.md section 5.1), in a throwaway org. A public
 * answer is an outside person's act: at full access it makes the task, assigns it and runs
 * automations as before; while Projects is view only the answer and its task are stored and the
 * team is told in the app, but there is no assignment (and so no "assigned you" email) and no
 * automation; when Projects is not in the plan, or its access cannot be read, it is refused. An
 * internal form is a member's write, so it is refused while view only.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';

const access = vi.hoisted(() => ({ orgProjectsAccess: vi.fn() }));
const automations = vi.hoisted(() => ({ runAutomationsForEvents: vi.fn() }));
const codes = vi.hoisted(() => ({ resolveWmsCodes: vi.fn(async () => []) }));

vi.mock('@/server/entitlements', async (original) => ({
  ...(await original<typeof import('@/server/entitlements')>()),
  orgProjectsAccess: access.orgProjectsAccess,
}));
vi.mock('@/server/integrations/wms-code-links', async (original) => ({
  ...(await original<typeof import('@/server/integrations/wms-code-links')>()),
  resolveWmsCodes: codes.resolveWmsCodes,
}));
vi.mock('@/server/domain/automations', async (original) => ({
  ...(await original<typeof import('@/server/domain/automations')>()),
  runAutomationsForEvents: automations.runAutomationsForEvents,
}));

const ready = await databaseReady(['pm.forms', 'pm.form_submissions', 'pm.tasks', 'pm.notifications']);

describe.skipIf(!ready)('public form answers by access level', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let helper: DomainContext;
  let forms: typeof import('./forms');
  let projectId = '';
  let formId = '';
  let token = '';
  let internalToken = '';

  const taskTitled = async (title: string) =>
    org.query<{ id: string; assignee_id: string | null }>(
      `select id, assignee_id from pm.tasks where project_id = $1 and title = $2 and deleted_at is null`,
      [projectId, title],
    );
  const submissionCount = async (id: string) =>
    Number(
      (await org.query<{ n: number }>(`select submission_count as n from pm.forms where id = $1`, [id]))[0]
        ?.n,
    );
  const submissionsFor = async (taskId: string) =>
    org.query(`select id from pm.form_submissions where form_id = $1 and task_id = $2`, [formId, taskId]);
  const notificationsFor = async (taskId: string) =>
    org.query<{ kind: string; user_id: string }>(
      `select kind, user_id from pm.notifications where org_id = $1 and task_id = $2 order by kind`,
      [org.orgId, taskId],
    );

  beforeAll(async () => {
    forms = await import('./forms');
    const projectsDomain = await import('./projects');
    org = await createTestOrg('form-access');
    owner = await org.member('owner', 'Maya Owner');
    helper = await org.member('member', 'Ana Helper');
    access.orgProjectsAccess.mockResolvedValue('full');
    projectId = (await projectsDomain.createProject(owner, { name: 'Requests', key: 'REQ' })).id;
    const form = await forms.createForm(owner, {
      projectId,
      name: 'Ask the team',
      isPublic: true,
      fields: [{ id: 'what', label: 'What do you need', type: 'short_text', required: true, mapTo: 'title' }],
      settings: { assigneeId: helper.userId },
    });
    formId = form.id;
    token = form.publicToken as string;
    const internal = await forms.createForm(owner, {
      projectId,
      name: 'Team request',
      isPublic: false,
      fields: [{ id: 'what', label: 'What do you need', type: 'short_text', required: true, mapTo: 'title' }],
    });
    internalToken = internal.publicToken as string;
  });

  beforeEach(() => {
    automations.runAutomationsForEvents.mockReset().mockResolvedValue(undefined);
  });

  afterAll(async () => {
    await org?.destroy();
  });

  it('at full access makes the task, assigns it, tells the team and runs automations', async () => {
    access.orgProjectsAccess.mockResolvedValue('full');
    await forms.submitForm({ token, answers: { what: 'Full access request' }, submitterName: 'Pat' });
    const [task] = await taskTitled('Full access request');
    expect(task?.assignee_id).toBe(helper.userId);
    expect(await submissionsFor(task!.id)).toHaveLength(1);
    expect(await notificationsFor(task!.id)).toEqual([
      { kind: 'assigned', user_id: helper.userId },
      { kind: 'project', user_id: owner.userId },
    ]);
    expect(automations.runAutomationsForEvents).toHaveBeenCalledTimes(1);
  });

  it('looks up the codes in an answer, but not for a guest of the workspace (F-253)', async () => {
    access.orgProjectsAccess.mockResolvedValue('full');
    const guest = await org.member('guest', 'Gus Guest');
    const answer = async (title: string, userId?: string) => {
      codes.resolveWmsCodes.mockClear();
      await forms.submitForm({
        token,
        answers: { what: title },
        viewer: userId ? { userId, name: 'Someone', orgIds: [org.orgId] } : null,
      });
      expect(await taskTitled(title)).toHaveLength(1);
      return codes.resolveWmsCodes.mock.calls.length;
    };
    expect(await answer('Where is SO000001, asks a guest', guest.userId)).toBe(0);
    expect(await answer('Where is SO000001, asks a member', helper.userId)).toBe(1);
    expect(await answer('Where is SO000001, asks a customer')).toBe(1);
  });

  it('while view only stores the answer and its task, tells the team, and assigns or runs nothing', async () => {
    access.orgProjectsAccess.mockResolvedValue('read_only');
    expect(await forms.getPublicForm(token)).not.toBeNull();
    const result = await forms.submitForm({
      token,
      answers: { what: 'View only request' },
      submitterName: 'Pat',
    });
    expect(result.confirmation).toBe('Thanks! Your request was sent to the team.');
    const [task] = await taskTitled('View only request');
    expect(task).toBeDefined();
    expect(task?.assignee_id).toBeNull();
    expect(await submissionsFor(task!.id)).toHaveLength(1);
    // Only the in-app note to the project owner: no "assigned you" row, so no email can follow.
    expect(await notificationsFor(task!.id)).toEqual([{ kind: 'project', user_id: owner.userId }]);
    expect(automations.runAutomationsForEvents).not.toHaveBeenCalled();
  });

  it('when Projects is not in the plan refuses the answer with a plain message and stores nothing', async () => {
    access.orgProjectsAccess.mockResolvedValue('locked');
    const before = await submissionCount(formId);
    const refusal = await forms
      .submitForm({ token, answers: { what: 'Locked request' } })
      .catch((error: unknown) => error);
    expect(refusal).toMatchObject({
      code: 'NOT_ENTITLED',
      status: 402,
      message: 'This form is not taking answers right now. Please try again later.',
    });
    expect((refusal as Error).message).not.toMatch(/[\u2013\u2014]|--/);
    const { errorResponse } = await import('@/server/http/api');
    const response = errorResponse(refusal);
    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({ error: { code: 'NOT_ENTITLED' } });
    const { toActionError } = await import('@/server/actions/_action');
    expect(toActionError(refusal)).toMatchObject({
      code: 'NOT_ENTITLED',
      message: 'This form is not taking answers right now. Please try again later.',
    });
    expect(await forms.getPublicForm(token)).toBeNull();
    expect(await taskTitled('Locked request')).toHaveLength(0);
    expect(await submissionCount(formId)).toBe(before);
    expect(automations.runAutomationsForEvents).not.toHaveBeenCalled();
  });

  it('refuses a public answer and stores nothing when the access read fails', async () => {
    access.orgProjectsAccess.mockRejectedValue(new Error('billing read failed'));
    const before = await submissionCount(formId);
    await expect(forms.submitForm({ token, answers: { what: 'Unread access request' } })).rejects.toThrow(
      'billing read failed',
    );
    expect(await taskTitled('Unread access request')).toHaveLength(0);
    expect(await submissionCount(formId)).toBe(before);
    expect(automations.runAutomationsForEvents).not.toHaveBeenCalled();
  });

  it('while view only refuses an internal form answer from a member, as any other write', async () => {
    access.orgProjectsAccess.mockResolvedValue('read_only');
    const { PLAN_READ_ONLY_MESSAGE } = await import('@/server/plan-gate');
    const refusal = await forms
      .submitForm({
        token: internalToken,
        answers: { what: 'Internal view only request' },
        viewer: { userId: helper.userId, name: 'Ana Helper', orgIds: [org.orgId] },
      })
      .catch((error: unknown) => error);
    expect(refusal).toMatchObject({ code: 'plan.read_only', message: PLAN_READ_ONLY_MESSAGE });
    expect(await taskTitled('Internal view only request')).toHaveLength(0);
  });

  it('at full access takes an internal form answer from a member', async () => {
    access.orgProjectsAccess.mockResolvedValue('full');
    await forms.submitForm({
      token: internalToken,
      answers: { what: 'Internal full request' },
      viewer: { userId: helper.userId, name: 'Ana Helper', orgIds: [org.orgId] },
    });
    expect(await taskTitled('Internal full request')).toHaveLength(1);
  });
});
